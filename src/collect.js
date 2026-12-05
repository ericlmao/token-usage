// Builds a usage snapshot for every configured account.
//
// Each run only re-fetches the last few days and keeps older days from the previous snapshot,
// so polling every five minutes stays cheap. An account with no previous data gets a full
// backfill from `historyStart` (lifetime by default: the Anthropic and OpenAI usage reports
// have no date floor).

import { discoverAccounts } from './config.js';
import { fetchAnthropic } from './providers/anthropic.js';
import { fetchOpenAI } from './providers/openai.js';
import { addDays, dayString, startOfUTCDay } from './util.js';
import { resolveCredential } from './wif.js';

export const SNAPSHOT_VERSION = 1;
export const DEFAULT_HISTORY_START = '2023-01-01';

const FETCHERS = {
  anthropic: fetchAnthropic,
  openai: fetchOpenAI,
};

const byDateThenModel = (a, b) => a.date.localeCompare(b.date) || (a.model ?? '').localeCompare(b.model ?? '');

/** Keep previous rows before `fromDate`, take fresh rows from `fromDate` on, drop rows before `floorDate`. */
export function mergeRows(previousRows = [], freshRows = [], fromDate, floorDate) {
  return [
    ...previousRows.filter((row) => row.date < fromDate && row.date >= floorDate),
    ...freshRows.filter((row) => row.date >= floorDate),
  ].sort(byDateThenModel);
}

/**
 * @param {object} options
 * @param {object} [options.env]          environment holding *_ADMIN_KEY variables
 * @param {object} [options.previous]     last published snapshot, if any
 * @param {Date}   [options.now]
 * @param {string} [options.historyStart] first day (YYYY-MM-DD) to backfill and keep
 * @param {number} [options.refreshDays]  how many recent days to re-fetch on each run
 * @param {boolean}[options.full]         ignore the previous snapshot and backfill everything
 */
export async function collect({
  env = process.env,
  previous = null,
  now = new Date(),
  historyStart = DEFAULT_HISTORY_START,
  refreshDays = 3,
  full = false,
  fetchImpl = fetch,
  fetchers = FETCHERS,
} = {}) {
  const accounts = discoverAccounts(env);
  const today = startOfUTCDay(now);
  const floor = new Date(`${historyStart}T00:00:00Z`);
  if (Number.isNaN(floor.getTime()) || floor > today) throw new Error(`invalid history start: ${historyStart}`);
  const floorDate = dayString(floor);
  const previousById = new Map((previous?.version === SNAPSHOT_VERSION ? previous.accounts : []).map((a) => [a.id, a]));

  const results = await Promise.all(
    accounts.map(async (account) => {
      const prev = previousById.get(account.id);
      const incremental = !full && Boolean(prev?.last_success_at);
      const since = incremental ? addDays(today, -(refreshDays - 1)) : floor;
      const sinceDate = dayString(since);
      const base = { id: account.id, provider: account.provider, label: account.label };

      try {
        const credential = await resolveCredential(account, { env, fetchImpl });
        const fetched = await fetchers[account.provider]({ key: account.key, credential, since, now, fetchImpl });
        return {
          ...base,
          status: 'ok',
          error: null,
          warnings: fetched.warnings,
          last_success_at: now.toISOString(),
          usage: mergeRows(incremental ? prev.usage : [], fetched.usage, sinceDate, floorDate),
          cost: mergeRows(incremental ? prev.cost : [], fetched.cost, sinceDate, floorDate),
        };
      } catch (err) {
        // Keep showing the last good data, flagged with the error.
        return {
          ...base,
          status: 'error',
          error: err.message,
          warnings: [],
          last_success_at: prev?.last_success_at ?? null,
          usage: mergeRows(prev?.usage, [], '9999-12-31', floorDate),
          cost: mergeRows(prev?.cost, [], '9999-12-31', floorDate),
        };
      }
    }),
  );

  return {
    version: SNAPSHOT_VERSION,
    generated_at: now.toISOString(),
    history_start: floorDate,
    refresh_minutes: 5,
    accounts: results,
  };
}
