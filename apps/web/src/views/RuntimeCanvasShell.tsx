import type {
  AnyCommand,
  AssistMode,
  Attachment,
  CanvasIsolation,
  CaseNodeExecutionMode,
  CaseNodeId,
  DecisionChainItem,
  FlowDocument,
  IsolationLatch,
  LeaseSummary,
  NodeId,
  RunId,
  WorkId,
  WorkState,
} from '@nan-studio/protocol';
import {
  asAgentId,
  asCaseNodeId,
  asWorkId,
  getWorkspaceDisplayName,
  makeStreamId,
} from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BranchDiffModal, type BranchDiffModalItem } from '../components/branch/BranchDiffView.js';
import { BranchStatusBar } from '../components/branch/BranchStatusBar.js';
import { AssistantChatPanel } from '../components/canvas/AssistantChatPanel.js';
import { CaseTopologyCanvas, type SelectedSubflowNode } from '../components/canvas/CaseTopologyCanvas.js';
import { CreateCaseModal } from '../components/canvas/CreateCaseModal.js';
import { NodeConversationModal } from '../components/canvas/NodeConversationModal.js';
import { WorkSettingsAndPromptPanel } from '../components/canvas/WorkSettingsAndPromptPanel.js';
import { keyAttachments } from '../components/common/attachmentKeys.js';
import { PromptComposer } from '../components/common/PromptComposer.js';
import { LiteFlowRunModal } from '../components/flows/LiteFlowRunModal.js';
import { IconChevronRight } from '../components/Icons.js';
import { InlineTagList, InlineTitleEditor, PinToggleButton } from '../components/tasks/WorkMetaControls.js';
import {
  createCaseFromTemplateInWeb,
  seedSelfHostInWeb,
  WEB_DOGFOOD_TEMPLATES,
  type WebDogfoodTemplateId,
} from '../studio/dogfoodTemplates.js';
import { useStudio } from '../studio/StudioContext.js';
import {
  buildCaseWorkLinkMap,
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

type CaseModalKind = 'settings' | 'draft' | 'wait' | 'join' | 'land' | 'fork' | 'leases' | null;

interface CanvasOpError {
  readonly message: string;
  readonly code?: string;
  readonly nodeId?: CaseNodeId;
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

function loadManualPositions(caseId: string | null): Record<string, ManualPos> {
  if (!caseId || typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(`nan-studio:canvas-pos:${caseId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, ManualPos>) : {};
  } catch {
    return {};
  }
}

function saveManualPositions(caseId: string | null, pos: Record<string, ManualPos>): void {
  if (!caseId || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`nan-studio:canvas-pos:${caseId}`, JSON.stringify(pos));
  } catch {
    // ignore storage quota errors
  }
}

export function RuntimeCanvasShell() {
  const {
    client,
    cases,
    works,
    runs,
    leases,
    inbox,
    config,
    activeCaseId,
    activeWorkId,
    activeLeaseId,
    activeCase,
    activeWork,
    pendingRootChatCaseId,
    consumePendingRootChatCaseId,
    openCase,
    selectWork,
    selectLease,
    dispatch,
    dispatchResult,
    refresh,
  } = useStudio();

  const [selectedCaseNodeId, setSelectedCaseNodeId] = useState<string | null>(null);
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
  const [assistantWidth, setAssistantWidth] = useState<number>(loadAssistantWidth);
  const [assistantHeight, setAssistantHeight] = useState<number>(loadAssistantHeight);
  const [resizingAssistant, setResizingAssistant] = useState(false);
  const [bubbleOffset, setBubbleOffset] = useState<{
    readonly right: number;
    readonly bottom: number;
  } | null>(null);
  const [draggingBubble, setDraggingBubble] = useState(false);

  const [caseModal, setCaseModal] = useState<CaseModalKind>(null);
  const [convModalState, setConvModalState] = useState<{
    readonly open: boolean;
    readonly caseNodeId: CaseNodeId | null;
    readonly workId?: WorkId;
    readonly workNodeId?: string | null;
    readonly directRunId?: RunId | null;
    readonly initialTab?: 'conversation' | 'diff';
  }>({ open: false, caseNodeId: null });

  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});
  const [draftGoalEdits, setDraftGoalEdits] = useState<Record<string, string>>({});
  const [draftAgentEdits, setDraftAgentEdits] = useState<Record<string, string>>({});
  const [draftFlowEdits, setDraftFlowEdits] = useState<Record<string, string>>({});
  const [draftExecModeEdits, setDraftExecModeEdits] = useState<Record<string, CaseNodeExecutionMode>>({});
  const [draftGateEdits, setDraftGateEdits] = useState<Record<string, boolean>>({});
  const [draftParentEdits, setDraftParentEdits] = useState<Record<string, string>>({});
  const [draftLandTargetEdits, setDraftLandTargetEdits] = useState<Record<string, string>>({});
  const [draftLandStyleEdits, setDraftLandStyleEdits] = useState<
    Record<string, 'merge' | 'squash' | 'ff_only'>
  >({});
  const [draftLandReleaseEdits, setDraftLandReleaseEdits] = useState<Record<string, boolean>>({});
  const [joinTitleEdit, setJoinTitleEdit] = useState('');
  const [joinDepsEdit, setJoinDepsEdit] = useState<readonly CaseNodeId[]>([]);
  const [forkTitle, setForkTitle] = useState('');
  const [forkGoal, setForkGoal] = useState('');
  const [forkCancelOriginal, setForkCancelOriginal] = useState(true);
  const [waitNotes, setWaitNotes] = useState<Record<string, string>>({});
  const [waitAttachments, setWaitAttachments] = useState<Record<string, readonly Attachment[]>>({});
  const [canvasOpError, setCanvasOpError] = useState<CanvasOpError | null>(null);
  const [busySeed, setBusySeed] = useState(false);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [assistantAnchorNodeId, setAssistantAnchorNodeId] = useState<string | null>(null);
  const [multiSelectedIds, setMultiSelectedIds] = useState<readonly CaseNodeId[]>([]);
  const [showArchived, setShowArchived] = useState(false);
  const [manualPositions, setManualPositions] = useState<Record<string, ManualPos>>({});
  const [workStatesById, setWorkStatesById] = useState<Record<string, WorkState>>({});
  const [focusTarget, setFocusTarget] = useState<{
    readonly rfNodeId: string;
    readonly seq: number;
  } | null>(null);
  const [selectedPendingGateKey, setSelectedPendingGateKey] = useState<string | null>(null);

  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const autoFocusedGateCaseIdsRef = useRef<Set<string>>(new Set());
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
    readonly nextModal?: CaseModalKind;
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
    const scopeKey = `${activeCaseId ?? ''}:${activeWorkId ?? ''}`;
    if (prevScopeRef.current === scopeKey) return;
    prevScopeRef.current = scopeKey;
    setSwitchLatchAttempt(null);
    setCanvasOpError(null);
    setMultiSelectedIds([]);
  }, [activeCaseId, activeWorkId]);

  useEffect(() => {
    setManualPositions(loadManualPositions(activeCaseId));
    setAssistantAnchorNodeId(null);
    setBubbleOffset(null);
    setSelectedCaseNodeId(null);
    setSelectedSubNode(null);
    setCaseModal(null);
    setConvModalState({ open: false, caseNodeId: null });
    setFocusTarget(null);
    setSelectedPendingGateKey(null);
  }, [activeCaseId]);

  useEffect(() => {
    if (!activeCase || pendingRootChatCaseId !== activeCase.id) return;
    const rootId = activeCase.nodes.find((n) => n.kind === 'root')?.id ?? null;
    if (rootId) setSelectedCaseNodeId(rootId);
    setSelectedSubNode(null);
    setAssistantAnchorNodeId(null);
    setAssistantOpen(true);
    setAssistantFocusSeq((n) => n + 1);
    consumePendingRootChatCaseId();
  }, [activeCase, pendingRootChatCaseId, consumePendingRootChatCaseId]);

  useEffect(() => {
    if (!activeCaseId) return;
    return client.subscribe(makeStreamId('case', activeCaseId), { afterSeq: 0 }, () => {
      void refresh();
    });
  }, [client, activeCaseId, refresh]);

  useEffect(() => {
    if (!activeWorkId) return;
    return client.subscribe(makeStreamId('work', activeWorkId), { afterSeq: 0 }, () => {
      void refresh();
    });
  }, [client, activeWorkId, refresh]);

  // Keep live WorkState records for all child works inside the active Case so subflows render in-place
  const caseChildWorkIdsKey = useMemo(() => {
    if (!activeCase) return '';
    const ids = new Set<string>(activeCase.workIds);
    for (const n of activeCase.nodes) {
      if (n.kind === 'work' && n.workId) ids.add(n.workId);
      if (n.kind === 'join' && n.integrateWorkId) ids.add(n.integrateWorkId);
    }
    return [...ids].join(',');
  }, [activeCase]);

  useEffect(() => {
    const workIds = caseChildWorkIdsKey ? caseChildWorkIdsKey.split(',') : [];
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
  }, [client, caseChildWorkIdsKey]);

  const mergedWorkStatesById = useMemo(() => {
    if (!activeWork) return workStatesById;
    const existing = workStatesById[activeWork.id];
    if (existing && existing.lastSeq >= activeWork.lastSeq) return workStatesById;
    return { ...workStatesById, [activeWork.id]: activeWork };
  }, [workStatesById, activeWork]);

  const pendingGates = useMemo(
    () => (activeCase ? collectPendingGates(activeCase.nodes, mergedWorkStatesById) : []),
    [activeCase, mergedWorkStatesById],
  );

  const activePendingGateIndex = useMemo(() => {
    if (pendingGates.length === 0) return -1;
    if (selectedPendingGateKey) {
      const idx = pendingGates.findIndex((g) => `${g.caseNodeId}::${g.nodeId}` === selectedPendingGateKey);
      if (idx >= 0) return idx;
    }
    return 0;
  }, [pendingGates, selectedPendingGateKey]);

  const activePendingGate: PendingGateEntry | null =
    activePendingGateIndex >= 0 ? (pendingGates[activePendingGateIndex] ?? null) : null;

  const handleLocatePendingGate = useCallback(
    (gate: PendingGateEntry) => {
      if (!activeCase) return;
      setSelectedPendingGateKey(`${gate.caseNodeId}::${gate.nodeId}`);
      setSelectedCaseNodeId(null);
      setSelectedSubNode({
        caseNodeId: gate.caseNodeId,
        workId: gate.workId,
        nodeId: gate.nodeId,
      });
      const targetCaseNode = activeCase.nodes.find((n) => n.id === gate.caseNodeId);
      if (targetCaseNode?.kind === 'work' && targetCaseNode.folded) {
        selectWork(gate.workId);
        void dispatch({
          type: 'case.branch_patch',
          caseId: activeCase.id,
          caseNodeId: targetCaseNode.id,
          folded: false,
        });
      }
      setFocusTarget((prev) => ({
        rfNodeId: gate.subFlowRfId,
        seq: (prev?.seq ?? 0) + 1,
      }));
    },
    [activeCase, dispatch, selectWork],
  );

  useEffect(() => {
    if (!activeCase) return;
    if (pendingRootChatCaseId === activeCase.id) {
      autoFocusedGateCaseIdsRef.current.add(activeCase.id);
      return;
    }
    if (autoFocusedGateCaseIdsRef.current.has(activeCase.id)) return;
    const firstGate = pendingGates[0];
    if (!firstGate) return;
    autoFocusedGateCaseIdsRef.current.add(activeCase.id);
    handleLocatePendingGate(firstGate);
  }, [activeCase, pendingRootChatCaseId, pendingGates, handleLocatePendingGate]);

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
    if (!assistantOpen || caseModal || convModalState.open || createModalOpen || runFlowModal.open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setAssistantOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [assistantOpen, caseModal, convModalState.open, createModalOpen, runFlowModal.open]);

  // Esc closes secondary modals (settings / draft / wait / join / fork / leases)
  useEffect(() => {
    if (!caseModal) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        setCaseModal(null);
      }
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [caseModal]);

  const extraCaseWorkMap = useMemo(() => buildCaseWorkLinkMap(activeCase), [activeCase]);

  const allTags = useMemo(
    () => collectUnifiedTags(buildUnifiedTaskItems({ cases, works, runs, inbox, leases, extraCaseWorkMap })),
    [cases, works, runs, inbox, leases, extraCaseWorkMap],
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
    if (!activeCase) return null;
    const lastIso = [...activeCase.timeline].reverse().find((e) => e.kind === 'isolation_changed');
    return lastIso?.kind === 'isolation_changed' ? lastIso.latch : null;
  }, [activeCase, switchLatchAttempt]);

  const handleIsolationChange = async (targetIso: CanvasIsolation, confirmDiscard = false) => {
    if (!activeCase) return;
    const activeCaseWorkLeases = leases.filter(
      (l) => l.owner.kind === 'work' && activeCase.workIds.includes(l.owner.workId),
    );
    const hasLandingOrConflict = activeCaseWorkLeases.some(
      (l) => l.status === 'landing' || l.status === 'conflict',
    );
    const hasDirty = activeCaseWorkLeases.some((l) => Boolean(l.dirty));

    const res = await client.dispatch({
      type: 'case.set_isolation',
      caseId: activeCase.id,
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
    if (!activeCase || !config) return null;
    const wsId =
      activeCase.scope.kind === 'workspace' ? activeCase.scope.workspaceId : activeCase.defaultWorkspaceId;
    return wsId ? (config.workspaces.find((w) => w.id === wsId) ?? null) : null;
  }, [activeCase, config]);

  const effectiveManualDrag = Boolean(
    activeCase?.settings.manualDrag ?? boundWorkspace?.canvas?.manualDrag ?? false,
  );

  useEffect(() => {
    if (!activeCase || !pendingAutoSelectRef.current) return;
    const pending = pendingAutoSelectRef.current;
    const created = activeCase.nodes.find((n) => !pending.prevIds.has(n.id));
    if (!created) return;
    pendingAutoSelectRef.current = null;
    setSelectedCaseNodeId(created.id);
    setSelectedSubNode(null);
    if (pending.anchorAfter) {
      setAssistantAnchorNodeId(created.id);
      setAssistantOpen(true);
    }
    if (pending.nextModal) {
      setCaseModal(pending.nextModal);
    }
  }, [activeCase]);

  const runCaseCommand = useCallback(
    async (
      cmd: AnyCommand,
      autoSelect?: { readonly nextModal?: CaseModalKind; readonly anchorAfter?: boolean },
    ): Promise<boolean> => {
      if (autoSelect && activeCase) {
        pendingAutoSelectRef.current = {
          prevIds: new Set(activeCase.nodes.map((n) => n.id)),
          ...autoSelect,
        };
      }
      const res = await dispatchResult(cmd);
      if (!res.ok) {
        pendingAutoSelectRef.current = null;
        setCanvasOpError({
          message: res.error.message,
          code: res.error.code,
          ...(cmd.type === 'case.branch_remove' ? { nodeId: cmd.caseNodeId } : {}),
        });
        return false;
      }
      setCanvasOpError(null);
      return true;
    },
    [activeCase, dispatchResult],
  );

  // All expanded Work subflow containers on Canvas
  const expandedWorkNodeIds = useMemo<readonly string[]>(() => {
    if (!activeCase) return [];
    return activeCase.nodes.filter((n) => n.kind === 'work' && !n.folded).map((n) => n.id);
  }, [activeCase]);

  const handleToggleExpandWork = useCallback(
    (nodeId: string) => {
      if (!activeCase) return;
      const target = activeCase.nodes.find((n) => n.id === nodeId);
      if (target?.kind !== 'work') return;
      const currentlyExpanded = !target.folded;
      if (!currentlyExpanded && target.workId) {
        selectWork(target.workId);
      }
      if (currentlyExpanded) {
        setSelectedSubNode((prev) => (prev?.caseNodeId === nodeId ? null : prev));
      }
      void dispatch({
        type: 'case.branch_patch',
        caseId: activeCase.id,
        caseNodeId: target.id,
        folded: currentlyExpanded,
      });
    },
    [activeCase, dispatch, selectWork],
  );

  const selectedCaseNode = useMemo(() => {
    if (!activeCase || !selectedCaseNodeId) return null;
    return activeCase.nodes.find((n) => n.id === selectedCaseNodeId) ?? null;
  }, [activeCase, selectedCaseNodeId]);

  const rootCaseNodeId = useMemo(
    () => activeCase?.nodes.find((n) => n.kind === 'root')?.id ?? null,
    [activeCase],
  );

  const assistantAnchorNode = useMemo(() => {
    if (!activeCase || !assistantAnchorNodeId) return null;
    return activeCase.nodes.find((n) => n.id === assistantAnchorNodeId) ?? null;
  }, [activeCase, assistantAnchorNodeId]);

  const handleOpenNodeChat = useCallback(
    (nodeId: CaseNodeId) => {
      setSelectedCaseNodeId(nodeId);
      setSelectedSubNode(null);
      setAssistantAnchorNodeId(nodeId === rootCaseNodeId ? null : nodeId);
      setAssistantOpen(true);
    },
    [rootCaseNodeId],
  );

  useEffect(() => {
    if (selectedCaseNode?.kind === 'join') {
      setJoinTitleEdit(selectedCaseNode.title);
      setJoinDepsEdit(selectedCaseNode.dependsOn);
    } else if (selectedCaseNode && selectedCaseNode.kind !== 'root') {
      setForkTitle(`${selectedCaseNode.title} (备选 B2)`);
      setForkGoal(selectedCaseNode.goal ?? '');
      setForkCancelOriginal(selectedCaseNode.status !== 'completed');
    }
  }, [selectedCaseNode]);

  const archivedNodesCount = useMemo(
    () => (activeCase ? activeCase.nodes.filter((n) => n.status === 'archived').length : 0),
    [activeCase],
  );

  const activeCaseWorkIds = useMemo(
    () => (activeCase ? activeCase.nodes.filter((n) => n.kind === 'work').map((n) => n.id) : []),
    [activeCase],
  );

  const draftNodes = useMemo(() => (activeCase ? activeCase.nodes.filter((n) => n.draft) : []), [activeCase]);
  const waitingNodesCount = useMemo(
    () =>
      activeCase ? activeCase.nodes.filter((n) => n.kind === 'wait' && n.waitArm.status !== 'fed').length : 0,
    [activeCase],
  );

  const getParentNodeIdOf = useCallback(
    (nodeId: string): string => {
      if (!activeCase) return '';
      const edge = activeCase.edges.find(
        (e) => e.to === nodeId && (e.kind === 'branch' || e.kind === 'wait' || e.kind === 'land'),
      );
      if (edge) return edge.from;
      return activeCase.nodes.find((n) => n.kind === 'root')?.id ?? '';
    },
    [activeCase],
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
      openCase(seeded.caseId);
      selectWork(seeded.workId);
    } finally {
      setBusySeed(false);
    }
  };

  const handleTemplateSelect = async (tplId: string) => {
    if (!tplId) return;
    const cid = await createCaseFromTemplateInWeb(client, config, tplId as WebDogfoodTemplateId);
    await refresh();
    openCase(cid);
  };

  const handleConfirmAllDrafts = async () => {
    if (!activeCase || draftNodes.length === 0) return;
    const res = await dispatchResult({
      type: 'case.branch_confirm',
      caseId: activeCase.id,
      caseNodeIds: draftNodes.map((n) => n.id),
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

  const caseLease = useMemo(() => {
    if (!activeCase) return null;
    return (
      leases.find(
        (l) => l.status !== 'released' && l.owner.kind === 'case' && l.owner.caseId === activeCase.id,
      ) ?? null
    );
  }, [activeCase, leases]);

  const caseMountedLeases = useMemo(() => {
    if (!activeCase) return [];
    const caseWorkIdSet = new Set<string>(activeCase.workIds);
    for (const n of activeCase.nodes) {
      if (n.kind === 'work' && n.workId) caseWorkIdSet.add(n.workId);
    }
    return leases.filter(
      (l) => l.status !== 'released' && l.owner.kind === 'work' && caseWorkIdSet.has(l.owner.workId),
    );
  }, [activeCase, leases]);

  const branchByWorkId = useMemo(() => {
    const map: Record<string, LeaseSummary> = {};
    for (const l of caseMountedLeases) {
      if (l.owner.kind === 'work') {
        map[l.owner.workId] = l;
      }
    }
    return map;
  }, [caseMountedLeases]);

  const branchModalItems = useMemo<readonly BranchDiffModalItem[]>(() => {
    if (!activeCase) return [];
    const out: BranchDiffModalItem[] = [];
    if (caseLease) {
      const ws = config?.workspaces.find((w) => w.id === caseLease.workspaceId) ?? defaultMountWorkspace;
      out.push({
        lease: caseLease,
        label: '规划图分支',
        workspace: ws,
        work: null,
      });
    }
    for (const l of caseMountedLeases) {
      const wid = l.owner.kind === 'work' ? l.owner.workId : null;
      const node = wid ? activeCase.nodes.find((n) => n.kind === 'work' && n.workId === wid) : undefined;
      const ws = config?.workspaces.find((w) => w.id === l.workspaceId) ?? defaultMountWorkspace;
      out.push({
        lease: l,
        label: node?.title ?? '子轻度流',
        workspace: ws,
        work: wid ? (mergedWorkStatesById[wid] ?? null) : null,
      });
    }
    return out;
  }, [activeCase, caseLease, caseMountedLeases, config, defaultMountWorkspace, mergedWorkStatesById]);

  const allChildWorksCompleted = useMemo(() => {
    if (!activeCase) return false;
    const workNodes = activeCase.nodes.filter(
      (n) => n.kind === 'work' && !n.draft && n.status !== 'archived' && n.status !== 'superseded',
    );
    return workNodes.length > 0 && workNodes.every((n) => n.status === 'completed');
  }, [activeCase]);

  const openWorkNodeModal = useCallback(
    (
      caseNodeId: CaseNodeId,
      workId?: WorkId,
      workNodeId?: string | null,
      initialTab: 'conversation' | 'diff' = 'conversation',
    ) => {
      setSelectedCaseNodeId(caseNodeId);
      if (workId) {
        selectWork(workId);
        const linkedLease = leases.find(
          (l) => l.owner.kind === 'work' && l.owner.workId === workId && l.status === 'mounted',
        );
        if (linkedLease) selectLease(linkedLease.id);
      }
      setConvModalState({
        open: true,
        caseNodeId,
        ...(workId ? { workId } : {}),
        workNodeId: workNodeId ?? null,
        initialTab,
      });
    },
    [leases, selectLease, selectWork],
  );

  const handleOpenWorkDiff = useCallback(
    (nodeId: CaseNodeId, workId: WorkId) => {
      openWorkNodeModal(nodeId, workId, null, 'diff');
    },
    [openWorkNodeModal],
  );

  const handleSelectCanvasNode = useCallback(
    (nodeId: string | null) => {
      setSelectedCaseNodeId(nodeId);
      if (!nodeId || !activeCase) return;
      const node = activeCase.nodes.find((n) => n.id === nodeId);
      if (!node) return;
      if (node.kind === 'work' && node.workId) {
        selectWork(asWorkId(node.workId));
        const linkedLease = leases.find(
          (l) => l.owner.kind === 'work' && l.owner.workId === node.workId && l.status === 'mounted',
        );
        if (linkedLease) selectLease(linkedLease.id);
      }
    },
    [activeCase, leases, selectLease, selectWork],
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

  const handleDoubleClickCaseNode = useCallback(
    (nodeId: CaseNodeId) => {
      if (!activeCase) return;
      const node = activeCase.nodes.find((n) => n.id === nodeId);
      if (!node) return;
      setSelectedCaseNodeId(node.id);
      setSelectedSubNode(null);
      if (node.draft || node.pendingProposal) {
        setCaseModal('draft');
        return;
      }
      if (node.kind === 'wait') {
        setCaseModal('wait');
        return;
      }
      if (node.kind === 'join') {
        setCaseModal('join');
        return;
      }
      if (node.kind === 'land') {
        setCaseModal('land');
        if (!node.draft && node.status !== 'completed') {
          void runCaseCommand({
            type: 'case.land_preflight',
            caseId: activeCase.id,
            caseNodeId: node.id,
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
          caseNodeId: node.id,
          directRunId: node.runId,
          initialTab: 'conversation',
        });
      }
    },
    [activeCase, openWorkNodeModal, runCaseCommand],
  );

  const handleDoubleClickSubNode = useCallback(
    (sel: SelectedSubflowNode) => {
      setSelectedSubNode(sel);
      openWorkNodeModal(sel.caseNodeId, sel.workId, sel.nodeId, 'conversation');
    },
    [openWorkNodeModal],
  );

  const handleOpenSubGateModal = useCallback(
    (caseNodeId: CaseNodeId, workId: WorkId, nodeId: string) => {
      openWorkNodeModal(caseNodeId, workId, nodeId, 'conversation');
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
    async (fromId: CaseNodeId, toId: CaseNodeId) => {
      if (!activeCase) return;
      const targetNode = activeCase.nodes.find((n) => n.id === toId);
      if (!targetNode) return;
      if (targetNode.kind === 'join') {
        const nextDeps = targetNode.dependsOn.includes(fromId)
          ? targetNode.dependsOn
          : [...targetNode.dependsOn, fromId];
        await runCaseCommand({
          type: 'case.join_patch',
          caseId: activeCase.id,
          caseNodeId: targetNode.id,
          dependsOn: nextDeps,
        });
      } else {
        await runCaseCommand({
          type: 'case.branch_patch',
          caseId: activeCase.id,
          caseNodeId: toId,
          parentNodeId: fromId,
        });
      }
    },
    [activeCase, runCaseCommand],
  );

  const handleAddChildBranch = useCallback(
    async (parentNodeId: CaseNodeId, kind: 'work' | 'wait' | 'join' | 'land') => {
      if (!activeCase) return;
      if (kind === 'work') {
        await runCaseCommand(
          {
            type: 'case.branch_add',
            caseId: activeCase.id,
            parentNodeId,
            kind: 'work',
            title: `分支任务 ${activeCase.nodes.length}`,
            draft: true,
          },
          {},
        );
      } else if (kind === 'wait') {
        await runCaseCommand(
          {
            type: 'case.branch_add',
            caseId: activeCase.id,
            parentNodeId,
            kind: 'wait',
            title: '人工等待',
            waitReason: '等待人工投喂输入',
            draft: true,
          },
          {},
        );
      } else if (kind === 'land') {
        await runCaseCommand(
          {
            type: 'case.branch_add',
            caseId: activeCase.id,
            parentNodeId,
            kind: 'land',
            title: '合入主线',
            targetBranch:
              caseLease?.targetBranch ?? defaultMountWorkspace?.worktree?.defaultBaseBranch ?? 'main',
            landingStyle: 'merge',
            releaseAfter: true,
            draft: true,
          },
          {},
        );
      } else {
        await runCaseCommand(
          {
            type: 'case.join_add',
            caseId: activeCase.id,
            title: `汇合捆扎 ${activeCase.nodes.length}`,
            dependsOn: [parentNodeId],
            draft: true,
          },
          {},
        );
      }
    },
    [activeCase, caseLease?.targetBranch, defaultMountWorkspace?.worktree?.defaultBaseBranch, runCaseCommand],
  );

  const handleOpenLandGate = useCallback(
    (nodeId: CaseNodeId) => {
      if (!activeCase) return;
      setSelectedCaseNodeId(nodeId);
      setSelectedSubNode(null);
      const targetNode = activeCase.nodes.find((n) => n.id === nodeId);
      if (targetNode?.draft) {
        setCaseModal('draft');
        return;
      }
      setCaseModal('land');
      if (targetNode?.kind === 'land' && targetNode.status !== 'completed') {
        void runCaseCommand({
          type: 'case.land_preflight',
          caseId: activeCase.id,
          caseNodeId: nodeId,
        });
      }
    },
    [activeCase, runCaseCommand],
  );

  const handleCreateJoinFromSelection = useCallback(async () => {
    if (!activeCase || multiSelectedIds.length < 2) return;
    const deps = [...multiSelectedIds];
    setMultiSelectedIds([]);
    await runCaseCommand(
      {
        type: 'case.join_add',
        caseId: activeCase.id,
        title: `汇合捆扎 ${activeCase.nodes.length}`,
        dependsOn: deps,
        draft: true,
      },
      {},
    );
  }, [activeCase, multiSelectedIds, runCaseCommand]);

  const handleCreateJoinAndLandFromSelection = useCallback(async () => {
    if (!activeCase || multiSelectedIds.length < 2) return;
    const deps = [...multiSelectedIds];
    const prevIds = new Set(activeCase.nodes.map((n) => n.id));
    setMultiSelectedIds([]);
    const okJoin = await runCaseCommand(
      {
        type: 'case.join_add',
        caseId: activeCase.id,
        title: `汇合捆扎 ${activeCase.nodes.length}`,
        dependsOn: deps,
        draft: true,
      },
      {},
    );
    if (!okJoin) return;
    const latest = await client.getCase?.(activeCase.id);
    const createdJoin = latest?.ok
      ? latest.value.nodes.find((n) => n.kind === 'join' && !prevIds.has(n.id))
      : undefined;
    await runCaseCommand(
      {
        type: 'case.branch_add',
        caseId: activeCase.id,
        ...(createdJoin ? { parentNodeId: createdJoin.id } : {}),
        kind: 'land',
        title: '合入主线',
        targetBranch: caseLease?.targetBranch ?? defaultMountWorkspace?.worktree?.defaultBaseBranch ?? 'main',
        landingStyle: 'merge',
        releaseAfter: true,
        draft: true,
      },
      {},
    );
  }, [
    activeCase,
    caseLease?.targetBranch,
    client,
    defaultMountWorkspace?.worktree?.defaultBaseBranch,
    multiSelectedIds,
    runCaseCommand,
  ]);

  const updateCaseMeta = async (patch: {
    readonly title?: string;
    readonly pinned?: boolean;
    readonly tags?: readonly string[];
  }) => {
    if (!activeCase) return;
    const res = await dispatchResult({
      type: 'case.update_meta',
      caseId: activeCase.id,
      ...patch,
    });
    if (!res.ok) throw new Error(res.error.message);
  };

  const activeWorkTypeName = useMemo(() => {
    if (!activeCase) return null;
    const entry = config?.workTypes?.find((w) => w.id === activeCase.workTypeId);
    return entry?.config?.name ?? activeCase.workTypeId;
  }, [activeCase, config]);

  const convModalCaseNode = useMemo(() => {
    if (!activeCase || !convModalState.caseNodeId) return null;
    return activeCase.nodes.find((n) => n.id === convModalState.caseNodeId) ?? null;
  }, [activeCase, convModalState.caseNodeId]);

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

  const selectedSubWork = selectedSubNode?.workId ? workStatesById[selectedSubNode.workId] : undefined;
  const selectedSubPlanNode = selectedSubWork?.plan.nodes.find((n) => n.id === selectedSubNode?.nodeId);
  const selectedSubRuntime = selectedSubNode
    ? selectedSubWork?.nodes[selectedSubNode.nodeId as never]
    : undefined;

  if (!activeCase) {
    return (
      <div className="canvas-shell-unified" data-testid="runtime-canvas-shell">
        <div className="empty-state-box" style={{ margin: 'auto', maxWidth: 520 }}>
          <strong>尚未选择规划图 (Case)</strong>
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
              aria-label="从模板新建 Case"
              data-testid="template-case-select"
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
        <CreateCaseModal
          open={createModalOpen}
          onClose={() => setCreateModalOpen(false)}
          onCreated={(cid) => {
            openCase(cid);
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
            title={activeCase.brief.title}
            onSave={(nextTitle) => updateCaseMeta({ title: nextTitle })}
            testIdPrefix="stage-case-title"
          />
          <PinToggleButton
            size="md"
            pinned={Boolean(activeCase.pinned)}
            testId="stage-case-pin-btn"
            onToggle={() => void updateMetaSafe(() => updateCaseMeta({ pinned: !activeCase.pinned }))}
          />
          <InlineTagList
            tags={activeCase.tags ?? []}
            maxVisible={4}
            allTags={allTags}
            onChangeTags={(nextTags) => updateCaseMeta({ tags: nextTags })}
            testId="stage-case-tags"
          />
          {boundWorkspace && (
            <span className="pill" title={boundWorkspace.rootPath}>
              {getWorkspaceDisplayName(boundWorkspace)}
            </span>
          )}
        </div>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {(caseLease || caseMountedLeases.length > 0) && (
            <button
              type="button"
              data-testid="case-open-leases-btn"
              onClick={() => {
                if (caseLease) selectLease(caseLease.id);
                else if (caseMountedLeases[0]) selectLease(caseMountedLeases[0].id);
                setCaseModal('leases');
              }}
            >
              分支对比与合并 ({caseMountedLeases.length + (caseLease ? 1 : 0)})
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
        lease={caseLease}
        workspace={defaultMountWorkspace}
        owner={{ kind: 'case', caseId: activeCase.id }}
        childBranchCount={caseMountedLeases.length}
        onOpenDiff={() => {
          if (caseLease) selectLease(caseLease.id);
          setCaseModal('leases');
        }}
        onOpenChildBranches={() => {
          const firstChild = caseMountedLeases[0];
          if (firstChild) selectLease(firstChild.id);
          setCaseModal('leases');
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
                onClick={() => setCaseModal('settings')}
              >
                类型: {activeWorkTypeName}
              </button>
              <label className="row">
                <span className="muted">隔离模式</span>
                <select
                  data-testid="isolation-select"
                  value={activeCase.canvasIsolation}
                  onChange={(e) => void handleIsolationChange(e.target.value as CanvasIsolation)}
                >
                  <option value="parallel">parallel</option>
                  <option value="shared">shared</option>
                  <option value="direct">direct</option>
                </select>
              </label>
              <span className="pill" data-testid="isolation-mode">
                模式: {activeCase.canvasIsolation}
              </span>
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

              <label className="row">
                <span className="muted">分支协助</span>
                <select
                  data-testid="branch-assist-select"
                  value={activeCase.branchAssist}
                  onChange={(e) =>
                    void dispatch({
                      type: 'case.set_assist',
                      caseId: activeCase.id,
                      branchAssist: e.target.value as AssistMode,
                    })
                  }
                >
                  <option value="off">关闭 (off)</option>
                  <option value="propose">建议 (propose)</option>
                  <option value="auto">自动 (auto)</option>
                </select>
              </label>

              <label className="row">
                <span className="muted">合流协助</span>
                <select
                  data-testid="join-assist-select"
                  value={activeCase.joinAssist}
                  onChange={(e) =>
                    void dispatch({
                      type: 'case.set_assist',
                      caseId: activeCase.id,
                      joinAssist: e.target.value as AssistMode,
                    })
                  }
                >
                  <option value="off">关闭 (off)</option>
                  <option value="propose">建议 (propose)</option>
                  <option value="auto">自动 (auto)</option>
                </select>
              </label>

              <button
                type="button"
                className="btn-amber-outline"
                data-testid="add-draft-branch-btn"
                onClick={() =>
                  void runCaseCommand(
                    {
                      type: 'case.branch_add',
                      caseId: activeCase.id,
                      kind: 'work',
                      title: `草稿分支 ${activeCase.nodes.length}`,
                      draft: true,
                    },
                    {},
                  )
                }
              >
                + 草稿分支
              </button>
              <button
                type="button"
                onClick={() =>
                  void runCaseCommand(
                    {
                      type: 'case.branch_add',
                      caseId: activeCase.id,
                      kind: 'wait',
                      title: '人工等待节点',
                      waitReason: '等待人工投喂输入',
                    },
                    {},
                  )
                }
              >
                + 等待节点
              </button>
              {activeCaseWorkIds.length >= 2 && (
                <button
                  type="button"
                  data-testid="add-join-btn"
                  onClick={() =>
                    void runCaseCommand(
                      {
                        type: 'case.join_add',
                        caseId: activeCase.id,
                        title: '汇合捆扎节点',
                        dependsOn: activeCaseWorkIds.slice(-2),
                        draft: true,
                      },
                      {},
                    )
                  }
                >
                  + 合流捆扎
                </button>
              )}
              <button
                type="button"
                data-testid="add-land-btn"
                onClick={() => {
                  const joinLeaf = [...activeCase.nodes]
                    .reverse()
                    .find((n) => n.kind === 'join' && n.status !== 'archived');
                  void runCaseCommand(
                    {
                      type: 'case.branch_add',
                      caseId: activeCase.id,
                      ...(joinLeaf ? { parentNodeId: joinLeaf.id } : {}),
                      kind: 'land',
                      title: '合入主线',
                      targetBranch:
                        caseLease?.targetBranch ??
                        defaultMountWorkspace?.worktree?.defaultBaseBranch ??
                        'main',
                      landingStyle: 'merge',
                      releaseAfter: true,
                      draft: true,
                    },
                    {},
                  );
                }}
              >
                + 合入主线
              </button>

              <span className="pill" data-testid="canvas-drag-mode-pill">
                {effectiveManualDrag ? '手拉模式' : 'ELK 自动正交'}
              </span>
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

          {canvasOpError && (
            <div className="canvas-op-error-banner" data-testid="canvas-op-error">
              <span>{canvasOpError.message}</span>
              <div className="row" style={{ gap: 6 }}>
                {canvasOpError.code === 'CASE_BRANCH_REFERENCED' && canvasOpError.nodeId && (
                  <button
                    type="button"
                    className="btn-amber-solid"
                    data-testid="detach-and-remove-btn"
                    onClick={() =>
                      void runCaseCommand({
                        type: 'case.branch_remove',
                        caseId: activeCase.id,
                        caseNodeId: canvasOpError.nodeId!,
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
            <CaseTopologyCanvas
              nodes={activeCase.nodes}
              edges={activeCase.edges}
              expandedWorkNodeIds={expandedWorkNodeIds}
              workStatesById={mergedWorkStatesById}
              flows={config?.flows ?? []}
              agents={config?.agents ?? []}
              selectedNodeId={selectedCaseNodeId}
              selectedSubNode={selectedSubNode}
              focusTarget={focusTarget}
              multiSelectedIds={multiSelectedIds}
              manualDrag={effectiveManualDrag}
              showArchived={showArchived}
              manualPositions={manualPositions}
              mountedWorkIds={mountedWorkIds}
              branchByWorkId={branchByWorkId}
              allChildWorksCompleted={allChildWorksCompleted}
              caseStatus={activeCase.status}
              anchoredChatNodeId={assistantAnchorNodeId ?? rootCaseNodeId}
              onOpenNodeChat={handleOpenNodeChat}
              onSelectNode={handleSelectCanvasNode}
              onSelectSubNode={handleSelectSubNode}
              onDoubleClickCaseNode={handleDoubleClickCaseNode}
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
              onOpenWorkDiff={handleOpenWorkDiff}
              onOpenLandGate={handleOpenLandGate}
              onCreateJoinFromSelection={() => void handleCreateJoinFromSelection()}
              onCreateJoinAndLandFromSelection={() => void handleCreateJoinAndLandFromSelection()}
              onClearMultiSelection={() => setMultiSelectedIds([])}
              onAddChildBranch={handleAddChildBranch}
              onConnectWire={handleConnectWire}
              onManualPositionsChange={(next) => {
                setManualPositions(next);
                saveManualPositions(activeCase.id, next);
              }}
              onResetManualLayout={() => {
                setManualPositions({});
                saveManualPositions(activeCase.id, {});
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
                      {assistantAnchorNode && assistantAnchorNode.id !== rootCaseNodeId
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
                          {assistantAnchorNode && assistantAnchorNode.id !== rootCaseNodeId
                            ? assistantAnchorNode.title
                            : '根节点'}
                        </span>
                        {assistantAnchorNode && assistantAnchorNode.id !== rootCaseNodeId && (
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
                      onClick={() => setCaseModal('settings')}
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
                    activeCase={activeCase}
                    onOpenSettings={() => setCaseModal('settings')}
                    anchorNode={assistantAnchorNode}
                    onClearAnchor={() => setAssistantAnchorNodeId(null)}
                    autoFocusSignal={assistantFocusSeq}
                  />
                </div>
              </aside>
            )}
          </div>

          {/* Single-click lightweight selection action bar */}
          {(selectedSubNode || (selectedCaseNode && selectedCaseNode.kind !== 'root')) && (
            <div className="canvas-selection-bar" data-testid="canvas-selection-bar">
              {selectedSubNode ? (
                <>
                  <div className="row" style={{ gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
                    <span className="pill accent">子流步骤</span>
                    <strong>{selectedSubPlanNode?.name ?? selectedSubNode.nodeId}</strong>
                    <span className="pill mono">{selectedSubRuntime?.status ?? 'pending'}</span>
                    <span className="muted" style={{ fontSize: 11.5 }}>
                      双击节点查看对话
                    </span>
                  </div>
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    {selectedSubPlanNode?.kind === 'gate' &&
                      selectedSubRuntime?.status === 'awaiting' &&
                      selectedSubNode.workId && (
                        <>
                          <button
                            type="button"
                            className="btn-amber-solid"
                            data-testid="selection-approve-gate-btn"
                            onClick={() =>
                              void handleApproveSubGate(
                                selectedSubNode.workId!,
                                selectedSubNode.nodeId,
                                selectedSubRuntime.attempt,
                              )
                            }
                          >
                            批准通过
                          </button>
                          <button
                            type="button"
                            className="danger"
                            data-testid="selection-reject-gate-btn"
                            onClick={() =>
                              openWorkNodeModal(
                                selectedSubNode.caseNodeId,
                                selectedSubNode.workId,
                                selectedSubNode.nodeId,
                                'conversation',
                              )
                            }
                          >
                            打回重做…
                          </button>
                        </>
                      )}
                    <button
                      type="button"
                      className="btn-amber-outline"
                      data-testid="selection-open-conv-btn"
                      onClick={() =>
                        openWorkNodeModal(
                          selectedSubNode.caseNodeId,
                          selectedSubNode.workId,
                          selectedSubNode.nodeId,
                          'conversation',
                        )
                      }
                    >
                      查看对话
                    </button>
                  </div>
                </>
              ) : (
                selectedCaseNode && (
                  <>
                    <div className="row" style={{ gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
                      <span className="pill">{selectedCaseNode.kind}</span>
                      <strong>{selectedCaseNode.title}</strong>
                      <span className="pill mono">{selectedCaseNode.status}</span>
                      {(selectedCaseNode.kind === 'work' || selectedCaseNode.kind === 'run') && (
                        <span className="muted" style={{ fontSize: 11.5 }}>
                          双击查看对话
                        </span>
                      )}
                    </div>
                    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      {(selectedCaseNode.draft || selectedCaseNode.pendingProposal) && (
                        <button
                          type="button"
                          className="btn-amber-outline"
                          data-testid="selection-edit-draft-btn"
                          onClick={() => setCaseModal('draft')}
                        >
                          编辑草稿
                        </button>
                      )}
                      {selectedCaseNode.draft && (
                        <button
                          type="button"
                          className="btn-amber-solid"
                          onClick={() =>
                            void runCaseCommand({
                              type: 'case.branch_confirm',
                              caseId: activeCase.id,
                              caseNodeIds: [selectedCaseNode.id],
                            })
                          }
                        >
                          确认草稿
                        </button>
                      )}
                      {selectedCaseNode.kind === 'wait' && (
                        <button
                          type="button"
                          className="btn-amber-outline"
                          data-testid="selection-edit-wait-btn"
                          onClick={() => setCaseModal('wait')}
                        >
                          投喂 / 配置等待
                        </button>
                      )}
                      {selectedCaseNode.kind === 'join' && (
                        <button
                          type="button"
                          className="btn-amber-outline"
                          data-testid="selection-edit-join-btn"
                          onClick={() => setCaseModal('join')}
                        >
                          编辑依赖
                        </button>
                      )}
                      {selectedCaseNode.kind === 'land' && !selectedCaseNode.draft && (
                        <button
                          type="button"
                          className="btn-amber-solid"
                          data-testid="selection-open-land-btn"
                          onClick={() => handleOpenLandGate(selectedCaseNode.id)}
                        >
                          检查并合入
                        </button>
                      )}
                      {selectedCaseNode.kind === 'work' && !selectedCaseNode.draft && (
                        <button type="button" onClick={() => handleToggleExpandWork(selectedCaseNode.id)}>
                          {selectedCaseNode.folded ? '展开子流' : '收起子流'}
                        </button>
                      )}
                      {(selectedCaseNode.kind === 'work' ||
                        (selectedCaseNode.kind === 'run' && selectedCaseNode.runId)) && (
                        <button
                          type="button"
                          className="btn-amber-outline"
                          data-testid="selection-open-conv-btn"
                          onClick={() => handleDoubleClickCaseNode(selectedCaseNode.id)}
                        >
                          查看对话
                        </button>
                      )}
                      {selectedCaseNode.kind === 'work' && selectedCaseNode.workId && (
                        <button
                          type="button"
                          onClick={() =>
                            openWorkNodeModal(selectedCaseNode.id, selectedCaseNode.workId, null, 'diff')
                          }
                        >
                          分支 Diff
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setAssistantAnchorNodeId(selectedCaseNode.id);
                          setAssistantOpen(true);
                        }}
                      >
                        锚定给助理
                      </button>
                      {selectedCaseNode.kind !== 'join' && (
                        <button type="button" onClick={() => setCaseModal('fork')}>
                          换路 B2 / 归档
                        </button>
                      )}
                    </div>
                  </>
                )
              )}
            </div>
          )}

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
                            setSelectedPendingGateKey(`${prevGate.caseNodeId}::${prevGate.nodeId}`);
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
                            setSelectedPendingGateKey(`${nextGate.caseNodeId}::${nextGate.nodeId}`);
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
                        activePendingGate.caseNodeId,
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
                      : allChildWorksCompleted && caseMountedLeases.length > 0
                        ? `子工作已完成 · ${caseMountedLeases.length} 个子分支待核对合并`
                        : allChildWorksCompleted && caseLease
                          ? '子工作已完成 · 可合并规划图分支回目标分支'
                          : allChildWorksCompleted
                            ? '所有子工作已完成 · 可归档结束'
                            : '运行中拓扑'}{' '}
                    · {activeCase.nodes.length} 个节点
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
                  {draftNodes.length === 0 && allChildWorksCompleted && caseMountedLeases.length > 0 && (
                    <button
                      type="button"
                      className="btn-amber-solid"
                      data-testid="canvas-review-leases-btn"
                      onClick={() => {
                        const firstLease = caseMountedLeases[0];
                        if (firstLease && firstLease.owner.kind === 'work') {
                          selectWork(firstLease.owner.workId);
                          selectLease(firstLease.id);
                        }
                        setCaseModal('leases');
                      }}
                    >
                      查看分支对比与合并 ({caseMountedLeases.length})
                    </button>
                  )}
                  {draftNodes.length === 0 &&
                    allChildWorksCompleted &&
                    caseMountedLeases.length === 0 &&
                    activeCase.status !== 'done' && (
                      <button
                        type="button"
                        className="btn-amber-outline"
                        data-testid="canvas-close-case-done-btn"
                        onClick={() =>
                          void runCaseCommand({
                            type: 'case.close',
                            caseId: activeCase.id,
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
        title={convModalCaseNode?.title ?? convModalWork?.title ?? '节点对话'}
        subtitle={
          convModalWork
            ? `${convModalWork.id} · ${convModalWork.title}`
            : convModalCaseNode
              ? `${convModalCaseNode.id} · ${convModalCaseNode.kind}`
              : ''
        }
        work={convModalWork}
        initialWorkNodeId={convModalState.workNodeId ?? null}
        directRunId={convModalState.directRunId ?? null}
        lease={convModalLease}
        defaultMountWorkspace={defaultMountWorkspace}
        parentBranch={caseLease?.branchName ?? null}
        decisionChain={decisionChain}
        initialTab={convModalState.initialTab ?? 'conversation'}
        {...(convModalCaseNode && convModalCaseNode.kind !== 'root'
          ? {
              caseNodeActions: {
                onAnchorToAssistant: () => {
                  setAssistantAnchorNodeId(convModalCaseNode.id);
                  setAssistantOpen(true);
                  setConvModalState({ open: false, caseNodeId: null });
                },
                ...(convModalCaseNode.kind !== 'join'
                  ? {
                      onForkAlternative: () => {
                        setSelectedCaseNodeId(convModalCaseNode.id);
                        setConvModalState({ open: false, caseNodeId: null });
                        setCaseModal('fork');
                      },
                    }
                  : {}),
              },
            }
          : {})}
        onDecisionMade={() => void loadDecisionChain()}
        onLeaseMounted={(lid) => selectLease(lid)}
        onClose={() => setConvModalState({ open: false, caseNodeId: null })}
      />

      {/* Secondary Case node / settings modals */}
      {caseModal !== null && caseModal !== 'leases' && (
        <div className="modal-backdrop" data-testid={`case-${caseModal}-modal`}>
          <button
            type="button"
            className="modal-scrim-btn"
            aria-label="关闭弹窗"
            onClick={() => setCaseModal(null)}
          />
          <div className="card col case-editor-modal" role="dialog" aria-modal="true">
            <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
              <strong style={{ fontSize: 15 }}>
                {caseModal === 'settings'
                  ? '执行设置与提示词'
                  : caseModal === 'draft'
                    ? '确认与编辑 · 草稿分支'
                    : caseModal === 'wait'
                      ? '投喂等待 · Wait'
                      : caseModal === 'join'
                        ? '汇合节点 · Join'
                        : '换路分叉 · B2'}
              </strong>
              <button type="button" data-testid="case-modal-close-btn" onClick={() => setCaseModal(null)}>
                关闭 (Esc)
              </button>
            </div>

            <div className="case-editor-modal-body col" style={{ gap: 10 }}>
              {caseModal === 'settings' && (
                <WorkSettingsAndPromptPanel
                  activeCase={activeCase}
                  onSwitchLatchError={(attempt) => setSwitchLatchAttempt(attempt)}
                />
              )}

              {caseModal === 'wait' && selectedCaseNode?.kind === 'wait' && (
                <div className="card-subtle col drawer-panel" data-testid="drawer-wait-panel">
                  <strong>投喂 Wait: {selectedCaseNode.waitArm.label}</strong>
                  <div className="muted">{selectedCaseNode.waitArm.reason}</div>
                  <div className="muted mono">状态: {selectedCaseNode.waitArm.status}</div>
                  {selectedCaseNode.waitArm.status === 'fed' &&
                    selectedCaseNode.waitArm.attachments &&
                    selectedCaseNode.waitArm.attachments.length > 0 && (
                      <div className="ns-conv-user-images" data-testid="drawer-wait-fed-images">
                        {keyAttachments(selectedCaseNode.waitArm.attachments).map(({ att, key, order }) => (
                          <img
                            key={key}
                            className="ns-conv-user-img-thumb"
                            src={client.getBlobUrl(att.blob.sha256)}
                            alt={att.name ?? `附件图片 ${order}`}
                          />
                        ))}
                      </div>
                    )}
                  {selectedCaseNode.waitArm.status !== 'fed' && (
                    <PromptComposer
                      variant="compact"
                      rows={3}
                      testId="drawer-wait-note-input"
                      submitTestId="drawer-wait-feed-btn"
                      submitLabel="确认投喂"
                      allowEmptySubmit
                      placeholder="填写外部交付说明或确认备注（支持粘贴/拖拽截图）..."
                      value={waitNotes[selectedCaseNode.id] ?? ''}
                      onChange={(nextVal) => setWaitNotes((p) => ({ ...p, [selectedCaseNode.id]: nextVal }))}
                      attachments={waitAttachments[selectedCaseNode.id] ?? []}
                      onChangeAttachments={(nextAtts) =>
                        setWaitAttachments((p) => ({ ...p, [selectedCaseNode.id]: nextAtts }))
                      }
                      onSubmit={async () => {
                        const nodeId = selectedCaseNode.id;
                        const atts = waitAttachments[nodeId] ?? [];
                        const note = waitNotes[nodeId]?.trim() || '已确认投喂';
                        const ok = await runCaseCommand({
                          type: 'case.wait_feed',
                          caseId: activeCase.id,
                          caseNodeId: nodeId,
                          note,
                          ...(atts.length > 0 ? { attachments: atts } : {}),
                        });
                        if (ok) {
                          setWaitNotes((p) => ({ ...p, [nodeId]: '' }));
                          setWaitAttachments((p) => ({ ...p, [nodeId]: [] }));
                          setCaseModal(null);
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
                    {activeCase.nodes
                      .filter(
                        (n) => n.id !== selectedCaseNode.id && n.kind !== 'root' && n.status !== 'archived',
                      )
                      .map((n) => {
                        const checked = selectedCaseNode.blocks.includes(n.id);
                        return (
                          <label key={n.id} className="row" style={{ gap: 6, fontSize: 12 }}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                const nextBlocks = e.target.checked
                                  ? [...selectedCaseNode.blocks, n.id]
                                  : selectedCaseNode.blocks.filter((id) => id !== n.id);
                                void runCaseCommand({
                                  type: 'case.branch_patch',
                                  caseId: activeCase.id,
                                  caseNodeId: selectedCaseNode.id,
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
                        void runCaseCommand({
                          type: 'case.branch_remove',
                          caseId: activeCase.id,
                          caseNodeId: selectedCaseNode.id,
                          by: 'human',
                        }).then((ok) => {
                          if (ok) setCaseModal(null);
                        })
                      }
                    >
                      {selectedCaseNode.draft ? '删除虚线等待' : '移除/归档等待'}
                    </button>
                  </div>
                </div>
              )}

              {caseModal === 'draft' &&
                selectedCaseNode &&
                (selectedCaseNode.draft || selectedCaseNode.pendingProposal) && (
                  <div className="card-subtle col drawer-panel" data-testid="drawer-draft-panel">
                    {selectedCaseNode.pendingProposal && (
                      <div className="node-proposal-banner">
                        <strong>待确认助理提议（{selectedCaseNode.pendingProposal.kind}）</strong>
                        {selectedCaseNode.pendingProposal.reason && (
                          <span className="muted">{selectedCaseNode.pendingProposal.reason}</span>
                        )}
                        <div className="row" style={{ gap: 6 }}>
                          <button
                            type="button"
                            className="btn-amber-solid"
                            onClick={() =>
                              void runCaseCommand({
                                type: 'case.proposal_resolve',
                                caseId: activeCase.id,
                                caseNodeId: selectedCaseNode.id,
                                action: 'accept',
                              }).then((ok) => {
                                if (ok) setCaseModal(null);
                              })
                            }
                          >
                            采纳提议
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void runCaseCommand({
                                type: 'case.proposal_resolve',
                                caseId: activeCase.id,
                                caseNodeId: selectedCaseNode.id,
                                action: 'dismiss',
                              }).then((ok) => {
                                if (ok) setCaseModal(null);
                              })
                            }
                          >
                            忽略
                          </button>
                        </div>
                      </div>
                    )}

                    {selectedCaseNode.draft && (
                      <>
                        <strong>编辑规划草稿: {selectedCaseNode.title}</strong>
                        <label className="col" style={{ gap: 3 }}>
                          <span className="muted">节点标题</span>
                          <input
                            data-testid="drawer-draft-title-input"
                            value={draftEdits[selectedCaseNode.id] ?? selectedCaseNode.title}
                            onChange={(e) =>
                              setDraftEdits((p) => ({ ...p, [selectedCaseNode.id]: e.target.value }))
                            }
                          />
                        </label>
                        <label className="col" style={{ gap: 3 }}>
                          <span className="muted">分支目标（goal）</span>
                          <textarea
                            rows={2}
                            data-testid="drawer-draft-goal-input"
                            placeholder="分支目标..."
                            value={draftGoalEdits[selectedCaseNode.id] ?? selectedCaseNode.goal ?? ''}
                            onChange={(e) =>
                              setDraftGoalEdits((p) => ({ ...p, [selectedCaseNode.id]: e.target.value }))
                            }
                          />
                        </label>
                        {selectedCaseNode.kind === 'join' && (
                          <div className="muted" style={{ fontSize: 12 }}>
                            纯捆扎同步屏障：等待所有上游节点完成并合入规划分支后，自动聚合摘要并放行下游节点（不会额外启动
                            CLI 执行）。
                          </div>
                        )}
                        {selectedCaseNode.kind === 'land' && (
                          <>
                            <label className="col" style={{ gap: 3 }}>
                              <span className="muted">目标主线分支</span>
                              <input
                                data-testid="drawer-draft-land-target-input"
                                value={
                                  draftLandTargetEdits[selectedCaseNode.id] ??
                                  selectedCaseNode.targetBranch ??
                                  caseLease?.targetBranch ??
                                  'main'
                                }
                                onChange={(e) =>
                                  setDraftLandTargetEdits((p) => ({
                                    ...p,
                                    [selectedCaseNode.id]: e.target.value,
                                  }))
                                }
                              />
                            </label>
                            <label className="col" style={{ gap: 3 }}>
                              <span className="muted">合入方式</span>
                              <select
                                data-testid="drawer-draft-land-style-select"
                                value={
                                  draftLandStyleEdits[selectedCaseNode.id] ??
                                  selectedCaseNode.landingStyle ??
                                  'merge'
                                }
                                onChange={(e) =>
                                  setDraftLandStyleEdits((p) => ({
                                    ...p,
                                    [selectedCaseNode.id]: e.target.value as 'merge' | 'squash' | 'ff_only',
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
                                  draftLandReleaseEdits[selectedCaseNode.id] ??
                                  selectedCaseNode.releaseAfter ??
                                  true
                                }
                                onChange={(e) =>
                                  setDraftLandReleaseEdits((p) => ({
                                    ...p,
                                    [selectedCaseNode.id]: e.target.checked,
                                  }))
                                }
                              />
                              <span>合入后自动清理规划分支 worktree</span>
                            </label>
                          </>
                        )}
                        {selectedCaseNode.kind !== 'wait' &&
                          selectedCaseNode.kind !== 'join' &&
                          selectedCaseNode.kind !== 'land' && (
                            <>
                              <label className="col" style={{ gap: 3 }}>
                                <span className="muted">执行智能体（Agent）</span>
                                <select
                                  data-testid="drawer-draft-agent-select"
                                  value={
                                    draftAgentEdits[selectedCaseNode.id] ??
                                    selectedCaseNode.agentId ??
                                    validAgents[0]?.id ??
                                    ''
                                  }
                                  onChange={(e) =>
                                    setDraftAgentEdits((p) => ({
                                      ...p,
                                      [selectedCaseNode.id]: e.target.value,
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
                              {selectedCaseNode.kind === 'work' && (
                                <>
                                  <label className="col" style={{ gap: 3 }}>
                                    <span className="muted">绑定轻度流模板（可选，留空按单步执行）</span>
                                    <select
                                      data-testid="drawer-draft-flow-select"
                                      value={
                                        draftFlowEdits[selectedCaseNode.id] ?? selectedCaseNode.flowId ?? ''
                                      }
                                      onChange={(e) => {
                                        const nextFlowId = e.target.value;
                                        setDraftFlowEdits((p) => ({
                                          ...p,
                                          [selectedCaseNode.id]: nextFlowId,
                                        }));
                                        const flowEntry = validFlows.find((f) => f.id === nextFlowId);
                                        if (flowEntry?.executionMode === 'target_direct') {
                                          setDraftExecModeEdits((p) => ({
                                            ...p,
                                            [selectedCaseNode.id]: 'target_direct',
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
                                        draftExecModeEdits[selectedCaseNode.id] ??
                                        selectedCaseNode.executionMode ??
                                        'inherit'
                                      }
                                      onChange={(e) =>
                                        setDraftExecModeEdits((p) => ({
                                          ...p,
                                          [selectedCaseNode.id]: e.target.value as CaseNodeExecutionMode,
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
                                    draftGateEdits[selectedCaseNode.id] ??
                                    selectedCaseNode.includeGate ??
                                    activeCase.settings.gatePolicy === 'required'
                                  }
                                  onChange={(e) =>
                                    setDraftGateEdits((p) => ({
                                      ...p,
                                      [selectedCaseNode.id]: e.target.checked,
                                    }))
                                  }
                                />
                                <span>交付前需要人工 Gate 拍板</span>
                              </label>
                            </>
                          )}
                        {selectedCaseNode.kind !== 'join' && (
                          <label className="col" style={{ gap: 3 }}>
                            <span className="muted">挂接父节点</span>
                            <select
                              data-testid="drawer-draft-parent-select"
                              value={
                                draftParentEdits[selectedCaseNode.id] ??
                                getParentNodeIdOf(selectedCaseNode.id)
                              }
                              onChange={(e) =>
                                setDraftParentEdits((p) => ({
                                  ...p,
                                  [selectedCaseNode.id]: e.target.value,
                                }))
                              }
                            >
                              {activeCase.nodes
                                .filter((n) => n.id !== selectedCaseNode.id && n.status !== 'archived')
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
                              const nextAgent = draftAgentEdits[selectedCaseNode.id];
                              const nextFlow = draftFlowEdits[selectedCaseNode.id];
                              const nextExecMode = draftExecModeEdits[selectedCaseNode.id];
                              const nextGate = draftGateEdits[selectedCaseNode.id];
                              const curParent = getParentNodeIdOf(selectedCaseNode.id);
                              const nextParent = draftParentEdits[selectedCaseNode.id];
                              const nextLandTarget = draftLandTargetEdits[selectedCaseNode.id];
                              const nextLandStyle = draftLandStyleEdits[selectedCaseNode.id];
                              const nextLandRelease = draftLandReleaseEdits[selectedCaseNode.id];
                              void runCaseCommand({
                                type: 'case.branch_patch',
                                caseId: activeCase.id,
                                caseNodeId: selectedCaseNode.id,
                                title: draftEdits[selectedCaseNode.id] ?? selectedCaseNode.title,
                                ...(draftGoalEdits[selectedCaseNode.id] !== undefined
                                  ? { goal: draftGoalEdits[selectedCaseNode.id] }
                                  : {}),
                                ...(nextAgent ? { agentId: asAgentId(nextAgent) } : {}),
                                ...(nextFlow !== undefined ? { flowId: nextFlow } : {}),
                                ...(nextExecMode !== undefined ? { executionMode: nextExecMode } : {}),
                                ...(nextGate !== undefined ? { includeGate: nextGate } : {}),
                                ...(nextParent && nextParent !== curParent
                                  ? { parentNodeId: asCaseNodeId(nextParent) }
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
                              const nextTitle = draftEdits[selectedCaseNode.id];
                              const nextGoal = draftGoalEdits[selectedCaseNode.id];
                              const nextAgent = draftAgentEdits[selectedCaseNode.id];
                              const nextFlow = draftFlowEdits[selectedCaseNode.id];
                              const nextExecMode = draftExecModeEdits[selectedCaseNode.id];
                              const nextGate = draftGateEdits[selectedCaseNode.id];
                              const curParent = getParentNodeIdOf(selectedCaseNode.id);
                              const nextParent = draftParentEdits[selectedCaseNode.id];
                              const nextLandTarget = draftLandTargetEdits[selectedCaseNode.id];
                              const nextLandStyle = draftLandStyleEdits[selectedCaseNode.id];
                              const nextLandRelease = draftLandReleaseEdits[selectedCaseNode.id];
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
                                await runCaseCommand({
                                  type: 'case.branch_patch',
                                  caseId: activeCase.id,
                                  caseNodeId: selectedCaseNode.id,
                                  title: nextTitle ?? selectedCaseNode.title,
                                  ...(nextGoal !== undefined ? { goal: nextGoal } : {}),
                                  ...(nextAgent ? { agentId: asAgentId(nextAgent) } : {}),
                                  ...(nextFlow !== undefined ? { flowId: nextFlow } : {}),
                                  ...(nextExecMode !== undefined ? { executionMode: nextExecMode } : {}),
                                  ...(nextGate !== undefined ? { includeGate: nextGate } : {}),
                                  ...(nextParent && nextParent !== curParent
                                    ? { parentNodeId: asCaseNodeId(nextParent) }
                                    : {}),
                                  ...(nextLandTarget !== undefined ? { targetBranch: nextLandTarget } : {}),
                                  ...(nextLandStyle !== undefined ? { landingStyle: nextLandStyle } : {}),
                                  ...(nextLandRelease !== undefined ? { releaseAfter: nextLandRelease } : {}),
                                });
                              }
                              const ok = await runCaseCommand({
                                type: 'case.branch_confirm',
                                caseId: activeCase.id,
                                caseNodeIds: [selectedCaseNode.id],
                              });
                              if (ok) setCaseModal(null);
                            }}
                          >
                            确认草稿
                          </button>
                          <button
                            type="button"
                            className="danger"
                            data-testid="drawer-draft-remove-btn"
                            onClick={() =>
                              void runCaseCommand({
                                type: 'case.branch_remove',
                                caseId: activeCase.id,
                                caseNodeId: asCaseNodeId(selectedCaseNode.id),
                                by: 'human',
                              }).then((ok) => {
                                if (ok) setCaseModal(null);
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

              {caseModal === 'join' && selectedCaseNode?.kind === 'join' && (
                <div className="card-subtle col drawer-panel" data-testid="drawer-join-panel">
                  <strong>汇合节点 Join: {selectedCaseNode.title}</strong>
                  <span className="muted" style={{ fontSize: 12 }}>
                    纯捆扎同步屏障：等待所有上游节点完成并合入规划分支后，自动聚合交付摘要并放行下游节点（不会启动额外
                    CLI）。
                  </span>
                  {selectedCaseNode.deliverySummary && (
                    <pre className="mono" style={{ fontSize: 11.5, whiteSpace: 'pre-wrap', margin: 0 }}>
                      {selectedCaseNode.deliverySummary}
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
                    {activeCase.nodes
                      .filter(
                        (n) => n.id !== selectedCaseNode.id && n.kind !== 'root' && n.status !== 'archived',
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
                        void runCaseCommand({
                          type: 'case.join_patch',
                          caseId: activeCase.id,
                          caseNodeId: selectedCaseNode.id,
                          title: joinTitleEdit,
                          dependsOn: joinDepsEdit,
                        })
                      }
                    >
                      保存依赖
                    </button>
                    {selectedCaseNode.draft && (
                      <button
                        type="button"
                        className="btn-amber-solid"
                        onClick={() =>
                          void runCaseCommand({
                            type: 'case.branch_confirm',
                            caseId: activeCase.id,
                            caseNodeIds: [selectedCaseNode.id],
                          }).then((ok) => {
                            if (ok) setCaseModal(null);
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
                        void runCaseCommand({
                          type: 'case.join_remove',
                          caseId: activeCase.id,
                          caseNodeId: selectedCaseNode.id,
                          by: 'human',
                        }).then((ok) => {
                          if (ok) setCaseModal(null);
                        })
                      }
                    >
                      拆除汇合点
                    </button>
                  </div>
                </div>
              )}

              {caseModal === 'land' && selectedCaseNode?.kind === 'land' && (
                <div className="card-subtle col drawer-panel" data-testid="drawer-land-panel">
                  <strong>合入目标分支（Land Gate）：{selectedCaseNode.title}</strong>
                  <span className="muted" style={{ fontSize: 12 }}>
                    将规划分支（{caseLease?.branchName ?? '当前分支'}
                    ）经人工核验后正式合入目标分支，完成后自动放行下游发版等直跑节点。
                  </span>
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <label className="col" style={{ gap: 3, flex: 1, minWidth: 150 }}>
                      <span className="muted">目标分支</span>
                      <input
                        data-testid="drawer-land-target-input"
                        disabled={
                          selectedCaseNode.status === 'completed' || selectedCaseNode.status === 'running'
                        }
                        value={
                          draftLandTargetEdits[selectedCaseNode.id] ??
                          selectedCaseNode.targetBranch ??
                          caseLease?.targetBranch ??
                          'main'
                        }
                        onChange={(e) =>
                          setDraftLandTargetEdits((p) => ({
                            ...p,
                            [selectedCaseNode.id]: e.target.value,
                          }))
                        }
                      />
                    </label>
                    <label className="col" style={{ gap: 3, flex: 1, minWidth: 160 }}>
                      <span className="muted">合入方式</span>
                      <select
                        data-testid="drawer-land-style-select"
                        disabled={
                          selectedCaseNode.status === 'completed' || selectedCaseNode.status === 'running'
                        }
                        value={
                          draftLandStyleEdits[selectedCaseNode.id] ?? selectedCaseNode.landingStyle ?? 'merge'
                        }
                        onChange={(e) =>
                          setDraftLandStyleEdits((p) => ({
                            ...p,
                            [selectedCaseNode.id]: e.target.value as 'merge' | 'squash' | 'ff_only',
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
                        selectedCaseNode.status === 'completed' || selectedCaseNode.status === 'running'
                      }
                      checked={
                        draftLandReleaseEdits[selectedCaseNode.id] ?? selectedCaseNode.releaseAfter ?? true
                      }
                      onChange={(e) =>
                        setDraftLandReleaseEdits((p) => ({
                          ...p,
                          [selectedCaseNode.id]: e.target.checked,
                        }))
                      }
                    />
                    <span>合入后自动清理规划分支 worktree</span>
                  </label>

                  {(() => {
                    const pf = selectedCaseNode.preflight;
                    const targetBr =
                      draftLandTargetEdits[selectedCaseNode.id] ??
                      selectedCaseNode.targetBranch ??
                      pf?.targetBranch ??
                      caseLease?.targetBranch ??
                      'main';
                    const styleVal =
                      draftLandStyleEdits[selectedCaseNode.id] ?? selectedCaseNode.landingStyle ?? 'merge';
                    const releaseVal =
                      draftLandReleaseEdits[selectedCaseNode.id] ?? selectedCaseNode.releaseAfter ?? true;
                    return (
                      <>
                        <div
                          className={`land-preflight-card ${pf ? (pf.ready ? 'is-ready' : 'is-blocked') : ''}`}
                          data-testid="drawer-land-preflight-card"
                        >
                          {selectedCaseNode.status === 'completed' ? (
                            <div className="col" style={{ gap: 4 }}>
                              <strong>已完成合入：{selectedCaseNode.targetBranch ?? targetBr}</strong>
                              <span className="muted" style={{ fontSize: 12 }}>
                                {selectedCaseNode.deliverySummary ?? '已合入目标分支，下游节点已放行。'}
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
                          {selectedCaseNode.status !== 'completed' && (
                            <>
                              <button
                                type="button"
                                data-testid="drawer-land-preflight-btn"
                                onClick={() =>
                                  void runCaseCommand({
                                    type: 'case.land_preflight',
                                    caseId: activeCase.id,
                                    caseNodeId: selectedCaseNode.id,
                                  })
                                }
                              >
                                重新体检
                              </button>
                              {caseLease && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    selectLease(caseLease.id);
                                    setCaseModal('leases');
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
                                  selectedCaseNode.status === 'running' ||
                                  selectedCaseNode.status === 'pending' ||
                                  Boolean(pf && !pf.ready)
                                }
                                onClick={() =>
                                  void runCaseCommand({
                                    type: 'case.land_approve',
                                    caseId: activeCase.id,
                                    caseNodeId: selectedCaseNode.id,
                                    targetBranch: targetBr,
                                    style: styleVal,
                                    releaseAfter: releaseVal,
                                  })
                                }
                              >
                                {selectedCaseNode.status === 'running' ? '正在合入…' : `确认合入 ${targetBr}`}
                              </button>
                              <button
                                type="button"
                                data-testid="drawer-land-manual-btn"
                                disabled={selectedCaseNode.status === 'running'}
                                onClick={() =>
                                  void runCaseCommand({
                                    type: 'case.land_confirm_manual',
                                    caseId: activeCase.id,
                                    caseNodeId: selectedCaseNode.id,
                                  }).then((ok) => {
                                    if (ok) setCaseModal(null);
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
                              void runCaseCommand({
                                type: 'case.branch_remove',
                                caseId: activeCase.id,
                                caseNodeId: selectedCaseNode.id,
                                by: 'human',
                              }).then((ok) => {
                                if (ok) setCaseModal(null);
                              })
                            }
                          >
                            {selectedCaseNode.draft ? '删除虚线' : '移除/归档'}
                          </button>
                        </div>
                      </>
                    );
                  })()}
                </div>
              )}

              {caseModal === 'fork' &&
                selectedCaseNode &&
                selectedCaseNode.kind !== 'root' &&
                selectedCaseNode.kind !== 'join' && (
                  <div className="card-subtle col drawer-panel" data-testid="drawer-fork-panel">
                    <strong>从上游分叉新决策分支 (B2)</strong>
                    <div className="muted" style={{ fontSize: 12 }}>
                      当前已定框节点「{selectedCaseNode.title}」将保留历史留痕，不硬删桥接下游；新分支 B2
                      将从上游节点{' '}
                      <span className="mono">
                        {activeCase.nodes.find((n) => n.id === getParentNodeIdOf(selectedCaseNode.id))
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
                          void runCaseCommand(
                            {
                              type: 'case.branch_fork_alternative',
                              caseId: activeCase.id,
                              targetNodeId: selectedCaseNode.id,
                              title: forkTitle,
                              ...(forkGoal.trim() ? { goal: forkGoal.trim() } : {}),
                              cancelOriginal: forkCancelOriginal,
                              draft: true,
                              by: 'human',
                            },
                            { anchorAfter: true },
                          ).then((ok) => {
                            if (ok) setCaseModal(null);
                          })
                        }
                      >
                        创建 B2 并和助理规划
                      </button>
                      <button
                        type="button"
                        data-testid="drawer-fork-only-btn"
                        onClick={() =>
                          void runCaseCommand(
                            {
                              type: 'case.branch_fork_alternative',
                              caseId: activeCase.id,
                              targetNodeId: selectedCaseNode.id,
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
                          void runCaseCommand({
                            type: 'case.branch_remove',
                            caseId: activeCase.id,
                            caseNodeId: selectedCaseNode.id,
                            archiveOnly: true,
                            by: 'human',
                          }).then((ok) => {
                            if (ok) setCaseModal(null);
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
        open={caseModal === 'leases'}
        title={`分支对比与合并 · ${activeCase.brief.title}`}
        items={branchModalItems}
        initialLeaseId={selectedLease?.id ?? caseLease?.id ?? caseMountedLeases[0]?.id ?? null}
        onClose={() => setCaseModal(null)}
      />

      <CreateCaseModal
        open={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        onCreated={(cid) => {
          openCase(cid);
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
