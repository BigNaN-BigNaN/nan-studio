import type {
  AnyCommand,
  Attachment,
  CanvasMaterialNode,
  CanvasRect,
  ConfigSnapshotPublic,
  DecisionChainItem,
  ExtractedMaterialDraft,
  ExtractMaterialRequest,
  FlowDocument,
  LeaseSummary,
  MaterialBatchId,
  MaterialDraftId,
  NodeId,
  PlanNode,
  PlanNodeExecutionMode,
  PlanNodeId,
  PlanNodeSourceRefs,
  PlanRecovery,
  RelaySettings,
  RunId,
  WorkId,
  WorkState,
  WorkspaceBranchInfo,
} from '@nan-studio/protocol';
import {
  asAgentId,
  asPlanNodeId,
  asWorkId,
  CONFIG_IF_MATCH_ABSENT,
  canBeSelectedJoinDependency,
  canEditPlanIncomingEdges,
  getEffectiveWorkspaceResourceLocks,
  getWorkspaceDisplayName,
  isWorkspaceResourceLocksEnabled,
  legacySources,
  makeAssistantNodeRunId,
  makeStreamId,
  previewPlanRedraft,
  type RedraftPreview,
  selectReference,
  workflowAddress,
} from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BranchDiffModal, type BranchDiffModalItem } from '../../components/branch/BranchDiffView.js';
import { BranchStatusBar } from '../../components/branch/BranchStatusBar.js';
import { ANNOTATION_PALETTE } from '../../components/canvas/annotations/canvasAnnotationModel.js';
import { AssistantChatPanel } from '../../components/canvas/assistant/AssistantChatPanel.js';
import { HudIcon, HudMenu } from '../../components/canvas/CanvasHud.js';
import { CanvasPanel } from '../../components/canvas/CanvasPanel.js';
import type { CanvasNode } from '../../components/canvas/display/canvasDisplayTypes.js';
import {
  type AnnotationPatch,
  getMaterialKindLabel,
  type DisplaySnapshot as PlanCanvasSidecarSnapshot,
  type DisplaySidecar as PlanCanvasSidecarState,
} from '../../components/canvas/display/canvasSidecarStore.js';
import {
  CanvasQuickCreatePopover,
  type QuickCreateMode,
  type QuickCreateSubmitPayload,
} from '../../components/canvas/editing/CanvasQuickCreatePopover.js';
import { CreatePlanModal } from '../../components/canvas/editing/CreatePlanModal.js';
import {
  buildDerivedNodeContextPrompt,
  buildQuickCreateMenuEntries,
  buildSelectableBranchOptions,
  type ConversationSource,
  canvasBranchLeases,
  canvasForkSources,
  resolveQuickCreateBranchDefaults,
} from '../../components/canvas/editing/canvasQuickCreateModel.js';
import {
  addReference,
  NodeReferences,
  ReferenceDiff,
  RefPicker,
  slotsOf,
} from '../../components/canvas/editing/NodeReferences.js';
import { planEdgeMenu } from '../../components/canvas/editing/planEdgeMenu.js';
import { saveSubPlan } from '../../components/canvas/editing/subPlanTemplate.js';
import {
  buildJoinCardPresentation,
  estimatePlanNodeDefaultSize,
  partitionPlanNodesForDelete,
} from '../../components/canvas/layout/canvasViewModel.js';
import { useCanvasView } from '../../components/canvas/layout/useCanvasView.js';
import {
  type MaterialAction,
  MaterialDialog,
  materialMenu,
} from '../../components/canvas/materials/MaterialDialog.js';
import type { MaterialBodyEdit } from '../../components/canvas/materials/materialContent.js';
import { BranchDetails } from '../../components/canvas/nodes/BranchDetails.js';
import { NodeConversationModal } from '../../components/canvas/nodes/NodeConversationModal.js';
import { PlannerDetails } from '../../components/canvas/nodes/PlannerDetails.js';
import {
  RelayDeleteDialog,
  type RelayDeletion,
  relayDeletion,
} from '../../components/canvas/nodes/RelayDeleteDialog.js';
import { RelayFields } from '../../components/canvas/nodes/RelayFields.js';
import { PlanTopologyCanvas } from '../../components/canvas/PlanTopologyCanvas.js';
import {
  CompletedDeleteDialog,
  completedDeleteItem,
  type DeleteTarget,
  plannerDeleteTarget,
} from '../../components/canvas/recovery/CompletedDelete.js';
import {
  FailureActions,
  hasFailure,
  isLanding,
  landingLabel,
  previewRepairEdges,
  RecoveryContext,
  type RecoveryControl,
  RecoveryStatus,
  RedraftDialog,
  recoveryFor,
} from '../../components/canvas/recovery/NodeRecovery.js';
import {
  DeliveryDialog,
  deliveryGroups,
  type FilesRequest,
} from '../../components/canvas/review/DeliveryDialog.js';
import { EngineeringStatusModal } from '../../components/canvas/review/EngineeringStatusModal.js';
import { WorkSettingsAndPromptPanel } from '../../components/canvas/settings/WorkSettingsAndPromptPanel.js';
import { keyAttachments } from '../../components/common/attachmentKeys.js';
import { BlobImage } from '../../components/common/BlobImage.js';
import { readComposerDraft, removeSentDraft } from '../../components/common/composerDrafts.js';
import {
  instructionSummary,
  invalidInstruction,
  relayInstruction,
} from '../../components/common/InstructionEditor.js';
import { PromptComposer } from '../../components/common/PromptComposer.js';
import { UsageMetricPill } from '../../components/common/UsageMetricPill.js';
import {
  connectWorkflow,
  createBlankSubPlan,
  parseFlowDocumentSafe,
} from '../../components/flows/flowGraphLayout.js';
import { SubPlanConfirmation, TemplateDraftInput } from '../../components/flows/SubPlanConfirmation.js';
import { SubPlanWorkspace } from '../../components/flows/SubPlanWorkspace.js';
import { addInput, inputRows, removeInput } from '../../components/flows/templateReferences.js';
import { PlanNodeLocks } from '../../components/locks/PlanNodeLocks.js';
import { workspaceLockBuckets } from '../../components/locks/ResourceLockStatus.js';
import { canFinish, FinishDialog, PlanFinish } from '../../components/tasks/PlanFinish.js';
import { InlineTitleEditor, TagPickerPopover } from '../../components/tasks/WorkMetaControls.js';
import { repeatWish } from '../../components/wish/repeatWish.js';
import { WishPanel } from '../../components/wish/WishPanel.js';
import { nodeMenu, sortedTemplates } from '../../interaction/canvasMenu.js';
import type { ContextMenuItem } from '../../interaction/contextMenuModel.js';
import { useInteraction, useRegisterContextMenuProvider } from '../../interaction/InteractionContext.js';
import { openTransfer } from '../../PlanTransfer.js';
import {
  createPlanFromTemplateInWeb,
  seedSelfHostInWeb,
  WEB_DOGFOOD_TEMPLATES,
  type WebDogfoodTemplateId,
} from '../../studio/dogfoodTemplates.js';
import { useStudio } from '../../studio/StudioContext.js';
import {
  buildPlanRunIdSet,
  buildPlanWorkLinkMap,
  buildUnifiedTaskItems,
  collectUnifiedTags,
} from '../../studio/taskSidebarModel.js';
import { resolveFocusNode } from '../overview/overviewModel.js';
import { collectPendingGates, type PendingGateEntry } from '../overview/pendingGates.js';

type PlanModalKind =
  | 'wish'
  | 'overview'
  | 'settings'
  | 'draft'
  | 'wait'
  | 'join'
  | 'land'
  | 'branch_fork'
  | 'lock_node'
  | 'leases'
  | null;

interface QuickCreateState {
  readonly refs?: PlanNodeSourceRefs;
  readonly pick?: boolean;
  readonly chooseOutput?: string | undefined;
  readonly open: boolean;
  readonly mode: QuickCreateMode;
  readonly anchorClient: { readonly x: number; readonly y: number };
  readonly sourceNodeId?: PlanNodeId;
  readonly conversationSource?: ConversationSource;
  readonly staleReference?: boolean;
  readonly flowPos?: { readonly x: number; readonly y: number };
  readonly centered?: boolean;
  readonly selectedNodes?: readonly CanvasNode[];
  readonly selectedMaterials?: readonly CanvasMaterialNode[];
  readonly contextSummaryLabel?: string;
  readonly contextPreviewText?: string;
  readonly initialItemType?:
    | 'wish'
    | 'assistant'
    | 'branch_fork'
    | 'branch_merge'
    | 'lock_acquire'
    | 'lock_release';
}

interface CanvasOpError {
  readonly message: string;
  readonly code?: string;
  readonly nodeId?: PlanNodeId;
}

interface ManualPos {
  readonly x: number;
  readonly y: number;
}

function confirmDraftRemoval(node: CanvasNode, nodes: readonly CanvasNode[]) {
  const relay = nodes.some((n) => n.relay?.source === node.id && n.status === 'pending');
  return window.confirm(
    `删除「${node.title}」及其下游草稿？${relay ? '该节点的待触发接力也会移除。' : ''}此操作无法撤销。`,
  );
}

function JoinDependencyDetailsView(props: {
  readonly nodes: readonly PlanNode[];
  readonly joinNode: Extract<PlanNode, { readonly kind: 'join' }>;
  readonly branchByWorkId: Readonly<Record<string, LeaseSummary>>;
  readonly onLocateNode: (nodeId: PlanNodeId) => void;
}) {
  const joinPres = buildJoinCardPresentation(props.nodes, props.joinNode, props.branchByWorkId);
  return (
    <div className="col" style={{ gap: 6 }} data-testid="drawer-join-details">
      <div className="row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <strong>汇合详情 · {joinPres.progressText}</strong>
        {joinPres.badgeLabel && (
          <span
            className={`pill mono ${
              joinPres.badgeTone === 'red'
                ? 'red'
                : joinPres.badgeTone === 'wait'
                  ? 'wait'
                  : joinPres.badgeTone === 'green'
                    ? 'green'
                    : ''
            }`}
          >
            {joinPres.badgeLabel}
          </span>
        )}
      </div>
      {joinPres.blockSummary && (
        <div className="muted" style={{ fontSize: 12 }}>
          阻塞原因：{joinPres.blockSummary.replace(/^阻塞：/, '')}
        </div>
      )}
      <span className="muted" style={{ fontSize: 12 }}>
        上游依赖（{joinPres.details.length}）
      </span>
      {joinPres.details.length === 0 ? (
        <div className="muted" style={{ fontSize: 12 }}>
          请先关联至少一个有效上游节点
        </div>
      ) : (
        <div className="col" style={{ gap: 6 }}>
          {joinPres.details.map((dep) => (
            <div
              key={dep.id}
              className="row"
              data-testid={`join-dep-row-${dep.id}`}
              style={{
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 8,
                padding: '6px 8px',
                borderRadius: 6,
                border: '1px solid var(--border)',
              }}
            >
              <div className="col" style={{ gap: 2, minWidth: 0, flex: 1 }}>
                <span
                  title={dep.title}
                  style={{
                    fontSize: 12,
                    display: '-webkit-box',
                    WebkitLineClamp: 2,
                    WebkitBoxOrient: 'vertical',
                    overflow: 'hidden',
                  }}
                >
                  {dep.title}
                </span>
                {dep.invalidReason && (
                  <span className="muted" style={{ fontSize: 11 }}>
                    {dep.invalidReason}
                  </span>
                )}
              </div>
              <div className="row" style={{ gap: 6, alignItems: 'center', flexShrink: 0 }}>
                <span
                  className={`pill mono ${
                    dep.invalidReason || dep.blockReason === 'conflict' || dep.blockReason === 'failed'
                      ? 'red'
                      : dep.blockReason === 'waiting' || dep.blockReason === 'merging'
                        ? 'wait'
                        : dep.ready
                          ? 'green'
                          : ''
                  }`}
                >
                  {dep.statusLabel}
                </span>
                {dep.kind !== 'missing' && (
                  <button
                    type="button"
                    data-testid={`join-locate-dep-${dep.id}`}
                    style={{ minHeight: 36 }}
                    onClick={() => props.onLocateNode(dep.id)}
                  >
                    定位节点
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function relayNumber(node: PlanNode, nodes: readonly PlanNode[]) {
  let current = node;
  const seen = new Set<string>();
  while (current.relay && !seen.has(current.id)) {
    seen.add(current.id);
    const previous = nodes.find((n) => n.id === current.relay?.source);
    if (!previous) break;
    current = previous;
  }
  return seen.size;
}
function quickDraftKey(planId: string, q: { readonly mode: string; readonly sourceNodeId?: string }) {
  return `quick:${planId}:${q.mode}:${q.sourceNodeId ?? ''}`;
}

export function RuntimeCanvasShell() {
  const {
    client,
    reloadConfig,
    plans,
    works,
    runs,
    leases,
    inbox,
    locks,
    config,
    activePlanId,
    activeWorkId,
    activeLeaseId,
    activeWork,
    homeFocus,
    consumeHomeFocus,
    pendingLockFocus,
    consumeLockFocus,
    pendingAssistantPlanId,
    consumePendingAssistantPlanId,
    openPlan,
    openWorkspaceSettings,
    selectWork,
    selectLease,
    dispatchResult,
    refresh,
    activeWorkspaceId,
    snapshotError,
  } = useStudio();
  const [materialAction, setMaterialAction] = useState<MaterialAction | null>(null);

  const [engineeringStatusOpen, setEngineeringStatusOpen] = useState(false);

  const [refView, setRefView] = useState<{
    id: PlanNodeId;
    reverse: boolean;
    initial?: string;
    locating?: boolean;
  } | null>(null);
  const [returnRef, setReturnRef] = useState<{ id: PlanNodeId; restore?: () => void; round?: number } | null>(
    null,
  );
  useEffect(() => {
    if (activePlanId) {
      setRefView(null);
      setReturnRef(null);
    }
  }, [activePlanId]);
  const [selectedPlanNodeId, setSelectedPlanNodeId] = useState<string | null>(null);
  const [inputCollapsed, setInputCollapsed] = useState(false);
  const [templateFocus, setTemplateFocus] = useState<string | null>(null);
  const [runFlowModal, setRunFlowModal] = useState<{
    readonly open: boolean;
    readonly flowId: string | null;
    readonly insert?: import('../../components/flows/SubPlanConfirmation.js').SubPlanConfirmationProps['insert'];
    readonly doc: FlowDocument | null;
  }>({ open: false, flowId: null, doc: null });

  const [assistant, setAssistant] = useState<{ nodeId?: PlanNodeId } | null>(null);
  const plannerDrawerNodeId = assistant?.nodeId ?? null;
  const planChatOpen = !!assistant && !plannerDrawerNodeId;
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [quickCreate, setQuickCreate] = useState<QuickCreateState>({
    open: false,
    mode: 'tab',
    anchorClient: { x: 0, y: 0 },
  });
  const quickCreateRef = useRef(quickCreate);
  quickCreateRef.current = quickCreate;
  const [quickCreateWorkspaceBranches, setQuickCreateWorkspaceBranches] = useState<
    readonly WorkspaceBranchInfo[]
  >([]);
  const [quickCreateBranchesLoading, setQuickCreateBranchesLoading] = useState(false);

  const [deletion, setDeletion] = useState<DeleteTarget | null>(null);
  const [relayDelete, setRelayDelete] = useState<RelayDeletion | null>(null);
  const [planModal, setPlanModal] = useState<PlanModalKind>(null);
  const [locateTurn, setLocateTurn] = useState<string>();
  const [convModalState, setConvModalState] = useState<{
    readonly open: boolean;
    readonly planNodeId: PlanNodeId | null;
    readonly workId?: WorkId;
    readonly workNodeId?: string | null;
    readonly directRunId?: RunId | null;
    readonly conflict?: boolean;
    readonly initialTab?: 'conversation' | 'diff';
  }>({ open: false, planNodeId: null });

  useEffect(() => {
    if (!locateTurn || !convModalState.open) return;
    const find = () => {
      const el = document.querySelector('[data-cm-turn-id="' + CSS.escape(locateTurn) + '"]');
      if (!el) return false;
      el.scrollIntoView({ block: 'center' });
      el.animate([{ background: 'var(--accent-dim)' }, { background: 'transparent' }], { duration: 1900 });
      setLocateTurn(undefined);
      return true;
    };
    if (find()) return;
    const observer = new MutationObserver(() => {
      if (find()) observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const timeout = setTimeout(() => {
      observer.disconnect();
      setLocateTurn(undefined);
      setCanvasOpError({ message: '无法定位原轮次，可返回查看当次快照' });
    }, 5000);
    return () => {
      observer.disconnect();
      clearTimeout(timeout);
    };
  }, [convModalState.open, locateTurn]);
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});
  const [draftImageEdits, setDraftImageEdits] = useState<Record<string, readonly Attachment[]>>({});
  const [draftGoalEdits, setDraftGoalEdits] = useState<Record<string, string>>({});
  const [draftAgentEdits, setDraftAgentEdits] = useState<Record<string, string>>({});
  const [relayEdit, setRelayEdit] = useState<{
    source: CanvasNode;
    choices?: readonly CanvasNode[];
    settings: NonNullable<CanvasNode['relay']>['settings'];
    existing: PlanNodeId | undefined;
  } | null>(null);
  const [filesRequest, setFilesRequest] = useState<FilesRequest | null>(null);
  const [flowEditor, setFlowEditor] = useState<{
    doc: FlowDocument;
    nodeId?: string;
    step?: string;
    create?: boolean;
    seq?: number;
  } | null>(null);
  const [draftFlowEdits, setDraftFlowEdits] = useState<Record<string, string>>({});
  const [draftExecModeEdits, setDraftExecModeEdits] = useState<Record<string, PlanNodeExecutionMode>>({});
  const [draftGateEdits, setDraftGateEdits] = useState<Record<string, boolean>>({});
  const [draftLandTargetEdits, setDraftLandTargetEdits] = useState<Record<string, string>>({});
  const [draftLandStyleEdits, setDraftLandStyleEdits] = useState<
    Record<string, 'merge' | 'squash' | 'ff_only'>
  >({});
  const [draftLandReleaseEdits, setDraftLandReleaseEdits] = useState<Record<string, boolean>>({});
  const [joinTitleEdit, setJoinTitleEdit] = useState('');
  const [joinDepsEdit, setJoinDepsEdit] = useState<readonly PlanNodeId[]>([]);
  const [waitSubmissions, setWaitSubmissions] = useState<
    Record<string, { pending: boolean; error?: string }>
  >({});
  const [waitNotes, setWaitNotes] = useState<Record<string, string>>({});
  const [waitAttachments, setWaitAttachments] = useState<Record<string, readonly Attachment[]>>({});
  const [canvasOpError, setCanvasOpError] = useState<CanvasOpError | null>(null);
  const [busySeed, setBusySeed] = useState(false);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [multiSelectedIds, setMultiSelectedIds] = useState<readonly PlanNodeId[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const planMeta = plans.find((p) => p.id === activePlanId);
  const canvas = useCanvasView(
    client,
    activePlanId,
    showArchived,
    planMeta,
    Boolean(
      (planMeta?.draftCount && planMeta.attentionNodes?.some((n) => n.kind === 'failed')) ||
        planModal ||
        refView ||
        relayDelete ||
        assistant !== null ||
        templateFocus ||
        convModalState.open ||
        quickCreate.open ||
        engineeringStatusOpen,
    ),
    locks,
  );
  const activePlan = canvas.plan;
  const [editingTitle, setEditingTitle] = useState(false);
  const [tagsOpen, setTagsOpen] = useState(false);
  const [finishing, setFinishing] = useState<typeof planMeta>();
  const closeFinish = useCallback(() => setFinishing(undefined), []);
  const [hudWidth, setHudWidth] = useState(1000);
  const hudRef = useRef<HTMLElement>(null);
  useEffect(() => {
    setEditingTitle(false);
    setTagsOpen(false);
    setFinishing(undefined);
    if (!activePlan?.id) return;
    const el = hudRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry)
        setHudWidth(
          [1120, 960, 800, 760, 640, 480, 400, 320].find((limit) => entry.contentRect.width >= limit) ?? 0,
        );
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [activePlan?.id]);

  const newestTemplate = canvas.session?.summary.cards
    .filter((n) => n.draft && n.templateGraph?.id && !n.relayOwner)
    .at(-1)?.id;
  useEffect(() => {
    setTemplateFocus(newestTemplate ?? null);
    setInputCollapsed(false);
  }, [newestTemplate]);
  const templateDraft = canvas.full?.nodes.find(
    (n) => n.id === templateFocus && n.draft && n.kind === 'work',
  );

  // A replacement can remove the inspected draft while its planner stays open.
  useEffect(() => {
    if (
      !activePlan ||
      (!selectedPlanNodeId &&
        !multiSelectedIds.length &&
        !quickCreate.open &&
        !convModalState.open &&
        !plannerDrawerNodeId)
    )
      return;
    const present = new Set<string>(activePlan.nodes.map((node) => node.id));
    for (const owner of canvas.session?.summary.nodeIndex ?? [])
      for (const step of owner.templateGraph?.nodes ?? []) present.add(step.id);
    if (selectedPlanNodeId && !present.has(selectedPlanNodeId)) {
      setSelectedPlanNodeId(null);
      setPlanModal(null);
    }
    if (multiSelectedIds.some((id) => !present.has(id))) {
      setMultiSelectedIds(multiSelectedIds.filter((id) => present.has(id)));
    }
    if (convModalState.open && convModalState.planNodeId && !present.has(convModalState.planNodeId)) {
      setConvModalState({ open: false, planNodeId: null });
    }
    if (plannerDrawerNodeId && !present.has(plannerDrawerNodeId)) setAssistant(null);
    if (quickCreate.open && quickCreate.sourceNodeId && !present.has(quickCreate.sourceNodeId)) {
      setQuickCreate((prev) => ({ ...prev, open: false }));
    }
  }, [
    activePlan,
    canvas.session?.summary.nodeIndex,
    selectedPlanNodeId,
    multiSelectedIds,
    convModalState,
    plannerDrawerNodeId,
    quickCreate.open,
    quickCreate.sourceNodeId,
  ]);

  useEffect(() => {
    if (!activePlan || materialAction) return;
    function paste(e: ClipboardEvent) {
      if (
        (e.target as Element)?.closest?.('textarea,input,[contenteditable],dialog,.modal-backdrop') ||
        document.querySelector('.modal-backdrop,dialog[open]')
      )
        return;
      const files = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'));
      if (files.length) {
        e.preventDefault();
        setMaterialAction({ mode: 'image', files });
      }
    }
    document.addEventListener('paste', paste);
    return () => document.removeEventListener('paste', paste);
  }, [activePlan, materialAction]);

  const [workStatesById, setWorkStatesById] = useState<Record<string, WorkState>>({});
  const [workLoadErrorsById, setWorkLoadErrorsById] = useState<Record<string, string | undefined>>({});
  const [focusTarget, setFocusTarget] = useState<{
    readonly rfNodeId: string;
    readonly seq: number;
  } | null>(null);
  useEffect(() => {
    const locate = (e: Event) => {
      const { id, node } = (e as CustomEvent<{ id: string; node: string }>).detail;
      if (id === activePlanId && activePlan?.nodes.some((n) => n.id === node)) {
        setSelectedPlanNodeId(node);
        setFocusTarget({ rfNodeId: node, seq: Date.now() });
      }
    };
    window.addEventListener('transfer-focus', locate);
    return () => window.removeEventListener('transfer-focus', locate);
  }, [activePlanId, activePlan]);
  const { canvasSearchRef, showToast } = useInteraction();
  useEffect(() => {
    if (!activePlan) return;
    canvasSearchRef.current = () =>
      [
        ...activePlan.nodes
          .filter(
            (n) =>
              n.kind !== 'root' && (showArchived || (n.status !== 'archived' && n.status !== 'superseded')),
          )
          .map((n) => ({ id: n.id, title: n.title, material: false })),
        ...(canvas.materials ?? []).map((m) => ({ id: m.id, title: m.title, material: true })),
      ].map((item) => ({
        id: item.id,
        title: item.title,
        kind: item.material ? '素材' : '画布节点',
        locate: () => {
          setSelectedPlanNodeId(item.material ? null : item.id);
          setFocusTarget({ rfNodeId: item.id, seq: Date.now() });
        },
      }));
    return () => {
      canvasSearchRef.current = null;
    };
  }, [activePlan, canvas.materials, canvasSearchRef, showArchived]);
  const [selectedPendingGateKey, setSelectedPendingGateKey] = useState<string | null>(null);

  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const canvasActionsRef = useRef<{
    readonly revealCard?: (id: string, panel: HTMLElement) => void;
    readonly restoreCards?: () => void;
    readonly restoreView?: (target: string) => () => void;
    readonly placeNode: (id: string, position: ManualPos, revealPrompt?: boolean) => void;
    readonly templateCanvas?: (owner: string, doc: FlowDocument) => string;
    readonly saveTemplateCanvas?: (owner: string, doc: FlowDocument, json: string) => void;
    readonly saveTitle: (id: string, title: string) => void;
    readonly startRename: (id: string) => void;
    readonly layout: () => void;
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
    readonly getNodeRect?: (nodeId: string) => {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    } | null;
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
  } | null>(null);

  const pendingAutoSelectRef = useRef<{
    readonly planId: string;
    readonly prevIds: Set<string>;
    readonly nextModal?: PlanModalKind;
    readonly openPlannerDrawer?: boolean;
    readonly desiredPos?: { readonly x: number; readonly y: number } | null;
  } | null>(null);

  const [decisionChain, setDecisionChain] = useState<readonly DecisionChainItem[]>([]);

  const prevScopeRef = useRef<string>('');
  useEffect(() => {
    const scopeKey = `${activePlanId ?? ''}:${activeWorkId ?? ''}`;
    if (prevScopeRef.current === scopeKey) return;
    prevScopeRef.current = scopeKey;
    setCanvasOpError(null);
    setMultiSelectedIds([]);
  }, [activePlanId, activeWorkId]);

  const drawerPlanId = useRef(activePlanId);
  useEffect(() => {
    if (drawerPlanId.current === activePlanId) return;
    drawerPlanId.current = activePlanId;
    setAssistant(null);
    setQuickCreate({ open: false, mode: 'tab', anchorClient: { x: 0, y: 0 } });
    setMaterialAction(null);
    setDraggingFiles(false);
    setSelectedPlanNodeId(null);
    setDeletion(null);
    setRelayDelete(null);
    setRelayEdit(null);
    setPlanModal(null);
    setConvModalState({ open: false, planNodeId: null });
    setFocusTarget(null);
    setSelectedPendingGateKey(null);
    setFlowEditor(null);
    pendingAutoSelectRef.current = null;
  }, [activePlanId]);

  useEffect(() => {
    if (!activePlan || pendingAssistantPlanId !== activePlan.id) return;
    setAssistant({});
    consumePendingAssistantPlanId();
  }, [activePlan, pendingAssistantPlanId, consumePendingAssistantPlanId]);

  useEffect(() => {
    if (!activeWorkId) return;
    return client.subscribe(makeStreamId('work', activeWorkId), { afterSeq: 0 }, () => {
      void refresh();
    });
  }, [client, activeWorkId, refresh]);

  const [workRetry, reloadWork] = useState(0);
  const panelWorkId = convModalState.open ? convModalState.workId : undefined;
  const planChildWorkIdsKey = [
    ...new Set([
      ...(panelWorkId ? [panelWorkId] : []),
      ...(canvas.session?.summary.cards.flatMap((n) =>
        n.attention === 'approval' && n.workId ? [n.workId] : [],
      ) ?? []),
    ]),
  ]
    .sort()
    .join(',');
  useEffect(() => {
    void workRetry;
    setWorkStatesById((prev) =>
      Object.fromEntries(Object.entries(prev).filter(([id]) => planChildWorkIdsKey.split(',').includes(id))),
    );
    setWorkLoadErrorsById({});
    const workIds = planChildWorkIdsKey ? planChildWorkIdsKey.split(',') : [];
    if (workIds.length === 0) {
      return;
    }
    let cancelled = false;
    const fetchOne = async (wid: string) => {
      const r = await client.getWork(asWorkId(wid));
      if (cancelled) return;
      if (r.ok) {
        setWorkStatesById((prev) => {
          const existing = prev[wid];
          if (existing && existing.lastSeq > r.value.lastSeq) return prev;
          return { ...prev, [wid]: r.value };
        });
        setWorkLoadErrorsById((prev) => {
          if (!(wid in prev)) return prev;
          const next = { ...prev };
          delete next[wid];
          return next;
        });
      } else {
        setWorkLoadErrorsById((prev) => ({
          ...prev,
          [wid]: r.error.message || '读取工作运行态失败',
        }));
      }
    };
    const unsubs: Array<() => void> = [];
    for (const wid of workIds) {
      void fetchOne(wid);
      unsubs.push(
        client.subscribe(makeStreamId('work', wid), { afterSeq: 0 }, () => {
          void fetchOne(wid);
        }),
      );
    }
    return () => {
      cancelled = true;
      for (const u of unsubs) u();
    };
  }, [client, planChildWorkIdsKey, workRetry]);

  const mergedWorkStatesById = useMemo(() => {
    if (!activeWork) return workStatesById;
    const existing = workStatesById[activeWork.id];
    if (existing && existing.lastSeq >= activeWork.lastSeq) return workStatesById;
    return { ...workStatesById, [activeWork.id]: activeWork };
  }, [workStatesById, activeWork]);

  const planEnded = activePlan?.status === 'done' || activePlan?.status === 'cancelled';
  const [visibleGate, setVisibleGate] = useState<{ workId: string; nodeId: string } | null>(null);
  const pendingGates = useMemo(
    () =>
      activePlan && !planEnded
        ? collectPendingGates(activePlan.nodes, mergedWorkStatesById).filter(
            (gate) => gate.workId !== visibleGate?.workId || gate.nodeId !== visibleGate.nodeId,
          )
        : [],
    [activePlan, planEnded, mergedWorkStatesById, visibleGate],
  );

  const activePendingGateIndex = useMemo(() => {
    if (pendingGates.length === 0) return -1;
    if (selectedPendingGateKey) {
      const idx = pendingGates.findIndex((g) => `${g.planNodeId}::${g.nodeId}` === selectedPendingGateKey);
      if (idx >= 0) return idx;
    }
    return 0;
  }, [pendingGates, selectedPendingGateKey]);

  const activePendingGate: PendingGateEntry | null =
    activePendingGateIndex >= 0 ? (pendingGates[activePendingGateIndex] ?? null) : null;

  const handleLocatePendingGate = useCallback(
    (gate: PendingGateEntry) => {
      if (!activePlan) return;
      setSelectedPendingGateKey(`${gate.planNodeId}::${gate.nodeId}`);
      setSelectedPlanNodeId(gate.planNodeId);
      selectWork(gate.workId);
      setFocusTarget((prev) => ({
        rfNodeId: gate.planNodeId,
        seq: (prev?.seq ?? 0) + 1,
      }));
      setConvModalState({
        open: true,
        planNodeId: gate.planNodeId,
        workId: gate.workId,
        workNodeId: gate.nodeId,
        initialTab: 'conversation',
      });
    },
    [activePlan, selectWork],
  );

  const handleLocatePlanNode = useCallback((nodeId: PlanNodeId) => {
    setSelectedPlanNodeId(nodeId);
    setFocusTarget((prev) => ({
      rfNodeId: nodeId,
      seq: (prev?.seq ?? 0) + 1,
    }));
    setPlanModal(null);
  }, []);

  useEffect(() => {
    if (
      !pendingLockFocus ||
      activePlan?.id !== pendingLockFocus.planId ||
      activePlanId !== pendingLockFocus.planId
    )
      return;
    setShowArchived(
      (current) =>
        current ||
        activePlan.nodes.some(
          (node) =>
            node.id === pendingLockFocus.nodeId &&
            (node.status === 'archived' || node.status === 'superseded'),
        ),
    );
    handleLocatePlanNode(pendingLockFocus.nodeId);
    setEngineeringStatusOpen(false);
    consumeLockFocus();
  }, [pendingLockFocus, activePlan, activePlanId, handleLocatePlanNode, consumeLockFocus]);

  const handleOpenNodeLocks = useCallback((nodeId: PlanNodeId) => {
    setSelectedPlanNodeId(nodeId);
    setPlanModal('lock_node');
  }, []);

  const [detail, setDetail] = useState<{ id: PlanNodeId; value: RelaySettings; seq: number }>();
  const [detailBusy, setDetailBusy] = useState(false);
  const [detailMessage, setDetailMessage] = useState('');
  const [detailSaved, setDetailSaved] = useState<string>();
  const [returnTo, setReturnTo] = useState<{ id: PlanNodeId; top: number; entry: string }>();
  const [leaving, setLeaving] = useState<{ id: string | null }>();
  const [review, setReview] = useState<PlanNodeId[]>();
  const reviewSeq = useRef(0);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState('');
  const leaveDetail = useCallback(
    (id: string | null) => {
      if (detailBusy) return true;
      if (detail && detail.id !== id) {
        setLeaving({ id });
        return true;
      }
      return false;
    },
    [detail, detailBusy],
  );
  useEffect(() => {
    if (!activePlanId) return;
    setDetail(undefined);
    setReturnTo(undefined);
    setDetailSaved(undefined);
    setDetailMessage('');
    setReview(undefined);
    setLeaving(undefined);
  }, [activePlanId]);
  const plannerId =
    planModal === 'overview' &&
    activePlan?.nodes.some((n) => n.id === selectedPlanNodeId && n.kind === 'planner')
      ? selectedPlanNodeId
      : null;
  const fullReady = !!canvas.full;
  const wishId = planModal === 'wish' ? selectedPlanNodeId : null;
  useEffect(() => {
    if (!fullReady) return;
    const reveal = wishId ?? plannerId;
    if (!reveal) {
      if (!returnTo) canvasActionsRef.current?.restoreCards?.();
      return;
    }
    const el = document.querySelector<HTMLElement>(
      wishId ? '[data-testid="plan-wish-modal"]' : '[data-testid="plan-overview-modal"]',
    );
    if (!el) return;
    let timer = 0;
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = window.setTimeout(() => canvasActionsRef.current?.revealCard?.(reveal, el), 120);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [plannerId, wishId, fullReady, returnTo]);
  const closeDetail = useCallback(() => {
    if (leaveDetail(null)) return;
    setReturnTo(undefined);
    setDetailMessage('');
    setDetailSaved(undefined);
    setPlanModal(null);
    setAssistant(null);
    if (plannerId)
      document
        .querySelector<HTMLElement>('[data-testid="rf__node-' + CSS.escape(plannerId) + '"]')
        ?.focus({ preventScroll: true });
  }, [leaveDetail, plannerId]);
  useEffect(() => {
    if ((!refView || refView.locating) && !relayEdit) return;
    const close = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.isComposing ||
        document.querySelector('dialog[open],.modal-backdrop,.ns-img-lightbox,.cm-menu')
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (refView) setRefView(null);
      else setRelayEdit(null);
    };
    window.addEventListener('keydown', close, true);
    return () => window.removeEventListener('keydown', close, true);
  }, [refView, relayEdit]);
  // Esc closes planner drawer when no modal is open
  useEffect(() => {
    if (assistant === null || planModal || convModalState.open || createModalOpen || runFlowModal.open) {
      return;
    }
    const onKey = (ev: KeyboardEvent) => {
      if (
        ev.key === 'Escape' &&
        !ev.isComposing &&
        !document.querySelector(
          'dialog[open],.hud-sheet,.ns-tag-popover,.rail-drawer,.ns-sidebar-settings-popover,[data-testid=prompt-insert-modal]',
        )
      ) {
        closeDetail();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [assistant, planModal, convModalState.open, createModalOpen, runFlowModal.open, closeDetail]);

  // Esc closes secondary modals.
  useEffect(() => {
    if (!planModal) return;
    const onKey = (ev: KeyboardEvent) => {
      if (
        ev.key === 'Escape' &&
        !ev.isComposing &&
        !document.querySelector(
          'dialog[open],.hud-sheet,.ns-tag-popover,.rail-drawer,.ns-sidebar-settings-popover,[data-testid=prompt-insert-modal]',
        ) &&
        !document.querySelector('[role="menu"], .wt-popup[data-open="true"]')
      ) {
        ev.preventDefault();
        ev.stopPropagation();
        if (plannerId) closeDetail();
        else setPlanModal(null);
      }
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [planModal, plannerId, closeDetail]);

  const extraPlanWorkMap = useMemo(() => buildPlanWorkLinkMap(activePlan), [activePlan]);
  const extraPlanRunIds = useMemo(() => buildPlanRunIdSet(activePlan), [activePlan]);

  const allTags = useMemo(
    () =>
      collectUnifiedTags(
        buildUnifiedTaskItems({ plans, works, runs, inbox, leases, extraPlanWorkMap, extraPlanRunIds }),
      ),
    [plans, works, runs, inbox, leases, extraPlanWorkMap, extraPlanRunIds],
  );

  // Settings follow the user's selection. The canvas follows its own plan instead.
  const planWorkspaceId =
    activePlan?.scope.kind === 'workspace' ? activePlan.scope.workspaceId : activePlan?.defaultWorkspaceId;
  const scopedId =
    planWorkspaceId && planWorkspaceId !== config?.activeWorkspaceId ? planWorkspaceId : undefined;
  const [catalog, setCatalog] = useState<{
    id: string;
    generation: number;
    snapshot?: ConfigSnapshotPublic;
    error?: string;
  }>();
  useEffect(() => {
    if (!scopedId || !config) return;
    let cancelled = false;
    const key = { id: scopedId, generation: config.generation };
    void client
      .getConfigSnapshot(scopedId)
      .then((res) => {
        if (cancelled) return;
        if (res.ok && res.value.activeWorkspaceId === scopedId) setCatalog({ ...key, snapshot: res.value });
        else
          setCatalog({
            ...key,
            error: res.ok ? '未能加载画布所属工作区，请检查服务版本' : res.error.message,
          });
      })
      .catch(() => {
        if (!cancelled) setCatalog({ ...key, error: '加载画布工作区失败，请刷新重试' });
      });
    return () => {
      cancelled = true;
    };
  }, [client, scopedId, config]);
  const currentCatalog =
    scopedId && catalog?.id === scopedId && catalog.generation === config?.generation ? catalog : undefined;
  const canvasConfig = scopedId ? currentCatalog?.snapshot : config;
  const validFlows = useMemo(
    () => (canvasConfig?.flows ?? []).filter((f) => f.status === 'valid'),
    [canvasConfig],
  );
  const validAgents = useMemo(
    () => (canvasConfig?.agents ?? []).filter((a) => a.status === 'valid' && a.config),
    [canvasConfig],
  );

  const newWorkflow = () => {
    const agent = validAgents.find((n) => n.id !== 'studio-guide');
    setFlowEditor({ create: true, doc: createBlankSubPlan('local-' + Date.now(), '新建流程', agent?.id) });
  };
  const selectedLease = useMemo(
    () => leases.find((l) => l.id === activeLeaseId) ?? null,
    [leases, activeLeaseId],
  );

  const inspectedWorkId = convModalState.workId ?? activeWorkId;

  const loadDecisionChain = useCallback(async () => {
    if (!inspectedWorkId) {
      setDecisionChain([]);
      return;
    }
    const r = await client.getDecisionChain(inspectedWorkId);
    if (r.ok) setDecisionChain(r.value);
  }, [client, inspectedWorkId]);

  useEffect(() => {
    void loadDecisionChain();
  }, [loadDecisionChain]);

  const boundWorkspace = useMemo(() => {
    if (!activePlan || !config) return null;
    const wsId =
      activePlan.scope.kind === 'workspace' ? activePlan.scope.workspaceId : activePlan.defaultWorkspaceId;
    return wsId ? (config.workspaces.find((w) => w.id === wsId) ?? null) : null;
  }, [activePlan, config]);

  useEffect(() => {
    if (!activePlan || pendingAutoSelectRef.current?.planId !== activePlan.id) return;
    const pending = pendingAutoSelectRef.current;
    const created = activePlan.nodes.find((n) => !pending.prevIds.has(n.id));
    if (!created) return;
    pendingAutoSelectRef.current = null;
    setSelectedPlanNodeId(created.id);
    if (pending.desiredPos) {
      canvasActionsRef.current?.placeNode(
        created.id,
        {
          x: Math.round(pending.desiredPos.x),
          y: Math.round(pending.desiredPos.y),
        },
        created.kind === 'planner',
      );
    }
    if (pending.openPlannerDrawer && created.kind === 'planner') {
      setAssistant({ nodeId: created.id });
    }
    if (pending.nextModal) {
      setPlanModal(pending.nextModal);
    }
  }, [activePlan]);

  const runPlanCommand = useCallback(
    async (
      cmd: AnyCommand,
      autoSelect?: {
        readonly startWish?: boolean;
        readonly nextModal?: PlanModalKind;
        readonly openPlannerDrawer?: boolean;
        readonly desiredPos?: { readonly x: number; readonly y: number } | null;
      },
    ): Promise<boolean> => {
      if (autoSelect && activePlan) {
        pendingAutoSelectRef.current = {
          planId: activePlan.id,
          prevIds: new Set(activePlan.nodes.map((n) => n.id)),
          ...autoSelect,
        };
      }
      const res = await dispatchResult(cmd);
      if (!res.ok) {
        pendingAutoSelectRef.current = null;
        if (
          cmd.type === 'plan.branch_add' &&
          cmd.plannerInput?.kind === 'conversation' &&
          res.error.code === 'INVALID_STATE_TRANSITION'
        ) {
          const input = cmd.plannerInput;
          setQuickCreate((prev) =>
            prev.sourceNodeId === input.sourceNodeId &&
            prev.conversationSource?.latestCompletedReply?.turnId === input.turnId
              ? { ...prev, staleReference: true }
              : prev,
          );
        }
        setCanvasOpError({
          message: res.error.message,
          code: res.error.code,
          ...(cmd.type === 'plan.branch_remove' || cmd.type === 'plan.branch_patch'
            ? { nodeId: cmd.planNodeId }
            : {}),
          ...(cmd.type === 'plan.branch_confirm' && cmd.planNodeIds?.length === 1
            ? { nodeId: cmd.planNodeIds[0]! }
            : {}),
        });
        return false;
      }
      setCanvasOpError(null);
      if (autoSelect?.startWish && cmd.type === 'plan.branch_add' && cmd.wish) {
        // Confirm only the draft in this dispatch, even when another editor adds a node.
        let createdId: PlanNodeId | undefined;
        try {
          const { streamId, fromSeq, toSeq } = res.value;
          const events = await client.getStreamEvents?.(streamId, fromSeq - 1);
          const event = events?.ok
            ? events.value.find((e) => e.seq >= fromSeq && e.seq <= toSeq && e.type === 'plan.branch_added')
            : undefined;
          const node = (event?.payload as { node?: PlanNode } | undefined)?.node;
          if (!node?.wish || !node.draft) throw Error('无法核对刚创建的许愿节点，请在画布中检查草稿');
          createdId = node.id;
          const confirmed = await dispatchResult({
            type: 'plan.branch_confirm',
            planId: cmd.planId,
            planNodeIds: [node.id],
          });
          if (!confirmed.ok) throw Error(confirmed.error.message);
        } catch (error) {
          setCanvasOpError({
            ...(createdId ? { nodeId: createdId } : {}),
            message: '草稿已创建，未能确认启动。' + (error instanceof Error ? error.message : String(error)),
          });
        }
      }
      return true;
    },
    [activePlan, dispatchResult, client],
  );

  const refreshConversation = async (): Promise<string | undefined> => {
    const source = quickCreate.conversationSource;
    if (!source || !activePlan) return '请重新选择来源对话';
    const result = await client.getPlan(activePlan.id);
    if (!result.ok) return result.error.message;
    const latest = result.value.nodes.find((node) => node.id === source.id);
    if (latest?.kind !== 'run') return '来源对话已移除，请重新选择';
    setQuickCreate((prev) =>
      prev.conversationSource === source
        ? { ...prev, conversationSource: latest, staleReference: false }
        : prev,
    );
    setCanvasOpError(null);
    return undefined;
  };

  const activePlanRef = useRef(activePlan);
  activePlanRef.current = activePlan;

  const handleDeleteSelectedPlanNodes = useCallback(
    async (selectedNodes: readonly CanvasNode[]) => {
      const plan = activePlanRef.current;
      if (!plan) return;
      const { joinNodes, branchNodes } = partitionPlanNodesForDelete(selectedNodes);
      const isNodeStillActive = (id: PlanNodeId) => {
        const current = activePlanRef.current?.nodes.find((n) => n.id === id);
        return Boolean(current && current.status !== 'archived');
      };
      let lastError: CanvasOpError | null = null;
      for (const jn of joinNodes) {
        if (!isNodeStillActive(jn.id)) continue;
        const res = await dispatchResult({
          type: 'plan.join_remove',
          planId: plan.id,
          planNodeId: jn.id,
          by: 'human',
        });
        if (!res.ok) {
          lastError = { message: res.error.message, code: res.error.code };
        }
      }
      for (const bn of branchNodes) {
        if (!isNodeStillActive(bn.id)) continue;
        const res = await dispatchResult({
          type: 'plan.branch_remove',
          planId: plan.id,
          planNodeId: bn.id,
          by: 'human',
        });
        if (!res.ok) {
          lastError = {
            message: res.error.message,
            code: res.error.code,
            nodeId: bn.id,
          };
        }
      }
      setCanvasOpError(lastError);
    },
    [dispatchResult],
  );

  const selectedPlanNode = useMemo(() => {
    return canvas.full?.nodes.find((n) => n.id === selectedPlanNodeId) ?? null;
  }, [canvas.full, selectedPlanNodeId]);
  const waitKey = JSON.stringify([
    activePlanId,
    selectedPlanNodeId,
    selectedPlanNode?.kind === 'wait' ? selectedPlanNode.waitArm.waitId : null,
  ]);
  const openWait = useRef<string | null>(null);
  openWait.current = planModal === 'wait' ? waitKey : null;
  const submittingWait = !!waitSubmissions[waitKey]?.pending;
  const waitError = waitSubmissions[waitKey]?.error;
  const currentEdit = detail?.id === selectedPlanNodeId ? detail : undefined;
  const sameSettings = (a: RelaySettings, b: RelaySettings) =>
    a.prompt === b.prompt &&
    !!a.asset === !!b.asset &&
    !!a.auto === !!b.auto &&
    (a.includeOutput !== false) === (b.includeOutput !== false) &&
    !!a.includeMaterials === !!b.includeMaterials;
  const cancelDelete = () => {
    setRelayDelete(null);
    setDeletion(null);
    requestAnimationFrame(() => {
      // Never steal focus from a control chosen after the dialog closed.
      if (document.activeElement && document.activeElement !== document.body) return;
      document
        .querySelector<HTMLElement>(
          '[data-testid="planner-details"] summary[aria-label="更多"], [data-testid="planner-node-drawer"] summary[aria-label="更多"]',
        )
        ?.focus();
    });
  };
  const saveDetail = async () => {
    if (!detail || !canvas.full || detailBusy) return false;
    const n = canvas.full.nodes.find((x) => x.id === detail.id);
    if (!n) return false;
    setDetailBusy(true);
    setDetailMessage('');
    try {
      const res = await dispatchResult({
        type: 'plan.branch_patch',
        planId: canvas.full.id,
        planNodeId: n.relay?.source ?? n.id,
        expectedSeq: detail.seq,
        ...(n.relay ? { relay: detail.value } : { goal: detail.value.prompt }),
      });
      if (!res.ok) {
        setDetailMessage(res.error.message);
        canvas.retry();
        return false;
      }
      const readback = await client.getPlan(canvas.full.id);
      if (activePlanRef.current?.id !== canvas.full.id) return false;
      const latest = readback.ok ? readback.value.nodes.find((v) => v.id === n.id) : undefined;
      if (!latest || !sameSettings(latest.relay?.settings ?? { prompt: latest.goal ?? '' }, detail.value)) {
        setDetailMessage(
          readback.ok ? '目标已变化，请复制未提交的文字后重新核对。' : '已提交，暂时无法核对，请刷新后查看。',
        );
        canvas.retry();
        return false;
      }
      setDetail(undefined);
      setDetailSaved(n.id);
      canvas.retry();
      return true;
    } catch {
      setDetailMessage('保存失败，请检查连接后重试');
      return false;
    } finally {
      setDetailBusy(false);
    }
  };
  const plannerRemoval =
    canvas.full && selectedPlanNode
      ? plannerDeleteTarget(canvas.full.id, canvas.full.lastSeq, selectedPlanNode)
      : undefined;
  const selectedRelayRemoval =
    canvas.full && relayDeletion(selectedPlanNode ?? undefined, canvas.full.lastSeq);
  const editedRelayRemoval =
    relayEdit?.existing &&
    activePlan &&
    relayDeletion(
      activePlan.nodes.find((n) => n.id === relayEdit.existing),
      activePlan.lastSeq,
    );

  const plannerDrawerNode = useMemo(() => {
    return canvas.full?.nodes.find((n) => n.id === plannerDrawerNodeId) ?? null;
  }, [canvas.full, plannerDrawerNodeId]);

  // A pending planner may start while its editor is open. Never discard an unsaved edit.
  useEffect(() => {
    if (
      !plannerId ||
      !selectedPlanNode ||
      selectedPlanNode.id !== plannerId ||
      selectedPlanNode.kind !== 'planner' ||
      currentEdit ||
      detailBusy ||
      selectedPlanNode.status === 'pending' ||
      hasFailure(selectedPlanNode)
    )
      return;
    setPlanModal(null);
    setAssistant({ nodeId: selectedPlanNode.id });
  }, [plannerId, selectedPlanNode, currentEdit, detailBusy]);
  const closePanels = useCallback(() => {
    setRelayEdit(null);
    setAssistant(null);
    setPlanModal(null);
    setConvModalState({ open: false, planNodeId: null });
  }, []);
  const handleOpenNodeChat = useCallback(
    (nodeId: PlanNodeId) => {
      closePanels();
      setSelectedPlanNodeId(nodeId);
      setAssistant(
        activePlan?.nodes.some((n) => n.id === nodeId && n.kind === 'root' && n.status !== 'failed')
          ? {}
          : { nodeId: nodeId },
      );
    },
    [activePlan, closePanels],
  );
  const openAssistant = useCallback(() => {
    closePanels();
    setSelectedPlanNodeId(null);
    setAssistant({});
  }, [closePanels]);

  // Every refresh replaces the node object, so reset only when a saved value really changed.
  const selectedJoin = selectedPlanNode?.kind === 'join' ? selectedPlanNode : null;
  const joinId = selectedJoin?.id;
  const joinTitle = selectedJoin?.title;
  const joinDepsKey = selectedJoin ? JSON.stringify(selectedJoin.dependsOn) : undefined;
  useEffect(() => {
    if (joinId && joinTitle !== undefined) setJoinTitleEdit(joinTitle);
  }, [joinId, joinTitle]);
  useEffect(() => {
    if (joinId && joinDepsKey !== undefined) setJoinDepsEdit(JSON.parse(joinDepsKey) as PlanNodeId[]);
  }, [joinId, joinDepsKey]);

  const historyNodeCount = useMemo(
    () =>
      activePlan
        ? activePlan.nodes.filter((n) => n.status === 'archived' || n.status === 'superseded').length
        : 0,
    [activePlan],
  );

  const presentedEdges = useMemo(
    () =>
      activePlan ? previewRepairEdges(canvas.projected?.edges ?? activePlan.edges, activePlan.repairs) : [],
    [activePlan, canvas.projected],
  );
  const draftNodes = useMemo(() => (activePlan ? activePlan.nodes.filter((n) => n.draft) : []), [activePlan]);

  const [repairBusy, setRepairBusy] = useState(false);
  const repairLock = useRef(false);
  async function confirmDrafts(ids: readonly PlanNodeId[], expectedSeq?: number) {
    if (!activePlan || repairLock.current) return false;
    const fresh = await client.getPlan(activePlan.id);
    if (!fresh.ok) {
      setCanvasOpError({ message: '无法加载引用记录，请重试' });
      return false;
    }
    const graph = fresh.value;
    const legacy = graph.nodes.find((n) => {
      if (!ids.includes(n.id)) return false;
      const refs = legacySources(n, graph.nodes, graph.edges);
      return refs.nodeIds.length || refs.materialIds.length;
    });
    if (legacy) {
      setRefView({ id: legacy.id, reverse: false });
      return false;
    }
    const repair = activePlan.repairs?.find((r) => r.draftNodeIds.some((id) => ids.includes(id)));
    if (repair && ids.some((id) => !repair.draftNodeIds.includes(id))) {
      handleOpenNodeChat(repair.failedNodeId);
      setCanvasOpError({ message: '修复草稿需要单独确认，请核对接回范围。' });
      return false;
    }
    if (!repair)
      return runPlanCommand({
        type: 'plan.branch_confirm',
        planId: activePlan.id,
        planNodeIds: ids,
        ...(expectedSeq !== undefined ? { expectedSeq } : {}),
      });
    repairLock.current = true;
    setRepairBusy(true);
    try {
      return await runPlanCommand({
        type: 'plan.repair_confirm',
        repairId: repair.id,
        seenSeq: activePlan.lastSeq,
        planId: activePlan.id,
      });
    } finally {
      repairLock.current = false;
      setRepairBusy(false);
    }
  }

  const [savingDraft, setSavingDraft] = useState(false);
  async function submitDraft(confirm: boolean) {
    if (!activePlan || !selectedPlanNode?.draft || savingDraft) return false;
    setSavingDraft(true);
    try {
      const nextTitle = draftEdits[selectedPlanNode.id];
      const nextGoal = draftGoalEdits[selectedPlanNode.id];
      const images = selectedPlanNode.kind === 'work' ? draftImageEdits[selectedPlanNode.id] : undefined;
      const goal = nextGoal ?? selectedPlanNode.goal;
      if (goal?.includes('{{prompt:') && invalidInstruction(goal, canvasConfig?.assets ?? [])) return false;
      const nextAgent = draftAgentEdits[selectedPlanNode.id];
      const nextFlow =
        draftFlowEdits[selectedPlanNode.id] === '@local' ? undefined : draftFlowEdits[selectedPlanNode.id];
      const nextExecMode = draftExecModeEdits[selectedPlanNode.id];
      const nextGate = draftGateEdits[selectedPlanNode.id];
      const nextLandTarget = draftLandTargetEdits[selectedPlanNode.id];
      const nextLandStyle = draftLandStyleEdits[selectedPlanNode.id];
      const nextLandRelease = draftLandReleaseEdits[selectedPlanNode.id];
      if (
        nextTitle !== undefined ||
        nextGoal !== undefined ||
        images !== undefined ||
        nextAgent !== undefined ||
        nextFlow !== undefined ||
        nextExecMode !== undefined ||
        nextGate !== undefined ||
        nextLandTarget !== undefined ||
        nextLandStyle !== undefined ||
        nextLandRelease !== undefined
      ) {
        const saved = await runPlanCommand({
          type: 'plan.branch_patch',
          planId: activePlan.id,
          planNodeId: selectedPlanNode.id,
          ...(nextTitle !== undefined && !canvas.titles.has(selectedPlanNode.id) ? { title: nextTitle } : {}),
          ...(nextGoal !== undefined ? { goal: nextGoal } : {}),
          ...(images !== undefined ? { images } : {}),
          ...(nextAgent ? { agentId: asAgentId(nextAgent) } : {}),
          ...(nextFlow !== undefined ? { flowId: nextFlow } : {}),
          ...(nextExecMode !== undefined ? { executionMode: nextExecMode } : {}),
          ...(nextGate !== undefined ? { includeGate: nextGate } : {}),
          ...(nextLandTarget !== undefined ? { targetBranch: nextLandTarget } : {}),
          ...(nextLandStyle !== undefined ? { landingStyle: nextLandStyle } : {}),
          ...(nextLandRelease !== undefined ? { releaseAfter: nextLandRelease } : {}),
        });
        if (!saved) return false;
        if (nextTitle !== undefined) {
          if (nextTitle.trim() && canvas.titles.has(selectedPlanNode.id))
            canvasActionsRef.current?.saveTitle(selectedPlanNode.id, nextTitle.trim());
        }
        // Drop what was saved, but keep anything typed while the save was in flight.
        const nodeId = selectedPlanNode.id;
        const dropSaved =
          <T,>(saved: T | undefined) =>
          (edits: Record<string, T>) => {
            if (saved === undefined || edits[nodeId] !== saved) return edits;
            const { [nodeId]: _saved, ...rest } = edits;
            return rest;
          };
        setDraftEdits(dropSaved(nextTitle));
        setDraftGoalEdits(dropSaved(nextGoal));
        setDraftImageEdits(dropSaved(images));
        setDraftAgentEdits(dropSaved(nextAgent));
        setDraftFlowEdits(dropSaved(nextFlow));
        setDraftExecModeEdits(dropSaved(nextExecMode));
        setDraftGateEdits(dropSaved(nextGate));
        setDraftLandTargetEdits(dropSaved(nextLandTarget));
        setDraftLandStyleEdits(dropSaved(nextLandStyle));
        setDraftLandReleaseEdits(dropSaved(nextLandRelease));
      }
      if (!confirm) return true;
      return await confirmDrafts([selectedPlanNode.id]);
    } finally {
      setSavingDraft(false);
    }
  }
  const defaultMountWorkspace = useMemo(
    () => boundWorkspace ?? config?.workspaces[0] ?? null,
    [boundWorkspace, config],
  );

  const handleSeedFromCanvas = async () => {
    setCanvasOpError(null);
    setBusySeed(true);
    try {
      const seeded = await seedSelfHostInWeb(client, config);
      await refresh();
      if (!seeded.ok) {
        setCanvasOpError({ message: seeded.error.message });
        return;
      }
      openPlan(seeded.value.planId);
      selectWork(seeded.value.workId);
    } finally {
      setBusySeed(false);
    }
  };

  const handleTemplateSelect = async (tplId: string) => {
    if (!tplId || busySeed) return;
    setBusySeed(true);
    try {
      setCanvasOpError(null);
      const created = await createPlanFromTemplateInWeb(
        client,
        activeWorkspaceId ?? config?.activeWorkspaceId ?? config?.workspaces[0]?.id,
        tplId as WebDogfoodTemplateId,
      );
      await refresh();
      if (!created.ok) {
        setCanvasOpError({ message: created.error.message });
        return;
      }
      openPlan(created.value);
    } finally {
      setBusySeed(false);
    }
  };

  const rememberDetail = (id: PlanNodeId) =>
    setReturnTo({
      id,
      top: document.querySelector('.plan-editor-modal-body')?.scrollTop ?? 0,
      entry: document.activeElement?.textContent ?? '',
    });
  const handleConfirmAllDrafts = async () => {
    if (!activePlan || !draftNodes.length) return;
    if (draftNodes.some((n) => n.relayOwner)) {
      reviewSeq.current = activePlan.lastSeq;
      setReviewError('');
      setReview([]);
      return;
    }
    if (await confirmDrafts(draftNodes.map((n) => n.id))) setAssistant(null);
  };

  const mountedWorkIds = useMemo(() => {
    const ids = new Set<string>();
    for (const l of leases) {
      if (l.status !== 'released' && l.owner.kind === 'work') {
        ids.add(l.owner.workId);
      }
    }
    return ids;
  }, [leases]);

  const { planLease, planMountedLeases } = useMemo(
    () => canvasBranchLeases(activePlan, leases),
    [activePlan, leases],
  );

  const branchByWorkId = useMemo(() => {
    const map: Record<string, LeaseSummary> = {};
    for (const l of planMountedLeases) {
      if (l.owner.kind === 'work') {
        map[l.owner.workId] = l;
      }
    }
    return map;
  }, [planMountedLeases]);

  const handleAbortWorkMerge = useCallback(
    async (_planNodeId: PlanNodeId, lease: LeaseSummary) => {
      setCanvasOpError(null);
      const latest = await client.getLease(lease.id);
      const seenSeq = latest.ok ? latest.value.lastSeq : lease.lastSeq;
      const res = await dispatchResult({
        type: 'lease.abort_landing',
        leaseId: lease.id,
        seenSeq,
      });
      if (!res.ok) {
        setCanvasOpError({ message: res.error.message });
      }
    },
    [client, dispatchResult],
  );

  const handleOpenWorkBranchDiff = useCallback(
    (_planNodeId: PlanNodeId, lease: LeaseSummary) => {
      selectLease(lease.id);
      setPlanModal('leases');
    },
    [selectLease],
  );

  const branchModalItems = useMemo<readonly BranchDiffModalItem[]>(() => {
    if (!activePlan) return [];
    const out: BranchDiffModalItem[] = [];
    if (planLease) {
      const ws = config?.workspaces.find((w) => w.id === planLease.workspaceId) ?? defaultMountWorkspace;
      out.push({
        lease: planLease,
        label: '规划图分支',
        workspace: ws,
        work: null,
      });
    }
    for (const l of planMountedLeases) {
      const wid = l.owner.kind === 'work' ? l.owner.workId : null;
      const node = wid
        ? activePlan.nodes.find((n) => n.kind === 'work' && n.workId === wid)
        : activePlan.nodes.find((n) => n.kind === 'branch_fork' && n.leaseId === l.id);
      const ws = config?.workspaces.find((w) => w.id === l.workspaceId) ?? defaultMountWorkspace;
      out.push({
        lease: l,
        label: node?.title ?? '子规划',
        workspace: ws,
        work: wid ? (mergedWorkStatesById[wid] ?? null) : null,
      });
    }
    return out;
  }, [activePlan, planLease, planMountedLeases, config, defaultMountWorkspace, mergedWorkStatesById]);

  const allChildWorksCompleted = useMemo(() => {
    if (!activePlan) return false;
    const workNodes = activePlan.nodes.filter(
      (n) => n.kind === 'work' && !n.draft && n.status !== 'archived' && n.status !== 'superseded',
    );
    return workNodes.length > 0 && workNodes.every((n) => n.status === 'completed');
  }, [activePlan]);

  const openWorkNodeModal = useCallback(
    (
      planNodeId: PlanNodeId,
      workId?: WorkId,
      workNodeId?: string | null,
      initialTab: 'conversation' | 'diff' = 'conversation',
    ) => {
      closePanels();
      setSelectedPlanNodeId(planNodeId);
      if (workId) {
        selectWork(workId);
        const linkedLease = leases.find(
          (l) => l.owner.kind === 'work' && l.owner.workId === workId && l.status === 'mounted',
        );
        if (linkedLease) selectLease(linkedLease.id);
      }
      setConvModalState({
        open: true,
        planNodeId,
        ...(workId ? { workId } : {}),
        workNodeId: workNodeId ?? null,
        initialTab,
      });
    },
    [closePanels, leases, selectLease, selectWork],
  );

  const handleDoubleClickPlanNode = useCallback(
    (nodeId: PlanNodeId) => {
      if (!activePlan) return;
      const node = activePlan.nodes.find((n) => n.id === nodeId);
      if (!node) return;
      setSelectedPlanNodeId(node.id);
      closePanels();
      if (node.wishPreview || node.wish) {
        setPlanModal('wish');
        return;
      }
      // The first click may only have the canvas summary. Do not route a proposal as an empty run.
      if (
        node.draft ||
        node.pendingProposal ||
        canvas.session?.summary.cards.some((c) => c.id === nodeId && c.pendingProposal)
      ) {
        setPlanModal('draft');
        return;
      }
      if (
        hasFailure(node) &&
        node.kind !== 'branch_fork' &&
        (node.mergeStatus === 'conflict' || (node.kind !== 'work' && node.kind !== 'run'))
      ) {
        setPlanModal(isLanding(node) ? 'land' : 'overview');
        return;
      }
      if (node.kind === 'root') {
        setAssistant({});
        return;
      }
      if (node.kind === 'wait') {
        setPlanModal('wait');
        return;
      }
      if (node.kind === 'join') {
        setPlanModal('join');
        return;
      }
      if (node.kind === 'planner') {
        if (node.status === 'pending') setPlanModal('overview');
        else setAssistant({ nodeId: node.id });
        return;
      }
      if (node.kind === 'branch_fork') {
        setPlanModal('branch_fork');
        return;
      }
      if (node.kind === 'lock_acquire' || node.kind === 'lock_release') {
        setPlanModal('lock_node');
        return;
      }
      if (node.kind === 'land' || node.kind === 'branch_merge') {
        setPlanModal('land');
        return;
      }
      if (node.kind === 'work') {
        openWorkNodeModal(node.id, node.workId, null, 'conversation');
        return;
      }
      if (node.kind === 'run') {
        setConvModalState({
          open: true,
          planNodeId: node.id,
          directRunId: node.runId ?? null,
          initialTab: 'conversation',
        });
      }
    },
    [activePlan, closePanels, openWorkNodeModal, canvas.session?.summary.cards],
  );

  function handleExpandWork(nodeId: string, step?: NodeId) {
    const node = activePlan?.nodes.find((n) => n.id === nodeId);
    if (!activePlan || node?.kind !== 'work') return;
    if (node.draft && canvas.session?.summary.cards.some((c) => c.id === nodeId && c.templateGraph)) {
      closePanels();
      setTemplateFocus(node.id);
      setInputCollapsed(false);
      if (step) {
        void client.getPlan(activePlan.id).then((result) => {
          if (activePlanRef.current?.id !== activePlan.id) return;
          const source = result.ok && result.value.nodes.find((n) => n.id === nodeId && n.draft);
          const doc = source && source.kind === 'work' && (source.inlineFlow ?? source.templateSnapshot);
          if (doc && result.ok) setFlowEditor({ doc, nodeId, step, seq: result.value.lastSeq });
          else setCanvasOpError({ message: '草稿已变化，请重新打开' });
        });
      }
    } else if (node.workId) openWorkNodeModal(node.id, node.workId, step ?? null);
    else handleDoubleClickPlanNode(node.id);
  }

  useEffect(() => {
    if (
      homeFocus?.kind !== 'plan' ||
      activePlan?.id !== homeFocus.planId ||
      activePlanId !== homeFocus.planId
    )
      return;
    const node = resolveFocusNode(activePlan, homeFocus);
    if (node) handleLocatePlanNode(node.id);
    if (homeFocus.globalAssistant) {
      setAssistant({});
    } else if (homeFocus.leaseId && homeFocus.runId) {
      closePanels();
      selectLease(homeFocus.leaseId);
      setConvModalState({
        open: true,
        planNodeId: node?.id ?? null,
        directRunId: homeFocus.runId,
        conflict: true,
      });
    } else if (homeFocus.leaseId) {
      selectLease(homeFocus.leaseId);
      setPlanModal('leases');
    } else if (homeFocus.branch && node?.kind !== 'branch_merge' && node?.kind !== 'land') {
      setEngineeringStatusOpen(true);
    } else if (node) {
      const item = homeFocus.item;
      if (item?.kind === 'gate') {
        openWorkNodeModal(node.id, item.workId, item.nodeId, 'conversation');
      } else if (homeFocus.workId && node.kind === 'work') {
        const origin = runs.find(
          (r) =>
            r.origin.kind === 'work' &&
            r.origin.workId === homeFocus.workId &&
            (item?.kind === 'permission' ? r.id === item.runId : r.status === 'running' || r.lockWait),
        )?.origin;
        openWorkNodeModal(
          node.id,
          homeFocus.workId,
          origin?.kind === 'work' ? origin.nodeId : null,
          'conversation',
        );
      } else if (homeFocus.runId && node.kind !== 'run') {
        setAssistant(node.kind === 'root' ? {} : { nodeId: node.id });
      } else handleDoubleClickPlanNode(node.id);
    }
    consumeHomeFocus();
  }, [
    activePlan,
    activePlanId,
    homeFocus,
    consumeHomeFocus,
    closePanels,
    handleLocatePlanNode,
    handleDoubleClickPlanNode,
    openWorkNodeModal,
    selectLease,
    runs,
  ]);

  const returnButton = returnTo && (
    <button
      type="button"
      onClick={() => {
        const saved = returnTo;
        setReturnTo(undefined);
        handleDoubleClickPlanNode(saved.id);
        requestAnimationFrame(() => {
          const el = document.querySelector('.plan-editor-modal-body');
          if (el) {
            el.scrollTop = saved.top;
            Array.from(el.querySelectorAll('button'))
              .find((b) => b.textContent === saved.entry)
              ?.focus({ preventScroll: true });
          }
        });
      }}
    >
      返回详情
    </button>
  );
  const panelOpen = Boolean(assistant !== null || convModalState.open || planModal || relayEdit);
  const handleSelectCanvasNode = useCallback(
    (id: string | null) => {
      if (leaveDetail(id)) return;
      if (id !== selectedPlanNodeId) {
        setReturnTo(undefined);
        setDetailSaved(undefined);
        setDetailMessage('');
      }
      setSelectedPlanNodeId(id);
      if (!id) {
        closePanels();
        return;
      }
      if (activePlan?.nodes.some((n) => n.id === id && n.kind === 'root') || panelOpen) {
        if (!panelOpen || id !== selectedPlanNodeId) handleDoubleClickPlanNode(asPlanNodeId(id));
        return;
      }
      const node = activePlan?.nodes.find((n) => n.id === id);
      if (node?.kind === 'work' && node.workId) {
        selectWork(node.workId);
        const lease = leases.find(
          (l) => l.owner.kind === 'work' && l.owner.workId === node.workId && l.status === 'mounted',
        );
        if (lease) selectLease(lease.id);
      }
    },
    [
      panelOpen,
      leaveDetail,
      closePanels,
      selectedPlanNodeId,
      handleDoubleClickPlanNode,
      activePlan,
      leases,
      selectLease,
      selectWork,
    ],
  );

  const handleOpenSubGateModal = useCallback(
    async (planNodeId: PlanNodeId, workId: WorkId, nodeId?: string) => {
      if (nodeId) {
        openWorkNodeModal(planNodeId, workId, nodeId, 'conversation');
        return;
      }
      const result = await client.getWork(workId);
      if (activePlanRef.current?.id !== activePlanId) return;
      if (!result.ok) {
        setCanvasOpError({ message: result.error.message });
        return;
      }
      const gate = collectPendingGates(activePlanRef.current?.nodes ?? [], { [workId]: result.value }).find(
        (g) => g.planNodeId === planNodeId,
      );
      if (gate) openWorkNodeModal(planNodeId, workId, gate.nodeId, 'conversation');
      else setCanvasOpError({ message: '该节点暂无待审批门禁' });
    },
    [openWorkNodeModal, client, activePlanId],
  );

  const handleApproveSubGate = useCallback(
    async (workId: WorkId, nodeId: string, attempt: number) => {
      await dispatchResult({
        type: 'node.approve',
        workId,
        nodeId: nodeId as NodeId,
        attempt,
        comment: '在规划图子流中批准',
      });
      await loadDecisionChain();
    },
    [dispatchResult, loadDecisionChain],
  );

  const handleConnectWire = useCallback(
    async (fromId: PlanNodeId, toId: PlanNodeId, reject = false, port?: 'true' | 'false') => {
      if (!activePlan) return;
      const from = workflowAddress(fromId),
        to = workflowAddress(toId);
      if (from && to && from.owner === to.owner) {
        const current = await client.getPlan(activePlan.id);
        if (!current.ok || activePlanRef.current?.id !== activePlan.id) return;
        const owner = current.value.nodes.find((n) => n.id === from.owner);
        const doc = owner?.kind === 'work' && owner.draft && (owner.inlineFlow ?? owner.templateSnapshot);
        if (!doc) {
          setCanvasOpError({ message: '执行中的流程已锁定，请在草稿中调整连线' });
          return;
        }
        const next = connectWorkflow(doc, from.step, to.step, reject, port);
        if (next === doc) {
          setCanvasOpError({ message: '连线重复或方向无效，双击节点可调整分流和打回目标' });
          return;
        }
        await runPlanCommand({
          type: 'plan.branch_patch',
          planId: activePlan.id,
          planNodeId: owner.id,
          inlineFlow: next,
          expectedSeq: current.value.lastSeq,
        });
        return;
      }
      const targetNode = activePlan.nodes.find((n) => n.id === toId);
      if (!targetNode || !canEditPlanIncomingEdges(targetNode)) return;
      await runPlanCommand({
        type: 'plan.edge_add',
        planId: activePlan.id,
        fromNodeId: fromId,
        toNodeId: toId,
        kind:
          targetNode.kind === 'branch_fork' ||
          targetNode.kind === 'branch_merge' ||
          targetNode.kind === 'lock_acquire' ||
          targetNode.kind === 'lock_release'
            ? 'sys'
            : 'input',
      });
    },
    [activePlan, client, runPlanCommand],
  );

  const openQuickCreateTab = useCallback(
    (sourceNodeId: PlanNodeId, anchorClient: { readonly x: number; readonly y: number }) => {
      if (!activePlan) return;
      const src = activePlan.nodes.find((n) => n.id === sourceNodeId);
      setQuickCreate({
        open: true,
        mode: 'tab',
        anchorClient,
        sourceNodeId,

        ...(src && src.kind !== 'root'
          ? {
              contextSummaryLabel: `流程前置　${src.title}`,
            }
          : {}),
      });
    },
    [activePlan],
  );

  const openQuickCreateDetached = useCallback(
    (clientX: number, clientY: number, centered = false, initialItemType?: 'wish') => {
      const flowPos = canvasActionsRef.current?.flowPositionFromClient?.(clientX, clientY) ?? {
        x: 200,
        y: 200,
      };
      setQuickCreate({
        open: true,
        mode: 'detached',
        centered,
        ...(initialItemType ? { initialItemType } : {}),
        anchorClient: { x: clientX, y: clientY },
        flowPos,
        contextSummaryLabel: '独立起点（无父节点，不继承其他节点的分支）',
      });
    },
    [],
  );

  const handleExtractMaterial = useCallback(
    async (req: ExtractMaterialRequest): Promise<boolean> => {
      if (!activePlan) return false;
      const origin =
        req.planNodeId ??
        (convModalState.open ? convModalState.planNodeId : plannerDrawerNodeId) ??
        activePlan.nodes.find(
          (n) =>
            (n.kind === 'work' && 'workId' in req && req.workId && n.workId === req.workId) ||
            ('leaseId' in req && req.leaseId && 'leaseId' in n && n.leaseId === req.leaseId),
        )?.id;
      const res = await client.extractPlanMaterial(activePlan.id, {
        ...req,
        ...(origin ? { planNodeId: origin } : {}),
      });
      if (!res.ok) {
        setCanvasOpError({ message: res.error.message || '摘取素材失败', code: res.error.code });
        return false;
      }
      const created = canvasActionsRef.current?.addExtractedMaterial?.(res.value);
      if (!created) {
        setCanvasOpError({ message: '画布尚未就绪，无法放置素材节点' });
        return false;
      }
      return true;
    },
    [activePlan, client, convModalState.open, convModalState.planNodeId, plannerDrawerNodeId],
  );

  const openQuickCreateMultiselect = useCallback(
    (
      selectedNodes: readonly CanvasNode[],
      selectedMaterials: readonly CanvasMaterialNode[],
      anchorClient: { readonly x: number; readonly y: number },
    ) => {
      setQuickCreate({
        open: true,
        mode: 'multiselect',
        flowPos: canvasActionsRef.current?.flowPositionFromClient?.(anchorClient.x, anchorClient.y) ?? {
          x: 160,
          y: 160,
        },
        anchorClient,
        selectedNodes,
        selectedMaterials,
        refs: { nodeIds: selectedNodes.map((n) => n.id), materialIds: selectedMaterials.map((m) => m.id) },
        contextSummaryLabel: '独立创建',
      });
    },
    [],
  );

  const defaultWorkspaceBaseBranch = defaultMountWorkspace?.worktree?.defaultBaseBranch ?? 'main';
  const defaultWorkspaceId = defaultMountWorkspace?.id;
  const conversationWorkspaceId =
    planWorkspaceId ??
    config?.activeWorkspaceId ??
    (config?.workspaces.length === 1 ? config.workspaces[0]?.id : undefined);

  useEffect(() => {
    if (!quickCreate.open || quickCreate.initialItemType === 'branch_fork' || !defaultWorkspaceId) {
      setQuickCreateWorkspaceBranches([]);
      setQuickCreateBranchesLoading(false);
      return;
    }
    let cancelled = false;
    setQuickCreateBranchesLoading(true);
    void client
      .getWorkspaceBranches?.(defaultWorkspaceId)
      ?.then((res) => {
        if (cancelled) return;
        setQuickCreateBranchesLoading(false);
        if (res.ok) {
          setQuickCreateWorkspaceBranches(res.value.branches);
        } else {
          setQuickCreateWorkspaceBranches([]);
        }
      })
      .catch(() => {
        if (cancelled) return;
        setQuickCreateBranchesLoading(false);
        setQuickCreateWorkspaceBranches([]);
      });
    return () => {
      cancelled = true;
    };
  }, [quickCreate.open, quickCreate.initialItemType, defaultWorkspaceId, client]);

  const quickCreateBranchDefaults = useMemo(
    () =>
      resolveQuickCreateBranchDefaults({
        plan: activePlan,
        ...(quickCreate.sourceNodeId ? { sourceNodeId: quickCreate.sourceNodeId } : {}),
        ...(quickCreate.selectedNodes ? { selectedNodes: quickCreate.selectedNodes } : {}),
        leases,
        ...(defaultMountWorkspace ? { workspace: defaultMountWorkspace } : {}),
        defaultWorkspaceBaseBranch,
      }),
    [
      activePlan,
      quickCreate.sourceNodeId,
      quickCreate.selectedNodes,
      leases,
      defaultMountWorkspace,
      defaultWorkspaceBaseBranch,
    ],
  );

  const forkSources = useMemo(
    () => canvasForkSources(activePlan, leases, defaultWorkspaceBaseBranch, defaultWorkspaceId),
    [activePlan, leases, defaultWorkspaceBaseBranch, defaultWorkspaceId],
  );
  const quickCreateBranchOptions = useMemo(
    () =>
      buildSelectableBranchOptions({
        workspaceBranches: quickCreateWorkspaceBranches,
        canvasActiveBranches: quickCreateBranchDefaults.canvasActiveBranches,
        preferredBranch:
          quickCreate.initialItemType === 'branch_merge'
            ? quickCreateBranchDefaults.mergeTargetBranch
            : quickCreateBranchDefaults.forkBaseBranch,
        defaultBranch: defaultWorkspaceBaseBranch,
      }),
    [
      quickCreateWorkspaceBranches,

      quickCreateBranchDefaults.canvasActiveBranches,
      quickCreateBranchDefaults.forkBaseBranch,
      quickCreateBranchDefaults.mergeTargetBranch,
      quickCreate.initialItemType,
      defaultWorkspaceBaseBranch,
    ],
  );

  const handleQuickCreateSubmit = useCallback(
    async (payload: QuickCreateSubmitPayload) => {
      if (!activePlan) return;
      const defaultBase = defaultMountWorkspace?.worktree?.defaultBaseBranch ?? 'main';
      const isTab = quickCreate.mode === 'tab' && quickCreate.sourceNodeId;
      const isMultiselect = quickCreate.mode === 'multiselect';
      const quickDraft = readComposerDraft(quickDraftKey(activePlan.id, quickCreate));
      const finish = (clear?: 'nodes' | 'materials') => {
        if ('prompt' in payload) removeSentDraft(quickDraftKey(activePlan.id, quickCreate), quickDraft);
        // A subscription may show the new node before dispatch and refresh finish.
        // Only the submitting popover owns this cleanup.
        if (quickCreateRef.current !== quickCreate) return;
        setQuickCreate((current) => (current === quickCreate ? { ...current, open: false } : current));
        if (!isMultiselect || !clear) return;
        setMultiSelectedIds([]);
        if (clear === 'materials') canvasActionsRef.current?.clearSidecarSelection?.();
      };
      const srcNodes = quickCreate.selectedNodes ?? [];
      const sourceRefs = quickCreate.refs;
      if (quickCreate.chooseOutput) {
        setCanvasOpError({ message: '请先选择要引用的输出' });
        return;
      }
      if (sourceRefs?.materialIds.length) {
        const saved = await canvasActionsRef.current?.reloadSidecarFromServer?.({
          requireSaved: true,
          materialIds: sourceRefs.materialIds,
        });
        if (!saved) {
          setCanvasOpError({ message: '画布保存失败，请重试' });
          return;
        }
      }
      const images = 'images' in payload ? payload.images : [];
      const estSize = estimatePlanNodeDefaultSize({
        kind: payload.kind === 'assistant' ? 'planner' : payload.kind === 'agent' ? 'run' : payload.kind,
      });
      const rawDesiredPos = quickCreate.flowPos
        ? quickCreate.centered
          ? { x: quickCreate.flowPos.x - estSize.width / 2, y: quickCreate.flowPos.y - estSize.height / 2 }
          : quickCreate.flowPos
        : quickCreate.sourceNodeId
          ? (() => {
              const rect = canvasActionsRef.current?.getNodeRect?.(quickCreate.sourceNodeId);
              if (rect) {
                return {
                  x: rect.x + rect.width + 86,
                  y: Math.round(rect.y + (rect.height - estSize.height) / 2),
                };
              }
              return null;
            })()
          : null;
      const desiredPos =
        rawDesiredPos && canvasActionsRef.current?.findFreePositionNear
          ? canvasActionsRef.current.findFreePositionNear({
              x: rawDesiredPos.x,
              y: rawDesiredPos.y,
              width: estSize.width,
              height: estSize.height,
            })
          : rawDesiredPos;

      if (payload.kind === 'assistant') {
        const mergedGoal = payload.prompt.trim() || '请按所选引用规划任务';
        const ok = await runPlanCommand(
          {
            type: 'plan.branch_add',
            planId: activePlan.id,
            kind: 'planner',
            title: '规划任务',
            goal: mergedGoal,
            draft: false,
            ...(isTab ? { parentNodeId: quickCreate.sourceNodeId! } : { detached: true }),
            ...(sourceRefs ? { sourceRefs } : {}),
            ...(images.length > 0 ? { images } : {}),
          },
          { desiredPos },
        );
        if (ok) finish('materials');
        return;
      }

      if (payload.kind === 'agent') {
        const fallbackTitle =
          quickCreate.selectedMaterials?.find((m) => sourceRefs?.materialIds.includes(m.id))?.title ??
          quickCreate.selectedNodes?.find((n) => sourceRefs?.nodeIds.includes(n.id))?.title ??
          payload.agentLabel;
        const cleanTitle =
          instructionSummary(payload.prompt).replace(/\s+/g, ' ').trim().slice(0, 22) || fallbackTitle;
        const mergedGoal = payload.prompt.trim() || '请处理所选引用';
        const ok = await runPlanCommand(
          {
            type: 'plan.branch_add',
            planId: activePlan.id,
            kind: 'run',
            title: cleanTitle,
            goal: mergedGoal,
            ...(payload.wish ? { wish: payload.wish } : { agentId: asAgentId(payload.agentId) }),
            draft: !!payload.wish || !conversationWorkspaceId,
            ...(isTab ? { parentNodeId: quickCreate.sourceNodeId! } : { detached: true }),
            ...(sourceRefs ? { sourceRefs } : {}),
            ...(images.length > 0 ? { images } : {}),
          },
          {
            desiredPos,
            ...(payload.wish ? { nextModal: 'wish' as const, startWish: !!payload.startWish } : {}),
          },
        );
        if (ok) finish('nodes');
        return;
      }

      if (payload.kind === 'branch_fork') {
        const source = forkSources.find(
          (s) => s.parentNodeId === payload.parentNodeId && s.name === payload.baseBranch,
        );
        if (!source) {
          setCanvasOpError({ message: '分支来源已失效，请重新选择' });
          return;
        }
        const baseBranch = source.name;
        const title = payload.branchName ? `拉出 ${payload.branchName}` : '拉出分支';
        const ok = await runPlanCommand(
          {
            type: 'plan.branch_add',
            planId: activePlan.id,
            kind: 'branch_fork',
            title,
            ...(payload.branchName ? { branchName: payload.branchName } : {}),
            baseBranch,
            targetBranch: baseBranch,
            draft: false,
            ...(source.parentNodeId ? { parentNodeId: source.parentNodeId } : {}),
          },
          { desiredPos },
        );
        if (ok) finish();
        return;
      }

      if (payload.kind === 'lock_acquire') {
        const ok = await runPlanCommand(
          {
            type: 'plan.branch_add',
            planId: activePlan.id,
            kind: 'lock_acquire',
            title: `申请锁: ${payload.lockIds.join(', ')}`.slice(0, 32),
            lockIds: payload.lockIds,
            draft: false,
            ...(isTab ? { parentNodeId: quickCreate.sourceNodeId! } : { detached: true }),
          },
          { desiredPos },
        );
        if (ok) finish();
        return;
      }

      if (payload.kind === 'lock_release') {
        const ok = await runPlanCommand(
          {
            type: 'plan.branch_add',
            planId: activePlan.id,
            kind: 'lock_release',
            title:
              payload.lockIds.length > 0
                ? `释放锁: ${payload.lockIds.join(', ')}`.slice(0, 32)
                : '释放上游资源锁',
            ...(payload.lockIds.length > 0 ? { lockIds: payload.lockIds } : {}),
            draft: false,
            ...(isTab ? { parentNodeId: quickCreate.sourceNodeId! } : { detached: true }),
          },
          { desiredPos },
        );
        if (ok) finish();
        return;
      }

      if (payload.kind === 'branch_merge') {
        const targetBranch = payload.targetBranch || defaultBase;
        const parentNodeIds = isMultiselect
          ? srcNodes.map((n) => n.id)
          : isTab
            ? [quickCreate.sourceNodeId!]
            : [];
        const ok = await runPlanCommand(
          {
            type: 'plan.branch_add',
            planId: activePlan.id,
            kind: 'branch_merge',
            title: `合回 ${targetBranch}`,
            targetBranch,
            landingStyle: payload.landingStyle,
            releaseAfter: payload.releaseAfter,
            draft: true,
            ...(parentNodeIds.length > 0 ? { parentNodeIds } : { detached: true }),
          },
          { desiredPos },
        );
        if (ok) finish('nodes');
      }
    },
    [
      activePlan,
      defaultMountWorkspace?.worktree?.defaultBaseBranch,
      conversationWorkspaceId,
      quickCreate,
      forkSources,
      runPlanCommand,
    ],
  );

  const handleOpenLandingDetails = useCallback(
    (nodeId: PlanNodeId) => {
      if (!activePlan) return;
      setSelectedPlanNodeId(nodeId);
      const targetNode = activePlan.nodes.find((n) => n.id === nodeId);
      if (targetNode?.draft) {
        setPlanModal('draft');
        return;
      }
      setPlanModal('land');
    },
    [activePlan],
  );

  const updatePlanMeta = async (patch: {
    readonly title?: string;
    readonly pinned?: boolean;
    readonly tags?: readonly string[];
  }) => {
    if (!activePlan) return;
    const res = await dispatchResult({
      type: 'plan.update_meta',
      planId: activePlan.id,
      ...patch,
    });
    if (!res.ok) throw new Error(res.error.message);
  };

  const activeWorkTypeName = useMemo(() => {
    if (!activePlan) return null;
    const entry = config?.workTypes?.find((w) => w.id === activePlan.workTypeId);
    return entry?.config?.name ?? activePlan.workTypeId;
  }, [activePlan, config]);

  const graph = canvas.full ?? activePlan;
  const refNodes = graph?.nodes ?? [];
  const refNode = refNodes.find((n) => n.id === refView?.id);
  const draftRefs = quickCreate.refs ?? { nodeIds: [], materialIds: [] };
  async function changeReferences(
    id: PlanNodeId,
    edit: { sourceRefs: PlanNodeSourceRefs } | { undoReferences: string },
  ) {
    if (!activePlan) return false;
    const ok = await runPlanCommand({
      type: 'plan.branch_patch',
      planId: activePlan.id,
      planNodeId: id,
      ...edit,
    });
    if (ok) await canvas.refreshDetails();
    return ok;
  }
  const saveRefs = (id: PlanNodeId, sourceRefs: PlanNodeSourceRefs) => changeReferences(id, { sourceRefs });
  const changeWire = async (from: string, to: PlanNodeId, enabled: boolean) => {
    if (!activePlan) return;
    const current = await client.getPlan(activePlan.id);
    if (!current.ok || activePlanRef.current?.id !== activePlan.id) {
      setCanvasOpError({ message: '无法加载引用，请刷新后重试' });
      return;
    }
    const a = workflowAddress(from),
      b = workflowAddress(to);
    if (a && b && a.owner === b.owner) {
      const owner = current.value.nodes.find((n) => n.id === b.owner);
      const doc = owner?.kind === 'work' && owner.draft && (owner.inlineFlow ?? owner.templateSnapshot);
      if (!doc) {
        setCanvasOpError({ message: '只可修改未执行草稿或待触发接力的引用' });
        return;
      }
      const target = doc.nodes.find((n) => n.id === b.step);
      const source = doc.nodes.find((n) => n.id === a.step);
      if (target?.kind !== 'task' || source?.kind !== 'task') {
        setCanvasOpError({ message: '请在任务节点间引用交付物' });
        return;
      }
      const rows = inputRows(target).filter((r) => r.from === a.step);
      if ((enabled && source.deliverySlots?.length) || (!enabled && rows.length > 1)) {
        handleExpandWork(owner.id, target.id as NodeId);
        return;
      }
      const updated = enabled ? addInput(target, a.step) : rows.reduce(removeInput, target);
      await runPlanCommand({
        type: 'plan.branch_patch',
        planId: activePlan.id,
        planNodeId: owner.id,
        inlineFlow: { ...doc, nodes: doc.nodes.map((n) => (n === target ? updated : n)) },
        expectedSeq: current.value.lastSeq,
      });
      return;
    }
    if (a) from = a.owner;
    if (b) to = b.owner;
    const n = current.value.nodes.find((n) => n.id === to),
      src = current.value.nodes.find((n) => n.id === from);
    if (!(n?.draft || (n?.relay && n.status === 'pending')) || n.inputReceipt) {
      setCanvasOpError({ message: '只可修改未执行草稿的引用' });
      return;
    }
    const legacy = legacySources(n, current.value.nodes, current.value.edges);
    if (legacy.materialIds.length || legacy.nodeIds.length) {
      setRefView({ id: to, reverse: false });
      return;
    }
    if (!enabled && (n.sourceRefs?.slots?.[from]?.length ?? 0) > 1) {
      setRefView({ id: to, reverse: false });
      return;
    }
    if (enabled && n.sourceRefs?.nodeIds.includes(asPlanNodeId(from))) {
      setRefView({ id: to, reverse: false });
      return;
    }
    if (enabled && src && slotsOf(src).length) {
      setRefView({ id: to, reverse: false, initial: from });
      return;
    }
    void saveRefs(to, selectReference(n.sourceRefs, src ? 'node' : 'material', from, enabled));
  };
  const refPanel = (node: CanvasNode, expanded = false) => (
    <NodeReferences
      key={node.id}
      node={node}
      nodes={refNodes}
      materials={canvas.materials}
      expanded={expanded}
      initial={expanded ? refView?.initial : undefined}
      reverse={expanded && !!refView?.reverse}
      legacy={graph ? legacySources(node, refNodes, graph.edges) : undefined}
      onSave={(refs) => saveRefs(node.id, refs)}
      onUndo={(undoReferences) => changeReferences(node.id, { undoReferences })}
      onLocate={(id, mat, round, turnId) => {
        const restore = canvasActionsRef.current?.restoreView?.(id);
        setReturnRef({ id: node.id, ...(restore ? { restore } : {}), ...(round ? { round } : {}) });
        closePanels();
        setRefView((view) => (expanded && view ? { ...view, locating: true } : null));
        setSelectedPlanNodeId(mat ? null : id);
        setFocusTarget({ rfNodeId: id, seq: Date.now() });
        const source = refNodes.find((n) => n.id === id);
        if (turnId && source?.kind === 'run' && source.runId) {
          setConvModalState({ open: true, planNodeId: source.id, directRunId: source.runId });
          setLocateTurn(turnId);
        }
      }}
    />
  );
  const convModalPlanNode = useMemo(() => {
    if (!activePlan || !convModalState.planNodeId) return null;
    return activePlan.nodes.find((n) => n.id === convModalState.planNodeId) ?? null;
  }, [activePlan, convModalState.planNodeId]);

  const draftFlowId =
    selectedPlanNode?.kind === 'work'
      ? (draftFlowEdits[selectedPlanNode.id] ??
        (selectedPlanNode.inlineFlow ? '@local' : (selectedPlanNode.flowId ?? '')))
      : '';
  const proposal = selectedPlanNode?.pendingProposal;
  const draftTemplate = validFlows.find((f) => f.id === draftFlowId);
  const previewFlow = useMemo(
    () => (draftTemplate ? parseFlowDocumentSafe(draftTemplate.rawJson) : null),
    [draftTemplate],
  );
  useEffect(() => {
    if (
      planModal === 'draft' &&
      selectedPlanNode &&
      !selectedPlanNode.draft &&
      !selectedPlanNode.pendingProposal
    )
      handleDoubleClickPlanNode(selectedPlanNode.id);
    if (
      convModalState.open &&
      !convModalState.workId &&
      !convModalState.directRunId &&
      ((selectedPlanNode?.kind === 'work' && selectedPlanNode.workId) ||
        (selectedPlanNode?.kind === 'run' && selectedPlanNode.runId) ||
        selectedPlanNode?.pendingProposal) &&
      convModalState.planNodeId === selectedPlanNode.id
    )
      handleDoubleClickPlanNode(selectedPlanNode.id);
  }, [planModal, convModalState, selectedPlanNode, handleDoubleClickPlanNode]);

  const [hoverRange, setHoverRange] = useState<RedraftPreview | null>(null);
  const [confirmRange, setConfirmRange] = useState<RedraftPreview | null>(null);
  const [draftNotice, setDraftNotice] = useState('');
  useEffect(() => {
    if (!draftNotice) return undefined;
    const timer = window.setTimeout(() => setDraftNotice(''), 3000);
    return () => window.clearTimeout(timer);
  }, [draftNotice]);
  const redraftLock = useRef(false);
  const [redrafting, setRedrafting] = useState(false);
  const [busyNodes, setBusyNodes] = useState<ReadonlySet<PlanNodeId>>(new Set());
  const retryLocks = useRef(new Set<PlanNodeId>());
  async function retry(node: CanvasNode, plannerPrompt?: string) {
    if (!activePlan || retryLocks.current.has(node.id)) return;
    retryLocks.current.add(node.id);
    setBusyNodes(new Set(retryLocks.current));
    try {
      if (
        await runPlanCommand({
          type: 'plan.node_retry',
          ...(plannerPrompt ? { plannerPrompt } : {}),
          planId: activePlan.id,
          planNodeId: node.id,
          seenSeq: activePlan.lastSeq,
        })
      )
        closePanels();
    } finally {
      retryLocks.current.delete(node.id);
      setBusyNodes(new Set(retryLocks.current));
    }
  }
  const branches = useMemo(
    () => new Map(leases.flatMap((l) => (l.branchName ? [[l.id, l.branchName] as const] : []))),
    [leases],
  );

  const drawerRecovery = plannerDrawerNodeId
    ? recoveryFor(activePlan?.recoveries, plannerDrawerNodeId)
    : undefined;
  const recovery = {
    records: activePlan?.recoveries ?? [],
    active: activePlan,
    locks,
    pending: repairBusy,
    confirm: confirmDrafts,
    control: async (record: PlanRecovery, type: RecoveryControl) => {
      if (!activePlan || repairLock.current) return false;
      repairLock.current = true;
      setRepairBusy(true);
      try {
        return await runPlanCommand({
          type,
          planId: activePlan.id,
          recoveryId: record.id,
          seenSeq: activePlan.lastSeq,
        });
      } finally {
        repairLock.current = false;
        setRepairBusy(false);
      }
    },
    retry,
    plan: handleOpenNodeChat,
    details: (node: CanvasNode) => handleDoubleClickPlanNode(node.id),
    busy: busyNodes,
    branches,
    preview: confirmRange?.planId === activePlan?.id ? confirmRange : hoverRange,
  };
  function failureMenu(node: CanvasNode): ContextMenuItem[] {
    if (!hasFailure(node)) return [];
    return [
      {
        kind: 'item',
        id: 'plan-node-retry',
        label: '重试',
        disabled: busyNodes.has(node.id),
        onSelect: () => retry(node),
      },
      {
        kind: 'item',
        id: 'plan-node-repair',
        label: '继续规划',
        disabled: busyNodes.has(node.id),
        onSelect: () => handleOpenNodeChat(node.id),
      },
    ];
  }
  async function applyRedraft(range: RedraftPreview) {
    if (redraftLock.current) return;
    redraftLock.current = true;
    setRedrafting(true);
    try {
      const ok = await runPlanCommand({
        type: 'plan.subgraph_redraft',
        planId: range.planId,
        planNodeId: range.planNodeId,
        seenSeq: range.seenSeq,
        confirmedNodeIds: range.nodeIds,
      });
      if (!ok) await refresh();
      else {
        closePanels();
        setDraftNotice(`已将 ${range.nodeIds.length} 个节点转为草稿，确认后恢复调度`);
      }
    } finally {
      redraftLock.current = false;
      setRedrafting(false);
      setConfirmRange(null);
      setHoverRange(null);
    }
  }
  function redraftMenu(node: CanvasNode): ContextMenuItem[] {
    if (!activePlan) return [];
    if (node.kind === 'root' || node.draft || !['pending', 'waiting'].includes(node.status)) return [];
    const planId = activePlan.id;
    const seenSeq = activePlan.lastSeq;
    const range = canvas.full ? previewPlanRedraft(canvas.full, node.id) : undefined;
    if (range && !range.nodeIds.length) return [];
    return [
      {
        kind: 'item',
        id: 'plan-node-redraft',
        label: '将此节点及下游转为草稿',
        disabled: redrafting,
        onPreview: () => {
          let live = true;
          if (range) setHoverRange(range);
          else
            void client.previewPlanRedraft?.(planId, node.id).then((r) => {
              if (live && r.ok && r.value.seenSeq === seenSeq) setHoverRange(r.value);
            });
          return () => {
            live = false;
            setHoverRange(null);
          };
        },
        onSelect: async () => {
          if (!client.previewPlanRedraft) {
            setCanvasOpError({ message: '请更新客户端以预览草稿范围' });
            return;
          }
          const result = await client.previewPlanRedraft(planId, node.id);
          if (!result.ok) {
            setCanvasOpError({ message: result.error.message });
            await refresh();
            return;
          }
          if (result.value.seenSeq !== seenSeq) {
            setCanvasOpError({ message: '画布已更新，请重新确认影响范围' });
            await refresh();
            return;
          }
          if (activePlanRef.current?.id !== planId) return;
          if (result.value.requiresConfirmation) setConfirmRange(result.value);
          else await applyRedraft(result.value);
        },
      },
    ];
  }

  const convModalWork = useMemo(() => {
    if (!convModalState.workId) return null;
    return (
      workStatesById[convModalState.workId] ?? (activeWork?.id === convModalState.workId ? activeWork : null)
    );
  }, [convModalState.workId, workStatesById, activeWork]);

  const convModalLease = useMemo(() => {
    if (!convModalState.workId) return selectedLease;
    return leases.find((l) => l.owner.kind === 'work' && l.owner.workId === convModalState.workId) ?? null;
  }, [convModalState.workId, leases, selectedLease]);

  // Single selection only. The blackboard handles bulk deletion.
  useEffect(() => {
    if (
      deletion ||
      relayDelete ||
      relayEdit ||
      materialAction ||
      panelOpen ||
      createModalOpen ||
      runFlowModal.open
    )
      return;
    const onKey = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          target.closest('[contenteditable="true"]'))
      ) {
        return;
      }
      if (ev.key === 'Escape') {
        if (
          ev.defaultPrevented ||
          document.querySelector('.rail-drawer,.ns-sidebar-settings-popover,dialog[open],.cm-menu')
        )
          return;
        setSelectedPlanNodeId(null);
        setMultiSelectedIds([]);
        return;
      }
      if ((ev.key === 'Delete' || ev.key === 'Backspace') && activePlan && selectedPlanNodeId) {
        if (ev.defaultPrevented || multiSelectedIds.length > 1) return;
        const targetNode = activePlan.nodes.find((node) => node.id === selectedPlanNodeId);
        const relay = relayDeletion(targetNode, activePlan.lastSeq);
        if (relay) {
          ev.preventDefault();
          setRelayDelete(relay);
          return;
        }
        const planner = targetNode && plannerDeleteTarget(activePlan.id, activePlan.lastSeq, targetNode);
        if (planner) {
          ev.preventDefault();
          setDeletion(planner);
          return;
        }
        if (!targetNode?.draft || targetNode.kind === 'root') return;
        ev.preventDefault();
        if (!confirmDraftRemoval(targetNode, activePlan.nodes)) return;
        setSelectedPlanNodeId(null);
        void runPlanCommand(
          targetNode.kind === 'join'
            ? {
                type: 'plan.join_remove',
                planId: activePlan.id,
                planNodeId: targetNode.id,
                by: 'human',
              }
            : {
                type: 'plan.branch_remove',
                planId: activePlan.id,
                planNodeId: targetNode.id,
                by: 'human',
              },
        );
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    activePlan,
    panelOpen,
    deletion,
    relayDelete,
    relayEdit,
    multiSelectedIds.length,
    materialAction,
    createModalOpen,
    runPlanCommand,
    runFlowModal.open,
    selectedPlanNodeId,
  ]);

  const saveTemplate = async (ids: readonly PlanNodeId[]) => {
    if (!activePlan) return;
    const id = window.prompt('规划模板标识（英文、数字、短横线）')?.trim();
    if (!id) return;
    const name = window.prompt('规划模板名称', id)?.trim();
    if (!name) return;
    try {
      if (validFlows.some((f) => f.id === id)) throw Error('该标识已存在，请换一个标识');
      const latest = await client.getPlan(activePlan.id);
      if (!latest.ok) throw Error(latest.error.message);
      const selected = ids.map(workflowAddress);
      const ownerId = selected[0]?.owner;
      const owner = latest.value.nodes.find((n) => n.id === ownerId);
      const source = owner?.kind === 'work' ? (owner.inlineFlow ?? owner.templateSnapshot) : undefined;
      if (
        selected.some(Boolean) &&
        (!source || selected.some((n) => n?.owner !== ownerId) || source.nodes.length !== new Set(ids).size)
      )
        throw Error('保存带有条件或门禁的流程时，请选择该流程的全部节点');
      const doc = source ? { ...source, id, name } : saveSubPlan(latest.value, id, name, ids);
      const result = await client.putConfig(
        'flows',
        id,
        JSON.stringify(doc, null, 2),
        CONFIG_IF_MATCH_ABSENT,
        planWorkspaceId ? 'workspace' : 'global',
        planWorkspaceId,
      );
      if (!result.ok) throw Error(result.error.message);
      if (ownerId) {
        const layout = canvasActionsRef.current?.templateCanvas?.(ownerId, doc);
        if (layout) {
          const saved = await client.putConfig(
            'flows',
            id + '.canvas',
            layout,
            CONFIG_IF_MATCH_ABSENT,
            planWorkspaceId ? 'workspace' : 'global',
            planWorkspaceId,
          );
          if (!saved.ok) throw Error('模板已保存，布局保存失败。' + saved.error.message);
        }
      }
      await reloadConfig();
      setCanvasOpError(null);
      window.alert('已保存规划模板「' + name + '」');
    } catch (e) {
      setCanvasOpError({ message: String(e) });
    }
  };
  useRegisterContextMenuProvider('runtime-canvas', (req) => {
    if (!activePlan) return null;

    if (req.selectedText.trim() && !req.isEditable && req.target.kind === 'chat-turn') {
      return [
        {
          kind: 'item',
          id: 'selection-to-material',
          label: '将选中文字切出为素材',
          onSelect: () => setMaterialAction({ mode: 'text', initialText: req.selectedText }),
        },
      ];
    }
    if (req.target.kind === 'reference-edge' && !req.target.template) {
      const { from, to } = req.target;
      const node = refNodes.find((n) => n.id === to);
      if (!node) return null;
      return [
        {
          kind: 'item',
          id: 'plan-ref-view',
          label: '查看输入引用',
          onSelect: () => setRefView({ id: node.id, reverse: false }),
        },
        {
          kind: 'item',
          id: 'plan-ref-remove',
          label: '移除引用',
          danger: true,
          disabled: !(node.draft || (node.relay && node.status === 'pending')) || !!node.inputReceipt,
          onSelect: () => void changeWire(from, node.id, false),
        },
      ];
    }
    if (req.target.kind === 'plan-edge') {
      return planEdgeMenu(canvas.projected ?? activePlan, req.target.edgeId, async (edgeId) => {
        await runPlanCommand({ type: 'plan.edge_remove', planId: activePlan.id, edgeId });
      });
    }
    const insertionMenu = (parent?: { id: PlanNodeId; title: string }): ContextMenuItem[] =>
      validFlows.length
        ? [
            {
              kind: 'submenu',
              id: 'insert-template',
              label: '插入规划模板',
              searchable: validFlows.length >= 12,
              children: sortedTemplates(validFlows).map(({ entry, label, badge, section }) => ({
                kind: 'item' as const,
                id: 'insert-template-' + entry.id,
                label,
                badge,
                section,
                subtitle: entry.description,
                onSelect: () => {
                  const doc = parseFlowDocumentSafe(entry.rawJson);
                  if (!doc) {
                    window.alert('规划模板版本或节点无效，请先检查资产');
                    return;
                  }
                  setRunFlowModal({
                    open: true,
                    doc,
                    flowId: entry.id,
                    insert: {
                      planId: activePlan.id,
                      planTitle: activePlan.brief.title,
                      workspaceId: scopedId ?? undefined,
                      etag: entry.etag,
                      layer:
                        entry.layer === 'workspace' ? '工作区' : entry.layer === 'builtin' ? '内置' : '全局',
                      ...(parent ? { parent: { id: parent.id, title: parent.title } } : {}),
                    },
                  });
                },
              })),
            },
          ]
        : [];
    if (req.target.kind === 'plan-pane') {
      const sources = activePlan.nodes.filter(
        (n) =>
          ['run', 'work', 'join', 'planner'].includes(n.kind) &&
          !['completed', 'archived', 'superseded', 'cancelled'].includes(n.status) &&
          (!n.relay || n.status === 'pending') &&
          !activePlan.nodes.some((next) => next.relay?.source === n.id),
      );
      const cx = req.clientX ?? window.innerWidth * 0.42;
      const cy = req.clientY ?? window.innerHeight * 0.42;
      const items: ContextMenuItem[] = [
        {
          kind: 'item',
          id: 'plan-pane-new-chat-node',
          section: '快速创建',
          label: '新建对话',
          onSelect: () => openQuickCreateDetached(cx, cy),
        },
        {
          kind: 'item',
          id: 'plan-pane-new-wish',
          label: '发起许愿',
          onSelect: () => openQuickCreateDetached(cx, cy, false, 'wish'),
        },
        ...insertionMenu(),
        {
          kind: 'submenu',
          id: 'workflow',
          label: '流程编排',
          section: '流程与指令',
          children: [
            {
              kind: 'item',
              id: 'new-inline-workflow',
              subtitle: '打开流程画布，自由编排多步任务',
              label: '新建流程草稿',
              onSelect: newWorkflow,
            },
            {
              kind: 'item',
              id: 'new-decision',
              label: '添加判断节点',
              subtitle: '创建带条件分支的执行与判断流程',
              onSelect: () => {
                const agent = validAgents.find((n) => n.id !== 'studio-guide');
                setFlowEditor({
                  create: true,
                  step: 'check_1',
                  doc: createBlankSubPlan('local-' + Date.now(), '执行与判断', agent?.id, true),
                });
              },
            },
            {
              kind: 'item',
              id: 'new-relay',
              label: '添加接力节点',
              subtitle: '承接上游交付并自动规划下一棒',
              disabled: !sources.length,
              disabledReason: '请先创建可接力的任务，或在已有接力上配置下一棒',
              onSelect: () => {
                const source = sources.find((n) => n.id === selectedPlanNodeId) ?? sources.at(-1);
                if (!source) {
                  setCanvasOpError({ message: '请先创建一个可接力的任务，或在已有接力上配置下一棒' });
                  return;
                }
                closePanels();
                setRelayEdit({ source, choices: sources, existing: undefined, settings: { prompt: '' } });
              },
            },
          ],
        },
        {
          kind: 'submenu',
          id: 'plan-pane-sys-cmds',
          label: '系统指令',
          children: buildQuickCreateMenuEntries([], {
            worktreeEnabled: defaultMountWorkspace?.isolation === 'worktree',
          }).flatMap((entry): ContextMenuItem[] => {
            if (entry.kind !== 'item') return [];
            const initialItemType = entry.itemType;
            if (
              initialItemType !== 'branch_fork' &&
              initialItemType !== 'branch_merge' &&
              initialItemType !== 'lock_acquire' &&
              initialItemType !== 'lock_release'
            )
              return [];
            const lock = initialItemType.startsWith('lock');
            return [
              {
                kind: 'item',
                id: entry.id.replace('qc-', 'plan-pane-'),
                section: lock ? '资源锁' : '分支隔离',
                label: entry.label,
                subtitle: entry.subtitle,
                ...(lock && !isWorkspaceResourceLocksEnabled(defaultMountWorkspace ?? undefined)
                  ? { sectionNote: '当前未启用锁，执行时跳过排队' }
                  : {}),
                ...(entry.disabled
                  ? {
                      disabled: true,
                      disabledReason: '请先在工作区设置中开启 Git 独立工作树',
                    }
                  : {}),
                onSelect: () =>
                  setQuickCreate({
                    open: true,
                    mode: 'detached',
                    anchorClient: { x: cx, y: cy },
                    flowPos: canvasActionsRef.current?.flowPositionFromClient?.(cx, cy) ?? { x: 200, y: 200 },
                    initialItemType,
                  }),
              },
            ];
          }),
        },
        { ...materialMenu(setMaterialAction, { anchor: { x: cx, y: cy } }), section: '素材与标注' },
        {
          kind: 'item',
          id: 'plan-pane-new-annotation',
          label: '新建注释区域',
          onSelect: () => canvasActionsRef.current?.createAnnotationAt?.({ x: cx, y: cy }),
        },
        {
          kind: 'item',
          id: 'plan-pane-undo-bb',
          section: '画布',
          label: '撤销画布操作',
          binding: 'Mod+Z',
          ...(!canvasActionsRef.current?.historyAvailable?.(false)
            ? { disabled: true, disabledReason: '暂无可撤销操作' }
            : {}),
          onSelect: () => canvasActionsRef.current?.undoBlackboard?.(),
        },
        ...(canvasActionsRef.current?.historyAvailable?.(true)
          ? [
              {
                kind: 'item' as const,
                id: 'redo',
                label: '重做画布操作',
                binding: 'Mod+Shift+Z',
                onSelect: () => canvasActionsRef.current?.undoBlackboard?.(true),
              },
            ]
          : []),
        {
          kind: 'item',
          id: 'plan-pane-layout',
          label: '整理布局',
          onSelect: () => canvasActionsRef.current?.layout(),
        },
        {
          kind: 'item',
          id: 'plan-pane-fit',
          label: '适应画布',
          onSelect: () => canvasActionsRef.current?.fitView(),
        },
      ];
      if (historyNodeCount > 0) {
        items.push({
          kind: 'item',
          id: 'plan-pane-toggle-archived',
          label: showArchived ? '隐藏历史节点' : '显示历史节点',
          badge: String(historyNodeCount),
          onSelect: () => setShowArchived((v) => !v),
        });
      }
      return items;
    }

    if (req.target.kind === 'plan-node') {
      const targetNodeId = req.target.nodeId;
      const node = activePlan.nodes.find((n) => n.id === targetNodeId);
      if (!node) return null;
      const relaySource = node.relay ? activePlan.nodes.find((n) => n.id === node.relay?.source) : node;
      const items: ContextMenuItem[] = [
        ...failureMenu(node),
        ...(['run', 'planner', 'work', 'join'].includes(node.kind)
          ? [false, true].map((reverse) => ({
              kind: 'item' as const,
              id: reverse ? 'plan-node-users' : 'plan-node-inputs',
              label: reverse ? '查看被引用' : '输入引用',
              onSelect: () => setRefView({ id: node.id, reverse }),
            }))
          : []),
        ...insertionMenu(node),
        ...(canvasActionsRef.current?.groupActions?.(node.id) ?? []),
        {
          kind: 'item',
          id: 'plan-node-rename',
          label: '重命名',
          binding: 'F2',
          onSelect: () => canvasActionsRef.current?.startRename(node.id),
        },
        ...[false, ...(multiSelectedIds.length ? [true] : [])].map((selected) => ({
          kind: 'item' as const,
          id: 'save-sub-plan-' + selected,
          label: selected ? '选区另存为规划模板' : '整张画布另存为规划模板',
          onSelect: () => saveTemplate(selected ? multiSelectedIds : []),
        })),
        ...(node.relay && relaySource && node.status === 'pending'
          ? [
              {
                kind: 'item' as const,
                id: 'relay-next',
                label: '配置下一棒接力',
                onSelect: () => {
                  const next = activePlan.nodes.find((n) => n.relay?.source === node.id);
                  closePanels();
                  setRelayEdit({
                    source: node,
                    settings: next?.relay?.settings ?? { prompt: '' },
                    existing: next?.id,
                  });
                },
              },
            ]
          : []),
        ...(relaySource &&
        ['run', 'work', 'join', 'planner'].includes(node.kind) &&
        node.status !== 'completed'
          ? [
              {
                kind: 'item' as const,
                id: 'relay-edit',
                label: node.relay ? '编辑接力' : '配置接力',
                onSelect: () => {
                  const relay = node.relay
                    ? node
                    : activePlan.nodes.find((n) => n.relay?.source === relaySource.id);
                  closePanels();
                  setRelayEdit({
                    source: relaySource,
                    settings: relay?.relay?.settings ?? { prompt: '' },
                    existing: relay?.id,
                  });
                },
              },
            ]
          : []),
        ...redraftMenu(node),
        ...(activePlan.nodes.filter((n) => n.kind !== 'root' && multiSelectedIds.includes(n.id)).length >= 2
          ? [
              {
                kind: 'item' as const,
                id: 'group-selection',
                label: '折叠为组',
                onSelect: () => canvasActionsRef.current?.createGroup?.(),
              },
            ]
          : []),
        {
          kind: 'item',
          id: 'plan-node-tab-next',
          label: '添加下游节点',
          binding: 'Tab',
          onSelect: () => {
            const anchor = canvasActionsRef.current?.screenPosForNodeRight?.(node.id) ?? {
              x: req.clientX ?? window.innerWidth * 0.45,
              y: req.clientY ?? window.innerHeight * 0.38,
            };
            openQuickCreateTab(node.id, anchor);
          },
        },
      ];

      const count = deliveryGroups(node).reduce((total, group) => total + group.items.length, 0);
      if (count || ['planner', 'root', 'run', 'work', 'branch_fork'].includes(node.kind))
        items.push(
          materialMenu(
            setMaterialAction,
            { node },
            count ? { count, open: () => setFilesRequest({ node }) } : undefined,
          ),
        );
      if (node.kind === 'planner' && node.status !== 'failed') {
        items.push({
          kind: 'item',
          id: 'plan-node-open-planner',
          label: '打开规划会话',
          onSelect: () => handleOpenNodeChat(node.id),
        });
      }
      if (node.kind === 'branch_fork') {
        items.push({
          kind: 'item',
          id: 'plan-node-open-fork',
          label: '查看分支详情',
          onSelect: () => {
            setSelectedPlanNodeId(node.id);
            setPlanModal('branch_fork');
          },
        });
      }
      if (node.kind === 'branch_merge' && !node.draft) {
        items.push({
          kind: 'item',
          id: 'plan-node-open-merge',
          label: '查看合回详情',
          onSelect: () => handleOpenLandingDetails(node.id),
        });
      }

      if (node.draft || node.pendingProposal) {
        items.push({
          kind: 'item',
          id: 'plan-node-edit-draft',
          label: '编辑草稿',
          onSelect: () => {
            setSelectedPlanNodeId(node.id);
            setPlanModal('draft');
          },
        });
      }
      if (node.draft && !planEnded) {
        items.push(
          {
            kind: 'item',
            id: 'plan-node-confirm-draft',
            label:
              node.id === templateFocus ? '核对任务输入' : node.repairId ? '确认整组修复草稿' : '确认草稿',
            onSelect: () => {
              if (node.id === templateFocus) return handleExpandWork(node.id);
              void confirmDrafts([node.id]);
            },
          },
          {
            kind: 'item',
            id: 'plan-node-delete-draft',
            label: '删除草稿',
            danger: true,
            onSelect: () => {
              if (!confirmDraftRemoval(node, activePlan.nodes)) return;
              void runPlanCommand(
                node.kind === 'join'
                  ? {
                      type: 'plan.join_remove',
                      planId: activePlan.id,
                      planNodeId: node.id,
                      by: 'human',
                    }
                  : {
                      type: 'plan.branch_remove',
                      planId: activePlan.id,
                      planNodeId: node.id,
                      by: 'human',
                    },
              );
            },
          },
        );
      }

      if (node.kind === 'wait') {
        items.push({
          kind: 'item',
          id: 'plan-node-edit-wait',
          label: '投喂 / 配置等待',
          onSelect: () => {
            setSelectedPlanNodeId(node.id);
            setPlanModal('wait');
          },
        });
      }
      if (node.kind === 'join') {
        items.push({
          kind: 'item',
          id: 'plan-node-edit-join',
          label: '编辑依赖',
          onSelect: () => {
            setSelectedPlanNodeId(node.id);
            setPlanModal('join');
          },
        });
        if (node.status !== 'completed')
          items.push({
            kind: 'item',
            id: 'plan-node-remove-join',
            label: '拆除汇合点',
            danger: true,
            onSelect: () => {
              void runPlanCommand({
                type: 'plan.join_remove',
                planId: activePlan.id,
                planNodeId: node.id,
                by: 'human',
              });
            },
          });
      }
      if (node.kind === 'land' && !node.draft) {
        items.push({
          kind: 'item',
          id: 'plan-node-open-land',
          label: '查看合入详情',
          onSelect: () => handleOpenLandingDetails(node.id),
        });
      }
      if (node.wish || node.wishPreview)
        items.push({
          kind: 'item',
          id: 'plan-node-open-wish',
          label: '查看许愿详情',
          onSelect: () => handleDoubleClickPlanNode(node.id),
        });
      if (node.kind === 'work' || (node.kind === 'run' && node.runId)) {
        items.push({
          kind: 'item',
          id: 'plan-node-open-conv',
          label: '查看对话',
          onSelect: () => handleDoubleClickPlanNode(node.id),
        });
      }
      if (
        !(node.draft && !planEnded && node.id === templateFocus) &&
        node.kind === 'work' &&
        (!node.draft || Boolean(node.flowId || node.inlineFlow || node.workId))
      ) {
        items.push({
          kind: 'item',
          id: 'plan-node-open-flow',
          label: node.draft ? '任务输入' : '查看执行详情',
          onSelect: () => handleExpandWork(node.id),
        });
      }
      if (node.kind === 'work' && node.workId) {
        items.push({
          kind: 'item',
          id: 'plan-node-open-diff',
          label: '分支 Diff',
          onSelect: () => openWorkNodeModal(node.id, node.workId, null, 'diff'),
        });
      }
      if ((node.kind === 'work' || node.kind === 'run') && node.status === 'completed') {
        items.push({
          kind: 'item',
          id: 'plan-node-repeat',
          label: '重新执行（创建草稿）',
          onSelect: async () => {
            const latest = await client.getPlan(activePlan.id);
            if (!latest.ok || activePlanRef.current?.id !== activePlan.id) return;
            const source = latest.value.nodes.find((n) => n.id === node.id);
            if (!source || (source.kind !== 'work' && source.kind !== 'run')) return;
            if (source.wish) {
              await runPlanCommand(repeatWish(source, activePlan.id));
              return;
            }
            const { pins: _pins, ...refs } = source.sourceRefs ?? { materialIds: [], nodeIds: [] };
            const parents = latest.value.edges
              .filter((e) => e.to === source.id && e.kind !== 'input')
              .map((e) => e.from);
            await runPlanCommand({
              type: 'plan.branch_add',
              planId: activePlan.id,
              repeatOf: source.id,
              kind: source.kind,
              title: source.title,
              goal: source.goal ?? source.title,
              draft: true,
              sourceRefs: refs,
              ...(parents.length ? { parentNodeIds: parents } : { detached: true }),
              ...(source.agentId ? { agentId: source.agentId } : {}),
              ...(source.initialImages?.length ? { images: source.initialImages } : {}),
              ...(source.workspaceId ? { workspaceId: source.workspaceId } : {}),
              ...(source.kind === 'work'
                ? {
                    ...(source.flowId ? { flowId: source.flowId } : {}),
                    ...(source.flowInput ? { flowInput: source.flowInput } : {}),
                    ...(source.inlineFlow ? { inlineFlow: source.inlineFlow } : {}),
                    ...(source.includeGate !== undefined ? { includeGate: source.includeGate } : {}),
                  }
                : {}),
            });
          },
        });
        items.push({
          kind: 'item',
          id: 'plan-node-review',
          label: '基于原始需求独立验收',
          onSelect: () => {
            const reviewer = canvasConfig?.agents.find(
              (a) => a.status === 'valid' && String(a.id) === 'ns-regression',
            );
            void runPlanCommand({
              type: 'plan.branch_add',
              planId: activePlan.id,
              kind: 'work',
              title: '独立验收 · ' + node.title,
              goal: '逐条读取引用的原始需求与参考图，在本次交付版本上独立复验。给出每项操作、预期、实际与可复查证据，缺少证据时标明未通过，不自行修复或发布。',
              parentNodeId: node.id,
              sourceRefs: {
                nodeIds: [node.id],
                materialIds: [],
                review: true,
                reviewSources: { delivery: node.id },
              },
              draft: true,
              includeGate: true,
              ...(reviewer ? { agentId: reviewer.id } : {}),
            });
          },
        });
      }
      const relay = relayDeletion(node, activePlan.lastSeq);
      if (relay) {
        items.push({
          kind: 'item',
          id: 'relay-delete',
          label: '删除接力',
          danger: true,
          onSelect: () => setRelayDelete(relay),
        });
      }
      const planner = plannerDeleteTarget(activePlan.id, activePlan.lastSeq, node);
      if (planner) {
        items.push({
          kind: 'item',
          id: 'plan-node-delete-planner',
          label: '删除规划任务',
          danger: true,
          onSelect: () => setDeletion(planner),
        });
      }
      const deleteItem = completedDeleteItem(client, activePlan.id, node, setDeletion);
      if (deleteItem) items.push(deleteItem);
      return nodeMenu(items);
    }

    if (req.target.kind === 'bb-material') {
      const { materialId } = req.target;
      return [
        {
          kind: 'item',
          id: 'bb-material-rename',
          label: '重命名',
          binding: 'F2',
          onSelect: () => canvasActionsRef.current?.startRename(materialId),
        },
        {
          kind: 'item',
          id: 'bb-material-derive-node',
          label: '基于此素材创建节点',
          onSelect: () => {
            const material = canvasActionsRef.current?.getMaterialById?.(materialId);
            if (!material) return;
            openQuickCreateMultiselect([], [material], {
              x: req.clientX ?? window.innerWidth * 0.45,
              y: req.clientY ?? window.innerHeight * 0.4,
            });
          },
        },
        { kind: 'separator', id: 'bb-material-sep-del' },
        {
          kind: 'item',
          id: 'bb-material-delete',
          label: '删除素材',
          danger: true,
          onSelect: () => canvasActionsRef.current?.deleteSidecarByIds?.([materialId]),
        },
      ];
    }

    if (req.target.kind === 'bb-annotation') {
      const { annotationId } = req.target;
      return [
        {
          kind: 'submenu',
          id: 'bb-annotation-color',
          label: '切换颜色',
          children: ANNOTATION_PALETTE.map((c) => ({
            kind: 'item' as const,
            id: `bb-annotation-color-${c.value}`,
            label: c.label,
            swatch: c.value,
            checked: canvasActionsRef.current?.annotationColor?.(annotationId) === c.value,
            onSelect: () =>
              canvasActionsRef.current?.updateAnnotationById?.(annotationId, { color: c.value }),
          })),
        },
        { kind: 'separator', id: 'bb-annotation-sep-del' },
        {
          kind: 'item',
          id: 'bb-annotation-delete',
          label: '删除注释区域',
          danger: true,
          onSelect: () => canvasActionsRef.current?.deleteSidecarByIds?.([annotationId]),
        },
      ];
    }

    if (req.target.kind === 'plan-subnode') {
      const { planNodeId, nodeId, workId } = req.target;
      const ws = workId ? workStatesById[workId] : undefined;
      const planNode = ws?.plan.nodes.find((n) => n.id === nodeId);
      const runtimeNode = ws?.nodes[nodeId as NodeId];
      const items: ContextMenuItem[] = [
        {
          kind: 'item',
          id: 'plan-subnode-open-conv',
          label: '查看步骤对话',
          onSelect: () => {
            openWorkNodeModal(
              asPlanNodeId(planNodeId),
              workId ? asWorkId(workId) : undefined,
              nodeId,
              'conversation',
            );
          },
        },
      ];
      const parent = activePlan.nodes.find((n) => n.id === planNodeId);
      if (parent) items.push(materialMenu(setMaterialAction, { node: parent, step: nodeId }));
      if (!planEnded && planNode?.kind === 'gate' && runtimeNode?.status === 'awaiting' && ws) {
        items.push({
          kind: 'item',
          id: 'plan-subnode-approve-gate',
          label: '批准通过',
          onSelect: () => {
            void handleApproveSubGate(ws.id, nodeId, runtimeNode.attempt);
          },
        });
      }
      return items;
    }

    return null;
  });

  if (!activePlan && activePlanId)
    return (
      <div className="empty-state-box" role="status">
        {canvas.error ? (
          <button type="button" onClick={canvas.retry}>
            画布加载失败，重试
          </button>
        ) : (
          '正在加载画布…'
        )}
      </div>
    );
  if (!activePlan) {
    return (
      <div className="canvas-shell-unified" data-testid="runtime-canvas-shell">
        <div className="empty-state-box" style={{ margin: 'auto', maxWidth: 520 }}>
          <strong>尚未选择规划图</strong>
          {canvasOpError && <span role="alert">{canvasOpError.message}</span>}
          <p className="muted" style={{ margin: '6px 0 12px' }}>
            可从侧栏点击「新建规划」进入画布，或直接用示例模板创建工作和汇合节点。
          </p>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn-amber-solid"
              disabled={busySeed}
              onClick={() => void handleSeedFromCanvas()}
            >
              {busySeed ? '正在创建…' : '创建自举示例'}
            </button>
            <button type="button" onClick={() => setCreateModalOpen(true)}>
              + 新建规划图
            </button>
            <select
              disabled={busySeed}
              aria-label="从模板新建规划"
              data-testid="template-plan-select"
              value=""
              onChange={(e) => void handleTemplateSelect(e.target.value)}
            >
              <option value="">+ 模板...</option>
              {WEB_DOGFOOD_TEMPLATES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.id === 'self/fix-bug'
                    ? '修复单个问题'
                    : t.id === 'self/feat-slice'
                      ? '开发一项功能'
                      : '分批审查整改'}
                </option>
              ))}
            </select>
          </div>
        </div>
        <CreatePlanModal
          open={createModalOpen}
          onClose={() => setCreateModalOpen(false)}
          onCreated={(cid) => {
            openPlan(cid);
          }}
        />
      </div>
    );
  }

  const readOnly = planMeta?.importedMode === 'feedback' || !!document.documentElement.dataset['snapshot'];
  const branchRoute = planLease && (
    <BranchStatusBar
      routeOnly
      workspace={defaultMountWorkspace}
      lease={planLease}
      onBranchChanged={(lid) => {
        if (lid) selectLease(lid);
      }}
    />
  );
  const gateControls = activePendingGate && (
    <>
      {pendingGates.length > 1 && (
        <div className="row" style={{ gap: 4 }}>
          <button
            type="button"
            data-keep-open=""
            title="上一项"
            aria-label="上一项"
            data-testid="pending-gate-prev-btn"
            onClick={() => {
              const prevIdx = (activePendingGateIndex - 1 + pendingGates.length) % pendingGates.length;
              const prevGate = pendingGates[prevIdx];
              if (prevGate) setSelectedPendingGateKey(`${prevGate.planNodeId}::${prevGate.nodeId}`);
            }}
          >
            <HudIcon name="prev" />
          </button>
          <span className="muted mono" style={{ fontSize: 11.5 }}>
            {activePendingGateIndex + 1}/{pendingGates.length}
          </span>
          <button
            type="button"
            data-keep-open=""
            title="下一项"
            aria-label="下一项"
            data-testid="pending-gate-next-btn"
            onClick={() => {
              const nextIdx = (activePendingGateIndex + 1) % pendingGates.length;
              const nextGate = pendingGates[nextIdx];
              if (nextGate) setSelectedPendingGateKey(`${nextGate.planNodeId}::${nextGate.nodeId}`);
            }}
          >
            <HudIcon name="next" />
          </button>
        </div>
      )}
      <button
        type="button"
        title="定位到节点"
        aria-label="定位到节点"
        data-testid="pending-gate-locate-btn"
        onClick={() => handleLocatePendingGate(activePendingGate)}
      >
        <HudIcon name="locate" />
      </button>
    </>
  );
  const approveAction = activePendingGate && (
    <button
      type="button"
      className="primary"
      data-testid="pending-gate-approve-btn"
      onClick={() =>
        openWorkNodeModal(
          activePendingGate.planNodeId,
          activePendingGate.workId,
          activePendingGate.nodeId,
          'conversation',
        )
      }
    >
      去审批
    </button>
  );
  const draftAction = (
    <>
      {!planEnded && !templateDraft && draftNodes.length > 0 && (
        <button
          type="button"
          className={activePendingGate ? 'hud-draft' : 'primary confirm-run-btn'}
          data-testid="confirm-all-drafts-btn"
          disabled={repairBusy}
          onClick={() => void handleConfirmAllDrafts()}
        >
          <span>
            {activePlan.repairs?.length
              ? '确认修复草稿并继续'
              : draftNodes.some((n) => n.relayOwner)
                ? '核对草稿'
                : '确认草稿'}
          </span>
        </button>
      )}
    </>
  );
  return (
    <div
      className="canvas-shell-unified"
      data-testid="runtime-canvas-shell"
      role="application"
      aria-label="规划画布"
      onDragOver={(e) => {
        if (e.defaultPrevented) {
          setDraggingFiles(false);
          return;
        }
        if (!materialAction && e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDraggingFiles(true);
        }
      }}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget))
          setDraggingFiles(false);
      }}
      onDrop={(e) => {
        setDraggingFiles(false);
        if (e.defaultPrevented || !e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        if (materialAction || !e.dataTransfer.files.length) return;
        const files = Array.from(e.dataTransfer.files);
        setMaterialAction({
          mode: files.every((f) => f.type.startsWith('image/')) ? 'image' : 'files',
          files,
          anchor: { x: e.clientX, y: e.clientY },
        });
      }}
    >
      {relayEdit && (
        <CanvasPanel
          testId="relay-editor"
          label={'接力 · ' + relayEdit.source.title}
          onClose={() => setRelayEdit(null)}
        >
          <div className="plan-editor-modal-body col" style={{ gap: 16 }}>
            {relayEdit.choices && (
              <label className="col">
                上一棒
                <select
                  value={relayEdit.source.id}
                  onChange={(event) => {
                    const source = relayEdit.choices?.find((n) => n.id === event.target.value);
                    if (source) setRelayEdit({ ...relayEdit, source });
                  }}
                >
                  {relayEdit.choices.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {canvasOpError && <span role="alert">{canvasOpError.message}</span>}
            <RelayFields
              value={relayEdit.settings}
              assets={canvasConfig?.assets ?? []}
              onChange={(settings) => setRelayEdit({ ...relayEdit, settings })}
            />

            <div className="row" style={{ gap: 8 }}>
              {editedRelayRemoval && (
                <button type="button" onClick={() => setRelayDelete(editedRelayRemoval)}>
                  关闭接力
                </button>
              )}
              <button type="button" onClick={() => setRelayEdit(null)}>
                取消
              </button>
              <button
                type="button"
                className="primary"
                disabled={invalidInstruction(
                  relayInstruction(relayEdit.settings),
                  canvasConfig?.assets ?? [],
                )}
                onClick={async () => {
                  if (
                    await runPlanCommand({
                      type: 'plan.branch_patch',
                      planId: activePlan.id,
                      planNodeId: relayEdit.source.id,
                      relay: relayEdit.settings,
                    })
                  )
                    setRelayEdit(null);
                }}
              >
                保存接力
              </button>
            </div>
          </div>
        </CanvasPanel>
      )}
      {filesRequest && (
        <DeliveryDialog
          node={filesRequest.node}
          selection={filesRequest.selection}
          onClose={() => setFilesRequest(null)}
          onSave={(drafts, derive) => {
            const materials = canvasActionsRef.current?.addExtractedMaterials?.(drafts, filesRequest.node.id);
            if (!materials?.length) throw Error('画布尚未就绪');
            setFilesRequest(null);
            if (derive)
              openQuickCreateMultiselect([], materials, {
                x: window.innerWidth * 0.5,
                y: window.innerHeight * 0.4,
              });
          }}
        />
      )}
      {materialAction && (
        <MaterialDialog
          key={activePlan.id}
          planId={activePlan.id}
          workspaceId={defaultWorkspaceId}
          allMaterials={canvasActionsRef.current?.getMaterials?.() ?? []}
          planNodes={activePlan.nodes}
          action={materialAction}
          onClose={() => setMaterialAction(null)}
          onLocate={(target) => {
            setMaterialAction(null);
            if (target.kind === 'material') {
              const targetMat = canvasActionsRef.current?.getMaterialById?.(target.id);
              if (!targetMat) {
                setCanvasOpError({ message: '原素材已移除，素材快照仍可使用' });
                return;
              }
              setFocusTarget({ rfNodeId: target.id, seq: Date.now() });
              return;
            }
            const id = target.id;
            const src = materialAction.material?.source;
            const parent = activePlan.nodes.find((n) => n.id === id);
            if (!parent) {
              setCanvasOpError({ message: '来源已移除，素材快照仍可使用' });
              return;
            }
            if (src?.kind === 'turn' && parent.kind === 'work') {
              setConvModalState({
                open: true,
                planNodeId: parent.id,
                directRunId: src.runId,
                initialTab: 'conversation',
              });
            } else handleDoubleClickPlanNode(asPlanNodeId(id));
            if (src?.kind === 'turn') {
              const focus = () => {
                const button = document.querySelector(
                  `[data-testid="conv-copy-turn-${CSS.escape(src.turnId)}"]`,
                );
                if (!button) return false;
                button.closest('.ns-conv-assistant')?.scrollIntoView({ block: 'center' });
                return true;
              };
              const observer = new MutationObserver(() => {
                if (focus()) observer.disconnect();
              });
              observer.observe(document.body, { childList: true, subtree: true });
              window.setTimeout(() => observer.disconnect(), 3000);
            }
          }}
          onDerive={(m) => {
            setMaterialAction(null);
            openQuickCreateMultiselect([], [m], { x: window.innerWidth / 2, y: window.innerHeight / 2 });
          }}
          onEditMaterial={async (options) => {
            const api = canvasActionsRef.current;
            const id = materialAction.material?.id;
            if (!id || !api?.editMaterial) throw Error('画布尚未就绪');
            const syncMaterial = () => {
              const material = api.getMaterialById?.(id);
              if (material) {
                setMaterialAction((current) =>
                  current && current.material?.id === id ? { ...current, material } : current,
                );
              }
            };
            const pending = api.editMaterial(id, options);
            syncMaterial();
            try {
              return await pending;
            } finally {
              syncMaterial();
            }
          }}
          onSave={(draft) => {
            const api = canvasActionsRef.current;
            const anchor = draft.source.planNodeId
              ? api?.screenPosForNodeRight?.(draft.source.planNodeId)
              : materialAction.anchor;
            if (!api?.addExtractedMaterial?.(draft, anchor)) throw Error('画布尚未就绪');
            setMaterialAction(null);
          }}
        />
      )}

      <header
        ref={hudRef}
        data-small={hudWidth < 400 ? '' : undefined}
        key={`header-${activePlan.id}`}
        className="hud-header"
        data-testid="plan-header"
      >
        <div className="hud-island hud-identity">
          <button
            type="button"
            aria-label="规划设置"
            aria-expanded={planModal === 'settings'}
            data-testid="plan-settings-btn"
            title={`规划执行设置与提示词（${activeWorkTypeName}）`}
            onClick={() => setPlanModal('settings')}
          >
            <HudIcon name="settings" />
          </button>
          {activePlan.pinned && (
            <button
              type="button"
              disabled={readOnly}
              aria-pressed="true"
              title={readOnly ? '持续关注' : '取消持续关注'}
              onClick={() => void updateMetaSafe(() => updatePlanMeta({ pinned: false }))}
            >
              <HudIcon name="pin" />
            </button>
          )}
          <InlineTitleEditor
            title={activePlan.brief.title}
            editing={editingTitle}
            onEditingChange={setEditingTitle}
            showEditButton={false}
            doubleClickEdit={!readOnly}
            onSave={(title) => updatePlanMeta({ title })}
            testIdPrefix="stage-plan-title"
          />
          {(planMeta?.importedMode === 'feedback' ||
            activePlan.status === 'cancelled' ||
            document.documentElement.dataset['snapshot']) && (
            <small>{activePlan.status === 'cancelled' ? '已取消' : '只读'}</small>
          )}
          <HudMenu label="规划菜单" trigger={null} testId="plan-menu-btn">
            {!readOnly && (
              <>
                <button type="button" onClick={() => setEditingTitle(true)}>
                  <HudIcon name="rename" />
                  重命名
                </button>
                <button
                  type="button"
                  data-testid="stage-plan-pin-btn"
                  onClick={() => void updateMetaSafe(() => updatePlanMeta({ pinned: !activePlan.pinned }))}
                >
                  <HudIcon name="pin" />
                  {activePlan.pinned ? '取消持续关注' : '持续关注'}
                </button>
                <button type="button" onClick={() => setTagsOpen(true)}>
                  <HudIcon name="tag" />
                  管理标签
                </button>
                <hr />
              </>
            )}
            <button type="button" onClick={() => setPlanModal('settings')}>
              <HudIcon name="settings" />
              执行设置与提示词
            </button>
            {(planLease || planMountedLeases.length > 0) && (
              <button
                type="button"
                data-testid="plan-open-leases-btn"
                onClick={() => {
                  if (planLease) selectLease(planLease.id);
                  else if (planMountedLeases[0]) selectLease(planMountedLeases[0].id);
                  setPlanModal('leases');
                }}
              >
                <HudIcon name="branch" />
                分支对比与合并 <small>{planMountedLeases.length + (planLease ? 1 : 0)}</small>
              </button>
            )}
            {hudWidth < 1120 && branchRoute}
            {!document.documentElement.dataset['snapshot'] && (
              <>
                {!readOnly && (
                  <button type="button" onClick={() => openTransfer(activePlan.id)}>
                    <HudIcon name="export" />
                    导出规划
                  </button>
                )}
                {planMeta?.importedMode && (
                  <button type="button" onClick={() => openTransfer(activePlan.id, true)}>
                    <HudIcon name="history" />
                    {planMeta.importedMode === 'feedback' ? '冻结现场 · 回放' : '分享记录'}
                  </button>
                )}
              </>
            )}
            {planMeta && !readOnly && !snapshotError && canFinish(planMeta) && (
              <>
                <hr />
                <button type="button" onClick={() => setFinishing(planMeta)}>
                  <HudIcon name="done" />
                  标记完成
                </button>
              </>
            )}
            {boundWorkspace && (
              <div className="hud-path" title={boundWorkspace.rootPath}>
                <span>工作区 · {getWorkspaceDisplayName(boundWorkspace)}</span>
                <code>{boundWorkspace.rootPath}</code>
              </div>
            )}
          </HudMenu>
          {!readOnly && (
            <TagPickerPopover
              tags={activePlan.tags ?? []}
              allTags={allTags}
              testId="stage-plan-tags"
              open={tagsOpen}
              onOpenChange={setTagsOpen}
              hideTrigger={!activePlan.tags?.length || hudWidth < 760 || editingTitle}
              triggerTitle={activePlan.tags?.join('、') || '管理标签'}
              triggerLabel={
                (activePlan.tags?.[0] ?? '') +
                ((activePlan.tags?.length ?? 0) > 1 ? ' +' + ((activePlan.tags?.length ?? 0) - 1) : '')
              }
              onChangeTags={(tags) => updatePlanMeta({ tags })}
            />
          )}
          {boundWorkspace &&
            boundWorkspace.id !== (activeWorkspaceId ?? config?.activeWorkspaceId) &&
            hudWidth >= 960 &&
            !editingTitle && (
              <span className="hud-workspace" title={boundWorkspace.rootPath}>
                {getWorkspaceDisplayName(boundWorkspace)}
              </span>
            )}
          <UsageMetricPill
            hud
            usage={planMeta?.usage}
            activeDurationMs={planMeta?.activeDurationMs}
            timing={activePlan.timing ?? planMeta?.timing}
            testId="stage-plan-usage"
          />
          {hudWidth >= 1120 && branchRoute}
        </div>
        <div className="hud-island hud-team">
          <button
            type="button"
            aria-label="规划助理"
            title="规划助理"
            aria-expanded={planChatOpen}
            data-testid="plan-assistant-btn"
            onClick={planChatOpen ? closePanels : openAssistant}
          >
            <HudIcon name="assistant" />
            <span>规划助理</span>
          </button>
          {(() => {
            const engLeaseCount = planMountedLeases.length + (planLease ? 1 : 0);
            const hasLeaseAlert = [...(planLease ? [planLease] : []), ...planMountedLeases].some(
              (l) => l.status === 'conflict' || l.status === 'blocked',
            );
            const activeLockCount = workspaceLockBuckets(locks, defaultMountWorkspace ?? undefined).filter(
              (bucket) => bucket.holders.length > 0 || bucket.waiters.length > 0,
            ).length;
            return (
              <button
                type="button"
                data-testid="canvas-engineering-status-btn"
                aria-expanded={engineeringStatusOpen}
                data-alert={hasLeaseAlert}
                aria-label="工程状态"
                title={`工程状态 · ${engLeaseCount} 分支 · ${activeLockCount} 锁${hasLeaseAlert ? ' · 分支异常' : ''}`}
                onClick={() => setEngineeringStatusOpen(true)}
              >
                <HudIcon name="branch" />
                <span>工程状态</span>
                {hasLeaseAlert && <b>!</b>}
                <span className="plan-engineering-count">
                  {engLeaseCount > 0 ? ` · ${engLeaseCount} 分支` : ''}
                  {activeLockCount > 0 ? ` · ${activeLockCount} 锁` : ''}
                </span>
              </button>
            );
          })()}
        </div>
      </header>

      {finishing && finishing.id === activePlan.id && <FinishDialog target={finishing} close={closeFinish} />}
      {/* Main Split: Canvas Left + Resizable Assistant Panel Right */}

      <div className="canvas-body-split" ref={splitContainerRef}>
        <section className="canvas-pane-center">
          {currentCatalog?.error && (
            <div role="alert" className="pill red">
              {currentCatalog.error}
            </div>
          )}
          {canvasOpError && (
            <div className="canvas-op-error-banner" data-testid="canvas-op-error">
              <span>{canvasOpError.message}</span>
              <div className="row" style={{ gap: 6 }}>
                {canvasOpError.code === 'PLAN_BRANCH_REFERENCED' && canvasOpError.nodeId && (
                  <button
                    type="button"
                    className="btn-amber-solid"
                    data-testid="detach-and-remove-btn"
                    onClick={() =>
                      void runPlanCommand({
                        type: 'plan.branch_remove',
                        planId: activePlan.id,
                        planNodeId: canvasOpError.nodeId!,
                        detachFromJoins: true,
                      })
                    }
                  >
                    从汇合点解绑并删除
                  </button>
                )}
                <button type="button" onClick={() => setCanvasOpError(null)}>
                  关闭
                </button>
              </div>
            </div>
          )}

          <div className="canvas-stage-viewport">
            {draggingFiles && (
              <div role="status" className="canvas-drop-hint">
                松开鼠标以添加为画布素材
              </div>
            )}
            {draftNotice && (
              <div className="draft-notice" role="status">
                {draftNotice}
              </div>
            )}
            {leaving && (
              <dialog
                className="card"
                style={{ margin: 'auto', color: 'var(--text)' }}
                ref={(el) => {
                  if (el && !el.open) el.showModal();
                }}
                onCancel={() => setLeaving(undefined)}
              >
                <strong>有未保存修改</strong>
                <div className="row" style={{ flexWrap: 'wrap' }}>
                  <button type="button" onClick={() => setLeaving(undefined)}>
                    继续编辑
                  </button>
                  {['放弃修改', '保存并离开'].map((label, i) => (
                    <button
                      key={label}
                      type="button"
                      disabled={detailBusy || (!!i && !detail?.value.prompt.trim())}
                      onClick={async () => {
                        if (i && !(await saveDetail())) {
                          setLeaving(undefined);
                          return;
                        }
                        setLeaving(undefined);
                        setDetail(undefined);
                        setReturnTo(undefined);
                        setDetailMessage('');
                        setDetailSaved(undefined);
                        if (leaving.id) handleDoubleClickPlanNode(asPlanNodeId(leaving.id));
                        else closePanels();
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </dialog>
            )}
            {review && (
              <dialog
                className="card"
                style={{ margin: 'auto', color: 'var(--text)' }}
                ref={(el) => {
                  if (el && !el.open) el.showModal();
                }}
                onCancel={(e) => {
                  e.preventDefault();
                  if (!reviewBusy) setReview(undefined);
                }}
              >
                <div className="col" style={{ gap: 10 }}>
                  <strong>
                    核对草稿 · 已选 {review.length} / {draftNodes.length}
                  </strong>
                  {draftNodes.map((n) => (
                    <label key={n.id}>
                      <input
                        type="checkbox"
                        disabled={reviewBusy}
                        checked={review.includes(n.id)}
                        onChange={(e) =>
                          setReview(e.target.checked ? [...review, n.id] : review.filter((x) => x !== n.id))
                        }
                      />
                      {n.title} · {n.goal} · {n.agentId ?? '沿用配置'}
                      {n.relayOwner && (
                        <small>
                          {' '}
                          · 来自{activePlan.nodes.find((x) => x.id === n.relayOwner)?.title ?? '接力规划'}
                        </small>
                      )}
                    </label>
                  ))}
                  <small>
                    仅确认所选项，依赖就绪后执行，审批仍需单独处理。未选 {draftNodes.length - review.length}{' '}
                    项保持草稿。
                  </small>
                  {reviewError && <span role="alert">{reviewError}</span>}
                  <button type="button" disabled={reviewBusy} onClick={() => setReview(undefined)}>
                    取消
                  </button>
                  <button
                    type="button"
                    disabled={!review.length || repairBusy || reviewBusy}
                    onClick={async () => {
                      setReviewBusy(true);
                      try {
                        if (await confirmDrafts(review, reviewSeq.current)) setReview(undefined);
                        else setReviewError('本次未执行，请取消后重新核对规划和引用。');
                      } finally {
                        setReviewBusy(false);
                      }
                    }}
                  >
                    确认所选并执行
                  </button>
                </div>
              </dialog>
            )}
            {relayDelete && (
              <RelayDeleteDialog
                plan={canvas.full}
                loadFailed={canvas.inspectError}
                retry={canvas.retry}
                request={relayDelete}
                cancel={cancelDelete}
                confirm={async () => {
                  const result = await dispatchResult({
                    type: 'plan.branch_remove',
                    planId: activePlan.id,
                    planNodeId: relayDelete.nodeId,
                    expectedSeq: relayDelete.expectedSeq,
                    by: 'human',
                  });
                  if (activePlanRef.current?.id !== activePlan.id) return;
                  canvas.retry();
                  if (!result.ok) return result.error.message;
                  setCanvasOpError(null);
                  setRelayDelete(null);
                  setRelayEdit(null);
                  return undefined;
                }}
              />
            )}
            {deletion?.preview.planId === activePlan.id && (
              <CompletedDeleteDialog
                target={deletion}
                cancel={cancelDelete}
                confirm={async (command) => {
                  const result = await dispatchResult(command);
                  if (activePlanRef.current?.id === command.planId) canvas.retry();
                  if (!result.ok) return result.error.message;
                  setDeletion((current) => (current === deletion ? null : current));
                  return undefined;
                }}
              />
            )}
            {confirmRange?.planId === activePlan.id && (
              <RedraftDialog
                plan={activePlan}
                preview={confirmRange}
                confirm={() => void applyRedraft(confirmRange)}
                cancel={() => setConfirmRange(null)}
                busy={redrafting}
              />
            )}

            <RecoveryContext.Provider value={recovery}>
              <PlanTopologyCanvas
                archive={{ shown: showArchived, toggle: () => setShowArchived((v) => !v) }}
                key={activePlan.id}
                session={canvas.session}
                agents={canvasConfig?.agents ?? []}
                planId={activePlan.id}
                emptyGuide={
                  !panelOpen &&
                  !quickCreate.open &&
                  !materialAction &&
                  pendingAssistantPlanId !== activePlan.id
                    ? {
                        onChat: openAssistant,
                        onWorkflow: newWorkflow,
                        onCreate: (x, y) => openQuickCreateDetached(x, y, true),
                        onMaterial: (x, y) =>
                          setMaterialAction({ mode: 'text', anchor: { x, y, centered: true } }),
                      }
                    : undefined
                }
                sidecarClient={client}
                simplifyOnZoomOut={!!config?.settings.theme?.simplifyCanvasOnZoomOut}
                previewWorkspaceId={planWorkspaceId}
                previewGeneration={canvasConfig?.generation}
                assistantEngine={
                  canvasConfig?.assistantEngineResolution?.kind === 'ready'
                    ? canvasConfig.assistantEngineResolution.engine
                    : undefined
                }
                nodes={canvas.projected?.nodes ?? activePlan.nodes}
                workStatesById={mergedWorkStatesById}
                flows={canvasConfig?.flows ?? []}
                edges={presentedEdges}
                selectedNodeId={selectedPlanNodeId}
                focusTarget={focusTarget}
                runs={runs}
                multiSelectedIds={multiSelectedIds}
                showArchived={showArchived}
                mountedWorkIds={mountedWorkIds}
                branchByWorkId={branchByWorkId}
                allChildWorksCompleted={allChildWorksCompleted}
                planStatus={activePlan.status}
                anchoredChatNodeId={plannerDrawerNodeId}
                onOpenFiles={setFilesRequest}
                onOpenNodeChat={handleOpenNodeChat}
                onSelectNode={handleSelectCanvasNode}
                onOpenNodeLocks={handleOpenNodeLocks}
                onSidecarSaveError={(message) => setCanvasOpError({ message })}
                onDoubleClickPlanNode={(id) => {
                  if (!leaveDetail(id)) handleDoubleClickPlanNode(id);
                }}
                onMaterialOpen={(material) => setMaterialAction({ mode: 'detail', material })}
                {...(!planEnded && {
                  onOpenSubGateModal: handleOpenSubGateModal,
                  onConfirmDraftNode: async (nodeId: PlanNodeId) => {
                    await confirmDrafts([nodeId]);
                  },
                })}
                onToggleMultiSelect={(nodeId, checked) =>
                  setMultiSelectedIds((prev) =>
                    checked ? [...new Set([...prev, nodeId])] : prev.filter((id) => id !== nodeId),
                  )
                }
                onExpandWork={handleExpandWork}
                onAbortWorkMerge={handleAbortWorkMerge}
                onOpenWorkBranchDiff={handleOpenWorkBranchDiff}
                onSaveGroup={saveTemplate}
                onClearMultiSelection={() => setMultiSelectedIds([])}
                onRequestTabCreate={openQuickCreateTab}
                onDeriveFromSelection={openQuickCreateMultiselect}
                onDeleteSelectedPlanNodes={handleDeleteSelectedPlanNodes}
                onMergeSelectedBranches={(selectedNodes, anchorClient) => {
                  const defaultBase = defaultMountWorkspace?.worktree?.defaultBaseBranch ?? 'main';
                  const preview = buildDerivedNodeContextPrompt({
                    selectedNodes,
                    selectedMaterials: [],
                    workStatesById: mergedWorkStatesById,
                  });
                  setQuickCreate({
                    open: true,
                    mode: 'multiselect',
                    anchorClient,
                    selectedNodes,
                    selectedMaterials: [],
                    contextSummaryLabel: `合回所选 ${selectedNodes.length} 个分支`,
                    contextPreviewText: preview,
                    initialItemType: 'branch_merge',
                  });
                  void defaultBase;
                }}
                canvasActionsRef={canvasActionsRef}
                references={{
                  open: (id, reverse) => {
                    const address = workflowAddress(id);
                    if (address) handleExpandWork(address.owner, address.step as NodeId);
                    else setRefView({ id, reverse });
                  },
                  change: changeWire,
                  create: (from, ref, point) => {
                    if (!ref) {
                      openQuickCreateTab(asPlanNodeId(from), point);
                      return;
                    }
                    const src = refNodes.find((n) => n.id === from);
                    const choose = src && slotsOf(src).length;
                    setQuickCreate({
                      open: true,
                      mode: 'detached',
                      anchorClient: point,
                      flowPos: canvasActionsRef.current?.flowPositionFromClient?.(point.x, point.y) ?? {
                        x: 160,
                        y: 160,
                      },
                      ...(choose
                        ? { chooseOutput: from, pick: true }
                        : { refs: selectReference(undefined, src ? 'node' : 'material', from, true) }),
                    });
                  },
                }}
                onConnectWire={handleConnectWire}
              />
            </RecoveryContext.Provider>
            {!planEnded && templateDraft?.kind === 'work' && (
              <TemplateDraftInput
                instructionAssets={canvasConfig?.assets ?? []}
                key={templateDraft.id}
                planId={activePlan.id}
                node={templateDraft}
                workspace={defaultMountWorkspace?.title ?? '当前工作区'}
                hidden={inputCollapsed || panelOpen || !!refView || !!flowEditor || quickCreate.open}
                close={() => setInputCollapsed(true)}
                openRefs={() => setRefView({ id: templateDraft.id, reverse: false })}
                edit={() => {
                  const doc = templateDraft.inlineFlow ?? templateDraft.templateSnapshot;
                  if (doc) setFlowEditor({ doc, nodeId: templateDraft.id });
                }}
                confirm={(seq) => confirmDrafts([templateDraft.id], seq)}
              />
            )}
            {quickCreate.open && (
              <CanvasQuickCreatePopover
                wishConfig={canvasConfig}
                wishError={canvasOpError?.message}
                instructionAssets={canvasConfig?.assets ?? []}
                references={{
                  count: draftRefs.nodeIds.length + draftRefs.materialIds.length,
                  open: !!quickCreate.pick,
                  toggle: () => setQuickCreate((q) => ({ ...q, pick: !q.pick, chooseOutput: undefined })),
                }}
                referencePicker={
                  <>
                    <div data-testid="qc-review-chips">
                      {[
                        ...draftRefs.nodeIds.map((id) => ({
                          id,
                          name: refNodes.find((n) => n.id === id)?.title,
                          kind: 'node' as const,
                        })),
                        ...draftRefs.materialIds.map((id) => ({
                          id,
                          name: canvas.materials?.find((m) => m.id === id)?.title,
                          kind: 'material' as const,
                        })),
                      ].map((t) => (
                        <div key={t.id} className="ref-line">
                          <small className="qc-review-chip-kind">
                            {t.kind === 'node'
                              ? '节点'
                              : getMaterialKindLabel(
                                  quickCreate.selectedMaterials?.find((m) => m.id === t.id)?.source.kind ??
                                    'text',
                                )}
                          </small>
                          <span className="qc-review-chip-title">{t.name ?? '来源不可用'}</span>
                          <button
                            type="button"
                            aria-label={'移除' + t.name}
                            onClick={() =>
                              setQuickCreate((q) => ({
                                ...q,
                                refs: selectReference(draftRefs, t.kind, t.id, false),
                              }))
                            }
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>
                    {quickCreate.pick && (
                      <RefPicker
                        initial={quickCreate.chooseOutput}
                        refs={draftRefs}
                        nodes={refNodes}
                        materials={canvas.materials ?? []}
                        onPick={(t, slot) =>
                          setQuickCreate((q) => ({
                            ...q,
                            refs: addReference(draftRefs, t, slot),
                            pick: false,
                            chooseOutput: undefined,
                          }))
                        }
                      />
                    )}
                  </>
                }
                open={quickCreate.open}
                {...(quickCreate.staleReference ? { onRefreshReply: refreshConversation } : {})}
                mode={quickCreate.mode}
                {...(quickCreate.conversationSource
                  ? { conversationSource: quickCreate.conversationSource }
                  : {})}
                anchorClient={quickCreate.anchorClient}
                centered={quickCreate.centered ?? false}
                workspaceAvailable={Boolean(conversationWorkspaceId)}
                agents={canvasConfig?.agents ?? []}
                {...(quickCreate.initialItemType ? { initialItemType: quickCreate.initialItemType } : {})}
                {...(quickCreate.contextSummaryLabel
                  ? { contextSummaryLabel: quickCreate.contextSummaryLabel }
                  : {})}
                {...(quickCreate.contextPreviewText
                  ? { contextPreviewText: quickCreate.contextPreviewText }
                  : {})}
                forkSources={forkSources}
                defaultForkBaseBranch={quickCreateBranchDefaults.forkBaseBranch}
                defaultTargetBranch={quickCreateBranchDefaults.mergeTargetBranch}
                availableBranches={quickCreateBranchOptions}
                availableLocks={getEffectiveWorkspaceResourceLocks(defaultMountWorkspace ?? undefined, {
                  includeDisabled: true,
                  globalLocks: config?.settings.globalResourceLocks ?? [],
                })}
                worktreeEnabled={defaultMountWorkspace?.isolation === 'worktree'}
                resourceLocksEnabled={isWorkspaceResourceLocksEnabled(defaultMountWorkspace ?? undefined)}
                serialParallelWarning={
                  defaultMountWorkspace?.isolation === 'serial' &&
                  Boolean(
                    quickCreate.sourceNodeId &&
                      activePlan.edges.some((e) => e.from === quickCreate.sourceNodeId && e.kind !== 'input'),
                  )
                }
                branchesLoading={quickCreateBranchesLoading}
                draftKey={quickDraftKey(activePlan.id, quickCreate)}
                onSubmit={handleQuickCreateSubmit}
                onClose={() => setQuickCreate((prev) => ({ ...prev, open: false }))}
              />
            )}

            {refView && (
              <div className="ref-mask" style={refView.locating ? { display: 'none' } : undefined}>
                <section className="ref-window" role="dialog" aria-label="节点引用">
                  <div className="ref-line">
                    <strong>{refNode?.title ?? '节点引用'}</strong>
                    <button type="button" onClick={() => setRefView(null)}>
                      关闭 ×
                    </button>
                  </div>
                  {!canvas.full
                    ? canvas.inspectError
                      ? '节点不可用'
                      : '正在加载引用…'
                    : refNode
                      ? refPanel(refNode, true)
                      : '节点不可用'}
                </section>
              </div>
            )}
            {returnRef && (
              <button
                type="button"
                className="ref-return"
                onClick={() => {
                  setLocateTurn(undefined);
                  setConvModalState({ open: false, planNodeId: null });
                  returnRef.restore?.();
                  setRefView((view) =>
                    view?.locating && view.id === returnRef.id
                      ? { ...view, locating: false }
                      : { id: returnRef.id, reverse: false },
                  );
                  setReturnRef(null);
                  setSelectedPlanNodeId(returnRef.id);
                }}
              >
                ← 返回引用{returnRef.round ? ' · 第 ' + returnRef.round + ' 轮' : ''}
              </button>
            )}
            {/* Only one node inspector is visible at a time. */}
            <RecoveryContext.Provider value={recovery}>
              <NodeConversationModal
                onVisibleGate={setVisibleGate}
                instructionAssets={canvasConfig?.assets ?? []}
                readOnlyDecisions={planEnded}
                references={returnButton}
                source={
                  convModalState.conflict
                    ? null
                    : (canvas.full?.nodes.find((n) => n.id === convModalState.planNodeId) ??
                      convModalPlanNode)
                }
                loading={Boolean(
                  (convModalState.workId && !convModalWork) || (convModalState.planNodeId && !canvas.full),
                )}
                loadError={
                  (convModalState.workId && workLoadErrorsById[convModalState.workId]) ||
                  (canvas.inspectError ? '任务详情加载失败' : '')
                }
                onReload={() => {
                  reloadWork((x) => x + 1);
                  canvas.retry();
                }}
                open={convModalState.open && !planModal && assistant === null}
                title={
                  convModalState.conflict
                    ? '解决分支冲突'
                    : (convModalPlanNode?.title ?? convModalWork?.title ?? '节点对话')
                }
                inCanvas
                key={
                  convModalState.directRunId ?? convModalState.workId ?? convModalState.planNodeId ?? 'empty'
                }
                goal={convModalPlanNode?.goal ?? ''}
                work={convModalWork}
                initialWorkNodeId={convModalState.workNodeId ?? null}
                directRunId={convModalState.directRunId ?? null}
                lease={convModalLease}
                defaultMountWorkspace={defaultMountWorkspace}
                parentBranch={planLease?.branchName ?? null}
                decisionChain={decisionChain}
                initialTab={convModalState.initialTab ?? 'conversation'}
                onExtractMaterial={handleExtractMaterial}
                {...(convModalPlanNode &&
                convModalPlanNode.kind !== 'root' &&
                convModalPlanNode.kind !== 'join'
                  ? {
                      planNodeActions: {
                        onAnchorToAssistant: () => handleOpenNodeChat(convModalPlanNode.id),
                      },
                    }
                  : {})}
                {...(convModalPlanNode?.kind === 'run' &&
                convModalPlanNode.status === 'completed' &&
                !convModalState.conflict
                  ? {
                      onTabContinueNext: () => {
                        const nid = convModalPlanNode.id;
                        setConvModalState({ open: false, planNodeId: null });
                        window.requestAnimationFrame(() => {
                          const anchor = canvasActionsRef.current?.screenPosForNodeRight?.(nid) ?? {
                            x: window.innerWidth * 0.45,
                            y: window.innerHeight * 0.38,
                          };
                          openQuickCreateTab(nid, anchor);
                        });
                      },
                    }
                  : {})}
                onDecisionMade={() => void loadDecisionChain()}
                onLeaseMounted={(lid) => selectLease(lid)}
                onClose={() => setConvModalState({ open: false, planNodeId: null })}
              />
            </RecoveryContext.Provider>

            {/* Secondary Plan node / settings modals */}
            {planModal && !canvas.full && (
              <div className="canvas-group-notice">
                {canvas.inspectError ? (
                  <button type="button" onClick={canvas.retry}>
                    详情加载失败，重试
                  </button>
                ) : (
                  '正在加载详情…'
                )}
              </div>
            )}
            {canvas.full && planModal !== null && planModal !== 'leases' && (
              <CanvasPanel
                key={selectedPlanNode?.id}
                testId={`plan-${planModal}-modal`}
                label={
                  (planModal === 'wish' && selectedPlanNode ? (
                    <span className="wt-title" title={selectedPlanNode.goal || selectedPlanNode.title}>
                      {selectedPlanNode.title.replace(/[，、,：:；;\s]+$/, '')}
                    </span>
                  ) : (
                    planModal !== 'settings' && selectedPlanNode?.title
                  )) ||
                  {
                    wish: '许愿',
                    settings: '执行设置与提示词',
                    draft: '任务草稿',
                    wait: '等待交付',
                    join: '汇合',
                    branch_fork: '拉出分支',
                    lock_node: '资源锁',
                    land: selectedPlanNode?.kind === 'land' ? '合入主线' : '合回分支',
                    overview:
                      selectedPlanNode?.kind === 'planner'
                        ? selectedPlanNode.relay
                          ? '接力详情'
                          : '规划详情'
                        : '任务概览',
                  }[planModal]
                }
                actions={
                  planModal === 'draft' && selectedPlanNode ? (
                    <>
                      <button type="button" onClick={() => handleOpenNodeChat(selectedPlanNode.id)}>
                        与助理讨论
                      </button>
                      {selectedPlanNode.draft && (
                        <details className="draft-more">
                          <summary aria-label="更多操作">•••</summary>
                          <button
                            type="button"
                            className="danger"
                            data-testid="drawer-draft-remove-btn"
                            onClick={async () => {
                              if (confirmDraftRemoval(selectedPlanNode, activePlan.nodes)) {
                                const ok = await runPlanCommand({
                                  type:
                                    selectedPlanNode.kind === 'join'
                                      ? 'plan.join_remove'
                                      : 'plan.branch_remove',
                                  planId: activePlan.id,
                                  planNodeId: selectedPlanNode.id,
                                  by: 'human',
                                });
                                if (ok) setPlanModal(null);
                              }
                            }}
                          >
                            删除草稿及下游
                          </button>
                        </details>
                      )}
                    </>
                  ) : null
                }
                onClose={plannerId ? closeDetail : () => setPlanModal(null)}
              >
                <div className="plan-editor-modal-body col" style={{ gap: 10 }}>
                  {returnButton}
                  {planModal === 'wish' && selectedPlanNode?.wish && (
                    <WishPanel
                      key={selectedPlanNode.id}
                      error={
                        canvasOpError?.nodeId === selectedPlanNode.id ? canvasOpError.message : undefined
                      }
                      node={selectedPlanNode}
                      plan={canvas.full}
                      config={canvasConfig}
                      execute={runPlanCommand}
                      files={(artifactRefs) =>
                        setFilesRequest({ node: { ...selectedPlanNode, artifactRefs } })
                      }
                    />
                  )}
                  {selectedPlanNode &&
                    !selectedPlanNode.wish &&
                    selectedPlanNode.kind !== 'branch_fork' &&
                    (!plannerId ||
                      (planMeta?.importedMode !== 'feedback' && activePlan.status === 'active')) && (
                      <RecoveryContext.Provider value={recovery}>
                        <FailureActions node={selectedPlanNode} detail />
                      </RecoveryContext.Provider>
                    )}
                  {selectedPlanNode?.status === 'failed' &&
                    selectedPlanNode.kind === 'branch_merge' &&
                    selectedPlanNode.sourceLeaseIds
                      ?.flatMap((id) => leases.filter((l) => l.id === id))
                      .map(
                        (l) =>
                          l && (
                            <div className="row" key={l.id} style={{ flexWrap: 'wrap', gap: 6 }}>
                              <span style={{ overflowWrap: 'anywhere' }}>{l.branchName}</span>
                              <button
                                type="button"
                                onClick={() => handleOpenWorkBranchDiff(selectedPlanNode.id, l)}
                              >
                                查看分支差异
                              </button>
                              {l.status === 'conflict' && (
                                <button
                                  type="button"
                                  onClick={() => void handleAbortWorkMerge(selectedPlanNode.id, l)}
                                >
                                  中止合并
                                </button>
                              )}
                            </div>
                          ),
                      )}

                  {selectedPlanNode?.status === 'failed' &&
                    selectedPlanNode.kind === 'work' &&
                    selectedPlanNode.workId && (
                      <button
                        type="button"
                        onClick={() => {
                          closePanels();
                          openWorkNodeModal(
                            selectedPlanNode.id,
                            selectedPlanNode.workId,
                            null,
                            'conversation',
                          );
                        }}
                      >
                        查看执行记录
                      </button>
                    )}
                  {selectedPlanNode?.status === 'failed' &&
                    selectedPlanNode.kind === 'run' &&
                    selectedPlanNode.runId && (
                      <button
                        type="button"
                        onClick={() => {
                          closePanels();
                          setConvModalState({
                            open: true,
                            planNodeId: selectedPlanNode.id,
                            directRunId: selectedPlanNode.runId ?? null,
                            initialTab: 'conversation',
                          });
                        }}
                      >
                        查看执行记录
                      </button>
                    )}

                  {planModal === 'overview' && selectedPlanNode?.kind === 'planner' && (
                    <PlannerDetails
                      key={selectedPlanNode.id}
                      readonly={planMeta?.importedMode === 'feedback' || activePlan.status !== 'active'}
                      round={relayNumber(selectedPlanNode, canvas.full.nodes)}
                      missingSource={
                        !!selectedPlanNode.relay &&
                        !canvas.full.nodes.some((n) => n.id === selectedPlanNode.relay?.source)
                      }
                      edit={currentEdit?.value}
                      busy={detailBusy}
                      message={detailMessage}
                      saved={detailSaved === selectedPlanNode.id}
                      setEdit={(value) => {
                        setDetailMessage('');
                        setDetailSaved(undefined);
                        setDetail(
                          value &&
                            !sameSettings(
                              value,
                              selectedPlanNode.relay?.settings ?? { prompt: selectedPlanNode.goal ?? '' },
                            )
                            ? { id: selectedPlanNode.id, seq: currentEdit?.seq ?? activePlan.lastSeq, value }
                            : undefined,
                        );
                      }}
                      onDeleteRelay={
                        selectedRelayRemoval ? () => setRelayDelete(selectedRelayRemoval) : undefined
                      }
                      onDeletePlanner={plannerRemoval ? () => setDeletion(plannerRemoval) : undefined}
                      onRetry={(prompt) => retry(selectedPlanNode, prompt)}
                      node={selectedPlanNode}
                      assets={canvasConfig?.assets ?? []}
                      onChat={() => {
                        rememberDetail(selectedPlanNode.id);
                        handleOpenNodeChat(selectedPlanNode.id);
                      }}
                      onSave={saveDetail}
                    />
                  )}
                  {planModal === 'overview' && selectedPlanNode && selectedPlanNode.kind !== 'planner' && (
                    <>
                      <h3>{selectedPlanNode.title}</h3>
                      <p>{selectedPlanNode.goal}</p>
                      {selectedPlanNode.kind === 'root' ? (
                        <>
                          <p>
                            共 {activePlan.nodes.length - 1} 个节点 · 已完成{' '}
                            {
                              activePlan.nodes.filter((n) => n.status === 'completed' && n.kind !== 'root')
                                .length
                            }{' '}
                            个
                          </p>
                          <button type="button" onClick={() => handleOpenNodeChat(selectedPlanNode.id)}>
                            与规划助理对话
                          </button>
                        </>
                      ) : (
                        selectedPlanNode.status !== 'failed' && <p>尚未创建会话</p>
                      )}
                    </>
                  )}
                  {planModal === 'settings' && canvas.full && (
                    <WorkSettingsAndPromptPanel activePlan={canvas.full} />
                  )}

                  {planModal === 'wait' && selectedPlanNode?.kind === 'wait' && (
                    <div className="card-subtle col drawer-panel" data-testid="drawer-wait-panel">
                      <strong>等待交付 · {selectedPlanNode.waitArm.label}</strong>
                      <div className="muted">{selectedPlanNode.waitArm.reason}</div>
                      <div className="muted mono">
                        状态：
                        {
                          { armed: '等待交付', fired: '已触发', fed: '已补充', cancelled: '已取消' }[
                            selectedPlanNode.waitArm.status
                          ]
                        }
                      </div>
                      {selectedPlanNode.waitArm.status === 'fed' &&
                        selectedPlanNode.waitArm.attachments &&
                        selectedPlanNode.waitArm.attachments.length > 0 && (
                          <div className="ns-conv-user-images" data-testid="drawer-wait-fed-images">
                            {keyAttachments(selectedPlanNode.waitArm.attachments).map(
                              ({ att, key, order }) => (
                                <BlobImage
                                  key={key}
                                  className="ns-conv-user-img-thumb"
                                  sha256={att.blob.sha256}
                                  src={client.getBlobUrl(att.blob.sha256)}
                                  alt={att.name ?? `附件图片 ${order}`}
                                  {...(client.fetchBlob
                                    ? { fetchBlob: (sha) => client.fetchBlob!(sha) }
                                    : {})}
                                />
                              ),
                            )}
                          </div>
                        )}
                      {selectedPlanNode.waitArm.status !== 'fed' && (
                        <PromptComposer
                          variant="compact"
                          rows={3}
                          key={waitKey}
                          disabled={submittingWait}
                          submitting={submittingWait}
                          testId="drawer-wait-note-input"
                          submitTestId="drawer-wait-feed-btn"
                          submitLabel="确认投喂"
                          allowEmptySubmit
                          placeholder="填写外部交付说明或确认备注（支持粘贴/拖拽截图）..."
                          value={waitNotes[waitKey] ?? ''}
                          onChange={(nextVal) => setWaitNotes((p) => ({ ...p, [waitKey]: nextVal }))}
                          attachments={waitAttachments[waitKey] ?? []}
                          onChangeAttachments={(nextAtts) =>
                            setWaitAttachments((p) => ({ ...p, [waitKey]: nextAtts }))
                          }
                          onSubmit={async () => {
                            const nodeId = selectedPlanNode.id;
                            const atts = waitAttachments[waitKey] ?? [];
                            const note = waitNotes[waitKey]?.trim() || '已确认投喂';
                            if (submittingWait) return;
                            const update = (state: { pending: boolean; error?: string }) =>
                              setWaitSubmissions((prev) => ({ ...prev, [waitKey]: state }));
                            update({ pending: true });
                            try {
                              if (waitError) {
                                const latest = await client.getPlan(activePlan.id);
                                const node = latest.ok
                                  ? latest.value.nodes.find((n) => n.id === nodeId)
                                  : undefined;
                                if (
                                  node?.kind !== 'wait' ||
                                  node.waitArm.waitId !== selectedPlanNode.waitArm.waitId ||
                                  node.waitArm.status !== selectedPlanNode.waitArm.status ||
                                  node.waitArm.status === 'fed'
                                ) {
                                  update({ pending: false, error: '交付状态已变化或无法核对，请刷新后查看' });
                                  await refresh();
                                  return;
                                }
                              }
                              const result = await dispatchResult({
                                type: 'plan.wait_feed',
                                planId: activePlan.id,
                                planNodeId: nodeId,
                                note,
                                ...(atts.length > 0 ? { attachments: atts } : {}),
                              });
                              if (!result.ok) {
                                update({
                                  pending: false,
                                  error:
                                    result.error.code === 'STORE_UNAVAILABLE' ||
                                    result.error.code === 'INTERNAL_ERROR'
                                      ? '提交结果未知，请刷新核对后再试'
                                      : result.error.message,
                                });
                                return;
                              }
                              update({ pending: false });
                              setWaitNotes((p) => ({ ...p, [waitKey]: '' }));
                              setWaitAttachments((p) => ({ ...p, [waitKey]: [] }));
                              if (openWait.current === waitKey) {
                                showToast('交付成功');
                                setPlanModal(null);
                              }
                            } catch {
                              update({ pending: false, error: '提交结果未知，请刷新核对后再试' });
                            }
                          }}
                        />
                      )}
                      {waitError && selectedPlanNode.waitArm.status !== 'fed' && (
                        <div role="alert">
                          {waitError}{' '}
                          <button type="button" onClick={() => void refresh()}>
                            刷新
                          </button>
                        </div>
                      )}
                      <div
                        className="col"
                        style={{ gap: 4, paddingTop: 6, borderTop: '1px solid var(--border)' }}
                      >
                        <span className="muted" style={{ fontSize: 12 }}>
                          阻塞的下游节点
                        </span>
                        {activePlan.nodes
                          .filter(
                            (n) =>
                              n.id !== selectedPlanNode.id && n.kind !== 'root' && n.status !== 'archived',
                          )
                          .map((n) => {
                            const checked = selectedPlanNode.blocks.includes(n.id);
                            return (
                              <label key={n.id} className="row" style={{ gap: 6, fontSize: 12 }}>
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(e) => {
                                    const nextBlocks = e.target.checked
                                      ? [...selectedPlanNode.blocks, n.id]
                                      : selectedPlanNode.blocks.filter((id) => id !== n.id);
                                    void runPlanCommand({
                                      type: 'plan.branch_patch',
                                      planId: activePlan.id,
                                      planNodeId: selectedPlanNode.id,
                                      blocks: nextBlocks,
                                    });
                                  }}
                                />
                                <span>{n.title}</span>
                              </label>
                            );
                          })}
                      </div>
                      <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                        {selectedPlanNode.status !== 'completed' && (
                          <button
                            type="button"
                            className="danger"
                            onClick={() =>
                              void runPlanCommand({
                                type: 'plan.branch_remove',
                                planId: activePlan.id,
                                planNodeId: selectedPlanNode.id,
                                by: 'human',
                              }).then((ok) => {
                                if (ok) setPlanModal(null);
                              })
                            }
                          >
                            {selectedPlanNode.draft ? '删除虚线等待' : '移除/归档等待'}
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {planModal === 'draft' &&
                    selectedPlanNode &&
                    (selectedPlanNode.draft || selectedPlanNode.pendingProposal) && (
                      <div className="card-subtle col drawer-panel" data-testid="drawer-draft-panel">
                        {selectedPlanNode.pendingProposal && (
                          <div className="node-proposal-banner">
                            <strong>
                              助理建议 ·{' '}
                              {
                                { remove: '删除任务', patch: '修改任务', fork_alternative: '新建备选任务' }[
                                  selectedPlanNode.pendingProposal.kind
                                ]
                              }
                            </strong>
                            {proposal && proposal.kind !== 'remove' && (
                              <>
                                {proposal.title && <div>标题 · {proposal.title}</div>}
                                {proposal.goal && <div>目标 · {proposal.goal}</div>}
                                {proposal.kind === 'patch' && proposal.sourceRefs && (
                                  <div>
                                    <strong>引用变更 · 整批确认</strong>
                                    {refNodes.map((n) => {
                                      const p = n.pendingProposal;
                                      return p?.kind === 'patch' &&
                                        p.referenceBatch === proposal.referenceBatch &&
                                        p.sourceRefs ? (
                                        <div key={n.id}>
                                          {n.title}
                                          <ReferenceDiff
                                            before={n.sourceRefs}
                                            after={p.sourceRefs}
                                            nodes={refNodes}
                                            materials={canvas.materials ?? []}
                                          />
                                        </div>
                                      ) : null;
                                    })}
                                  </div>
                                )}
                                {proposal.kind === 'patch' && proposal.agentId && (
                                  <div>
                                    执行智能体 ·{' '}
                                    {validAgents.find((agent) => agent.id === proposal.agentId)?.config
                                      ?.name ?? proposal.agentId}
                                  </div>
                                )}
                                {proposal.kind === 'patch' && proposal.includeGate !== undefined && (
                                  <div>交付前人工确认 · {proposal.includeGate ? '开启' : '关闭'}</div>
                                )}
                                {proposal.kind === 'fork_alternative' && proposal.cancelOriginal && (
                                  <div>同时取消原任务</div>
                                )}
                              </>
                            )}
                            {selectedPlanNode.pendingProposal.reason && (
                              <span className="muted">{selectedPlanNode.pendingProposal.reason}</span>
                            )}
                            <div className="row" style={{ gap: 6 }}>
                              <button
                                type="button"
                                className="btn-amber-solid"
                                onClick={() =>
                                  void runPlanCommand({
                                    type: 'plan.proposal_resolve',
                                    planId: activePlan.id,
                                    planNodeId: selectedPlanNode.id,
                                    action: 'accept',
                                  }).then((ok) => {
                                    if (ok) setPlanModal(null);
                                  })
                                }
                              >
                                采纳提议
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void runPlanCommand({
                                    type: 'plan.proposal_resolve',
                                    planId: activePlan.id,
                                    planNodeId: selectedPlanNode.id,
                                    action: 'dismiss',
                                  }).then((ok) => {
                                    if (ok) setPlanModal(null);
                                  })
                                }
                              >
                                忽略
                              </button>
                            </div>
                          </div>
                        )}

                        {selectedPlanNode.draft && (
                          <>
                            <label className="col" style={{ gap: 3 }}>
                              <input
                                aria-label="任务标题"
                                placeholder="填写任务标题"
                                data-testid="drawer-draft-title-input"
                                value={draftEdits[selectedPlanNode.id] ?? selectedPlanNode.title}
                                onChange={(e) =>
                                  setDraftEdits((p) => ({ ...p, [selectedPlanNode.id]: e.target.value }))
                                }
                              />
                            </label>
                            <div className="col" style={{ gap: 6 }}>
                              <span className="muted">任务目标</span>
                              <PromptComposer
                                key={selectedPlanNode.id}
                                instructions={canvasConfig?.assets ?? []}
                                showSubmitButton={false}
                                allowImages={
                                  selectedPlanNode.kind === 'work' &&
                                  !selectedPlanNode.inputReceipt &&
                                  !selectedPlanNode.workId
                                }
                                attachments={
                                  draftImageEdits[selectedPlanNode.id] ?? selectedPlanNode.initialImages ?? []
                                }
                                onChangeAttachments={(images) =>
                                  setDraftImageEdits((p) => ({ ...p, [selectedPlanNode.id]: images }))
                                }
                                rows={5}
                                testId="drawer-draft-goal-input"
                                placeholder="描述任务目标和交付要求"
                                value={draftGoalEdits[selectedPlanNode.id] ?? selectedPlanNode.goal ?? ''}
                                onChange={(value) =>
                                  setDraftGoalEdits((p) => ({ ...p, [selectedPlanNode.id]: value }))
                                }
                              />
                            </div>
                            {selectedPlanNode.kind === 'join' && (
                              <div className="col" style={{ gap: 8 }}>
                                <div className="muted" style={{ fontSize: 12 }}>
                                  等待所有任务完成后自动汇总交付。
                                </div>
                                <JoinDependencyDetailsView
                                  nodes={canvas.full.nodes}
                                  joinNode={selectedPlanNode}
                                  branchByWorkId={branchByWorkId}
                                  onLocateNode={handleLocatePlanNode}
                                />
                              </div>
                            )}
                            {(selectedPlanNode.kind === 'land' ||
                              selectedPlanNode.kind === 'branch_merge') && (
                              <>
                                <label className="col" style={{ gap: 3 }}>
                                  <span className="muted">目标分支</span>
                                  <input
                                    data-testid="drawer-draft-land-target-input"
                                    value={
                                      draftLandTargetEdits[selectedPlanNode.id] ??
                                      selectedPlanNode.targetBranch ??
                                      planLease?.targetBranch ??
                                      'main'
                                    }
                                    onChange={(e) =>
                                      setDraftLandTargetEdits((p) => ({
                                        ...p,
                                        [selectedPlanNode.id]: e.target.value,
                                      }))
                                    }
                                  />
                                </label>
                                <label className="col" style={{ gap: 3 }}>
                                  <span className="muted">合入方式</span>
                                  <select
                                    data-testid="drawer-draft-land-style-select"
                                    value={
                                      draftLandStyleEdits[selectedPlanNode.id] ??
                                      selectedPlanNode.landingStyle ??
                                      'merge'
                                    }
                                    onChange={(e) =>
                                      setDraftLandStyleEdits((p) => ({
                                        ...p,
                                        [selectedPlanNode.id]: e.target.value as
                                          | 'merge'
                                          | 'squash'
                                          | 'ff_only',
                                      }))
                                    }
                                  >
                                    <option value="merge">保留提交合并 (--no-ff)</option>
                                    <option value="squash">压平单提交合并 (squash)</option>
                                    <option value="ff_only">仅快进合并 (ff-only)</option>
                                  </select>
                                </label>
                                <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                                  <input
                                    type="checkbox"
                                    checked={
                                      draftLandReleaseEdits[selectedPlanNode.id] ??
                                      selectedPlanNode.releaseAfter ??
                                      true
                                    }
                                    onChange={(e) =>
                                      setDraftLandReleaseEdits((p) => ({
                                        ...p,
                                        [selectedPlanNode.id]: e.target.checked,
                                      }))
                                    }
                                  />
                                  <span>合入后自动清理来源工作树</span>
                                </label>
                              </>
                            )}
                            {selectedPlanNode.kind !== 'wait' &&
                              selectedPlanNode.kind !== 'join' &&
                              selectedPlanNode.kind !== 'land' &&
                              selectedPlanNode.kind !== 'branch_merge' && (
                                <>
                                  {selectedPlanNode.kind === 'work' && (
                                    <>
                                      <div className="ns-seg-bar">
                                        {['单步执行', '规划模板'].map((text, i) => (
                                          <button
                                            key={text}
                                            className={`ns-seg-btn ${Boolean(i) === Boolean(draftFlowId) ? 'active' : ''}`}
                                            type="button"
                                            aria-pressed={Boolean(i) === Boolean(draftFlowId)}
                                            disabled={
                                              i === 1 && !selectedPlanNode.inlineFlow && !validFlows.length
                                            }
                                            onClick={() => {
                                              if (Boolean(i) === Boolean(draftFlowId)) return;
                                              const id = i
                                                ? selectedPlanNode.inlineFlow
                                                  ? '@local'
                                                  : (validFlows[0]?.id ?? '')
                                                : '';
                                              setDraftFlowEdits((prev) => ({
                                                ...prev,
                                                [selectedPlanNode.id]: id,
                                              }));
                                              setDraftExecModeEdits((prev) => ({
                                                ...prev,
                                                [selectedPlanNode.id]:
                                                  validFlows.find((f) => f.id === id)?.executionMode ??
                                                  'inherit',
                                              }));
                                            }}
                                          >
                                            {text}
                                          </button>
                                        ))}
                                      </div>
                                      {draftFlowId && (
                                        <>
                                          <label className="col">
                                            <span className="muted">流程模板</span>
                                            <select
                                              data-testid="drawer-draft-flow-select"
                                              value={draftFlowId}
                                              onChange={(e) => {
                                                const nextFlowId = e.target.value;
                                                setDraftFlowEdits((p) => ({
                                                  ...p,
                                                  [selectedPlanNode.id]: nextFlowId,
                                                }));
                                                const flowEntry = validFlows.find((f) => f.id === nextFlowId);
                                                setDraftExecModeEdits((p) => ({
                                                  ...p,
                                                  [selectedPlanNode.id]:
                                                    flowEntry?.executionMode ?? 'inherit',
                                                }));
                                              }}
                                            >
                                              {selectedPlanNode.inlineFlow && (
                                                <option value="@local">当前临时流程</option>
                                              )}

                                              {validFlows.map((f) => (
                                                <option key={f.id} value={f.id}>
                                                  {f.name ?? f.id}
                                                  {f.executionMode === 'target_direct'
                                                    ? ' · 目标分支直跑'
                                                    : ''}
                                                </option>
                                              ))}
                                            </select>
                                          </label>
                                          {selectedPlanNode.kind === 'work' &&
                                            selectedPlanNode.inlineFlow &&
                                            draftFlowId === '@local' && (
                                              <div className="col" style={{ gap: 6 }}>
                                                <strong>
                                                  临时规划模板 · {selectedPlanNode.inlineFlow.name} ·{' '}
                                                  {
                                                    selectedPlanNode.inlineFlow.nodes.filter(
                                                      (n) => n.kind === 'task',
                                                    ).length
                                                  }{' '}
                                                  个步骤
                                                </strong>
                                                <details>
                                                  <summary>展开分组</summary>
                                                  {selectedPlanNode.inlineFlow.nodes.map((n) => (
                                                    <div key={n.id}>
                                                      {n.name}{' '}
                                                      {n.executor?.kind === 'agent'
                                                        ? n.executor.agentRef
                                                        : ''}{' '}
                                                      →{' '}
                                                      {selectedPlanNode.inlineFlow?.edges
                                                        .filter((e) => e.from === n.id)
                                                        .map(
                                                          (e) =>
                                                            selectedPlanNode.inlineFlow?.nodes.find(
                                                              (t) => t.id === e.to,
                                                            )?.name,
                                                        )
                                                        .join('、') || '结束'}
                                                    </div>
                                                  ))}
                                                </details>
                                                <div className="row">
                                                  {selectedPlanNode.draft && (
                                                    <button
                                                      type="button"
                                                      onClick={() =>
                                                        setFlowEditor({
                                                          doc: selectedPlanNode.inlineFlow!,
                                                          nodeId: selectedPlanNode.id,
                                                        })
                                                      }
                                                    >
                                                      编辑流程
                                                    </button>
                                                  )}
                                                  <button
                                                    type="button"
                                                    onClick={() =>
                                                      setFlowEditor({
                                                        doc: {
                                                          ...selectedPlanNode.inlineFlow!,
                                                          id: unusedCopyId(
                                                            selectedPlanNode.inlineFlow!.id,
                                                            canvasConfig?.flows ?? [],
                                                          ),
                                                        },
                                                      })
                                                    }
                                                  >
                                                    另存为资产
                                                  </button>
                                                </div>
                                              </div>
                                            )}
                                          {previewFlow && (
                                            <details className="draft-preview">
                                              <summary>流程预览 · {previewFlow.name}</summary>
                                              {previewFlow.nodes.map((step) => (
                                                <div key={step.id}>
                                                  {step.name} →{' '}
                                                  {previewFlow.edges
                                                    .filter((edge) => edge.from === step.id)
                                                    .map(
                                                      (edge) =>
                                                        previewFlow.nodes.find((next) => next.id === edge.to)
                                                          ?.name,
                                                    )
                                                    .join('、') || '结束'}
                                                </div>
                                              ))}
                                            </details>
                                          )}
                                        </>
                                      )}
                                    </>
                                  )}
                                  <label className="col" style={{ gap: 3 }}>
                                    <span className="muted">执行智能体</span>
                                    <select
                                      data-testid="drawer-draft-agent-select"
                                      value={
                                        draftAgentEdits[selectedPlanNode.id] ??
                                        selectedPlanNode.agentId ??
                                        validAgents[0]?.id ??
                                        ''
                                      }
                                      onChange={(e) =>
                                        setDraftAgentEdits((p) => ({
                                          ...p,
                                          [selectedPlanNode.id]: e.target.value,
                                        }))
                                      }
                                    >
                                      {validAgents.map((a) => (
                                        <option key={a.id} value={a.id}>
                                          {a.config?.name ?? a.id}
                                        </option>
                                      ))}
                                      {validAgents.length === 0 && (
                                        <option value="">（未定义智能体，将由默认/模拟执行）</option>
                                      )}
                                    </select>
                                  </label>
                                  <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                                    <input
                                      type="checkbox"
                                      data-testid="drawer-draft-gate-checkbox"
                                      checked={
                                        draftGateEdits[selectedPlanNode.id] ??
                                        selectedPlanNode.includeGate ??
                                        canvas.full?.settings.gatePolicy === 'required'
                                      }
                                      onChange={(e) =>
                                        setDraftGateEdits((p) => ({
                                          ...p,
                                          [selectedPlanNode.id]: e.target.checked,
                                        }))
                                      }
                                    />
                                    <span>交付前需要人工确认</span>
                                  </label>
                                </>
                              )}
                            {selectedPlanNode.kind === 'work' && (
                              <label className="col" style={{ gap: 3 }}>
                                <span className="muted">执行模式</span>
                                <select
                                  data-testid="drawer-draft-exec-mode-select"
                                  value={
                                    draftExecModeEdits[selectedPlanNode.id] ??
                                    selectedPlanNode.executionMode ??
                                    'inherit'
                                  }
                                  onChange={(e) =>
                                    setDraftExecModeEdits((p) => ({
                                      ...p,
                                      [selectedPlanNode.id]: e.target.value as PlanNodeExecutionMode,
                                    }))
                                  }
                                >
                                  <option value="inherit">跟随规划图隔离</option>
                                  <option value="target_direct">合入后直接在目标分支执行</option>
                                </select>
                              </label>
                            )}
                            <div className="row draft-actions">
                              <button
                                type="button"
                                disabled={savingDraft}
                                onClick={() => void submitDraft(false)}
                              >
                                保存草稿
                              </button>
                              <button
                                type="button"
                                disabled={savingDraft}
                                className="btn-amber-solid"
                                data-testid="drawer-draft-confirm-btn"
                                onClick={() => void submitDraft(true)}
                              >
                                确认任务
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    )}

                  {planModal === 'join' && selectedPlanNode?.kind === 'join' && (
                    <div className="card-subtle col drawer-panel" data-testid="drawer-join-panel">
                      <span className="muted" style={{ fontSize: 12 }}>
                        所有任务完成并合入规划分支后，自动汇总交付。
                      </span>
                      <JoinDependencyDetailsView
                        nodes={canvas.full.nodes}
                        joinNode={selectedPlanNode}
                        branchByWorkId={branchByWorkId}
                        onLocateNode={handleLocatePlanNode}
                      />
                      {selectedPlanNode.deliverySummary && (
                        <pre className="mono" style={{ fontSize: 11.5, whiteSpace: 'pre-wrap', margin: 0 }}>
                          {selectedPlanNode.deliverySummary}
                        </pre>
                      )}
                      {canEditPlanIncomingEdges(selectedPlanNode) && (
                        <>
                          <label className="col" style={{ gap: 3 }}>
                            <span className="muted">汇合名称</span>
                            <input value={joinTitleEdit} onChange={(e) => setJoinTitleEdit(e.target.value)} />
                          </label>
                          <div className="col" style={{ gap: 4 }}>
                            <span className="muted" style={{ fontSize: 12 }}>
                              调整上游依赖（已选 {joinDepsEdit.length}）
                            </span>
                            {canvas.full.nodes
                              .filter((n) => n.id !== selectedPlanNode.id && canBeSelectedJoinDependency(n))
                              .map((n) => {
                                const checked = joinDepsEdit.includes(n.id);
                                return (
                                  <label key={n.id} className="row" style={{ gap: 6, fontSize: 12 }}>
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      disabled={!canEditPlanIncomingEdges(selectedPlanNode)}
                                      onChange={(e) =>
                                        setJoinDepsEdit((prev) =>
                                          e.target.checked
                                            ? [...prev, n.id]
                                            : prev.filter((id) => id !== n.id),
                                        )
                                      }
                                    />
                                    <span>
                                      {n.title}{' '}
                                      <span className="muted">
                                        （
                                        {n.status === 'draft'
                                          ? '草稿'
                                          : n.status === 'completed'
                                            ? '已完成'
                                            : n.status === 'failed'
                                              ? '失败'
                                              : n.status === 'cancelled'
                                                ? '已取消'
                                                : n.status === 'running'
                                                  ? '执行中'
                                                  : n.status === 'waiting'
                                                    ? '等待中'
                                                    : '待执行'}
                                        ）
                                      </span>
                                    </span>
                                  </label>
                                );
                              })}
                          </div>
                          <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                            <button
                              type="button"
                              onClick={async () => {
                                const saved = await runPlanCommand({
                                  type: 'plan.join_patch',
                                  planId: activePlan.id,
                                  planNodeId: selectedPlanNode.id,
                                  ...(!canvas.titles.has(selectedPlanNode.id)
                                    ? { title: joinTitleEdit }
                                    : {}),
                                  ...(canEditPlanIncomingEdges(selectedPlanNode) && {
                                    dependsOn: joinDepsEdit,
                                  }),
                                });
                                if (saved && joinTitleEdit.trim() && canvas.titles.has(selectedPlanNode.id))
                                  canvasActionsRef.current?.saveTitle(
                                    selectedPlanNode.id,
                                    joinTitleEdit.trim(),
                                  );
                              }}
                            >
                              保存依赖
                            </button>
                          </div>
                        </>
                      )}
                      <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                        {selectedPlanNode.draft && (
                          <button
                            type="button"
                            className="btn-amber-solid"
                            onClick={() =>
                              void confirmDrafts([selectedPlanNode.id]).then((ok) => {
                                if (ok) setPlanModal(null);
                              })
                            }
                          >
                            确认汇合点
                          </button>
                        )}
                        {selectedPlanNode.status !== 'completed' && (
                          <button
                            type="button"
                            className="danger"
                            data-testid="drawer-join-remove-btn"
                            onClick={() => {
                              if (
                                activePlan.nodes.some((n) => n.relay?.source === selectedPlanNode.id) &&
                                !window.confirm('拆除汇合点也会移除它的待触发接力。确认拆除？')
                              )
                                return;
                              void runPlanCommand({
                                type: 'plan.join_remove',
                                planId: activePlan.id,
                                planNodeId: selectedPlanNode.id,
                                by: 'human',
                              }).then((ok) => {
                                if (ok) setPlanModal(null);
                              });
                            }}
                          >
                            拆除汇合点
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {planModal === 'branch_fork' && selectedPlanNode?.kind === 'branch_fork' && (
                    <div className="card-subtle col drawer-panel" data-testid="drawer-branch-fork-panel">
                      {selectedPlanNode && (
                        <RecoveryContext.Provider value={recovery}>
                          <FailureActions node={selectedPlanNode} detail />
                        </RecoveryContext.Provider>
                      )}

                      <BranchDetails node={selectedPlanNode} />
                      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                        {selectedPlanNode.leaseId && selectedPlanNode.status === 'completed' && (
                          <button
                            type="button"
                            onClick={() => {
                              selectLease(selectedPlanNode.leaseId!);
                              setPlanModal('leases');
                            }}
                          >
                            查看分支差异
                          </button>
                        )}
                        {selectedPlanNode.status !== 'completed' && (
                          <button
                            type="button"
                            className="danger"
                            onClick={() =>
                              void runPlanCommand({
                                type: 'plan.branch_remove',
                                planId: activePlan.id,
                                planNodeId: selectedPlanNode.id,
                                by: 'human',
                              }).then((ok) => {
                                if (ok) setPlanModal(null);
                              })
                            }
                          >
                            {selectedPlanNode.draft ? '删除草稿' : '移除/归档'}
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {planModal === 'lock_node' && selectedPlanNode && (
                    <div className="card-subtle col drawer-panel" data-testid="drawer-lock-node-panel">
                      <PlanNodeLocks
                        node={selectedPlanNode}
                        workspace={
                          config?.workspaces.find(
                            (workspace) => workspace.id === selectedPlanNode.workspaceId,
                          ) ??
                          defaultMountWorkspace ??
                          undefined
                        }
                      />
                      {(selectedPlanNode.kind === 'lock_acquire' ||
                        selectedPlanNode.kind === 'lock_release') && (
                        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                          {selectedPlanNode.kind === 'lock_acquire' && !selectedPlanNode.released && (
                            <button
                              type="button"
                              className="btn-amber-outline"
                              data-testid="drawer-lock-manual-release-btn"
                              onClick={() =>
                                void runPlanCommand({
                                  type: 'plan.lock_release_manual',
                                  planId: activePlan.id,
                                  planNodeId: selectedPlanNode.id,
                                })
                              }
                            >
                              手动释放锁
                            </button>
                          )}
                          {selectedPlanNode.status !== 'completed' && (
                            <button
                              type="button"
                              className="danger"
                              onClick={() =>
                                void runPlanCommand({
                                  type: 'plan.branch_remove',
                                  planId: activePlan.id,
                                  planNodeId: selectedPlanNode.id,
                                  by: 'human',
                                }).then((ok) => {
                                  if (ok) setPlanModal(null);
                                })
                              }
                            >
                              {selectedPlanNode.draft ? '删除草稿' : '移除节点'}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {planModal === 'land' &&
                    (selectedPlanNode?.kind === 'land' || selectedPlanNode?.kind === 'branch_merge') && (
                      <div className="card-subtle col drawer-panel" data-testid="drawer-land-panel">
                        <strong>
                          {landingLabel(selectedPlanNode)} ·{' '}
                          {selectedPlanNode.targetBranch ?? planLease?.targetBranch ?? '上游父分支'}
                        </strong>
                        <span>依赖就绪后自动合入，全部来源成功后放行下游。</span>
                        {selectedPlanNode.deliverySummary}
                        {selectedPlanNode.kind === 'land' && planLease && (
                          <div className="row">
                            <button
                              type="button"
                              onClick={() => handleOpenWorkBranchDiff(selectedPlanNode.id, planLease)}
                            >
                              查看分支差异
                            </button>
                            {planLease.status === 'conflict' && (
                              <button
                                type="button"
                                onClick={() => void handleAbortWorkMerge(selectedPlanNode.id, planLease)}
                              >
                                中止合并
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                </div>
              </CanvasPanel>
            )}

            {(planChatOpen || plannerDrawerNode) && !planModal && (
              <CanvasPanel
                testId="planner-node-drawer"
                label={
                  <>
                    <span className="pill accent">
                      {plannerDrawerNode?.kind === 'planner'
                        ? plannerDrawerNode.plannerProgress?.kind === 'clarifying'
                          ? '待补充'
                          : plannerDrawerNode.status === 'completed'
                            ? '已完成'
                            : plannerDrawerNode.status === 'running'
                              ? '规划中'
                              : plannerDrawerNode.status === 'cancelled'
                                ? '已取消'
                                : '规划助理'
                        : '规划助理'}
                    </span>
                    {plannerDrawerNode?.title}
                  </>
                }
                actions={
                  <>
                    {plannerDrawerNode && (plannerDrawerNode.draft || plannerDrawerNode.pendingProposal) && (
                      <button type="button" onClick={() => handleDoubleClickPlanNode(plannerDrawerNode.id)}>
                        查看草稿
                      </button>
                    )}
                    {plannerDrawerNode &&
                      selectedPlanNode?.id === plannerDrawerNode.id &&
                      (plannerRemoval || selectedRelayRemoval) &&
                      activePlan.status === 'active' &&
                      planMeta?.importedMode !== 'feedback' && (
                        <details className="draft-more">
                          <summary aria-label="更多">⋯</summary>
                          <button
                            type="button"
                            className="danger"
                            onClick={(e) => {
                              const menu = e.currentTarget.closest('details');
                              if (menu) menu.open = false;
                              if (selectedRelayRemoval) setRelayDelete(selectedRelayRemoval);
                              else if (plannerRemoval) setDeletion(plannerRemoval);
                            }}
                          >
                            {selectedRelayRemoval ? '删除接力' : '删除规划任务'}
                          </button>
                        </details>
                      )}
                    <button
                      type="button"
                      data-testid="assistant-open-settings-btn"
                      onClick={() => setPlanModal('settings')}
                    >
                      设置
                    </button>
                  </>
                }
                onClose={closeDetail}
              >
                {returnButton}
                {returnTo && (
                  <div style={{ padding: 10, overflowWrap: 'anywhere' }}>
                    {detail ? '有未保存修改，会话使用已保存目标 · ' : '已保存目标 · '}
                    {plannerDrawerNode?.goal ?? plannerDrawerNode?.relay?.settings.prompt}
                  </div>
                )}
                <div className="recovery-drawer">
                  <RecoveryContext.Provider value={recovery}>
                    {drawerRecovery && <RecoveryStatus record={drawerRecovery} detail drawer />}
                  </RecoveryContext.Provider>
                  {activePlan.repairs
                    ?.filter(
                      (p) =>
                        p.failedNodeId === plannerDrawerNodeId ||
                        p.failures?.some((f) => f.nodeId === plannerDrawerNodeId),
                    )
                    .map((p) => (
                      <div className="card-subtle col" key={p.id} style={{ overflowWrap: 'anywhere' }}>
                        <strong>修复草稿 · {p.draftNodeIds.length} 个节点</strong>
                        {p.draftNodeIds.map((id) => (
                          <button key={id} type="button" onClick={() => handleDoubleClickPlanNode(id)}>
                            编辑草稿 · {activePlan.nodes.find((n) => n.id === id)?.title}
                          </button>
                        ))}
                        {p.reconnect.map((link) => (
                          <span key={link.originalEdgeId}>
                            {activePlan.nodes.find((n) => n.id === link.repairTailNodeId)?.title} → 接回{' '}
                            {activePlan.nodes.find((n) => n.id === link.downstreamNodeId)?.title}
                          </span>
                        ))}
                        <button
                          type="button"
                          disabled={repairBusy}
                          onClick={() => void confirmDrafts(p.draftNodeIds)}
                        >
                          确认草稿并继续
                        </button>
                      </div>
                    ))}
                </div>
                <div className="planner-node-drawer-body">
                  {canvas.full && (
                    <AssistantChatPanel
                      instructionAssets={canvasConfig?.assets ?? []}
                      key={plannerDrawerNode?.id ?? activePlan.id}
                      activePlan={canvas.full}
                      onOpenSettings={() => setPlanModal('settings')}
                      anchorNode={plannerDrawerNode}
                      onClearAnchor={() => setAssistant(null)}
                      onExtractMaterial={handleExtractMaterial}
                      referenceMaterials={canvas.materials}
                      materials={canvasActionsRef.current?.getMaterials?.() ?? []}
                      beforeMaterialRequest={async () =>
                        Boolean(
                          await canvasActionsRef.current?.reloadSidecarFromServer?.({ requireSaved: true }),
                        )
                      }
                      onConfirmMaterialBatch={async (input) => {
                        const rootId = activePlan.nodes.find((n) => n.kind === 'root')?.id ?? null;
                        const scopeRunId = makeAssistantNodeRunId(
                          activePlan.id,
                          input.anchorNodeId ?? null,
                          rootId,
                        );
                        const batch = (canvas.full?.pendingMaterialDrafts ?? []).find(
                          (b) => b.batchId === input.batchId && b.scopeRunId === scopeRunId,
                        );
                        const sourceRefs = batch?.sourceRefs ?? { nodeIds: [], materialIds: [] };
                        const buildConfirmItems = (
                          sidecarStateOverride?: PlanCanvasSidecarState,
                        ): readonly {
                          readonly draftId: MaterialDraftId;
                          readonly title: string;
                          readonly rect: CanvasRect;
                        }[] => {
                          const rects =
                            canvasActionsRef.current?.computeMaterialBatchRects?.(
                              input.items.length,
                              sourceRefs,
                              input.anchorNodeId,
                              sidecarStateOverride,
                            ) ??
                            input.items.map((_, idx) => ({
                              x: 240,
                              y: 120 + idx * 156,
                              width: 256,
                              height: 136,
                            }));
                          return input.items.map((item, idx) => ({
                            draftId: item.draftId,
                            title: item.title,
                            rect: rects[idx] ?? {
                              x: 240,
                              y: 120 + idx * 156,
                              width: 256,
                              height: 136,
                            },
                          }));
                        };
                        await canvasActionsRef.current?.flushPendingSidecarSave?.();
                        const snap = await canvasActionsRef.current?.reloadSidecarFromServer?.();
                        let expectedRev =
                          snap?.revision ?? canvasActionsRef.current?.getSidecarRevision?.() ?? 0;
                        let res = await dispatchResult({
                          type: 'plan.material_draft_resolve',
                          planId: activePlan.id,
                          batchId: input.batchId,
                          ...(input.anchorNodeId ? { anchorNodeId: input.anchorNodeId } : {}),
                          action: 'confirm',
                          expectedSidecarRevision: expectedRev,
                          items: buildConfirmItems(snap?.state),
                        });
                        if (
                          !res.ok &&
                          res.error.code === 'INVALID_STATE_TRANSITION' &&
                          (res.error.details as { readonly reason?: string } | undefined)?.reason ===
                            'sidecar_revision_conflict'
                        ) {
                          const refreshedSnap = await canvasActionsRef.current?.reloadSidecarFromServer?.();
                          expectedRev =
                            refreshedSnap?.revision ?? canvasActionsRef.current?.getSidecarRevision?.() ?? 0;
                          res = await dispatchResult({
                            type: 'plan.material_draft_resolve',
                            planId: activePlan.id,
                            batchId: input.batchId,
                            ...(input.anchorNodeId ? { anchorNodeId: input.anchorNodeId } : {}),
                            action: 'confirm',
                            expectedSidecarRevision: expectedRev,
                            items: buildConfirmItems(refreshedSnap?.state),
                          });
                        }
                        if (res.ok) {
                          await canvasActionsRef.current?.reloadSidecarFromServer?.({ clearUndo: true });
                          await refresh();
                        }
                        return res;
                      }}
                      onDismissMaterialBatch={async (
                        batchId: MaterialBatchId,
                        targetAnchorNodeId?: PlanNodeId,
                      ) => {
                        const res = await dispatchResult({
                          type: 'plan.material_draft_resolve',
                          planId: activePlan.id,
                          batchId,
                          ...(targetAnchorNodeId ? { anchorNodeId: targetAnchorNodeId } : {}),
                          action: 'dismiss',
                        });
                        if (res.ok) {
                          await refresh();
                        }
                        return res;
                      }}
                    />
                  )}
                </div>
              </CanvasPanel>
            )}
          </div>

          <div className="hud-island hud-status" data-testid="canvas-draft-bar">
            {planMeta ? (
              <PlanFinish
                key={activePlan.id}
                plan={planMeta}
                nodes={activePlan.nodes}
                gate={activePendingGate ? `${pendingGates.length} 项待审批` : undefined}
                readOnly={readOnly}
                secondary={!!visibleGate || !!activePendingGate || !!draftNodes.length || hudWidth < 640}
                onFinish={() => setFinishing(planMeta)}
                actions={
                  <>
                    {activePendingGate && hudWidth < 1120 && (
                      <strong>
                        待审门禁：
                        {activePendingGate.workTitle} / {activePendingGate.nodeName}
                      </strong>
                    )}
                    {hudWidth < 1120 && gateControls}
                    {hudWidth < 640 && approveAction}
                    {(hudWidth < 640 || (activePendingGate && hudWidth < 800)) && draftAction}
                    {draftNodes.length === 0 && allChildWorksCompleted && planMountedLeases.length > 0 && (
                      <button
                        type="button"
                        className="btn-amber-solid"
                        data-testid="canvas-review-leases-btn"
                        onClick={() => {
                          const firstLease = planMountedLeases[0];
                          if (firstLease && firstLease.owner.kind === 'work') {
                            selectWork(firstLease.owner.workId);
                            selectLease(firstLease.id);
                          }
                          setPlanModal('leases');
                        }}
                      >
                        查看分支对比与合并 ({planMountedLeases.length})
                      </button>
                    )}
                  </>
                }
              />
            ) : (
              '核对中…'
            )}
            {activePendingGate && hudWidth >= 1120 && (
              <span
                className="hud-gate"
                data-testid="pending-gate-summary"
                title={activePendingGate.workTitle + ' / ' + activePendingGate.nodeName}
              >
                {activePendingGate.workTitle} / {activePendingGate.nodeName}
              </span>
            )}
            {hudWidth >= 1120 && gateControls}
            {hudWidth >= 640 && approveAction}
            {hudWidth >= 640 && (!activePendingGate || hudWidth >= 800) && draftAction}
          </div>
        </section>
      </div>

      <BranchDiffModal
        open={planModal === 'leases'}
        title={`分支对比与合并 · ${activePlan.brief.title}`}
        items={branchModalItems}
        initialLeaseId={selectedLease?.id ?? planLease?.id ?? planMountedLeases[0]?.id ?? null}
        onExtractDiffMaterial={handleExtractMaterial}
        onClose={() => setPlanModal(null)}
      />

      <CreatePlanModal
        open={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        onCreated={(cid) => {
          openPlan(cid);
        }}
      />

      {flowEditor && activePlan && (
        <SubPlanWorkspace
          open
          initialDraftDoc={flowEditor.doc}
          {...(flowEditor.nodeId
            ? {
                initialCanvas:
                  canvasActionsRef.current?.templateCanvas?.(flowEditor.nodeId, flowEditor.doc) ?? '',
              }
            : {})}
          {...(flowEditor.step ? { initialStep: flowEditor.step } : {})}
          {...(canvasConfig ? { scopedConfig: canvasConfig } : {})}
          {...(flowEditor.create || flowEditor.nodeId
            ? {
                onSaveLocal: async (doc: FlowDocument, canvasJson?: string) => {
                  if (flowEditor.create) {
                    const current = await client.getPlan(activePlan.id);
                    if (!current.ok || activePlanRef.current?.id !== activePlan.id) return false;
                    const ok = await runPlanCommand({
                      type: 'plan.branch_add',
                      planId: activePlan.id,
                      kind: 'work',
                      title: doc.name,
                      goal: '',
                      inlineFlow: doc,
                      detached: true,
                      draft: true,
                      expectedSeq: current.value.lastSeq,
                      ...(planWorkspaceId ? { workspaceId: planWorkspaceId } : {}),
                    });
                    if (ok) {
                      const latest = await client.getPlan(activePlan.id);
                      const added =
                        latest.ok &&
                        latest.value.nodes.find(
                          (n) =>
                            n.kind === 'work' &&
                            n.inlineFlow?.id === doc.id &&
                            !current.value.nodes.some((old) => old.id === n.id),
                        );
                      if (added) {
                        setTemplateFocus(added.id);
                        setInputCollapsed(false);
                        if (canvasJson)
                          canvasActionsRef.current?.saveTemplateCanvas?.(added.id, doc, canvasJson);
                      }
                    }
                    return ok;
                  }
                  const id = flowEditor.nodeId!;
                  const ok = await runPlanCommand({
                    type: 'plan.branch_patch',
                    planId: activePlan.id,
                    planNodeId: asPlanNodeId(id),
                    ...(flowEditor.seq !== undefined ? { expectedSeq: flowEditor.seq } : {}),
                    inlineFlow: doc,
                  });
                  if (ok && canvasJson) canvasActionsRef.current?.saveTemplateCanvas?.(id, doc, canvasJson);
                  if (ok) setDraftFlowEdits((prev) => ({ ...prev, [id]: '@local' }));
                  return ok;
                },
              }
            : {})}
          onClose={() => setFlowEditor(null)}
        />
      )}
      <SubPlanConfirmation
        open={runFlowModal.open}
        insert={runFlowModal.insert}
        flowId={runFlowModal.flowId}
        doc={runFlowModal.doc}
        onClose={() => setRunFlowModal({ open: false, flowId: null, doc: null })}
      />

      {canvas.full && (
        <EngineeringStatusModal
          open={engineeringStatusOpen}
          activePlan={canvas.full}
          {...(defaultMountWorkspace ? { workspace: defaultMountWorkspace } : {})}
          planLeases={[...(planLease ? [planLease] : []), ...planMountedLeases]}
          locks={locks}
          onClose={() => setEngineeringStatusOpen(false)}
          onOpenLeaseDiff={(lid) => {
            selectLease(lid);
            setPlanModal('leases');
          }}
          onOpenWorkspaceSettings={(wsId) => openWorkspaceSettings(wsId)}
        />
      )}
    </div>
  );

  async function updateMetaSafe(fn: () => Promise<void>) {
    try {
      await fn();
    } catch (err) {
      setCanvasOpError({ message: err instanceof Error ? err.message : String(err) });
    }
  }
}

function unusedCopyId(id: string, flows: readonly { readonly id: string }[]): string {
  const used = new Set(flows.map((f) => f.id));
  let next = `${id}-copy`;
  for (let i = 2; used.has(next); i++) next = `${id}-copy-${i}`;
  return next;
}
