import { randomUUID } from 'node:crypto';
import {
  DECISION_NEEDED,
  applyTransition,
  completeCurrentStep,
  isHumanGate,
  recordNote,
  startRun,
} from './state-machine.js';

const NEXT_STEP = {
  pickup: 'implement',
  implement: 'review',
  review: 'awaiting_approval',
};

export function createOrchestrator({ store, runners, now = () => new Date().toISOString(), onChange = () => {}, publicBaseUrl = () => 'http://localhost:3000', watch = null }) {
  const driving = new Set();

  function emitChange() {
    onChange(store.snapshot());
  }

  function runLink(runId) {
    return `${publicBaseUrl()}/#${runId}`;
  }

  function blockedPayload(run) {
    return {
      runId: run.id,
      pr: run.pr,
      step: run.currentStep,
      decisionNeeded: run.decisionNeeded ?? DECISION_NEEDED,
      blockedAt: run.blockedAt,
      link: runLink(run.id),
    };
  }

  async function persist(mutator) {
    const result = await store.mutate(mutator);
    emitChange();
    return result;
  }

  async function createRun({ pr, demo = false }) {
    const id = randomUUID();
    const at = now();
    let assignedPr = pr;

    if (demo || !assignedPr) {
      const number = await store.nextDemoNumber();
      assignedPr = {
        repo: 'local/demo',
        number,
        title: `Demo run ${number}: local factory flow`,
        url: `${publicBaseUrl()}/#${id}`,
      };
    }

    const run = startRun({ id, pr: assignedPr, at });
    await persist((state) => {
      state.runs.unshift(run);
      store.addEvent(state, {
        id: randomUUID(),
        type: 'run_started',
        at,
        runId: run.id,
        pr: run.pr,
        step: run.currentStep,
        link: runLink(run.id),
      });
      store.addEvent(state, {
        id: randomUUID(),
        type: 'step_entered',
        at,
        runId: run.id,
        pr: run.pr,
        step: run.currentStep,
        link: runLink(run.id),
      });
      return run;
    });

    queueMicrotask(() => {
      drive(id).catch((error) => {
        console.error(`drive failed for ${id}:`, error);
      });
    });

    return store.getRun(id);
  }

  async function drive(runId) {
    if (driving.has(runId)) return;
    driving.add(runId);
    try {
      while (true) {
        const run = store.getRun(runId);
        if (!run) return;

        if (run.blockedOnHuman || isHumanGate(run.currentStep)) {
          return;
        }

        if (run.currentStep === 'rejected') {
          return;
        }

        if (run.currentStep === 'finish') {
          if (run.status === 'finished') return;
          await executeStep(run);
          await persist((state) => {
            const current = state.runs.find((item) => item.id === runId);
            if (!current || current.currentStep !== 'finish') return current;
            const finished = completeCurrentStep(current, {
              at: now(),
              status: 'finished',
            });
            Object.assign(current, finished);
            store.addEvent(state, {
              id: randomUUID(),
              type: 'run_finished',
              at: current.updatedAt,
              runId: current.id,
              pr: current.pr,
              step: current.currentStep,
              link: runLink(current.id),
            });
            return current;
          });
          return;
        }

        await executeStep(run);

        const next = NEXT_STEP[run.currentStep];
        if (!next) return;

        const updated = await persist((state) => {
          const current = state.runs.find((item) => item.id === runId);
          if (!current) return null;
          if (current.currentStep !== run.currentStep) return current;
          const transitioned = applyTransition(current, next, { at: now() });
          Object.assign(current, transitioned);
          store.addEvent(state, {
            id: randomUUID(),
            type: 'step_entered',
            at: current.updatedAt,
            runId: current.id,
            pr: current.pr,
            step: current.currentStep,
            link: runLink(current.id),
          });
          if (current.blockedOnHuman) {
            store.addEvent(state, {
              id: randomUUID(),
              type: 'blocked_on_human',
              at: current.blockedAt,
              ...blockedPayload(current),
            });
          }
          return current;
        });

        if (!updated || updated.blockedOnHuman) {
          return;
        }
      }
    } finally {
      driving.delete(runId);
    }
  }

  async function executeStep(run) {
    const runner = runners[run.currentStep];
    if (!runner) return;
    const result = await runner(run);
    if (!result?.note) return;
    await persist((state) => {
      const current = state.runs.find((item) => item.id === run.id);
      if (!current || current.currentStep !== run.currentStep) return current;
      Object.assign(current, recordNote(current, result.note, now()));
      return current;
    });
  }

  async function decide(runId, decision) {
    if (decision !== 'approve' && decision !== 'reject') {
      const error = new Error('Decision must be approve or reject');
      error.status = 400;
      throw error;
    }

    const outcome = await persist((state) => {
      const current = state.runs.find((item) => item.id === runId);
      if (!current) {
        const error = new Error('Run not found');
        error.status = 404;
        throw error;
      }

      if (current.kind === 'watch') {
        return { watch: true, run: current };
      }

      if (current.approval?.decision === decision) {
        return { run: current, idempotent: true };
      }

      if (current.approval) {
        const error = new Error(`Run already ${current.approval.decision}d`);
        error.status = 409;
        throw error;
      }

      if (!current.blockedOnHuman || current.currentStep !== 'awaiting_approval') {
        const error = new Error('Run is not waiting for a human decision');
        error.status = 409;
        throw error;
      }

      const at = now();
      current.approval = { decision, at };
      const nextStep = decision === 'approve' ? 'finish' : 'rejected';
      const transitioned = applyTransition(current, nextStep, {
        at,
        humanDecision: decision,
      });
      Object.assign(current, transitioned);

      store.addEvent(state, {
        id: randomUUID(),
        type: decision === 'approve' ? 'human_approved' : 'human_rejected',
        at,
        runId: current.id,
        pr: current.pr,
        step: 'awaiting_approval',
        decision,
        link: runLink(current.id),
      });
      store.addEvent(state, {
        id: randomUUID(),
        type: 'step_entered',
        at,
        runId: current.id,
        pr: current.pr,
        step: current.currentStep,
        link: runLink(current.id),
      });

      if (decision === 'reject') {
        const rejected = completeCurrentStep(current, {
          at,
          status: 'rejected',
          note: 'Human rejected this run. It will not finish.',
        });
        Object.assign(current, rejected);
        store.addEvent(state, {
          id: randomUUID(),
          type: 'run_rejected',
          at,
          runId: current.id,
          pr: current.pr,
          step: current.currentStep,
          link: runLink(current.id),
        });
      }

      return { run: current, idempotent: false };
    });

    if (outcome.watch) {
      if (!watch) {
        const error = new Error('Watch runs are not enabled');
        error.status = 409;
        throw error;
      }
      return watch.decideWatchRun(runId, decision);
    }

    if (decision === 'approve' && !outcome.idempotent) {
      queueMicrotask(() => {
        drive(runId).catch((error) => {
          console.error(`drive failed for ${runId}:`, error);
        });
      });
    }

    return outcome;
  }

  return {
    createRun,
    drive,
    decide,
    blockedPayload,
    listBlocked() {
      return store.listBlocked().map(blockedPayload);
    },
  };
}
