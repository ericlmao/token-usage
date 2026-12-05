// Small shared helpers: dates, HTTP with retries, error types.

export const DAY_MS = 24 * 60 * 60 * 1000;

/** UTC midnight of the given date. */
export function startOfUTCDay(date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

/** YYYY-MM-DD in UTC. */
export function dayString(date) {
  return date.toISOString().slice(0, 10);
}

export function addDays(date, days) {
  return new Date(date.getTime() + days * DAY_MS);
}

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

const RETRYABLE = new Set([408, 409, 429, 500, 502, 503, 504, 529]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * GET a JSON document, retrying rate limits and server errors.
 * Error messages carry the HTTP status and the API's own error text, never request headers,
 * so they are safe to publish in the snapshot.
 */
export async function getJson(url, { headers = {}, fetchImpl = fetch, retries = 3, timeoutMs = 30_000 } = {}) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      if (attempt < retries) {
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      throw new Error(`network error: ${err.message}`);
    }

    if (res.ok) return res.json();

    if (RETRYABLE.has(res.status) && attempt < retries) {
      const retryAfter = Number(res.headers.get('retry-after'));
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 30) * 1000 : 1000 * 2 ** attempt);
      continue;
    }

    let detail = '';
    try {
      const body = await res.json();
      detail = body?.error?.message ?? body?.message ?? '';
    } catch {
      // Body was not JSON; the status code is enough.
    }
    throw new HttpError(res.status, `HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
  }
}
