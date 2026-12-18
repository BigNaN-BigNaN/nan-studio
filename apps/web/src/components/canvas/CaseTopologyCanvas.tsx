import type {
  AgentCatalogEntry,
  CaseEdge,
  CaseNode,
  CaseNodeId,
  CaseStatus,
  FlowCatalogEntry,
  FlowEdge,
  FlowNode,
  FlowSourceEdge,
  FlowSourceNode,
  LeaseSummary,
  NodeId,
  WorkId,
  WorkState,
} from '@nan-studio/protocol';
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
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildCaseRenderEdges, type CaseRenderEdge } from '../../views/caseLayout.js';
import { collectPendingGates, type PendingGateEntry } from '../../views/pendingGates.js';
import { parseFlowDocumentSafe } from '../flows/flowGraphLayout.js';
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

export interface SelectedSubflowNode {
  readonly caseNodeId: CaseNodeId;
  readonly workId?: WorkId;
  readonly nodeId: string;
}

export interface CaseTopologyCanvasProps {
  readonly nodes: readonly CaseNode[];
  readonly edges: readonly CaseEdge[];
  readonly expandedWorkNodeIds: readonly string[];
  readonly workStatesById: Readonly<Record<string, WorkState>>;
  readonly flows?: readonly FlowCatalogEntry[];
  readonly agents?: readonly AgentCatalogEntry[];
  readonly selectedNodeId: string | null;
  readonly selectedSubNode?: SelectedSubflowNode | null;
  readonly focusTarget?: { readonly rfNodeId: string; readonly seq: number } | null;
  readonly multiSelectedIds: readonly CaseNodeId[];
  readonly manualDrag: boolean;
  readonly showArchived: boolean;
  readonly manualPositions: Readonly<Record<string, { readonly x: number; readonly y: number }>>;
  readonly mountedWorkIds?: ReadonlySet<string>;
  readonly branchByWorkId?: Readonly<Record<string, LeaseSummary>>;
  readonly allChildWorksCompleted?: boolean;
  readonly caseStatus?: CaseStatus;
  readonly anchoredChatNodeId?: string | null;
  readonly onOpenNodeChat?: (nodeId: CaseNodeId) => void;
  readonly onSelectNode: (nodeId: string | null) => void;
  readonly onSelectSubNode?: (sel: SelectedSubflowNode | null) => void;
  readonly onDoubleClickCaseNode?: (nodeId: CaseNodeId) => void;
  readonly onDoubleClickSubNode?: (sel: SelectedSubflowNode) => void;
  readonly onApproveSubGate?: (workId: WorkId, nodeId: string, attempt: number) => void | Promise<void>;
  readonly onRejectSubGate?: (
    workId: WorkId,
    nodeId: string,
    attempt: number,
    reason: string,
    targetNodeId?: string,
  ) => void | Promise<void>;
  readonly onOpenSubGateModal?: (caseNodeId: CaseNodeId, workId: WorkId, nodeId: string) => void;
  readonly onToggleMultiSelect: (nodeId: CaseNodeId, checked: boolean) => void;
  readonly onToggleExpandWork: (nodeId: string) => void;
  readonly onOpenWorkDiff?: (nodeId: CaseNodeId, workId: WorkState['id']) => void;
  readonly onOpenLandGate?: (nodeId: CaseNodeId) => void;
  readonly onCreateJoinFromSelection?: () => void;
  readonly onCreateJoinAndLandFromSelection?: () => void;
  readonly onClearMultiSelection?: () => void;
  readonly onAddChildBranch: (
    parentNodeId: CaseNodeId,
    kind: 'work' | 'wait' | 'join' | 'land',
  ) => void | Promise<void>;
  readonly onConnectWire: (fromId: CaseNodeId, toId: CaseNodeId) => void | Promise<void>;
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
  readonly caseNodeId: string;
  readonly containerWidth: number;
  readonly containerHeight: number;
  readonly positions: Readonly<Record<string, LayoutPoint>>;
  readonly routes: Readonly<Record<string, EdgeRoute | undefined>>;
}

const SUBFLOW_HEADER_H = 88;
const SUBFLOW_PAD_X = 24;
const SUBFLOW_PAD_TOP = 18;
const SUBFLOW_PAD_BOTTOM = 22;

const EMPTY_FLOWS: readonly FlowCatalogEntry[] = [];
const EMPTY_AGENTS: readonly AgentCatalogEntry[] = [];

const NODE_KIND_LABELS: Readonly<Record<CaseNode['kind'], string>> = {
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

let caseElkInstance: ElkLike | null = null;
function getCaseElk(): ElkLike {
  if (!caseElkInstance) caseElkInstance = createElkInstance();
  return caseElkInstance;
}

function subNodeRfId(caseNodeId: string, subNodeId: string): string {
  return `${caseNodeId}::sub::${subNodeId}`;
}

function subEdgeRfId(caseNodeId: string, edgeId: string): string {
  return `${caseNodeId}::sube::${edgeId}`;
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
  node: CaseNode,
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

function buildSubflowInputs(subGraph: ResolvedSubflowGraph): {
  readonly gNodes: GenericGraphNodeInput[];
  readonly gEdges: GenericGraphEdgeInput[];
} {
  const gNodes: GenericGraphNodeInput[] = subGraph.nodes.map((n) => {
    const sz = getSubflowNodeSize(n.kind);
    return {
      id: n.id,
      defaultWidth: sz.width,
      defaultHeight: sz.height,
      sourceHandleIds: n.kind === 'end' ? [] : n.kind === 'gate' ? ['out', 'reject'] : ['out'],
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
  return { gNodes, gEdges };
}

function computeSyncSubflowLayout(caseNodeId: string, subGraph: ResolvedSubflowGraph): SubflowLayoutSnapshot {
  if (subGraph.nodes.length === 0) {
    return {
      caseNodeId,
      containerWidth: 380,
      containerHeight: 210,
      positions: {},
      routes: {},
    };
  }
  const { gNodes, gEdges } = buildSubflowInputs(subGraph);
  const syncRes = layoutGenericGraphSync(gNodes, gEdges, undefined, 0);
  const bw = syncRes.bounds?.width ?? 320;
  const bh = syncRes.bounds?.height ?? 120;
  return {
    caseNodeId,
    containerWidth: Math.max(380, Math.ceil(bw + SUBFLOW_PAD_X * 2)),
    containerHeight: Math.max(210, Math.ceil(SUBFLOW_HEADER_H + SUBFLOW_PAD_TOP + bh + SUBFLOW_PAD_BOTTOM)),
    positions: syncRes.positions,
    routes: syncRes.routes,
  };
}

interface CaseRfNodeData extends Record<string, unknown> {
  readonly kindTag: 'caseNode';
  readonly node: CaseNode;
  readonly isExpanded: boolean;
  readonly containerWidth?: number;
  readonly containerHeight?: number;
  readonly subflowNodeCount: number;
  readonly isBlueprintPreview: boolean;
  readonly isChecked: boolean;
  readonly hasMountedLease: boolean;
  readonly branchSummary?: LeaseSummary;
  readonly rootSettlingHint: boolean;
  readonly isTerminalFlagged?: boolean;
  readonly hasConflictUpstream?: boolean;
  readonly isChatAnchored?: boolean;
  readonly pendingGates?: readonly PendingGateEntry[];
  readonly onOpenNodeChat?: (nodeId: CaseNodeId) => void;
  readonly onOpenSubGateModal?: (caseNodeId: CaseNodeId, workId: WorkId, nodeId: string) => void;
  readonly onToggleMultiSelect: (nodeId: CaseNodeId, checked: boolean) => void;
  readonly onToggleExpandWork: (nodeId: string) => void;
  readonly onOpenWorkDiff?: (nodeId: CaseNodeId, workId: WorkState['id']) => void;
  readonly onOpenLandGate?: (nodeId: CaseNodeId) => void;
  readonly onOpenAddMenu: (nodeId: CaseNodeId, anchorRect: DOMRect) => void;
}

interface SubflowRfNodeData extends Record<string, unknown> {
  readonly kindTag: 'subflowNode';
  readonly caseNodeId: CaseNodeId;
  readonly workState: WorkState | null;
  readonly innerNode: SubflowNodeLike;
  readonly status?: string;
  readonly attempt?: number;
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
  readonly onOpenSubGateModal?: (caseNodeId: CaseNodeId, workId: WorkId, nodeId: string) => void;
}

type AnyCaseCanvasNodeData = CaseRfNodeData | SubflowRfNodeData;

interface CaseRfEdgeData extends Record<string, unknown> {
  readonly route?: EdgeRoute | undefined;
  readonly renderEdge?: CaseRenderEdge;
  readonly isBack?: boolean;
  readonly label?: string;
}

function CaseTopologyRfNode({ data, selected }: NodeProps<Node<CaseRfNodeData>>) {
  const {
    node,
    isExpanded,
    containerWidth,
    containerHeight,
    subflowNodeCount,
    isBlueprintPreview,
    isChecked,
    hasMountedLease,
    branchSummary,
    rootSettlingHint,
    isTerminalFlagged = false,
    hasConflictUpstream = false,
    isChatAnchored = false,
    pendingGates = [],
    onOpenNodeChat,
    onOpenSubGateModal,
    onToggleMultiSelect,
    onToggleExpandWork,
    onOpenWorkDiff,
    onOpenLandGate,
    onOpenAddMenu,
  } = data;

  const isBranchFlagged =
    !isTerminalFlagged &&
    node.kind !== 'root' &&
    !node.draft &&
    (node.status === 'completed' || node.mergeStatus === 'merged');

  const statusText =
    node.kind === 'root' && node.status === 'running' && rootSettlingHint
      ? '子工作已完成'
      : (NODE_STATUS_LABELS[node.status] ?? node.status);

  const canExpandSubflow = node.kind === 'work' && (!node.draft || Boolean(node.flowId));
  const showDoubleClickHint = node.kind === 'work' || node.kind === 'run';
  const hasFoldedPendingGate = node.kind === 'work' && !isExpanded && pendingGates.length > 0;
  const firstPendingGate = pendingGates[0];

  return (
    <div
      className={`canvas-node-card case-rf-node ${isExpanded ? 'is-subflow-container' : ''} ${node.draft ? 'draft' : ''} ${selected ? 'selected' : ''} ${isTerminalFlagged ? 'is-terminal-flagged' : ''} ${isBranchFlagged ? 'is-branch-flagged' : ''} ${hasFoldedPendingGate ? 'has-pending-gate' : ''}`}
      style={
        isExpanded && containerWidth && containerHeight
          ? { width: containerWidth, height: containerHeight }
          : undefined
      }
      data-case-node-id={node.id}
      data-testid={`case-node-${node.id}`}
      data-kind={node.kind}
      data-status={node.status}
      data-draft={node.draft ? 'true' : 'false'}
      data-superseded={node.status === 'superseded' ? 'true' : 'false'}
      data-expanded={node.kind === 'work' ? (isExpanded ? 'true' : 'false') : undefined}
      data-pending-gate={pendingGates.length > 0 ? 'true' : undefined}
    >
      {isTerminalFlagged && (
        <div className="case-pin-flag-terminal" data-testid="terminal-ceremonial-flag" title="最终节点已完成">
          <span className="case-pin-impact-ring" aria-hidden="true" />
          <svg
            className="case-pin-flag-svg"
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
              <g className="case-flag-pennant">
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
          className="case-pin-flag-branch"
          data-testid={`branch-flag-${node.id}`}
          title={node.mergeStatus === 'merged' ? '该分支已完成并合入规划分支' : '该分支已完成'}
        >
          <svg
            className="case-pin-flag-svg"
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
        <Handle type="target" position={Position.Left} id="in" className="case-rf-handle" />
      )}
      {canExpandSubflow && (
        <button
          type="button"
          className={`case-work-expand-btn nodrag nopan ${isExpanded ? 'is-expanded' : ''}`}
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

      <div className={isExpanded ? 'case-subflow-header' : 'case-rf-node-inner-head'}>
        <div className="row" style={{ justifyContent: 'space-between', gap: 6 }}>
          <div className="row" style={{ gap: 5, flexWrap: 'wrap' }}>
            {node.kind !== 'root' && (
              <input
                type="checkbox"
                className="nodrag nopan"
                title="多选以创建汇合捆扎或合入主线"
                data-testid={`node-select-${node.id}`}
                checked={isChecked}
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                onChange={(e) => onToggleMultiSelect(node.id, e.target.checked)}
              />
            )}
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
            {node.mergeStatus === 'queued' && (
              <span className="pill wait mono" data-testid={`merge-status-${node.id}`}>
                排队合入规划分支
              </span>
            )}
            {node.mergeStatus === 'merging' && (
              <span className="pill accent mono" data-testid={`merge-status-${node.id}`}>
                合入规划分支中…
              </span>
            )}
            {node.mergeStatus === 'merged' && (
              <span className="pill green mono" data-testid={`merge-status-${node.id}`}>
                已合入规划分支
              </span>
            )}
            {node.mergeStatus === 'conflict' && (
              <span
                className="pill red mono"
                data-testid={`merge-status-${node.id}`}
                title={
                  node.mergeConflictFiles?.length
                    ? `冲突文件：${node.mergeConflictFiles.join(', ')}`
                    : '合入规划分支存在冲突，需处理'
                }
              >
                合入冲突
              </span>
            )}
          </div>
          <div className="row" style={{ gap: 4 }}>
            <span className={`pill ${node.kind === 'root' && rootSettlingHint ? 'green' : ''}`}>
              {statusText}
            </span>
            <button
              type="button"
              className="node-add-btn nodrag nopan"
              data-testid={`node-add-btn-${node.id}`}
              title="从该节点添加后续分支/等待/汇合"
              onClick={(e) => {
                e.stopPropagation();
                onOpenAddMenu(node.id, e.currentTarget.getBoundingClientRect());
              }}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              +
            </button>
          </div>
        </div>

        <div className="case-rf-node-title" title={node.title}>
          {node.title}
        </div>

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

          <div className="row nodrag nopan" style={{ gap: 5 }}>
            {showDoubleClickHint && <span className="node-dblclick-hint">双击查看对话</span>}
            {hasFoldedPendingGate && firstPendingGate && onOpenSubGateModal && (
              <button
                type="button"
                className="case-node-inline-btn btn-amber-solid"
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
            {node.kind === 'land' && !node.draft && node.status === 'awaiting_approval' && onOpenLandGate && (
              <button
                type="button"
                className="case-node-inline-btn accent"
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
            {node.kind === 'work' && node.workId && (hasMountedLease || branchSummary) && onOpenWorkDiff && (
              <button
                type="button"
                className="case-node-inline-btn accent"
                data-testid={`work-open-diff-${node.id}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenWorkDiff(node.id, node.workId!);
                }}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                分支 Diff
              </button>
            )}
          </div>
        </div>
      </div>

      {isExpanded && node.kind === 'work' && (
        <div className="case-subflow-body" data-testid={`expanded-work-${node.id}`}>
          {subflowNodeCount === 0 && (
            <div className="case-subflow-empty muted">
              {node.workId ? '正在加载子轻度流拓扑...' : (node.goal ?? '等待派发子轻度流...')}
            </div>
          )}
        </div>
      )}

      {onOpenNodeChat && (
        <button
          type="button"
          className={`case-node-chat-trigger nodrag nopan ${isChatAnchored ? 'is-anchored' : ''}`}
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

      <Handle type="source" position={Position.Right} id="out" className="case-rf-handle" />
    </div>
  );
}

function CaseSubflowRfNode({ data, selected }: NodeProps<Node<SubflowRfNodeData>>) {
  const {
    caseNodeId,
    workState,
    innerNode,
    status,
    attempt,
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
  const canOpenConv = innerNode.kind === 'task' || innerNode.kind === 'gate';
  const boxSize = getSubflowNodeSize(innerNode.kind);

  return (
    <div
      className={`case-subflow-node st-${status ?? 'idle'} kind-${innerNode.kind} ${selected ? 'selected' : ''}`}
      style={{ width: boxSize.width, minHeight: boxSize.height }}
      data-subflow-node-id={innerNode.id}
      data-testid={`case-subflow-node-${caseNodeId}-${innerNode.id}`}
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
        {canOpenConv && <span className="node-dblclick-hint">双击查看对话</span>}
      </div>

      {isAwaitingGate && workState && nodeState && (
        <div className="subflow-gate-actions nodrag nopan">
          <button
            type="button"
            className="btn-amber-solid case-node-inline-btn"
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
            className="danger case-node-inline-btn"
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
              className="case-node-inline-btn"
              data-testid={`subflow-gate-detail-${workState.id}-${innerNode.id}`}
              disabled={busy}
              onClick={(e) => {
                e.stopPropagation();
                onOpenSubGateModal(caseNodeId, workState.id, innerNode.id);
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

      {innerNode.kind !== 'end' && !isGate && (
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

function CaseOrthogonalEdge({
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
}: EdgeProps<Edge<CaseRfEdgeData>>) {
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

function mergeCaseNodesPreservingMeasured(
  prev: readonly Node<AnyCaseCanvasNodeData>[],
  next: readonly Node<AnyCaseCanvasNodeData>[],
): Array<Node<AnyCaseCanvasNodeData>> {
  const prevById = new Map(prev.map((n) => [n.id, n]));
  return next.map((n) => {
    const old = prevById.get(n.id);
    if (!old) return n;
    const oldExpanded = old.data.kindTag === 'caseNode' ? old.data.isExpanded : false;
    const newExpanded = n.data.kindTag === 'caseNode' ? n.data.isExpanded : false;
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

const CASE_NODE_TYPES = {
  caseNode: CaseTopologyRfNode,
  subflowNode: CaseSubflowRfNode,
};
const CASE_EDGE_TYPES = { orthogonal: CaseOrthogonalEdge };

function estimateCaseBoxSize(
  node: CaseNode,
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

function collectCaseMeasured(
  instance: ReactFlowInstance<Node<AnyCaseCanvasNodeData>, Edge<CaseRfEdgeData>> | null,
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

export function CaseTopologyCanvas({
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
  caseStatus,
  anchoredChatNodeId = null,
  onOpenNodeChat,
  onSelectNode,
  onSelectSubNode,
  onDoubleClickCaseNode,
  onDoubleClickSubNode,
  onApproveSubGate,
  onRejectSubGate,
  onOpenSubGateModal,
  onToggleMultiSelect,
  onToggleExpandWork,
  onOpenWorkDiff,
  onOpenLandGate,
  onCreateJoinFromSelection,
  onCreateJoinAndLandFromSelection,
  onClearMultiSelection,
  onAddChildBranch,
  onConnectWire,
  onManualPositionsChange,
  onResetManualLayout,
}: CaseTopologyCanvasProps) {
  const rfRef = useRef<ReactFlowInstance<Node<AnyCaseCanvasNodeData>, Edge<CaseRfEdgeData>> | null>(null);
  const [rfNodes, setRfNodes, onRfNodesChange] = useNodesState<Node<AnyCaseCanvasNodeData>>([]);
  const [rfEdges, setRfEdges] = useState<Array<Edge<CaseRfEdgeData>>>([]);
  const [layouting, setLayouting] = useState(false);
  const [addMenu, setAddMenu] = useState<{
    readonly nodeId: CaseNodeId;
    readonly top: number;
    readonly left: number;
  } | null>(null);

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

  const pendingGatesByCaseNodeId = useMemo(() => {
    const map = new Map<string, PendingGateEntry[]>();
    for (const gate of collectPendingGates(nodes, workStatesById)) {
      const list = map.get(gate.caseNodeId);
      if (list) list.push(gate);
      else map.set(gate.caseNodeId, [gate]);
    }
    return map;
  }, [nodes, workStatesById]);

  const callbacksRef = useRef({
    onToggleMultiSelect,
    onToggleExpandWork,
    onOpenWorkDiff,
    onOpenLandGate,
    onOpenNodeChat,
    onApproveSubGate,
    onRejectSubGate,
    onOpenSubGateModal,
  });
  callbacksRef.current = {
    onToggleMultiSelect,
    onToggleExpandWork,
    onOpenWorkDiff,
    onOpenLandGate,
    onOpenNodeChat,
    onApproveSubGate,
    onRejectSubGate,
    onOpenSubGateModal,
  };
  const stableToggleMultiSelect = useCallback(
    (nodeId: CaseNodeId, checked: boolean) => callbacksRef.current.onToggleMultiSelect(nodeId, checked),
    [],
  );
  const stableToggleExpandWork = useCallback(
    (nodeId: string) => callbacksRef.current.onToggleExpandWork(nodeId),
    [],
  );
  const stableOpenWorkDiff = useCallback(
    (nodeId: CaseNodeId, workId: WorkState['id']) => callbacksRef.current.onOpenWorkDiff?.(nodeId, workId),
    [],
  );
  const stableOpenLandGate = useCallback(
    (nodeId: CaseNodeId) => callbacksRef.current.onOpenLandGate?.(nodeId),
    [],
  );
  const canOpenLandGate = Boolean(onOpenLandGate);
  const stableOpenNodeChat = useCallback(
    (nodeId: CaseNodeId) => callbacksRef.current.onOpenNodeChat?.(nodeId),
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
    (caseNodeId: CaseNodeId, workId: WorkId, nodeId: string) =>
      callbacksRef.current.onOpenSubGateModal?.(caseNodeId, workId, nodeId),
    [],
  );
  const canOpenSubGateModal = Boolean(onOpenSubGateModal);
  const canOpenWorkDiff = Boolean(onOpenWorkDiff);

  useEffect(() => {
    if (!addMenu) return;
    const onDocDown = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      if (target?.closest('[data-testid="node-add-popover"]') || target?.closest('.node-add-btn')) return;
      setAddMenu(null);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setAddMenu(null);
    };
    document.addEventListener('mousedown', onDocDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [addMenu]);

  const visibleNodes = useMemo(
    () => (showArchived ? nodes : nodes.filter((n) => n.status !== 'archived')),
    [nodes, showArchived],
  );
  const visibleIds = useMemo(() => new Set(visibleNodes.map((n) => n.id)), [visibleNodes]);

  const renderEdges = useMemo(
    () =>
      buildCaseRenderEdges(visibleNodes, edges).filter((e) => visibleIds.has(e.from) && visibleIds.has(e.to)),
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

  const syncSubLayoutsById = useMemo(() => {
    const map = new Map<string, SubflowLayoutSnapshot>();
    for (const [id, sub] of expandedSubGraphsById) {
      map.set(id, computeSyncSubflowLayout(id, sub));
    }
    return map;
  }, [expandedSubGraphsById]);

  const activeSubLayoutsById = useMemo(() => {
    const map = new Map<string, SubflowLayoutSnapshot>();
    for (const [id, sub] of expandedSubGraphsById) {
      const cached = subLayoutsRef.current.get(id);
      if (
        cached &&
        cached.caseNodeId === id &&
        sub.nodes.every((sn) => cached.positions[sn.id] !== undefined)
      ) {
        map.set(id, cached);
      } else {
        const syncSnap = syncSubLayoutsById.get(id);
        if (syncSnap) map.set(id, syncSnap);
      }
    }
    return map;
  }, [expandedSubGraphsById, syncSubLayoutsById]);

  const buildOuterInputs = useCallback(
    (subSnapMap: ReadonlyMap<string, SubflowLayoutSnapshot>) => {
      const gNodes: GenericGraphNodeInput[] = visibleNodes.map((n) => {
        const isExp = n.kind === 'work' && expandedIdSet.has(n.id);
        const subSnap = isExp ? (subSnapMap.get(n.id) ?? null) : null;
        const sz = estimateCaseBoxSize(n, isExp, subSnap);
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
        return sub ? `${n.id}=[${sub.nodes.map((sn) => `${sn.id}:${sn.kind}`).join(',')}]` : `${n.id}=[]`;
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
  }, [visibleNodes, renderEdges, expandedIdSet, expandedWorkNodes, expandedSubGraphsById]);

  const handleOpenAddMenu = useCallback((nodeId: CaseNodeId, anchorRect: DOMRect) => {
    const menuWidth = 186;
    const menuHeight = 168;
    const margin = 8;
    const left = Math.max(margin, Math.min(anchorRect.right + 6, window.innerWidth - menuWidth - margin));
    const top = Math.max(margin, Math.min(anchorRect.top, window.innerHeight - menuHeight - margin));
    setAddMenu({ nodeId, top, left });
  }, []);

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
      const isPlanTerminalDone = Boolean(terminalNodeId && (caseStatus === 'done' || allChildWorksCompleted));

      const caseNodesOut: Array<Node<AnyCaseCanvasNodeData>> = [];
      const subNodesOut: Array<Node<AnyCaseCanvasNodeData>> = [];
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
          node.dependsOn.some((depId) => nodes.find((n) => n.id === depId)?.mergeStatus === 'conflict');

        caseNodesOut.push({
          id: node.id,
          type: 'caseNode',
          position: { x: pos.x, y: pos.y },
          selected: selectedNodeId === node.id && !selectedSubNode,
          draggable: manualDrag,
          zIndex: isExpanded ? 1 : 4,
          data: {
            kindTag: 'caseNode',
            node,
            isExpanded,
            ...(isExpanded && subSnap
              ? { containerWidth: subSnap.containerWidth, containerHeight: subSnap.containerHeight }
              : {}),
            subflowNodeCount: isExpanded && subGraph ? subGraph.nodes.length : 0,
            isBlueprintPreview: isExpanded && Boolean(subGraph?.isBlueprintPreview),
            isChecked: multiSelectedIds.includes(node.id),
            hasMountedLease: Boolean(
              branchSummary || (node.kind === 'work' && node.workId && mountedWorkIds?.has(node.workId)),
            ),
            ...(branchSummary ? { branchSummary } : {}),
            rootSettlingHint: node.kind === 'root' && allChildWorksCompleted,
            isTerminalFlagged: Boolean(isPlanTerminalDone && node.id === terminalNodeId),
            hasConflictUpstream,
            isChatAnchored: anchoredChatNodeId === node.id,
            pendingGates: pendingGatesByCaseNodeId.get(node.id) ?? [],
            ...(canOpenNodeChat ? { onOpenNodeChat: stableOpenNodeChat } : {}),
            ...(canOpenSubGateModal ? { onOpenSubGateModal: stableOpenSubGateModal } : {}),
            onToggleMultiSelect: stableToggleMultiSelect,
            onToggleExpandWork: stableToggleExpandWork,
            ...(canOpenWorkDiff ? { onOpenWorkDiff: stableOpenWorkDiff } : {}),
            ...(canOpenLandGate ? { onOpenLandGate: stableOpenLandGate } : {}),
            onOpenAddMenu: handleOpenAddMenu,
          },
        });
      }

      const nextEdges: Array<Edge<CaseRfEdgeData>> = renderEdges.map((re) => {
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
            selectedSubNode?.caseNodeId === expandedNode.id && selectedSubNode.nodeId === innerNode.id;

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
              caseNodeId: expandedNode.id,
              workState: ws,
              innerNode,
              ...(status !== undefined ? { status } : {}),
              ...(rt && rt.attempt > 0 ? { attempt: rt.attempt } : {}),
              agentLabel,
              rejectTargets,
              onApproveSubGate: stableApproveSubGate,
              onRejectSubGate: stableRejectSubGate,
              ...(canOpenSubGateModal ? { onOpenSubGateModal: stableOpenSubGateModal } : {}),
            },
          });
        }

        const { gEdges } = buildSubflowInputs(subGraph);
        for (const ge of gEdges) {
          const srcRt = ws?.nodes[ge.source as never];
          const isWalked = Boolean(srcRt && (srcRt.status === 'completed' || srcRt.status === 'running'));
          const stroke = ge.loopback ? 'var(--danger)' : isWalked ? 'var(--ok)' : 'var(--edge-default)';
          const translatedRoute = translateEdgeRoute(subSnap.routes[ge.id], offsetX, offsetY);
          nextEdges.push({
            id: subEdgeRfId(expandedNode.id, ge.id),
            source: subNodeRfId(expandedNode.id, ge.source),
            sourceHandle: ge.sourceHandle ?? 'out',
            target: subNodeRfId(expandedNode.id, ge.target),
            targetHandle: ge.targetHandle ?? 'in',
            type: 'orthogonal',
            zIndex: 5,
            animated: Boolean(srcRt?.status === 'running' && !ge.loopback),
            markerEnd: {
              type: MarkerType.ArrowClosed,
              width: 13,
              height: 13,
              color: stroke,
            },
            style: {
              stroke,
              strokeWidth: isWalked ? 2 : 1.5,
              ...(ge.loopback ? { strokeDasharray: '5 4' } : {}),
            },
            data: {
              ...(translatedRoute ? { route: translatedRoute } : {}),
              isBack: Boolean(ge.loopback),
              ...(ge.label ? { label: ge.label } : {}),
            },
          });
        }
      }

      return { nextNodes: [...caseNodesOut, ...subNodesOut], nextEdges };
    },
    [
      buildOuterInputs,
      nodes,
      edges,
      visibleNodes,
      expandedIdSet,
      expandedWorkNodes,
      expandedSubGraphsById,
      manualDrag,
      manualPositions,
      selectedNodeId,
      selectedSubNode,
      multiSelectedIds,
      mountedWorkIds,
      branchByWorkId,
      allChildWorksCompleted,
      caseStatus,
      anchoredChatNodeId,
      pendingGatesByCaseNodeId,
      canOpenNodeChat,
      stableOpenNodeChat,
      canOpenSubGateModal,
      stableOpenSubGateModal,
      stableToggleMultiSelect,
      stableToggleExpandWork,
      canOpenWorkDiff,
      stableOpenWorkDiff,
      canOpenLandGate,
      stableOpenLandGate,
      handleOpenAddMenu,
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
            if (subGraph.nodes.length > 0) {
              const { gNodes, gEdges } = buildSubflowInputs(subGraph);
              const subLaid = await layoutGenericGraphWithElk(gNodes, gEdges, getCaseElk(), {
                origin: 0,
                layoutOptions: SUBFLOW_ELK_OPTIONS,
                measureLabel: estimateLabelSize,
              });
              const bw = subLaid.bounds?.width ?? 320;
              const bh = subLaid.bounds?.height ?? 120;
              return [
                nodeId,
                {
                  caseNodeId: nodeId,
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
        const measured = collectCaseMeasured(rfRef.current, outerInputs.gNodes, expandedIdSet);
        const laid = await layoutGenericGraphWithElk(outerInputs.gNodes, outerInputs.gEdges, getCaseElk(), {
          measured,
          measureLabel: estimateLabelSize,
        });
        if (seq !== layoutSeqRef.current) return;
        positionsRef.current = laid.positions;
        routesRef.current = laid.routes;
        const { nextNodes, nextEdges } = buildRfElements(laid.positions, laid.routes, nextSubSnaps);
        setRfNodes((prev) => mergeCaseNodesPreservingMeasured(prev, nextNodes));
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
    [expandedIdSet, expandedSubGraphsById, buildOuterInputs, buildRfElements, setRfNodes],
  );

  const runElkLayoutRef = useRef(runElkLayout);
  runElkLayoutRef.current = runElkLayout;

  useEffect(() => {
    const { nextNodes, nextEdges } = buildRfElements(
      positionsRef.current,
      routesRef.current,
      activeSubLayoutsById,
    );
    setRfNodes((prev) => mergeCaseNodesPreservingMeasured(prev, nextNodes));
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

  const handleNodesChange: OnNodesChange<Node<AnyCaseCanvasNodeData>> = useCallback(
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

  const handleNodeDragStop = useCallback(() => {
    if (!manualDrag) return;
    onManualPositionsChange({ ...positionsRef.current });
  }, [manualDrag, onManualPositionsChange]);

  const handleConnect = useCallback(
    (conn: Connection) => {
      if (!conn.source || !conn.target || conn.source === conn.target) return;
      if (conn.source.includes('::sub::') || conn.target.includes('::sub::')) return;
      void onConnectWire(conn.source as CaseNodeId, conn.target as CaseNodeId);
    },
    [onConnectWire],
  );

  return (
    <div className="case-rf-root" data-testid="canvas-stage">
      <div className="case-rf-floating-controls">
        <span className="muted canvas-interaction-hint" data-testid="canvas-interaction-hint">
          单击选中 · 双击节点查看对话
        </span>
        <button
          type="button"
          data-testid="case-auto-layout-btn"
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
          data-testid="case-fit-view-btn"
          onClick={() => rfRef.current?.fitView({ padding: 0.14, maxZoom: 1.05, duration: 160 })}
        >
          适应画布
        </button>
      </div>

      <div className="case-rf-stage">
        {multiSelectedIds.length >= 2 && (
          <div className="case-multiselect-floating-bar" data-testid="canvas-multiselect-bar">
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
            {onClearMultiSelection && (
              <button type="button" onClick={onClearMultiSelection}>
                清空选择
              </button>
            )}
          </div>
        )}
        <ReactFlow<Node<AnyCaseCanvasNodeData>, Edge<CaseRfEdgeData>>
          nodes={rfNodes}
          edges={rfEdges}
          nodeTypes={CASE_NODE_TYPES}
          edgeTypes={CASE_EDGE_TYPES}
          onInit={(inst) => {
            rfRef.current = inst;
            window.setTimeout(() => void runElkLayoutRef.current(true), 60);
          }}
          onNodesChange={handleNodesChange}
          onConnect={handleConnect}
          onNodeClick={(_ev, node) => {
            if (node.data.kindTag === 'subflowNode') {
              const sub = node.data;
              onSelectNode(sub.caseNodeId);
              onSelectSubNode?.({
                caseNodeId: sub.caseNodeId,
                ...(sub.workState ? { workId: sub.workState.id } : {}),
                nodeId: sub.innerNode.id,
              });
            } else {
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
                  caseNodeId: sub.caseNodeId,
                  ...(sub.workState ? { workId: sub.workState.id } : {}),
                  nodeId: sub.innerNode.id,
                });
              }
            } else {
              onDoubleClickCaseNode?.(node.id as CaseNodeId);
            }
          }}
          onNodeDragStop={handleNodeDragStop}
          onPaneClick={() => {
            onSelectSubNode?.(null);
            onSelectNode(null);
          }}
          nodesDraggable={manualDrag}
          nodesConnectable
          elementsSelectable
          zoomOnDoubleClick={false}
          fitView
          fitViewOptions={{ padding: 0.14, maxZoom: 1.05 }}
          minZoom={0.18}
          maxZoom={1.6}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={18} size={1} color="var(--grid-dot)" />
          <Controls showInteractive={false} position="bottom-left" />
        </ReactFlow>
      </div>

      {addMenu && (
        <div
          className="node-add-popover node-add-popover-fixed"
          data-testid="node-add-popover"
          style={{ top: addMenu.top, left: addMenu.left }}
        >
          <button
            type="button"
            data-testid={`node-add-work-${addMenu.nodeId}`}
            onClick={() => {
              const pid = addMenu.nodeId;
              setAddMenu(null);
              void onAddChildBranch(pid, 'work');
            }}
          >
            + 子工作分支 (Work)
          </button>
          <button
            type="button"
            data-testid={`node-add-wait-${addMenu.nodeId}`}
            onClick={() => {
              const pid = addMenu.nodeId;
              setAddMenu(null);
              void onAddChildBranch(pid, 'wait');
            }}
          >
            + 外部等待 (Wait)
          </button>
          <button
            type="button"
            data-testid={`node-add-join-${addMenu.nodeId}`}
            onClick={() => {
              const pid = addMenu.nodeId;
              setAddMenu(null);
              void onAddChildBranch(pid, 'join');
            }}
          >
            + 汇合捆扎 (Join)
          </button>
          <button
            type="button"
            data-testid={`node-add-land-${addMenu.nodeId}`}
            onClick={() => {
              const pid = addMenu.nodeId;
              setAddMenu(null);
              void onAddChildBranch(pid, 'land');
            }}
          >
            + 合入主线 (Land Gate)
          </button>
        </div>
      )}
    </div>
  );
}
