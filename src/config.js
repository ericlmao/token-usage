// Discovers accounts from environment variables.
//
//   ANTHROPIC_ADMIN_KEY            -> account "anthropic-default"
//   ANTHROPIC_ADMIN_KEY_WORK       -> account "anthropic-work"
//   OPENAI_ADMIN_KEY_PERSONAL      -> account "openai-personal"
//
// In GitHub Actions every repository secret is passed in at once as SECRETS_JSON
// (`${{ toJSON(secrets) }}`), so adding an account only means adding a secret.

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

/** Merge process env with the optional SECRETS_JSON blob. Real env vars win. */
export function readEnv(env = process.env) {
  let secrets = {};
  if (env.SECRETS_JSON) {
    try {
      secrets = JSON.parse(env.SECRETS_JSON) ?? {};
    } catch {
      console.warn('SECRETS_JSON is not valid JSON; ignoring it.');
    }
  }
  const merged = { ...secrets };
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

/** @returns {{id: string, provider: 'anthropic'|'openai', label: string, key: string}[]} */
export function discoverAccounts(env = process.env) {
  const vars = readEnv(env);
  const labels = parseLabels(vars.ACCOUNT_LABELS);
  const accounts = [];

  for (const [name, value] of Object.entries(vars)) {
    const match = KEY_PATTERN.exec(name);
    if (!match || typeof value !== 'string' || !value.trim()) continue;

    const provider = match[1].toLowerCase();
    const slug = (match[2] ?? 'default').toLowerCase().replace(/_/g, '-');
    const id = `${provider}-${slug}`;
    const fallbackLabel = slug === 'default' ? PROVIDER_NAMES[provider] : `${PROVIDER_NAMES[provider]} · ${titleCase(slug)}`;

    accounts.push({ id, provider, label: labels[id] ?? fallbackLabel, key: value.trim() });
  }

  return accounts.sort((a, b) => a.id.localeCompare(b.id));
}
