const DEFAULT_MODEL = 'gpt-6.2-sol';
const DEFAULT_REASONING_EFFORT = 'max';
const ALLOWED_REASONING = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

export function loadConfig(env = process.env) {
  const model = (env.COPILOT_MODEL || DEFAULT_MODEL).trim();
  const reasoningEffort = (env.COPILOT_REASONING_EFFORT || DEFAULT_REASONING_EFFORT).trim();

  if (!model || model.toLowerCase() === 'auto') {
    throw new Error('COPILOT_MODEL must be an explicit model name. Auto is not allowed.');
  }
  if (!ALLOWED_REASONING.has(reasoningEffort)) {
    throw new Error('COPILOT_REASONING_EFFORT must be one of low, medium, high, xhigh, max.');
  }

  return {
    watchedRepos: parseWatchedRepos(env.WATCHED_REPOS),
    commentLoopMaxRounds: parsePositiveInt(env.COMMENT_LOOP_MAX_ROUNDS, 3),
    githubPollMs: parseNonNegativeInt(env.GITHUB_POLL_MS, 0),
    copilotModel: model,
    copilotReasoningEffort: reasoningEffort,
    githubClient: env.PR_FACTORY_GITHUB === 'fake' ? 'fake' : 'real',
    copilotAgent: env.PR_FACTORY_COPILOT === 'fake' ? 'fake' : 'real',
    botLogin: (env.GITHUB_BOT_LOGIN || '').trim(),
  };
}

export function publicConfig(config, secrets) {
  return {
    watchedRepos: config.watchedRepos,
    seedRepos: config.watchedRepos,
    commentLoopMaxRounds: config.commentLoopMaxRounds,
    githubPollMs: config.githubPollMs,
    copilotModel: config.copilotModel,
    copilotReasoningEffort: config.copilotReasoningEffort,
    webhookConfigured: Boolean(secrets.webhookSecret),
    githubTokenConfigured: Boolean(secrets.githubToken),
    copilotConfigured: Boolean(secrets.copilotToken) || config.copilotAgent === 'fake',
    githubClient: config.githubClient,
    copilotAgent: config.copilotAgent,
  };
}

function parseWatchedRepos(raw) {
  if (!raw || !String(raw).trim()) return [];
  return [...new Set(
    String(raw)
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
      .map((item) => item.toLowerCase()),
  )];
}

function parsePositiveInt(raw, fallback) {
  const value = Number(raw ?? fallback);
  if (!Number.isInteger(value) || value < 1) return fallback;
  return value;
}

function parseNonNegativeInt(raw, fallback) {
  const value = Number(raw ?? fallback);
  if (!Number.isInteger(value) || value < 0) return fallback;
  return value;
}
