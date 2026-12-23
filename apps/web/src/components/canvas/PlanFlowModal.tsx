import type {
  AgentCatalogEntry,
  FlowCatalogEntry,
  LeaseSummary,
  NodeId,
  PlanNode,
  PlanNodeId,
  PlanNodeMergeStatus,
  RunId,
  WorkId,
  WorkState,
} from '@nan-studio/protocol';
import { asNodeId } from '@nan-studio/protocol';
import {
  Background,
  BaseEdge,
  type Edge,
  EdgeLabelRenderer,
  type EdgeProps,
  getBezierPath,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useViewport,
} from '@xyflow/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  createElkInstance,
  type EdgeRoute,
  type ElkLike,
  estimateLabelSize,
  type LayoutPoint,
  layoutGenericGraphWithElk,
  roundedOrthogonalPath,
  routeMatches,
  SUBFLOW_ELK_OPTIONS,
} from './elkOrthogonalLayout.js';
import {
  buildSubflowInputs,
  computeSubflowLayoutSync,
  getSubflowNodeSize,
  resolveEffectiveMergeStatus,
  resolvePlanFlowDisplayModel,
  STEP_STATUS_LABELS,
  type SubflowEdgeLike,
  type SubflowNodeLike,
  shouldShowVirtualMergeNode,
  VIRTUAL_MERGE_NODE_ID,
} from './planFlowModel.js';

export interface PlanFlowModalProps {
  readonly open: boolean;
  readonly planNode: PlanNode | null;
  readonly focusNodeId?: NodeId | null;
  readonly workStatesById: Readonly<Record<string, WorkState | undefined>>;
  readonly workLoadErrorsById?: Readonly<Record<string, string | undefined>>;
  readonly flows: readonly FlowCatalogEntry[];
  readonly agents: readonly AgentCatalogEntry[];
  readonly branchByWorkId?: Readonly<Record<string, LeaseSummary>>;
  readonly onClose: () => void;
  readonly onOpenStepChat: (planNodeId: PlanNodeId, workId: WorkId, nodeId: NodeId) => void;
  readonly onOpenGateApproval: (planNodeId: PlanNodeId, workId: WorkId, nodeId: NodeId) => void;
  readonly onQuickResolveWorkConflict?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void | Promise<void>;
  readonly onOpenCustomResolveConflict?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void;
  readonly onContinueWorkMerge?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void | Promise<void>;
  readonly onAbortWorkMerge?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void | Promise<void>;
  readonly onOpenWorkResolveProgress?: (planNodeId: PlanNodeId, runId: RunId, lease?: LeaseSummary) => void;
  readonly onOpenWorkBranchDiff?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void;
}

interface ModalSubflowNodeData extends Record<string, unknown> {
  readonly kindTag: 'subflowNode';
  readonly planNodeId: PlanNodeId;
  readonly workState: WorkState | null;
  readonly innerNode: SubflowNodeLike;
  readonly status?: string;
  readonly hasMergeTail?: boolean;
  readonly agentLabel: string;
  readonly isHighlighted?: boolean;
  readonly onOpenGateApproval?: (planNodeId: PlanNodeId, workId: WorkId, nodeId: NodeId) => void;
}

interface ModalMergeNodeData extends Record<string, unknown> {
  readonly kindTag: 'subflowMergeNode';
  readonly planNodeId: PlanNodeId;
  readonly mergeStatus: PlanNodeMergeStatus;
  readonly branchSummary?: LeaseSummary;
  readonly conflictFiles: readonly string[];
  readonly resolveRunId?: RunId;
  readonly errorSummary?: string;
  readonly onQuickResolveWorkConflict?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void | Promise<void>;
  readonly onOpenCustomResolveConflict?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void;
  readonly onContinueWorkMerge?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void | Promise<void>;
  readonly onAbortWorkMerge?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void | Promise<void>;
  readonly onOpenWorkResolveProgress?: (planNodeId: PlanNodeId, runId: RunId, lease?: LeaseSummary) => void;
  readonly onOpenWorkBranchDiff?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void;
}

type ModalCanvasNodeData = ModalSubflowNodeData | ModalMergeNodeData;

interface ModalEdgeData extends Record<string, unknown> {
  readonly route?: EdgeRoute;
  readonly label?: string;
  readonly isBack?: boolean;
}

const MERGE_STAGE_LABELS: Readonly<Record<PlanNodeMergeStatus, string>> = {
  idle: '待合入',
  queued: '排队中',
  merging: '合入中…',
  conflict: '合入冲突',
  resolving: 'AI 解冲突中',
  resolved: '冲突已解',
  merged: '已合入',
};

let modalElkInstance: ElkLike | null = null;
function getModalElk(): ElkLike {
  if (!modalElkInstance) modalElkInstance = createElkInstance();
  return modalElkInstance;
}

function ModalSubflowRfNode({ data, selected }: NodeProps<Node<ModalSubflowNodeData>>) {
  const {
    planNodeId,
    workState,
    innerNode,
    status,
    hasMergeTail = false,
    agentLabel,
    isHighlighted = false,
    onOpenGateApproval,
  } = data;
  const [gateBusy, setGateBusy] = useState(false);
  const isGate = innerNode.kind === 'gate';
  const isAwaitingGate = Boolean(isGate && status === 'awaiting' && workState);
  const nodeState = workState?.nodes[innerNode.id as NodeId];
  const boxSize = getSubflowNodeSize(innerNode.kind);

  const tooltip = [
    innerNode.name,
    agentLabel,
    nodeState?.status === 'completed' ? nodeState.output?.summary : undefined,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div
      className={`plan-subflow-node st-${status ?? 'idle'} kind-${innerNode.kind} ${selected || isHighlighted ? 'selected' : ''} ${isHighlighted ? 'is-focus-highlighted' : ''}`}
      style={{ width: boxSize.width, minHeight: boxSize.height }}
      data-subflow-node-id={innerNode.id}
      data-testid={`plan-flow-modal-node-${innerNode.id}`}
      data-kind={innerNode.kind}
      data-status={status ?? 'idle'}
      title={tooltip}
    >
      {innerNode.kind !== 'start' && (
        <Handle type="target" position={Position.Left} id="in" className="lf-rf-handle" />
      )}

      <div className="lf-node-head">
        <span
          className={`plan-status-dot st-${status === 'running' ? 'blue' : status === 'completed' ? 'green' : status === 'failed' ? 'red' : status === 'awaiting' ? 'amber' : 'muted'}`}
        />
        <strong className="lf-node-title">{innerNode.name}</strong>
        {isAwaitingGate && workState && onOpenGateApproval ? (
          <button
            type="button"
            className="nodrag nopan"
            data-testid={`plan-flow-gate-approve-${innerNode.id}`}
            disabled={gateBusy}
            onClick={(e) => {
              e.stopPropagation();
              if (gateBusy) return;
              setGateBusy(true);
              onOpenGateApproval(planNodeId, workState.id, asNodeId(innerNode.id));
            }}
          >
            审批
          </button>
        ) : (
          status && <small>{STEP_STATUS_LABELS[status] ?? status}</small>
        )}
      </div>

      {(innerNode.kind !== 'end' || hasMergeTail) && !isGate && (
        <Handle type="source" position={Position.Right} id="out" className="lf-rf-handle" />
      )}
      {isGate && (
        <>
          <Handle
            type="source"
            position={Position.Right}
            id="out"
            style={{ top: '34%' }}
            className="lf-rf-handle lf-handle-approve"
          />
          <Handle
            type="source"
            position={Position.Right}
            id="reject"
            style={{ top: '72%' }}
            className="lf-rf-handle lf-handle-reject"
          />
        </>
      )}
    </div>
  );
}

function ModalSubflowMergeRfNode({ data, selected }: NodeProps<Node<ModalMergeNodeData>>) {
  const {
    planNodeId,
    mergeStatus,
    branchSummary,
    conflictFiles,
    resolveRunId,
    errorSummary,
    onQuickResolveWorkConflict,
    onOpenCustomResolveConflict,
    onContinueWorkMerge,
    onAbortWorkMerge,
    onOpenWorkResolveProgress,
    onOpenWorkBranchDiff,
  } = data;
  const [busy, setBusy] = useState(false);

  const targetBranch = branchSummary?.targetBranch ?? branchSummary?.parentBranch ?? '规划分支';
  const branchName = branchSummary?.branchName;

  const step1State =
    mergeStatus === 'idle' || mergeStatus === 'queued'
      ? 'idle'
      : mergeStatus === 'merging' && !resolveRunId
        ? 'active'
        : mergeStatus === 'conflict'
          ? 'error'
          : 'done';
  const step2State =
    mergeStatus === 'resolving'
      ? 'active'
      : mergeStatus === 'resolved' ||
          (mergeStatus === 'merging' && Boolean(resolveRunId)) ||
          mergeStatus === 'merged'
        ? 'done'
        : mergeStatus === 'conflict'
          ? 'error'
          : 'idle';
  const step3State = mergeStatus === 'merged' ? 'done' : mergeStatus === 'merging' ? 'active' : 'idle';

  const pillClass =
    mergeStatus === 'merged' || mergeStatus === 'resolved'
      ? 'st-completed'
      : mergeStatus === 'conflict'
        ? 'st-failed'
        : mergeStatus === 'resolving' || mergeStatus === 'merging' || mergeStatus === 'queued'
          ? 'st-running'
          : 'st-pending';

  return (
    <div
      className={`plan-subflow-node plan-subflow-merge-node merge-${mergeStatus} ${selected ? 'selected' : ''}`}
      style={{ width: 236, minHeight: 112 }}
      data-testid={`plan-flow-modal-merge-node-${planNodeId}`}
      data-merge-status={mergeStatus}
    >
      <Handle type="target" position={Position.Left} id="in" className="lf-rf-handle" />
      <div className="lf-node-head">
        <span className={`lf-kind-dot kind-merge merge-${mergeStatus}`} />
        <strong className="lf-node-title" title={`合入 ${targetBranch}`}>
          合入规划分支
        </strong>
        <span className={`lf-status-pill ${pillClass}`}>{MERGE_STAGE_LABELS[mergeStatus]}</span>
      </div>
      <div className="merge-stage-steps" title="合入阶段进度">
        <span className={`merge-stage-step ${step1State}`}>1.追平</span>
        <span className="merge-stage-sep">→</span>
        <span className={`merge-stage-step ${step2State}`}>2.AI解冲突</span>
        <span className="merge-stage-sep">→</span>
        <span className={`merge-stage-step ${step3State}`}>3.落盘</span>
      </div>
      <div
        className="lf-node-sub mono"
        title={errorSummary ?? (conflictFiles.length > 0 ? conflictFiles.join(', ') : branchName)}
      >
        {mergeStatus === 'conflict' && errorSummary
          ? errorSummary
          : mergeStatus === 'conflict' && conflictFiles.length > 0
            ? `冲突 ${conflictFiles.length} 个文件：${conflictFiles[0]}${conflictFiles.length > 1 ? ' 等' : ''}`
            : mergeStatus === 'merged'
              ? `已合入 ${targetBranch} 并清理分支`
              : branchName
                ? `${branchName} → ${targetBranch}`
                : `目标：${targetBranch}`}
      </div>
      <div className="subflow-gate-actions nodrag nopan" style={{ flexWrap: 'wrap' }}>
        {mergeStatus === 'conflict' && branchSummary && onQuickResolveWorkConflict && (
          <button
            type="button"
            className="btn-amber-solid plan-node-inline-btn"
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              setBusy(true);
              void Promise.resolve(onQuickResolveWorkConflict(planNodeId, branchSummary)).finally(() =>
                setBusy(false),
              );
            }}
          >
            {busy ? '派发中…' : 'AI 解冲突并合入'}
          </button>
        )}
        {mergeStatus === 'resolving' && resolveRunId && onOpenWorkResolveProgress && (
          <button
            type="button"
            className="btn-amber-outline plan-node-inline-btn"
            onClick={(e) => {
              e.stopPropagation();
              onOpenWorkResolveProgress(planNodeId, resolveRunId, branchSummary);
            }}
          >
            查看解冲突进度
          </button>
        )}
        {mergeStatus === 'resolved' && branchSummary && onContinueWorkMerge && (
          <button
            type="button"
            className="btn-amber-solid plan-node-inline-btn"
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              setBusy(true);
              void Promise.resolve(onContinueWorkMerge(planNodeId, branchSummary)).finally(() =>
                setBusy(false),
              );
            }}
          >
            {busy ? '合入中…' : '继续合入'}
          </button>
        )}
        {mergeStatus === 'conflict' && branchSummary && onOpenCustomResolveConflict && (
          <button
            type="button"
            className="plan-node-inline-btn"
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              onOpenCustomResolveConflict(planNodeId, branchSummary);
            }}
          >
            高级
          </button>
        )}
        {branchSummary && onOpenWorkBranchDiff && mergeStatus !== 'merged' && (
          <button
            type="button"
            className="plan-node-inline-btn"
            onClick={(e) => {
              e.stopPropagation();
              onOpenWorkBranchDiff(planNodeId, branchSummary);
            }}
          >
            Diff
          </button>
        )}
        {mergeStatus === 'conflict' && branchSummary && onAbortWorkMerge && (
          <button
            type="button"
            className="plan-node-inline-btn danger"
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              setBusy(true);
              void Promise.resolve(onAbortWorkMerge(planNodeId, branchSummary)).finally(() => setBusy(false));
            }}
          >
            中止
          </button>
        )}
      </div>
    </div>
  );
}

function ModalOrthogonalEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  markerEnd,
  style,
  data,
}: EdgeProps<Edge<ModalEdgeData>>) {
  const isBack = Boolean(data?.isBack);
  const labelText = data?.label;
  const [path, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition: sourcePosition ?? Position.Right,
    targetX,
    targetY,
    targetPosition: targetPosition ?? Position.Left,
    curvature: 0.25,
  });

  const route = routeMatches(data?.route, sourceX, sourceY, targetX, targetY) ? data?.route : undefined;
  const label = route?.label;
  return (
    <>
      <g data-edge-kind="subflow">
        <BaseEdge
          id={id}
          path={route ? roundedOrthogonalPath(route.points) : path}
          interactionWidth={0}
          {...(markerEnd !== undefined ? { markerEnd } : {})}
          {...(style !== undefined ? { style } : {})}
        />
      </g>
      {labelText ? (
        <EdgeLabelRenderer>
          <div
            className={`lf-edge-label lf-rf-edge-label ${isBack ? 'reject' : ''}`}
            style={{
              transform: `translate(-50%, -50%) translate(${label ? label.x + label.width / 2 : labelX}px, ${label ? label.y + label.height / 2 : labelY}px)`,
            }}
          >
            {labelText}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
}

const MODAL_NODE_TYPES = {
  subflowNode: ModalSubflowRfNode,
  subflowMergeNode: ModalSubflowMergeRfNode,
};
const MODAL_EDGE_TYPES = { orthogonal: ModalOrthogonalEdge };

function getModalFitViewOptions() {
  const isNarrow = typeof window !== 'undefined' && window.innerWidth < 640;
  return {
    padding: 0.18,
    ...(isNarrow ? { minZoom: 0.85 } : {}),
    maxZoom: 1.25,
  };
}

function PlanFlowZoomBar() {
  const { zoom } = useViewport();
  const { zoomIn, zoomOut, fitView } = useReactFlow();
  return (
    <div className="plan-flow-zoom-bar nodrag nopan" data-testid="plan-flow-zoom-controls">
      <button
        type="button"
        className="plan-flow-zoom-btn"
        aria-label="缩小"
        title="缩小"
        onClick={() => void zoomOut({ duration: 150 })}
      >
        −
      </button>
      <span className="plan-flow-zoom-pct" data-testid="plan-flow-zoom-pct">
        {Math.round(zoom * 100)}%
      </span>
      <button
        type="button"
        className="plan-flow-zoom-btn"
        aria-label="放大"
        title="放大"
        onClick={() => void zoomIn({ duration: 150 })}
      >
        +
      </button>
      <button
        type="button"
        className="plan-flow-zoom-btn plan-flow-zoom-reset"
        data-testid="plan-flow-zoom-reset"
        title="复位"
        onClick={() => void fitView({ ...getModalFitViewOptions(), duration: 200 })}
      >
        复位
      </button>
    </div>
  );
}

function PlanFlowGraphCanvas({
  planNode,
  focusNodeId,
  workState,
  flowNodes,
  flowEdges,
  agents,
  branchSummary,
  onOpenStepChat,
  onOpenGateApproval,
  onQuickResolveWorkConflict,
  onOpenCustomResolveConflict,
  onContinueWorkMerge,
  onAbortWorkMerge,
  onOpenWorkResolveProgress,
  onOpenWorkBranchDiff,
}: {
  readonly planNode: PlanNode;
  readonly focusNodeId?: NodeId | null;
  readonly workState: WorkState | null;
  readonly flowNodes: readonly SubflowNodeLike[];
  readonly flowEdges: readonly SubflowEdgeLike[];
  readonly agents: readonly AgentCatalogEntry[];
  readonly branchSummary?: LeaseSummary;
  readonly onOpenStepChat: (planNodeId: PlanNodeId, workId: WorkId, nodeId: NodeId) => void;
  readonly onOpenGateApproval: (planNodeId: PlanNodeId, workId: WorkId, nodeId: NodeId) => void;
  readonly onQuickResolveWorkConflict?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void | Promise<void>;
  readonly onOpenCustomResolveConflict?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void;
  readonly onContinueWorkMerge?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void | Promise<void>;
  readonly onAbortWorkMerge?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void | Promise<void>;
  readonly onOpenWorkResolveProgress?: (planNodeId: PlanNodeId, runId: RunId, lease?: LeaseSummary) => void;
  readonly onOpenWorkBranchDiff?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void;
}) {
  const { fitView } = useReactFlow();
  const includeMergeNode = shouldShowVirtualMergeNode(planNode, branchSummary);
  const agentById = useMemo(() => new Map(agents.map((a) => [a.id as string, a])), [agents]);

  const syncLayout = useMemo(
    () => computeSubflowLayoutSync(flowNodes, flowEdges, includeMergeNode),
    [flowNodes, flowEdges, includeMergeNode],
  );

  const [asyncLayout, setAsyncLayout] = useState<{
    readonly key: string;
    readonly positions: Readonly<Record<string, LayoutPoint>>;
    readonly routes: Readonly<Record<string, EdgeRoute | undefined>>;
  } | null>(null);

  const layoutSeqRef = useRef(0);
  const lastFittedKeyRef = useRef<string | null>(null);

  const structureKey = useMemo(
    () =>
      `${planNode.id}:${includeMergeNode}:${flowNodes.map((n) => n.id).join(',')}:${flowEdges
        .map((e) => `${e.from}->${e.to}`)
        .join(',')}`,
    [planNode.id, includeMergeNode, flowNodes, flowEdges],
  );

  useEffect(() => {
    const seq = ++layoutSeqRef.current;
    let rafId: number | null = null;
    const { gNodes, gEdges } = buildSubflowInputs(flowNodes, flowEdges, includeMergeNode);
    void layoutGenericGraphWithElk(gNodes, gEdges, getModalElk(), {
      origin: 0,
      layoutOptions: SUBFLOW_ELK_OPTIONS,
      measureLabel: estimateLabelSize,
    }).then((res) => {
      if (seq !== layoutSeqRef.current) return;
      setAsyncLayout({
        key: structureKey,
        positions: res.positions,
        routes: res.routes,
      });
      if (lastFittedKeyRef.current !== structureKey) {
        lastFittedKeyRef.current = structureKey;
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          void fitView({ ...getModalFitViewOptions(), duration: 150 });
        });
      }
    });
    return () => {
      layoutSeqRef.current += 1;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [structureKey, flowNodes, flowEdges, includeMergeNode, fitView]);

  const activePositions =
    asyncLayout && asyncLayout.key === structureKey ? asyncLayout.positions : syncLayout.positions;
  const activeRoutes =
    asyncLayout && asyncLayout.key === structureKey ? asyncLayout.routes : syncLayout.routes;

  const rfNodes = useMemo<Node<ModalCanvasNodeData>[]>(() => {
    const list: Node<ModalCanvasNodeData>[] = flowNodes.map((innerNode) => {
      const pos = activePositions[innerNode.id] ?? { x: 0, y: 0 };
      const rt = workState?.nodes[innerNode.id as NodeId];
      const status = rt?.status;
      const agentRef = innerNode.executor?.kind === 'agent' ? innerNode.executor.agentRef : undefined;
      const agentEntry = agentRef ? agentById.get(agentRef) : undefined;
      let agentLabel = '模拟执行器';
      if (innerNode.kind === 'start') agentLabel = '入口';
      else if (innerNode.kind === 'end') agentLabel = '终点';
      else if (innerNode.kind === 'fork') agentLabel = '并行扇出';
      else if (innerNode.kind === 'join') agentLabel = '分支汇合';
      else if (innerNode.kind === 'gate') agentLabel = '人工验收 Gate';
      else if (innerNode.kind === 'task') {
        agentLabel =
          innerNode.executor?.kind === 'agent'
            ? `${agentEntry?.config?.name ?? agentRef ?? '智能体'}`
            : innerNode.executor?.kind === 'sys_op'
              ? `sys_op: ${innerNode.executor.op}`
              : '模拟执行器';
      }

      return {
        id: innerNode.id,
        type: 'subflowNode',
        position: { x: pos.x, y: pos.y },
        draggable: false,
        selected: focusNodeId === innerNode.id,
        data: {
          kindTag: 'subflowNode',
          planNodeId: planNode.id,
          workState,
          innerNode,
          ...(status ? { status } : {}),
          hasMergeTail: includeMergeNode,
          agentLabel,
          isHighlighted: focusNodeId === innerNode.id,
          onOpenGateApproval,
        },
      };
    });

    if (includeMergeNode && flowNodes.length > 0) {
      const mergePos = activePositions[VIRTUAL_MERGE_NODE_ID] ?? { x: 240, y: 0 };
      const effectiveMergeStatus = resolveEffectiveMergeStatus(planNode, branchSummary);
      const conflictFiles =
        branchSummary?.conflictFiles && branchSummary.conflictFiles.length > 0
          ? branchSummary.conflictFiles
          : (planNode.mergeConflictFiles ?? []);
      const resolveRunId = branchSummary?.conflictResolveRunId ?? planNode.mergeResolveRunId;
      const errorSummary = branchSummary?.conflictResolveError ?? planNode.mergeErrorSummary;

      list.push({
        id: VIRTUAL_MERGE_NODE_ID,
        type: 'subflowMergeNode',
        position: { x: mergePos.x, y: mergePos.y },
        draggable: false,
        data: {
          kindTag: 'subflowMergeNode',
          planNodeId: planNode.id,
          mergeStatus: effectiveMergeStatus,
          ...(branchSummary ? { branchSummary } : {}),
          conflictFiles,
          ...(resolveRunId ? { resolveRunId } : {}),
          ...(errorSummary ? { errorSummary } : {}),
          ...(onQuickResolveWorkConflict ? { onQuickResolveWorkConflict } : {}),
          ...(onOpenCustomResolveConflict ? { onOpenCustomResolveConflict } : {}),
          ...(onContinueWorkMerge ? { onContinueWorkMerge } : {}),
          ...(onAbortWorkMerge ? { onAbortWorkMerge } : {}),
          ...(onOpenWorkResolveProgress ? { onOpenWorkResolveProgress } : {}),
          ...(onOpenWorkBranchDiff ? { onOpenWorkBranchDiff } : {}),
        },
      });
    }

    return list;
  }, [
    flowNodes,
    activePositions,
    workState,
    agentById,
    focusNodeId,
    planNode,
    includeMergeNode,
    onOpenGateApproval,
    branchSummary,
    onQuickResolveWorkConflict,
    onOpenCustomResolveConflict,
    onContinueWorkMerge,
    onAbortWorkMerge,
    onOpenWorkResolveProgress,
    onOpenWorkBranchDiff,
  ]);

  const rfEdges = useMemo<Edge<ModalEdgeData>[]>(() => {
    const out: Edge<ModalEdgeData>[] = flowEdges.map((e, idx) => {
      const id = 'id' in e && e.id ? e.id : `se_${e.from}_${e.to}_${idx}`;
      const isBack = Boolean(e.back);
      const fromStatus = workState?.nodes[e.from as NodeId]?.status;
      const isDone = fromStatus === 'completed';
      const stroke = isBack ? 'var(--danger)' : isDone ? 'var(--ok)' : 'var(--edge-default)';
      const label = e.back
        ? e.back.kind === 'reject'
          ? '打回'
          : '循环'
        : e.exit === 'approve'
          ? '通过'
          : e.exit;
      const route = activeRoutes[id];
      return {
        id,
        source: e.from,
        sourceHandle: isBack ? 'reject' : 'out',
        target: e.to,
        targetHandle: 'in',
        type: 'orthogonal',
        animated: fromStatus === 'running',
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 12,
          height: 12,
          color: stroke,
        },
        style: {
          stroke,
          strokeWidth: 1.75,
          ...(isBack ? { strokeDasharray: '5 4' } : {}),
        },
        data: {
          ...(route ? { route } : {}),
          ...(label ? { label } : {}),
          isBack,
        },
      };
    });

    if (includeMergeNode && flowNodes.length > 0) {
      const endNodes = flowNodes.filter((n) => n.kind === 'end');
      const anchors =
        endNodes.length > 0
          ? endNodes
          : flowNodes.filter((n) => !flowEdges.some((e) => !e.back && e.from === n.id));
      const effectiveMergeStatus = resolveEffectiveMergeStatus(planNode, branchSummary);
      const mergeStroke =
        effectiveMergeStatus === 'merged'
          ? 'var(--ok)'
          : effectiveMergeStatus === 'conflict'
            ? 'var(--danger)'
            : 'var(--accent)';
      for (const anchor of anchors) {
        const edgeId = `se__to_merge_${anchor.id}`;
        const route = activeRoutes[edgeId];
        out.push({
          id: edgeId,
          source: anchor.id,
          sourceHandle: 'out',
          target: VIRTUAL_MERGE_NODE_ID,
          targetHandle: 'in',
          type: 'orthogonal',
          animated: effectiveMergeStatus === 'merging' || effectiveMergeStatus === 'resolving',
          markerEnd: {
            type: MarkerType.ArrowClosed,
            width: 12,
            height: 12,
            color: mergeStroke,
          },
          style: {
            stroke: mergeStroke,
            strokeWidth: 1.75,
          },
          data: {
            ...(route ? { route } : {}),
            label: '合入',
          },
        });
      }
    }

    return out;
  }, [flowEdges, flowNodes, workState, activeRoutes, includeMergeNode, planNode, branchSummary]);

  return (
    <div className="plan-flow-modal-canvas" data-testid="plan-flow-modal-canvas">
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={MODAL_NODE_TYPES}
        edgeTypes={MODAL_EDGE_TYPES}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={true}
        zoomOnDoubleClick={false}
        minZoom={0.25}
        maxZoom={2}
        fitView
        fitViewOptions={getModalFitViewOptions()}
        onNodeDoubleClick={(_ev, rfNode) => {
          if (!workState) return;
          if (rfNode.data.kindTag !== 'subflowNode') return;
          onOpenStepChat(planNode.id, workState.id, asNodeId(rfNode.data.innerNode.id));
        }}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={18} size={1} color="var(--canvas-dot)" />
        <PlanFlowZoomBar />
      </ReactFlow>
    </div>
  );
}

export function PlanFlowModal({
  open,
  planNode,
  focusNodeId = null,
  workStatesById,
  workLoadErrorsById,
  flows,
  agents,
  branchByWorkId,
  onClose,
  onOpenStepChat,
  onOpenGateApproval,
  onQuickResolveWorkConflict,
  onOpenCustomResolveConflict,
  onContinueWorkMerge,
  onAbortWorkMerge,
  onOpenWorkResolveProgress,
  onOpenWorkBranchDiff,
}: PlanFlowModalProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusTimer = window.requestAnimationFrame(() => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      const target = dialog.querySelector<HTMLElement>('[data-testid="plan-flow-modal-close"]') ?? dialog;
      target.focus();
    });
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        onClose();
        return;
      }
      if (ev.key === 'Tab') {
        const dialog = dialogRef.current;
        if (!dialog) return;
        const focusables = Array.from(
          dialog.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => el.offsetParent !== null);
        ev.stopPropagation();
        if (focusables.length === 0) {
          ev.preventDefault();
          dialog.focus();
          return;
        }
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement as HTMLElement | null;
        if (!active || !dialog.contains(active)) {
          ev.preventDefault();
          (ev.shiftKey ? last : first).focus();
        } else if (!ev.shiftKey && active === last) {
          ev.preventDefault();
          first.focus();
        } else if (ev.shiftKey && active === first) {
          ev.preventDefault();
          last.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => {
      window.cancelAnimationFrame(focusTimer);
      window.removeEventListener('keydown', onKey, { capture: true });
      const prev = previousFocusRef.current;
      if (prev?.isConnected) {
        prev.focus();
      }
      previousFocusRef.current = null;
    };
  }, [open, onClose]);

  if (!open || !planNode) return null;

  const display = resolvePlanFlowDisplayModel({
    node: planNode,
    workStatesById,
    ...(workLoadErrorsById ? { workLoadErrorsById } : {}),
    flows,
  });

  const branchSummary =
    planNode.kind === 'work' && planNode.workId ? branchByWorkId?.[planNode.workId] : undefined;
  const effectiveMergeStatus = resolveEffectiveMergeStatus(planNode, branchSummary);
  const isDraftPending =
    Boolean(planNode.draft) && (planNode.status === 'pending' || planNode.status === 'draft');
  const statusTone = isDraftPending
    ? 'draft'
    : effectiveMergeStatus === 'conflict' || planNode.status === 'failed'
      ? 'red'
      : effectiveMergeStatus === 'resolving' ||
          planNode.status === 'awaiting_approval' ||
          planNode.status === 'waiting'
        ? 'amber'
        : planNode.status === 'running'
          ? 'blue'
          : planNode.status === 'completed'
            ? 'green'
            : 'muted';

  return (
    <div className="modal-backdrop" data-testid="plan-flow-modal-backdrop">
      <button type="button" className="modal-scrim-btn" aria-label="关闭流程弹窗" onClick={onClose} />
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="modal-dialog plan-flow-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`流程图：${planNode.title}`}
        data-testid="plan-flow-modal"
      >
        <div className="modal-header plan-flow-modal-header">
          <div className="modal-title-group plan-flow-modal-title-group">
            <span className={`plan-status-dot st-${statusTone}`} aria-hidden="true" />
            <h3 className="plan-flow-modal-title" title={planNode.title}>
              {planNode.title}
            </h3>
            {display.kind === 'preview' && (
              <span className="pill" data-testid="plan-flow-blueprint-badge">
                蓝图预览
              </span>
            )}
          </div>
          <button
            type="button"
            className="btn-ghost"
            aria-label="关闭"
            data-testid="plan-flow-modal-close"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <div className="plan-flow-modal-body">
          {display.kind === 'loading' && (
            <div className="plan-flow-modal-state muted" data-testid="plan-flow-modal-loading">
              正在加载流程拓扑…
            </div>
          )}
          {display.kind === 'empty' && (
            <div className="plan-flow-modal-state muted" data-testid="plan-flow-modal-empty">
              {display.message}
            </div>
          )}
          {display.kind === 'error' && (
            <div className="plan-flow-modal-state plan-flow-modal-error" data-testid="plan-flow-modal-error">
              <p>{display.message}</p>
              <button type="button" className="btn-ghost" onClick={onClose}>
                关闭
              </button>
            </div>
          )}
          {(display.kind === 'runtime' || display.kind === 'preview') && (
            <ReactFlowProvider>
              <PlanFlowGraphCanvas
                planNode={planNode}
                focusNodeId={focusNodeId}
                workState={display.kind === 'runtime' ? display.workState : null}
                flowNodes={display.nodes}
                flowEdges={display.edges}
                agents={agents}
                {...(branchSummary ? { branchSummary } : {})}
                onOpenStepChat={onOpenStepChat}
                onOpenGateApproval={onOpenGateApproval}
                {...(onQuickResolveWorkConflict ? { onQuickResolveWorkConflict } : {})}
                {...(onOpenCustomResolveConflict ? { onOpenCustomResolveConflict } : {})}
                {...(onContinueWorkMerge ? { onContinueWorkMerge } : {})}
                {...(onAbortWorkMerge ? { onAbortWorkMerge } : {})}
                {...(onOpenWorkResolveProgress ? { onOpenWorkResolveProgress } : {})}
                {...(onOpenWorkBranchDiff ? { onOpenWorkBranchDiff } : {})}
              />
            </ReactFlowProvider>
          )}
        </div>
      </div>
    </div>
  );
}
