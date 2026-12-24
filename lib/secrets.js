const SECRET_ENV_NAMES = [
  'GITHUB_TOKEN',
  'GH_TOKEN',
  'GITHUB_WEBHOOK_SECRET',
  'COPILOT_GITHUB_TOKEN',
  'GITHUB_COPILOT_API_TOKEN',
];

const TOKEN_PATTERNS = [
  /gh[pousr]_[A-Za-z0-9_]{16,}/g,
  /github_pat_[A-Za-z0-9_]{16,}/g,
  /ghs_[A-Za-z0-9_]{16,}/g,
];

export function loadSecrets(env = process.env) {
  return {
    githubToken: firstNonEmpty(env.GITHUB_TOKEN, env.GH_TOKEN),
    webhookSecret: firstNonEmpty(env.GITHUB_WEBHOOK_SECRET),
    copilotToken: firstNonEmpty(env.COPILOT_GITHUB_TOKEN, env.GH_TOKEN, env.GITHUB_TOKEN),
  };
}

export function secretValues(secrets = loadSecrets()) {
  return [...new Set(Object.values(secrets).filter((value) => typeof value === 'string' && value.length >= 8))];
}

export function configuredSecretNames(env = process.env) {
  return SECRET_ENV_NAMES.filter((name) => Boolean(env[name]));
}

export function redactText(text, values = secretValues()) {
  let output = String(text ?? '');
  for (const value of values) {
    if (!value) continue;
    output = output.split(value).join('[redacted]');
  }
  for (const pattern of TOKEN_PATTERNS) {
    output = output.replace(pattern, '[redacted]');
  }
  return output;
}

export function redactValue(value, values = secretValues()) {
  if (typeof value === 'string') return redactText(value, values);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, values));
  if (value && typeof value === 'object') {
    const output = {};
    for (const [key, nested] of Object.entries(value)) {
      if (isSensitiveKey(key) && typeof nested === 'string') {
        output[key] = '[redacted]';
      } else {
        output[key] = redactValue(nested, values);
      }
    }
    return output;
  }
  return value;
}

export function safeErrorMessage(error, values = secretValues()) {
  return redactText(error?.message || 'Internal error', values);
}

function firstNonEmpty(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value;
  }
  return '';
}

function isSensitiveKey(key) {
  return /authorization|token|secret|password|api[_-]?key|cookie/i.test(key);
}
