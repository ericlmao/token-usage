import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discoverAccounts, parseWif } from '../src/config.js';
import { fetchAnthropic } from '../src/providers/anthropic.js';
import { resolveCredential } from '../src/wif.js';

const ORG = '00000000-0000-0000-0000-000000000000';

test('parseWif reads named and default lines and rejects malformed ones', () => {
  assert.deepEqual(parseWif(`fdrl_abc,${ORG}\n# comment\nWork Org=fdrl_def,${ORG},wrkspc_1`), [
    { slug: 'default', ruleId: 'fdrl_abc', organizationId: ORG, workspaceId: undefined },
    { slug: 'work-org', ruleId: 'fdrl_def', organizationId: ORG, workspaceId: 'wrkspc_1' },
  ]);
  assert.throws(() => parseWif('work=not-a-rule'), /should look like/);
});

test('a workload identity account replaces a key account with the same name', () => {
  const accounts = discoverAccounts({ ANTHROPIC_ADMIN_KEY: 'sk-ant-admin01-x', ANTHROPIC_WIF: `fdrl_abc,${ORG}` });
  assert.equal(accounts.length, 1);
  assert.equal(accounts[0].id, 'anthropic-default');
  assert.equal(accounts[0].key, undefined);
  assert.deepEqual(accounts[0].auth, { type: 'wif', ruleId: 'fdrl_abc', organizationId: ORG, workspaceId: undefined });
});

test('resolveCredential gets a fresh GitHub OIDC token and exchanges it', async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).startsWith('https://gh.example/token')) {
      assert.equal(init.headers.authorization, 'Bearer gh-request-token');
      return Response.json({ value: 'github.jwt' });
    }
    const body = JSON.parse(init.body);
    assert.deepEqual(body, {
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: 'github.jwt',
      federation_rule_id: 'fdrl_abc',
      organization_id: ORG,
    });
    return Response.json({ access_token: 'sk-ant-oat01-short', token_type: 'Bearer', expires_in: 600 });
  };
  const env = { ACTIONS_ID_TOKEN_REQUEST_URL: 'https://gh.example/token?x=1', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'gh-request-token' };
  const credential = await resolveCredential({ auth: { type: 'wif', ruleId: 'fdrl_abc', organizationId: ORG } }, { env, fetchImpl });

  assert.deepEqual(credential, { bearer: 'sk-ant-oat01-short' });
  assert.equal(new URL(calls[0].url).searchParams.get('audience'), 'https://api.anthropic.com');
  assert.equal(calls[1].url, 'https://api.anthropic.com/v1/oauth/token');
});

test('a failed exchange explains where to look', async () => {
  const fetchImpl = async (url) =>
    String(url).includes('oauth') ? Response.json({ type: 'error', error: { type: 'authentication_error', message: 'Authentication failed' } }, { status: 401 }) : Response.json({ value: 'jwt' });
  const env = { ACTIONS_ID_TOKEN_REQUEST_URL: 'https://gh.example/t', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 't' };
  await assert.rejects(resolveCredential({ auth: { type: 'wif', ruleId: 'fdrl_a', organizationId: ORG } }, { env, fetchImpl }), /Authentication history/);
});

test('outside GitHub Actions, workload identity says why it cannot run', async () => {
  await assert.rejects(resolveCredential({ auth: { type: 'wif', ruleId: 'fdrl_a', organizationId: ORG } }, { env: {} }), /id-token: write/);
});

test('fetchAnthropic sends a bearer token instead of x-api-key for workload identity', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push(init.headers);
    return Response.json({ data: [], has_more: false, next_page: null });
  };
  await fetchAnthropic({ credential: { bearer: 'sk-ant-oat01-short' }, since: new Date('2026-03-10T00:00:00Z'), now: new Date('2026-03-10T12:00:00Z'), fetchImpl });
  assert.equal(seen[0].authorization, 'Bearer sk-ant-oat01-short');
  assert.equal(seen[0]['x-api-key'], undefined);
});
