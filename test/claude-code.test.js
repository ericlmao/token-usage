import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadImports, mergeImported, parseLine, scanTranscripts } from '../src/claude-code.js';

const assistant = (id, model, timestamp, usage) =>
  JSON.stringify({ type: 'assistant', timestamp, requestId: `req_${id}`, message: { id, model, usage, content: [{ type: 'text', text: 'hi' }] } });

const usage = (n) => ({ input_tokens: n, cache_creation_input_tokens: 10 * n, cache_read_input_tokens: 100 * n, output_tokens: 2 * n, server_tool_use: { web_search_requests: 0 } });

test('parseLine ignores non-assistant, synthetic, and malformed lines', () => {
  assert.equal(parseLine(JSON.stringify({ type: 'user', message: { usage: {} } })), null);
  assert.equal(parseLine(assistant('m1', '<synthetic>', '2026-01-01T00:00:00Z', usage(1))), null);
  assert.equal(parseLine('{"type":"assistant","usage":{ broken'), null);
  assert.equal(parseLine(assistant('m1', 'claude-opus-5-5', '2026-01-01T10:00:00Z', usage(1))).output, 2);
});

test('scanTranscripts de-duplicates messages across content blocks and files, and caches per file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cc-test-'));
  try {
    const a = join(dir, 'proj', 'a.jsonl');
    const b = join(dir, 'proj', 'sub', 'b.jsonl');
    const cachePath = join(dir, 'cache.json');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(dir, 'proj', 'sub'), { recursive: true });
    writeFileSync(a, [assistant('m1', 'claude-opus-5-5', '2026-01-01T10:00:00Z', usage(1)), assistant('m1', 'claude-opus-5-5', '2026-01-01T10:00:01Z', usage(1)), JSON.stringify({ type: 'user' })].join('\n'));
    // A resumed session repeats m1 in a new file.
    writeFileSync(b, [assistant('m1', 'claude-opus-5-5', '2026-01-01T10:00:00Z', usage(1)), assistant('m2', 'claude-opus-5-5', '2026-01-02T10:00:00Z', usage(5))].join('\n'));

    const first = await scanTranscripts([join(dir, 'proj')], { cachePath });
    assert.equal(first.files, 2);
    assert.equal(first.reread, 2);
    assert.equal(first.messages, 2);
    assert.deepEqual(first.usage.find((r) => r.date === '2026-01-01'), { date: '2026-01-01', model: 'claude-opus-5-5', input: 1, cache_write: 10, cache_read: 100, output: 2, requests: 1, web_search: 0 });

    appendFileSync(b, `\n${assistant('m3', 'claude-sonnet-5-5', '2026-01-02T11:00:00Z', usage(2))}`);
    utimesSync(b, new Date(), new Date(Date.now() + 5000));
    const second = await scanTranscripts([join(dir, 'proj')], { cachePath });
    assert.equal(second.reread, 1, 'only the changed file is re-read');
    assert.equal(second.messages, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeImported keeps the larger count when old transcripts were cleaned up', () => {
  const old = [
    { date: '2026-01-01', model: 'm', input: 5, cache_write: 0, cache_read: 0, output: 5 },
    { date: '2026-01-02', model: 'm', input: 1, cache_write: 0, cache_read: 0, output: 1 },
  ];
  const fresh = [
    { date: '2026-01-02', model: 'm', input: 3, cache_write: 0, cache_read: 0, output: 3 },
    { date: '2026-01-03', model: 'm', input: 1, cache_write: 0, cache_read: 0, output: 1 },
  ];
  assert.deepEqual(
    mergeImported(old, fresh).map((r) => [r.date, r.output]),
    [
      ['2026-01-01', 5],
      ['2026-01-02', 3],
      ['2026-01-03', 1],
    ],
  );
});

test('loadImports reads valid account files and skips junk', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cc-imports-'));
  try {
    writeFileSync(join(dir, 'a.json'), JSON.stringify({ id: 'claude-code-a', usage: [] }));
    writeFileSync(join(dir, 'b.json'), 'not json');
    writeFileSync(join(dir, 'c.txt'), '{}');
    assert.deepEqual(loadImports(dir).map((a) => a.id), ['claude-code-a']);
    assert.deepEqual(loadImports(join(dir, 'missing')), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
