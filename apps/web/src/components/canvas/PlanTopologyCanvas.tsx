import type {
  AgentCatalogEntry,
  CanvasArea,
  CanvasNodeBox,
  CanvasRect,
  FlowCatalogEntry,
  FlowEdge,
  FlowNode,
  FlowSourceEdge,
  FlowSourceNode,
  LeaseSummary,
  NodeId,
  PlanCanvasSidecarState,
  PlanEdge,
  PlanNode,
  PlanNodeId,
  PlanNodeMergeStatus,
  PlanStatus,
  RunId,
  WorkId,
  WorkState,
} from '@nan-studio/protocol';
import {
  createEmptyCanvasSidecar,
  hitTestAreaMembership,
  resolveCanvasNonOverlap,
  translateSidecarItemsForAreaShifts,
} from '@nan-studio/protocol';
import {
  Background,
  BaseEdge,
  type Connection,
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
  type ReactFlowInstance,
  useNodesState,
  useReactFlow,
  useUpdateNodeInternals,
  useViewport,
} from '@xyflow/react';
import { type MutableRefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { collectPendingGates, type PendingGateEntry } from '../../views/pendingGates.js';
import { buildPlanRenderEdges, type PlanRenderEdge } from '../../views/planLayout.js';
import { parseFlowDocumentSafe } from '../flows/flowGraphLayout.js';
import {
  addAreaInSidecar,
  addStickyInSidecar,
  assignSelectionToAreaInSidecar,
  buildAssistantBriefFromSelection,
  deleteSidecarItems,
  loadCanvasSidecar,
  loadPlanCanvasSidecarFromServer,
  type PlanCanvasSidecarClient,
  packSelectionIntoAreaInSidecar,
  resizeAreaInSidecar,
  saveCanvasSidecar,
  savePlanCanvasSidecarToServer,
  toggleAreaCollapseInSidecar,
} from './canvasSidecarStore.js';
import {
  buildCollapsedAreaOwnerMap,
  computePlanEdgeFlowState,
  reconcileCanvasSelection,
  remapEdgesForCollapsedAreas,
} from './canvasViewModel.js';
import {
  createElkInstance,
  type EdgeRoute,
  type ElkLike,
  estimateLabelSize,
  type GenericGraphEdgeInput,
  type GenericGraphNodeInput,
  type LayoutPoint,
  layoutGenericGraphSync,
  layoutGenericGraphWithElk,
  type NodeGeometry,
  SUBFLOW_ELK_OPTIONS,
  translateEdgeRoute,
} from './elkOrthogonalLayout.js';
import {
  type AreaRfNodeData,
  PlanAreaRfNode,
  PlanStickyRfNode,
  type StickyRfNodeData,
} from './PlanBlackboardNodes.js';
import { type BlackboardTool, PlanBlackboardOverlay } from './PlanBlackboardOverlay.js';
import { buildCompactStageFlow, type CompactStageFlowModel } from './stageFlowModel.js';

export interface SelectedSubflowNode {
  readonly planNodeId: PlanNodeId;
  readonly workId?: WorkId;
  readonly nodeId: string;
}

export interface PlanTopologyCanvasProps {
  readonly planId?: string | null;
  readonly sidecarClient?: PlanCanvasSidecarClient;
  readonly nodes: readonly PlanNode[];
  readonly edges: readonly PlanEdge[];
  readonly expandedWorkNodeIds: readonly string[];
  readonly workStatesById: Readonly<Record<string, WorkState>>;
  readonly flows?: readonly FlowCatalogEntry[];
  readonly agents?: readonly AgentCatalogEntry[];
  readonly selectedNodeId: string | null;
  readonly selectedSubNode?: SelectedSubflowNode | null;
  readonly focusTarget?: { readonly rfNodeId: string; readonly seq: number } | null;
  readonly multiSelectedIds: readonly PlanNodeId[];
  readonly manualDrag: boolean;
  readonly showArchived: boolean;
  readonly manualPositions: Readonly<Record<string, { readonly x: number; readonly y: number }>>;
  readonly mountedWorkIds?: ReadonlySet<string>;
  readonly branchByWorkId?: Readonly<Record<string, LeaseSummary>>;
  readonly allChildWorksCompleted?: boolean;
  readonly planStatus?: PlanStatus;
  readonly anchoredChatNodeId?: string | null;
  readonly onOpenNodeChat?: (nodeId: PlanNodeId) => void;
  readonly onSelectNode: (nodeId: string | null) => void;
  readonly onSelectSubNode?: (sel: SelectedSubflowNode | null) => void;
  readonly onDoubleClickPlanNode?: (nodeId: PlanNodeId) => void;
  readonly onDoubleClickSubNode?: (sel: SelectedSubflowNode) => void;
  readonly onApproveSubGate?: (workId: WorkId, nodeId: string, attempt: number) => void | Promise<void>;
  readonly onRejectSubGate?: (
    workId: WorkId,
    nodeId: string,
    attempt: number,
    reason: string,
    targetNodeId?: string,
  ) => void | Promise<void>;
  readonly onOpenSubGateModal?: (planNodeId: PlanNodeId, workId: WorkId, nodeId: string) => void;
  readonly onToggleMultiSelect: (nodeId: PlanNodeId, checked: boolean) => void;
  readonly onToggleExpandWork: (nodeId: string) => void;
  readonly onOpenLandGate?: (nodeId: PlanNodeId) => void;
  readonly onQuickResolveWorkConflict?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void | Promise<void>;
  readonly onOpenCustomResolveConflict?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void;
  readonly onContinueWorkMerge?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void | Promise<void>;
  readonly onAbortWorkMerge?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void | Promise<void>;
  readonly onOpenWorkResolveProgress?: (planNodeId: PlanNodeId, runId: RunId, lease?: LeaseSummary) => void;
  readonly onOpenWorkBranchDiff?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void;
  readonly onCreateJoinFromSelection?: () => void;
  readonly onCreateJoinAndLandFromSelection?: () => void;
  readonly onClearMultiSelection?: () => void;
  readonly onConfirmDraftNode?: (nodeId: PlanNodeId) => void | Promise<void>;
  readonly onSendSelectionToAssistant?: (briefMarkdown: string) => void;
  readonly canvasActionsRef?: MutableRefObject<{
    readonly layout: () => void;
    readonly fitView: () => void;
    readonly addStickyAtClient?: (clientX?: number, clientY?: number) => void;
    readonly addAreaAtClient?: (clientX?: number, clientY?: number) => void;
    readonly undoBlackboard?: () => void;
    readonly packSelectionIntoArea?: () => void;
    readonly assignSelectionToArea?: (areaId: string, extraNodeId?: string) => void;
    readonly deleteSidecarByIds?: (ids: readonly string[]) => void;
    readonly toggleAreaCollapse?: (areaId: string) => void;
    readonly sendSidecarToAssistant?: (ids: readonly string[]) => void;
    readonly getSidecarAreas?: () => readonly CanvasArea[];
  } | null>;
  readonly onConnectWire: (fromId: PlanNodeId, toId: PlanNodeId) => void | Promise<void>;
  readonly onManualPositionsChange: (
    next: Readonly<Record<string, { readonly x: number; readonly y: number }>>,
  ) => void;
  readonly onResetManualLayout: () => void;
}

type SubflowNodeLike = FlowNode | FlowSourceNode;
type SubflowEdgeLike = FlowEdge | FlowSourceEdge;

interface ResolvedSubflowGraph {
  readonly workState: WorkState | null;
  readonly nodes: readonly SubflowNodeLike[];
  readonly edges: readonly SubflowEdgeLike[];
  readonly isBlueprintPreview: boolean;
}

interface SubflowLayoutSnapshot {
  readonly planNodeId: string;
  readonly containerWidth: number;
  readonly containerHeight: number;
  readonly positions: Readonly<Record<string, LayoutPoint>>;
  readonly routes: Readonly<Record<string, EdgeRoute | undefined>>;
}

const SUBFLOW_HEADER_H = 88;
const SUBFLOW_PAD_X = 24;
const SUBFLOW_PAD_TOP = 18;
const SUBFLOW_PAD_BOTTOM = 22;
export const VIRTUAL_MERGE_NODE_ID = '__merge_stage__';

export function resolveEffectiveMergeStatus(
  node: PlanNode,
  branchSummary?: LeaseSummary,
): PlanNodeMergeStatus {
  if (node.mergeStatus === 'merged') return 'merged';
  if (branchSummary?.status === 'landing') return 'merging';
  if (branchSummary?.status === 'conflict') {
    if (branchSummary.conflictResolveStatus === 'running') return 'resolving';
    if (branchSummary.conflictResolveStatus === 'resolved') return 'resolved';
    return 'conflict';
  }
  return node.mergeStatus ?? 'idle';
}

export function shouldShowVirtualMergeNode(node: PlanNode, branchSummary?: LeaseSummary): boolean {
  if (node.kind !== 'work' || node.draft) return false;
  if (branchSummary) return true;
  return Boolean(node.mergeStatus && node.mergeStatus !== 'idle');
}

const EMPTY_FLOWS: readonly FlowCatalogEntry[] = [];
const EMPTY_AGENTS: readonly AgentCatalogEntry[] = [];

const NODE_KIND_LABELS: Readonly<Record<PlanNode['kind'], string>> = {
  root: '根',
  work: '子工作',
  run: '单聊',
  wait: '等待',
  join: '汇合',
  land: '合入主线',
};

const NODE_STATUS_LABELS: Readonly<Record<string, string>> = {
  draft: '草稿',
  pending: '待启动',
  waiting: '等待投喂',
  running: '执行中',
  awaiting_approval: '待拍板',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  archived: '已归档',
  superseded: '已替代',
};

const STEP_STATUS_LABELS: Readonly<Record<string, string>> = {
  pending: '待执行',
  queued: '排队中',
  running: '执行中',
  awaiting: '待审批',
  awaiting_approval: '待审批',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  skipped: '已跳过',
};

let planElkInstance: ElkLike | null = null;
function getPlanElk(): ElkLike {
  if (!planElkInstance) planElkInstance = createElkInstance();
  return planElkInstance;
}

function subNodeRfId(planNodeId: string, subNodeId: string): string {
  return `${planNodeId}::sub::${subNodeId}`;
}

function subEdgeRfId(planNodeId: string, edgeId: string): string {
  return `${planNodeId}::sube::${edgeId}`;
}

function getSubflowNodeSize(kind: SubflowNodeLike['kind']): {
  readonly width: number;
  readonly height: number;
} {
  if (kind === 'start' || kind === 'end') return { width: 124, height: 60 };
  if (kind === 'fork' || kind === 'join') return { width: 144, height: 68 };
  if (kind === 'gate') return { width: 196, height: 108 };
  return { width: 196, height: 88 };
}

function resolveSubflowGraph(
  node: PlanNode,
  workStatesById: Readonly<Record<string, WorkState>>,
  flows: readonly FlowCatalogEntry[],
): ResolvedSubflowGraph | null {
  if (node.kind !== 'work') return null;
  const ws = node.workId ? workStatesById[node.workId] : undefined;
  if (ws) {
    return {
      workState: ws,
      nodes: ws.plan.nodes,
      edges: ws.plan.edges,
      isBlueprintPreview: false,
    };
  }
  if (node.flowId) {
    const flowEntry = flows.find((f) => f.id === node.flowId && f.status === 'valid');
    if (flowEntry) {
      const doc = parseFlowDocumentSafe(flowEntry.rawJson);
      if (doc) {
        return {
          workState: null,
          nodes: doc.nodes,
          edges: doc.edges,
          isBlueprintPreview: true,
        };
      }
    }
  }
  return {
    workState: null,
    nodes: [],
    edges: [],
    isBlueprintPreview: false,
  };
}

function buildSubflowInputs(
  subGraph: ResolvedSubflowGraph,
  includeMergeNode = false,
): {
  readonly gNodes: GenericGraphNodeInput[];
  readonly gEdges: GenericGraphEdgeInput[];
} {
  const gNodes: GenericGraphNodeInput[] = subGraph.nodes.map((n) => {
    const sz = getSubflowNodeSize(n.kind);
    return {
      id: n.id,
      defaultWidth: sz.width,
      defaultHeight: sz.height,
      sourceHandleIds:
        n.kind === 'end'
          ? includeMergeNode
            ? ['out']
            : []
          : n.kind === 'gate'
            ? ['out', 'reject']
            : ['out'],
      targetHandleIds: n.kind === 'start' ? [] : ['in'],
    };
  });
  const gEdges: GenericGraphEdgeInput[] = subGraph.edges.map((e, idx) => {
    const id = 'id' in e && e.id ? e.id : `se_${e.from}_${e.to}_${idx}`;
    const isBack = Boolean(e.back);
    const label = e.back
      ? e.back.kind === 'reject'
        ? '打回'
        : '循环'
      : e.exit === 'approve'
        ? '通过'
        : e.exit;
    return {
      id,
      source: e.from,
      sourceHandle: isBack ? 'reject' : 'out',
      target: e.to,
      targetHandle: 'in',
      ...(label ? { label } : {}),
      loopback: isBack,
    };
  });
  if (includeMergeNode && subGraph.nodes.length > 0) {
    gNodes.push({
      id: VIRTUAL_MERGE_NODE_ID,
      defaultWidth: 236,
      defaultHeight: 112,
      sourceHandleIds: [],
      targetHandleIds: ['in'],
    });
    const endNodes = subGraph.nodes.filter((n) => n.kind === 'end');
    const anchors =
      endNodes.length > 0
        ? endNodes
        : subGraph.nodes.filter((n) => !subGraph.edges.some((e) => !e.back && e.from === n.id));
    for (const anchor of anchors) {
      gEdges.push({
        id: `se__to_merge_${anchor.id}`,
        source: anchor.id,
        sourceHandle: 'out',
        target: VIRTUAL_MERGE_NODE_ID,
        targetHandle: 'in',
        label: '合入',
      });
    }
  }
  return { gNodes, gEdges };
}

function computeSyncSubflowLayout(
  planNodeId: string,
  subGraph: ResolvedSubflowGraph,
  includeMergeNode = false,
): SubflowLayoutSnapshot {
  if (subGraph.nodes.length === 0) {
    return {
      planNodeId,
      containerWidth: 380,
      containerHeight: 210,
      positions: {},
      routes: {},
    };
  }
  const { gNodes, gEdges } = buildSubflowInputs(subGraph, includeMergeNode);
  const syncRes = layoutGenericGraphSync(gNodes, gEdges, undefined, 0);
  const bw = syncRes.bounds?.width ?? 320;
  const bh = syncRes.bounds?.height ?? 120;
  return {
    planNodeId,
    containerWidth: Math.max(380, Math.ceil(bw + SUBFLOW_PAD_X * 2)),
    containerHeight: Math.max(210, Math.ceil(SUBFLOW_HEADER_H + SUBFLOW_PAD_TOP + bh + SUBFLOW_PAD_BOTTOM)),
    positions: syncRes.positions,
    routes: syncRes.routes,
  };
}

interface PlanRfNodeData extends Record<string, unknown> {
  readonly kindTag: 'planNode';
  readonly node: PlanNode;
  readonly isExpanded: boolean;
  readonly containerWidth?: number;
  readonly containerHeight?: number;
  readonly subflowNodeCount: number;
  readonly isBlueprintPreview: boolean;
  readonly isChecked: boolean;
  readonly isMultiSelectActive?: boolean;
  readonly compactStageFlow?: CompactStageFlowModel | null;
  readonly customWidth?: number;
  readonly customHeight?: number;
  readonly isCardCollapsed?: boolean;
  readonly onToggleCardCollapsed?: (nodeId: string) => void;
  readonly onResizeCard?: (nodeId: string, width: number, height: number) => void;
  readonly hasMountedLease: boolean;
  readonly branchSummary?: LeaseSummary;
  readonly rootSettlingHint: boolean;
  readonly isTerminalFlagged?: boolean;
  readonly hasConflictUpstream?: boolean;
  readonly isChatAnchored?: boolean;
  readonly isDimmed?: boolean;
  readonly pendingGates?: readonly PendingGateEntry[];
  readonly onConfirmDraftNode?: (nodeId: PlanNodeId) => void | Promise<void>;
  readonly onOpenNodeChat?: (nodeId: PlanNodeId) => void;
  readonly onOpenSubGateModal?: (planNodeId: PlanNodeId, workId: WorkId, nodeId: string) => void;
  readonly onToggleExpandWork: (nodeId: string) => void;
  readonly onOpenLandGate?: (nodeId: PlanNodeId) => void;
  readonly onQuickResolveWorkConflict?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void | Promise<void>;
  readonly onOpenCustomResolveConflict?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void;
  readonly onContinueWorkMerge?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void | Promise<void>;
  readonly onAbortWorkMerge?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void | Promise<void>;
  readonly onOpenWorkResolveProgress?: (planNodeId: PlanNodeId, runId: RunId, lease?: LeaseSummary) => void;
  readonly onOpenWorkBranchDiff?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void;
}

interface SubflowRfNodeData extends Record<string, unknown> {
  readonly kindTag: 'subflowNode';
  readonly planNodeId: PlanNodeId;
  readonly workState: WorkState | null;
  readonly innerNode: SubflowNodeLike;
  readonly status?: string;
  readonly attempt?: number;
  readonly hasMergeTail?: boolean;
  readonly agentLabel: string;
  readonly rejectTargets: readonly SubflowNodeLike[];
  readonly onApproveSubGate?: (workId: WorkId, nodeId: string, attempt: number) => void | Promise<void>;
  readonly onRejectSubGate?: (
    workId: WorkId,
    nodeId: string,
    attempt: number,
    reason: string,
    targetNodeId?: string,
  ) => void | Promise<void>;
  readonly onOpenSubGateModal?: (planNodeId: PlanNodeId, workId: WorkId, nodeId: string) => void;
}

interface SubflowMergeRfNodeData extends Record<string, unknown> {
  readonly kindTag: 'subflowMergeNode';
  readonly planNodeId: PlanNodeId;
  readonly node: PlanNode;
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

type AnyPlanCanvasNodeData =
  PlanRfNodeData | SubflowRfNodeData | SubflowMergeRfNodeData | AreaRfNodeData | StickyRfNodeData;

interface PlanRfEdgeData extends Record<string, unknown> {
  readonly route?: EdgeRoute | undefined;
  readonly renderEdge?: PlanRenderEdge;
  readonly isBack?: boolean;
  readonly label?: string;
  readonly obstacles?: readonly CanvasRect[];
  readonly isDimmed?: boolean;
  readonly isFlowing?: boolean;
}

function PlanTopologyRfNode({ data, selected }: NodeProps<Node<PlanRfNodeData>>) {
  const {
    node,
    isExpanded,
    containerWidth,
    containerHeight,
    subflowNodeCount,
    isBlueprintPreview,
    isChecked,
    isMultiSelectActive = false,
    compactStageFlow,
    customWidth,
    customHeight,
    isCardCollapsed = false,
    onToggleCardCollapsed,
    onResizeCard,
    branchSummary,
    rootSettlingHint,
    hasConflictUpstream = false,
    isChatAnchored = false,
    isDimmed = false,
    pendingGates = [],
    onConfirmDraftNode,
    onOpenNodeChat,
    onOpenSubGateModal,
    onToggleExpandWork,
    onOpenLandGate,
    onQuickResolveWorkConflict,
    onOpenCustomResolveConflict,
    onContinueWorkMerge,
    onAbortWorkMerge,
    onOpenWorkResolveProgress,
    onOpenWorkBranchDiff,
  } = data;

  const updateNodeInternals = useUpdateNodeInternals();
  const prevCollapsedRef = useRef(isCardCollapsed);
  const [conflictMenuOpen, setConflictMenuOpen] = useState(false);
  const [mergeActionBusy, setMergeActionBusy] = useState(false);
  const [confirmDraftBusy, setConfirmDraftBusy] = useState(false);
  const [showStageHistory, setShowStageHistory] = useState(false);

  useEffect(() => {
    if (prevCollapsedRef.current === isCardCollapsed) return;
    prevCollapsedRef.current = isCardCollapsed;
    const raf = window.requestAnimationFrame(() => {
      updateNodeInternals(node.id);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [node.id, isCardCollapsed, updateNodeInternals]);

  const effectiveMergeStatus = resolveEffectiveMergeStatus(node, branchSummary);
  const effectiveConflictFiles =
    branchSummary?.conflictFiles && branchSummary.conflictFiles.length > 0
      ? branchSummary.conflictFiles
      : (node.mergeConflictFiles ?? []);
  const effectiveResolveRunId = branchSummary?.conflictResolveRunId ?? node.mergeResolveRunId;
  const effectiveMergeError = branchSummary?.conflictResolveError ?? node.mergeErrorSummary;

  useEffect(() => {
    if (effectiveMergeStatus !== 'conflict' && conflictMenuOpen) {
      setConflictMenuOpen(false);
    }
  }, [effectiveMergeStatus, conflictMenuOpen]);

  const isDraftPending = Boolean(node.draft) && (node.status === 'pending' || node.status === 'draft');
  const statusText = isDraftPending
    ? '规划草稿'
    : node.kind === 'root' && node.status === 'running' && rootSettlingHint
      ? '子工作已完成'
      : (NODE_STATUS_LABELS[node.status] ?? node.status);

  const statusTone = isDraftPending
    ? 'draft'
    : effectiveMergeStatus === 'conflict' || node.status === 'failed'
      ? 'red'
      : effectiveMergeStatus === 'resolving' ||
          node.status === 'awaiting_approval' ||
          node.status === 'waiting'
        ? 'amber'
        : node.status === 'running'
          ? 'blue'
          : node.status === 'completed'
            ? 'green'
            : 'muted';

  void onToggleExpandWork;
  const hasFoldedPendingGate = node.kind === 'work' && !isExpanded && pendingGates.length > 0;
  const firstPendingGate = pendingGates[0];
  const hasMergeAttention =
    node.kind === 'work' &&
    (effectiveMergeStatus === 'conflict' ||
      effectiveMergeStatus === 'resolving' ||
      effectiveMergeStatus === 'resolved');

  return (
    <div
      className={`canvas-node-card plan-rf-node ${isExpanded ? 'is-subflow-container' : ''} ${isCardCollapsed && !isExpanded ? 'is-card-collapsed' : ''} ${node.draft ? 'draft' : ''} ${selected ? 'selected' : ''} ${isChecked ? 'is-multi-selected' : ''} ${hasFoldedPendingGate ? 'has-pending-gate' : ''} ${isDimmed ? 'is-focus-dimmed' : ''}`}
      style={
        isExpanded && containerWidth && containerHeight
          ? { width: containerWidth, height: containerHeight }
          : !isExpanded && !isCardCollapsed && (customWidth || customHeight)
            ? {
                ...(customWidth ? { width: customWidth } : {}),
                ...(customHeight ? { minHeight: customHeight } : {}),
              }
            : undefined
      }
      data-cm-type="plan-node"
      data-cm-node-id={node.id}
      data-plan-node-id={node.id}
      data-testid={`plan-node-${node.id}`}
      data-kind={node.kind}
      data-status={node.status}
      data-draft={node.draft ? 'true' : 'false'}
      data-multi-selected={isChecked ? 'true' : 'false'}
      data-superseded={node.status === 'superseded' ? 'true' : 'false'}
      data-expanded={node.kind === 'work' ? (isExpanded ? 'true' : 'false') : undefined}
      data-pending-gate={pendingGates.length > 0 ? 'true' : undefined}
    >
      {isMultiSelectActive && isChecked && (
        <div className="bb-select-check" data-testid={`plan-node-check-${node.id}`} aria-hidden="true">
          ✓
        </div>
      )}
      {node.kind !== 'root' && (
        <Handle type="target" position={Position.Left} id="in" className="plan-rf-handle" />
      )}

      <div className={isExpanded ? 'plan-subflow-header' : 'plan-rf-node-inner-head'}>
        <div className="row plan-node-head-row" style={{ justifyContent: 'space-between', gap: 6 }}>
          <div
            className="row plan-node-head-main"
            style={{ gap: 6, flexWrap: isCardCollapsed ? 'nowrap' : 'wrap' }}
          >
            {node.kind === 'work' && !isExpanded && onToggleCardCollapsed && (
              <button
                type="button"
                className="bb-collapse-btn nodrag nopan"
                data-testid={`work-card-collapse-${node.id}`}
                title={isCardCollapsed ? '展开工作块详情' : '折叠为简要状态'}
                aria-label={isCardCollapsed ? '展开工作块详情' : '折叠为简要状态'}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleCardCollapsed(node.id);
                }}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                {isCardCollapsed ? '▸' : '▾'}
              </button>
            )}
            {node.kind !== 'work' && <span className="pill mono">{NODE_KIND_LABELS[node.kind]}</span>}
            {node.kind === 'work' && (
              <span className="plan-status-indicator">
                <span className={`plan-status-dot st-${statusTone}`} aria-hidden="true" />
                {!isCardCollapsed && <span className="plan-status-label">{statusText}</span>}
              </span>
            )}
            {isCardCollapsed && node.kind === 'work' && (
              <span className="plan-work-collapsed-title" title={node.title}>
                {node.title}
              </span>
            )}
            {!isCardCollapsed && onOpenNodeChat && (
              <button
                type="button"
                className={`plan-node-chat-trigger nodrag nopan ${isChatAnchored ? 'is-anchored' : ''}`}
                data-testid={`node-chat-btn-${node.id}`}
                title="打开该节点的独立会话气泡"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenNodeChat(node.id);
                }}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M2.5 3.5h11v7.5h-6l-3 2.5v-2.5h-2V3.5z"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinejoin="round"
                  />
                </svg>
                <span>助理</span>
              </button>
            )}
            {!isCardCollapsed && node.kind === 'join' && hasConflictUpstream && (
              <span className="pill red mono" data-testid={`join-conflict-badge-${node.id}`}>
                上游存在冲突
              </span>
            )}
            {!isCardCollapsed && node.kind === 'land' && (
              <span className="pill mono" data-testid={`land-target-badge-${node.id}`}>
                → {node.targetBranch ?? 'main'}
              </span>
            )}
            {!isCardCollapsed && node.kind === 'land' && node.preflight && (
              <span
                className={`pill mono ${node.preflight.ready ? 'green' : 'red'}`}
                data-testid={`land-preflight-badge-${node.id}`}
                title={node.preflight.blockerMessage ?? '目标分支体检结果'}
              >
                {node.preflight.ready
                  ? node.preflight.alreadyLanded
                    ? '已与主线同步'
                    : `主线可合入${node.preflight.ahead > 0 ? ` (+${node.preflight.ahead})` : ''}`
                  : '主线阻塞'}
              </span>
            )}
            {!isCardCollapsed && isExpanded && isBlueprintPreview && <span className="pill">蓝图预览</span>}
            {!isCardCollapsed && node.status === 'superseded' && (
              <span className="pill red" data-testid={`superseded-badge-${node.id}`}>
                已替代
              </span>
            )}
            {!isCardCollapsed && node.pendingProposal && (
              <span className="pill ask" data-testid={`proposal-badge-${node.id}`}>
                待确认提议
              </span>
            )}
            {!isCardCollapsed && effectiveMergeStatus === 'resolving' && (
              <span
                className="pill wait mono merge-resolving-pill"
                data-testid={`merge-status-${node.id}`}
                title="AI 智能体正在 Worktree 内自动解冲突并校验"
              >
                AI 解冲突中…
              </span>
            )}
            {!isCardCollapsed && effectiveMergeStatus === 'resolved' && (
              <span
                className="pill green mono"
                data-testid={`merge-status-${node.id}`}
                title="冲突已解决并通过校验，等待确认合入"
              >
                冲突已解 · 待合入
              </span>
            )}
            {!isCardCollapsed && effectiveMergeStatus === 'conflict' && (
              <span
                className="pill red mono"
                data-testid={`merge-status-${node.id}`}
                title={
                  effectiveConflictFiles.length > 0
                    ? `冲突文件：${effectiveConflictFiles.join(', ')}${effectiveMergeError ? `\n${effectiveMergeError}` : ''}`
                    : (effectiveMergeError ?? '合入规划分支存在冲突，需处理')
                }
              >
                合入冲突{effectiveConflictFiles.length > 0 ? ` (${effectiveConflictFiles.length})` : ''}
              </span>
            )}
          </div>
          <div className="row plan-node-head-right" style={{ gap: 4 }}>
            {!isCardCollapsed && node.draft && onConfirmDraftNode && (
              <button
                type="button"
                className="plan-draft-confirm-btn nodrag nopan"
                data-testid={`draft-confirm-${node.id}`}
                disabled={confirmDraftBusy}
                title="拍板启动该草稿分支"
                onClick={(e) => {
                  e.stopPropagation();
                  setConfirmDraftBusy(true);
                  void Promise.resolve(onConfirmDraftNode(node.id)).finally(() => setConfirmDraftBusy(false));
                }}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                {confirmDraftBusy ? '启动中…' : '✓ 拍板启动'}
              </button>
            )}
            {(isCardCollapsed || node.kind !== 'work') && (
              <span
                className={`pill ${isDraftPending ? 'draft' : node.kind === 'root' && rootSettlingHint ? 'green' : ''}`}
              >
                {statusText}
              </span>
            )}
          </div>
        </div>

        {!isCardCollapsed && (
          <div className="plan-rf-node-title" title={node.title}>
            {node.title}
          </div>
        )}

        {!isExpanded &&
          !isCardCollapsed &&
          node.kind === 'work' &&
          compactStageFlow &&
          (compactStageFlow.historyItems.length > 0 || compactStageFlow.activeItems.length > 0) && (
            <div className="plan-compact-stage-flow nodrag nopan" data-testid={`work-stage-flow-${node.id}`}>
              {compactStageFlow.historyItems.length > 0 &&
                (!showStageHistory ? (
                  <button
                    type="button"
                    className="plan-stage-chip history-fold"
                    title="点击展开历史阶段"
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowStageHistory(true);
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    +{compactStageFlow.historyItems.length} 历史 ▸
                  </button>
                ) : (
                  <>
                    {compactStageFlow.historyItems.map((it) =>
                      it.kind === 'step' ? (
                        <span key={it.step.id} className={`plan-stage-chip st-${it.step.status}`}>
                          {it.step.label}
                        </span>
                      ) : (
                        <div key={it.id} className="plan-stage-parallel">
                          <span className="plan-stage-parallel-tag">并行 ×{it.branches.length}</span>
                          {it.branches.map((b) => (
                            <span key={b.id} className={`plan-stage-chip st-${b.status}`}>
                              <span className={`plan-stage-dot st-${b.status}`} />
                              {b.label}
                            </span>
                          ))}
                        </div>
                      ),
                    )}
                    <button
                      type="button"
                      className="plan-stage-chip history-fold"
                      title="收起历史阶段"
                      onClick={(e) => {
                        e.stopPropagation();
                        setShowStageHistory(false);
                      }}
                      onDoubleClick={(e) => e.stopPropagation()}
                    >
                      ◂ 收起
                    </button>
                  </>
                ))}
              {compactStageFlow.activeItems.map((it, idx) => (
                <div key={it.kind === 'step' ? it.step.id : it.id} className="plan-stage-item-wrap">
                  {(idx > 0 || compactStageFlow.historyItems.length > 0) && (
                    <span className="plan-stage-arrow" aria-hidden="true">
                      →
                    </span>
                  )}
                  {it.kind === 'step' ? (
                    <span className={`plan-stage-chip st-${it.step.status}`}>{it.step.label}</span>
                  ) : (
                    <div className="plan-stage-parallel">
                      <span className="plan-stage-parallel-tag">并行 ×{it.branches.length}</span>
                      {it.branches.map((b) => (
                        <span key={b.id} className={`plan-stage-chip st-${b.status}`}>
                          <span className={`plan-stage-dot st-${b.status}`} />
                          {b.label}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

        {!isCardCollapsed && !isExpanded && effectiveMergeStatus === 'conflict' && effectiveMergeError && (
          <div className="plan-node-error-hint" title={effectiveMergeError}>
            {effectiveMergeError}
          </div>
        )}

        {!isCardCollapsed && (
          <div
            className="row plan-rf-node-meta"
            style={{ justifyContent: 'space-between', fontSize: 11, gap: 6 }}
          >
            <div className="row" style={{ gap: 6, minWidth: 0 }}>
              {node.kind !== 'join' && node.kind !== 'land' && (
                <span className="muted mono">
                  {node.agentId ? `@${node.agentId}` : node.nodeId ? node.nodeId : 'local'}
                </span>
              )}
              {node.kind === 'work' && (
                <span className="mono accent-text">
                  {node.stepProgress ??
                    (node.workId ? '已派发' : node.flowId ? `蓝图:${node.flowId}` : '未启动')}
                </span>
              )}
              {node.kind === 'wait' && <span className="mono">{node.waitArm.status}</span>}
              {node.kind === 'join' && (
                <span className="mono muted">{node.dependsOn.length} 路汇合 · 捆扎同步</span>
              )}
              {node.kind === 'land' && (
                <span className="mono muted">
                  {node.landingStyle === 'squash'
                    ? '压平合入'
                    : node.landingStyle === 'ff_only'
                      ? '快进合入'
                      : '保留提交合并'}
                </span>
              )}
            </div>

            <div className="row nodrag nopan" style={{ gap: 5, position: 'relative' }}>
              {hasFoldedPendingGate && firstPendingGate && onOpenSubGateModal && (
                <button
                  type="button"
                  className="plan-node-inline-btn btn-amber-solid"
                  data-testid={`work-pending-gate-btn-${node.id}`}
                  title={`待审批门禁：${firstPendingGate.nodeName}${pendingGates.length > 1 ? ` 等 ${pendingGates.length} 项` : ''}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenSubGateModal(node.id, firstPendingGate.workId, firstPendingGate.nodeId);
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  去审批
                </button>
              )}
              {!isExpanded &&
                hasMergeAttention &&
                effectiveMergeStatus === 'conflict' &&
                branchSummary &&
                onQuickResolveWorkConflict && (
                  <>
                    <button
                      type="button"
                      className="plan-node-inline-btn btn-amber-solid"
                      data-testid={`work-quick-resolve-${node.id}`}
                      disabled={mergeActionBusy}
                      title="自动匹配智能体解冲突、校验并继续合入规划分支"
                      onClick={(e) => {
                        e.stopPropagation();
                        setConflictMenuOpen(false);
                        setMergeActionBusy(true);
                        void Promise.resolve(onQuickResolveWorkConflict(node.id, branchSummary)).finally(() =>
                          setMergeActionBusy(false),
                        );
                      }}
                      onDoubleClick={(e) => e.stopPropagation()}
                    >
                      {mergeActionBusy ? '派发中…' : 'AI 解冲突并合入'}
                    </button>
                    <button
                      type="button"
                      className="plan-node-inline-btn"
                      data-testid={`work-conflict-menu-btn-${node.id}`}
                      aria-label="更多冲突处理选项"
                      title="更多冲突处理选项"
                      disabled={mergeActionBusy}
                      onClick={(e) => {
                        e.stopPropagation();
                        setConflictMenuOpen((v) => !v);
                      }}
                      onDoubleClick={(e) => e.stopPropagation()}
                    >
                      ▾
                    </button>
                    {conflictMenuOpen && (
                      <div
                        className="plan-node-conflict-menu"
                        role="menu"
                        data-testid={`work-conflict-menu-${node.id}`}
                      >
                        {onOpenCustomResolveConflict && (
                          <button
                            type="button"
                            role="menuitem"
                            className="plan-node-conflict-menu-item"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConflictMenuOpen(false);
                              onOpenCustomResolveConflict(node.id, branchSummary);
                            }}
                            onDoubleClick={(e) => e.stopPropagation()}
                          >
                            指定智能体 / 补充要求…
                          </button>
                        )}
                        {onOpenWorkBranchDiff && (
                          <button
                            type="button"
                            role="menuitem"
                            className="plan-node-conflict-menu-item"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConflictMenuOpen(false);
                              onOpenWorkBranchDiff(node.id, branchSummary);
                            }}
                            onDoubleClick={(e) => e.stopPropagation()}
                          >
                            查看冲突 Diff
                          </button>
                        )}
                        {effectiveResolveRunId && onOpenWorkResolveProgress && (
                          <button
                            type="button"
                            role="menuitem"
                            className="plan-node-conflict-menu-item"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConflictMenuOpen(false);
                              onOpenWorkResolveProgress(node.id, effectiveResolveRunId, branchSummary);
                            }}
                            onDoubleClick={(e) => e.stopPropagation()}
                          >
                            查看上次解冲突记录
                          </button>
                        )}
                        {onContinueWorkMerge && (
                          <button
                            type="button"
                            role="menuitem"
                            className="plan-node-conflict-menu-item"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConflictMenuOpen(false);
                              setMergeActionBusy(true);
                              void Promise.resolve(onContinueWorkMerge(node.id, branchSummary)).finally(() =>
                                setMergeActionBusy(false),
                              );
                            }}
                            onDoubleClick={(e) => e.stopPropagation()}
                          >
                            仅继续合入
                          </button>
                        )}
                        {onAbortWorkMerge && (
                          <button
                            type="button"
                            role="menuitem"
                            className="plan-node-conflict-menu-item danger"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConflictMenuOpen(false);
                              setMergeActionBusy(true);
                              void Promise.resolve(onAbortWorkMerge(node.id, branchSummary)).finally(() =>
                                setMergeActionBusy(false),
                              );
                            }}
                            onDoubleClick={(e) => e.stopPropagation()}
                          >
                            中止合并
                          </button>
                        )}
                      </div>
                    )}
                  </>
                )}
              {!isExpanded &&
                effectiveMergeStatus === 'resolving' &&
                effectiveResolveRunId &&
                onOpenWorkResolveProgress && (
                  <button
                    type="button"
                    className="plan-node-inline-btn btn-amber-outline"
                    data-testid={`work-resolve-progress-${node.id}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenWorkResolveProgress(node.id, effectiveResolveRunId, branchSummary);
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    看进度
                  </button>
                )}
              {!isExpanded && effectiveMergeStatus === 'resolved' && branchSummary && onContinueWorkMerge && (
                <button
                  type="button"
                  className="plan-node-inline-btn btn-amber-solid"
                  data-testid={`work-continue-merge-${node.id}`}
                  disabled={mergeActionBusy}
                  onClick={(e) => {
                    e.stopPropagation();
                    setMergeActionBusy(true);
                    void Promise.resolve(onContinueWorkMerge(node.id, branchSummary)).finally(() =>
                      setMergeActionBusy(false),
                    );
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  {mergeActionBusy ? '合入中…' : '继续合入'}
                </button>
              )}
              {node.kind === 'land' &&
                !node.draft &&
                node.status === 'awaiting_approval' &&
                onOpenLandGate && (
                  <button
                    type="button"
                    className="plan-node-inline-btn accent"
                    data-testid={`land-open-gate-${node.id}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenLandGate(node.id);
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    检查并合入
                  </button>
                )}
            </div>
          </div>
        )}
      </div>

      {isExpanded && node.kind === 'work' && (
        <div className="plan-subflow-body" data-testid={`expanded-work-${node.id}`}>
          {subflowNodeCount === 0 && (
            <div className="plan-subflow-empty muted">
              {node.workId ? '正在加载子轻度流拓扑...' : (node.goal ?? '等待派发子轻度流...')}
            </div>
          )}
        </div>
      )}

      {node.kind === 'work' && !isExpanded && !isCardCollapsed && onResizeCard && (
        <button
          type="button"
          className="bb-resize-handle nodrag nopan"
          aria-label="扩展工作块尺寸"
          title="拖拽随时扩展工作块大小"
          onMouseDown={(ev) => {
            if (ev.button !== 0) return;
            ev.stopPropagation();
            const cardEl = ev.currentTarget.parentElement;
            const startX = ev.clientX;
            const startY = ev.clientY;
            const origW = customWidth ?? cardEl?.offsetWidth ?? 320;
            const origH = customHeight ?? cardEl?.offsetHeight ?? 150;
            const onMove = (m: MouseEvent) => {
              onResizeCard(node.id, origW + (m.clientX - startX), origH + (m.clientY - startY));
            };
            const onUp = () => {
              window.removeEventListener('mousemove', onMove);
              window.removeEventListener('mouseup', onUp);
            };
            window.addEventListener('mousemove', onMove);
            window.addEventListener('mouseup', onUp);
          }}
        />
      )}

      <Handle type="source" position={Position.Right} id="out" className="plan-rf-handle" />
    </div>
  );
}

function PlanSubflowRfNode({ data, selected }: NodeProps<Node<SubflowRfNodeData>>) {
  const {
    planNodeId,
    workState,
    innerNode,
    status,
    attempt,
    hasMergeTail = false,
    agentLabel,
    rejectTargets,
    onApproveSubGate,
    onRejectSubGate,
    onOpenSubGateModal,
  } = data;

  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('请按要求调整后再提交');
  const [rejectTarget, setRejectTarget] = useState(rejectTargets[0]?.id ?? '');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setRejectTarget(rejectTargets[0]?.id ?? '');
  }, [rejectTargets]);

  const isGate = innerNode.kind === 'gate';
  const isAwaitingGate = Boolean(isGate && status === 'awaiting' && workState);
  const nodeState = workState?.nodes[innerNode.id as NodeId];
  const boxSize = getSubflowNodeSize(innerNode.kind);

  return (
    <div
      className={`plan-subflow-node st-${status ?? 'idle'} kind-${innerNode.kind} ${selected ? 'selected' : ''}`}
      style={{ width: boxSize.width, minHeight: boxSize.height }}
      data-cm-type="plan-subnode"
      data-cm-node-id={innerNode.id}
      data-cm-plan-node-id={planNodeId}
      {...(workState ? { 'data-cm-work-id': workState.id } : {})}
      data-subflow-node-id={innerNode.id}
      data-testid={`plan-subflow-node-${planNodeId}-${innerNode.id}`}
      data-kind={innerNode.kind}
      data-status={status ?? 'idle'}
    >
      {innerNode.kind !== 'start' && (
        <Handle type="target" position={Position.Left} id="in" className="lf-rf-handle" />
      )}

      <div className="lf-node-head">
        <span className={`lf-kind-dot kind-${innerNode.kind}`} />
        <strong className="lf-node-title" title={innerNode.name}>
          {innerNode.name}
        </strong>
        {status ? (
          <span className={`lf-status-pill st-${status}`}>{STEP_STATUS_LABELS[status] ?? status}</span>
        ) : (
          <span className="lf-kind-badge">
            {innerNode.kind === 'start'
              ? '入口'
              : innerNode.kind === 'end'
                ? '终点'
                : innerNode.kind === 'gate'
                  ? 'Gate'
                  : innerNode.kind === 'fork'
                    ? '扇出'
                    : innerNode.kind === 'join'
                      ? '汇合'
                      : '任务'}
          </span>
        )}
      </div>

      <div className="lf-node-sub">{agentLabel}</div>

      <div className="row" style={{ justifyContent: 'space-between', gap: 4, flexWrap: 'wrap' }}>
        <div className="row" style={{ gap: 4 }}>
          <span className="lf-tag mono">{innerNode.id}</span>
          {attempt !== undefined && attempt > 0 && <span className="lf-tag">#{attempt}</span>}
        </div>
      </div>

      {isAwaitingGate && workState && nodeState && (
        <div className="subflow-gate-actions nodrag nopan">
          <button
            type="button"
            className="btn-amber-solid plan-node-inline-btn"
            data-testid={`subflow-gate-approve-${workState.id}-${innerNode.id}`}
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              if (!onApproveSubGate) return;
              setBusy(true);
              void Promise.resolve(onApproveSubGate(workState.id, innerNode.id, nodeState.attempt)).finally(
                () => setBusy(false),
              );
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            批准
          </button>
          <button
            type="button"
            className="danger plan-node-inline-btn"
            data-testid={`subflow-gate-reject-${workState.id}-${innerNode.id}`}
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              setRejectOpen((v) => !v);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            打回
          </button>
          {onOpenSubGateModal && (
            <button
              type="button"
              className="plan-node-inline-btn"
              data-testid={`subflow-gate-detail-${workState.id}-${innerNode.id}`}
              disabled={busy}
              onClick={(e) => {
                e.stopPropagation();
                onOpenSubGateModal(planNodeId, workState.id, innerNode.id);
              }}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              审批详情
            </button>
          )}
        </div>
      )}

      {rejectOpen && isAwaitingGate && workState && nodeState && (
        <div className="subflow-reject-popover nodrag nopan">
          {rejectTargets.length > 0 && (
            <select
              value={rejectTarget}
              onClick={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onChange={(e) => setRejectTarget(e.target.value)}
            >
              {rejectTargets.map((t) => (
                <option key={t.id} value={t.id}>
                  打回至: {t.name}
                </option>
              ))}
            </select>
          )}
          <input
            value={rejectReason}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder="打回修改说明..."
          />
          <div className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setRejectOpen(false);
              }}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              取消
            </button>
            <button
              type="button"
              className="danger"
              data-testid={`subflow-gate-reject-confirm-${workState.id}-${innerNode.id}`}
              disabled={busy}
              onClick={(e) => {
                e.stopPropagation();
                if (!onRejectSubGate) return;
                setBusy(true);
                void Promise.resolve(
                  onRejectSubGate(
                    workState.id,
                    innerNode.id,
                    nodeState.attempt,
                    rejectReason,
                    rejectTarget || undefined,
                  ),
                ).finally(() => {
                  setBusy(false);
                  setRejectOpen(false);
                });
              }}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              确认打回
            </button>
          </div>
        </div>
      )}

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

function PlanOrthogonalEdge({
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
}: EdgeProps<Edge<PlanRfEdgeData>>) {
  const edgeKind = data?.renderEdge?.kind;
  const isBack = Boolean(data?.isBack);
  const isDimmed = Boolean(data?.isDimmed);
  const isFlowing = Boolean(data?.isFlowing);
  const labelText =
    data?.label ??
    (edgeKind === 'wait_blocks'
      ? '阻塞'
      : edgeKind === 'join'
        ? '汇合'
        : edgeKind === 'land'
          ? '合入'
          : undefined);

  const edgeGroupClass = `${isDimmed ? 'is-focus-dimmed' : ''} ${isFlowing ? 'is-flowing-edge' : ''}`.trim();

  const [path, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition: sourcePosition ?? Position.Right,
    targetX,
    targetY,
    targetPosition: targetPosition ?? Position.Left,
  });

  return (
    <>
      <g data-edge-kind={edgeKind ?? 'subflow'} className={edgeGroupClass || undefined}>
        <BaseEdge
          id={id}
          path={path}
          {...(markerEnd !== undefined ? { markerEnd } : {})}
          {...(style !== undefined ? { style } : {})}
        />
      </g>
      {labelText ? (
        <EdgeLabelRenderer>
          <div
            className={`lf-edge-label lf-rf-edge-label ${isBack ? 'reject' : ''} ${isDimmed ? 'is-focus-dimmed' : ''}`}
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          >
            {labelText}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
}

function PlanZoomBar() {
  const { zoom } = useViewport();
  const { zoomIn, zoomOut, fitView } = useReactFlow();
  return (
    <div className="plan-zoom-bar" data-testid="canvas-zoom-bar">
      <button
        type="button"
        className="plan-zoom-btn"
        aria-label="缩小画布"
        title="缩小"
        onClick={() => void zoomOut({ duration: 150 })}
      >
        −
      </button>
      <span className="plan-zoom-val" data-testid="canvas-zoom-value">
        {Math.round(zoom * 100)}%
      </span>
      <button
        type="button"
        className="plan-zoom-btn"
        aria-label="放大画布"
        title="放大"
        onClick={() => void zoomIn({ duration: 150 })}
      >
        +
      </button>
      <button
        type="button"
        className="plan-zoom-btn plan-zoom-reset"
        aria-label="复位画布视图"
        title="复位适应画布"
        onClick={() => void fitView({ padding: 0.14, maxZoom: 1.05, duration: 160 })}
      >
        复位
      </button>
    </div>
  );
}

function mergePlanNodesPreservingMeasured(
  prev: readonly Node<AnyPlanCanvasNodeData>[],
  next: readonly Node<AnyPlanCanvasNodeData>[],
): Array<Node<AnyPlanCanvasNodeData>> {
  const prevById = new Map(prev.map((n) => [n.id, n]));
  return next.map((n) => {
    const old = prevById.get(n.id);
    if (!old) return n;
    const oldExpanded = old.data.kindTag === 'planNode' ? old.data.isExpanded : false;
    const newExpanded = n.data.kindTag === 'planNode' ? n.data.isExpanded : false;
    if (old.type !== n.type || oldExpanded !== newExpanded) {
      return n;
    }
    return {
      ...n,
      ...(old.measured !== undefined ? { measured: old.measured } : {}),
      ...(old.width !== undefined ? { width: old.width } : {}),
      ...(old.height !== undefined ? { height: old.height } : {}),
    };
  });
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

function PlanSubflowMergeRfNode({ data, selected }: NodeProps<Node<SubflowMergeRfNodeData>>) {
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
      data-testid={`plan-subflow-merge-node-${planNodeId}`}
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
            data-testid={`subflow-merge-quick-resolve-${planNodeId}`}
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              setBusy(true);
              void Promise.resolve(onQuickResolveWorkConflict(planNodeId, branchSummary)).finally(() =>
                setBusy(false),
              );
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            {busy ? '派发中…' : 'AI 解冲突并合入'}
          </button>
        )}
        {mergeStatus === 'resolving' && resolveRunId && onOpenWorkResolveProgress && (
          <button
            type="button"
            className="btn-amber-outline plan-node-inline-btn"
            data-testid={`subflow-merge-progress-${planNodeId}`}
            onClick={(e) => {
              e.stopPropagation();
              onOpenWorkResolveProgress(planNodeId, resolveRunId, branchSummary);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            查看解冲突进度
          </button>
        )}
        {mergeStatus === 'resolved' && branchSummary && onContinueWorkMerge && (
          <button
            type="button"
            className="btn-amber-solid plan-node-inline-btn"
            data-testid={`subflow-merge-continue-${planNodeId}`}
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              setBusy(true);
              void Promise.resolve(onContinueWorkMerge(planNodeId, branchSummary)).finally(() =>
                setBusy(false),
              );
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            {busy ? '合入中…' : '继续合入'}
          </button>
        )}
        {mergeStatus === 'conflict' && branchSummary && onOpenCustomResolveConflict && (
          <button
            type="button"
            className="plan-node-inline-btn"
            data-testid={`subflow-merge-custom-resolve-${planNodeId}`}
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              onOpenCustomResolveConflict(planNodeId, branchSummary);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            高级
          </button>
        )}
        {branchSummary && onOpenWorkBranchDiff && mergeStatus !== 'merged' && (
          <button
            type="button"
            className="plan-node-inline-btn"
            data-testid={`subflow-merge-diff-${planNodeId}`}
            onClick={(e) => {
              e.stopPropagation();
              onOpenWorkBranchDiff(planNodeId, branchSummary);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            Diff
          </button>
        )}
        {mergeStatus === 'conflict' && branchSummary && onAbortWorkMerge && (
          <button
            type="button"
            className="plan-node-inline-btn danger"
            data-testid={`subflow-merge-abort-${planNodeId}`}
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              setBusy(true);
              void Promise.resolve(onAbortWorkMerge(planNodeId, branchSummary)).finally(() => setBusy(false));
            }}
            onDoubleClick={(e) => e.stopPropagation()}
          >
            中止
          </button>
        )}
      </div>
    </div>
  );
}

const PLAN_NODE_TYPES = {
  planNode: PlanTopologyRfNode,
  subflowNode: PlanSubflowRfNode,
  subflowMergeNode: PlanSubflowMergeRfNode,
  bbArea: PlanAreaRfNode,
  bbSticky: PlanStickyRfNode,
};
const PLAN_EDGE_TYPES = { orthogonal: PlanOrthogonalEdge };

function estimatePlanBoxSize(
  node: PlanNode,
  isExpanded: boolean,
  subLayout?: SubflowLayoutSnapshot | null,
): { width: number; height: number } {
  if (node.kind === 'work' && isExpanded && subLayout) {
    return { width: subLayout.containerWidth, height: subLayout.containerHeight };
  }
  if (node.kind === 'work' && isExpanded) {
    return { width: 380, height: 220 };
  }
  if (node.kind === 'root') {
    return { width: 220, height: 112 };
  }
  return { width: 328, height: node.kind === 'work' && (node.workId || node.flowId) ? 148 : 114 };
}

function collectPlanMeasured(
  instance: ReactFlowInstance<Node<AnyPlanCanvasNodeData>, Edge<PlanRfEdgeData>> | null,
  nodeInputs: readonly GenericGraphNodeInput[],
  expandedWorkNodeIdSet: ReadonlySet<string>,
): Map<string, NodeGeometry> {
  const map = new Map<string, NodeGeometry>();
  if (!instance) return map;
  for (const n of nodeInputs) {
    if (expandedWorkNodeIdSet.has(n.id)) continue;
    const internal = instance.getInternalNode(n.id);
    const m = internal?.measured;
    if (!internal || !m?.width || !m?.height) continue;
    if (
      (n.defaultWidth && Math.abs(m.width - n.defaultWidth) > 80) ||
      (n.defaultHeight && Math.abs(m.height - n.defaultHeight) > 80)
    ) {
      continue;
    }
    const hb = internal.internals?.handleBounds;
    const toBox = (
      list?: readonly { id?: string | null; x: number; y: number; width: number; height: number }[] | null,
    ) => (list ?? []).map((h) => ({ id: h.id ?? '', x: h.x, y: h.y, width: h.width, height: h.height }));
    map.set(n.id, {
      width: m.width,
      height: m.height,
      source: toBox(hb?.source),
      target: toBox(hb?.target),
    });
  }
  return map;
}

export function PlanTopologyCanvas({
  planId = null,
  sidecarClient,
  nodes,
  edges,
  expandedWorkNodeIds,
  workStatesById,
  flows = EMPTY_FLOWS,
  agents = EMPTY_AGENTS,
  selectedNodeId,
  selectedSubNode = null,
  focusTarget = null,
  multiSelectedIds,
  manualDrag,
  showArchived,
  manualPositions,
  mountedWorkIds,
  branchByWorkId,
  allChildWorksCompleted = false,
  planStatus,
  anchoredChatNodeId = null,
  onOpenNodeChat,
  onSelectNode,
  onSelectSubNode,
  onDoubleClickPlanNode,
  onDoubleClickSubNode,
  onApproveSubGate,
  onRejectSubGate,
  onOpenSubGateModal,
  onToggleMultiSelect,
  onToggleExpandWork,
  onOpenLandGate,
  onQuickResolveWorkConflict,
  onOpenCustomResolveConflict,
  onContinueWorkMerge,
  onAbortWorkMerge,
  onOpenWorkResolveProgress,
  onOpenWorkBranchDiff,
  onCreateJoinFromSelection,
  onCreateJoinAndLandFromSelection,
  onClearMultiSelection,
  onConfirmDraftNode,
  onSendSelectionToAssistant,
  canvasActionsRef,
  onConnectWire,
  onManualPositionsChange,
  onResetManualLayout,
}: PlanTopologyCanvasProps) {
  const rfRef = useRef<ReactFlowInstance<Node<AnyPlanCanvasNodeData>, Edge<PlanRfEdgeData>> | null>(null);
  const [rfNodes, setRfNodes, onRfNodesChange] = useNodesState<Node<AnyPlanCanvasNodeData>>([]);
  const [rfEdges, setRfEdges] = useState<Array<Edge<PlanRfEdgeData>>>([]);
  const [layouting, setLayouting] = useState(false);

  // Blackboard sidecar state (Areas, Stickies, Scoped Ink, Work card size/collapse overrides)
  const [sidecar, setSidecar] = useState<PlanCanvasSidecarState>(() =>
    planId ? loadCanvasSidecar(planId) : createEmptyCanvasSidecar(),
  );
  const sidecarRef = useRef(sidecar);
  sidecarRef.current = sidecar;
  const sidecarUndoRef = useRef<PlanCanvasSidecarState[]>([]);
  const saveTimerRef = useRef<number | null>(null);
  const [bbTool, setBbTool] = useState<BlackboardTool>('select');
  const [spacePanning, setSpacePanning] = useState(false);
  const [penColor, setPenColor] = useState<string>('#f85149');
  const [selectedSidecarIds, setSelectedSidecarIds] = useState<readonly string[]>([]);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [assignMenuOpen, setAssignMenuOpen] = useState(false);

  const effectiveBbTool: BlackboardTool = spacePanning && bbTool !== 'pen' ? 'hand' : bbTool;

  const scheduleServerSidecarSave = useCallback(
    (targetPlanId: string, next: PlanCanvasSidecarState) => {
      saveCanvasSidecar(targetPlanId, next);
      if (!sidecarClient) return;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void savePlanCanvasSidecarToServer(sidecarClient, targetPlanId, next);
      }, 300);
    },
    [sidecarClient],
  );

  useEffect(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    setSidecar(planId ? loadCanvasSidecar(planId) : createEmptyCanvasSidecar());
    sidecarUndoRef.current = [];
    setSelectedSidecarIds([]);
    setAssignMenuOpen(false);
    if (!planId || !sidecarClient) return undefined;
    let cancelled = false;
    void loadPlanCanvasSidecarFromServer(sidecarClient, planId).then((loaded) => {
      if (!cancelled) setSidecar(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [planId, sidecarClient]);

  const updateSidecar = useCallback(
    (updater: (prev: PlanCanvasSidecarState) => PlanCanvasSidecarState, recordUndo = false) => {
      setSidecar((prev) => {
        if (recordUndo) {
          sidecarUndoRef.current = [...sidecarUndoRef.current.slice(-40), prev];
        }
        const next = updater(prev);
        if (planId) scheduleServerSidecarSave(planId, next);
        return next;
      });
    },
    [planId, scheduleServerSidecarSave],
  );

  const handleUndoBlackboard = useCallback(() => {
    const prev = sidecarUndoRef.current.pop();
    if (!prev) return;
    setSidecar(prev);
    if (planId) scheduleServerSidecarSave(planId, prev);
  }, [planId, scheduleServerSidecarSave]);

  const handleToggleSelectSidecarId = useCallback((id: string, additive: boolean) => {
    setSelectedSidecarIds((prev) => {
      if (!additive) return [id];
      return prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id];
    });
  }, []);

  const totalMultiSelectedCount = multiSelectedIds.length + selectedSidecarIds.length;
  const isMultiSelectActive = totalMultiSelectedCount >= 2;

  useEffect(() => {
    if (totalMultiSelectedCount < 2 && assignMenuOpen) {
      setAssignMenuOpen(false);
    }
  }, [totalMultiSelectedCount, assignMenuOpen]);

  const positionsRef = useRef<Record<string, { x: number; y: number }>>({});
  const routesRef = useRef<Record<string, EdgeRoute | undefined>>({});
  const subLayoutsRef = useRef<Map<string, SubflowLayoutSnapshot>>(new Map());
  const layoutSeqRef = useRef(0);
  const lastTopoKeyRef = useRef('');
  const pendingFocusRef = useRef<{ readonly rfNodeId: string; readonly seq: number } | null>(null);
  const lastFocusedSeqRef = useRef(0);

  if (focusTarget && focusTarget.seq > lastFocusedSeqRef.current) {
    pendingFocusRef.current = focusTarget;
  }

  const agentById = useMemo(() => new Map(agents.map((a) => [a.id as string, a])), [agents]);

  const pendingGatesByPlanNodeId = useMemo(() => {
    const map = new Map<string, PendingGateEntry[]>();
    for (const gate of collectPendingGates(nodes, workStatesById)) {
      const list = map.get(gate.planNodeId);
      if (list) list.push(gate);
      else map.set(gate.planNodeId, [gate]);
    }
    return map;
  }, [nodes, workStatesById]);

  const callbacksRef = useRef({
    onToggleMultiSelect,
    onToggleExpandWork,
    onOpenLandGate,
    onOpenNodeChat,
    onApproveSubGate,
    onRejectSubGate,
    onOpenSubGateModal,
    onQuickResolveWorkConflict,
    onOpenCustomResolveConflict,
    onContinueWorkMerge,
    onAbortWorkMerge,
    onOpenWorkResolveProgress,
    onOpenWorkBranchDiff,
    onConfirmDraftNode,
  });
  callbacksRef.current = {
    onToggleMultiSelect,
    onToggleExpandWork,
    onOpenLandGate,
    onOpenNodeChat,
    onApproveSubGate,
    onRejectSubGate,
    onOpenSubGateModal,
    onQuickResolveWorkConflict,
    onOpenCustomResolveConflict,
    onContinueWorkMerge,
    onAbortWorkMerge,
    onOpenWorkResolveProgress,
    onOpenWorkBranchDiff,
    onConfirmDraftNode,
  };
  const stableConfirmDraftNode = useCallback(
    (nodeId: PlanNodeId) => callbacksRef.current.onConfirmDraftNode?.(nodeId),
    [],
  );
  const canConfirmDraftNode = Boolean(onConfirmDraftNode);
  const stableToggleExpandWork = useCallback(
    (nodeId: string) => callbacksRef.current.onToggleExpandWork(nodeId),
    [],
  );
  const stableOpenLandGate = useCallback(
    (nodeId: PlanNodeId) => callbacksRef.current.onOpenLandGate?.(nodeId),
    [],
  );
  const canOpenLandGate = Boolean(onOpenLandGate);
  const stableOpenNodeChat = useCallback(
    (nodeId: PlanNodeId) => callbacksRef.current.onOpenNodeChat?.(nodeId),
    [],
  );
  const canOpenNodeChat = Boolean(onOpenNodeChat);
  const stableApproveSubGate = useCallback(
    (workId: WorkId, nodeId: string, attempt: number) =>
      callbacksRef.current.onApproveSubGate?.(workId, nodeId, attempt),
    [],
  );
  const stableRejectSubGate = useCallback(
    (workId: WorkId, nodeId: string, attempt: number, reason: string, targetNodeId?: string) =>
      callbacksRef.current.onRejectSubGate?.(workId, nodeId, attempt, reason, targetNodeId),
    [],
  );
  const stableOpenSubGateModal = useCallback(
    (planNodeId: PlanNodeId, workId: WorkId, nodeId: string) =>
      callbacksRef.current.onOpenSubGateModal?.(planNodeId, workId, nodeId),
    [],
  );
  const canOpenSubGateModal = Boolean(onOpenSubGateModal);
  const stableQuickResolveWorkConflict = useCallback(
    (planNodeId: PlanNodeId, lease: LeaseSummary) =>
      callbacksRef.current.onQuickResolveWorkConflict?.(planNodeId, lease),
    [],
  );
  const canQuickResolveWorkConflict = Boolean(onQuickResolveWorkConflict);
  const stableOpenCustomResolveConflict = useCallback(
    (planNodeId: PlanNodeId, lease: LeaseSummary) =>
      callbacksRef.current.onOpenCustomResolveConflict?.(planNodeId, lease),
    [],
  );
  const canOpenCustomResolveConflict = Boolean(onOpenCustomResolveConflict);
  const stableContinueWorkMerge = useCallback(
    (planNodeId: PlanNodeId, lease: LeaseSummary) =>
      callbacksRef.current.onContinueWorkMerge?.(planNodeId, lease),
    [],
  );
  const canContinueWorkMerge = Boolean(onContinueWorkMerge);
  const stableAbortWorkMerge = useCallback(
    (planNodeId: PlanNodeId, lease: LeaseSummary) =>
      callbacksRef.current.onAbortWorkMerge?.(planNodeId, lease),
    [],
  );
  const canAbortWorkMerge = Boolean(onAbortWorkMerge);
  const stableOpenWorkResolveProgress = useCallback(
    (planNodeId: PlanNodeId, runId: RunId, lease?: LeaseSummary) =>
      callbacksRef.current.onOpenWorkResolveProgress?.(planNodeId, runId, lease),
    [],
  );
  const canOpenWorkResolveProgress = Boolean(onOpenWorkResolveProgress);
  const stableOpenWorkBranchDiff = useCallback(
    (planNodeId: PlanNodeId, lease: LeaseSummary) =>
      callbacksRef.current.onOpenWorkBranchDiff?.(planNodeId, lease),
    [],
  );
  const canOpenWorkBranchDiff = Boolean(onOpenWorkBranchDiff);

  const visibleNodes = useMemo(
    () => (showArchived ? nodes : nodes.filter((n) => n.status !== 'archived')),
    [nodes, showArchived],
  );
  const visibleIds = useMemo(() => new Set(visibleNodes.map((n) => n.id)), [visibleNodes]);

  const renderEdges = useMemo(
    () =>
      buildPlanRenderEdges(visibleNodes, edges).filter((e) => visibleIds.has(e.from) && visibleIds.has(e.to)),
    [visibleNodes, edges, visibleIds],
  );

  const expandedIdSet = useMemo(() => {
    void expandedWorkNodeIds;
    return new Set<string>();
  }, [expandedWorkNodeIds]);

  const expandedWorkNodes = useMemo(
    () => visibleNodes.filter((n) => n.kind === 'work' && expandedIdSet.has(n.id)),
    [visibleNodes, expandedIdSet],
  );

  const expandedSubGraphsById = useMemo(() => {
    const map = new Map<string, ResolvedSubflowGraph>();
    for (const node of expandedWorkNodes) {
      const sub = resolveSubflowGraph(node, workStatesById, flows);
      if (sub) map.set(node.id, sub);
    }
    return map;
  }, [expandedWorkNodes, workStatesById, flows]);

  const expandedMergeTailById = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const node of expandedWorkNodes) {
      const branchSummary = node.kind === 'work' && node.workId ? branchByWorkId?.[node.workId] : undefined;
      map.set(node.id, shouldShowVirtualMergeNode(node, branchSummary));
    }
    return map;
  }, [expandedWorkNodes, branchByWorkId]);

  const syncSubLayoutsById = useMemo(() => {
    const map = new Map<string, SubflowLayoutSnapshot>();
    for (const [id, sub] of expandedSubGraphsById) {
      map.set(id, computeSyncSubflowLayout(id, sub, Boolean(expandedMergeTailById.get(id))));
    }
    return map;
  }, [expandedSubGraphsById, expandedMergeTailById]);

  const activeSubLayoutsById = useMemo(() => {
    const map = new Map<string, SubflowLayoutSnapshot>();
    for (const [id, sub] of expandedSubGraphsById) {
      const includeMerge = Boolean(expandedMergeTailById.get(id));
      const cached = subLayoutsRef.current.get(id);
      const hasMergePos = !includeMerge || cached?.positions[VIRTUAL_MERGE_NODE_ID] !== undefined;
      if (
        cached &&
        cached.planNodeId === id &&
        hasMergePos &&
        sub.nodes.every((sn) => cached.positions[sn.id] !== undefined)
      ) {
        map.set(id, cached);
      } else {
        const syncSnap = syncSubLayoutsById.get(id);
        if (syncSnap) map.set(id, syncSnap);
      }
    }
    return map;
  }, [expandedSubGraphsById, expandedMergeTailById, syncSubLayoutsById]);

  const buildOuterInputs = useCallback(
    (subSnapMap: ReadonlyMap<string, SubflowLayoutSnapshot>) => {
      const gNodes: GenericGraphNodeInput[] = visibleNodes.map((n) => {
        const isExp = n.kind === 'work' && expandedIdSet.has(n.id);
        const subSnap = isExp ? (subSnapMap.get(n.id) ?? null) : null;
        const sz = estimatePlanBoxSize(n, isExp, subSnap);
        return {
          id: n.id,
          defaultWidth: sz.width,
          defaultHeight: sz.height,
          sourceHandleIds: ['out'],
          targetHandleIds: n.kind === 'root' ? [] : ['in'],
        };
      });
      const gEdges: GenericGraphEdgeInput[] = renderEdges.map((e) => ({
        id: e.id,
        source: e.from,
        sourceHandle: 'out',
        target: e.to,
        targetHandle: 'in',
        ...(e.kind === 'wait_blocks'
          ? { label: '阻塞' }
          : e.kind === 'join'
            ? { label: '汇合' }
            : e.kind === 'land'
              ? { label: '合入' }
              : {}),
      }));
      return { gNodes, gEdges };
    },
    [visibleNodes, renderEdges, expandedIdSet],
  );

  const topologyKey = useMemo(() => {
    const np = visibleNodes
      .map((n) => `${n.id}:${n.kind}:${expandedIdSet.has(n.id) ? 'exp' : 'col'}`)
      .join(',');
    const ep = renderEdges.map((e) => `${e.id}:${e.from}->${e.to}`).join(',');
    const subNp = expandedWorkNodes
      .map((n) => {
        const sub = expandedSubGraphsById.get(n.id);
        const mergeFlag = expandedMergeTailById.get(n.id) ? '+merge' : '';
        return sub
          ? `${n.id}=[${sub.nodes.map((sn) => `${sn.id}:${sn.kind}`).join(',')}${mergeFlag}]`
          : `${n.id}=[]`;
      })
      .join(';');
    const subEp = expandedWorkNodes
      .map((n) => {
        const sub = expandedSubGraphsById.get(n.id);
        return sub
          ? `${n.id}=[${sub.edges.map((se) => `${se.from}->${se.to}:${Boolean(se.back)}`).join(',')}]`
          : `${n.id}=[]`;
      })
      .join(';');
    return `${np}|${ep}|${subNp}|${subEp}`;
  }, [
    visibleNodes,
    renderEdges,
    expandedIdSet,
    expandedWorkNodes,
    expandedSubGraphsById,
    expandedMergeTailById,
  ]);

  const rfNodesRef = useRef(rfNodes);
  rfNodesRef.current = rfNodes;

  const getWorkRectsById = useCallback(
    (sc: PlanCanvasSidecarState): Record<string, CanvasRect> => {
      const measuredById = new Map(rfNodesRef.current.map((n) => [n.id, n]));
      const out: Record<string, CanvasRect> = {};
      for (const n of visibleNodes) {
        const pos = (manualDrag ? manualPositions[n.id] : undefined) ?? positionsRef.current[n.id];
        if (!pos) continue;
        const m = measuredById.get(n.id);
        const ov = sc.workOverrides[n.id];
        out[n.id] = {
          x: pos.x,
          y: pos.y,
          width: ov?.width ?? m?.measured?.width ?? (n.kind === 'root' ? 220 : 328),
          height: ov?.collapsed ? 46 : (ov?.height ?? m?.measured?.height ?? 148),
        };
      }
      return out;
    },
    [visibleNodes, manualDrag, manualPositions],
  );

  const applyNonOverlapAndSync = useCallback(
    (
      nextSidecar: PlanCanvasSidecarState,
      basePositions: Readonly<Record<string, { readonly x: number; readonly y: number }>>,
      opts?: {
        readonly anchorAreaId?: string;
        readonly areaOverlapMode?: 'push-anchor' | 'push-others';
        readonly anchorNodeId?: string;
      },
    ): {
      readonly sidecar: PlanCanvasSidecarState;
      readonly positions: Record<string, { x: number; y: number }>;
      readonly positionsChanged: boolean;
    } => {
      const measuredById = new Map(rfNodesRef.current.map((n) => [n.id, n]));
      const boxes: CanvasNodeBox[] = [];
      for (const n of visibleNodes) {
        const pos = basePositions[n.id];
        if (!pos) continue;
        const m = measuredById.get(n.id);
        const ov = nextSidecar.workOverrides[n.id];
        boxes.push({
          id: n.id,
          kind: 'work',
          areaId: ov?.areaId ?? null,
          rect: {
            x: pos.x,
            y: pos.y,
            width: ov?.width ?? m?.measured?.width ?? (n.kind === 'root' ? 220 : 328),
            height: ov?.collapsed ? 46 : (ov?.height ?? m?.measured?.height ?? 148),
          },
        });
      }
      for (const s of nextSidecar.stickies) {
        const m = measuredById.get(s.id);
        boxes.push({
          id: s.id,
          kind: 'sticky',
          areaId: s.areaId,
          rect: {
            x: s.x,
            y: s.y,
            width: m?.measured?.width ?? s.width,
            height: m?.measured?.height ?? s.height,
          },
        });
      }

      const delta = resolveCanvasNonOverlap({ areas: nextSidecar.areas, nodes: boxes }, opts);
      let resolvedSidecar = translateSidecarItemsForAreaShifts(
        { ...nextSidecar, areas: delta.areas },
        delta.areaShifts,
      );

      const boxById = new Map(delta.nodes.map((b) => [b.id, b]));
      resolvedSidecar = {
        ...resolvedSidecar,
        stickies: resolvedSidecar.stickies.map((s) => {
          const b = boxById.get(s.id);
          return b ? { ...s, x: b.rect.x, y: b.rect.y } : s;
        }),
      };

      const nextPositions: Record<string, { x: number; y: number }> = { ...basePositions };
      let positionsChanged = false;
      for (const n of visibleNodes) {
        const b = boxById.get(n.id);
        const prev = basePositions[n.id];
        if (b && prev && (b.rect.x !== prev.x || b.rect.y !== prev.y)) {
          nextPositions[n.id] = { x: b.rect.x, y: b.rect.y };
          positionsChanged = true;
        }
      }

      return { sidecar: resolvedSidecar, positions: nextPositions, positionsChanged };
    },
    [visibleNodes],
  );

  const handleToggleCardCollapsed = useCallback(
    (nodeId: string) => {
      const prevSc = sidecarRef.current;
      const nextCollapsed = !prevSc.workOverrides[nodeId]?.collapsed;
      const toggled: PlanCanvasSidecarState = {
        ...prevSc,
        workOverrides: {
          ...prevSc.workOverrides,
          [nodeId]: {
            ...prevSc.workOverrides[nodeId],
            collapsed: nextCollapsed,
          },
        },
      };
      if (!nextCollapsed) {
        const curPos = { ...positionsRef.current, ...(manualDrag ? manualPositions : {}) };
        const res = applyNonOverlapAndSync(toggled, curPos, { anchorNodeId: nodeId });
        updateSidecar(() => res.sidecar, false);
        if (res.positionsChanged) {
          positionsRef.current = res.positions;
          if (manualDrag) onManualPositionsChange(res.positions);
        }
      } else {
        updateSidecar(() => toggled, false);
      }
    },
    [applyNonOverlapAndSync, manualDrag, manualPositions, onManualPositionsChange, updateSidecar],
  );

  const handleResizeCard = useCallback(
    (nodeId: string, width: number, height: number) => {
      updateSidecar(
        (prev) => ({
          ...prev,
          workOverrides: {
            ...prev.workOverrides,
            [nodeId]: {
              ...prev.workOverrides[nodeId],
              width: Math.max(260, Math.round(width)),
              height: Math.max(120, Math.round(height)),
            },
          },
        }),
        false,
      );
    },
    [updateSidecar],
  );

  const handleToggleAreaCollapse = useCallback(
    (areaId: string) => {
      const prevSc = sidecarRef.current;
      const toggled = toggleAreaCollapseInSidecar(prevSc, areaId);
      const target = toggled.areas.find((a) => a.id === areaId);
      if (target && !target.collapsed) {
        const curPos = { ...positionsRef.current, ...(manualDrag ? manualPositions : {}) };
        const res = applyNonOverlapAndSync(toggled, curPos, {
          anchorAreaId: areaId,
          areaOverlapMode: 'push-others',
        });
        updateSidecar(() => res.sidecar, true);
        if (res.positionsChanged) {
          positionsRef.current = res.positions;
          if (manualDrag) onManualPositionsChange(res.positions);
        }
      } else {
        updateSidecar(() => toggled, true);
      }
    },
    [applyNonOverlapAndSync, manualDrag, manualPositions, onManualPositionsChange, updateSidecar],
  );

  const handleRenameArea = useCallback(
    (areaId: string, title: string) => {
      updateSidecar(
        (prev) => ({
          ...prev,
          areas: prev.areas.map((a) => (a.id === areaId ? { ...a, title } : a)),
        }),
        false,
      );
    },
    [updateSidecar],
  );

  const handleResizeArea = useCallback(
    (areaId: string, width: number, height: number) => {
      const prevSc = sidecarRef.current;
      const resized = resizeAreaInSidecar(prevSc, areaId, width, height);
      const curPos = { ...positionsRef.current, ...(manualDrag ? manualPositions : {}) };
      const res = applyNonOverlapAndSync(resized, curPos, {
        anchorAreaId: areaId,
        areaOverlapMode: 'push-others',
      });
      updateSidecar(() => res.sidecar, false);
      if (res.positionsChanged) {
        positionsRef.current = res.positions;
        if (manualDrag) onManualPositionsChange(res.positions);
      }
    },
    [applyNonOverlapAndSync, manualDrag, manualPositions, onManualPositionsChange, updateSidecar],
  );

  const handleUpdateStickyTitle = useCallback(
    (stickyId: string, tag: string) => {
      updateSidecar(
        (prev) => ({
          ...prev,
          stickies: prev.stickies.map((s) => (s.id === stickyId ? { ...s, tag } : s)),
        }),
        true,
      );
    },
    [updateSidecar],
  );

  const handleUpdateStickyText = useCallback(
    (stickyId: string, text: string) => {
      updateSidecar(
        (prev) => ({
          ...prev,
          stickies: prev.stickies.map((s) => (s.id === stickyId ? { ...s, text } : s)),
        }),
        false,
      );
    },
    [updateSidecar],
  );

  const buildRfElements = useCallback(
    (
      posMap: Readonly<Record<string, { readonly x: number; readonly y: number }>>,
      routeMap: Readonly<Record<string, EdgeRoute | undefined>>,
      subSnapMap: ReadonlyMap<string, SubflowLayoutSnapshot>,
    ) => {
      const outerInputs = buildOuterInputs(subSnapMap);
      const syncFallback = layoutGenericGraphSync(outerInputs.gNodes, outerInputs.gEdges).positions;

      const activeNonRootNodes = nodes.filter(
        (n) => n.kind !== 'root' && !n.draft && n.status !== 'archived' && n.status !== 'superseded',
      );
      const outgoingSources = new Set(edges.filter((e) => !e.draft).map((e) => e.from));
      const leafNodes = activeNonRootNodes.filter((n) => !outgoingSources.has(n.id));
      const terminalJoin =
        leafNodes.find((n) => n.kind === 'join') ?? activeNonRootNodes.find((n) => n.kind === 'join');
      const terminalNodeId = terminalJoin?.id ?? (leafNodes.length === 1 ? leafNodes[0]?.id : undefined);
      const isPlanTerminalDone = Boolean(terminalNodeId && (planStatus === 'done' || allChildWorksCompleted));

      const collapsedAreaIds = new Set(sidecar.areas.filter((a) => a.collapsed).map((a) => a.id));
      const collapsedOwnerByNodeId = buildCollapsedAreaOwnerMap(
        visibleNodes,
        sidecar.areas,
        sidecar.workOverrides,
      );

      // Compute Focus Dimming neighborhood
      const focusConnectedIds = new Set<string>();
      if (hoveredNodeId) {
        focusConnectedIds.add(hoveredNodeId);
        for (const re of renderEdges) {
          const src = collapsedOwnerByNodeId.get(re.from) ?? re.from;
          const tgt = collapsedOwnerByNodeId.get(re.to) ?? re.to;
          if (src === hoveredNodeId) focusConnectedIds.add(tgt);
          if (tgt === hoveredNodeId) focusConnectedIds.add(src);
        }
        const hoveredArea = sidecar.areas.find((a) => a.id === hoveredNodeId);
        if (hoveredArea) {
          for (const [wid, ov] of Object.entries(sidecar.workOverrides)) {
            if (ov.areaId === hoveredArea.id) focusConnectedIds.add(wid);
          }
          for (const s of sidecar.stickies) {
            if (s.areaId === hoveredArea.id) focusConnectedIds.add(s.id);
          }
        }
        const hoveredWorkArea = sidecar.workOverrides[hoveredNodeId]?.areaId;
        if (hoveredWorkArea) focusConnectedIds.add(hoveredWorkArea);
        const hoveredStickyArea = sidecar.stickies.find((s) => s.id === hoveredNodeId)?.areaId;
        if (hoveredStickyArea) focusConnectedIds.add(hoveredStickyArea);
      }

      const areaNodesOut: Array<Node<AnyPlanCanvasNodeData>> = [];
      const stickyNodesOut: Array<Node<AnyPlanCanvasNodeData>> = [];
      const planNodesOut: Array<Node<AnyPlanCanvasNodeData>> = [];
      const subNodesOut: Array<Node<AnyPlanCanvasNodeData>> = [];
      const containerPosById = new Map<string, { readonly x: number; readonly y: number }>();
      const visibleRectsById = new Map<string, CanvasRect>();
      const measuredById = new Map(rfNodesRef.current.map((n) => [n.id, n]));

      for (const area of sidecar.areas) {
        const ownedWorkNodes = visibleNodes.filter(
          (n) => n.kind === 'work' && sidecar.workOverrides[n.id]?.areaId === area.id,
        );
        const completedCount = ownedWorkNodes.filter((n) => n.status === 'completed').length;
        const conflictCount = ownedWorkNodes.filter((n) => {
          const lease = n.kind === 'work' && n.workId ? branchByWorkId?.[n.workId] : undefined;
          const ms = resolveEffectiveMergeStatus(n, lease);
          return ms === 'conflict' || ms === 'resolving';
        }).length;
        const pendingGateCount = ownedWorkNodes.filter(
          (n) => (pendingGatesByPlanNodeId.get(n.id)?.length ?? 0) > 0,
        ).length;
        const stickyCount = sidecar.stickies.filter((s) => s.areaId === area.id).length;
        const strokeCount = sidecar.strokes.filter(
          (st) => st.ownerType === 'area' && st.ownerId === area.id,
        ).length;

        areaNodesOut.push({
          id: area.id,
          type: 'bbArea',
          position: { x: area.x, y: area.y },
          selected: selectedSidecarIds.includes(area.id),
          draggable: effectiveBbTool !== 'pen',
          dragHandle: '.bb-area-drag-handle',
          zIndex: area.collapsed ? 3 : 0,
          data: {
            kindTag: 'bbArea',
            area,
            workCount: ownedWorkNodes.length,
            completedCount,
            conflictCount,
            pendingGateCount,
            stickyCount,
            strokeCount,
            isChecked: selectedSidecarIds.includes(area.id),
            isMultiSelectActive,
            isDimmed: Boolean(hoveredNodeId && !focusConnectedIds.has(area.id)),
            onToggleCollapse: handleToggleAreaCollapse,
            onRenameArea: handleRenameArea,
            onResizeArea: handleResizeArea,
          },
        });
      }

      for (const sticky of sidecar.stickies) {
        if (sticky.areaId && collapsedAreaIds.has(sticky.areaId)) continue;
        stickyNodesOut.push({
          id: sticky.id,
          type: 'bbSticky',
          position: { x: sticky.x, y: sticky.y },
          selected: selectedSidecarIds.includes(sticky.id),
          draggable: effectiveBbTool !== 'pen',
          zIndex: 5,
          data: {
            kindTag: 'bbSticky',
            sticky,
            isChecked: selectedSidecarIds.includes(sticky.id),
            isMultiSelectActive,
            isDimmed: Boolean(hoveredNodeId && !focusConnectedIds.has(sticky.id)),
            onUpdateStickyTitle: handleUpdateStickyTitle,
            onUpdateStickyText: handleUpdateStickyText,
          },
        });
        visibleRectsById.set(sticky.id, {
          x: sticky.x,
          y: sticky.y,
          width: measuredById.get(sticky.id)?.measured?.width ?? sticky.width,
          height: measuredById.get(sticky.id)?.measured?.height ?? sticky.height,
        });
      }

      for (const node of visibleNodes) {
        if (collapsedOwnerByNodeId.has(node.id)) continue;
        const isExpanded = node.kind === 'work' && expandedIdSet.has(node.id);
        const subSnap = isExpanded ? (subSnapMap.get(node.id) ?? null) : null;
        const subGraph = isExpanded ? (expandedSubGraphsById.get(node.id) ?? null) : null;
        const customPos = manualDrag ? manualPositions[node.id] : undefined;
        const pos = customPos ?? posMap[node.id] ?? syncFallback[node.id] ?? { x: 36, y: 36 };
        containerPosById.set(node.id, pos);
        const workOv = sidecar.workOverrides[node.id];
        visibleRectsById.set(node.id, {
          x: pos.x,
          y: pos.y,
          width:
            (isExpanded && subSnap ? subSnap.containerWidth : undefined) ??
            workOv?.width ??
            measuredById.get(node.id)?.measured?.width ??
            280,
          height:
            (isExpanded && subSnap ? subSnap.containerHeight : undefined) ??
            workOv?.height ??
            measuredById.get(node.id)?.measured?.height ??
            140,
        });
        const branchSummary = node.kind === 'work' && node.workId ? branchByWorkId?.[node.workId] : undefined;
        const hasConflictUpstream =
          node.kind === 'join' &&
          node.dependsOn.some((depId) => {
            const dep = nodes.find((n) => n.id === depId);
            if (!dep) return false;
            const depLease = dep.kind === 'work' && dep.workId ? branchByWorkId?.[dep.workId] : undefined;
            const depMerge = resolveEffectiveMergeStatus(dep, depLease);
            return depMerge === 'conflict' || depMerge === 'resolving';
          });

        const workStateForNode =
          node.kind === 'work' && node.workId ? workStatesById[node.workId] : undefined;
        const compactStageFlow = workStateForNode ? buildCompactStageFlow(workStateForNode) : null;

        planNodesOut.push({
          id: node.id,
          type: 'planNode',
          position: { x: pos.x, y: pos.y },
          selected: selectedNodeId === node.id && !selectedSubNode,
          draggable: manualDrag && effectiveBbTool !== 'pen',
          zIndex: isExpanded ? 1 : 4,
          data: {
            kindTag: 'planNode',
            node,
            isExpanded,
            ...(isExpanded && subSnap
              ? { containerWidth: subSnap.containerWidth, containerHeight: subSnap.containerHeight }
              : {}),
            subflowNodeCount: isExpanded && subGraph ? subGraph.nodes.length : 0,
            isBlueprintPreview: isExpanded && Boolean(subGraph?.isBlueprintPreview),
            isChecked: multiSelectedIds.includes(node.id),
            isMultiSelectActive,
            compactStageFlow,
            ...(workOv?.width ? { customWidth: workOv.width } : {}),
            ...(workOv?.height ? { customHeight: workOv.height } : {}),
            isCardCollapsed: Boolean(workOv?.collapsed),
            onToggleCardCollapsed: handleToggleCardCollapsed,
            onResizeCard: handleResizeCard,
            hasMountedLease: Boolean(
              branchSummary || (node.kind === 'work' && node.workId && mountedWorkIds?.has(node.workId)),
            ),
            ...(branchSummary ? { branchSummary } : {}),
            rootSettlingHint: node.kind === 'root' && allChildWorksCompleted,
            isTerminalFlagged: Boolean(isPlanTerminalDone && node.id === terminalNodeId),
            hasConflictUpstream,
            isChatAnchored: anchoredChatNodeId === node.id,
            isDimmed: Boolean(hoveredNodeId && !focusConnectedIds.has(node.id)),
            pendingGates: pendingGatesByPlanNodeId.get(node.id) ?? [],
            ...(canConfirmDraftNode ? { onConfirmDraftNode: stableConfirmDraftNode } : {}),
            ...(canOpenNodeChat ? { onOpenNodeChat: stableOpenNodeChat } : {}),
            ...(canOpenSubGateModal ? { onOpenSubGateModal: stableOpenSubGateModal } : {}),
            onToggleExpandWork: stableToggleExpandWork,
            ...(canOpenLandGate ? { onOpenLandGate: stableOpenLandGate } : {}),
            ...(canQuickResolveWorkConflict
              ? { onQuickResolveWorkConflict: stableQuickResolveWorkConflict }
              : {}),
            ...(canOpenCustomResolveConflict
              ? { onOpenCustomResolveConflict: stableOpenCustomResolveConflict }
              : {}),
            ...(canContinueWorkMerge ? { onContinueWorkMerge: stableContinueWorkMerge } : {}),
            ...(canAbortWorkMerge ? { onAbortWorkMerge: stableAbortWorkMerge } : {}),
            ...(canOpenWorkResolveProgress
              ? { onOpenWorkResolveProgress: stableOpenWorkResolveProgress }
              : {}),
            ...(canOpenWorkBranchDiff ? { onOpenWorkBranchDiff: stableOpenWorkBranchDiff } : {}),
          },
        });
      }

      const nextEdges: Array<Edge<PlanRfEdgeData>> = [];
      const remappedEdges = remapEdgesForCollapsedAreas(renderEdges, collapsedOwnerByNodeId);
      for (const { edge: re, mappedSource, mappedTarget, isRerouted } of remappedEdges) {
        const isWaitEdge = re.kind === 'wait' || re.kind === 'wait_blocks';
        const isSelected =
          selectedNodeId !== null && (mappedSource === selectedNodeId || mappedTarget === selectedNodeId);
        const targetNode = visibleNodes.find((n) => n.id === re.to);
        const targetLease =
          targetNode?.kind === 'work' && targetNode.workId ? branchByWorkId?.[targetNode.workId] : undefined;
        const targetEffectiveMergeStatus = targetNode
          ? resolveEffectiveMergeStatus(targetNode, targetLease)
          : undefined;
        const flowState = computePlanEdgeFlowState({
          targetStatus: targetNode?.status,
          targetEffectiveMergeStatus,
          dashed: re.dashed,
        });
        const isFlowing = flowState.isFlowing;
        const isDimmed = Boolean(
          hoveredNodeId && mappedSource !== hoveredNodeId && mappedTarget !== hoveredNodeId,
        );
        const stroke = isSelected
          ? 'var(--accent-blue, var(--accent))'
          : flowState.isConflict
            ? 'var(--edge-conflict, var(--danger))'
            : isWaitEdge
              ? 'var(--wait)'
              : re.kind === 'land'
                ? 'var(--gate)'
                : isFlowing
                  ? 'var(--edge-active, var(--accent))'
                  : re.dashed
                    ? 'var(--edge-draft, var(--border-dashed))'
                    : 'var(--edge-default)';
        const route = isRerouted ? undefined : routeMap[re.id];
        const obstacles: CanvasRect[] = [];
        for (const [rid, rect] of visibleRectsById) {
          if (rid !== mappedSource && rid !== mappedTarget) obstacles.push(rect);
        }
        nextEdges.push({
          id: isRerouted ? `${re.id}::${mappedSource}->${mappedTarget}` : re.id,
          source: mappedSource,
          sourceHandle: 'out',
          target: mappedTarget,
          targetHandle: 'in',
          type: 'orthogonal',
          zIndex: 0,
          animated: flowState.animated,
          markerEnd: {
            type: MarkerType.ArrowClosed,
            width: 14,
            height: 14,
            color: stroke,
          },
          style: {
            stroke,
            strokeWidth: isSelected ? 2.6 : 2,
            ...(re.dashed ? { strokeDasharray: '6 6' } : {}),
          },
          data: {
            ...(route ? { route } : {}),
            renderEdge: re,
            obstacles,
            isDimmed,
            isFlowing,
          },
        });
      }

      for (const expandedNode of expandedWorkNodes) {
        const subGraph = expandedSubGraphsById.get(expandedNode.id);
        const subSnap = subSnapMap.get(expandedNode.id);
        if (!subGraph || !subSnap || subGraph.nodes.length === 0) continue;

        const ws = subGraph.workState;
        const includeMergeNode = Boolean(expandedMergeTailById.get(expandedNode.id));
        const branchSummary =
          expandedNode.kind === 'work' && expandedNode.workId
            ? branchByWorkId?.[expandedNode.workId]
            : undefined;
        const containerPos = containerPosById.get(expandedNode.id) ?? { x: 36, y: 36 };
        const offsetX = containerPos.x + SUBFLOW_PAD_X;
        const offsetY = containerPos.y + SUBFLOW_HEADER_H + SUBFLOW_PAD_TOP;

        for (const innerNode of subGraph.nodes) {
          const innerPos = subSnap.positions[innerNode.id] ?? { x: 0, y: 0 };
          const rt = ws?.nodes[innerNode.id as never];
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

          const rejectTargets =
            innerNode.kind === 'gate'
              ? subGraph.edges
                  .filter((e) => e.from === innerNode.id && e.back?.kind === 'reject')
                  .map((e) => subGraph.nodes.find((n) => n.id === e.to))
                  .filter((n): n is SubflowNodeLike => Boolean(n))
              : [];

          const isSubSelected =
            selectedSubNode?.planNodeId === expandedNode.id && selectedSubNode.nodeId === innerNode.id;

          subNodesOut.push({
            id: subNodeRfId(expandedNode.id, innerNode.id),
            type: 'subflowNode',
            parentId: expandedNode.id,
            extent: 'parent',
            draggable: false,
            zIndex: 10,
            selected: isSubSelected,
            position: {
              x: SUBFLOW_PAD_X + innerPos.x,
              y: SUBFLOW_HEADER_H + SUBFLOW_PAD_TOP + innerPos.y,
            },
            data: {
              kindTag: 'subflowNode',
              planNodeId: expandedNode.id,
              workState: ws,
              innerNode,
              ...(status !== undefined ? { status } : {}),
              ...(rt && rt.attempt > 0 ? { attempt: rt.attempt } : {}),
              ...(includeMergeNode && innerNode.kind === 'end' ? { hasMergeTail: true } : {}),
              agentLabel,
              rejectTargets,
              onApproveSubGate: stableApproveSubGate,
              onRejectSubGate: stableRejectSubGate,
              ...(canOpenSubGateModal ? { onOpenSubGateModal: stableOpenSubGateModal } : {}),
            },
          });
        }

        if (includeMergeNode) {
          const mergePos = subSnap.positions[VIRTUAL_MERGE_NODE_ID] ?? { x: 0, y: 0 };
          const mergeStatus = resolveEffectiveMergeStatus(expandedNode, branchSummary);
          const conflictFiles =
            branchSummary?.conflictFiles && branchSummary.conflictFiles.length > 0
              ? branchSummary.conflictFiles
              : (expandedNode.mergeConflictFiles ?? []);
          const resolveRunId = branchSummary?.conflictResolveRunId ?? expandedNode.mergeResolveRunId;
          const errorSummary = branchSummary?.conflictResolveError ?? expandedNode.mergeErrorSummary;
          subNodesOut.push({
            id: subNodeRfId(expandedNode.id, VIRTUAL_MERGE_NODE_ID),
            type: 'subflowMergeNode',
            parentId: expandedNode.id,
            extent: 'parent',
            draggable: false,
            zIndex: 10,
            selected: false,
            position: {
              x: SUBFLOW_PAD_X + mergePos.x,
              y: SUBFLOW_HEADER_H + SUBFLOW_PAD_TOP + mergePos.y,
            },
            data: {
              kindTag: 'subflowMergeNode',
              planNodeId: expandedNode.id,
              node: expandedNode,
              mergeStatus,
              ...(branchSummary ? { branchSummary } : {}),
              conflictFiles,
              ...(resolveRunId ? { resolveRunId } : {}),
              ...(errorSummary ? { errorSummary } : {}),
              ...(canQuickResolveWorkConflict
                ? { onQuickResolveWorkConflict: stableQuickResolveWorkConflict }
                : {}),
              ...(canOpenCustomResolveConflict
                ? { onOpenCustomResolveConflict: stableOpenCustomResolveConflict }
                : {}),
              ...(canContinueWorkMerge ? { onContinueWorkMerge: stableContinueWorkMerge } : {}),
              ...(canAbortWorkMerge ? { onAbortWorkMerge: stableAbortWorkMerge } : {}),
              ...(canOpenWorkResolveProgress
                ? { onOpenWorkResolveProgress: stableOpenWorkResolveProgress }
                : {}),
              ...(canOpenWorkBranchDiff ? { onOpenWorkBranchDiff: stableOpenWorkBranchDiff } : {}),
            },
          });
        }

        const { gEdges } = buildSubflowInputs(subGraph, includeMergeNode);
        for (const ge of gEdges) {
          const isMergeEdge = ge.target === VIRTUAL_MERGE_NODE_ID;
          const mergeStatus = isMergeEdge
            ? resolveEffectiveMergeStatus(expandedNode, branchSummary)
            : undefined;
          const srcRt = ws?.nodes[ge.source as never];
          const isWalked = Boolean(srcRt && (srcRt.status === 'completed' || srcRt.status === 'running'));
          const stroke = isMergeEdge
            ? mergeStatus === 'conflict'
              ? 'var(--danger)'
              : mergeStatus === 'resolving' || mergeStatus === 'merging'
                ? 'var(--wait)'
                : mergeStatus === 'merged' || mergeStatus === 'resolved'
                  ? 'var(--ok)'
                  : 'var(--border-dashed)'
            : ge.loopback
              ? 'var(--danger)'
              : isWalked
                ? 'var(--ok)'
                : 'var(--edge-default)';
          const translatedRoute = translateEdgeRoute(subSnap.routes[ge.id], offsetX, offsetY);
          nextEdges.push({
            id: subEdgeRfId(expandedNode.id, ge.id),
            source: subNodeRfId(expandedNode.id, ge.source),
            sourceHandle: ge.sourceHandle ?? 'out',
            target: subNodeRfId(expandedNode.id, ge.target),
            targetHandle: ge.targetHandle ?? 'in',
            type: 'orthogonal',
            zIndex: 5,
            animated: isMergeEdge
              ? mergeStatus === 'resolving' || mergeStatus === 'merging'
              : Boolean(srcRt?.status === 'running' && !ge.loopback),
            markerEnd: {
              type: MarkerType.ArrowClosed,
              width: 13,
              height: 13,
              color: stroke,
            },
            style: {
              stroke,
              strokeWidth: isWalked || isMergeEdge ? 2 : 1.5,
              ...(ge.loopback || isMergeEdge ? { strokeDasharray: '5 4' } : {}),
            },
            data: {
              ...(translatedRoute ? { route: translatedRoute } : {}),
              isBack: Boolean(ge.loopback),
              ...(ge.label ? { label: ge.label } : {}),
            },
          });
        }
      }

      return { nextNodes: [...areaNodesOut, ...planNodesOut, ...stickyNodesOut, ...subNodesOut], nextEdges };
    },
    [
      buildOuterInputs,
      nodes,
      edges,
      visibleNodes,
      expandedIdSet,
      expandedWorkNodes,
      expandedSubGraphsById,
      expandedMergeTailById,
      manualDrag,
      manualPositions,
      selectedNodeId,
      selectedSubNode,
      multiSelectedIds,
      selectedSidecarIds,
      isMultiSelectActive,
      hoveredNodeId,
      workStatesById,
      sidecar,
      effectiveBbTool,
      handleToggleCardCollapsed,
      handleResizeCard,
      handleToggleAreaCollapse,
      handleRenameArea,
      handleResizeArea,
      handleUpdateStickyTitle,
      handleUpdateStickyText,
      mountedWorkIds,
      branchByWorkId,
      allChildWorksCompleted,
      planStatus,
      anchoredChatNodeId,
      pendingGatesByPlanNodeId,
      canConfirmDraftNode,
      stableConfirmDraftNode,
      canOpenNodeChat,
      stableOpenNodeChat,
      canOpenSubGateModal,
      stableOpenSubGateModal,
      stableToggleExpandWork,
      canOpenLandGate,
      stableOpenLandGate,
      canQuickResolveWorkConflict,
      stableQuickResolveWorkConflict,
      canOpenCustomResolveConflict,
      stableOpenCustomResolveConflict,
      canContinueWorkMerge,
      stableContinueWorkMerge,
      canAbortWorkMerge,
      stableAbortWorkMerge,
      canOpenWorkResolveProgress,
      stableOpenWorkResolveProgress,
      canOpenWorkBranchDiff,
      stableOpenWorkBranchDiff,
      renderEdges,
      agentById,
      stableApproveSubGate,
      stableRejectSubGate,
    ],
  );

  const runElkLayout = useCallback(
    async (fitAfter = true) => {
      const seq = ++layoutSeqRef.current;
      setLayouting(true);
      try {
        const nextSubSnaps = new Map<string, SubflowLayoutSnapshot>();
        const entries = [...expandedSubGraphsById.entries()];
        const computedSnaps = await Promise.all(
          entries.map(async ([nodeId, subGraph]): Promise<readonly [string, SubflowLayoutSnapshot]> => {
            const includeMerge = Boolean(expandedMergeTailById.get(nodeId));
            if (subGraph.nodes.length > 0) {
              const { gNodes, gEdges } = buildSubflowInputs(subGraph, includeMerge);
              const subLaid = await layoutGenericGraphWithElk(gNodes, gEdges, getPlanElk(), {
                origin: 0,
                layoutOptions: SUBFLOW_ELK_OPTIONS,
                measureLabel: estimateLabelSize,
              });
              const bw = subLaid.bounds?.width ?? 320;
              const bh = subLaid.bounds?.height ?? 120;
              return [
                nodeId,
                {
                  planNodeId: nodeId,
                  containerWidth: Math.max(380, Math.ceil(bw + SUBFLOW_PAD_X * 2)),
                  containerHeight: Math.max(
                    210,
                    Math.ceil(SUBFLOW_HEADER_H + SUBFLOW_PAD_TOP + bh + SUBFLOW_PAD_BOTTOM),
                  ),
                  positions: subLaid.positions,
                  routes: subLaid.routes,
                },
              ];
            }
            return [nodeId, computeSyncSubflowLayout(nodeId, subGraph)];
          }),
        );
        if (seq !== layoutSeqRef.current) return;
        for (const [nodeId, snap] of computedSnaps) {
          nextSubSnaps.set(nodeId, snap);
        }
        subLayoutsRef.current = nextSubSnaps;

        const outerInputs = buildOuterInputs(nextSubSnaps);
        const measured = collectPlanMeasured(rfRef.current, outerInputs.gNodes, expandedIdSet);
        const laid = await layoutGenericGraphWithElk(outerInputs.gNodes, outerInputs.gEdges, getPlanElk(), {
          measured,
          measureLabel: estimateLabelSize,
        });
        if (seq !== layoutSeqRef.current) return;
        positionsRef.current = laid.positions;
        routesRef.current = laid.routes;
        const { nextNodes, nextEdges } = buildRfElements(laid.positions, laid.routes, nextSubSnaps);
        setRfNodes((prev) => mergePlanNodesPreservingMeasured(prev, nextNodes));
        setRfEdges(nextEdges);
        if (fitAfter && !pendingFocusRef.current) {
          const doFit = () => {
            try {
              rfRef.current?.fitView({ padding: 0.14, maxZoom: 1.05, duration: 150 });
            } catch {
              // ignore
            }
          };
          window.requestAnimationFrame(doFit);
          window.setTimeout(doFit, 100);
        }
      } finally {
        if (seq === layoutSeqRef.current) setLayouting(false);
      }
    },
    [
      expandedIdSet,
      expandedSubGraphsById,
      expandedMergeTailById,
      buildOuterInputs,
      buildRfElements,
      setRfNodes,
    ],
  );

  const runElkLayoutRef = useRef(runElkLayout);
  runElkLayoutRef.current = runElkLayout;

  const handlePackSelectionIntoArea = useCallback(
    (extraNodeId?: string) => {
      const sc = sidecarRef.current;
      const workIds = new Set<string>(multiSelectedIds);
      const stickyIds = new Set<string>();
      for (const sid of selectedSidecarIds) {
        if (sc.stickies.some((s) => s.id === sid)) stickyIds.add(sid);
      }
      if (extraNodeId) {
        if (sc.stickies.some((s) => s.id === extraNodeId)) stickyIds.add(extraNodeId);
        else workIds.add(extraNodeId);
      }
      if (workIds.size === 0 && stickyIds.size === 0) return;

      const areaId = `area-${Date.now()}`;
      const workRectsById = getWorkRectsById(sc);
      const packed = packSelectionIntoAreaInSidecar(sc, {
        areaId,
        selectedWorkIds: [...workIds],
        selectedStickyIds: [...stickyIds],
        workRectsById,
      });
      const curPos = { ...positionsRef.current, ...(manualDrag ? manualPositions : {}) };
      const res = applyNonOverlapAndSync(packed, curPos, {
        anchorAreaId: areaId,
        areaOverlapMode: 'push-others',
      });
      updateSidecar(() => res.sidecar, true);
      if (res.positionsChanged) {
        positionsRef.current = res.positions;
        if (manualDrag) onManualPositionsChange(res.positions);
      }
      onClearMultiSelection?.();
      setSelectedSidecarIds([]);
    },
    [
      multiSelectedIds,
      selectedSidecarIds,
      getWorkRectsById,
      manualDrag,
      manualPositions,
      applyNonOverlapAndSync,
      updateSidecar,
      onManualPositionsChange,
      onClearMultiSelection,
    ],
  );

  const handleAssignSelectionToArea = useCallback(
    (areaId: string, extraNodeId?: string) => {
      const sc = sidecarRef.current;
      const workIds = new Set<string>(multiSelectedIds);
      const stickyIds = new Set<string>();
      for (const sid of selectedSidecarIds) {
        if (sc.stickies.some((s) => s.id === sid)) stickyIds.add(sid);
      }
      if (extraNodeId) {
        if (sc.stickies.some((s) => s.id === extraNodeId)) stickyIds.add(extraNodeId);
        else workIds.add(extraNodeId);
      }
      if (workIds.size === 0 && stickyIds.size === 0) return;

      const workRectsById = getWorkRectsById(sc);
      const assigned = assignSelectionToAreaInSidecar(sc, {
        areaId,
        selectedWorkIds: [...workIds],
        selectedStickyIds: [...stickyIds],
        workRectsById,
      });
      const curPos = { ...positionsRef.current, ...(manualDrag ? manualPositions : {}) };
      const res = applyNonOverlapAndSync(assigned, curPos, {
        anchorAreaId: areaId,
        areaOverlapMode: 'push-others',
      });
      updateSidecar(() => res.sidecar, true);
      if (res.positionsChanged) {
        positionsRef.current = res.positions;
        if (manualDrag) onManualPositionsChange(res.positions);
      }
      setAssignMenuOpen(false);
      onClearMultiSelection?.();
      setSelectedSidecarIds([]);
    },
    [
      multiSelectedIds,
      selectedSidecarIds,
      getWorkRectsById,
      manualDrag,
      manualPositions,
      applyNonOverlapAndSync,
      updateSidecar,
      onManualPositionsChange,
      onClearMultiSelection,
    ],
  );

  const handleDeleteSelectedSidecar = useCallback(
    (idsOverride?: readonly string[]) => {
      const targets = idsOverride ?? selectedSidecarIds;
      if (targets.length === 0) return;
      updateSidecar((prev) => deleteSidecarItems(prev, targets), true);
      setSelectedSidecarIds((prev) => prev.filter((id) => !targets.includes(id)));
    },
    [selectedSidecarIds, updateSidecar],
  );

  useEffect(() => {
    if (!canvasActionsRef) return;
    canvasActionsRef.current = {
      layout: () => {
        if (manualDrag) onResetManualLayout();
        void runElkLayoutRef.current(true);
      },
      fitView: () => {
        rfRef.current?.fitView({ padding: 0.14, maxZoom: 1.05, duration: 160 });
      },
      addStickyAtClient: (clientX?: number, clientY?: number) => {
        const cx = clientX ?? window.innerWidth * 0.42;
        const cy = clientY ?? window.innerHeight * 0.42;
        const pt = rfRef.current?.screenToFlowPosition({ x: cx, y: cy }) ?? { x: 120, y: 120 };
        const stickyId = `sticky-${Date.now()}`;
        const curPos = { ...positionsRef.current, ...(manualDrag ? manualPositions : {}) };
        const added = addStickyInSidecar(sidecarRef.current, { id: stickyId, x: pt.x, y: pt.y });
        const res = applyNonOverlapAndSync(added, curPos, { anchorNodeId: stickyId });
        updateSidecar(() => res.sidecar, true);
      },
      addAreaAtClient: (clientX?: number, clientY?: number) => {
        const cx = clientX ?? window.innerWidth * 0.42;
        const cy = clientY ?? window.innerHeight * 0.42;
        const pt = rfRef.current?.screenToFlowPosition({ x: cx, y: cy }) ?? { x: 100, y: 100 };
        const areaId = `area-${Date.now()}`;
        const curPos = { ...positionsRef.current, ...(manualDrag ? manualPositions : {}) };
        const added = addAreaInSidecar(sidecarRef.current, { id: areaId, x: pt.x, y: pt.y });
        const res = applyNonOverlapAndSync(added, curPos, {
          anchorAreaId: areaId,
          areaOverlapMode: 'push-anchor',
        });
        updateSidecar(() => res.sidecar, true);
        if (res.positionsChanged) {
          positionsRef.current = res.positions;
          if (manualDrag) onManualPositionsChange(res.positions);
        }
      },
      undoBlackboard: handleUndoBlackboard,
      packSelectionIntoArea: () => handlePackSelectionIntoArea(),
      assignSelectionToArea: (areaId: string, extraNodeId?: string) =>
        handleAssignSelectionToArea(areaId, extraNodeId),
      deleteSidecarByIds: (ids: readonly string[]) => handleDeleteSelectedSidecar(ids),
      toggleAreaCollapse: (areaId: string) => handleToggleAreaCollapse(areaId),
      sendSidecarToAssistant: (ids: readonly string[]) => {
        if (!onSendSelectionToAssistant) return;
        const sc = sidecarRef.current;
        const idSet = new Set(ids);
        const brief = buildAssistantBriefFromSelection({
          selectedAreas: sc.areas.filter((a) => idSet.has(a.id)),
          selectedStickies: sc.stickies.filter((s) => idSet.has(s.id)),
          selectedNodes: nodes.filter((n) => idSet.has(n.id)),
        });
        onSendSelectionToAssistant(brief);
      },
      getSidecarAreas: () => sidecarRef.current.areas,
    };
    return () => {
      canvasActionsRef.current = null;
    };
  }, [
    canvasActionsRef,
    manualDrag,
    manualPositions,
    onResetManualLayout,
    onManualPositionsChange,
    updateSidecar,
    applyNonOverlapAndSync,
    handleUndoBlackboard,
    handlePackSelectionIntoArea,
    handleAssignSelectionToArea,
    handleDeleteSelectedSidecar,
    handleToggleAreaCollapse,
    onSendSelectionToAssistant,
    nodes,
  ]);

  useEffect(() => {
    const { nextNodes, nextEdges } = buildRfElements(
      positionsRef.current,
      routesRef.current,
      activeSubLayoutsById,
    );
    setRfNodes((prev) => mergePlanNodesPreservingMeasured(prev, nextNodes));
    setRfEdges(nextEdges);
  }, [activeSubLayoutsById, buildRfElements, setRfNodes]);

  useEffect(() => {
    if (topologyKey === lastTopoKeyRef.current) return undefined;
    const timer = window.setTimeout(() => {
      lastTopoKeyRef.current = topologyKey;
      void runElkLayoutRef.current(true);
    }, 35);
    return () => window.clearTimeout(timer);
  }, [topologyKey]);

  useEffect(() => {
    if (!focusTarget || focusTarget.seq <= lastFocusedSeqRef.current) return undefined;
    if (layouting || topologyKey !== lastTopoKeyRef.current) return undefined;
    const targetNode = rfNodes.find((n) => n.id === focusTarget.rfNodeId);
    if (!targetNode) return undefined;

    lastFocusedSeqRef.current = focusTarget.seq;
    pendingFocusRef.current = null;
    const raf = window.requestAnimationFrame(() => {
      try {
        rfRef.current?.fitView({
          nodes: [{ id: focusTarget.rfNodeId }],
          duration: 300,
          padding: 0.35,
          maxZoom: 1.15,
        });
      } catch {
        // ignore
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [focusTarget, rfNodes, layouting, topologyKey]);

  const handleNodesChange: OnNodesChange<Node<AnyPlanCanvasNodeData>> = useCallback(
    (changes) => {
      const sc = sidecarRef.current;
      const areaDeltas = new Map<string, { readonly dx: number; readonly dy: number }>();

      for (const ch of changes) {
        if (ch.type === 'position' && ch.position && !ch.id.includes('::sub::')) {
          const area = sc.areas.find((a) => a.id === ch.id);
          if (area && ch.dragging) {
            const curNode = rfNodesRef.current.find((n) => n.id === ch.id);
            const prevX = curNode?.position.x ?? area.x;
            const prevY = curNode?.position.y ?? area.y;
            const dx = ch.position.x - prevX;
            const dy = ch.position.y - prevY;
            if (dx !== 0 || dy !== 0) {
              areaDeltas.set(ch.id, { dx, dy });
            }
          } else {
            positionsRef.current = { ...positionsRef.current, [ch.id]: ch.position };
            const cleaned: Record<string, EdgeRoute | undefined> = { ...routesRef.current };
            for (const key of Object.keys(cleaned)) {
              if (key.includes(ch.id)) delete cleaned[key];
            }
            routesRef.current = cleaned;
          }
        }
      }

      onRfNodesChange(changes);

      if (areaDeltas.size > 0) {
        setRfNodes((prev) =>
          prev.map((n) => {
            if (n.data.kindTag === 'bbSticky' && n.data.sticky.areaId) {
              const d = areaDeltas.get(n.data.sticky.areaId);
              if (d) {
                return { ...n, position: { x: n.position.x + d.dx, y: n.position.y + d.dy } };
              }
            } else if (n.data.kindTag === 'planNode') {
              const areaId = sc.workOverrides[n.id]?.areaId;
              if (areaId) {
                const d = areaDeltas.get(areaId);
                if (d) {
                  const nextPos = { x: n.position.x + d.dx, y: n.position.y + d.dy };
                  positionsRef.current = { ...positionsRef.current, [n.id]: nextPos };
                  return { ...n, position: nextPos };
                }
              }
            }
            return n;
          }),
        );
      }
    },
    [onRfNodesChange, setRfNodes],
  );

  const handleNodeDragStop = useCallback(
    (_ev: unknown, draggedNode?: Node<AnyPlanCanvasNodeData>) => {
      if (!draggedNode || draggedNode.id.includes('::sub::')) return;
      const sc = sidecarRef.current;

      if (draggedNode.data.kindTag === 'bbArea') {
        const areaId = draggedNode.id;
        const prevArea = sc.areas.find((a) => a.id === areaId);
        if (!prevArea) return;
        const rawDx = Math.round(draggedNode.position.x) - prevArea.x;
        const rawDy = Math.round(draggedNode.position.y) - prevArea.y;
        const movedSidecar = translateSidecarItemsForAreaShifts(
          {
            ...sc,
            areas: sc.areas.map((a) =>
              a.id === areaId ? { ...a, x: prevArea.x + rawDx, y: prevArea.y + rawDy } : a,
            ),
          },
          { [areaId]: { x: rawDx, y: rawDy } },
        );
        const curPos: Record<string, { x: number; y: number }> = {
          ...positionsRef.current,
          ...(manualDrag ? manualPositions : {}),
        };
        for (const [wid, ov] of Object.entries(sc.workOverrides)) {
          if (ov.areaId === areaId && curPos[wid]) {
            curPos[wid] = { x: curPos[wid].x + rawDx, y: curPos[wid].y + rawDy };
          }
        }
        const res = applyNonOverlapAndSync(movedSidecar, curPos, {
          anchorAreaId: areaId,
          areaOverlapMode: 'push-anchor',
        });
        updateSidecar(() => res.sidecar, true);
        positionsRef.current = res.positions;
        if (manualDrag) onManualPositionsChange(res.positions);
        return;
      }

      if (draggedNode.data.kindTag === 'bbSticky') {
        const stickyId = draggedNode.id;
        const sticky = sc.stickies.find((s) => s.id === stickyId);
        if (!sticky) return;
        const rect: CanvasRect = {
          x: Math.round(draggedNode.position.x),
          y: Math.round(draggedNode.position.y),
          width: draggedNode.measured?.width ?? sticky.width,
          height: draggedNode.measured?.height ?? sticky.height,
        };
        const hitArea = hitTestAreaMembership(rect, sc.areas);
        const nextSidecar: PlanCanvasSidecarState = {
          ...sc,
          stickies: sc.stickies.map((s) =>
            s.id === stickyId ? { ...s, x: rect.x, y: rect.y, areaId: hitArea ? hitArea.id : null } : s,
          ),
        };
        const curPos = { ...positionsRef.current, ...(manualDrag ? manualPositions : {}) };
        const res = applyNonOverlapAndSync(nextSidecar, curPos, { anchorNodeId: stickyId });
        updateSidecar(() => res.sidecar, true);
        if (res.positionsChanged) {
          positionsRef.current = res.positions;
          if (manualDrag) onManualPositionsChange(res.positions);
        }
        return;
      }

      if (!manualDrag) return;
      const nodeId = draggedNode.id;
      const rect: CanvasRect = {
        x: Math.round(draggedNode.position.x),
        y: Math.round(draggedNode.position.y),
        width: draggedNode.measured?.width ?? 280,
        height: draggedNode.measured?.height ?? 140,
      };
      const hitArea =
        draggedNode.data.kindTag === 'planNode' && draggedNode.data.node.kind === 'work'
          ? hitTestAreaMembership(rect, sc.areas)
          : null;
      const nextSidecar: PlanCanvasSidecarState =
        draggedNode.data.kindTag === 'planNode' && draggedNode.data.node.kind === 'work'
          ? {
              ...sc,
              workOverrides: {
                ...sc.workOverrides,
                [nodeId]: {
                  ...sc.workOverrides[nodeId],
                  areaId: hitArea ? hitArea.id : null,
                },
              },
            }
          : sc;

      const curPos = {
        ...positionsRef.current,
        ...manualPositions,
        [nodeId]: { x: rect.x, y: rect.y },
      };
      const res = applyNonOverlapAndSync(nextSidecar, curPos, { anchorNodeId: nodeId });
      updateSidecar(() => res.sidecar, false);
      positionsRef.current = res.positions;
      onManualPositionsChange(res.positions);
    },
    [manualDrag, manualPositions, applyNonOverlapAndSync, updateSidecar, onManualPositionsChange],
  );

  const handleConnect = useCallback(
    (conn: Connection) => {
      if (!conn.source || !conn.target || conn.source === conn.target) return;
      if (conn.source.includes('::sub::') || conn.target.includes('::sub::')) return;
      void onConnectWire(conn.source as PlanNodeId, conn.target as PlanNodeId);
    },
    [onConnectWire],
  );

  const multiSelectedIdsRef = useRef(multiSelectedIds);
  multiSelectedIdsRef.current = multiSelectedIds;
  const selectedSidecarIdsRef = useRef(selectedSidecarIds);
  selectedSidecarIdsRef.current = selectedSidecarIds;
  const onToggleMultiSelectRef = useRef(onToggleMultiSelect);
  onToggleMultiSelectRef.current = onToggleMultiSelect;

  const handleSelectionChange = useCallback(
    ({ nodes: selectedNodes }: { readonly nodes: readonly Node<AnyPlanCanvasNodeData>[] }) => {
      const summary = selectedNodes.map((sn) => ({
        id: sn.id,
        kindTag: sn.data.kindTag,
        ...(sn.data.kindTag === 'planNode' ? { nodeKind: sn.data.node.kind } : {}),
      }));
      const reconciled = reconcileCanvasSelection(
        summary,
        multiSelectedIdsRef.current,
        selectedSidecarIdsRef.current,
      );
      if (!reconciled.changed) return;
      if (reconciled.sidecarChanged) {
        setSelectedSidecarIds(reconciled.nextSidecarIds);
      }
      if (reconciled.planChanged) {
        for (const id of reconciled.addedPlanIds) {
          onToggleMultiSelectRef.current(id, true);
        }
        for (const id of reconciled.removedPlanIds) {
          onToggleMultiSelectRef.current(id, false);
        }
      }
    },
    [],
  );

  return (
    <div className="plan-rf-root" data-testid="canvas-stage">
      <div className="plan-rf-floating-controls">
        <button
          type="button"
          data-testid="plan-auto-layout-btn"
          disabled={layouting}
          onClick={() => {
            if (manualDrag) onResetManualLayout();
            void runElkLayout(true);
          }}
        >
          {layouting ? '整理中…' : '整理布局'}
        </button>
        <button
          type="button"
          data-testid="plan-fit-view-btn"
          onClick={() => rfRef.current?.fitView({ padding: 0.14, maxZoom: 1.05, duration: 160 })}
        >
          适应画布
        </button>
      </div>

      <div className="plan-rf-stage" data-cm-type="plan-pane" data-bb-tool={effectiveBbTool}>
        {totalMultiSelectedCount >= 2 && (
          <div className="plan-multiselect-floating-bar" data-testid="canvas-multiselect-bar">
            <span className="mono">已选 {totalMultiSelectedCount} 项</span>
            <button
              type="button"
              data-testid="multiselect-pack-area-btn"
              onClick={() => handlePackSelectionIntoArea()}
            >
              打成 Area
            </button>
            {sidecar.areas.length > 0 && (
              <div className="plan-multiselect-dropdown-wrap">
                <button
                  type="button"
                  data-testid="multiselect-assign-area-btn"
                  onClick={() => setAssignMenuOpen((v) => !v)}
                >
                  划入 Area ▾
                </button>
                {assignMenuOpen && (
                  <div className="plan-multiselect-dropdown" role="menu">
                    {sidecar.areas.map((a) => (
                      <button
                        key={a.id}
                        type="button"
                        role="menuitem"
                        className="plan-multiselect-dropdown-item"
                        onClick={() => handleAssignSelectionToArea(a.id)}
                      >
                        {a.title}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {multiSelectedIds.length >= 2 && onCreateJoinFromSelection && (
              <button
                type="button"
                className="btn-amber-outline"
                data-testid="join-from-selection-btn"
                onClick={onCreateJoinFromSelection}
              >
                汇合为捆扎点
              </button>
            )}
            {multiSelectedIds.length >= 2 && onCreateJoinAndLandFromSelection && (
              <button
                type="button"
                className="btn-amber-solid"
                data-testid="join-and-land-from-selection-btn"
                onClick={onCreateJoinAndLandFromSelection}
              >
                汇合并合入主线
              </button>
            )}
            {onSendSelectionToAssistant && (
              <button
                type="button"
                className="btn-amber-solid"
                data-testid="send-selection-to-assistant-btn"
                onClick={() => {
                  const selSet = new Set<string>(multiSelectedIds);
                  const selectedNodes = nodes.filter((n) => selSet.has(n.id));
                  const brief = buildAssistantBriefFromSelection({
                    selectedNodes,
                    selectedStickies: sidecar.stickies.filter((s) => selectedSidecarIds.includes(s.id)),
                    selectedAreas: sidecar.areas.filter((a) => selectedSidecarIds.includes(a.id)),
                  });
                  onSendSelectionToAssistant(brief);
                  onClearMultiSelection?.();
                  setSelectedSidecarIds([]);
                }}
              >
                交给助理拆灰卡
              </button>
            )}
            {selectedSidecarIds.length > 0 && (
              <button
                type="button"
                className="danger"
                data-testid="multiselect-delete-btn"
                onClick={() => handleDeleteSelectedSidecar()}
              >
                删除
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                onClearMultiSelection?.();
                setSelectedSidecarIds([]);
              }}
            >
              清空选择
            </button>
          </div>
        )}
        <ReactFlow<Node<AnyPlanCanvasNodeData>, Edge<PlanRfEdgeData>>
          nodes={rfNodes}
          edges={rfEdges}
          nodeTypes={PLAN_NODE_TYPES}
          edgeTypes={PLAN_EDGE_TYPES}
          onInit={(inst) => {
            rfRef.current = inst;
            window.setTimeout(() => void runElkLayoutRef.current(true), 60);
          }}
          onNodesChange={handleNodesChange}
          onConnect={handleConnect}
          onNodeMouseEnter={(_ev, node) => {
            if (!node.id.includes('::sub::')) setHoveredNodeId(node.id);
          }}
          onNodeMouseLeave={() => setHoveredNodeId(null)}
          onSelectionChange={handleSelectionChange}
          onNodeClick={(ev, node) => {
            if (node.data.kindTag === 'subflowNode') {
              const sub = node.data;
              onSelectNode(sub.planNodeId);
              onSelectSubNode?.({
                planNodeId: sub.planNodeId,
                ...(sub.workState ? { workId: sub.workState.id } : {}),
                nodeId: sub.innerNode.id,
              });
            } else if (node.data.kindTag === 'subflowMergeNode') {
              const mergeData = node.data;
              onSelectSubNode?.(null);
              onSelectNode(mergeData.planNodeId);
            } else if (node.data.kindTag === 'bbArea' || node.data.kindTag === 'bbSticky') {
              handleToggleSelectSidecarId(node.id, Boolean(ev.shiftKey || ev.ctrlKey || ev.metaKey));
              onSelectSubNode?.(null);
            } else {
              if ((ev.shiftKey || ev.ctrlKey || ev.metaKey) && node.data.node.kind !== 'root') {
                const cid = node.id as PlanNodeId;
                onToggleMultiSelect(cid, !multiSelectedIds.includes(cid));
              }
              onSelectSubNode?.(null);
              onSelectNode(node.id);
            }
          }}
          onNodeDoubleClick={(ev, node) => {
            if ((ev.target as HTMLElement | null)?.closest('button, input, select, textarea, label')) {
              return;
            }
            if (node.data.kindTag === 'bbArea' || node.data.kindTag === 'bbSticky') {
              return;
            }
            if (node.data.kindTag === 'subflowNode') {
              const sub = node.data;
              if (sub.innerNode.kind === 'task' || sub.innerNode.kind === 'gate') {
                onDoubleClickSubNode?.({
                  planNodeId: sub.planNodeId,
                  ...(sub.workState ? { workId: sub.workState.id } : {}),
                  nodeId: sub.innerNode.id,
                });
              }
            } else if (node.data.kindTag === 'subflowMergeNode') {
              const mergeData = node.data;
              if (mergeData.resolveRunId && onOpenWorkResolveProgress) {
                onOpenWorkResolveProgress(
                  mergeData.planNodeId,
                  mergeData.resolveRunId,
                  mergeData.branchSummary,
                );
              } else if (mergeData.branchSummary && onOpenWorkBranchDiff) {
                onOpenWorkBranchDiff(mergeData.planNodeId, mergeData.branchSummary);
              }
            } else {
              onDoubleClickPlanNode?.(node.id as PlanNodeId);
            }
          }}
          onNodeDragStop={handleNodeDragStop}
          onPaneClick={() => {
            onSelectSubNode?.(null);
            onSelectNode(null);
            setSelectedSidecarIds([]);
            setAssignMenuOpen(false);
          }}
          nodesDraggable={effectiveBbTool !== 'pen'}
          panOnDrag={effectiveBbTool === 'hand' ? true : [1, 2]}
          selectionOnDrag={effectiveBbTool === 'select'}
          nodesConnectable={effectiveBbTool !== 'pen'}
          elementsSelectable={effectiveBbTool !== 'pen'}
          zoomOnDoubleClick={false}
          fitView
          fitViewOptions={{ padding: 0.14, maxZoom: 1.05 }}
          minZoom={0.18}
          maxZoom={1.6}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={24} size={1.25} color="var(--bg-dot)" />
          <PlanZoomBar />
          <PlanBlackboardOverlay
            planNodes={nodes}
            nodePositions={positionsRef.current}
            nodeSizes={Object.fromEntries(
              rfNodes
                .filter((n) => !n.id.includes('::sub::'))
                .map((n) => [n.id, { width: n.measured?.width ?? 320, height: n.measured?.height ?? 140 }]),
            )}
            sidecar={sidecar}
            tool={effectiveBbTool}
            penColor={penColor}
            selectedSidecarIds={selectedSidecarIds}
            onChangeTool={setBbTool}
            onChangePenColor={setPenColor}
            onUpdateSidecar={updateSidecar}
            onUndo={handleUndoBlackboard}
            onDeleteSelection={() => handleDeleteSelectedSidecar()}
            onSpacePanChange={setSpacePanning}
          />
        </ReactFlow>
      </div>
    </div>
  );
}
