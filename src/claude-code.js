// Reads Claude Code's local session transcripts (~/.claude/projects/**/*.jsonl), the same data its
// own usage stats come from. This covers subscription (Pro/Max) usage, which no admin API reports.
//
// Each assistant message carries the API `usage` block. Claude Code writes one line per content
// block, all repeating the same usage, so messages are de-duplicated by message id.

import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

const total = (r) => r.input + r.cache_write + r.cache_read + r.output;

export function findTranscripts(dirs) {
  const files = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) files.push(path);
    }
  };
  for (const dir of dirs) if (existsSync(dir)) walk(dir);
  return files;
}

/** Parse one transcript line; returns a usage record or null. */
export function parseLine(line) {
  // Cheap pre-filter: transcripts are mostly large tool-result lines that never need parsing.
  if (!line.includes('"type":"assistant"') || !line.includes('"usage":{')) return null;
  let entry;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  const message = entry?.message;
  const usage = message?.usage;
  if (entry.type !== 'assistant' || !usage || !message.model || message.model === '<synthetic>' || !entry.timestamp) return null;
  return {
    id: message.id ?? entry.requestId ?? entry.uuid,
    date: entry.timestamp.slice(0, 10),
    model: message.model,
    input: usage.input_tokens ?? 0,
    cache_write: usage.cache_creation_input_tokens ?? 0,
    cache_read: usage.cache_read_input_tokens ?? 0,
    output: usage.output_tokens ?? 0,
    web_search: usage.server_tool_use?.web_search_requests ?? 0,
  };
}

async function readRecords(file) {
  const records = [];
  const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of lines) {
    const r = parseLine(line);
    if (r) records.push([r.id, r.date, r.model, r.input, r.cache_write, r.cache_read, r.output, r.web_search]);
  }
  return records;
}

/**
 * Aggregate every transcript into per-day, per-model rows.
 * With `cachePath`, per-file results are cached by size + mtime, so later runs only re-read
 * transcripts that changed (a full scan of several GB can take minutes).
 */
export async function scanTranscripts(dirs, { cachePath } = {}) {
  let cache = {};
  if (cachePath) {
    try {
      cache = JSON.parse(readFileSync(cachePath, 'utf8'));
    } catch {
      cache = {};
    }
  }
  const nextCache = {};
  const seen = new Set();
  const rows = new Map();
  const files = findTranscripts(dirs);
  let reread = 0;

  for (const file of files) {
    let stat;
    try {
      stat = statSync(file);
    } catch {
      continue;
    }
    const cached = cache[file];
    let records;
    if (cached && cached.size === stat.size && cached.mtime === stat.mtimeMs) {
      records = cached.records;
    } else {
      records = await readRecords(file);
      reread++;
    }
    nextCache[file] = { size: stat.size, mtime: stat.mtimeMs, records };

    for (const [id, date, model, input, cacheWrite, cacheRead, output, webSearch] of records) {
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      const key = `${date}|${model}`;
      const row = rows.get(key) ?? { date, model, input: 0, cache_write: 0, cache_read: 0, output: 0, requests: 0, web_search: 0 };
      row.input += input;
      row.cache_write += cacheWrite;
      row.cache_read += cacheRead;
      row.output += output;
      row.web_search += webSearch;
      row.requests += 1;
      rows.set(key, row);
    }
  }

  if (cachePath) {
    mkdirSync(dirname(cachePath), { recursive: true });
    writeFileSync(cachePath, JSON.stringify(nextCache));
  }
  return { files: files.length, reread, messages: seen.size, usage: [...rows.values()] };
}

/**
 * Merge fresh rows into previously imported ones. Claude Code deletes old transcripts
 * (cleanupPeriodDays, 30 by default), so a day that shrank or vanished keeps its larger earlier count.
 * That is what lets the import build up lifetime history beyond the cleanup window.
 */
export function mergeImported(previousRows = [], freshRows = []) {
  const merged = new Map(previousRows.map((r) => [`${r.date}|${r.model}`, r]));
  for (const row of freshRows) {
    const key = `${row.date}|${row.model}`;
    const old = merged.get(key);
    if (!old || total(row) >= total(old)) merged.set(key, row);
  }
  return [...merged.values()].sort((a, b) => a.date.localeCompare(b.date) || a.model.localeCompare(b.model));
}

export function readImport(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

/** Every committed import in `dir` (data/claude-code by default), as snapshot accounts. */
export function loadImports(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => readImport(join(dir, name)))
    .filter((account) => account?.id && Array.isArray(account.usage));
}
