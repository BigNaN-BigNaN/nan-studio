import type { AgentCatalogEntry, EngineStatus, HelloResponse, WorkspaceConfig } from '@nan-studio/protocol';
import { ASSISTANT_AGENT_ID, getWorkspaceDisplayName } from '@nan-studio/protocol';
import { useEffect, useState } from 'react';
import { useInteraction } from '../interaction/InteractionContext.js';
import type { ParsedFlowOption } from './overviewModel.js';

export interface OverviewCockpitSidebarProps {
  readonly quickFlows: readonly ParsedFlowOption[];
  readonly quickAgents: readonly AgentCatalogEntry[];
  readonly assistantDisplayName: string;
  readonly activeWorkspace: WorkspaceConfig | null;
  readonly engines: readonly EngineStatus[];
  readonly hello: HelloResponse | null;
  readonly onPickFlow: (flow: ParsedFlowOption) => void;
  readonly onPickAgent: (agentId: string) => void;
  readonly onManageFlows: () => void;
  readonly onManageAgents: () => void;
  readonly onOpenEngineSettings: () => void;
}

export function OverviewCockpitSidebar({
  quickFlows,
  quickAgents,
  assistantDisplayName,
  activeWorkspace,
  engines,
  hello,
  onPickFlow,
  onPickAgent,
  onManageFlows,
  onManageAgents,
  onOpenEngineSettings,
}: OverviewCockpitSidebarProps) {
  const { showToast } = useInteraction();
  const [updateHint, setUpdateHint] = useState<{
    readonly currentVersion: string;
    readonly latestVersion: string;
  } | null>(null);
  const [copiedUpdate, setCopiedUpdate] = useState(false);

  useEffect(() => {
    if (hello?.build.channel !== 'prod') {
      setUpdateHint(null);
      return;
    }
    const controller = new AbortController();
    void fetch('/api/admin/update-check', { signal: controller.signal })
      .then((res) =>
        res.ok
          ? (res.json() as Promise<{
              available?: boolean;
              currentVersion?: string;
              latestVersion?: string;
            }>)
          : null,
      )
      .then((data) => {
        if (controller.signal.aborted || !data?.available || !data.latestVersion || !data.currentVersion) {
          return;
        }
        setUpdateHint({ currentVersion: data.currentVersion, latestVersion: data.latestVersion });
      })
      .catch(() => {});
    return () => {
      controller.abort();
    };
  }, [hello]);

  const readyEnginesCount = engines.filter((e) => e.available).length;
  const channelLabel =
    hello?.build.channel === 'prod' ? '正式版' : hello?.build.channel === 'test' ? '测试通道' : '开发通道';

  const handleCopyUpdate = async () => {
    if (!navigator.clipboard?.writeText) {
      showToast('当前环境不支持自动复制，请在终端运行 nan update');
      return;
    }
    try {
      await navigator.clipboard.writeText('nan update');
      setCopiedUpdate(true);
      showToast('已复制升级命令 "nan update"，请在终端运行');
      window.setTimeout(() => setCopiedUpdate(false), 2000);
    } catch {
      showToast('复制失败，请手动在终端运行 nan update');
    }
  };

  return (
    <aside className="home-side-col" aria-label="工作台快捷面板与环境摘要">
      <section className="home-side-panel" data-testid="home-quick-launch-panel">
        <div className="home-side-panel-head">
          <span className="section-title">快捷启动</span>
          <button type="button" className="home-view-all-btn" onClick={onManageFlows}>
            轻度流 →
          </button>
        </div>

        <div className="home-quick-group">
          <div className="home-quick-group-label muted">常用轻度流模板</div>
          {quickFlows.length === 0 ? (
            <div className="home-quick-empty muted">
              <span>暂无可用轻度流模板</span>
              <button type="button" className="home-view-all-btn" onClick={onManageFlows}>
                去创建
              </button>
            </div>
          ) : (
            <div className="home-quick-grid">
              {quickFlows.map((item) => (
                <button
                  key={item.doc.id}
                  type="button"
                  className="home-quick-card"
                  data-testid={`home-quick-flow-${item.doc.id}`}
                  title={item.doc.description || item.doc.name}
                  onClick={() => onPickFlow(item)}
                >
                  <span className="home-quick-card-top">
                    <span className="home-quick-card-name">{item.doc.name}</span>
                    <span className="home-quick-tag">{item.defaultIsolationLabel}</span>
                  </span>
                  <span className="home-quick-card-desc muted">
                    {item.doc.description?.trim() || item.doc.id}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="home-quick-group">
          <div className="home-quick-group-head">
            <span className="home-quick-group-label muted">核心智能体</span>
            <button type="button" className="home-view-all-btn" onClick={onManageAgents}>
              全部 →
            </button>
          </div>
          <div className="home-agent-chips">
            {quickAgents.length === 0 ? (
              <button
                type="button"
                className="home-agent-chip"
                data-testid={`home-quick-agent-${ASSISTANT_AGENT_ID}`}
                onClick={() => onPickAgent(ASSISTANT_AGENT_ID)}
              >
                <span className="home-agent-chip-name">{assistantDisplayName}</span>
                <span className="home-quick-tag">内置</span>
              </button>
            ) : (
              quickAgents.map((agent) => (
                <button
                  key={agent.id}
                  type="button"
                  className="home-agent-chip"
                  data-testid={`home-quick-agent-${agent.id}`}
                  title={agent.config?.description || agent.config?.name || agent.id}
                  onClick={() => onPickAgent(agent.id)}
                >
                  <span className="home-agent-chip-name">{agent.config?.name ?? agent.id}</span>
                  {agent.config?.engine && <span className="home-quick-tag">{agent.config.engine}</span>}
                </button>
              ))
            )}
          </div>
        </div>
      </section>

      <section className="home-side-panel" data-testid="home-env-panel">
        <div className="home-side-panel-head">
          <span className="section-title">环境与版本</span>
          <button type="button" className="home-view-all-btn" onClick={onOpenEngineSettings}>
            引擎设置 →
          </button>
        </div>

        <div className="home-env-block">
          <div className="home-env-row">
            <span className="home-env-label muted">当前工作区</span>
            {activeWorkspace ? (
              <span className="home-env-value">{getWorkspaceDisplayName(activeWorkspace)}</span>
            ) : (
              <span className="home-env-value muted">未配置</span>
            )}
          </div>
          {activeWorkspace && (
            <div className="home-env-path mono muted" title={activeWorkspace.rootPath}>
              {activeWorkspace.rootPath}
            </div>
          )}
        </div>

        <div className="home-env-block">
          <div className="home-env-row">
            <span className="home-env-label muted">执行引擎</span>
            <span className="home-env-value mono">
              {engines.length > 0 ? `${readyEnginesCount}/${engines.length} 就绪` : '待检测'}
            </span>
          </div>
          {engines.length > 0 && (
            <div className="home-engine-pills">
              {engines.map((eng) => (
                <span
                  key={eng.id}
                  className={`home-engine-pill ${eng.available ? 'is-ready' : 'is-unready'}`}
                  title={eng.reason || (eng.available ? '已就绪' : '未就绪')}
                >
                  <span className="home-engine-dot" aria-hidden="true" />
                  <span className="mono">{eng.id}</span>
                  <span>{eng.available ? '就绪' : '未就绪'}</span>
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="home-env-block">
          <div className="home-env-row">
            <span className="home-env-label muted">版本状态</span>
            <span className="home-env-value mono">
              {channelLabel}
              {hello?.build.version ? ` · v${hello.build.version}` : ''}
            </span>
          </div>
          {updateHint && (
            <div className="home-update-banner" data-testid="home-update-banner">
              <div className="home-update-info">
                <span className="home-update-title">发现新版本 v{updateHint.latestVersion}</span>
                <span className="muted" style={{ fontSize: 11.5 }}>
                  当前 v{updateHint.currentVersion}，建议升级
                </span>
              </div>
              <button
                type="button"
                className="btn-amber-outline home-update-copy-btn"
                data-testid="home-copy-update-btn"
                onClick={() => void handleCopyUpdate()}
              >
                {copiedUpdate ? '已复制' : '复制 nan update'}
              </button>
            </div>
          )}
        </div>
      </section>
    </aside>
  );
}
