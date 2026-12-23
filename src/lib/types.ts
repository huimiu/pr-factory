export type StepId =
  | 'pickup'
  | 'implement'
  | 'review'
  | 'awaiting_approval'
  | 'finish'
  | 'rejected';

export type StepVisualState = 'pending' | 'completed' | 'current' | 'waiting' | 'rejected';

export type HistoryEntry = {
  step: StepId;
  enteredAt: string;
  exitedAt: string | null;
  note: string | null;
};

export type Run = {
  id: string;
  pr: {
    repo: string;
    number: number;
    title: string;
    url: string;
  };
  currentStep: StepId;
  blockedOnHuman: boolean;
  decisionNeeded: string | null;
  blockedAt: string | null;
  history: HistoryEntry[];
  approval: { decision: 'approve' | 'reject'; at: string } | null;
  notes: { at: string; step: StepId; text: string }[];
  status: 'running' | 'finished' | 'rejected';
  createdAt: string;
  updatedAt: string;
};

export type BlockedRun = {
  runId: string;
  pr: Run['pr'];
  step: StepId;
  decisionNeeded: string;
  blockedAt: string | null;
  link: string;
};

export type Snapshot = {
  runs: Run[];
  blocked: BlockedRun[];
  generatedAt: string;
};
