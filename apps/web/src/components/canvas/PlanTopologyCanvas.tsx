import type {
  AgentCatalogEntry,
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
import { createEmptyCanvasSidecar, resolveNodesNonOverlap } from '@nan-studio/protocol';
import {
  Background,
  BaseEdge,
  type Connection,
  Controls,
  type Edge,
  EdgeLabelRenderer,
  type EdgeProps,
  getSmoothStepPath,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  type OnNodesChange,
  Position,
  ReactFlow,
  type ReactFlowInstance,
  useNodesState,
} from '@xyflow/react';
import { type MutableRefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { collectPendingGates, type PendingGateEntry } from '../../views/pendingGates.js';
import { buildPlanRenderEdges, type PlanRenderEdge } from '../../views/planLayout.js';
import { parseFlowDocumentSafe } from '../flows/flowGraphLayout.js';
import {
  addAreaInSidecar,
  addStickyInSidecar,
  buildAssistantBriefFromSelection,
  loadCanvasSidecar,
  saveCanvasSidecar,
} from './canvasSidecarStore.js';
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
  roundedOrthogonalPath,
  routeMatches,
  SUBFLOW_ELK_OPTIONS,
  translateEdgeRoute,
} from './elkOrthogonalLayout.js';
import { type BlackboardTool, PlanBlackboardOverlay } from './PlanBlackboardOverlay.js';
import { buildCompactStageFlow, type CompactStageFlowModel } from './stageFlowModel.js';

export interface SelectedSubflowNode {
  readonly planNodeId: PlanNodeId;
  readonly workId?: WorkId;
  readonly nodeId: string;
}

export interface PlanTopologyCanvasProps {
  readonly planId?: string | null;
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
  readonly onSendSelectionToAssistant?: (briefMarkdown: string) => void;
  readonly canvasActionsRef?: MutableRefObject<{
    readonly layout: () => void;
    readonly fitView: () => void;
    readonly addStickyAtClient?: (clientX?: number, clientY?: number) => void;
    readonly addAreaAtClient?: (clientX?: number, clientY?: number) => void;
    readonly undoBlackboard?: () => void;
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
  readonly pendingGates?: readonly PendingGateEntry[];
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

type AnyPlanCanvasNodeData = PlanRfNodeData | SubflowRfNodeData | SubflowMergeRfNodeData;

interface PlanRfEdgeData extends Record<string, unknown> {
  readonly route?: EdgeRoute | undefined;
  readonly renderEdge?: PlanRenderEdge;
  readonly isBack?: boolean;
  readonly label?: string;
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
    hasMountedLease,
    branchSummary,
    rootSettlingHint,
    isTerminalFlagged = false,
    hasConflictUpstream = false,
    isChatAnchored = false,
    pendingGates = [],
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

  const [conflictMenuOpen, setConflictMenuOpen] = useState(false);
  const [mergeActionBusy, setMergeActionBusy] = useState(false);
  const [showStageHistory, setShowStageHistory] = useState(false);

  const effectiveMergeStatus = resolveEffectiveMergeStatus(node, branchSummary);
  const effectiveConflictFiles =
    branchSummary?.conflictFiles && branchSummary.conflictFiles.length > 0
      ? branchSummary.conflictFiles
      : (node.mergeConflictFiles ?? []);
  const effectiveResolveRunId = branchSummary?.conflictResolveRunId ?? node.mergeResolveRunId;
  const effectiveMergeError = branchSummary?.conflictResolveError ?? node.mergeErrorSummary;

  const hasPendingMerge =
    effectiveMergeStatus === 'queued' ||
    effectiveMergeStatus === 'merging' ||
    effectiveMergeStatus === 'conflict' ||
    effectiveMergeStatus === 'resolving' ||
    effectiveMergeStatus === 'resolved';

  const isBranchFlagged =
    !isTerminalFlagged &&
    node.kind !== 'root' &&
    !node.draft &&
    !hasPendingMerge &&
    (node.status === 'completed' || effectiveMergeStatus === 'merged');

  useEffect(() => {
    if (effectiveMergeStatus !== 'conflict' && conflictMenuOpen) {
      setConflictMenuOpen(false);
    }
  }, [effectiveMergeStatus, conflictMenuOpen]);

  const statusText =
    node.kind === 'root' && node.status === 'running' && rootSettlingHint
      ? '子工作已完成'
      : (NODE_STATUS_LABELS[node.status] ?? node.status);

  const canExpandSubflow = node.kind === 'work' && (!node.draft || Boolean(node.flowId));
  const hasFoldedPendingGate = node.kind === 'work' && !isExpanded && pendingGates.length > 0;
  const firstPendingGate = pendingGates[0];
  const hasMergeAttention =
    node.kind === 'work' &&
    (effectiveMergeStatus === 'conflict' ||
      effectiveMergeStatus === 'resolving' ||
      effectiveMergeStatus === 'resolved');

  return (
    <div
      className={`canvas-node-card plan-rf-node ${isExpanded ? 'is-subflow-container' : ''} ${isCardCollapsed && !isExpanded ? 'is-card-collapsed' : ''} ${node.draft ? 'draft' : ''} ${selected ? 'selected' : ''} ${isChecked ? 'is-multi-selected' : ''} ${isTerminalFlagged ? 'is-terminal-flagged' : ''} ${isBranchFlagged ? 'is-branch-flagged' : ''} ${hasFoldedPendingGate ? 'has-pending-gate' : ''}`}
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
      {isTerminalFlagged && (
        <div className="plan-pin-flag-terminal" data-testid="terminal-ceremonial-flag" title="最终节点已完成">
          <span className="plan-pin-impact-ring" aria-hidden="true" />
          <svg
            className="plan-pin-flag-svg"
            width="44"
            height="48"
            viewBox="0 0 44 48"
            fill="none"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id={`pinMetal_${node.id}`} x1="0" y1="0" x2="1" y2="0.4">
                <stop offset="0%" stopColor="#f3f5f8" />
                <stop offset="45%" stopColor="#9ca6b8" />
                <stop offset="100%" stopColor="#48505e" />
              </linearGradient>
              <linearGradient id={`baseRim_${node.id}`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="#4a371b" />
                <stop offset="28%" stopColor="#e9c478" />
                <stop offset="58%" stopColor="#9e7430" />
                <stop offset="100%" stopColor="#3a2a14" />
              </linearGradient>
              <linearGradient id={`baseTop_${node.id}`} x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#3d4352" />
                <stop offset="50%" stopColor="#222630" />
                <stop offset="100%" stopColor="#13161d" />
              </linearGradient>
              <linearGradient id={`pinRed_${node.id}`} x1="0" y1="0" x2="1" y2="0.7">
                <stop offset="0%" stopColor="#ff6257" />
                <stop offset="45%" stopColor="#dc2626" />
                <stop offset="85%" stopColor="#991b1b" />
                <stop offset="100%" stopColor="#c82323" />
              </linearGradient>
              <linearGradient id={`pinGloss_${node.id}`} x1="0.1" y1="0" x2="0.8" y2="1">
                <stop offset="0%" stopColor="#ffffff" stopOpacity="0.42" />
                <stop offset="42%" stopColor="#ffffff" stopOpacity="0" />
                <stop offset="100%" stopColor="#000000" stopOpacity="0.32" />
              </linearGradient>
            </defs>
            <ellipse cx="12" cy="45.2" rx="9.2" ry="3" fill="rgba(0,0,0,0.62)" />
            <path
              d="M3.6 43.2 C3.6 45.2, 20.4 45.2, 20.4 43.2 L19.4 40.6 C19.4 42.2, 4.6 42.2, 4.6 40.6 Z"
              fill={`url(#baseRim_${node.id})`}
            />
            <ellipse
              cx="12"
              cy="40.6"
              rx="7.4"
              ry="2.4"
              fill={`url(#baseTop_${node.id})`}
              stroke="rgba(246,213,142,0.55)"
              strokeWidth="0.7"
            />
            <ellipse cx="12" cy="40.2" rx="4.4" ry="1.45" fill={`url(#baseRim_${node.id})`} />
            <ellipse cx="11.6" cy="40" rx="2.3" ry="0.85" fill="#0b0d12" />
            <g transform="rotate(18 11.6 40)">
              <path d="M10.5 8.5 L12.7 8.5 L12.1 40.2 L11.1 40.2 Z" fill={`url(#pinMetal_${node.id})`} />
              <circle cx="11.6" cy="7" r="3" fill={`url(#pinMetal_${node.id})`} />
              <circle cx="10.6" cy="6" r="1.05" fill="#ffffff" opacity="0.85" />
              <g className="plan-flag-pennant">
                <path
                  d="M12.7 8.8 C18.6 6.2, 25.8 11.2, 35.8 8.4 L32 16.8 L36.2 23.8 C26.2 27, 18.8 21.8, 12.7 24.4 Z"
                  fill={`url(#pinRed_${node.id})`}
                />
                <path
                  d="M12.7 8.8 C18.6 6.2, 25.8 11.2, 35.8 8.4 L32 16.8 L36.2 23.8 C26.2 27, 18.8 21.8, 12.7 24.4 Z"
                  fill={`url(#pinGloss_${node.id})`}
                />
                <path
                  d="M20.6 8.8 C22.8 13.1, 22.2 19.2, 20.8 23.4"
                  stroke="rgba(75,8,8,0.42)"
                  strokeWidth="1.6"
                  fill="none"
                />
                <path
                  d="M12.7 8.8 C18.6 6.2, 25.8 11.2, 35.8 8.4"
                  stroke="rgba(255,215,210,0.55)"
                  strokeWidth="0.8"
                  fill="none"
                />
              </g>
            </g>
          </svg>
        </div>
      )}

      {isBranchFlagged && (
        <div
          className="plan-pin-flag-branch"
          data-testid={`branch-flag-${node.id}`}
          title={node.mergeStatus === 'merged' ? '该分支已完成并合入规划分支' : '该分支已完成'}
        >
          <svg
            className="plan-pin-flag-svg"
            width="30"
            height="32"
            viewBox="0 0 30 32"
            fill="none"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id={`miniMetal_${node.id}`} x1="0" y1="0" x2="1" y2="0.4">
                <stop offset="0%" stopColor="#f1f4f8" />
                <stop offset="55%" stopColor="#9aa4b5" />
                <stop offset="100%" stopColor="#474f5d" />
              </linearGradient>
              <linearGradient id={`miniBase_${node.id}`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="#47341a" />
                <stop offset="35%" stopColor="#e5be72" />
                <stop offset="100%" stopColor="#3c2b15" />
              </linearGradient>
              <linearGradient id={`miniRed_${node.id}`} x1="0" y1="0" x2="1" y2="0.7">
                <stop offset="0%" stopColor="#ff6257" />
                <stop offset="50%" stopColor="#dc2626" />
                <stop offset="100%" stopColor="#991b1b" />
              </linearGradient>
            </defs>
            <ellipse cx="8.4" cy="29.8" rx="6.2" ry="2" fill="rgba(0,0,0,0.56)" />
            <path
              d="M2.8 28.4 C2.8 29.8, 14 29.8, 14 28.4 L13.2 26.6 C13.2 27.7, 3.6 27.7, 3.6 26.6 Z"
              fill={`url(#miniBase_${node.id})`}
            />
            <ellipse
              cx="8.4"
              cy="26.6"
              rx="4.8"
              ry="1.55"
              fill="#232732"
              stroke="rgba(246,213,142,0.5)"
              strokeWidth="0.55"
            />
            <ellipse cx="8.2" cy="26.4" rx="1.7" ry="0.65" fill="#0b0d12" />
            <g transform="rotate(20 8.2 26.4)">
              <path d="M7.4 6.2 L9 6.2 L8.5 26.5 L7.9 26.5 Z" fill={`url(#miniMetal_${node.id})`} />
              <circle cx="8.2" cy="5.2" r="2.1" fill={`url(#miniMetal_${node.id})`} />
              <circle cx="7.5" cy="4.5" r="0.7" fill="#ffffff" opacity="0.85" />
              <path
                d="M9 6.4 C13.4 4.6, 18.4 8.2, 25 6.2 L22.4 11.8 L25.2 16.4 C18.4 18.6, 13.6 15, 9 16.8 Z"
                fill={`url(#miniRed_${node.id})`}
              />
              <path
                d="M14.6 6.5 C16 9.2, 15.6 13.4, 14.6 16.1"
                stroke="rgba(75,8,8,0.38)"
                strokeWidth="1.2"
                fill="none"
              />
              <path
                d="M9 6.4 C13.4 4.6, 18.4 8.2, 25 6.2"
                stroke="rgba(255,215,210,0.5)"
                strokeWidth="0.65"
                fill="none"
              />
            </g>
          </svg>
        </div>
      )}
      {node.kind !== 'root' && (
        <Handle type="target" position={Position.Left} id="in" className="plan-rf-handle" />
      )}
      {canExpandSubflow && (
        <button
          type="button"
          className={`plan-work-expand-btn nodrag nopan ${isExpanded ? 'is-expanded' : ''}`}
          data-testid={`work-expand-${node.id}`}
          title={isExpanded ? '收起子流' : '展开子流'}
          aria-label={isExpanded ? '收起子流' : '展开子流'}
          aria-expanded={isExpanded}
          onClick={(e) => {
            e.stopPropagation();
            onToggleExpandWork(node.id);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          <span aria-hidden="true">{isExpanded ? '▾' : '▸'}</span>
        </button>
      )}

      <div className={isExpanded ? 'plan-subflow-header' : 'plan-rf-node-inner-head'}>
        <div className="row" style={{ justifyContent: 'space-between', gap: 6 }}>
          <div className="row" style={{ gap: 5, flexWrap: 'wrap' }}>
            <span className="pill mono">{NODE_KIND_LABELS[node.kind]}</span>
            {node.draft && <span className="pill draft">草稿</span>}
            {node.kind === 'work' && node.executionMode === 'target_direct' && (
              <span className="pill accent mono" data-testid={`exec-mode-badge-${node.id}`}>
                目标分支直跑
              </span>
            )}
            {node.kind === 'join' && hasConflictUpstream && (
              <span className="pill red mono" data-testid={`join-conflict-badge-${node.id}`}>
                上游存在冲突
              </span>
            )}
            {node.kind === 'land' && (
              <span className="pill mono" data-testid={`land-target-badge-${node.id}`}>
                → {node.targetBranch ?? 'main'}
              </span>
            )}
            {node.kind === 'land' && node.preflight && (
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
            {isExpanded && isBlueprintPreview && <span className="pill">蓝图预览</span>}
            {node.status === 'superseded' && (
              <span className="pill red" data-testid={`superseded-badge-${node.id}`}>
                已替代
              </span>
            )}
            {node.pendingProposal && (
              <span className="pill ask" data-testid={`proposal-badge-${node.id}`}>
                待确认提议
              </span>
            )}
            {(branchSummary || hasMountedLease) && (
              <span
                className={`pill ${(branchSummary?.behind ?? 0) > 0 ? 'wait' : 'accent'} mono`}
                data-testid={`work-branch-badge-${node.id}`}
                title={
                  branchSummary
                    ? `${branchSummary.branchName ?? '工作分支'} → ${branchSummary.targetBranch ?? 'main'}`
                    : '存在活跃工作分支'
                }
              >
                {branchSummary?.branchName ?? '工作分支'}
                {(branchSummary?.ahead ?? 0) > 0 ? ` +${branchSummary?.ahead}` : ''}
                {(branchSummary?.behind ?? 0) > 0 ? ` -${branchSummary?.behind}` : ''}
              </span>
            )}
            {effectiveMergeStatus === 'queued' && (
              <span className="pill wait mono" data-testid={`merge-status-${node.id}`}>
                排队合入规划分支
              </span>
            )}
            {effectiveMergeStatus === 'merging' && (
              <span className="pill accent mono" data-testid={`merge-status-${node.id}`}>
                合入规划分支中…
              </span>
            )}
            {effectiveMergeStatus === 'merged' && (
              <span className="pill green mono" data-testid={`merge-status-${node.id}`}>
                已合入规划分支
              </span>
            )}
            {effectiveMergeStatus === 'resolving' && (
              <span
                className="pill wait mono merge-resolving-pill"
                data-testid={`merge-status-${node.id}`}
                title="AI 智能体正在 Worktree 内自动解冲突并校验"
              >
                AI 解冲突中…
              </span>
            )}
            {effectiveMergeStatus === 'resolved' && (
              <span
                className="pill green mono"
                data-testid={`merge-status-${node.id}`}
                title="冲突已解决并通过校验，等待确认合入"
              >
                冲突已解 · 待合入
              </span>
            )}
            {effectiveMergeStatus === 'conflict' && (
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
          <div className="row" style={{ gap: 4 }}>
            {node.kind === 'work' && !isExpanded && onToggleCardCollapsed && (
              <button
                type="button"
                className="bb-collapse-btn nodrag nopan"
                data-testid={`work-card-collapse-${node.id}`}
                title={isCardCollapsed ? '展开工作块详情' : '折叠为简要状态'}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleCardCollapsed(node.id);
                }}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                {isCardCollapsed ? '▸' : '▾'}
              </button>
            )}
            <span className={`pill ${node.kind === 'root' && rootSettlingHint ? 'green' : ''}`}>
              {statusText}
            </span>
          </div>
        </div>

        <div className="plan-rf-node-title" title={node.title}>
          {node.title}
        </div>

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

        {!isExpanded && effectiveMergeStatus === 'conflict' && effectiveMergeError && (
          <div className="plan-node-error-hint" title={effectiveMergeError}>
            {effectiveMergeError}
          </div>
        )}

        <div className="row" style={{ justifyContent: 'space-between', fontSize: 11, gap: 6 }}>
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
            {node.kind === 'land' && !node.draft && node.status === 'awaiting_approval' && onOpenLandGate && (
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

      {onOpenNodeChat && (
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
          <span>聊</span>
        </button>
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
  const route = data?.route;
  const edgeKind = data?.renderEdge?.kind;
  const isBack = Boolean(data?.isBack);
  const labelText =
    data?.label ??
    (edgeKind === 'wait_blocks'
      ? '阻塞'
      : edgeKind === 'join'
        ? '汇合'
        : edgeKind === 'land'
          ? '合入'
          : undefined);

  if (routeMatches(route, sourceX, sourceY, targetX, targetY)) {
    const lb = route!.label;
    return (
      <>
        <g data-edge-kind={edgeKind ?? 'subflow'}>
          <BaseEdge
            id={id}
            path={roundedOrthogonalPath(route!.points, 8)}
            {...(markerEnd !== undefined ? { markerEnd } : {})}
            {...(style !== undefined ? { style } : {})}
          />
        </g>
        {labelText && lb ? (
          <EdgeLabelRenderer>
            <div
              className={`lf-edge-label lf-rf-edge-label ${isBack ? 'reject' : ''}`}
              style={{
                transform: `translate(-50%, -50%) translate(${lb.x + lb.width / 2}px, ${lb.y + lb.height / 2}px)`,
                minWidth: lb.width,
              }}
            >
              {labelText}
            </div>
          </EdgeLabelRenderer>
        ) : null}
      </>
    );
  }

  const [path, midX, midY] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    borderRadius: 8,
  });
  return (
    <>
      <g data-edge-kind={edgeKind ?? 'subflow'}>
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
            className={`lf-edge-label lf-rf-edge-label ${isBack ? 'reject' : ''}`}
            style={{ transform: `translate(-50%, -50%) translate(${midX}px, ${midY}px)` }}
          >
            {labelText}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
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
  return { width: 256, height: node.kind === 'work' && (node.workId || node.flowId) ? 136 : 110 };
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
  const sidecarUndoRef = useRef<PlanCanvasSidecarState[]>([]);
  const [bbTool, setBbTool] = useState<BlackboardTool>('select');
  const [penColor, setPenColor] = useState<string>('#f85149');
  const [selectedSidecarIds, setSelectedSidecarIds] = useState<readonly string[]>([]);

  useEffect(() => {
    setSidecar(planId ? loadCanvasSidecar(planId) : createEmptyCanvasSidecar());
    sidecarUndoRef.current = [];
    setSelectedSidecarIds([]);
  }, [planId]);

  const updateSidecar = useCallback(
    (updater: (prev: PlanCanvasSidecarState) => PlanCanvasSidecarState, recordUndo = false) => {
      setSidecar((prev) => {
        if (recordUndo) {
          sidecarUndoRef.current = [...sidecarUndoRef.current.slice(-40), prev];
        }
        const next = updater(prev);
        if (planId) saveCanvasSidecar(planId, next);
        return next;
      });
    },
    [planId],
  );

  const handleUndoBlackboard = useCallback(() => {
    const prev = sidecarUndoRef.current.pop();
    if (!prev) return;
    setSidecar(prev);
    if (planId) saveCanvasSidecar(planId, prev);
  }, [planId]);

  const handleToggleSelectSidecarId = useCallback((id: string, additive: boolean) => {
    setSelectedSidecarIds((prev) => {
      if (!additive) return [id];
      return prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id];
    });
  }, []);

  const handleToggleCardCollapsed = useCallback(
    (nodeId: string) => {
      updateSidecar(
        (prev) => ({
          ...prev,
          workOverrides: {
            ...prev.workOverrides,
            [nodeId]: {
              ...prev.workOverrides[nodeId],
              collapsed: !prev.workOverrides[nodeId]?.collapsed,
            },
          },
        }),
        false,
      );
    },
    [updateSidecar],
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

  const handleMoveOwnedPlanNodes = useCallback(
    (areaId: string, dx: number, dy: number) => {
      const ownedIds = Object.entries(sidecar.workOverrides)
        .filter(([, ov]) => ov.areaId === areaId)
        .map(([id]) => id);
      if (ownedIds.length === 0) return;
      const nextPos: Record<string, { x: number; y: number }> = { ...positionsRef.current };
      for (const id of ownedIds) {
        const cur = nextPos[id];
        if (cur) nextPos[id] = { x: cur.x + dx, y: cur.y + dy };
      }
      positionsRef.current = nextPos;
      if (manualDrag) onManualPositionsChange(nextPos);
    },
    [sidecar.workOverrides, manualDrag, onManualPositionsChange],
  );

  const totalMultiSelectedCount = multiSelectedIds.length + selectedSidecarIds.length;
  const isMultiSelectActive = totalMultiSelectedCount >= 2;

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
  };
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

  const expandedIdSet = useMemo(() => new Set(expandedWorkNodeIds), [expandedWorkNodeIds]);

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

      const planNodesOut: Array<Node<AnyPlanCanvasNodeData>> = [];
      const subNodesOut: Array<Node<AnyPlanCanvasNodeData>> = [];
      const containerPosById = new Map<string, { readonly x: number; readonly y: number }>();

      for (const node of visibleNodes) {
        const isExpanded = node.kind === 'work' && expandedIdSet.has(node.id);
        const subSnap = isExpanded ? (subSnapMap.get(node.id) ?? null) : null;
        const subGraph = isExpanded ? (expandedSubGraphsById.get(node.id) ?? null) : null;
        const customPos = manualDrag ? manualPositions[node.id] : undefined;
        const pos = customPos ?? posMap[node.id] ?? syncFallback[node.id] ?? { x: 36, y: 36 };
        containerPosById.set(node.id, pos);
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
        const workOv = sidecar.workOverrides[node.id];

        planNodesOut.push({
          id: node.id,
          type: 'planNode',
          position: { x: pos.x, y: pos.y },
          selected: selectedNodeId === node.id && !selectedSubNode,
          draggable: manualDrag && bbTool !== 'pen',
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
            pendingGates: pendingGatesByPlanNodeId.get(node.id) ?? [],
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

      const nextEdges: Array<Edge<PlanRfEdgeData>> = renderEdges.map((re) => {
        const isWaitEdge = re.kind === 'wait' || re.kind === 'wait_blocks';
        const isSelected =
          selectedNodeId !== null && (re.from === selectedNodeId || re.to === selectedNodeId);
        const stroke = isSelected
          ? 'var(--accent)'
          : isWaitEdge
            ? 'var(--wait)'
            : re.kind === 'land'
              ? 'var(--gate)'
              : re.dashed
                ? 'var(--border-dashed)'
                : 'var(--edge-default)';
        const route = routeMap[re.id];
        return {
          id: re.id,
          source: re.from,
          sourceHandle: 'out',
          target: re.to,
          targetHandle: 'in',
          type: 'orthogonal',
          zIndex: 0,
          markerEnd: {
            type: MarkerType.ArrowClosed,
            width: 14,
            height: 14,
            color: stroke,
          },
          style: {
            stroke,
            strokeWidth: isSelected ? 2 : 1.6,
            ...(re.dashed ? { strokeDasharray: '6 4' } : {}),
          },
          data: {
            ...(route ? { route } : {}),
            renderEdge: re,
          },
        };
      });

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

      return { nextNodes: [...planNodesOut, ...subNodesOut], nextEdges };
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
      isMultiSelectActive,
      workStatesById,
      sidecar.workOverrides,
      bbTool,
      handleToggleCardCollapsed,
      handleResizeCard,
      mountedWorkIds,
      branchByWorkId,
      allChildWorksCompleted,
      planStatus,
      anchoredChatNodeId,
      pendingGatesByPlanNodeId,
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
        updateSidecar(
          (prev) => addStickyInSidecar(prev, { id: `sticky-${Date.now()}`, x: pt.x - 90, y: pt.y - 36 }),
          true,
        );
      },
      addAreaAtClient: (clientX?: number, clientY?: number) => {
        const cx = clientX ?? window.innerWidth * 0.42;
        const cy = clientY ?? window.innerHeight * 0.42;
        const pt = rfRef.current?.screenToFlowPosition({ x: cx, y: cy }) ?? { x: 100, y: 100 };
        updateSidecar(
          (prev) => addAreaInSidecar(prev, { id: `area-${Date.now()}`, x: pt.x - 40, y: pt.y - 30 }),
          true,
        );
      },
      undoBlackboard: handleUndoBlackboard,
    };
    return () => {
      canvasActionsRef.current = null;
    };
  }, [canvasActionsRef, manualDrag, onResetManualLayout, updateSidecar, handleUndoBlackboard]);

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
      for (const ch of changes) {
        if (ch.type === 'position' && ch.position && !ch.id.includes('::sub::')) {
          positionsRef.current = { ...positionsRef.current, [ch.id]: ch.position };
          const cleaned: Record<string, EdgeRoute | undefined> = { ...routesRef.current };
          for (const key of Object.keys(cleaned)) {
            if (key.includes(ch.id)) delete cleaned[key];
          }
          routesRef.current = cleaned;
        }
      }
      onRfNodesChange(changes);
    },
    [onRfNodesChange],
  );

  const handleNodeDragStop = useCallback(
    (_ev: unknown, draggedNode?: Node<AnyPlanCanvasNodeData>) => {
      if (!manualDrag) return;
      const rects: Record<string, CanvasRect> = {};
      for (const n of rfNodes) {
        if (n.id.includes('::sub::')) continue;
        const pos = positionsRef.current[n.id] ?? n.position;
        rects[n.id] = {
          x: pos.x,
          y: pos.y,
          width: n.measured?.width ?? 320,
          height: n.measured?.height ?? 140,
        };
      }
      const resolved = resolveNodesNonOverlap(rects, draggedNode?.id);
      const nextPositions: Record<string, { x: number; y: number }> = { ...positionsRef.current };
      for (const [id, r] of Object.entries(resolved)) {
        nextPositions[id] = { x: r.x, y: r.y };
      }
      positionsRef.current = nextPositions;
      onManualPositionsChange(nextPositions);
    },
    [manualDrag, rfNodes, onManualPositionsChange],
  );

  const handleConnect = useCallback(
    (conn: Connection) => {
      if (!conn.source || !conn.target || conn.source === conn.target) return;
      if (conn.source.includes('::sub::') || conn.target.includes('::sub::')) return;
      void onConnectWire(conn.source as PlanNodeId, conn.target as PlanNodeId);
    },
    [onConnectWire],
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

      <div className="plan-rf-stage" data-cm-type="plan-pane">
        {multiSelectedIds.length >= 2 && (
          <div className="plan-multiselect-floating-bar" data-testid="canvas-multiselect-bar">
            <span className="mono">已选 {multiSelectedIds.length} 个节点</span>
            {onCreateJoinFromSelection && (
              <button
                type="button"
                className="btn-amber-outline"
                data-testid="join-from-selection-btn"
                onClick={onCreateJoinFromSelection}
              >
                汇合为捆扎点
              </button>
            )}
            {onCreateJoinAndLandFromSelection && (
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
            {onClearMultiSelection && (
              <button type="button" onClick={onClearMultiSelection}>
                清空选择
              </button>
            )}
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
          }}
          nodesDraggable={manualDrag && bbTool !== 'pen'}
          panOnDrag={bbTool === 'hand' ? true : [1, 2]}
          selectionOnDrag={bbTool === 'select'}
          nodesConnectable={bbTool !== 'pen'}
          elementsSelectable={bbTool !== 'pen'}
          zoomOnDoubleClick={false}
          fitView
          fitViewOptions={{ padding: 0.14, maxZoom: 1.05 }}
          minZoom={0.18}
          maxZoom={1.6}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={22} size={1.2} color="var(--grid-dot)" />
          <Controls showInteractive={false} position="bottom-left" />
          <PlanBlackboardOverlay
            planNodes={nodes}
            nodePositions={positionsRef.current}
            nodeSizes={Object.fromEntries(
              rfNodes
                .filter((n) => !n.id.includes('::sub::'))
                .map((n) => [n.id, { width: n.measured?.width ?? 320, height: n.measured?.height ?? 140 }]),
            )}
            sidecar={sidecar}
            tool={bbTool}
            penColor={penColor}
            multiSelectedPlanNodeIds={multiSelectedIds}
            selectedSidecarIds={selectedSidecarIds}
            onChangeTool={setBbTool}
            onChangePenColor={setPenColor}
            onUpdateSidecar={updateSidecar}
            onUndo={handleUndoBlackboard}
            onToggleSelectSidecarId={handleToggleSelectSidecarId}
            onClearSidecarSelection={() => setSelectedSidecarIds([])}
            onMoveOwnedPlanNodes={handleMoveOwnedPlanNodes}
            {...(onSendSelectionToAssistant ? { onSendSelectionToAssistant } : {})}
          />
        </ReactFlow>
      </div>
    </div>
  );
}
