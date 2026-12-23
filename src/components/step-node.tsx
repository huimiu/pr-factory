import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import type { StepVisualState } from '@/lib/types';

export type StepNodeData = {
  label: string;
  state: StepVisualState;
  step: string;
};

export type StepFlowNode = Node<StepNodeData, 'step'>;

const STATE_LABEL: Record<StepVisualState, string> = {
  pending: 'Pending',
  completed: 'Completed',
  current: 'Current',
  waiting: 'Waiting',
  rejected: 'Rejected',
};

function badgeVariant(state: StepVisualState) {
  if (state === 'rejected') return 'destructive' as const;
  if (state === 'current') return 'default' as const;
  if (state === 'completed' || state === 'waiting') return 'secondary' as const;
  return 'outline' as const;
}

export function StepNode({ data }: NodeProps<StepFlowNode>) {
  return (
    <div
      data-step={data.step}
      data-step-state={data.state}
      className={cn(
        'min-w-40 rounded-xl border bg-card px-3 py-2 text-card-foreground shadow-sm',
        data.state === 'pending' && 'border-border bg-muted/40 text-muted-foreground',
        data.state === 'completed' && 'border-status-complete bg-status-complete/15',
        data.state === 'current' && 'border-status-current bg-status-current/20 ring-2 ring-status-current/40',
        data.state === 'waiting' && 'border-status-waiting bg-status-waiting/20 ring-2 ring-status-waiting/50',
        data.state === 'rejected' && 'border-status-rejected bg-status-rejected/20 ring-2 ring-status-rejected/40',
      )}
    >
      <Handle type="target" position={Position.Left} className="!bg-muted-foreground" />
      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium text-card-foreground">{data.label}</p>
        <Badge
          variant={badgeVariant(data.state)}
          className={cn(
            data.state === 'completed' && 'bg-status-complete text-background',
            data.state === 'current' && 'bg-status-current text-background',
            data.state === 'waiting' && 'bg-status-waiting text-background',
            data.state === 'rejected' && 'bg-status-rejected text-background',
          )}
        >
          {STATE_LABEL[data.state]}
        </Badge>
      </div>
      <Handle type="source" position={Position.Right} className="!bg-muted-foreground" />
      {data.step === 'awaiting_approval' ? (
        <Handle id="reject" type="source" position={Position.Bottom} className="!bg-muted-foreground" />
      ) : null}
      {data.step === 'rejected' ? (
        <Handle type="target" position={Position.Top} className="!bg-muted-foreground" />
      ) : null}
    </div>
  );
}
