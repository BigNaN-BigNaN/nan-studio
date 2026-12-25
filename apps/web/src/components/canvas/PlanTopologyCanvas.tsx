import type { RemoteStudioClient } from '@nan-studio/client';
import type {
  AgentCatalogEntry,
  CanvasAnnotationRegion,
  CanvasCardDisplayState,
  CanvasMaterialNode,
  CanvasRect,
  CanvasWorkBoxOverride,
  ExtractedMaterialDraft,
  FlowCatalogEntry,
  LeaseSummary,
  PlanEdge,
  PlanNode,
  PlanNodeId,
  PlanNodeSourceRefs,
  PlanStatus,
  RunId,
  RunSummary,
  WorkId,
  WorkState,
} from '@nan-studio/protocol';
import {
  asPlanId,
  collectMaterialSourceRefs,
  createEmptyCanvasSidecar,
  normalizeCanvasGroups,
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
  SelectionMode,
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
import { collectPendingGates, type PendingGateEntry } from '../../views/pendingGates.js';
import { buildPlanRenderEdges } from '../../views/planLayout.js';
import { parseFlowDocumentSafe } from '../flows/flowGraphLayout.js';
import { nodeLockWait, ResourceLockWaitBadge } from '../locks/PlanNodeLocks.js';
import { describeModel } from '../ModelSelect.js';
import { CanvasAnnotationBackdrop, CanvasAnnotationControls } from './CanvasAnnotationLayer.js';
import { CanvasGroupCard, type GroupData } from './CanvasGroupCard.js';
import { CanvasNodeSecondLine } from './CanvasNodeSecondLine.js';
import {
  computeAnnotationWrapRect,
  createAnnotationRegion,
  selectAnnotationsInMarquee,
  toggleAnnotationSelection,
} from './canvasAnnotationModel.js';
import type { CanvasNode } from './canvasDisplayTypes.js';
import {
  arrangeGroups,
  avoidCards,
  correctExpandedGroup,
  editGroups,
  groupBounds,
  groupKey,
  groupSize,
  groupSummary,
  measuredCenter,
  memberPositions,
  restoreSurvivors,
} from './canvasGroups.js';
import type {
  DisplaySnapshot as PlanCanvasSidecarSnapshot,
  DisplaySidecar as PlanCanvasSidecarState,
} from './canvasSidecarStore.js';
import {
  type AnnotationPatch,
  addAnnotationInSidecar,
  addMaterialInSidecar,
  buildAssistantBriefFromSelection,
  deleteSidecarItems,
  hasBody,
  hasSidecarContent,
  loadCanvasSidecar,
  loadPlanCanvasSidecarSnapshotFromServer,
  mergeSidecarStatesOnConflict,
  saveCanvasSidecar,
  updateAnnotationInSidecar,
  updateMaterialTitleInSidecar,
} from './canvasSidecarStore.js';
import {
  buildJoinCardPresentation,
  buildNodeSecondLineMeta,
  canvasContent,
  computePlanEdgeFlowState,
  estimatePlanNodeDefaultSize,
  expectedModelLabel,
  findNonOverlapPositionForNewItem,
  formatMultiDeleteConfirmMessage,
  isCanvasNodeDraggable,
  isValidMeasuredNodeBox,
  type JoinCardPresentation,
  type NodeSecondLineMeta,
  plannedModelRequest,
  projectedJoin,
  projectionLabel,
  reconcileCanvasSelection,
  reconcilePlanNodePositions,
  resolvePlanEdgeLinePattern,
  resolvePlanNodeRectSize,
  selectForegroundInMarquee,
  shouldFitCanvas,
  shouldRenderPlanOutHandle,
} from './canvasViewModel.js';
import {
  createElkInstance,
  type EdgeRoute,
  type ElkLike,
  estimateLabelSize,
  type GenericGraphEdgeInput,
  type GenericGraphNodeInput,
  layoutGenericGraphSync,
  layoutGenericGraphWithElk,
  type NodeGeometry,
  roundedOrthogonalPath,
  routeMatches,
} from './elkOrthogonalLayout.js';
import { bundleCurve, type PlanRfEdgeData, projectEdges } from './groupEdges.js';
import { computeMaterialBatchRects } from './materialBatchLayout.js';
import { type MaterialBodyEdit, materialSidecarChange, prepareMaterialContext } from './materialContent.js';
import { CardCollapseButton, type MaterialRfNodeData, PlanMaterialRfNode } from './PlanBlackboardNodes.js';
import { type BlackboardTool, PlanBlackboardOverlay } from './PlanBlackboardOverlay.js';
import { resolveEffectiveMergeStatus } from './planFlowModel.js';
import { applyCanvasDrag, SidecarSaveQueue, sidecarEdit } from './sidecarSaveQueue.js';
import {
  buildCompactStageFlow,
  buildCompactStageFlowFromFlowDoc,
  type CompactStageFlowModel,
} from './stageFlowModel.js';

interface GuideActions {
  readonly onChat: () => void;
  readonly onCreate: (x: number, y: number) => void;
  readonly onMaterial: (x: number, y: number) => void;
}

function CanvasEmptyGuide({ actions }: { readonly actions: GuideActions }) {
  const atCenter = (button: HTMLButtonElement, action: GuideActions['onCreate']) => {
    const bounds = button.closest('.plan-rf-root')?.getBoundingClientRect();
    if (bounds) action(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
  };
  return (
    <section className="canvas-empty-guide" data-testid="canvas-empty-guide" aria-label="空白画布">
      <h2>想从哪里开始？</h2>
      <button type="button" className="primary" onClick={actions.onChat}>
        和助理聊聊
      </button>
      <button type="button" onClick={(e) => atCenter(e.currentTarget, actions.onCreate)}>
        新建节点
      </button>
      <button type="button" onClick={(e) => atCenter(e.currentTarget, actions.onMaterial)}>
        添加素材
      </button>
      <span>或直接拖入文件 / 图片到画布生成素材卡</span>
    </section>
  );
}

export interface PlanTopologyCanvasProps {
  readonly session?: import('./useCanvasView.js').CanvasSession | undefined;
  readonly runs: readonly RunSummary[];
  readonly planId?: string | null;
  readonly sidecarClient?: RemoteStudioClient;
  readonly nodes: readonly CanvasNode[];
  readonly emptyGuide?: GuideActions | undefined;
  readonly previewWorkspaceId?: import('@nan-studio/protocol').WorkspaceId | undefined;
  readonly edges: readonly PlanEdge[];
  readonly workStatesById: Readonly<Record<string, WorkState>>;
  readonly flows?: readonly FlowCatalogEntry[];
  readonly agents?: readonly AgentCatalogEntry[];
  readonly selectedNodeId: string | null;
  readonly focusTarget?: { readonly rfNodeId: string; readonly seq: number } | null;
  readonly multiSelectedIds: readonly PlanNodeId[];
  readonly showArchived: boolean;

  readonly mountedWorkIds?: ReadonlySet<string>;
  readonly branchByWorkId?: Readonly<Record<string, LeaseSummary>>;
  readonly allChildWorksCompleted?: boolean;
  readonly planStatus?: PlanStatus;
  readonly anchoredChatNodeId?: string | null;
  readonly onOpenNodeChat?: (nodeId: PlanNodeId) => void;
  readonly onOpenNodeLocks?: (nodeId: PlanNodeId) => void;
  readonly onSelectNode: (nodeId: string | null) => void;
  readonly onDoubleClickPlanNode?: (nodeId: PlanNodeId) => void;
  readonly onMaterialOpen?: (m: CanvasMaterialNode) => void;
  readonly onOpenSubGateModal?: (planNodeId: PlanNodeId, workId: WorkId, nodeId?: string) => void;
  readonly onToggleMultiSelect: (nodeId: PlanNodeId, checked: boolean) => void;
  readonly onOpenFlowModal: (nodeId: string) => void;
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
    selectedNodes: readonly CanvasNode[],
    selectedMaterials: readonly CanvasMaterialNode[],
    anchorClient: { readonly x: number; readonly y: number },
  ) => void;
  readonly onMergeSelectedBranches?: (
    selectedNodes: readonly CanvasNode[],
    anchorClient: { readonly x: number; readonly y: number },
  ) => void;
  readonly onDeleteSelectedPlanNodes?: (selectedNodes: readonly CanvasNode[]) => Promise<void> | void;
  readonly onSendSelectionToAssistant?: (briefMarkdown: string) => void;
  readonly canvasActionsRef?: MutableRefObject<{
    readonly layout: () => void;
    readonly placeNode: (id: string, position: { x: number; y: number }, revealPrompt?: boolean) => void;
    readonly fitView: () => void;
    readonly addExtractedMaterial?: (
      draft: ExtractedMaterialDraft,
      anchorClient?: { readonly x: number; readonly y: number; readonly centered?: boolean },
    ) => CanvasMaterialNode | null;
    readonly createGroup?: () => void;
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
    readonly getNodeRect?: (nodeId: string) => CanvasRect | null;
    readonly editMaterial?: (
      id: string,
      options: { edit?: MaterialBodyEdit; title?: string; width?: number },
    ) => Promise<boolean>;
    readonly getMaterialById?: (materialId: string) => CanvasMaterialNode | undefined;
    readonly findFreePositionNear?: (desired: {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    }) => { readonly x: number; readonly y: number };
    readonly computeMaterialBatchRects?: (
      count: number,
      sourceRefs: PlanNodeSourceRefs,
      anchorNodeId?: PlanNodeId,
      sidecarStateOverride?: PlanCanvasSidecarState,
    ) => readonly CanvasRect[];
    readonly flushPendingSidecarSave?: () => Promise<PlanCanvasSidecarSnapshot | null>;
    readonly reloadSidecarFromServer?: (opts?: {
      readonly clearUndo?: boolean;
      readonly requireSaved?: boolean;
      readonly materialIds?: readonly string[];
    }) => Promise<PlanCanvasSidecarSnapshot | null>;
    readonly getSidecarRevision?: () => number;
    readonly getMaterials?: () => readonly CanvasMaterialNode[];
    readonly clearSidecarSelection?: () => void;
  } | null>;
  readonly onSidecarSaveError?: (message: string) => void;
  readonly onConnectWire: (fromId: PlanNodeId, toId: PlanNodeId) => void | Promise<void>;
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

let planElkInstance: ElkLike | null = null;
function getPlanElk(): ElkLike {
  if (!planElkInstance) planElkInstance = createElkInstance();
  return planElkInstance;
}

function isAuthored(node: CanvasNode): node is PlanNode {
  return !('detailVersion' in node);
}
interface PlanRfNodeData extends Record<string, unknown> {
  readonly kindTag: 'planNode';
  readonly region?: import('./canvasQueries.js').Region | undefined;
  readonly projected?: boolean;
  readonly attention?: import('@nan-studio/protocol').CanvasAttentionKind | undefined;
  readonly node: CanvasNode;
  readonly hasOutgoingEdges?: boolean;
  readonly secondLineMeta?: NodeSecondLineMeta;
  readonly isChecked: boolean;
  readonly isMultiSelectActive?: boolean;
  readonly compactStageFlow?: CompactStageFlowModel | null;
  readonly customWidth?: number;
  readonly customHeight?: number;
  readonly isCardCollapsed?: boolean;
  readonly display: CanvasWorkBoxOverride;
  readonly onDisplay: (id: string, patch: CanvasWorkBoxOverride) => void;
  readonly onResizeCard?: (nodeId: string, width: number, height: number) => void;
  readonly hasMountedLease: boolean;
  readonly branchSummary?: LeaseSummary;
  readonly rootSettlingHint: boolean;
  readonly isTerminalFlagged?: boolean;
  readonly hasConflictUpstream?: boolean;
  readonly joinPresentation?: JoinCardPresentation;
  readonly isChatAnchored?: boolean;
  readonly isDimmed?: boolean;
  readonly pendingGates?: readonly PendingGateEntry[];
  readonly onConfirmDraftNode?: (nodeId: PlanNodeId) => void | Promise<void>;
  readonly onOpenNodeChat?: (nodeId: PlanNodeId) => void;
  readonly onOpenNodeLocks?: (nodeId: PlanNodeId) => void;
  readonly onOpenSubGateModal?: (planNodeId: PlanNodeId, workId: WorkId, nodeId?: string) => void;
  readonly onOpenFlowModal: (nodeId: string) => void;
  readonly onOpenLandGate?: (nodeId: PlanNodeId) => void;
  readonly onQuickResolveWorkConflict?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void | Promise<void>;
  readonly onOpenCustomResolveConflict?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void;
  readonly onContinueWorkMerge?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void | Promise<void>;
  readonly onAbortWorkMerge?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void | Promise<void>;
  readonly onOpenWorkResolveProgress?: (planNodeId: PlanNodeId, runId: RunId, lease?: LeaseSummary) => void;
  readonly onOpenWorkBranchDiff?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void;
}

type AnyPlanCanvasNodeData = GroupData | PlanRfNodeData | MaterialRfNodeData;

function materialSize(
  m: import('./canvasSidecarStore.js').LocalMaterial,
  state: PlanCanvasSidecarState,
  measured?: { width?: number | undefined; height?: number | undefined },
) {
  if (state.materialOverrides?.[m.id]?.collapsed) return { width: Math.min(288, m.width), height: 46 };
  return { width: measured?.width ?? m.width, height: measured?.height ?? m.height };
}

function CanvasPreview({
  text,
  expanded,
  onToggle,
}: {
  text: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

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
            onToggle();
          }}
          onDoubleClick={(e) => e.stopPropagation()}
        >
          {expanded ? '收起' : '展开全文'}
        </button>
      )}
    </div>
  );
}

function StagePreview({
  history,
  onToggle,
  flow,
  nodeId,
  workId,
}: {
  history: boolean;
  onToggle: () => void;
  flow: CompactStageFlowModel;
  nodeId: string;
  workId: string | undefined;
}) {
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
        <button type="button" className="canvas-history" aria-expanded={history} onClick={onToggle}>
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

const attentionLabels = {
  approval: '待审批',
  conflict: '冲突',
  failed: '失败',
  input: '等待输入',
  'resource-lock': '等待资源锁',
};
const historyLabels = {
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  aborted: '已中止',
  reset: '已重置',
  rejected: '已驳回',
};
function LoadHint({
  region,
  area,
}: {
  region: import('./canvasQueries.js').Region | undefined;
  area: string;
}) {
  const state = region?.pending.get(area);
  const label = area === 'card' ? '卡片' : area === 'body' ? '正文' : area === 'stages' ? '阶段' : '历史';
  if (state?.kind === 'failed')
    return (
      <button
        type="button"
        className="canvas-region nodrag nopan"
        onClick={(e) => {
          e.stopPropagation();
          state.retry();
        }}
      >
        {label}加载失败，重试
      </button>
    );
  return state?.kind === 'loading' ? (
    <span className="canvas-region muted" role="status">
      正在加载{label}…
    </span>
  ) : null;
}

function PlanTopologyRfNode({ data, selected }: NodeProps<Node<PlanRfNodeData>>) {
  const {
    node,
    hasOutgoingEdges = false,
    isChecked,
    isMultiSelectActive = false,
    compactStageFlow,
    customWidth,
    customHeight,
    isCardCollapsed = false,
    display,
    onDisplay,
    onResizeCard,
    branchSummary,
    rootSettlingHint,
    hasConflictUpstream = false,
    joinPresentation,
    isDimmed = false,
    pendingGates = [],
    onConfirmDraftNode,
    onOpenNodeLocks,
    onOpenSubGateModal,
    onOpenFlowModal,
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
  const lastMeasuredSizeRef = useRef<{ width: number; height: number } | null>(null);
  const [conflictMenuOpen, setConflictMenuOpen] = useState(false);
  const [mergeActionBusy, setMergeActionBusy] = useState(false);
  const [confirmDraftBusy, setConfirmDraftBusy] = useState(false);
  const region = data.region;
  const stagesOpen = !!display.stagesOpen;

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
  const statusText = data.attention
    ? attentionLabels[data.attention]
    : isDraftPending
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

  const hasPendingGate =
    node.kind === 'work' && (data.projected ? data.attention === 'approval' : pendingGates.length > 0);
  const firstPendingGate = pendingGates[0];
  const hasMergeAttention =
    node.kind === 'work' &&
    (effectiveMergeStatus === 'conflict' ||
      effectiveMergeStatus === 'resolving' ||
      effectiveMergeStatus === 'resolved');

  const compactStatus = !isCardCollapsed
    ? undefined
    : data.attention
      ? attentionLabels[data.attention]
      : hasPendingGate
        ? '待审批'
        : effectiveMergeStatus === 'conflict'
          ? '合入冲突'
          : node.kind === 'join' && joinPresentation?.badgeTone === 'red'
            ? joinPresentation.badgeLabel
            : nodeLockWait(node)
              ? '等待资源'
              : undefined;
  const collapseButton = (
    <CardCollapseButton
      testId={`work-card-collapse-${node.id}`}
      collapsed={isCardCollapsed}
      label={isCardCollapsed ? '展开节点' : '折叠节点'}
      onToggle={() => onDisplay(node.id, { collapsed: !isCardCollapsed })}
    />
  );
  if (!isCardCollapsed && node.kind === 'planner') {
    const goal = node.goal?.trim() ?? '';
    const prompt = goal.startsWith('### 引用')
      ? goal.split('\n\n---\n').slice(1).join('\n\n---\n').trim()
      : goal;
    const summary =
      (node.title !== '规划任务' ? node.title.trim() : '') ||
      (data.projected && !display.bodyExpanded ? '规划目标已收起' : '') ||
      prompt ||
      (goal ? '根据引用内容规划' : '点击补充规划目标');
    const plannerStatusText =
      node.plannerProgress?.kind === 'clarifying'
        ? '待澄清'
        : node.plannerProgress?.kind === 'correcting'
          ? `纠错中 (${node.plannerProgress.attempt}/2)`
          : node.status === 'running'
            ? '规划中'
            : node.status === 'failed'
              ? '规划失败'
              : node.status === 'completed'
                ? '已完成'
                : statusText;
    const plannerTitle =
      node.status === 'failed' && node.deliverySummary
        ? `规划失败：${node.deliverySummary}（点击查看详情并重试）`
        : node.goal
          ? `规划任务：${node.goal}`
          : '规划任务（点击查看或继续向助理规划）';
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
        title={plannerTitle}
      >
        <Handle type="target" position={Position.Left} id="in" className="plan-rf-handle" />
        <div className="plan-planner-square-inner">
          {collapseButton}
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
          <span className="muted">{plannerStatusText}</span>
        </div>
        <strong className="plan-planner-goal">{summary}</strong>
        {data.projected && (
          <>
            <LoadHint region={region} area="card" />
            <LoadHint region={region} area="body" />
            <button
              type="button"
              className="canvas-stage-toggle nodrag nopan"
              aria-expanded={!!display.bodyExpanded}
              onClick={(e) => {
                e.stopPropagation();
                onDisplay(node.id, { bodyExpanded: !display.bodyExpanded });
              }}
            >
              {display.bodyExpanded ? '收起正文' : '展开正文'}
            </button>
          </>
        )}
        {node.status === 'failed' && node.deliverySummary && (
          <span className="plan-planner-error" data-testid={`plan-node-error-${node.id}`}>
            {node.deliverySummary}
          </span>
        )}
        {shouldRenderPlanOutHandle(node.kind, hasOutgoingEdges) && (
          <Handle type="source" position={Position.Right} id="out" className="plan-rf-handle" />
        )}
      </div>
    );
  }

  const detail = region?.values.get('card');
  const stageDetails = region?.values.get('stages');
  const content = data.projected && !display.bodyExpanded ? undefined : (canvasContent(node) ?? node.goal);
  const stages =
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
      className={`canvas-node-card plan-rf-node ${isSystemNode ? 'plan-system-node' : ''} ${isCardCollapsed ? 'is-card-collapsed' : ''} ${node.draft ? 'draft' : ''} ${selected ? 'selected' : ''} ${isChecked ? 'is-multi-selected' : ''} ${hasPendingGate ? 'has-pending-gate' : ''} ${isDimmed ? 'is-focus-dimmed' : ''}`}
      style={
        isCardCollapsed
          ? { width: estimatePlanNodeDefaultSize(node, { isCollapsed: true }).width, maxWidth: 'none' }
          : customWidth || customHeight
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

      <div className="plan-rf-node-inner-head">
        <div className="row plan-node-head-row" style={{ justifyContent: 'space-between', gap: 6 }}>
          <div
            className="row plan-node-head-main"
            style={{ gap: 6, flexWrap: !isCardCollapsed && isSystemNode ? 'wrap' : 'nowrap' }}
          >
            {collapseButton}
            {!isCardCollapsed && node.kind !== 'work' && (
              <span className="canvas-kind">
                <span className={`plan-status-dot st-${statusTone}`} aria-hidden="true" />
                {NODE_KIND_LABELS[node.kind]}
              </span>
            )}
            {(node.kind === 'work' || isCardCollapsed) && (
              <span className="plan-status-indicator">
                <span className={`plan-status-dot st-${statusTone}`} aria-hidden="true" />
                {!isCardCollapsed && node.kind === 'work' && (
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
            {isCardCollapsed && (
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
            {!isCardCollapsed && nodeLockWait(node) && (
              <ResourceLockWaitBadge node={node} onOpen={onOpenNodeLocks} />
            )}
            {!isCardCollapsed && node.kind === 'lock_acquire' && !nodeLockWait(node) && (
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
                    ? '排队中'
                    : node.status === 'completed'
                      ? '已持有'
                      : '待申请'}
              </span>
            )}
            {!isCardCollapsed && node.kind === 'lock_release' && (
              <button
                type="button"
                className="pill mono nodrag nopan resource-lock-release-badge"
                data-testid={`node-lock-release-badge-${node.id}`}
                title="查看资源锁归还详情"
                onClick={(event) => {
                  event.stopPropagation();
                  onOpenNodeLocks?.(node.id);
                }}
                onDoubleClick={(event) => event.stopPropagation()}
              >
                {node.status === 'completed'
                  ? node.errorMessage
                    ? node.releasedBuckets?.length
                      ? '部分已归还'
                      : '待归还'
                    : node.releasedBuckets?.length
                      ? '已归还'
                      : '本节点未归还'
                  : '查看归还详情'}
              </button>
            )}
            {!isCardCollapsed && node.kind === 'join' && joinPresentation?.badgeLabel && (
              <span
                className={`pill mono ${
                  joinPresentation.badgeTone === 'red'
                    ? 'red'
                    : joinPresentation.badgeTone === 'wait'
                      ? 'wait'
                      : joinPresentation.badgeTone === 'green'
                        ? 'green'
                        : ''
                }`}
                data-testid={`join-block-badge-${node.id}`}
                title={joinPresentation.blockSummaryTitle ?? joinPresentation.badgeLabel}
              >
                {joinPresentation.badgeLabel}
              </span>
            )}
            {!isCardCollapsed && node.kind === 'join' && !joinPresentation && hasConflictUpstream && (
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
            {!isCardCollapsed &&
              node.kind === 'work' &&
              (data.projected || node.flowId || node.inlineFlow || node.workId) && (
                <button
                  type="button"
                  className="canvas-stage-toggle nodrag nopan"
                  data-testid={`view-flow-${node.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenFlowModal(node.id);
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  查看流程
                </button>
              )}
            {!isCardCollapsed &&
              (stages || (data.projected && node.kind === 'work' && node.workId)) &&
              node.kind === 'work' && (
                <button
                  type="button"
                  className="canvas-stage-toggle nodrag nopan"
                  aria-expanded={stagesOpen}
                  onClick={(e) => {
                    e.stopPropagation();
                    onDisplay(node.id, { stagesOpen: !stagesOpen });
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
            {isCardCollapsed && !compactStatus && node.kind === 'work' && node.stepProgress && (
              <span className="mono muted compact-step-progress" title={node.stepProgress}>
                {node.stepProgress}
              </span>
            )}
            {(isCardCollapsed || node.kind !== 'work') && (
              <span
                className={`pill ${isDraftPending ? 'draft' : node.kind === 'root' && rootSettlingHint ? 'green' : ''}`}
              >
                {isCardCollapsed ? (compactStatus ?? statusText) : statusText}
              </span>
            )}
          </div>
        </div>

        {!isCardCollapsed && data.projected && (
          <>
            <LoadHint region={region} area="card" />
            <LoadHint region={region} area="body" />
            {detail?.kind === 'card' && !stagesOpen && detail.currentStages.length > 0 && (
              <div className="muted canvas-region">{detail.currentStages.join('、')}</div>
            )}
            {stagesOpen && <LoadHint region={region} area="stages" />}
            {stagesOpen && stageDetails?.kind === 'stages' && (
              <div
                className="canvas-stage-list nodrag nopan nowheel"
                data-testid={`work-stage-flow-${node.id}`}
              >
                {stageDetails.stages.map((stage) => {
                  const key = JSON.stringify([node.id, stage.id]);
                  const records = region?.values.get(key);
                  const open = region?.history.has(key);
                  return (
                    <div
                      key={stage.id}
                      className="canvas-region canvas-stage-step"
                      data-cm-type="plan-subnode"
                      data-cm-plan-node-id={node.id}
                      data-cm-work-id={node.kind === 'work' ? node.workId : undefined}
                      data-cm-node-id={stage.id}
                    >
                      {stage.name} · 第 {stage.attempt} 次
                      {!!stage.historyCount && (
                        <button
                          type="button"
                          className="canvas-history"
                          aria-expanded={!!open}
                          onClick={(e) => {
                            e.stopPropagation();
                            region?.toggleHistory(key);
                          }}
                        >
                          {open ? '收起' : '展开'}历史（{stage.historyCount}）
                        </button>
                      )}
                      {open && <LoadHint region={region} area={key} />}
                      {open &&
                        records?.kind === 'history' &&
                        records.history.map((h) => (
                          <div key={h.attempt}>
                            第 {h.attempt} 次 · {h.comment || historyLabels[h.result]}
                          </div>
                        ))}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
        {!isCardCollapsed && !data.projected && stages && stagesOpen && (
          <StagePreview
            history={!!display.stageHistoryOpen}
            onToggle={() => onDisplay(node.id, { stageHistoryOpen: !display.stageHistoryOpen })}
            flow={stages}
            nodeId={node.id}
            workId={node.kind === 'work' ? node.workId : undefined}
          />
        )}
        {!isCardCollapsed && effectiveMergeStatus === 'conflict' && effectiveMergeError && (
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
              {hasPendingGate && onOpenSubGateModal && (
                <button
                  type="button"
                  className="plan-node-inline-btn btn-amber-solid"
                  data-testid={`work-pending-gate-btn-${node.id}`}
                  title={
                    firstPendingGate
                      ? `待审批门禁：${firstPendingGate.nodeName}${pendingGates.length > 1 ? ` 等 ${pendingGates.length} 项` : ''}`
                      : '查看待审批门禁'
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    if (node.kind === 'work' && node.workId)
                      onOpenSubGateModal(node.id, node.workId, firstPendingGate?.nodeId);
                  }}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  去审批
                </button>
              )}
              {hasMergeAttention &&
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
                              void Promise.resolve(onAbortWorkMerge(node.id, branchSummary)).finally(() => {
                                setMergeActionBusy(false);
                              });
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
              {effectiveMergeStatus === 'resolving' && effectiveResolveRunId && onOpenWorkResolveProgress && (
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
              {effectiveMergeStatus === 'resolved' && branchSummary && onContinueWorkMerge && (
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
        {!isCardCollapsed && (
          <>
            {(node.kind === 'run' || node.kind === 'work') && data.secondLineMeta && (
              <CanvasNodeSecondLine meta={data.secondLineMeta} />
            )}
            {customBranchTitle && <strong className="plan-planner-goal">{node.title}</strong>}
            {node.kind === 'branch_fork' ? (
              <div className="canvas-branch">
                {node.errorMessage ? (
                  <span
                    role="alert"
                    className="pill red"
                    style={{ gridColumn: '1 / -1' }}
                    title={node.errorMessage}
                  >
                    拉出失败，查看详情重试
                  </span>
                ) : (
                  <>
                    <span>基于</span>
                    <code>{node.baseBranch || '工作区基线'}</code>
                  </>
                )}
                <span>新分支</span>
                <code data-testid={`fork-branch-badge-${node.id}`}>{node.branchName || '自动命名'}</code>
              </div>
            ) : node.kind === 'branch_merge' ? (
              <div className="canvas-branch">
                <span>合入目标</span>
                <code data-testid={`merge-target-badge-${node.id}`}>{node.targetBranch || '上游父分支'}</code>
              </div>
            ) : node.kind === 'join' && joinPresentation ? (
              <div className="col" style={{ gap: 2, minWidth: 0 }} data-testid={`join-progress-${node.id}`}>
                <div className="muted mono" style={{ fontSize: 11 }}>
                  {joinPresentation.progressText}
                </div>
                {joinPresentation.blockSummary && (
                  <div
                    className="muted"
                    data-testid={`join-block-summary-${node.id}`}
                    title={joinPresentation.blockSummaryTitle ?? joinPresentation.blockSummary}
                    style={{
                      fontSize: 11,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {joinPresentation.blockSummary}
                  </div>
                )}
              </div>
            ) : data.projected && !content ? (
              <button
                type="button"
                className="canvas-stage-toggle nodrag nopan"
                aria-expanded={!!display.bodyExpanded}
                onClick={(e) => {
                  e.stopPropagation();
                  onDisplay(node.id, { bodyExpanded: !display.bodyExpanded });
                }}
              >
                {display.bodyExpanded
                  ? region?.pending.has('body')
                    ? '收起正文'
                    : '暂无正文，点击收起'
                  : '展开正文'}
              </button>
            ) : (
              content && (
                <CanvasPreview
                  text={content}
                  expanded={!!display.bodyExpanded}
                  onToggle={() => onDisplay(node.id, { bodyExpanded: !display.bodyExpanded })}
                />
              )
            )}
          </>
        )}
      </div>

      {node.kind === 'work' && !isCardCollapsed && onResizeCard && (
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
  const isSourceRef = edgeKind === 'source_ref' || !!data?.originals?.some((id) => id.startsWith('origin-'));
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

  const [path, labelX, labelY] = data?.lane
    ? bundleCurve(sourceX, sourceY, targetX, targetY, data.lane)
    : getBezierPath({
        sourceX,
        sourceY,
        sourcePosition: sourcePosition ?? Position.Right,
        targetX,
        targetY,
        targetPosition: targetPosition ?? Position.Left,
        curvature: 0.25,
      });

  const route =
    !edgeKind && routeMatches(data?.route, sourceX, sourceY, targetX, targetY) ? data?.route : undefined;
  const label = route?.label;
  const badge = data?.count && data.count > 1;
  const blocked = (x: number, y: number) =>
    data?.obstacles?.some(
      (r) => x >= r.x - 22 && x <= r.x + r.width + 22 && y >= r.y - 14 && y <= r.y + r.height + 14,
    );
  let badgeY = labelY;
  if (badge && blocked(labelX, labelY)) {
    const candidates = (data?.obstacles ?? []).flatMap((r) => [r.y - 20, r.y + r.height + 20]);
    badgeY =
      candidates
        .filter((y) => !blocked(labelX, y))
        .sort((a, b) => Math.abs(a - labelY) - Math.abs(b - labelY))[0] ?? labelY;
  }
  return (
    <>
      <g
        data-edge-kind={data?.renderEdge?.id.startsWith('origin-') ? 'origin' : (edgeKind ?? 'subflow')}
        className={edgeGroupClass || undefined}
      >
        {!!data?.count && (
          <title>
            {isSourceRef ? '来源引用' : '主依赖'} · {data.count} 条
          </title>
        )}
        <BaseEdge
          id={id}
          path={route ? roundedOrthogonalPath(route.points) : path}
          interactionWidth={edgeKind ? 20 : 0}
          {...(markerEnd !== undefined ? { markerEnd } : {})}
          {...(style !== undefined ? { style } : {})}
        />
      </g>
      {labelText && (badge || !blocked(labelX, labelY)) ? (
        <EdgeLabelRenderer>
          <div
            title={data?.count ? `${isSourceRef ? '来源引用' : '主依赖'} · ${data.count} 条` : undefined}
            className={`lf-edge-label lf-rf-edge-label ${isBack ? 'reject' : ''} ${isDimmed ? 'is-focus-dimmed' : ''}`}
            style={{
              ...(data?.count
                ? { pointerEvents: 'auto', marginTop: data.lane ? 0 : isSourceRef ? 14 : -10 }
                : {}),
              transform: `translate(-50%, -50%) translate(${label ? label.x + label.width / 2 : labelX}px, ${label ? label.y + label.height / 2 : badgeY}px)`,
            }}
          >
            {labelText}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
}

function getPlanFitViewOptions(duration?: number) {
  const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 640;
  return {
    padding: isNarrow ? ({ top: '12%', right: '10%', bottom: '38%', left: '10%' } as const) : 0.14,
    maxZoom: 1.05,
    ...(duration !== undefined ? { duration } : {}),
  };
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
        onClick={() => void fitView(getPlanFitViewOptions(160))}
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
    if (!old || old.type !== n.type) {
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

const PLAN_NODE_TYPES = {
  canvasGroup: CanvasGroupCard,
  planNode: PlanTopologyRfNode,
  bbMaterial: PlanMaterialRfNode,
};
const PLAN_EDGE_TYPES = { orthogonal: PlanOrthogonalEdge };

function collectPlanMeasured(
  instance: ReactFlowInstance<Node<AnyPlanCanvasNodeData>, Edge<PlanRfEdgeData>> | null,
  nodeInputs: readonly GenericGraphNodeInput[],
): Map<string, NodeGeometry> {
  const map = new Map<string, NodeGeometry>();
  if (!instance) return map;
  for (const n of nodeInputs) {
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

export function PlanTopologyCanvas({
  emptyGuide,
  runs,
  planId = null,
  sidecarClient,
  session,
  previewWorkspaceId,
  nodes,
  edges,
  workStatesById,
  flows = EMPTY_FLOWS,
  agents = EMPTY_AGENTS,
  selectedNodeId,
  focusTarget = null,
  multiSelectedIds,
  showArchived,

  mountedWorkIds,
  branchByWorkId,
  allChildWorksCompleted = false,
  planStatus,
  anchoredChatNodeId = null,
  onOpenNodeChat,
  onSelectNode,
  onSidecarSaveError,
  onDoubleClickPlanNode,
  onOpenNodeLocks,
  onMaterialOpen,
  onOpenSubGateModal,
  onToggleMultiSelect,
  onOpenFlowModal,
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
  onDeleteSelectedPlanNodes,
  onSendSelectionToAssistant,
  canvasActionsRef,
  onConnectWire,
}: PlanTopologyCanvasProps) {
  const rfRef = useRef<ReactFlowInstance<Node<AnyPlanCanvasNodeData>, Edge<PlanRfEdgeData>> | null>(null);
  // Only recover a lost view on resize. Normal zoom and pan must keep their position.
  const stageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let previousWidth = stage.clientWidth;
    let previousHeight = stage.clientHeight;
    const observer = new ResizeObserver(() => {
      const width = stage.clientWidth;
      const height = stage.clientHeight;
      if (!width || !height || (width === previousWidth && height === previousHeight)) return;
      previousWidth = width;
      previousHeight = height;
      const flow = rfRef.current;
      if (!flow?.viewportInitialized) return;
      const nodes = flow.getNodes();
      if (!nodes.length) return;
      const { x, y, zoom } = flow.getViewport();
      const visible = nodes.some((node) => {
        const left = x + node.position.x * zoom;
        const top = y + node.position.y * zoom;
        return (
          !node.hidden &&
          left < width &&
          top < height &&
          left + (node.measured?.width ?? node.width ?? 0) * zoom > 0 &&
          top + (node.measured?.height ?? node.height ?? 0) * zoom > 0
        );
      });
      if (!visible) void flow.fitView(getPlanFitViewOptions());
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);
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
  const [sidecar, setSidecar] = useState<PlanCanvasSidecarState>(
    () => session?.initial.state ?? (planId ? loadCanvasSidecar(planId) : createEmptyCanvasSidecar()),
  );
  const initialSnapshot = session?.initial;
  const updateScope = session?.update;
  useEffect(() => {
    updateScope?.(sidecar);
  }, [updateScope, sidecar]);
  const planNodesForMigration = useRef(nodes);
  planNodesForMigration.current = nodes;
  const [displayReady, setDisplayReady] = useState(!sidecarClient || !planId);
  const [flowReady, setFlowReady] = useState(false);
  const viewportSet = useRef(false);
  const [viewInitialized, setViewInitialized] = useState(false);
  const [loadedPlanId, setLoadedPlanId] = useState<string | null>(null);
  const sidecarRef = useRef(sidecar);
  const publishSidecar = useCallback((next: PlanCanvasSidecarState) => {
    sidecarRef.current = next;
    setSidecar(next);
  }, []);
  const sidecarUndoRef = useRef<
    Array<{
      readonly sidecar: PlanCanvasSidecarState;
      readonly after: PlanCanvasSidecarState;

      readonly nodePositions?: Readonly<Record<string, { readonly x: number; readonly y: number }>>;
    }>
  >([]);
  const redoRef = useRef<typeof sidecarUndoRef.current>([]);
  const [bbTool, setBbTool] = useState<BlackboardTool>('select');
  const [spacePanning, setSpacePanning] = useState(false);
  const [penColor, setPenColor] = useState<string>('#f85149');
  const [selectedSidecarIds, setSelectedSidecarIds] = useState<readonly string[]>([]);
  const [draftAnnotations, setDraftAnnotations] = useState<Readonly<Record<string, CanvasAnnotationRegion>>>(
    {},
  );
  const [editingAnnotationId, setEditingAnnotationId] = useState<string | null>(null);
  const [pendingMultiDelete, setPendingMultiDelete] = useState(false);
  const [deletingSelection, setDeletingSelection] = useState(false);
  const [selectionAnchor, setSelectionAnchor] = useState<{ x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const marqueeStartRef = useRef<{
    x: number;
    y: number;
    additive: boolean;
    prePlanIds: readonly PlanNodeId[];
    preSidecarIds: readonly string[];
  } | null>(null);
  const suppressRfSelectionUntilRef = useRef(0);
  const rfMultiDragRef = useRef<{
    anchorId: string;
    anchorStartX: number;
    anchorStartY: number;
    initialPlanPos: Record<string, { x: number; y: number }>;
    initialAnnotations: readonly CanvasAnnotationRegion[];
  } | null>(null);
  const annoMultiDragRef = useRef<{
    initialPlanPos: Record<string, { x: number; y: number }>;
    initialMaterials: readonly import('./canvasSidecarStore.js').LocalMaterial[];
    initialAnnotations: readonly CanvasAnnotationRegion[];
  } | null>(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);

  const effectiveBbTool: BlackboardTool = spacePanning && bbTool !== 'pen' ? 'hand' : bbTool;
  const saveQueueRef = useRef<SidecarSaveQueue | null>(null);
  const reportSaveError = useRef(onSidecarSaveError);
  reportSaveError.current = onSidecarSaveError;

  const flushSidecar = useCallback(async () => {
    return (await saveQueueRef.current?.flush()) ?? null;
  }, []);
  const readMaterials = session?.readMaterials;
  const reloadSidecar = useCallback(
    async (opts?: { clearUndo?: boolean; requireSaved?: boolean; materialIds?: readonly string[] }) => {
      const queue = saveQueueRef.current;
      const snapshot = await queue?.reload(opts);
      if (queue !== saveQueueRef.current || !snapshot) return null;
      if (opts?.clearUndo) sidecarUndoRef.current = redoRef.current = [];
      if (readMaterials && opts?.materialIds?.length) {
        const state = await readMaterials(snapshot.state, snapshot.revision, opts.materialIds);
        if (queue !== saveQueueRef.current) return null;
        return { ...snapshot, state };
      }
      return snapshot;
    },
    [readMaterials],
  );
  const scheduleServerSidecarSave = useCallback(
    (id: string, base: PlanCanvasSidecarState, local: PlanCanvasSidecarState) => {
      const queue = saveQueueRef.current;
      if (!queue) {
        saveCanvasSidecar(id, local);
        return;
      }
      void queue.enqueue(sidecarEdit(base, local));
      queue.schedule();
    },
    [],
  );

  const hydrated = useCallback(
    (m: import('./canvasSidecarStore.js').LocalMaterial) => {
      if (hasBody(m)) return m;
      const value = session?.regions.get(m.id)?.values.get('material-body');
      return value?.kind === 'material-body' ? { ...value.material, ...m } : undefined;
    },
    [session],
  );
  const editMaterial = useCallback(
    async (id: string, options: Parameters<typeof materialSidecarChange>[2]) => {
      const queue = saveQueueRef.current;
      if (!queue || !sidecarClient) throw Error('画布尚未就绪');
      const change = materialSidecarChange(sidecarClient, id, {
        ...options,
        original:
          session?.regions.get(id)?.values.get('material-body')?.kind === 'material-body'
            ? sidecarRef.current.materials.flatMap((m) => hydrated(m) ?? []).find((m) => m.id === id)
            : undefined,
      });
      publishSidecar(change.project(sidecarRef.current));
      const saved = queue.enqueue(change);
      void flushSidecar();
      return saved;
    },
    [flushSidecar, publishSidecar, sidecarClient, hydrated, session],
  );

  useEffect(() => {
    positionsRef.current = {};
    routesRef.current = {};
    lastTopoKeyRef.current = '';
    saveQueueRef.current = null;
    setLoadedPlanId(null);

    publishSidecar(
      initialSnapshot?.state ?? (planId ? loadCanvasSidecar(planId) : createEmptyCanvasSidecar()),
    );
    sidecarUndoRef.current = redoRef.current = [];
    setSelectedSidecarIds([]);
    setDraftAnnotations({});
    setEditingAnnotationId(null);
    setPendingMultiDelete(false);
    if (!planId || !sidecarClient) return undefined;
    let cancelled = false;
    const initial = initialSnapshot
      ? Promise.resolve(initialSnapshot)
      : loadPlanCanvasSidecarSnapshotFromServer(sidecarClient, planId);
    const queue = new SidecarSaveQueue({
      client: sidecarClient,
      planId,
      nodeIds: new Set(planNodesForMigration.current.map((n) => n.id)),
      initial,

      publish: (state) => {
        if (!cancelled) {
          publishSidecar(state);
          setLoadedPlanId(planId);
        }
      },
      report: (message) => {
        if (!cancelled) reportSaveError.current?.(message);
      },
    });
    saveQueueRef.current = queue;
    void initial.then(() => {
      if (!cancelled) setDisplayReady(true);
    });
    const leave = () => void queue.leave();
    window.addEventListener('pagehide', leave);
    return () => {
      cancelled = true;
      window.removeEventListener('pagehide', leave);
      void queue.leave();
    };
  }, [planId, publishSidecar, sidecarClient, initialSnapshot]);

  const updateSidecar = useCallback(
    (
      updater: (prev: PlanCanvasSidecarState) => PlanCanvasSidecarState,
      recordUndo = false,
      undoPositions?: {
        readonly nodePositions: Readonly<Record<string, { readonly x: number; readonly y: number }>>;
      },
    ) => {
      const prev = sidecarRef.current;
      const next = updater(prev);
      if (next === prev) return;
      if (recordUndo) {
        redoRef.current = [];
        sidecarUndoRef.current = [
          ...sidecarUndoRef.current.slice(-40),
          {
            sidecar: prev,
            after: next,
            ...(undoPositions
              ? {
                  nodePositions: undoPositions.nodePositions,
                }
              : {}),
          },
        ];
      }
      publishSidecar(next);
      if (planId) scheduleServerSidecarSave(planId, prev, next);
    },
    [planId, publishSidecar, scheduleServerSidecarSave],
  );

  const handleUndoBlackboard = useCallback(
    (redo = false) => {
      const entry = (redo ? redoRef : sidecarUndoRef).current.pop();
      if (!entry) return;
      updateSidecar((remote) =>
        mergeSidecarStatesOnConflict({
          base: redo ? entry.sidecar : entry.after,
          local: redo ? entry.after : entry.sidecar,
          remote,
        }),
      );
      (redo ? sidecarUndoRef : redoRef).current.push(entry);
      if (!redo && entry.nodePositions) {
        positionsRef.current = { ...positionsRef.current, ...entry.nodePositions };
      }
    },
    [updateSidecar],
  );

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
  const layoutSeqRef = useRef(0);
  const lastTopoKeyRef = useRef('');
  const pendingFocusRef = useRef<{ readonly rfNodeId: string; readonly seq: number } | null>(null);
  const lastFocusedSeqRef = useRef(0);

  if (focusTarget && focusTarget.seq > lastFocusedSeqRef.current) {
    pendingFocusRef.current = focusTarget;
  }

  const agentById = useMemo(() => new Map(agents.map((a) => [a.id as string, a])), [agents]);

  const previewRequests = useMemo(() => {
    const requests = new Map<string, import('@nan-studio/protocol').ModelPreviewRequest>();
    for (const node of nodes) {
      if (node.kind !== 'work' || node.workId) continue;
      const flow = node.flowId ? flows.find((f) => f.id === node.flowId && f.status === 'valid') : undefined;
      const doc = node.inlineFlow ?? (flow ? parseFlowDocumentSafe(flow.rawJson) : null);
      const plans = [];
      for (const task of doc?.nodes ?? []) {
        if (task.kind !== 'task' || task.executor?.kind !== 'agent') continue;
        const { agentRef, overrides } = task.executor;
        plans.push({
          agentRef,
          override: overrides?.modelConfig ?? (overrides?.model ? { model: overrides.model } : undefined),
        });
      }
      if (!plans.length && node.agentId) plans.push({ agentRef: node.agentId, override: undefined });
      for (const { agentRef, override } of plans) {
        const engine = agentById.get(agentRef)?.config?.engine;
        if (!engine) continue;
        const { key, request } = plannedModelRequest(agentRef, engine, {
          workspaceId: previewWorkspaceId,
          override,
        });
        requests.set(key, request);
      }
    }
    return requests;
  }, [nodes, flows, agentById, previewWorkspaceId]);
  const [modelPreviews, setModelPreviews] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    setModelPreviews((prev) => (prev.size ? new Map() : prev));
    if (!sidecarClient?.previewModelConfig || !previewRequests.size) return;
    let stale = false;
    const timer = window.setTimeout(() => {
      void Promise.all(
        [...previewRequests].map(async ([id, request]) => {
          const result = await sidecarClient.previewModelConfig?.(request).catch(() => undefined);
          return [
            id,
            result?.ok ? `预计使用 · ${describeModel(result.value)}` : '预计使用 · 无法解析',
          ] as const;
        }),
      )
        .then((entries) => {
          if (!stale) setModelPreviews(new Map(entries));
        })
        .catch(() => {
          if (!stale) setModelPreviews(new Map());
        });
    }, 300);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [previewRequests, sidecarClient]);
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
    onOpenFlowModal,
    onOpenLandGate,
    onOpenNodeChat,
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
    onOpenFlowModal,
    onOpenLandGate,
    onOpenNodeChat,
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
  const stableOpenFlowModal = useCallback(
    (nodeId: string) => callbacksRef.current.onOpenFlowModal(nodeId),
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
  const stableOpenSubGateModal = useCallback(
    (planNodeId: PlanNodeId, workId: WorkId, nodeId?: string) =>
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

  const eligible = useMemo(() => new Set(nodes.filter((n) => n.kind !== 'root').map((n) => n.id)), [nodes]);
  const groups = useMemo(() => normalizeCanvasGroups(sidecar.groups, eligible), [sidecar.groups, eligible]);
  const collapsedByNode = useMemo(
    () =>
      new Map<string, string>(
        groups.flatMap((g) =>
          sidecar.groupOverrides?.[g.id]?.collapsed
            ? g.members.map((m) => [m.nodeId, groupKey(g)] as const)
            : [],
        ),
      ),
    [groups, sidecar.groupOverrides],
  );
  const collapsedGroups = useMemo(
    () => groups.filter((g) => g.members.some((m) => collapsedByNode.has(m.nodeId))),
    [groups, collapsedByNode],
  );
  const selectedIds = useMemo(
    () => multiSelectedIds.filter((id) => eligible.has(id) && !collapsedByNode.has(id)),
    [multiSelectedIds, eligible, collapsedByNode],
  );
  const [measuredBounds, setMeasuredBounds] = useState<ReadonlyMap<string, CanvasRect>>(new Map());
  const projectionRects = useCallback(
    (state = sidecarRef.current) => {
      const result = new Map<string, CanvasRect>();
      for (const n of rfNodesRef.current) {
        if (n.data.kindTag === 'group' || n.data.kindTag === 'bbMaterial' || collapsedByNode.has(n.id))
          continue;
        result.set(n.id, {
          ...n.position,
          width: n.measured?.width ?? n.width ?? 328,
          height: n.measured?.height ?? n.height ?? 148,
        });
      }
      const byId = new Map(rfNodesRef.current.map((n) => [n.id, n]));
      for (const m of state.materials)
        result.set(m.id, { x: m.x, y: m.y, ...materialSize(m, state, byId.get(m.id)?.measured) });
      for (const g of collapsedGroups) {
        const id = groupKey(g);
        const card = byId.get(id);
        result.set(id, {
          ...g.anchor,
          width: card?.measured?.width ?? groupSize.width,
          height: card?.measured?.height ?? groupSize.height,
        });
      }
      return result;
    },
    [collapsedByNode, collapsedGroups],
  );
  const rects = useCallback(() => {
    const result = projectionRects();
    for (const node of nodes)
      if (!result.has(node.id) && collapsedByNode.has(node.id)) {
        const ov = sidecarRef.current.workOverrides[node.id];
        const size = resolvePlanNodeRectSize(node, {
          isCollapsed: !!ov?.collapsed,
          overrideWidth: ov?.width,
          overrideHeight: ov?.height,
          measuredWidth: undefined,
          measuredHeight: undefined,
        });
        result.set(node.id, { ...size, x: 0, y: 0 });
      }
    return result;
  }, [nodes, collapsedByNode, projectionRects]);
  const pendingMember = useRef<PlanNodeId | null>(null);
  const [groupNotice, setGroupNotice] = useState('');
  useEffect(() => {
    if (!groupNotice) return;
    const timer = window.setTimeout(() => setGroupNotice(''), 2600);
    return () => window.clearTimeout(timer);
  }, [groupNotice]);
  const [expansion, setExpansion] = useState<{ id: string; pending: boolean; retry: () => void } | null>(
    null,
  );
  const expansionSeq = useRef(0);
  const prepareGroup = session?.prepareGroup;
  const edit = useCallback(
    (action: Parameters<typeof editGroups>[2], focus?: PlanNodeId) => {
      ++layoutSeqRef.current;
      setLayouting(false);
      const next = editGroups({ ...sidecarRef.current, groups }, rects(), action);
      if (
        (next.groups?.length ?? 0) < groups.length + (action.kind === 'create' ? 1 : 0) &&
        action.kind !== 'dissolve'
      )
        setGroupNotice('分组不足 2 个节点，已自动解散');
      const commit = () => {
        updateSidecar(() => next, true);
        if (action.kind === 'create' || action.kind === 'add' || action.kind === 'toggle') {
          onClearMultiSelection?.();
          setSelectedSidecarIds([]);
          if (
            focus ||
            action.kind === 'create' ||
            (selectedNodeId &&
              'group' in action &&
              action.group.members.some((m) => m.nodeId === selectedNodeId))
          )
            onSelectNode(focus ?? null);
        }
        if (action.kind === 'create' && window.innerWidth <= 640) {
          const group = next.groups?.at(-1);
          if (group)
            requestAnimationFrame(() => {
              void rfRef.current?.setCenter(
                group.anchor.x + groupSize.width / 2,
                group.anchor.y + groupSize.height / 2,
                { zoom: 0.94, duration: 180 },
              );
            });
        }
        pendingMember.current =
          focus ??
          (action.kind === 'toggle' &&
          window.innerWidth < 640 &&
          sidecarRef.current.groupOverrides?.[action.group.id]?.collapsed === false
            ? action.group.members[0]?.nodeId
            : null) ??
          null;
      };
      const seq = ++expansionSeq.current;
      if (
        prepareGroup &&
        action.kind === 'toggle' &&
        sidecarRef.current.groupOverrides?.[action.group.id]?.collapsed
      ) {
        const start = () => {
          if (seq !== expansionSeq.current) return;
          const base = sidecarRef.current;
          const latest = base.groups?.find((g) => g.id === action.group.id);
          if (!latest || !base.groupOverrides?.[latest.id]?.collapsed) {
            setExpansion(null);
            return;
          }
          const desired = editGroups(base, rects(), { kind: 'toggle', group: latest });
          const flow = rfRef.current;
          if (flow && flow.getZoom() < 0.75) {
            const { x, y } = action.group.anchor;
            void flow.setCenter(x + groupSize.width / 2, y + 80 + (window.innerWidth <= 640 ? 72 : 0), {
              zoom: 1,
              duration: 160,
            });
          }
          setExpansion({ id: action.group.id, pending: true, retry: start });
          void prepareGroup(desired).then((ready) => {
            if (seq !== expansionSeq.current) return;
            if (!ready || !ready()) {
              setExpansion({ id: action.group.id, pending: false, retry: start });
              return;
            }
            setExpansion(null);
            if (base === sidecarRef.current && latest === action.group) commit();
            else if (sidecarRef.current.groupOverrides?.[action.group.id]?.collapsed) {
              updateSidecar((state) => {
                const current = state.groups?.find((g) => g.id === action.group.id);
                return current ? editGroups(state, rects(), { kind: 'toggle', group: current }) : state;
              }, true);
              pendingMember.current =
                focus ?? (window.innerWidth < 640 ? action.group.members[0]?.nodeId : null) ?? null;
            }
          });
        };
        start();
        return;
      }
      setExpansion(null);
      commit();
    },
    [prepareGroup, groups, rects, updateSidecar, onClearMultiSelection, onSelectNode, selectedNodeId],
  );
  const createGroup = useCallback(() => {
    if (selectedIds.length >= 2) edit({ kind: 'create', ids: selectedIds });
  }, [edit, selectedIds]);
  useEffect(() => {
    if (
      !displayReady ||
      !nodes.length ||
      !sidecar.groups ||
      (groups.length === sidecar.groups.length &&
        groups.every((g, i) => g.members.length === sidecar.groups?.[i]?.members.length))
    )
      return;
    if (groups.length < sidecar.groups.length) setGroupNotice('分组不足 2 个节点，已自动解散');
    updateSidecar((prev) => restoreSurvivors(prev, groups, eligible, rects()));
  }, [groups, sidecar.groups, displayReady, nodes, updateSidecar, eligible, rects]);
  const filteredNodes = useMemo(
    () => (showArchived ? nodes : nodes.filter((n) => n.status !== 'archived' && n.status !== 'superseded')),
    [nodes, showArchived],
  );
  const visibleNodes = useMemo(
    () => filteredNodes.filter((n) => !collapsedByNode.has(n.id)),
    [filteredNodes, collapsedByNode],
  );
  const visibleIds = useMemo(() => new Set<string>(filteredNodes.map((n) => n.id)), [filteredNodes]);
  const materialIdSet = useMemo(() => new Set(sidecar.materials.map((m) => m.id)), [sidecar.materials]);

  const projected = useMemo(
    () =>
      session?.summary.edges.map((edge, i) => {
        const from = edge.from.kind === 'group' ? 'canvas-group:' + edge.from.id : edge.from.id;
        const to = edge.to.kind === 'group' ? 'canvas-group:' + edge.to.id : edge.to.id;
        return {
          id: edge.edgeId ?? (edge.to.kind === 'material' ? 'origin-' : 'view:') + i,
          from,
          to: to as PlanNodeId,
          kind: edge.family === 'reference' ? ('source_ref' as const) : (edge.edgeKind ?? 'branch'),
          sourceIsMaterial: edge.from.kind === 'material',
          dashed: edge.pattern === 'dashed',
          pattern: edge.pattern,
          count: edge.count,
          bundle: edge.from.kind === 'group' || edge.to.kind === 'group',
        };
      }),
    [session?.summary],
  );
  const originalEdges = useMemo(
    () =>
      projected?.filter((e) => e.kind !== 'source_ref') ??
      buildPlanRenderEdges(filteredNodes.filter(isAuthored), edges).filter(
        (e) => e.kind !== 'source_ref' && visibleIds.has(e.from) && visibleIds.has(e.to),
      ),
    [filteredNodes, edges, visibleIds, projected],
  );
  const renderEdges = useMemo(
    () =>
      projected ??
      buildPlanRenderEdges(filteredNodes.filter(isAuthored), edges, {
        materialIds: materialIdSet,
      }).filter((e) =>
        e.kind === 'source_ref'
          ? (e.sourceIsMaterial ? materialIdSet.has(e.from) : visibleIds.has(e.from)) && visibleIds.has(e.to)
          : visibleIds.has(e.from) && visibleIds.has(e.to),
      ),
    [filteredNodes, edges, visibleIds, materialIdSet, projected],
  );
  const execEdges = useMemo(() => {
    const unique = new Map<string, { id: string; from: string; to: string; kind: string }>();
    for (const e of originalEdges) {
      const from = collapsedByNode.get(e.from) ?? e.from,
        to = collapsedByNode.get(e.to) ?? e.to;
      if (from !== to)
        unique.set(from === e.from && to === e.to ? e.id : JSON.stringify([from, to]), { ...e, from, to });
    }
    return Array.from(unique.values());
  }, [originalEdges, collapsedByNode]);
  const outgoingNodeIdSet = useMemo(() => new Set(renderEdges.map((e) => e.from)), [renderEdges]);

  const buildOuterInputs = useCallback(() => {
    const gNodes: GenericGraphNodeInput[] = visibleNodes.map((n) => {
      const sz = estimatePlanNodeDefaultSize(n, {
        isCollapsed: !!sidecarRef.current.workOverrides[n.id]?.collapsed,
      });
      return {
        id: n.id,
        defaultWidth: sz.width,
        defaultHeight: sz.height,
        sourceHandleIds: shouldRenderPlanOutHandle(n.kind, outgoingNodeIdSet.has(n.id)) ? ['out'] : [],
        targetHandleIds: n.kind === 'root' ? [] : ['in'],
      };
    });
    for (const g of collapsedGroups)
      gNodes.push({
        id: groupKey(g),
        defaultWidth: groupSize.width,
        defaultHeight: groupSize.height,
        sourceHandleIds: ['out'],
        targetHandleIds: ['in'],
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
  }, [visibleNodes, execEdges, outgoingNodeIdSet, collapsedGroups]);

  const topologyKey = useMemo(() => {
    const np = visibleNodes.map((n) => `${n.id}:${n.kind}`).join(',');
    const ep = execEdges.map((e) => `${e.id}:${e.from}->${e.to}`).join(',');
    return `${np}|${ep}|${collapsedGroups.map(groupKey).join()}`;
  }, [visibleNodes, execEdges, collapsedGroups]);

  const rfNodesRef = useRef(rfNodes);
  rfNodesRef.current = rfNodes;

  const manualPositions = useMemo(
    () => ({
      ...Object.fromEntries(
        Object.entries(sidecar.workOverrides).flatMap(([key, ov]) =>
          ov.position ? [[key, ov.position] as const] : [],
        ),
      ),
      ...Object.fromEntries(collapsedGroups.map((g) => [groupKey(g), g.anchor])),
      ...(Object.assign(
        {},
        ...groups.filter((g) => !sidecar.groupOverrides?.[g.id]?.collapsed).map(memberPositions),
      ) as Record<string, { x: number; y: number }>),
    }),
    [sidecar.workOverrides, sidecar.groupOverrides, groups, collapsedGroups],
  );
  const manualPositionsRef = useRef(manualPositions);
  manualPositionsRef.current = manualPositions;

  const patchDisplay = useCallback(
    (id: string, patch: CanvasWorkBoxOverride) => {
      updateSidecar((prev) => ({
        ...prev,
        workOverrides: { ...prev.workOverrides, [id]: { ...prev.workOverrides[id], ...patch } },
      }));
    },
    [updateSidecar],
  );
  const patchMaterial = useCallback(
    (id: string, patch: CanvasCardDisplayState) => {
      updateSidecar((prev) => ({
        ...prev,
        materialOverrides: { ...prev.materialOverrides, [id]: { ...prev.materialOverrides?.[id], ...patch } },
      }));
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

  const buildRfElements = useCallback(
    (
      posMap: Readonly<Record<string, { readonly x: number; readonly y: number }>>,
      routeMap: Readonly<Record<string, EdgeRoute | undefined>>,
      opts?: { readonly ignoreManual?: boolean },
    ) => {
      const outerInputs = buildOuterInputs();
      const rawSyncFallback = layoutGenericGraphSync(outerInputs.gNodes, outerInputs.gEdges).positions;
      const measuredById = new Map(rfNodesRef.current.map((n) => [n.id, n]));
      const hasFixedBase =
        Object.keys(posMap).length > 0 || (!opts?.ignoreManual && Object.keys(manualPositions).length > 0);
      const syncFallback = hasFixedBase
        ? reconcilePlanNodePositions({
            nodeIds: outerInputs.gNodes.map((n) => n.id),
            elkPositions: rawSyncFallback,
            prevPositions: posMap,
            manualPositions: opts?.ignoreManual ? {} : manualPositions,
            nodeSizes: Object.fromEntries(
              outerInputs.gNodes.map((gn) => [
                gn.id,
                {
                  width: measuredById.get(gn.id)?.measured?.width ?? gn.defaultWidth ?? 328,
                  height: sidecarRef.current.workOverrides[gn.id]?.collapsed
                    ? (gn.defaultHeight ?? 46)
                    : (measuredById.get(gn.id)?.measured?.height ?? gn.defaultHeight ?? 148),
                },
              ]),
            ),
            materialRects: sidecar.materials.map((m) => ({
              x: m.x,
              y: m.y,
              ...materialSize(m, sidecarRef.current, measuredById.get(m.id)?.measured),
            })),
            edges: outerInputs.gEdges.map((e) => ({ from: e.source, to: e.target })),
            gap: 48,
          })
        : rawSyncFallback;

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
          const from = collapsedByNode.get(re.from) ?? re.from;
          const to = collapsedByNode.get(re.to) ?? re.to;
          if (from === hoveredNodeId) focusConnectedIds.add(to);
          if (to === hoveredNodeId) focusConnectedIds.add(from);
        }
      }

      const materialNodesOut: Array<Node<AnyPlanCanvasNodeData>> = [];
      const planNodesOut: Array<Node<AnyPlanCanvasNodeData>> = [];
      const visibleRectsById = new Map<string, CanvasRect>();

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
            material: hydrated(material) ?? material,
            region: session?.regions.get(material.id),
            display: sidecar.materialOverrides?.[material.id] ?? {},
            onDisplay: patchMaterial,
            isChecked: selectedSidecarIds.includes(material.id),
            isMultiSelectActive,
            isDimmed: Boolean(hoveredNodeId && !focusConnectedIds.has(material.id)),
            onUpdateMaterialTitle: handleUpdateMaterialTitle,
            onChecklistChange: (id, edit) => {
              void editMaterial(id, { edit }).catch((error: Error) =>
                reportSaveError.current?.(error.message),
              );
            },
          },
        });
        visibleRectsById.set(material.id, {
          x: material.x,
          y: material.y,
          ...materialSize(material, sidecarRef.current, measuredById.get(material.id)?.measured),
        });
      }

      const cardIndex = new Map(session?.summary.cards.map((card) => [card.id, card]));
      for (const node of visibleNodes) {
        const customPos = opts?.ignoreManual ? undefined : manualPositions[node.id];
        const pos = customPos ?? posMap[node.id] ?? syncFallback[node.id] ?? { x: 36, y: 36 };
        const workOv = sidecar.workOverrides[node.id];
        const measuredNode = measuredById.get(node.id);
        const resolvedSize = resolvePlanNodeRectSize(node, {
          isCollapsed: Boolean(workOv?.collapsed),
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
        const cardJoin = cardIndex.get(node.id)?.join;
        const joinPresentation = session
          ? cardJoin
            ? projectedJoin(cardJoin)
            : undefined
          : isAuthored(node) && node.kind === 'join'
            ? buildJoinCardPresentation(nodes.filter(isAuthored), node, branchByWorkId)
            : undefined;
        const hasConflictUpstream =
          joinPresentation?.progress.kind === 'blocked' && joinPresentation.progress.reason === 'conflict';

        const workStateForNode =
          !session && node.kind === 'work' && node.workId ? workStatesById[node.workId] : undefined;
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
            models: [
              linkedRun
                ? linkedRun.resolvedModelConfig
                  ? `已记录 · ${describeModel(linkedRun.resolvedModelConfig)}`
                  : projectionLabel(undefined, linkedRun.model)
                : !node.runId && runAgent?.config?.resolvedModelConfig
                  ? `预计使用 · ${describeModel(runAgent.config.resolvedModelConfig)}`
                  : undefined,
            ],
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
          const workModels = workStateForNode
            ? workStateForNode.plan.nodes
                .filter((n) => n.kind === 'task' && n.executor?.kind === 'agent')
                .map((n) => {
                  const runtime = workStateForNode.nodes[n.id]?.runtime;
                  return projectionLabel(runtime?.modelProjection, runtime?.model);
                })
            : node.workId
              ? []
              : flowDoc?.nodes.some((n) => n.executor?.kind === 'agent')
                ? flowDoc.nodes
                    .filter((n) => n.kind === 'task' && n.executor?.kind === 'agent')
                    .map((n) => {
                      if (n.executor?.kind !== 'agent') return undefined;
                      const { agentRef, overrides } = n.executor;
                      const config = agentById.get(agentRef)?.config;
                      const nodeOverride =
                        overrides?.modelConfig ?? (overrides?.model ? { model: overrides.model } : undefined);
                      if (!config) return undefined;
                      const { key } = plannedModelRequest(agentRef, config.engine, {
                        workspaceId: previewWorkspaceId,
                        override: nodeOverride,
                      });
                      return expectedModelLabel(
                        modelPreviews,
                        key,
                        nodeOverride ? undefined : config.resolvedModelConfig,
                      );
                    })
                : workAgentRefs.map((ref) => {
                    const config = ref ? agentById.get(ref)?.config : undefined;
                    if (!ref || !config) return undefined;
                    const { key } = plannedModelRequest(ref, config.engine, {
                      workspaceId: previewWorkspaceId,
                    });
                    return expectedModelLabel(modelPreviews, key, config.resolvedModelConfig);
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
          selected: isMultiSelectActive ? multiSelectedIds.includes(node.id) : selectedNodeId === node.id,
          draggable: isCanvasNodeDraggable(effectiveBbTool),
          zIndex: 4,
          data: {
            kindTag: 'planNode',
            region: session?.regions.get(node.id),
            projected: !!session,
            attention: cardIndex.get(node.id)?.attention,
            node,
            hasOutgoingEdges: outgoingNodeIdSet.has(node.id),
            ...(secondLineMeta !== undefined ? { secondLineMeta } : {}),
            isChecked: multiSelectedIds.includes(node.id),
            isMultiSelectActive,
            compactStageFlow,
            ...(workOv?.width ? { customWidth: workOv.width } : {}),
            ...(workOv?.height ? { customHeight: workOv.height } : {}),
            isCardCollapsed: Boolean(workOv?.collapsed),
            display: workOv ?? {},
            onDisplay: patchDisplay,
            onResizeCard: handleResizeCard,
            hasMountedLease: Boolean(
              branchSummary || (node.kind === 'work' && node.workId && mountedWorkIds?.has(node.workId)),
            ),
            ...(branchSummary ? { branchSummary } : {}),
            rootSettlingHint: node.kind === 'root' && allChildWorksCompleted,
            isTerminalFlagged: Boolean(isPlanTerminalDone && node.id === terminalNodeId),
            hasConflictUpstream,
            ...(joinPresentation ? { joinPresentation } : {}),
            isChatAnchored: anchoredChatNodeId === node.id,
            isDimmed: Boolean(hoveredNodeId && !focusConnectedIds.has(node.id)),
            pendingGates: pendingGatesByPlanNodeId.get(node.id) ?? [],
            ...(onOpenNodeLocks ? { onOpenNodeLocks } : {}),
            ...(canConfirmDraftNode ? { onConfirmDraftNode: stableConfirmDraftNode } : {}),
            ...(canOpenNodeChat ? { onOpenNodeChat: stableOpenNodeChat } : {}),
            ...(canOpenSubGateModal ? { onOpenSubGateModal: stableOpenSubGateModal } : {}),
            onOpenFlowModal: stableOpenFlowModal,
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

      const groupNodes: Array<Node<AnyPlanCanvasNodeData>> = [];
      const measuredRects = new Map([...visibleRectsById, ...measuredBounds]);
      const names = new Map(nodes.filter((n) => n.kind !== 'root').map((n) => [n.id, n.title]));
      const additions = selectedIds.length
        ? selectedIds
        : nodes
            .filter((n) => n.kind !== 'root' && n.id === selectedNodeId && !collapsedByNode.has(n.id))
            .map((n) => n.id);
      const nodeMap = new Map(nodes.map((n) => [n.id, n]));
      for (const group of groups) {
        const collapsed = !!sidecar.groupOverrides?.[group.id]?.collapsed;
        const id = groupKey(group);
        const box = collapsed ? { ...group.anchor, ...groupSize } : groupBounds(group, measuredRects);
        if (collapsed) visibleRectsById.set(id, box);
        const members = group.members.flatMap((m) => nodeMap.get(m.nodeId) ?? []);
        const groupStats = session?.summary.groups.find((s) => s.groupId === group.id);
        const issue = groupStats?.attention;
        const summary = groupStats
          ? {
              done: groupStats.completed,
              total: groupStats.total,
              count: issue?.count ?? 0,
              first: issue
                ? {
                    id: issue.firstNodeId,
                    label: attentionLabels[issue.kind],
                  }
                : undefined,
            }
          : groupSummary(members, (n) => {
              if (n.status === 'awaiting_approval' || pendingGatesByPlanNodeId.has(n.id)) return '待审批';
              const join = session
                ? cardIndex.get(n.id)?.join?.progress
                : isAuthored(n) && n.kind === 'join'
                  ? buildJoinCardPresentation(nodes.filter(isAuthored), n, branchByWorkId).progress
                  : undefined;
              if (
                resolveEffectiveMergeStatus(
                  n,
                  n.kind === 'work' && n.workId ? branchByWorkId?.[n.workId] : undefined,
                ) === 'conflict' ||
                (join?.kind === 'blocked' && join.reason === 'conflict')
              )
                return '冲突';
              if (n.status === 'failed') return '失败';
              if (nodeLockWait(n)) return '等待资源锁';
              return n.status === 'waiting' ? '等待输入' : undefined;
            });
        if (collapsed && summary.first) {
          box.height = 114;
          visibleRectsById.set(id, box);
        }
        if (collapsed && expansion?.id === group.id) box.height += 46;
        groupNodes.push({
          id,
          type: 'canvasGroup',
          position: { x: box.x, y: box.y },
          style: { width: box.width, height: box.height, ...(!collapsed ? { pointerEvents: 'none' } : {}) },
          selectable: false,
          connectable: false,
          draggable: isCanvasNodeDraggable(effectiveBbTool),
          zIndex: 6,
          data: {
            kindTag: 'group',
            pending: expansion?.id === group.id ? expansion : null,
            group,
            collapsed,
            summary,
            edit,
            names,
            selectedIds: additions,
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
        const targetNode = nodeMap.get(re.to);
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
        const projection = projected?.find((e) => e.id === re.id);
        const linePattern = projection
          ? (
              {
                flowing: 'flowing_dashed',
                dashed: 'static_dashed',
                solid: 'solid',
                reference: 'source_ref',
              } as const
            )[projection.pattern]
          : resolvePlanEdgeLinePattern({
              kind: re.kind,
              targetStatus: targetNode?.status,
              targetDraft: targetNode?.draft,
              targetEffectiveMergeStatus,
              dashed: re.dashed,
            });
        const isFlowing = linePattern === 'flowing_dashed';
        const isDimmed = Boolean(
          !isSourceRef &&
            hoveredNodeId &&
            (collapsedByNode.get(mappedSource) ?? mappedSource) !== hoveredNodeId &&
            (collapsedByNode.get(mappedTarget) ?? mappedTarget) !== hoveredNodeId,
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
        const compact =
          sidecar.workOverrides[mappedSource]?.collapsed ||
          sidecar.workOverrides[mappedTarget]?.collapsed ||
          sidecar.materialOverrides?.[mappedSource]?.collapsed ||
          sidecar.materialOverrides?.[mappedTarget]?.collapsed;
        const route = isRerouted || isSourceRef || compact ? undefined : routeMap[re.id];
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
          animated: projection ? isFlowing : isSourceRef ? false : flowState.animated,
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
            ...(projection?.bundle
              ? {
                  count: projection.count,
                  ...(projection.count > 1 ? { label: '×' + projection.count } : {}),
                }
              : {}),
            renderEdge: re,
            obstacles,
            isDimmed,
            isFlowing,
          },
        });
      }

      for (const m of sidecar.materials) {
        if (projected || !hasBody(m)) continue;
        const refs = collectMaterialSourceRefs(m.source);
        for (const srcNodeId of refs.nodeIds) {
          if (!visibleRectsById.has(srcNodeId) && !collapsedByNode.has(srcNodeId)) continue;
          nextEdges.push({
            id: `origin-node-${srcNodeId}-${m.id}`,
            source: srcNodeId,
            target: m.id,
            sourceHandle: 'out',
            targetHandle: 'in',
            type: 'default',
            selectable: false,
            style: { stroke: 'var(--accent)', strokeDasharray: '2 5', strokeWidth: 1.5 },
          });
        }
        for (const srcMatId of refs.materialIds) {
          if (srcMatId === m.id || !visibleRectsById.has(srcMatId)) continue;
          nextEdges.push({
            id: `origin-mat-${srcMatId}-${m.id}`,
            source: srcMatId,
            target: m.id,
            sourceHandle: 'ref-out',
            targetHandle: 'in',
            type: 'default',
            selectable: false,
            style: { stroke: 'var(--accent)', strokeDasharray: '2 5', strokeWidth: 1.5 },
          });
        }
      }
      return {
        nextNodes: [...groupNodes, ...planNodesOut, ...materialNodesOut],
        nextEdges: projectEdges(nextEdges, collapsedByNode),
      };
    },
    [
      expansion,
      session,
      hydrated,
      buildOuterInputs,
      groups,
      collapsedByNode,
      edit,
      selectedIds,
      measuredBounds,
      renderEdges,
      projected,
      nodes,
      edges,
      visibleNodes,
      manualPositions,
      selectedNodeId,
      multiSelectedIds,
      selectedSidecarIds,
      isMultiSelectActive,
      hoveredNodeId,
      runIndex,
      workStatesById,
      flows,
      sidecar,
      effectiveBbTool,
      patchDisplay,
      patchMaterial,
      handleResizeCard,
      handleUpdateMaterialTitle,
      editMaterial,
      mountedWorkIds,
      branchByWorkId,
      allChildWorksCompleted,
      planStatus,
      anchoredChatNodeId,
      pendingGatesByPlanNodeId,
      canConfirmDraftNode,
      onOpenNodeLocks,
      stableConfirmDraftNode,
      canOpenNodeChat,
      stableOpenNodeChat,
      canOpenSubGateModal,
      stableOpenSubGateModal,
      stableOpenFlowModal,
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
      agentById,
      modelPreviews,
      previewWorkspaceId,
    ],
  );

  const runElkLayout = useCallback(
    async (fitAfter = true, forceReset = false) => {
      const seq = ++layoutSeqRef.current;
      setLayouting(true);
      try {
        const outerInputs = buildOuterInputs();
        const measured = collectPlanMeasured(rfRef.current, outerInputs.gNodes);
        const laid = await layoutGenericGraphWithElk(outerInputs.gNodes, outerInputs.gEdges, getPlanElk(), {
          measured,
          measureLabel: estimateLabelSize,
        });
        if (seq !== layoutSeqRef.current) return;

        const measuredById = new Map(rfNodesRef.current.map((n) => [n.id, n]));
        const nodeSizes: Record<string, { readonly width: number; readonly height: number }> = {};
        for (const gn of outerInputs.gNodes) {
          const m = measured.get(gn.id);
          const card = sidecarRef.current.workOverrides[gn.id];
          nodeSizes[gn.id] = card?.collapsed
            ? { width: gn.defaultWidth ?? 328, height: gn.defaultHeight ?? 46 }
            : {
                width: Math.max(m?.width ?? 0, gn.defaultWidth ?? 328),
                height: Math.max(m?.height ?? 0, gn.defaultHeight ?? 148),
              };
        }
        const materialRects: CanvasRect[] = sidecarRef.current.materials.map((m) => {
          const measured = measuredById.get(m.id);
          return {
            x: m.x,
            y: m.y,
            ...materialSize(m, sidecarRef.current, measured?.measured),
          };
        });
        const finalPositions = reconcilePlanNodePositions({
          nodeIds: outerInputs.gNodes.map((n) => n.id),
          elkPositions: laid.positions,
          prevPositions: positionsRef.current,
          manualPositions: manualPositionsRef.current,
          nodeSizes,
          materialRects,
          edges: outerInputs.gEdges.map((e) => ({ from: e.source, to: e.target })),
          forceReset,
          gap: 48,
        });

        // Keep expanded groups rigid during explicit layout.
        if (forceReset) {
          const reserved = new Map(materialRects.map((r, i) => [`material:${i}`, r]));
          const memberIds = new Set(groups.flatMap((g) => g.members.map((m) => String(m.nodeId))));
          for (const [id, point] of Object.entries(finalPositions))
            if (!memberIds.has(id)) reserved.set(id, { width: 328, height: 148, ...nodeSizes[id], ...point });
          for (const g of groups) {
            if (sidecarRef.current.groupOverrides?.[g.id]?.collapsed) continue;
            const first = g.members.find((m) => finalPositions[m.nodeId]);
            if (!first) continue;
            const point = finalPositions[first.nodeId];
            if (!point) continue;
            const moved = { ...g, anchor: { x: point.x - first.offset.x, y: point.y - first.offset.y } };
            const bounds = groupBounds(moved, rects());
            const shift = avoidCards(bounds, Array.from(reserved.values()));
            const anchor = { x: moved.anchor.x + shift.x, y: moved.anchor.y + shift.y };
            reserved.set(groupKey(g), { ...bounds, x: bounds.x + shift.x, y: bounds.y + shift.y });
            for (const [key, position] of Object.entries(memberPositions({ ...g, anchor })))
              if (finalPositions[key]) finalPositions[key] = position;
          }
        }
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

        if (forceReset) {
          updateSidecar((prev) => arrangeGroups(prev, finalPositions), true);
        }
        for (const g of collapsedGroups) delete finalPositions[groupKey(g)];
        const queue = saveQueueRef.current;
        if (queue && !forceReset) {
          const baseline = queue.rememberLayout(sidecarRef.current, finalPositions);
          if (baseline !== sidecarRef.current) publishSidecar(baseline);
        }
        positionsRef.current = finalPositions;
        routesRef.current = nextRoutes;
        const { nextNodes, nextEdges } = buildRfElements(finalPositions, nextRoutes, {
          ignoreManual: forceReset,
        });
        setRfNodes((prev) => mergePlanNodesPreservingMeasured(prev, nextNodes));
        setRfEdges(nextEdges);
        if (fitAfter && !pendingFocusRef.current) {
          window.requestAnimationFrame(() => {
            if (seq !== layoutSeqRef.current) return;
            const fit = shouldFitCanvas({
              explicit: forceReset,
              hasViewport: !!sidecarRef.current.viewport,
              hasMoved: viewportSet.current,
            });
            if (!fit) {
              setViewInitialized(true);
              return;
            }
            viewportSet.current = true;
            void rfRef.current?.fitView(getPlanFitViewOptions(0)).then(
              () => setViewInitialized(true),
              () => setViewInitialized(true),
            );
          });
        } else setViewInitialized(true);
      } catch (error) {
        if (seq === layoutSeqRef.current) {
          setViewInitialized(true);
          reportSaveError.current?.(error instanceof Error ? error.message : '画布布局失败');
        }
      } finally {
        if (seq === layoutSeqRef.current) setLayouting(false);
      }
    },
    [
      buildOuterInputs,
      buildRfElements,
      setRfNodes,
      publishSidecar,
      collapsedGroups,
      updateSidecar,
      groups,
      rects,
    ],
  );

  const runElkLayoutRef = useRef(runElkLayout);
  runElkLayoutRef.current = runElkLayout;

  // Flow nodes keep their callbacks between renders. Avoid retaining an earlier
  // render's detail maps each time clearing selection and loading a group alternate.
  const selectedSidecarRef = useRef(selectedSidecarIds);
  useLayoutEffect(() => {
    selectedSidecarRef.current = selectedSidecarIds;
  }, [selectedSidecarIds]);
  const handleDeleteSelectedSidecar = useCallback(
    (idsOverride?: readonly string[]) => {
      const targets = idsOverride ?? selectedSidecarRef.current;
      if (targets.length === 0) return;
      updateSidecar((prev) => deleteSidecarItems(prev, targets), true);
      setSelectedSidecarIds((prev) => prev.filter((id) => !targets.includes(id)));
    },
    [updateSidecar],
  );

  useEffect(() => {
    if (!canvasActionsRef) return;
    canvasActionsRef.current = {
      placeNode: (id, position, revealPrompt) =>
        patchDisplay(id, { position, ...(revealPrompt ? { bodyExpanded: true } : {}) }),
      layout: () => {
        positionsRef.current = {};

        void runElkLayoutRef.current(true, true);
      },
      fitView: () => {
        rfRef.current?.fitView(getPlanFitViewOptions(160));
      },
      addExtractedMaterial: (
        draft: ExtractedMaterialDraft,
        anchorClient?: { readonly x: number; readonly y: number; readonly centered?: boolean },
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
        if (!createdMaterial || !hasBody(createdMaterial)) {
          updateSidecar(() => added, true);
          return null;
        }
        const existingObstacles = Array.from(projectionRects().values());
        const placed = findNonOverlapPositionForNewItem({
          id: materialId,
          desired: {
            x: createdMaterial.x - (anchorClient?.centered ? createdMaterial.width / 2 : 0),
            y: createdMaterial.y - (anchorClient?.centered ? createdMaterial.height / 2 : 0),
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
      createGroup,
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
      getNodeRect: (nodeId: string) => {
        const node = visibleNodes.find((n) => n.id === nodeId);
        if (!node) return null;
        const pos = manualPositions[nodeId] ?? positionsRef.current[nodeId];
        if (!pos) return null;
        const m = rfNodesRef.current.find((n) => n.id === nodeId);
        const ov = sidecarRef.current.workOverrides[nodeId];
        const sz = resolvePlanNodeRectSize(node, {
          isCollapsed: Boolean(ov?.collapsed),
          overrideWidth: ov?.width,
          overrideHeight: ov?.height,
          measuredWidth: m?.measured?.width,
          measuredHeight: m?.measured?.height,
        });
        return { x: pos.x, y: pos.y, width: sz.width, height: sz.height };
      },
      editMaterial,
      getMaterialById: (materialId: string) =>
        sidecarRef.current.materials.flatMap((m) => hydrated(m) ?? []).find((m) => m.id === materialId),
      findFreePositionNear: (desired) => {
        const existingObstacles = Array.from(projectionRects().values());
        return findNonOverlapPositionForNewItem({
          id: '__qc_new__',
          desired,
          existingObstacles,
        });
      },
      computeMaterialBatchRects: (count, sourceRefs, anchorNodeId, sidecarStateOverride) => {
        const prevSidecar = sidecarStateOverride ?? sidecarRef.current;
        const rectById = projectionRects(prevSidecar);
        const existingObstacles = Array.from(rectById.values());
        const sourceRects: CanvasRect[] = [];
        for (const nid of sourceRefs.nodeIds) {
          const r = rectById.get(nid);
          if (r) sourceRects.push(r);
        }
        for (const mid of sourceRefs.materialIds) {
          const r = rectById.get(mid);
          if (r) sourceRects.push(r);
        }
        const rootNode = nodes.find((n) => n.kind === 'root');
        const fallbackRect =
          (anchorNodeId ? rectById.get(anchorNodeId) : undefined) ??
          (rootNode ? rectById.get(rootNode.id) : undefined);
        return computeMaterialBatchRects({
          count,
          sourceRects,
          ...(fallbackRect ? { fallbackRect } : {}),
          existingObstacles,
        });
      },
      flushPendingSidecarSave: flushSidecar,
      reloadSidecarFromServer: reloadSidecar,
      getSidecarRevision: () => saveQueueRef.current?.revision ?? 0,
      getMaterials: () => sidecarRef.current.materials.flatMap((m) => hydrated(m) ?? []),
      clearSidecarSelection: () => setSelectedSidecarIds([]),
      sendSidecarToAssistant: (ids: readonly string[]) => {
        if (!onSendSelectionToAssistant || !sidecarClient || !planId) return;
        const idSet = new Set(ids);
        void (async () => {
          const saved = await reloadSidecar({ requireSaved: true, materialIds: ids });
          if (!saved) return;
          const selectedMaterials = saved.state.materials
            .filter((m) => idSet.has(m.id))
            .flatMap((m) => hydrated(m) ?? []);
          const materialRefs = await prepareMaterialContext(
            sidecarClient,
            asPlanId(planId),
            selectedMaterials,
          );
          onSendSelectionToAssistant(
            buildAssistantBriefFromSelection({
              selectedMaterials,
              selectedNodes: nodes.filter((n) => idSet.has(n.id)),
              materialRefs,
            }),
          );
        })().catch((error: Error) => reportSaveError.current?.(error.message));
      },
    };
    return () => {
      canvasActionsRef.current = null;
    };
  }, [
    canvasActionsRef,
    projectionRects,
    manualPositions,
    patchDisplay,

    updateSidecar,
    handleUndoBlackboard,
    createGroup,
    handleDeleteSelectedSidecar,
    onClearMultiSelection,
    onSelectNode,
    onSendSelectionToAssistant,
    nodes,
    visibleNodes,
    planId,
    sidecarClient,
    editMaterial,
    flushSidecar,
    reloadSidecar,
    hydrated,
  ]);

  useEffect(() => {
    const { nextNodes, nextEdges } = buildRfElements(positionsRef.current, routesRef.current);
    setRfNodes((prev) => mergePlanNodesPreservingMeasured(prev, nextNodes));
    setRfEdges(nextEdges);
  }, [buildRfElements, setRfNodes]);

  useEffect(() => {
    if (!displayReady || !flowReady) return undefined;
    if (!viewportSet.current && sidecarRef.current.viewport) {
      viewportSet.current = true;
      const viewport = sidecarRef.current.viewport;
      // Desktop coordinates are persisted without the mobile zoom and tool strips.
      const stage = document.querySelector('[data-testid="canvas-stage"] .react-flow');
      let restored = viewport;
      if (window.innerWidth <= 640 && stage) {
        const bottom = stage.clientHeight - 120;
        const groups =
          sidecarRef.current.groups?.filter((g) => sidecarRef.current.groupOverrides?.[g.id]?.collapsed) ??
          [];
        const visible = groups.filter(
          ({ anchor }) =>
            anchor.x * viewport.zoom + viewport.x >= 0 &&
            (anchor.x + groupSize.width) * viewport.zoom + viewport.x <= stage.clientWidth &&
            anchor.y * viewport.zoom + viewport.y >= 0 &&
            anchor.y * viewport.zoom + viewport.y < stage.clientHeight,
        );
        const last = Math.max(...visible.map(({ anchor }) => anchor.y));
        if (Number.isFinite(last) && viewport.y + (last + 132) * viewport.zoom > bottom) {
          const zoom = Math.max(0.18, Math.min(viewport.zoom, (bottom - 10) / (last + 132)));
          restored = { ...viewport, zoom, y: Math.min(viewport.y, bottom - (last + 132) * zoom) };
        }
      }
      void rfRef.current?.setViewport(restored).finally(() => setViewInitialized(true));
    }
    if (topologyKey === lastTopoKeyRef.current) return undefined;
    const timer = window.setTimeout(() => {
      const initial = !lastTopoKeyRef.current;
      lastTopoKeyRef.current = topologyKey;
      void runElkLayoutRef.current(initial);
    }, 35);
    return () => window.clearTimeout(timer);
  }, [topologyKey, displayReady, flowReady]);

  // React Flow measures restored cards asynchronously. Correct only a group
  // that has just appeared or whose member dimensions have changed.
  const measuredGroups = useRef(new Map<string, string>());
  // Node data contains callbacks. Capturing the previous RF array in their render
  // scope would retain every previous flow graph through those callbacks.
  const measurementKey = rfNodes
    .map((n) => [n.id, n.measured?.width, n.measured?.height, n.dragging].join(':'))
    .join('|');

  useEffect(() => {
    if (!displayReady || !flowReady || layouting || topologyKey !== lastTopoKeyRef.current) return;
    const frame = requestAnimationFrame(() => {
      if (!measurementKey) return;
      const current = rfNodesRef.current;
      if (current.some((n) => n.dragging)) return;
      const visible = projectionRects();
      const measured = new Map(current.map((n) => [n.id, n]));
      for (const g of groups) {
        if (sidecarRef.current.groupOverrides?.[g.id]?.collapsed) {
          measuredGroups.current.delete(g.id);
          continue;
        }
        const members = g.members.filter((m) => visibleIds.has(m.nodeId)).map((m) => measured.get(m.nodeId));
        if (!members.length) continue;
        if (members.some((n) => !n?.measured?.width || !n.measured.height)) continue;
        const signature = JSON.stringify(
          members.map((n) => [n?.id, n?.measured?.width, n?.measured?.height]),
        );
        if (measuredGroups.current.get(g.id) === signature) continue;
        measuredGroups.current.set(g.id, signature);
        setMeasuredBounds(visible);
        const state = sidecarRef.current;
        const corrected = correctExpandedGroup(state, g, visible);
        if (corrected !== state) {
          updateSidecar(() => corrected);
          return;
        }
      }
      const focus = pendingMember.current;
      if (!focus) return;
      const target = measured.get(focus);
      const rect = visible.get(focus);
      if (!target?.measured?.width || !target.measured.height || !rect) return;
      const center = measuredCenter(rect);
      pendingMember.current = null;
      const mobile = window.innerWidth <= 640;
      const paneHeight =
        document.querySelector('[data-testid="canvas-stage"] .react-flow')?.clientHeight ??
        window.innerHeight;
      const zoom = mobile
        ? Math.max(
            0.18,
            Math.min(1, (window.innerWidth - 100) / rect.width, (paneHeight - 150) / (2 * rect.height + 80)),
          )
        : 1;
      void rfRef.current?.setCenter(center.x, center.y + (mobile ? 110 / zoom : 0), {
        zoom,
        duration: 200,
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [
    measurementKey,
    groups,
    displayReady,
    flowReady,
    layouting,
    topologyKey,
    updateSidecar,
    projectionRects,
    visibleIds,
  ]);
  useEffect(() => {
    if (!focusTarget || focusTarget.seq <= lastFocusedSeqRef.current) return undefined;
    if (layouting || topologyKey !== lastTopoKeyRef.current) return undefined;
    if (!measurementKey) return;
    const targetNode = rfNodesRef.current.find(
      (n) => n.id === (collapsedByNode.get(focusTarget.rfNodeId) ?? focusTarget.rfNodeId),
    );
    if (!targetNode) return undefined;

    lastFocusedSeqRef.current = focusTarget.seq;
    pendingFocusRef.current = null;
    const raf = window.requestAnimationFrame(() => {
      try {
        rfRef.current?.fitView({
          nodes: [{ id: targetNode.id }],
          duration: 300,
          padding: 0.35,
          maxZoom: 1.15,
        });
      } catch {
        // ignore
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [focusTarget, measurementKey, layouting, topologyKey, collapsedByNode]);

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

  const handleNodeDragStart = useCallback(
    (
      _ev: unknown,
      draggedNode?: Node<AnyPlanCanvasNodeData>,
      draggedNodes?: Array<Node<AnyPlanCanvasNodeData>>,
    ) => {
      if (!isMultiSelectActive) {
        rfMultiDragRef.current = null;
        return;
      }
      const targets =
        draggedNodes && draggedNodes.length > 0 ? draggedNodes : draggedNode ? [draggedNode] : [];
      const anchor = targets.find((n) => !n.id.includes('::sub::'));
      const selAnnos = (sidecarRef.current.annotations ?? []).filter((a) =>
        selectedSidecarIdsRef.current.includes(a.id),
      );
      if (!anchor || selAnnos.length === 0) {
        rfMultiDragRef.current = null;
        return;
      }
      const initialPlanPos: Record<string, { x: number; y: number }> = {};
      for (const id of multiSelectedIdsRef.current) {
        const pos = positionsRef.current[id];
        if (pos) initialPlanPos[id] = { x: pos.x, y: pos.y };
      }
      rfMultiDragRef.current = {
        anchorId: anchor.id,
        anchorStartX: anchor.position.x,
        anchorStartY: anchor.position.y,
        initialPlanPos,
        initialAnnotations: selAnnos,
      };
    },
    [isMultiSelectActive],
  );

  const handleNodeDrag = useCallback(
    (
      _ev: unknown,
      draggedNode?: Node<AnyPlanCanvasNodeData>,
      draggedNodes?: Array<Node<AnyPlanCanvasNodeData>>,
    ) => {
      if (draggedNode?.data.kindTag === 'group' && !draggedNode.data.collapsed) {
        const { group } = draggedNode.data;
        const initial = groupBounds(group, rects());
        const dx = draggedNode.position.x - initial.x,
          dy = draggedNode.position.y - initial.y;
        const members = new Map(group.members.map((m) => [m.nodeId, m.offset]));
        setRfNodes((prev) =>
          prev.map((n) => {
            const offset = members.get(n.id as PlanNodeId);
            return offset
              ? { ...n, position: { x: group.anchor.x + offset.x + dx, y: group.anchor.y + offset.y + dy } }
              : n;
          }),
        );
        return;
      }
      const state = rfMultiDragRef.current;
      if (!state) return;
      const targets =
        draggedNodes && draggedNodes.length > 0 ? draggedNodes : draggedNode ? [draggedNode] : [];
      const anchor = targets.find((n) => n.id === state.anchorId);
      if (!anchor) return;
      const dx = Math.round(anchor.position.x - state.anchorStartX);
      const dy = Math.round(anchor.position.y - state.anchorStartY);
      const nextDrafts: Record<string, CanvasAnnotationRegion> = {};
      for (const anno of state.initialAnnotations) {
        nextDrafts[anno.id] = { ...anno, x: anno.x + dx, y: anno.y + dy };
      }
      setDraftAnnotations(nextDrafts);
    },
    [rects, setRfNodes],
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

      if (draggedNode?.data.kindTag === 'group') {
        const { group, collapsed } = draggedNode.data;
        const from = collapsed ? group.anchor : groupBounds(group, rects());
        edit({
          kind: 'move',
          group,
          delta: { x: draggedNode.position.x - from.x, y: draggedNode.position.y - from.y },
        });
        return;
      }
      const annoUpdates = new Map<string, { x: number; y: number }>();
      const multiState = rfMultiDragRef.current;
      rfMultiDragRef.current = null;
      setDraftAnnotations({});
      if (multiState) {
        const anchor = topLevelTargets.find((n) => n.id === multiState.anchorId);
        if (anchor) {
          const dx = Math.round(anchor.position.x - multiState.anchorStartX);
          const dy = Math.round(anchor.position.y - multiState.anchorStartY);
          if (dx !== 0 || dy !== 0) {
            for (const anno of multiState.initialAnnotations) {
              annoUpdates.set(anno.id, { x: anno.x + dx, y: anno.y + dy });
            }
          }
        }
      }

      if (topLevelTargets.length === 0 && annoUpdates.size === 0) return;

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

      if (materialUpdates.size > 0 || annoUpdates.size > 0 || hasPlanUpdates) {
        updateSidecar(
          (sc) =>
            applyCanvasDrag(sc, {
              positions: planPosUpdates,
              materials: materialUpdates,
              annotations: annoUpdates,
            }),
          true,
          hasPlanUpdates && multiState ? { nodePositions: multiState.initialPlanPos } : undefined,
        );
      }

      if (hasPlanUpdates) {
        positionsRef.current = {
          ...positionsRef.current,
          ...planPosUpdates,
        };
      }
    },
    [updateSidecar, edit, rects],
  );

  const handleAnnoMultiDragStart = useCallback(() => {
    const initialPlanPos: Record<string, { x: number; y: number }> = {};
    for (const id of multiSelectedIdsRef.current) {
      const pos = positionsRef.current[id];
      if (pos) initialPlanPos[id] = { x: pos.x, y: pos.y };
    }
    const selSet = new Set(selectedSidecarIdsRef.current);
    const initialMaterials = sidecarRef.current.materials.filter((m) => selSet.has(m.id));
    const initialAnnotations = (sidecarRef.current.annotations ?? []).filter((a) => selSet.has(a.id));
    annoMultiDragRef.current = { initialPlanPos, initialMaterials, initialAnnotations };
  }, []);

  const handleAnnoMultiDragMove = useCallback(
    (dx: number, dy: number) => {
      const state = annoMultiDragRef.current;
      if (!state) return;
      const nextDrafts: Record<string, CanvasAnnotationRegion> = {};
      for (const anno of state.initialAnnotations) {
        nextDrafts[anno.id] = { ...anno, x: anno.x + dx, y: anno.y + dy };
      }
      setDraftAnnotations(nextDrafts);

      const nextNodePos = new Map<string, { x: number; y: number }>();
      for (const [id, pos] of Object.entries(state.initialPlanPos)) {
        nextNodePos.set(id, { x: pos.x + dx, y: pos.y + dy });
      }
      for (const mat of state.initialMaterials) {
        nextNodePos.set(mat.id, { x: mat.x + dx, y: mat.y + dy });
      }
      if (nextNodePos.size > 0) {
        const updatedPositions = { ...positionsRef.current };
        for (const [id, pos] of nextNodePos) {
          if (state.initialPlanPos[id]) updatedPositions[id] = pos;
        }
        positionsRef.current = updatedPositions;
        setRfNodes((prev) =>
          prev.map((n) => {
            const p = nextNodePos.get(n.id);
            return p ? { ...n, position: p } : n;
          }),
        );
      }
    },
    [setRfNodes],
  );

  const handleAnnoMultiDragEnd = useCallback(
    (dx: number, dy: number) => {
      const state = annoMultiDragRef.current;
      annoMultiDragRef.current = null;
      setDraftAnnotations({});
      if (!state || (dx === 0 && dy === 0)) return;

      const matUpdates = new Map<string, { x: number; y: number }>();
      for (const m of state.initialMaterials) {
        matUpdates.set(m.id, { x: m.x + dx, y: m.y + dy });
      }
      const annoUpdates = new Map<string, { x: number; y: number }>();
      for (const a of state.initialAnnotations) {
        annoUpdates.set(a.id, { x: a.x + dx, y: a.y + dy });
      }
      const hasPlanUpdates = Object.keys(state.initialPlanPos).length > 0;
      const planUpdates: Record<string, { x: number; y: number }> = {};
      for (const [id, pos] of Object.entries(state.initialPlanPos)) {
        planUpdates[id] = { x: pos.x + dx, y: pos.y + dy };
      }
      if (matUpdates.size > 0 || annoUpdates.size > 0 || hasPlanUpdates) {
        updateSidecar(
          (sc) =>
            applyCanvasDrag(sc, { positions: planUpdates, materials: matUpdates, annotations: annoUpdates }),
          true,
          hasPlanUpdates ? { nodePositions: state.initialPlanPos } : undefined,
        );
      }

      if (hasPlanUpdates) {
        positionsRef.current = { ...positionsRef.current, ...planUpdates };
      }
    },
    [updateSidecar],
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
      if (Date.now() < suppressRfSelectionUntilRef.current) {
        return;
      }
      const summary = selectedNodes.map((sn) => ({
        id: sn.id,
        kindTag: sn.data.kindTag,
        ...(sn.data.kindTag === 'planNode' ? { nodeKind: sn.data.node.kind } : {}),
      }));
      const annoIds = new Set((sidecarRef.current.annotations ?? []).map((a) => a.id));
      const reconciled = reconcileCanvasSelection(
        summary,
        multiSelectedIdsRef.current,
        selectedSidecarIdsRef.current,
        annoIds,
      );
      if (!reconciled.changed) return;
      if (reconciled.sidecarChanged) {
        selectedSidecarIdsRef.current = reconciled.nextSidecarIds;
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
      if (document.querySelector('dialog.material-dialog[open], .modal-backdrop')) return;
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

  const waitingNodes = visibleNodes.filter(nodeLockWait);
  return (
    <div ref={stageRef} className="plan-rf-root" data-testid="canvas-stage">
      {session?.error ? (
        <button className="canvas-group-notice" type="button" onClick={session.retry}>
          画布加载失败，重试
        </button>
      ) : session?.pending ? (
        <output className="canvas-group-notice">正在加载画布…</output>
      ) : null}
      {groupNotice && <output className="canvas-group-notice">{groupNotice}</output>}
      {emptyGuide && loadedPlanId === planId && filteredNodes.length === 0 && !hasSidecarContent(sidecar) && (
        <CanvasEmptyGuide actions={emptyGuide} />
      )}
      {onOpenNodeLocks && waitingNodes.length > 0 && (
        <details className="plan-mobile-lock-waits" data-testid="plan-mobile-lock-waits">
          <summary>等待资源锁 · {waitingNodes.length}</summary>
          <div className="resource-lock-list">
            {waitingNodes.map((node) => (
              <ResourceLockWaitBadge key={node.id} node={node} onOpen={onOpenNodeLocks} detached />
            ))}
          </div>
        </details>
      )}
      <div className="plan-rf-floating-controls">
        <button
          type="button"
          data-testid="plan-auto-layout-btn"
          disabled={layouting}
          onClick={() => {
            positionsRef.current = {};

            void runElkLayout(true, true);
          }}
        >
          {layouting ? '整理中…' : '整理布局'}
        </button>
        <button
          type="button"
          data-testid="plan-fit-view-btn"
          onClick={() => rfRef.current?.fitView(getPlanFitViewOptions(160))}
        >
          适应画布
        </button>
      </div>

      <div
        onPointerDownCapture={(e) => {
          if (effectiveBbTool !== 'select' || editingAnnotationId || e.button !== 0) {
            marqueeStartRef.current = null;
            return;
          }
          const el = e.target as HTMLElement | null;
          if (!el?.closest('.react-flow__pane')) {
            marqueeStartRef.current = null;
            return;
          }
          if (
            el.closest(
              '.react-flow__node, .react-flow__edge, .bb-annotation-header, .bb-annotation-edge, .bb-annotation-toolbar, .bb-annotation-resize, .bb-annotation-editor, .plan-multiselect-floating-bar, button, input, textarea',
            )
          ) {
            marqueeStartRef.current = null;
            return;
          }
          const prePlanIds = [...multiSelectedIdsRef.current];
          if (
            selectedNodeId &&
            selectedNodeId !== 'root' &&
            !prePlanIds.includes(selectedNodeId as PlanNodeId)
          ) {
            prePlanIds.push(selectedNodeId as PlanNodeId);
          }
          marqueeStartRef.current = {
            x: e.clientX,
            y: e.clientY,
            additive: e.shiftKey || e.ctrlKey || e.metaKey,
            prePlanIds,
            preSidecarIds: [...selectedSidecarIdsRef.current],
          };
        }}
        onPointerUpCapture={(e) => {
          if (!(e.target as Element).closest('button,input,textarea,.plan-multiselect-floating-bar'))
            setSelectionAnchor({ x: e.clientX, y: e.clientY });
          const start = marqueeStartRef.current;
          marqueeStartRef.current = null;
          if (start && rfRef.current && Math.hypot(e.clientX - start.x, e.clientY - start.y) >= 4) {
            const p1 = rfRef.current.screenToFlowPosition({ x: start.x, y: start.y });
            const p2 = rfRef.current.screenToFlowPosition({ x: e.clientX, y: e.clientY });
            const marqueeRect: CanvasRect = {
              x: Math.min(p1.x, p2.x),
              y: Math.min(p1.y, p2.y),
              width: Math.abs(p2.x - p1.x),
              height: Math.abs(p2.y - p1.y),
            };
            const allAnnos = sidecarRef.current.annotations ?? [];
            const annoIdSet = new Set(allAnnos.map((a) => a.id));
            const prevAnnoIds = start.preSidecarIds.filter((id) => annoIdSet.has(id));
            const nextAnnoIds = selectAnnotationsInMarquee(
              marqueeRect,
              allAnnos,
              prevAnnoIds,
              start.additive,
            );
            if (start.additive) {
              suppressRfSelectionUntilRef.current = Date.now() + 250;
              const prevMaterialIds = start.preSidecarIds.filter((id) => !annoIdSet.has(id));
              const fgNodes = rfNodesRef.current
                .filter((n) => !n.id.includes('::sub::'))
                .map((n) => ({
                  id: n.id,
                  kindTag: n.data.kindTag,
                  ...(n.data.kindTag === 'planNode' ? { nodeKind: n.data.node.kind } : {}),
                  rect: {
                    x: n.position.x,
                    y: n.position.y,
                    width: n.measured?.width ?? (n.data.kindTag === 'bbMaterial' ? 280 : 328),
                    height: n.measured?.height ?? (n.data.kindTag === 'bbMaterial' ? 160 : 148),
                  },
                }));
              const { nextPlanIds, nextMaterialIds } = selectForegroundInMarquee(
                marqueeRect,
                fgNodes,
                start.prePlanIds,
                prevMaterialIds,
                true,
              );
              const prevPlanSet = new Set(multiSelectedIdsRef.current);
              const nextPlanSet = new Set(nextPlanIds);
              for (const id of nextPlanIds) {
                if (!prevPlanSet.has(id)) onToggleMultiSelectRef.current(id, true);
              }
              for (const id of multiSelectedIdsRef.current) {
                if (!nextPlanSet.has(id)) onToggleMultiSelectRef.current(id, false);
              }
              if (nextPlanIds.length + nextMaterialIds.length + nextAnnoIds.length >= 2) {
                onSelectNode(null);
              }
              const merged = [...new Set([...nextMaterialIds, ...nextAnnoIds])];
              selectedSidecarIdsRef.current = merged;
              setSelectedSidecarIds(merged);
            } else {
              const nonAnnoIds = selectedSidecarIdsRef.current.filter((id) => !annoIdSet.has(id));
              const merged = [...new Set([...nonAnnoIds, ...nextAnnoIds])];
              selectedSidecarIdsRef.current = merged;
              setSelectedSidecarIds(merged);
            }
          }
        }}
        className="plan-rf-stage"
        style={{ visibility: viewInitialized ? 'visible' : 'hidden' }}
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
            {selectedIds.length >= 2 && (
              <button type="button" onClick={createGroup}>
                折叠为组
              </button>
            )}
            <span className="mono">已选 {totalMultiSelectedCount} 项</span>
            {onDeriveFromSelection &&
              (multiSelectedIds.length > 0 ||
                sidecar.materials.some((m) => selectedSidecarIds.includes(m.id))) && (
                <button
                  type="button"
                  className="btn-amber-solid"
                  data-testid="multiselect-derive-node-btn"
                  onClick={(ev) => {
                    const selSet = new Set<string>(multiSelectedIds);
                    const selectedNodes = nodes.filter((n) => selSet.has(n.id));
                    const selectedMaterials = sidecar.materials
                      .flatMap((m) => hydrated(m) ?? [])
                      .filter((m) => selectedSidecarIds.includes(m.id));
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
            <button
              type="button"
              className="danger"
              data-testid="multiselect-delete-btn"
              onClick={() => {
                if (!editingAnnotationId) setPendingMultiDelete(true);
              }}
            >
              删除
            </button>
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
                  const sz = resolvePlanNodeRectSize(planNode, {
                    isCollapsed: Boolean(ov?.collapsed),
                    overrideWidth: ov?.width,
                    overrideHeight: ov?.height,
                    measuredWidth: m?.measured?.width,
                    measuredHeight: m?.measured?.height,
                  });
                  rects.push({ x: pos.x, y: pos.y, width: sz.width, height: sz.height });
                }
                for (const id of selectedSidecarIds) {
                  const mat = sidecar.materials.find((m) => m.id === id);
                  if (mat) {
                    const m = measuredById.get(id);
                    rects.push({
                      x: mat.x,
                      y: mat.y,
                      ...materialSize(mat, sidecarRef.current, m?.measured),
                    });
                    continue;
                  }
                  const anno = (sidecar.annotations ?? []).find((a) => a.id === id);
                  if (anno) {
                    rects.push({ x: anno.x, y: anno.y, width: anno.width, height: anno.height });
                  }
                }
                if (rects.length === 0) return;
                const wrapped = computeAnnotationWrapRect(rects);
                const annoId = `anno-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
                const region = createAnnotationRegion({ id: annoId, ...wrapped });
                updateSidecar((prev) => addAnnotationInSidecar(prev, region), true);
                onClearMultiSelection?.();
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
            setFlowReady(true);
          }}
          onNodesChange={handleNodesChange}
          onConnect={handleConnect}
          onNodeMouseEnter={(_ev, node) => {
            setHoveredNodeId(node.id);
          }}
          onNodeMouseLeave={() => setHoveredNodeId(null)}
          onSelectionChange={handleSelectionChange}
          onNodeClick={(ev, node) => {
            if (ev.target instanceof Element && ev.target.closest('.bb-collapse-btn')) return;
            if (node.data.kindTag === 'group') return;
            if (node.data.kindTag === 'bbMaterial') {
              const additive = ev.shiftKey || ev.ctrlKey || ev.metaKey;
              if (!additive) {
                onClearMultiSelection?.();
                onSelectNode(null);
                setSelectedSidecarIds([node.id]);
              }
            } else {
              if ((ev.shiftKey || ev.ctrlKey || ev.metaKey) && node.data.node.kind !== 'root') {
                return;
              }
              onClearMultiSelection?.();
              setSelectedSidecarIds([]);
              onSelectNode(node.id);
            }
          }}
          onNodeDoubleClick={(ev, node) => {
            if (
              (ev.target as HTMLElement | null)?.closest(
                'button:not(.bb-material-title-btn), input, select, textarea, label',
              )
            ) {
              return;
            }
            if (node.data.kindTag === 'group') return;
            if (node.data.kindTag === 'bbMaterial') {
              if (hasBody(node.data.material)) onMaterialOpen?.(node.data.material);
              else {
                patchMaterial(node.id, { collapsed: false });
                void reloadSidecar({ materialIds: [node.id], requireSaved: true })
                  .then((s) => {
                    const row = s?.state.materials.find((m) => m.id === node.id);
                    if (row && hasBody(row)) onMaterialOpen?.(row);
                  })
                  .catch(() => reportSaveError.current?.('素材已更新，请重试'));
              }
              return;
            }
            onDoubleClickPlanNode?.(node.id as PlanNodeId);
          }}
          onNodeDragStart={handleNodeDragStart}
          onNodeDrag={handleNodeDrag}
          onNodeDragStop={handleNodeDragStop}
          onSelectionDragStart={(e, targets) => handleNodeDragStart(e, undefined, targets)}
          onSelectionDrag={(e, targets) => handleNodeDrag(e, undefined, targets)}
          onSelectionDragStop={(e, targets) => handleNodeDragStop(e, undefined, targets)}
          selectionMode={SelectionMode.Partial}
          multiSelectionKeyCode={['Shift', 'Control', 'Meta']}
          deleteKeyCode={null}
          onPaneClick={() => {
            if (Date.now() < suppressRfSelectionUntilRef.current) return;
            onClearMultiSelection?.();
            onSelectNode(null);
            setSelectedSidecarIds([]);
            setEditingAnnotationId(null);
          }}
          nodesDraggable={isCanvasNodeDraggable(effectiveBbTool)}
          panOnDrag={effectiveBbTool === 'hand' ? true : [1, 2]}
          selectionOnDrag={effectiveBbTool === 'select' && !editingAnnotationId}
          nodesConnectable={isCanvasNodeDraggable(effectiveBbTool)}
          elementsSelectable={isCanvasNodeDraggable(effectiveBbTool)}
          zoomOnDoubleClick={false}
          onMove={(_, viewport) => {
            if (!viewInitialized) return;
            viewportSet.current = true;
            const last = sidecarRef.current.viewport;
            if (last && last.x === viewport.x && last.y === viewport.y && last.zoom === viewport.zoom) return;
            // Avoid rebuilding every node and edge on each pan/zoom frame.
            const queue = saveQueueRef.current;
            if (!queue) {
              updateSidecar((prev) => ({ ...prev, viewport }));
              return;
            }
            sidecarRef.current = { ...sidecarRef.current, viewport };
            queue.move(viewport);
          }}
          minZoom={0.18}
          maxZoom={1.6}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={24} size={1.25} color="var(--bg-dot)" />
          <CanvasAnnotationBackdrop
            annotations={sidecar.annotations ?? []}
            draftAnnotations={draftAnnotations}
            selectedSidecarIds={selectedSidecarIds}
          />
          <PlanZoomBar />
          <CanvasAnnotationControls
            annotations={sidecar.annotations ?? []}
            draftAnnotations={draftAnnotations}
            onDraftAnnotationsChange={setDraftAnnotations}
            selectedSidecarIds={selectedSidecarIds}
            isMultiSelectActive={isMultiSelectActive}
            editingAnnotationId={editingAnnotationId}
            interactionMode={
              spacePanning
                ? 'passthrough'
                : effectiveBbTool === 'select'
                  ? 'select'
                  : effectiveBbTool === 'hand'
                    ? 'hand'
                    : 'passthrough'
            }
            onSelectAnnotation={(annotationId, additive) => {
              suppressRfSelectionUntilRef.current = Date.now() + 120;
              if (!additive) {
                onClearMultiSelection?.();
                onSelectNode(null);
                selectedSidecarIdsRef.current = [annotationId];
                setSelectedSidecarIds([annotationId]);
                return;
              }
              if (
                selectedNodeId &&
                selectedNodeId !== 'root' &&
                !multiSelectedIds.includes(selectedNodeId as PlanNodeId)
              ) {
                onToggleMultiSelect(selectedNodeId as PlanNodeId, true);
                onSelectNode(null);
              }
              const next = toggleAnnotationSelection(annotationId, selectedSidecarIdsRef.current, true);
              selectedSidecarIdsRef.current = next;
              setSelectedSidecarIds(next);
            }}
            onMultiDragStart={handleAnnoMultiDragStart}
            onMultiDragMove={handleAnnoMultiDragMove}
            onMultiDragEnd={handleAnnoMultiDragEnd}
            onStartEdit={setEditingAnnotationId}
            onUpdateSidecar={updateSidecar}
          />
          <PlanBlackboardOverlay
            planNodes={nodes}
            nodePositions={positionsRef.current}
            nodeSizes={Object.fromEntries(
              rfNodes.map((n) => {
                const planNode = visibleNodes.find((pn) => pn.id === n.id);
                if (!planNode) {
                  return [n.id, { width: n.measured?.width ?? 320, height: n.measured?.height ?? 140 }];
                }
                const ov = sidecar.workOverrides[n.id];
                return [
                  n.id,
                  resolvePlanNodeRectSize(planNode, {
                    isCollapsed: Boolean(ov?.collapsed),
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
            canDeleteSelection={totalMultiSelectedCount >= 2 || selectedSidecarIds.length > 0}
            deleteDisabled={Boolean(editingAnnotationId)}
            onChangeTool={setBbTool}
            onChangePenColor={setPenColor}
            onUpdateSidecar={updateSidecar}
            onUndo={handleUndoBlackboard}
            onDeleteSelection={() => {
              if (isMultiSelectActive) {
                setPendingMultiDelete(true);
              } else {
                handleDeleteSelectedSidecar();
              }
            }}
            onSpacePanChange={setSpacePanning}
          />
        </ReactFlow>
        {pendingMultiDelete && (
          <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="确认删除选中项">
            <button
              type="button"
              className="modal-scrim-btn"
              aria-label="关闭确认弹窗"
              disabled={deletingSelection}
              onClick={() => setPendingMultiDelete(false)}
            />
            <div
              className="panel plan-multiselect-delete-modal"
              data-testid="multiselect-delete-confirm-dialog"
            >
              <h4>确认批量删除</h4>
              <p className="muted">
                {formatMultiDeleteConfirmMessage({
                  nodeCount: multiSelectedIds.filter((id) => id !== 'root').length,
                  materialCount: sidecar.materials.filter((m) => selectedSidecarIds.includes(m.id)).length,
                  annotationCount: (sidecar.annotations ?? []).filter((a) =>
                    selectedSidecarIds.includes(a.id),
                  ).length,
                })}
              </p>
              <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
                <button
                  type="button"
                  data-testid="multiselect-delete-cancel-btn"
                  disabled={deletingSelection}
                  onClick={() => setPendingMultiDelete(false)}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="danger"
                  data-testid="multiselect-delete-confirm-btn"
                  disabled={deletingSelection}
                  onClick={() => {
                    void (async () => {
                      setDeletingSelection(true);
                      try {
                        const selectedPlanNodes = nodes.filter(
                          (n) => multiSelectedIds.includes(n.id) && n.kind !== 'root',
                        );
                        if (selectedPlanNodes.length > 0 && onDeleteSelectedPlanNodes) {
                          await onDeleteSelectedPlanNodes(selectedPlanNodes);
                        }
                        if (selectedSidecarIds.length > 0) {
                          handleDeleteSelectedSidecar(selectedSidecarIds);
                        }
                        onClearMultiSelection?.();
                        setSelectedSidecarIds([]);
                        setPendingMultiDelete(false);
                      } finally {
                        setDeletingSelection(false);
                      }
                    })();
                  }}
                >
                  {deletingSelection ? '删除中…' : '确认删除'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
