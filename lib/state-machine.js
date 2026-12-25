export const STEPS = [
  'pickup',
  'implement',
  'review',
  'awaiting_approval',
  'finish',
  'rejected',
];

export const STEP_LABELS = {
  pickup: 'Pick up work',
  implement: 'Implement',
  review: 'Review',
  awaiting_approval: 'Wait for human approval',
  finish: 'Finish',
  rejected: 'Rejected',
};

const OPTIONAL_STEPS = new Set(['implement', 'review']);

export const HUMAN_GATE_STEP = 'awaiting_approval';
export const DECISION_NEEDED = 'Approve or reject this run before it can finish';

export class IllegalTransitionError extends Error {
  constructor(from, to) {
    super(`Illegal transition: ${from} -> ${to}`);
    this.name = 'IllegalTransitionError';
    this.from = from;
    this.to = to;
  }
}

export class HumanGateError extends Error {
  constructor(step) {
    super(`Run is blocked on a human at step ${step}`);
    this.name = 'HumanGateError';
    this.step = step;
  }
}

export function isHumanGate(step) {
  return step === HUMAN_GATE_STEP;
}

export function canTransition(from, to, skippedSteps) {
  return allowedTransitions(from, skippedSteps).includes(to);
}

export function allowedTransitions(from, skippedSteps = []) {
  if (isHumanGate(from)) return ['finish', 'rejected'];
  const index = STEPS.indexOf(from);
  if (index === -1 || index >= STEPS.indexOf(HUMAN_GATE_STEP)) return [];
  return [STEPS.slice(index + 1).find((step) => !OPTIONAL_STEPS.has(step) || !skippedSteps.includes(step))];
}

export function startRun({ id, pr, at, skippedSteps = [] }) {
  const timestamp = at ?? new Date().toISOString();
  return {
    id,
    kind: 'demo',
    pr,
    skippedSteps: skippedSteps.filter((step) => OPTIONAL_STEPS.has(step)),
    currentStep: 'pickup',
    blockedOnHuman: false,
    decisionNeeded: null,
    blockedAt: null,
    history: [
      {
        step: 'pickup',
        enteredAt: timestamp,
        exitedAt: null,
        note: null,
      },
    ],
    approval: null,
    notes: [],
    events: [],
    commentLoop: null,
    status: 'running',
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export function applyTransition(run, toStep, { at, humanDecision, note } = {}) {
  const from = run.currentStep;
  if (!canTransition(from, toStep, run.skippedSteps)) {
    throw new IllegalTransitionError(from, toStep);
  }

  if (isHumanGate(from)) {
    if (!humanDecision) {
      throw new HumanGateError(from);
    }
    if (toStep === 'finish' && humanDecision !== 'approve') {
      throw new HumanGateError(from);
    }
    if (toStep === 'rejected' && humanDecision !== 'reject') {
      throw new HumanGateError(from);
    }
  }

  const timestamp = at ?? new Date().toISOString();
  const history = run.history.map((entry, index) => {
    if (index === run.history.length - 1 && entry.exitedAt == null) {
      return { ...entry, exitedAt: timestamp };
    }
    return entry;
  });

  history.push({
    step: toStep,
    enteredAt: timestamp,
    exitedAt: null,
    note: note ?? null,
  });

  const blocked = isHumanGate(toStep);
  return {
    ...run,
    currentStep: toStep,
    blockedOnHuman: blocked,
    decisionNeeded: blocked ? DECISION_NEEDED : null,
    blockedAt: blocked ? timestamp : null,
    history,
    updatedAt: timestamp,
    status: toStep === 'rejected' ? 'rejected' : run.status,
  };
}

export function completeCurrentStep(run, { at, note, status } = {}) {
  const timestamp = at ?? new Date().toISOString();
  const history = run.history.map((entry, index) => {
    if (index === run.history.length - 1 && entry.exitedAt == null) {
      return {
        ...entry,
        exitedAt: timestamp,
        note: note ?? entry.note,
      };
    }
    return entry;
  });

  return {
    ...run,
    history,
    updatedAt: timestamp,
    status: status ?? run.status,
    blockedOnHuman: false,
    decisionNeeded: null,
  };
}

export function recordNote(run, note, at) {
  const timestamp = at ?? new Date().toISOString();
  const history = run.history.map((entry, index) => {
    if (index === run.history.length - 1) {
      return { ...entry, note };
    }
    return entry;
  });
  return {
    ...run,
    notes: [...run.notes, { at: timestamp, step: run.currentStep, text: note }],
    history,
    updatedAt: timestamp,
  };
}
