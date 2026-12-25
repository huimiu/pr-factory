import { redactText } from './secrets.js';

const DEFAULT_MODEL = 'gpt-6.2-sol';
const DEFAULT_REASONING_EFFORT = 'max';
export const REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

export function isExplicitModel(model) {
  return typeof model === 'string'
    && /^[a-z0-9][a-z0-9._:/-]{0,127}$/i.test(model)
    && model.toLowerCase() !== 'auto';
}

export function loadConfig(env = process.env) {
  const model = (env.COPILOT_MODEL || DEFAULT_MODEL).trim();
  const reasoningEffort = (env.COPILOT_REASONING_EFFORT || DEFAULT_REASONING_EFFORT).trim();

  if (!isExplicitModel(model)) {
    throw new Error('COPILOT_MODEL must be an explicit model name. Auto is not allowed.');
  }
  if (!REASONING_EFFORTS.includes(reasoningEffort)) {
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

export function defaultWorkflowSettings(config) {
  const model = {
    enabled: true,
    model: config.copilotModel,
    reasoningEffort: config.copilotReasoningEffort,
  };
  return { implement: { ...model }, review: true, watchComments: { ...model } };
}

export function parseWorkflowSettings(input, secrets) {
  const invalid = (message) => Object.assign(new Error(message), { status: 400 });
  if (typeof input?.review !== 'boolean') {
    throw invalid('Code review must be enabled or disabled.');
  }

  function parseNode(node, label) {
    if (typeof node?.enabled !== 'boolean') {
      throw invalid(`${label} must be enabled or disabled.`);
    }
    const model = typeof node.model === 'string' ? node.model.trim() : '';
    if (!isExplicitModel(model) || redactText(model, secrets) !== model) {
      throw invalid(`${label} needs an explicit Copilot model ID. Auto is not allowed.`);
    }
    if (node.reasoningEffort !== null && !REASONING_EFFORTS.includes(node.reasoningEffort)) {
      throw invalid(`${label} reasoning effort must be ${REASONING_EFFORTS.join(', ')}, or model default.`);
    }
    return { enabled: node.enabled, model, reasoningEffort: node.reasoningEffort };
  }

  return {
    implement: parseNode(input.implement, 'Implementation'),
    review: input.review,
    watchComments: parseNode(input.watchComments, 'PR comment monitoring'),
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
