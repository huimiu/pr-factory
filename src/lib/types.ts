export type DemoStepId =
  | 'pickup'
  | 'implement'
  | 'review'
  | 'awaiting_approval'
  | 'finish'
  | 'rejected';

export type WatchStepId =
  | 'watching'
  | 'comment_loop'
  | 'awaiting_approval'
  | 'finish'
  | 'rejected';

export type StepId = DemoStepId | WatchStepId;

export type StepVisualState = 'pending' | 'completed' | 'current' | 'waiting' | 'rejected';

export type HistoryEntry = {
  step: StepId;
  enteredAt: string;
  exitedAt: string | null;
  note: string | null;
};

export type PullRequestRef = {
  repo: string;
  number: number;
  title: string;
  url: string;
  headRef?: string | null;
  headSha?: string | null;
};

export type RunComment = {
  id: string;
  kind: string;
  author: string;
  body: string;
  url: string | null;
  path: string | null;
};

export type RunCheck = {
  kind: string;
  name: string;
  conclusion: string;
  url: string | null;
  headSha: string | null;
};

export type RunEvent = {
  id: string;
  type: string;
  at: string;
  source?: string;
  deliveryId?: string;
  event?: string;
  action?: string | null;
  comment?: RunComment | null;
  check?: RunCheck | null;
  step?: StepId;
  blockedOnHuman?: boolean;
};

export type CommentDecision = {
  inScope: boolean;
  reasonable: boolean;
  ambiguous: boolean;
  reason: string;
};

export type CommentLoopRound = {
  round: number;
  startedAt: string;
  finishedAt: string | null;
  currentStep: StepId;
  comment: RunComment;
  decision: CommentDecision | null;
  action: string;
  blockedOnHuman: boolean;
  note: string | null;
  resolved?: boolean;
};

export type Run = {
  id: string;
  kind?: 'demo' | 'watch';
  pr: PullRequestRef;
  skippedSteps?: ('implement' | 'review')[];
  currentStep: StepId;
  blockedOnHuman: boolean;
  decisionNeeded: string | null;
  blockedAt: string | null;
  history: HistoryEntry[];
  approval: { decision: 'approve' | 'reject'; at: string } | null;
  notes: { at: string; step: StepId; text: string }[];
  events?: RunEvent[];
  commentLoop?: {
    maxRounds: number;
    roundsCompleted: number;
    status: string;
    rounds: CommentLoopRound[];
  } | null;
  pendingComments?: RunComment[];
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

export type WatchTarget = {
  id: string;
  kind: 'repo' | 'pull';
  repo: string;
  number?: number;
  url: string;
  source: 'page' | 'seed';
  addedAt: string;
};

export type PublicConfig = {
  watchedRepos: string[];
  seedRepos?: string[];
  commentLoopMaxRounds: number;
  githubPollMs: number;
  copilotModel: string;
  copilotReasoningEffort: string;
  webhookConfigured: boolean;
  githubTokenConfigured: boolean;
  copilotConfigured: boolean;
  githubClient: string;
  copilotAgent: string;
};

export type ReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export type AgentNodeSettings = {
  enabled: boolean;
  model: string;
  reasoningEffort: ReasoningEffort | null;
};

export type WorkflowSettings = {
  implement: AgentNodeSettings;
  review: boolean;
  watchComments: AgentNodeSettings;
};

export type WorkflowSettingsResponse = {
  settings: WorkflowSettings;
  reasoningEfforts: ReasoningEffort[];
};

export type WorkflowModel = {
  id: string;
  name: string;
  reasoningEfforts: ReasoningEffort[];
};

export type Snapshot = {
  runs: Run[];
  blocked: BlockedRun[];
  config?: PublicConfig;
  watchTargets?: WatchTarget[];
  workflowSettings?: WorkflowSettings;
  generatedAt: string;
};
