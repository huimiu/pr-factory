import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  HumanGateError,
  IllegalTransitionError,
  applyTransition,
  canTransition,
  startRun,
} from '../lib/state-machine.js';

function demoRun() {
  return startRun({
    id: 'run-1',
    pr: { repo: 'local/demo', number: 1, title: 'Demo', url: 'http://localhost:3000/#run-1' },
    at: '2026-12-23T00:00:00.000Z',
  });
}

describe('state machine', () => {
  it('allows only the factory path', () => {
    assert.equal(canTransition('pickup', 'implement'), true);
    assert.equal(canTransition('implement', 'review'), true);
    assert.equal(canTransition('review', 'awaiting_approval'), true);
    assert.equal(canTransition('awaiting_approval', 'finish'), true);
    assert.equal(canTransition('awaiting_approval', 'rejected'), true);
  });

  it('rejects illegal jumps', () => {
    const run = demoRun();
    assert.throws(() => applyTransition(run, 'finish'), IllegalTransitionError);
    assert.throws(() => applyTransition(run, 'review'), IllegalTransitionError);
    assert.throws(() => applyTransition(run, 'awaiting_approval'), IllegalTransitionError);
  });

  it('cannot leave the human gate without a decision', () => {
    let run = demoRun();
    run = applyTransition(run, 'implement', { at: '2026-12-23T00:00:01.000Z' });
    run = applyTransition(run, 'review', { at: '2026-12-23T00:00:02.000Z' });
    run = applyTransition(run, 'awaiting_approval', { at: '2026-12-23T00:00:03.000Z' });

    assert.equal(run.blockedOnHuman, true);
    assert.equal(run.currentStep, 'awaiting_approval');
    assert.throws(() => applyTransition(run, 'finish'), HumanGateError);
    assert.throws(
      () => applyTransition(run, 'finish', { humanDecision: 'reject' }),
      HumanGateError,
    );
  });

  it('skips only disabled optional steps even if other steps are listed', () => {
    const run = { ...demoRun(), skippedSteps: ['implement', 'awaiting_approval'] };
    assert.throws(() => applyTransition(run, 'implement'), IllegalTransitionError);
    assert.throws(() => applyTransition(run, 'awaiting_approval'), IllegalTransitionError);
    const reviewed = applyTransition(run, 'review');
    const blocked = applyTransition(reviewed, 'awaiting_approval');
    assert.equal(blocked.blockedOnHuman, true);
    assert.throws(() => applyTransition(blocked, 'finish'), HumanGateError);
  });

  it('records timestamps on each transition', () => {
    let run = demoRun();
    run = applyTransition(run, 'implement', { at: '2026-12-23T00:00:01.000Z' });
    assert.equal(run.history[0].exitedAt, '2026-12-23T00:00:01.000Z');
    assert.equal(run.history[1].enteredAt, '2026-12-23T00:00:01.000Z');
    assert.equal(run.history[1].step, 'implement');
  });
});
