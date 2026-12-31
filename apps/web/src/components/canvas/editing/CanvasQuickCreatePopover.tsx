import {
  type AgentCatalogEntry,
  type Attachment,
  type ConfigSnapshotPublic,
  type ResourceLockRule,
  recoverTurnText,
  type WishDefinition,
} from '@nan-studio/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStudio } from '../../../studio/StudioContext.js';
import { useComposerDraft } from '../../common/composerDrafts.js';
import { PromptComposer } from '../../common/PromptComposer.js';
import { ModelBadge } from '../../engines/ModelBadge.js';
import { SaveWishTemplate } from '../../wish/SaveWishTemplate.js';
import { defaultWish, WishEditor } from '../../wish/WishTeam.js';
import {
  buildQuickCreateMenuEntries,
  type CanvasForkSource,
  type ConversationSource,
  computePopoverPosition,
  forkSourceKey,
  getFirstSelectableIndex,
  moveQuickCreateSelection,
  type QuickCreateSelectableEntry,
  type SelectableBranchOption,
} from './canvasQuickCreateModel.js';

function ConversationContext({
  source,
  expanded,
  onToggle,
}: {
  readonly source: ConversationSource;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  const { client } = useStudio();
  const reply = source.latestCompletedReply;
  const [body, setBody] = useState<string>();
  useEffect(() => {
    // The protocol preview can be clipped at the turn summary limit.
    if (!expanded || !reply || reply.preview.length !== 2000) return;
    let active = true;
    setBody(undefined);
    const unavailable = '无法加载完整回复，请收起后重试';
    void client
      .getTranscript(reply.turnId)
      .then((result) => {
        if (!active) return;
        const full =
          result.ok && result.value.turnId === reply.turnId
            ? recoverTurnText(reply.preview, result.value)
            : undefined;
        setBody(full || unavailable);
      })
      .catch(() => {
        if (active) setBody(unavailable);
      });
    return () => {
      active = false;
    };
  }, [client, expanded, reply]);
  return (
    <>
      <div className="qc-ctx-bar qc-conversation">
        <span>
          {reply ? '已自动引用' : ''}「<bdi title={source.title}>{source.title}</bdi>」
          {reply ? '最近一次完整回复' : '尚无完整回复，请补充规划要求'}
        </span>
        {reply && (
          <button type="button" className="qc-ctx-toggle" aria-expanded={expanded} onClick={onToggle}>
            {expanded ? '收起' : '预览'}
          </button>
        )}
      </div>
      {expanded && reply && (
        <pre className="qc-ctx-preview" data-testid="qc-ctx-preview">
          {reply.preview.length === 2000 ? (body ?? '正在加载完整回复…') : reply.preview}
        </pre>
      )}
    </>
  );
}

export type QuickCreateMode = 'tab' | 'detached' | 'multiselect';

export type QuickCreateSubmitPayload =
  | {
      readonly kind: 'assistant';
      readonly prompt: string;
      readonly images: readonly Attachment[];
    }
  | {
      readonly kind: 'agent';
      readonly wish?: WishDefinition;
      readonly startWish?: boolean;
      readonly agentId: string;
      readonly agentLabel: string;
      readonly prompt: string;
      readonly images: readonly Attachment[];
    }
  | {
      readonly kind: 'branch_fork';
      readonly branchName: string;
      readonly baseBranch: string;
      readonly parentNodeId: CanvasForkSource['parentNodeId'];
    }
  | {
      readonly kind: 'branch_merge';
      readonly targetBranch: string;
      readonly landingStyle: 'merge' | 'squash' | 'ff_only';
      readonly releaseAfter: boolean;
    }
  | {
      readonly kind: 'lock_acquire';
      readonly lockIds: readonly string[];
    }
  | {
      readonly kind: 'lock_release';
      readonly lockIds: readonly string[];
    };

export interface QuickCreateContextItem {
  readonly id: string;
  readonly kindLabel: string;
  readonly title: string;
  readonly detail?: string;
}

export interface CanvasQuickCreatePopoverProps {
  readonly wishError?: string | undefined;
  readonly wishConfig?: ConfigSnapshotPublic | null | undefined;
  readonly instructionAssets?: readonly import('@nan-studio/protocol').ResolvedAssetItem[];
  readonly open: boolean;
  readonly mode: QuickCreateMode;
  readonly anchorClient: { readonly x: number; readonly y: number };
  readonly agents: readonly AgentCatalogEntry[];
  readonly references?: { count: number; open: boolean; toggle: () => void };
  readonly referencePicker?: import('react').ReactNode;
  readonly contextSummaryLabel?: string;
  readonly conversationSource?: ConversationSource;
  readonly onRefreshReply?: () => Promise<string | undefined>;
  readonly contextPreviewText?: string;
  readonly contextItems?: readonly QuickCreateContextItem[];
  readonly forkSources: readonly CanvasForkSource[];
  readonly defaultForkBaseBranch?: string;
  readonly defaultTargetBranch?: string;
  readonly availableBranches?: readonly SelectableBranchOption[];
  readonly availableLocks?: readonly ResourceLockRule[];
  readonly branchesLoading?: boolean;
  readonly centered?: boolean;
  readonly workspaceAvailable?: boolean;
  readonly worktreeEnabled?: boolean;
  readonly resourceLocksEnabled?: boolean;
  readonly serialParallelWarning?: boolean;
  readonly initialItemType?:
    | 'wish'
    | 'assistant'
    | 'branch_fork'
    | 'branch_merge'
    | 'lock_acquire'
    | 'lock_release';
  /** Unsent text is kept under this key when the popover closes. */
  readonly draftKey: string;
  readonly onSubmit: (payload: QuickCreateSubmitPayload) => void | Promise<void>;
  readonly onClose: () => void;
}

export function CanvasQuickCreatePopover({
  wishConfig,
  wishError,
  draftKey,
  instructionAssets,
  open,
  mode,
  anchorClient,
  agents,
  references,
  referencePicker,
  contextSummaryLabel,
  conversationSource,
  onRefreshReply,
  contextPreviewText,
  contextItems = [],
  forkSources,
  defaultForkBaseBranch,
  defaultTargetBranch = 'main',
  availableBranches = [],
  availableLocks = [],
  branchesLoading = false,
  centered = false,
  workspaceAvailable = true,
  worktreeEnabled = true,
  resourceLocksEnabled = true,
  serialParallelWarning = false,
  initialItemType,
  onSubmit,
  onClose,
}: CanvasQuickCreatePopoverProps) {
  const entries = useMemo(
    () => buildQuickCreateMenuEntries(agents, { workspaceAvailable, worktreeEnabled, resourceLocksEnabled }),
    [agents, workspaceAvailable, worktreeEnabled, resourceLocksEnabled],
  );
  const [activeIndex, setActiveIndex] = useState<number>(() => {
    const matchIdx = initialItemType
      ? entries.findIndex((entry) => entry.kind === 'item' && entry.itemType === initialItemType)
      : -1;
    return matchIdx >= 0 ? matchIdx : getFirstSelectableIndex(entries);
  });
  const [wishId, setWishId] = useState('');
  const wishes = [...new Map(wishConfig?.wishes?.map((t) => [t.id, t.definition])).entries()];
  const { engines } = useStudio();
  const [custom, setCustom] = useState<WishDefinition>();
  const [invalid, flag] = useState(false);
  const [uploading, setUploading] = useState(false);
  const team = custom ?? wishes.find(([id]) => id === wishId)?.[1] ?? defaultWish(wishConfig, engines);
  const [chosen, setChosen] = useState<QuickCreateSelectableEntry | null>(() => {
    if (!initialItemType) return null;
    const match = entries.find((entry) => entry.kind === 'item' && entry.itemType === initialItemType);
    return match && match.kind === 'item' ? match : null;
  });
  const {
    draft: { text: prompt, images },
    setText: setPrompt,
    setImages,
  } = useComposerDraft(draftKey);
  const [showContextPreview, setShowContextPreview] = useState(false);
  const [branchName, setBranchName] = useState('');
  const [chosenSource, setChosenSource] = useState<CanvasForkSource | null>(null);
  const forkSource = chosenSource
    ? forkSources.find((s) => s.parentNodeId === chosenSource.parentNodeId && s.name === chosenSource.name)
    : (forkSources.find((s) => s.name === defaultForkBaseBranch) ?? forkSources[0]);
  const [targetBranch, setTargetBranch] = useState(defaultTargetBranch);
  const [landingStyle, setLandingStyle] = useState<'merge' | 'squash' | 'ff_only'>('squash');
  const [releaseAfter, setReleaseAfter] = useState(true);
  const [selectedLockIds, setSelectedLockIds] = useState<string[]>([]);
  const [customLockId, setCustomLockId] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const promptRef = useRef<HTMLTextAreaElement | null>(null);
  const branchInputRef = useRef<HTMLInputElement | null>(null);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const defaultTargetBranchRef = useRef(defaultTargetBranch);
  defaultTargetBranchRef.current = defaultTargetBranch;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const chosenRef = useRef(chosen);
  chosenRef.current = chosen;

  useEffect(() => {
    if (!open) {
      setChosen(null);
      return;
    }
    const currentEntries = entriesRef.current;
    const matchIdx = initialItemType
      ? currentEntries.findIndex((entry) => entry.kind === 'item' && entry.itemType === initialItemType)
      : -1;
    const match = matchIdx >= 0 ? currentEntries[matchIdx] : undefined;
    if (match && match.kind === 'item') {
      setActiveIndex(matchIdx);
      setChosen(match);
    } else {
      setActiveIndex(getFirstSelectableIndex(currentEntries));
      setChosen(null);
    }
    setWishId('');
    setCustom(undefined);
    setShowContextPreview(false);
    setBranchName('');
    setChosenSource(null);
    setTargetBranch(defaultTargetBranchRef.current);
    setLandingStyle('squash');
    setReleaseAfter(true);
    setSelectedLockIds([]);
    setCustomLockId('');
    setSubmitting(false);
  }, [open, initialItemType]);

  useEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => {
      if (!chosen) {
        rootRef.current?.focus();
      } else if (
        chosen.itemType === 'assistant' ||
        chosen.itemType === 'agent' ||
        chosen.itemType === 'wish'
      ) {
        promptRef.current?.focus();
      } else {
        branchInputRef.current?.focus();
        branchInputRef.current?.select();
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, chosen]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (chosenRef.current?.itemType === 'wish') return;
      if (
        !document.querySelector('[data-testid=prompt-insert-modal]') &&
        rootRef.current &&
        !rootRef.current.contains(ev.target as Node)
      ) {
        onCloseRef.current();
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (chosenRef.current?.itemType === 'wish') return;
      if (ev.key === 'Escape' && !document.querySelector('[data-testid=prompt-insert-modal]')) {
        ev.preventDefault();
        ev.stopPropagation();
        if (chosenRef.current) {
          setChosen(null);
        } else {
          onCloseRef.current();
        }
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  }, [open]);

  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));
  useEffect(() => {
    if (!open) return;
    const resize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, [open]);

  const [refreshState, setRefreshState] = useState<'loading' | { error: string }>();
  if (!open) return null;

  const source = mode === 'tab' && chosen?.itemType === 'assistant' ? conversationSource : undefined;
  const reply = source?.latestCompletedReply;
  const stale = Boolean(source && onRefreshReply);
  const refreshing = refreshState === 'loading';
  const refreshReply = async () => {
    if (!onRefreshReply || refreshing) return;
    setRefreshState('loading');
    try {
      const error = await onRefreshReply();
      setRefreshState(error ? { error } : undefined);
      if (!error) setShowContextPreview(true);
    } catch {
      setRefreshState({ error: '刷新失败，请重试' });
    }
  };
  const allowEmptySubmit = Boolean(reply || references?.count);
  const referenceButton = references && (
    <button type="button" aria-expanded={references.open} disabled={submitting} onClick={references.toggle}>
      {references.open ? '收起' : '＋ 添加引用'}
    </button>
  );
  const estSize = chosen
    ? {
        width: mode === 'multiselect' ? 380 : 360,
        height: showContextPreview ? 390 : mode === 'multiselect' ? 320 : 260,
      }
    : { width: 280, height: Math.min(380, entries.length * 40 + 44) };
  const pos = computePopoverPosition(anchorClient, estSize, viewport);

  const handleSelectEntry = (entry: QuickCreateSelectableEntry) => {
    if (entry.disabled) return;
    setChosen(entry);
  };

  const handleSubmitPrompt = async (startWish = false) => {
    if (!chosen || submitting || stale) return;
    if (chosen.itemType !== 'assistant' && chosen.itemType !== 'agent' && chosen.itemType !== 'wish') return;
    const trimmed = prompt.trim();
    if (!trimmed && images.length === 0 && !allowEmptySubmit) return;
    setSubmitting(true);
    try {
      if (chosen.itemType === 'assistant') {
        await onSubmit({
          kind: 'assistant',
          prompt: trimmed || (source || allowEmptySubmit ? '' : '请结合附带图片进行规划'),
          images,
        });
      } else {
        await onSubmit({
          kind: 'agent',
          ...(chosen.itemType === 'wish' ? { wish: team, startWish } : {}),
          agentId: chosen.agentId ?? team.captain.ref,
          agentLabel: chosen.label,
          prompt: trimmed || (allowEmptySubmit ? '' : '请查看附带图片'),
          images,
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitSystemNode = async () => {
    if (!chosen || submitting || stale) return;
    setSubmitting(true);
    try {
      if (chosen.itemType === 'branch_fork') {
        if (!forkSource) return;
        await onSubmit({
          kind: 'branch_fork',
          branchName: branchName.trim(),
          baseBranch: forkSource.name,
          parentNodeId: forkSource.parentNodeId,
        });
      } else if (chosen.itemType === 'branch_merge') {
        await onSubmit({
          kind: 'branch_merge',
          targetBranch: targetBranch.trim() || defaultTargetBranch || 'main',
          landingStyle,
          releaseAfter,
        });
      } else if (chosen.itemType === 'lock_acquire') {
        const extra = customLockId.trim();
        const lockIds = [...new Set([...selectedLockIds, ...(extra ? [extra] : [])])];
        if (lockIds.length === 0) return;
        await onSubmit({ kind: 'lock_acquire', lockIds });
      } else if (chosen.itemType === 'lock_release') {
        const extra = customLockId.trim();
        const lockIds = [...new Set([...selectedLockIds, ...(extra ? [extra] : [])])];
        await onSubmit({ kind: 'lock_release', lockIds });
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (chosen?.itemType === 'wish') {
    const blocked =
      !wishConfig ||
      invalid ||
      submitting ||
      uploading ||
      stale ||
      (!prompt.trim() && !images.length && !allowEmptySubmit);
    return createPortal(
      <div className="wish-overlay" ref={rootRef} data-handles-escape="">
        <dialog
          open
          aria-modal="true"
          aria-label="许愿"
          className="wish-compose"
          data-testid="canvas-quick-create-popover"
          onKeyDown={(e) => {
            if (
              e.key === 'Escape' &&
              !e.defaultPrevented &&
              !document.querySelector('[data-testid=prompt-insert-modal], .mb-popover, .ns-img-lightbox')
            ) {
              e.stopPropagation();
              if (!submitting) onClose();
            }
          }}
        >
          <div className="wish-compose-head">
            <strong>
              <span className="wish-star">✦</span> 许愿
            </strong>
            <select
              aria-label="许愿模板"
              value={wishId}
              disabled={submitting}
              onChange={(e) => {
                if (custom && !window.confirm('切换模板会替换当前团队和运行设置，保留愿望与引用。继续切换？'))
                  return;
                setCustom(undefined);
                setWishId(e.target.value);
              }}
            >
              <option value="">自定义团队</option>
              {wishes.map(([id, w]) => (
                <option key={id} value={id}>
                  {w.name}
                </option>
              ))}
            </select>
            <button type="button" aria-label="关闭许愿" disabled={submitting} onClick={onClose}>
              ×
            </button>
          </div>
          <div className="wish-compose-body">
            <PromptComposer
              instructions={instructionAssets ?? true}
              variant="compact"
              textareaRef={promptRef}
              value={prompt}
              onChange={setPrompt}
              attachments={images}
              onChangeAttachments={setImages}
              rows={3}
              submitting={submitting}
              disabled={submitting}
              testId="qc-prompt-input"
              showSubmitButton={false}
              onUploadingChange={setUploading}
              rightSlot={referenceButton}
              placeholder="写下你的愿望，描述希望拿到的结果…"
            />
            {(references?.open || !!references?.count) && (
              <div className="qc-references">{referencePicker}</div>
            )}
            {wishConfig ? (
              <WishEditor
                key={wishId}
                config={wishConfig}
                value={team}
                onChange={setCustom}
                onInvalidChange={flag}
              />
            ) : (
              <small>正在加载团队配置…</small>
            )}
          </div>
          <footer className="wish-submit">
            {wishConfig && (
              <SaveWishTemplate
                key={wishId}
                value={team}
                workspaceId={wishConfig.activeWorkspaceId}
                disabled={invalid || submitting}
              />
            )}
            {wishError && <small role="alert">{wishError}</small>}
            <button
              type="button"
              data-testid="qc-prompt-submit-btn"
              disabled={blocked}
              onClick={() => void handleSubmitPrompt()}
            >
              保存草稿
            </button>
            <button
              type="button"
              className="primary"
              disabled={blocked}
              onClick={() => void handleSubmitPrompt(true)}
            >
              开始许愿
            </button>
          </footer>
        </dialog>
      </div>,
      document.querySelector('.studio-root') ?? document.body,
    );
  }

  const modeTitle =
    mode === 'tab' ? '创建下一个节点' : mode === 'multiselect' ? '基于选中项创建节点' : '新建独立节点';

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-label={modeTitle}
      tabIndex={-1}
      className={`canvas-quick-create-popover${chosen ? ' is-step-detail' : ''}`}
      data-testid="canvas-quick-create-popover"
      style={
        centered
          ? {
              left: Math.min(
                anchorClient.x,
                viewport.width / 2 + Math.max(0, (viewport.width - estSize.width) / 2 - 12),
              ),
              top: anchorClient.y,
              transform: 'translate(-50%, -50%)',
              maxHeight: 'calc(100dvh - 32px)',
            }
          : { left: pos.left, top: pos.top }
      }
      onKeyDown={(ev) => {
        if (ev.key === 'Escape' && !document.querySelector('[data-testid=prompt-insert-modal]')) {
          ev.preventDefault();
          ev.stopPropagation();
          if (chosen) {
            setChosen(null);
          } else {
            onClose();
          }
          return;
        }
        if (!chosen) {
          if (ev.key === 'ArrowDown') {
            ev.preventDefault();
            ev.stopPropagation();
            setActiveIndex((cur) => moveQuickCreateSelection(entries, cur, 1));
          } else if (ev.key === 'ArrowUp') {
            ev.preventDefault();
            ev.stopPropagation();
            setActiveIndex((cur) => moveQuickCreateSelection(entries, cur, -1));
          } else if (ev.key === 'Enter') {
            ev.preventDefault();
            ev.stopPropagation();
            const entry = entries[activeIndex];
            if (entry?.kind === 'item') handleSelectEntry(entry);
          }
        }
      }}
    >
      <div className="qc-head">
        {chosen ? (
          <button
            type="button"
            className="qc-back-btn"
            data-testid="qc-back-btn"
            onClick={() => setChosen(null)}
            title="返回选单 (Esc)"
          >
            返回
          </button>
        ) : (
          <span className="qc-title">{modeTitle}</span>
        )}
        {chosen && <span className="qc-chosen-badge">{chosen.label}</span>}
        <button type="button" className="qc-close-btn" onClick={onClose} aria-label="关闭快速创建菜单">
          ×
        </button>
      </div>

      {!chosen ? (
        <div className="qc-menu-list" role="listbox" aria-label={modeTitle}>
          {serialParallelWarning && (
            <div className="notice-banner warn" style={{ fontSize: 11, margin: '2px 4px' }}>
              并行步骤共享目录，可能互相覆盖。请自行处理冲突。
            </div>
          )}
          {entries.map((entry, idx) => {
            if (entry.kind === 'separator') {
              return <hr key={entry.id} className="qc-menu-sep" />;
            }
            const isActive = idx === activeIndex && !entry.disabled;
            return (
              <button
                key={entry.id}
                type="button"
                role="option"
                aria-selected={isActive}
                aria-disabled={entry.disabled ? true : undefined}
                disabled={entry.disabled}
                title={entry.disabledReason}
                data-testid={
                  entry.itemType === 'wish'
                    ? 'qc-item-wish'
                    : entry.itemType === 'assistant'
                      ? 'qc-item-assistant'
                      : entry.itemType === 'branch_fork'
                        ? 'qc-item-branch-fork'
                        : entry.itemType === 'branch_merge'
                          ? 'qc-item-branch-merge'
                          : entry.itemType === 'lock_acquire'
                            ? 'qc-item-lock-acquire'
                            : entry.itemType === 'lock_release'
                              ? 'qc-item-lock-release'
                              : `qc-item-agent-${entry.agentId}`
                }
                className={`qc-menu-item ${isActive ? 'is-active' : ''} ${entry.disabled ? 'is-disabled' : ''} ${entry.itemType === 'assistant' ? 'is-assistant' : ''} ${entry.itemType === 'branch_fork' || entry.itemType === 'branch_merge' || entry.itemType === 'lock_acquire' || entry.itemType === 'lock_release' ? 'is-system' : ''}`}
                onMouseEnter={() => {
                  if (!entry.disabled) setActiveIndex(idx);
                }}
                onClick={() => handleSelectEntry(entry)}
              >
                <div className="qc-menu-item-main">
                  <span className="qc-menu-label">{entry.label}</span>
                  {entry.badge && <span className="qc-menu-badge">{entry.badge}</span>}
                </div>
                {entry.subtitle && (
                  <span className="qc-menu-sub">
                    {entry.engine && <ModelBadge engine={entry.engine} compact />}{' '}
                    {entry.subtitle !== entry.engine && entry.subtitle}
                  </span>
                )}
              </button>
            );
          })}
          <div className="qc-hint mono">↑↓ 选择 · Enter 确认 · Esc 取消</div>
        </div>
      ) : chosen.itemType === 'assistant' || chosen.itemType === 'agent' ? (
        <div className="qc-composer-step">
          {source ? (
            <ConversationContext
              source={source}
              expanded={showContextPreview}
              onToggle={() => setShowContextPreview((v) => !v)}
            />
          ) : mode === 'multiselect' && (contextSummaryLabel || contextItems.length > 0) ? (
            <div className="qc-review-box" data-testid="qc-send-review">
              <div className="qc-review-head">
                <span className="qc-review-title">发送前核对</span>
                {contextPreviewText && (
                  <button
                    type="button"
                    className="qc-ctx-toggle"
                    data-testid="qc-review-preview-toggle"
                    onClick={() => setShowContextPreview((v) => !v)}
                  >
                    {showContextPreview ? '收起上下文' : '查看组装上下文'}
                  </button>
                )}
              </div>
              <div className="qc-review-meta">
                <span>接收方：{chosen.itemType === 'assistant' ? '助理（创建规划任务）' : chosen.label}</span>
                <span>方式：无父独立派生</span>
              </div>
              {contextItems.length > 0 && (
                <div className="qc-review-chips" data-testid="qc-review-chips">
                  {contextItems.map((item) => (
                    <span
                      key={item.id}
                      className="qc-review-chip"
                      title={
                        item.detail
                          ? `${item.kindLabel} · ${item.title} (${item.detail})`
                          : `${item.kindLabel} · ${item.title}`
                      }
                    >
                      <span className="qc-review-chip-kind">{item.kindLabel}</span>
                      <span className="qc-review-chip-title">{item.title}</span>
                    </span>
                  ))}
                </div>
              )}
            </div>
          ) : (
            contextSummaryLabel && (
              <div className="qc-ctx-bar">
                <span>{contextSummaryLabel}</span>
                {contextPreviewText && (
                  <button
                    type="button"
                    className="qc-ctx-toggle"
                    onClick={() => setShowContextPreview((v) => !v)}
                  >
                    {showContextPreview ? '收起' : '预览'}
                  </button>
                )}
              </div>
            )
          )}
          {references && (
            <div className="qc-references">
              <div className="ref-line">
                <span>输入引用　{references.count || '暂无引用'}</span>
                {referenceButton}
              </div>
              {referencePicker}
            </div>
          )}
          {!source && showContextPreview && contextPreviewText && (
            <pre className="qc-ctx-preview mono" data-testid="qc-ctx-preview">
              {contextPreviewText}
            </pre>
          )}
          {stale && (
            <div className="qc-ctx-bar qc-conversation" role="alert">
              <span>
                {refreshing ? '正在刷新引用…' : (refreshState?.error ?? '引用已失效，请刷新并确认后再提交')}
              </span>
              <button className="qc-ctx-toggle" type="button" disabled={refreshing} onClick={refreshReply}>
                刷新引用
              </button>
            </div>
          )}
          <PromptComposer
            instructions={instructionAssets ?? true}
            variant="compact"
            textareaRef={promptRef}
            value={prompt}
            onChange={setPrompt}
            attachments={images}
            onChangeAttachments={setImages}
            onSubmit={handleSubmitPrompt}
            rows={2}
            submitting={submitting}
            allowEmptySubmit={allowEmptySubmit}
            disabled={submitting}
            submitDisabled={stale}
            testId="qc-prompt-input"
            submitTestId="qc-prompt-submit-btn"
            submitLabel={
              submitting
                ? '创建中…'
                : chosen.itemType === 'agent' && !workspaceAvailable
                  ? '保存对话草稿'
                  : mode === 'multiselect'
                    ? chosen.itemType === 'assistant'
                      ? '创建规划节点'
                      : '确认发送'
                    : chosen.itemType === 'assistant'
                      ? '规划草稿'
                      : '发送执行'
            }
            placeholder={
              reply
                ? '可选：补充规划要求或约束，留空则直接基于对话结论规划…'
                : mode === 'multiselect'
                  ? '可选：补充额外指令或约束（留空则直接发送已选素材/节点）…'
                  : chosen.itemType === 'assistant'
                    ? '描述要规划的后续步骤（支持粘贴/上传图片）…'
                    : '输入提示词开始对话（支持粘贴/上传图片）…'
            }
          />
        </div>
      ) : chosen.itemType === 'branch_fork' ? (
        <form
          className="qc-sys-form"
          onSubmit={(ev) => {
            ev.preventDefault();
            void handleSubmitSystemNode();
          }}
        >
          <div className="col" style={{ gap: 4 }}>
            <label htmlFor="qc-fork-base-ctrl" className="muted" style={{ fontSize: 11.5 }}>
              基准分支（当前画布）
            </label>
            <select
              id="qc-fork-base-ctrl"
              data-testid="qc-fork-base-select"
              value={forkSource ? forkSourceKey(forkSource) : ''}
              onChange={(e) =>
                setChosenSource(forkSources.find((s) => forkSourceKey(s) === e.target.value) ?? null)
              }
            >
              {!forkSource && (
                <option disabled value="">
                  请选择有效的画布分支
                </option>
              )}
              {forkSources.map((source) => (
                <option key={forkSourceKey(source)} value={forkSourceKey(source)}>
                  {source.label}
                </option>
              ))}
            </select>
            <span className="muted">
              新节点默认合回所选分支。基线有未提交或未跟踪的文件时会暂停创建，请手动处理后重试。
            </span>
          </div>
          <label className="col" style={{ gap: 4 }}>
            <span className="muted" style={{ fontSize: 11.5 }}>
              新分支名称（留空自动生成）
            </span>
            <input
              ref={branchInputRef}
              data-testid="qc-fork-branch-input"
              value={branchName}
              onChange={(ev) => setBranchName(ev.target.value)}
              placeholder="例如 feat/canvas-v2"
            />
          </label>
          <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
            <button type="button" onClick={() => setChosen(null)}>
              返回
            </button>
            <button
              type="submit"
              className="btn-amber-solid"
              data-testid="qc-fork-submit-btn"
              disabled={submitting || !forkSource}
            >
              {submitting ? '创建中…' : '创建并拉出分支'}
            </button>
          </div>
        </form>
      ) : chosen.itemType === 'lock_acquire' || chosen.itemType === 'lock_release' ? (
        <form
          className="qc-sys-form"
          onSubmit={(ev) => {
            ev.preventDefault();
            void handleSubmitSystemNode();
          }}
        >
          <div className="col" style={{ gap: 6 }}>
            <span className="muted" style={{ fontSize: 11.5 }}>
              {chosen.itemType === 'lock_acquire'
                ? '选择需要申请的资源锁（未获锁前阻塞下游排队）'
                : '选择要释放的资源锁（留空默认释放上游全部已持锁）'}
            </span>
            <div className="col" style={{ gap: 4, maxHeight: 160, overflowY: 'auto' }}>
              {!resourceLocksEnabled && (
                <div className="notice-banner warn" style={{ fontSize: 11 }}>
                  当前工作区未启用资源锁，执行时将跳过排队。
                </div>
              )}
              {availableLocks.map((lockRule) => {
                const scopedId =
                  lockRule.scope === 'global' ? `global:${lockRule.id}` : `workspace:${lockRule.id}`;
                const checked = selectedLockIds.includes(scopedId) || selectedLockIds.includes(lockRule.id);
                return (
                  <label key={scopedId} className="row" style={{ gap: 6, fontSize: 12, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setSelectedLockIds((prev) =>
                          checked
                            ? prev.filter((x) => x !== scopedId && x !== lockRule.id)
                            : [...prev, scopedId],
                        )
                      }
                    />
                    <span className="pill">{lockRule.scope === 'global' ? '全局' : '工作区'}</span>
                    <span>{lockRule.label ?? lockRule.id}</span>
                    <span className="pill mono">{lockRule.id}</span>
                    <span className="muted mono" style={{ fontSize: 11 }}>
                      上限 {lockRule.capacity ?? 1}
                    </span>
                  </label>
                );
              })}
            </div>
            <input
              ref={branchInputRef}
              data-testid="qc-lock-custom-input"
              value={customLockId}
              onChange={(ev) => setCustomLockId(ev.target.value)}
              placeholder="可选：自定义锁标识（如 db-migrate）"
            />
          </div>
          <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
            <button type="button" onClick={() => setChosen(null)}>
              返回
            </button>
            <button
              type="submit"
              className="btn-amber-solid"
              data-testid={
                chosen.itemType === 'lock_acquire'
                  ? 'qc-lock-acquire-submit-btn'
                  : 'qc-lock-release-submit-btn'
              }
              disabled={
                submitting ||
                (chosen.itemType === 'lock_acquire' && selectedLockIds.length === 0 && !customLockId.trim())
              }
            >
              {submitting
                ? '创建中…'
                : chosen.itemType === 'lock_acquire'
                  ? '创建申请锁节点'
                  : '创建释放锁节点'}
            </button>
          </div>
        </form>
      ) : (
        <form
          className="qc-sys-form"
          onSubmit={(ev) => {
            ev.preventDefault();
            void handleSubmitSystemNode();
          }}
        >
          <div className="col" style={{ gap: 4 }}>
            <label htmlFor="qc-merge-target-ctrl" className="muted" style={{ fontSize: 11.5 }}>
              目标分支（同目标分支将自动串行排队）
            </label>
            {availableBranches.length > 0 ? (
              <select
                id="qc-merge-target-ctrl"
                data-testid="qc-merge-target-select"
                value={targetBranch}
                onChange={(ev) => setTargetBranch(ev.target.value)}
              >
                {targetBranch && !availableBranches.some((b) => b.name === targetBranch) && (
                  <option value={targetBranch}>{targetBranch}</option>
                )}
                {availableBranches.map((b) => (
                  <option key={b.name} value={b.name}>
                    {b.label}
                  </option>
                ))}
              </select>
            ) : (
              <input
                id="qc-merge-target-ctrl"
                ref={branchInputRef}
                data-testid="qc-merge-target-input"
                value={targetBranch}
                onChange={(ev) => setTargetBranch(ev.target.value)}
                placeholder="main 或父规划分支"
              />
            )}
            {branchesLoading && (
              <span className="muted" style={{ fontSize: 10.5 }}>
                正在加载仓库分支…
              </span>
            )}
          </div>
          <label className="col" style={{ gap: 4 }}>
            <span className="muted" style={{ fontSize: 11.5 }}>
              合回方式
            </span>
            <select
              value={landingStyle}
              onChange={(ev) => setLandingStyle(ev.target.value as 'merge' | 'squash' | 'ff_only')}
            >
              <option value="squash">压平单提交 (squash)</option>
              <option value="merge">保留历史 (--no-ff)</option>
              <option value="ff_only">仅快进 (ff-only)</option>
            </select>
          </label>
          <label className="row" style={{ gap: 6, fontSize: 12, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={releaseAfter}
              onChange={(ev) => setReleaseAfter(ev.target.checked)}
            />
            <span>合回后清理源分支工作目录</span>
          </label>
          <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
            <button type="button" onClick={() => setChosen(null)}>
              返回
            </button>
            <button
              type="submit"
              className="btn-amber-solid"
              data-testid="qc-merge-submit-btn"
              disabled={submitting}
            >
              {submitting ? '创建中…' : '创建合回草稿'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
