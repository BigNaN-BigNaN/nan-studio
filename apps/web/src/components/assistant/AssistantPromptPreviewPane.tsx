import type {
  AssistantInteractionMode,
  AssistantPromptPreview,
  ConfigSnapshotPublic,
  PromptContributionNode,
  WorkspaceId,
} from '@nan-studio/protocol';
import { asWorkspaceId } from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useInteraction } from '../../interaction/InteractionContext.js';
import { useStudio } from '../../studio/StudioContext.js';
import { LAYER_SHORT } from '../assets/assetFormatters.js';

export interface AssistantPromptPreviewPaneProps {
  readonly treeNodes: readonly PromptContributionNode[];
  readonly config: ConfigSnapshotPublic | null;
  readonly activeWorkspaceId: WorkspaceId | null;
}

export function AssistantPromptPreviewPane({
  treeNodes,
  config,
  activeWorkspaceId,
}: AssistantPromptPreviewPaneProps) {
  const { client } = useStudio();
  const { copyToClipboard } = useInteraction();

  const [interactionMode, setInteractionMode] = useState<AssistantInteractionMode>('plan_root');
  const [previewWorkspaceId, setPreviewWorkspaceId] = useState<string>(
    activeWorkspaceId ?? config?.workspaces[0]?.id ?? '',
  );
  const [workTypeId, setWorkTypeId] = useState<string>('');
  const [simulateLeaseMounted, setSimulateLeaseMounted] = useState(false);
  const [viewMode, setViewMode] = useState<'capsules' | 'raw'>('capsules');
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});
  const [showSkippedTrace, setShowSkippedTrace] = useState(false);

  const [preview, setPreview] = useState<AssistantPromptPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!previewWorkspaceId && (activeWorkspaceId || config?.workspaces[0]?.id)) {
      setPreviewWorkspaceId(activeWorkspaceId ?? config?.workspaces[0]?.id ?? '');
    }
  }, [activeWorkspaceId, config?.workspaces, previewWorkspaceId]);

  const workTypes = useMemo(
    () => (config?.workTypes ?? []).filter((w) => w.status === 'valid' && w.config).map((w) => w.config!),
    [config?.workTypes],
  );

  const runPreview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await client.previewAssistantPrompt({
        interactionMode,
        ...(previewWorkspaceId ? { workspaceId: asWorkspaceId(previewWorkspaceId) } : {}),
        ...(interactionMode === 'plan_root' && workTypeId ? { workTypeId } : {}),
        ...(interactionMode === 'plan_root' ? { simulateLeaseMounted } : {}),
        treeOverride: treeNodes,
      });
      if (!res.ok) {
        setError(`${res.error.code}: ${res.error.message}`);
        return;
      }
      setPreview(res.value);
    } finally {
      setLoading(false);
    }
  }, [client, interactionMode, previewWorkspaceId, simulateLeaseMounted, treeNodes, workTypeId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void runPreview();
    }, 220);
    return () => window.clearTimeout(timer);
  }, [runPreview]);

  const skippedItems = useMemo(
    () => (preview?.trace ?? []).filter((t) => t.status === 'skip' && t.kind !== 'group'),
    [preview?.trace],
  );

  return (
    <div className="card-subtle col" style={{ gap: 10 }} data-testid="assistant-preview-pane">
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
        <div className="row" style={{ gap: 6 }}>
          <strong>零消耗实时预览</strong>
          {preview && (
            <>
              <span className="pill mono" data-testid="assistant-preview-chars">
                {preview.totalChars} 字
              </span>
              {preview.estimatedTokens !== undefined && (
                <span className="pill mono" data-testid="assistant-preview-tokens">
                  ~{preview.estimatedTokens} tok
                </span>
              )}
            </>
          )}
        </div>
        <div className="row" style={{ gap: 4 }}>
          <div className="nan-seg" role="tablist" aria-label="预览展示模式">
            <button
              type="button"
              role="tab"
              className={`nan-seg-btn ${viewMode === 'capsules' ? 'active' : ''}`}
              onClick={() => setViewMode('capsules')}
            >
              分段积木
            </button>
            <button
              type="button"
              role="tab"
              className={`nan-seg-btn ${viewMode === 'raw' ? 'active' : ''}`}
              onClick={() => setViewMode('raw')}
            >
              拼装原文
            </button>
          </div>
          <button
            type="button"
            disabled={!preview?.systemPrompt}
            onClick={() => {
              if (preview?.systemPrompt) {
                void copyToClipboard(preview.systemPrompt, '已复制完整拼装提示词');
              }
            }}
          >
            复制全文
          </button>
          <button type="button" disabled={loading} onClick={() => void runPreview()}>
            {loading ? '刷新中...' : '刷新'}
          </button>
        </div>
      </div>

      {/* Simulation Context Bar */}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <div className="nan-seg" role="tablist" aria-label="交互场景模拟">
          <button
            type="button"
            role="tab"
            data-testid="assistant-preview-mode-plan-root"
            className={`nan-seg-btn ${interactionMode === 'plan_root' ? 'active' : ''}`}
            onClick={() => setInteractionMode('plan_root')}
          >
            Plan 根节点
          </button>
          <button
            type="button"
            role="tab"
            data-testid="assistant-preview-mode-plan-node"
            className={`nan-seg-btn ${interactionMode === 'plan_node' ? 'active' : ''}`}
            onClick={() => setInteractionMode('plan_node')}
          >
            Plan 子节点
          </button>
          <button
            type="button"
            role="tab"
            data-testid="assistant-preview-mode-chat"
            className={`nan-seg-btn ${interactionMode === 'chat' ? 'active' : ''}`}
            onClick={() => setInteractionMode('chat')}
          >
            普通单聊
          </button>
        </div>
        <label className="row" style={{ gap: 4 }}>
          <span className="muted" style={{ fontSize: 11.5 }}>
            目标工作区
          </span>
          <select
            data-testid="assistant-preview-workspace-select"
            value={previewWorkspaceId}
            onChange={(e) => setPreviewWorkspaceId(e.target.value)}
          >
            <option value="">（无 / 全局视角）</option>
            {(config?.workspaces ?? []).map((w) => (
              <option key={w.id} value={w.id}>
                {w.title} ({w.id})
              </option>
            ))}
          </select>
        </label>
        {interactionMode === 'plan_root' && (
          <>
            <label className="row" style={{ gap: 4 }}>
              <span className="muted" style={{ fontSize: 11.5 }}>
                工作类型
              </span>
              <select value={workTypeId} onChange={(e) => setWorkTypeId(e.target.value)}>
                <option value="">默认 ({preview?.workTypeId ?? 'code-feature'})</option>
                {workTypes.map((wt) => (
                  <option key={wt.id} value={wt.id}>
                    {wt.name} ({wt.id})
                  </option>
                ))}
              </select>
            </label>
            <label className="row" style={{ gap: 4, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={simulateLeaseMounted}
                onChange={(e) => setSimulateLeaseMounted(e.target.checked)}
              />
              <span style={{ fontSize: 12 }}>模拟活跃工作分支</span>
            </label>
          </>
        )}
      </div>

      {error && <div className="notice-banner red">{error}</div>}

      {preview?.warnings && preview.warnings.length > 0 && (
        <div className="col" style={{ gap: 4 }} data-testid="assistant-preview-warnings">
          {preview.warnings.map((w) => (
            <div key={`${w.code}-${w.nodeId ?? ''}`} className="notice-banner ask">
              [{w.code}] {w.message}
            </div>
          ))}
        </div>
      )}

      {preview && viewMode === 'raw' && (
        <pre className="prompt-preview-pre" style={{ maxHeight: 520 }} data-testid="assistant-preview-raw">
          {preview.systemPrompt}
        </pre>
      )}

      {preview && viewMode === 'capsules' && (
        <div
          className="col"
          style={{ gap: 6, maxHeight: 540, overflow: 'auto' }}
          data-testid="assistant-preview-sections"
        >
          {(preview.sections ?? []).map((sec) => {
            const collapsed = Boolean(collapsedSections[sec.nodeId]);
            return (
              <div
                key={sec.nodeId}
                className="card col"
                style={{ gap: 6, padding: 9 }}
                data-testid={`assistant-preview-section-${sec.nodeId}`}
              >
                <div className="row" style={{ justifyContent: 'space-between', gap: 6 }}>
                  <button
                    type="button"
                    style={{
                      background: 'transparent',
                      border: 'none',
                      padding: 0,
                      textAlign: 'left',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      flex: 1,
                    }}
                    onClick={() => setCollapsedSections((p) => ({ ...p, [sec.nodeId]: !p[sec.nodeId] }))}
                  >
                    <span className="muted mono">{collapsed ? '▸' : '▾'}</span>
                    <strong style={{ fontSize: 12.5 }}>{sec.title}</strong>
                    {sec.groupTitle && <span className="muted">({sec.groupTitle})</span>}
                  </button>
                  <div className="row" style={{ gap: 4 }}>
                    <span className="pill">{sec.kind}</span>
                    {sec.layer && <span className="pill accent">{LAYER_SHORT[sec.layer]}</span>}
                    {sec.assetKey && <span className="pill mono">{sec.assetKey}</span>}
                    <span className="muted mono">{sec.chars}c</span>
                  </div>
                </div>
                {!collapsed && (
                  <pre className="prompt-preview-pre" style={{ maxHeight: 220, margin: 0 }}>
                    {sec.text}
                  </pre>
                )}
              </div>
            );
          })}

          {skippedItems.length > 0 && (
            <div className="col" style={{ gap: 4, marginTop: 4 }}>
              <button
                type="button"
                style={{ alignSelf: 'flex-start', fontSize: 11.5 }}
                onClick={() => setShowSkippedTrace((v) => !v)}
              >
                {showSkippedTrace ? '收起' : '展开'}条件未命中的积木（{skippedItems.length}）
              </button>
              {showSkippedTrace &&
                skippedItems.map((item) => (
                  <div key={item.id} className="prompt-trace-item skip">
                    <div className="row" style={{ justifyContent: 'space-between', width: '100%' }}>
                      <span>
                        <span className="pill" style={{ marginRight: 6 }}>
                          跳过
                        </span>
                        {item.title}
                      </span>
                      <span className="muted mono">{item.id}</span>
                    </div>
                    {item.reason && (
                      <div className="muted" style={{ fontSize: 11 }}>
                        原因：{item.reason}
                      </div>
                    )}
                  </div>
                ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
