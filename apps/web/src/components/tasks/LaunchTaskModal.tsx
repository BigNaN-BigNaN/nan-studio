import type {
  AgentCatalogEntry,
  Attachment,
  EngineId,
  PlanId,
  RecoveryPolicy,
  RunId,
  WorkspaceId,
  WorkTypeConfig,
} from '@nan-studio/protocol';
import {
  asAgentId,
  asPlanId,
  asRunId,
  DEFAULT_WORK_EXECUTION_SETTINGS,
  expandDynamicPromptRefs,
  getWorkspaceDisplayName,
  STUDIO_GUIDE_AGENT_ID,
} from '@nan-studio/protocol';
import { useEffect, useMemo, useState } from 'react';
import { useInteraction } from '../../interaction/InteractionContext.js';
import { useStudio } from '../../studio/StudioContext.js';
import { RecoverySettings } from '../canvas/recovery/RecoverySettings.js';
import { instructionAssets } from '../common/InstructionEditor.js';
import { PromptComposer } from '../common/PromptComposer.js';
import { EngineSelect } from '../engines/ModelBadge.js';
import { ModelConfigField, modelPayload } from '../engines/ModelSelect.js';
export type LaunchMode = 'chat' | 'plan';

export interface LaunchTaskModalProps {
  readonly open: boolean;
  readonly initialMode?: LaunchMode;
  readonly initialWorkspaceId?: WorkspaceId | null;
  readonly onClose: () => void;
  readonly onLaunched: (result: { readonly kind: LaunchMode; readonly id: RunId | PlanId }) => void;
  readonly onGoWorkspaces: () => void;
}

export function LaunchTaskModal({
  open,
  initialMode = 'chat',
  initialWorkspaceId,
  onClose,
  onLaunched,
  onGoWorkspaces,
}: LaunchTaskModalProps) {
  const { client, config, engines, activeWorkspaceId, plans, dispatchResult, refreshEngineModels } =
    useStudio();

  const { showToast } = useInteraction();
  const [scoped, setScoped] = useState<typeof config>(null);
  const workspaces = config?.workspaces ?? [];
  const [workspaceId, setWorkspaceId] = useState<string>(
    initialWorkspaceId ?? activeWorkspaceId ?? workspaces[0]?.id ?? '',
  );
  const snapshot = workspaceId && workspaceId !== config?.activeWorkspaceId ? scoped : config;
  const agents: readonly AgentCatalogEntry[] = useMemo(
    () => (snapshot?.agents ?? []).filter((a) => a.status === 'valid'),
    [snapshot],
  );
  const workTypes = useMemo<readonly WorkTypeConfig[]>(
    () =>
      (snapshot?.workTypes ?? [])
        .filter((w) => w.status === 'valid' && w.config)
        .map((w) => w.config as WorkTypeConfig),
    [snapshot],
  );
  const mode = initialMode;
  const heading = mode === 'plan' ? '新建规划' : '新建单聊';
  const [title, setTitle] = useState('');
  const preset = workTypes.find((w) => w.id === 'code-feature') ?? workTypes[0];
  const [recovery, setRecovery] = useState<RecoveryPolicy>();
  // Chat state
  const [agentId, setAgentId] = useState<string>(
    agents.find((a) => a.id !== STUDIO_GUIDE_AGENT_ID)?.id ?? agents[0]?.id ?? STUDIO_GUIDE_AGENT_ID,
  );
  const [engine, setEngine] = useState<EngineId | ''>('');
  const [invalidModel, setInvalidModel] = useState(false);
  const [model, setModel] = useState<import('@nan-studio/protocol').ModelConfig>({});
  const [chatFirstPrompt, setChatFirstPrompt] = useState('');
  const [chatImages, setChatImages] = useState<readonly Attachment[]>([]);
  const [refreshingModels, setRefreshingModels] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!workspaceId || workspaceId === config?.activeWorkspaceId) return;
    let cancelled = false;
    setScoped(null);
    void client
      .getConfigSnapshot(workspaceId as WorkspaceId)
      .then((result) => {
        if (cancelled) return;
        if (!result.ok) {
          setErrorMsg('读取工作区配置失败，请重新选择');
          return;
        }
        setScoped(result.value);
        setAgentId(
          result.value.agents.find((a) => a.status === 'valid' && a.id !== STUDIO_GUIDE_AGENT_ID)?.id ??
            result.value.agents.find((a) => a.status === 'valid')?.id ??
            STUDIO_GUIDE_AGENT_ID,
        );
      })
      .catch(() => {
        if (!cancelled) setErrorMsg('读取工作区失败，请重新选择');
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, config, client]);
  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, submitting]);

  if (!open) return null;

  const selectedAgent = agents.find((a) => a.id === agentId);
  const effectiveEngine =
    engine || selectedAgent?.config?.engine || snapshot?.settings.defaultEngine || 'codex';
  const effectiveEngineMeta = engines.find((e) => e.id === effectiveEngine);
  const effectiveEngineAliases = snapshot?.settings.engines[effectiveEngine]?.aliases;
  const effectiveEngineDefaults = snapshot?.engineDefaults?.[effectiveEngine];

  const handleSubmitChat = async () => {
    if (submitting || invalidModel || !snapshot) return;
    if (!workspaceId) {
      setErrorMsg('请先添加一个本地工作区目录。');
      return;
    }
    const prompt = expandDynamicPromptRefs(chatFirstPrompt.trim(), instructionAssets(snapshot.assets));
    if (!prompt.ok) {
      setErrorMsg(prompt.error.message);
      return;
    }
    const rid = asRunId(`chat-${Date.now().toString(36)}`);
    const cleanTitle = title.trim() || `${selectedAgent?.config?.name ?? agentId} 对话`;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await dispatchResult({
        type: 'run.create',
        runId: rid,
        agentId: asAgentId(agentId),
        workspaceId: workspaceId as WorkspaceId,
        title: cleanTitle,
        ...(engine ? { engine } : {}),
        ...modelPayload(model),
      });
      if (!res.ok) {
        setErrorMsg(`创建对话失败：${res.error.message}`);
        return;
      }
      if (chatFirstPrompt.trim() || chatImages.length > 0) {
        const sent = await dispatchResult({
          type: 'run.send',
          runId: rid,
          text: prompt.value || '请查看附带图片',
          ...(chatImages.length > 0 ? { images: chatImages } : {}),
        });
        if (!sent.ok) {
          showToast(`单聊已创建，首条消息发送失败：${sent.error.message}`);
          onLaunched({ kind: 'chat', id: rid });
          return;
        }
      }
      onClose();
      onLaunched({ kind: 'chat', id: rid });
    } catch {
      setErrorMsg('请求中断，请刷新任务列表后重试');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitPlan = async () => {
    if (submitting || !snapshot) return;
    const cleanTitle = title.trim() || `规划 ${plans.length + 1}`;
    const wt = preset;
    const base = wt?.defaultSettings ?? DEFAULT_WORK_EXECUTION_SETTINGS;
    const ws = workspaces.find((w) => w.id === workspaceId);
    const planSettings = {
      ...base,
      ...(recovery ? { recovery } : {}),
      ...(ws && ws.isolation !== 'worktree' ? { isolation: 'direct' as const } : {}),
      maxConcurrentWorks: ws?.canvas?.maxConcurrentWorks ?? 10,
      maxRelayRounds: ws?.canvas?.maxRelayRounds ?? 20,
      manualDrag: ws?.canvas?.manualDrag ?? base.manualDrag ?? false,
      topologyEditAssist: ws?.canvas?.topologyEditAssist ?? base.topologyEditAssist ?? 'off',
    };
    const cid = asPlanId(`plan-${Date.now().toString(36)}`);
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await dispatchResult({
        type: 'plan.create',
        planId: cid,
        scope: workspaceId
          ? { kind: 'workspace', workspaceId: workspaceId as WorkspaceId }
          : { kind: 'global' },
        title: cleanTitle,
        goal: cleanTitle,
        workTypeId: wt?.id ?? 'code-feature',
        settings: planSettings,
        branchAssist: planSettings.branchAssist,
        joinAssist: planSettings.joinAssist,
        ...(workspaceId ? { defaultWorkspaceId: workspaceId as WorkspaceId } : {}),
      });
      if (!res.ok) {
        setErrorMsg(`创建规划失败：${res.error.message}`);
        return;
      }
      onClose();
      onLaunched({ kind: 'plan', id: cid });
    } catch {
      setErrorMsg('请求中断，请刷新任务列表后重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" data-testid="launch-task-modal">
      <button
        type="button"
        disabled={submitting}
        className="modal-scrim-btn"
        aria-label="关闭新建弹窗"
        onClick={onClose}
      />
      <div
        className="card col launch-task-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={heading}
        style={{ width: 'min(620px, 94vw)', maxHeight: '88vh', overflow: 'auto', gap: 12, zIndex: 1 }}
      >
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span className="section-title" style={{ fontSize: 16 }}>
            {heading}
          </span>
        </div>

        {workspaces.length === 0 ? (
          <div className="notice-banner warn" data-testid="launch-no-workspace-banner">
            <span>尚未添加本地工作区，请先初始化一个工作区目录。</span>
            <button
              type="button"
              className="btn-amber-outline"
              onClick={() => {
                onClose();
                onGoWorkspaces();
              }}
            >
              前往工作区设置
            </button>
          </div>
        ) : (
          <div className="grid-2" style={{ gap: 10 }}>
            <label className="col" style={{ gap: 4 }}>
              <span className="muted">工作区</span>
              <select
                data-testid="launch-workspace-select"
                value={workspaceId}
                onChange={(e) => {
                  setScoped(null);
                  setWorkspaceId(e.target.value);
                  setModel({});
                  setEngine('');
                  setAgentId(
                    config?.agents.find((a) => a.status === 'valid' && a.id !== STUDIO_GUIDE_AGENT_ID)?.id ??
                      config?.agents.find((a) => a.status === 'valid')?.id ??
                      STUDIO_GUIDE_AGENT_ID,
                  );
                  setErrorMsg(null);
                }}
              >
                {workspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {getWorkspaceDisplayName(w)} ({w.id})
                  </option>
                ))}
              </select>
            </label>
            <label className="col" style={{ gap: 4 }}>
              <span className="muted">标题（可选）</span>
              <input
                data-testid="launch-title-input"
                placeholder="留空将自动生成标题"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>
          </div>
        )}

        {mode === 'plan' && (
          <RecoverySettings policy={recovery ?? preset?.defaultSettings.recovery} onChange={setRecovery} />
        )}
        {mode === 'chat' && workspaces.length > 0 && (
          <div className="col" style={{ gap: 10 }} data-testid="launch-panel-chat">
            <div className="col" style={{ gap: 10 }}>
              <label className="col" style={{ gap: 4 }}>
                <span className="muted">智能体</span>
                <EngineSelect engine={selectedAgent?.config?.engine}>
                  <select
                    data-testid="launch-chat-agent-select"
                    value={agentId}
                    onChange={(e) => {
                      setAgentId(e.target.value);
                      setModel({});
                    }}
                  >
                    {agents.length === 0 && <option value={STUDIO_GUIDE_AGENT_ID}>Studio 配置与答疑</option>}
                    {agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.config?.name ?? a.id} ({a.config?.engine ?? '跟随默认'})
                      </option>
                    ))}
                  </select>
                </EngineSelect>
              </label>
            </div>
            <div className="col" style={{ gap: 4 }}>
              <span className="muted">引擎与模型（可选覆写）</span>
              <ModelConfigField
                engineId={effectiveEngine}
                engineSelect={
                  <select
                    aria-label="执行引擎（可选覆写）"
                    data-testid="launch-chat-engine-select"
                    value={engine}
                    onChange={(e) => {
                      setEngine(e.target.value as EngineId | '');
                      setModel({});
                    }}
                  >
                    <option value="">跟随智能体默认</option>
                    {engines.map((eng) => (
                      <option key={eng.id} value={eng.id}>
                        {eng.id} {eng.available ? '（可用）' : '（未就绪）'}
                      </option>
                    ))}
                  </select>
                }
                onInvalidChange={setInvalidModel}
                agentRef={agentId}
                testId="launch-chat-model-input"
                {...(effectiveEngineMeta ? { engineMeta: effectiveEngineMeta } : {})}
                {...(effectiveEngineAliases ? { aliases: effectiveEngineAliases } : {})}
                {...(effectiveEngineDefaults ? { configuredDefault: effectiveEngineDefaults } : {})}
                value={model}
                onChange={setModel}
                refreshing={refreshingModels}
                onRefreshModels={() => {
                  setRefreshingModels(true);
                  void refreshEngineModels(effectiveEngine).finally(() => setRefreshingModels(false));
                }}
              />
            </div>

            <div className="col" style={{ gap: 4 }}>
              <span className="muted">首条消息（可选，留空直接进入对话台）</span>
              <PromptComposer
                instructions={snapshot?.assets ?? []}
                variant="compact"
                rows={2}
                showSubmitButton={false}
                testId="launch-chat-prompt-input"
                placeholder="输入你想讨论或处理的问题..."
                value={chatFirstPrompt}
                onChange={setChatFirstPrompt}
                attachments={chatImages}
                onChangeAttachments={setChatImages}
                allowImages={effectiveEngineMeta?.capabilities.images !== 'none'}
              />
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="notice-banner error" data-testid="launch-error-banner">
            {errorMsg}
          </div>
        )}

        <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button
            type="button"
            className="btn-amber-solid"
            data-testid="launch-submit-btn"
            disabled={
              !snapshot || submitting || (mode === 'chat' && (invalidModel || !workspaceId || !selectedAgent))
            }
            onClick={() => {
              if (mode === 'chat') void handleSubmitChat();
              else void handleSubmitPlan();
            }}
          >
            {submitting ? '创建中...' : mode === 'chat' ? '创建单聊' : '创建规划'}
          </button>
        </div>
      </div>
    </div>
  );
}
