export const WATCH_STEPS = [
  'watching',
  'comment_loop',
  'awaiting_approval',
  'finish',
  'rejected',
];

export const WATCH_STEP_LABELS = {
  watching: 'Watch pull request',
  comment_loop: 'Handle review comments',
  awaiting_approval: 'Wait for human approval',
  finish: 'Finish',
  rejected: 'Rejected',
};

export function startWatchRun({ id, pr, at, maxRounds }) {
  const timestamp = at ?? new Date().toISOString();
  return {
    id,
    kind: 'watch',
    pr,
    currentStep: 'watching',
    blockedOnHuman: false,
    decisionNeeded: null,
    blockedAt: null,
    history: [
      {
        step: 'watching',
        enteredAt: timestamp,
        exitedAt: null,
        note: null,
      },
    ],
    approval: null,
    notes: [],
    events: [],
    commentLoop: {
      maxRounds,
      roundsCompleted: 0,
      status: 'idle',
      rounds: [],
    },
    pendingComments: [],
    processedCommentIds: [],
    status: 'running',
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export function enterWatchStep(run, step, { at, note } = {}) {
  const timestamp = at ?? new Date().toISOString();
  const history = run.history.map((entry, index) => {
    if (index === run.history.length - 1 && entry.exitedAt == null) {
      return { ...entry, exitedAt: timestamp };
    }
    return entry;
  });
  history.push({
    step,
    enteredAt: timestamp,
    exitedAt: null,
    note: note ?? null,
  });
  return {
    ...run,
    currentStep: step,
    history,
    updatedAt: timestamp,
    status: step === 'rejected' ? 'rejected' : run.status,
  };
}

export function blockWatchRun(run, { at, decisionNeeded }) {
  const timestamp = at ?? new Date().toISOString();
  const moved = run.currentStep === 'awaiting_approval'
    ? run
    : enterWatchStep(run, 'awaiting_approval', { at: timestamp });
  return {
    ...moved,
    blockedOnHuman: true,
    decisionNeeded,
    blockedAt: timestamp,
    commentLoop: {
      ...moved.commentLoop,
      status: 'blocked',
    },
    updatedAt: timestamp,
  };
}

export function resumeWatchRun(run, { at, note } = {}) {
  const timestamp = at ?? new Date().toISOString();
  const moved = enterWatchStep(run, 'watching', { at: timestamp, note });
  return {
    ...moved,
    blockedOnHuman: false,
    decisionNeeded: null,
    blockedAt: null,
    commentLoop: {
      ...moved.commentLoop,
      status: moved.pendingComments.length > 0 ? 'queued' : 'idle',
      roundsCompleted: 0,
    },
    updatedAt: timestamp,
  };
}

export function finishWatchRun(run, { at, note } = {}) {
  const timestamp = at ?? new Date().toISOString();
  const moved = run.currentStep === 'finish'
    ? run
    : enterWatchStep(run, 'finish', { at: timestamp, note });
  const history = moved.history.map((entry, index) => {
    if (index === moved.history.length - 1 && entry.exitedAt == null) {
      return { ...entry, exitedAt: timestamp, note: note ?? entry.note };
    }
    return entry;
  });
  return {
    ...moved,
    history,
    blockedOnHuman: false,
    decisionNeeded: null,
    blockedAt: null,
    status: 'finished',
    updatedAt: timestamp,
  };
}
