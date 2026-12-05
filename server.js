#!/usr/bin/env node
// Self-hosted mode: serves the dashboard plus a live JSON endpoint, refreshed every 5 minutes.
//
//   node server.js            -> http://localhost:8787
//   GET /api/usage(.json)     -> current snapshot
//   GET /healthz              -> {"ok":true}

import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { loadImports } from './src/claude-code.js';
import { collect } from './src/collect.js';

try {
  process.loadEnvFile();
} catch {
  // No .env file; rely on the real environment.
}

const PORT = Number(process.env.PORT) || 8787;
const REFRESH_MS = (Number(process.env.REFRESH_MINUTES) || 5) * 60 * 1000;
const SITE = resolve('site');
const CACHE_FILE = join(SITE, 'api', 'usage.json');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

let snapshot = existsSync(CACHE_FILE) ? JSON.parse(readFileSync(CACHE_FILE, 'utf8')) : null;
let refreshing = null;

async function refresh() {
  refreshing ??= collect({ previous: snapshot, historyStart: process.env.HISTORY_START || undefined, local: loadImports(resolve('data/claude-code')) })
    .then((next) => {
      snapshot = next;
      const failed = next.accounts.filter((a) => a.status !== 'ok').map((a) => a.id);
      console.log(`[${next.generated_at}] refreshed ${next.accounts.length} account(s)${failed.length ? `, failed: ${failed.join(', ')}` : ''}`);
    })
    .catch((err) => console.error('refresh failed:', err))
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

function send(res, status, body, type) {
  res.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-store',
    'access-control-allow-origin': '*',
  });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');

  if (pathname === '/healthz') return send(res, 200, '{"ok":true}', TYPES['.json']);

  if (pathname === '/api/usage' || pathname === '/api/usage.json') {
    if (!snapshot) await refresh();
    return send(res, 200, JSON.stringify(snapshot), TYPES['.json']);
  }

  const file = normalize(join(SITE, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(SITE + sep)) return send(res, 403, 'Forbidden', 'text/plain');
  try {
    send(res, 200, await readFile(file), TYPES[extname(file)] ?? 'application/octet-stream');
  } catch {
    send(res, 404, 'Not found', 'text/plain');
  }
});

server.listen(PORT, () => console.log(`Token usage dashboard on http://localhost:${PORT}`));
refresh();
setInterval(refresh, REFRESH_MS).unref?.();
