import fs from 'node:fs';
import path from 'node:path';

export function createFakeGitHubClient({ dataDir }) {
  const resolved = [];
  const pushes = [];

  function workDirFor(pr) {
    const [owner, repo] = String(pr.repo).split('/');
    return path.join(dataDir, 'work', owner || 'local', repo || 'repo', `pr-${pr.number}`);
  }

  return {
    kind: 'fake',
    resolved,
    pushes,

    async getPullRequest(pr) {
      return {
        repo: pr.repo,
        number: pr.number,
        title: pr.title || `PR #${pr.number}`,
        url: pr.url || `https://github.com/${pr.repo}/pull/${pr.number}`,
        headRef: pr.headRef || `pr-${pr.number}`,
        headSha: pr.headSha || 'fake-sha',
        state: 'open',
      };
    },

    async findReviewThreadId(_pr, comment) {
      return comment.kind === 'review' ? `thread-${comment.id}` : null;
    },

    async prepareWorktree(pr) {
      const details = await this.getPullRequest(pr);
      const dir = workDirFor(details);
      fs.mkdirSync(dir, { recursive: true });
      const readme = path.join(dir, 'README.md');
      if (!fs.existsSync(readme)) {
        fs.writeFileSync(readme, `# ${details.repo}#${details.number}\n`);
      }
      return { dir, headRef: details.headRef, pr: details };
    },

    async commitAndPush({ dir, message, pr }) {
      pushes.push({
        dir,
        message,
        repo: pr.repo,
        number: pr.number,
        at: new Date().toISOString(),
      });
      return { pushed: true, fake: true };
    },

    async resolveReviewThread(pr, comment) {
      const threadId = comment.threadId || await this.findReviewThreadId(pr, comment);
      resolved.push({
        repo: pr.repo,
        number: pr.number,
        commentId: comment.id,
        threadId,
        at: new Date().toISOString(),
      });
      return { resolved: true, threadId, fake: true };
    },

    async listOpenPullRequests() {
      return [];
    },

    async listReviewComments() {
      return [];
    },
  };
}
