# Token Usage

A small dashboard and JSON API for AI token usage, in the style of the Cursor and T3 Code usage pages.
It reads the official organization usage reports from **Anthropic** and **OpenAI**, supports any number
of accounts, refreshes about every 5 minutes, and is published with GitHub Pages.

- **Dashboard:** stat tiles (total tokens, output, cache hit rate, cost), daily stacked bars by token
  type / model / account, a year-long activity heatmap, per-model and per-account tables.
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
**Run workflow → full**, backfills the whole history (365 days by default).

## Setup

1. **Create admin keys.** These reporting endpoints need organization admin keys, not normal API keys.
   - Anthropic: Claude Console → Settings → Admin keys (`sk-ant-admin01-…`). Individual accounts must
     first set up an organization; the Admin API is not available on the claude.ai Team plan.
   - OpenAI: Platform → Settings → Organization → Admin keys (`sk-admin-…`).
2. **Add them as repository secrets** (Settings → Secrets and variables → Actions):

   | Secret name | Account |
   | --- | --- |
   | `ANTHROPIC_ADMIN_KEY` | Anthropic (default) |
   | `ANTHROPIC_ADMIN_KEY_WORK` | a second Anthropic org, shown as "Anthropic · Work" |
   | `OPENAI_ADMIN_KEY` | OpenAI |
   | `OPENAI_ADMIN_KEY_<NAME>` | any further OpenAI org |

   Any secret matching `ANTHROPIC_ADMIN_KEY[_NAME]` or `OPENAI_ADMIN_KEY[_NAME]` is picked up
   automatically; you don't need to edit the workflow.

   With the CLI: `gh secret set ANTHROPIC_ADMIN_KEY_WORK` (paste the key when prompted).
3. **Optional repository variables:** `ACCOUNT_LABELS` (e.g. `anthropic-default=Personal,anthropic-work=Acme`)
   and `HISTORY_DAYS` (default `365`).
4. **Enable Pages:** Settings → Pages → Source: **GitHub Actions**.
5. Run **Actions → Update usage and deploy → Run workflow** once, or wait for the next scheduled run.

## The API

`GET https://<user>.github.io/<repo>/api/usage.json`

```jsonc
{
  "version": 1,
  "generated_at": "2026-12-05T23:10:00.000Z",
  "history_days": 365,
  "refresh_minutes": 5,
  "accounts": [
    {
      "id": "anthropic-work",
      "provider": "anthropic",            // "anthropic" | "openai"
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
cache writes), `cache_read` is cached input, `output` is output tokens. `requests` is only reported by OpenAI.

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
npm run fetch             # writes site/api/usage.json
npm run serve             # http://localhost:8787, live /api/usage, refreshes every 5 min
npm run demo              # fake data, to preview the dashboard without keys
npm test
```

`server.js` serves the same dashboard plus `GET /api/usage` (CORS enabled) and `GET /healthz`.
Set `PORT` and `REFRESH_MINUTES` to change its defaults.
