#!/usr/bin/env node
// Fetches usage for every configured account and writes the static API file.
//
//   node scripts/fetch.js [--out site/api/usage.json] [--previous <url-or-path>] [--full] [--since 2023-01-01]
//
// Keys come from *_ADMIN_KEY env vars (or a local .env file). Claude Code imports committed under
// data/claude-code/ (see scripts/claude-code.js) are added as extra accounts. See README.md.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { loadImports } from '../src/claude-code.js';
import { collect, DEFAULT_HISTORY_START } from '../src/collect.js';
import { discoverAccounts } from '../src/config.js';

try {
  process.loadEnvFile();
} catch {
  // No .env file; rely on the real environment.
}

const { values: args } = parseArgs({
  options: {
    out: { type: 'string', default: 'site/api/usage.json' },
    previous: { type: 'string' },
    full: { type: 'boolean', default: false },
    since: { type: 'string', default: process.env.HISTORY_START || DEFAULT_HISTORY_START },
    local: { type: 'string', default: 'data/claude-code' },
  },
});

const outPath = resolve(args.out);

async function loadPrevious(source) {
  if (!source) return null;
  try {
    if (/^https?:\/\//.test(source)) {
      const url = new URL(source);
      url.searchParams.set('t', Date.now()); // skip the Pages CDN cache
      const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) {
        console.log(`No previous snapshot at ${source} (HTTP ${res.status}); doing a full backfill.`);
        return null;
      }
      return await res.json();
    }
    return existsSync(source) ? JSON.parse(readFileSync(source, 'utf8')) : null;
  } catch (err) {
    console.log(`Could not read previous snapshot (${err.message}); doing a full backfill.`);
    return null;
  }
}

const local = loadImports(resolve(args.local));
const accounts = discoverAccounts();
if (accounts.length === 0 && local.length === 0) {
  console.log('::warning::No accounts configured. Add an ANTHROPIC_ADMIN_KEY or OPENAI_ADMIN_KEY secret (see README).');
} else {
  console.log(`Accounts: ${[...accounts.map((a) => a.id), ...local.map((a) => a.id)].join(', ')}`);
}

const previous = await loadPrevious(args.previous ?? process.env.PREVIOUS_SNAPSHOT_URL ?? outPath);
const snapshot = await collect({
  previous,
  full: args.full,
  historyStart: args.since,
  local,
});

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(snapshot));

for (const account of snapshot.accounts) {
  const days = new Set(account.usage.map((r) => r.date)).size;
  if (account.status === 'ok') {
    console.log(`✓ ${account.id}: ${account.usage.length} rows over ${days} days`);
  } else {
    console.log(`::warning::${account.id} failed: ${account.error}`);
  }
  for (const warning of account.warnings) console.log(`::notice::${account.id}: ${warning}`);
}
console.log(`Wrote ${outPath}`);
