#!/usr/bin/env node
// Imports Claude Code usage from this machine's local transcripts into data/claude-code/<name>.json,
// which the GitHub workflow publishes as an extra account. Run it on each machine you use Claude Code on.
//
//   node scripts/claude-code.js [--name macbook] [--dir ~/.claude/projects ...] [--push]
//
// --push commits and pushes the updated file so the next deploy includes it. Only per-day, per-model
// token counts leave the machine: no prompts, file paths or project names.

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { mergeImported, readImport, scanTranscripts } from '../src/claude-code.js';

const { values: args } = parseArgs({
  options: {
    name: { type: 'string', default: 'local' },
    label: { type: 'string' },
    dir: { type: 'string', multiple: true },
    'out-dir': { type: 'string', default: 'data/claude-code' },
    push: { type: 'boolean', default: false },
  },
});

const slug = args.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'local';
const configDirs = [process.env.CLAUDE_CONFIG_DIR, join(homedir(), '.claude')].filter(Boolean);
const dirs = args.dir?.length ? args.dir.map((d) => resolve(d.replace(/^~(?=$|\/)/, homedir()))) : [...new Set(configDirs.map((d) => join(d, 'projects')))];
const outPath = resolve(args['out-dir'], `${slug}.json`);

const cachePath = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'token-usage', `claude-code-${slug}.json`);
const scan = await scanTranscripts(dirs, { cachePath });
const previous = readImport(outPath);
const usage = mergeImported(previous?.usage, scan.usage);
const now = new Date().toISOString();

const account = {
  id: `claude-code-${slug}`,
  provider: 'claude-code',
  label: args.label ?? previous?.label ?? (slug === 'local' ? 'Claude Code' : `Claude Code · ${args.name}`),
  status: 'ok',
  error: null,
  warnings: [],
  last_success_at: now,
  usage,
  cost: [],
};

const changed = JSON.stringify(previous?.usage ?? []) !== JSON.stringify(usage);
if (changed || !previous) {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(account, null, 1)}\n`);
}

// A /stats-style summary.
const sum = (r) => r.input + r.cache_write + r.cache_read + r.output;
const days = [...new Set(usage.map((r) => r.date))].sort();
const byModel = new Map();
for (const r of usage) byModel.set(r.model, (byModel.get(r.model) ?? 0) + sum(r));
const top = [...byModel].sort((a, b) => b[1] - a[1])[0];
const fmt = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
console.log(`Scanned ${scan.files} transcript files (${scan.reread} re-read, ${scan.messages} messages) in ${dirs.join(', ')}`);
console.log(`Lifetime: ${fmt.format(usage.reduce((t, r) => t + sum(r), 0))} tokens, ${fmt.format(usage.reduce((t, r) => t + r.output, 0))} output, ${days.length} active days${days.length ? ` since ${days[0]}` : ''}${top ? `, top model ${top[0]}` : ''}`);
console.log(changed || !previous ? `Wrote ${outPath}` : `No changes in ${outPath}`);

if (args.push && (changed || !previous)) {
  const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dirname(outPath), encoding: 'utf8' }).trim();
  const git = (...cmd) => execFileSync('git', cmd, { cwd: repo, stdio: 'inherit' });
  git('add', relative(repo, outPath));
  git('commit', '-m', `Update Claude Code usage (${slug})`);
  git('pull', '--rebase', '--quiet');
  git('push', '--quiet');
  console.log('Pushed; the next deploy will include it.');
}
