import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { redactText, safeErrorMessage } from './secrets.js';

const API = 'https://api.github.com';

export function createGitHubClient({ token, dataDir, secrets = [] }) {
  async function api(method, pathname, body) {
    if (!token) {
      const error = new Error('GitHub token is not configured');
      error.status = 503;
      throw error;
    }
    const response = await fetch(`${API}${pathname}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'pr-factory',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    let parsed = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { message: text };
      }
    }
    if (!response.ok) {
      const error = new Error(redactText(parsed?.message || `GitHub API ${response.status}`, secrets));
      error.status = response.status;
      throw error;
    }
    return parsed;
  }

  async function graphql(query, variables) {
    const result = await api('POST', '/graphql', { query, variables });
    if (result?.errors?.length) {
      throw new Error(redactText(result.errors[0].message || 'GitHub GraphQL error', secrets));
    }
    return result.data;
  }

  function workDirFor(pr) {
    const [owner, repo] = String(pr.repo).split('/');
    return path.join(dataDir, 'work', owner, repo, `pr-${pr.number}`);
  }

  return {
    kind: 'real',

    async getPullRequest(pr) {
      const [owner, repo] = splitRepo(pr.repo);
      const data = await api('GET', `/repos/${owner}/${repo}/pulls/${pr.number}`);
      return {
        repo: pr.repo,
        number: data.number,
        title: data.title,
        url: data.html_url,
        headRef: data.head?.ref || null,
        headSha: data.head?.sha || null,
        state: data.state,
      };
    },

    async findReviewThreadId(pr, comment) {
      if (comment.kind !== 'review') return null;
      const [owner, repo] = splitRepo(pr.repo);
      const data = await graphql(
        `query($owner: String!, $repo: String!, $number: Int!) {
          repository(owner: $owner, name: $repo) {
            pullRequest(number: $number) {
              reviewThreads(first: 100) {
                nodes {
                  id
                  isResolved
                  comments(first: 50) {
                    nodes { databaseId }
                  }
                }
              }
            }
          }
        }`,
        { owner, repo, number: pr.number },
      );
      const threads = data?.repository?.pullRequest?.reviewThreads?.nodes ?? [];
      const match = threads.find((thread) =>
        thread.comments?.nodes?.some((item) => String(item.databaseId) === String(comment.id)),
      );
      return match?.id ?? null;
    },

    async prepareWorktree(pr) {
      const details = pr.headRef ? pr : await this.getPullRequest(pr);
      if (!details.headRef) {
        throw new Error('Pull request head branch is unknown');
      }
      const dir = workDirFor(details);
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      const cloneUrl = `https://github.com/${details.repo}.git`;
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      await git(path.dirname(dir), ['clone', '--branch', details.headRef, '--single-branch', cloneUrl, dir], {
        token,
        secrets,
      });
      return { dir, headRef: details.headRef, pr: details };
    },

    async commitAndPush({ dir, message, pr }) {
      const status = await git(dir, ['status', '--porcelain'], { token, secrets });
      if (!status.stdout.trim()) {
        return { pushed: false, reason: 'No file changes to push' };
      }
      await git(dir, ['add', '-A'], { token, secrets });
      await git(dir, ['-c', 'user.name=PR Factory', '-c', 'user.email=pr-factory@localhost', 'commit', '-m', message], {
        token,
        secrets,
      });
      await git(dir, ['push', 'origin', `HEAD:${pr.headRef}`], { token, secrets });
      return { pushed: true };
    },

    async resolveReviewThread(pr, comment) {
      const threadId = comment.threadId || await this.findReviewThreadId(pr, comment);
      if (!threadId) {
        if (comment.kind === 'issue') {
          const [owner, repo] = splitRepo(pr.repo);
          await api('POST', `/repos/${owner}/${repo}/issues/${pr.number}/comments`, {
            body: 'PR Factory addressed this comment in code and is leaving the conversation open for a person to confirm.',
          });
          return { resolved: false, replied: true };
        }
        return { resolved: false, reason: 'Review thread was not found' };
      }
      await graphql(
        `mutation($threadId: ID!) {
          resolveReviewThread(input: { threadId: $threadId }) {
            thread { id isResolved }
          }
        }`,
        { threadId },
      );
      return { resolved: true, threadId };
    },

    async listOpenPullRequests(repo) {
      const [owner, name] = splitRepo(repo);
      const data = await api('GET', `/repos/${owner}/${name}/pulls?state=open&per_page=50`);
      return (data ?? []).map((item) => ({
        repo,
        number: item.number,
        title: item.title,
        url: item.html_url,
        headRef: item.head?.ref || null,
        headSha: item.head?.sha || null,
        state: item.state,
      }));
    },

    async listReviewComments(pr) {
      const [owner, repo] = splitRepo(pr.repo);
      const data = await api('GET', `/repos/${owner}/${repo}/pulls/${pr.number}/comments?per_page=100`);
      return (data ?? []).map((comment) => ({
        id: String(comment.id),
        nodeId: comment.node_id || null,
        kind: 'review',
        body: comment.body || '',
        author: comment.user?.login || 'unknown',
        url: comment.html_url || null,
        path: comment.path || null,
        inReplyToId: comment.in_reply_to_id ? String(comment.in_reply_to_id) : null,
      }));
    },
  };
}

function gitEnv(token) {
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
  };
  if (!token) return env;
  const index = Number(env.GIT_CONFIG_COUNT || 0);
  env.GIT_CONFIG_COUNT = String(index + 1);
  env[`GIT_CONFIG_KEY_${index}`] = 'http.extraHeader';
  env[`GIT_CONFIG_VALUE_${index}`] = `AUTHORIZATION: bearer ${token}`;
  return env;
}

function splitRepo(fullName) {
  const [owner, repo] = String(fullName).split('/');
  if (!owner || !repo) {
    throw new Error('Repository must be owner/name');
  }
  return [owner, repo];
}

function git(cwd, args, { token, secrets } = {}) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(cwd)) {
      reject(new Error('Git working directory is missing'));
      return;
    }
    const child = spawn('git', args, {
      cwd,
      env: gitEnv(token),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }
      reject(new Error(safeErrorMessage({ message: stderr || stdout || `git exited ${code}` }, secrets)));
    });
  });
}
