import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHmac } from 'node:crypto';
import { createCommentLoop } from '../lib/comment-loop.js';
import { createFakeGitHubClient } from '../lib/fake-github.js';
import { createStore } from '../lib/store.js';
import { createWatchService } from '../lib/watch.js';
import { startWatchRun } from '../lib/watch-state.js';

const root = path.dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
const SECRET = 'webhook-test-secret-value';
const TOKEN = 'ghp_testtokenvalue1234567890abcd';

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

function sign(body, secret = SECRET) {
  return `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
}

function reviewCommentPayload({ commentId, body, repo = 'acme/widgets', number = 7 }) {
  return {
    action: 'created',
    repository: { full_name: repo, html_url: `https://github.com/${repo}` },
    pull_request: {
      number,
      title: 'Add widget support',
      html_url: `https://github.com/${repo}/pull/${number}`,
      head: { ref: 'feature/widgets', sha: 'abc123' },
    },
    comment: {
      id: commentId,
      node_id: `COMMENT_${commentId}`,
      body,
      html_url: `https://github.com/${repo}/pull/${number}#discussion_r${commentId}`,
      path: 'src/widget.js',
      user: { login: 'reviewer' },
    },
    sender: { login: 'reviewer' },
  };
}

function failedCheckPayload({ repo = 'acme/widgets', number = 7 } = {}) {
  return {
    action: 'completed',
    repository: { full_name: repo, html_url: `https://github.com/${repo}` },
    check_run: {
      name: 'unit-tests',
      conclusion: 'failure',
      html_url: `https://github.com/${repo}/runs/99`,
      head_sha: 'abc123',
      pull_requests: [{ number, head: { ref: 'feature/widgets', sha: 'abc123' } }],
    },
  };
}

describe('GitHub webhook intake and comment loop', () => {
  let child;
  let dataDir;
  let base;
  const port = 34568;

  async function postWebhook({ event, delivery, payload, signature, secret = SECRET }) {
    const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
    const headers = {
      'Content-Type': 'application/json',
      'X-GitHub-Event': event,
      'X-GitHub-Delivery': delivery,
    };
    if (signature !== null) {
      headers['X-Hub-Signature-256'] = signature ?? sign(body, secret);
    }
    return fetch(`${base}/api/webhooks/github`, {
      method: 'POST',
      headers,
      body,
    });
  }

  async function getRun(runId) {
    const response = await fetch(`${base}/api/runs/${runId}`);
    const body = await response.json();
    return body.run;
  }

  async function updateSettings(t, update) {
    const url = `${base}/api/workflow-settings`;
    const { settings } = await (await fetch(url)).json();
    const put = async (body) => {
      const response = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 200);
    };
    await put(update(settings));
    t.after(() => put(settings));
  }

  before(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-factory-webhook-'));
    child = spawn(process.execPath, ['server.js'], {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(port),
        DATA_DIR: dataDir,
        DEMO_STEP_MS: '0',
        HOST: '127.0.0.1',
        GITHUB_WEBHOOK_SECRET: SECRET,
        GITHUB_TOKEN: TOKEN,
        COPILOT_GITHUB_TOKEN: TOKEN,
        WATCHED_REPOS: 'acme/widgets',
        GITHUB_POLL_MS: '0',
        COMMENT_LOOP_MAX_ROUNDS: '2',
        PR_FACTORY_GITHUB: 'fake',
        PR_FACTORY_COPILOT: 'fake',
        COPILOT_MODEL: 'gpt-6.2-sol',
        COPILOT_REASONING_EFFORT: 'max',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    base = `http://127.0.0.1:${port}`;
    await waitFor(async () => {
      try {
        const response = await fetch(`${base}/api/health`);
        return response.ok;
      } catch {
        return false;
      }
    });
  });

  after(() => {
    child?.kill('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('rejects a delivery with a bad signature and does not start a run', async () => {
    const payload = reviewCommentPayload({ commentId: 1, body: 'Please rename the widget helper.' });
    const response = await postWebhook({
      event: 'pull_request_review_comment',
      delivery: 'delivery-bad-signature',
      payload,
      signature: 'sha256=deadbeef',
    });
    assert.equal(response.status, 401);
    const body = await response.json();
    assert.match(body.error, /signature/i);
    assert.equal(JSON.stringify(body).includes(SECRET), false);
    assert.equal(JSON.stringify(body).includes(TOKEN), false);

    const runs = await fetch(`${base}/api/runs`);
    const snapshot = await runs.json();
    assert.equal(snapshot.runs.filter((run) => run.kind === 'watch').length, 0);
  });

  it('treats a repeated delivery as a duplicate and does not start the loop twice', async () => {
    const payload = reviewCommentPayload({
      commentId: 11,
      body: 'Please rename the widget helper to createWidget.',
    });
    const first = await postWebhook({
      event: 'pull_request_review_comment',
      delivery: 'delivery-dup-1',
      payload,
    });
    assert.equal(first.status, 202);
    const firstBody = await first.json();
    assert.equal(firstBody.duplicate, undefined);
    const runId = firstBody.runId;

    const resolved = await waitFor(async () => {
      const run = await getRun(runId);
      return run.commentLoop?.rounds?.[0]?.action === 'resolved' ? run : null;
    });
    assert.equal(resolved.commentLoop.rounds.length, 1);
    assert.equal(resolved.commentLoop.rounds[0].decision.inScope, true);
    assert.equal(resolved.events.some((event) => event.comment?.id === '11'), true);

    const second = await postWebhook({
      event: 'pull_request_review_comment',
      delivery: 'delivery-dup-1',
      payload,
    });
    assert.equal(second.status, 200);
    const secondBody = await second.json();
    assert.equal(secondBody.duplicate, true);

    await new Promise((resolve) => setTimeout(resolve, 120));
    const after = await getRun(runId);
    assert.equal(after.commentLoop.rounds.length, 1);
    assert.equal(after.processedCommentIds.filter((id) => id === '11').length, 1);
  });

  it('stops at the human gate when a comment is out of scope', async () => {
    const payload = reviewCommentPayload({
      commentId: 22,
      number: 8,
      body: 'This is out of scope: rewrite the billing system.',
    });
    const response = await postWebhook({
      event: 'pull_request_review_comment',
      delivery: 'delivery-oos-1',
      payload,
    });
    assert.equal(response.status, 202);
    const { runId } = await response.json();

    const blocked = await waitFor(async () => {
      const run = await getRun(runId);
      return run.blockedOnHuman ? run : null;
    });
    assert.equal(blocked.currentStep, 'awaiting_approval');
    assert.equal(blocked.commentLoop.rounds[0].decision.inScope, false);
    assert.equal(blocked.commentLoop.rounds[0].action, 'human_gate');
    assert.equal(blocked.commentLoop.rounds[0].blockedOnHuman, true);
    assert.match(blocked.decisionNeeded, /out of scope|person/i);

    const events = await fetch(`${base}/api/events?type=blocked_on_human`);
    const eventBody = await events.json();
    assert.ok(eventBody.events.some((event) => event.runId === runId));
  });

  it('stops at the human gate when the round limit is reached', async () => {
    for (const [index, commentId] of [31, 32, 33].entries()) {
      const response = await postWebhook({
        event: 'pull_request_review_comment',
        delivery: `delivery-limit-${commentId}`,
        payload: reviewCommentPayload({
          commentId,
          number: 9,
          body: `Please fix in-scope issue number ${index + 1}.`,
        }),
      });
      assert.equal(response.status, 202);
    }

    const blocked = await waitFor(async () => {
      const snapshot = await (await fetch(`${base}/api/runs`)).json();
      const run = snapshot.runs.find((item) => item.kind === 'watch' && item.pr.number === 9);
      return run?.blockedOnHuman && run.commentLoop?.status === 'limit_reached' ? run : null;
    });
    assert.equal(blocked.commentLoop.roundsCompleted, 2);
    assert.equal(blocked.commentLoop.rounds.filter((round) => round.action === 'resolved').length, 2);
    assert.match(blocked.decisionNeeded, /round limit/i);
    assert.ok((blocked.pendingComments ?? []).length >= 1);
  });

  it('records a failed GitHub Actions check and waits for a human', async () => {
    const response = await postWebhook({
      event: 'check_run',
      delivery: 'delivery-check-1',
      payload: failedCheckPayload({ number: 10 }),
    });
    assert.equal(response.status, 202);
    const { runId } = await response.json();
    const blocked = await waitFor(async () => {
      const run = await getRun(runId);
      return run.blockedOnHuman ? run : null;
    });
    assert.equal(blocked.events.some((event) => event.check?.name === 'unit-tests'), true);
    assert.match(blocked.decisionNeeded, /unit-tests/);
  });

  it('redacts secrets from API responses, events, and recorded comments', async () => {
    const payload = reviewCommentPayload({
      commentId: 44,
      number: 11,
      body: `Please rename helper. Leaked token ${TOKEN} and secret ${SECRET}.`,
    });
    const response = await postWebhook({
      event: 'pull_request_review_comment',
      delivery: 'delivery-redact-1',
      payload,
    });
    assert.equal(response.status, 202);
    const accepted = await response.json();
    const runId = accepted.runId;

    const run = await waitFor(async () => {
      const current = await getRun(runId);
      return current.commentLoop?.rounds?.[0]?.finishedAt ? current : null;
    });

    const surfaces = [
      JSON.stringify(accepted),
      JSON.stringify(run),
      JSON.stringify(await (await fetch(`${base}/api/runs`)).json()),
      JSON.stringify(await (await fetch(`${base}/api/events`)).json()),
      JSON.stringify(await (await fetch(`${base}/api/health`)).json()),
      fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'),
      fs.readFileSync(path.join(dataDir, 'events.jsonl'), 'utf8'),
    ];
    for (const surface of surfaces) {
      assert.equal(surface.includes(TOKEN), false, 'token leaked');
      assert.equal(surface.includes(SECRET), false, 'webhook secret leaked');
    }
    assert.match(JSON.stringify(run), /\[redacted\]/);
  });

  it('pauses PR comments without disabling failed-check events', async (t) => {
    await updateSettings(t, (settings) => ({
      ...settings,
      watchComments: { ...settings.watchComments, enabled: false },
    }));
    const comment = await postWebhook({
      event: 'pull_request_review_comment',
      delivery: 'delivery-monitor-off',
      payload: reviewCommentPayload({ commentId: 55, number: 12, body: 'Please rename this helper.' }),
    });
    assert.equal(comment.status, 202);
    assert.deepEqual(await comment.json(), { ok: true, ignored: true, reason: 'comment_monitoring_disabled' });

    const { runId } = await (await postWebhook({
      event: 'check_run',
      delivery: 'delivery-monitor-off-check',
      payload: failedCheckPayload({ number: 12 }),
    })).json();
    const run = await getRun(runId);
    assert.equal(run.blockedOnHuman, true);
    assert.equal(run.pendingComments.length, 0);
    assert.equal(run.events.some((event) => event.comment?.id === '55'), false);

    const closed = await postWebhook({
      event: 'pull_request',
      delivery: 'delivery-monitor-off-closed',
      payload: {
        action: 'closed',
        repository: { full_name: 'acme/widgets' },
        pull_request: { number: 12 },
      },
    });
    assert.equal(closed.status, 202);
    assert.equal((await getRun(runId)).status, 'finished');
  });

  it('routes in-scope comments to a person without checking out code when implementation is disabled', async (t) => {
    await updateSettings(t, (settings) => ({
      ...settings,
      implement: { ...settings.implement, enabled: false },
    }));
    const { runId } = await (await postWebhook({
      event: 'pull_request_review_comment',
      delivery: 'delivery-implement-off',
      payload: reviewCommentPayload({ commentId: 56, number: 13, body: 'Please rename this helper.' }),
    })).json();
    const run = await waitFor(async () => {
      const current = await getRun(runId);
      return current.blockedOnHuman ? current : null;
    });
    assert.equal(run.commentLoop.rounds[0].decision.inScope, true);
    assert.equal(run.commentLoop.rounds[0].action, 'human_gate');
    assert.match(run.decisionNeeded, /implementation is disabled/i);
    assert.equal(fs.existsSync(path.join(dataDir, 'work', 'acme', 'widgets', 'pr-13')), false);
  });
});

it('keeps the active round on its original models and pauses the next queued comment', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-factory-model-settings-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const store = createStore({ dataDir });
  const github = createFakeGitHubClient({ dataDir });
  const settings = {
    watchComments: { enabled: true, model: 'scope-model', reasoningEffort: 'low' },
    implement: { enabled: true, model: 'fix-model', reasoningEffort: null },
  };
  const paused = {
    watchComments: { enabled: false, model: 'scope-next', reasoningEffort: 'medium' },
    implement: { enabled: true, model: 'fix-next', reasoningEffort: 'high' },
  };
  const run = startWatchRun({
    id: 'model-round',
    pr: { repo: 'acme/widgets', number: 1, title: 'Test model selection' },
    maxRounds: 2,
  });
  run.pendingComments.push(
    { id: 'model-comment', kind: 'review', body: 'Rename a helper.' },
    { id: 'next-comment', kind: 'review', body: 'Update the test name.' },
  );
  await store.mutate((state) => {
    state.runs.push(run);
    state.workflowSettings = settings;
  });
  const calls = [];
  const loop = createCommentLoop({
    store,
    github,
    getWorkflowSettings: (state) => state.workflowSettings,
    copilot: {
      async judgeComment({ comment, modelSettings }) {
        calls.push(['judge', modelSettings]);
        if (comment.id === 'model-comment') {
          await store.mutate((state) => { state.workflowSettings = paused; });
        }
        return { inScope: true, reasonable: true, ambiguous: false };
      },
      async implementComment({ modelSettings }) {
        calls.push(['implement', modelSettings]);
        return { summary: 'Local fake fix.' };
      },
    },
  });

  const result = await loop.runLoop(run.id);
  assert.deepEqual(calls, [['judge', settings.watchComments], ['implement', settings.implement]]);
  assert.equal(result.commentLoop.rounds[0].action, 'resolved');
  assert.deepEqual(result.pendingComments.map((comment) => comment.id), ['next-comment']);

  const resumed = { ...paused, watchComments: { ...paused.watchComments, enabled: true } };
  await store.mutate((state) => { state.workflowSettings = resumed; });
  const completed = await loop.runLoop(run.id);
  assert.deepEqual(calls.slice(2), [['judge', resumed.watchComments], ['implement', resumed.implement]]);
  assert.equal(completed.pendingComments.length, 0);
});

it('reconciles a polled comment skipped when monitoring was paused during intake', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-factory-poll-settings-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const store = createStore({ dataDir });
  const setMonitoring = (enabled) => store.mutate((state) => {
    state.workflowSettings = { watchComments: { enabled } };
  });
  const pr = { repo: 'acme/widgets', number: 14, title: 'Test polling' };
  let pauseOnLookup = true;
  const watch = createWatchService({
    store,
    config: { githubPollMs: 1000, commentLoopMaxRounds: 2 },
    secrets: {},
    getWatchTargets: () => [{ kind: 'repo', repo: pr.repo }],
    getWorkflowSettings: (state = store.snapshot()) => state.workflowSettings,
    commentLoop: { runLoop: async () => {} },
    github: {
      listOpenPullRequests: async () => [pr],
      listReviewComments: async () => [{ id: '61', body: 'Rename a helper.' }],
      async getPullRequest() {
        if (pauseOnLookup) {
          pauseOnLookup = false;
          await setMonitoring(false);
        }
        return pr;
      },
    },
  });

  await setMonitoring(true);
  await watch.pollOnce();
  assert.deepEqual(store.listRuns(), []);
  await setMonitoring(true);
  await watch.pollOnce();
  await watch.pollOnce();
  const [run] = store.listRuns();
  assert.deepEqual(run.pendingComments.map((comment) => comment.id), ['61']);
  assert.equal(run.events.length, 1);
});
