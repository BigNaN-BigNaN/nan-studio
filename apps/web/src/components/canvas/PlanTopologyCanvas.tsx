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
  RunSummary,
  WorkId,
  WorkState,
} from '@nan-studio/protocol';
import {
  ASSISTANT_AGENT_ID,
  aggregateTurnsTokenUsage,
  asPlanId,
  type CanvasStep,
  collectMaterialSourceRefs,
  createEmptyCanvasSidecar,
  makeAssistantNodeRunId,
  normalizeCanvasGroups,
  rectsOverlap,
  resolveRectAgainstObstacles,
  wishPhaseText,
  workflowAddress,
  workflowNodeId,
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
  createContext,
  type MutableRefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { collectPendingGates, type PendingGateEntry } from '../../views/overview/pendingGates.js';
import { buildPlanRenderEdges, type PlanRenderEdge } from '../../views/planning/planLayout.js';
import { instructionSummary } from '../common/InstructionEditor.js';
import { MarkdownView } from '../conversation/MarkdownView.js';
import { ModelBadge, type ModelIdentity } from '../engines/ModelBadge.js';
import {
  parseCanvasPositionsSafe,
  parseFlowDocumentSafe,
  serializeCanvasDocument,
} from '../flows/flowGraphLayout.js';
import { nodeLockWait, ResourceLockWaitBadge } from '../locks/PlanNodeLocks.js';
import { BudgetTracks } from '../wish/BudgetTracks.js';
import { WishMeter, WishPill, type WishTone } from '../wish/WishMeter.js';
import { clock as wishClock } from '../wish/wishModel.js';
import '../wish/wishTree.css';
import { CanvasAnnotationBackdrop, CanvasAnnotationControls } from './annotations/CanvasAnnotationLayer.js';
import {
  computeAnnotationWrapRect,
  createAnnotationRegion,
  selectAnnotationsInMarquee,
  toggleAnnotationSelection,
} from './annotations/canvasAnnotationModel.js';
import { HudIcon, HudMenu } from './CanvasHud.js';
import { CanvasTitle, type CanvasTitleEditor } from './CanvasTitle.js';
import type { CanvasNode } from './display/canvasDisplayTypes.js';
import type {
  DisplaySnapshot as PlanCanvasSidecarSnapshot,
  DisplaySidecar as PlanCanvasSidecarState,
} from './display/canvasSidecarStore.js';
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
  MATERIAL_DEFAULT_HEIGHT,
  MATERIAL_DEFAULT_WIDTH,
  mergeSidecarStatesOnConflict,
  saveCanvasSidecar,
  updateAnnotationInSidecar,
  updateMaterialTitleInSidecar,
} from './display/canvasSidecarStore.js';
import { applyCanvasDrag, SidecarSaveQueue, sidecarEdit } from './display/sidecarSaveQueue.js';
import { incomingEdgeReason, NODE_STATUS_LABELS } from './editing/planEdgeMenu.js';
import { resolveEffectiveMergeStatus } from './editing/planFlowModel.js';
import { CanvasGroupCard, type GroupData } from './layout/CanvasGroupCard.js';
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
} from './layout/canvasGroups.js';
import {
  canvasIdentities,
  expectedIdentity,
  identityLabel,
  type PreviewMap,
  runtimeIdentity,
} from './layout/canvasModels.js';
import {
  buildJoinCardPresentation,
  buildNodeSecondLineMeta,
  canvasContent,
  canvasDensity,
  computePlanEdgeFlowState,
  defaultCardSize,
  estimatePlanNodeDefaultSize,
  findNonOverlapPositionForNewItem,
  formatMultiDeleteConfirmMessage,
  isCanvasNodeDraggable,
  isValidMeasuredNodeBox,
  type JoinCardPresentation,
  type NodeSecondLineMeta,
  plannedModelRequest,
  plannerPrompt,
  projectedJoin,
  reconcileCanvasSelection,
  reconcilePlanNodePositions,
  resolvePlanEdgeLinePattern,
  resolvePlanNodeRectSize,
  selectForegroundInMarquee,
  shouldFitCanvas,
  shouldRenderPlanOutHandle,
} from './layout/canvasViewModel.js';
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
  PLAN_ELK_SPACING,
  PLAN_SPACING,
  roundedOrthogonalPath,
  routeMatches,
} from './layout/elkOrthogonalLayout.js';
import { bundleCurve, type PlanRfEdgeData, projectEdges } from './layout/groupEdges.js';
import { relayLayout } from './layout/relayLayout.js';
import { expandWorkflows, instancePositions, placeWorkflow } from './layout/templateGroup.js';
import { computeMaterialBatchRects } from './materials/materialBatchLayout.js';
import {
  type MaterialBodyEdit,
  materialSidecarChange,
  prepareMaterialContext,
} from './materials/materialContent.js';
import { isPicture } from './materials/materialPreview.js';
import { CardStatus, NODE_KIND_LABELS, NodeKindIcon } from './nodes/CanvasCardIcons.js';
import { CanvasNodeSecondLine } from './nodes/CanvasNodeSecondLine.js';
import { cardAttachments } from './nodes/CardAttachments.js';
import { CardBodyToggle } from './nodes/CardBodyToggle.js';
import { CardResizeGrip, type CardSize, type ResizeCard, sharedCardWidth } from './nodes/CardResizeGrip.js';
import { relayView } from './nodes/relayView.js';
import {
  buildCompactStageFlow,
  buildCompactStageFlowFromFlowDoc,
  type CompactStageFlowModel,
  type CompactStageStep,
  relayStep,
  stageLabels,
  stageStatus,
} from './nodes/stageFlowModel.js';
import { LiveStepOutput } from './nodes/WorkStepGroup.js';
import { type MaterialRfNodeData, PlanMaterialRfNode } from './PlanBlackboardNodes.js';
import { type BlackboardTool, PlanBlackboardOverlay } from './PlanBlackboardOverlay.js';
import { ReferenceBadge, ReferenceFocus, referenceCounts } from './ReferenceBadge.js';
import {
  FailureActions,
  hasFailure,
  isLanding,
  landingLabel,
  RecoveryContext,
} from './recovery/NodeRecovery.js';
import type { FilesRequest } from './review/DeliveryDialog.js';

interface GuideActions {
  readonly onChat: () => void;
  readonly onWorkflow: () => void;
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
      <button type="button" onClick={actions.onWorkflow}>
        新建流程草稿
      </button>
      <button type="button" onClick={(e) => atCenter(e.currentTarget, actions.onMaterial)}>
        添加素材
      </button>
      <span>或直接拖入文件 / 图片到画布生成素材卡</span>
    </section>
  );
}

export interface PlanTopologyCanvasProps {
  readonly archive?: { shown: boolean; toggle: () => void };
  readonly flowEditor?: {
    readonly onRelay?: () => void;
    readonly steps: ReadonlyMap<
      string,
      {
        kind: string;
        label: string;
        icon: PlanNode['kind'];
        modelOverride?: import('@nan-studio/protocol').ModelConfig;
        maxLoops?: number;
      }
    >;
    readonly wires: ReadonlyMap<
      string,
      { back: boolean; label: string | undefined; port?: string | undefined; chosen?: boolean }
    >;
    readonly initial: PlanCanvasSidecarState;
    readonly onDisplay: (state: PlanCanvasSidecarState) => void;
    readonly onName: (id: string, name: string) => void;
    readonly diagnostics: readonly import('../flows/flowGraphLayout.js').ClientFlowDiagnostic[];
    readonly selectedEdge: string | null;
    readonly selectEdge: (id: string) => void;
    readonly deleteEdge: (id: string) => void;
    readonly add: import('react').ReactNode;
  };
  readonly session?: import('./layout/useCanvasView.js').CanvasSession | undefined;
  readonly runs: readonly RunSummary[];
  readonly planId?: string | null;
  readonly sidecarClient?: RemoteStudioClient;
  readonly previewGeneration?: number | undefined;
  readonly previewClient?: Pick<RemoteStudioClient, 'previewModelConfig'> | undefined;
  readonly assistantEngine?: import('@nan-studio/protocol').EngineId | undefined;
  readonly nodes: readonly CanvasNode[];
  readonly emptyGuide?: GuideActions | undefined;
  readonly previewWorkspaceId?: import('@nan-studio/protocol').WorkspaceId | undefined;
  readonly edges: readonly PlanEdge[];
  readonly workStatesById: Readonly<Record<string, WorkState>>;
  readonly flows?: readonly FlowCatalogEntry[];
  readonly agents?: readonly AgentCatalogEntry[];
  readonly selectedNodeId: string | null;
  readonly simplifyOnZoomOut?: boolean;
  readonly focusTarget?: { readonly rfNodeId: string; readonly seq: number } | null;
  readonly multiSelectedIds: readonly PlanNodeId[];
  readonly showArchived: boolean;

  readonly mountedWorkIds?: ReadonlySet<string>;
  readonly branchByWorkId?: Readonly<Record<string, LeaseSummary>>;
  readonly allChildWorksCompleted?: boolean;
  readonly planStatus?: PlanStatus;
  readonly anchoredChatNodeId?: string | null;
  readonly onOpenFiles: (request: FilesRequest) => void;
  readonly onOpenNodeChat?: (nodeId: PlanNodeId) => void;
  readonly onOpenNodeLocks?: (nodeId: PlanNodeId) => void;
  readonly onSelectNode: (nodeId: string | null) => void;
  readonly onDoubleClickPlanNode?: (nodeId: PlanNodeId) => void;
  readonly onMaterialOpen?: (m: CanvasMaterialNode) => void;
  readonly onOpenSubGateModal?: (planNodeId: PlanNodeId, workId: WorkId, nodeId?: string) => void;
  readonly onToggleMultiSelect: (nodeId: PlanNodeId, checked: boolean) => void;
  readonly onExpandWork: (nodeId: string, focus?: import('@nan-studio/protocol').NodeId) => void;
  readonly onAbortWorkMerge?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void | Promise<void>;
  readonly onOpenWorkBranchDiff?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void;
  readonly onSaveGroup?: (ids: readonly PlanNodeId[]) => void;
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
    readonly templateCanvas?: (owner: string, doc: import('@nan-studio/protocol').FlowDocument) => string;
    readonly saveTemplateCanvas?: (
      owner: string,
      doc: import('@nan-studio/protocol').FlowDocument,
      json: string,
    ) => void;
    readonly saveTitle: (id: string, title: string) => void;
    readonly startRename: (id: string) => void;
    readonly layout: () => void;
    readonly placeNode: (id: string, position: { x: number; y: number }, revealPrompt?: boolean) => void;
    readonly fitView: () => void;
    readonly addExtractedMaterials?: (
      drafts: readonly ExtractedMaterialDraft[],
      sourceId: string,
    ) => readonly CanvasMaterialNode[];
    readonly addExtractedMaterial?: (
      draft: ExtractedMaterialDraft,
      anchorClient?: { readonly x: number; readonly y: number; readonly centered?: boolean },
    ) => CanvasMaterialNode | null;
    readonly createGroup?: () => void;
    readonly groupActions?: (
      id: string,
    ) => readonly { id: string; label: string; onSelect: () => void; kind: 'item' }[];
    readonly undoBlackboard?: (redo?: boolean) => void;
    readonly historyAvailable?: (redo: boolean) => boolean;
    readonly annotationColor?: (id: string) => string | undefined;
    readonly deleteSidecarByIds?: (ids: readonly string[]) => void;
    readonly sendSidecarToAssistant?: (ids: readonly string[]) => void;
    readonly createAnnotationAt?: (clientPos: { readonly x: number; readonly y: number }) => void;
    readonly updateAnnotationById?: (annotationId: string, patch: AnnotationPatch) => void;
    readonly flowPositionFromClient?: (
      clientX: number,
      clientY: number,
    ) => { readonly x: number; readonly y: number };
    readonly screenPosForNodeRight?: (nodeId: string) => { readonly x: number; readonly y: number };
    readonly revealCard?: (id: string, panel: HTMLElement) => void;
    readonly restoreCards?: () => void;
    readonly restoreView?: (target: string) => () => void;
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
  readonly references?: CanvasRefActions;
  readonly onConnectWire: (
    fromId: PlanNodeId,
    toId: PlanNodeId,
    reject?: boolean,
    port?: 'true' | 'false',
  ) => void | Promise<void>;
}

const EMPTY_FLOWS: readonly FlowCatalogEntry[] = [];
const EMPTY_AGENTS: readonly AgentCatalogEntry[] = [];

interface CanvasRefActions {
  eligible?: (id: string) => boolean;
  readonly?: boolean;
  open: (id: PlanNodeId, reverse: boolean) => void;
  change: (from: string, to: PlanNodeId, enabled: boolean) => void;
  create: (from: string, ref: boolean, point: { x: number; y: number }) => void;
}
const ReferenceContext = createContext<CanvasRefActions | undefined>(undefined);
function ReferencePins({ node }: { node: CanvasNode }) {
  const actions = useContext(ReferenceContext);
  if (
    !actions ||
    actions.eligible?.(node.id) === false ||
    !['run', 'work', 'planner', 'join'].includes(node.kind)
  )
    return (
      <>
        <Handle
          position={Position.Bottom}
          type="target"
          id="ref-in"
          isConnectable={false}
          className="passive-ref"
        />
        <Handle
          position={Position.Bottom}
          type="source"
          id="ref-out"
          isConnectable={false}
          className="passive-ref"
        />
      </>
    );
  return (
    <>
      {(['target', 'source'] as const).map((t) => {
        const out = t === 'source';
        const open = () => actions.open(node.id, out);
        const text = out ? (actions.eligible ? '输出槽位' : '查看被引用') : '管理输入引用';
        return (
          <Handle
            key={t}
            type={t}
            id={out ? 'ref-out' : 'ref-in'}
            position={Position.Bottom}
            className="plan-rf-handle reference-pin nodrag"
            isConnectableStart={out && !actions.readonly}
            isConnectableEnd={
              !out &&
              !actions.readonly &&
              (!!node.draft || (!!node.relay && node.status === 'pending')) &&
              !node.inputReceipt
            }
            role="button"
            aria-label={text}
            title={text}
            tabIndex={0}
            onClick={(e) => {
              e.stopPropagation();
              open();
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.stopPropagation();
                e.preventDefault();
                open();
              }
            }}
          />
        );
      })}
    </>
  );
}
function PlanInputHandle({ node }: { readonly node: CanvasNode }) {
  const reason = incomingEdgeReason(node);
  return (
    <>
      <ReferenceBadge />
      <ReferencePins node={node} />
      <Handle
        type="target"
        position={Position.Left}
        id="in"
        className="plan-rf-handle"
        isConnectable={!reason}
        isConnectableStart={!reason}
        isConnectableEnd={!reason}
        aria-disabled={!!reason}
        title={reason}
      />
    </>
  );
}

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
  readonly live?: CanvasStep | undefined;
  readonly grouped?: boolean;
  readonly addRelay?: (() => void) | undefined;
  readonly step?:
    | {
        kind: string;
        label: string;
        icon: PlanNode['kind'];
        modelOverride?: import('@nan-studio/protocol').ModelConfig;
        maxLoops?: number;
      }
    | undefined;
  readonly diagnostic?: string | undefined;
  readonly titleEditor: CanvasTitleEditor;
  readonly relayUsage?: NodeSecondLineMeta;
  readonly relayRound?: number | undefined;
  readonly frame?: CanvasRect;
  readonly relaySteps?: readonly CanvasNode[];
  readonly locateChild?: (id: string) => void;
  readonly relayProgress?: { total: number; done: number; blocked: number };
  readonly region?: import('./display/canvasQueries.js').Region | undefined;
  readonly projected?: boolean;
  readonly attention?: import('@nan-studio/protocol').CanvasAttentionKind | undefined;
  readonly failureSummary?: string | undefined;
  readonly node: CanvasNode;
  readonly hasOutgoingEdges?: boolean;
  readonly models?: readonly ModelIdentity[];
  readonly secondLineMeta?: NodeSecondLineMeta;
  readonly isChecked: boolean;
  readonly isMultiSelectActive?: boolean;
  readonly compactStageFlow?: CompactStageFlowModel | null;
  readonly customWidth?: number;
  readonly customHeight?: number;
  readonly display: CanvasWorkBoxOverride;
  readonly onDisplay: (id: string, patch: CanvasWorkBoxOverride) => void;
  readonly onSize: ResizeCard;
  readonly onOpenFiles: (request: FilesRequest) => void;
  readonly hasMountedLease: boolean;
  readonly branchSummary?: LeaseSummary;
  readonly rootSettlingHint: boolean;
  readonly isTerminalFlagged?: boolean;
  readonly hasConflictUpstream?: boolean;
  readonly joinPresentation?: JoinCardPresentation;
  readonly isChatAnchored?: boolean;
  readonly pendingGates?: readonly PendingGateEntry[];
  readonly onConfirmDraftNode?: (nodeId: PlanNodeId) => void | Promise<void>;
  readonly onOpenNodeChat?: (nodeId: PlanNodeId) => void;
  readonly onOpenNodeLocks?: (nodeId: PlanNodeId) => void;
  readonly onOpenSubGateModal?: (planNodeId: PlanNodeId, workId: WorkId, nodeId?: string) => void;
  readonly onExpandWork: (nodeId: string, focus?: import('@nan-studio/protocol').NodeId) => void;
  readonly onAbortWorkMerge?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void | Promise<void>;
  readonly onOpenWorkBranchDiff?: (planNodeId: PlanNodeId, lease: LeaseSummary) => void;
}

type AnyPlanCanvasNodeData = GroupData | PlanRfNodeData | MaterialRfNodeData;

function materialSize(
  m: import('./display/canvasSidecarStore.js').LocalMaterial,
  state: PlanCanvasSidecarState,
  measured?: { width?: number | undefined; height?: number | undefined },
) {
  const display = state.materialOverrides?.[m.id];
  const manual = display?.collapsed ? display.compactSize : display?.expandedSize;
  return {
    width: sharedCardWidth(display) ?? m.width,
    height: manual?.height ?? (display?.collapsed ? 46 : (measured?.height ?? m.height)),
  };
}

function StagePreview({
  steps,
  nodeId,
  workId,
  relay = false,
  onLocate,
}: {
  onLocate?: (id: string) => void;
  relay?: boolean;
  steps: readonly CompactStageStep[];
  nodeId: string;
  workId?: string | undefined;
}) {
  const listRef = useRef<HTMLFieldSetElement>(null);
  const firstActive =
    steps.find((s) => s.status === 'running')?.id ?? steps.find((s) => s.status === 'gate')?.id;
  useLayoutEffect(() => {
    const list = listRef.current;
    const current =
      list?.querySelector<HTMLElement>('[data-stage="running"]') ??
      list?.querySelector<HTMLElement>('[data-stage="gate"]');
    if (!list || !current || !firstActive) return;
    const center = () => {
      list.scrollTop = current.offsetTop - (list.clientHeight - current.offsetHeight) / 2;
    };
    center();
    const touch = window.matchMedia('(max-width: 680px), (pointer: coarse)');
    touch.addEventListener('change', center);
    return () => touch.removeEventListener('change', center);
  }, [firstActive]);
  return (
    <fieldset
      ref={listRef}
      className="canvas-stage-list nodrag nopan nowheel"
      data-testid={(relay ? 'relay' : 'work') + '-stage-flow-' + nodeId}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      onWheel={(event) => {
        const list = event.currentTarget;
        if (list.scrollHeight <= list.clientHeight) return;
        event.stopPropagation();
      }}
      aria-label="阶段进度"
    >
      {steps.map((step, index) => (
        <div className="canvas-stage-line" key={step.id}>
          <span className="mono muted">{String(index + 1).padStart(2, '0')}</span>
          <button
            type="button"
            aria-label={'展开并定位 ' + step.label}
            onClick={(event) => {
              event.stopPropagation();
              onLocate?.(step.id);
            }}
            className="canvas-stage-step"
            data-stage={step.status}
            data-cm-type={relay ? undefined : 'plan-subnode'}
            data-cm-plan-node-id={nodeId}
            data-cm-work-id={workId}
            data-cm-node-id={step.id}
          >
            <span title={step.label}>{step.label}</span>
            <small data-state={step.status}>{stageLabels[step.status]}</small>
          </button>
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
function LoadHint({
  region,
  area,
}: {
  region: import('./display/canvasQueries.js').Region | undefined;
  area: string;
}) {
  const state = region?.pending.get(area);
  const label = area === 'card' ? '卡片' : area === 'body' ? '正文' : '阶段';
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

const STEP_LABELS: Record<string, string> = {
  pending: '待执行',
  completed: '已完成',
  running: '执行中',
  awaiting: '待审批',
  coworking: '待定稿',
  queued: '排队中',
  failed: '失败',
  skipped: '已跳过',
  cancelled: '已取消',
  stopped: '已停止',
};
/** A wish card gains a progress line and a budget once work starts. Keep that room from the start. */
function wishCardHeight(card: NonNullable<PlanNode['wishCard']>) {
  if (card.role !== 'milestone') return 132;
  return card.state === '草稿' ? 88 : 172;
}
const cardTone: Record<string, WishTone> = {
  规划中: 'run',
  制作中: 'run',
  检查中: 'run',
  已达成: 'ok',
  已选定: 'ok',
  规划失败: 'danger',
};
function WishTreeMini({ card }: { card: NonNullable<PlanNode['wishCard']> }) {
  const [now, setNow] = useState(Date.now);
  const left = card.remaining;
  const ended = card.state === '已达成' || card.state === '已停止';
  const since = left?.since ?? null;
  useEffect(() => {
    if (since === null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [since]);
  const ms = left ? Math.max(0, left.ms - (since === null ? 0 : Math.max(0, now - since))) : 0;
  return (
    <div className="wish-card">
      <WishPill tone={card.needsUser ? 'wait' : (cardTone[card.state] ?? 'idle')}>{card.state}</WishPill>
      {card.line && <p>{card.line}</p>}
      {left && !ended && (
        <div className="wish-card-budget">
          <WishMeter left={ms / 60_000} total={left.totalMs / 60_000} unit="分钟" />
          <WishMeter left={left.turns} total={left.totalTurns} unit="轮" />
        </div>
      )}
    </div>
  );
}
function WishMini({ preview: p }: { preview: NonNullable<PlanNode['wishPreview']> }) {
  return (
    <div className="wish-mini" title={p.name + ' · 队长 ' + p.captain + ' · ' + p.resources + ' 项资源'}>
      <b>许愿 · {p.phase ? wishPhaseText[p.phase] : '待启动'}</b>
      {p.phase === 'achieved' ? (
        <span>
          {p.progress} 轮 · {wishClock(p.elapsedMs)} · {p.deliveries} 份交付
        </span>
      ) : (
        <BudgetTracks
          mini
          rounds={p.progress}
          limit={p.limit}
          usedMs={p.elapsedMs}
          since={p.since}
          budgetMs={p.minutes * 60000}
          phase={p.phase}
        />
      )}
      {p.phase !== 'achieved' && (
        <span title={p.latest}>
          {p.captain} · {p.latest}
        </span>
      )}
    </div>
  );
}
function StandardPlanNode({ data, selected }: NodeProps<Node<PlanRfNodeData>>) {
  const {
    node,
    hasOutgoingEdges = false,
    isChecked,
    isMultiSelectActive = false,
    compactStageFlow,
    customWidth,
    customHeight: requestedHeight,
    display: requestedDisplay,
    onDisplay,
    onSize,
    branchSummary,
    rootSettlingHint,
    hasConflictUpstream = false,
    joinPresentation,
    pendingGates = [],
    onConfirmDraftNode,
    onOpenNodeLocks,
    onOpenSubGateModal,
    onExpandWork,
    onAbortWorkMerge,
    onOpenWorkBranchDiff,
  } = data;

  const updateNodeInternals = useUpdateNodeInternals();
  const cardRef = useRef<HTMLDivElement | null>(null);
  // Restore an expanded card in two layout passes, before paint. Its compact
  // height depends on live metadata, badges and actions, not just its kind.
  const [measureCompact, setMeasureCompact] = useState(
    () =>
      !!(requestedDisplay.bodyExpanded || requestedDisplay.stagesOpen || data.frame) &&
      !requestedDisplay.compactSize,
  );
  const display = measureCompact
    ? { ...requestedDisplay, bodyExpanded: false, stagesOpen: false, collapsed: true }
    : requestedDisplay;
  const customHeight = measureCompact ? undefined : requestedHeight;
  const frame = measureCompact ? undefined : data.frame;
  const expanded = !!(frame || display.bodyExpanded || display.stagesOpen);
  const compactHeight = useRef(0);
  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    if (!expanded) compactHeight.current = el.offsetHeight;
    if (measureCompact) setMeasureCompact(false);
  }, [expanded, measureCompact]);
  const lastMeasuredSizeRef = useRef<{ width: number; height: number } | null>(null);
  const [confirmDraftBusy, setConfirmDraftBusy] = useState(false);
  const region = data.region;
  const stagesOpen = !frame && (!!display.stagesOpen || (!!data.relayProgress && !!display.bodyExpanded));
  const toggleSteps = (hint?: string) => (
    <button
      type="button"
      className="canvas-stage-toggle nodrag nopan"
      aria-expanded={stagesOpen}
      title={hint}
      onClick={(e) => {
        e.stopPropagation();
        onDisplay(node.id, { stagesOpen: !stagesOpen, ...(data.relayProgress && { bodyExpanded: false }) });
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {stagesOpen ? '隐藏步骤' : '步骤摘要'}
    </button>
  );
  const stageDetails = region?.values.get('stages');
  const compactBoxHeight = display.compactSize?.height;
  const isFrame = !!frame;
  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const height = compactBoxHeight ?? compactHeight.current;
    if (expanded && height) el.style.setProperty('--canvas-anchor-y', height / 2 - el.clientTop + 'px');
    else el.style.removeProperty('--canvas-anchor-y');
    if (isFrame)
      el.style.setProperty(
        '--canvas-anchor-right',
        'calc(100% - ' + ((customWidth ?? 260) - 2 * el.clientLeft) + 'px)',
      );
    else el.style.removeProperty('--canvas-anchor-right');
    updateNodeInternals(node.id);
  }, [node.id, updateNodeInternals, expanded, compactBoxHeight, customWidth, isFrame]);

  useEffect(() => {
    const el = cardRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let rafId: number | null = null;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      const nextW = Math.round(entry?.contentRect.width ?? el.offsetWidth);
      const nextH = Math.round(entry?.contentRect.height ?? el.offsetHeight);
      if (!expanded) compactHeight.current = el.offsetHeight;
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
  }, [node.id, updateNodeInternals, expanded]);

  const effectiveMergeStatus = resolveEffectiveMergeStatus(node, branchSummary);
  const effectiveConflictFiles =
    branchSummary?.conflictFiles && branchSummary.conflictFiles.length > 0
      ? branchSummary.conflictFiles
      : (node.mergeConflictFiles ?? []);
  const effectiveMergeError = node.mergeErrorSummary;

  const isDraftPending = Boolean(node.draft) && (node.status === 'pending' || node.status === 'draft');
  const statusText =
    data.live?.finished && data.live.status === 'pending'
      ? '未经过'
      : data.live?.status === 'coworking'
        ? '待定稿'
        : data.live?.status === 'queued'
          ? '排队中'
          : data.attention
            ? attentionLabels[data.attention]
            : isDraftPending
              ? '草稿预览'
              : node.kind === 'root' && node.status === 'running' && rootSettlingHint
                ? '子工作已完成'
                : (NODE_STATUS_LABELS[node.status] ?? node.status);
  const recovery = useContext(RecoveryContext);
  const impact = recovery?.preview
    ? recovery.preview.nodeIds.includes(node.id)
      ? 'affected'
      : 'other'
    : undefined;

  const statusTone = isDraftPending
    ? 'draft'
    : effectiveMergeStatus === 'conflict' ||
        node.status === 'failed' ||
        data.attention === 'failed' ||
        data.attention === 'conflict'
      ? 'red'
      : node.status === 'awaiting_approval' || node.status === 'waiting' || data.attention
        ? 'amber'
        : node.status === 'running'
          ? 'blue'
          : node.status === 'completed'
            ? 'green'
            : 'muted';

  const hasPendingGate =
    node.kind === 'work' && (data.projected ? data.attention === 'approval' : pendingGates.length > 0);
  const firstPendingGate = pendingGates[0];

  const attention = data.attention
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
  const runningOutline =
    node.kind !== 'root' &&
    node.status === 'running' &&
    !node.draft &&
    !attention &&
    statusTone === 'blue' ? (
      <svg aria-hidden="true" className="canvas-running-outline" focusable="false">
        <rect width="100%" height="100%" rx="10" />
      </svg>
    ) : null;
  const { clip, tray } = cardAttachments(
    node,
    data.onOpenFiles,
    data.relayProgress ? false : !!(display.bodyExpanded || display.stagesOpen),
  );
  const grip = <CardResizeGrip onSize={onSize} minHeight={frame ? 142 : display.bodyExpanded ? 96 : 44} />;
  const sizeStyle = {
    width: frame?.width ?? customWidth,
    height: frame?.height ?? customHeight,
  };
  const workProgress = node.kind === 'work' ? node.stepProgress : undefined;
  const bodyToggle = (
    <CardBodyToggle
      expanded={!!display.bodyExpanded}
      onToggle={() => onDisplay(node.id, { bodyExpanded: !display.bodyExpanded })}
    />
  );
  const modelLine = data.models?.length ? (
    <div className="canvas-model-line">
      <ModelBadge {...data.models[0]} compact />
      {data.models.length > 1 && (
        <span className="muted" title={data.models.map(identityLabel).join('\n')}>
          +{data.models.length - 1}
        </span>
      )}
    </div>
  ) : null;
  if (node.kind === 'planner') {
    const goal = instructionSummary(node.goal?.trim() ?? '');
    const prompt = plannerPrompt(goal);
    const delivered =
      (node.relay || data.relayProgress) && node.status === 'completed'
        ? node.deliverySummary?.trim()
        : undefined;
    const summary =
      (delivered ? (display.bodyExpanded && !frame ? delivered : delivered.split('\n').at(-1)) : undefined) ||
      (node.relay && !display.bodyExpanded
        ? node.status === 'pending'
          ? '待触发 · ' + instructionSummary(node.relay.settings.prompt)
          : node.status === 'waiting'
            ? '等待派生工作'
            : node.status === 'failed'
              ? instructionSummary(node.relay.settings.prompt)
              : (node.deliverySummary ?? instructionSummary(node.relay.settings.prompt))
        : '') ||
      (data.projected && !display.bodyExpanded ? '规划目标已收起' : '') ||
      prompt ||
      (goal ? '根据引用内容规划' : '点击补充规划目标');
    const progress =
      data.relayProgress &&
      data.relayProgress.done +
        '/' +
        data.relayProgress.total +
        (data.relayProgress.blocked ? ' · ' + data.relayProgress.blocked + ' 项待处理' : '');
    const plannerStatusText =
      node.relay && node.status === 'pending'
        ? '待触发'
        : node.relay && node.status === 'waiting'
          ? '等待派生工作'
          : node.plannerProgress?.kind === 'clarifying'
            ? '待澄清'
            : node.plannerProgress?.kind === 'correcting'
              ? `纠错中 (${node.plannerProgress.attempt}/2)`
              : node.status === 'running'
                ? '规划中'
                : node.status === 'failed'
                  ? '规划失败'
                  : node.status === 'completed'
                    ? node.relay && delivered?.startsWith('无需后续工作')
                      ? '无需后续工作'
                      : '已完成'
                    : statusText;
    const plannerTitle =
      node.status === 'failed' && node.deliverySummary
        ? `规划失败：${node.deliverySummary}（点击查看详情并重试）`
        : node.goal
          ? `规划任务：${goal}`
          : '规划任务（点击查看或继续向助理规划）';
    return (
      <div
        ref={cardRef}
        className={`canvas-node-card plan-rf-node plan-planner-square ${node.draft ? 'draft' : ''} ${selected ? 'selected' : ''} ${isChecked ? 'is-multi-selected' : ''}`}
        data-cm-type="plan-node"
        data-cm-node-id={node.id}
        data-plan-node-id={node.id}
        data-impact={impact}
        data-testid={`plan-node-${node.id}`}
        style={sizeStyle}
        data-sized={customHeight && !frame ? 'true' : undefined}
        data-relay-frame={frame ? 'open' : undefined}
        data-relay-result={delivered && !progress ? 'true' : undefined}
        data-kind="planner"
        data-status={node.status}
        data-draft={node.draft ? 'true' : 'false'}
        title={delivered ?? plannerTitle}
      >
        {runningOutline}
        <PlanInputHandle node={node} />
        <div className="plan-planner-square-inner">
          <NodeKindIcon kind={node.kind} />
          <CanvasTitle id={node.id} title={node.title} editor={data.titleEditor} />
          {clip}
          <CardStatus cancelled={node.status === 'cancelled'} tone={statusTone} label={plannerStatusText} />
        </div>
        {progress && (
          <>
            <CardBodyToggle
              expanded={!!frame}
              label={(frame ? '收起分组' : '展开分组') + ' · ' + progress}
              onToggle={() =>
                onDisplay(node.id, {
                  collapsed: !!frame,
                  bodyExpanded: false,
                  stagesOpen: false,
                })
              }
            />
          </>
        )}
        <div
          className={customHeight && !frame ? 'canvas-sized-body nowheel nodrag nopan' : 'canvas-auto-body'}
        >
          {tray}
          {(progress || data.relayRound) && (
            <div className="step-progress">
              {data.relayRound && <span>第 {data.relayRound} 棒</span>}
              {progress && <span>{progress}</span>}
            </div>
          )}
          {modelLine}
          {data.relayUsage && (
            <CanvasNodeSecondLine meta={data.relayUsage} work metricsOnly compact={!expanded} />
          )}
          {progress && !frame && data.relaySteps && (
            <>
              {stagesOpen && (
                <StagePreview
                  relay
                  nodeId={node.id}
                  steps={data.relaySteps.map(relayStep)}
                  onLocate={(id) => data.locateChild?.(id)}
                />
              )}
              <div className="canvas-secondary">
                <button
                  type="button"
                  aria-label="查看组内节点"
                  className="canvas-stage-toggle canvas-flow-toggle nodrag nopan"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDisplay(node.id, { collapsed: false, stagesOpen: false, bodyExpanded: false });
                  }}
                >
                  展开分组
                </button>
                {toggleSteps()}
              </div>
            </>
          )}
          {(!progress ||
            (!frame && !stagesOpen && (node.status === 'failed' || !!data.relayProgress?.blocked))) && (
            <div className="plan-planner-goal" data-expanded={!!display.bodyExpanded} title={summary}>
              {display.bodyExpanded && !frame ? (
                <MarkdownView className="bb-material-md" text={summary} />
              ) : (
                summary
              )}
            </div>
          )}
          {node.repairOf && node.draft && <span className="pill draft">修复草稿</span>}
          <FailureActions node={node} summary={data.failureSummary} />
          {data.projected && (
            <>
              <LoadHint region={region} area="card" />
              <LoadHint region={region} area="body" />
            </>
          )}
        </div>
        {!progress && !frame && bodyToggle}
        {grip}
        {shouldRenderPlanOutHandle(node.kind, hasOutgoingEdges) && (
          <Handle type="source" position={Position.Right} id="out" className="plan-rf-handle" />
        )}
      </div>
    );
  }

  const detail = region?.values.get('card');
  const currentStages = stagesOpen
    ? ''
    : detail?.kind === 'card'
      ? detail.currentStages.join('、')
      : compactStageFlow?.activeItems
          .flatMap((item) => (item.kind === 'step' ? [item.step] : item.branches))
          .filter((s) => s.status === 'running' || s.status === 'gate' || s.status === 'queued')
          .map((s) => s.label)
          .join('、');
  const rawContent = display.bodyExpanded || !data.projected ? (canvasContent(node) ?? node.goal) : undefined;
  const content =
    node.wishPreview?.phase === 'achieved' && node.wishPreview.latest
      ? node.wishPreview.latest + (node.wishPreview.latest.length === 90 ? '…' : '')
      : rawContent && instructionSummary(rawContent);

  const stages =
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
      className={`canvas-node-card plan-rf-node ${isSystemNode ? 'plan-system-node' : ''} ${node.draft ? 'draft' : ''} ${selected ? 'selected' : ''} ${isChecked ? 'is-multi-selected' : ''} ${hasPendingGate ? 'has-pending-gate' : ''} ${node.wishCard?.faded ? 'wish-faded' : ''}`}
      style={sizeStyle}
      data-sized={customHeight ? 'true' : undefined}
      data-cm-type={
        data.live ? (data.live.workId ? 'plan-subnode' : 'plan-node') : data.step ? 'flow-node' : 'plan-node'
      }
      data-cm-editable={data.step ? 'true' : undefined}
      data-flow-kind={data.step?.kind}
      data-decision={data.live?.exit}
      data-cm-work-id={data.live?.workId}
      data-cm-plan-node-id={data.live?.owner}
      data-workflow-step={data.live?.id}
      data-stage-status={data.live?.status}
      data-cm-node-id={data.live?.workId ? data.live.id : (data.live?.owner ?? node.id)}
      data-plan-node-id={node.id}
      data-impact={impact}
      data-testid={data.step && !data.live ? 'lf-node-' + node.id : 'plan-node-' + node.id}
      data-kind={node.kind}
      data-repair={node.repairOf || undefined}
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
      {runningOutline}
      {node.kind !== 'root' && (data.step?.kind !== 'start' || !!data.live) && (
        <PlanInputHandle node={node} />
      )}

      <div className="plan-rf-node-inner-head">
        <div className="row plan-node-head-row" style={{ justifyContent: 'space-between', gap: 6 }}>
          <div className="row plan-node-head-main" style={{ gap: 6 }}>
            {node.wishPreview || node.wishCard ? (
              <span className="wish-star" title="许愿">
                ✦
              </span>
            ) : node.kind === 'work' ? (
              <CardStatus
                cancelled={node.status === 'cancelled'}
                tone={statusTone}
                label={attention ?? statusText}
              />
            ) : (
              <NodeKindIcon
                decision={data.step?.kind === 'branch'}
                kind={data.step?.icon ?? node.kind}
                label={data.step?.label}
              />
            )}
            <CanvasTitle
              id={node.id}
              title={
                branch && !display.displayTitle && !customBranchTitle
                  ? NODE_KIND_LABELS[node.kind]
                  : node.title
              }
              editor={data.titleEditor}
            />
            {nodeLockWait(node) && <ResourceLockWaitBadge node={node} onOpen={onOpenNodeLocks} />}
            {node.kind === 'lock_acquire' && !nodeLockWait(node) && (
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
            {node.kind === 'lock_release' && (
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
            {node.kind === 'join' && joinPresentation?.badgeLabel && (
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
            {node.kind === 'join' && !joinPresentation && hasConflictUpstream && (
              <span className="pill red mono" data-testid={`join-conflict-badge-${node.id}`}>
                上游存在冲突
              </span>
            )}
            {node.kind === 'land' && (
              <span className="pill mono" data-testid={`land-target-badge-${node.id}`}>
                → {node.targetBranch ?? 'main'}
              </span>
            )}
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
            {effectiveMergeStatus === 'conflict' && node.status !== 'failed' && (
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
          {clip}
          <div className="row plan-node-head-right">
            {data.step && !data.live ? (
              <span className="muted">{data.step.label}</span>
            ) : node.kind === 'work' ? (
              <span className="work-progress">
                {workProgress && <>{workProgress} 阶段 · </>}
                {attention ?? statusText}
              </span>
            ) : (
              <CardStatus
                cancelled={node.status === 'cancelled'}
                tone={statusTone}
                label={
                  isLanding(node) && node.status !== 'failed' ? landingLabel(node) : (attention ?? statusText)
                }
              />
            )}
          </div>
        </div>

        <div className={customHeight ? 'canvas-sized-body nowheel nodrag nopan' : 'canvas-auto-body'}>
          {tray}
          {node.wishPreview && <WishMini preview={node.wishPreview} />}
          {node.wishCard && <WishTreeMini card={node.wishCard} />}
          {data.step?.kind === 'branch' && (
            <div className="decision-summary">
              {data.live?.exit && (
                <strong>
                  {data.live.exit === 'limit'
                    ? '已达上限'
                    : data.live.exit === 'true'
                      ? '是'
                      : data.live.exit === 'false'
                        ? '否'
                        : data.live.exit}
                </strong>
              )}
              {data.step.maxLoops && (
                <span>
                  打回 {data.live?.loops ?? 0}/{data.step.maxLoops}
                </span>
              )}
              {data.live?.basis && <small title={data.live.basis}>{data.live.basis}</small>}
            </div>
          )}
          {data.live?.attempt && data.live.attempt > 1 ? (
            <small className="muted">第 {data.live.attempt} 轮</small>
          ) : null}
          {data.live?.liveTurn && (
            <LiveStepOutput key={data.live.liveTurn} turnId={data.live.liveTurn} fallback="执行中" />
          )}
          {modelLine}
          {data.diagnostic && <small className="danger">{data.diagnostic}</small>}
          {data.step && !display.bodyExpanded && content && (
            <div className="plan-planner-goal">{content}</div>
          )}
          {node.kind === 'work' && (
            <>
              {data.secondLineMeta && (
                <CanvasNodeSecondLine meta={data.secondLineMeta} work compact={!expanded} />
              )}
              {currentStages && (
                <div className="work-current" title={currentStages}>
                  {currentStages}
                </div>
              )}
            </>
          )}
          {data.projected && (
            <>
              <LoadHint region={region} area="card" />
              <LoadHint region={region} area="body" />

              {stagesOpen && <LoadHint region={region} area="stages" />}
              {stagesOpen && stageDetails?.kind === 'stages' && (
                <StagePreview
                  nodeId={node.id}
                  onLocate={(id) => onExpandWork(node.id, id as import('@nan-studio/protocol').NodeId)}
                  workId={node.kind === 'work' ? node.workId : undefined}
                  steps={stageDetails.stages.map((stage) => ({
                    id: stage.id,
                    label: stage.name,
                    status: stageStatus(stage.status),
                  }))}
                />
              )}
            </>
          )}
          {!data.projected && stages && stagesOpen && (
            <StagePreview
              steps={[...stages.historyItems, ...stages.activeItems].flatMap((item) =>
                item.kind === 'step' ? [item.step] : item.branches,
              )}
              nodeId={node.id}
              onLocate={(id) => onExpandWork(node.id, id as import('@nan-studio/protocol').NodeId)}
              workId={node.kind === 'work' ? node.workId : undefined}
            />
          )}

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
              {effectiveMergeStatus === 'conflict' && branchSummary && onOpenWorkBranchDiff && (
                <button type="button" onClick={() => onOpenWorkBranchDiff(node.id, branchSummary)}>
                  查看分支差异
                </button>
              )}
              {effectiveMergeStatus === 'conflict' &&
                branchSummary?.status === 'conflict' &&
                onAbortWorkMerge && (
                  <button type="button" onClick={() => void onAbortWorkMerge(node.id, branchSummary)}>
                    中止合并
                  </button>
                )}
            </div>
          </div>
          <div className="canvas-secondary">
            {node.kind === 'work' && node.inlineFlow && node.draft && (
              <span className="muted" title={node.inlineFlow.name}>
                临时流草稿 · {node.inlineFlow.nodes.filter((n) => n.kind === 'task').length} 步
              </span>
            )}
            {data.live && !node.agentId ? (
              <span className="muted">{data.live.label}</span>
            ) : data.step && !data.live && node.agentId ? (
              <span className="muted">{data.secondLineMeta?.agentAlias}</span>
            ) : (
              node.kind === 'run' &&
              data.secondLineMeta && <CanvasNodeSecondLine meta={data.secondLineMeta} />
            )}

            {(stages || (data.projected && node.kind === 'work' && node.workId)) &&
              node.kind === 'work' &&
              toggleSteps(currentStages || undefined)}
            {data.live?.owner &&
              ((data.live.kind === 'start' && !data.grouped) ||
                data.live.status === 'coworking' ||
                data.live.status === 'awaiting') && (
                <button
                  className="nodrag nopan"
                  type="button"
                  onClick={() =>
                    onExpandWork(
                      data.live!.owner!,
                      data.live!.kind === 'start'
                        ? undefined
                        : (data.live!.id as import('@nan-studio/protocol').NodeId),
                    )
                  }
                >
                  {node.draft
                    ? '任务输入'
                    : data.live.kind === 'start'
                      ? '详情'
                      : data.live.kind === 'branch'
                        ? '人工判断'
                        : data.live.kind === 'gate'
                          ? '处理审批'
                          : '继续讨论'}
                </button>
              )}
            {node.draft && !node.wishCard && !data.live && onConfirmDraftNode && (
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
                {confirmDraftBusy ? '提交中…' : node.repairId ? '确认整组修复草稿' : '确认草稿'}
              </button>
            )}
          </div>
          {node.kind === 'branch_fork' ? (
            <div className="canvas-branch">
              {node.errorMessage && node.status !== 'failed' ? (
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
            <div className="canvas-branch" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
              <span>
                {node.sourceLeaseIds
                  ?.map((id) => recovery?.branches?.get(id))
                  .filter(Boolean)
                  .join('、') || '合入目标'}{' '}
                →
              </span>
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
          ) : null}
          {display.bodyExpanded && content ? (
            <div
              className="canvas-preview nowheel nodrag nopan canvas-preview-full"
              data-conclusion={node.wishPreview?.phase === 'achieved'}
            >
              <MarkdownView className="bb-material-md" text={content} />
            </div>
          ) : display.bodyExpanded && !tray && !region?.pending.has('body') ? (
            <span className="muted">暂无正文</span>
          ) : null}
          {node.repairOf && node.draft && <span className="pill draft">修复草稿</span>}
          <FailureActions node={node} summary={data.failureSummary} />
        </div>
      </div>
      {(!data.step || content) && bodyToggle}
      {data.step?.kind === 'end' && data.addRelay && (
        <button
          className="nodrag"
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            data.addRelay?.();
          }}
        >
          添加接力
        </button>
      )}
      {data.step?.kind === 'branch' &&
        (['true', 'false'] as const).map((port) => (
          <Handle
            key={port}
            type="source"
            position={Position.Right}
            id={port}
            className="plan-rf-handle decision-pin"
            data-chosen={data.live?.exit === port}
            isConnectable={!data.live?.workId}
            title={port === 'true' ? '是' : '否'}
          >
            <span>{port === 'true' ? '是' : '否'}</span>
          </Handle>
        ))}
      {data.step?.kind === 'branch' && (
        <Handle
          type="source"
          position={Position.Right}
          id="limit"
          className="decision-limit"
          isConnectable={false}
        />
      )}
      {data.step?.kind === 'gate' && (
        <Handle
          type="source"
          position={Position.Right}
          id="reject"
          className="plan-rf-handle"
          style={{ top: '78%', background: 'var(--danger)' }}
          title="打回"
        />
      )}
      {grip}
      {data.step?.kind !== 'branch' &&
        (data.step?.kind !== 'end' || !!data.live) &&
        shouldRenderPlanOutHandle(node.kind, hasOutgoingEdges) && (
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
  const recovery = useContext(RecoveryContext);
  const isBack = Boolean(data?.isBack);
  const isDimmed = Boolean(data?.isDimmed);
  const isFlowing = Boolean(data?.isFlowing);
  const labelText =
    data?.label ??
    (edgeKind === 'repair'
      ? '修复'
      : edgeKind === 'source_ref'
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

  // Route long skips around the intervening cards even when manual positions
  // invalidate the cached layout route. Use the same path for draft and live edges.
  const left = Math.min(sourceX, targetX),
    right = Math.max(sourceX, targetX);
  const blockedBy = (data?.obstacles ?? []).filter((r) => {
    if (isSourceRef || r.x >= right - 16 || r.x + r.width <= left + 16) return false;
    if (isBack) return true;
    const t = (r.x + r.width / 2 - sourceX) / (targetX - sourceX || 1);
    const y = sourceY + (targetY - sourceY) * Math.min(1, Math.max(0, t));
    return targetX - sourceX > 100 && y >= r.y - 10 && y <= r.y + r.height + 10;
  });
  const lowerY =
    data?.laneY !== undefined
      ? Math.max(data.laneY, sourceY + 30, targetY + 30, ...blockedBy.map((r) => r.y + r.height + 18))
      : Math.max(Math.max(sourceY, targetY) + 90, ...blockedBy.map((r) => r.y + r.height + 28)) +
        (isBack ? 36 : 0);
  const depth = Math.min(135, Math.max(48, Math.abs(sourceX - targetX) * 0.2));
  const trough = Math.max(sourceY, targetY) + depth + Math.abs(data?.lane ?? 0);
  const [path, labelX, labelY] = isSourceRef
    ? ([
        `M${sourceX},${sourceY} C${sourceX},${trough} ${targetX},${trough} ${targetX},${targetY}`,
        (sourceX + targetX) / 2,
        (sourceY + targetY + 6 * trough) / 8,
      ] as const)
    : isBack || blockedBy.length > 0
      ? ([
          roundedOrthogonalPath([
            { x: sourceX, y: sourceY },
            { x: sourceX + 18, y: sourceY },
            { x: sourceX + 18, y: lowerY },
            { x: targetX - 18, y: lowerY },
            { x: targetX - 18, y: targetY },
            { x: targetX, y: targetY },
          ]),
          (sourceX + targetX) / 2,
          lowerY,
        ] as const)
      : data?.lane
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
  const isAffected =
    (recovery?.preview &&
      (recovery.preview.edgeIds.some((edgeId) => edgeId === data?.renderEdge?.id) ||
        (data?.renderEdge &&
          (edgeKind === 'join' || edgeKind === 'wait_blocks') &&
          recovery.preview.nodeIds.some((id) => id === data.renderEdge?.from) &&
          recovery.preview.nodeIds.includes(data.renderEdge.to)))) ||
    undefined;
  const label = route?.label;
  const badge = (data?.count ?? data?.renderEdge?.count ?? 0) > 1;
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
        data-chosen={data?.chosen}
        data-return={isBack || undefined}
        data-ref-from={isSourceRef ? data?.renderEdge?.from : undefined}
        data-ref-to={isSourceRef ? data?.renderEdge?.to : undefined}
        data-cm-type={
          isSourceRef && !data?.renderEdge?.targetIsMaterial && !data?.count
            ? 'reference-edge'
            : data?.flowEditor
              ? 'flow-edge'
              : edgeKind
                ? 'plan-edge'
                : undefined
        }
        data-cm-edge-id={data?.flowEditor ? id : undefined}
        data-cm-id={id}
        data-affected={isAffected}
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
          {...(isAffected
            ? { style: { ...style, stroke: 'var(--accent)', strokeWidth: 4, opacity: 1 } }
            : style !== undefined
              ? { style }
              : {})}
        />
      </g>
      {labelText && (badge || !blocked(labelX, labelY)) ? (
        <EdgeLabelRenderer>
          <div
            title={data?.count ? `${isSourceRef ? '来源引用' : '主依赖'} · ${data.count} 条` : undefined}
            className={`lf-edge-label lf-rf-edge-label ${isSourceRef ? 'ref-wire-label' : ''} ${isBack ? 'reject' : ''} ${isDimmed ? 'is-focus-dimmed' : ''}`}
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
    padding: isNarrow
      ? ({ top: '12%', right: '10%', bottom: '38%', left: '10%' } as const)
      : ({ top: '14%', left: '8%', right: '8%', bottom: '18%' } as const),
    maxZoom: 1.05,
    ...(duration !== undefined ? { duration } : {}),
  };
}

function PlanZoomBar({
  empty,
  simplify,
  archive,
  layout,
  layouting,
  showReferences,
  pinned,
  toggleReferences,
  unlock,
}: {
  simplify: boolean;
  empty: boolean;
  archive: PlanTopologyCanvasProps['archive'];
  layout: () => void;
  layouting: boolean;
  showReferences: boolean;
  pinned: boolean;
  toggleReferences: () => void;
  unlock: () => void;
}) {
  const { zoom } = useViewport();
  const { zoomIn, zoomOut, zoomTo, fitView } = useReactFlow();
  const fit = () => void fitView(getPlanFitViewOptions(160));
  const presets = [50, 75, 100, 125, 150];
  const nearest = presets.reduce((a, b) => (Math.abs(a - zoom * 100) <= Math.abs(b - zoom * 100) ? a : b));
  const layoutTitle = empty ? '画布暂无可整理节点' : layouting ? '整理中…' : '整理布局';
  const label = showReferences ? '隐藏全部引用' : '显示全部引用';
  const shortcuts = (
    <>
      {pinned && (
        <button type="button" aria-label="解除引用锁定" title="解除引用锁定" onClick={unlock}>
          <HudIcon name="pin" />
        </button>
      )}
      {showReferences && (
        <button type="button" aria-label={label} title={label} aria-pressed="true" onClick={toggleReferences}>
          <HudIcon name="link" />
        </button>
      )}
    </>
  );
  return (
    <div
      className={archive ? 'hud-island hud-view' : 'plan-zoom-bar'}
      data-density={canvasDensity(zoom, simplify)}
      data-testid="canvas-zoom-bar"
    >
      {archive && (
        <>
          {shortcuts}
          <button
            type="button"
            data-testid="plan-auto-layout-btn"
            title={layoutTitle}
            aria-label="整理布局"
            disabled={layouting || empty}
            onClick={layout}
          >
            <HudIcon name="layout" />
          </button>
          <button
            type="button"
            data-testid="plan-fit-view-btn"
            title="适应画布"
            aria-label="适应画布"
            onClick={fit}
          >
            <HudIcon name="fit" />
          </button>
        </>
      )}
      <button
        type="button"
        className="plan-zoom-btn"
        aria-label="缩小画布"
        title="缩小"
        onClick={() => void zoomOut({ duration: 150 })}
      >
        −
      </button>
      {archive ? (
        <HudMenu
          up
          right
          label="视口与显示"
          testId="viewport-menu-btn"
          trigger={
            <span className="plan-zoom-val" data-testid="canvas-zoom-value">
              {Math.round(zoom * 100)}%
            </span>
          }
        >
          <div className="hud-presets">
            {presets.map((value) => (
              <button
                type="button"
                key={value}
                aria-pressed={nearest === value}
                onClick={() => void zoomTo(value / 100, { duration: 150 })}
              >
                {value}%
              </button>
            ))}
          </div>
          <hr />
          <button type="button" onClick={fit}>
            <HudIcon name="fit" />
            复位视野（适应画布）
          </button>
          <button
            type="button"
            className="hud-extra"
            disabled={layouting || empty}
            title={layoutTitle}
            onClick={layout}
          >
            <HudIcon name="layout" />
            整理布局
          </button>
          <hr />
          <button type="button" aria-pressed={showReferences} onClick={toggleReferences}>
            <HudIcon name="link" />
            {label}
          </button>
          {pinned && (
            <button type="button" onClick={unlock}>
              解除引用锁定
            </button>
          )}
          <button type="button" aria-pressed={archive.shown} onClick={archive.toggle}>
            <HudIcon name="history" />
            {archive.shown ? '隐藏' : '显示'}归档与已替代节点
          </button>
        </HudMenu>
      ) : (
        <span className="plan-zoom-val" data-testid="canvas-zoom-value">
          {Math.round(zoom * 100)}%
        </span>
      )}
      <button
        type="button"
        className="plan-zoom-btn"
        aria-label="放大画布"
        title="放大"
        onClick={() => void zoomIn({ duration: 150 })}
      >
        +
      </button>
      {!archive && (
        <button type="button" className="plan-zoom-btn plan-zoom-reset" onClick={fit}>
          复位
        </button>
      )}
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
  planNode: StandardPlanNode,
  bbMaterial: PlanMaterialRfNode,
};
const PLAN_NODE_ORIGIN: [number, number] = [0, 0];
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
  archive,
  flowEditor,
  runs,
  planId = null,
  sidecarClient,
  session,
  previewWorkspaceId,
  assistantEngine,
  previewGeneration,
  previewClient = sidecarClient,
  nodes: authoredNodes,
  edges,
  workStatesById,
  flows = EMPTY_FLOWS,
  agents = EMPTY_AGENTS,
  selectedNodeId,
  focusTarget: requestedFocus = null,
  multiSelectedIds,
  showArchived,

  mountedWorkIds,
  branchByWorkId,
  allChildWorksCompleted = false,
  planStatus,
  anchoredChatNodeId = null,
  onOpenFiles,
  onOpenNodeChat,
  onSelectNode,
  onSidecarSaveError,
  onDoubleClickPlanNode,
  onOpenNodeLocks,
  onMaterialOpen,
  onOpenSubGateModal,
  onToggleMultiSelect,
  onExpandWork,
  onAbortWorkMerge,
  onOpenWorkBranchDiff,
  onSaveGroup,
  onClearMultiSelection,
  onConfirmDraftNode,
  onRequestTabCreate,
  onDeriveFromSelection,
  onMergeSelectedBranches,
  onDeleteSelectedPlanNodes,
  onSendSelectionToAssistant,
  canvasActionsRef,
  simplifyOnZoomOut = false,
  onConnectWire,
  references,
}: PlanTopologyCanvasProps) {
  const rfRef = useRef<ReactFlowInstance<Node<AnyPlanCanvasNodeData>, Edge<PlanRfEdgeData>> | null>(null);
  // Only recover a lost view on resize. Normal zoom and pan must keep their position.
  const stageRef = useRef<HTMLDivElement>(null);
  const workflow = useMemo(
    () => expandWorkflows(authoredNodes, session?.summary.nodeIndex),
    [authoredNodes, session?.summary.nodeIndex],
  );
  const { nodes } = workflow;
  const steps = flowEditor?.steps ?? workflow.steps;
  const wires = flowEditor?.wires ?? workflow.wires;
  const editingFlow = !!flowEditor;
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
      if (!visible && !editingFlow) {
        // A panel next to the canvas covers the card it belongs to. Bring that card back
        // at the same zoom instead of squeezing the whole plan into the strip that is left.
        const id = stage
          .querySelector('.canvas-node-card.selected')
          ?.closest<HTMLElement>('.react-flow__node')?.dataset['id'];
        const card = nodes.find((n) => n.id === id && !n.hidden);
        if (card) {
          void flow.setCenter(
            card.position.x + (card.measured?.width ?? card.width ?? 0) / 2,
            card.position.y + (card.measured?.height ?? card.height ?? 0) / 2,
            { zoom },
          );
          return;
        }
      }
      if ((editingFlow && nodes.length <= 8) || !visible) void flow.fitView(getPlanFitViewOptions());
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, [editingFlow]);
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
  const [selectedRef, selectRef] = useState<{ from: string; to: PlanNodeId; x: number; y: number } | null>(
    null,
  );
  const [wireError, setWireError] = useState('');
  const [rfEdges, setRfEdges] = useState<Array<Edge<PlanRfEdgeData>>>([]);
  const [layouting, setLayouting] = useState(false);
  const [placedIds, setPlacedIds] = useState<ReadonlySet<string>>(() => new Set());

  // Blackboard sidecar state (Stickies, Scoped Ink, Work card size/collapse overrides)
  const [sidecar, setSidecar] = useState<PlanCanvasSidecarState>(
    () =>
      flowEditor?.initial ??
      session?.initial.state ??
      (planId ? loadCanvasSidecar(planId) : createEmptyCanvasSidecar()),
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
  const [editingTitle, setEditingTitle] = useState<string | null>(null);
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
    initialMaterials: readonly import('./display/canvasSidecarStore.js').LocalMaterial[];
    initialAnnotations: readonly CanvasAnnotationRegion[];
  } | null>(null);
  const [showReferences, setShowReferences] = useState(false);
  const [pinned, setPinned] = useState<string | null>(null);
  const [drawingReference, setDrawingReference] = useState(false);
  useEffect(() => {
    if (!pinned) return;
    const clear = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPinned(null);
    };
    window.addEventListener('keydown', clear);
    return () => window.removeEventListener('keydown', clear);
  }, [pinned]);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [expandedLayerId, setExpandedLayerId] = useState<string | null>(null);
  const measuredGroups = useRef(new Map<string, string>());
  const measuredCards = useRef(new Map<string, number | 'failed'>());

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
    (m: import('./display/canvasSidecarStore.js').LocalMaterial) => {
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
    measuredGroups.current.clear();
    measuredCards.current.clear();
    setExpandedLayerId(null);
    routesRef.current = {};
    lastTopoKeyRef.current = '';
    saveQueueRef.current = null;
    setLoadedPlanId(null);

    publishSidecar(
      flowEditor?.initial ??
        initialSnapshot?.state ??
        (planId ? loadCanvasSidecar(planId) : createEmptyCanvasSidecar()),
    );
    sidecarUndoRef.current = redoRef.current = [];
    setSelectedSidecarIds([]);
    setDraftAnnotations({});
    setEditingAnnotationId(null);
    setEditingTitle(null);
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
  }, [planId, publishSidecar, sidecarClient, initialSnapshot, flowEditor?.initial]);

  const onFlowDisplay = flowEditor?.onDisplay;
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
      if (onFlowDisplay && next.viewport === prev.viewport) onFlowDisplay(next);
      if (planId) scheduleServerSidecarSave(planId, prev, next);
    },
    [planId, publishSidecar, scheduleServerSidecarSave, onFlowDisplay],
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
      menu.style.top = `${Math.max(68, Math.min(selectionAnchor.y - rect.top + 8, rect.height - menu.offsetHeight - (rect.width < 400 ? 116 : 68)))}px`;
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

  const focusTarget = useMemo(() => {
    if (!requestedFocus) return null;
    const owner = workflow.owners.get(requestedFocus.rfNodeId as PlanNodeId);
    const active = owner?.templateGraph?.nodes.find((n) =>
      ['running', 'waiting', 'awaiting_approval', 'failed'].includes(n.status),
    );
    return {
      ...requestedFocus,
      rfNodeId: active?.id ?? workflow.entry.get(requestedFocus.rfNodeId) ?? requestedFocus.rfNodeId,
    };
  }, [requestedFocus, workflow]);
  if (focusTarget && focusTarget.seq > lastFocusedSeqRef.current) pendingFocusRef.current = focusTarget;

  const agentById = useMemo(() => new Map(agents.map((a) => [a.id as string, a])), [agents]);

  const previewRequests = useMemo(() => {
    const requests = new Map<string, import('@nan-studio/protocol').ModelPreviewRequest>();
    for (const node of nodes) {
      if (
        node.kind === 'planner' &&
        assistantEngine &&
        planId &&
        !runIndex.byId.has(makeAssistantNodeRunId(asPlanId(planId), node.id)) &&
        (node.draft || node.status === 'pending' || node.status === 'waiting')
      ) {
        const { key, request } = plannedModelRequest(ASSISTANT_AGENT_ID, assistantEngine, {
          workspaceId: previewWorkspaceId,
        });
        requests.set(key, request);
      }
      if (node.kind === 'run' && !node.runId && node.agentId && !workflow.steps.get(node.id)?.workId) {
        const engine = agentById.get(node.agentId)?.config?.engine;
        if (engine) {
          const { key, request } = plannedModelRequest(node.agentId, engine, {
            workspaceId: previewWorkspaceId,
            override: steps.get(node.id)?.modelOverride,
          });
          requests.set(key, request);
        }
      }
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
  }, [nodes, flows, agentById, previewWorkspaceId, steps, workflow.steps, assistantEngine, runIndex, planId]);
  // Live usage updates rebuild the canvas. Restart previews only when the model inputs change.
  const [batch, setBatch] = useState({ requests: previewRequests, generation: previewGeneration });
  useEffect(() => {
    setBatch((current) =>
      current.generation === previewGeneration &&
      current.requests.size === previewRequests.size &&
      [...previewRequests.keys()].every((key) => current.requests.has(key))
        ? current
        : { requests: previewRequests, generation: previewGeneration },
    );
  }, [previewRequests, previewGeneration]);
  const [modelPreviews, setModelPreviews] = useState<PreviewMap>(new Map());
  useEffect(() => {
    setModelPreviews((prev) => (prev.size ? new Map() : prev));
    if (!previewClient?.previewModelConfig || !batch.requests.size) return;
    let stale = false;
    const timer = window.setTimeout(() => {
      void Promise.all(
        [...batch.requests].map(async ([id, request]) => {
          const result = await previewClient.previewModelConfig?.(request).catch(() => undefined);
          return [id, result?.ok ? result.value : null] as const;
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
  }, [batch, previewClient]);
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
    onExpandWork,
    onOpenNodeChat,
    onOpenSubGateModal,
    onAbortWorkMerge,
    onOpenWorkBranchDiff,
    onConfirmDraftNode,
  });
  callbacksRef.current = {
    onToggleMultiSelect,
    onExpandWork,
    onOpenNodeChat,
    onOpenSubGateModal,
    onAbortWorkMerge,
    onOpenWorkBranchDiff,
    onConfirmDraftNode,
  };
  const stableConfirmDraftNode = useCallback(
    (nodeId: PlanNodeId) => callbacksRef.current.onConfirmDraftNode?.(nodeId),
    [],
  );
  const canConfirmDraftNode = Boolean(onConfirmDraftNode);
  const stableExpandWork = useCallback(
    (nodeId: string, focus?: import('@nan-studio/protocol').NodeId) =>
      callbacksRef.current.onExpandWork(nodeId, focus),
    [],
  );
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
  const stableAbortWorkMerge = useCallback(
    (planNodeId: PlanNodeId, lease: LeaseSummary) =>
      callbacksRef.current.onAbortWorkMerge?.(planNodeId, lease),
    [],
  );
  const canAbortWorkMerge = Boolean(onAbortWorkMerge);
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
          width: n.measured?.width ?? n.width ?? defaultCardSize.width,
          height: n.measured?.height ?? n.height ?? defaultCardSize.height,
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
          width: state.groupOverrides?.[g.id]?.compactSize?.width ?? card?.measured?.width ?? groupSize.width,
          height:
            state.groupOverrides?.[g.id]?.compactSize?.height ?? card?.measured?.height ?? groupSize.height,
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
        const manual = ov?.bodyExpanded || ov?.stagesOpen ? ov.expandedSize : ov?.compactSize;
        const size = resolvePlanNodeRectSize(node, {
          overrideWidth: sharedCardWidth(ov) ?? ov?.width,
          overrideHeight: manual?.height ?? ov?.height,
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
      // A group edit can cancel a pending layout without changing topology.
      // Keep its synchronous fallback usable even if no new pass is scheduled.
      setPlacedIds(new Set(rfNodesRef.current.map((node) => node.id)));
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
        !action.group.members.some((m) => workflow.steps.has(m.nodeId)) &&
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
            if (ready === false || !ready()) {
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
    [
      prepareGroup,
      workflow.steps,
      groups,
      rects,
      updateSidecar,
      onClearMultiSelection,
      onSelectNode,
      selectedNodeId,
    ],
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
  const manualMembers = useMemo(
    () => new Set(groups.flatMap((g) => g.members.map((m) => m.nodeId))),
    [groups],
  );
  const relay = useMemo(
    () => relayView(nodes, sidecar.workOverrides, manualMembers),
    [nodes, sidecar.workOverrides, manualMembers],
  );
  const workTimes = useMemo(
    () =>
      new Map(
        session?.summary.nodeIndex.flatMap((n) =>
          n.workTiming && n.workId ? [[n.workId, n.workTiming] as const] : [],
        ),
      ),
    [session?.summary.nodeIndex],
  );
  const relayUsage = useMemo(() => {
    const result = new Map<string, NodeSecondLineMeta>();
    for (const [id, list] of relay.descendants) {
      const records = new Set<RunSummary>();
      const timedWorks = new Map<string, NonNullable<WorkState['timing']>>();
      for (const n of list) {
        if (n.kind === 'run' && n.runId) {
          const run = runIndex.byId.get(n.runId);
          if (run) records.add(run);
        }
        if (n.kind === 'work' && n.workId) {
          const timing = workTimes.get(n.workId) ?? workStatesById[n.workId]?.timing;
          if (timing) timedWorks.set(n.workId, timing);
          for (const run of runIndex.byWork.get(n.workId) ?? []) records.add(run);
        }
      }
      const usage = buildNodeSecondLineMeta({ agentNames: [], models: [], runs: [...records] });
      const clocks = buildNodeSecondLineMeta({
        agentNames: [],
        models: [],
        runs: [
          ...[...records].filter((r) => r.origin.kind !== 'work' || !timedWorks.has(r.origin.workId)),
          ...[...timedWorks.values()].map((timing) => ({ timing })),
        ],
      });
      result.set(id, { ...clocks, tokenText: usage.tokenText, tokenTooltip: usage.tokenTooltip });
    }
    return result;
  }, [relay, runIndex, workTimes, workStatesById]);
  const filteredNodes = useMemo(
    () =>
      nodes
        .map(relay.presentation)
        .filter(
          (n) =>
            !relay.hidden.has(n.id) &&
            (showArchived || (n.status !== 'archived' && n.status !== 'superseded')),
        ),
    [nodes, showArchived, relay],
  );
  const visibleNodes = useMemo(
    () => filteredNodes.filter((n) => !collapsedByNode.has(n.id)),
    [filteredNodes, collapsedByNode],
  );
  const visibleIds = useMemo(() => new Set<string>(filteredNodes.map((n) => n.id)), [filteredNodes]);
  const materialIdSet = useMemo(() => new Set(sidecar.materials.map((m) => m.id)), [sidecar.materials]);

  const projected = useMemo(
    () =>
      session?.summary.edges
        .filter((e) => relay.endpoint(e.from.id) !== relay.endpoint(e.to.id))
        .map((edge, i) => {
          const from =
            edge.from.kind === 'group' ? 'canvas-group:' + edge.from.id : relay.endpoint(edge.from.id);
          const to = edge.to.kind === 'group' ? 'canvas-group:' + edge.to.id : relay.endpoint(edge.to.id);
          return {
            id: edge.edgeId ?? (edge.to.kind === 'material' ? 'origin-' : 'view:') + i,
            from: workflow.exit.get(from) ?? from,
            to: (workflow.entry.get(to) ?? to) as PlanNodeId,
            kind: edge.family === 'reference' ? ('source_ref' as const) : (edge.edgeKind ?? 'branch'),
            sourceIsMaterial: edge.from.kind === 'material',
            targetIsMaterial: edge.to.kind === 'material',
            dashed: edge.pattern === 'dashed',
            pattern: edge.pattern,
            count: edge.count,
            bundle: edge.from.kind === 'group' || edge.to.kind === 'group',
          };
        })
        .concat(
          workflow.edges
            .filter((e) => visibleIds.has(e.from) && visibleIds.has(e.to))
            .map((e) => ({
              id: e.id,
              from: e.from,
              to: e.to,
              kind: e.kind,
              sourceIsMaterial: false,
              targetIsMaterial: false,
              dashed: e.draft || e.wire.back,
              pattern: e.pattern,
              count: 1,
              bundle: false,
            })),
        ),
    [session?.summary, relay, workflow, visibleIds],
  );
  const originalEdges = useMemo(
    () =>
      projected?.filter((e) => e.kind !== 'source_ref') ??
      buildPlanRenderEdges(nodes.filter(isAuthored), edges)
        .map((e) => ({ ...e, from: relay.endpoint(e.from), to: relay.endpoint(e.to) as PlanNodeId }))
        .filter((e) => e.from !== e.to)
        .filter((e) => e.kind !== 'source_ref' && visibleIds.has(e.from) && visibleIds.has(e.to)),
    [nodes, relay, edges, visibleIds, projected],
  );
  const renderEdges = useMemo(() => {
    const projectedTargets = new Set<string>();
    const result: PlanRenderEdge[] =
      projected?.filter((edge) => {
        if (edge.sourceIsMaterial && !materialIdSet.has(edge.from)) return false;
        if (!edge.targetIsMaterial) return true;
        if (!materialIdSet.has(edge.to)) return false;
        projectedTargets.add(edge.to);
        return true;
      }) ??
      buildPlanRenderEdges(filteredNodes.filter(isAuthored), edges, {
        materialIds: materialIdSet,
      }).filter((e) =>
        e.kind === 'source_ref'
          ? (e.sourceIsMaterial ? materialIdSet.has(e.from) : visibleIds.has(e.from)) && visibleIds.has(e.to)
          : visibleIds.has(e.from) && visibleIds.has(e.to),
      );
    for (const owner of workflow.owners.values()) {
      for (const step of owner.templateGraph!.nodes) {
        if (!visibleIds.has(step.id)) continue;
        for (const from of step.sourceRefs.nodeIds)
          if (visibleIds.has(from))
            result.push({
              id: 'ref-' + from + '-' + step.id,
              count: Math.max(1, step.sourceRefs.slots?.[from]?.length ?? 0),
              from,
              to: step.id,
              kind: 'source_ref',
              dashed: true,
            });
      }
    }
    // A newly extracted material is ready before the next canvas summary. Use its
    // immutable sources until the server supplies the (possibly grouped) edges.
    for (const m of sidecar.materials) {
      if (!hasBody(m) || projectedTargets.has(m.id)) continue;
      const refs = collectMaterialSourceRefs(m.source);
      const to = m.id as PlanNodeId;
      for (const from of refs.nodeIds) {
        if (visibleIds.has(from) || collapsedByNode.has(from))
          result.push({ id: `origin-node-${from}-${to}`, from, to, kind: 'source_ref', dashed: true });
      }
      for (const from of refs.materialIds) {
        if (from !== to && materialIdSet.has(from))
          result.push({
            id: `origin-mat-${from}-${to}`,
            from,
            to,
            kind: 'source_ref',
            dashed: true,
            sourceIsMaterial: true,
          });
      }
    }
    return result;
  }, [
    filteredNodes,
    edges,
    visibleIds,
    materialIdSet,
    projected,
    sidecar.materials,
    collapsedByNode,
    workflow,
  ]);
  const focusContext = useMemo(() => {
    const warnings = new Map<string, number>();
    for (const n of session?.summary.nodeIndex ?? [])
      if (n.brokenReferences) warnings.set(workflow.entry.get(n.id) ?? n.id, n.brokenReferences);
    if (editingFlow)
      for (const n of nodes) {
        const missing = n.sourceRefs?.nodeIds?.filter((id) => !visibleIds.has(id)).length;
        if (missing) warnings.set(n.id, missing);
      }
    return {
      counts: referenceCounts(renderEdges, collapsedByNode, warnings),
      pin: pinned,
      toggle: (id: string) => {
        setPinned((prev) => (prev === id ? null : id));
        selectRef(null);
      },
    };
  }, [renderEdges, collapsedByNode, session?.summary, workflow, pinned, editingFlow, nodes, visibleIds]);
  const focusNodeId = (pinned && focusContext.counts.has(pinned) ? pinned : null) ?? hoveredNodeId;
  useEffect(() => {
    if (pinned && !focusContext.counts.has(pinned)) setPinned(null);
  }, [pinned, focusContext.counts]);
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
      const sz = estimatePlanNodeDefaultSize(n);
      return {
        id: n.id,
        defaultWidth: sz.width,
        // Reserve the action and status rows before the first measurement arrives.
        defaultHeight: n.wishCard
          ? wishCardHeight(n.wishCard)
          : n.kind === 'work' || n.kind === 'planner'
            ? Math.max(sz.height, 148)
            : sz.height,
        sourceHandleIds:
          steps?.get(n.id)?.kind === 'branch'
            ? ['true', 'false', 'limit']
            : steps?.get(n.id)?.kind === 'end'
              ? []
              : steps?.get(n.id)?.kind === 'gate'
                ? ['out', 'reject']
                : shouldRenderPlanOutHandle(n.kind, outgoingNodeIdSet.has(n.id))
                  ? ['out']
                  : [],
        targetHandleIds: n.kind === 'root' || steps?.get(n.id)?.kind === 'start' ? [] : ['in'],
      };
    });
    for (const g of collapsedGroups)
      gNodes.push({
        id: groupKey(g),
        defaultWidth: sidecarRef.current.groupOverrides?.[g.id]?.compactSize?.width ?? groupSize.width,
        defaultHeight: sidecarRef.current.groupOverrides?.[g.id]?.compactSize?.height ?? groupSize.height,
        sourceHandleIds: ['out'],
        targetHandleIds: ['in'],
      });
    // Rejection paths are drawn below the graph and do not set the forward rank.
    const forward = wires ? execEdges.filter((e) => !wires.get(e.id)?.back) : execEdges;
    const gEdges: GenericGraphEdgeInput[] = forward.map((e) => ({
      id: e.id,
      source: e.from,
      sourceHandle: wires.get(e.id)?.port ?? 'out',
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
  }, [visibleNodes, execEdges, outgoingNodeIdSet, collapsedGroups, steps, wires]);

  const topologyKey = useMemo(() => {
    const np = visibleNodes.map((n) => [n.id, n.kind].join(':')).join(',');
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
      if (patch.bodyExpanded !== undefined || patch.stagesOpen !== undefined) {
        setExpandedLayerId(patch.bodyExpanded || patch.stagesOpen ? id : null);
      }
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
    (
      map: 'workOverrides' | 'materialOverrides' | 'groupOverrides',
      id: string,
      expanded: boolean,
      size?: CardSize,
      independentFrame = false,
    ) => {
      updateSidecar((prev) => {
        const next: { -readonly [P in keyof CanvasWorkBoxOverride]: CanvasWorkBoxOverride[P] } = {
          ...prev[map]?.[id],
        };
        const key = expanded ? 'expandedSize' : 'compactSize';
        // Keep each height, including automatic height, independent. Frames
        // around child canvases have their own bounds outside the title card.
        const other = expanded ? 'compactSize' : 'expandedSize';
        if (map !== 'groupOverrides' && !independentFrame && next[other]) {
          const defaultWidth =
            map === 'materialOverrides' ? prev.materials.find((m) => m.id === id)?.width : 260;
          next[other] = { ...next[other], width: size?.width ?? defaultWidth ?? 260 };
        }
        if (independentFrame) next.flatSize = true;
        if (size) next[key] = size;
        else delete next[key];
        delete next.width;
        delete next.height;
        return { ...prev, [map]: { ...prev[map], [id]: next } };
      });
    },
    [updateSidecar],
  );
  const renameStep = flowEditor?.onName;
  const titleEditor = useMemo<CanvasTitleEditor>(
    () => ({
      active: editingTitle,
      start: setEditingTitle,
      save:
        renameStep ??
        ((id, displayTitle) =>
          updateSidecar((prev) => {
            if (prev.materials.some((m) => m.id === id))
              return updateMaterialTitleInSidecar(prev, id, displayTitle);
            return {
              ...prev,
              workOverrides: { ...prev.workOverrides, [id]: { ...prev.workOverrides[id], displayTitle } },
            };
          }, true)),
    }),
    [editingTitle, updateSidecar, renameStep],
  );

  const childMeasurements = rfNodes
    .filter((n) => n.data.kindTag === 'planNode' && n.data.node.relayOwner)
    .map((n) => [n.id, n.measured?.width, n.measured?.height].join(':'))
    .join('|');

  const buildRfElements = useCallback(
    (
      posMap: Readonly<Record<string, { readonly x: number; readonly y: number }>>,
      routeMap: Readonly<Record<string, EdgeRoute | undefined>>,
      opts?: { readonly ignoreManual?: boolean },
    ) => {
      const outerInputs = buildOuterInputs();
      const rawSyncFallback = layoutGenericGraphSync(
        outerInputs.gNodes,
        outerInputs.gEdges,
        undefined,
        undefined,
        PLAN_SPACING,
      ).positions;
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
                  width: measuredById.get(gn.id)?.measured?.width ?? gn.defaultWidth ?? defaultCardSize.width,
                  height:
                    measuredById.get(gn.id)?.measured?.height ?? gn.defaultHeight ?? defaultCardSize.height,
                },
              ]),
            ),
            materialRects: sidecar.materials.map((m) => ({
              x: m.x,
              y: m.y,
              ...materialSize(m, sidecarRef.current, measuredById.get(m.id)?.measured),
            })),
            edges: outerInputs.gEdges.map((e) => ({ from: e.source, to: e.target })),
            gap: 24,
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
            onSize: (size: CardSize | undefined) =>
              handleResizeCard(
                'materialOverrides',
                material.id,
                !sidecar.materialOverrides?.[material.id]?.collapsed,
                size,
              ),
            isChecked: selectedSidecarIds.includes(material.id),
            isMultiSelectActive,
            titleEditor,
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
        const saved = sidecar.workOverrides[node.id];
        // The old relay tray could expand to hundreds of file links. Its sizes are not card sizes.
        const workOv = (() => {
          if (!node.relay || !saved || saved.flatSize) return saved;
          const { compactSize: _compact, expandedSize: _expanded, width: _w, height: _h, ...rest } = saved;
          return rest as CanvasWorkBoxOverride;
        })();
        const expanded = relay.totals.has(node.id)
          ? !relay.collapsed(node.id)
          : !!(workOv?.bodyExpanded || workOv?.stagesOpen);
        const manual = expanded ? workOv?.expandedSize : workOv?.compactSize;
        const width = relay.totals.has(node.id)
          ? (workOv?.compactSize?.width ?? workOv?.width)
          : (sharedCardWidth(workOv) ?? workOv?.width);
        const height = manual?.height ?? workOv?.height;
        const measuredNode = measuredById.get(node.id);
        const resolvedSize = resolvePlanNodeRectSize(node, {
          overrideWidth: width,
          overrideHeight: height,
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
        const card = cardIndex.get(node.id);
        const cardJoin = card?.join;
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

        const live = workflow.steps.get(node.id);
        const linkedRun =
          node.kind === 'run' && node.runId
            ? runIndex.byId.get(node.runId)
            : live?.runtime
              ? { ...live.runtime, usage: aggregateTurnsTokenUsage([live.runtime]) }
              : undefined;
        let models: ModelIdentity[] = [];
        if (node.kind === 'planner' && planId) {
          const actual = runtimeIdentity(
            runIndex.byId.get(makeAssistantNodeRunId(asPlanId(planId), node.id)),
          );
          if (actual) models = [actual];
          else if (
            assistantEngine &&
            (node.draft || node.status === 'pending' || node.status === 'waiting')
          ) {
            const { key } = plannedModelRequest(ASSISTANT_AGENT_ID, assistantEngine, {
              workspaceId: previewWorkspaceId,
            });
            models = [expectedIdentity(modelPreviews, key, assistantEngine)];
          }
        }
        let secondLineMeta: NodeSecondLineMeta | undefined;
        const isNodeTerminal =
          node.status === 'completed' || node.status === 'failed' || node.status === 'cancelled';
        if (node.kind === 'run') {
          const runAgentId =
            node.agentId ??
            (linkedRun && 'origin' in linkedRun && linkedRun.origin.kind === 'chat'
              ? linkedRun.origin.agentId
              : undefined);
          const runAgent = runAgentId ? agentById.get(runAgentId) : undefined;
          const recorded = runtimeIdentity(linkedRun);
          if (recorded) models = [recorded];
          else if (!node.runId && !live?.workId && runAgentId && runAgent?.config) {
            const override = steps.get(node.id)?.modelOverride;
            const { key } = plannedModelRequest(runAgentId, runAgent.config.engine, {
              workspaceId: previewWorkspaceId,
              override,
            });
            models = [
              expectedIdentity(
                modelPreviews,
                key,
                runAgent.config.engine,
                runAgent.config.resolvedModelConfig,
                override,
              ),
            ];
          }
          secondLineMeta = buildNodeSecondLineMeta({
            agentNames: [runAgent?.config?.name ?? runAgentId],
            models: models.map(identityLabel),
            runs: linkedRun ? [linkedRun] : [],
            ...(linkedRun?.timing !== undefined ? { timing: linkedRun.timing } : {}),
            ...(linkedRun && 'activeDurationMs' in linkedRun && linkedRun.activeDurationMs !== undefined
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
          const card = session?.regions.get(node.id)?.values.get('card');
          const workAgentRefs =
            card?.kind === 'card' && card.agentRefs?.length
              ? card.agentRefs
              : node.agentId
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
                  return runtimeIdentity(runtime);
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
                      return expectedIdentity(
                        modelPreviews,
                        key,
                        config.engine,
                        config.resolvedModelConfig,
                        nodeOverride,
                      );
                    })
                : workAgentRefs.map((ref) => {
                    const config = ref ? agentById.get(ref)?.config : undefined;
                    if (!ref || !config) return undefined;
                    const { key } = plannedModelRequest(ref, config.engine, {
                      workspaceId: previewWorkspaceId,
                    });
                    return expectedIdentity(modelPreviews, key, config.engine, config.resolvedModelConfig);
                  });
          models = canvasIdentities(workModels);
          if (!models.length) models = canvasIdentities(workRuns.map(runtimeIdentity));
          secondLineMeta = buildNodeSecondLineMeta({
            agentNames: workAgentNames,
            models: models.map(identityLabel),
            runs: workRuns,
            timing: node.workId ? (workTimes.get(node.workId) ?? workStateForNode?.timing) : undefined,
            isTerminal: isNodeTerminal,
          });
        }
        if (live && secondLineMeta) {
          secondLineMeta = {
            ...secondLineMeta,
            agentAlias: live.alias ?? (node.agentId ? secondLineMeta.agentAlias : live.label),
          };
        }
        planNodesOut.push({
          id: node.id,
          type: 'planNode',
          position: { x: pos.x, y: pos.y },
          selected: isMultiSelectActive ? multiSelectedIds.includes(node.id) : selectedNodeId === node.id,
          draggable: isCanvasNodeDraggable(effectiveBbTool),
          // Downward growth can cross a group (layer 6). Keep the collapse control reachable.
          zIndex: expandedLayerId === node.id ? 7 : 4,
          data: {
            kindTag: 'planNode',
            live: workflow.steps.get(node.id),
            models,
            grouped: groups.some(
              (g) =>
                g.members.some((m) => m.nodeId === node.id) &&
                g.members.every((m) => workflow.steps.get(m.nodeId)?.owner === live?.owner),
            ),
            step: steps.get(node.id),
            addRelay: flowEditor?.onRelay,
            diagnostic: flowEditor?.diagnostics.find((d) => d.nodeId === node.id)?.message,
            titleEditor,
            relayRound: relay.rounds.get(node.id),
            ...(relay.totals.has(node.id)
              ? {
                  relaySteps: relay.descendants.get(node.id) ?? [],
                  locateChild: (id: string) => {
                    patchDisplay(node.id, { collapsed: false, bodyExpanded: false, stagesOpen: false });
                    let remaining = 45;
                    const focus = () => {
                      const flow = rfRef.current;
                      const child = flow?.getNode(id);
                      if (!child?.measured?.width && --remaining) {
                        requestAnimationFrame(focus);
                        return;
                      }
                      if (child && flow)
                        void flow.fitView({ nodes: [child], duration: 180, padding: 0.5, maxZoom: 1.15 });
                    };
                    requestAnimationFrame(focus);
                  },
                  relayUsage: relayUsage.get(node.id)!,
                  relayProgress: relay.totals.get(node.id)!,
                }
              : {}),
            region: session?.regions.get(node.id),
            projected: !!session,
            attention: card?.attention,
            failureSummary: card?.failureSummary,
            node,
            hasOutgoingEdges: outgoingNodeIdSet.has(node.id),
            ...(secondLineMeta !== undefined ? { secondLineMeta } : {}),
            isChecked: multiSelectedIds.includes(node.id),
            isMultiSelectActive,
            compactStageFlow,
            ...(width ? { customWidth: width } : {}),
            ...(height ? { customHeight: height } : {}),
            display: workOv ?? {},
            onDisplay: patchDisplay,
            onOpenFiles,
            onSize: (size: CardSize | undefined) =>
              handleResizeCard('workOverrides', node.id, expanded, size, relay.totals.has(node.id)),
            hasMountedLease: Boolean(
              branchSummary || (node.kind === 'work' && node.workId && mountedWorkIds?.has(node.workId)),
            ),
            ...(branchSummary ? { branchSummary } : {}),
            rootSettlingHint: node.kind === 'root' && allChildWorksCompleted,
            isTerminalFlagged: Boolean(isPlanTerminalDone && node.id === terminalNodeId),
            hasConflictUpstream,
            ...(joinPresentation ? { joinPresentation } : {}),
            isChatAnchored: anchoredChatNodeId === node.id,
            pendingGates: pendingGatesByPlanNodeId.get(node.id) ?? [],
            ...(onOpenNodeLocks ? { onOpenNodeLocks } : {}),
            ...(canConfirmDraftNode ? { onConfirmDraftNode: stableConfirmDraftNode } : {}),
            ...(canOpenNodeChat ? { onOpenNodeChat: stableOpenNodeChat } : {}),
            ...(canOpenSubGateModal ? { onOpenSubGateModal: stableOpenSubGateModal } : {}),
            onExpandWork: stableExpandWork,
            ...(canAbortWorkMerge ? { onAbortWorkMerge: stableAbortWorkMerge } : {}),
            ...(canOpenWorkBranchDiff ? { onOpenWorkBranchDiff: stableOpenWorkBranchDiff } : {}),
          },
        });
      }

      void childMeasurements;
      const frameLayout = relayLayout(visibleNodes, renderEdges, visibleRectsById, sidecar.workOverrides);
      for (const item of planNodesOut) {
        const box = frameLayout.positions.get(item.id);
        if (!box || item.data.kindTag !== 'planNode') continue;
        visibleRectsById.set(item.id, box);
        item.position = { x: box.x, y: box.y };
        const level = frameLayout.depth.get(item.id) ?? 0;
        if (frameLayout.frames.has(item.id)) {
          item.data = { ...item.data, frame: box };
          // Keep the frame behind its links and children even when React Flow raises selected nodes.
          item.zIndex = 1 + level;
          item.style = { zIndex: item.zIndex };
          item.draggable = true;
        }
        if (level) {
          item.draggable = false;
          if (!frameLayout.frames.has(item.id)) item.zIndex = 5 + level;
        }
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
        const display = sidecar.groupOverrides?.[group.id];

        const box = collapsed
          ? { ...group.anchor, ...(display?.compactSize ?? groupSize) }
          : groupBounds(group, measuredRects, display?.expandedSize);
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
          : groupSummary(
              members.filter(
                (n) =>
                  !(workflow.steps.get(n.id)?.finished && workflow.steps.get(n.id)?.status === 'pending'),
              ),
              (n) => {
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
              },
            );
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
            ...(() => {
              const owner = workflow.steps.get(group.members[0]!.nodeId)?.owner;
              if (!owner || !group.members.every((m) => workflow.steps.get(m.nodeId)?.owner === owner))
                return {};
              const active =
                members.find((n) => n.status === 'awaiting_approval') ??
                members.find(
                  (n) => n.status === 'failed' || workflow.steps.get(n.id)?.status === 'coworking',
                ) ??
                members.find((n) => n.status === 'running');
              const locate = active
                ? {
                    approval: active.status === 'awaiting_approval',
                    label:
                      active.status === 'awaiting_approval'
                        ? '定位审批'
                        : active.status === 'failed'
                          ? '定位失败'
                          : '定位当前',
                    focus: () =>
                      void rfRef.current?.fitView({
                        nodes: [{ id: active.id }],
                        duration: 180,
                        maxZoom: 1.05,
                        padding: 0.35,
                      }),
                  }
                : undefined;
              return {
                open: () => stableExpandWork(owner),
                action: workflow.owners.get(owner)?.draft ? '任务输入' : '详情',
                ...(locate ? { locate } : {}),
              };
            })(),
            onSize: (size: CardSize | undefined) =>
              handleResizeCard('groupOverrides', group.id, !collapsed, size),
            ...(onSaveGroup ? { save: () => onSaveGroup(group.members.map((m) => m.nodeId)) } : {}),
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
      const returnLanes = new Map<string, number>();
      for (const re of renderEdges) {
        const wire = wires.get(re.id);
        const mappedSource = re.from;
        const mappedTarget = re.to;
        const isSourceRef = re.kind === 'source_ref';
        if (!isSourceRef && frameLayout.owners.get(mappedTarget) === mappedSource) continue;
        const depth = Math.max(
          frameLayout.depth.get(mappedSource) ?? 0,
          frameLayout.depth.get(mappedTarget) ?? 0,
        );
        const isRerouted = frameLayout.frames.size > 0;
        const isWaitEdge = re.kind === 'wait' || re.kind === 'wait_blocks';
        const isSelected = isSourceRef
          ? selectedRef?.from === mappedSource && selectedRef?.to === mappedTarget
          : flowEditor?.selectedEdge === re.id ||
            (selectedNodeId !== null && (mappedSource === selectedNodeId || mappedTarget === selectedNodeId));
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
              targetDraft:
                targetNode?.draft ||
                (!!targetNode?.relay && targetNode.status === 'pending' && !targetNode.inputReceipt),
              targetEffectiveMergeStatus,
              dashed: re.dashed,
            });
        const isFlowing = !isSourceRef && !wire?.back && linePattern === 'flowing_dashed';
        const stroke =
          wire?.back || flowEditor?.diagnostics.some((d) => d.edgeId === re.id)
            ? 'var(--danger)'
            : isSourceRef
              ? 'var(--accent-info, #38bdf8)'
              : isFlowing || wire?.chosen
                ? 'var(--ok, #179574)'
                : flowState.isConflict
                  ? 'var(--edge-conflict, var(--danger))'
                  : isWaitEdge
                    ? 'var(--wait)'
                    : re.kind === 'land'
                      ? 'var(--gate)'
                      : re.dashed
                        ? 'var(--edge-draft, var(--border-dashed))'
                        : 'var(--edge-default)';
        const compact =
          sidecar.materialOverrides?.[mappedSource]?.collapsed ||
          sidecar.materialOverrides?.[mappedTarget]?.collapsed;
        const route = isRerouted || isSourceRef || compact ? undefined : routeMap[re.id];
        const obstacles: CanvasRect[] = [];
        for (const [rid, rect] of visibleRectsById) {
          if (
            rid !== mappedSource &&
            rid !== mappedTarget &&
            !relay.descendants.get(rid)?.some((n) => n.id === mappedSource || n.id === mappedTarget)
          )
            obstacles.push(rect);
        }
        let laneY: number | undefined;
        if (wire?.back) {
          const group = groups.find(
            (g) => g.members.some((m) => m.nodeId === re.from) && g.members.some((m) => m.nodeId === re.to),
          );
          const frame = group && groupNodes.find((n) => n.id === groupKey(group));
          const key = frame?.id ?? '';
          const lane = returnLanes.get(key) ?? 0;
          returnLanes.set(key, lane + 1);
          const bottom = frame
            ? frame.position.y + Number(frame.style?.height)
            : Math.max(...[...visibleRectsById.values()].map((r) => r.y + r.height));
          laneY = bottom + 26 + lane * 30;
        }
        nextEdges.push({
          id: isRerouted ? `${re.id}::${mappedSource}->${mappedTarget}` : re.id,
          source: mappedSource,
          sourceHandle: isSourceRef
            ? 'ref-out'
            : (wire?.port ?? (wire?.back && steps.get(re.from)?.kind === 'gate' ? 'reject' : 'out')),
          target: mappedTarget,
          targetHandle: isSourceRef ? 'ref-in' : 'in',
          type: 'orthogonal',
          zIndex: depth ? depth + 1 : 0,
          animated: isFlowing && !wire?.back,
          markerEnd: {
            type: MarkerType.ArrowClosed,
            width: isSourceRef ? 11 : 14,
            height: isSourceRef ? 11 : 14,
            color: stroke,
          },
          style: {
            stroke,
            strokeWidth: isSelected || wire?.chosen ? 3 : isSourceRef ? 1.75 : 2,
            ...(linePattern === 'source_ref'
              ? { strokeDasharray: '2 5', strokeLinecap: 'round' as const }
              : linePattern === 'static_dashed' || wire?.back
                ? { strokeDasharray: '6 6' }
                : {}),
          },
          data: {
            ...(route ? { route } : {}),
            ...(isSourceRef && (re.count ?? 0) > 1 ? { label: '×' + re.count } : {}),
            ...(projection?.bundle
              ? {
                  count: projection.count,
                  ...(projection.count > 1 ? { label: '×' + projection.count } : {}),
                }
              : {}),
            ...(wire && {
              flowEditor: !!flowEditor,
              isBack: wire.back,
              ...(laneY !== undefined ? { laneY } : {}),
              ...(wire.chosen ? { chosen: true } : {}),
              ...(wire.label && { label: wire.label }),
            }),
            renderEdge: re,
            obstacles,
            isFlowing,
          },
        });
      }

      const nextNodes = [...groupNodes, ...planNodesOut, ...materialNodesOut];
      const visibleEdges = projectEdges(nextEdges, collapsedByNode).filter(
        (edge) =>
          edge.data?.renderEdge?.kind !== 'source_ref' ||
          showReferences ||
          edge.source === focusNodeId ||
          edge.target === focusNodeId ||
          edge.selected ||
          (edge.source === selectedRef?.from && edge.target === selectedRef.to),
      );
      // Follow only the lines drawn on this canvas. An open frame is background, not a focus target.
      if (focusNodeId && !drawingReference) {
        const isContainer = (n: Node<AnyPlanCanvasNodeData>) =>
          frameLayout.frames.has(n.id) || (n.data.kindTag === 'group' && !n.data.collapsed);
        const hovered = nextNodes.find((n) => n.id === focusNodeId);
        if (hovered && !isContainer(hovered)) {
          const connected = new Set([focusNodeId]);
          for (const edge of visibleEdges) {
            if (edge.source === focusNodeId) connected.add(edge.target);
            else if (edge.target === focusNodeId) connected.add(edge.source);
            else edge.data = { ...edge.data, isDimmed: true };
          }
          for (const item of nextNodes) {
            if (connected.has(item.id)) item.className = 'is-focus-connected';
            else if (!isContainer(item)) item.className = 'is-focus-dimmed';
          }
        }
      }
      return { nextNodes, nextEdges: visibleEdges };
    },
    [
      expansion,
      workflow,
      wires,
      flowEditor,
      steps,
      session,
      hydrated,
      buildOuterInputs,
      groups,
      collapsedByNode,
      edit,
      selectedIds,
      measuredBounds,
      renderEdges,
      relay,
      relayUsage,
      childMeasurements,
      workTimes,
      onSaveGroup,
      projected,
      showReferences,
      drawingReference,
      selectedRef,
      nodes,
      edges,
      visibleNodes,
      manualPositions,
      selectedNodeId,
      multiSelectedIds,
      selectedSidecarIds,
      isMultiSelectActive,
      focusNodeId,
      expandedLayerId,
      runIndex,
      workStatesById,
      flows,
      sidecar,
      effectiveBbTool,
      patchDisplay,
      patchMaterial,
      handleResizeCard,
      onOpenFiles,
      titleEditor,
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
      stableExpandWork,
      canAbortWorkMerge,
      stableAbortWorkMerge,
      canOpenWorkBranchDiff,
      stableOpenWorkBranchDiff,
      outgoingNodeIdSet,
      agentById,
      modelPreviews,
      planId,
      assistantEngine,
      previewWorkspaceId,
    ],
  );

  // Let React Flow measure new cards at their provisional coordinates without
  // painting them (or their wires) until placement completes. Existing cards and
  // explicitly positioned items stay interactive throughout incremental layout.
  // React Flow sets visibility on each node, overriding the stage's inherited
  // visibility. Include materials and groups until the initial viewport is ready.
  const displayedGraph = useMemo(() => {
    const measuring = new Set(
      rfNodes
        .filter(
          (n) =>
            !viewInitialized ||
            (n.data.kindTag === 'planNode' &&
              !placedIds.has(n.parentId ?? n.id) &&
              !manualPositions[n.parentId ?? n.id] &&
              !n.dragging),
        )
        .map((n) => n.id),
    );
    if (!measuring.size) return { nodes: rfNodes, edges: rfEdges };
    return {
      nodes: rfNodes.map((n) =>
        measuring.has(n.id)
          ? { ...n, style: { ...n.style, visibility: 'hidden' as const, pointerEvents: 'none' as const } }
          : n,
      ),
      edges: rfEdges.filter((e) => !measuring.has(e.source) && !measuring.has(e.target)),
    };
  }, [rfNodes, rfEdges, placedIds, manualPositions, viewInitialized]);

  const latestGraph = useRef({ topologyKey, buildRfElements });
  useLayoutEffect(() => {
    latestGraph.current = { topologyKey, buildRfElements };
  }, [topologyKey, buildRfElements]);

  const runElkLayout = useCallback(
    async (fitAfter = true, forceReset = false) => {
      // A queued initial pass must not supersede an explicit layout and lose its positions.
      if (forceReset && editingFlow) lastTopoKeyRef.current = topologyKey;
      const seq = ++layoutSeqRef.current;
      setLayouting(true);
      try {
        const outerInputs = buildOuterInputs();
        const measured = collectPlanMeasured(rfRef.current, outerInputs.gNodes);
        const laid = await layoutGenericGraphWithElk(outerInputs.gNodes, outerInputs.gEdges, getPlanElk(), {
          measured,
          // Appended flow steps need not be declared in dependency order.
          layoutOptions:
            editingFlow || workflow.owners.size > 0
              ? { ...PLAN_ELK_SPACING, 'elk.layered.cycleBreaking.strategy': 'GREEDY' }
              : PLAN_ELK_SPACING,
          measureLabel: estimateLabelSize,
        });
        if (seq !== layoutSeqRef.current || topologyKey !== latestGraph.current.topologyKey) return;

        const measuredById = new Map(rfNodesRef.current.map((n) => [n.id, n]));
        const nodeSizes: Record<string, { readonly width: number; readonly height: number }> = {};
        for (const gn of outerInputs.gNodes) {
          const m = measured.get(gn.id);
          nodeSizes[gn.id] = {
            width: Math.max(m?.width ?? 0, gn.defaultWidth ?? defaultCardSize.width),
            height: Math.max(m?.height ?? 0, gn.defaultHeight ?? defaultCardSize.height),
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
          gap: 24,
        });

        // Keep expanded groups rigid during explicit layout.
        if (forceReset) {
          const reserved = new Map(materialRects.map((r, i) => [`material:${i}`, r]));
          const memberIds = new Set(groups.flatMap((g) => g.members.map((m) => String(m.nodeId))));
          for (const [id, point] of Object.entries(finalPositions))
            if (!memberIds.has(id)) reserved.set(id, { ...defaultCardSize, ...nodeSizes[id], ...point });
          for (const g of groups) {
            if (sidecarRef.current.groupOverrides?.[g.id]?.collapsed) continue;
            const first = g.members.find((m) => finalPositions[m.nodeId]);
            if (!first) continue;
            const point = finalPositions[first.nodeId];
            if (!point) continue;
            const moved = { ...g, anchor: { x: point.x - first.offset.x, y: point.y - first.offset.y } };
            const bounds = groupBounds(
              moved,
              rects(),
              sidecarRef.current.groupOverrides?.[g.id]?.expandedSize,
            );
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
        if (workflow.owners.size) {
          let next = sidecarRef.current;
          for (const [owner, card] of workflow.owners) {
            const g = card.templateGraph!;
            if (!g.nodes.every((n) => finalPositions[n.id])) continue;
            const json = flows.find((f) => f.id === g.id)?.canvasJson;
            next = placeWorkflow(
              next,
              owner,
              card.title,
              g.nodes.map((n) => n.step.id),
              finalPositions,
              parseCanvasPositionsSafe(json),
            );
          }
          if (next !== sidecarRef.current) updateSidecar(() => next, true);
        }
        const queue = saveQueueRef.current;
        if (queue && !forceReset) {
          const baseline = queue.rememberLayout(sidecarRef.current, finalPositions);
          if (baseline !== sidecarRef.current) publishSidecar(baseline);
        }
        positionsRef.current = finalPositions;
        routesRef.current = nextRoutes;
        const { nextNodes, nextEdges } = latestGraph.current.buildRfElements(finalPositions, nextRoutes, {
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
            // Keep the start of long templates readable. Explicit fit still shows every node.
            const steps = nextNodes.filter(
              (n) => n.data.kindTag === 'planNode' && (editingFlow || n.data.live),
            );
            const longFlow =
              !forceReset &&
              (editingFlow ? steps.length > 8 : steps.length > 5 && nextNodes.length <= steps.length + 2);
            const options = longFlow
              ? {
                  ...getPlanFitViewOptions(0),
                  nodes: steps
                    .sort((a, b) => a.position.x - b.position.x)
                    .slice(0, window.innerWidth <= 640 ? 1 : 4),
                }
              : getPlanFitViewOptions(0);
            void rfRef.current?.fitView(options).then(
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
        if (seq === layoutSeqRef.current) {
          // Also reveal the synchronous fallback if the layout worker failed.
          if (topologyKey === latestGraph.current.topologyKey)
            setPlacedIds(new Set(visibleNodes.map((n) => n.id)));
          setLayouting(false);
        }
      }
    },
    [
      buildOuterInputs,
      workflow,
      flows,
      editingFlow,
      topologyKey,
      visibleNodes,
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
  const removalImpact = useCallback(
    (ids: readonly string[]) => {
      const users = new Set(
        renderEdges
          .filter((e) => e.kind === 'source_ref' && e.sourceIsMaterial && ids.includes(e.from))
          .map((e) => e.to),
      );
      const names = nodes.filter((n) => users.has(n.id)).map((n) => n.title);
      return names.length
        ? '以下任务引用了选中的素材：' +
            names.join('、') +
            '。未开工的草稿需要重新选择来源，已锁定的输入保留。'
        : '';
    },
    [nodes, renderEdges],
  );
  const handleDeleteSelectedSidecar = useCallback(
    (idsOverride?: readonly string[], confirmed = false) => {
      const targets = idsOverride ?? selectedSidecarRef.current;
      if (targets.length === 0) return;
      const impact = removalImpact(targets);
      if (!confirmed && impact && !window.confirm(impact + ' 继续删除？')) return;
      updateSidecar((prev) => deleteSidecarItems(prev, targets), true);
      setSelectedSidecarIds((prev) => prev.filter((id) => !targets.includes(id)));
    },
    [updateSidecar, removalImpact],
  );

  const temporaryViewport = useRef<{ x: number; y: number; zoom: number } | null>(null);
  const viewShift = useRef<{
    before: { x: number; y: number; zoom: number };
    after: { x: number; y: number; zoom: number };
  } | null>(null);
  useEffect(() => {
    if (!canvasActionsRef) return;
    canvasActionsRef.current = {
      templateCanvas: (owner, doc) => {
        const positions = instancePositions(sidecarRef.current);
        const entries = doc.nodes.flatMap((step) => {
          const pos = positions[workflowNodeId(owner, step.id)];
          return pos ? [[step.id, pos] as const] : [];
        });
        return serializeCanvasDocument(doc.id, Object.fromEntries(entries));
      },
      saveTemplateCanvas: (owner, doc, json) => {
        updateSidecar(
          (prev) =>
            placeWorkflow(
              prev,
              owner as PlanNodeId,
              doc.name,
              doc.nodes.map((n) => n.id),
              instancePositions(prev),
              parseCanvasPositionsSafe(json),
              true,
            ),
          true,
        );
      },
      revealCard: (id, panel) => {
        const rf = rfRef.current;
        const card = document.querySelector('[data-testid="plan-node-' + CSS.escape(id) + '"]');
        const rect = card?.getBoundingClientRect(),
          left = card?.closest('.react-flow')?.getBoundingClientRect().left;
        if (!rf || !rect || left === undefined || panel.dataset['full'] === 'true') return;
        const right = panel.getBoundingClientRect().left - 16;
        if (right - left < rect.width || rect.right <= right) return;
        const view = rf.getViewport(),
          prev = viewShift.current;
        const after = { ...view, x: view.x + right - rect.right };
        viewShift.current = {
          before: prev && JSON.stringify(prev.after) === JSON.stringify(view) ? prev.before : view,
          after,
        };
        temporaryViewport.current = after;
        void rf.setViewport(after);
      },
      restoreCards: () => {
        const saved = viewShift.current;
        viewShift.current = null;
        if (saved && JSON.stringify(saved.after) === JSON.stringify(rfRef.current?.getViewport())) {
          temporaryViewport.current = saved.before;
          void rfRef.current?.setViewport(saved.before);
        }
      },
      restoreView: (target) => {
        const view = rfRef.current?.getViewport();
        const group = groups.find((g) => groupKey(g) === collapsedByNode.get(target));
        const owners = [...relay.descendants]
          .filter(
            ([id, members]) =>
              sidecarRef.current.workOverrides[id]?.collapsed && members.some((n) => n.id === target),
          )
          .map(([id]) => id);
        return () => {
          if (group || owners.length)
            updateSidecar((prev) => {
              const workOverrides = { ...prev.workOverrides },
                groupOverrides = { ...prev.groupOverrides };
              if (group) groupOverrides[group.id] = { ...groupOverrides[group.id], collapsed: true };
              for (const id of owners) workOverrides[id] = { ...workOverrides[id], collapsed: true };
              return { ...prev, workOverrides, groupOverrides };
            });
          if (view) void rfRef.current?.setViewport(view, { duration: 250 });
        };
      },
      startRename: setEditingTitle,
      groupActions: (id) => {
        const change = (ids: readonly string[], owner: string | null) =>
          updateSidecar((prev) => {
            const workOverrides = { ...prev.workOverrides };
            for (const member of ids) workOverrides[member] = { ...workOverrides[member], groupOwner: owner };
            return { ...prev, workOverrides };
          }, true);
        const members = relay.descendants.get(id);
        const options: { id: string; label: string; onSelect: () => void; kind: 'item' }[] = [];
        if (members?.length) {
          options.push({
            kind: 'item',
            id: 'relay-dissolve',
            label: '解散分组',
            onSelect: () =>
              change(
                members.map((n) => n.id),
                null,
              ),
          });
          const moving = nodes.filter(
            (n) =>
              n.id !== id &&
              n.kind !== 'root' &&
              !n.relay &&
              !relay.descendants.has(n.id) &&
              !manualMembers.has(n.id) &&
              relay.owners.get(n.id) !== id &&
              (multiSelectedIds.includes(n.id) || (!multiSelectedIds.length && n.id === selectedNodeId)),
          );
          if (moving.length)
            options.push({
              kind: 'item',
              id: 'relay-attach',
              label: '将所选节点移入本组',
              onSelect: () =>
                change(
                  moving.map((n) => n.id),
                  id,
                ),
            });
        } else if (relay.owners.has(id)) {
          options.push({
            kind: 'item',
            id: 'relay-detach',
            label: '移出当前分组',
            onSelect: () => change([id], null),
          });
        }
        const target = nodes.find((n) => n.id === id);
        if (target && !target.relay && target.kind !== 'root' && !manualMembers.has(target.id) && !members) {
          for (const [key] of relay.descendants) {
            if (key === relay.owners.get(id)) continue;
            const owner = nodes.find((n) => n.id === key);
            if (!owner) continue;
            const round = relay.rounds.get(key);
            options.push({
              kind: 'item',
              id: 'relay-attach-' + key,
              label: '移入分组 · ' + (round ? '第 ' + round + ' 棒 · ' : '') + owner.title,
              onSelect: () => change([id], key),
            });
          }
        }
        return options;
      },
      saveTitle: titleEditor.save,
      placeNode: (id, position, revealPrompt) => {
        // The viewport or measured cards may have changed since quick-create opened.
        const obstacles = projectionRects();
        const created = obstacles.get(id);
        obstacles.delete(id);
        for (const n of nodes) {
          if (n.id === id || collapsedByNode.has(n.id)) continue;
          const pos =
            sidecarRef.current.workOverrides[n.id]?.position ??
            positionsRef.current[n.id] ??
            obstacles.get(n.id);
          if (!pos) continue;
          const rect = obstacles.get(n.id);
          obstacles.set(n.id, {
            x: pos.x,
            y: pos.y,
            width: rect?.width ?? 260,
            height: Math.max(rect?.height ?? 68, n.kind === 'work' ? 160 : 68),
          });
        }
        const placed = findNonOverlapPositionForNewItem({
          id,
          desired: {
            ...position,
            width: created?.width ?? 260,
            height: Math.max(created?.height ?? 68, revealPrompt ? 120 : 68),
          },
          existingObstacles: Array.from(obstacles.values()),
        });
        patchDisplay(id, { position: placed, ...(revealPrompt ? { bodyExpanded: true } : {}) });
      },
      layout: () => {
        positionsRef.current = {};

        void runElkLayoutRef.current(true, true);
      },
      fitView: () => {
        rfRef.current?.fitView(getPlanFitViewOptions(160));
      },
      addExtractedMaterials: (drafts, sourceId) => {
        if (!drafts.length) return [];
        const obstacles = projectionRects();
        const source = obstacles.get(sourceId);
        const start = source
          ? { x: source.x + source.width + 56, y: source.y }
          : (rfRef.current?.screenToFlowPosition({
              x: window.innerWidth * 0.42,
              y: window.innerHeight * 0.42,
            }) ?? { x: 120, y: 120 });
        // Place the grid as one obstacle so existing cards cannot scatter a delivery.
        const columns = Math.min(3, Math.ceil(Math.sqrt(drafts.length)));
        const rows = Math.ceil(drafts.length / columns);
        const gap = 24;
        const width = MATERIAL_DEFAULT_WIDTH;
        const thumbnails = drafts.some(
          ({ snapshot }) =>
            snapshot.kind === 'image' || (snapshot.kind === 'files' && snapshot.items.some(isPicture)),
        );
        const height = thumbnails ? 232 : MATERIAL_DEFAULT_HEIGHT;
        const origin = findNonOverlapPositionForNewItem({
          id: sourceId,
          desired: { ...start, width: columns * (width + gap) - gap, height: rows * (height + gap) - gap },
          existingObstacles: [...obstacles.values()],
        });
        let next = sidecarRef.current;
        const created: CanvasMaterialNode[] = [];
        const batchId = `mat-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        for (const [i, draft] of drafts.entries()) {
          next = addMaterialInSidecar(next, {
            id: `${batchId}-${i}`,
            draft,
            x: origin.x + (i % columns) * (width + gap),
            y: origin.y + Math.floor(i / columns) * (height + gap),
          });
          const item = next.materials.at(-1);
          if (!item || !hasBody(item)) return [];
          created.push(item);
        }
        updateSidecar(() => next, true);
        return created;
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
      historyAvailable: (redo) => (redo ? redoRef : sidecarUndoRef).current.length > 0,
      annotationColor: (id) => sidecarRef.current.annotations?.find((a) => a.id === id)?.color,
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
    titleEditor,
    projectionRects,
    manualPositions,
    patchDisplay,

    updateSidecar,
    handleUndoBlackboard,
    createGroup,
    relay,
    manualMembers,
    multiSelectedIds,
    selectedNodeId,
    handleDeleteSelectedSidecar,
    onClearMultiSelection,
    onSelectNode,
    onSendSelectionToAssistant,
    collapsedByNode,
    groups,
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
      void rfRef.current?.setViewport(viewport).finally(() => setViewInitialized(true));
    }
    if (topologyKey === lastTopoKeyRef.current) return undefined;
    const timer = window.setTimeout(() => {
      if (topologyKey === lastTopoKeyRef.current) return;
      const initial = !lastTopoKeyRef.current;
      lastTopoKeyRef.current = topologyKey;
      const state = sidecarRef.current;
      const reflow =
        editingFlow &&
        !initial &&
        !state.groups?.length &&
        !state.strokes.length &&
        !state.annotations?.length &&
        Object.values(state.workOverrides).every((o) => !o.position || o.position.automatic);
      void runElkLayoutRef.current(initial || editingFlow, reflow);
    }, 35);
    return () => window.clearTimeout(timer);
  }, [topologyKey, displayReady, flowReady, editingFlow]);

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
        const previous = measuredGroups.current.get(g.id);
        if (previous === signature) continue;
        measuredGroups.current.set(g.id, signature);
        setMeasuredBounds(visible);
        // Correct collisions once on group entry. Later resizes keep their top edges fixed.
        if (previous !== undefined) continue;
        const state = sidecarRef.current;
        const corrected = correctExpandedGroup(state, g, visible);
        if (corrected !== state) {
          updateSidecar(() => corrected);
          return;
        }
      }
      // Only check the first measurement of a failure. Opening its body or
      // resizing it afterwards must not restart collision avoidance.
      const next = new Map<string, number | 'failed'>();
      const moved: Record<string, { x: number; y: number }> = {};
      for (const { id, data, measured: size } of current) {
        if (data.kindTag !== 'planNode' || data.frame || data.node.relayOwner || !size?.height || !size.width)
          continue;
        const position = sidecarRef.current.workOverrides[id]?.position;
        if (!position?.automatic) continue;
        const before = measuredCards.current.get(id);
        // The status render can precede React Flow's resize notification.
        if (!hasFailure(data.node) || before === size.height) {
          next.set(id, size.height);
          continue;
        }
        next.set(id, 'failed');
        if (before === 'failed' || (before !== undefined && before > size.height)) continue;
        const box = visible.get(id);
        if (!box || position.x !== box.x || position.y !== box.y) continue;
        if (groups.some((g) => g.members.some((m) => m.nodeId === id))) continue;
        const obstacles = Array.from(visible.values()).filter((other) => other !== box);
        for (const g of groups)
          if (!sidecarRef.current.groupOverrides?.[g.id]?.collapsed)
            obstacles.push(groupBounds(g, visible, sidecarRef.current.groupOverrides?.[g.id]?.expandedSize));
        if (!obstacles.some((other) => rectsOverlap(box, other))) continue;
        const placed = resolveRectAgainstObstacles(box, obstacles, PLAN_SPACING.vertical);
        visible.set(id, placed);
        moved[id] = { x: placed.x, y: placed.y };
      }
      measuredCards.current = next;
      const queue = saveQueueRef.current;
      if (queue && Object.keys(moved).length) {
        positionsRef.current = { ...positionsRef.current, ...moved };
        publishSidecar(queue.rememberLayout(sidecarRef.current, moved, 'failure'));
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
    publishSidecar,
    projectionRects,
    visibleIds,
  ]);
  useEffect(() => {
    if (!focusTarget || focusTarget.seq <= lastFocusedSeqRef.current) return undefined;
    if (layouting || topologyKey !== lastTopoKeyRef.current) return undefined;
    if (!measurementKey) return;
    const group = groups.find((g) => groupKey(g) === collapsedByNode.get(focusTarget.rfNodeId));
    if (group) {
      updateSidecar((prev) => ({
        ...prev,
        groupOverrides: {
          ...prev.groupOverrides,
          [group.id]: { ...prev.groupOverrides?.[group.id], collapsed: false },
        },
      }));
      return;
    }
    if (relay.hidden.has(focusTarget.rfNodeId)) {
      const ancestors = [...relay.descendants].filter(([, members]) =>
        members.some((n) => n.id === focusTarget.rfNodeId),
      );
      if (ancestors.length)
        updateSidecar((prev) => {
          const workOverrides = { ...prev.workOverrides };
          for (const [owner] of ancestors)
            workOverrides[owner] = { ...workOverrides[owner], collapsed: false };
          return { ...prev, workOverrides };
        });
      return;
    }
    const targetNode = rfNodesRef.current.find(
      (n) => n.id === (collapsedByNode.get(focusTarget.rfNodeId) ?? focusTarget.rfNodeId),
    );
    if (!targetNode) return undefined;

    lastFocusedSeqRef.current = focusTarget.seq;
    pendingFocusRef.current = null;
    const raf = window.requestAnimationFrame(() => {
      try {
        const card = document.querySelector('.react-flow__node[data-id="' + CSS.escape(targetNode.id) + '"]');
        if (card) {
          card.classList.add('ref-located');
          window.setTimeout(() => card.classList.remove('ref-located'), 1900);
        }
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
  }, [focusTarget, measurementKey, layouting, topologyKey, collapsedByNode, groups, relay, updateSidecar]);

  const handleNodesChange: OnNodesChange<Node<AnyPlanCanvasNodeData>> = useCallback(
    (changes) => {
      for (const ch of changes) {
        if (ch.type === 'position' && ch.position) {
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
      setExpandedLayerId(null);
      if (!isMultiSelectActive) {
        rfMultiDragRef.current = null;
        return;
      }
      const targets =
        draggedNodes && draggedNodes.length > 0 ? draggedNodes : draggedNode ? [draggedNode] : [];
      const anchor = targets[0];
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
        const initial = groupBounds(
          group,
          rects(),
          sidecarRef.current.groupOverrides?.[group.id]?.expandedSize,
        );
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
      const topLevelTargets = targets;

      if (draggedNode?.data.kindTag === 'group') {
        const { group, collapsed } = draggedNode.data;
        const from = collapsed
          ? group.anchor
          : groupBounds(group, rects(), sidecarRef.current.groupOverrides?.[group.id]?.expandedSize);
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
              frames: new Set(
                topLevelTargets
                  .filter((t) => t.data.kindTag === 'planNode' && t.data.node.relay)
                  .map((t) => t.id),
              ),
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
      if (conn.sourceHandle === 'ref-out' || conn.targetHandle === 'ref-in') {
        if (conn.sourceHandle === 'ref-out' && conn.targetHandle === 'ref-in')
          references?.change(conn.source, conn.target as PlanNodeId, true);
        return;
      }
      const from = workflowAddress(conn.source),
        to = workflowAddress(conn.target);
      if (from?.owner !== to?.owner) {
        void onConnectWire(
          from?.owner ?? (conn.source as PlanNodeId),
          to?.owner ?? (conn.target as PlanNodeId),
        );
        return;
      }
      void onConnectWire(
        conn.source as PlanNodeId,
        conn.target as PlanNodeId,
        conn.sourceHandle === 'reject',
        conn.sourceHandle === 'true' || conn.sourceHandle === 'false' ? conn.sourceHandle : undefined,
      );
    },
    [onConnectWire, references],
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
      const summary = selectedNodes
        .filter((n) => !n.parentId)
        .map((sn) => ({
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

  const currentRef =
    selectedRef &&
    renderEdges.some((e) => e.kind === 'source_ref' && e.from === selectedRef.from && e.to === selectedRef.to)
      ? selectedRef
      : null;
  const removeSelectedRef = useCallback(() => {
    if (!currentRef) return;
    references?.change(currentRef.from, currentRef.to, false);
    selectRef(null);
  }, [references, currentRef]);
  useEffect(() => {
    if (!currentRef) {
      selectRef(null);
      return;
    }
    const key = (e: KeyboardEvent) => {
      if (!editingFlow && document.querySelector('.subplan-workspace')) return;
      if (
        document.querySelector('.ref-mask,dialog[open],[role="menu"],.modal-backdrop') ||
        (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable=true]'))
      )
        return;
      if (e.key === 'Escape') selectRef(null);
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!references?.readonly) removeSelectedRef();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [currentRef, editingFlow, references, removeSelectedRef]);
  useEffect(() => {
    if (!wireError) return;
    const timer = window.setTimeout(() => setWireError(''), 3500);
    return () => window.clearTimeout(timer);
  }, [wireError]);
  // Tab hotkey on selected canvas node -> open quick-create menu directly to its right
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (
        !editingFlow &&
        document.querySelector('dialog.material-dialog[open], .modal-backdrop, .subplan-workspace')
      )
        return;
      if (document.querySelector('.cm-menu')) return;
      if ((ev.key !== 'Tab' && ev.key !== 'F2') || ev.shiftKey || ev.ctrlKey || ev.metaKey || ev.altKey)
        return;
      const target = ev.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          target.closest(
            '.hud-island, [contenteditable="true"], .canvas-quick-create-popover, .reference-pin, .ref-mask',
          ))
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"][aria-modal="true"],dialog[open]')) return;
      if (ev.key === 'F2') {
        const ids = new Set([...multiSelectedIds, ...selectedSidecarIds]);
        if (!ids.size && selectedNodeId) ids.add(selectedNodeId);
        if (ids.size !== 1) return;
        const [id] = ids;
        if (!id || (!visibleNodes.some((n) => n.id === id) && !materialIdSet.has(id))) return;
        ev.preventDefault();
        ev.stopPropagation();
        setEditingTitle(id);
        return;
      }
      if (!onRequestTabCreate || !selectedNodeId) return;
      const nodeExists = visibleNodes.some((n) => n.id === selectedNodeId);
      if (!nodeExists) return;
      ev.preventDefault();
      ev.stopPropagation();
      const anchor = canvasActionsRef?.current?.screenPosForNodeRight?.(selectedNodeId) ?? {
        x: window.innerWidth * 0.45,
        y: window.innerHeight * 0.38,
      };
      onRequestTabCreate(workflowAddress(selectedNodeId)?.owner ?? (selectedNodeId as PlanNodeId), anchor);
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [
    editingFlow,
    onRequestTabCreate,
    selectedNodeId,
    visibleNodes,
    canvasActionsRef,
    selectedSidecarIds,
    multiSelectedIds,
    materialIdSet,
  ]);

  const waitingNodes = visibleNodes.filter(nodeLockWait);
  return (
    <div
      ref={stageRef}
      data-drawing-reference={drawingReference}
      className="plan-rf-root"
      data-hud={!!archive}
      data-testid="canvas-stage"
    >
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
      <div
        className="plan-rf-floating-controls"
        style={
          archive && currentRef
            ? {
                left: `clamp(min(145px,50%),${currentRef.x}px,max(50%,100% - 145px))`,
                top: `clamp(68px,${currentRef.y + 12}px,100% - 160px)`,
              }
            : undefined
        }
      >
        {!archive && (showReferences || focusContext.counts.size > 0) && (
          <button
            type="button"
            className="reference-toggle"
            aria-pressed={showReferences}
            onClick={() => setShowReferences((value) => !value)}
          >
            {showReferences ? '隐藏全部引用' : '显示全部引用'}
          </button>
        )}
        {!archive && pinned && (
          <button type="button" onClick={() => setPinned(null)}>
            解除引用锁定
          </button>
        )}
        {wireError && (
          <span role="status" className="pill">
            {wireError}
          </span>
        )}
        {currentRef && (
          <>
            <button type="button" onClick={() => references?.open(currentRef.to, false)}>
              查看输入引用
            </button>
            {!references?.readonly && (
              <button type="button" className="danger" onClick={removeSelectedRef}>
                移除引用
              </button>
            )}
          </>
        )}
        {!archive && (
          <>
            {flowEditor?.add}
            {flowEditor?.selectedEdge && (
              <button
                type="button"
                className="danger"
                onClick={() => {
                  if (flowEditor.selectedEdge) flowEditor.deleteEdge(flowEditor.selectedEdge);
                }}
              >
                删除连线
              </button>
            )}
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
          </>
        )}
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
              const fgNodes = rfNodesRef.current.map((n) => ({
                id: n.id,
                kindTag: n.data.kindTag,
                ...(n.data.kindTag === 'planNode' ? { nodeKind: n.data.node.kind } : {}),
                rect: {
                  x: n.position.x,
                  y: n.position.y,
                  width: n.measured?.width ?? (n.data.kindTag === 'bbMaterial' ? 280 : defaultCardSize.width),
                  height:
                    n.measured?.height ?? (n.data.kindTag === 'bbMaterial' ? 160 : defaultCardSize.height),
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
        className={editingFlow ? 'plan-rf-stage lf-rf-stage' : 'plan-rf-stage'}
        style={{
          visibility:
            viewInitialized || (displayReady && flowReady && rfNodes.length === 0) ? 'visible' : 'hidden',
        }}
        data-cm-type={editingFlow ? 'flow-pane' : 'plan-pane'}
        data-cm-editable={editingFlow ? 'true' : undefined}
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
        <ReferenceFocus.Provider value={focusContext}>
          <ReferenceContext.Provider value={references}>
            <ReactFlow<Node<AnyPlanCanvasNodeData>, Edge<PlanRfEdgeData>>
              autoPanOnNodeFocus={false}
              nodeOrigin={PLAN_NODE_ORIGIN}
              elevateEdgesOnSelect={false}
              nodes={displayedGraph.nodes}
              edges={displayedGraph.edges}
              nodeTypes={PLAN_NODE_TYPES}
              edgeTypes={PLAN_EDGE_TYPES}
              onInit={(inst) => {
                rfRef.current = inst;
                setFlowReady(true);
              }}
              onNodesChange={handleNodesChange}
              onConnect={handleConnect}
              isValidConnection={(conn) =>
                conn.source !== conn.target &&
                (conn.sourceHandle === 'ref-out') === (conn.targetHandle === 'ref-in')
              }
              onConnectStart={(_, params) => setDrawingReference(params.handleId === 'ref-out')}
              onConnectEnd={(event, state) => {
                setDrawingReference(false);
                if (state.fromNode && state.fromHandle?.id === 'ref-out' && event.target instanceof Element) {
                  const panel = event.target.closest('.drawer-assistant-panel');
                  if (panel) {
                    panel.dispatchEvent(new CustomEvent('canvas-reference', { detail: state.fromNode.id }));
                    return;
                  }
                }
                if (state.fromNode && state.toNode && !state.isValid) {
                  setWireError('无法连接，请用两侧引脚连接流程，底部引脚连接可编辑的输入引用');
                  return;
                }
                if (
                  !references ||
                  !state.fromNode ||
                  state.toNode ||
                  state.fromHandle?.id === 'reject' ||
                  state.fromHandle?.type !== 'source' ||
                  !(event.target as Element)?.classList?.contains('react-flow__pane')
                )
                  return;
                const pointer = 'changedTouches' in event ? event.changedTouches[0] : event;
                if (pointer)
                  references.create(state.fromNode.id, state.fromHandle.id === 'ref-out', {
                    x: pointer.clientX,
                    y: pointer.clientY,
                  });
              }}
              onEdgeClick={(event, edge) => {
                const ref = edge.data?.renderEdge;
                if (ref?.kind === 'source_ref' && !ref.targetIsMaterial && !edge.data?.count) {
                  onSelectNode(null);
                  const rect = stageRef.current?.getBoundingClientRect();
                  selectRef({
                    from: ref.from,
                    to: ref.to,
                    x: event.clientX - (rect?.left ?? 0),
                    y: event.clientY - (rect?.top ?? 0),
                  });
                  return;
                }
                selectRef(null);
                if (ref?.kind !== 'source_ref') flowEditor?.selectEdge(edge.id);
              }}
              onEdgeDoubleClick={(_, edge) => {
                const ref = edge.data?.renderEdge;
                if (ref?.kind === 'source_ref' && !ref.targetIsMaterial && !edge.data?.count)
                  references?.open(ref.to, false);
              }}
              onNodeMouseEnter={(_ev, node) => {
                setHoveredNodeId(node.id);
              }}
              onNodeMouseLeave={() => setHoveredNodeId(null)}
              onSelectionChange={handleSelectionChange}
              onNodeClick={(ev, node) => {
                selectRef(null);
                if ((ev.target as HTMLElement)?.closest('button, input, select, textarea, label')) return;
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
                if (node.data.live?.owner) {
                  if (node.data.live.workId && ['start', 'end', 'fork', 'join'].includes(node.data.live.kind))
                    return;
                  onExpandWork(
                    node.data.live.owner,
                    node.data.live.id as import('@nan-studio/protocol').NodeId,
                  );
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
                setPinned(null);
                selectRef(null);
                setExpandedLayerId(null);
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
                const temporary = temporaryViewport.current;
                temporaryViewport.current = null;
                if (
                  temporary &&
                  temporary.x === viewport.x &&
                  temporary.y === viewport.y &&
                  temporary.zoom === viewport.zoom
                )
                  return;
                if (!viewInitialized) return;
                viewportSet.current = true;
                const last = sidecarRef.current.viewport;
                if (last && last.x === viewport.x && last.y === viewport.y && last.zoom === viewport.zoom)
                  return;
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
              <PlanZoomBar
                empty={displayedGraph.nodes.length === 0}
                archive={archive}
                layout={() => {
                  positionsRef.current = {};
                  void runElkLayout(true, true);
                }}
                layouting={layouting}
                showReferences={showReferences}
                pinned={!!pinned}
                toggleReferences={() => setShowReferences((v) => !v)}
                unlock={() => setPinned(null)}
                simplify={simplifyOnZoomOut}
              />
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
                planNodes={visibleNodes}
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
          </ReferenceContext.Provider>
        </ReferenceFocus.Provider>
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
              {removalImpact(selectedSidecarIds) && <p>{removalImpact(selectedSidecarIds)}</p>}
              <p>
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
                          handleDeleteSelectedSidecar(selectedSidecarIds, true);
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
