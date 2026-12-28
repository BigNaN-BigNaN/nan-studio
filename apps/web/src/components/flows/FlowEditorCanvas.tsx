import {
  asAgentId,
  asPlanEdgeId,
  asPlanNodeId,
  type CanvasDocument,
  type FlowDocument,
  type FlowSourceNode,
  type PlanEdge,
  type PlanNodeId,
} from '@nan-studio/protocol';
import { useMemo, useRef, useState } from 'react';
import { useRegisterContextMenuProvider } from '../../interaction/InteractionContext.js';
import type { CanvasNode } from '../canvas/canvasDisplayTypes.js';
import { type DisplaySidecar, normalizeSidecarState } from '../canvas/canvasSidecarStore.js';
import { PlanTopologyCanvas, type PlanTopologyCanvasProps } from '../canvas/PlanTopologyCanvas.js';
import { type ClientFlowDiagnostic, parseCanvasPositionsSafe } from './flowGraphLayout.js';

const labels = {
  start: '开始',
  end: '结束',
  task: '任务',
  gate: '审批',
  fork: '并行',
  join: '汇合',
  branch: '条件',
};
const additions = { task: '任务节点', parallel: '并行分支', join: '汇合收口', gate: '人工验收' } as const;
const noop = () => {};

export function readFlowDisplay(json?: string): DisplaySidecar {
  let display: CanvasDocument['display'];
  try {
    if (json) display = (JSON.parse(json) as CanvasDocument).display;
  } catch {
    /* Older layouts may be absent or unreadable. */
  }
  const state = normalizeSidecarState({ ...display, schemaVersion: 1, materials: [] });
  const workOverrides = { ...state.workOverrides };
  for (const [id, position] of Object.entries(parseCanvasPositionsSafe(json))) {
    workOverrides[id] = { ...workOverrides[id], position };
  }
  return { ...state, workOverrides };
}

export function writeFlowDisplay(doc: FlowDocument, state: DisplaySidecar, previous?: string) {
  const ids = new Set(doc.nodes.map((n) => n.id));
  const workOverrides = Object.fromEntries(Object.entries(state.workOverrides).filter(([id]) => ids.has(id)));
  const nodes = Object.fromEntries(
    Object.entries(workOverrides).flatMap(([id, v]) =>
      v.position ? [[id, { x: v.position.x, y: v.position.y }]] : [],
    ),
  );
  const { strokes, annotations, groups, groupOverrides } = state;
  const old: CanvasDocument | undefined = previous ? JSON.parse(previous) : undefined;
  if (old && old.schemaVersion > 1) throw Error('画布版本过高，请升级后再保存');
  const layout: CanvasDocument = {
    ...old,
    schemaVersion: 1,
    flowId: doc.id,
    nodes,
    display: {
      schemaVersion: 1,
      workOverrides,
      strokes,
      ...(annotations && { annotations }),
      ...(groups && { groups }),
      ...(groupOverrides && { groupOverrides }),
    },
  };
  return JSON.stringify(layout, null, 2);
}

export function flowGraph(doc: FlowDocument) {
  const nodes: CanvasNode[] = doc.nodes.map((n) => ({
    id: asPlanNodeId(n.id),
    kind: 'run',
    status: 'draft',
    draft: true,
    title: n.name || n.id,
    ...(n.executor?.kind === 'agent' && {
      agentId: asAgentId(n.executor.agentRef),
      goal: n.executor.prompt.template,
    }),
  }));
  const edges: PlanEdge[] = doc.edges.map((e, i) => ({
    id: asPlanEdgeId(e.id ?? `e_${i}_${e.from}_${e.to}`),
    from: asPlanNodeId(e.from),
    to: asPlanNodeId(e.to),
    kind: e.back ? 'repair' : 'branch',
    draft: true,
  }));
  return {
    nodes,
    edges,
    steps: new Map(doc.nodes.map((n) => [n.id, { kind: n.kind, label: labels[n.kind] }])),
    wires: new Map(
      doc.edges.map((e, i) => [
        String(edges[i]!.id),
        {
          back: !!e.back,
          label: e.back
            ? e.back.kind === 'reject'
              ? '打回'
              : '循环'
            : e.exit === 'approve'
              ? '通过'
              : e.exit,
        },
      ]),
    ),
  };
}

interface Props {
  doc: FlowDocument;
  agents: PlanTopologyCanvasProps['agents'];
  diagnostics: readonly ClientFlowDiagnostic[];
  selected: string | null;
  display: DisplaySidecar;
  onDisplay: (state: DisplaySidecar) => void;
  onSelect: (id: string | null) => void;
  onEdit: (id: string) => void;
  onName: (id: string, name: string) => void;
  onConnect: (from: string, to: string, kind: 'forward' | 'reject') => void;
  onDeleteNode: (id: string) => void;
  onDeleteEdge: (id: string) => void;
  onAdd: (kind: keyof typeof additions) => void;
}

export function FlowEditorCanvas({
  doc,
  agents,
  diagnostics,
  selected,
  display,
  onDisplay,
  onSelect,
  onEdit,
  onName,
  onConnect,
  onDeleteNode,
  onDeleteEdge,
  onAdd,
}: Props) {
  const actions = useRef<NonNullable<PlanTopologyCanvasProps['canvasActionsRef']>['current']>(null);
  const [multi, setMulti] = useState<readonly PlanNodeId[]>([]);
  const [edge, setEdge] = useState<string | null>(null);
  const graph = useMemo(() => flowGraph(doc), [doc]);
  const initial = useRef(display);
  useRegisterContextMenuProvider('flow-editor', (req) => {
    const target = req.target;
    if (target.kind === 'flow-pane' && target.editable)
      return [
        ...Object.entries(additions).map(([key, name]) => ({
          kind: 'item' as const,
          id: 'lf-add-' + key,
          label: '+ ' + name,
          onSelect: () => onAdd(key as keyof typeof additions),
        })),
        { kind: 'separator', id: 'lf-pane-sep' },
        { kind: 'item', id: 'lf-auto-layout', label: '整理布局', onSelect: () => actions.current?.layout() },
        { kind: 'item', id: 'lf-fit-view', label: '适应画布', onSelect: () => actions.current?.fitView() },
      ];
    if (target.kind === 'flow-edge' && target.editable)
      return [
        {
          kind: 'item',
          id: 'lf-edge-delete',
          label: '删除此连线',
          danger: true,
          onSelect: () => onDeleteEdge(target.edgeId),
        },
      ];
    if (target.kind === 'flow-node' && target.editable) {
      const step = graph.steps.get(target.nodeId);
      if (!step) return null;
      return [
        { kind: 'item', id: 'lf-node-edit', label: '编辑节点属性', onSelect: () => onEdit(target.nodeId) },
        ...(['start', 'end'].includes(step.kind)
          ? []
          : [
              {
                kind: 'item' as const,
                id: 'lf-node-delete',
                label: '删除节点',
                danger: true,
                onSelect: () => onDeleteNode(target.nodeId),
              },
            ]),
      ];
    }
    return null;
  });
  return (
    <PlanTopologyCanvas
      nodes={graph.nodes}
      edges={graph.edges}
      runs={[]}
      workStatesById={{}}
      agents={agents ?? []}
      canvasActionsRef={actions}
      showArchived={false}
      selectedNodeId={selected}
      onSelectNode={(id) => {
        setEdge(null);
        onSelect(id);
      }}
      onDoubleClickPlanNode={onEdit}
      multiSelectedIds={multi}
      onClearMultiSelection={() => setMulti([])}
      onToggleMultiSelect={(id, checked) =>
        setMulti((prev) => (checked ? [...new Set([...prev, id])] : prev.filter((x) => x !== id)))
      }
      onDeleteSelectedPlanNodes={(nodes) => {
        for (const n of nodes) onDeleteNode(n.id);
      }}
      onOpenFiles={noop}
      onOpenFlowModal={noop}
      onConnectWire={(from, to, reject) => onConnect(from, to, reject ? 'reject' : 'forward')}
      flowEditor={{
        steps: graph.steps,
        wires: graph.wires,
        initial: initial.current,
        onDisplay,
        onName,
        diagnostics,
        selectedEdge: edge,
        selectEdge: (id) => {
          onSelect(null);
          setEdge(id);
        },
        deleteEdge: onDeleteEdge,
        add: (
          <button type="button" onClick={() => onAdd('task')}>
            + 任务节点
          </button>
        ),
      }}
    />
  );
}
