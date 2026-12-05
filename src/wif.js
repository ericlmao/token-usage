// Keyless Anthropic access through Workload Identity Federation (WIF).
// Docs: https://platform.claude.com/docs/en/manage-claude/wif-providers/github-actions
//
// The workflow asks GitHub for a short-lived OIDC token, then trades it at Anthropic's token
// endpoint for a short-lived access token bound to a service account. With a federation rule
// scoped to `org:admin`, that token can read the organization's usage reports.

import { HttpError } from './util.js';

export const ANTHROPIC_AUDIENCE = 'https://api.anthropic.com';
const TOKEN_URL = 'https://api.anthropic.com/v1/oauth/token';

/** A fresh GitHub Actions OIDC token. Each one is single-use at Anthropic (jti), so call per exchange. */
export async function githubIdToken({ audience = ANTHROPIC_AUDIENCE, env = process.env, fetchImpl = fetch } = {}) {
  if (env.ANTHROPIC_IDENTITY_TOKEN) return env.ANTHROPIC_IDENTITY_TOKEN; // for local testing
  const url = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const token = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!url || !token) {
    throw new Error('no GitHub OIDC token: workload identity only works inside GitHub Actions with `permissions: id-token: write`');
  }
  const request = new URL(url);
  request.searchParams.set('audience', audience);
  const res = await fetchImpl(request, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`GitHub OIDC token request failed: HTTP ${res.status}`);
  const body = await res.json();
  if (!body?.value) throw new Error('GitHub OIDC token response had no token');
  return body.value;
}

/** Exchange an identity token for a short-lived Anthropic access token (sk-ant-oat01-...). */
export async function exchangeToken({ ruleId, organizationId, workspaceId, assertion, fetchImpl = fetch }) {
  const res = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'token-usage-dashboard/1.0' },
    body: JSON.stringify({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
      federation_rule_id: ruleId,
      organization_id: organizationId,
      ...(workspaceId ? { workspace_id: workspaceId } : {}),
    }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    let detail = '';
    try {
      const body = await res.json();
      detail = body?.error?.message ?? body?.error_description ?? '';
    } catch {
      // not JSON
    }
    throw new HttpError(
      res.status,
      `workload identity sign-in failed: HTTP ${res.status}${detail ? `: ${detail}` : ''}. The deny reason is on the Console's Workload identity → Authentication history tab.`,
    );
  }
  const body = await res.json();
  if (!body?.access_token) throw new Error('workload identity sign-in returned no access token');
  return body.access_token;
}

/** Credential for one account: { apiKey } for key accounts, { bearer } for workload identity. */
export async function resolveCredential(account, { env = process.env, fetchImpl = fetch } = {}) {
  if (account.auth?.type !== 'wif') return { apiKey: account.key };
  const assertion = await githubIdToken({ env, fetchImpl });
  const bearer = await exchangeToken({ ...account.auth, assertion, fetchImpl });
  return { bearer };
}
