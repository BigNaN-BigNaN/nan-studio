import type {
  AgentId,
  Attachment,
  EngineId,
  FlowDocument,
  JsonValue,
  WorkExecutionSettings,
  WorkspaceId,
  WorkTypeConfig,
} from '@nan-studio/protocol';
import {
  asAgentId,
  asCaseId,
  asRunId,
  asWorkId,
  DEFAULT_WORK_EXECUTION_SETTINGS,
  getWorkspaceDisplayName,
} from '@nan-studio/protocol';
import { useEffect, useMemo, useState } from 'react';
import { PromptComposer } from '../components/common/PromptComposer.js';
import { createBlankLiteFlow, parseFlowDocumentSafe } from '../components/flows/flowGraphLayout.js';
import { useStudio } from '../studio/StudioContext.js';
import { buildUnifiedTaskItems, type UnifiedTaskItem } from '../studio/taskSidebarModel.js';

type HomeLaunchMode = 'chat' | 'work' | 'case';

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
  } = useStudio();

  const workspaces = config?.workspaces ?? [];
  const agents = useMemo(() => (config?.agents ?? []).filter((a) => a.status === 'valid'), [config]);
  const workTypes = useMemo<readonly WorkTypeConfig[]>(
    () =>
      (config?.workTypes ?? [])
        .filter((w) => w.status === 'valid' && w.config)
        .map((w) => w.config as WorkTypeConfig),
    [config],
  );
  const flows = useMemo(
    () =>
      (config?.flows ?? []).map((f) => ({
        entry: f,
        doc: parseFlowDocumentSafe(f.rawJson),
      })),
    [config],
  );

  const [mode, setMode] = useState<HomeLaunchMode>('chat');
  const [promptText, setPromptText] = useState('');
  const [attachments, setAttachments] = useState<readonly Attachment[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string>('researcher');
  const [selectedEngine, setSelectedEngine] = useState<EngineId | ''>('');
  const [selectedFlowId, setSelectedFlowId] = useState<string>('');
  const [selectedWorkTypeId, setSelectedWorkTypeId] = useState<string>('code-feature');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (agents.length > 0 && !agents.some((a) => a.id === selectedAgentId)) {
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

  const selectedAgent = agents.find((a) => a.id === selectedAgentId);
  const effectiveEngine = (selectedEngine || selectedAgent?.config?.engine || 'codex') as EngineId;
  const effectiveEngineMeta = engines.find((e) => e.id === effectiveEngine);

  const allItems = useMemo(
    () =>
      [...buildUnifiedTaskItems({ cases, works, runs, inbox, leases })].sort(
        (a, b) => b.sortTimestamp - a.sortTimestamp,
      ),
    [cases, works, runs, inbox, leases],
  );

  const waitingItems = useMemo(() => allItems.filter((item) => item.bucket === 'waiting'), [allItems]);
  const recentItems = useMemo(() => allItems.slice(0, 6), [allItems]);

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
          agentId: asAgentId(selectedAgentId) as AgentId,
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

      if (mode === 'work') {
        const flowDoc: FlowDocument | null = selectedFlowId
          ? (flows.find((f) => f.entry.id === selectedFlowId)?.doc ?? null)
          : null;
        const cleanTitle = (cleanText || flowDoc?.name || '轻度流任务').slice(0, 48);
        const cleanGoal = cleanText || cleanTitle;
        const workId = asWorkId(`work-${Date.now().toString(36)}`);
        const fallbackDoc = createBlankLiteFlow(
          `inline-${Date.now().toString(36)}`,
          cleanTitle,
          selectedAgentId,
        );
        const source = flowDoc
          ? ({ kind: 'template', ref: flowDoc.id } as const)
          : ({ kind: 'document', document: fallbackDoc } as const);
        const input: Record<string, JsonValue> = {
          goal: cleanGoal,
          ...(attachments.length > 0 ? { attachments: attachments as unknown as JsonValue } : {}),
        };

        const createRes = await dispatchResult({
          type: 'work.create',
          workId,
          title: cleanTitle,
          goal: cleanGoal,
          workspaceId: effectiveWsId as WorkspaceId,
          source,
          input,
        });
        if (!createRes.ok) {
          setErrorMsg(`创建轻度流失败：${createRes.error.message}`);
          return;
        }
        const startRes = await dispatchResult({ type: 'work.start', workId });
        if (!startRes.ok) {
          setErrorMsg(`启动轻度流失败：${startRes.error.message}`);
          return;
        }
        setPromptText('');
        setAttachments([]);
        openWork(workId);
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

        <section className="home-composer-section" data-testid="quick-chat-card">
          <PromptComposer
            variant="hero"
            value={promptText}
            onChange={setPromptText}
            attachments={attachments}
            onChangeAttachments={setAttachments}
            onSubmit={handleSubmit}
            rows={3}
            disabled={busy}
            submitting={busy}
            testId="quick-chat-input"
            submitTestId="quick-chat-send-btn"
            {...(mode === 'chat' && effectiveEngineMeta?.capabilities.images === 'none'
              ? { imageCapabilityNote: '当前引擎暂不支持图片' }
              : {})}
            placeholder={
              mode === 'chat'
                ? '想让智能体做什么？支持 Ctrl+V 粘贴或拖拽图片（Ctrl+Enter 发送）...'
                : mode === 'work'
                  ? '描述本次轻度流目标，可附带截图作为输入参考（Ctrl+Enter 启动）...'
                  : '描述多分支规划目标，可附带截图由助理自动拆解（Ctrl+Enter 创建）...'
            }
            submitLabel={
              busy
                ? '处理中...'
                : mode === 'chat'
                  ? '开始对话'
                  : mode === 'work'
                    ? '启动轻度流'
                    : '创建规划图'
            }
            topSlot={
              <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <div className="ns-seg-bar" role="tablist" aria-label="启动模式">
                  {(
                    [
                      ['chat', '💬 对话'],
                      ['work', '⚡ 轻度流'],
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
                  Ctrl+Enter 发送 · Enter 换行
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
                      value={selectedAgentId}
                      onChange={(e) => setSelectedAgentId(e.target.value)}
                    >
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
                      <option value="">默认引擎 ({selectedAgent?.config?.engine ?? 'codex'})</option>
                      {engines.map((eng) => (
                        <option key={eng.id} value={eng.id}>
                          {eng.id}
                        </option>
                      ))}
                    </select>
                  </>
                )}

                {mode === 'work' && (
                  <select
                    aria-label="选择轻度流模板"
                    data-testid="home-work-flow-select"
                    value={selectedFlowId}
                    onChange={(e) => setSelectedFlowId(e.target.value)}
                  >
                    <option value="">快速流程（执行 → 验收）</option>
                    {flows.map((f) => (
                      <option key={f.entry.id} value={f.entry.id}>
                        {f.doc?.name ?? f.entry.id}
                      </option>
                    ))}
                  </select>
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
            <div className="home-attention-label">
              <span className="pill ask">{waitingItems.length} 项待处理</span>
            </div>
            <div className="home-attention-items">
              {waitingItems.slice(0, 4).map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className="home-attention-chip"
                  onClick={() => openTaskItem(item)}
                >
                  <span>{KIND_ICON[item.kind]}</span>
                  <span className="home-attention-chip-title">{item.title}</span>
                  <span className="muted">· {item.statusLabel}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        <section className="home-recent-section" data-testid="home-recent-section">
          <div className="home-recent-head">
            <span className="section-title">最近任务</span>
            <button
              type="button"
              className="home-view-all-btn"
              data-testid="home-view-all-btn"
              onClick={() => setView('work')}
            >
              全部任务 →
            </button>
          </div>

          {recentItems.length === 0 ? (
            <div className="home-recent-empty muted">
              暂无历史任务，直接在上方输入框发起第一条对话或流程吧。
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
                    <span className="home-recent-icon" title={KIND_LABEL[item.kind]}>
                      {KIND_ICON[item.kind]}
                    </span>
                    <span className="home-recent-title">{item.title}</span>
                    <span className="home-recent-ws muted">{wsLabel}</span>
                    <span className={`ns-task-status-pill bucket-${item.bucket}`}>{item.statusLabel}</span>
                    <span className="home-recent-time muted">{formatRelativeTime(item.sortTimestamp)}</span>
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
