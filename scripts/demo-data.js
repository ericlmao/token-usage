#!/usr/bin/env node
// Writes a fake snapshot so the dashboard can be previewed without any API keys.
//   node scripts/demo-data.js [--out site/api/usage.json]

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { addDays, dayString, startOfUTCDay } from '../src/util.js';

const { values: args } = parseArgs({ options: { out: { type: 'string', default: 'site/api/usage.json' } } });

let seed = 42;
const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;

const accounts = [
  { id: 'anthropic-personal', provider: 'anthropic', label: 'Anthropic · Personal', models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'], scale: 1 },
  { id: 'anthropic-work', provider: 'anthropic', label: 'Anthropic · Work', models: ['claude-opus-5-5', 'claude-fable-5-2'], scale: 1.6 },
  { id: 'openai-default', provider: 'openai', label: 'OpenAI', models: ['gpt-5.2', 'gpt-5.2-mini'], scale: 0.4 },
];

const now = new Date();
const today = startOfUTCDay(now);

const snapshot = {
  version: 1,
  generated_at: now.toISOString(),
  history_start: dayString(addDays(today, -364)),
  refresh_minutes: 5,
  accounts: accounts.map((acct, index) => {
    const usage = [];
    const cost = [];
    for (let d = 364; d >= 0; d--) {
      const date = addDays(today, -d);
      const weekday = date.getUTCDay();
      const active = d < 120 + index * 40 && rand() > (weekday === 0 || weekday === 6 ? 0.6 : 0.2);
      if (!active) continue;
      let dayCost = 0;
      for (const [m, model] of acct.models.entries()) {
        if (rand() < 0.3 * m) continue;
        const intensity = acct.scale * (0.2 + rand() * rand() * 3) / (m + 1);
        const row = {
          date: dayString(date),
          model,
          input: Math.round(intensity * 180_000),
          cache_write: Math.round(intensity * 900_000),
          cache_read: Math.round(intensity * 9_000_000),
          output: Math.round(intensity * 120_000),
          requests: acct.provider === 'openai' ? Math.round(intensity * 400) : 0,
          web_search: 0,
        };
        usage.push(row);
        dayCost += (row.input * 4 + row.cache_write * 5 + row.cache_read * 0.4 + row.output * 20) / 1e6;
      }
      if (d > 0) cost.push({ date: dayString(date), usd: Math.round(dayCost * 100) / 100 });
    }
    return {
      id: acct.id,
      provider: acct.provider,
      label: acct.label,
      status: index === 2 ? 'error' : 'ok',
      error: index === 2 ? 'HTTP 401: invalid admin key (demo)' : null,
      warnings: [],
      last_success_at: index === 2 ? addDays(now, -1).toISOString() : now.toISOString(),
      usage,
      cost,
    };
  }),
};

const out = resolve(args.out);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(snapshot));
console.log(`Wrote demo snapshot to ${out}`);
