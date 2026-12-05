import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collect, mergeRows } from '../src/collect.js';
import { discoverAccounts } from '../src/config.js';
import { fetchAnthropic, normalizeCost as anthropicCost } from '../src/providers/anthropic.js';
import { normalizeUsage as openaiUsage } from '../src/providers/openai.js';

test('discoverAccounts finds default and suffixed keys from env and SECRETS_JSON', () => {
  const accounts = discoverAccounts({
    ANTHROPIC_ADMIN_KEY: 'sk-ant-admin-a',
    SECRETS_JSON: JSON.stringify({ ANTHROPIC_ADMIN_KEY_SIDE_PROJECT: 'sk-ant-admin-b', OPENAI_ADMIN_KEY: 'sk-admin-c', github_token: 'x' }),
    ACCOUNT_LABELS: 'openai-default=My OpenAI',
    OPENAI_ADMIN_KEY_EMPTY: '',
  });
  assert.deepEqual(
    accounts.map(({ id, label }) => ({ id, label })),
    [
      { id: 'anthropic-default', label: 'Anthropic' },
      { id: 'anthropic-side-project', label: 'Anthropic · Side Project' },
      { id: 'openai-default', label: 'My OpenAI' },
    ],
  );
});

test('mergeRows keeps older previous rows, replaces the refreshed window, prunes history', () => {
  const prev = [
    { date: '2026-01-01', model: 'a', output: 1 },
    { date: '2026-01-05', model: 'a', output: 1 },
    { date: '2026-01-09', model: 'a', output: 1 },
  ];
  const fresh = [{ date: '2026-01-09', model: 'a', output: 9 }];
  assert.deepEqual(mergeRows(prev, fresh, '2026-01-08', '2026-01-02'), [
    { date: '2026-01-05', model: 'a', output: 1 },
    { date: '2026-01-09', model: 'a', output: 9 },
  ]);
});

function fakeFetch(handler) {
  const calls = [];
  const impl = async (url) => {
    calls.push(new URL(url));
    const body = handler(new URL(url));
    return new Response(JSON.stringify(body), { status: body.__status ?? 200, headers: { 'content-type': 'application/json' } });
  };
  return { impl, calls };
}

const usageResult = (model, n) => ({
  model,
  uncached_input_tokens: n,
  cache_creation: { ephemeral_5m_input_tokens: n, ephemeral_1h_input_tokens: 1 },
  cache_read_input_tokens: 10 * n,
  output_tokens: 2 * n,
  server_tool_use: { web_search_requests: 0 },
});

test('fetchAnthropic sums hourly buckets into today, paginates, and reads cost in cents', async () => {
  const now = new Date('2026-03-10T15:30:00Z');
  const { impl, calls } = fakeFetch((url) => {
    if (url.pathname.endsWith('/cost_report')) {
      return { data: [{ starting_at: '2026-03-09T00:00:00Z', ending_at: '2026-03-10T00:00:00Z', results: [{ amount: '1234.5', currency: 'USD' }] }], has_more: false, next_page: null };
    }
    if (url.searchParams.get('bucket_width') === '1h') {
      return {
        data: [
          { starting_at: '2026-03-10T00:00:00Z', ending_at: '2026-03-10T01:00:00Z', results: [usageResult('claude-opus-5-5', 1)] },
          { starting_at: '2026-03-10T01:00:00Z', ending_at: '2026-03-10T02:00:00Z', results: [usageResult('claude-opus-5-5', 2)] },
        ],
        has_more: false,
        next_page: null,
      };
    }
    if (!url.searchParams.get('page')) {
      return { data: [{ starting_at: '2026-03-08T00:00:00Z', ending_at: '2026-03-09T00:00:00Z', results: [usageResult('claude-sonnet-5-5', 5)] }], has_more: true, next_page: 'p2' };
    }
    return { data: [{ starting_at: '2026-03-09T00:00:00Z', ending_at: '2026-03-10T00:00:00Z', results: [] }], has_more: false, next_page: null };
  });

  const result = await fetchAnthropic({ key: 'k', since: new Date('2026-03-08T00:00:00Z'), now, fetchImpl: impl });

  assert.equal(calls[0].searchParams.getAll('group_by[]')[0], 'model');
  assert.equal(calls[1].searchParams.get('page'), 'p2');
  assert.deepEqual(result.usage.find((r) => r.date === '2026-03-10'), {
    date: '2026-03-10',
    model: 'claude-opus-5-5',
    input: 3,
    cache_write: 5,
    cache_read: 30,
    output: 6,
    requests: 0,
    web_search: 0,
  });
  assert.equal(result.usage.find((r) => r.date === '2026-03-08').model, 'claude-sonnet-5-5');
  assert.deepEqual(result.cost, [{ date: '2026-03-09', usd: 12.345 }]);
});

test('anthropic cost normalization sums multiple results per day', () => {
  assert.deepEqual(anthropicCost([{ starting_at: '2026-01-01T00:00:00Z', results: [{ amount: '100' }, { amount: '50.5' }] }]), [{ date: '2026-01-01', usd: 1.505 }]);
});

test('openai usage normalization splits cached input', () => {
  const rows = openaiUsage([
    { start_time: Date.UTC(2026, 0, 2) / 1000, results: [{ model: 'gpt-5.2', input_tokens: 1000, input_cached_tokens: 400, output_tokens: 50, num_model_requests: 3 }] },
  ]);
  assert.deepEqual(rows, [{ date: '2026-01-02', model: 'gpt-5.2', input: 600, cache_write: 0, cache_read: 400, output: 50, requests: 3, web_search: 0 }]);
});

test('collect backfills new accounts, refreshes known ones, and keeps last data on error', async () => {
  const now = new Date('2026-03-10T12:00:00Z');
  const seen = {};
  const fetchers = {
    anthropic: async ({ key, since }) => {
      seen[key] = since.toISOString().slice(0, 10);
      if (key === 'bad') throw new Error('HTTP 401: invalid x-api-key');
      return { usage: [{ date: '2026-03-10', model: 'm', input: 1, cache_write: 0, cache_read: 0, output: 1 }], cost: [], warnings: [] };
    },
  };
  const previous = {
    version: 1,
    accounts: [
      { id: 'anthropic-known', last_success_at: '2026-03-10T11:55:00Z', usage: [{ date: '2026-03-01', model: 'm', output: 7 }], cost: [] },
      { id: 'anthropic-broken', last_success_at: '2026-03-09T00:00:00Z', usage: [{ date: '2026-03-02', model: 'm', output: 3 }], cost: [] },
    ],
  };

  const snapshot = await collect({
    env: { ANTHROPIC_ADMIN_KEY_KNOWN: 'sk-known', ANTHROPIC_ADMIN_KEY_NEW: 'sk-new', ANTHROPIC_ADMIN_KEY_BROKEN: 'bad' },
    previous,
    now,
    historyDays: 30,
    refreshDays: 3,
    fetchers,
  });

  assert.equal(seen['sk-known'], '2026-03-08');
  assert.equal(seen['sk-new'], '2026-02-09');
  const byId = Object.fromEntries(snapshot.accounts.map((a) => [a.id, a]));
  assert.deepEqual(byId['anthropic-known'].usage.map((r) => r.date), ['2026-03-01', '2026-03-10']);
  assert.equal(byId['anthropic-broken'].status, 'error');
  assert.equal(byId['anthropic-broken'].error, 'HTTP 401: invalid x-api-key');
  assert.deepEqual(byId['anthropic-broken'].usage, [{ date: '2026-03-02', model: 'm', output: 3 }]);
  for (const key of ['sk-known', 'sk-new', 'bad"']) assert.ok(!JSON.stringify(snapshot).includes(key), 'keys must never appear in the snapshot');
});
