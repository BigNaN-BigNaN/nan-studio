import type {
  AnyCommand,
  AssistMode,
  Attachment,
  CanvasIsolation,
  CaseNodeId,
  DecisionChainItem,
  FlowDocument,
  IsolationLatch,
  WorkId,
} from '@nan-studio/protocol';
import {
  asAgentId,
  asCaseNodeId,
  asWorkId,
  getWorkspaceDisplayName,
  makeStreamId,
} from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AssistantChatPanel } from '../components/canvas/AssistantChatPanel.js';
import { CaseTopologyCanvas } from '../components/canvas/CaseTopologyCanvas.js';
import { CreateCaseModal } from '../components/canvas/CreateCaseModal.js';
import { DiffPanelSection } from '../components/canvas/DiffPanelSection.js';
import { WorkSettingsAndPromptPanel } from '../components/canvas/WorkSettingsAndPromptPanel.js';
import { keyAttachments } from '../components/common/attachmentKeys.js';
import { PromptComposer } from '../components/common/PromptComposer.js';
import { LiteFlowRunModal } from '../components/flows/LiteFlowRunModal.js';
import { WorkNodeInspector } from '../components/flows/WorkNodeInspector.js';
import { IconChevronRight } from '../components/Icons.js';
import { InlineTagList, InlineTitleEditor, PinToggleButton } from '../components/tasks/WorkMetaControls.js';
import {
  createCaseFromTemplateInWeb,
  seedSelfHostInWeb,
  WEB_DOGFOOD_TEMPLATES,
  type WebDogfoodTemplateId,
} from '../studio/dogfoodTemplates.js';
import { useStudio } from '../studio/StudioContext.js';
import { buildUnifiedTaskItems, collectUnifiedTags } from '../studio/taskSidebarModel.js';

type DrawerMode = 'diff' | 'wait' | 'permission' | 'draft' | 'assistant' | 'settings' | 'join' | 'fork';

interface CanvasOpError {
  readonly message: string;
  readonly code?: string;
  readonly nodeId?: CaseNodeId;
}

interface ManualPos {
  readonly x: number;
  readonly y: number;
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
    selectCase,
    selectWork,
    selectLease,
    openWork,
    dispatch,
    dispatchResult,
    refresh,
  } = useStudio();

  const [selectedCaseNodeId, setSelectedCaseNodeId] = useState<string | null>(null);
  const [selectedWorkNodeId] = useState<string | null>(null);
  const [runFlowModal, setRunFlowModal] = useState<{
    readonly open: boolean;
    readonly flowId: string | null;
    readonly doc: FlowDocument | null;
  }>({ open: false, flowId: null, doc: null });
  const [drawerMode, setDrawerMode] = useState<DrawerMode>('assistant');
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [drawerExpanded, setDrawerExpanded] = useState(false);
  const [selectedPermissionId] = useState<string | null>(null);
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});
  const [draftGoalEdits, setDraftGoalEdits] = useState<Record<string, string>>({});
  const [draftAgentEdits, setDraftAgentEdits] = useState<Record<string, string>>({});
  const [draftFlowEdits, setDraftFlowEdits] = useState<Record<string, string>>({});
  const [draftGateEdits, setDraftGateEdits] = useState<Record<string, boolean>>({});
  const [draftParentEdits, setDraftParentEdits] = useState<Record<string, string>>({});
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

  const pendingAutoSelectRef = useRef<{
    readonly prevIds: Set<string>;
    readonly nextDrawer?: DrawerMode;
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
    setDrawerMode('assistant');
  }, [activeCaseId]);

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

  const allTags = useMemo(
    () => collectUnifiedTags(buildUnifiedTaskItems({ cases, works, runs, inbox, leases })),
    [cases, works, runs, inbox, leases],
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

  const loadDecisionChain = useCallback(async () => {
    if (!activeWorkId) {
      setDecisionChain([]);
      return;
    }
    const r = await client.getDecisionChain(activeWorkId);
    if (r.ok) setDecisionChain(r.value);
  }, [client, activeWorkId]);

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
    if (pending.anchorAfter) {
      setAssistantAnchorNodeId(created.id);
    }
    if (pending.nextDrawer) {
      setDrawerMode(pending.nextDrawer);
      setDrawerOpen(true);
    }
  }, [activeCase]);

  const runCaseCommand = useCallback(
    async (
      cmd: AnyCommand,
      autoSelect?: { readonly nextDrawer?: DrawerMode; readonly anchorAfter?: boolean },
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

  // Single expanded Work card at a time on Canvas
  const expandedWorkNodeId = useMemo(() => {
    if (!activeCase) return null;
    return activeCase.nodes.find((n) => n.kind === 'work' && !n.folded)?.id ?? null;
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
      void dispatch({
        type: 'case.branch_patch',
        caseId: activeCase.id,
        caseNodeId: target.id,
        folded: currentlyExpanded,
      });
    },
    [activeCase, dispatch, selectWork],
  );

  const askItems = useMemo(() => inbox.filter((i) => i.kind === 'permission'), [inbox]);
  const selectedPermissionItem = useMemo(() => {
    if (askItems.length === 0) return null;
    return askItems.find((i) => i.id === selectedPermissionId) ?? askItems[0] ?? null;
  }, [askItems, selectedPermissionId]);

  const selectedCaseNode = useMemo(() => {
    if (!activeCase || !selectedCaseNodeId) return null;
    return activeCase.nodes.find((n) => n.id === selectedCaseNodeId) ?? null;
  }, [activeCase, selectedCaseNodeId]);

  const assistantAnchorNode = useMemo(() => {
    if (!activeCase || !assistantAnchorNodeId) return null;
    return activeCase.nodes.find((n) => n.id === assistantAnchorNodeId) ?? null;
  }, [activeCase, assistantAnchorNodeId]);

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
        (e) => e.to === nodeId && (e.kind === 'branch' || e.kind === 'wait'),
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
      selectCase(seeded.caseId);
      selectWork(seeded.workId);
    } finally {
      setBusySeed(false);
    }
  };

  const handleTemplateSelect = async (tplId: string) => {
    if (!tplId) return;
    const cid = await createCaseFromTemplateInWeb(client, config, tplId as WebDogfoodTemplateId);
    await refresh();
    selectCase(cid);
  };

  const handleConfirmAllDrafts = async () => {
    if (!activeCase || draftNodes.length === 0) return;
    await dispatch({
      type: 'case.branch_confirm',
      caseId: activeCase.id,
      caseNodeIds: draftNodes.map((n) => n.id),
    });
  };

  const mountedWorkIds = useMemo(() => {
    const ids = new Set<string>();
    for (const l of leases) {
      if (l.status === 'mounted' && l.owner.kind === 'work') {
        ids.add(l.owner.workId);
      }
    }
    return ids;
  }, [leases]);

  const caseMountedLeases = useMemo(() => {
    if (!activeCase) return [];
    const caseWorkIdSet = new Set<string>(activeCase.workIds);
    for (const n of activeCase.nodes) {
      if (n.kind === 'work' && n.workId) caseWorkIdSet.add(n.workId);
    }
    return leases.filter(
      (l) => l.status === 'mounted' && l.owner.kind === 'work' && caseWorkIdSet.has(l.owner.workId),
    );
  }, [activeCase, leases]);

  const allChildWorksCompleted = useMemo(() => {
    if (!activeCase) return false;
    const workNodes = activeCase.nodes.filter(
      (n) => n.kind === 'work' && !n.draft && n.status !== 'archived' && n.status !== 'superseded',
    );
    return workNodes.length > 0 && workNodes.every((n) => n.status === 'completed');
  }, [activeCase]);

  const handleOpenWorkDiff = useCallback(
    (nodeId: CaseNodeId, workId: WorkId) => {
      setSelectedCaseNodeId(nodeId);
      selectWork(workId);
      const linkedLease = leases.find(
        (l) => l.owner.kind === 'work' && l.owner.workId === workId && l.status === 'mounted',
      );
      if (linkedLease) selectLease(linkedLease.id);
      setDrawerMode('diff');
      setDrawerOpen(true);
    },
    [leases, selectLease, selectWork],
  );

  const handleSelectCanvasNode = useCallback(
    (nodeId: string | null) => {
      setSelectedCaseNodeId(nodeId);
      if (!nodeId || !activeCase) return;
      const node = activeCase.nodes.find((n) => n.id === nodeId);
      if (!node) return;
      setDrawerOpen(true);
      if (node.kind === 'work' && node.workId) {
        selectWork(asWorkId(node.workId));
        const linkedLease = leases.find(
          (l) => l.owner.kind === 'work' && l.owner.workId === node.workId && l.status === 'mounted',
        );
        if (linkedLease) selectLease(linkedLease.id);
      }
      if (node.draft || node.pendingProposal) {
        setDrawerMode('draft');
      } else if (node.kind === 'wait') {
        setDrawerMode('wait');
      } else if (node.kind === 'join') {
        setDrawerMode('join');
      } else {
        setDrawerMode('diff');
      }
    },
    [activeCase, leases, selectLease, selectWork],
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
    async (parentNodeId: CaseNodeId, kind: 'work' | 'wait' | 'join') => {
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
          { nextDrawer: 'draft' },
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
          { nextDrawer: 'draft' },
        );
      } else {
        await runCaseCommand(
          {
            type: 'case.join_add',
            caseId: activeCase.id,
            title: `汇合节点 ${activeCase.nodes.length}`,
            dependsOn: [parentNodeId],
            draft: true,
          },
          { nextDrawer: 'join' },
        );
      }
    },
    [activeCase, runCaseCommand],
  );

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

  const drawerHeading =
    drawerMode === 'wait'
      ? '投喂 Wait'
      : drawerMode === 'permission'
        ? '答复 Ask'
        : drawerMode === 'draft'
          ? '确认与编辑 · Draft'
          : drawerMode === 'join'
            ? '汇合节点 · Join'
            : drawerMode === 'fork'
              ? '换路分叉 · B2'
              : drawerMode === 'assistant'
                ? '规划助理 · Orchestrator'
                : drawerMode === 'settings'
                  ? '执行设置与提示词'
                  : '门禁评审 · Gate';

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
            selectCase(cid);
            setDrawerMode('assistant');
          }}
        />
      </div>
    );
  }

  return (
    <div className="canvas-shell-unified" data-testid="runtime-canvas-shell">
      {/* Header strip: Title / Pin / Tags / Workspace Alias / Delete */}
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
        <div className="row" style={{ gap: 6 }}>
          <button
            type="button"
            data-testid="canvas-toggle-drawer-btn"
            onClick={() => setDrawerOpen((v) => !v)}
          >
            {drawerOpen ? '收起抽屉' : '展开抽屉'}
          </button>
        </div>
      </header>

      {/* Main Split: Canvas Left + Contextual Drawer Right */}
      <div className="canvas-body-split">
        <section className="canvas-pane-center">
          <div className="canvas-toolbar">
            <div className="toolbar-group">
              <button
                type="button"
                className="pill accent"
                data-testid="active-work-type-badge"
                title="点击查看与修改工作类型、执行设置及助理提示词轨迹"
                onClick={() => {
                  setDrawerMode('settings');
                  setDrawerOpen(true);
                }}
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
                    { nextDrawer: 'draft' },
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
                    { nextDrawer: 'wait' },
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
                        title: '集成合流节点',
                        dependsOn: activeCaseWorkIds.slice(-2),
                        draft: true,
                      },
                      { nextDrawer: 'join' },
                    )
                  }
                >
                  + 合流 Join
                </button>
              )}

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
              expandedWorkNodeId={expandedWorkNodeId}
              expandedWorkState={activeWork}
              selectedNodeId={selectedCaseNodeId}
              multiSelectedIds={multiSelectedIds}
              manualDrag={effectiveManualDrag}
              showArchived={showArchived}
              manualPositions={manualPositions}
              mountedWorkIds={mountedWorkIds}
              allChildWorksCompleted={allChildWorksCompleted}
              onSelectNode={handleSelectCanvasNode}
              onToggleMultiSelect={(nodeId, checked) =>
                setMultiSelectedIds((prev) =>
                  checked ? [...prev, nodeId] : prev.filter((id) => id !== nodeId),
                )
              }
              onToggleExpandWork={handleToggleExpandWork}
              onOpenChildWorkStage={(workId) => openWork(workId, { fromCaseId: activeCase.id })}
              onOpenWorkDiff={handleOpenWorkDiff}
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
          </div>

          <div className="canvas-draft-bar" data-testid="canvas-draft-bar">
            <div className="row muted mono" style={{ fontSize: 12 }}>
              <span>
                {draftNodes.length > 0
                  ? '草稿待确认'
                  : allChildWorksCompleted && caseMountedLeases.length > 0
                    ? `子工作已完成 · ${caseMountedLeases.length} 路变更待核对合回或释放`
                    : allChildWorksCompleted
                      ? '所有子工作已完成 · 可归档结束'
                      : '运行中拓扑'}{' '}
                · {activeCase.nodes.length} 个节点
                {draftNodes.length > 0 ? ` · ${draftNodes.length} 个草稿` : ''}
                {waitingNodesCount > 0 ? ` · ${waitingNodesCount} 个等待` : ''}
              </span>
            </div>
            <div className="row" style={{ gap: 8 }}>
              {multiSelectedIds.length >= 2 && (
                <button
                  type="button"
                  className="btn-amber-outline"
                  data-testid="join-from-selection-btn"
                  onClick={() => {
                    const deps = [...multiSelectedIds];
                    setMultiSelectedIds([]);
                    void runCaseCommand(
                      {
                        type: 'case.join_add',
                        caseId: activeCase.id,
                        title: `汇合节点 ${activeCase.nodes.length}`,
                        dependsOn: deps,
                        draft: true,
                      },
                      { nextDrawer: 'join' },
                    );
                  }}
                >
                  已选 {multiSelectedIds.length} 个 · + 汇合为 Join
                </button>
              )}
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
                    setDrawerMode('diff');
                    setDrawerOpen(true);
                  }}
                >
                  查看变更与合回 ({caseMountedLeases.length})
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
          </div>
        </section>

        {drawerOpen && (
          <aside
            className={`canvas-pane canvas-pane-right ${drawerExpanded ? 'expanded' : ''}`}
            data-testid="canvas-drawer"
            data-drawer-mode={drawerMode}
          >
            <div className="pane-head">
              <div className="col" style={{ gap: 2 }}>
                <span>{drawerHeading}</span>
                <span className="muted mono" style={{ fontSize: 11, fontWeight: 400 }}>
                  {activeWork ? `${activeWork.id} · ${activeWork.title}` : activeCase.brief.title}
                </span>
              </div>
              <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  data-testid="drawer-tab-assistant"
                  className={drawerMode === 'assistant' ? 'btn-amber-outline' : ''}
                  onClick={() => setDrawerMode('assistant')}
                >
                  助理
                </button>
                <button
                  type="button"
                  data-testid="drawer-tab-settings"
                  className={drawerMode === 'settings' ? 'btn-amber-outline' : ''}
                  onClick={() => setDrawerMode('settings')}
                >
                  设置
                </button>
                <button
                  type="button"
                  data-testid="drawer-tab-diff"
                  className={drawerMode === 'diff' ? 'btn-amber-outline' : ''}
                  onClick={() => setDrawerMode('diff')}
                >
                  变更/门禁{caseMountedLeases.length > 0 ? ` (${caseMountedLeases.length})` : ''}
                </button>
                <button
                  type="button"
                  data-testid="canvas-drawer-expand-btn"
                  title={drawerExpanded ? '恢复默认宽度' : '加宽抽屉'}
                  onClick={() => setDrawerExpanded((v) => !v)}
                >
                  {drawerExpanded ? '⇥' : '⇤'}
                </button>
              </div>
            </div>

            <div className="pane-body col" style={{ gap: 10 }}>
              {drawerMode === 'assistant' && (
                <AssistantChatPanel
                  activeCase={activeCase}
                  onOpenSettings={() => setDrawerMode('settings')}
                  anchorNode={assistantAnchorNode}
                  onClearAnchor={() => setAssistantAnchorNodeId(null)}
                />
              )}

              {drawerMode === 'settings' && (
                <WorkSettingsAndPromptPanel
                  activeCase={activeCase}
                  onSwitchLatchError={(attempt) => setSwitchLatchAttempt(attempt)}
                />
              )}

              {drawerMode === 'wait' && selectedCaseNode?.kind === 'wait' && (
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
                        const note = waitNotes[nodeId]?.trim() || '已在抽屉确认投喂';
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
                        })
                      }
                    >
                      {selectedCaseNode.draft ? '删除虚线等待' : '移除/归档等待'}
                    </button>
                  </div>
                </div>
              )}

              {drawerMode === 'permission' && selectedPermissionItem && (
                <div className="card-subtle col drawer-panel" data-testid="drawer-permission-panel">
                  <strong>答复 Ask: {selectedPermissionItem.tool}</strong>
                  <div className="muted">
                    Category: {selectedPermissionItem.category} · {selectedPermissionItem.summary}
                  </div>
                  <div className="row">
                    <button
                      type="button"
                      className="btn-amber-solid"
                      data-testid="drawer-permission-allow-btn"
                      onClick={() =>
                        void dispatch({
                          type: 'permission.decide',
                          runId: selectedPermissionItem.runId,
                          requestId: selectedPermissionItem.requestId,
                          decision: 'allow',
                        })
                      }
                    >
                      允许
                    </button>
                    <button
                      type="button"
                      className="danger"
                      data-testid="drawer-permission-deny-btn"
                      onClick={() =>
                        void dispatch({
                          type: 'permission.decide',
                          runId: selectedPermissionItem.runId,
                          requestId: selectedPermissionItem.requestId,
                          decision: 'deny',
                        })
                      }
                    >
                      拒绝
                    </button>
                  </div>
                </div>
              )}

              {drawerMode === 'draft' &&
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
                        {selectedCaseNode.kind !== 'wait' && selectedCaseNode.kind !== 'join' && (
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
                              <label className="col" style={{ gap: 3 }}>
                                <span className="muted">绑定轻度流模板（可选，留空按单步执行）</span>
                                <select
                                  data-testid="drawer-draft-flow-select"
                                  value={draftFlowEdits[selectedCaseNode.id] ?? selectedCaseNode.flowId ?? ''}
                                  onChange={(e) =>
                                    setDraftFlowEdits((p) => ({
                                      ...p,
                                      [selectedCaseNode.id]: e.target.value,
                                    }))
                                  }
                                >
                                  <option value="">（默认单步任务 + 可选 Gate）</option>
                                  {validFlows.map((f) => (
                                    <option key={f.id} value={f.id}>
                                      {f.name ?? f.id} ({f.id})
                                    </option>
                                  ))}
                                </select>
                              </label>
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
                              const nextGate = draftGateEdits[selectedCaseNode.id];
                              const curParent = getParentNodeIdOf(selectedCaseNode.id);
                              const nextParent = draftParentEdits[selectedCaseNode.id];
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
                                ...(nextGate !== undefined ? { includeGate: nextGate } : {}),
                                ...(nextParent && nextParent !== curParent
                                  ? { parentNodeId: asCaseNodeId(nextParent) }
                                  : {}),
                              });
                            }}
                          >
                            保存草稿
                          </button>
                          <button
                            type="button"
                            className="btn-amber-solid"
                            data-testid="drawer-draft-confirm-btn"
                            onClick={() =>
                              void runCaseCommand({
                                type: 'case.branch_confirm',
                                caseId: activeCase.id,
                                caseNodeIds: [selectedCaseNode.id],
                              }).then((ok) => {
                                if (ok) setDrawerMode('diff');
                              })
                            }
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

              {drawerMode === 'join' && selectedCaseNode?.kind === 'join' && (
                <div className="card-subtle col drawer-panel" data-testid="drawer-join-panel">
                  <strong>汇合节点 Join: {selectedCaseNode.title}</strong>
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
                        })
                      }
                    >
                      拆除汇合点
                    </button>
                  </div>
                </div>
              )}

              {drawerMode === 'fork' &&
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
                            { nextDrawer: 'assistant', anchorAfter: true },
                          )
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
                            { nextDrawer: 'draft' },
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
                          })
                        }
                      >
                        仅中止并归档原节点
                      </button>
                    </div>
                  </div>
                )}

              {drawerMode === 'diff' && (
                <div className="col drawer-panel" style={{ gap: 10 }}>
                  {activeWork && (
                    <WorkNodeInspector
                      work={activeWork}
                      selectedNodeId={selectedWorkNodeId}
                      onDecisionMade={() => void loadDecisionChain()}
                    />
                  )}
                  {selectedCaseNode && selectedCaseNode.kind !== 'root' && !selectedCaseNode.draft && (
                    <div
                      className="row card-subtle"
                      style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}
                    >
                      <span style={{ fontSize: 12 }}>
                        节点：<strong>{selectedCaseNode.title}</strong>
                      </span>
                      <div className="row" style={{ gap: 5 }}>
                        <button
                          type="button"
                          onClick={() => {
                            setAssistantAnchorNodeId(selectedCaseNode.id);
                            setDrawerMode('assistant');
                          }}
                        >
                          锚定此节点对话
                        </button>
                        {selectedCaseNode.kind !== 'join' && (
                          <button type="button" onClick={() => setDrawerMode('fork')}>
                            换路 B2 / 归档
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                  {caseMountedLeases.length > 0 && (
                    <div
                      className="card-subtle col"
                      style={{ gap: 6 }}
                      data-testid="case-mounted-leases-list"
                    >
                      <div className="row" style={{ justifyContent: 'space-between' }}>
                        <strong>未释放的 Worktree 租约 ({caseMountedLeases.length})</strong>
                        <span className="muted" style={{ fontSize: 11 }}>
                          删除规划图前需全部合回或释放
                        </span>
                      </div>
                      <div className="col" style={{ gap: 4 }}>
                        {caseMountedLeases.map((l) => {
                          const ownerWorkId = l.owner.kind === 'work' ? l.owner.workId : null;
                          const ownerNode = ownerWorkId
                            ? activeCase.nodes.find((n) => n.kind === 'work' && n.workId === ownerWorkId)
                            : undefined;
                          const isCurrent = selectedLease?.id === l.id;
                          return (
                            <button
                              key={l.id}
                              type="button"
                              className={isCurrent ? 'btn-amber-outline' : ''}
                              data-testid={`case-lease-pick-${l.id}`}
                              style={{ justifyContent: 'space-between', textAlign: 'left', fontSize: 12 }}
                              onClick={() => {
                                if (ownerNode) setSelectedCaseNodeId(ownerNode.id);
                                if (ownerWorkId) selectWork(ownerWorkId);
                                selectLease(l.id);
                              }}
                            >
                              <span
                                style={{
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {ownerNode?.title ?? ownerWorkId ?? l.id}
                              </span>
                              <span className="mono muted" style={{ fontSize: 11, flexShrink: 0 }}>
                                {l.id}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  <DiffPanelSection
                    work={activeWork}
                    lease={selectedLease}
                    defaultMountWorkspace={defaultMountWorkspace}
                    decisionChain={decisionChain}
                    onDecisionMade={() => void loadDecisionChain()}
                    onLeaseMounted={(lid) => selectLease(lid)}
                  />
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      <CreateCaseModal
        open={createModalOpen}
        onClose={() => setCreateModalOpen(false)}
        onCreated={(cid) => {
          selectCase(cid);
          setDrawerMode('assistant');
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
