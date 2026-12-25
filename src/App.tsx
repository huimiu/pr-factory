import { useEffect, useState, type FormEvent } from 'react';
import { AlertCircleIcon, FactoryIcon, Settings2Icon } from 'lucide-react';
import { toast } from 'sonner';
import { RunFlowchart } from '@/components/run-flowchart';
import { WorkflowSettingsPage } from '@/components/workflow-settings-page';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { Separator } from '@/components/ui/separator';
import { Spinner } from '@/components/ui/spinner';
import { Toaster } from '@/components/ui/sonner';
import { STEP_LABELS, formatTime } from '@/lib/run-flow';
import type { Run, Snapshot, WatchTarget } from '@/lib/types';

function runBadge(run: Run) {
  if (run.blockedOnHuman) {
    return <Badge className="bg-status-waiting text-background">Waiting for a human</Badge>;
  }
  if (run.status === 'finished') {
    return <Badge className="bg-status-complete text-background">Finished</Badge>;
  }
  if (run.status === 'rejected') return <Badge variant="destructive">Rejected</Badge>;
  return <Badge className="bg-status-current text-background">In progress</Badge>;
}

function RunCard({
  run,
  onDecide,
}: {
  run: Run;
  onDecide: (runId: string, decision: 'approve' | 'reject') => Promise<void>;
}) {
  return (
    <Card id={run.id} data-run-id={run.id} data-run-status={run.status} data-current-step={run.currentStep}>
      <CardHeader>
        <CardTitle>
          {run.pr.repo}#{run.pr.number}
        </CardTitle>
        <CardDescription>{run.pr.title}</CardDescription>
        <CardAction>{runBadge(run)}</CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap gap-2 text-sm text-muted-foreground">
          <span>Current step: {STEP_LABELS[run.currentStep]}</span>
          <span>Blocked on human: {run.blockedOnHuman ? 'yes' : 'no'}</span>
          {run.skippedSteps?.length ? (
            <span>Skipped: {run.skippedSteps.map((step) => STEP_LABELS[step]).join(', ')}</span>
          ) : null}
          {run.approval ? (
            <span>
              Human {run.approval.decision} recorded at {formatTime(run.approval.at)}
            </span>
          ) : null}
        </div>
        <RunFlowchart run={run} />
        {run.kind === 'watch' ? <WatchDetails run={run} /> : null}
        {run.blockedOnHuman ? (
          <Alert>
            <AlertCircleIcon />
            <AlertTitle>Waiting for a human</AlertTitle>
            <AlertDescription>
              Decision needed: {run.decisionNeeded?.replace(/\.+$/, '')}. This run will not finish or merge until a person decides.
            </AlertDescription>
          </Alert>
        ) : null}
      </CardContent>
      <CardFooter className="flex flex-wrap gap-2">
        {run.blockedOnHuman ? (
          <>
            <Button data-approve={run.id} onClick={() => onDecide(run.id, 'approve')}>
              {run.kind === 'watch' ? 'Acknowledge and continue watching' : 'Approve'}
            </Button>
            <Button
              data-reject={run.id}
              variant="destructive"
              onClick={() => onDecide(run.id, 'reject')}
            >
              Reject
            </Button>
          </>
        ) : null}
        <Dialog>
          <DialogTrigger render={<Button variant="outline" />}>View timestamps</DialogTrigger>
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>
                Step history for {run.pr.repo}#{run.pr.number}
              </DialogTitle>
              <DialogDescription>
                Each factory step records when it was entered and exited.
              </DialogDescription>
            </DialogHeader>
            <ol className="flex flex-col gap-3">
              {run.history.map((entry) => (
                <li key={`${entry.step}-${entry.enteredAt}`} className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{STEP_LABELS[entry.step]}</span>
                    <Badge variant={entry.step === 'rejected' ? 'destructive' : 'outline'}>
                      {entry.step === 'rejected'
                        ? 'Rejected'
                        : entry.exitedAt
                          ? 'Completed'
                          : run.blockedOnHuman && entry.step === 'awaiting_approval'
                            ? 'Waiting'
                            : 'Open'}
                    </Badge>
                  </div>
                  <p className="text-muted-foreground">Entered: {formatTime(entry.enteredAt)}</p>
                  <p className="text-muted-foreground">
                    Exited: {entry.exitedAt ? formatTime(entry.exitedAt) : 'still here'}
                  </p>
                  {entry.note ? <p>{entry.note}</p> : null}
                  <Separator />
                </li>
              ))}
            </ol>
          </DialogContent>
        </Dialog>
      </CardFooter>
    </Card>
  );
}

export default function App() {
  return window.location.pathname.replace(/\/$/, '') === '/settings'
    ? <WorkflowSettingsPage />
    : <RunsDashboard />;
}

function RunsDashboard() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [liveState, setLiveState] = useState<'connecting' | 'live' | 'error'>('connecting');
  const [starting, setStarting] = useState(false);
  const [watchInput, setWatchInput] = useState('');
  const [addingTarget, setAddingTarget] = useState(false);

  useEffect(() => {
    const source = new EventSource('/api/stream');
    source.onopen = () => setLiveState('live');
    source.onerror = () => setLiveState('error');
    source.onmessage = (event) => {
      setLiveState('live');
      setSnapshot(JSON.parse(event.data) as Snapshot);
    };
    return () => source.close();
  }, []);

  async function startDemo() {
    setStarting(true);
    try {
      const response = await fetch('/api/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ demo: true }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        toast.error(body.error || 'Could not start demo run');
      }
    } finally {
      setStarting(false);
    }
  }

  async function decide(runId: string, decision: 'approve' | 'reject') {
    const response = await fetch(`/api/runs/${runId}/${decision}`, { method: 'POST' });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      toast.error(body.error || `Could not ${decision} run`);
    }
  }

  async function addWatchTarget(event: FormEvent) {
    event.preventDefault();
    setAddingTarget(true);
    try {
      const response = await fetch('/api/watch-targets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: watchInput }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        toast.error(body.error || 'Could not add that watch target');
        return;
      }
      setWatchInput('');
    } finally {
      setAddingTarget(false);
    }
  }

  async function removeWatchTarget(target: WatchTarget) {
    const response = await fetch(`/api/watch-targets/${target.id}`, { method: 'DELETE' });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      toast.error(body.error || 'Could not remove that watch target');
    }
  }

  const runs = snapshot?.runs ?? [];
  const blocked = snapshot?.blocked ?? [];
  const targets = snapshot?.watchTargets ?? [];

  return (
    <div className="mx-auto flex min-h-svh w-full max-w-6xl flex-col gap-6 px-4 py-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-2">
          <p className="text-xs tracking-widest text-muted-foreground uppercase">Hui · local factory</p>
          <h1 className="font-heading text-3xl font-medium">PR Factory</h1>
          <p className="max-w-2xl text-muted-foreground">
            Demo runs execute the enabled steps, then stop at the human gate.
            Watched pull requests record GitHub events and run a bounded comment loop.
            Nothing is merged, and out-of-scope comments wait for a person.
          </p>
        </div>
        <div className="flex flex-col items-start gap-3 sm:items-end">
          <p className="text-sm text-muted-foreground" data-live-state={liveState}>
            {liveState === 'live'
              ? 'Live · server-sent events'
              : liveState === 'error'
                ? 'Live updates interrupted · retrying'
                : 'Connecting…'}
          </p>
          <div className="flex flex-wrap gap-2">
            <a href="/settings" className={buttonVariants({ variant: 'outline', className: 'cursor-pointer' })}>
              <Settings2Icon aria-hidden="true" />
              Workflow settings
            </a>
            <Button onClick={startDemo} disabled={starting}>
              {starting ? <Spinner data-icon="inline-start" /> : null}
              Start demo run
            </Button>
          </div>
        </div>
      </header>

      {snapshot?.config ? (
        <Alert>
          <AlertTitle>Watch configuration</AlertTitle>
          <AlertDescription>
            webhook secret {snapshot.config.webhookConfigured ? 'configured' : 'missing'}
            {' · '}
            GitHub token {snapshot.config.githubTokenConfigured ? 'configured' : 'missing'}
            {' · '}
            Copilot {snapshot.config.copilotAgent === 'fake' ? 'fake agent' : snapshot.config.copilotConfigured ? 'configured' : 'missing'}
            {' · '}
            PR comment monitoring {snapshot.workflowSettings?.watchComments.enabled === false ? 'paused' : 'on'}
            {' · '}
            round limit {snapshot.config.commentLoopMaxRounds}
          </AlertDescription>
        </Alert>
      ) : null}

      <Card data-watch-targets="panel">
        <CardHeader>
          <CardTitle>Watched repositories and pull requests</CardTitle>
          <CardDescription>
            Paste a pull request URL, a repository URL, or owner/repo. A pull request URL watches that pull request.
            A repository URL watches that repository&apos;s pull requests. These controls are open the same way Approve and Reject are.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <form className="flex flex-col gap-2 sm:flex-row" onSubmit={addWatchTarget}>
            <input
              data-watch-input="url"
              className="h-9 min-w-0 flex-1 rounded-lg border border-input bg-input/30 px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
              value={watchInput}
              onChange={(event) => setWatchInput(event.target.value)}
              placeholder="https://github.com/owner/repo/pull/123"
              autoComplete="off"
            />
            <Button type="submit" data-watch-add="submit" disabled={addingTarget || !watchInput.trim()}>
              {addingTarget ? <Spinner data-icon="inline-start" /> : null}
              Add
            </Button>
          </form>
          {targets.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-watch-empty="yes">
              Nothing is being watched yet. Add a pull request or repository to start.
            </p>
          ) : (
            <ul className="flex flex-col gap-2" data-watch-list="yes">
              {targets.map((target) => (
                <li
                  key={target.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/20 px-3 py-2"
                  data-watch-target={target.kind === 'pull' ? `${target.repo}#${target.number}` : target.repo}
                  data-watch-kind={target.kind}
                >
                  <div className="flex flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium">
                        {target.kind === 'pull' ? `${target.repo}#${target.number}` : target.repo}
                      </span>
                      <Badge variant="outline">
                        {target.kind === 'pull' ? 'Pull request' : 'Repository'}
                      </Badge>
                    </div>
                    <a className="text-sm text-muted-foreground underline-offset-4 hover:underline" href={target.url}>
                      {target.url}
                    </a>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    data-watch-remove={target.id}
                    onClick={() => removeWatchTarget(target)}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {blocked.length > 0 ? (
        <Alert>
          <AlertCircleIcon />
          <AlertTitle>
            {blocked.length} run{blocked.length === 1 ? '' : 's'} waiting for a human
          </AlertTitle>
          <AlertDescription>
            <ul className="flex flex-col gap-1">
              {blocked.map((item) => (
                <li key={item.runId}>
                  <a href={`#${item.runId}`}>
                    {item.pr.repo}#{item.pr.number}
                  </a>
                  {' · '}
                  step {STEP_LABELS[item.step]}
                  {' · '}
                  decision needed: {item.decisionNeeded}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}

      <section className="flex flex-col gap-4">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-lg font-medium">Runs</h2>
          <p className="text-sm text-muted-foreground">
            {runs.length} run{runs.length === 1 ? '' : 's'}
          </p>
        </div>

        {runs.length === 0 ? (
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <FactoryIcon />
              </EmptyMedia>
              <EmptyTitle>No runs yet</EmptyTitle>
              <EmptyDescription>
                Start a demo run to watch the flowchart stop at the human gate.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button onClick={startDemo} disabled={starting}>
                Start demo run
              </Button>
            </EmptyContent>
          </Empty>
        ) : (
          <div className="flex flex-col gap-4">
            {runs.map((run) => (
              <RunCard key={run.id} run={run} onDecide={decide} />
            ))}
          </div>
        )}
      </section>
      <Toaster />
    </div>
  );
}

function WatchDetails({ run }: { run: Run }) {
  const events = run.events ?? [];
  const rounds = run.commentLoop?.rounds ?? [];

  return (
    <div className="flex flex-col gap-4" data-watch-details={run.id}>
      <div className="flex flex-wrap gap-2 text-sm text-muted-foreground">
        <span data-loop-status={run.commentLoop?.status ?? 'idle'}>
          Comment loop: {run.commentLoop?.status ?? 'idle'}
        </span>
        <span>
          Rounds: {run.commentLoop?.roundsCompleted ?? 0}/{run.commentLoop?.maxRounds ?? 0}
        </span>
        <span>Pending comments: {run.pendingComments?.length ?? 0}</span>
      </div>

      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">Received events</h3>
        {events.length === 0 ? (
          <p className="text-sm text-muted-foreground">No GitHub events recorded yet.</p>
        ) : (
          <ol className="flex flex-col gap-2" data-event-list={run.id}>
            {events.map((event) => (
              <li
                key={event.id}
                className="rounded-lg border bg-muted/20 px-3 py-2 text-sm"
                data-event-type={event.event ?? event.type}
                data-comment-id={event.comment?.id ?? ''}
                data-check-name={event.check?.name ?? ''}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline">{event.event ?? event.type}</Badge>
                  <span className="text-muted-foreground">{formatTime(event.at)}</span>
                  {event.action ? <span>action {event.action}</span> : null}
                </div>
                {event.comment ? (
                  <p className="mt-1">
                    Comment from {event.comment.author}: {event.comment.body}
                  </p>
                ) : null}
                {event.check ? (
                  <p className="mt-1">
                    Check {event.check.name}: {event.check.conclusion}
                  </p>
                ) : null}
              </li>
            ))}
          </ol>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">Comment loop rounds</h3>
        {rounds.length === 0 ? (
          <p className="text-sm text-muted-foreground">No comment rounds yet.</p>
        ) : (
          <ol className="flex flex-col gap-2" data-round-list={run.id}>
            {rounds.map((round) => (
              <li
                key={`${round.round}-${round.startedAt}`}
                className="rounded-lg border bg-muted/20 px-3 py-2 text-sm"
                data-round={round.round}
                data-round-action={round.action}
                data-in-scope={round.decision ? String(round.decision.inScope) : ''}
                data-blocked={round.blockedOnHuman ? 'yes' : 'no'}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline">Round {round.round}</Badge>
                  <span>{round.action}</span>
                  <span className="text-muted-foreground">{formatTime(round.startedAt)}</span>
                </div>
                <p className="mt-1">Comment: {round.comment.body}</p>
                {round.decision ? (
                  <p className="mt-1">
                    In scope: {round.decision.inScope ? 'yes' : 'no'}
                    {' · '}
                    Reasonable: {round.decision.reasonable ? 'yes' : 'no'}
                    {' · '}
                    Ambiguous: {round.decision.ambiguous ? 'yes' : 'no'}
                    {' · '}
                    {round.decision.reason}
                  </p>
                ) : null}
                <p className="mt-1 text-muted-foreground">
                  Blocked on human: {round.blockedOnHuman ? 'yes' : 'no'}
                </p>
                {round.note ? <p className="mt-1">{round.note}</p> : null}
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}
