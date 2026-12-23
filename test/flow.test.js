import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../lib/store.js';
import { createDemoRunners } from '../lib/runners.js';
import { createOrchestrator } from '../lib/orchestrator.js';

function waitFor(predicate, { timeoutMs = 3000, intervalMs = 20 } = {}) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      try {
        const value = predicate();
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

describe('demo flow and human gate', () => {
  let dataDir;
  let store;
  let orchestrator;

  before(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-factory-'));
    store = createStore({ dataDir });
    orchestrator = createOrchestrator({
      store,
      runners: createDemoRunners({ delayMs: 0 }),
      publicBaseUrl: () => 'http://localhost:3000',
    });
  });

  after(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('stops at the human gate and does not finish before approval', async () => {
    const created = await orchestrator.createRun({ demo: true });
    const blocked = await waitFor(() => {
      const run = store.getRun(created.id);
      return run?.blockedOnHuman ? run : null;
    });

    assert.equal(blocked.currentStep, 'awaiting_approval');
    assert.equal(blocked.status, 'running');
    assert.equal(blocked.approval, null);
    assert.ok(blocked.history.some((entry) => entry.step === 'pickup' && entry.exitedAt));
    assert.ok(blocked.history.some((entry) => entry.step === 'implement' && entry.exitedAt));
    assert.ok(blocked.history.some((entry) => entry.step === 'review' && entry.exitedAt));
    assert.equal(
      blocked.history.some((entry) => entry.step === 'finish'),
      false,
    );

    await new Promise((resolve) => setTimeout(resolve, 80));
    const stillBlocked = store.getRun(created.id);
    assert.equal(stillBlocked.currentStep, 'awaiting_approval');
    assert.equal(stillBlocked.blockedOnHuman, true);
    assert.equal(stillBlocked.status, 'running');

    const blockedList = orchestrator.listBlocked();
    assert.equal(blockedList.length, 1);
    assert.equal(blockedList[0].runId, created.id);
    assert.equal(blockedList[0].step, 'awaiting_approval');
    assert.match(blockedList[0].decisionNeeded, /Approve or reject/);
    assert.match(blockedList[0].link, new RegExp(created.id));

    const events = store.listEvents().filter((event) => event.type === 'blocked_on_human');
    assert.equal(events.length, 1);
    assert.equal(events[0].pr.repo, 'local/demo');
  });

  it('continues to finish only after approval, and approval is idempotent', async () => {
    const created = await orchestrator.createRun({ demo: true });
    await waitFor(() => store.getRun(created.id)?.blockedOnHuman);

    const first = await orchestrator.decide(created.id, 'approve');
    assert.equal(first.idempotent, false);
    assert.equal(first.run.approval.decision, 'approve');
    assert.ok(first.run.approval.at);

    const finished = await waitFor(() => {
      const run = store.getRun(created.id);
      return run?.status === 'finished' ? run : null;
    });

    assert.equal(finished.currentStep, 'finish');
    assert.equal(finished.blockedOnHuman, false);
    assert.equal(finished.approval.decision, 'approve');

    const second = await orchestrator.decide(created.id, 'approve');
    assert.equal(second.idempotent, true);
    assert.equal(second.run.approval.at, first.run.approval.at);
    assert.equal(store.getRun(created.id).status, 'finished');
  });

  it('reject stops the run and does not finish', async () => {
    const created = await orchestrator.createRun({ demo: true });
    await waitFor(() => store.getRun(created.id)?.blockedOnHuman);
    const outcome = await orchestrator.decide(created.id, 'reject');
    assert.equal(outcome.run.currentStep, 'rejected');
    assert.equal(outcome.run.status, 'rejected');
    assert.equal(
      store.getRun(created.id).history.some((entry) => entry.step === 'finish'),
      false,
    );
  });
});
