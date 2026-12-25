import type { Run, StepId, StepVisualState } from '@/lib/types';

export const STEP_LABELS: Record<StepId, string> = {
  pickup: 'Pick up work',
  implement: 'Implement',
  review: 'Code review',
  watching: 'Watch pull request',
  comment_loop: 'Handle review comments',
  awaiting_approval: 'Wait for human approval',
  finish: 'Finish',
  rejected: 'Rejected',
};

export const FLOW_STEPS: StepId[] = [
  'pickup',
  'implement',
  'review',
  'awaiting_approval',
  'finish',
  'rejected',
];

export const WATCH_FLOW_STEPS: StepId[] = [
  'watching',
  'comment_loop',
  'awaiting_approval',
  'finish',
  'rejected',
];

export function stepsForRun(run: Run): StepId[] {
  if (run.kind === 'watch') return WATCH_FLOW_STEPS;
  return FLOW_STEPS.filter((step) => !run.skippedSteps?.some((skipped) => skipped === step));
}

export function stepVisualState(run: Run, step: StepId): StepVisualState {
  const entry = [...run.history].reverse().find((item) => item.step === step);

  if (step === 'rejected') {
    if (run.currentStep === 'rejected' || run.status === 'rejected') return 'rejected';
    return 'pending';
  }

  if (run.currentStep === step) {
    if (step === 'awaiting_approval' && run.blockedOnHuman) return 'waiting';
    if (step === 'finish' && run.status === 'finished') return 'completed';
    return 'current';
  }

  if (entry?.exitedAt) return 'completed';
  if (entry) return 'current';
  return 'pending';
}

export function formatTime(value: string | null | undefined) {
  if (!value) return 'in progress';
  return new Date(value).toLocaleString();
}
