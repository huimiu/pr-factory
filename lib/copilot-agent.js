import { redactText, safeErrorMessage } from './secrets.js';

const JUDGE_TIMEOUT_MS = 120000;
const IMPLEMENT_TIMEOUT_MS = 300000;

export function createCopilotAgent({ token, model, reasoningEffort, secrets = [] }) {
  let clientPromise = null;

  async function getClient() {
    if (!token) {
      const error = new Error('Copilot credentials are not configured');
      error.status = 503;
      throw error;
    }
    if (!clientPromise) {
      clientPromise = (async () => {
        const { CopilotClient } = await import('@microsoft/copilot-sdk');
        const client = new CopilotClient({
          mode: 'coding-agent',
          github: {
            token,
            useLoggedInUser: false,
          },
          observability: {
            logLevel: 'error',
          },
        });
        await client.start();
        return client;
      })();
    }
    return clientPromise;
  }

  async function withSession(options, fn) {
    const { approveAll } = await import('@microsoft/copilot-sdk');
    const client = await getClient();
    const session = await client.createSession({
      model,
      inference: {
        reasoningEffort,
      },
      permissions: {
        onRequest: approveAll,
      },
      ...options,
    });
    try {
      return await fn(session);
    } finally {
      await session.disconnect();
    }
  }

  return {
    kind: 'real',

    async judgeComment({ comment, pr, diffSummary }) {
      return withSession(
        {
          tools: { availableTools: [] },
          systemMessage: {
            mode: 'replace',
            content: [
              'You judge GitHub pull request review comments for an automated factory.',
              'Reply with JSON only, no markdown.',
              'Schema: {"inScope":boolean,"reasonable":boolean,"ambiguous":boolean,"reason":string}',
              'inScope is true only when the comment asks for a change that belongs in this pull request.',
              'ambiguous is true when a person must decide before any code change.',
            ].join(' '),
          },
        },
        async (session) => {
          const response = await session.sendAndWait(
            {
              prompt: [
                `Repository: ${pr.repo}`,
                `Pull request: #${pr.number} ${pr.title}`,
                `Comment author: ${comment.author}`,
                `Comment path: ${comment.path || 'conversation'}`,
                `Comment:\n${comment.body}`,
                diffSummary ? `Pull request context:\n${diffSummary}` : '',
              ].filter(Boolean).join('\n\n'),
            },
            JUDGE_TIMEOUT_MS,
          );
          return parseJudgement(response?.data?.content, secrets);
        },
      );
    },

    async implementComment({ workDir, comment, pr }) {
      return withSession(
        {
          workingDirectory: workDir,
          systemMessage: {
            mode: 'append',
            content: [
              'You are addressing one pull request review comment.',
              'Change only what this comment requires.',
              'Do not merge the pull request.',
              'Do not push; the factory will commit and push after you finish.',
              'When done, summarize the files you changed.',
            ].join(' '),
          },
        },
        async (session) => {
          const response = await session.sendAndWait(
            {
              prompt: [
                `Repository: ${pr.repo}`,
                `Pull request: #${pr.number} ${pr.title}`,
                `Working directory: ${workDir}`,
                `Comment path: ${comment.path || 'conversation'}`,
                `Address this review comment in the working tree:\n${comment.body}`,
              ].join('\n\n'),
            },
            IMPLEMENT_TIMEOUT_MS,
          );
          return {
            summary: redactText(response?.data?.content || 'Copilot finished the implementation turn.', secrets),
          };
        },
      );
    },

    async stop() {
      if (!clientPromise) return;
      const client = await clientPromise;
      await client.stop();
      clientPromise = null;
    },
  };
}

export function parseJudgement(content, secrets = []) {
  const text = String(content || '').trim();
  const jsonText = extractJson(text);
  if (!jsonText) {
    return {
      inScope: false,
      reasonable: false,
      ambiguous: true,
      reason: 'The agent did not return a usable in-scope decision.',
    };
  }
  try {
    const parsed = JSON.parse(jsonText);
    return {
      inScope: parsed.inScope === true,
      reasonable: parsed.reasonable !== false,
      ambiguous: parsed.ambiguous === true,
      reason: redactText(parsed.reason || 'No reason given.', secrets),
    };
  } catch (error) {
    return {
      inScope: false,
      reasonable: false,
      ambiguous: true,
      reason: safeErrorMessage(error, secrets),
    };
  }
}

function extractJson(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) return fenced[1].trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) return text.slice(start, end + 1);
  return '';
}
