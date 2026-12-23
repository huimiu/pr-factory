import { useEffect, useState } from 'react';
import { AlertCircleIcon, FactoryIcon } from 'lucide-react';
import { toast } from 'sonner';
import { RunFlowchart } from '@/components/run-flowchart';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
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
import type { Run, Snapshot } from '@/lib/types';

function runBadge(run: Run) {
  if (run.blockedOnHuman) {
    return <Badge className="bg-status-waiting text-background">Waiting for approval</Badge>;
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
          {run.approval ? (
            <span>
              Human {run.approval.decision} recorded at {formatTime(run.approval.at)}
            </span>
          ) : null}
        </div>
        <RunFlowchart run={run} />
        {run.blockedOnHuman ? (
          <Alert>
            <AlertCircleIcon />
            <AlertTitle>Waiting for approval</AlertTitle>
            <AlertDescription>
              Decision needed: {run.decisionNeeded}. This run will not finish or merge until a person decides.
            </AlertDescription>
          </Alert>
        ) : null}
      </CardContent>
      <CardFooter className="flex flex-wrap gap-2">
        {run.blockedOnHuman ? (
          <>
            <Button data-approve={run.id} onClick={() => onDecide(run.id, 'approve')}>
              Approve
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
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [liveState, setLiveState] = useState<'connecting' | 'live' | 'error'>('connecting');
  const [starting, setStarting] = useState(false);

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

  const runs = snapshot?.runs ?? [];
  const blocked = snapshot?.blocked ?? [];

  return (
    <div className="mx-auto flex min-h-svh w-full max-w-6xl flex-col gap-6 px-4 py-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex flex-col gap-2">
          <p className="text-xs tracking-widest text-muted-foreground uppercase">Hui · local factory</p>
          <h1 className="font-heading text-3xl font-medium">PR Factory</h1>
          <p className="max-w-2xl text-muted-foreground">
            Each run moves through pickup, implement, review, then stops at the human gate.
            Nothing finishes, and nothing is merged, until a person approves.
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
          <Button onClick={startDemo} disabled={starting}>
            {starting ? <Spinner data-icon="inline-start" /> : null}
            Start demo run
          </Button>
        </div>
      </header>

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
