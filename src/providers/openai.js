// OpenAI organization usage (completions) + costs.
// Docs: https://platform.openai.com/docs/api-reference/usage
// Requires an organization admin key (sk-admin-...).

import { dayString, getJson } from '../util.js';

const BASE = 'https://api.openai.com/v1/organization';
const MAX_PAGES = 60;

async function paginate(path, params, { key, fetchImpl }) {
  const buckets = [];
  let page;
  for (let i = 0; i < MAX_PAGES; i++) {
    const query = new URLSearchParams(params);
    if (page) query.set('page', page);

    const body = await getJson(`${BASE}${path}?${query}`, {
      headers: { authorization: `Bearer ${key}`, 'user-agent': 'token-usage-dashboard/1.0' },
      fetchImpl,
    });
    buckets.push(...(body.data ?? []));
    if (!body.has_more || !body.next_page) break;
    page = body.next_page;
  }
  return buckets;
}

const bucketDate = (bucket) => dayString(new Date(bucket.start_time * 1000));

export function normalizeUsage(buckets) {
  const rows = new Map();
  for (const bucket of buckets) {
    const date = bucketDate(bucket);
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
      const cached = r.input_cached_tokens ?? 0;
      row.input += r.input_uncached_tokens ?? Math.max(0, (r.input_tokens ?? 0) - cached);
      row.cache_write += r.input_cache_write_tokens ?? 0;
      row.cache_read += cached;
      row.output += r.output_tokens ?? 0;
      row.requests += r.num_model_requests ?? 0;
      rows.set(id, row);
    }
  }
  return [...rows.values()];
}

export function normalizeCost(buckets) {
  const byDay = new Map();
  for (const bucket of buckets) {
    const date = bucketDate(bucket);
    const usd = (bucket.results ?? []).reduce((sum, r) => sum + (Number(r.amount?.value) || 0), 0);
    byDay.set(date, (byDay.get(date) ?? 0) + usd);
  }
  return [...byDay].map(([date, usd]) => ({ date, usd: Math.round(usd * 10000) / 10000 }));
}

export async function fetchOpenAI({ key, credential = { apiKey: key }, since, now = new Date(), fetchImpl = fetch }) {
  const ctx = { key: credential.apiKey, fetchImpl };
  const range = {
    start_time: String(Math.floor(since.getTime() / 1000)),
    end_time: String(Math.floor(now.getTime() / 1000)),
    bucket_width: '1d',
    limit: '31',
  };
  const warnings = [];

  const usage = normalizeUsage(await paginate('/usage/completions', { ...range, group_by: 'model' }, ctx));

  let cost = [];
  try {
    cost = normalizeCost(await paginate('/costs', range, ctx));
  } catch (err) {
    warnings.push(`costs unavailable (${err.message})`);
  }

  return { usage, cost, warnings };
}
