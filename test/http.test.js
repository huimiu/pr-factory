import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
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

  before(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-factory-http-'));
    child = spawn(process.execPath, ['server.js'], {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(port),
        DATA_DIR: dataDir,
        DEMO_STEP_MS: '0',
        HOST: '127.0.0.1',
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

  it('serves the status page', async () => {
    const response = await fetch(`${base}/`);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /PR Factory/);
    assert.match(html, /Start demo run/);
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
});
