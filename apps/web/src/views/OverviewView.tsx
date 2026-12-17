import type {
  AgentId,
  Attachment,
  EngineId,
  WorkExecutionSettings,
  WorkspaceId,
  WorkTypeConfig,
} from '@nan-studio/protocol';
import {
  ASSISTANT_AGENT_ID,
  asCaseId,
  asRunId,
  DEFAULT_WORK_EXECUTION_SETTINGS,
  getWorkspaceDisplayName,
} from '@nan-studio/protocol';
import { useEffect, useMemo, useState } from 'react';
import { PromptComposer } from '../components/common/PromptComposer.js';
import { useInteraction } from '../interaction/InteractionContext.js';
import { useStudio } from '../studio/StudioContext.js';
import { buildUnifiedTaskItems, type UnifiedTaskItem } from '../studio/taskSidebarModel.js';

type HomeLaunchMode = 'chat' | 'case';
type RecentKindFilter = 'all' | UnifiedTaskItem['kind'];
type RecentStatusFilter = 'all' | 'waiting' | 'active';

const KIND_ICON: Readonly<Record<UnifiedTaskItem['kind'], string>> = {
  case: '🗺',
  work: '⚡',
  chat: '💬',
};

const KIND_LABEL: Readonly<Record<UnifiedTaskItem['kind'], string>> = {
  case: '规划图',
  work: '轻度流',
  chat: '对话',
};

const RECENT_KIND_OPTIONS: readonly { readonly id: RecentKindFilter; readonly label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'chat', label: '对话' },
  { id: 'case', label: '规划图' },
  { id: 'work', label: '轻度流' },
];

const RECENT_STATUS_OPTIONS: readonly { readonly id: RecentStatusFilter; readonly label: string }[] = [
  { id: 'all', label: '全部状态' },
  { id: 'waiting', label: '待处理' },
  { id: 'active', label: '进行中' },
];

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
    engines,
    works,
    runs,
    leases,
    cases,
    inbox,
    activeWorkspaceId,
    selectWorkspace,
    dispatchResult,
    openChatRun,
    openWork,
    openCase,
    setView,
    setSettingsSubTab,
  } = useStudio();
  const { isMac } = useInteraction();

  const workspaces = config?.workspaces ?? [];
  const agents = useMemo(() => (config?.agents ?? []).filter((a) => a.status === 'valid'), [config]);
  const workTypes = useMemo<readonly WorkTypeConfig[]>(
    () =>
      (config?.workTypes ?? [])
        .filter((w) => w.status === 'valid' && w.config)
        .map((w) => w.config as WorkTypeConfig),
    [config],
  );
  const [mode, setMode] = useState<HomeLaunchMode>('chat');
  const [promptText, setPromptText] = useState('');
  const [attachments, setAttachments] = useState<readonly Attachment[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string>(ASSISTANT_AGENT_ID);
  const [selectedEngine, setSelectedEngine] = useState<EngineId | ''>('');
  const [selectedWorkTypeId, setSelectedWorkTypeId] = useState<string>('code-feature');
  const [recentKindFilter, setRecentKindFilter] = useState<RecentKindFilter>('all');
  const [recentStatusFilter, setRecentStatusFilter] = useState<RecentStatusFilter>('all');
  const [onlyActiveWs, setOnlyActiveWs] = useState(false);
  const [showAllWaiting, setShowAllWaiting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (agents.length === 0) {
      if (selectedAgentId !== ASSISTANT_AGENT_ID) {
        setSelectedAgentId(ASSISTANT_AGENT_ID);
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

  const effectiveWsId = (activeWorkspaceId ?? workspaces[0]?.id ?? '') as WorkspaceId | '';
  const wsMap = useMemo(() => new Map(workspaces.map((w) => [w.id, w])), [workspaces]);

  const resolvedAgentId = (
    agents.some((a) => a.id === selectedAgentId) ? selectedAgentId : (agents[0]?.id ?? ASSISTANT_AGENT_ID)
  ) as AgentId;
  const selectedAgent = agents.find((a) => a.id === resolvedAgentId);
  const assistantDisplayName = config?.settings.assistant?.name?.trim() || '统筹助理';
  const defaultEngineForAgent = (
    resolvedAgentId === ASSISTANT_AGENT_ID
      ? (config?.settings.assistant?.engine ?? config?.settings.defaultEngine ?? 'codex')
      : (selectedAgent?.config?.engine ?? config?.settings.defaultEngine ?? 'codex')
  ) as EngineId;
  const effectiveEngine = (selectedEngine || defaultEngineForAgent) as EngineId;
  const effectiveEngineMeta = engines.find((e) => e.id === effectiveEngine);
  const readyEnginesCount = useMemo(() => engines.filter((e) => e.available).length, [engines]);

  const allItems = useMemo(
    () =>
      [...buildUnifiedTaskItems({ cases, works, runs, inbox, leases })].sort(
        (a, b) => b.sortTimestamp - a.sortTimestamp,
      ),
    [cases, works, runs, inbox, leases],
  );

  const waitingItems = useMemo(() => allItems.filter((item) => item.bucket === 'waiting'), [allItems]);
  const activeCount = useMemo(() => allItems.filter((item) => item.bucket === 'active').length, [allItems]);

  const scopedItems = useMemo(
    () =>
      onlyActiveWs && effectiveWsId
        ? allItems.filter((item) => item.workspaceId === effectiveWsId)
        : allItems,
    [allItems, onlyActiveWs, effectiveWsId],
  );

  const statusFilteredItems = useMemo(() => {
    if (recentStatusFilter === 'waiting') {
      return scopedItems.filter((item) => item.bucket === 'waiting');
    }
    if (recentStatusFilter === 'active') {
      return scopedItems.filter((item) => item.bucket === 'active');
    }
    return scopedItems;
  }, [scopedItems, recentStatusFilter]);

  const kindFilterCounts = useMemo<Readonly<Record<RecentKindFilter, number>>>(() => {
    let chat = 0;
    let caseCount = 0;
    let work = 0;
    for (const item of statusFilteredItems) {
      if (item.kind === 'chat') chat += 1;
      else if (item.kind === 'case') caseCount += 1;
      else work += 1;
    }
    return {
      all: statusFilteredItems.length,
      chat,
      case: caseCount,
      work,
    };
  }, [statusFilteredItems]);

  const recentItems = useMemo(
    () =>
      (recentKindFilter === 'all'
        ? statusFilteredItems
        : statusFilteredItems.filter((item) => item.kind === recentKindFilter)
      ).slice(0, 8),
    [statusFilteredItems, recentKindFilter],
  );

  const hasActiveFilters = recentKindFilter !== 'all' || recentStatusFilter !== 'all' || onlyActiveWs;
  const needsWorkspaceForMode = mode !== 'case' && !effectiveWsId;
  const sendShortcutLabel = isMac ? '⌘+Enter' : 'Ctrl+Enter';
  const visibleWaitingItems = showAllWaiting ? waitingItems : waitingItems.slice(0, 4);

  const openTaskItem = (item: UnifiedTaskItem) => {
    if (item.kind === 'case') openCase(item.id);
    else if (item.kind === 'work') openWork(item.id);
    else openChatRun(item.id);
  };

  const handleSubmit = async () => {
    const cleanText = promptText.trim();
    if (!cleanText && attachments.length === 0) return;
    if (mode !== 'case' && !effectiveWsId) {
      setErrorMsg('请先前往「设置 → 工作区」添加并初始化一个本地目录。');
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    try {
      if (mode === 'chat') {
        const rid = asRunId(`chat-${Date.now().toString(36)}`);
        const titleSource = cleanText || attachments[0]?.name || '图片对话';
        const createRes = await dispatchResult({
          type: 'run.create',
          runId: rid,
          agentId: resolvedAgentId,
          workspaceId: effectiveWsId as WorkspaceId,
          title: titleSource.slice(0, 48),
          ...(selectedEngine ? { engine: selectedEngine } : {}),
        });
        if (!createRes.ok) {
          setErrorMsg(`创建对话失败：${createRes.error.message}`);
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

      const wt = workTypes.find((w) => w.id === selectedWorkTypeId) ?? workTypes[0];
      const ws = workspaces.find((w) => w.id === effectiveWsId);
      const baseSettings = wt?.defaultSettings ?? DEFAULT_WORK_EXECUTION_SETTINGS;
      const settings: WorkExecutionSettings = {
        ...baseSettings,
        manualDrag: ws?.canvas?.manualDrag ?? baseSettings.manualDrag ?? false,
        topologyEditAssist: ws?.canvas?.topologyEditAssist ?? baseSettings.topologyEditAssist ?? 'off',
      };
      const cid = asCaseId(`case-${Date.now().toString(36)}`);
      const cleanTitle = (cleanText || `规划图 ${cases.length + 1}`).slice(0, 48);
      const cleanGoal = cleanText || cleanTitle;

      const createRes = await dispatchResult({
        type: 'case.create',
        caseId: cid,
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
        setErrorMsg(`创建规划图失败：${createRes.error.message}`);
        return;
      }
      if (cleanText || attachments.length > 0) {
        await dispatchResult({
          type: 'assistant.chat',
          caseId: cid,
          text: cleanText || '请结合附带图片拆解规划',
          ...(attachments.length > 0 ? { images: attachments } : {}),
        });
      }
      setPromptText('');
      setAttachments([]);
      openCase(cid);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="home-view" data-testid="desk-view">
      <div className="home-container">
        <header className="home-header">
          <div className="col" style={{ gap: 2 }}>
            <h1 className="home-title">工作台</h1>
            <span className="muted" style={{ fontSize: 12.5 }}>
              输入目标、粘贴截图或直接续接手头任务
            </span>
          </div>

          {workspaces.length > 0 ? (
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
        </header>

        {/* Compact overview metrics strip (AC-2) */}
        <div className="home-metrics-strip" data-testid="home-metrics-strip">
          <span className={`home-metric-item ${waitingItems.length > 0 ? 'is-wait' : ''}`}>
            <span className="home-metric-label">待处理</span>
            <strong className="home-metric-value">{waitingItems.length}</strong>
          </span>
          <span className="home-metric-sep" aria-hidden="true" />
          <span className={`home-metric-item ${activeCount > 0 ? 'is-active' : ''}`}>
            <span className="home-metric-label">进行中</span>
            <strong className="home-metric-value">{activeCount}</strong>
          </span>
          <span className="home-metric-sep" aria-hidden="true" />
          <button
            type="button"
            className="home-metric-link"
            title="前往智能体中心管理智能体与资产"
            onClick={() => setView('agents')}
          >
            <span className="home-metric-label">智能体</span>
            <strong className="home-metric-value">
              {agents.length > 0 ? `${agents.length} 个` : '内置助理'}
            </strong>
          </button>
          <span className="home-metric-sep" aria-hidden="true" />
          <button
            type="button"
            className="home-metric-link"
            title="前往设置检查执行引擎状态"
            onClick={() => {
              setSettingsSubTab('engines');
              setView('settings');
            }}
          >
            <span className="home-metric-label">可用引擎</span>
            <strong className="home-metric-value">
              {engines.length > 0 ? `${readyEnginesCount}/${engines.length}` : '待检测'}
            </strong>
          </button>
        </div>

        <section className="home-composer-section" data-testid="quick-chat-card">
          {needsWorkspaceForMode && (
            <div className="notice-banner warn home-readiness-banner" data-testid="home-readiness-banner">
              <span>尚未配置本地工作区，请先添加并初始化目录后再发起对话。</span>
              <button type="button" className="btn-amber-outline" onClick={() => setView('workspaces')}>
                前往配置工作区
              </button>
            </div>
          )}

          <PromptComposer
            variant="hero"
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
            placeholder={
              mode === 'chat'
                ? '想让智能体做什么？支持粘贴或拖拽图片...'
                : '描述多分支规划目标，可附带截图由助理自动拆解...'
            }
            submitLabel={busy ? '处理中...' : mode === 'chat' ? '开始对话' : '创建规划图'}
            topSlot={
              <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <div className="ns-seg-bar" role="tablist" aria-label="启动模式">
                  {(
                    [
                      ['chat', '💬 对话'],
                      ['case', '🗺 规划图'],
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
                </div>
                <span className="muted" style={{ fontSize: 11.5 }}>
                  {sendShortcutLabel} 发送 · Enter 换行
                </span>
              </div>
            }
            leftSlot={
              <div className="home-composer-controls">
                {mode === 'chat' && (
                  <>
                    <select
                      aria-label="选择智能体"
                      data-testid="home-chat-agent-select"
                      value={resolvedAgentId}
                      onChange={(e) => setSelectedAgentId(e.target.value)}
                    >
                      {agents.length === 0 && (
                        <option value={ASSISTANT_AGENT_ID}>{assistantDisplayName}（内置）</option>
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
                      onChange={(e) => setSelectedEngine(e.target.value as EngineId | '')}
                    >
                      <option value="">默认引擎（{defaultEngineForAgent}）</option>
                      {engines.map((eng) => (
                        <option key={eng.id} value={eng.id}>
                          {eng.id}（{eng.available ? '已就绪' : '未就绪'}）
                        </option>
                      ))}
                    </select>
                  </>
                )}

                {mode === 'case' && (
                  <select
                    aria-label="选择工作类型"
                    data-testid="home-case-worktype-select"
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
              </div>
            }
          />

          {errorMsg && (
            <div className="notice-banner error" data-testid="home-error-banner">
              {errorMsg}
            </div>
          )}
        </section>

        {waitingItems.length > 0 && (
          <section className="home-attention-strip" data-testid="home-attention-strip">
            <div className="home-attention-head">
              <div className="home-attention-label">
                <span className="home-attention-dot" aria-hidden="true" />
                <span className="home-attention-title">待处理事项</span>
                <span className="pill wait">{waitingItems.length} 项</span>
              </div>
              {waitingItems.length > 4 && (
                <div className="row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="home-view-all-btn"
                    data-testid="home-attention-more-btn"
                    onClick={() => setShowAllWaiting((prev) => !prev)}
                  >
                    {showAllWaiting ? '收起' : `+${waitingItems.length - 4} 项`}
                  </button>
                  <button
                    type="button"
                    className="home-view-all-btn"
                    data-testid="home-attention-all-btn"
                    onClick={() => setView('work')}
                  >
                    去工作区查看 →
                  </button>
                </div>
              )}
            </div>
            <div className="home-attention-items">
              {visibleWaitingItems.map((item) => {
                const ws = item.workspaceId ? wsMap.get(item.workspaceId) : undefined;
                const wsLabel = ws ? getWorkspaceDisplayName(ws) : '全局';
                const detailText =
                  item.attentionText && item.attentionText !== item.statusLabel
                    ? item.attentionText
                    : wsLabel;
                const fullTitle = [item.title, item.attentionText, wsLabel].filter(Boolean).join(' · ');
                return (
                  <button
                    key={item.key}
                    type="button"
                    className="home-attention-item"
                    data-testid={`home-attention-${item.kind}-${item.id}`}
                    title={fullTitle}
                    onClick={() => openTaskItem(item)}
                  >
                    <span className="home-kind-badge">
                      <span aria-hidden="true">{KIND_ICON[item.kind]}</span>
                      <span>{KIND_LABEL[item.kind]}</span>
                    </span>
                    <span className="home-attention-item-main">
                      <span className="home-attention-item-title">{item.title}</span>
                      {detailText && <span className="home-attention-item-detail muted">{detailText}</span>}
                    </span>
                    <span className="home-attention-item-meta">
                      <span className="ns-task-status-pill bucket-waiting">{item.statusLabel}</span>
                      <span
                        className="home-recent-time muted"
                        title={formatFullLocalTime(item.sortTimestamp)}
                      >
                        {formatRelativeTime(item.sortTimestamp)}
                      </span>
                      <span className="home-attention-arrow" aria-hidden="true">
                        →
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        <section className="home-recent-section" data-testid="home-recent-section">
          <div className="home-recent-head">
            <div className="home-recent-title-row">
              <span className="section-title">最近任务</span>
              {allItems.length > 0 && <span className="home-count-badge">{allItems.length}</span>}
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

          {allItems.length > 0 && (
            <div className="home-recent-toolbar">
              <div className="ns-seg-bar home-recent-filters" role="tablist" aria-label="筛选最近任务类型">
                {RECENT_KIND_OPTIONS.map((opt) => {
                  const count = kindFilterCounts[opt.id];
                  const active = recentKindFilter === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      data-testid={`home-recent-filter-${opt.id}`}
                      className={`ns-seg-btn home-filter-btn ${active ? 'active' : ''}`}
                      onClick={() => setRecentKindFilter(opt.id)}
                    >
                      <span>{opt.label}</span>
                      <span className="home-filter-count">{count}</span>
                    </button>
                  );
                })}
              </div>

              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <div className="ns-seg-bar" role="tablist" aria-label="筛选最近任务状态">
                  {RECENT_STATUS_OPTIONS.map((opt) => {
                    const active = recentStatusFilter === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        data-testid={`home-recent-status-${opt.id}`}
                        className={`ns-seg-btn ${active ? 'active' : ''}`}
                        onClick={() => setRecentStatusFilter(opt.id)}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                {workspaces.length > 1 && effectiveWsId && (
                  <button
                    type="button"
                    aria-pressed={onlyActiveWs}
                    data-testid="home-recent-ws-toggle"
                    className={`home-ws-filter-btn ${onlyActiveWs ? 'active' : ''}`}
                    onClick={() => setOnlyActiveWs((prev) => !prev)}
                  >
                    仅当前工作区
                  </button>
                )}
              </div>
            </div>
          )}

          {allItems.length === 0 ? (
            <div className="home-recent-empty muted">
              暂无历史任务，直接在上方输入框发起第一条对话或规划图吧。
            </div>
          ) : recentItems.length === 0 ? (
            <div className="home-recent-empty muted">
              <span>当前筛选条件下暂无任务</span>
              {hasActiveFilters && (
                <button
                  type="button"
                  className="home-view-all-btn"
                  data-testid="home-recent-reset-filter-btn"
                  onClick={() => {
                    setRecentKindFilter('all');
                    setRecentStatusFilter('all');
                    setOnlyActiveWs(false);
                  }}
                >
                  重置筛选
                </button>
              )}
            </div>
          ) : (
            <div className="home-recent-list">
              {recentItems.map((item) => {
                const ws = item.workspaceId ? wsMap.get(item.workspaceId) : undefined;
                const wsLabel = ws ? getWorkspaceDisplayName(ws) : '全局';
                return (
                  <button
                    key={item.key}
                    type="button"
                    className="home-recent-row"
                    data-testid={`home-recent-${item.kind}-${item.id}`}
                    onClick={() => openTaskItem(item)}
                  >
                    <span className="home-kind-badge">
                      <span aria-hidden="true">{KIND_ICON[item.kind]}</span>
                      <span>{KIND_LABEL[item.kind]}</span>
                    </span>
                    <span className="home-recent-title">{item.title}</span>
                    <span className="home-recent-ws" title={wsLabel}>
                      {wsLabel}
                    </span>
                    <span className={`ns-task-status-pill bucket-${item.bucket}`}>{item.statusLabel}</span>
                    <span className="home-recent-time muted" title={formatFullLocalTime(item.sortTimestamp)}>
                      {formatRelativeTime(item.sortTimestamp)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
