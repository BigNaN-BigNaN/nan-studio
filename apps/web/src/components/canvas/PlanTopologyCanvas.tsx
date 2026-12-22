import type {
  ActiveTimingState,
  AgentCatalogEntry,
  CanvasAnnotationRegion,
  CanvasMaterialNode,
  CanvasRect,
  ExtractedMaterialDraft,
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
  RunSummary,
  WorkId,
  WorkState,
} from '@nan-studio/protocol';
import { createEmptyCanvasSidecar } from '@nan-studio/protocol';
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
import {
  type MutableRefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { formatActiveDuration, resolveEffectiveActiveDurationMs } from '../../studio/usageFormatters.js';
import { collectPendingGates, type PendingGateEntry } from '../../views/pendingGates.js';
import { buildPlanRenderEdges, type PlanRenderEdge } from '../../views/planLayout.js';
import { parseFlowDocumentSafe } from '../flows/flowGraphLayout.js';
import { CanvasAnnotationBackdrop, CanvasAnnotationControls } from './CanvasAnnotationLayer.js';
import { computeAnnotationWrapRect, createAnnotationRegion } from './canvasAnnotationModel.js';
import {
  type AnnotationPatch,
  addAnnotationInSidecar,
  addMaterialInSidecar,
  buildAssistantBriefFromSelection,
  deleteSidecarItems,
  loadCanvasSidecar,
  loadPlanCanvasSidecarFromServer,
  type PlanCanvasSidecarClient,
  saveCanvasSidecar,
  savePlanCanvasSidecarToServer,
  updateAnnotationInSidecar,
  updateMaterialTitleInSidecar,
} from './canvasSidecarStore.js';
import {
  buildNodeSecondLineMeta,
  canvasContent,
  computePlanEdgeFlowState,
  estimatePlanNodeDefaultSize,
  findNonOverlapPositionForNewItem,
  isCanvasNodeDraggable,
  isValidMeasuredNodeBox,
  type NodeSecondLineMeta,
  reconcileCanvasSelection,
  reconcilePlanNodePositions,
  resolvePlanEdgeLinePattern,
  resolvePlanNodeRectSize,
  shouldRenderPlanOutHandle,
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
import { type MaterialRfNodeData, PlanMaterialRfNode } from './PlanBlackboardNodes.js';
import { type BlackboardTool, PlanBlackboardOverlay } from './PlanBlackboardOverlay.js';
import {
  buildCompactStageFlow,
  buildCompactStageFlowFromFlowDoc,
  type CompactStageFlowModel,
} from './stageFlowModel.js';

export interface SelectedSubflowNode {
  readonly planNodeId: PlanNodeId;
  readonly workId?: WorkId;
  readonly nodeId: string;
}

export interface PlanTopologyCanvasProps {
  readonly runs: readonly RunSummary[];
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
  readonly onMaterialOpen?: (m: CanvasMaterialNode) => void;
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
  readonly onClearMultiSelection?: () => void;
  readonly onConfirmDraftNode?: (nodeId: PlanNodeId) => void | Promise<void>;
  readonly onRequestTabCreate?: (
    nodeId: PlanNodeId,
    anchorClient: { readonly x: number; readonly y: number },
  ) => void;
  readonly onDeriveFromSelection?: (
    selectedNodes: readonly PlanNode[],
    selectedMaterials: readonly CanvasMaterialNode[],
    anchorClient: { readonly x: number; readonly y: number },
  ) => void;
  readonly onMergeSelectedBranches?: (
    selectedNodes: readonly PlanNode[],
    anchorClient: { readonly x: number; readonly y: number },
  ) => void;
  readonly onSendSelectionToAssistant?: (briefMarkdown: string) => void;
  readonly canvasActionsRef?: MutableRefObject<{
    readonly layout: () => void;
    readonly fitView: () => void;
    readonly addExtractedMaterial?: (
      draft: ExtractedMaterialDraft,
      anchorClient?: { readonly x: number; readonly y: number },
    ) => CanvasMaterialNode | null;
    readonly undoBlackboard?: () => void;
    readonly deleteSidecarByIds?: (ids: readonly string[]) => void;
    readonly sendSidecarToAssistant?: (ids: readonly string[]) => void;
    readonly createAnnotationAt?: (clientPos: { readonly x: number; readonly y: number }) => void;
    readonly updateAnnotationById?: (annotationId: string, patch: AnnotationPatch) => void;
    readonly flowPositionFromClient?: (
      clientX: number,
      clientY: number,
    ) => { readonly x: number; readonly y: number };
    readonly screenPosForNodeRight?: (nodeId: string) => { readonly x: number; readonly y: number };
    readonly replaceMaterial?: (m: CanvasMaterialNode) => void;
    readonly getMaterialById?: (materialId: string) => CanvasMaterialNode | undefined;
    readonly findFreePositionNear?: (desired: {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    }) => { readonly x: number; readonly y: number };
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
  readonly headerHeight: number;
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
  root: '规划',
  work: '轻度流',
  run: '对话',
  planner: '规划任务',
  branch_fork: '拉出分支',
  branch_merge: '合回分支',
  lock_acquire: '申请资源锁',
  lock_release: '释放资源锁',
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
  return { width: 260, height: 154 };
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
  if (node.inlineFlow)
    return {
      workState: null,
      nodes: node.inlineFlow.nodes,
      edges: node.inlineFlow.edges,
      isBlueprintPreview: true,
    };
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
  headerHeight = SUBFLOW_HEADER_H,
): SubflowLayoutSnapshot {
  const effectiveHeaderH = Math.max(SUBFLOW_HEADER_H, headerHeight);
  if (subGraph.nodes.length === 0) {
    return {
      planNodeId,
      headerHeight: effectiveHeaderH,
      containerWidth: 380,
      containerHeight: Math.max(210, Math.ceil(effectiveHeaderH + SUBFLOW_PAD_TOP + 90 + SUBFLOW_PAD_BOTTOM)),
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
    headerHeight: effectiveHeaderH,
    containerWidth: Math.max(380, Math.ceil(bw + SUBFLOW_PAD_X * 2)),
    containerHeight: Math.max(210, Math.ceil(effectiveHeaderH + SUBFLOW_PAD_TOP + bh + SUBFLOW_PAD_BOTTOM)),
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
  readonly hasOutgoingEdges?: boolean;
  readonly onSubflowHeaderHeightChange?: (nodeId: string, height: number) => void;
  readonly subflowNodeCount: number;
  readonly isBlueprintPreview: boolean;
  readonly secondLineMeta?: NodeSecondLineMeta;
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
  readonly secondLineMeta?: NodeSecondLineMeta;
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

type AnyPlanCanvasNodeData = PlanRfNodeData | SubflowRfNodeData | SubflowMergeRfNodeData | MaterialRfNodeData;

interface PlanRfEdgeData extends Record<string, unknown> {
  readonly route?: EdgeRoute | undefined;
  readonly renderEdge?: PlanRenderEdge;
  readonly isBack?: boolean;
  readonly label?: string;
  readonly obstacles?: readonly CanvasRect[];
  readonly isDimmed?: boolean;
  readonly isFlowing?: boolean;
}

function CanvasPreview({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!text || !el || expanded) return;
    const measure = () => setOverflow(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, expanded]);
  return (
    <div className="canvas-preview">
      <div ref={ref} className={expanded ? 'nowheel nodrag nopan canvas-preview-full' : 'plan-run-preview'}>
        {text}
      </div>
      {(overflow || expanded) && (
        <button
          type="button"
          className="canvas-preview-toggle nodrag nopan"
          aria-expanded={expanded}
          onClick={(e) => {
            e.stopPropagation();
            setExpanded(!expanded);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          {expanded ? '收起' : '展开全文'}
        </button>
      )}
    </div>
  );
}

function CanvasNodeSecondLine({ meta }: { readonly meta: NodeSecondLineMeta }) {
  const isActivelyRunning = Boolean(meta.timing && meta.timing.activeSegmentStartedAtMs !== null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!isActivelyRunning) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1_000);
    return () => window.clearInterval(id);
  }, [isActivelyRunning]);

  const durationMs = meta.hasDurationData
    ? resolveEffectiveActiveDurationMs(
        {
          ...(meta.activeDurationMs !== undefined ? { activeDurationMs: meta.activeDurationMs } : {}),
          ...(meta.timing !== undefined ? { timing: meta.timing } : {}),
        },
        isActivelyRunning ? nowMs : Date.now(),
      )
    : undefined;

  const durationText =
    durationMs !== undefined && meta.hasDurationData ? formatActiveDuration(durationMs) : '—';

  return (
    <div className="canvas-usage mono" data-testid="canvas-node-second-line">
      <span className="canvas-usage-agent" title={meta.modelTooltip}>
        {meta.agentAlias}
      </span>
      <span className="canvas-usage-sep" aria-hidden="true">
        {' · '}
      </span>
      <span className="canvas-usage-tokens" title={meta.tokenTooltip}>
        {meta.tokenText}
      </span>
      <span className="canvas-usage-sep" aria-hidden="true">
        {' · '}
      </span>
      <span
        className="canvas-usage-duration"
        title={meta.hasDurationData ? `有效执行时长 ${durationText}` : '尚无执行时长记录'}
      >
        {durationText}
      </span>
    </div>
  );
}

function StagePreview({
  flow,
  nodeId,
  workId,
}: {
  flow: CompactStageFlowModel;
  nodeId: string;
  workId: string | undefined;
}) {
  const [history, setHistory] = useState(false);
  const items = history ? [...flow.historyItems, ...flow.activeItems] : flow.activeItems;
  const labels = {
    done: '完成',
    running: '执行中',
    gate: '待确认',
    conflict: '失败',
    rejected: '已取消',
    pending: '待执行',
  };
  return (
    <fieldset
      className="canvas-stage-list nodrag nopan nowheel"
      data-testid={`work-stage-flow-${nodeId}`}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      aria-label="阶段进度"
    >
      {flow.historyItems.length > 0 && (
        <button
          type="button"
          className="canvas-history"
          aria-expanded={history}
          onClick={() => setHistory(!history)}
        >
          {history ? '收起' : '展开'}前 {flow.historyItems.length} 个阶段
        </button>
      )}
      {items.map((item, index) => (
        <div className="canvas-stage-line" key={item.kind === 'step' ? item.step.id : item.id}>
          <span className="mono muted">
            {String(index + 1 + (history ? 0 : flow.historyItems.length)).padStart(2, '0')}
          </span>
          <div>
            {item.kind === 'parallel' && <small className="muted">并行 · {item.branches.length} 项</small>}
            {(item.kind === 'step' ? [item.step] : item.branches).map((step) => (
              <div
                className="canvas-stage-step"
                data-cm-type="plan-subnode"
                data-cm-plan-node-id={nodeId}
                data-cm-work-id={workId}
                data-cm-node-id={step.id}
                key={step.id}
              >
                <span>{step.label}</span>
                <small data-state={step.status}>{labels[step.status]}</small>
              </div>
            ))}
          </div>
        </div>
      ))}
    </fieldset>
  );
}

function PlanTopologyRfNode({ data, selected }: NodeProps<Node<PlanRfNodeData>>) {
  const {
    node,
    isExpanded,
    containerWidth,
    containerHeight,
    hasOutgoingEdges = false,
    onSubflowHeaderHeightChange,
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
    isDimmed = false,
    pendingGates = [],
    onConfirmDraftNode,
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
  const cardRef = useRef<HTMLDivElement | null>(null);
  const subflowHeaderRef = useRef<HTMLDivElement | null>(null);
  const lastMeasuredSizeRef = useRef<{ width: number; height: number } | null>(null);
  const [conflictMenuOpen, setConflictMenuOpen] = useState(false);
  const [mergeActionBusy, setMergeActionBusy] = useState(false);
  const [confirmDraftBusy, setConfirmDraftBusy] = useState(false);
  const [stagesOpen, setStagesOpen] = useState(false);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      updateNodeInternals(node.id);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [node.id, updateNodeInternals]);

  useEffect(() => {
    const el = cardRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let rafId: number | null = null;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      const nextW = Math.round(entry?.contentRect.width ?? el.offsetWidth);
      const nextH = Math.round(entry?.contentRect.height ?? el.offsetHeight);
      const prev = lastMeasuredSizeRef.current;
      if (prev && prev.width === nextW && prev.height === nextH) return;
      lastMeasuredSizeRef.current = { width: nextW, height: nextH };
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        updateNodeInternals(node.id);
      });
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [node.id, updateNodeInternals]);

  useEffect(() => {
    if (!isExpanded || node.kind !== 'work' || !onSubflowHeaderHeightChange) return;
    const el = subflowHeaderRef.current;
    if (!el) return;
    const notify = () => {
      const h = Math.ceil(el.offsetHeight);
      if (h > 0) onSubflowHeaderHeightChange(node.id, h);
    };
    notify();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => notify());
    ro.observe(el);
    return () => ro.disconnect();
  }, [isExpanded, node.kind, node.id, onSubflowHeaderHeightChange]);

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
    ? '草稿预览'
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

  if (node.kind === 'planner') {
    const goal = node.goal?.trim() ?? '';
    const prompt = goal.startsWith('### 引用')
      ? goal.split('\n\n---\n').slice(1).join('\n\n---\n').trim()
      : goal;
    const summary =
      (node.title !== '规划任务' ? node.title.trim() : '') ||
      prompt ||
      (goal ? '根据引用内容规划' : '点击补充规划目标');
    return (
      <div
        ref={cardRef}
        className={`canvas-node-card plan-rf-node plan-planner-square ${node.draft ? 'draft' : ''} ${selected ? 'selected' : ''} ${isChecked ? 'is-multi-selected' : ''} ${isDimmed ? 'is-focus-dimmed' : ''}`}
        data-cm-type="plan-node"
        data-cm-node-id={node.id}
        data-plan-node-id={node.id}
        data-testid={`plan-node-${node.id}`}
        data-kind="planner"
        data-status={node.status}
        data-draft={node.draft ? 'true' : 'false'}
        title={node.goal ? `规划任务：${node.goal}` : '规划任务（点击查看或继续向助理规划）'}
      >
        <Handle type="target" position={Position.Left} id="in" className="plan-rf-handle" />
        <div className="plan-planner-square-inner">
          <span className={`plan-status-dot st-${statusTone}`} aria-hidden="true" />
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path
              d="M8 1.5l1.6 3.7L13.5 6.8l-3.9 1.6L8 12.1 6.4 8.4 2.5 6.8l3.9-1.6L8 1.5z"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinejoin="round"
            />
          </svg>
          <span>规划任务</span>
          <span className="muted">{statusText}</span>
        </div>
        <strong className="plan-planner-goal">{summary}</strong>
        {shouldRenderPlanOutHandle(node.kind, hasOutgoingEdges) && (
          <Handle type="source" position={Position.Right} id="out" className="plan-rf-handle" />
        )}
      </div>
    );
  }

  const content = canvasContent(node);
  const stages =
    !isExpanded &&
    !isCardCollapsed &&
    node.kind === 'work' &&
    compactStageFlow &&
    (compactStageFlow.historyItems.length || compactStageFlow.activeItems.length)
      ? compactStageFlow
      : null;
  const branch = node.kind === 'branch_fork' || node.kind === 'branch_merge';
  const customBranchTitle =
    branch &&
    ![
      '拉出分支',
      '合回分支',
      node.kind === 'branch_fork' ? `拉出 ${node.branchName}` : `合回 ${node.targetBranch}`,
    ].includes(node.title);

  const isSystemNode =
    node.kind === 'branch_fork' ||
    node.kind === 'branch_merge' ||
    node.kind === 'lock_acquire' ||
    node.kind === 'lock_release';

  return (
    <div
      ref={cardRef}
      className={`canvas-node-card plan-rf-node ${isSystemNode ? 'plan-system-node' : ''} ${isExpanded ? 'is-subflow-container' : ''} ${isCardCollapsed && !isExpanded ? 'is-card-collapsed' : ''} ${node.draft ? 'draft' : ''} ${selected ? 'selected' : ''} ${isChecked ? 'is-multi-selected' : ''} ${hasFoldedPendingGate ? 'has-pending-gate' : ''} ${isDimmed ? 'is-focus-dimmed' : ''}`}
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

      <div
        ref={isExpanded ? subflowHeaderRef : undefined}
        className={isExpanded ? 'plan-subflow-header' : 'plan-rf-node-inner-head'}
      >
        <div className="row plan-node-head-row" style={{ justifyContent: 'space-between', gap: 6 }}>
          <div
            className="row plan-node-head-main"
            style={{ gap: 6, flexWrap: isSystemNode ? 'wrap' : 'nowrap' }}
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
            {node.kind !== 'work' && (
              <span className="canvas-kind">
                <span className={`plan-status-dot st-${statusTone}`} aria-hidden="true" />
                {NODE_KIND_LABELS[node.kind]}
              </span>
            )}
            {node.kind === 'work' && (
              <span className="plan-status-indicator">
                <span className={`plan-status-dot st-${statusTone}`} aria-hidden="true" />
                {!isCardCollapsed && (
                  <span className="plan-status-label" title={node.inlineFlow?.name}>
                    {node.inlineFlow && node.draft
                      ? `临时流草稿 · ${node.inlineFlow.nodes.filter((n) => n.kind === 'task').length} 步`
                      : statusText}
                  </span>
                )}
              </span>
            )}
            {!isCardCollapsed && !branch && (
              <div className="plan-rf-node-title" title={node.title}>
                {node.title}
              </div>
            )}
            {!isCardCollapsed && node.kind === 'work' && !stages && node.stepProgress && (
              <span className="mono muted">{node.stepProgress}</span>
            )}
            {isCardCollapsed && node.kind === 'work' && (
              <span className="plan-work-collapsed-title" title={node.title}>
                {node.title}
              </span>
            )}
            {!isCardCollapsed && node.kind === 'branch_merge' && node.mergeStatus === 'queued' && (
              <span className="pill wait mono">排队合回</span>
            )}
            {!isCardCollapsed && node.kind === 'branch_merge' && node.mergeStatus === 'merging' && (
              <span className="pill wait mono">合回中…</span>
            )}
            {!isCardCollapsed && node.kind === 'branch_merge' && node.mergeStatus === 'conflict' && (
              <span className="pill red mono">合回冲突</span>
            )}
            {!isCardCollapsed && node.kind === 'branch_merge' && node.mergeStatus === 'merged' && (
              <span className="pill green mono">已合回</span>
            )}
            {!isCardCollapsed && node.lockWaitBucket && (
              <span
                className="pill wait mono"
                data-testid={`node-lock-wait-badge-${node.id}`}
                title={node.lockHolderSummary ? `持有方：${node.lockHolderSummary}` : '等待资源锁'}
              >
                等锁{node.lockQueuePosition !== undefined ? ` #${node.lockQueuePosition}` : ''}
              </span>
            )}
            {!isCardCollapsed && node.kind === 'lock_acquire' && (
              <span
                className={`pill mono ${
                  node.released
                    ? ''
                    : node.status === 'waiting'
                      ? 'wait'
                      : node.status === 'completed'
                        ? 'green'
                        : ''
                }`}
                data-testid={`lock-acquire-status-${node.id}`}
              >
                {node.released
                  ? '已释放'
                  : node.status === 'waiting'
                    ? `排队中${node.queuePosition !== undefined ? ` #${node.queuePosition}` : ''}`
                    : node.status === 'completed'
                      ? '已持有'
                      : '待申请'}
              </span>
            )}
            {!isCardCollapsed && node.kind === 'lock_release' && (
              <span className={`pill mono ${node.status === 'completed' ? 'green' : ''}`}>
                {node.status === 'completed' ? '已释放' : '待释放'}
              </span>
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
            {' '}
            {stages && node.kind === 'work' && (
              <button
                type="button"
                className="canvas-stage-toggle nodrag nopan"
                aria-expanded={stagesOpen}
                onClick={(e) => {
                  e.stopPropagation();
                  setStagesOpen((open) => !open);
                }}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                {node.stepProgress} 阶段 {stagesOpen ? '▴' : '▾'}
              </button>
            )}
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

        {stages && stagesOpen && (
          <StagePreview
            flow={stages}
            nodeId={node.id}
            workId={node.kind === 'work' ? node.workId : undefined}
          />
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
        {!isCardCollapsed && !isExpanded && (
          <>
            {(node.kind === 'run' || node.kind === 'work') && data.secondLineMeta && (
              <CanvasNodeSecondLine meta={data.secondLineMeta} />
            )}
            {customBranchTitle && <strong className="plan-planner-goal">{node.title}</strong>}
            {node.kind === 'branch_fork' ? (
              <div className="canvas-branch">
                <span>基于</span>
                <code>{node.baseBranch || '工作区基线'}</code>
                <span>新分支</span>
                <code data-testid={`fork-branch-badge-${node.id}`}>{node.branchName || '自动命名'}</code>
              </div>
            ) : node.kind === 'branch_merge' ? (
              <div className="canvas-branch">
                <span>合入目标</span>
                <code data-testid={`merge-target-badge-${node.id}`}>{node.targetBranch || '上游父分支'}</code>
              </div>
            ) : (
              content && <CanvasPreview text={content} />
            )}
          </>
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

      {shouldRenderPlanOutHandle(node.kind, hasOutgoingEdges) && (
        <Handle type="source" position={Position.Right} id="out" className="plan-rf-handle" />
      )}
    </div>
  );
}

function PlanSubflowRfNode({ data, selected }: NodeProps<Node<SubflowRfNodeData>>) {
  const {
    planNodeId,
    workState,
    innerNode,
    status,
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

      {innerNode.kind === 'task' ? (
        innerNode.executor?.kind === 'sys_op' ? (
          <CanvasPreview text={`${innerNode.executor.op} ${JSON.stringify(innerNode.executor.args)}`} />
        ) : (
          <>
            {data.secondLineMeta && <CanvasNodeSecondLine meta={data.secondLineMeta} />}
            {nodeState?.status === 'completed' && nodeState.output?.summary && (
              <CanvasPreview text={nodeState.output.summary} />
            )}
          </>
        )
      ) : (
        <div className="lf-node-sub">{agentLabel}</div>
      )}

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
  const isSourceRef = edgeKind === 'source_ref';
  const isBack = Boolean(data?.isBack);
  const isDimmed = Boolean(data?.isDimmed);
  const isFlowing = Boolean(data?.isFlowing);
  const labelText =
    data?.label ??
    (edgeKind === 'source_ref'
      ? '引用'
      : edgeKind === 'wait_blocks'
        ? '阻塞'
        : edgeKind === 'join'
          ? '汇合'
          : edgeKind === 'land'
            ? '合入'
            : undefined);

  const edgeGroupClass =
    `${isDimmed ? 'is-focus-dimmed' : ''} ${isFlowing ? 'is-flowing-edge' : ''} ${isSourceRef ? 'is-source-ref-edge' : ''}`.trim();

  const [path, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition: sourcePosition ?? Position.Right,
    targetX,
    targetY,
    targetPosition: targetPosition ?? Position.Left,
    curvature: 0.25,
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
      ...(old.dragging ? { position: old.position, dragging: true, selected: old.selected ?? false } : {}),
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
  bbMaterial: PlanMaterialRfNode,
};
const PLAN_EDGE_TYPES = { orthogonal: PlanOrthogonalEdge };

function estimatePlanBoxSize(
  node: PlanNode,
  isExpanded: boolean,
  subLayout?: SubflowLayoutSnapshot | null,
): { width: number; height: number } {
  return estimatePlanNodeDefaultSize(node, {
    isExpanded,
    subflowSize: subLayout ? { width: subLayout.containerWidth, height: subLayout.containerHeight } : null,
  });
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
    if (!internal || !isValidMeasuredNodeBox(m?.width, m?.height) || !m?.width || !m?.height) continue;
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

function collectSubflowMeasured(
  instance: ReactFlowInstance<Node<AnyPlanCanvasNodeData>, Edge<PlanRfEdgeData>> | null,
  planNodeId: string,
  subInputs: readonly GenericGraphNodeInput[],
): Map<string, NodeGeometry> {
  const map = new Map<string, NodeGeometry>();
  if (!instance) return map;
  for (const sn of subInputs) {
    const internal = instance.getInternalNode(subNodeRfId(planNodeId, sn.id));
    const m = internal?.measured;
    if (!internal || !m?.width || !m?.height || m.width < 60 || m.height < 28) continue;
    const hb = internal.internals?.handleBounds;
    const toBox = (
      list?: readonly { id?: string | null; x: number; y: number; width: number; height: number }[] | null,
    ) => (list ?? []).map((h) => ({ id: h.id ?? '', x: h.x, y: h.y, width: h.width, height: h.height }));
    map.set(sn.id, {
      width: m.width,
      height: m.height,
      source: toBox(hb?.source),
      target: toBox(hb?.target),
    });
  }
  return map;
}

export function PlanTopologyCanvas({
  runs,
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
  onMaterialOpen,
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
  onClearMultiSelection,
  onConfirmDraftNode,
  onRequestTabCreate,
  onDeriveFromSelection,
  onMergeSelectedBranches,
  onSendSelectionToAssistant,
  canvasActionsRef,
  onConnectWire,
  onManualPositionsChange,
  onResetManualLayout,
}: PlanTopologyCanvasProps) {
  const rfRef = useRef<ReactFlowInstance<Node<AnyPlanCanvasNodeData>, Edge<PlanRfEdgeData>> | null>(null);
  const runIndex = useMemo(() => {
    const byId = new Map(runs.map((run) => [run.id, run]));
    const byWork = new Map<string, RunSummary[]>();
    for (const run of runs) {
      if (run.origin.kind !== 'work') continue;
      const list = byWork.get(run.origin.workId) ?? [];
      list.push(run);
      byWork.set(run.origin.workId, list);
    }
    return { byId, byWork };
  }, [runs]);
  const [rfNodes, setRfNodes, onRfNodesChange] = useNodesState<Node<AnyPlanCanvasNodeData>>([]);
  const [rfEdges, setRfEdges] = useState<Array<Edge<PlanRfEdgeData>>>([]);
  const [layouting, setLayouting] = useState(false);

  // Blackboard sidecar state (Stickies, Scoped Ink, Work card size/collapse overrides)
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
  const [draftAnnotation, setDraftAnnotation] = useState<CanvasAnnotationRegion | null>(null);
  const [editingAnnotationId, setEditingAnnotationId] = useState<string | null>(null);
  const [selectionAnchor, setSelectionAnchor] = useState<{ x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);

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
    positionsRef.current = {};
    routesRef.current = {};
    lastTopoKeyRef.current = '';
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    setSidecar(planId ? loadCanvasSidecar(planId) : createEmptyCanvasSidecar());
    sidecarUndoRef.current = [];
    setSelectedSidecarIds([]);
    setDraftAnnotation(null);
    setEditingAnnotationId(null);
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

  const totalMultiSelectedCount = multiSelectedIds.length + selectedSidecarIds.length;
  const isMultiSelectActive = totalMultiSelectedCount >= 2;
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const stage = menu?.parentElement;
    if (!isMultiSelectActive || !menu || !stage || !selectionAnchor) return;
    const place = () => {
      const rect = stage.getBoundingClientRect();
      menu.style.left = `${Math.max(4, Math.min(selectionAnchor.x - rect.left + 8, rect.width - menu.offsetWidth - 4))}px`;
      menu.style.top = `${Math.max(4, Math.min(selectionAnchor.y - rect.top + 8, rect.height - menu.offsetHeight - 4))}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(stage);
    observer.observe(menu);
    return () => observer.disconnect();
  }, [selectionAnchor, isMultiSelectActive]);

  const positionsRef = useRef<Record<string, { x: number; y: number }>>({});
  const routesRef = useRef<Record<string, EdgeRoute | undefined>>({});
  const subLayoutsRef = useRef<Map<string, SubflowLayoutSnapshot>>(new Map());
  const subflowHeaderHeightsRef = useRef<Map<string, number>>(new Map());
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
  const visibleIds = useMemo(() => new Set<string>(visibleNodes.map((n) => n.id)), [visibleNodes]);
  const materialIdSet = useMemo(() => new Set(sidecar.materials.map((m) => m.id)), [sidecar.materials]);

  const execEdges = useMemo(
    () =>
      buildPlanRenderEdges(visibleNodes, edges).filter(
        (e) => e.kind !== 'source_ref' && visibleIds.has(e.from) && visibleIds.has(e.to),
      ),
    [visibleNodes, edges, visibleIds],
  );
  const renderEdges = useMemo(
    () =>
      buildPlanRenderEdges(visibleNodes, edges, {
        materialIds: materialIdSet,
      }).filter((e) =>
        e.kind === 'source_ref'
          ? (e.sourceIsMaterial ? materialIdSet.has(e.from) : visibleIds.has(e.from)) && visibleIds.has(e.to)
          : visibleIds.has(e.from) && visibleIds.has(e.to),
      ),
    [visibleNodes, edges, visibleIds, materialIdSet],
  );
  const outgoingNodeIdSet = useMemo(() => new Set(renderEdges.map((e) => e.from)), [renderEdges]);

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
      const headerH = subflowHeaderHeightsRef.current.get(id) ?? SUBFLOW_HEADER_H;
      map.set(id, computeSyncSubflowLayout(id, sub, Boolean(expandedMergeTailById.get(id)), headerH));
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
          sourceHandleIds: shouldRenderPlanOutHandle(n.kind, outgoingNodeIdSet.has(n.id)) ? ['out'] : [],
          targetHandleIds: n.kind === 'root' ? [] : ['in'],
        };
      });
      const gEdges: GenericGraphEdgeInput[] = execEdges.map((e) => ({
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
    [visibleNodes, execEdges, expandedIdSet, outgoingNodeIdSet],
  );

  const topologyKey = useMemo(() => {
    const np = visibleNodes
      .map((n) => `${n.id}:${n.kind}:${expandedIdSet.has(n.id) ? 'exp' : 'col'}`)
      .join(',');
    const ep = execEdges.map((e) => `${e.id}:${e.from}->${e.to}`).join(',');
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
    execEdges,
    expandedIdSet,
    expandedWorkNodes,
    expandedSubGraphsById,
    expandedMergeTailById,
  ]);

  const rfNodesRef = useRef(rfNodes);
  rfNodesRef.current = rfNodes;

  const manualPositionsRef = useRef(manualPositions);
  manualPositionsRef.current = manualPositions;

  const handleToggleCardCollapsed = useCallback(
    (nodeId: string) => {
      updateSidecar(
        (prevSc) => ({
          ...prevSc,
          workOverrides: {
            ...prevSc.workOverrides,
            [nodeId]: {
              ...prevSc.workOverrides[nodeId],
              collapsed: !prevSc.workOverrides[nodeId]?.collapsed,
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

  const handleUpdateMaterialTitle = useCallback(
    (materialId: string, title: string) => {
      updateSidecar((prev) => updateMaterialTitleInSidecar(prev, materialId, title), true);
    },
    [updateSidecar],
  );

  const handleSubflowHeaderHeightChange = useCallback((nodeId: string, height: number) => {
    const nextH = Math.max(SUBFLOW_HEADER_H, Math.ceil(height));
    const prevH = subflowHeaderHeightsRef.current.get(nodeId) ?? SUBFLOW_HEADER_H;
    if (Math.abs(nextH - prevH) <= 2) return;
    subflowHeaderHeightsRef.current.set(nodeId, nextH);
    void runElkLayoutRef.current(false, false);
  }, []);

  const buildRfElements = useCallback(
    (
      posMap: Readonly<Record<string, { readonly x: number; readonly y: number }>>,
      routeMap: Readonly<Record<string, EdgeRoute | undefined>>,
      subSnapMap: ReadonlyMap<string, SubflowLayoutSnapshot>,
      opts?: { readonly ignoreManual?: boolean },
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

      // Compute Focus Dimming neighborhood
      const focusConnectedIds = new Set<string>();
      if (hoveredNodeId) {
        focusConnectedIds.add(hoveredNodeId);
        for (const re of renderEdges) {
          if (re.from === hoveredNodeId) focusConnectedIds.add(re.to);
          if (re.to === hoveredNodeId) focusConnectedIds.add(re.from);
        }
      }

      const materialNodesOut: Array<Node<AnyPlanCanvasNodeData>> = [];
      const planNodesOut: Array<Node<AnyPlanCanvasNodeData>> = [];
      const subNodesOut: Array<Node<AnyPlanCanvasNodeData>> = [];
      const containerPosById = new Map<string, { readonly x: number; readonly y: number }>();
      const visibleRectsById = new Map<string, CanvasRect>();
      const measuredById = new Map(rfNodesRef.current.map((n) => [n.id, n]));

      for (const material of sidecar.materials) {
        materialNodesOut.push({
          id: material.id,
          type: 'bbMaterial',
          position: { x: material.x, y: material.y },
          selected: selectedSidecarIds.includes(material.id),
          draggable: isCanvasNodeDraggable(effectiveBbTool),
          zIndex: 5,
          data: {
            kindTag: 'bbMaterial',
            material,
            isChecked: selectedSidecarIds.includes(material.id),
            isMultiSelectActive,
            isDimmed: Boolean(hoveredNodeId && !focusConnectedIds.has(material.id)),
            onUpdateMaterialTitle: handleUpdateMaterialTitle,
          },
        });
        visibleRectsById.set(material.id, {
          x: material.x,
          y: material.y,
          width: measuredById.get(material.id)?.measured?.width ?? material.width,
          height: measuredById.get(material.id)?.measured?.height ?? material.height,
        });
      }

      for (const node of visibleNodes) {
        const isExpanded = node.kind === 'work' && expandedIdSet.has(node.id);
        const subSnap = isExpanded ? (subSnapMap.get(node.id) ?? null) : null;
        const subGraph = isExpanded ? (expandedSubGraphsById.get(node.id) ?? null) : null;
        const customPos = opts?.ignoreManual ? undefined : manualPositions[node.id];
        const pos = customPos ?? posMap[node.id] ?? syncFallback[node.id] ?? { x: 36, y: 36 };
        containerPosById.set(node.id, pos);
        const workOv = sidecar.workOverrides[node.id];
        const measuredNode = measuredById.get(node.id);
        const resolvedSize = resolvePlanNodeRectSize(node, {
          isExpanded,
          isCollapsed: Boolean(workOv?.collapsed),
          subflowSize:
            isExpanded && subSnap ? { width: subSnap.containerWidth, height: subSnap.containerHeight } : null,
          overrideWidth: workOv?.width,
          overrideHeight: workOv?.height,
          measuredWidth: measuredNode?.measured?.width,
          measuredHeight: measuredNode?.measured?.height,
        });
        visibleRectsById.set(node.id, {
          x: pos.x,
          y: pos.y,
          width: resolvedSize.width,
          height: resolvedSize.height,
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
        let compactStageFlow: CompactStageFlowModel | null = null;
        if (workStateForNode) {
          compactStageFlow = buildCompactStageFlow(workStateForNode);
        } else if (node.kind === 'work' && node.inlineFlow) {
          compactStageFlow = buildCompactStageFlowFromFlowDoc(node.inlineFlow);
        } else if (node.kind === 'work' && node.flowId) {
          const flowEntry = flows.find((f) => f.id === node.flowId && f.status === 'valid');
          const doc = flowEntry ? parseFlowDocumentSafe(flowEntry.rawJson) : null;
          if (doc) {
            compactStageFlow = buildCompactStageFlowFromFlowDoc(doc);
          }
        }

        const linkedRun = node.kind === 'run' && node.runId ? runIndex.byId.get(node.runId) : undefined;
        let secondLineMeta: NodeSecondLineMeta | undefined;
        const isNodeTerminal =
          node.status === 'completed' || node.status === 'failed' || node.status === 'cancelled';
        if (node.kind === 'run') {
          const runAgentId =
            node.agentId ?? (linkedRun?.origin.kind === 'chat' ? linkedRun.origin.agentId : undefined);
          const runAgent = runAgentId ? agentById.get(runAgentId) : undefined;
          secondLineMeta = buildNodeSecondLineMeta({
            agentNames: [runAgent?.config?.name ?? runAgentId],
            models: [runAgent?.config?.model ?? runAgent?.config?.rawModel ?? runAgent?.config?.modelAlias],
            runs: linkedRun ? [linkedRun] : [],
            ...(linkedRun?.timing !== undefined ? { timing: linkedRun.timing } : {}),
            ...(linkedRun?.activeDurationMs !== undefined
              ? { activeDurationMs: linkedRun.activeDurationMs }
              : {}),
            isTerminal: isNodeTerminal,
          });
        } else if (node.kind === 'work') {
          const workRuns = node.workId ? (runIndex.byWork.get(node.workId) ?? []) : [];
          const flowEntry = node.flowId
            ? flows.find((f) => f.id === node.flowId && f.status === 'valid')
            : undefined;
          const flowDoc =
            node.inlineFlow ??
            (!workStateForNode && flowEntry ? parseFlowDocumentSafe(flowEntry.rawJson) : null);
          const flowTaskNodes = workStateForNode ? workStateForNode.plan.nodes : (flowDoc?.nodes ?? []);
          const workAgentRefs = node.agentId
            ? [node.agentId]
            : flowTaskNodes
                .filter((n) => n.kind === 'task' && n.executor?.kind === 'agent')
                .map((n) => (n.executor?.kind === 'agent' ? n.executor.agentRef : undefined));
          const workAgentNames = workAgentRefs.map((ref) =>
            ref ? (agentById.get(ref)?.config?.name ?? ref) : undefined,
          );
          const workModels = workAgentRefs.map((ref) => {
            if (!ref) return undefined;
            const frozen = workStateForNode?.definitions.agents[ref];
            const catalog = agentById.get(ref)?.config;
            return frozen?.model ?? catalog?.model ?? catalog?.rawModel ?? catalog?.modelAlias;
          });
          secondLineMeta = buildNodeSecondLineMeta({
            agentNames: workAgentNames,
            models: workModels,
            runs: workRuns,
            ...(workStateForNode?.timing !== undefined ? { timing: workStateForNode.timing } : {}),
            isTerminal: isNodeTerminal,
          });
        }
        planNodesOut.push({
          id: node.id,
          type: 'planNode',
          position: { x: pos.x, y: pos.y },
          selected: isMultiSelectActive
            ? multiSelectedIds.includes(node.id)
            : selectedNodeId === node.id && !selectedSubNode,
          draggable: isCanvasNodeDraggable(effectiveBbTool),
          zIndex: isExpanded ? 1 : 4,
          data: {
            kindTag: 'planNode',
            node,
            isExpanded,
            ...(isExpanded && subSnap
              ? { containerWidth: subSnap.containerWidth, containerHeight: subSnap.containerHeight }
              : {}),
            hasOutgoingEdges: outgoingNodeIdSet.has(node.id),
            onSubflowHeaderHeightChange: handleSubflowHeaderHeightChange,
            subflowNodeCount: isExpanded && subGraph ? subGraph.nodes.length : 0,
            isBlueprintPreview: isExpanded && Boolean(subGraph?.isBlueprintPreview),
            ...(secondLineMeta !== undefined ? { secondLineMeta } : {}),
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
      for (const re of renderEdges) {
        const mappedSource = re.from;
        const mappedTarget = re.to;
        const isSourceRef = re.kind === 'source_ref';
        const isRerouted = false;
        const isWaitEdge = re.kind === 'wait' || re.kind === 'wait_blocks';
        const isSelected =
          !isSourceRef &&
          selectedNodeId !== null &&
          (mappedSource === selectedNodeId || mappedTarget === selectedNodeId);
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
        const linePattern = resolvePlanEdgeLinePattern({
          kind: re.kind,
          targetStatus: targetNode?.status,
          targetDraft: targetNode?.draft,
          targetEffectiveMergeStatus,
          dashed: re.dashed,
        });
        const isFlowing = linePattern === 'flowing_dashed';
        const isDimmed = Boolean(
          !isSourceRef && hoveredNodeId && mappedSource !== hoveredNodeId && mappedTarget !== hoveredNodeId,
        );
        const stroke = isSourceRef
          ? 'var(--accent-info, #38bdf8)'
          : isSelected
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
        const route = isRerouted || isSourceRef ? undefined : routeMap[re.id];
        const obstacles: CanvasRect[] = [];
        for (const [rid, rect] of visibleRectsById) {
          if (rid !== mappedSource && rid !== mappedTarget) obstacles.push(rect);
        }
        nextEdges.push({
          id: isRerouted ? `${re.id}::${mappedSource}->${mappedTarget}` : re.id,
          source: mappedSource,
          sourceHandle: isSourceRef && re.sourceIsMaterial ? 'ref-out' : 'out',
          target: mappedTarget,
          targetHandle: 'in',
          type: 'orthogonal',
          zIndex: 0,
          animated: isSourceRef ? false : flowState.animated,
          markerEnd: {
            type: MarkerType.ArrowClosed,
            width: isSourceRef ? 11 : 14,
            height: isSourceRef ? 11 : 14,
            color: stroke,
          },
          style: {
            stroke,
            strokeWidth: isSourceRef ? 1.75 : isSelected ? 2.6 : 2,
            ...(linePattern === 'source_ref'
              ? { strokeDasharray: '2 5', strokeLinecap: 'round' as const }
              : linePattern === 'static_dashed'
                ? { strokeDasharray: '6 6' }
                : {}),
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
        const subflowHeaderH = subSnap.headerHeight;
        const offsetX = containerPos.x + SUBFLOW_PAD_X;
        const offsetY = containerPos.y + subflowHeaderH + SUBFLOW_PAD_TOP;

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

          const subRuns =
            innerNode.kind === 'task' && innerNode.executor?.kind !== 'sys_op'
              ? (runIndex.byWork.get(subGraph.workState?.id ?? '') ?? []).filter(
                  (r) => r.origin.kind === 'work' && r.origin.nodeId === innerNode.id,
                )
              : [];
          let subFallbackTiming: ActiveTimingState | undefined;
          if (subRuns.length === 0 && rt) {
            const historyMs = rt.history.reduce(
              (acc, h) => acc + Math.max(0, h.endedAtMs - h.startedAtMs),
              0,
            );
            if (rt.status === 'running' && !rt.awaitingPermission) {
              subFallbackTiming = {
                accumulatedActiveMs: historyMs,
                activeSegmentStartedAtMs: rt.startedAtMs,
              };
            } else if (historyMs > 0) {
              subFallbackTiming = {
                accumulatedActiveMs: historyMs,
                activeSegmentStartedAtMs: null,
              };
            }
          }
          const subSecondLineMeta =
            innerNode.kind === 'task' && innerNode.executor?.kind !== 'sys_op'
              ? buildNodeSecondLineMeta({
                  agentNames: [agentLabel],
                  models: [
                    agentRef
                      ? (ws?.definitions.agents[agentRef]?.model ??
                        agentEntry?.config?.model ??
                        agentEntry?.config?.rawModel ??
                        agentEntry?.config?.modelAlias)
                      : undefined,
                  ],
                  runs: subRuns,
                  ...(subFallbackTiming !== undefined ? { timing: subFallbackTiming } : {}),
                  isTerminal: status === 'completed' || status === 'failed' || status === 'cancelled',
                })
              : undefined;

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
              y: subflowHeaderH + SUBFLOW_PAD_TOP + innerPos.y,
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
              ...(subSecondLineMeta !== undefined ? { secondLineMeta: subSecondLineMeta } : {}),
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
              y: subflowHeaderH + SUBFLOW_PAD_TOP + mergePos.y,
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

      for (const m of sidecar.materials) {
        const src = m.source.planNodeId;
        if (src && visibleRectsById.has(src))
          nextEdges.push({
            id: `origin-${m.id}`,
            source: src,
            target: m.id,
            sourceHandle: 'out',
            targetHandle: 'in',
            type: 'default',
            selectable: false,
            style: { stroke: 'var(--accent)', strokeDasharray: '2 5', strokeWidth: 1.5 },
          });
      }
      return { nextNodes: [...planNodesOut, ...materialNodesOut, ...subNodesOut], nextEdges };
    },
    [
      buildOuterInputs,
      renderEdges,
      nodes,
      edges,
      visibleNodes,
      expandedIdSet,
      expandedWorkNodes,
      expandedSubGraphsById,
      expandedMergeTailById,
      manualPositions,
      selectedNodeId,
      selectedSubNode,
      multiSelectedIds,
      selectedSidecarIds,
      isMultiSelectActive,
      hoveredNodeId,
      runIndex,
      workStatesById,
      flows,
      sidecar,
      effectiveBbTool,
      handleToggleCardCollapsed,
      handleResizeCard,
      handleUpdateMaterialTitle,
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
      outgoingNodeIdSet,
      handleSubflowHeaderHeightChange,
      agentById,
      stableApproveSubGate,
      stableRejectSubGate,
    ],
  );

  const runElkLayout = useCallback(
    async (fitAfter = true, forceReset = false) => {
      const seq = ++layoutSeqRef.current;
      setLayouting(true);
      try {
        const nextSubSnaps = new Map<string, SubflowLayoutSnapshot>();
        const entries = [...expandedSubGraphsById.entries()];
        const computedSnaps = await Promise.all(
          entries.map(async ([nodeId, subGraph]): Promise<readonly [string, SubflowLayoutSnapshot]> => {
            const includeMerge = Boolean(expandedMergeTailById.get(nodeId));
            const headerH = Math.max(
              SUBFLOW_HEADER_H,
              subflowHeaderHeightsRef.current.get(nodeId) ?? SUBFLOW_HEADER_H,
            );
            if (subGraph.nodes.length > 0) {
              const { gNodes, gEdges } = buildSubflowInputs(subGraph, includeMerge);
              const subMeasured = collectSubflowMeasured(rfRef.current, nodeId, gNodes);
              const subLaid = await layoutGenericGraphWithElk(gNodes, gEdges, getPlanElk(), {
                origin: 0,
                layoutOptions: SUBFLOW_ELK_OPTIONS,
                measured: subMeasured,
                measureLabel: estimateLabelSize,
              });
              const bw = subLaid.bounds?.width ?? 320;
              const bh = subLaid.bounds?.height ?? 120;
              return [
                nodeId,
                {
                  planNodeId: nodeId,
                  headerHeight: headerH,
                  containerWidth: Math.max(380, Math.ceil(bw + SUBFLOW_PAD_X * 2)),
                  containerHeight: Math.max(
                    210,
                    Math.ceil(headerH + SUBFLOW_PAD_TOP + bh + SUBFLOW_PAD_BOTTOM),
                  ),
                  positions: subLaid.positions,
                  routes: subLaid.routes,
                },
              ];
            }
            return [nodeId, computeSyncSubflowLayout(nodeId, subGraph, includeMerge, headerH)];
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

        const measuredById = new Map(rfNodesRef.current.map((n) => [n.id, n]));
        const nodeSizes: Record<string, { readonly width: number; readonly height: number }> = {};
        for (const gn of outerInputs.gNodes) {
          const m = measured.get(gn.id);
          nodeSizes[gn.id] = {
            width: Math.max(m?.width ?? 0, gn.defaultWidth ?? 328),
            height: Math.max(m?.height ?? 0, gn.defaultHeight ?? 148),
          };
        }
        const materialRects: CanvasRect[] = sidecarRef.current.materials.map((m) => {
          const measured = measuredById.get(m.id);
          return {
            x: m.x,
            y: m.y,
            width: measured?.measured?.width ?? m.width,
            height: measured?.measured?.height ?? m.height,
          };
        });
        const finalPositions = reconcilePlanNodePositions({
          nodeIds: outerInputs.gNodes.map((n) => n.id),
          elkPositions: laid.positions,
          prevPositions: positionsRef.current,
          manualPositions: manualPositionsRef.current,
          nodeSizes,
          materialRects,
          forceReset,
          gap: 48,
        });

        const nextRoutes: Record<string, EdgeRoute | undefined> = {};
        for (const ge of outerInputs.gEdges) {
          const srcMoved =
            finalPositions[ge.source]?.x !== laid.positions[ge.source]?.x ||
            finalPositions[ge.source]?.y !== laid.positions[ge.source]?.y;
          const tgtMoved =
            finalPositions[ge.target]?.x !== laid.positions[ge.target]?.x ||
            finalPositions[ge.target]?.y !== laid.positions[ge.target]?.y;
          if (!srcMoved && !tgtMoved && laid.routes[ge.id]) {
            nextRoutes[ge.id] = laid.routes[ge.id];
          }
        }

        positionsRef.current = finalPositions;
        routesRef.current = nextRoutes;
        const { nextNodes, nextEdges } = buildRfElements(finalPositions, nextRoutes, nextSubSnaps, {
          ignoreManual: forceReset,
        });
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
        positionsRef.current = {};
        onResetManualLayout();
        void runElkLayoutRef.current(true, true);
      },
      fitView: () => {
        rfRef.current?.fitView({ padding: 0.14, maxZoom: 1.05, duration: 160 });
      },
      addExtractedMaterial: (
        draft: ExtractedMaterialDraft,
        anchorClient?: { readonly x: number; readonly y: number },
      ) => {
        const cx = anchorClient?.x ?? window.innerWidth * 0.42;
        const cy = anchorClient?.y ?? window.innerHeight * 0.42;
        const pt = rfRef.current?.screenToFlowPosition({ x: cx, y: cy }) ?? { x: 120, y: 120 };
        const materialId = `mat-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const prevSidecar = sidecarRef.current;
        const added = addMaterialInSidecar(prevSidecar, {
          id: materialId,
          x: pt.x,
          y: pt.y,
          draft,
        });
        const createdMaterial = added.materials.find((m) => m.id === materialId);
        if (!createdMaterial) {
          updateSidecar(() => added, true);
          return null;
        }
        const measuredById = new Map(rfNodesRef.current.map((n) => [n.id, n]));
        const curPos = { ...positionsRef.current, ...manualPositions };
        const existingObstacles: CanvasRect[] = [];
        for (const n of visibleNodes) {
          const pos = curPos[n.id];
          if (!pos) continue;
          const m = measuredById.get(n.id);
          const ov = prevSidecar.workOverrides[n.id];
          const isExp = n.kind === 'work' && expandedIdSet.has(n.id);
          const subSnap = isExp ? (subLayoutsRef.current.get(n.id) ?? null) : null;
          const sz = resolvePlanNodeRectSize(n, {
            isExpanded: isExp,
            isCollapsed: Boolean(ov?.collapsed),
            subflowSize: subSnap ? { width: subSnap.containerWidth, height: subSnap.containerHeight } : null,
            overrideWidth: ov?.width,
            overrideHeight: ov?.height,
            measuredWidth: m?.measured?.width,
            measuredHeight: m?.measured?.height,
          });
          existingObstacles.push({
            x: pos.x,
            y: pos.y,
            width: sz.width,
            height: sz.height,
          });
        }
        for (const mat of prevSidecar.materials) {
          const m = measuredById.get(mat.id);
          existingObstacles.push({
            x: mat.x,
            y: mat.y,
            width: m?.measured?.width ?? mat.width,
            height: m?.measured?.height ?? mat.height,
          });
        }
        const placed = findNonOverlapPositionForNewItem({
          id: materialId,
          desired: {
            x: createdMaterial.x,
            y: createdMaterial.y,
            width: createdMaterial.width,
            height: createdMaterial.height,
          },
          existingObstacles,
        });
        const finalMaterial: CanvasMaterialNode = {
          ...createdMaterial,
          x: placed.x,
          y: placed.y,
        };
        const nextSidecar: PlanCanvasSidecarState = {
          ...added,
          materials: added.materials.map((m) => (m.id === materialId ? finalMaterial : m)),
        };
        updateSidecar(() => nextSidecar, true);
        return finalMaterial;
      },
      undoBlackboard: handleUndoBlackboard,
      deleteSidecarByIds: (ids: readonly string[]) => handleDeleteSelectedSidecar(ids),
      createAnnotationAt: (clientPos) => {
        const flowPos = rfRef.current?.screenToFlowPosition({ x: clientPos.x, y: clientPos.y }) ?? {
          x: 160,
          y: 160,
        };
        const annoId = `anno-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const region = createAnnotationRegion({
          id: annoId,
          x: flowPos.x,
          y: flowPos.y,
        });
        updateSidecar((prev) => addAnnotationInSidecar(prev, region), true);
        onClearMultiSelection?.();
        onSelectSubNode?.(null);
        onSelectNode(null);
        setSelectedSidecarIds([annoId]);
        setEditingAnnotationId(annoId);
      },
      updateAnnotationById: (annotationId, patch) => {
        updateSidecar((prev) => updateAnnotationInSidecar(prev, annotationId, patch), true);
      },
      flowPositionFromClient: (clientX: number, clientY: number) =>
        rfRef.current?.screenToFlowPosition({ x: clientX, y: clientY }) ?? { x: 160, y: 160 },
      screenPosForNodeRight: (nodeId: string) => {
        const el = document.querySelector(`[data-plan-node-id="${nodeId}"]`);
        if (el) {
          const r = el.getBoundingClientRect();
          return { x: Math.round(r.right + 14), y: Math.round(r.top + Math.min(20, r.height / 2 - 20)) };
        }
        const pos = positionsRef.current[nodeId] ?? { x: 120, y: 120 };
        const screen = rfRef.current?.flowToScreenPosition({ x: pos.x + 280, y: pos.y });
        return screen ?? { x: window.innerWidth * 0.45, y: window.innerHeight * 0.38 };
      },
      replaceMaterial: (material) =>
        updateSidecar(
          (prev) => ({
            ...prev,
            materials: prev.materials.map((m) => (m.id === material.id ? material : m)),
          }),
          true,
        ),
      getMaterialById: (materialId: string) => sidecarRef.current.materials.find((m) => m.id === materialId),
      findFreePositionNear: (desired) => {
        const prevSidecar = sidecarRef.current;
        const measuredById = new Map(rfNodesRef.current.map((n) => [n.id, n]));
        const curPos = { ...positionsRef.current, ...manualPositions };
        const existingObstacles: CanvasRect[] = [];
        for (const n of visibleNodes) {
          const pos = curPos[n.id];
          if (!pos) continue;
          const m = measuredById.get(n.id);
          const ov = prevSidecar.workOverrides[n.id];
          const isExp = n.kind === 'work' && expandedIdSet.has(n.id);
          const subSnap = isExp ? (subLayoutsRef.current.get(n.id) ?? null) : null;
          const sz = resolvePlanNodeRectSize(n, {
            isExpanded: isExp,
            isCollapsed: Boolean(ov?.collapsed),
            subflowSize: subSnap ? { width: subSnap.containerWidth, height: subSnap.containerHeight } : null,
            overrideWidth: ov?.width,
            overrideHeight: ov?.height,
            measuredWidth: m?.measured?.width,
            measuredHeight: m?.measured?.height,
          });
          existingObstacles.push({ x: pos.x, y: pos.y, width: sz.width, height: sz.height });
        }
        for (const mat of prevSidecar.materials) {
          const m = measuredById.get(mat.id);
          existingObstacles.push({
            x: mat.x,
            y: mat.y,
            width: m?.measured?.width ?? mat.width,
            height: m?.measured?.height ?? mat.height,
          });
        }
        return findNonOverlapPositionForNewItem({
          id: '__qc_new__',
          desired,
          existingObstacles,
        });
      },
      sendSidecarToAssistant: (ids: readonly string[]) => {
        if (!onSendSelectionToAssistant) return;
        const sc = sidecarRef.current;
        const idSet = new Set(ids);
        const brief = buildAssistantBriefFromSelection({
          selectedMaterials: sc.materials.filter((m) => idSet.has(m.id)),
          selectedNodes: nodes.filter((n) => idSet.has(n.id)),
        });
        onSendSelectionToAssistant(brief);
      },
    };
    return () => {
      canvasActionsRef.current = null;
    };
  }, [
    canvasActionsRef,
    manualPositions,
    onResetManualLayout,
    updateSidecar,
    handleUndoBlackboard,
    handleDeleteSelectedSidecar,
    onClearMultiSelection,
    onSelectSubNode,
    onSelectNode,
    onSendSelectionToAssistant,
    nodes,
    visibleNodes,
    expandedIdSet,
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
      const initial = !lastTopoKeyRef.current;
      lastTopoKeyRef.current = topologyKey;
      void runElkLayoutRef.current(initial);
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
    (
      _ev: unknown,
      draggedNode?: Node<AnyPlanCanvasNodeData>,
      draggedNodes?: Array<Node<AnyPlanCanvasNodeData>>,
    ) => {
      const targets =
        draggedNodes && draggedNodes.length > 0 ? draggedNodes : draggedNode ? [draggedNode] : [];
      const topLevelTargets = targets.filter((n) => !n.id.includes('::sub::'));
      if (topLevelTargets.length === 0) return;

      const materialUpdates = new Map<string, { x: number; y: number }>();
      const planPosUpdates: Record<string, { x: number; y: number }> = {};
      let hasPlanUpdates = false;

      for (const target of topLevelTargets) {
        const pos = {
          x: Math.round(target.position.x),
          y: Math.round(target.position.y),
        };
        if (target.data.kindTag === 'bbMaterial') {
          materialUpdates.set(target.id, pos);
        } else {
          planPosUpdates[target.id] = pos;
          hasPlanUpdates = true;
        }
      }

      if (materialUpdates.size > 0) {
        updateSidecar(
          (sc) => ({
            ...sc,
            materials: sc.materials.map((m) => {
              const next = materialUpdates.get(m.id);
              return next ? { ...m, x: next.x, y: next.y } : m;
            }),
          }),
          true,
        );
      }

      if (hasPlanUpdates) {
        positionsRef.current = {
          ...positionsRef.current,
          ...planPosUpdates,
        };
        onManualPositionsChange({
          ...manualPositions,
          ...planPosUpdates,
        });
      }
    },
    [manualPositions, updateSidecar, onManualPositionsChange],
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

  // Tab hotkey on selected canvas node -> open quick-create menu directly to its right
  useEffect(() => {
    if (!onRequestTabCreate || !selectedNodeId) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (document.querySelector('dialog.material-dialog[open]')) return;
      if (ev.key !== 'Tab' || ev.shiftKey || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      const target = ev.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          target.closest('[contenteditable="true"], .canvas-quick-create-popover, .modal-backdrop'))
      ) {
        return;
      }
      const nodeExists = visibleNodes.some((n) => n.id === selectedNodeId);
      if (!nodeExists) return;
      ev.preventDefault();
      ev.stopPropagation();
      const anchor = canvasActionsRef?.current?.screenPosForNodeRight?.(selectedNodeId) ?? {
        x: window.innerWidth * 0.45,
        y: window.innerHeight * 0.38,
      };
      onRequestTabCreate(selectedNodeId as PlanNodeId, anchor);
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [onRequestTabCreate, selectedNodeId, visibleNodes, canvasActionsRef]);

  return (
    <div className="plan-rf-root" data-testid="canvas-stage">
      <div className="plan-rf-floating-controls">
        <button
          type="button"
          data-testid="plan-auto-layout-btn"
          disabled={layouting}
          onClick={() => {
            positionsRef.current = {};
            onResetManualLayout();
            void runElkLayout(true, true);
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

      <div
        onPointerUpCapture={(e) => {
          if (!(e.target as Element).closest('button,input,textarea,.plan-multiselect-floating-bar'))
            setSelectionAnchor({ x: e.clientX, y: e.clientY });
        }}
        className="plan-rf-stage"
        data-cm-type="plan-pane"
        data-bb-tool={effectiveBbTool}
      >
        {totalMultiSelectedCount >= 2 && (
          <div
            ref={menuRef}
            style={
              selectionAnchor
                ? { transform: 'none', maxWidth: 'calc(100% - 8px)', width: 'max-content' }
                : undefined
            }
            className="plan-multiselect-floating-bar"
            data-testid="canvas-multiselect-bar"
          >
            <span className="mono">已选 {totalMultiSelectedCount} 项</span>
            {onDeriveFromSelection && (
              <button
                type="button"
                className="btn-amber-solid"
                data-testid="multiselect-derive-node-btn"
                onClick={(ev) => {
                  const selSet = new Set<string>(multiSelectedIds);
                  const selectedNodes = nodes.filter((n) => selSet.has(n.id));
                  const selectedMaterials = sidecar.materials.filter((m) =>
                    selectedSidecarIds.includes(m.id),
                  );
                  const rect = (ev.currentTarget as HTMLElement).getBoundingClientRect();
                  onDeriveFromSelection(
                    selectedNodes,
                    selectedMaterials,
                    selectionAnchor ?? {
                      x: Math.round(rect.left),
                      y: Math.round(rect.bottom + 8),
                    },
                  );
                  setSelectedSidecarIds([]);
                  onClearMultiSelection?.();
                }}
              >
                基于选中项创建节点
              </button>
            )}
            {onMergeSelectedBranches &&
              multiSelectedIds.some((id) => {
                const n = nodes.find((x) => x.id === id);
                return (
                  n &&
                  (n.kind === 'branch_fork' ||
                    (n.kind === 'run' && n.leaseId) ||
                    (n.kind === 'work' && n.workId))
                );
              }) && (
                <button
                  type="button"
                  className="btn-amber-outline"
                  data-testid="multiselect-merge-branches-btn"
                  onClick={(ev) => {
                    const selSet = new Set<string>(multiSelectedIds);
                    const selectedNodes = nodes.filter((n) => selSet.has(n.id));
                    const rect = (ev.currentTarget as HTMLElement).getBoundingClientRect();
                    onMergeSelectedBranches(selectedNodes, {
                      x: Math.round(rect.left),
                      y: Math.round(rect.bottom + 8),
                    });
                  }}
                >
                  合回选中分支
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
              data-testid="multiselect-wrap-annotation-btn"
              onClick={() => {
                const rects: CanvasRect[] = [];
                const measuredById = new Map(rfNodesRef.current.map((n) => [n.id, n]));
                const curPos = { ...positionsRef.current, ...manualPositions };
                for (const id of multiSelectedIds) {
                  const pos = curPos[id];
                  const planNode = visibleNodes.find((n) => n.id === id);
                  if (!pos || !planNode) continue;
                  const m = measuredById.get(id);
                  const ov = sidecar.workOverrides[id];
                  const isExp = planNode.kind === 'work' && expandedIdSet.has(id);
                  const subSnap = isExp ? (activeSubLayoutsById.get(id) ?? null) : null;
                  const sz = resolvePlanNodeRectSize(planNode, {
                    isExpanded: isExp,
                    isCollapsed: Boolean(ov?.collapsed),
                    subflowSize: subSnap
                      ? { width: subSnap.containerWidth, height: subSnap.containerHeight }
                      : null,
                    overrideWidth: ov?.width,
                    overrideHeight: ov?.height,
                    measuredWidth: m?.measured?.width,
                    measuredHeight: m?.measured?.height,
                  });
                  rects.push({ x: pos.x, y: pos.y, width: sz.width, height: sz.height });
                }
                for (const id of selectedSidecarIds) {
                  const mat = sidecar.materials.find((m) => m.id === id);
                  if (!mat) continue;
                  const m = measuredById.get(id);
                  rects.push({
                    x: mat.x,
                    y: mat.y,
                    width: m?.measured?.width ?? mat.width,
                    height: m?.measured?.height ?? mat.height,
                  });
                }
                if (rects.length === 0) return;
                const wrapped = computeAnnotationWrapRect(rects);
                const annoId = `anno-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
                const region = createAnnotationRegion({ id: annoId, ...wrapped });
                updateSidecar((prev) => addAnnotationInSidecar(prev, region), true);
                onClearMultiSelection?.();
                onSelectSubNode?.(null);
                onSelectNode(null);
                setSelectedSidecarIds([annoId]);
              }}
            >
              用注释区域包裹
            </button>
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
          elevateEdgesOnSelect={false}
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
            } else if (node.data.kindTag === 'bbMaterial') {
              const additive = ev.shiftKey || ev.ctrlKey || ev.metaKey;
              if (!additive) {
                onClearMultiSelection?.();
                onSelectNode(null);
                setSelectedSidecarIds([node.id]);
              }
              onSelectSubNode?.(null);
            } else {
              if ((ev.shiftKey || ev.ctrlKey || ev.metaKey) && node.data.node.kind !== 'root') {
                return;
              }
              onClearMultiSelection?.();
              setSelectedSidecarIds([]);
              onSelectSubNode?.(null);
              onSelectNode(node.id);
            }
          }}
          onNodeDoubleClick={(ev, node) => {
            if ((ev.target as HTMLElement | null)?.closest('button, input, select, textarea, label')) {
              return;
            }
            if (node.data.kindTag === 'bbMaterial') {
              onMaterialOpen?.(node.data.material);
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
          onSelectionDragStop={(e, targets) => handleNodeDragStop(e, undefined, targets)}
          multiSelectionKeyCode={['Shift', 'Control', 'Meta']}
          onPaneClick={() => {
            onClearMultiSelection?.();
            onSelectSubNode?.(null);
            onSelectNode(null);
            setSelectedSidecarIds([]);
            setEditingAnnotationId(null);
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
          <CanvasAnnotationBackdrop
            annotations={sidecar.annotations ?? []}
            draftAnnotation={draftAnnotation}
            selectedSidecarIds={selectedSidecarIds}
          />
          <PlanZoomBar />
          <CanvasAnnotationControls
            annotations={sidecar.annotations ?? []}
            draftAnnotation={draftAnnotation}
            onDraftAnnotationChange={setDraftAnnotation}
            selectedSidecarIds={selectedSidecarIds}
            editingAnnotationId={editingAnnotationId}
            passthrough={effectiveBbTool !== 'select'}
            onSelectAnnotation={(annotationId) => {
              onClearMultiSelection?.();
              onSelectSubNode?.(null);
              onSelectNode(null);
              setSelectedSidecarIds([annotationId]);
            }}
            onStartEdit={setEditingAnnotationId}
            onUpdateSidecar={updateSidecar}
          />
          <PlanBlackboardOverlay
            planNodes={nodes}
            nodePositions={positionsRef.current}
            nodeSizes={Object.fromEntries(
              rfNodes
                .filter((n) => !n.id.includes('::sub::'))
                .map((n) => {
                  const planNode = visibleNodes.find((pn) => pn.id === n.id);
                  if (!planNode) {
                    return [n.id, { width: n.measured?.width ?? 320, height: n.measured?.height ?? 140 }];
                  }
                  const ov = sidecar.workOverrides[n.id];
                  const isExp = planNode.kind === 'work' && expandedIdSet.has(n.id);
                  const subSnap = isExp ? (activeSubLayoutsById.get(n.id) ?? null) : null;
                  return [
                    n.id,
                    resolvePlanNodeRectSize(planNode, {
                      isExpanded: isExp,
                      isCollapsed: Boolean(ov?.collapsed),
                      subflowSize: subSnap
                        ? { width: subSnap.containerWidth, height: subSnap.containerHeight }
                        : null,
                      overrideWidth: ov?.width,
                      overrideHeight: ov?.height,
                      measuredWidth: n.measured?.width,
                      measuredHeight: n.measured?.height,
                    }),
                  ];
                }),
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
