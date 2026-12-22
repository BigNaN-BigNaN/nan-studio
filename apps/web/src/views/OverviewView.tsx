import type {
  AgentId,
  Attachment,
  EngineId,
  WorkExecutionSettings,
  WorkId,
  WorkspaceId,
  WorkTypeConfig,
} from '@nan-studio/protocol';
import {
  asPlanId,
  asRunId,
  DEFAULT_WORK_EXECUTION_SETTINGS,
  getWorkspaceDisplayName,
  STUDIO_GUIDE_AGENT_ID,
} from '@nan-studio/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { PromptComposer } from '../components/common/PromptComposer.js';
import { ModelSelect } from '../components/ModelSelect.js';
import { Horizon, StudioIcon } from '../components/StudioVisuals.js';
import { LaunchTaskModal } from '../components/tasks/LaunchTaskModal.js';
import { PinToggleButton } from '../components/tasks/WorkMetaControls.js';
import { useInteraction } from '../interaction/InteractionContext.js';
import { useStudio } from '../studio/StudioContext.js';
import {
  buildPlanWorkLinkMap,
  buildUnifiedTaskItems,
  type UnifiedTaskItem,
} from '../studio/taskSidebarModel.js';
import { type HomeLaunchMode, partitionHomeTasks } from './overviewModel.js';

const KIND_LABEL: Readonly<Record<UnifiedTaskItem['kind'], string>> = {
  plan: '规划',
  work: '轻度流',
  chat: '单聊',
};

function formatRelativeTime(ts: number): string {
  if (!ts) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  return `${Math.floor(diffHour / 24)} 天前`;
}

function formatFullLocalTime(ts: number): string {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleString('zh-CN');
  } catch {
    return '';
  }
}

export function OverviewView() {
  const {
    config,
    initialLoading,
    tasksLoading,
    engines,
    works,
    runs,
    leases,
    plans,
    activePlan,
    inbox,
    activeWorkspaceId,
    selectWorkspace,
    dispatchResult,
    refreshEngineModels,
    openChatRun,
    openWork,
    openPlan,
    setView,
  } = useStudio();
  const { isMac } = useInteraction();
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const planTitleInputRef = useRef<HTMLInputElement | null>(null);

  const workspaces = config?.workspaces ?? [];
  const agents = useMemo(() => (config?.agents ?? []).filter((a) => a.status === 'valid'), [config]);
  const workTypes = useMemo<readonly WorkTypeConfig[]>(
    () =>
      (config?.workTypes ?? [])
        .filter((w) => w.status === 'valid' && w.config)
        .map((w) => w.config as WorkTypeConfig),
    [config],
  );

  const [flowOpen, setFlowOpen] = useState(false);
  const [mode, setMode] = useState<HomeLaunchMode>('launch');
  const [promptText, setPromptText] = useState('');
  const [attachments, setAttachments] = useState<readonly Attachment[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string>(STUDIO_GUIDE_AGENT_ID);
  const [selectedEngine, setSelectedEngine] = useState<EngineId | ''>('');
  const [selectedModel, setSelectedModel] = useState('');
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [selectedWorkTypeId, setSelectedWorkTypeId] = useState<string>('code-feature');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pinningKeys, setPinningKeys] = useState<Record<string, boolean>>({});
  const [historyExpanded, setHistoryExpanded] = useState(false);

  // Lightweight "新建规划" modal state
  const [planModalOpen, setPlanModalOpen] = useState(false);
  const [planTitle, setPlanTitle] = useState('');
  const [planWorkTypeId, setPlanWorkTypeId] = useState<string>('code-feature');
  const [planSubmitting, setPlanSubmitting] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);

  useEffect(() => {
    if (agents.length === 0) {
      if (selectedAgentId !== STUDIO_GUIDE_AGENT_ID) {
        setSelectedAgentId(STUDIO_GUIDE_AGENT_ID);
      }
      return;
    }
    if (!agents.some((a) => a.id === selectedAgentId)) {
      setSelectedAgentId(agents[0]!.id);
    }
  }, [agents, selectedAgentId]);

  useEffect(() => {
    if (workTypes.length > 0 && !workTypes.some((w) => w.id === selectedWorkTypeId)) {
      const preferred = workTypes.find((w) => w.id === 'code-feature') ?? workTypes[0];
      if (preferred) setSelectedWorkTypeId(preferred.id);
    }
  }, [workTypes, selectedWorkTypeId]);

  useEffect(() => {
    if (!planModalOpen) return;
    const raf = window.requestAnimationFrame(() => {
      planTitleInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [planModalOpen]);

  const effectiveWsId = (activeWorkspaceId ?? workspaces[0]?.id ?? '') as WorkspaceId | '';
  const wsMap = useMemo(() => new Map(workspaces.map((w) => [w.id, w])), [workspaces]);
  const activeWorkspace = effectiveWsId ? (wsMap.get(effectiveWsId) ?? null) : null;

  const resolvedAgentId = (
    agents.some((a) => a.id === selectedAgentId) ? selectedAgentId : (agents[0]?.id ?? STUDIO_GUIDE_AGENT_ID)
  ) as AgentId;
  const selectedAgent = agents.find((a) => a.id === resolvedAgentId);
  const defaultEngineForAgent = (selectedAgent?.config?.engine ??
    config?.settings.defaultEngine ??
    'codex') as EngineId;
  const effectiveEngine = (selectedEngine || defaultEngineForAgent) as EngineId;
  const effectiveEngineMeta = engines.find((e) => e.id === effectiveEngine);
  const effectiveEngineAliases = config?.settings.engines[effectiveEngine]?.aliases;
  const effectiveEngineDefaults = config?.engineDefaults?.[effectiveEngine];

  const extraPlanWorkMap = useMemo(() => buildPlanWorkLinkMap(activePlan), [activePlan]);

  const allItems = useMemo(
    () =>
      [...buildUnifiedTaskItems({ plans, works, runs, inbox, leases, extraPlanWorkMap })].sort(
        (a, b) => b.sortTimestamp - a.sortTimestamp,
      ),
    [plans, works, runs, inbox, leases, extraPlanWorkMap],
  );

  const { waitingItems, focusItems, historyItems } = useMemo(() => partitionHomeTasks(allItems), [allItems]);

  const needsWorkspaceForMode = mode === 'chat' && !effectiveWsId;
  const sendShortcutLabel = isMac ? '⌘+Enter' : 'Ctrl+Enter';

  const openTaskItem = (item: UnifiedTaskItem) => {
    if (item.kind === 'plan') openPlan(item.id);
    else if (item.kind === 'work') openWork(item.id);
    else openChatRun(item.id);
  };

  const handleTogglePin = async (item: UnifiedTaskItem) => {
    if (pinningKeys[item.key]) return;
    setPinningKeys((prev) => ({ ...prev, [item.key]: true }));
    try {
      const patch = { pinned: !item.pinned };
      if (item.kind === 'plan') {
        await dispatchResult({ type: 'plan.update_meta', planId: item.id, ...patch });
      } else if (item.kind === 'work') {
        await dispatchResult({ type: 'work.update_meta', workId: item.id, ...patch });
      } else {
        await dispatchResult({ type: 'run.update_meta', runId: item.id, ...patch });
      }
    } finally {
      setPinningKeys((prev) => {
        const next = { ...prev };
        delete next[item.key];
        return next;
      });
    }
  };

  const buildPlanSettings = (workTypeId: string): WorkExecutionSettings => {
    const wt = workTypes.find((w) => w.id === workTypeId) ?? workTypes[0];
    const baseSettings = wt?.defaultSettings ?? DEFAULT_WORK_EXECUTION_SETTINGS;
    return {
      ...baseSettings,
      manualDrag: activeWorkspace?.canvas?.manualDrag ?? baseSettings.manualDrag ?? false,
      topologyEditAssist:
        activeWorkspace?.canvas?.topologyEditAssist ?? baseSettings.topologyEditAssist ?? 'off',
    };
  };

  const handleOpenPlanModal = () => {
    const preferred = workTypes.find((w) => w.id === selectedWorkTypeId) ?? workTypes[0];
    setPlanTitle(promptText.trim());
    setPlanWorkTypeId(preferred?.id ?? 'code-feature');
    setPlanError(null);
    setPlanModalOpen(true);
  };

  const handleCreatePlan = async () => {
    if (planSubmitting) return;
    const cleanTitle = planTitle.trim() || `工作规划 ${plans.length + 1}`;
    const wt = workTypes.find((w) => w.id === planWorkTypeId) ?? workTypes[0];
    const settings = buildPlanSettings(wt?.id ?? planWorkTypeId);
    const cid = asPlanId(`plan-${Date.now().toString(36)}`);

    setPlanSubmitting(true);
    setPlanError(null);
    try {
      const createRes = await dispatchResult({
        type: 'plan.create',
        planId: cid,
        scope: effectiveWsId
          ? { kind: 'workspace', workspaceId: effectiveWsId as WorkspaceId }
          : { kind: 'global' },
        title: cleanTitle.slice(0, 48),
        goal: cleanTitle,
        workTypeId: wt?.id ?? planWorkTypeId,
        settings,
        canvasIsolation: settings.isolation,
        branchAssist: settings.branchAssist,
        joinAssist: settings.joinAssist,
        ...(effectiveWsId ? { defaultWorkspaceId: effectiveWsId as WorkspaceId } : {}),
      });
      if (!createRes.ok) {
        setPlanError(`创建规划失败：${createRes.error.message}`);
        return;
      }
      setPlanModalOpen(false);
      openPlan(cid, { openRootChat: true });
    } finally {
      setPlanSubmitting(false);
    }
  };

  const handleSubmit = async () => {
    const cleanText = promptText.trim();
    if (!cleanText && attachments.length === 0) return;
    if (mode === 'chat' && !effectiveWsId) {
      setErrorMsg('请先前往「工作区」添加并初始化一个本地目录。');
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    try {
      if (mode === 'chat') {
        const rid = asRunId(`chat-${Date.now().toString(36)}`);
        const titleSource = cleanText || attachments[0]?.name || '图片对话';
        const cleanModel = selectedModel.trim();
        const createRes = await dispatchResult({
          type: 'run.create',
          runId: rid,
          agentId: resolvedAgentId,
          workspaceId: effectiveWsId as WorkspaceId,
          title: titleSource.slice(0, 48),
          ...(selectedEngine ? { engine: selectedEngine } : {}),
          ...(cleanModel ? { model: cleanModel } : {}),
        });
        if (!createRes.ok) {
          setErrorMsg(`创建单聊失败：${createRes.error.message}`);
          return;
        }
        const sendRes = await dispatchResult({
          type: 'run.send',
          runId: rid,
          text: cleanText || '请查看附带图片',
          ...(attachments.length > 0 ? { images: attachments } : {}),
        });
        if (!sendRes.ok) {
          setErrorMsg(`发送消息失败：${sendRes.error.message}`);
          return;
        }
        setPromptText('');
        setAttachments([]);
        openChatRun(rid);
        return;
      }

      // 发车：对标老插件走 Plan（创建 Plan 并立即发消息给主理人/助理）
      const wt = workTypes.find((w) => w.id === selectedWorkTypeId) ?? workTypes[0];
      const settings = buildPlanSettings(wt?.id ?? selectedWorkTypeId);
      const cid = asPlanId(`plan-${Date.now().toString(36)}`);
      const cleanTitle = (cleanText || `发车任务 ${plans.length + 1}`).slice(0, 48);
      const cleanGoal = cleanText || cleanTitle;

      const createRes = await dispatchResult({
        type: 'plan.create',
        planId: cid,
        scope: effectiveWsId
          ? { kind: 'workspace', workspaceId: effectiveWsId as WorkspaceId }
          : { kind: 'global' },
        title: cleanTitle,
        goal: cleanGoal,
        workTypeId: wt?.id ?? selectedWorkTypeId,
        settings,
        canvasIsolation: settings.isolation,
        branchAssist: settings.branchAssist,
        joinAssist: settings.joinAssist,
        ...(effectiveWsId ? { defaultWorkspaceId: effectiveWsId as WorkspaceId } : {}),
      });
      if (!createRes.ok) {
        setErrorMsg(`发车失败：${createRes.error.message}`);
        return;
      }
      await dispatchResult({
        type: 'assistant.chat',
        planId: cid,
        text: cleanText || '请结合附带图片开始推进',
        ...(attachments.length > 0 ? { images: attachments } : {}),
      });
      setPromptText('');
      setAttachments([]);
      openPlan(cid, { openRootChat: true });
    } finally {
      setBusy(false);
    }
  };

  const renderTaskRow = (item: UnifiedTaskItem, variant: 'waiting' | 'focus' | 'history') => {
    const ws = item.workspaceId ? wsMap.get(item.workspaceId) : undefined;
    const wsLabel = ws ? getWorkspaceDisplayName(ws) : '全局';
    const detailText =
      item.attentionText && item.attentionText !== item.statusLabel ? item.attentionText : '';
    const fullTitle = [item.title, item.attentionText, wsLabel].filter(Boolean).join(' · ');

    return (
      <div
        key={item.key}
        className={`home-task-row ${variant === 'waiting' ? 'is-waiting' : ''}`}
        data-testid={`home-${variant}-${item.kind}-${item.id}`}
      >
        <PinToggleButton
          pinned={item.pinned}
          busy={Boolean(pinningKeys[item.key])}
          size="sm"
          testId={`home-pin-${item.kind}-${item.id}`}
          onToggle={() => void handleTogglePin(item)}
        />
        <button
          type="button"
          className="home-task-row-btn"
          title={fullTitle}
          onClick={() => openTaskItem(item)}
        >
          <span className="home-kind-badge">
            <span aria-hidden="true">
              <StudioIcon name={item.kind === 'chat' ? 'chat' : item.kind === 'plan' ? 'work' : 'engines'} />
            </span>
            <span>{KIND_LABEL[item.kind]}</span>
          </span>
          <span className="home-task-row-main">
            <span className="home-task-row-title">{item.title}</span>
            {detailText && <span className="home-task-row-detail muted">{detailText}</span>}
          </span>
          <span className="home-task-row-meta">
            <span className="home-recent-ws" title={wsLabel}>
              {wsLabel}
            </span>
            <span className={`ns-task-status-pill bucket-${item.bucket}`}>{item.statusLabel}</span>
            {item.attentionCount > 0 && (
              <span
                className="ns-task-attn-badge"
                data-testid={`home-attention-badge-${item.kind}-${item.id}`}
              >
                {item.attentionCount}
              </span>
            )}
            <span className="home-recent-time muted" title={formatFullLocalTime(item.sortTimestamp)}>
              {formatRelativeTime(item.sortTimestamp)}
            </span>
          </span>
        </button>
      </div>
    );
  };

  const placeholderText =
    mode === 'launch'
      ? '描述目标，让规划助理为你拆解任务。支持粘贴或拖拽截图…'
      : '想让智能体做什么？支持粘贴或拖拽截图...';

  const submitLabelText = busy ? '处理中...' : mode === 'launch' ? '发起规划' : '开始单聊';

  return (
    <div className="home-view" data-testid="desk-view">
      {/* Top Header */}
      <div className="home-header-wrap">
        <header className="home-header">
          <div className="home-welcome">
            <Horizon />
            <h1 className="home-title">今天，想推进什么？</h1>
            <p className="muted">从一个想法开始，或继续上次的工作。</p>
          </div>
        </header>
      </div>

      {/* Middle Scrollable Lists: 待办 & 关注 */}
      <div className="home-composer-dock">
        <div className="home-composer-inner">
          <section className="home-composer-section" data-testid="quick-chat-card">
            {needsWorkspaceForMode && (
              <div className="notice-banner warn home-readiness-banner" data-testid="home-readiness-banner">
                <span>尚未配置本地工作区，请先添加并初始化目录后再发起单聊。</span>
                <button type="button" className="btn-amber-outline" onClick={() => setView('workspaces')}>
                  前往配置工作区
                </button>
              </div>
            )}

            <PromptComposer
              variant="hero"
              textareaRef={composerInputRef}
              value={promptText}
              onChange={setPromptText}
              attachments={attachments}
              onChangeAttachments={setAttachments}
              onSubmit={handleSubmit}
              rows={3}
              disabled={busy || needsWorkspaceForMode}
              submitting={busy}
              testId="quick-chat-input"
              submitTestId="quick-chat-send-btn"
              {...(mode === 'chat' && effectiveEngineMeta?.capabilities.images === 'none'
                ? { imageCapabilityNote: '当前引擎暂不支持图片' }
                : {})}
              placeholder={placeholderText}
              submitLabel={submitLabelText}
              topSlot={
                <div className="home-composer-top-row">
                  <div className="ns-seg-bar" role="tablist" aria-label="启动模式">
                    {(
                      [
                        ['launch', '规划'],
                        ['chat', '单聊'],
                      ] as const
                    ).map(([k, label]) => (
                      <button
                        key={k}
                        type="button"
                        role="tab"
                        aria-selected={mode === k}
                        data-testid={`home-mode-${k}`}
                        className={`ns-seg-btn ${mode === k ? 'active' : ''}`}
                        onClick={() => {
                          setMode(k);
                          setErrorMsg(null);
                        }}
                      >
                        {label}
                      </button>
                    ))}
                    <button
                      type="button"
                      className="ns-seg-btn"
                      role="tab"
                      aria-selected={false}
                      data-testid="home-mode-work"
                      disabled={busy}
                      onClick={() => setFlowOpen(true)}
                    >
                      蓝图
                    </button>
                  </div>

                  <div className="home-ws-block">
                    {workspaces.length > 0 ? (
                      <>
                        <label className="home-ws-picker">
                          <span className="muted">工作区</span>
                          <select
                            aria-label="切换当前工作区"
                            data-testid="home-workspace-select"
                            value={effectiveWsId}
                            onChange={(e) => {
                              const next = e.target.value;
                              void selectWorkspace((next || null) as WorkspaceId | null);
                            }}
                          >
                            {workspaces.map((w) => (
                              <option key={w.id} value={w.id}>
                                {getWorkspaceDisplayName(w)}
                              </option>
                            ))}
                          </select>
                        </label>
                        {activeWorkspace && (
                          <div
                            className="home-ws-path mono muted"
                            data-testid="home-workspace-path"
                            title={activeWorkspace.rootPath}
                          >
                            {activeWorkspace.rootPath}
                          </div>
                        )}
                      </>
                    ) : initialLoading && config === null ? (
                      <div className="ns-loading-inline" data-testid="home-workspace-loading">
                        <span className="ns-loading-spinner" aria-hidden="true" />
                        <span className="muted">正在加载工作区…</span>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="btn-amber-outline"
                        data-testid="home-setup-workspace-btn"
                        onClick={() => setView('workspaces')}
                      >
                        前往配置工作区
                      </button>
                    )}
                  </div>
                  <div className="home-composer-top-right">
                    <span className="muted home-shortcut-hint">{sendShortcutLabel} 发送 · Enter 换行</span>
                    <button
                      type="button"
                      className="btn-amber-outline home-plan-btn"
                      data-testid="home-new-plan-btn"
                      onClick={handleOpenPlanModal}
                    >
                      仅建规划
                    </button>
                  </div>
                </div>
              }
              leftSlot={
                <div className="home-composer-controls">
                  {mode === 'launch' && (
                    <select
                      aria-label="选择工作类型"
                      data-testid="home-launch-worktype-select"
                      value={selectedWorkTypeId}
                      onChange={(e) => setSelectedWorkTypeId(e.target.value)}
                    >
                      {workTypes.map((wt) => (
                        <option key={wt.id} value={wt.id}>
                          {wt.name}
                        </option>
                      ))}
                    </select>
                  )}

                  {mode === 'chat' && (
                    <>
                      <select
                        aria-label="选择智能体"
                        data-testid="home-chat-agent-select"
                        value={resolvedAgentId}
                        onChange={(e) => {
                          setSelectedAgentId(e.target.value);
                          setSelectedEngine('');
                          setSelectedModel('');
                        }}
                      >
                        {agents.length === 0 && (
                          <option value={STUDIO_GUIDE_AGENT_ID}>Studio 配置与答疑（内置）</option>
                        )}
                        {agents.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.config?.name ?? a.id}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label="选择引擎"
                        data-testid="home-chat-engine-select"
                        value={selectedEngine}
                        onChange={(e) => {
                          setSelectedEngine(e.target.value as EngineId | '');
                          setSelectedModel('');
                        }}
                      >
                        <option value="">默认引擎（{defaultEngineForAgent}）</option>
                        {engines.map((eng) => (
                          <option key={eng.id} value={eng.id}>
                            {eng.id}（{eng.available ? '已就绪' : '未就绪'}）
                          </option>
                        ))}
                      </select>
                      <div className="home-model-select-wrap">
                        <ModelSelect
                          testId="home-chat-model-select"
                          {...(effectiveEngineMeta ? { engineMeta: effectiveEngineMeta } : {})}
                          {...(effectiveEngineAliases ? { aliases: effectiveEngineAliases } : {})}
                          {...(effectiveEngineDefaults ? { configuredDefault: effectiveEngineDefaults } : {})}
                          value={selectedModel}
                          onChange={setSelectedModel}
                          disabled={busy}
                          refreshing={refreshingModels}
                          onRefreshModels={() => {
                            setRefreshingModels(true);
                            void refreshEngineModels(effectiveEngine).finally(() =>
                              setRefreshingModels(false),
                            );
                          }}
                        />
                      </div>
                    </>
                  )}
                </div>
              }
            />

            {errorMsg && (
              <div className="notice-banner error" data-testid="home-error-banner">
                {errorMsg}
              </div>
            )}
          </section>
        </div>
      </div>

      <div className="home-scroll">
        <div className="home-lists-wrap">
          {tasksLoading && waitingItems.length === 0 && focusItems.length === 0 ? (
            <div className="home-empty-card" data-testid="home-loading-state">
              <div className="ns-loading-inline">
                <span className="ns-loading-spinner" aria-hidden="true" />
                <span className="muted">正在加载历史工作…</span>
              </div>
            </div>
          ) : waitingItems.length === 0 && focusItems.length === 0 ? (
            <div className="home-empty-card" data-testid="home-empty-state">
              <span className="muted">暂无需要处理的任务。输入目标发起规划，或选择智能体开始单聊。</span>
              <button
                type="button"
                className="home-view-all-btn"
                data-testid="home-view-all-btn"
                onClick={() => setView('work')}
              >
                全部任务 →
              </button>
            </div>
          ) : (
            <>
              {waitingItems.length > 0 && (
                <section className="home-list-section" data-testid="home-todo-section">
                  <div className="home-list-head">
                    <div className="home-list-title-row">
                      <span className="home-attention-dot" aria-hidden="true" />
                      <span className="section-title">需要我处理</span>
                      <span className="pill wait">{waitingItems.length}</span>
                    </div>
                    <button
                      type="button"
                      className="home-view-all-btn"
                      data-testid="home-view-all-btn"
                      onClick={() => setView('work')}
                    >
                      全部任务 →
                    </button>
                  </div>
                  <div className="home-task-list">
                    {waitingItems.map((item) => renderTaskRow(item, 'waiting'))}
                  </div>
                </section>
              )}

              <section className="home-list-section" data-testid="home-focus-section">
                <div className="home-list-head">
                  <div className="home-list-title-row">
                    <span className="section-title">最近工作</span>
                    <span className="home-count-badge">{focusItems.length}</span>
                  </div>
                  {waitingItems.length === 0 && (
                    <button
                      type="button"
                      className="home-view-all-btn"
                      data-testid="home-view-all-btn"
                      onClick={() => setView('work')}
                    >
                      全部任务 →
                    </button>
                  )}
                </div>
                {focusItems.length === 0 ? (
                  <div className="home-empty-card is-compact muted">
                    <span>暂无关注或进行中的任务</span>
                  </div>
                ) : (
                  <div className="home-task-list home-focus-cards">
                    {focusItems.map((item) => renderTaskRow(item, 'focus'))}
                  </div>
                )}
              </section>
            </>
          )}

          {historyItems.length > 0 && (
            <section className="home-list-section" data-testid="home-history-section">
              <div className="home-list-head">
                <button
                  type="button"
                  className="home-history-toggle-btn"
                  data-testid="home-history-toggle-btn"
                  aria-expanded={historyExpanded}
                  onClick={() => setHistoryExpanded((prev) => !prev)}
                >
                  <span aria-hidden="true">{historyExpanded ? '▼' : '▶'}</span>
                  <span className="section-title">历史记录</span>
                  <span className="home-count-badge">{historyItems.length}</span>
                </button>
                <span className="muted" style={{ fontSize: 12 }}>
                  已完成与已归档
                </span>
              </div>
              {historyExpanded && (
                <div className="home-task-list" data-testid="home-history-list">
                  {historyItems.map((item) => renderTaskRow(item, 'history'))}
                </div>
              )}
            </section>
          )}
        </div>
      </div>

      {flowOpen && (
        <LaunchTaskModal
          open
          initialMode="work"
          initialWorkspaceId={effectiveWsId || null}
          initialGoal={promptText}
          initialImages={attachments}
          onGoWorkspaces={() => {
            setFlowOpen(false);
            setView('workspaces');
          }}
          onClose={() => setFlowOpen(false)}
          onLaunched={({ kind, id }) => {
            setFlowOpen(false);
            if (kind === 'work') openWork(id as WorkId);
            else if (kind === 'chat') openChatRun(asRunId(id));
            else openPlan(asPlanId(id));
          }}
        />
      )}
      {planModalOpen && (
        <div className="modal-backdrop" data-testid="home-new-plan-modal">
          <button
            type="button"
            className="modal-scrim-btn"
            aria-label="关闭新建规划弹窗"
            onClick={() => !planSubmitting && setPlanModalOpen(false)}
          />
          <div className="card col home-plan-modal" role="dialog" aria-modal="true" aria-label="新建规划">
            <div className="col" style={{ gap: 2 }}>
              <span className="section-title">新建规划</span>
              <span className="muted" style={{ fontSize: 12 }}>
                创建后直接进入规划画布并自动打开 Root 助理对话
              </span>
            </div>

            <label className="col" style={{ gap: 5 }}>
              <span className="muted" style={{ fontSize: 12 }}>
                规划标题
              </span>
              <input
                ref={planTitleInputRef}
                data-testid="home-new-plan-title-input"
                placeholder="例如：主界面极简化重构"
                value={planTitle}
                disabled={planSubmitting}
                onChange={(e) => setPlanTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleCreatePlan();
                  } else if (e.key === 'Escape' && !planSubmitting) {
                    setPlanModalOpen(false);
                  }
                }}
              />
            </label>

            <label className="col" style={{ gap: 5 }}>
              <span className="muted" style={{ fontSize: 12 }}>
                工作类型
              </span>
              <select
                data-testid="home-new-plan-worktype-select"
                value={planWorkTypeId}
                disabled={planSubmitting}
                onChange={(e) => setPlanWorkTypeId(e.target.value)}
              >
                {workTypes.map((wt) => (
                  <option key={wt.id} value={wt.id}>
                    {wt.name}
                  </option>
                ))}
              </select>
            </label>

            {planError && <span className="pill red">{planError}</span>}

            <div className="home-plan-modal-foot">
              <span className="muted mono" style={{ fontSize: 11.5 }}>
                {activeWorkspace ? `工作区：${getWorkspaceDisplayName(activeWorkspace)}` : '工作区：全局'}
              </span>
              <div className="row" style={{ gap: 8 }}>
                <button type="button" disabled={planSubmitting} onClick={() => setPlanModalOpen(false)}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn-amber-solid"
                  data-testid="home-new-plan-submit-btn"
                  disabled={planSubmitting}
                  onClick={() => void handleCreatePlan()}
                >
                  {planSubmitting ? '创建中...' : '创建并进入规划'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
