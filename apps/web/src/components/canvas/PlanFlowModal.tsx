import type {
  AgentCatalogEntry,
  FlowCatalogEntry,
  LeaseSummary,
  NodeId,
  NodeState,
  PlanNodeId,
  PlanNodeMergeStatus,
  RunId,
  TurnId,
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
  type OnNodesChange,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesInitialized,
  useReactFlow,
  useViewport,
} from '@xyflow/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { formatCompactTokens, formatExactTokens } from '../../studio/usageFormatters.js';
import { normalizeLiveParts } from '../conversation/normalizeLiveParts.js';
import { CanvasNodeSecondLine } from './CanvasNodeSecondLine.js';
import type { CanvasNode } from './canvasDisplayTypes.js';
import { projectionLabel } from './canvasViewModel.js';
import {
  createElkInstance,
  type EdgeRoute,
  type ElkLike,
  estimateLabelSize,
  type LayoutPoint,
  layoutGenericGraphSync,
  layoutGenericGraphWithElk,
  type NodeGeometry,
  roundedOrthogonalPath,
  routeMatches,
  SUBFLOW_ELK_OPTIONS,
} from './elkOrthogonalLayout.js';
import {
  buildSubflowInputs,
  getStepBody,
  getStepStatus,
  getSubflowFocusNodeId,
  getSubflowNodeSize,
  resolveEffectiveMergeStatus,
  resolvePlanFlowDisplayModel,
  type SubflowEdgeLike,
  type SubflowNodeLike,
  shouldShowVirtualMergeNode,
  VIRTUAL_MERGE_NODE_ID,
} from './planFlowModel.js';

export interface PlanFlowModalProps {
  readonly open: boolean;
  readonly planNode: CanvasNode | null;
  readonly focusNodeId?: NodeId | null;
  readonly workStatesById: Readonly<Record<string, WorkState | undefined>>;
  readonly workLoadErrorsById?: Readonly<Record<string, string | undefined>>;
  readonly flows: readonly FlowCatalogEntry[];
  readonly agents: readonly AgentCatalogEntry[];
  readonly suspended?: boolean;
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
  readonly agentAlias: string | undefined;
  readonly planNodeId: PlanNodeId;
  readonly workState: WorkState | null;
  readonly innerNode: SubflowNodeLike;
  readonly status?: string;
  readonly hasMergeTail?: boolean;
  readonly onOpenStepChat: PlanFlowModalProps['onOpenStepChat'];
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
    agentAlias,
    workState,
    innerNode,
    status,
    hasMergeTail = false,
    onOpenStepChat,
    isHighlighted = false,
    onOpenGateApproval,
  } = data;
  const [gateBusy, setGateBusy] = useState(false);
  const isGate = innerNode.kind === 'gate';
  const isAwaitingGate = Boolean(isGate && status === 'awaiting' && workState);
  const nodeState = workState?.nodes[innerNode.id as NodeId];
  const boxSize = getSubflowNodeSize(innerNode.kind);

  const isExecution = innerNode.kind === 'task';
  const openStep =
    isExecution && workState
      ? () => onOpenStepChat(planNodeId, workState.id, asNodeId(innerNode.id))
      : undefined;

  return (
    <div
      className={`plan-subflow-node st-${status ?? 'idle'} kind-${innerNode.kind} ${selected || isHighlighted ? 'selected' : ''} ${isHighlighted ? 'is-focus-highlighted' : ''}`}
      style={{ width: boxSize.width, minHeight: boxSize.height }}
      data-subflow-node-id={innerNode.id}
      data-testid={`plan-flow-modal-node-${innerNode.id}`}
      data-kind={innerNode.kind}
      data-status={status ?? 'idle'}
      title={innerNode.name}
    >
      {innerNode.kind !== 'start' && (
        <Handle type="target" position={Position.Left} id="in" className="lf-rf-handle" />
      )}

      <div className="lf-node-head">
        <span
          className={`plan-status-dot st-${status === 'running' ? 'blue' : status === 'completed' ? 'green' : status === 'failed' ? 'red' : status === 'awaiting' ? 'amber' : 'muted'}`}
        />
        {openStep ? (
          <button
            type="button"
            className="lf-node-title plan-flow-step-title"
            onClick={(event) => {
              event.stopPropagation();
              openStep();
            }}
          >
            {innerNode.name}
          </button>
        ) : (
          <strong className="lf-node-title">{innerNode.name}</strong>
        )}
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
        ) : nodeState ? (
          <small>{getStepStatus(nodeState)}</small>
        ) : (
          isExecution && <small>待执行</small>
        )}
      </div>

      {isExecution && <ExecutionStepDetails node={nodeState} agentAlias={agentAlias} />}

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

function LiveStepOutput({ turnId, fallback }: { readonly turnId: TurnId; readonly fallback: string }) {
  const { client } = useStudio();
  const [preview, setPreview] = useState('');
  useEffect(() => {
    let lastOffset = -1;
    let textTail = '';
    return client.subscribeStream(turnId, { fromOffset: 0 }, (frames) => {
      let latest: string | undefined;
      for (const frame of frames) {
        if (frame.offset <= lastOffset) continue;
        lastOffset = frame.offset;
        if (frame.kind === 'text') {
          textTail = (textTail + frame.data).slice(-1000);
          latest = textTail.trim().split('\n').slice(-3).join('\n').slice(-120);
        } else if (frame.kind === 'tool') {
          const part = normalizeLiveParts([frame])[0];
          if (part?.kind === 'tool' && part.name !== 'tool') latest = `工具：${part.name}`;
        }
      }
      if (latest) setPreview(latest);
    });
  }, [client, turnId]);
  return <div className="plan-run-preview plan-flow-step-preview">{preview || fallback}</div>;
}

function ExecutionStepDetails({
  node,
  agentAlias,
}: {
  readonly node: NodeState | undefined;
  readonly agentAlias: string | undefined;
}) {
  const { usage, model, timing } = node?.runtime ?? {};
  const body = getStepBody(node) ?? '—';
  const totalTokens = usage?.totalTokens;
  const reportedCounts = [
    ['输入', usage?.inputTokens],
    ['输出', usage?.outputTokens],
    ['缓存读取', usage?.cacheReadTokens],
    ['缓存写入', usage?.cacheWriteTokens],
  ] as const;
  const tokenBreakdown = reportedCounts
    .flatMap(([label, count]) => (count === undefined ? [] : [`${label} ${formatExactTokens(count)}`]))
    .join(' / ');
  return (
    <>
      <CanvasNodeSecondLine
        meta={{
          agentAlias: agentAlias ?? '—',
          modelTooltip: projectionLabel(node?.runtime?.modelProjection, model),
          tokenText:
            totalTokens !== undefined
              ? `${formatCompactTokens(totalTokens)} Token`
              : tokenBreakdown
                ? '部分用量'
                : '—',
          tokenTooltip:
            totalTokens !== undefined ? `总计 ${formatExactTokens(totalTokens)} Token` : tokenBreakdown,
          timing,
          hasDurationData: timing !== undefined,
        }}
      />
      {node?.runtime?.modelProjection && (
        <small className="muted" style={{ overflowWrap: 'anywhere' }}>
          {projectionLabel(node.runtime.modelProjection, model)}
        </small>
      )}
      {node?.status === 'running' && !node.awaitingPermission ? (
        <LiveStepOutput key={node.turnId} turnId={node.turnId} fallback={body} />
      ) : (
        <div className="plan-run-preview plan-flow-step-preview">{body}</div>
      )}
    </>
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
  return {
    padding: 12,
    maxZoom: 1.25,
  };
}

function PlanFlowZoomBar({ onManualMove }: { readonly onManualMove: () => void }) {
  const { zoom } = useViewport();
  const { zoomIn, zoomOut, fitView } = useReactFlow();
  return (
    <div className="plan-flow-zoom-bar nodrag nopan" data-testid="plan-flow-zoom-controls">
      <button
        type="button"
        className="plan-flow-zoom-btn"
        aria-label="缩小"
        title="缩小"
        onClick={() => {
          onManualMove();
          void zoomOut({ duration: 150 });
        }}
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
        onClick={() => {
          onManualMove();
          void zoomIn({ duration: 150 });
        }}
      >
        +
      </button>
      <button
        type="button"
        className="plan-flow-zoom-btn plan-flow-zoom-reset"
        data-testid="plan-flow-zoom-reset"
        title="复位"
        onClick={() => {
          onManualMove();
          void fitView({ ...getModalFitViewOptions(), duration: 200 });
        }}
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
  suspended = false,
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
  readonly planNode: CanvasNode;
  readonly focusNodeId?: NodeId | null;
  readonly workState: WorkState | null;
  readonly flowNodes: readonly SubflowNodeLike[];
  readonly flowEdges: readonly SubflowEdgeLike[];
  readonly agents: readonly AgentCatalogEntry[];
  readonly suspended?: boolean;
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
  const includeMergeNode = shouldShowVirtualMergeNode(planNode, branchSummary);
  const { fitView, getInternalNode, setCenter } = useReactFlow();
  const initialized = useNodesInitialized();
  const [sizes, setSizes] = useState<ReadonlyMap<string, { width: number; height: number }>>(() => new Map());
  const handleNodesChange = useCallback<OnNodesChange<Node<ModalCanvasNodeData>>>((changes) => {
    const dimensions = new Map<string, { width: number; height: number }>();
    for (const change of changes) {
      if (change.type === 'dimensions' && change.dimensions) dimensions.set(change.id, change.dimensions);
    }
    if (!dimensions.size) return;
    setSizes((previous) => {
      const next = new Map(previous);
      for (const [id, size] of dimensions) {
        const existing = previous.get(id);
        if (existing?.width !== size.width || existing?.height !== size.height) next.set(id, size);
      }
      return [...dimensions.keys()].some((id) => next.get(id) !== previous.get(id)) ? next : previous;
    });
  }, []);
  const graph = useMemo(
    () => buildSubflowInputs(flowNodes, flowEdges, includeMergeNode),
    [flowNodes, flowEdges, includeMergeNode],
  );
  const [asyncLayout, setAsyncLayout] = useState<{
    readonly key: string;
    readonly positions: Readonly<Record<string, LayoutPoint>>;
    readonly routes: Readonly<Record<string, EdgeRoute | undefined>>;
  } | null>(null);
  const manualViewport = useRef(false);
  const markManual = () => {
    manualViewport.current = true;
  };
  const layoutKey = JSON.stringify([graph, [...sizes]]);
  const measured = useMemo(() => {
    const result = new Map<string, NodeGeometry>();
    for (const { id } of graph.gNodes) {
      const node = getInternalNode(id);
      const { width, height } = sizes.get(id) ?? {};
      if (!width || !height) continue;
      const handles = node?.internals.handleBounds;
      result.set(id, {
        width,
        height,
        source: handles?.source?.flatMap((handle) => (handle.id ? [{ ...handle, id: handle.id }] : [])) ?? [],
        target: handles?.target?.flatMap((handle) => (handle.id ? [{ ...handle, id: handle.id }] : [])) ?? [],
      });
    }
    return result;
  }, [sizes, graph, getInternalNode]);
  const syncLayout = useMemo(
    () => layoutGenericGraphSync(graph.gNodes, graph.gEdges, measured, 0),
    [graph, measured],
  );

  useEffect(() => {
    if (!initialized) return;
    let cancelled = false;
    void layoutGenericGraphWithElk(graph.gNodes, graph.gEdges, getModalElk(), {
      origin: 0,
      measured,
      layoutOptions: SUBFLOW_ELK_OPTIONS,
      measureLabel: estimateLabelSize,
    })
      .then((result) => {
        if (!cancelled)
          setAsyncLayout({ key: layoutKey, positions: result.positions, routes: result.routes });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        console.warn('流程图布局失败，使用备用布局', error);
        setAsyncLayout({ key: layoutKey, positions: syncLayout.positions, routes: syncLayout.routes });
      });
    return () => {
      cancelled = true;
    };
  }, [graph, initialized, layoutKey, measured, syncLayout]);

  const layoutReady = asyncLayout?.key === layoutKey;
  const { positions: activePositions, routes: activeRoutes } =
    asyncLayout?.key === layoutKey ? asyncLayout : syncLayout;
  const focusId =
    focusNodeId ??
    getSubflowFocusNodeId(flowNodes, workState) ??
    (includeMergeNode && resolveEffectiveMergeStatus(planNode, branchSummary) === 'conflict'
      ? VIRTUAL_MERGE_NODE_ID
      : undefined);
  const focusPosition = focusId ? activePositions[focusId] : undefined;
  const focusSize = focusId ? measured.get(focusId) : undefined;
  const focusX = focusPosition && focusSize ? focusPosition.x + focusSize.width / 2 : undefined;
  const focusY = focusPosition && focusSize ? focusPosition.y + focusSize.height / 2 : undefined;

  useEffect(() => {
    if (manualViewport.current || suspended || !layoutReady) return;
    const frame = window.requestAnimationFrame(() => {
      if (manualViewport.current) return;
      if (focusX !== undefined && focusY !== undefined) {
        void setCenter(focusX, focusY, { zoom: 1 });
      } else {
        void fitView(getModalFitViewOptions());
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [fitView, focusX, focusY, layoutReady, setCenter, suspended]);

  const openStepChat = useCallback<PlanFlowModalProps['onOpenStepChat']>(
    (planId, workId, nodeId) => {
      manualViewport.current = true;
      onOpenStepChat(planId, workId, nodeId);
    },
    [onOpenStepChat],
  );

  const configuredAgentNames = useMemo(
    () => new Map(agents.map((agent) => [String(agent.id), agent.config?.name])),
    [agents],
  );
  const rfNodes = useMemo<Node<ModalCanvasNodeData>[]>(() => {
    const list: Node<ModalCanvasNodeData>[] = flowNodes.map((innerNode) => {
      const pos = activePositions[innerNode.id] ?? { x: 0, y: 0 };
      const status = workState?.nodes[innerNode.id as NodeId]?.status;
      const size = sizes.get(innerNode.id);
      const executor = innerNode.executor;
      const agentAlias =
        executor?.kind === 'agent'
          ? workState
            ? workState.definitions.agents[executor.agentRef]?.name
            : configuredAgentNames.get(executor.agentRef)
          : undefined;

      return {
        id: innerNode.id,
        type: 'subflowNode',
        ...(size ? { measured: size } : {}),
        position: { x: pos.x, y: pos.y },
        draggable: false,
        selected: focusNodeId === innerNode.id,
        data: {
          kindTag: 'subflowNode',
          agentAlias,
          planNodeId: planNode.id,
          workState,
          innerNode,
          ...(status ? { status } : {}),
          hasMergeTail: includeMergeNode,
          onOpenStepChat: openStepChat,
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

      const size = sizes.get(VIRTUAL_MERGE_NODE_ID);
      list.push({
        id: VIRTUAL_MERGE_NODE_ID,
        ...(size ? { measured: size } : {}),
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
    configuredAgentNames,
    sizes,
    workState,
    openStepChat,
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
        onNodesChange={handleNodesChange}
        edges={rfEdges}
        nodeTypes={MODAL_NODE_TYPES}
        edgeTypes={MODAL_EDGE_TYPES}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={true}
        zoomOnDoubleClick={false}
        minZoom={0.05}
        maxZoom={2}
        onMoveStart={(event) => {
          if (event) markManual();
        }}
        onNodeClick={(_event, node) => {
          if (workState && node.data.kindTag === 'subflowNode' && node.data.innerNode.kind === 'task') {
            openStepChat(planNode.id, workState.id, asNodeId(node.id));
          }
        }}
        onNodeDoubleClick={(_event, node) => {
          if (workState && node.data.kindTag === 'subflowNode' && node.data.innerNode.kind === 'gate') {
            openStepChat(planNode.id, workState.id, asNodeId(node.id));
          }
        }}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={18} size={1} color="var(--canvas-dot)" />
        <PlanFlowZoomBar onManualMove={markManual} />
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
  suspended = false,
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
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open || suspended) return;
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
        onCloseRef.current();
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
  }, [open, suspended]);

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
    <div
      className="modal-backdrop"
      data-testid="plan-flow-modal-backdrop"
      inert={suspended}
      style={suspended ? { visibility: 'hidden', opacity: 0 } : undefined}
    >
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
            <ReactFlowProvider key={planNode.id}>
              <PlanFlowGraphCanvas
                planNode={planNode}
                focusNodeId={focusNodeId}
                workState={display.kind === 'runtime' ? display.workState : null}
                flowNodes={display.nodes}
                flowEdges={display.edges}
                agents={agents}
                suspended={suspended}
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
