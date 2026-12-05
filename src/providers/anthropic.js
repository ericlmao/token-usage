// Anthropic Admin API usage + cost reports.
// Docs: https://platform.claude.com/docs/en/manage-claude/usage-cost-api
//
// The usage report lags real traffic by roughly 30 minutes and only returns a bucket once it has
// ended, so history comes from daily buckets and today comes from hourly buckets.

import { getJson, startOfUTCDay } from '../util.js';

const BASE = 'https://api.anthropic.com/v1/organizations';
const MAX_PAGES = 60;

function headers({ apiKey, bearer }) {
  return {
    ...(bearer ? { authorization: `Bearer ${bearer}` } : { 'x-api-key': apiKey }),
    'anthropic-version': '2026-10-21',
    'user-agent': 'token-usage-dashboard/1.0',
  };
}

async function paginate(path, params, { credential, fetchImpl }) {
  const buckets = [];
  let page;
  for (let i = 0; i < MAX_PAGES; i++) {
    const query = new URLSearchParams();
    for (const [name, value] of params) query.append(name, value);
    if (page) query.set('page', page);

    const body = await getJson(`${BASE}${path}?${query}`, { headers: headers(credential), fetchImpl });
    buckets.push(...(body.data ?? []));
    if (!body.has_more || !body.next_page) break;
    page = body.next_page;
  }
  return buckets;
}

/** Turn usage report buckets into per-day, per-model rows. */
export function normalizeUsage(buckets) {
  const rows = new Map();
  for (const bucket of buckets) {
    const date = bucket.starting_at.slice(0, 10);
    for (const r of bucket.results ?? []) {
      const model = r.model ?? 'unknown';
      const id = `${date}|${model}`;
      const row = rows.get(id) ?? {
        date,
        model,
        input: 0,
        cache_write: 0,
        cache_read: 0,
        output: 0,
        requests: 0,
        web_search: 0,
      };
      row.input += r.uncached_input_tokens ?? 0;
      row.cache_write += (r.cache_creation?.ephemeral_5m_input_tokens ?? 0) + (r.cache_creation?.ephemeral_1h_input_tokens ?? 0);
      row.cache_read += r.cache_read_input_tokens ?? 0;
      row.output += r.output_tokens ?? 0;
      row.web_search += r.server_tool_use?.web_search_requests ?? 0;
      rows.set(id, row);
    }
  }
  return [...rows.values()];
}

/** Cost report buckets -> [{date, usd}]. Amounts arrive as decimal strings in cents. */
export function normalizeCost(buckets) {
  const byDay = new Map();
  for (const bucket of buckets) {
    const date = bucket.starting_at.slice(0, 10);
    const cents = (bucket.results ?? []).reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
    byDay.set(date, (byDay.get(date) ?? 0) + cents / 100);
  }
  return [...byDay].map(([date, usd]) => ({ date, usd: Math.round(usd * 10000) / 10000 }));
}

/**
 * Fetch usage from `since` (UTC midnight) through now.
 * @returns {Promise<{usage: object[], cost: object[], warnings: string[]}>}
 */
export async function fetchAnthropic({ key, credential = { apiKey: key }, since, now = new Date(), fetchImpl = fetch }) {
  const today = startOfUTCDay(now);
  const ctx = { credential, fetchImpl };
  const buckets = [];
  const warnings = [];

  if (since < today) {
    buckets.push(
      ...(await paginate(
        '/usage_report/messages',
        [
          ['starting_at', since.toISOString()],
          ['ending_at', today.toISOString()],
          ['bucket_width', '1d'],
          ['group_by[]', 'model'],
          ['limit', '31'],
        ],
        ctx,
      )),
    );
  }

  // Today so far, in hourly buckets (each appears once its hour has ended).
  buckets.push(
    ...(await paginate(
      '/usage_report/messages',
      [
        ['starting_at', today.toISOString()],
        ['bucket_width', '1h'],
        ['group_by[]', 'model'],
        ['limit', '24'],
      ],
      ctx,
    )),
  );

  let cost = [];
  if (since < today) {
    try {
      const costBuckets = await paginate(
        '/cost_report',
        [
          ['starting_at', since.toISOString()],
          ['ending_at', today.toISOString()],
          ['limit', '31'],
        ],
        ctx,
      );
      cost = normalizeCost(costBuckets);
    } catch (err) {
      warnings.push(`cost report unavailable (${err.message})`);
    }
  }

  // normalizeUsage keys rows by the bucket's UTC date, so today's hourly buckets sum into one day.
  return { usage: normalizeUsage(buckets), cost, warnings };
}
