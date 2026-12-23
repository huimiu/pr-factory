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
  if (state === 'waiting' || state === 'current') return 'default' as const;
  if (state === 'completed') return 'secondary' as const;
  return 'outline' as const;
}

export function StepNode({ data }: NodeProps<StepFlowNode>) {
  return (
    <div
      data-step={data.step}
      data-step-state={data.state}
      className={cn(
        'min-w-40 rounded-xl border bg-card px-3 py-2 text-card-foreground shadow-sm',
        data.state === 'pending' && 'border-border opacity-60',
        data.state === 'completed' && 'border-status-complete',
        data.state === 'current' && 'border-status-current ring-2 ring-status-current/30',
        data.state === 'waiting' && 'border-status-waiting ring-2 ring-status-waiting/40',
        data.state === 'rejected' && 'border-status-rejected ring-2 ring-status-rejected/30',
      )}
    >
      <Handle type="target" position={Position.Left} className="!bg-border" />
      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium">{data.label}</p>
        <Badge variant={badgeVariant(data.state)}>{STATE_LABEL[data.state]}</Badge>
      </div>
      <Handle type="source" position={Position.Right} className="!bg-border" />
      {data.step === 'awaiting_approval' ? (
        <Handle id="reject" type="source" position={Position.Bottom} className="!bg-border" />
      ) : null}
      {data.step === 'rejected' ? (
        <Handle type="target" position={Position.Top} className="!bg-border" />
      ) : null}
    </div>
  );
}
