import {
  asAgentId,
  asPlanEdgeId,
  asPlanNodeId,
  type CanvasDocument,
  type FlowDocument,
  type FlowSourceNode,
  type PlanEdge,
  type PlanNodeId,
  type SubPlanItem,
} from '@nan-studio/protocol';
import { useMemo, useRef, useState } from 'react';
import { useRegisterContextMenuProvider } from '../../interaction/InteractionContext.js';
import type { CanvasNode } from '../canvas/display/canvasDisplayTypes.js';
import { type DisplaySidecar, normalizeSidecarState } from '../canvas/display/canvasSidecarStore.js';
import { PlanTopologyCanvas, type PlanTopologyCanvasProps } from '../canvas/PlanTopologyCanvas.js';
import { type ClientFlowDiagnostic, parseCanvasPositionsSafe } from './flowGraphLayout.js';

import { inputRows, type ReferenceFocus, templateTasks } from './templateReferences.js';

const labels = {
  start: '开始',
  end: '结束',
  task: '任务',
  gate: '审批',
  fork: '并行',
  join: '汇合',
  branch: '条件',
};
const icons = {
  start: 'root',
  end: 'land',
  task: 'run',
  gate: 'wait',
  fork: 'branch_fork',
  join: 'join',
  branch: 'planner',
} as const satisfies Record<FlowSourceNode['kind'], CanvasNode['kind']>;
export const planSteps = {
  work: '任务',
  run: '单聊',
  join: '汇合',
  branch_fork: '拉出分支',
  branch_merge: '合回分支',
} as const;
export const subPlanWireId = (from: string, to: string) => encodeURIComponent(JSON.stringify([from, to]));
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
    const saved = workOverrides[id]?.position;
    if (saved?.x !== position.x || saved.y !== position.y)
      workOverrides[id] = { ...workOverrides[id], position };
  }
  return { ...state, workOverrides };
}

export function writeFlowDisplay(doc: FlowDocument, state: DisplaySidecar, previous?: string) {
  const ids = new Set((doc.subPlan ?? doc.nodes).map((n) => n.id));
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

export function flowGraph(doc: FlowDocument, tasks = templateTasks(doc)) {
  const refs = new Map(
    tasks.map((n) => [
      n.id,
      {
        explicit: true,
        materialIds: [],
        nodeIds: [...new Set(inputRows(n).map((r) => asPlanNodeId(r.from)))],
      },
    ]),
  );
  const source = (id: string) => (refs.has(id) ? { sourceRefs: refs.get(id)! } : {});
  if (doc.subPlan) {
    const nodes: CanvasNode[] = doc.subPlan.map((n) => ({
      id: asPlanNodeId(n.id),
      ...source(n.id),
      kind: 'run',
      draft: true,
      status: 'draft',
      title: n.title || n.id,
      ...(n.agentId && { agentId: asAgentId(n.agentId) }),
      ...(n.goal && { goal: n.goal }),
    }));
    const edges: PlanEdge[] = doc.subPlan.flatMap((n) =>
      n.parents.map((from) => ({
        id: asPlanEdgeId(subPlanWireId(from, n.id)),
        from: asPlanNodeId(from),
        to: asPlanNodeId(n.id),
        kind: 'branch' as const,
        draft: true,
      })),
    );
    return {
      nodes,
      edges,
      steps: new Map(
        doc.subPlan.map((n) => [n.id, { kind: n.kind, label: planSteps[n.kind], icon: n.kind }]),
      ),
      wires: new Map(edges.map((e) => [String(e.id), { back: false, label: undefined }])),
    };
  }
  const nodes: CanvasNode[] = doc.nodes.map((n) => ({
    id: asPlanNodeId(n.id),
    ...source(n.id),
    kind: 'run',
    status: 'draft',
    draft: true,
    title: n.name || n.id,
    ...(n.executor?.kind === 'agent' && {
      agentId: asAgentId(n.executor.agentRef),
      goal: n.executor.prompt.template.replaceAll('{{input.goal}}', '本次目标'),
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
    steps: new Map(
      doc.nodes.map((n) => [n.id, { kind: n.kind, label: labels[n.kind], icon: icons[n.kind] }]),
    ),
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
  tasks: readonly FlowSourceNode[];
  onReferences: (focus: ReferenceFocus) => void;
  onReferenceChange: (from: string, to: string, add: boolean) => void;
  onCreateFrom: (from: string, ref: boolean) => void;
  readonly: boolean;
  agents: PlanTopologyCanvasProps['agents'];
  diagnostics: readonly ClientFlowDiagnostic[];
  selected: string | null;
  display: DisplaySidecar;
  onDisplay: (state: DisplaySidecar) => void;
  onSelect: (id: string | null) => void;
  onRelay: () => void;
  onEdit: (id: string) => void;
  onName: (id: string, name: string) => void;
  onConnect: (from: string, to: string, kind: 'forward' | 'reject') => void;
  onDeleteNode: (id: string) => void;
  onDeleteEdge: (id: string) => void;
  onAdd: (kind: keyof typeof additions) => void;
  onCopy: (id: string) => void;
  onInsert: (id: string) => void;
  onAddPlan: (kind: SubPlanItem['kind']) => void;
}

export function FlowEditorCanvas({
  doc,
  tasks,
  onReferences,
  onReferenceChange,
  onCreateFrom,
  readonly,
  agents,
  diagnostics,
  selected,
  display,
  onDisplay,
  onSelect,
  onRelay,
  onEdit,
  onName,
  onConnect,
  onDeleteNode,
  onDeleteEdge,
  onAdd,
  onInsert,
  onCopy,
  onAddPlan,
}: Props) {
  const actions = useRef<NonNullable<PlanTopologyCanvasProps['canvasActionsRef']>['current']>(null);
  const [multi, setMulti] = useState<readonly PlanNodeId[]>([]);
  const [edge, setEdge] = useState<string | null>(null);
  const graph = useMemo(() => flowGraph(doc, tasks), [doc, tasks]);
  const initial = useRef(display);
  useRegisterContextMenuProvider('flow-editor', (req) => {
    const target = req.target;
    if (target.kind === 'reference-edge' && target.template) {
      const { from, to } = target;
      return [
        {
          kind: 'item',
          id: 'lf-ref-view',
          label: '管理输入引用',
          onSelect: () => onReferences({ id: to, tab: 'inputs' }),
        },
        {
          kind: 'item',
          id: 'lf-ref-output',
          label: '查看来源槽位',
          onSelect: () => onReferences({ id: from, tab: 'outputs' }),
        },
        {
          kind: 'item',
          id: 'lf-ref-remove',
          label: '移除引用',
          danger: true,
          disabled: readonly,
          onSelect: () => onReferenceChange(from, to, false),
        },
      ];
    }
    if (target.kind === 'flow-pane' && target.editable)
      return [
        ...Object.entries(doc.subPlan ? planSteps : additions).map(([key, name]) => ({
          kind: 'item' as const,
          id: 'lf-add-' + key,
          label: '+ ' + name,
          onSelect: () =>
            doc.subPlan ? onAddPlan(key as SubPlanItem['kind']) : onAdd(key as keyof typeof additions),
        })),
        { kind: 'separator', id: 'lf-pane-sep' },
        { kind: 'item', id: 'lf-auto-layout', label: '整理布局', onSelect: () => actions.current?.layout() },
        { kind: 'item', id: 'lf-fit-view', label: '适应画布', onSelect: () => actions.current?.fitView() },
      ];
    if (target.kind === 'flow-edge' && target.editable)
      return [
        {
          kind: 'item',
          id: 'lf-insert',
          label: '插入任务',
          onSelect: () => {
            onInsert(target.edgeId);
            setEdge(null);
          },
        },
        {
          kind: 'item',
          id: 'lf-edge-delete',
          label: graph.wires.get(target.edgeId)?.back ? '移除打回线' : '断开流程',
          danger: true,
          onSelect: () => {
            setEdge(null);
            onDeleteEdge(target.edgeId);
          },
        },
      ];
    if (target.kind === 'flow-node' && target.editable) {
      const step = graph.steps.get(target.nodeId);
      if (!step) return null;
      return [
        { kind: 'item', id: 'lf-node-edit', label: '编辑节点属性', onSelect: () => onEdit(target.nodeId) },
        ...(tasks.some((n) => n.id === target.nodeId)
          ? [
              ...(
                [
                  ['inputs', '输入引用'],
                  ['outputs', '输出槽位'],
                  ['uses', '查看被引用'],
                ] as const
              ).map(([tab, label]) => ({
                kind: 'item' as const,
                id: 'lf-node-' + tab,
                label,
                onSelect: () => onReferences({ id: target.nodeId, tab }),
              })),
              { kind: 'separator' as const, id: 'lf-ref-sep' },
            ]
          : []),
        ...(step.kind === 'end'
          ? [{ kind: 'item' as const, id: 'lf-add-relay', label: '添加接力', onSelect: onRelay }]
          : []),
        ...(step.kind !== 'end'
          ? [
              {
                kind: 'item' as const,
                id: 'lf-node-next',
                label: '添加下游任务',
                onSelect: () => onCreateFrom(target.nodeId, false),
              },
            ]
          : []),
        ...(['start', 'end'].includes(step.kind)
          ? []
          : [
              {
                kind: 'item' as const,
                id: 'lf-node-copy',
                label: '复制节点',
                onSelect: () => onCopy(target.nodeId),
              },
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
      onExpandWork={noop}
      onRequestTabCreate={() => (doc.subPlan ? onAddPlan('work') : onAdd('task'))}
      references={{
        eligible: (id) => tasks.some((n) => n.id === id),
        open: (id, out) => onReferences({ id, tab: out ? 'outputs' : 'inputs' }),
        change: onReferenceChange,
        create: onCreateFrom,
        readonly,
      }}
      onConnectWire={(from, to, reject) => onConnect(from, to, reject ? 'reject' : 'forward')}
      flowEditor={{
        steps: graph.steps,
        ...(!readonly ? { onRelay } : {}),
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
        deleteEdge: (id) => {
          setEdge(null);
          onDeleteEdge(id);
        },
        add: (
          <button type="button" onClick={() => (doc.subPlan ? onAddPlan('work') : onAdd('task'))}>
            + 任务节点
          </button>
        ),
      }}
    />
  );
}
