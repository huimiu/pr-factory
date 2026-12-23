import { useMemo } from 'react';
import {
  Background,
  MarkerType,
  ReactFlow,
  type Edge,
} from '@xyflow/react';
import { StepNode, type StepFlowNode } from '@/components/step-node';
import { FLOW_STEPS, STEP_LABELS, stepVisualState } from '@/lib/run-flow';
import type { Run, StepId } from '@/lib/types';

const nodeTypes = { step: StepNode };

const POSITIONS: Record<StepId, { x: number; y: number }> = {
  pickup: { x: 0, y: 24 },
  implement: { x: 210, y: 24 },
  review: { x: 420, y: 24 },
  awaiting_approval: { x: 630, y: 24 },
  finish: { x: 880, y: 24 },
  rejected: { x: 630, y: 170 },
};

function edgeActive(run: Run, from: StepId, to: StepId) {
  const fromState = stepVisualState(run, from);
  const toState = stepVisualState(run, to);
  if (toState === 'pending') return false;
  return fromState === 'completed' || fromState === 'current' || fromState === 'waiting' || fromState === 'rejected';
}

export function RunFlowchart({ run }: { run: Run }) {
  const nodes = useMemo<StepFlowNode[]>(
    () =>
      FLOW_STEPS.map((step) => ({
        id: step,
        type: 'step',
        position: POSITIONS[step],
        data: {
          step,
          label: STEP_LABELS[step],
          state: stepVisualState(run, step),
        },
        draggable: false,
        selectable: false,
      })),
    [run],
  );

  const edges = useMemo<Edge[]>(() => {
    const pairs: Array<[StepId, StepId, string?]> = [
      ['pickup', 'implement'],
      ['implement', 'review'],
      ['review', 'awaiting_approval'],
      ['awaiting_approval', 'finish'],
      ['awaiting_approval', 'rejected', 'reject'],
    ];

    return pairs.map(([source, target, sourceHandle]) => {
      const active = edgeActive(run, source, target);
      return {
        id: `${source}-${target}`,
        source,
        target,
        sourceHandle,
        markerEnd: { type: MarkerType.ArrowClosed },
        animated: active && (run.currentStep === target || (target === 'awaiting_approval' && run.blockedOnHuman)),
        style: {
          stroke: active ? 'var(--foreground)' : 'var(--border)',
          strokeWidth: active ? 2 : 1,
        },
      };
    });
  }, [run]);

  return (
    <div
      className="h-80 w-full overflow-hidden rounded-lg border bg-card"
      data-flowchart-run={run.id}
      data-current-step={run.currentStep}
      data-blocked={run.blockedOnHuman ? 'yes' : 'no'}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView
        fitViewOptions={{ padding: 0.28 }}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        panOnDrag={false}
        zoomOnScroll={false}
        zoomOnPinch={false}
        zoomOnDoubleClick={false}
        preventScrolling={false}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={18} color="var(--muted-foreground)" bgColor="var(--card)" />
      </ReactFlow>
    </div>
  );
}
