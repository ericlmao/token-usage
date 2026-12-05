# Token Usage

A token usage dashboard and JSON API for your Anthropic and OpenAI API accounts, in the style of the
Cursor and T3 Code usage pages. It runs entirely on GitHub: Actions fetches usage every ~5 minutes and
Pages hosts the result. Nothing to install, no server to run.

- **Dashboard:** all-time totals (tokens, active days, longest streak, top model, cost), stat tiles for
  the selected range, stacked bars by token type / model / account (daily, weekly for 1y, monthly for
  all time), a year-long activity heatmap, per-model and per-account tables.
  Views are shareable: `#range=all&by=model&account=anthropic-work`.
- **API:** `https://<you>.github.io/<repo>/api/usage.json`, regenerated on every run.
- **Multiple accounts** across Anthropic and OpenAI organizations.
- **Lifetime history:** new accounts are backfilled from 2023-01-01; later runs only re-fetch recent days.

## Quick start

1. Click **Use this template → Create a new repository** (public, so Pages and Actions minutes are free).
2. In the new repo: **Settings → Pages → Source: GitHub Actions**.
3. Connect an account, either:
   - **Anthropic, keyless (recommended):** set up [workload identity](#anthropic-keyless-with-workload-identity)
     and add the `ANTHROPIC_WIF` repository variable; or
   - **an admin key** as a repository secret (**Settings → Secrets and variables → Actions**):
     `ANTHROPIC_ADMIN_KEY` from **https://platform.claude.com/keys/admin-keys** and/or
     `OPENAI_ADMIN_KEY` from **https://platform.openai.com/settings/organization/admin-keys**.
4. **Actions → Update usage and deploy → Run workflow.** Your dashboard is at
   `https://<you>.github.io/<repo>/` a minute later.

Or with the GitHub CLI:

```bash
gh repo create my-token-usage --public --template ericlmao/token-usage --clone && cd my-token-usage
gh api -X POST "repos/{owner}/{repo}/pages" -f build_type=workflow
gh secret set ANTHROPIC_ADMIN_KEY        # paste the key when prompted
gh workflow run update.yml
```

## Anthropic: keyless, with workload identity

GitHub Actions can sign in to Anthropic with its own short-lived identity token, so no key is stored
anywhere. This is what Anthropic recommends for usage collectors.

1. Claude Console → **Keys → Workload identity → Connect workload → GitHub Actions**
   ([platform.claude.com/keys/workload-identity](https://platform.claude.com/keys/workload-identity)).
2. Fill in the wizard:

   | Field | Value |
   | --- | --- |
   | Issuer | `https://token.actions.githubusercontent.com` (prefilled) |
   | Subject | `repo:<owner>/<repo>:ref:refs/heads/main` |
   | Audience | `https://api.anthropic.com` |
   | Claim `repository_owner` | `<owner>` |
   | Workspace | Default workspace |
   | **OAuth scope** | **`org:admin`**. The default `workspace:developer` can't read usage reports (HTTP 403) |
   | Service account | a new one with the **admin** organization role (`org:admin` requires it) |
   | Token lifetime | `600` seconds |

3. Note the rule ID (`fdrl_…`) and your organization ID (a UUID, on
   [platform.claude.com/settings/organization](https://platform.claude.com/settings/organization)).
4. In the repo: **Settings → Secrets and variables → Actions → Variables → New repository variable**
   named `ANTHROPIC_WIF`, value `fdrl_…,<organization id>`. For several organizations, use one line each:
   `NAME=fdrl_…,<organization id>`. These are IDs, not secrets.
5. Run the workflow. If sign-in fails, the reason is on the Console's Workload identity →
   **Authentication history** tab (a wrong subject shows as `match_subject_prefix`).

`org:admin` is full admin access to the organization, so keep the rule pinned to this repository's
`main` branch as above: pull requests and other branches can't match it.

## Which key do I need?

The usage endpoints only accept **admin keys**. A normal API key fails, and so does a personal
organization key (`sk-ant-usr-…`).

| Provider | Key | Where |
| --- | --- | --- |
| Anthropic | `sk-ant-admin01-…` | [platform.claude.com/keys/admin-keys](https://platform.claude.com/keys/admin-keys), needs the admin role in a Console **organization** |
| OpenAI | `sk-admin-…` | [platform.openai.com/settings/organization/admin-keys](https://platform.openai.com/settings/organization/admin-keys), needs the organization owner role |

Things to know:

- An individual Claude Console account ("Individual Org") has no Admin keys page. Use workload
  identity above, or set up an organization at [platform.claude.com/settings/organization](https://platform.claude.com/settings/organization).
- These reports cover **API usage billed to the organization**. Usage through a Claude Pro/Max
  subscription (claude.ai, Claude Code signed in with a subscription) or ChatGPT plans isn't in them.
- Errors show on the dashboard's Accounts card and as warnings on the workflow run:
  `401` means the key isn't an admin key, and `403 Missing permissions` means the key's owner isn't an admin.

## More accounts

Put any further accounts in one secret named `ADMIN_KEYS`, one `NAME=key` per line. The suffix becomes
the account name, e.g. "Anthropic · Work":

```
ANTHROPIC_ADMIN_KEY_WORK=sk-ant-admin01-...
ANTHROPIC_ADMIN_KEY_SIDE_PROJECT=sk-ant-admin01-...
OPENAI_ADMIN_KEY_CLIENT=sk-admin-...
```

`gh secret set ADMIN_KEYS < keys.txt` sets it from a file. The workflow names its secrets explicitly
because GitHub holds runs for approval when a workflow reads every secret at once.

Optional repository **variables** (same settings page, Variables tab):

| Variable | Default | Effect |
| --- | --- | --- |
| `ACCOUNT_LABELS` | — | Display names, e.g. `anthropic-default=Personal,anthropic-work=Acme` |
| `HISTORY_START` | `2023-01-01` | First day to backfill for a new account |
| `ANTHROPIC_WIF` | — | Keyless Anthropic accounts, one `NAME=fdrl_…,<org id>[,wrkspc_…]` per line |

## How it works

```
GitHub Actions (cron */5)                         GitHub Pages
┌───────────────────────────────┐                ┌──────────────────────────┐
│ scripts/fetch.js              │   deploy       │ index.html  (dashboard)  │
│  - signs in (OIDC or keys)    │ ─────────────▶ │ api/usage.json (the API) │
│  - pulls last 3 days + today  │                └──────────────────────────┘
│  - merges with the previously │                         ▲
│    published api/usage.json   │ ◀───────────────────────┘ previous snapshot
└───────────────────────────────┘
```

With workload identity there is no stored key at all; otherwise keys exist only as encrypted secrets
inside the workflow run. The published JSON holds token counts,
model names, costs and account labels, never keys.

Each run re-fetches only the last three days (plus today's hourly buckets) and keeps older days from the
previously published snapshot. A new account, or **Run workflow → full**, backfills its whole history:
the usage reports have no date floor, so empty days before your first request cost nothing.

## The API

`GET https://<you>.github.io/<repo>/api/usage.json`

```jsonc
{
  "version": 1,
  "generated_at": "2026-12-05T23:10:00.000Z",
  "history_start": "2023-01-01",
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

Token fields: `input` is uncached input, `cache_write` is cache creation, `cache_read` is cached input,
`output` is output tokens. `requests` is only reported by OpenAI.

## Freshness and limits

- GitHub runs `*/5` schedules on a best-effort basis, so runs can start late. GitHub also pauses
  scheduled workflows in public repos after 60 days without repository activity; re-enable them on
  the Actions tab.
- Anthropic usage data lags about 30 minutes, and hourly buckets appear only after the hour ends.
  Cost data from both providers is daily and stops at the last UTC midnight. All dates are UTC.
- GitHub Pages sites are public: anyone with the URL can see the usage numbers and account labels.

## Development

```bash
npm test                  # unit tests (no network)
npm run demo              # fake data in site/api/usage.json, then open site/ with any static server
cp .env.example .env      # add admin keys to try the fetcher locally
npm run fetch             # writes site/api/usage.json
```
