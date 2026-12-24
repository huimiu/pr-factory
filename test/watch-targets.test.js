import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseWatchInput } from '../lib/watch-targets.js';

const root = path.dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
const SECRET = 'watch-target-secret-value';

function waitFor(predicate, { timeoutMs = 5000, intervalMs = 30 } = {}) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = async () => {
      try {
        const value = await predicate();
        if (value) {
          resolve(value);
          return;
        }
      } catch (error) {
        reject(error);
        return;
      }
      if (Date.now() - start > timeoutMs) {
        reject(new Error('timed out waiting for condition'));
        return;
      }
      setTimeout(tick, intervalMs);
    };
    tick();
  });
}

function sign(body) {
  return `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`;
}

function startServer({ dataDir, port }) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      DEMO_STEP_MS: '0',
      HOST: '127.0.0.1',
      GITHUB_WEBHOOK_SECRET: SECRET,
      GITHUB_TOKEN: 'ghp_watchtargettokenvalue1234567890',
      WATCHED_REPOS: '',
      PR_FACTORY_GITHUB: 'fake',
      PR_FACTORY_COPILOT: 'fake',
      COPILOT_MODEL: 'gpt-6.2-sol',
      COPILOT_REASONING_EFFORT: 'max',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return child;
}

async function waitForHealth(base) {
  await waitFor(async () => {
    try {
      const response = await fetch(`${base}/api/health`);
      return response.ok;
    } catch {
      return false;
    }
  });
}

describe('watch target URL parsing', () => {
  it('accepts a pull request URL, a repository URL, and owner/repo', () => {
    assert.deepEqual(parseWatchInput('https://github.com/acme/widgets/pull/123').target, {
      kind: 'pull',
      repo: 'acme/widgets',
      number: 123,
      url: 'https://github.com/acme/widgets/pull/123',
    });
    assert.equal(parseWatchInput('https://github.com/acme/widgets').target.kind, 'repo');
    assert.equal(parseWatchInput('acme/widgets').target.repo, 'acme/widgets');
  });

  it('rejects an invalid URL', () => {
    assert.equal(parseWatchInput('https://example.com/acme/widgets').ok, false);
    assert.equal(parseWatchInput('not a url').ok, false);
    assert.equal(parseWatchInput('https://github.com/acme/widgets/issues/1').ok, false);
  });
});

describe('watch targets from the page API', () => {
  let child;
  let dataDir;
  let base;
  const port = 34569;

  before(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-factory-targets-'));
    child = startServer({ dataDir, port });
    base = `http://127.0.0.1:${port}`;
    await waitForHealth(base);
  });

  after(() => {
    child?.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('adds a pull request URL and a repository URL, and rejects an invalid URL', async () => {
    const empty = await fetch(`${base}/api/watch-targets`);
    assert.deepEqual((await empty.json()).targets, []);

    const invalid = await fetch(`${base}/api/watch-targets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/not-github' }),
    });
    assert.equal(invalid.status, 400);
    const invalidBody = await invalid.json();
    assert.match(invalidBody.error, /github|valid/i);
    assert.equal(JSON.stringify(invalidBody).includes(SECRET), false);
    assert.equal(JSON.stringify(invalidBody).includes('ghp_watchtargettokenvalue1234567890'), false);

    const pull = await fetch(`${base}/api/watch-targets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://github.com/acme/widgets/pull/42' }),
    });
    assert.equal(pull.status, 201);
    const pullBody = await pull.json();
    assert.equal(pullBody.target.kind, 'pull');
    assert.equal(pullBody.target.repo, 'acme/widgets');
    assert.equal(pullBody.target.number, 42);
    assert.equal(pullBody.run.pr.number, 42);

    const repo = await fetch(`${base}/api/watch-targets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://github.com/acme/tools' }),
    });
    assert.equal(repo.status, 201);
    const repoBody = await repo.json();
    assert.equal(repoBody.target.kind, 'repo');
    assert.equal(repoBody.target.repo, 'acme/tools');

    const listed = await (await fetch(`${base}/api/watch-targets`)).json();
    assert.equal(listed.targets.length, 2);
    const snapshot = await (await fetch(`${base}/api/runs`)).json();
    assert.equal(snapshot.watchTargets.length, 2);
    assert.equal(JSON.stringify(snapshot).includes(SECRET), false);
    assert.equal(JSON.stringify(snapshot).includes('ghp_watchtargettokenvalue1234567890'), false);
  });

  it('ignores webhook events for unwatched targets and accepts watched ones', async () => {
    async function postComment({ repo, number, commentId, delivery }) {
      const payload = {
        action: 'created',
        repository: { full_name: repo },
        pull_request: {
          number,
          title: `PR ${number}`,
          html_url: `https://github.com/${repo}/pull/${number}`,
          head: { ref: 'feature', sha: 'abc' },
        },
        comment: {
          id: commentId,
          body: 'Please rename the helper.',
          html_url: `https://github.com/${repo}/pull/${number}#discussion_r${commentId}`,
          user: { login: 'reviewer' },
        },
      };
      const body = JSON.stringify(payload);
      return fetch(`${base}/api/webhooks/github`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-GitHub-Event': 'pull_request_review_comment',
          'X-GitHub-Delivery': delivery,
          'X-Hub-Signature-256': sign(body),
        },
        body,
      });
    }

    const ignoredRepo = await postComment({
      repo: 'other/repo',
      number: 1,
      commentId: 501,
      delivery: 'unwatched-repo',
    });
    assert.equal(ignoredRepo.status, 202);
    assert.equal((await ignoredRepo.json()).ignored, true);

    const ignoredPull = await postComment({
      repo: 'acme/widgets',
      number: 99,
      commentId: 502,
      delivery: 'unwatched-pr',
    });
    assert.equal(ignoredPull.status, 202);
    assert.equal((await ignoredPull.json()).ignored, true);

    const watchedPull = await postComment({
      repo: 'acme/widgets',
      number: 42,
      commentId: 503,
      delivery: 'watched-pr',
    });
    assert.equal(watchedPull.status, 202);
    const watchedPullBody = await watchedPull.json();
    assert.equal(watchedPullBody.ignored, undefined);
    const pullRun = await waitFor(async () => {
      const run = await (await fetch(`${base}/api/runs/${watchedPullBody.runId}`)).json();
      return run.run?.commentLoop?.rounds?.[0]?.action === 'resolved' ? run.run : null;
    });
    assert.equal(pullRun.pr.number, 42);

    const watchedRepo = await postComment({
      repo: 'acme/tools',
      number: 7,
      commentId: 504,
      delivery: 'watched-repo-pr',
    });
    assert.equal(watchedRepo.status, 202);
    const watchedRepoBody = await watchedRepo.json();
    assert.ok(watchedRepoBody.runId);

    const snapshot = await (await fetch(`${base}/api/runs`)).json();
    assert.equal(snapshot.runs.some((run) => run.pr?.repo === 'other/repo'), false);
    assert.equal(snapshot.runs.some((run) => run.kind === 'watch' && run.pr.number === 99), false);
  });

  it('removes a watched target so later events for it are ignored', async () => {
    const listed = await (await fetch(`${base}/api/watch-targets`)).json();
    const pull = listed.targets.find((target) => target.kind === 'pull' && target.number === 42);
    assert.ok(pull);
    const removed = await fetch(`${base}/api/watch-targets/${pull.id}`, { method: 'DELETE' });
    assert.equal(removed.status, 200);

    const payload = {
      action: 'created',
      repository: { full_name: 'acme/widgets' },
      pull_request: {
        number: 42,
        title: 'PR 42',
        html_url: 'https://github.com/acme/widgets/pull/42',
        head: { ref: 'feature', sha: 'abc' },
      },
      comment: {
        id: 505,
        body: 'Please rename the helper.',
        html_url: 'https://github.com/acme/widgets/pull/42#discussion_r505',
        user: { login: 'reviewer' },
      },
    };
    const body = JSON.stringify(payload);
    const response = await fetch(`${base}/api/webhooks/github`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-GitHub-Event': 'pull_request_review_comment',
        'X-GitHub-Delivery': 'removed-pr-42',
        'X-Hub-Signature-256': sign(body),
      },
      body,
    });
    assert.equal(response.status, 202);
    assert.equal((await response.json()).ignored, true);

    const restored = await fetch(`${base}/api/watch-targets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://github.com/acme/widgets/pull/42' }),
    });
    assert.equal(restored.status, 201);
  });

  it('persists added targets across a restart', async () => {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      child.once('exit', resolve);
      setTimeout(resolve, 2000);
    });
    await waitFor(async () => {
      try {
        await fetch(`${base}/api/health`);
        return false;
      } catch {
        return true;
      }
    });
    child = startServer({ dataDir, port });
    await waitForHealth(base);

    const listed = await (await fetch(`${base}/api/watch-targets`)).json();
    assert.equal(listed.targets.some((target) => target.kind === 'pull' && target.number === 42), true);
    assert.equal(listed.targets.some((target) => target.kind === 'repo' && target.repo === 'acme/tools'), true);

    const persisted = JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'));
    assert.equal(persisted.watchTargets.length >= 2, true);
    assert.equal(JSON.stringify(persisted).includes(SECRET), false);
    assert.equal(JSON.stringify(persisted).includes('ghp_watchtargettokenvalue1234567890'), false);
  });
});
