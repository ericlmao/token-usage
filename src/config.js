// Discovers accounts from environment variables.
//
//   ANTHROPIC_ADMIN_KEY            -> account "anthropic-default"
//   ANTHROPIC_ADMIN_KEY_WORK       -> account "anthropic-work"
//   OPENAI_ADMIN_KEY_PERSONAL      -> account "openai-personal"
//
// Extra accounts can also be packed into one ADMIN_KEYS variable, one NAME=key per line
// (or comma separated). That is how the GitHub workflow passes them, so adding an account
// never requires editing the workflow file.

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
