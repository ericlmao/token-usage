# Token Usage

A small dashboard and JSON API for AI token usage, in the style of the Cursor and T3 Code usage pages.
It reads the official organization usage reports from **Anthropic** and **OpenAI**, plus **Claude Code**
usage from local session transcripts (which covers Pro/Max subscription use). It supports any number of
accounts, keeps lifetime history, refreshes about every 5 minutes, and is published with GitHub Pages.

- **Dashboard:** an all-time card (lifetime tokens, active days, longest streak, top model, cost), stat
  tiles for the selected range, stacked bars by token type / model / account (daily, weekly for 1y,
  monthly for all time), a year-long activity heatmap, per-model and per-account tables.
  Views are shareable: `#range=all&by=model&account=anthropic-work`.
- **API:** `api/usage.json` on the Pages site (static, regenerated every run), or a live
  `GET /api/usage` when you self-host with `server.js`.
- **Zero dependencies:** Node 22+, plain HTML/CSS/JS.

## How it works

```
GitHub Actions (cron */5)                         GitHub Pages
┌───────────────────────────────┐                ┌──────────────────────────┐
│ scripts/fetch.js              │   deploy       │ index.html  (dashboard)  │
│  - reads *_ADMIN_KEY secrets  │ ─────────────▶ │ api/usage.json (the API) │
│  - pulls last 3 days + today  │                └──────────────────────────┘
│  - merges with the previously │                         ▲
│    published api/usage.json   │ ◀───────────────────────┘ previous snapshot
└───────────────────────────────┘
```

API keys exist only as encrypted repository secrets inside the workflow run. The published JSON
holds token counts, model names, costs and account labels, never keys.

Each run re-fetches only the last three days (plus today's hourly buckets) and keeps older days from
the previously published snapshot, so a 5-minute schedule stays cheap. A new account, or a run with
**Run workflow → full**, backfills its **lifetime** history: the Anthropic and OpenAI usage reports have
no date floor, so the backfill starts at `HISTORY_START` (default `2023-01-01`) and empty days cost nothing.

## Setup

1. **Create admin keys.** These reporting endpoints need organization admin keys, not normal API keys.
   - Anthropic: Claude Console → Settings → Admin keys (`sk-ant-admin01-…`). Individual accounts must
     first set up an organization; the Admin API is not available on the claude.ai Team plan.
   - OpenAI: Platform → Settings → Organization → Admin keys (`sk-admin-…`).
2. **Add them as repository secrets** (Settings → Secrets and variables → Actions):

   | Secret name | Holds |
   | --- | --- |
   | `ANTHROPIC_ADMIN_KEY` | your main Anthropic org's admin key |
   | `OPENAI_ADMIN_KEY` | your main OpenAI org's admin key |
   | `ADMIN_KEYS` | any further accounts, one `NAME=key` per line |

   `ADMIN_KEYS` example (the suffix becomes the account name, e.g. "Anthropic · Work"):

   ```
   ANTHROPIC_ADMIN_KEY_WORK=sk-ant-admin01-...
   ANTHROPIC_ADMIN_KEY_SIDE_PROJECT=sk-ant-admin01-...
   OPENAI_ADMIN_KEY_CLIENT=sk-admin-...
   ```

   With the CLI: `gh secret set ANTHROPIC_ADMIN_KEY`, or `gh secret set ADMIN_KEYS < keys.txt`.

   You can also give each account its own secret (e.g. `ANTHROPIC_ADMIN_KEY_PRIMARY`), but then add a
   matching line to the `env:` block of `.github/workflows/update.yml`. The workflow has to name each
   secret: GitHub holds runs for approval when a workflow reads every secret at once with `toJSON(secrets)`.
3. **Optional repository variables:** `ACCOUNT_LABELS` (e.g. `anthropic-default=Personal,anthropic-work=Acme`)
   and `HISTORY_START` (default `2023-01-01`).
4. **Enable Pages:** Settings → Pages → Source: **GitHub Actions**.
5. Run **Actions → Update usage and deploy → Run workflow** once, or wait for the next scheduled run.

## Claude Code (subscription usage, lifetime stats)

Claude Code's own usage stats come from the session transcripts it writes to `~/.claude/projects`.
Those include Pro/Max subscription usage, which no admin API reports. `scripts/claude-code.js` reads them
the same way and commits a per-day, per-model summary to `data/claude-code/<name>.json`; the workflow
publishes each file as an extra account. Only token counts leave the machine: no prompts, paths or
project names.

```bash
git clone https://github.com/<you>/token-usage && cd token-usage
node scripts/claude-code.js --name macbook --push      # scan, commit, push
```

- Run it on every machine you use Claude Code on, each with its own `--name`.
- Add `--dir <path>` (repeatable) for other config dirs; `CLAUDE_CONFIG_DIR` is picked up automatically.
- The first scan reads every transcript (several GB can take a few minutes); later runs only re-read
  changed files, using a cache in `~/.cache/token-usage/`.
- To keep it current, schedule it, e.g. hourly with cron:
  `0 * * * * cd ~/token-usage && /usr/local/bin/node scripts/claude-code.js --name macbook --push`
- **Lifetime caveat:** Claude Code deletes transcripts older than `cleanupPeriodDays` (30 by default).
  The import keeps every day it has seen, so history builds up from the first run on, but days deleted
  before then can't be recovered. Raise the limit in `~/.claude/settings.json` (e.g.
  `"cleanupPeriodDays": 3650`) to keep transcripts longer.

## The API

`GET https://<user>.github.io/<repo>/api/usage.json`

```jsonc
{
  "version": 1,
  "generated_at": "2026-12-05T23:10:00.000Z",
  "history_start": "2023-01-01",
  "refresh_minutes": 5,
  "accounts": [
    {
      "id": "anthropic-work",
      "provider": "anthropic",            // "anthropic" | "openai" | "claude-code"
      "label": "Anthropic · Work",
      "status": "ok",                     // "ok" | "error" (last good data is kept on error)
      "error": null,
      "warnings": [],
      "last_success_at": "2026-12-05T23:10:00.000Z",
      "usage": [
        // one row per UTC day per model
        { "date": "2026-12-05", "model": "claude-opus-5-5", "input": 12000, "cache_write": 80000,
          "cache_read": 950000, "output": 9100, "requests": 0, "web_search": 0 }
      ],
      "cost": [ { "date": "2026-12-04", "usd": 12.34 } ]
    }
  ]
}
```

Token fields: `input` is uncached input, `cache_write` is cache creation (Anthropic 5m + 1h, OpenAI
cache writes), `cache_read` is cached input, `output` is output tokens. `requests` (model calls) is only
reported by OpenAI and Claude Code imports.

## Freshness and limits

- GitHub runs `*/5` schedules on a best-effort basis, so runs can start late. GitHub also pauses
  scheduled workflows in public repos after 60 days without repository activity; re-enable them on
  the Actions tab.
- Anthropic usage data lags about 30 minutes, and hourly buckets appear only after the hour ends.
  Cost data from both providers is daily and stops at the last UTC midnight.
- All dates are UTC.
- GitHub Pages sites are public. Anyone with the URL can see the usage numbers and account labels.
  Self-host with `server.js` if that's a problem.

## Local use / self-hosting

```bash
cp .env.example .env      # add your admin keys
npm run fetch             # writes site/api/usage.json (includes data/claude-code/*.json)
npm run claude-code       # import this machine's Claude Code transcripts
npm run serve             # http://localhost:8787, live /api/usage, refreshes every 5 min
npm run demo              # fake data, to preview the dashboard without keys
npm test
```

`server.js` serves the same dashboard plus `GET /api/usage` (CORS enabled) and `GET /healthz`.
Set `PORT` and `REFRESH_MINUTES` to change its defaults.
