import type {
  AgentCatalogEntry,
  EngineId,
  EngineStatus,
  ResolvedEngineDefaults,
  SettingsConfig,
  WorkspaceConfig,
} from '@nan-studio/protocol';
import { getWorkspaceDisplayName } from '@nan-studio/protocol';
import { useEffect, useRef, useState } from 'react';
import { ModelConfigField } from '../ModelSelect.js';
import type { ChatLaunchDraft } from './agentWorkbenchState.js';

export interface AgentChatLauncherProps {
  readonly agent: AgentCatalogEntry;
  readonly targetAgent?: AgentCatalogEntry;
  readonly workspaces: readonly WorkspaceConfig[];
  readonly resolvedWorkspaceId: string;
  readonly targetWorkspaceStatus: 'checking' | 'ok' | 'missing' | 'invalid';
  readonly targetWorkspaceDiagnostic?: string;
  readonly engines: readonly EngineStatus[];
  readonly settings: SettingsConfig;
  readonly engineDefaults?: Readonly<Record<EngineId, ResolvedEngineDefaults>>;
  readonly tempLaunch: ChatLaunchDraft;
  readonly busy: boolean;
  readonly refreshingModels: boolean;
  readonly onToggleOpen: (open?: boolean) => void;
  readonly onChangeWorkspace: (workspaceId: string) => void;
  readonly onChangeEngine: (engine: EngineId | '') => void;
  readonly onChangeModel: (model: import('@nan-studio/protocol').ModelConfig) => void;
  readonly onRefreshModels: (engine: EngineId) => void;
  readonly onLaunchDefault: () => void;
  readonly onLaunchTemporary: () => void;
}

export function AgentChatLauncher({
  agent,
  targetAgent,
  workspaces,
  resolvedWorkspaceId,
  targetWorkspaceStatus,
  targetWorkspaceDiagnostic,
  engines,
  settings,
  engineDefaults,
  tempLaunch,
  busy,
  refreshingModels,
  onToggleOpen,
  onChangeWorkspace,
  onChangeEngine,
  onChangeModel,
  onRefreshModels,
  onLaunchDefault,
  onLaunchTemporary,
}: AgentChatLauncherProps) {
  const [invalidModel, setInvalidModel] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!tempLaunch.open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        onToggleOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onToggleOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [tempLaunch.open, onToggleOpen]);

  const resolvedTempAgent = targetAgent ?? agent;
  const effectiveEngine = (tempLaunch.engine || resolvedTempAgent.config?.engine || 'codex') as EngineId;
  const effectiveEngineMeta = engines.find((e) => e.id === effectiveEngine);
  const effectiveEngineAliases = settings.engines[effectiveEngine]?.aliases;
  const effectiveEngineDefaults = engineDefaults?.[effectiveEngine];
  const tempWsId = tempLaunch.workspaceId || resolvedWorkspaceId;

  return (
    <div ref={rootRef} className="agent-launch-split">
      <div className="agent-launch-group">
        <button
          type="button"
          className="btn-amber-solid agent-launch-primary"
          data-testid="agent-start-chat-btn"
          disabled={busy || agent.status !== 'valid'}
          onClick={onLaunchDefault}
        >
          {busy ? '创建中…' : '发起对话'}
        </button>
        <button
          type="button"
          className="btn-amber-solid agent-launch-caret"
          data-testid="agent-chat-options-btn"
          aria-label="临时调整发起配置"
          aria-expanded={tempLaunch.open}
          disabled={busy}
          onClick={() => onToggleOpen()}
        >
          ▾
        </button>
      </div>

      {tempLaunch.open && (
        <div
          className="card agent-launch-popover col"
          data-testid="agent-chat-options-popover"
          role="dialog"
          aria-label="临时调整发起配置"
        >
          <strong style={{ fontSize: 13 }}>本次对话临时调整</strong>
          <span className="muted" style={{ fontSize: 12 }}>
            仅作用于本次会话，不会修改智能体已保存配置。
          </span>

          <label className="col" style={{ gap: 4 }}>
            <span className="muted">目标工作区</span>
            <select
              data-testid="agent-chat-workspace-select"
              value={tempWsId}
              onChange={(e) => onChangeWorkspace(e.target.value)}
            >
              {workspaces.length === 0 && <option value="">尚未配置工作区</option>}
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  工作区：{getWorkspaceDisplayName(w)}
                </option>
              ))}
            </select>
          </label>

          {targetWorkspaceStatus === 'checking' && (
            <div className="muted" data-testid="agent-temp-workspace-checking" style={{ fontSize: 12 }}>
              正在校验目标工作区配置…
            </div>
          )}

          {(targetWorkspaceStatus === 'missing' || targetWorkspaceStatus === 'invalid') && (
            <div className="notice-banner error" data-testid="agent-temp-workspace-error">
              {targetWorkspaceStatus === 'missing'
                ? '目标工作区未定义该智能体，无法发起对话。'
                : `目标工作区中的该智能体配置异常：${targetWorkspaceDiagnostic ?? '请检查配置'}`}
            </div>
          )}

          <label className="col" style={{ gap: 4 }}>
            <span className="muted">临时引擎</span>
            <select
              data-testid="agent-chat-engine-select"
              value={tempLaunch.engine}
              onChange={(e) => onChangeEngine(e.target.value as EngineId | '')}
            >
              <option value="">默认引擎（{resolvedTempAgent.config?.engine ?? 'codex'}）</option>
              {engines.map((eng) => (
                <option key={eng.id} value={eng.id}>
                  {eng.id} {eng.available ? '（已安装）' : '（未就绪）'}
                </option>
              ))}
            </select>
          </label>

          <div className="col" style={{ gap: 4 }}>
            <span className="muted">临时模型</span>
            <ModelConfigField
              agentRef={resolvedTempAgent.id}
              workspaceId={tempWsId || undefined}
              onInvalidChange={setInvalidModel}
              testId="agent-chat-model-input"
              {...(effectiveEngineMeta ? { engineMeta: effectiveEngineMeta } : {})}
              {...(effectiveEngineAliases ? { aliases: effectiveEngineAliases } : {})}
              {...(effectiveEngineDefaults ? { configuredDefault: effectiveEngineDefaults } : {})}
              value={tempLaunch.modelConfig ?? {}}
              onChange={onChangeModel}
              refreshing={refreshingModels}
              onRefreshModels={() => onRefreshModels(effectiveEngine)}
            />
          </div>

          <div className="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
            <button type="button" onClick={() => onToggleOpen(false)}>
              取消
            </button>
            <button
              type="button"
              className="btn-amber-solid"
              data-testid="agent-start-temp-chat-btn"
              disabled={
                busy || invalidModel || targetWorkspaceStatus !== 'ok' || resolvedTempAgent.status !== 'valid'
              }
              onClick={onLaunchTemporary}
            >
              {busy ? '创建中…' : '使用以上配置发起'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
