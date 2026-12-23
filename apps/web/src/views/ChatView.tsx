import type {
  Attachment,
  EngineId,
  RunId,
  RunState,
  StreamFrame,
  Transcript,
  WorkspaceId,
} from '@nan-studio/protocol';
import {
  aggregateTurnsTokenUsage,
  asAgentId,
  asPlanId,
  asRunId,
  getWorkspaceDisplayName,
  isStandaloneChatRun,
  makeStreamId,
  STUDIO_GUIDE_AGENT_ID,
} from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PromptComposer } from '../components/common/PromptComposer.js';
import { UsageMetricPill } from '../components/common/UsageMetricPill.js';
import { ConversationTranscript } from '../components/conversation/ConversationTranscript.js';
import { IconCheck } from '../components/Icons.js';
import { ModelSelect } from '../components/ModelSelect.js';
import { InlineTagList, InlineTitleEditor, PinToggleButton } from '../components/tasks/WorkMetaControls.js';
import {
  useInteraction,
  useRegisterActionHandlers,
  useRegisterContextMenuProvider,
  useRegisterQuoteHandler,
} from '../interaction/InteractionContext.js';
import { useStudio } from '../studio/StudioContext.js';
import {
  buildUnifiedTaskItems,
  collectUnifiedTags,
  shouldApplyRunDetailResponse,
} from '../studio/taskSidebarModel.js';

const RUN_STATUS_LABELS: Record<string, string> = {
  idle: '就绪（可续聊）',
  running: '执行中',
  awaiting_permission: '等待授权确认',
  closed: '已关闭',
};

export function ChatView() {
  const {
    client,
    config,
    engines,
    runs,
    plans,
    works,
    leases,
    inbox,
    activeWorkspaceId,
    activeRunId,
    selectRun,
    openPlan,
    dispatchResult,
    refreshEngineModels,
    setView,
  } = useStudio();

  const { copyToClipboard } = useInteraction();
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const permissionAllowRef = useRef<HTMLButtonElement | null>(null);

  const workspaces = config?.workspaces ?? [];
  const agents = useMemo(() => (config?.agents ?? []).filter((a) => a.status === 'valid'), [config]);

  const [newAgentId, setNewAgentId] = useState<string>(STUDIO_GUIDE_AGENT_ID);
  const [newEngine, setNewEngine] = useState<EngineId | ''>('');
  const [newModel, setNewModel] = useState<string>('');
  const [refreshingModels, setRefreshingModels] = useState(false);

  const [runDetail, setRunDetail] = useState<RunState | null>(null);
  const [transcripts, setTranscripts] = useState<Record<string, Transcript>>({});
  const [inputTexts, setInputTexts] = useState<Record<string, string>>({});
  const [liveFrames, setLiveFrames] = useState<Record<string, readonly StreamFrame[]>>({});
  const [composerText, setComposerText] = useState('');
  const [composerImages, setComposerImages] = useState<readonly Attachment[]>([]);
  const [busyAction, setBusyAction] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const chatRuns = useMemo(
    () => [...runs].filter(isStandaloneChatRun).sort((a, b) => b.updatedAtMs - a.updatedAtMs),
    [runs],
  );

  const allTags = useMemo(
    () => collectUnifiedTags(buildUnifiedTaskItems({ plans, works, runs, inbox, leases })),
    [plans, works, runs, inbox, leases],
  );

  const effectiveRunId = useMemo(() => {
    if (activeRunId && chatRuns.some((r) => r.id === activeRunId)) {
      return activeRunId;
    }
    return chatRuns[0]?.id ?? null;
  }, [activeRunId, chatRuns]);
  const runDetailFetchSeqRef = useRef(0);
  const targetRunIdRef = useRef<RunId | null>(effectiveRunId);
  const effectiveWsId = (activeWorkspaceId || workspaces[0]?.id || '') as WorkspaceId | '';
  const resolvedNewAgentId = agents.some((a) => a.id === newAgentId)
    ? newAgentId
    : (agents[0]?.id ?? STUDIO_GUIDE_AGENT_ID);
  const selectedNewAgent = agents.find((a) => a.id === resolvedNewAgentId);
  const defaultEngineForAgent = (selectedNewAgent?.config?.engine ??
    config?.settings.defaultEngine ??
    'codex') as EngineId;
  const effectiveEngine = (newEngine || defaultEngineForAgent) as EngineId;
  const effectiveEngineMeta = engines.find((e) => e.id === effectiveEngine);
  const effectiveEngineAliases = config?.settings.engines[effectiveEngine]?.aliases;
  const effectiveEngineDefaults = config?.engineDefaults?.[effectiveEngine];

  useEffect(() => {
    if (agents.length === 0) {
      if (newAgentId !== STUDIO_GUIDE_AGENT_ID) {
        setNewAgentId(STUDIO_GUIDE_AGENT_ID);
      }
      return;
    }
    if (!agents.some((a) => a.id === newAgentId)) {
      setNewAgentId(agents[0]!.id);
    }
  }, [agents, newAgentId]);

  const fetchRunDetail = useCallback(
    async (rid: string) => {
      const targetId = asRunId(rid);
      const seq = ++runDetailFetchSeqRef.current;
      targetRunIdRef.current = targetId;
      const r = await client.getRun(targetId);
      if (
        r.ok &&
        shouldApplyRunDetailResponse({
          seq,
          currentSeq: runDetailFetchSeqRef.current,
          targetRunId: targetRunIdRef.current,
          fetchedRun: r.value,
        })
      ) {
        setRunDetail(r.value);
      }
    },
    [client],
  );

  useEffect(() => {
    setComposerImages([]);
    if (!effectiveRunId) {
      runDetailFetchSeqRef.current += 1;
      targetRunIdRef.current = null;
      setRunDetail(null);
      return;
    }
    targetRunIdRef.current = effectiveRunId;
    setRunDetail((prev) => (prev?.id === effectiveRunId ? prev : null));
    let cancelled = false;
    void fetchRunDetail(effectiveRunId);
    const unsub = client.subscribe(makeStreamId('run', effectiveRunId), { afterSeq: 0 }, () => {
      if (!cancelled) void fetchRunDetail(effectiveRunId);
    });
    return () => {
      cancelled = true;
      runDetailFetchSeqRef.current += 1;
      unsub();
    };
  }, [client, effectiveRunId, fetchRunDetail]);

  const activeTurnId = runDetail?.activeTurnId ?? null;
  useEffect(() => {
    if (!activeTurnId) return;
    let cancelled = false;
    const unsub = client.subscribeStream(activeTurnId, { fromOffset: 0 }, (frames) => {
      if (cancelled || frames.length === 0) return;
      setLiveFrames((prev) => {
        const existing = prev[activeTurnId] ?? [];
        const seen = new Set(existing.map((f) => f.offset));
        const merged = [...existing];
        for (const f of frames) {
          if (!seen.has(f.offset)) {
            seen.add(f.offset);
            merged.push(f);
          }
        }
        merged.sort((a, b) => a.offset - b.offset);
        return { ...prev, [activeTurnId]: merged };
      });
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [client, activeTurnId]);

  useEffect(() => {
    if (!runDetail) return;
    for (const turn of runDetail.turns) {
      const sha = turn.inputRef.sha256;
      if (sha && sha !== 'inline' && inputTexts[sha] === undefined && client.getBlobText) {
        void client.getBlobText(sha).then((res) => {
          if (res.ok) {
            setInputTexts((prev) => (prev[sha] !== undefined ? prev : { ...prev, [sha]: res.value }));
          }
        });
      }
      if (turn.status !== 'running' && turn.transcriptRef && !transcripts[turn.turnId]) {
        void client.getTranscript(turn.turnId).then((res) => {
          if (res.ok) {
            setTranscripts((prev) => (prev[turn.turnId] ? prev : { ...prev, [turn.turnId]: res.value }));
          }
        });
      }
    }
  }, [client, runDetail, inputTexts, transcripts]);

  const handleCreateChat = async (): Promise<ReturnType<typeof asRunId> | null> => {
    if (!effectiveWsId) {
      setActionError('尚未配置工作区，请先到「工作区」添加并初始化一个本地目录。');
      return null;
    }
    const rid = asRunId(`chat-${Date.now().toString(36)}`);
    const agEntry = agents.find((a) => a.id === resolvedNewAgentId);
    const agentLabel = agEntry?.config?.name ?? resolvedNewAgentId;
    const title = `${agentLabel} 单聊`;
    setBusyAction(true);
    setActionError(null);
    try {
      const res = await dispatchResult({
        type: 'run.create',
        runId: rid,
        agentId: asAgentId(resolvedNewAgentId),
        workspaceId: effectiveWsId,
        title,
        ...(newEngine ? { engine: newEngine } : {}),
        ...(newModel.trim() ? { model: newModel.trim() } : {}),
      });
      if (!res.ok) {
        setActionError(`创建对话失败（${res.error.code}）：${res.error.message}`);
        return null;
      }
      selectRun(rid);
      await fetchRunDetail(rid);
      return rid;
    } finally {
      setBusyAction(false);
    }
  };

  const handleSend = async () => {
    const text = composerText.trim();
    if (!text && composerImages.length === 0) return;
    setActionError(null);

    let targetId = runDetail && runDetail.status !== 'closed' ? runDetail.id : null;
    if (!targetId) {
      targetId = await handleCreateChat();
      if (!targetId) return;
    }

    setBusyAction(true);
    try {
      const res = await dispatchResult({
        type: 'run.send',
        runId: targetId,
        text: text || '请查看附带图片',
        ...(composerImages.length > 0 ? { images: composerImages } : {}),
      });
      if (!res.ok) {
        setActionError(`发送失败（${res.error.code}）：${res.error.message}`);
        return;
      }
      setComposerText('');
      setComposerImages([]);
      await fetchRunDetail(targetId);
    } finally {
      setBusyAction(false);
    }
  };

  const handleAbort = async () => {
    if (!runDetail) return;
    setBusyAction(true);
    setActionError(null);
    try {
      const res = await dispatchResult({ type: 'run.abort', runId: runDetail.id, reason: '用户手动中止' });
      if (!res.ok) {
        setActionError(`中止失败（${res.error.code}）：${res.error.message}`);
      }
      await fetchRunDetail(runDetail.id);
    } finally {
      setBusyAction(false);
    }
  };

  const handleCloseRun = async () => {
    if (!runDetail) return;
    setBusyAction(true);
    setActionError(null);
    try {
      const res = await dispatchResult({ type: 'run.close', runId: runDetail.id, reason: '用户关闭对话' });
      if (!res.ok) {
        setActionError(`关闭失败（${res.error.code}）：${res.error.message}`);
      }
      await fetchRunDetail(runDetail.id);
    } finally {
      setBusyAction(false);
    }
  };

  const handleUpgradeToPlan = async () => {
    if (!runDetail) return;
    setBusyAction(true);
    setActionError(null);
    try {
      if (runDetail.status !== 'closed') {
        await dispatchResult({
          type: 'run.handoff',
          runId: runDetail.id,
          note: '从对话台原地升格为规划图',
        });
      }
      const cid = asPlanId(`plan-${Date.now().toString(36)}`);
      const wsId =
        runDetail.origin.kind === 'chat' ? runDetail.origin.workspaceId : effectiveWsId || undefined;
      const claimRes = await dispatchResult({
        type: 'plan.claim_handoff',
        planId: cid,
        runId: runDetail.id,
        ...(wsId ? { workspaceId: wsId } : {}),
        title: runDetail.title || '从对话升格的规划图',
        goal: `基于单聊 ${runDetail.title} 继续拆解规划`,
      });
      if (!claimRes.ok) {
        setActionError(`升格失败：${claimRes.error.message}`);
        return;
      }
      openPlan(cid);
    } finally {
      setBusyAction(false);
    }
  };

  const handlePermissionDecision = async (decision: 'allow' | 'deny', remember?: 'turn' | 'run') => {
    if (!runDetail?.pendingPermission) return;
    setBusyAction(true);
    setActionError(null);
    try {
      const res = await dispatchResult({
        type: 'permission.decide',
        runId: runDetail.id,
        requestId: runDetail.pendingPermission.requestId,
        decision,
        ...(remember ? { remember } : {}),
      });
      if (!res.ok) {
        setActionError(`授权答复失败（${res.error.code}）：${res.error.message}`);
      }
      await fetchRunDetail(runDetail.id);
    } finally {
      setBusyAction(false);
    }
  };

  const updateRunMeta = async (patch: {
    readonly title?: string;
    readonly pinned?: boolean;
    readonly tags?: readonly string[];
  }) => {
    if (!runDetail) return;
    const res = await dispatchResult({
      type: 'run.update_meta',
      runId: runDetail.id,
      ...patch,
    });
    if (!res.ok) throw new Error(res.error.message);
    await fetchRunDetail(runDetail.id);
  };

  const isRunning = runDetail?.status === 'running' || runDetail?.status === 'awaiting_permission';

  const stepRunSelection = (delta: 1 | -1) => {
    if (chatRuns.length === 0) return;
    const curIdx = chatRuns.findIndex((r) => r.id === effectiveRunId);
    const nextIdx = curIdx < 0 ? 0 : (curIdx + delta + chatRuns.length) % chatRuns.length;
    const nextRun = chatRuns[nextIdx];
    if (nextRun) {
      setActionError(null);
      selectRun(nextRun.id);
    }
  };

  useRegisterActionHandlers({
    'chat.newRun': () => {
      if (!busyAction) void handleCreateChat();
    },
    'chat.prevRun': () => stepRunSelection(-1),
    'chat.nextRun': () => stepRunSelection(1),
    'chat.focusComposer': () => composerRef.current?.focus(),
    'chat.send': () => {
      if (
        !busyAction &&
        !isRunning &&
        runDetail?.status !== 'closed' &&
        (composerText.trim() || composerImages.length > 0)
      ) {
        void handleSend();
      }
    },
    'chat.abortTurn': () => {
      if (isRunning && !busyAction) void handleAbort();
    },
    'chat.closeRun': () => {
      if (runDetail && runDetail.status !== 'closed' && !busyAction) void handleCloseRun();
    },
    'chat.focusPermission': () => {
      if (runDetail?.pendingPermission && permissionAllowRef.current) {
        permissionAllowRef.current.focus();
      } else {
        composerRef.current?.focus();
      }
    },
  });

  useRegisterQuoteHandler((selected) => {
    const quoted = selected
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n');
    setComposerText((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${quoted}\n\n` : `${quoted}\n\n`));
    window.requestAnimationFrame(() => composerRef.current?.focus());
  });

  useRegisterContextMenuProvider('chat-view', (req) => {
    if (req.target.kind === 'chat-turn') {
      const targetTurnId = req.target.turnId;
      const targetRole = req.target.role;
      const targetTurn = runDetail?.turns.find((t) => t.turnId === targetTurnId);
      const userText = targetTurn ? (inputTexts[targetTurn.inputRef.sha256] ?? '') : '';
      const tr = targetTurn ? transcripts[targetTurn.turnId] : undefined;
      const assistantText = tr
        ? tr.parts
            .filter((p): p is Extract<typeof p, { readonly kind: 'text' }> => p.kind === 'text')
            .map((p) => p.text)
            .join('\n\n')
        : (targetTurn?.summary ?? '');
      const turnText = targetRole === 'user' ? userText : assistantText || userText;

      return [
        {
          kind: 'item',
          id: 'chat-turn-quote',
          label: '引用整轮内容到输入框',
          disabled: !turnText.trim() || runDetail?.status === 'closed',
          disabledReason: '无可引用内容或会话已关闭',
          onSelect: () => {
            const quoted = turnText
              .trim()
              .split('\n')
              .map((l) => `> ${l}`)
              .join('\n');
            setComposerText((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${quoted}\n\n` : `${quoted}\n\n`));
            window.requestAnimationFrame(() => composerRef.current?.focus());
          },
        },
        {
          kind: 'item',
          id: 'chat-turn-copy-md',
          label: '复制整轮 Markdown',
          disabled: !turnText.trim(),
          disabledReason: '当前轮次无文本内容',
          onSelect: () => {
            void copyToClipboard(turnText, '已复制整轮内容');
          },
        },
        {
          kind: 'item',
          id: 'chat-turn-scroll-bottom',
          label: '滚动到底部',
          onSelect: () => {
            const el = document.querySelector('[data-testid="chat-messages"]');
            if (el) el.scrollTop = el.scrollHeight;
          },
        },
      ];
    }

    if (req.target.kind === 'chat-stage') {
      return [
        {
          kind: 'item',
          id: 'chat-stage-new',
          label: '新建单聊会话',
          actionId: 'chat.newRun',
          onSelect: () => void handleCreateChat(),
        },
        {
          kind: 'item',
          id: 'chat-stage-focus',
          label: '聚焦输入框',
          actionId: 'chat.focusComposer',
          disabled: !runDetail || runDetail.status === 'closed',
          disabledReason: '当前无可用输入会话',
          onSelect: () => composerRef.current?.focus(),
        },
        {
          kind: 'item',
          id: 'chat-stage-abort',
          label: '中止当前轮次',
          actionId: 'chat.abortTurn',
          danger: true,
          disabled: !isRunning || busyAction,
          disabledReason: '当前无运行中轮次',
          onSelect: () => void handleAbort(),
        },
        {
          kind: 'item',
          id: 'chat-stage-close',
          label: '关闭当前对话',
          actionId: 'chat.closeRun',
          disabled: !runDetail || runDetail.status === 'closed' || busyAction,
          disabledReason: '会话未打开或已关闭',
          onSelect: () => void handleCloseRun(),
        },
      ];
    }

    return null;
  });

  const boundWorkspace = useMemo(() => {
    if (!runDetail) return null;
    const wsId =
      runDetail.origin.kind === 'chat' ? runDetail.origin.workspaceId : runDetail.config.workspaceId;
    return wsId ? (workspaces.find((w) => w.id === wsId) ?? null) : null;
  }, [runDetail, workspaces]);

  return (
    <div className="chat-shell-full" data-testid="chat-view">
      <section className="chat-stage card col" data-cm-type="chat-stage" style={{ flex: 1, minHeight: 0 }}>
        {!runDetail ? (
          <div
            className="empty-state-box col"
            style={{ margin: 'auto', maxWidth: 520, gap: 10 }}
            data-testid="chat-empty-state"
          >
            <strong>快速发起单聊对话</strong>
            {workspaces.length === 0 ? (
              <div className="notice-banner warn" data-testid="chat-no-workspace">
                <span>尚未配置工作区，请先添加本地目录。</span>
                <button type="button" className="btn-amber-outline" onClick={() => setView('workspaces')}>
                  去添加工作区
                </button>
              </div>
            ) : (
              <>
                <div className="grid-2" style={{ gap: 8 }}>
                  <label className="col" style={{ gap: 3 }}>
                    <span className="muted">智能体</span>
                    <select
                      data-testid="chat-new-agent-select"
                      value={resolvedNewAgentId}
                      onChange={(e) => {
                        setNewAgentId(e.target.value);
                        setNewModel('');
                      }}
                    >
                      {agents.length === 0 && (
                        <option value={STUDIO_GUIDE_AGENT_ID}>Studio 配置与答疑 (内置)</option>
                      )}
                      {agents.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.config?.name ?? a.id} ({a.config?.engine ?? a.status})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="col" style={{ gap: 3 }}>
                    <span className="muted">执行引擎</span>
                    <select
                      data-testid="chat-new-engine-select"
                      value={newEngine}
                      onChange={(e) => {
                        setNewEngine(e.target.value as EngineId | '');
                        setNewModel('');
                      }}
                    >
                      <option value="">跟随智能体默认</option>
                      {engines.map((eng) => (
                        <option key={eng.id} value={eng.id}>
                          {eng.id} {eng.available ? '（可用）' : '（未就绪）'}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <ModelSelect
                  testId="chat-new-model-input"
                  {...(effectiveEngineMeta ? { engineMeta: effectiveEngineMeta } : {})}
                  {...(effectiveEngineAliases ? { aliases: effectiveEngineAliases } : {})}
                  {...(effectiveEngineDefaults ? { configuredDefault: effectiveEngineDefaults } : {})}
                  value={newModel}
                  onChange={setNewModel}
                  refreshing={refreshingModels}
                  onRefreshModels={() => {
                    setRefreshingModels(true);
                    void refreshEngineModels(effectiveEngine).finally(() => setRefreshingModels(false));
                  }}
                />
                <button
                  type="button"
                  className="btn-amber-solid"
                  data-testid="chat-new-btn"
                  disabled={busyAction}
                  onClick={() => void handleCreateChat()}
                >
                  新建单聊会话
                </button>
              </>
            )}
          </div>
        ) : (
          <>
            <header className="stage-header-bar">
              <div className="col" style={{ gap: 3, flex: 1, minWidth: 0 }}>
                <div className="row" style={{ flexWrap: 'wrap', gap: 6 }}>
                  <span className="pill accent">对话</span>
                  <InlineTitleEditor
                    title={runDetail.title}
                    onSave={(nextTitle) => updateRunMeta({ title: nextTitle })}
                    testIdPrefix="stage-chat-title"
                  />
                  <PinToggleButton
                    size="md"
                    pinned={Boolean(runDetail.pinned)}
                    testId="stage-chat-pin-btn"
                    onToggle={() => void updateRunMeta({ pinned: !runDetail.pinned })}
                  />
                  <InlineTagList
                    tags={runDetail.tags ?? []}
                    maxVisible={4}
                    allTags={allTags}
                    onChangeTags={(nextTags) => updateRunMeta({ tags: nextTags })}
                    testId="stage-chat-tags"
                  />
                  {boundWorkspace && (
                    <span className="pill" title={boundWorkspace.rootPath}>
                      {getWorkspaceDisplayName(boundWorkspace)}
                    </span>
                  )}
                  <span className="pill accent mono">{runDetail.config.engine}</span>
                  {runDetail.config.model && <span className="pill mono">{runDetail.config.model}</span>}
                  <span
                    className={`pill ${
                      runDetail.status === 'running'
                        ? 'accent'
                        : runDetail.status === 'awaiting_permission'
                          ? 'ask'
                          : runDetail.status === 'closed'
                            ? 'red'
                            : 'green'
                    }`}
                    data-testid="chat-run-status"
                  >
                    {RUN_STATUS_LABELS[runDetail.status] ?? runDetail.status}
                  </span>
                  {(() => {
                    const runSummary = runs.find((r) => r.id === runDetail.id);
                    const chatUsage =
                      runDetail.turns.length > 0
                        ? aggregateTurnsTokenUsage(runDetail.turns)
                        : runSummary?.usage;
                    return (
                      <UsageMetricPill
                        usage={chatUsage}
                        activeDurationMs={runSummary?.activeDurationMs}
                        timing={runDetail.timing ?? runSummary?.timing}
                        testId="stage-chat-usage"
                      />
                    );
                  })()}
                </div>
                <div className="mono muted" style={{ fontSize: 11 }}>
                  目录：{runDetail.config.cwd}
                  {runDetail.sessionId ? ` · 续聊会话：${runDetail.sessionId}` : ' · 首次轮次将建立会话'}
                </div>
              </div>

              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn-amber-outline"
                  data-testid="chat-upgrade-to-plan-btn"
                  disabled={busyAction}
                  title="将当前对话升格为多分支规划图"
                  onClick={() => void handleUpgradeToPlan()}
                >
                  升格为规划图
                </button>
                <button
                  type="button"
                  className="danger"
                  data-testid="chat-abort-btn"
                  disabled={!isRunning || busyAction}
                  onClick={() => void handleAbort()}
                >
                  中止本轮
                </button>
                <button
                  type="button"
                  data-testid="chat-close-btn"
                  disabled={runDetail.status === 'closed' || busyAction}
                  onClick={() => void handleCloseRun()}
                >
                  关闭对话
                </button>
              </div>
            </header>

            {runDetail.lockWait && (
              <div className="notice-banner ask" data-testid="chat-lock-wait-banner">
                <div className="row" style={{ justifyContent: 'space-between', width: '100%', gap: 8 }}>
                  <span>
                    等待资源锁「<span className="mono">{runDetail.lockWait.lockId}</span>」
                    {runDetail.lockWait.queuePosition !== undefined
                      ? ` · 排第 ${runDetail.lockWait.queuePosition} 位`
                      : ''}
                    {runDetail.lockWait.holderSummary
                      ? `（当前持有：${runDetail.lockWait.holderSummary}）`
                      : ''}
                  </span>
                </div>
              </div>
            )}

            {runDetail.pendingPermission && (
              <div className="notice-banner ask" data-testid="chat-permission-card">
                <div className="col" style={{ gap: 6, width: '100%' }}>
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <strong>
                      需要权限确认（Ask）：工具{' '}
                      <span className="mono">{runDetail.pendingPermission.tool}</span>
                    </strong>
                    <span className="pill ask">{runDetail.pendingPermission.category}</span>
                  </div>
                  <div>{runDetail.pendingPermission.summary}</div>
                  <div className="row">
                    <button
                      ref={permissionAllowRef}
                      type="button"
                      className="btn-amber-solid"
                      data-testid="chat-permission-allow-btn"
                      disabled={busyAction}
                      onClick={() => void handlePermissionDecision('allow', 'turn')}
                    >
                      <IconCheck /> 允许本次
                    </button>
                    <button
                      type="button"
                      data-testid="chat-permission-allow-run-btn"
                      disabled={busyAction}
                      onClick={() => void handlePermissionDecision('allow', 'run')}
                    >
                      本对话均允许
                    </button>
                    <button
                      type="button"
                      className="danger"
                      data-testid="chat-permission-deny-btn"
                      disabled={busyAction}
                      onClick={() => void handlePermissionDecision('deny')}
                    >
                      拒绝执行
                    </button>
                  </div>
                </div>
              </div>
            )}

            <ConversationTranscript
              turns={runDetail.turns}
              transcripts={transcripts}
              liveFrames={liveFrames}
              inputTexts={inputTexts}
              engine={runDetail.config.engine}
              getBlobUrl={(sha) => client.getBlobUrl(sha)}
              {...(client.fetchBlob ? { fetchBlob: (sha) => client.fetchBlob!(sha) } : {})}
              {...(config?.settings.engines[runDetail.config.engine]?.aliases
                ? { aliases: config.settings.engines[runDetail.config.engine]!.aliases }
                : {})}
            />

            {actionError && (
              <div className="notice-banner error" data-testid="chat-action-error">
                {actionError}
              </div>
            )}

            <footer className="chat-composer-wrap">
              <PromptComposer
                textareaRef={composerRef}
                value={composerText}
                onChange={setComposerText}
                attachments={composerImages}
                onChangeAttachments={setComposerImages}
                onSubmit={handleSend}
                rows={2}
                disabled={runDetail.status === 'closed' || isRunning}
                submitting={busyAction}
                allowImages={runDetail.config.capabilities.images !== 'none'}
                testId="chat-input"
                submitTestId="chat-send-btn"
                submitLabel="发送"
                placeholder={
                  runDetail.status === 'closed'
                    ? '当前会话已关闭，可在左侧任务栏点击「+ 新建」发起新对话'
                    : '输入消息内容（Ctrl+Enter 发送，支持 Ctrl+V 粘贴或拖拽图片）...'
                }
                leftSlot={
                  runDetail.config.capabilities.images === 'none' ? (
                    <span className="muted" style={{ fontSize: 11 }}>
                      当前引擎不支持图片附件
                    </span>
                  ) : undefined
                }
              />
            </footer>
          </>
        )}
      </section>
    </div>
  );
}
