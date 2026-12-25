import type {
  AssistantInteractionMode,
  ConfigSnapshotPublic,
  PromptContributionNode,
  WorkspaceId,
} from '@nan-studio/protocol';
import { asWorkspaceId } from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useInteraction } from '../../interaction/InteractionContext.js';
import { useStudio } from '../../studio/StudioContext.js';
import { LAYER_SHORT } from '../assets/assetFormatters.js';
import {
  beginPreviewRequest,
  canCopyPreview,
  createInitialPreviewRequestState,
  invalidatePreviewRequest,
  NODE_KIND_LABELS,
  nextTrapFocusIndex,
  type PreviewRequestState,
  resolvePreviewFailure,
  resolvePreviewSuccess,
} from './assistantPromptOutlineModel.js';

export interface AssistantPromptPreviewPaneProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly treeNodes: readonly PromptContributionNode[];
  readonly config: ConfigSnapshotPublic | null;
  readonly activeWorkspaceId: WorkspaceId | null;
  readonly personaDirty?: boolean;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function getVisibleFocusableElements(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.getClientRects().length > 0,
  );
}

export function AssistantPromptPreviewPane({
  open,
  onClose,
  treeNodes,
  config,
  activeWorkspaceId,
  personaDirty = false,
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

  const [reqState, setReqState] = useState<PreviewRequestState>(createInitialPreviewRequestState);
  const seqRef = useRef(0);
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  const preview = reqState.preview;
  const loading = reqState.status === 'loading';
  const error = reqState.error;
  const copyAllowed = canCopyPreview(reqState);

  useEffect(() => {
    if (!previewWorkspaceId && (activeWorkspaceId || config?.workspaces[0]?.id)) {
      setPreviewWorkspaceId(activeWorkspaceId ?? config?.workspaces[0]?.id ?? '');
    }
  }, [activeWorkspaceId, config?.workspaces, previewWorkspaceId]);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const raf = requestAnimationFrame(() => {
        if (closeBtnRef.current) {
          closeBtnRef.current.focus();
        } else {
          drawerRef.current?.focus();
        }
      });
      wasOpenRef.current = true;
      return () => cancelAnimationFrame(raf);
    }
    if (!open && wasOpenRef.current) {
      wasOpenRef.current = false;
      seqRef.current += 1;
      const prevTrigger = triggerRef.current;
      triggerRef.current = null;
      if (prevTrigger?.isConnected) {
        queueMicrotask(() => {
          if (prevTrigger.isConnected) prevTrigger.focus();
        });
      }
    }
    return undefined;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'Tab') {
        const drawer = drawerRef.current;
        if (!drawer) return;
        const focusables = getVisibleFocusableElements(drawer);
        if (focusables.length === 0) {
          e.preventDefault();
          drawer.focus();
          return;
        }
        const activeEl = document.activeElement as HTMLElement | null;
        const currentIndex = activeEl ? focusables.indexOf(activeEl) : -1;
        const wrapTarget = nextTrapFocusIndex(currentIndex, focusables.length, e.shiftKey);
        if (wrapTarget >= 0) {
          e.preventDefault();
          focusables[wrapTarget]?.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const workTypes = useMemo(
    () => (config?.workTypes ?? []).filter((w) => w.status === 'valid' && w.config).map((w) => w.config!),
    [config?.workTypes],
  );

  const runPreview = useCallback(async () => {
    if (!open) return;
    const mySeq = seqRef.current + 1;
    seqRef.current = mySeq;
    setReqState((prev) => ({ ...beginPreviewRequest(prev), seq: mySeq }));
    try {
      const res = await client.previewAssistantPrompt({
        interactionMode,
        ...(previewWorkspaceId ? { workspaceId: asWorkspaceId(previewWorkspaceId) } : {}),
        ...(interactionMode === 'plan_root' && workTypeId ? { workTypeId } : {}),
        ...(interactionMode === 'plan_root' ? { simulateLeaseMounted } : {}),
        treeOverride: treeNodes,
      });
      if (mySeq !== seqRef.current) return;
      if (!res.ok) {
        setReqState((prev) => resolvePreviewFailure(prev, mySeq, `${res.error.code}: ${res.error.message}`));
        return;
      }
      setReqState((prev) => resolvePreviewSuccess(prev, mySeq, res.value));
    } catch (err) {
      if (mySeq !== seqRef.current) return;
      setReqState((prev) =>
        resolvePreviewFailure(prev, mySeq, `预览失败：${err instanceof Error ? err.message : String(err)}`),
      );
    }
  }, [client, interactionMode, open, previewWorkspaceId, simulateLeaseMounted, treeNodes, workTypeId]);

  useEffect(() => {
    if (!open) return;
    // Invalidate any in-flight request immediately while waiting for debounce
    const mySeq = seqRef.current + 1;
    seqRef.current = mySeq;
    setReqState((prev) => ({ ...invalidatePreviewRequest(prev), seq: mySeq }));
    const timer = window.setTimeout(() => {
      void runPreview();
    }, 180);
    return () => window.clearTimeout(timer);
  }, [open, runPreview]);

  const skippedItems = useMemo(
    () => (preview?.trace ?? []).filter((t) => t.status === 'skip' && t.kind !== 'group'),
    [preview?.trace],
  );

  if (!open) return null;

  return (
    <div className="assistant-preview-backdrop">
      <button
        type="button"
        className="assistant-preview-scrim"
        aria-label="关闭预览遮罩"
        tabIndex={-1}
        onClick={onClose}
      />
      <div
        ref={drawerRef}
        tabIndex={-1}
        className="assistant-preview-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="拼装预览"
        data-testid="assistant-preview-pane"
      >
        <div className="assistant-preview-head">
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 15 }}>拼装预览</strong>
            {preview && !reqState.stale && (
              <>
                <span className="pill mono" data-testid="assistant-preview-chars">
                  {preview.totalChars} 字
                </span>
                {preview.estimatedTokens !== undefined && (
                  <span className="pill mono" data-testid="assistant-preview-tokens">
                    约 {preview.estimatedTokens} Token
                  </span>
                )}
              </>
            )}
            {preview && reqState.stale && (
              <span className="pill ask" data-testid="assistant-preview-stale-pill">
                更新中
              </span>
            )}
          </div>
          <div className="row" style={{ gap: 6 }}>
            <button
              type="button"
              disabled={!copyAllowed}
              data-testid="assistant-preview-copy-btn"
              onClick={() => {
                if (copyAllowed && preview?.systemPrompt) {
                  void copyToClipboard(preview.systemPrompt, '已复制完整拼装提示词');
                }
              }}
            >
              复制全文
            </button>
            <button type="button" disabled={loading} onClick={() => void runPreview()}>
              {loading ? '刷新中...' : '刷新'}
            </button>
            <button
              ref={closeBtnRef}
              type="button"
              aria-label="关闭预览"
              data-testid="assistant-preview-close-btn"
              onClick={onClose}
            >
              关闭
            </button>
          </div>
        </div>

        <div className="assistant-preview-controls">
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <div className="nan-seg" role="tablist" aria-label="交互场景模拟">
              <button
                type="button"
                role="tab"
                data-testid="assistant-preview-mode-plan-root"
                className={`nan-seg-btn ${interactionMode === 'plan_root' ? 'active' : ''}`}
                onClick={() => setInteractionMode('plan_root')}
              >
                规划根节点
              </button>
              <button
                type="button"
                role="tab"
                data-testid="assistant-preview-mode-plan-node"
                className={`nan-seg-btn ${interactionMode === 'plan_node' ? 'active' : ''}`}
                onClick={() => setInteractionMode('plan_node')}
              >
                规划子节点
              </button>
            </div>

            <div className="nan-seg" role="tablist" aria-label="预览展示模式">
              <button
                type="button"
                role="tab"
                data-testid="assistant-preview-view-capsules"
                className={`nan-seg-btn ${viewMode === 'capsules' ? 'active' : ''}`}
                onClick={() => setViewMode('capsules')}
              >
                分段视图
              </button>
              <button
                type="button"
                role="tab"
                data-testid="assistant-preview-view-raw"
                className={`nan-seg-btn ${viewMode === 'raw' ? 'active' : ''}`}
                onClick={() => setViewMode('raw')}
              >
                全文原文
              </button>
            </div>
          </div>

          <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <label className="row" style={{ gap: 6 }}>
              <span className="muted" style={{ fontSize: 12 }}>
                目标工作区
              </span>
              <select
                data-testid="assistant-preview-workspace-select"
                value={previewWorkspaceId}
                onChange={(e) => setPreviewWorkspaceId(e.target.value)}
              >
                <option value="">全局视角</option>
                {(config?.workspaces ?? []).map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.title}
                  </option>
                ))}
              </select>
            </label>

            {interactionMode === 'plan_root' && (
              <>
                <label className="row" style={{ gap: 6 }}>
                  <span className="muted" style={{ fontSize: 12 }}>
                    工作类型
                  </span>
                  <select value={workTypeId} onChange={(e) => setWorkTypeId(e.target.value)}>
                    <option value="">默认</option>
                    {workTypes.map((wt) => (
                      <option key={wt.id} value={wt.id}>
                        {wt.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={simulateLeaseMounted}
                    onChange={(e) => setSimulateLeaseMounted(e.target.checked)}
                  />
                  <span style={{ fontSize: 12 }}>模拟已有工作分支</span>
                </label>
              </>
            )}
          </div>
          {personaDirty && (
            <div className="notice-banner ask" data-testid="assistant-preview-persona-dirty">
              助理人设有未保存修改，当前预览使用已保存的人设。
            </div>
          )}
          <span className="muted" style={{ fontSize: 11.5 }}>
            场景模拟仅用于预览，不影响实际执行与工作区策略。
          </span>
        </div>

        <div className="assistant-preview-body">
          {error && <div className="notice-banner red">{error}</div>}

          {preview?.warnings && preview.warnings.length > 0 && (
            <div className="col" style={{ gap: 4 }} data-testid="assistant-preview-warnings">
              {preview.warnings.map((w) => (
                <div key={`${w.code}-${w.nodeId ?? ''}`} className="notice-banner ask">
                  {w.message}
                </div>
              ))}
            </div>
          )}

          {loading && !preview && (
            <div className="muted" style={{ padding: 16, fontSize: 13 }}>
              正在生成预览...
            </div>
          )}

          {preview && viewMode === 'raw' && (
            <pre className="prompt-preview-pre assistant-preview-raw" data-testid="assistant-preview-raw">
              {preview.systemPrompt}
            </pre>
          )}

          {preview && viewMode === 'capsules' && (
            <div className="col" style={{ gap: 8 }} data-testid="assistant-preview-sections">
              {(preview.sections ?? []).map((sec) => {
                const collapsed = Boolean(collapsedSections[sec.nodeId]);
                return (
                  <div
                    key={sec.nodeId}
                    className="assistant-preview-section"
                    data-testid={`assistant-preview-section-${sec.nodeId}`}
                  >
                    <div
                      className="row"
                      style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}
                    >
                      <button
                        type="button"
                        className="assistant-preview-section-toggle"
                        onClick={() => setCollapsedSections((p) => ({ ...p, [sec.nodeId]: !p[sec.nodeId] }))}
                      >
                        <span className="muted">{collapsed ? '▸' : '▾'}</span>
                        <strong style={{ fontSize: 13 }}>{sec.title}</strong>
                        {sec.groupTitle && (
                          <span className="muted" style={{ fontSize: 12 }}>
                            {sec.groupTitle}
                          </span>
                        )}
                      </button>
                      <div className="row" style={{ gap: 4 }}>
                        <span className="pill">{NODE_KIND_LABELS[sec.kind]}</span>
                        {sec.layer && <span className="pill accent">{LAYER_SHORT[sec.layer]}</span>}
                        <span className="muted mono" style={{ fontSize: 11.5 }}>
                          {sec.chars} 字
                        </span>
                      </div>
                    </div>
                    {!collapsed && (
                      <pre className="prompt-preview-pre" style={{ maxHeight: 260, margin: 0 }}>
                        {sec.text}
                      </pre>
                    )}
                  </div>
                );
              })}

              {skippedItems.length > 0 && (
                <div className="col" style={{ gap: 6, marginTop: 4 }}>
                  <button
                    type="button"
                    style={{ alignSelf: 'flex-start', fontSize: 12 }}
                    data-testid="assistant-preview-skipped-toggle"
                    onClick={() => setShowSkippedTrace((v) => !v)}
                  >
                    {showSkippedTrace ? '收起' : '展开'}已跳过项（{skippedItems.length}）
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
                          <span className="muted mono" style={{ fontSize: 11.5 }}>
                            {item.id}
                          </span>
                        </div>
                        {item.reason && (
                          <div className="muted" style={{ fontSize: 11.5 }}>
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
      </div>
    </div>
  );
}
