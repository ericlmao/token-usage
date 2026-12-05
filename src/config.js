// Discovers accounts from environment variables.
//
//   ANTHROPIC_ADMIN_KEY            -> account "anthropic-default"
//   ANTHROPIC_ADMIN_KEY_WORK       -> account "anthropic-work"
//   OPENAI_ADMIN_KEY_PERSONAL      -> account "openai-personal"
//
// Extra accounts can also be packed into one ADMIN_KEYS variable, one NAME=key per line
// (or comma separated). That is how the GitHub workflow passes them, so adding an account
// never requires editing the workflow file.
//
// Keyless Anthropic accounts use workload identity instead (see src/wif.js), configured in the
// ANTHROPIC_WIF variable, one account per line:
//   NAME=fdrl_<rule id>,<organization uuid>[,wrkspc_<workspace id>]
// A line without "NAME=" is the "default" account. These are IDs, not secrets.

const KEY_PATTERN = /^(ANTHROPIC|OPENAI)_ADMIN_KEY(?:_([A-Z0-9_]+))?$/;

export const PROVIDER_NAMES = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
};

function titleCase(slug) {
  return slug
    .split('-')
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(' ');
}

/** Real env vars plus the NAME=key entries packed into ADMIN_KEYS. Real env vars win. */
export function readEnv(env = process.env) {
  const merged = {};
  for (const entry of (env.ADMIN_KEYS ?? '').split(/[\n,]+/)) {
    const index = entry.indexOf('=');
    if (index > 0) merged[entry.slice(0, index).trim().toUpperCase()] = entry.slice(index + 1).trim();
  }
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && value !== '') merged[name] = value;
  }
  return merged;
}

/**
 * Optional display names: ACCOUNT_LABELS="anthropic-work=Work org, openai-default=OpenAI".
 */
function parseLabels(raw) {
  const labels = {};
  if (!raw) return labels;
  for (const pair of raw.split(',')) {
    const [id, ...rest] = pair.split('=');
    if (id && rest.length) labels[id.trim().toLowerCase()] = rest.join('=').trim();
  }
  return labels;
}

function labelFor(provider, slug, labels) {
  const id = `${provider}-${slug}`;
  return labels[id] ?? (slug === 'default' ? PROVIDER_NAMES[provider] : `${PROVIDER_NAMES[provider]} · ${titleCase(slug)}`);
}

/** Parse ANTHROPIC_WIF lines into { slug, ruleId, organizationId, workspaceId }. Invalid lines throw. */
export function parseWif(raw = '') {
  const entries = [];
  for (const line of raw.split(/\n+/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))) {
    const eq = line.indexOf('=');
    const hasName = eq > 0 && !line.slice(0, eq).includes(',');
    const name = hasName ? line.slice(0, eq).trim() : 'default';
    const [ruleId, organizationId, workspaceId] = (hasName ? line.slice(eq + 1) : line).split(',').map((p) => p.trim());
    if (!ruleId?.startsWith('fdrl_') || !organizationId) {
      throw new Error(`ANTHROPIC_WIF line "${line}" should look like NAME=fdrl_...,<organization id>[,wrkspc_...]`);
    }
    entries.push({ slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), ruleId, organizationId, workspaceId: workspaceId || undefined });
  }
  return entries;
}

/** @returns {{id: string, provider: 'anthropic'|'openai', label: string, key?: string, auth?: object}[]} */
export function discoverAccounts(env = process.env) {
  const vars = readEnv(env);
  const labels = parseLabels(vars.ACCOUNT_LABELS);
  const accounts = [];

  for (const [name, value] of Object.entries(vars)) {
    const match = KEY_PATTERN.exec(name);
    if (!match || typeof value !== 'string' || !value.trim()) continue;

    const provider = match[1].toLowerCase();
    const slug = (match[2] ?? 'default').toLowerCase().replace(/_/g, '-');
    accounts.push({ id: `${provider}-${slug}`, provider, label: labelFor(provider, slug, labels), key: value.trim() });
  }

  // Workload identity accounts replace a key account with the same name.
  for (const wif of parseWif(vars.ANTHROPIC_WIF)) {
    const id = `anthropic-${wif.slug}`;
    const existing = accounts.findIndex((a) => a.id === id);
    if (existing >= 0) accounts.splice(existing, 1);
    const { slug, ...auth } = wif;
    accounts.push({ id, provider: 'anthropic', label: labelFor('anthropic', slug, labels), auth: { type: 'wif', ...auth } });
  }

  return accounts.sort((a, b) => a.id.localeCompare(b.id));
}
