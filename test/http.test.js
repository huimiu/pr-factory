import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(new URL('../package.json', import.meta.url)));

function waitFor(predicate, { timeoutMs = 4000, intervalMs = 30 } = {}) {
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

describe('HTTP API', () => {
  let child;
  let dataDir;
  let base;
  const port = 34567;

  async function startServer() {
    child = spawn(process.execPath, ['server.js'], {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(port),
        DATA_DIR: dataDir,
        DEMO_STEP_MS: '0',
        HOST: '127.0.0.1',
        WATCHED_REPOS: '',
        GITHUB_POLL_MS: '0',
        PR_FACTORY_GITHUB: 'fake',
        PR_FACTORY_COPILOT: 'fake',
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
  }

  async function stopServer() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    await exited;
  }

  before(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-factory-http-'));
    await startServer();
  });

  after(async () => {
    await stopServer();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('serves the status page', async () => {
    const response = await fetch(`${base}/`);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /PR Factory/);
    assert.match(html, /id="root"/);
  });

  it('runs the demo flow through the API and gate', async () => {
    const created = await fetch(`${base}/api/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ demo: true }),
    });
    assert.equal(created.status, 201);
    const { run } = await created.json();

    const blocked = await waitFor(async () => {
      const response = await fetch(`${base}/api/blocked`);
      const body = await response.json();
      return body.blocked.find((item) => item.runId === run.id) ?? null;
    });

    assert.equal(blocked.step, 'awaiting_approval');
    assert.ok(blocked.decisionNeeded);
    assert.ok(blocked.link.includes(run.id));
    assert.equal(blocked.pr.repo, 'local/demo');

    const beforeApprove = await fetch(`${base}/api/runs/${run.id}`);
    const beforeBody = await beforeApprove.json();
    assert.equal(beforeBody.run.currentStep, 'awaiting_approval');
    assert.equal(beforeBody.run.status, 'running');

    const approve = await fetch(`${base}/api/runs/${run.id}/approve`, { method: 'POST' });
    assert.equal(approve.status, 200);
    const approveBody = await approve.json();
    const approvedAt = approveBody.run.approval.at;

    const finished = await waitFor(async () => {
      const response = await fetch(`${base}/api/runs/${run.id}`);
      const body = await response.json();
      return body.run.status === 'finished' ? body.run : null;
    });
    assert.equal(finished.currentStep, 'finish');

    const approveAgain = await fetch(`${base}/api/runs/${run.id}/approve`, { method: 'POST' });
    const againBody = await approveAgain.json();
    assert.equal(againBody.idempotent, true);
    assert.equal(againBody.run.approval.at, approvedAt);

    const events = await fetch(`${base}/api/events?type=blocked_on_human`);
    const eventBody = await events.json();
    assert.ok(eventBody.events.some((event) => event.runId === run.id));
  });

  it('rejects invalid and oversized workflow settings without changing the configuration', async () => {
    const url = `${base}/api/workflow-settings`;
    const initial = await (await fetch(url)).json();
    for (const implement of [
      { ...initial.settings.implement, model: 'Auto' },
      { ...initial.settings.implement, reasoningEffort: 'invalid' },
    ]) {
      const result = await fetch(url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...initial.settings, implement }),
      });
      assert.equal(result.status, 400);
      assert.match((await result.json()).error, /explicit Copilot model ID|reasoning effort/);
    }
    const oversized = await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...initial.settings, padding: ' '.repeat(8192) }),
    });
    assert.equal(oversized.status, 413);
    assert.deepEqual(await (await fetch(url)).json(), initial);
  });

  it('persists workflow settings and skips disabled steps without bypassing approval', async () => {
    assert.equal((await fetch(`${base}/settings`)).status, 200);
    const settings = {
      implement: { enabled: false, model: 'model-fix', reasoningEffort: 'high' },
      review: false,
      watchComments: { enabled: true, model: 'model-scope', reasoningEffort: null },
    };
    const response = await fetch(`${base}/api/workflow-settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).settings, settings);

    await stopServer();
    await startServer();
    const afterRestart = await (await fetch(`${base}/api/workflow-settings`)).json();
    assert.deepEqual(afterRestart.settings, settings);

    const { run } = await (await fetch(`${base}/api/runs`, { method: 'POST' })).json();
    const blocked = await waitFor(async () => {
      const { run: current } = await (await fetch(`${base}/api/runs/${run.id}`)).json();
      return current.blockedOnHuman ? current : null;
    });
    assert.deepEqual(blocked.skippedSteps, ['implement', 'review']);
    assert.deepEqual(blocked.history.map((entry) => entry.step), ['pickup', 'awaiting_approval']);
    assert.equal(blocked.approval, null);
    const snapshot = await (await fetch(`${base}/api/runs`)).json();
    assert.deepEqual(snapshot.workflowSettings, settings);
  });
});
