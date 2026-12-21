import type {
  AnyCommand,
  Attachment,
  CanvasArea,
  CanvasIsolation,
  DecisionChainItem,
  FlowDocument,
  IsolationLatch,
  LeaseSummary,
  NodeId,
  PlanNodeExecutionMode,
  PlanNodeId,
  RunId,
  WorkId,
  WorkState,
} from '@nan-studio/protocol';
import {
  asAgentId,
  asPlanNodeId,
  asWorkId,
  getWorkspaceDisplayName,
  makeStreamId,
} from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BranchConflictResolveModal } from '../components/branch/BranchConflictResolveModal.js';
import { BranchDiffModal, type BranchDiffModalItem } from '../components/branch/BranchDiffView.js';
import { BranchStatusBar } from '../components/branch/BranchStatusBar.js';
import { AssistantChatPanel } from '../components/canvas/AssistantChatPanel.js';
import { CreatePlanModal } from '../components/canvas/CreatePlanModal.js';
import { NodeConversationModal } from '../components/canvas/NodeConversationModal.js';
import { PlanTopologyCanvas, type SelectedSubflowNode } from '../components/canvas/PlanTopologyCanvas.js';
import { WorkSettingsAndPromptPanel } from '../components/canvas/WorkSettingsAndPromptPanel.js';
import { keyAttachments } from '../components/common/attachmentKeys.js';
import { BlobImage } from '../components/common/BlobImage.js';
import { PromptComposer } from '../components/common/PromptComposer.js';
import { UsageMetricPill } from '../components/common/UsageMetricPill.js';
import { LiteFlowRunModal } from '../components/flows/LiteFlowRunModal.js';
import { IconChevronRight } from '../components/Icons.js';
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
  buildPlanWorkLinkMap,
  buildUnifiedTaskItems,
  collectUnifiedTags,
} from '../studio/taskSidebarModel.js';
import {
  ASSISTANT_HEIGHT_STORAGE_KEY,
  ASSISTANT_WIDTH_STORAGE_KEY,
  clampAssistantHeight,
  clampAssistantWidth,
  computeAssistantResize,
  DEFAULT_ASSISTANT_HEIGHT,
  DEFAULT_ASSISTANT_WIDTH,
  MIN_ASSISTANT_HEIGHT,
  MIN_ASSISTANT_WIDTH,
  type ResizeDirection,
} from './assistantBubbleGeometry.js';
import { collectPendingGates, type PendingGateEntry } from './pendingGates.js';

type PlanModalKind = 'settings' | 'draft' | 'wait' | 'join' | 'land' | 'fork' | 'leases' | null;

interface CanvasOpError {
  readonly message: string;
  readonly code?: string;
  readonly nodeId?: PlanNodeId;
}

interface ManualPos {
  readonly x: number;
  readonly y: number;
}

function loadAssistantWidth(): number {
  if (typeof window === 'undefined') return DEFAULT_ASSISTANT_WIDTH;
  try {
    const raw = window.localStorage.getItem(ASSISTANT_WIDTH_STORAGE_KEY);
    if (!raw) return DEFAULT_ASSISTANT_WIDTH;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < MIN_ASSISTANT_WIDTH) return DEFAULT_ASSISTANT_WIDTH;
    return clampAssistantWidth(parsed, { viewportWidth: window.innerWidth });
  } catch {
    return DEFAULT_ASSISTANT_WIDTH;
  }
}

function saveAssistantWidth(width: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ASSISTANT_WIDTH_STORAGE_KEY, String(Math.round(width)));
  } catch {
    // ignore storage quota errors
  }
}

function loadAssistantHeight(): number {
  if (typeof window === 'undefined') return DEFAULT_ASSISTANT_HEIGHT;
  try {
    const raw = window.localStorage.getItem(ASSISTANT_HEIGHT_STORAGE_KEY);
    if (!raw) return DEFAULT_ASSISTANT_HEIGHT;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < MIN_ASSISTANT_HEIGHT) return DEFAULT_ASSISTANT_HEIGHT;
    return clampAssistantHeight(parsed, { viewportHeight: window.innerHeight });
  } catch {
    return DEFAULT_ASSISTANT_HEIGHT;
  }
}

function saveAssistantHeight(height: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ASSISTANT_HEIGHT_STORAGE_KEY, String(Math.round(height)));
  } catch {
    // ignore storage quota errors
  }
}

function loadManualPositions(planId: string | null): Record<string, ManualPos> {
  if (!planId || typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(`nan-studio:canvas-pos:${planId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, ManualPos>) : {};
  } catch {
    return {};
  }
}

function saveManualPositions(planId: string | null, pos: Record<string, ManualPos>): void {
  if (!planId || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`nan-studio:canvas-pos:${planId}`, JSON.stringify(pos));
  } catch {
    // ignore storage quota errors
  }
}

export function RuntimeCanvasShell() {
  const {
    client,
    plans,
    works,
    runs,
    leases,
    inbox,
    config,
    activePlanId,
    activeWorkId,
    activeLeaseId,
    activePlan,
    activeWork,
    pendingRootChatPlanId,
    consumePendingRootChatPlanId,
    openPlan,
    selectWork,
    selectLease,
    dispatch,
    dispatchResult,
    refresh,
  } = useStudio();

  const [selectedPlanNodeId, setSelectedPlanNodeId] = useState<string | null>(null);
  const [selectedSubNode, setSelectedSubNode] = useState<SelectedSubflowNode | null>(null);
  const [runFlowModal, setRunFlowModal] = useState<{
    readonly open: boolean;
    readonly flowId: string | null;
    readonly doc: FlowDocument | null;
  }>({ open: false, flowId: null, doc: null });

  const [assistantOpen, setAssistantOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth > 900 : true,
  );
  const [assistantFocusSeq, setAssistantFocusSeq] = useState(0);
  const [assistantPrefill, setAssistantPrefill] = useState<{
    readonly text: string;
    readonly seq: number;
  } | null>(null);
  const [assistantWidth, setAssistantWidth] = useState<number>(loadAssistantWidth);
  const [assistantHeight, setAssistantHeight] = useState<number>(loadAssistantHeight);
  const [resizingAssistant, setResizingAssistant] = useState(false);
  const [bubbleOffset, setBubbleOffset] = useState<{
    readonly right: number;
    readonly bottom: number;
  } | null>(null);
  const [draggingBubble, setDraggingBubble] = useState(false);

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
  const [draftFlowEdits, setDraftFlowEdits] = useState<Record<string, string>>({});
  const [draftExecModeEdits, setDraftExecModeEdits] = useState<Record<string, PlanNodeExecutionMode>>({});
  const [draftGateEdits, setDraftGateEdits] = useState<Record<string, boolean>>({});
  const [draftParentEdits, setDraftParentEdits] = useState<Record<string, string>>({});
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
  const [assistantAnchorNodeId, setAssistantAnchorNodeId] = useState<string | null>(null);
  const [multiSelectedIds, setMultiSelectedIds] = useState<readonly PlanNodeId[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [manualPositions, setManualPositions] = useState<Record<string, ManualPos>>({});
  const [workStatesById, setWorkStatesById] = useState<Record<string, WorkState>>({});
  const [focusTarget, setFocusTarget] = useState<{
    readonly rfNodeId: string;
    readonly seq: number;
  } | null>(null);
  const [selectedPendingGateKey, setSelectedPendingGateKey] = useState<string | null>(null);

  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const canvasActionsRef = useRef<{
    readonly layout: () => void;
    readonly fitView: () => void;
    readonly addStickyAtClient?: (clientX?: number, clientY?: number) => void;
    readonly addAreaAtClient?: (clientX?: number, clientY?: number) => void;
    readonly undoBlackboard?: () => void;
    readonly packSelectionIntoArea?: (extraNodeId?: string) => void;
    readonly assignSelectionToArea?: (areaId: string, extraNodeId?: string) => void;
    readonly deleteSidecarByIds?: (ids: readonly string[]) => void;
    readonly toggleAreaCollapse?: (areaId: string) => void;
    readonly sendSidecarToAssistant?: (ids: readonly string[]) => void;
    readonly getSidecarAreas?: () => readonly CanvasArea[];
  } | null>(null);
  const autoFocusedGatePlanIdsRef = useRef<Set<string>>(new Set());
  const bubbleCardRef = useRef<HTMLElement | null>(null);
  const resizeDragRef = useRef<{
    readonly dir: ResizeDirection;
    readonly startX: number;
    readonly startY: number;
    readonly startWidth: number;
    readonly startHeight: number;
    readonly startRight: number;
    readonly startBottom: number;
    readonly stageWidth?: number;
    readonly stageHeight?: number;
  } | null>(null);
  const bubbleDragRef = useRef<{
    readonly startX: number;
    readonly startY: number;
    readonly origRight: number;
    readonly origBottom: number;
    readonly cardW: number;
    readonly cardH: number;
    readonly stageW: number;
    readonly stageH: number;
  } | null>(null);

  const pendingAutoSelectRef = useRef<{
    readonly prevIds: Set<string>;
    readonly nextModal?: PlanModalKind;
    readonly anchorAfter?: boolean;
  } | null>(null);

  const [switchLatchAttempt, setSwitchLatchAttempt] = useState<{
    readonly latch: IsolationLatch;
    readonly target: CanvasIsolation;
    readonly reason?: string;
  } | null>(null);

  const [decisionChain, setDecisionChain] = useState<readonly DecisionChainItem[]>([]);

  const prevScopeRef = useRef<string>('');
  useEffect(() => {
    const scopeKey = `${activePlanId ?? ''}:${activeWorkId ?? ''}`;
    if (prevScopeRef.current === scopeKey) return;
    prevScopeRef.current = scopeKey;
    setSwitchLatchAttempt(null);
    setCanvasOpError(null);
    setMultiSelectedIds([]);
  }, [activePlanId, activeWorkId]);

  useEffect(() => {
    setManualPositions(loadManualPositions(activePlanId));
    setAssistantAnchorNodeId(null);
    setBubbleOffset(null);
    setSelectedPlanNodeId(null);
    setSelectedSubNode(null);
    setPlanModal(null);
    setConvModalState({ open: false, planNodeId: null });
    setFocusTarget(null);
    setSelectedPendingGateKey(null);
  }, [activePlanId]);

  useEffect(() => {
    if (!activePlan || pendingRootChatPlanId !== activePlan.id) return;
    const rootId = activePlan.nodes.find((n) => n.kind === 'root')?.id ?? null;
    if (rootId) setSelectedPlanNodeId(rootId);
    setSelectedSubNode(null);
    setAssistantAnchorNodeId(null);
    setAssistantOpen(true);
    setAssistantFocusSeq((n) => n + 1);
    consumePendingRootChatPlanId();
  }, [activePlan, pendingRootChatPlanId, consumePendingRootChatPlanId]);

  useEffect(() => {
    if (!activePlanId) return;
    return client.subscribe(makeStreamId('plan', activePlanId), { afterSeq: 0 }, () => {
      void refresh();
    });
  }, [client, activePlanId, refresh]);

  useEffect(() => {
    if (!activeWorkId) return;
    return client.subscribe(makeStreamId('work', activeWorkId), { afterSeq: 0 }, () => {
      void refresh();
    });
  }, [client, activeWorkId, refresh]);

  // Keep live WorkState records for all child works inside the active Plan so subflows render in-place
  const planChildWorkIdsKey = useMemo(() => {
    if (!activePlan) return '';
    const ids = new Set<string>(activePlan.workIds);
    for (const n of activePlan.nodes) {
      if (n.kind === 'work' && n.workId) ids.add(n.workId);
      if (n.kind === 'join' && n.integrateWorkId) ids.add(n.integrateWorkId);
    }
    return [...ids].join(',');
  }, [activePlan]);

  useEffect(() => {
    const workIds = planChildWorkIdsKey ? planChildWorkIdsKey.split(',') : [];
    if (workIds.length === 0) {
      setWorkStatesById({});
      return;
    }
    let cancelled = false;
    const fetchOne = async (wid: string) => {
      const r = await client.getWork(asWorkId(wid));
      if (!cancelled && r.ok) {
        setWorkStatesById((prev) => ({ ...prev, [wid]: r.value }));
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
      setSelectedPlanNodeId(null);
      setSelectedSubNode({
        planNodeId: gate.planNodeId,
        workId: gate.workId,
        nodeId: gate.nodeId,
      });
      const targetPlanNode = activePlan.nodes.find((n) => n.id === gate.planNodeId);
      if (targetPlanNode?.kind === 'work' && targetPlanNode.folded) {
        selectWork(gate.workId);
        void dispatch({
          type: 'plan.branch_patch',
          planId: activePlan.id,
          planNodeId: targetPlanNode.id,
          folded: false,
        });
      }
      setFocusTarget((prev) => ({
        rfNodeId: gate.subFlowRfId,
        seq: (prev?.seq ?? 0) + 1,
      }));
    },
    [activePlan, dispatch, selectWork],
  );

  useEffect(() => {
    if (!activePlan) return;
    if (pendingRootChatPlanId === activePlan.id) {
      autoFocusedGatePlanIdsRef.current.add(activePlan.id);
      return;
    }
    if (autoFocusedGatePlanIdsRef.current.has(activePlan.id)) return;
    const firstGate = pendingGates[0];
    if (!firstGate) return;
    autoFocusedGatePlanIdsRef.current.add(activePlan.id);
    handleLocatePendingGate(firstGate);
  }, [activePlan, pendingRootChatPlanId, pendingGates, handleLocatePendingGate]);

  // Re-clamp assistant width & height on viewport resize
  useEffect(() => {
    const onWinResize = () => {
      const cardEl = bubbleCardRef.current;
      const stageEl = cardEl?.offsetParent as HTMLElement | null;
      const stageRect = stageEl?.getBoundingClientRect();
      const bounds = {
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        ...(stageRect ? { stageWidth: stageRect.width, stageHeight: stageRect.height } : {}),
      };
      setAssistantWidth((prev) => clampAssistantWidth(prev, bounds));
      setAssistantHeight((prev) => clampAssistantHeight(prev, bounds));
    };
    window.addEventListener('resize', onWinResize);
    return () => window.removeEventListener('resize', onWinResize);
  }, []);

  // Drag resize handlers for floating assistant bubble (8-direction)
  useEffect(() => {
    if (!resizingAssistant) return;
    document.body.classList.add('is-resizing-col');
    const onMove = (ev: MouseEvent) => {
      const drag = resizeDragRef.current;
      if (!drag) return;
      const res = computeAssistantResize({
        dir: drag.dir,
        dx: ev.clientX - drag.startX,
        dy: ev.clientY - drag.startY,
        startWidth: drag.startWidth,
        startHeight: drag.startHeight,
        startRight: drag.startRight,
        startBottom: drag.startBottom,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        ...(drag.stageWidth !== undefined ? { stageWidth: drag.stageWidth } : {}),
        ...(drag.stageHeight !== undefined ? { stageHeight: drag.stageHeight } : {}),
      });
      setAssistantWidth(res.width);
      setAssistantHeight(res.height);
      if (drag.dir.includes('e') || drag.dir.includes('s')) {
        setBubbleOffset({ right: res.right, bottom: res.bottom });
      }
    };
    const onUp = () => {
      resizeDragRef.current = null;
      setResizingAssistant(false);
      document.body.classList.remove('is-resizing-col');
      setAssistantWidth((cur) => {
        saveAssistantWidth(cur);
        return cur;
      });
      setAssistantHeight((cur) => {
        saveAssistantHeight(cur);
        return cur;
      });
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      document.body.classList.remove('is-resizing-col');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [resizingAssistant]);

  // Drag move handlers for floating assistant bubble
  useEffect(() => {
    if (!draggingBubble) return;
    const onMove = (ev: MouseEvent) => {
      const drag = bubbleDragRef.current;
      if (!drag) return;
      const dx = ev.clientX - drag.startX;
      const dy = ev.clientY - drag.startY;
      const maxRight = Math.max(12, drag.stageW - drag.cardW - 12);
      const maxBottom = Math.max(12, drag.stageH - drag.cardH - 12);
      const right = Math.max(12, Math.min(maxRight, drag.origRight - dx));
      const bottom = Math.max(12, Math.min(maxBottom, drag.origBottom - dy));
      setBubbleOffset({ right, bottom });
    };
    const onUp = () => {
      bubbleDragRef.current = null;
      setDraggingBubble(false);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [draggingBubble]);

  // Esc collapses floating assistant bubble when no modal is open
  useEffect(() => {
    if (!assistantOpen || planModal || convModalState.open || createModalOpen || runFlowModal.open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setAssistantOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [assistantOpen, planModal, convModalState.open, createModalOpen, runFlowModal.open]);

  // Esc closes secondary modals (settings / draft / wait / join / fork / leases)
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

  const allTags = useMemo(
    () => collectUnifiedTags(buildUnifiedTaskItems({ plans, works, runs, inbox, leases, extraPlanWorkMap })),
    [plans, works, runs, inbox, leases, extraPlanWorkMap],
  );

  const validFlows = useMemo(() => (config?.flows ?? []).filter((f) => f.status === 'valid'), [config]);
  const validAgents = useMemo(
    () => (config?.agents ?? []).filter((a) => a.status === 'valid' && a.config),
    [config],
  );

  const selectedLease = useMemo(
    () => leases.find((l) => l.id === activeLeaseId) ?? null,
    [leases, activeLeaseId],
  );

  const displayedLatch: IsolationLatch | null = useMemo(() => {
    if (switchLatchAttempt) return switchLatchAttempt.latch;
    if (!activePlan) return null;
    const lastIso = [...activePlan.timeline].reverse().find((e) => e.kind === 'isolation_changed');
    return lastIso?.kind === 'isolation_changed' ? lastIso.latch : null;
  }, [activePlan, switchLatchAttempt]);

  const handleIsolationChange = async (targetIso: CanvasIsolation, confirmDiscard = false) => {
    if (!activePlan) return;
    const activePlanWorkLeases = leases.filter(
      (l) => l.owner.kind === 'work' && activePlan.workIds.includes(l.owner.workId),
    );
    const hasLandingOrConflict = activePlanWorkLeases.some(
      (l) => l.status === 'landing' || l.status === 'conflict',
    );
    const hasDirty = activePlanWorkLeases.some((l) => Boolean(l.dirty));

    const res = await client.dispatch({
      type: 'plan.set_isolation',
      planId: activePlan.id,
      isolation: targetIso,
      ...(hasLandingOrConflict
        ? { hasDirtyOrLanding: 'landing_or_conflict' as const }
        : hasDirty
          ? { hasDirtyOrLanding: 'dirty_unlanded' as const }
          : {}),
      ...(confirmDiscard ? { confirmDiscard: true } : {}),
    });

    if (!res.ok) {
      const details = res.error.details as { readonly latch?: IsolationLatch } | undefined;
      const latch: IsolationLatch = details?.latch ?? 'red';
      setSwitchLatchAttempt({
        latch,
        target: targetIso,
        reason: res.error.message,
      });
      return;
    }

    setSwitchLatchAttempt(null);
    await refresh();
  };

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

  const effectiveManualDrag = Boolean(
    activePlan?.settings.manualDrag ?? boundWorkspace?.canvas?.manualDrag ?? false,
  );

  useEffect(() => {
    if (!activePlan || !pendingAutoSelectRef.current) return;
    const pending = pendingAutoSelectRef.current;
    const created = activePlan.nodes.find((n) => !pending.prevIds.has(n.id));
    if (!created) return;
    pendingAutoSelectRef.current = null;
    setSelectedPlanNodeId(created.id);
    setSelectedSubNode(null);
    if (pending.anchorAfter) {
      setAssistantAnchorNodeId(created.id);
      setAssistantOpen(true);
    }
    if (pending.nextModal) {
      setPlanModal(pending.nextModal);
    }
  }, [activePlan]);

  const runPlanCommand = useCallback(
    async (
      cmd: AnyCommand,
      autoSelect?: { readonly nextModal?: PlanModalKind; readonly anchorAfter?: boolean },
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

  // All expanded Work subflow containers on Canvas
  const expandedWorkNodeIds = useMemo<readonly string[]>(() => {
    if (!activePlan) return [];
    return activePlan.nodes.filter((n) => n.kind === 'work' && !n.folded).map((n) => n.id);
  }, [activePlan]);

  const handleToggleExpandWork = useCallback(
    (nodeId: string) => {
      if (!activePlan) return;
      const target = activePlan.nodes.find((n) => n.id === nodeId);
      if (target?.kind !== 'work') return;
      const currentlyExpanded = !target.folded;
      if (!currentlyExpanded && target.workId) {
        selectWork(target.workId);
      }
      if (currentlyExpanded) {
        setSelectedSubNode((prev) => (prev?.planNodeId === nodeId ? null : prev));
      }
      void dispatch({
        type: 'plan.branch_patch',
        planId: activePlan.id,
        planNodeId: target.id,
        folded: currentlyExpanded,
      });
    },
    [activePlan, dispatch, selectWork],
  );

  const selectedPlanNode = useMemo(() => {
    if (!activePlan || !selectedPlanNodeId) return null;
    return activePlan.nodes.find((n) => n.id === selectedPlanNodeId) ?? null;
  }, [activePlan, selectedPlanNodeId]);

  const rootPlanNodeId = useMemo(
    () => activePlan?.nodes.find((n) => n.kind === 'root')?.id ?? null,
    [activePlan],
  );

  const assistantAnchorNode = useMemo(() => {
    if (!activePlan || !assistantAnchorNodeId) return null;
    return activePlan.nodes.find((n) => n.id === assistantAnchorNodeId) ?? null;
  }, [activePlan, assistantAnchorNodeId]);

  const handleOpenNodeChat = useCallback(
    (nodeId: PlanNodeId) => {
      setSelectedPlanNodeId(nodeId);
      setSelectedSubNode(null);
      setAssistantAnchorNodeId(nodeId === rootPlanNodeId ? null : nodeId);
      setAssistantOpen(true);
    },
    [rootPlanNodeId],
  );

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

  const archivedNodesCount = useMemo(
    () => (activePlan ? activePlan.nodes.filter((n) => n.status === 'archived').length : 0),
    [activePlan],
  );

  const activePlanWorkIds = useMemo(
    () => (activePlan ? activePlan.nodes.filter((n) => n.kind === 'work').map((n) => n.id) : []),
    [activePlan],
  );

  const draftNodes = useMemo(() => (activePlan ? activePlan.nodes.filter((n) => n.draft) : []), [activePlan]);
  const waitingNodesCount = useMemo(
    () =>
      activePlan ? activePlan.nodes.filter((n) => n.kind === 'wait' && n.waitArm.status !== 'fed').length : 0,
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
      setAssistantOpen(false);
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

  const planLease = useMemo(() => {
    if (!activePlan) return null;
    return (
      leases.find(
        (l) => l.status !== 'released' && l.owner.kind === 'plan' && l.owner.planId === activePlan.id,
      ) ?? null
    );
  }, [activePlan, leases]);

  const planMountedLeases = useMemo(() => {
    if (!activePlan) return [];
    const planWorkIdSet = new Set<string>(activePlan.workIds);
    for (const n of activePlan.nodes) {
      if (n.kind === 'work' && n.workId) planWorkIdSet.add(n.workId);
    }
    return leases.filter(
      (l) => l.status !== 'released' && l.owner.kind === 'work' && planWorkIdSet.has(l.owner.workId),
    );
  }, [activePlan, leases]);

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
      const node = wid ? activePlan.nodes.find((n) => n.kind === 'work' && n.workId === wid) : undefined;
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
    [leases, selectLease, selectWork],
  );

  const handleSelectCanvasNode = useCallback(
    (nodeId: string | null) => {
      setSelectedPlanNodeId(nodeId);
      if (!nodeId || !activePlan) return;
      const node = activePlan.nodes.find((n) => n.id === nodeId);
      if (!node) return;
      if (node.kind === 'work' && node.workId) {
        selectWork(asWorkId(node.workId));
        const linkedLease = leases.find(
          (l) => l.owner.kind === 'work' && l.owner.workId === node.workId && l.status === 'mounted',
        );
        if (linkedLease) selectLease(linkedLease.id);
      }
    },
    [activePlan, leases, selectLease, selectWork],
  );

  const handleSelectSubNode = useCallback(
    (sel: SelectedSubflowNode | null) => {
      setSelectedSubNode(sel);
      if (sel?.workId) {
        selectWork(sel.workId);
        const linkedLease = leases.find(
          (l) => l.owner.kind === 'work' && l.owner.workId === sel.workId && l.status === 'mounted',
        );
        if (linkedLease) selectLease(linkedLease.id);
      }
    },
    [leases, selectLease, selectWork],
  );

  const handleDoubleClickPlanNode = useCallback(
    (nodeId: PlanNodeId) => {
      if (!activePlan) return;
      const node = activePlan.nodes.find((n) => n.id === nodeId);
      if (!node) return;
      setSelectedPlanNodeId(node.id);
      setSelectedSubNode(null);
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
      if (node.kind === 'land') {
        setPlanModal('land');
        if (!node.draft && node.status !== 'completed') {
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
    [activePlan, openWorkNodeModal, runPlanCommand],
  );

  const handleDoubleClickSubNode = useCallback(
    (sel: SelectedSubflowNode) => {
      setSelectedSubNode(sel);
      openWorkNodeModal(sel.planNodeId, sel.workId, sel.nodeId, 'conversation');
    },
    [openWorkNodeModal],
  );

  const handleOpenSubGateModal = useCallback(
    (planNodeId: PlanNodeId, workId: WorkId, nodeId: string) => {
      openWorkNodeModal(planNodeId, workId, nodeId, 'conversation');
    },
    [openWorkNodeModal],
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

  const handleRejectSubGate = useCallback(
    async (workId: WorkId, nodeId: string, attempt: number, reason: string, targetNodeId?: string) => {
      await dispatchResult({
        type: 'node.reject',
        workId,
        nodeId: nodeId as NodeId,
        attempt,
        reason,
        ...(targetNodeId ? { targetNodeId: targetNodeId as NodeId } : {}),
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
        const nextDeps = targetNode.dependsOn.includes(fromId)
          ? targetNode.dependsOn
          : [...targetNode.dependsOn, fromId];
        await runPlanCommand({
          type: 'plan.join_patch',
          planId: activePlan.id,
          planNodeId: targetNode.id,
          dependsOn: nextDeps,
        });
      } else {
        await runPlanCommand({
          type: 'plan.branch_patch',
          planId: activePlan.id,
          planNodeId: toId,
          parentNodeId: fromId,
        });
      }
    },
    [activePlan, runPlanCommand],
  );

  const handleAddChildBranch = useCallback(
    async (parentNodeId: PlanNodeId, kind: 'work' | 'wait' | 'join' | 'land') => {
      if (!activePlan) return;
      if (kind === 'work') {
        await runPlanCommand(
          {
            type: 'plan.branch_add',
            planId: activePlan.id,
            parentNodeId,
            kind: 'work',
            title: `分支任务 ${activePlan.nodes.length}`,
            draft: true,
          },
          {},
        );
      } else if (kind === 'wait') {
        await runPlanCommand(
          {
            type: 'plan.branch_add',
            planId: activePlan.id,
            parentNodeId,
            kind: 'wait',
            title: '人工等待',
            waitReason: '等待人工投喂输入',
            draft: true,
          },
          {},
        );
      } else if (kind === 'land') {
        await runPlanCommand(
          {
            type: 'plan.branch_add',
            planId: activePlan.id,
            parentNodeId,
            kind: 'land',
            title: '合入主线',
            targetBranch:
              planLease?.targetBranch ?? defaultMountWorkspace?.worktree?.defaultBaseBranch ?? 'main',
            landingStyle: 'merge',
            releaseAfter: true,
            draft: true,
          },
          {},
        );
      } else {
        await runPlanCommand(
          {
            type: 'plan.join_add',
            planId: activePlan.id,
            title: `汇合捆扎 ${activePlan.nodes.length}`,
            dependsOn: [parentNodeId],
            draft: true,
          },
          {},
        );
      }
    },
    [activePlan, planLease?.targetBranch, defaultMountWorkspace?.worktree?.defaultBaseBranch, runPlanCommand],
  );

  const handleOpenLandGate = useCallback(
    (nodeId: PlanNodeId) => {
      if (!activePlan) return;
      setSelectedPlanNodeId(nodeId);
      setSelectedSubNode(null);
      const targetNode = activePlan.nodes.find((n) => n.id === nodeId);
      if (targetNode?.draft) {
        setPlanModal('draft');
        return;
      }
      setPlanModal('land');
      if (targetNode?.kind === 'land' && targetNode.status !== 'completed') {
        void runPlanCommand({
          type: 'plan.land_preflight',
          planId: activePlan.id,
          planNodeId: nodeId,
        });
      }
    },
    [activePlan, runPlanCommand],
  );

  const handleCreateJoinFromSelection = useCallback(async () => {
    if (!activePlan || multiSelectedIds.length < 2) return;
    const deps = [...multiSelectedIds];
    setMultiSelectedIds([]);
    await runPlanCommand(
      {
        type: 'plan.join_add',
        planId: activePlan.id,
        title: `汇合捆扎 ${activePlan.nodes.length}`,
        dependsOn: deps,
        draft: true,
      },
      {},
    );
  }, [activePlan, multiSelectedIds, runPlanCommand]);

  const handleCreateJoinAndLandFromSelection = useCallback(async () => {
    if (!activePlan || multiSelectedIds.length < 2) return;
    const deps = [...multiSelectedIds];
    const prevIds = new Set(activePlan.nodes.map((n) => n.id));
    setMultiSelectedIds([]);
    const okJoin = await runPlanCommand(
      {
        type: 'plan.join_add',
        planId: activePlan.id,
        title: `汇合捆扎 ${activePlan.nodes.length}`,
        dependsOn: deps,
        draft: true,
      },
      {},
    );
    if (!okJoin) return;
    const latest = await client.getPlan?.(activePlan.id);
    const createdJoin = latest?.ok
      ? latest.value.nodes.find((n) => n.kind === 'join' && !prevIds.has(n.id))
      : undefined;
    await runPlanCommand(
      {
        type: 'plan.branch_add',
        planId: activePlan.id,
        ...(createdJoin ? { parentNodeId: createdJoin.id } : {}),
        kind: 'land',
        title: '合入主线',
        targetBranch: planLease?.targetBranch ?? defaultMountWorkspace?.worktree?.defaultBaseBranch ?? 'main',
        landingStyle: 'merge',
        releaseAfter: true,
        draft: true,
      },
      {},
    );
  }, [
    activePlan,
    planLease?.targetBranch,
    client,
    defaultMountWorkspace?.worktree?.defaultBaseBranch,
    multiSelectedIds,
    runPlanCommand,
  ]);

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
    if (planModal || convModalState.open || createModalOpen || runFlowModal.open) return;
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
        setSelectedSubNode(null);
        setMultiSelectedIds([]);
        return;
      }
      if ((ev.key === 'Delete' || ev.key === 'Backspace') && activePlan && selectedPlanNode) {
        if (!selectedPlanNode.draft || selectedPlanNode.kind === 'root') return;
        ev.preventDefault();
        const targetNode = selectedPlanNode;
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
    planModal,
    convModalState.open,
    createModalOpen,
    runPlanCommand,
    runFlowModal.open,
    selectedPlanNode,
  ]);

  useRegisterContextMenuProvider('runtime-canvas', (req) => {
    if (!activePlan) return null;

    if (req.target.kind === 'plan-pane') {
      const items: ContextMenuItem[] = [
        {
          kind: 'item',
          id: 'plan-pane-add-sticky',
          label: '在此处新建便签',
          onSelect: () => canvasActionsRef.current?.addStickyAtClient?.(req.clientX, req.clientY),
        },
        {
          kind: 'item',
          id: 'plan-pane-add-area',
          label: '在此处新建 Area',
          onSelect: () => canvasActionsRef.current?.addAreaAtClient?.(req.clientX, req.clientY),
        },
        {
          kind: 'item',
          id: 'plan-pane-undo-bb',
          label: '撤回黑板操作 (Ctrl+Z)',
          onSelect: () => canvasActionsRef.current?.undoBlackboard?.(),
        },
        { kind: 'separator', id: 'plan-pane-sep-bb' },
        {
          kind: 'item',
          id: 'plan-pane-add-work',
          label: '新建草稿分支',
          onSelect: () => {
            void runPlanCommand(
              {
                type: 'plan.branch_add',
                planId: activePlan.id,
                kind: 'work',
                title: `草稿分支 ${activePlan.nodes.length}`,
                draft: true,
              },
              {},
            );
          },
        },
        {
          kind: 'item',
          id: 'plan-pane-add-wait',
          label: '新建外部等待',
          onSelect: () => {
            void runPlanCommand(
              {
                type: 'plan.branch_add',
                planId: activePlan.id,
                kind: 'wait',
                title: '人工等待节点',
                waitReason: '等待人工投喂输入',
              },
              {},
            );
          },
        },
      ];
      if (activePlanWorkIds.length >= 2) {
        items.push({
          kind: 'item',
          id: 'plan-pane-add-join',
          label: '新建汇合捆扎',
          onSelect: () => {
            void runPlanCommand(
              {
                type: 'plan.join_add',
                planId: activePlan.id,
                title: '汇合捆扎节点',
                dependsOn: activePlanWorkIds.slice(-2),
                draft: true,
              },
              {},
            );
          },
        });
      }
      items.push(
        {
          kind: 'item',
          id: 'plan-pane-add-land',
          label: '合入主线',
          onSelect: () => {
            const joinLeaf = [...activePlan.nodes]
              .reverse()
              .find((n) => n.kind === 'join' && n.status !== 'archived');
            void runPlanCommand(
              {
                type: 'plan.branch_add',
                planId: activePlan.id,
                ...(joinLeaf ? { parentNodeId: joinLeaf.id } : {}),
                kind: 'land',
                title: '合入主线',
                targetBranch:
                  planLease?.targetBranch ?? defaultMountWorkspace?.worktree?.defaultBaseBranch ?? 'main',
                landingStyle: 'merge',
                releaseAfter: true,
                draft: true,
              },
              {},
            );
          },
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
        {
          kind: 'item',
          id: 'plan-pane-toggle-manual',
          label: effectiveManualDrag ? '切换为 ELK 自动布局' : '切换为手拉模式',
          onSelect: () => {
            void runPlanCommand({
              type: 'plan.set_settings',
              planId: activePlan.id,
              settings: { manualDrag: !effectiveManualDrag },
            });
          },
        },
      );
      if (archivedNodesCount > 0) {
        items.push({
          kind: 'item',
          id: 'plan-pane-toggle-archived',
          label: showArchived
            ? `隐藏已归档节点 (${archivedNodesCount})`
            : `显示已归档节点 (${archivedNodesCount})`,
          onSelect: () => setShowArchived((v) => !v),
        });
      }
      return items;
    }

    if (req.target.kind === 'plan-node') {
      const targetNodeId = req.target.nodeId;
      const node = activePlan.nodes.find((n) => n.id === targetNodeId);
      if (!node) return null;
      const items: ContextMenuItem[] = [];
      if (multiSelectedIds.length >= 2) {
        items.push(
          {
            kind: 'item',
            id: 'plan-node-multi-join',
            label: '汇合为捆扎点',
            onSelect: () => {
              void handleCreateJoinFromSelection();
            },
          },
          {
            kind: 'item',
            id: 'plan-node-multi-join-land',
            label: '汇合并合入主线',
            onSelect: () => {
              void handleCreateJoinAndLandFromSelection();
            },
          },
          {
            kind: 'item',
            id: 'plan-node-multi-clear',
            label: `清空选择 (${multiSelectedIds.length})`,
            onSelect: () => setMultiSelectedIds([]),
          },
          { kind: 'separator', id: 'plan-node-multi-sep' },
        );
      }

      items.push({
        kind: 'submenu',
        id: 'plan-node-add-downstream',
        label: '从此处添加下游',
        children: [
          {
            kind: 'item',
            id: 'plan-node-add-work',
            label: '子工作分支 (Work)',
            onSelect: () => {
              void handleAddChildBranch(node.id, 'work');
            },
          },
          {
            kind: 'item',
            id: 'plan-node-add-wait',
            label: '外部等待 (Wait)',
            onSelect: () => {
              void handleAddChildBranch(node.id, 'wait');
            },
          },
          {
            kind: 'item',
            id: 'plan-node-add-join',
            label: '汇合捆扎 (Join)',
            onSelect: () => {
              void handleAddChildBranch(node.id, 'join');
            },
          },
          {
            kind: 'item',
            id: 'plan-node-add-land',
            label: '合入主线 (Land)',
            onSelect: () => {
              void handleAddChildBranch(node.id, 'land');
            },
          },
        ],
      });

      if (node.draft || node.pendingProposal) {
        items.push({
          kind: 'item',
          id: 'plan-node-edit-draft',
          label: '编辑草稿',
          onSelect: () => {
            setSelectedPlanNodeId(node.id);
            setSelectedSubNode(null);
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
            setSelectedSubNode(null);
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
              setSelectedSubNode(null);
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
      if (node.kind === 'work' && !node.draft) {
        items.push({
          kind: 'item',
          id: 'plan-node-toggle-expand',
          label: node.folded ? '展开子流' : '收起子流',
          onSelect: () => handleToggleExpandWork(node.id),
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
      items.push({
        kind: 'item',
        id: 'plan-node-anchor-assistant',
        label: '锚定给规划助理',
        onSelect: () => {
          setSelectedPlanNodeId(node.id);
          setSelectedSubNode(null);
          setAssistantAnchorNodeId(node.id === rootPlanNodeId ? null : node.id);
          setAssistantOpen(true);
        },
      });
      if (node.kind !== 'root' && node.kind !== 'join') {
        items.push({
          kind: 'item',
          id: 'plan-node-fork-archive',
          label: '换路 B2 / 归档',
          onSelect: () => {
            setSelectedPlanNodeId(node.id);
            setSelectedSubNode(null);
            setPlanModal('fork');
          },
        });
      }
      if (node.kind === 'work') {
        const areas = canvasActionsRef.current?.getSidecarAreas?.() ?? [];
        items.push({ kind: 'separator', id: 'plan-node-area-sep' });
        items.push({
          kind: 'item',
          id: 'plan-node-pack-area',
          label: '打成新 Area',
          onSelect: () => canvasActionsRef.current?.packSelectionIntoArea?.(node.id),
        });
        if (areas.length > 0) {
          items.push({
            kind: 'submenu',
            id: 'plan-node-assign-area',
            label: '划入已有 Area',
            children: areas.map((a) => ({
              kind: 'item',
              id: `plan-node-assign-area-${a.id}`,
              label: a.title,
              onSelect: () => canvasActionsRef.current?.assignSelectionToArea?.(a.id, node.id),
            })),
          });
        }
      }
      return items;
    }

    if (req.target.kind === 'bb-area') {
      const { areaId } = req.target;
      const areas = canvasActionsRef.current?.getSidecarAreas?.() ?? [];
      const area = areas.find((a) => a.id === areaId);
      return [
        {
          kind: 'item',
          id: 'bb-area-toggle-collapse',
          label: area?.collapsed ? '展开 Area' : '折叠 Area',
          onSelect: () => canvasActionsRef.current?.toggleAreaCollapse?.(areaId),
        },
        {
          kind: 'item',
          id: 'bb-area-add-sticky',
          label: '在此处新建便签',
          onSelect: () => canvasActionsRef.current?.addStickyAtClient?.(req.clientX, req.clientY),
        },
        {
          kind: 'item',
          id: 'bb-area-send-ai',
          label: '交给助理拆灰卡',
          onSelect: () => canvasActionsRef.current?.sendSidecarToAssistant?.([areaId]),
        },
        { kind: 'separator', id: 'bb-area-sep-del' },
        {
          kind: 'item',
          id: 'bb-area-delete',
          label: '删除 Area',
          danger: true,
          onSelect: () => canvasActionsRef.current?.deleteSidecarByIds?.([areaId]),
        },
      ];
    }

    if (req.target.kind === 'bb-sticky') {
      const { stickyId } = req.target;
      const areas = canvasActionsRef.current?.getSidecarAreas?.() ?? [];
      const items: ContextMenuItem[] = [
        {
          kind: 'item',
          id: 'bb-sticky-pack-area',
          label: '打成新 Area',
          onSelect: () => canvasActionsRef.current?.packSelectionIntoArea?.(stickyId),
        },
      ];
      if (areas.length > 0) {
        items.push({
          kind: 'submenu',
          id: 'bb-sticky-assign-area',
          label: '划入已有 Area',
          children: areas.map((a) => ({
            kind: 'item',
            id: `bb-sticky-assign-area-${a.id}`,
            label: a.title,
            onSelect: () => canvasActionsRef.current?.assignSelectionToArea?.(a.id, stickyId),
          })),
        });
      }
      items.push(
        {
          kind: 'item',
          id: 'bb-sticky-send-ai',
          label: '交给助理拆灰卡',
          onSelect: () => canvasActionsRef.current?.sendSidecarToAssistant?.([stickyId]),
        },
        { kind: 'separator', id: 'bb-sticky-sep-del' },
        {
          kind: 'item',
          id: 'bb-sticky-delete',
          label: '删除便签',
          danger: true,
          onSelect: () => canvasActionsRef.current?.deleteSidecarByIds?.([stickyId]),
        },
      );
      return items;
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

  if (!activePlan) {
    return (
      <div className="canvas-shell-unified" data-testid="runtime-canvas-shell">
        <div className="empty-state-box" style={{ margin: 'auto', maxWidth: 520 }}>
          <strong>尚未选择规划图 (Plan)</strong>
          <p className="muted" style={{ margin: '6px 0 12px' }}>
            可从左侧任务栏点击「+ 新建」创建规划图，或直接灌入自研示例模板体验活树拓扑画布。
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
            setAssistantOpen(true);
          }}
        />
      </div>
    );
  }

  return (
    <div className="canvas-shell-unified" data-testid="runtime-canvas-shell">
      {/* Header strip */}
      <header className="stage-header-bar">
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', flex: 1, minWidth: 0 }}>
          <span className="pill accent">规划图</span>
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
        </div>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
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
          <button
            type="button"
            data-testid="canvas-toggle-drawer-btn"
            onClick={() => setAssistantOpen((v) => !v)}
          >
            {assistantOpen ? '收起助理' : '展开助理'}
          </button>
        </div>
      </header>

      <BranchStatusBar
        lease={planLease}
        workspace={defaultMountWorkspace}
        owner={{ kind: 'plan', planId: activePlan.id }}
        childBranchCount={planMountedLeases.length}
        onOpenDiff={() => {
          if (planLease) selectLease(planLease.id);
          setPlanModal('leases');
        }}
        onOpenChildBranches={() => {
          const firstChild = planMountedLeases[0];
          if (firstChild) selectLease(firstChild.id);
          setPlanModal('leases');
        }}
        onBranchChanged={(lid) => {
          if (lid) selectLease(lid);
        }}
      />

      {/* Main Split: Canvas Left + Resizable Assistant Panel Right */}
      <div className="canvas-body-split" ref={splitContainerRef}>
        <section className="canvas-pane-center">
          <div className="canvas-toolbar">
            <div className="toolbar-group">
              <button
                type="button"
                className="pill accent"
                data-testid="active-work-type-badge"
                title="点击查看与修改工作类型、执行设置及助理提示词轨迹"
                onClick={() => setPlanModal('settings')}
              >
                类型: {activeWorkTypeName}
              </button>
              <label className="row">
                <span className="muted">隔离模式</span>
                <select
                  data-testid="isolation-select"
                  value={activePlan.canvasIsolation}
                  onChange={(e) => void handleIsolationChange(e.target.value as CanvasIsolation)}
                >
                  <option value="parallel">parallel</option>
                  <option value="shared">shared</option>
                  <option value="direct">direct</option>
                </select>
              </label>
              <span
                className={`pill ${displayedLatch ?? ''}`}
                data-testid="isolation-latch"
                data-latch={displayedLatch ?? 'idle'}
                title={switchLatchAttempt?.reason ?? '切换锁存反映最近一次隔离切换或预检结果'}
              >
                <span className={`led ${displayedLatch ?? ''}`} />
                锁存: {displayedLatch ?? 'idle'}
              </span>
              {switchLatchAttempt?.latch === 'yellow' && (
                <button
                  type="button"
                  className="btn-amber-solid"
                  data-testid="isolation-confirm-discard-btn"
                  onClick={() => void handleIsolationChange(switchLatchAttempt.target, true)}
                >
                  确认切换 ({switchLatchAttempt.target})
                </button>
              )}

              {archivedNodesCount > 0 && (
                <button
                  type="button"
                  data-testid="toggle-show-archived-btn"
                  className={showArchived ? 'btn-amber-outline' : ''}
                  onClick={() => setShowArchived((v) => !v)}
                >
                  {showArchived ? `隐藏已归档 (${archivedNodesCount})` : `显示已归档 (${archivedNodesCount})`}
                </button>
              )}
            </div>
          </div>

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
            <PlanTopologyCanvas
              planId={activePlan.id}
              sidecarClient={client}
              nodes={activePlan.nodes}
              edges={activePlan.edges}
              expandedWorkNodeIds={expandedWorkNodeIds}
              workStatesById={mergedWorkStatesById}
              flows={config?.flows ?? []}
              agents={config?.agents ?? []}
              selectedNodeId={selectedPlanNodeId}
              selectedSubNode={selectedSubNode}
              focusTarget={focusTarget}
              multiSelectedIds={multiSelectedIds}
              manualDrag={effectiveManualDrag}
              showArchived={showArchived}
              manualPositions={manualPositions}
              mountedWorkIds={mountedWorkIds}
              branchByWorkId={branchByWorkId}
              allChildWorksCompleted={allChildWorksCompleted}
              planStatus={activePlan.status}
              anchoredChatNodeId={assistantAnchorNodeId ?? rootPlanNodeId}
              onOpenNodeChat={handleOpenNodeChat}
              onSelectNode={handleSelectCanvasNode}
              onSelectSubNode={handleSelectSubNode}
              onDoubleClickPlanNode={handleDoubleClickPlanNode}
              onDoubleClickSubNode={handleDoubleClickSubNode}
              onApproveSubGate={handleApproveSubGate}
              onRejectSubGate={handleRejectSubGate}
              onOpenSubGateModal={handleOpenSubGateModal}
              onToggleMultiSelect={(nodeId, checked) =>
                setMultiSelectedIds((prev) =>
                  checked ? [...prev, nodeId] : prev.filter((id) => id !== nodeId),
                )
              }
              onToggleExpandWork={handleToggleExpandWork}
              onOpenLandGate={handleOpenLandGate}
              onQuickResolveWorkConflict={handleQuickResolveWorkConflict}
              onOpenCustomResolveConflict={handleOpenCustomResolveConflict}
              onContinueWorkMerge={handleContinueWorkMerge}
              onAbortWorkMerge={handleAbortWorkMerge}
              onOpenWorkResolveProgress={handleOpenWorkResolveProgress}
              onOpenWorkBranchDiff={handleOpenWorkBranchDiff}
              onCreateJoinFromSelection={() => void handleCreateJoinFromSelection()}
              onCreateJoinAndLandFromSelection={() => void handleCreateJoinAndLandFromSelection()}
              onClearMultiSelection={() => setMultiSelectedIds([])}
              onConfirmDraftNode={async (nodeId) => {
                await runPlanCommand({
                  type: 'plan.branch_confirm',
                  planId: activePlan.id,
                  planNodeIds: [nodeId],
                });
              }}
              onSendSelectionToAssistant={(briefMarkdown) => {
                setAssistantAnchorNodeId(null);
                setAssistantOpen(true);
                setAssistantPrefill((prev) => ({ text: briefMarkdown, seq: (prev?.seq ?? 0) + 1 }));
                setAssistantFocusSeq((s) => s + 1);
              }}
              canvasActionsRef={canvasActionsRef}
              onConnectWire={handleConnectWire}
              onManualPositionsChange={(next) => {
                setManualPositions(next);
                saveManualPositions(activePlan.id, next);
              }}
              onResetManualLayout={() => {
                setManualPositions({});
                saveManualPositions(activePlan.id, {});
              }}
            />

            {/* Screen-space floating assistant bubble inside canvas */}
            {!assistantOpen && (
              <div className="canvas-assistant-bubble-anchor">
                <button
                  type="button"
                  className="canvas-assistant-pill"
                  data-testid="assistant-bubble-pill"
                  title="展开规划助理对话气泡"
                  onClick={() => setAssistantOpen(true)}
                >
                  <span className="canvas-assistant-avatar">
                    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                      <path
                        d="M2.5 3.5h11v7.5h-6l-3 2.5v-2.5h-2V3.5z"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinejoin="round"
                      />
                    </svg>
                    <span className="canvas-assistant-pulse-dot" />
                  </span>
                  <span className="canvas-assistant-pill-text">
                    <span className="canvas-assistant-pill-title">规划助理</span>
                    <span className="canvas-assistant-pill-sub">
                      独立会话 ·{' '}
                      {assistantAnchorNode && assistantAnchorNode.id !== rootPlanNodeId
                        ? assistantAnchorNode.title
                        : '根节点'}
                    </span>
                  </span>
                </button>
              </div>
            )}

            {assistantOpen && (
              <aside
                ref={bubbleCardRef}
                className={`canvas-assistant-floating-card ${draggingBubble ? 'is-dragging' : ''}`}
                data-testid="canvas-drawer"
                onWheel={(e) => e.stopPropagation()}
                style={
                  {
                    '--assistant-pane-width': `${assistantWidth}px`,
                    '--assistant-pane-height': `${assistantHeight}px`,
                    ...(bubbleOffset ? { right: bubbleOffset.right, bottom: bubbleOffset.bottom } : {}),
                  } as React.CSSProperties
                }
              >
                {(['w', 'e', 'n', 's', 'nw', 'ne', 'sw', 'se'] as const).map((dir) => {
                  const startResize = (ev: React.MouseEvent) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    const cardEl = bubbleCardRef.current;
                    const stageEl = cardEl?.offsetParent as HTMLElement | null;
                    const cardRect = cardEl?.getBoundingClientRect();
                    const stageRect = stageEl?.getBoundingClientRect();
                    const curRight =
                      cardRect && stageRect
                        ? Math.max(12, Math.round(stageRect.right - cardRect.right))
                        : (bubbleOffset?.right ?? 18);
                    const curBottom =
                      cardRect && stageRect
                        ? Math.max(12, Math.round(stageRect.bottom - cardRect.bottom))
                        : (bubbleOffset?.bottom ?? 18);
                    resizeDragRef.current = {
                      dir,
                      startX: ev.clientX,
                      startY: ev.clientY,
                      startWidth: cardRect ? Math.round(cardRect.width) : assistantWidth,
                      startHeight: cardRect ? Math.round(cardRect.height) : assistantHeight,
                      startRight: curRight,
                      startBottom: curBottom,
                      ...(stageRect ? { stageWidth: stageRect.width, stageHeight: stageRect.height } : {}),
                    };
                    setResizingAssistant(true);
                  };
                  const resetDefaultSize = () => {
                    const cardEl = bubbleCardRef.current;
                    const stageEl = cardEl?.offsetParent as HTMLElement | null;
                    const stageRect = stageEl?.getBoundingClientRect();
                    const bounds = {
                      viewportWidth: window.innerWidth,
                      viewportHeight: window.innerHeight,
                      ...(stageRect ? { stageWidth: stageRect.width, stageHeight: stageRect.height } : {}),
                    };
                    const resetW = clampAssistantWidth(DEFAULT_ASSISTANT_WIDTH, bounds);
                    const resetH = clampAssistantHeight(DEFAULT_ASSISTANT_HEIGHT, bounds);
                    setAssistantWidth(resetW);
                    setAssistantHeight(resetH);
                    saveAssistantWidth(resetW);
                    saveAssistantHeight(resetH);
                  };

                  if (dir === 'w') {
                    return (
                      <hr
                        key={dir}
                        aria-orientation="vertical"
                        aria-label="拖拽调整助理气泡尺寸（双击恢复默认）"
                        aria-valuemin={MIN_ASSISTANT_WIDTH}
                        aria-valuenow={assistantWidth}
                        tabIndex={0}
                        data-testid="assistant-resize-handle"
                        className={`canvas-resize-handle canvas-bubble-resize-handle dir-w ${resizingAssistant ? 'is-dragging' : ''}`}
                        title="拖拽边缘或四角调整尺寸，双击恢复默认宽高"
                        onMouseDown={startResize}
                        onDoubleClick={resetDefaultSize}
                        onKeyDown={(ev) => {
                          const stageRect = (
                            bubbleCardRef.current?.offsetParent as HTMLElement | null
                          )?.getBoundingClientRect();
                          const bounds = {
                            viewportWidth: window.innerWidth,
                            viewportHeight: window.innerHeight,
                            ...(stageRect
                              ? { stageWidth: stageRect.width, stageHeight: stageRect.height }
                              : {}),
                          };
                          if (ev.key === 'ArrowLeft') {
                            ev.preventDefault();
                            const next = clampAssistantWidth(assistantWidth + 24, bounds);
                            setAssistantWidth(next);
                            saveAssistantWidth(next);
                          } else if (ev.key === 'ArrowRight') {
                            ev.preventDefault();
                            const next = clampAssistantWidth(assistantWidth - 24, bounds);
                            setAssistantWidth(next);
                            saveAssistantWidth(next);
                          } else if (ev.key === 'ArrowUp') {
                            ev.preventDefault();
                            const next = clampAssistantHeight(assistantHeight + 24, bounds);
                            setAssistantHeight(next);
                            saveAssistantHeight(next);
                          } else if (ev.key === 'ArrowDown') {
                            ev.preventDefault();
                            const next = clampAssistantHeight(assistantHeight - 24, bounds);
                            setAssistantHeight(next);
                            saveAssistantHeight(next);
                          }
                        }}
                      />
                    );
                  }
                  return (
                    <div
                      key={dir}
                      aria-hidden="true"
                      data-testid={`assistant-resize-${dir}`}
                      className={`canvas-bubble-resize-handle dir-${dir} ${resizingAssistant ? 'is-dragging' : ''}`}
                      title="拖拽调整尺寸，双击恢复默认宽高"
                      onMouseDown={startResize}
                      onDoubleClick={resetDefaultSize}
                    />
                  );
                })}
                <div
                  role="toolbar"
                  aria-label="助理对话气泡标题栏"
                  className="canvas-assistant-floating-head"
                  title="拖拽移动对话气泡位置"
                  onMouseDown={(ev) => {
                    if ((ev.target as HTMLElement | null)?.closest('button')) return;
                    const cardEl = bubbleCardRef.current;
                    const stageEl = cardEl?.offsetParent as HTMLElement | null;
                    if (!cardEl || !stageEl) return;
                    ev.preventDefault();
                    const cardRect = cardEl.getBoundingClientRect();
                    const stageRect = stageEl.getBoundingClientRect();
                    bubbleDragRef.current = {
                      startX: ev.clientX,
                      startY: ev.clientY,
                      origRight: stageRect.right - cardRect.right,
                      origBottom: stageRect.bottom - cardRect.bottom,
                      cardW: cardRect.width,
                      cardH: cardRect.height,
                      stageW: stageRect.width,
                      stageH: stageRect.height,
                    };
                    setDraggingBubble(true);
                  }}
                >
                  <div className="col" style={{ gap: 2, minWidth: 0 }}>
                    <div className="row" style={{ gap: 6, minWidth: 0 }}>
                      <span className="canvas-assistant-avatar is-sm">
                        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                          <path
                            d="M2.5 3.5h11v7.5h-6l-3 2.5v-2.5h-2V3.5z"
                            stroke="currentColor"
                            strokeWidth="1.5"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </span>
                      <span>规划助理</span>
                      <span
                        className="pill accent mono canvas-assistant-anchor-pill"
                        style={{ fontSize: 10.5 }}
                      >
                        <span>
                          {assistantAnchorNode && assistantAnchorNode.id !== rootPlanNodeId
                            ? assistantAnchorNode.title
                            : '根节点'}
                        </span>
                        {assistantAnchorNode && assistantAnchorNode.id !== rootPlanNodeId && (
                          <button
                            type="button"
                            className="canvas-assistant-anchor-clear"
                            data-testid="assistant-clear-anchor-btn"
                            aria-label="清除锚点"
                            title="清除锚点（恢复根节点）"
                            onClick={() => setAssistantAnchorNodeId(null)}
                          >
                            ×
                          </button>
                        )}
                      </span>
                    </div>
                  </div>
                  <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                    <button
                      type="button"
                      data-testid="assistant-open-settings-btn"
                      onClick={() => setPlanModal('settings')}
                    >
                      执行设置
                    </button>
                    <button
                      type="button"
                      data-testid="assistant-collapse-btn"
                      onClick={() => setAssistantOpen(false)}
                    >
                      收起
                    </button>
                  </div>
                </div>

                <div className="canvas-assistant-floating-body col" style={{ gap: 10 }}>
                  <AssistantChatPanel
                    activePlan={activePlan}
                    onOpenSettings={() => setPlanModal('settings')}
                    anchorNode={assistantAnchorNode}
                    onClearAnchor={() => setAssistantAnchorNodeId(null)}
                    autoFocusSignal={assistantFocusSeq}
                    prefillDraft={assistantPrefill}
                  />
                </div>
              </aside>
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
                      <IconChevronRight />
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
                      <IconChevronRight />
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

      {/* Double-click node conversation & diff full-height modal */}
      <NodeConversationModal
        open={convModalState.open}
        title={convModalPlanNode?.title ?? convModalWork?.title ?? '节点对话'}
        subtitle={
          convModalWork
            ? `${convModalWork.id} · ${convModalWork.title}`
            : convModalPlanNode
              ? `${convModalPlanNode.id} · ${convModalPlanNode.kind}`
              : ''
        }
        work={convModalWork}
        initialWorkNodeId={convModalState.workNodeId ?? null}
        directRunId={convModalState.directRunId ?? null}
        lease={convModalLease}
        defaultMountWorkspace={defaultMountWorkspace}
        parentBranch={planLease?.branchName ?? null}
        decisionChain={decisionChain}
        initialTab={convModalState.initialTab ?? 'conversation'}
        {...(convModalPlanNode && convModalPlanNode.kind !== 'root'
          ? {
              planNodeActions: {
                onAnchorToAssistant: () => {
                  setAssistantAnchorNodeId(convModalPlanNode.id);
                  setAssistantOpen(true);
                  setConvModalState({ open: false, planNodeId: null });
                },
                ...(convModalPlanNode.kind !== 'join'
                  ? {
                      onForkAlternative: () => {
                        setSelectedPlanNodeId(convModalPlanNode.id);
                        setConvModalState({ open: false, planNodeId: null });
                        setPlanModal('fork');
                      },
                    }
                  : {}),
              },
            }
          : {})}
        onDecisionMade={() => void loadDecisionChain()}
        onLeaseMounted={(lid) => selectLease(lid)}
        onClose={() => setConvModalState({ open: false, planNodeId: null })}
      />

      {/* Secondary Plan node / settings modals */}
      {planModal !== null && planModal !== 'leases' && (
        <div className="modal-backdrop" data-testid={`plan-${planModal}-modal`}>
          <button
            type="button"
            className="modal-scrim-btn"
            aria-label="关闭弹窗"
            onClick={() => setPlanModal(null)}
          />
          <div className="card col plan-editor-modal" role="dialog" aria-modal="true">
            <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
              <strong style={{ fontSize: 15 }}>
                {planModal === 'settings'
                  ? '执行设置与提示词'
                  : planModal === 'draft'
                    ? '确认与编辑 · 草稿分支'
                    : planModal === 'wait'
                      ? '投喂等待 · Wait'
                      : planModal === 'join'
                        ? '汇合节点 · Join'
                        : '换路分叉 · B2'}
              </strong>
              <button type="button" data-testid="plan-modal-close-btn" onClick={() => setPlanModal(null)}>
                关闭 (Esc)
              </button>
            </div>

            <div className="plan-editor-modal-body col" style={{ gap: 10 }}>
              {planModal === 'settings' && (
                <WorkSettingsAndPromptPanel
                  activePlan={activePlan}
                  onSwitchLatchError={(attempt) => setSwitchLatchAttempt(attempt)}
                />
              )}

              {planModal === 'wait' && selectedPlanNode?.kind === 'wait' && (
                <div className="card-subtle col drawer-panel" data-testid="drawer-wait-panel">
                  <strong>投喂 Wait: {selectedPlanNode.waitArm.label}</strong>
                  <div className="muted">{selectedPlanNode.waitArm.reason}</div>
                  <div className="muted mono">状态: {selectedPlanNode.waitArm.status}</div>
                  {selectedPlanNode.waitArm.status === 'fed' &&
                    selectedPlanNode.waitArm.attachments &&
                    selectedPlanNode.waitArm.attachments.length > 0 && (
                      <div className="ns-conv-user-images" data-testid="drawer-wait-fed-images">
                        {keyAttachments(selectedPlanNode.waitArm.attachments).map(({ att, key, order }) => (
                          <BlobImage
                            key={key}
                            className="ns-conv-user-img-thumb"
                            sha256={att.blob.sha256}
                            src={client.getBlobUrl(att.blob.sha256)}
                            alt={att.name ?? `附件图片 ${order}`}
                            {...(client.fetchBlob ? { fetchBlob: (sha) => client.fetchBlob!(sha) } : {})}
                          />
                        ))}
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
                      onChange={(nextVal) => setWaitNotes((p) => ({ ...p, [selectedPlanNode.id]: nextVal }))}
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
                      阻塞下游节点（blocks）
                    </span>
                    {activePlan.nodes
                      .filter(
                        (n) => n.id !== selectedPlanNode.id && n.kind !== 'root' && n.status !== 'archived',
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
                        <strong>待确认助理提议（{selectedPlanNode.pendingProposal.kind}）</strong>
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
                        <strong>编辑规划草稿: {selectedPlanNode.title}</strong>
                        <label className="col" style={{ gap: 3 }}>
                          <span className="muted">节点标题</span>
                          <input
                            data-testid="drawer-draft-title-input"
                            value={draftEdits[selectedPlanNode.id] ?? selectedPlanNode.title}
                            onChange={(e) =>
                              setDraftEdits((p) => ({ ...p, [selectedPlanNode.id]: e.target.value }))
                            }
                          />
                        </label>
                        <label className="col" style={{ gap: 3 }}>
                          <span className="muted">分支目标（goal）</span>
                          <textarea
                            rows={2}
                            data-testid="drawer-draft-goal-input"
                            placeholder="分支目标..."
                            value={draftGoalEdits[selectedPlanNode.id] ?? selectedPlanNode.goal ?? ''}
                            onChange={(e) =>
                              setDraftGoalEdits((p) => ({ ...p, [selectedPlanNode.id]: e.target.value }))
                            }
                          />
                        </label>
                        {selectedPlanNode.kind === 'join' && (
                          <div className="muted" style={{ fontSize: 12 }}>
                            纯捆扎同步屏障：等待所有上游节点完成并合入规划分支后，自动聚合摘要并放行下游节点（不会额外启动
                            CLI 执行）。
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
                                    [selectedPlanNode.id]: e.target.value as 'merge' | 'squash' | 'ff_only',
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
                              <label className="col" style={{ gap: 3 }}>
                                <span className="muted">执行智能体（Agent）</span>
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
                                      {a.config?.name ?? a.id} ({a.id})
                                    </option>
                                  ))}
                                  {validAgents.length === 0 && (
                                    <option value="">（未定义智能体，将由默认/模拟执行）</option>
                                  )}
                                </select>
                              </label>
                              {selectedPlanNode.kind === 'work' && (
                                <>
                                  <label className="col" style={{ gap: 3 }}>
                                    <span className="muted">绑定轻度流模板（可选，留空按单步执行）</span>
                                    <select
                                      data-testid="drawer-draft-flow-select"
                                      value={
                                        draftFlowEdits[selectedPlanNode.id] ?? selectedPlanNode.flowId ?? ''
                                      }
                                      onChange={(e) => {
                                        const nextFlowId = e.target.value;
                                        setDraftFlowEdits((p) => ({
                                          ...p,
                                          [selectedPlanNode.id]: nextFlowId,
                                        }));
                                        const flowEntry = validFlows.find((f) => f.id === nextFlowId);
                                        if (flowEntry?.executionMode === 'target_direct') {
                                          setDraftExecModeEdits((p) => ({
                                            ...p,
                                            [selectedPlanNode.id]: 'target_direct',
                                          }));
                                        }
                                      }}
                                    >
                                      <option value="">（默认单步任务 + 可选 Gate）</option>
                                      {validFlows.map((f) => (
                                        <option key={f.id} value={f.id}>
                                          {f.name ?? f.id} ({f.id})
                                          {f.executionMode === 'target_direct' ? ' · 目标分支直跑' : ''}
                                        </option>
                                      ))}
                                    </select>
                                  </label>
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
                                      <option value="inherit">跟随规划图隔离 (inherit)</option>
                                      <option value="target_direct">
                                        合入后在目标分支直跑 (target_direct · 不拉 worktree)
                                      </option>
                                    </select>
                                  </label>
                                </>
                              )}
                              <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                                <input
                                  type="checkbox"
                                  data-testid="drawer-draft-gate-checkbox"
                                  checked={
                                    draftGateEdits[selectedPlanNode.id] ??
                                    selectedPlanNode.includeGate ??
                                    activePlan.settings.gatePolicy === 'required'
                                  }
                                  onChange={(e) =>
                                    setDraftGateEdits((p) => ({
                                      ...p,
                                      [selectedPlanNode.id]: e.target.checked,
                                    }))
                                  }
                                />
                                <span>交付前需要人工 Gate 拍板</span>
                              </label>
                            </>
                          )}
                        {selectedPlanNode.kind !== 'join' && (
                          <label className="col" style={{ gap: 3 }}>
                            <span className="muted">挂接父节点</span>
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
                                    {n.title} ({n.kind})
                                  </option>
                                ))}
                            </select>
                          </label>
                        )}
                        <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                          <button
                            type="button"
                            onClick={() => {
                              const nextAgent = draftAgentEdits[selectedPlanNode.id];
                              const nextFlow = draftFlowEdits[selectedPlanNode.id];
                              const nextExecMode = draftExecModeEdits[selectedPlanNode.id];
                              const nextGate = draftGateEdits[selectedPlanNode.id];
                              const curParent = getParentNodeIdOf(selectedPlanNode.id);
                              const nextParent = draftParentEdits[selectedPlanNode.id];
                              const nextLandTarget = draftLandTargetEdits[selectedPlanNode.id];
                              const nextLandStyle = draftLandStyleEdits[selectedPlanNode.id];
                              const nextLandRelease = draftLandReleaseEdits[selectedPlanNode.id];
                              void runPlanCommand({
                                type: 'plan.branch_patch',
                                planId: activePlan.id,
                                planNodeId: selectedPlanNode.id,
                                title: draftEdits[selectedPlanNode.id] ?? selectedPlanNode.title,
                                ...(draftGoalEdits[selectedPlanNode.id] !== undefined
                                  ? { goal: draftGoalEdits[selectedPlanNode.id] }
                                  : {}),
                                ...(nextAgent ? { agentId: asAgentId(nextAgent) } : {}),
                                ...(nextFlow !== undefined ? { flowId: nextFlow } : {}),
                                ...(nextExecMode !== undefined ? { executionMode: nextExecMode } : {}),
                                ...(nextGate !== undefined ? { includeGate: nextGate } : {}),
                                ...(nextParent && nextParent !== curParent
                                  ? { parentNodeId: asPlanNodeId(nextParent) }
                                  : {}),
                                ...(nextLandTarget !== undefined ? { targetBranch: nextLandTarget } : {}),
                                ...(nextLandStyle !== undefined ? { landingStyle: nextLandStyle } : {}),
                                ...(nextLandRelease !== undefined ? { releaseAfter: nextLandRelease } : {}),
                              });
                            }}
                          >
                            保存草稿
                          </button>
                          <button
                            type="button"
                            className="btn-amber-solid"
                            data-testid="drawer-draft-confirm-btn"
                            onClick={async () => {
                              const nextTitle = draftEdits[selectedPlanNode.id];
                              const nextGoal = draftGoalEdits[selectedPlanNode.id];
                              const nextAgent = draftAgentEdits[selectedPlanNode.id];
                              const nextFlow = draftFlowEdits[selectedPlanNode.id];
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
                                await runPlanCommand({
                                  type: 'plan.branch_patch',
                                  planId: activePlan.id,
                                  planNodeId: selectedPlanNode.id,
                                  title: nextTitle ?? selectedPlanNode.title,
                                  ...(nextGoal !== undefined ? { goal: nextGoal } : {}),
                                  ...(nextAgent ? { agentId: asAgentId(nextAgent) } : {}),
                                  ...(nextFlow !== undefined ? { flowId: nextFlow } : {}),
                                  ...(nextExecMode !== undefined ? { executionMode: nextExecMode } : {}),
                                  ...(nextGate !== undefined ? { includeGate: nextGate } : {}),
                                  ...(nextParent && nextParent !== curParent
                                    ? { parentNodeId: asPlanNodeId(nextParent) }
                                    : {}),
                                  ...(nextLandTarget !== undefined ? { targetBranch: nextLandTarget } : {}),
                                  ...(nextLandStyle !== undefined ? { landingStyle: nextLandStyle } : {}),
                                  ...(nextLandRelease !== undefined ? { releaseAfter: nextLandRelease } : {}),
                                });
                              }
                              const ok = await runPlanCommand({
                                type: 'plan.branch_confirm',
                                planId: activePlan.id,
                                planNodeIds: [selectedPlanNode.id],
                              });
                              if (ok) setPlanModal(null);
                            }}
                          >
                            确认草稿
                          </button>
                          <button
                            type="button"
                            className="danger"
                            data-testid="drawer-draft-remove-btn"
                            onClick={() =>
                              void runPlanCommand({
                                type: 'plan.branch_remove',
                                planId: activePlan.id,
                                planNodeId: asPlanNodeId(selectedPlanNode.id),
                                by: 'human',
                              }).then((ok) => {
                                if (ok) setPlanModal(null);
                              })
                            }
                          >
                            删除虚线（含下游）
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}

              {planModal === 'join' && selectedPlanNode?.kind === 'join' && (
                <div className="card-subtle col drawer-panel" data-testid="drawer-join-panel">
                  <strong>汇合节点 Join: {selectedPlanNode.title}</strong>
                  <span className="muted" style={{ fontSize: 12 }}>
                    纯捆扎同步屏障：等待所有上游节点完成并合入规划分支后，自动聚合交付摘要并放行下游节点（不会启动额外
                    CLI）。
                  </span>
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
                      上游依赖节点（dependsOn · 已选 {joinDepsEdit.length}）
                    </span>
                    {activePlan.nodes
                      .filter(
                        (n) => n.id !== selectedPlanNode.id && n.kind !== 'root' && n.status !== 'archived',
                      )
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
                              {n.title} <span className="muted mono">({n.status})</span>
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

              {planModal === 'land' && selectedPlanNode?.kind === 'land' && (
                <div className="card-subtle col drawer-panel" data-testid="drawer-land-panel">
                  <strong>合入目标分支（Land Gate）：{selectedPlanNode.title}</strong>
                  <span className="muted" style={{ fontSize: 12 }}>
                    将规划分支（{planLease?.branchName ?? '当前分支'}
                    ）经人工核验后正式合入目标分支，完成后自动放行下游发版等直跑节点。
                  </span>
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <label className="col" style={{ gap: 3, flex: 1, minWidth: 150 }}>
                      <span className="muted">目标分支</span>
                      <input
                        data-testid="drawer-land-target-input"
                        disabled={
                          selectedPlanNode.status === 'completed' || selectedPlanNode.status === 'running'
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
                          selectedPlanNode.status === 'completed' || selectedPlanNode.status === 'running'
                        }
                        value={
                          draftLandStyleEdits[selectedPlanNode.id] ?? selectedPlanNode.landingStyle ?? 'merge'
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
                        draftLandReleaseEdits[selectedPlanNode.id] ?? selectedPlanNode.releaseAfter ?? true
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
                    const pf = selectedPlanNode.preflight;
                    const targetBr =
                      draftLandTargetEdits[selectedPlanNode.id] ??
                      selectedPlanNode.targetBranch ??
                      pf?.targetBranch ??
                      planLease?.targetBranch ??
                      'main';
                    const styleVal =
                      draftLandStyleEdits[selectedPlanNode.id] ?? selectedPlanNode.landingStyle ?? 'merge';
                    const releaseVal =
                      draftLandReleaseEdits[selectedPlanNode.id] ?? selectedPlanNode.releaseAfter ?? true;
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
                          ) : !pf ? (
                            <span className="muted">
                              点击「重新体检」检查目标分支工作区是否干净、是否存在冲突。
                            </span>
                          ) : pf.ready ? (
                            <div className="col" style={{ gap: 4 }}>
                              <strong>
                                {pf.alreadyLanded
                                  ? `目标分支 ${pf.targetBranch} 已包含全部改动`
                                  : `主线干净，可合入 ${pf.targetBranch}`}
                              </strong>
                              <span className="mono muted" style={{ fontSize: 12 }}>
                                {pf.sourceBranch
                                  ? `${pf.sourceBranch} → ${pf.targetBranch}`
                                  : pf.targetBranch}{' '}
                                · +{pf.ahead} 领先 / -{pf.behind} 落后
                              </span>
                            </div>
                          ) : (
                            <div className="col" style={{ gap: 5 }}>
                              <strong>合入前置体检受阻：{pf.blockerMessage ?? '目标分支暂不可合入'}</strong>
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
                                onClick={() =>
                                  void runPlanCommand({
                                    type: 'plan.land_preflight',
                                    planId: activePlan.id,
                                    planNodeId: selectedPlanNode.id,
                                  })
                                }
                              >
                                重新体检
                              </button>
                              {planLease && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    selectLease(planLease.id);
                                    setPlanModal('leases');
                                  }}
                                >
                                  查看分支 Diff
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn-amber-solid"
                                data-testid="drawer-land-approve-btn"
                                disabled={
                                  selectedPlanNode.status === 'running' ||
                                  selectedPlanNode.status === 'pending' ||
                                  Boolean(pf && !pf.ready)
                                }
                                onClick={() =>
                                  void runPlanCommand({
                                    type: 'plan.land_approve',
                                    planId: activePlan.id,
                                    planNodeId: selectedPlanNode.id,
                                    targetBranch: targetBr,
                                    style: styleVal,
                                    releaseAfter: releaseVal,
                                  })
                                }
                              >
                                {selectedPlanNode.status === 'running' ? '正在合入…' : `确认合入 ${targetBr}`}
                              </button>
                              <button
                                type="button"
                                data-testid="drawer-land-manual-btn"
                                disabled={selectedPlanNode.status === 'running'}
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
                      将从上游节点{' '}
                      <span className="mono">
                        {activePlan.nodes.find((n) => n.id === getParentNodeIdOf(selectedPlanNode.id))
                          ?.title ?? 'Root'}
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
                            { anchorAfter: true },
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
                        仅创建 B2 灰卡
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
          </div>
        </div>
      )}

      <BranchDiffModal
        open={planModal === 'leases'}
        title={`分支对比与合并 · ${activePlan.brief.title}`}
        items={branchModalItems}
        initialLeaseId={selectedLease?.id ?? planLease?.id ?? planMountedLeases[0]?.id ?? null}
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
          setAssistantOpen(true);
        }}
      />

      <LiteFlowRunModal
        open={runFlowModal.open}
        flowId={runFlowModal.flowId}
        doc={runFlowModal.doc}
        onClose={() => setRunFlowModal({ open: false, flowId: null, doc: null })}
      />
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
