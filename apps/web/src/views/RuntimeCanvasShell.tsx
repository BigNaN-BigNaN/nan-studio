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
  RunId,
  WorkId,
  WorkState,
  WorkspaceBranchInfo,
} from '@nan-studio/protocol';
import {
  asAgentId,
  asPlanNodeId,
  asWorkId,
  canBeSelectedJoinDependency,
  getEffectiveWorkspaceResourceLocks,
  getWorkspaceDisplayName,
  isWorkspaceResourceLocksEnabled,
  makeAssistantNodeRunId,
  makeStreamId,
} from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BranchConflictResolveModal } from '../components/branch/BranchConflictResolveModal.js';
import { BranchDiffModal, type BranchDiffModalItem } from '../components/branch/BranchDiffView.js';
import { BranchStatusBar } from '../components/branch/BranchStatusBar.js';
import { AssistantChatPanel } from '../components/canvas/AssistantChatPanel.js';
import { CanvasPanel } from '../components/canvas/CanvasPanel.js';
import {
  CanvasQuickCreatePopover,
  type QuickCreateMode,
  type QuickCreateSubmitPayload,
} from '../components/canvas/CanvasQuickCreatePopover.js';
import { CreatePlanModal } from '../components/canvas/CreatePlanModal.js';
import { ANNOTATION_PALETTE } from '../components/canvas/canvasAnnotationModel.js';
import type { CanvasNode } from '../components/canvas/canvasDisplayTypes.js';
import {
  buildDerivedNodeContextPrompt,
  buildSelectableBranchOptions,
  canvasBranchLeases,
  canvasForkSources,
  combineContextAndPrompt,
  resolveQuickCreateBranchDefaults,
} from '../components/canvas/canvasQuickCreateModel.js';
import type {
  AnnotationPatch,
  DisplaySnapshot as PlanCanvasSidecarSnapshot,
  DisplaySidecar as PlanCanvasSidecarState,
} from '../components/canvas/canvasSidecarStore.js';
import {
  buildJoinCardPresentation,
  estimatePlanNodeDefaultSize,
  partitionPlanNodesForDelete,
} from '../components/canvas/canvasViewModel.js';
import { EngineeringStatusModal } from '../components/canvas/EngineeringStatusModal.js';
import { type MaterialAction, MaterialDialog, materialMenu } from '../components/canvas/MaterialDialog.js';
import {
  type MaterialBodyEdit,
  materialImages,
  prepareMaterialContext,
} from '../components/canvas/materialContent.js';
import { NodeConversationModal } from '../components/canvas/NodeConversationModal.js';
import { PlanFlowModal } from '../components/canvas/PlanFlowModal.js';
import { PlanTopologyCanvas } from '../components/canvas/PlanTopologyCanvas.js';
import { useCanvasView } from '../components/canvas/useCanvasView.js';
import { WorkSettingsAndPromptPanel } from '../components/canvas/WorkSettingsAndPromptPanel.js';
import { keyAttachments } from '../components/common/attachmentKeys.js';
import { BlobImage } from '../components/common/BlobImage.js';
import { PromptComposer } from '../components/common/PromptComposer.js';
import { UsageMetricPill } from '../components/common/UsageMetricPill.js';
import { parseFlowDocumentSafe } from '../components/flows/flowGraphLayout.js';
import { LiteFlowEditorModal } from '../components/flows/LiteFlowEditorModal.js';
import { LiteFlowRunModal } from '../components/flows/LiteFlowRunModal.js';
import { PlanNodeLocks } from '../components/locks/PlanNodeLocks.js';
import { workspaceLockBuckets } from '../components/locks/ResourceLockStatus.js';
import { InlineTagList, InlineTitleEditor, PinToggleButton } from '../components/tasks/WorkMetaControls.js';
import type { ContextMenuItem } from '../interaction/contextMenuModel.js';
import { useRegisterContextMenuProvider } from '../interaction/InteractionContext.js';
import {
  createPlanFromTemplateInWeb,
  seedSelfHostInWeb,
  WEB_DOGFOOD_TEMPLATES,
  type WebDogfoodTemplateId,
} from '../studio/dogfoodTemplates.js';
import { useStudio } from '../studio/StudioContext.js';
import {
  buildPlanRunIdSet,
  buildPlanWorkLinkMap,
  buildUnifiedTaskItems,
  collectUnifiedTags,
} from '../studio/taskSidebarModel.js';
import { resolveFocusNode } from './overviewModel.js';
import { collectPendingGates, type PendingGateEntry } from './pendingGates.js';

type PlanModalKind =
  | 'overview'
  | 'settings'
  | 'draft'
  | 'wait'
  | 'join'
  | 'land'
  | 'branch_fork'
  | 'lock_node'
  | 'fork'
  | 'leases'
  | null;

interface QuickCreateState {
  readonly open: boolean;
  readonly mode: QuickCreateMode;
  readonly anchorClient: { readonly x: number; readonly y: number };
  readonly sourceNodeId?: PlanNodeId;
  readonly flowPos?: { readonly x: number; readonly y: number };
  readonly centered?: boolean;
  readonly selectedNodes?: readonly CanvasNode[];
  readonly selectedMaterials?: readonly CanvasMaterialNode[];
  readonly contextSummaryLabel?: string;
  readonly contextPreviewText?: string;
  readonly initialItemType?: 'assistant' | 'branch_fork' | 'branch_merge' | 'lock_acquire' | 'lock_release';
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

export function RuntimeCanvasShell() {
  const {
    client,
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
  } = useStudio();
  const [materialAction, setMaterialAction] = useState<MaterialAction | null>(null);

  const [engineeringStatusOpen, setEngineeringStatusOpen] = useState(false);

  const [selectedPlanNodeId, setSelectedPlanNodeId] = useState<string | null>(null);
  const [planFlowModalState, setPlanFlowModalState] = useState<
    | { readonly kind: 'closed' }
    | {
        readonly kind: 'open';
        readonly planNodeId: PlanNodeId;
        readonly focusNodeId?: NodeId;
      }
  >({ kind: 'closed' });
  const [runFlowModal, setRunFlowModal] = useState<{
    readonly open: boolean;
    readonly flowId: string | null;
    readonly doc: FlowDocument | null;
  }>({ open: false, flowId: null, doc: null });

  const [assistant, setAssistant] = useState<
    | { readonly kind: 'closed' }
    | { readonly kind: 'global' }
    | { readonly kind: 'node'; readonly id: PlanNodeId }
  >({ kind: 'closed' });
  const globalOpen = assistant.kind === 'global';
  const plannerDrawerNodeId = assistant.kind === 'node' ? assistant.id : null;
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [quickCreate, setQuickCreate] = useState<QuickCreateState>({
    open: false,
    mode: 'tab',
    anchorClient: { x: 0, y: 0 },
  });
  const [quickCreateWorkspaceBranches, setQuickCreateWorkspaceBranches] = useState<
    readonly WorkspaceBranchInfo[]
  >([]);
  const [quickCreateBranchesLoading, setQuickCreateBranchesLoading] = useState(false);

  const [planModal, setPlanModal] = useState<PlanModalKind>(null);
  const [customConflictModal, setCustomConflictModal] = useState<{
    readonly lease: LeaseSummary;
    readonly planNodeId: PlanNodeId;
  } | null>(null);
  const [conflictProgressModal, setConflictProgressModal] = useState<{
    readonly runId: RunId;
    readonly title: string;
    readonly subtitle?: string;
    readonly lease?: LeaseSummary;
  } | null>(null);
  const [batchResolvingConflicts, setBatchResolvingConflicts] = useState(false);
  const [convModalState, setConvModalState] = useState<{
    readonly open: boolean;
    readonly planNodeId: PlanNodeId | null;
    readonly workId?: WorkId;
    readonly workNodeId?: string | null;
    readonly directRunId?: RunId | null;
    readonly initialTab?: 'conversation' | 'diff';
  }>({ open: false, planNodeId: null });

  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});
  const [draftGoalEdits, setDraftGoalEdits] = useState<Record<string, string>>({});
  const [draftAgentEdits, setDraftAgentEdits] = useState<Record<string, string>>({});
  const [flowEditor, setFlowEditor] = useState<{ doc: FlowDocument; nodeId?: string } | null>(null);
  const [draftFlowEdits, setDraftFlowEdits] = useState<Record<string, string>>({});
  const [draftExecModeEdits, setDraftExecModeEdits] = useState<Record<string, PlanNodeExecutionMode>>({});
  const [draftGateEdits, setDraftGateEdits] = useState<Record<string, boolean>>({});
  const [draftParentEdits, setDraftParentEdits] = useState<Record<string, string>>({});
  const [submittingMerge, setSubmittingMerge] = useState<PlanNodeId | null>(null);
  const [draftLandTargetEdits, setDraftLandTargetEdits] = useState<Record<string, string>>({});
  const [draftLandStyleEdits, setDraftLandStyleEdits] = useState<
    Record<string, 'merge' | 'squash' | 'ff_only'>
  >({});
  const [draftLandReleaseEdits, setDraftLandReleaseEdits] = useState<Record<string, boolean>>({});
  const [joinTitleEdit, setJoinTitleEdit] = useState('');
  const [joinDepsEdit, setJoinDepsEdit] = useState<readonly PlanNodeId[]>([]);
  const [forkTitle, setForkTitle] = useState('');
  const [forkGoal, setForkGoal] = useState('');
  const [forkCancelOriginal, setForkCancelOriginal] = useState(true);
  const [waitNotes, setWaitNotes] = useState<Record<string, string>>({});
  const [waitAttachments, setWaitAttachments] = useState<Record<string, readonly Attachment[]>>({});
  const [canvasOpError, setCanvasOpError] = useState<CanvasOpError | null>(null);
  const [busySeed, setBusySeed] = useState(false);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [multiSelectedIds, setMultiSelectedIds] = useState<readonly PlanNodeId[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const canvas = useCanvasView(
    client,
    activePlanId,
    showArchived,
    plans.find((p) => p.id === activePlanId),
    Boolean(
      planModal ||
        assistant.kind !== 'closed' ||
        planFlowModalState.kind === 'open' ||
        convModalState.open ||
        quickCreate.open ||
        engineeringStatusOpen,
    ),
    locks,
  );
  const activePlan = canvas.plan;
  const materialRegions = canvas.session?.regions;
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
  const [selectedPendingGateKey, setSelectedPendingGateKey] = useState<string | null>(null);

  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const canvasActionsRef = useRef<{
    readonly placeNode: (id: string, position: ManualPos, revealPrompt?: boolean) => void;
    readonly layout: () => void;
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
    setAssistant({ kind: 'closed' });
    setQuickCreate({ open: false, mode: 'tab', anchorClient: { x: 0, y: 0 } });
    setMaterialAction(null);
    setDraggingFiles(false);
    setSelectedPlanNodeId(null);
    setPlanFlowModalState({ kind: 'closed' });
    setPlanModal(null);
    setConvModalState({ open: false, planNodeId: null });
    setFocusTarget(null);
    setSelectedPendingGateKey(null);
  }, [activePlanId]);

  useEffect(() => {
    if (!activePlan || pendingAssistantPlanId !== activePlan.id) return;
    setAssistant({ kind: 'global' });
    setPlanFlowModalState({ kind: 'closed' });
    consumePendingAssistantPlanId();
  }, [activePlan, pendingAssistantPlanId, consumePendingAssistantPlanId]);

  useEffect(() => {
    if (!activeWorkId) return;
    return client.subscribe(makeStreamId('work', activeWorkId), { afterSeq: 0 }, () => {
      void refresh();
    });
  }, [client, activeWorkId, refresh]);

  const planChildWorkIdsKey = convModalState.open
    ? (convModalState.workId ?? '')
    : planFlowModalState.kind === 'open'
      ? (canvas.session?.summary.cards.find((n) => n.id === planFlowModalState.planNodeId)?.workId ?? '')
      : '';
  useEffect(() => {
    setWorkStatesById({});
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
  }, [client, planChildWorkIdsKey]);

  const mergedWorkStatesById = useMemo(() => {
    if (!activeWork) return workStatesById;
    const existing = workStatesById[activeWork.id];
    if (existing && existing.lastSeq >= activeWork.lastSeq) return workStatesById;
    return { ...workStatesById, [activeWork.id]: activeWork };
  }, [workStatesById, activeWork]);

  const pendingGates = useMemo(
    () => (activePlan ? collectPendingGates(activePlan.nodes, mergedWorkStatesById) : []),
    [activePlan, mergedWorkStatesById],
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
      setPlanFlowModalState({
        kind: 'open',
        planNodeId: gate.planNodeId,
        focusNodeId: gate.nodeId,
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

  // Esc closes planner drawer when no modal is open
  useEffect(() => {
    if (
      assistant.kind === 'closed' ||
      planModal ||
      convModalState.open ||
      createModalOpen ||
      runFlowModal.open
    ) {
      return;
    }
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setAssistant({ kind: 'closed' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [assistant.kind, planModal, convModalState.open, createModalOpen, runFlowModal.open]);

  // Esc closes secondary modals (settings / draft / wait / join / fork / branch_fork / leases)
  useEffect(() => {
    if (!planModal) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        setPlanModal(null);
      }
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [planModal]);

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
  const generation = config?.generation;
  useEffect(() => {
    if (!scopedId || generation === undefined) return;
    let cancelled = false;
    const key = { id: scopedId, generation };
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
  }, [client, scopedId, generation]);
  const currentCatalog =
    scopedId && catalog?.id === scopedId && catalog.generation === generation ? catalog : undefined;
  const canvasConfig = scopedId ? currentCatalog?.snapshot : config;
  const validFlows = useMemo(
    () => (canvasConfig?.flows ?? []).filter((f) => f.status === 'valid'),
    [canvasConfig],
  );
  const validAgents = useMemo(
    () => (canvasConfig?.agents ?? []).filter((a) => a.status === 'valid' && a.config),
    [canvasConfig],
  );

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
    if (!activePlan || !pendingAutoSelectRef.current) return;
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
      setAssistant({ kind: 'node', id: created.id });
    }
    if (pending.nextModal) {
      setPlanModal(pending.nextModal);
    }
  }, [activePlan]);

  const runPlanCommand = useCallback(
    async (
      cmd: AnyCommand,
      autoSelect?: {
        readonly nextModal?: PlanModalKind;
        readonly openPlannerDrawer?: boolean;
        readonly desiredPos?: { readonly x: number; readonly y: number } | null;
      },
    ): Promise<boolean> => {
      if (autoSelect && activePlan) {
        pendingAutoSelectRef.current = {
          prevIds: new Set(activePlan.nodes.map((n) => n.id)),
          ...autoSelect,
        };
      }
      const res = await dispatchResult(cmd);
      if (!res.ok) {
        pendingAutoSelectRef.current = null;
        setCanvasOpError({
          message: res.error.message,
          code: res.error.code,
          ...(cmd.type === 'plan.branch_remove' ? { nodeId: cmd.planNodeId } : {}),
        });
        return false;
      }
      setCanvasOpError(null);
      return true;
    },
    [activePlan, dispatchResult],
  );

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

  const handleOpenFlowModal = useCallback((nodeId: string, focusNodeId?: NodeId) => {
    setPlanFlowModalState({
      kind: 'open',
      planNodeId: asPlanNodeId(nodeId),
      ...(focusNodeId ? { focusNodeId } : {}),
    });
  }, []);

  const planFlowModalNode = useMemo(() => {
    if (planFlowModalState.kind !== 'open' || !activePlan) return null;
    return activePlan.nodes.find((n) => n.id === planFlowModalState.planNodeId) ?? null;
  }, [planFlowModalState, activePlan]);

  useEffect(() => {
    if (planFlowModalState.kind === 'open' && !planFlowModalNode) {
      setPlanFlowModalState({ kind: 'closed' });
    }
  }, [planFlowModalState.kind, planFlowModalNode]);

  const selectedPlanNode = useMemo(() => {
    return canvas.full?.nodes.find((n) => n.id === selectedPlanNodeId) ?? null;
  }, [canvas.full, selectedPlanNodeId]);

  const plannerDrawerNode = useMemo(() => {
    return canvas.full?.nodes.find((n) => n.id === plannerDrawerNodeId) ?? null;
  }, [canvas.full, plannerDrawerNodeId]);

  const closePanels = useCallback(() => {
    setAssistant({ kind: 'closed' });
    setPlanModal(null);
    setConvModalState({ open: false, planNodeId: null });
  }, []);
  const handleOpenNodeChat = useCallback(
    (nodeId: PlanNodeId) => {
      closePanels();
      setSelectedPlanNodeId(nodeId);
      setAssistant(
        activePlan?.nodes.some((n) => n.id === nodeId && n.kind === 'root')
          ? { kind: 'global' }
          : { kind: 'node', id: nodeId },
      );
    },
    [activePlan, closePanels],
  );
  const openAssistant = useCallback(() => {
    closePanels();
    setSelectedPlanNodeId(null);
    setAssistant({ kind: 'global' });
  }, [closePanels]);

  useEffect(() => {
    if (selectedPlanNode?.kind === 'join') {
      setJoinTitleEdit(selectedPlanNode.title);
      setJoinDepsEdit(selectedPlanNode.dependsOn);
    } else if (selectedPlanNode && selectedPlanNode.kind !== 'root') {
      setForkTitle(`${selectedPlanNode.title} (备选 B2)`);
      setForkGoal(selectedPlanNode.goal ?? '');
      setForkCancelOriginal(selectedPlanNode.status !== 'completed');
    }
  }, [selectedPlanNode]);

  const historyNodeCount = useMemo(
    () =>
      activePlan
        ? activePlan.nodes.filter((n) => n.status === 'archived' || n.status === 'superseded').length
        : 0,
    [activePlan],
  );

  const draftNodes = useMemo(() => (activePlan ? activePlan.nodes.filter((n) => n.draft) : []), [activePlan]);
  const waitingNodesCount = useMemo(
    () =>
      activePlan
        ? activePlan.nodes.filter((n) => n.kind === 'wait' && n.waitArm?.status !== 'fed').length
        : 0,
    [activePlan],
  );

  const getParentNodeIdOf = useCallback(
    (nodeId: string): string => {
      if (!activePlan) return '';
      const edge = activePlan.edges.find(
        (e) => e.to === nodeId && (e.kind === 'branch' || e.kind === 'wait' || e.kind === 'land'),
      );
      if (edge) return edge.from;
      return activePlan.nodes.find((n) => n.kind === 'root')?.id ?? '';
    },
    [activePlan],
  );

  const [savingDraft, setSavingDraft] = useState(false);
  async function submitDraft(confirm: boolean) {
    if (!activePlan || !selectedPlanNode?.draft || savingDraft) return false;
    setSavingDraft(true);
    try {
      const nextTitle = draftEdits[selectedPlanNode.id];
      const nextGoal = draftGoalEdits[selectedPlanNode.id];
      const nextAgent = draftAgentEdits[selectedPlanNode.id];
      const nextFlow =
        draftFlowEdits[selectedPlanNode.id] === '@local' ? undefined : draftFlowEdits[selectedPlanNode.id];
      const nextExecMode = draftExecModeEdits[selectedPlanNode.id];
      const nextGate = draftGateEdits[selectedPlanNode.id];
      const curParent = getParentNodeIdOf(selectedPlanNode.id);
      const nextParent = draftParentEdits[selectedPlanNode.id];
      const nextLandTarget = draftLandTargetEdits[selectedPlanNode.id];
      const nextLandStyle = draftLandStyleEdits[selectedPlanNode.id];
      const nextLandRelease = draftLandReleaseEdits[selectedPlanNode.id];
      if (
        nextTitle !== undefined ||
        nextGoal !== undefined ||
        nextAgent !== undefined ||
        nextFlow !== undefined ||
        nextExecMode !== undefined ||
        nextGate !== undefined ||
        nextLandTarget !== undefined ||
        nextLandStyle !== undefined ||
        nextLandRelease !== undefined ||
        (nextParent && nextParent !== curParent)
      ) {
        const saved = await runPlanCommand({
          type: 'plan.branch_patch',
          planId: activePlan.id,
          planNodeId: selectedPlanNode.id,
          title: nextTitle ?? selectedPlanNode.title,
          ...(nextGoal !== undefined ? { goal: nextGoal } : {}),
          ...(nextAgent ? { agentId: asAgentId(nextAgent) } : {}),
          ...(nextFlow !== undefined ? { flowId: nextFlow } : {}),
          ...(nextExecMode !== undefined ? { executionMode: nextExecMode } : {}),
          ...(nextGate !== undefined ? { includeGate: nextGate } : {}),
          ...(nextParent && nextParent !== curParent ? { parentNodeId: asPlanNodeId(nextParent) } : {}),
          ...(nextLandTarget !== undefined ? { targetBranch: nextLandTarget } : {}),
          ...(nextLandStyle !== undefined ? { landingStyle: nextLandStyle } : {}),
          ...(nextLandRelease !== undefined ? { releaseAfter: nextLandRelease } : {}),
        });
        if (!saved) return false;
      }
      if (!confirm) return true;
      return await runPlanCommand({
        type: 'plan.branch_confirm',
        planId: activePlan.id,
        planNodeIds: [selectedPlanNode.id],
      });
    } finally {
      setSavingDraft(false);
    }
  }
  const defaultMountWorkspace = useMemo(
    () => boundWorkspace ?? config?.workspaces[0] ?? null,
    [boundWorkspace, config],
  );

  const handleSeedFromCanvas = async () => {
    setBusySeed(true);
    try {
      const seeded = await seedSelfHostInWeb(client, config);
      await refresh();
      openPlan(seeded.planId);
      selectWork(seeded.workId);
    } finally {
      setBusySeed(false);
    }
  };

  const handleTemplateSelect = async (tplId: string) => {
    if (!tplId) return;
    const cid = await createPlanFromTemplateInWeb(client, config, tplId as WebDogfoodTemplateId);
    await refresh();
    openPlan(cid);
  };

  const handleConfirmAllDrafts = async () => {
    if (!activePlan || draftNodes.length === 0) return;
    const res = await dispatchResult({
      type: 'plan.branch_confirm',
      planId: activePlan.id,
      planNodeIds: draftNodes.map((n) => n.id),
    });
    if (res.ok) {
      setAssistant({ kind: 'closed' });
    }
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

  const conflictedWorkLeases = useMemo(
    () =>
      planMountedLeases.filter(
        (l) =>
          l.status === 'conflict' &&
          l.conflictResolveStatus !== 'running' &&
          l.conflictResolveStatus !== 'resolved',
      ),
    [planMountedLeases],
  );

  const resolvingWorkLeases = useMemo(
    () => planMountedLeases.filter((l) => l.status === 'conflict' && l.conflictResolveStatus === 'running'),
    [planMountedLeases],
  );

  const handleQuickResolveWorkConflict = useCallback(
    async (_planNodeId: PlanNodeId, lease: LeaseSummary) => {
      if (!client.resolveLeaseConflict) {
        setCanvasOpError({ message: '当前客户端不支持智能体解冲突' });
        return;
      }
      setCanvasOpError(null);
      const latest = await client.getLease(lease.id);
      const seenSeq = latest.ok ? latest.value.lastSeq : lease.lastSeq;
      const res = await client.resolveLeaseConflict(lease.id, {
        autoContinue: Boolean(lease.targetBranchLocked),
        seenSeq,
      });
      if (!res.ok) {
        setCanvasOpError({ message: res.error.message });
      }
    },
    [client],
  );

  const handleBatchResolveConflicts = useCallback(async () => {
    if (!client.resolveLeaseConflict || conflictedWorkLeases.length === 0) return;
    setBatchResolvingConflicts(true);
    setCanvasOpError(null);
    try {
      const errors: string[] = [];
      for (const lease of conflictedWorkLeases) {
        const latest = await client.getLease(lease.id);
        const seenSeq = latest.ok ? latest.value.lastSeq : lease.lastSeq;
        const res = await client.resolveLeaseConflict(lease.id, {
          autoContinue: Boolean(lease.targetBranchLocked),
          seenSeq,
        });
        if (!res.ok) {
          errors.push(`${lease.branchName ?? lease.id}: ${res.error.message}`);
        }
      }
      if (errors.length > 0) {
        setCanvasOpError({ message: errors.join('；') });
      }
    } finally {
      setBatchResolvingConflicts(false);
    }
  }, [client, conflictedWorkLeases]);

  const handleContinueWorkMerge = useCallback(
    async (_planNodeId: PlanNodeId, lease: LeaseSummary) => {
      setCanvasOpError(null);
      const latest = await client.getLease(lease.id);
      const seenSeq = latest.ok ? latest.value.lastSeq : lease.lastSeq;
      const res = await dispatchResult({
        type: 'lease.continue_landing',
        leaseId: lease.id,
        seenSeq,
      });
      if (!res.ok) {
        setCanvasOpError({ message: res.error.message });
      }
    },
    [client, dispatchResult],
  );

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

  const handleOpenCustomResolveConflict = useCallback((planNodeId: PlanNodeId, lease: LeaseSummary) => {
    setCustomConflictModal({ planNodeId, lease });
  }, []);

  const handleOpenWorkResolveProgress = useCallback(
    (planNodeId: PlanNodeId, runId: RunId, lease?: LeaseSummary) => {
      const node = activePlan?.nodes.find((n) => n.id === planNodeId);
      const branchLabel = lease?.branchName ?? node?.title ?? '工作分支';
      const targetLabel = lease?.targetBranch ?? lease?.parentBranch;
      setConflictProgressModal({
        runId,
        title: `智能体解冲突 · ${branchLabel}`,
        ...(targetLabel ? { subtitle: `${branchLabel} → ${targetLabel}` } : {}),
        ...(lease ? { lease } : {}),
      });
    },
    [activePlan],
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
        label: node?.title ?? '子轻度流',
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
      if (node.kind === 'root') {
        setAssistant({ kind: 'global' });
        return;
      }
      if (node.kind === 'run' && !node.runId && !node.draft && !node.pendingProposal) {
        setPlanModal('overview');
        return;
      }
      if (node.draft || node.pendingProposal) {
        setPlanModal('draft');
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
        setAssistant({ kind: 'node', id: node.id });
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
        if (!node.draft && (node.status === 'awaiting_approval' || node.status === 'failed')) {
          void runPlanCommand({
            type: 'plan.land_preflight',
            planId: activePlan.id,
            planNodeId: node.id,
          });
        }
        return;
      }
      if (node.kind === 'work') {
        openWorkNodeModal(node.id, node.workId, null, 'conversation');
        return;
      }
      if (node.kind === 'run' && node.runId) {
        setConvModalState({
          open: true,
          planNodeId: node.id,
          directRunId: node.runId,
          initialTab: 'conversation',
        });
      }
    },
    [activePlan, closePanels, openWorkNodeModal, runPlanCommand],
  );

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
      setAssistant({ kind: 'global' });
    } else if (homeFocus.leaseId) {
      selectLease(homeFocus.leaseId);
      if (homeFocus.runId) {
        const lease = leases.find((l) => l.id === homeFocus.leaseId);
        setConflictProgressModal({
          runId: homeFocus.runId,
          title: '解决分支冲突',
          ...(lease ? { lease } : {}),
          subtitle: lease?.branchName ?? node?.title ?? activePlan.brief.title,
        });
      } else setPlanModal('leases');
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
        setAssistant(node.kind === 'root' ? { kind: 'global' } : { kind: 'node', id: node.id });
      } else handleDoubleClickPlanNode(node.id);
    }
    consumeHomeFocus();
  }, [
    activePlan,
    activePlanId,
    homeFocus,
    consumeHomeFocus,
    handleLocatePlanNode,
    handleDoubleClickPlanNode,
    openWorkNodeModal,
    selectLease,
    leases,
    runs,
  ]);

  const panelOpen = Boolean(
    assistant.kind !== 'closed' || convModalState.open || planModal || planFlowModalState.kind === 'open',
  );
  const handleSelectCanvasNode = useCallback(
    (id: string | null) => {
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
    async (fromId: PlanNodeId, toId: PlanNodeId) => {
      if (!activePlan) return;
      const targetNode = activePlan.nodes.find((n) => n.id === toId);
      if (!targetNode) return;
      if (targetNode.kind === 'join') {
        const result = await client.getPlan(activePlan.id);
        if (!result.ok) {
          setCanvasOpError({ message: result.error.message });
          return;
        }
        const target = result.value.nodes.find((n) => n.id === toId);
        if (target?.kind !== 'join') return;
        const nextDeps = target.dependsOn?.includes(fromId)
          ? target.dependsOn
          : [...target.dependsOn, fromId];
        await runPlanCommand({
          type: 'plan.join_patch',
          planId: activePlan.id,
          planNodeId: targetNode.id,
          dependsOn: nextDeps,
        });
      } else {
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
      }
    },
    [activePlan, runPlanCommand, client],
  );

  const openQuickCreateTab = useCallback(
    (sourceNodeId: PlanNodeId, anchorClient: { readonly x: number; readonly y: number }) => {
      if (!activePlan || planFlowModalState.kind === 'open') return;
      const src = activePlan.nodes.find((n) => n.id === sourceNodeId);
      setQuickCreate({
        open: true,
        mode: 'tab',
        anchorClient,
        sourceNodeId,
        ...(src && src.kind !== 'root'
          ? {
              contextSummaryLabel: `续接自「${src.title}」输出`,
              ...(src.deliverySummary ? { contextPreviewText: src.deliverySummary } : {}),
            }
          : {}),
      });
    },
    [activePlan, planFlowModalState.kind],
  );

  const openQuickCreateDetached = useCallback((clientX: number, clientY: number, centered = false) => {
    const flowPos = canvasActionsRef.current?.flowPositionFromClient?.(clientX, clientY) ?? {
      x: 200,
      y: 200,
    };
    setQuickCreate({
      open: true,
      mode: 'detached',
      centered,
      anchorClient: { x: clientX, y: clientY },
      flowPos,
      contextSummaryLabel: '独立起点（无父节点，不继承其他节点的分支）',
    });
  }, []);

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
      const preview = buildDerivedNodeContextPrompt({
        selectedNodes,
        selectedMaterials,
        workStatesById: mergedWorkStatesById,
      });
      const labelParts: string[] = [];
      if (selectedNodes.length > 0) labelParts.push(`${selectedNodes.length} 个节点`);
      if (selectedMaterials.length > 0) labelParts.push(`${selectedMaterials.length} 份素材`);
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
        contextSummaryLabel: `引用 ${labelParts.join(' · ')}（无父独立派生）`,
        contextPreviewText: preview,
      });
    },
    [mergedWorkStatesById],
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
      const srcNodes = quickCreate.selectedNodes ?? [];
      let srcMaterials = quickCreate.selectedMaterials ?? [];
      let context = quickCreate.contextPreviewText ?? '';
      // Execution resolves selected nodes by id. Keep the clipped preview out of the task.
      const resolveAtDispatch = isMultiselect && payload.kind === 'agent';
      if (resolveAtDispatch) context = '';
      if (srcMaterials.length) {
        try {
          const saved = await canvasActionsRef.current?.reloadSidecarFromServer?.({
            requireSaved: true,
            materialIds: srcMaterials.map((m) => m.id),
          });
          if (!saved) throw Error('画布保存失败，请重试');
          const latest = new Map(saved.state.materials.map((material) => [material.id, material]));
          srcMaterials = srcMaterials.map(({ id }) => {
            const material = latest.get(id);
            if (!material) throw Error('所选素材已移除');
            if (!('snapshot' in material)) {
              const value = materialRegions?.get(material.id)?.values.get('material-body');
              if (value?.kind !== 'material-body') throw Error('请展开所选素材，等待加载完成');
              return { ...value.material, ...material };
            }
            return material;
          });
          const materialRefs = await prepareMaterialContext(client, activePlan.id, srcMaterials);
          context = buildDerivedNodeContextPrompt({
            selectedMaterials: srcMaterials,
            selectedNodes: resolveAtDispatch ? [] : srcNodes,
            workStatesById: mergedWorkStatesById,
            materialRefs,
          });
        } catch (e) {
          setCanvasOpError({ message: e instanceof Error ? e.message : '无法读取完整素材' });
          return;
        }
      }
      const images = [...materialImages(srcMaterials), ...('images' in payload ? payload.images : [])];
      const sourceRefs =
        isMultiselect && (srcNodes.length > 0 || srcMaterials.length > 0)
          ? {
              nodeIds: srcNodes.map((n) => n.id),
              materialIds: srcMaterials.map((m) => m.id),
            }
          : undefined;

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
        const mergedGoal = combineContextAndPrompt(context, payload.prompt);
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
        if (ok) {
          setQuickCreate((prev) => ({ ...prev, open: false }));
          if (isMultiselect) {
            setMultiSelectedIds([]);
            canvasActionsRef.current?.clearSidecarSelection?.();
          }
        }
        return;
      }

      if (payload.kind === 'agent') {
        const fallbackTitle =
          quickCreate.selectedMaterials?.[0]?.title ??
          quickCreate.selectedNodes?.[0]?.title ??
          payload.agentLabel;
        const cleanTitle = payload.prompt.replace(/\s+/g, ' ').trim().slice(0, 22) || fallbackTitle;
        const mergedGoal = isMultiselect ? combineContextAndPrompt(context, payload.prompt) : payload.prompt;
        const ok = await runPlanCommand(
          {
            type: 'plan.branch_add',
            planId: activePlan.id,
            kind: 'run',
            title: cleanTitle,
            goal: mergedGoal,
            agentId: asAgentId(payload.agentId),
            draft: !conversationWorkspaceId,
            ...(isTab ? { parentNodeId: quickCreate.sourceNodeId! } : { detached: true }),
            ...(sourceRefs ? { sourceRefs } : {}),
            ...(images.length > 0 ? { images } : {}),
          },
          { desiredPos },
        );
        if (ok) {
          setQuickCreate((prev) => ({ ...prev, open: false }));
          if (isMultiselect) setMultiSelectedIds([]);
        }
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
        if (ok) {
          setQuickCreate((prev) => ({ ...prev, open: false }));
        }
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
        if (ok) {
          setQuickCreate((prev) => ({ ...prev, open: false }));
        }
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
        if (ok) {
          setQuickCreate((prev) => ({ ...prev, open: false }));
        }
        return;
      }

      if (payload.kind === 'branch_merge') {
        const targetBranch = payload.targetBranch || defaultBase;
        const isActiveCanvasBranch = quickCreateBranchDefaults.canvasActiveBranches.includes(targetBranch);
        const isMain = !isActiveCanvasBranch && targetBranch === defaultBase;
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
            requiresApproval: isMain,
            draft: false,
            ...(parentNodeIds.length > 0 ? { parentNodeIds } : { detached: true }),
          },
          { desiredPos },
        );
        if (ok) {
          setQuickCreate((prev) => ({ ...prev, open: false }));
          if (isMultiselect) setMultiSelectedIds([]);
        }
      }
    },
    [
      materialRegions?.get,
      activePlan,
      defaultMountWorkspace?.worktree?.defaultBaseBranch,
      conversationWorkspaceId,
      client,
      mergedWorkStatesById,
      quickCreate,
      quickCreateBranchDefaults.canvasActiveBranches,
      forkSources,
      runPlanCommand,
    ],
  );

  const handleOpenLandGate = useCallback(
    (nodeId: PlanNodeId) => {
      if (!activePlan) return;
      setSelectedPlanNodeId(nodeId);
      const targetNode = activePlan.nodes.find((n) => n.id === nodeId);
      if (targetNode?.draft) {
        setPlanModal('draft');
        return;
      }
      setPlanModal('land');
      if (
        (targetNode?.kind === 'land' || targetNode?.kind === 'branch_merge') &&
        (targetNode.status === 'awaiting_approval' || targetNode.status === 'failed')
      ) {
        void runPlanCommand({
          type: 'plan.land_preflight',
          planId: activePlan.id,
          planNodeId: nodeId,
        });
      }
    },
    [activePlan, runPlanCommand],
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
      selectedPlanNode?.kind === 'work' &&
      selectedPlanNode.workId &&
      convModalState.planNodeId === selectedPlanNode.id
    )
      handleDoubleClickPlanNode(selectedPlanNode.id);
    if (planModal === 'overview' && selectedPlanNode?.kind === 'run' && selectedPlanNode.runId)
      handleDoubleClickPlanNode(selectedPlanNode.id);
  }, [planModal, convModalState, selectedPlanNode, handleDoubleClickPlanNode]);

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

  // Keyboard shortcuts when no modal is open: Delete/Backspace deletes selected draft node; Escape clears selection
  useEffect(() => {
    if (materialAction || panelOpen || createModalOpen || runFlowModal.open) return;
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
        setSelectedPlanNodeId(null);
        setMultiSelectedIds([]);
        return;
      }
      if ((ev.key === 'Delete' || ev.key === 'Backspace') && activePlan && selectedPlanNodeId) {
        const targetNode = activePlan.nodes.find((node) => node.id === selectedPlanNodeId);
        if (!targetNode?.draft || targetNode.kind === 'root') return;
        ev.preventDefault();
        if (!window.confirm(`删除「${targetNode.title}」及其下游草稿？此操作无法撤销。`)) return;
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
    materialAction,
    createModalOpen,
    runPlanCommand,
    runFlowModal.open,
    selectedPlanNodeId,
  ]);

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
    if (req.target.kind === 'plan-pane') {
      const cx = req.clientX ?? window.innerWidth * 0.42;
      const cy = req.clientY ?? window.innerHeight * 0.42;
      const items: ContextMenuItem[] = [
        {
          kind: 'item',
          id: 'plan-pane-new-chat-node',
          label: '在此处新建对话节点',
          onSelect: () => openQuickCreateDetached(cx, cy),
        },
        materialMenu(setMaterialAction, { anchor: { x: cx, y: cy } }),
        {
          kind: 'submenu',
          id: 'plan-pane-sys-cmds',
          label: '系统指令',
          children: [
            {
              kind: 'item',
              id: 'plan-pane-sys-fork',
              label: '拉出分支',
              disabled: defaultMountWorkspace?.isolation !== 'worktree',
              disabledReason: '当前工作区未开启 Git 独立工作树，请前往工作区设置开启',
              onSelect: () => {
                const flowPos = canvasActionsRef.current?.flowPositionFromClient?.(cx, cy) ?? {
                  x: 200,
                  y: 200,
                };
                setQuickCreate({
                  open: true,
                  mode: 'detached',
                  anchorClient: { x: cx, y: cy },
                  flowPos,
                  initialItemType: 'branch_fork',
                });
              },
            },
            {
              kind: 'item',
              id: 'plan-pane-sys-merge',
              label: '合回分支',
              onSelect: () => {
                const flowPos = canvasActionsRef.current?.flowPositionFromClient?.(cx, cy) ?? {
                  x: 200,
                  y: 200,
                };
                setQuickCreate({
                  open: true,
                  mode: 'detached',
                  anchorClient: { x: cx, y: cy },
                  flowPos,
                  initialItemType: 'branch_merge',
                });
              },
            },
            {
              kind: 'item',
              id: 'plan-pane-sys-lock-acquire',
              label: '申请资源锁',
              onSelect: () => {
                const flowPos = canvasActionsRef.current?.flowPositionFromClient?.(cx, cy) ?? {
                  x: 200,
                  y: 200,
                };
                setQuickCreate({
                  open: true,
                  mode: 'detached',
                  anchorClient: { x: cx, y: cy },
                  flowPos,
                  initialItemType: 'lock_acquire',
                });
              },
            },
            {
              kind: 'item',
              id: 'plan-pane-sys-lock-release',
              label: '释放资源锁',
              onSelect: () => {
                const flowPos = canvasActionsRef.current?.flowPositionFromClient?.(cx, cy) ?? {
                  x: 200,
                  y: 200,
                };
                setQuickCreate({
                  open: true,
                  mode: 'detached',
                  anchorClient: { x: cx, y: cy },
                  flowPos,
                  initialItemType: 'lock_release',
                });
              },
            },
          ],
        },
        { kind: 'separator', id: 'plan-pane-sep-bb' },
        {
          kind: 'item',
          id: 'plan-pane-new-annotation',
          label: '新建注释区域',
          onSelect: () => canvasActionsRef.current?.createAnnotationAt?.({ x: cx, y: cy }),
        },
        {
          kind: 'item',
          id: 'plan-pane-undo-bb',
          label: '撤回黑板操作 (Ctrl+Z)',
          onSelect: () => canvasActionsRef.current?.undoBlackboard?.(),
        },
        { kind: 'separator', id: 'plan-pane-sep-layout' },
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
          label: showArchived ? `隐藏历史节点 (${historyNodeCount})` : `显示历史节点 (${historyNodeCount})`,
          onSelect: () => setShowArchived((v) => !v),
        });
      }
      return items;
    }

    if (req.target.kind === 'plan-node') {
      const targetNodeId = req.target.nodeId;
      const node = activePlan.nodes.find((n) => n.id === targetNodeId);
      if (!node) return null;
      const items: ContextMenuItem[] = [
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
          label: 'Tab 添加下游节点',
          onSelect: () => {
            const anchor = canvasActionsRef.current?.screenPosForNodeRight?.(node.id) ?? {
              x: req.clientX ?? window.innerWidth * 0.45,
              y: req.clientY ?? window.innerHeight * 0.38,
            };
            openQuickCreateTab(node.id, anchor);
          },
        },
      ];

      if (['planner', 'root', 'run', 'work', 'branch_fork'].includes(node.kind))
        items.push(materialMenu(setMaterialAction, { node }));
      if (node.kind === 'planner') {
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
          label: '检查并合回',
          onSelect: () => handleOpenLandGate(node.id),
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
      if (node.draft) {
        items.push(
          {
            kind: 'item',
            id: 'plan-node-confirm-draft',
            label: '确认草稿',
            onSelect: () => {
              void runPlanCommand({
                type: 'plan.branch_confirm',
                planId: activePlan.id,
                planNodeIds: [node.id],
              });
            },
          },
          {
            kind: 'item',
            id: 'plan-node-delete-draft',
            label: '删除草稿',
            danger: true,
            onSelect: () => {
              if (!window.confirm(`删除「${node.title}」及其下游草稿？此操作无法撤销。`)) return;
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
        items.push(
          {
            kind: 'item',
            id: 'plan-node-edit-join',
            label: '编辑依赖',
            onSelect: () => {
              setSelectedPlanNodeId(node.id);
              setPlanModal('join');
            },
          },
          {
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
          },
        );
      }
      if (node.kind === 'land' && !node.draft) {
        items.push({
          kind: 'item',
          id: 'plan-node-open-land',
          label: '检查并合入',
          onSelect: () => handleOpenLandGate(node.id),
        });
      }
      if (node.kind === 'work' || (node.kind === 'run' && node.runId)) {
        items.push({
          kind: 'item',
          id: 'plan-node-open-conv',
          label: '查看对话',
          onSelect: () => handleDoubleClickPlanNode(node.id),
        });
      }
      if (node.kind === 'work' && (!node.draft || Boolean(node.flowId || node.inlineFlow || node.workId))) {
        items.push({
          kind: 'item',
          id: 'plan-node-open-flow',
          label: '查看流程',
          onSelect: () => handleOpenFlowModal(node.id),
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
      if (node.kind !== 'root' && node.kind !== 'join' && !node.draft) {
        items.push({
          kind: 'item',
          id: 'plan-node-fork-archive',
          label: '归档 / 换路',
          onSelect: () => {
            setSelectedPlanNodeId(node.id);
            setPlanModal('fork');
          },
        });
      }
      return items;
    }

    if (req.target.kind === 'bb-material') {
      const { materialId } = req.target;
      return [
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
      if (planNode?.kind === 'gate' && runtimeNode?.status === 'awaiting' && ws) {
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
          <strong>尚未选择规划图 (Plan)</strong>
          <p className="muted" style={{ margin: '6px 0 12px' }}>
            可从侧栏点击「新建规划」进入画布，或直接灌入自研示例模板体验活树拓扑画布。
          </p>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn-amber-solid"
              disabled={busySeed}
              onClick={() => void handleSeedFromCanvas()}
            >
              {busySeed ? '灌入中...' : '灌入自研种子'}
            </button>
            <button type="button" onClick={() => setCreateModalOpen(true)}>
              + 新建规划图
            </button>
            <select
              aria-label="从模板新建 Plan"
              data-testid="template-plan-select"
              value=""
              onChange={(e) => void handleTemplateSelect(e.target.value)}
            >
              <option value="">+ 模板...</option>
              {WEB_DOGFOOD_TEMPLATES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.id} · {t.title}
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

  return (
    <div
      className="canvas-shell-unified"
      data-testid="runtime-canvas-shell"
      role="application"
      aria-label="规划画布"
      onDragOver={(e) => {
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
        if (!e.dataTransfer.types.includes('Files')) return;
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

      {/* Header strip */}
      <header className="stage-header-bar plan-header" data-testid="plan-header">
        <div className="row plan-header-info">
          <button
            type="button"
            className="pill accent"
            data-testid="plan-settings-btn"
            title={`规划设置 · ${activeWorkTypeName}，点击查看执行设置与助理提示词`}
            onClick={() => setPlanModal('settings')}
          >
            规划图
          </button>
          <InlineTitleEditor
            title={activePlan.brief.title}
            onSave={(nextTitle) => updatePlanMeta({ title: nextTitle })}
            testIdPrefix="stage-plan-title"
          />
          <PinToggleButton
            size="md"
            pinned={Boolean(activePlan.pinned)}
            testId="stage-plan-pin-btn"
            onToggle={() => void updateMetaSafe(() => updatePlanMeta({ pinned: !activePlan.pinned }))}
          />
          <InlineTagList
            tags={activePlan.tags ?? []}
            maxVisible={4}
            allTags={allTags}
            onChangeTags={(nextTags) => updatePlanMeta({ tags: nextTags })}
            testId="stage-plan-tags"
          />
          {boundWorkspace && (
            <span className="pill" title={boundWorkspace.rootPath}>
              {getWorkspaceDisplayName(boundWorkspace)}
            </span>
          )}
          {(() => {
            const planSummary = plans.find((p) => p.id === activePlan.id);
            return (
              <UsageMetricPill
                usage={planSummary?.usage}
                activeDurationMs={planSummary?.activeDurationMs}
                timing={activePlan.timing ?? planSummary?.timing}
                testId="stage-plan-usage"
              />
            );
          })()}
          {planLease && (
            <BranchStatusBar
              routeOnly
              workspace={defaultMountWorkspace}
              lease={planLease}
              onBranchChanged={(lid) => {
                if (lid) selectLease(lid);
              }}
            />
          )}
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
              分支对比与合并 ({planMountedLeases.length + (planLease ? 1 : 0)})
            </button>
          )}
        </div>
        <div className="row plan-header-actions">
          <button
            type="button"
            aria-label="规划助理"
            aria-expanded={globalOpen}
            data-testid="plan-assistant-btn"
            onClick={globalOpen ? closePanels : openAssistant}
          >
            <span className="plan-assistant-full">规划助理</span>
            <span className="plan-assistant-short">助理</span>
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
                className={hasLeaseAlert ? 'btn-amber-outline' : ''}
                title="查看当前画布工作树状态与工作区资源锁状态"
                onClick={() => setEngineeringStatusOpen(true)}
              >
                工程状态
                <span className="plan-engineering-count">
                  {hasLeaseAlert ? ' · 分支异常' : ''}
                  {engLeaseCount > 0 ? ` · ${engLeaseCount} 分支` : ''}
                  {activeLockCount > 0 ? ` · ${activeLockCount} 锁` : ''}
                </span>
              </button>
            );
          })()}
        </div>
      </header>

      {/* Main Split: Canvas Left + Resizable Assistant Panel Right */}
      <div className="canvas-body-split" ref={splitContainerRef}>
        <section className="canvas-pane-center">
          {(conflictedWorkLeases.length > 0 || resolvingWorkLeases.length > 0) && (
            <div className="plan-conflict-alert-bar" data-testid="plan-conflict-alert-bar">
              <div className="row" style={{ gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
                {conflictedWorkLeases.length > 0 && (
                  <span className="pill red mono">{conflictedWorkLeases.length} 个子工作合入冲突</span>
                )}
                {resolvingWorkLeases.length > 0 && (
                  <span className="pill wait mono merge-resolving-pill">
                    {resolvingWorkLeases.length} 个正在 AI 解冲突…
                  </span>
                )}
                <span className="muted" style={{ fontSize: 12 }}>
                  {conflictedWorkLeases.length > 0
                    ? '可一键自动匹配执行智能体解冲突、校验并继续合入规划分支。'
                    : 'AI 解冲突完成后将自动复检并继续合入规划分支。'}
                </span>
              </div>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                {conflictedWorkLeases.length > 0 && (
                  <button
                    type="button"
                    className="btn-amber-solid"
                    data-testid="plan-batch-resolve-conflicts-btn"
                    disabled={batchResolvingConflicts}
                    onClick={() => void handleBatchResolveConflicts()}
                  >
                    {batchResolvingConflicts
                      ? '正在派发…'
                      : conflictedWorkLeases.length > 1
                        ? `一键全部 AI 解冲突并合入 (${conflictedWorkLeases.length})`
                        : 'AI 解冲突并合入'}
                  </button>
                )}
                <button
                  type="button"
                  data-testid="plan-conflict-open-branches-btn"
                  onClick={() => {
                    const first = conflictedWorkLeases[0] ?? resolvingWorkLeases[0];
                    if (first) selectLease(first.id);
                    setPlanModal('leases');
                  }}
                >
                  查看分支对比
                </button>
              </div>
            </div>
          )}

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
            <PlanTopologyCanvas
              key={activePlan.id}
              planId={activePlan.id}
              emptyGuide={
                !panelOpen && !quickCreate.open && !materialAction && pendingAssistantPlanId !== activePlan.id
                  ? {
                      onChat: openAssistant,
                      onCreate: (x, y) => openQuickCreateDetached(x, y, true),
                      onMaterial: (x, y) =>
                        setMaterialAction({ mode: 'text', anchor: { x, y, centered: true } }),
                    }
                  : undefined
              }
              sidecarClient={client}
              previewWorkspaceId={planWorkspaceId}
              session={canvas.session}
              nodes={canvas.projected?.nodes ?? activePlan.nodes}
              edges={canvas.projected?.edges ?? activePlan.edges}
              workStatesById={mergedWorkStatesById}
              flows={canvasConfig?.flows ?? []}
              agents={canvasConfig?.agents ?? []}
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
              onOpenNodeChat={handleOpenNodeChat}
              onSelectNode={handleSelectCanvasNode}
              onOpenNodeLocks={handleOpenNodeLocks}
              onSidecarSaveError={(message) => setCanvasOpError({ message })}
              onDoubleClickPlanNode={handleDoubleClickPlanNode}
              onMaterialOpen={(material) => setMaterialAction({ mode: 'detail', material })}
              onOpenSubGateModal={handleOpenSubGateModal}
              onToggleMultiSelect={(nodeId, checked) =>
                setMultiSelectedIds((prev) =>
                  checked ? [...new Set([...prev, nodeId])] : prev.filter((id) => id !== nodeId),
                )
              }
              onOpenFlowModal={handleOpenFlowModal}
              onOpenLandGate={handleOpenLandGate}
              onQuickResolveWorkConflict={handleQuickResolveWorkConflict}
              onOpenCustomResolveConflict={handleOpenCustomResolveConflict}
              onContinueWorkMerge={handleContinueWorkMerge}
              onAbortWorkMerge={handleAbortWorkMerge}
              onOpenWorkResolveProgress={handleOpenWorkResolveProgress}
              onOpenWorkBranchDiff={handleOpenWorkBranchDiff}
              onClearMultiSelection={() => setMultiSelectedIds([])}
              onConfirmDraftNode={async (nodeId) => {
                await runPlanCommand({
                  type: 'plan.branch_confirm',
                  planId: activePlan.id,
                  planNodeIds: [nodeId],
                });
              }}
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
              onConnectWire={handleConnectWire}
            />

            <PlanFlowModal
              open={planFlowModalState.kind === 'open' && Boolean(planFlowModalNode)}
              planNode={planFlowModalNode}
              focusNodeId={
                planFlowModalState.kind === 'open' ? (planFlowModalState.focusNodeId ?? null) : null
              }
              workStatesById={mergedWorkStatesById}
              workLoadErrorsById={workLoadErrorsById}
              flows={canvasConfig?.flows ?? []}
              agents={canvasConfig?.agents ?? []}
              suspended={convModalState.open && convModalState.planNodeId === planFlowModalNode?.id}
              branchByWorkId={branchByWorkId}
              onClose={() => setPlanFlowModalState({ kind: 'closed' })}
              onOpenStepChat={(planNodeId, workId, nodeId) => {
                openWorkNodeModal(planNodeId, workId, nodeId, 'conversation');
              }}
              onOpenGateApproval={(planNodeId, workId, nodeId) => {
                setPlanFlowModalState({ kind: 'closed' });
                void handleOpenSubGateModal(planNodeId, workId, nodeId);
              }}
              onQuickResolveWorkConflict={handleQuickResolveWorkConflict}
              onOpenCustomResolveConflict={handleOpenCustomResolveConflict}
              onContinueWorkMerge={handleContinueWorkMerge}
              onAbortWorkMerge={handleAbortWorkMerge}
              onOpenWorkResolveProgress={handleOpenWorkResolveProgress}
              onOpenWorkBranchDiff={handleOpenWorkBranchDiff}
            />

            {quickCreate.open && (
              <CanvasQuickCreatePopover
                open={quickCreate.open}
                mode={quickCreate.mode}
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
                contextItems={[
                  ...(quickCreate.selectedMaterials ?? []).map((m) => ({
                    id: m.id,
                    kindLabel:
                      m.source.kind === 'turn'
                        ? '轮次结论'
                        : m.source.kind === 'artifact'
                          ? '产物文件'
                          : '代码改动',
                    title: m.title,
                    detail: `#${m.source.snapshotHash.slice(0, 7)}`,
                  })),
                  ...(quickCreate.selectedNodes ?? []).map((n) => ({
                    id: n.id,
                    kindLabel: n.kind === 'work' ? '轻度流' : n.kind === 'run' ? '对话节点' : '节点',
                    title: n.title,
                  })),
                ]}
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
                onSubmit={handleQuickCreateSubmit}
                onClose={() => setQuickCreate((prev) => ({ ...prev, open: false }))}
              />
            )}

            {/* Only one node inspector is visible at a time. */}
            <NodeConversationModal
              open={convModalState.open && !planModal && assistant.kind === 'closed'}
              title={convModalPlanNode?.title ?? convModalWork?.title ?? '节点对话'}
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
              {...(convModalPlanNode && convModalPlanNode.kind !== 'root' && convModalPlanNode.kind !== 'join'
                ? {
                    planNodeActions: {
                      onAnchorToAssistant: () => handleOpenNodeChat(convModalPlanNode.id),
                      onForkAlternative: () => {
                        setSelectedPlanNodeId(convModalPlanNode.id);
                        setConvModalState({ open: false, planNodeId: null });
                        setPlanModal('fork');
                      },
                    },
                  }
                : {})}
              {...(convModalPlanNode?.kind === 'run'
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
                  {
                    settings: '执行设置与提示词',
                    draft: '任务草稿',
                    wait: '等待交付',
                    join: '汇合',
                    branch_fork: '拉出分支',
                    lock_node: '资源锁',
                    land: selectedPlanNode?.kind === 'land' ? '合入主线' : '合回分支',
                    fork: '换路或归档',
                    overview: '任务概览',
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
                              if (
                                window.confirm(
                                  `删除「${selectedPlanNode.title}」及其下游草稿？此操作无法撤销。`,
                                )
                              ) {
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
                onClose={() => setPlanModal(null)}
              >
                <div className="plan-editor-modal-body col" style={{ gap: 10 }}>
                  {planModal === 'overview' && selectedPlanNode && (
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
                        <p>尚未创建会话</p>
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
                          testId="drawer-wait-note-input"
                          submitTestId="drawer-wait-feed-btn"
                          submitLabel="确认投喂"
                          allowEmptySubmit
                          placeholder="填写外部交付说明或确认备注（支持粘贴/拖拽截图）..."
                          value={waitNotes[selectedPlanNode.id] ?? ''}
                          onChange={(nextVal) =>
                            setWaitNotes((p) => ({ ...p, [selectedPlanNode.id]: nextVal }))
                          }
                          attachments={waitAttachments[selectedPlanNode.id] ?? []}
                          onChangeAttachments={(nextAtts) =>
                            setWaitAttachments((p) => ({ ...p, [selectedPlanNode.id]: nextAtts }))
                          }
                          onSubmit={async () => {
                            const nodeId = selectedPlanNode.id;
                            const atts = waitAttachments[nodeId] ?? [];
                            const note = waitNotes[nodeId]?.trim() || '已确认投喂';
                            const ok = await runPlanCommand({
                              type: 'plan.wait_feed',
                              planId: activePlan.id,
                              planNodeId: nodeId,
                              note,
                              ...(atts.length > 0 ? { attachments: atts } : {}),
                            });
                            if (ok) {
                              setWaitNotes((p) => ({ ...p, [nodeId]: '' }));
                              setWaitAttachments((p) => ({ ...p, [nodeId]: [] }));
                              setPlanModal(null);
                            }
                          }}
                        />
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
                            <label className="col" style={{ gap: 3 }}>
                              <span className="muted">任务目标</span>
                              <textarea
                                rows={5}
                                data-testid="drawer-draft-goal-input"
                                placeholder="描述任务目标和交付要求"
                                value={draftGoalEdits[selectedPlanNode.id] ?? selectedPlanNode.goal ?? ''}
                                onChange={(e) =>
                                  setDraftGoalEdits((p) => ({ ...p, [selectedPlanNode.id]: e.target.value }))
                                }
                              />
                            </label>
                            {selectedPlanNode.kind === 'join' && (
                              <div className="col" style={{ gap: 8 }}>
                                <div className="muted" style={{ fontSize: 12 }}>
                                  纯捆扎同步屏障：等待所有上游节点完成后，自动聚合摘要并放行下游节点（不会额外启动
                                  CLI 执行）。
                                </div>
                                <JoinDependencyDetailsView
                                  nodes={canvas.full.nodes}
                                  joinNode={selectedPlanNode}
                                  branchByWorkId={branchByWorkId}
                                  onLocateNode={handleLocatePlanNode}
                                />
                              </div>
                            )}
                            {selectedPlanNode.kind === 'land' && (
                              <>
                                <label className="col" style={{ gap: 3 }}>
                                  <span className="muted">目标主线分支</span>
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
                                  <span>合入后自动清理规划分支 worktree</span>
                                </label>
                              </>
                            )}
                            {selectedPlanNode.kind !== 'wait' &&
                              selectedPlanNode.kind !== 'join' &&
                              selectedPlanNode.kind !== 'land' && (
                                <>
                                  {selectedPlanNode.kind === 'work' && (
                                    <>
                                      <div className="ns-seg-bar">
                                        {['单步执行', '轻度流程'].map((text, i) => (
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
                                                  临时轻度流 · {selectedPlanNode.inlineFlow.name} ·{' '}
                                                  {
                                                    selectedPlanNode.inlineFlow.nodes.filter(
                                                      (n) => n.kind === 'task',
                                                    ).length
                                                  }{' '}
                                                  个步骤
                                                </strong>
                                                <details>
                                                  <summary>查看流程</summary>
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
                            {selectedPlanNode.kind !== 'join' && (
                              <details className="draft-advanced">
                                <summary>高级设置</summary>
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
                                <label className="col" style={{ gap: 3 }}>
                                  <span className="muted">上游节点</span>
                                  <select
                                    data-testid="drawer-draft-parent-select"
                                    value={
                                      draftParentEdits[selectedPlanNode.id] ??
                                      getParentNodeIdOf(selectedPlanNode.id)
                                    }
                                    onChange={(e) =>
                                      setDraftParentEdits((p) => ({
                                        ...p,
                                        [selectedPlanNode.id]: e.target.value,
                                      }))
                                    }
                                  >
                                    {activePlan.nodes
                                      .filter((n) => n.id !== selectedPlanNode.id && n.status !== 'archived')
                                      .map((n) => (
                                        <option key={n.id} value={n.id}>
                                          {n.title}
                                        </option>
                                      ))}
                                  </select>
                                </label>
                              </details>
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
                      <strong>汇合 · {selectedPlanNode.title}</strong>
                      <span className="muted" style={{ fontSize: 12 }}>
                        纯捆扎同步屏障：等待所有上游节点完成并合入规划分支后，自动聚合交付摘要并放行下游节点（不会启动额外
                        CLI）。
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
                                  onChange={(e) =>
                                    setJoinDepsEdit((prev) =>
                                      e.target.checked ? [...prev, n.id] : prev.filter((id) => id !== n.id),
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
                          onClick={() =>
                            void runPlanCommand({
                              type: 'plan.join_patch',
                              planId: activePlan.id,
                              planNodeId: selectedPlanNode.id,
                              title: joinTitleEdit,
                              dependsOn: joinDepsEdit,
                            })
                          }
                        >
                          保存依赖
                        </button>
                        {selectedPlanNode.draft && (
                          <button
                            type="button"
                            className="btn-amber-solid"
                            onClick={() =>
                              void runPlanCommand({
                                type: 'plan.branch_confirm',
                                planId: activePlan.id,
                                planNodeIds: [selectedPlanNode.id],
                              }).then((ok) => {
                                if (ok) setPlanModal(null);
                              })
                            }
                          >
                            确认汇合点
                          </button>
                        )}
                        <button
                          type="button"
                          className="danger"
                          data-testid="drawer-join-remove-btn"
                          onClick={() =>
                            void runPlanCommand({
                              type: 'plan.join_remove',
                              planId: activePlan.id,
                              planNodeId: selectedPlanNode.id,
                              by: 'human',
                            }).then((ok) => {
                              if (ok) setPlanModal(null);
                            })
                          }
                        >
                          拆除汇合点
                        </button>
                      </div>
                    </div>
                  )}

                  {planModal === 'branch_fork' && selectedPlanNode?.kind === 'branch_fork' && (
                    <div className="card-subtle col drawer-panel" data-testid="drawer-branch-fork-panel">
                      <strong>拉出分支：{selectedPlanNode.title}</strong>
                      <div className="col mono" style={{ gap: 4, fontSize: 12 }}>
                        <span>目标分支名：{selectedPlanNode.branchName ?? '（自动生成）'}</span>
                        <span>基准分支：{selectedPlanNode.baseBranch ?? 'main'}</span>
                        <span>
                          状态：
                          {selectedPlanNode.status === 'failed'
                            ? '拉出失败'
                            : selectedPlanNode.status === 'completed'
                              ? '已拉出'
                              : selectedPlanNode.status === 'running'
                                ? '正在拉出'
                                : selectedPlanNode.draft
                                  ? '草稿'
                                  : '等待执行'}
                        </span>
                        {selectedPlanNode.effectiveCwd && (
                          <span className="muted">工作目录：{selectedPlanNode.effectiveCwd}</span>
                        )}
                        {selectedPlanNode.errorMessage && (
                          <div role="alert" style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                            {selectedPlanNode.errorMessage}
                          </div>
                        )}
                      </div>
                      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                        {selectedPlanNode.status === 'failed' && (
                          <button
                            type="button"
                            onClick={() =>
                              void runPlanCommand({
                                type: 'plan.branch_confirm',
                                planId: activePlan.id,
                                planNodeIds: [selectedPlanNode.id],
                              })
                            }
                          >
                            重新检查并拉出
                          </button>
                        )}
                        {selectedPlanNode.leaseId && selectedPlanNode.status === 'completed' && (
                          <button
                            type="button"
                            onClick={() => {
                              selectLease(selectedPlanNode.leaseId!);
                              setPlanModal('leases');
                            }}
                          >
                            查看分支 Diff
                          </button>
                        )}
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
                      </div>
                    </div>
                  )}

                  {planModal === 'lock_node' && selectedPlanNode && (
                    <div className="card-subtle col drawer-panel" data-testid="drawer-lock-node-panel">
                      <strong className="resource-lock-ellipsis" title={selectedPlanNode.title}>
                        资源锁 · {selectedPlanNode.title}
                      </strong>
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
                        </div>
                      )}
                    </div>
                  )}

                  {planModal === 'land' &&
                    (selectedPlanNode?.kind === 'land' || selectedPlanNode?.kind === 'branch_merge') && (
                      <div className="card-subtle col drawer-panel" data-testid="drawer-land-panel">
                        <strong>
                          {selectedPlanNode.kind === 'branch_merge' ? '合回分支' : '合入目标分支'}
                        </strong>
                        <span className="muted" style={{ fontSize: 12 }}>
                          {selectedPlanNode.kind === 'branch_merge'
                            ? '合回上游功能分支。修改目标后请重新体检，完成后将放行下游节点。'
                            : `将规划分支（${planLease?.branchName ?? '当前分支'}）合入目标分支，完成后放行下游节点。`}
                        </span>
                        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                          <label className="col" style={{ gap: 3, flex: 1, minWidth: 150 }}>
                            <span className="muted">目标分支</span>
                            <input
                              data-testid="drawer-land-target-input"
                              disabled={
                                selectedPlanNode.status === 'completed' ||
                                selectedPlanNode.status === 'running'
                              }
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
                          <label className="col" style={{ gap: 3, flex: 1, minWidth: 160 }}>
                            <span className="muted">合入方式</span>
                            <select
                              data-testid="drawer-land-style-select"
                              disabled={
                                selectedPlanNode.status === 'completed' ||
                                selectedPlanNode.status === 'running'
                              }
                              value={
                                draftLandStyleEdits[selectedPlanNode.id] ??
                                selectedPlanNode.landingStyle ??
                                'merge'
                              }
                              onChange={(e) =>
                                setDraftLandStyleEdits((p) => ({
                                  ...p,
                                  [selectedPlanNode.id]: e.target.value as 'merge' | 'squash' | 'ff_only',
                                }))
                              }
                            >
                              <option value="merge">保留提交合并 (--no-ff)</option>
                              <option value="squash">压平单提交合并 (squash)</option>
                              <option value="ff_only">仅快进合并 (ff-only)</option>
                            </select>
                          </label>
                        </div>
                        <label className="row" style={{ gap: 6, cursor: 'pointer', fontSize: 12.5 }}>
                          <input
                            type="checkbox"
                            disabled={
                              selectedPlanNode.status === 'completed' || selectedPlanNode.status === 'running'
                            }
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
                          <span>合入后自动清理规划分支 worktree</span>
                        </label>

                        {(() => {
                          const targetBr = (
                            draftLandTargetEdits[selectedPlanNode.id] ??
                            selectedPlanNode.targetBranch ??
                            planLease?.targetBranch ??
                            'main'
                          ).trim();
                          const pf =
                            selectedPlanNode.preflight?.targetBranch === targetBr
                              ? selectedPlanNode.preflight
                              : undefined;
                          const merging =
                            submittingMerge === selectedPlanNode.id || selectedPlanNode.status === 'running';
                          const resolving = selectedPlanNode.mergeStatus === 'resolving';
                          const styleVal =
                            draftLandStyleEdits[selectedPlanNode.id] ??
                            selectedPlanNode.landingStyle ??
                            'merge';
                          const releaseVal =
                            draftLandReleaseEdits[selectedPlanNode.id] ??
                            selectedPlanNode.releaseAfter ??
                            true;
                          return (
                            <>
                              <div
                                className={`land-preflight-card ${pf ? (pf.ready ? 'is-ready' : 'is-blocked') : ''}`}
                                data-testid="drawer-land-preflight-card"
                              >
                                {selectedPlanNode.status === 'completed' ? (
                                  <div className="col" style={{ gap: 4 }}>
                                    <strong>已完成合入：{selectedPlanNode.targetBranch ?? targetBr}</strong>
                                    <span className="muted" style={{ fontSize: 12 }}>
                                      {selectedPlanNode.deliverySummary ?? '已合入目标分支，下游节点已放行。'}
                                    </span>
                                  </div>
                                ) : merging ? (
                                  <strong>正在合入，请等待完成…</strong>
                                ) : resolving ? (
                                  <strong>正在解决冲突，请等待处理完成…</strong>
                                ) : !pf ? (
                                  <span className="muted">
                                    点击「重新体检」检查目标分支工作区是否干净、是否存在冲突。
                                  </span>
                                ) : pf.ready ? (
                                  <div className="col" style={{ gap: 4 }}>
                                    <strong>
                                      {selectedPlanNode.kind === 'branch_merge' &&
                                      selectedPlanNode.mergeStatus === 'conflict'
                                        ? (selectedPlanNode.mergeErrorMessage ??
                                          '合入遇到冲突，请处理后继续合入')
                                        : selectedPlanNode.mergeStatus === 'resolved'
                                          ? '冲突已解决，请确认合入'
                                          : pf.alreadyLanded
                                            ? `目标分支 ${pf.targetBranch} 已包含全部改动`
                                            : `体检通过，可合入 ${pf.targetBranch}`}
                                    </strong>
                                    <span className="mono muted" style={{ fontSize: 12 }}>
                                      {pf.sourceBranch
                                        ? `${pf.sourceBranch} → ${pf.targetBranch}`
                                        : pf.targetBranch}{' '}
                                      {selectedPlanNode.kind === 'branch_merge' &&
                                      (selectedPlanNode.sourceLeaseIds?.length ?? 0) > 1
                                        ? null
                                        : ` · +${pf.ahead} 领先 / -${pf.behind} 落后`}
                                    </span>
                                  </div>
                                ) : (
                                  <div className="col" style={{ gap: 5 }}>
                                    <strong>
                                      合入前置体检受阻：{pf.blockerMessage ?? '目标分支暂不可合入'}
                                    </strong>
                                    {pf.hint && <span style={{ fontSize: 12 }}>{pf.hint}</span>}
                                    {pf.targetDirtyFiles && pf.targetDirtyFiles.length > 0 && (
                                      <ul className="land-dirty-files-list mono">
                                        {pf.targetDirtyFiles.map((f) => (
                                          <li key={f}>{f}</li>
                                        ))}
                                      </ul>
                                    )}
                                    {pf.conflictFiles && pf.conflictFiles.length > 0 && (
                                      <ul className="land-dirty-files-list mono">
                                        {pf.conflictFiles.map((f) => (
                                          <li key={f}>冲突: {f}</li>
                                        ))}
                                      </ul>
                                    )}
                                  </div>
                                )}
                              </div>

                              <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                                {selectedPlanNode.status !== 'completed' && (
                                  <>
                                    <button
                                      type="button"
                                      data-testid="drawer-land-preflight-btn"
                                      disabled={
                                        !targetBr ||
                                        merging ||
                                        resolving ||
                                        (selectedPlanNode.status !== 'awaiting_approval' &&
                                          selectedPlanNode.status !== 'failed')
                                      }
                                      onClick={() =>
                                        void runPlanCommand({
                                          type: 'plan.land_preflight',
                                          targetBranch: targetBr,
                                          planId: activePlan.id,
                                          planNodeId: selectedPlanNode.id,
                                        })
                                      }
                                    >
                                      重新体检
                                    </button>
                                    {(
                                      selectedPlanNode.kind === 'branch_merge'
                                        ? selectedPlanNode.sourceLeaseIds?.length
                                        : planLease
                                    ) ? (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const id =
                                            selectedPlanNode.kind === 'branch_merge'
                                              ? selectedPlanNode.sourceLeaseIds?.[0]
                                              : planLease?.id;
                                          if (id) selectLease(id);
                                          setPlanModal('leases');
                                        }}
                                      >
                                        查看分支差异
                                      </button>
                                    ) : null}
                                    <button
                                      type="button"
                                      className="btn-amber-solid"
                                      data-testid="drawer-land-approve-btn"
                                      disabled={
                                        merging ||
                                        resolving ||
                                        (selectedPlanNode.status !== 'awaiting_approval' &&
                                          selectedPlanNode.status !== 'failed') ||
                                        !pf?.ready
                                      }
                                      onClick={async () => {
                                        setSubmittingMerge(selectedPlanNode.id);
                                        try {
                                          await runPlanCommand({
                                            type: 'plan.land_approve',
                                            planId: activePlan.id,
                                            planNodeId: selectedPlanNode.id,
                                            targetBranch: targetBr,
                                            style: styleVal,
                                            releaseAfter: releaseVal,
                                          });
                                        } finally {
                                          setSubmittingMerge(null);
                                        }
                                      }}
                                    >
                                      {merging ? '正在合入…' : `确认合入 ${targetBr}`}
                                    </button>
                                    <button
                                      type="button"
                                      data-testid="drawer-land-manual-btn"
                                      disabled={
                                        selectedPlanNode.status === 'running' ||
                                        targetBr !==
                                          (selectedPlanNode.targetBranch ??
                                            selectedPlanNode.preflight?.targetBranch ??
                                            'main')
                                      }
                                      onClick={() =>
                                        void runPlanCommand({
                                          type: 'plan.land_confirm_manual',
                                          planId: activePlan.id,
                                          planNodeId: selectedPlanNode.id,
                                        }).then((ok) => {
                                          if (ok) setPlanModal(null);
                                        })
                                      }
                                    >
                                      已手动合入，标记完成
                                    </button>
                                  </>
                                )}
                                <button
                                  type="button"
                                  className="danger"
                                  data-testid="drawer-land-remove-btn"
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
                                  {selectedPlanNode.draft ? '删除虚线' : '移除/归档'}
                                </button>
                              </div>
                            </>
                          );
                        })()}
                      </div>
                    )}

                  {planModal === 'fork' &&
                    selectedPlanNode &&
                    selectedPlanNode.kind !== 'root' &&
                    selectedPlanNode.kind !== 'join' && (
                      <div className="card-subtle col drawer-panel" data-testid="drawer-fork-panel">
                        <strong>从上游分叉新决策分支 (B2)</strong>
                        <div className="muted" style={{ fontSize: 12 }}>
                          当前已定框节点「{selectedPlanNode.title}」将保留历史留痕，不硬删桥接下游；新分支 B2
                          将从
                          <span className="mono">
                            {activePlan.nodes.find((n) => n.id === getParentNodeIdOf(selectedPlanNode.id))
                              ?.title ?? '独立起点'}
                          </span>{' '}
                          拉出。
                        </div>
                        <label className="col" style={{ gap: 3 }}>
                          <span className="muted">新分支 B2 标题</span>
                          <input
                            data-testid="drawer-fork-title-input"
                            value={forkTitle}
                            onChange={(e) => setForkTitle(e.target.value)}
                          />
                        </label>
                        <label className="col" style={{ gap: 3 }}>
                          <span className="muted">新分支 B2 目标说明</span>
                          <textarea
                            rows={2}
                            data-testid="drawer-fork-goal-input"
                            value={forkGoal}
                            onChange={(e) => setForkGoal(e.target.value)}
                          />
                        </label>
                        <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            data-testid="drawer-fork-cancel-checkbox"
                            checked={forkCancelOriginal}
                            onChange={(e) => setForkCancelOriginal(e.target.checked)}
                          />
                          <span>同时中止/标记原节点为「已替代」（并清理其未跑虚线）</span>
                        </label>
                        <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                          <button
                            type="button"
                            className="btn-amber-solid"
                            data-testid="drawer-fork-chat-btn"
                            onClick={() =>
                              void runPlanCommand(
                                {
                                  type: 'plan.branch_fork_alternative',
                                  planId: activePlan.id,
                                  targetNodeId: selectedPlanNode.id,
                                  title: forkTitle,
                                  ...(forkGoal.trim() ? { goal: forkGoal.trim() } : {}),
                                  cancelOriginal: forkCancelOriginal,
                                  draft: true,
                                  by: 'human',
                                },
                                { openPlannerDrawer: true },
                              ).then((ok) => {
                                if (ok) setPlanModal(null);
                              })
                            }
                          >
                            创建 B2 并和助理规划
                          </button>
                          <button
                            type="button"
                            data-testid="drawer-fork-only-btn"
                            onClick={() =>
                              void runPlanCommand(
                                {
                                  type: 'plan.branch_fork_alternative',
                                  planId: activePlan.id,
                                  targetNodeId: selectedPlanNode.id,
                                  title: forkTitle,
                                  ...(forkGoal.trim() ? { goal: forkGoal.trim() } : {}),
                                  cancelOriginal: forkCancelOriginal,
                                  draft: true,
                                  by: 'human',
                                },
                                { nextModal: 'draft' },
                              )
                            }
                          >
                            仅创建 B2 草稿预览
                          </button>
                          <button
                            type="button"
                            className="danger"
                            data-testid="drawer-archive-branch-btn"
                            onClick={() =>
                              void runPlanCommand({
                                type: 'plan.branch_remove',
                                planId: activePlan.id,
                                planNodeId: selectedPlanNode.id,
                                archiveOnly: true,
                                by: 'human',
                              }).then((ok) => {
                                if (ok) setPlanModal(null);
                              })
                            }
                          >
                            仅中止并归档原节点
                          </button>
                        </div>
                      </div>
                    )}
                </div>
              </CanvasPanel>
            )}

            {(globalOpen || plannerDrawerNode) && !planModal && (
              <CanvasPanel
                testId="planner-node-drawer"
                label={
                  <>
                    <span className="pill accent">规划助理</span>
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
                    <button
                      type="button"
                      data-testid="assistant-open-settings-btn"
                      onClick={() => setPlanModal('settings')}
                    >
                      设置
                    </button>
                  </>
                }
                onClose={() => setAssistant({ kind: 'closed' })}
              >
                <div className="planner-node-drawer-body">
                  {canvas.full && (
                    <AssistantChatPanel
                      key={plannerDrawerNode?.id ?? activePlan.id}
                      activePlan={canvas.full}
                      onOpenSettings={() => setPlanModal('settings')}
                      anchorNode={plannerDrawerNode}
                      onClearAnchor={() => setAssistant({ kind: 'closed' })}
                      onExtractMaterial={handleExtractMaterial}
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

          <div className="canvas-draft-bar" data-testid="canvas-draft-bar">
            {pendingGates.length > 0 && activePendingGate ? (
              <>
                <div
                  className="row canvas-pending-gate-info"
                  data-testid="pending-gate-summary"
                  style={{ fontSize: 12.5, gap: 8, minWidth: 0, flexWrap: 'wrap' }}
                >
                  <span className="pill ask">待审批门禁</span>
                  <strong>
                    {pendingGates.length} 项门禁待审批 · {activePendingGate.workTitle} /{' '}
                    {activePendingGate.nodeName}
                  </strong>
                </div>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  {pendingGates.length > 1 && (
                    <div className="row" style={{ gap: 4 }}>
                      <button
                        type="button"
                        data-testid="pending-gate-prev-btn"
                        onClick={() => {
                          const prevIdx =
                            (activePendingGateIndex - 1 + pendingGates.length) % pendingGates.length;
                          const prevGate = pendingGates[prevIdx];
                          if (prevGate)
                            setSelectedPendingGateKey(`${prevGate.planNodeId}::${prevGate.nodeId}`);
                        }}
                      >
                        上一项
                      </button>
                      <span className="muted mono" style={{ fontSize: 11.5 }}>
                        {activePendingGateIndex + 1}/{pendingGates.length}
                      </span>
                      <button
                        type="button"
                        data-testid="pending-gate-next-btn"
                        onClick={() => {
                          const nextIdx = (activePendingGateIndex + 1) % pendingGates.length;
                          const nextGate = pendingGates[nextIdx];
                          if (nextGate)
                            setSelectedPendingGateKey(`${nextGate.planNodeId}::${nextGate.nodeId}`);
                        }}
                      >
                        下一项
                      </button>
                    </div>
                  )}
                  <button
                    type="button"
                    data-testid="pending-gate-locate-btn"
                    onClick={() => handleLocatePendingGate(activePendingGate)}
                  >
                    定位到节点
                  </button>
                  <button
                    type="button"
                    className="btn-amber-solid"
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
                  {draftNodes.length > 0 && (
                    <button
                      type="button"
                      className="btn-amber-outline"
                      data-testid="confirm-all-drafts-btn"
                      onClick={() => void handleConfirmAllDrafts()}
                    >
                      <span>确认并开跑</span>
                    </button>
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="row muted mono" style={{ fontSize: 12 }}>
                  <span>
                    {draftNodes.length > 0
                      ? '草稿待确认'
                      : allChildWorksCompleted && planMountedLeases.length > 0
                        ? `子工作已完成 · ${planMountedLeases.length} 个子分支待核对合并`
                        : allChildWorksCompleted && planLease
                          ? '子工作已完成 · 可合并规划图分支回目标分支'
                          : allChildWorksCompleted
                            ? '所有子工作已完成 · 可归档结束'
                            : '运行中拓扑'}{' '}
                    · {activePlan.nodes.length} 个节点
                    {draftNodes.length > 0 ? ` · ${draftNodes.length} 个草稿` : ''}
                    {waitingNodesCount > 0 ? ` · ${waitingNodesCount} 个等待` : ''}
                  </span>
                </div>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  {draftNodes.length > 0 && (
                    <button
                      type="button"
                      className="btn-amber-solid confirm-run-btn"
                      data-testid="confirm-all-drafts-btn"
                      onClick={() => void handleConfirmAllDrafts()}
                    >
                      <span>确认并开跑</span>
                    </button>
                  )}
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
                  {draftNodes.length === 0 &&
                    allChildWorksCompleted &&
                    planMountedLeases.length === 0 &&
                    activePlan.status !== 'done' && (
                      <button
                        type="button"
                        className="btn-amber-outline"
                        data-testid="canvas-close-plan-done-btn"
                        onClick={() =>
                          void runPlanCommand({
                            type: 'plan.close',
                            planId: activePlan.id,
                            status: 'done',
                          })
                        }
                      >
                        标记规划图完成
                      </button>
                    )}
                </div>
              </>
            )}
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

      {customConflictModal && (
        <BranchConflictResolveModal
          open
          lease={leases.find((l) => l.id === customConflictModal.lease.id) ?? customConflictModal.lease}
          defaultAutoContinue={Boolean(customConflictModal.lease.targetBranchLocked)}
          onStarted={(result) => {
            const currentLease =
              leases.find((l) => l.id === customConflictModal.lease.id) ?? customConflictModal.lease;
            handleOpenWorkResolveProgress(customConflictModal.planNodeId, result.runId, currentLease);
          }}
          onClose={() => setCustomConflictModal(null)}
        />
      )}

      {conflictProgressModal && (
        <NodeConversationModal
          open
          title={conflictProgressModal.title}
          {...(conflictProgressModal.subtitle ? { subtitle: conflictProgressModal.subtitle } : {})}
          directRunId={conflictProgressModal.runId}
          lease={
            conflictProgressModal.lease
              ? (leases.find((l) => l.id === conflictProgressModal.lease?.id) ?? conflictProgressModal.lease)
              : null
          }
          onClose={() => setConflictProgressModal(null)}
        />
      )}

      <CreatePlanModal
        open={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        onCreated={(cid) => {
          openPlan(cid);
        }}
      />

      {flowEditor && activePlan && (
        <LiteFlowEditorModal
          open
          initialDraftDoc={flowEditor.doc}
          {...(flowEditor.nodeId
            ? {
                onSaveLocal: async (doc: FlowDocument) => {
                  const id = flowEditor.nodeId!;
                  const ok = await runPlanCommand({
                    type: 'plan.branch_patch',
                    planId: activePlan.id,
                    planNodeId: asPlanNodeId(id),
                    inlineFlow: doc,
                  });
                  if (ok) setDraftFlowEdits((prev) => ({ ...prev, [id]: '@local' }));
                  return ok;
                },
              }
            : {})}
          onClose={() => setFlowEditor(null)}
        />
      )}
      <LiteFlowRunModal
        open={runFlowModal.open}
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
