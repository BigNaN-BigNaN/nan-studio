import {
  MAX_TASK_TAG_LENGTH,
  MAX_TASK_TAGS,
  MAX_TASK_TITLE_LENGTH,
  normalizeTaskTags,
  normalizeTaskTitle,
} from '@nan-studio/protocol';
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

const INITIAL_TAG_SUGGESTIONS = ['需求', '排障', '调研', '发布'] as const;

export interface PinIconProps {
  readonly filled?: boolean;
  readonly size?: number;
  readonly className?: string;
}

export function PinIcon({ filled = false, size = 13, className }: PinIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      {filled ? (
        <>
          <path
            d="M9.6 2.1L13.9 6.4L12.7 7.6L10.9 7.1L8.1 9.9L8.5 11.8L7.4 12.9L3.1 8.6L4.2 7.5L6.1 7.9L8.9 5.1L8.4 3.3L9.6 2.1Z"
            fill="currentColor"
          />
          <path d="M5.2 10.8L2.2 13.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </>
      ) : (
        <path
          d="M9.6 2.3L13.7 6.4M10.4 3.1L6.8 6.7C5.8 6.9 4.8 7.4 4.0 8.2L7.8 12.0C8.6 11.2 9.1 10.2 9.3 9.2L12.9 5.6M5.8 10.2L2.2 13.8"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

export interface PinToggleButtonProps {
  readonly pinned: boolean;
  readonly busy?: boolean;
  readonly disabled?: boolean;
  readonly size?: 'sm' | 'md';
  readonly testId?: string;
  readonly onToggle: () => void;
}

export function PinToggleButton({
  pinned,
  busy = false,
  disabled = false,
  size = 'sm',
  testId,
  onToggle,
}: PinToggleButtonProps) {
  const isDisabled = disabled || busy;
  return (
    <button
      type="button"
      className="ns-pin-btn"
      data-pinned={pinned ? 'true' : 'false'}
      data-size={size}
      data-testid={testId}
      aria-pressed={pinned}
      aria-label={pinned ? '取消持续关注' : '持续关注'}
      title={pinned ? '取消持续关注' : '持续关注（置顶跟踪）'}
      disabled={isDisabled}
      onClick={(e) => {
        e.stopPropagation();
        if (!isDisabled) onToggle();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
      }}
    >
      <PinIcon filled={pinned} size={size === 'sm' ? 12 : 14} />
    </button>
  );
}

export interface InlineTitleEditorProps {
  readonly title: string;
  readonly editing?: boolean;
  readonly onEditingChange?: (editing: boolean) => void;
  readonly onSave: (nextTitle: string) => Promise<void> | void;
  readonly className?: string;
  readonly doubleClickEdit?: boolean;
  readonly showEditButton?: boolean;
  readonly stopRowClick?: boolean;
  readonly testIdPrefix?: string;
}

export function InlineTitleEditor({
  title,
  editing: controlledEditing,
  onEditingChange,
  onSave,
  className,
  doubleClickEdit = false,
  showEditButton = true,
  stopRowClick = true,
  testIdPrefix,
}: InlineTitleEditorProps) {
  const [uncontrolledEditing, setUncontrolledEditing] = useState(false);
  const isEditing = controlledEditing ?? uncontrolledEditing;
  const setEditing = (next: boolean) => {
    if (controlledEditing === undefined) setUncontrolledEditing(next);
    onEditingChange?.(next);
  };

  const [draft, setDraft] = useState(title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelGuardRef = useRef(false);

  useEffect(() => {
    if (!isEditing) {
      setDraft(title);
      setError('');
    }
  }, [title, isEditing]);

  useEffect(() => {
    if (!isEditing) return;
    cancelGuardRef.current = false;
    setDraft(title);
    setError('');
    const id = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(id);
  }, [isEditing, title]);

  const commit = async () => {
    if (saving || cancelGuardRef.current) return;
    const normalized = normalizeTaskTitle(draft);
    if (!normalized) {
      setError('标题不能为空');
      inputRef.current?.focus();
      return;
    }
    if (normalized === title) {
      setError('');
      setEditing(false);
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSave(normalized);
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const cancel = () => {
    cancelGuardRef.current = true;
    setDraft(title);
    setError('');
    setEditing(false);
  };

  if (isEditing) {
    return (
      <span className={`ns-inline-title-edit ${className ?? ''}`}>
        <input
          ref={inputRef}
          type="text"
          data-handles-escape=""
          className="ns-inline-title-input"
          data-testid={testIdPrefix ? `${testIdPrefix}-input` : undefined}
          value={draft}
          maxLength={MAX_TASK_TITLE_LENGTH}
          disabled={saving}
          aria-label="编辑标题"
          onChange={(e) => {
            setDraft(e.target.value);
            if (error) setError('');
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              void commit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              cancel();
            }
          }}
          onBlur={() => {
            if (cancelGuardRef.current || saving) return;
            if (!draft.trim()) {
              cancel();
              return;
            }
            void commit();
          }}
        />
        {error && (
          <span className="ns-inline-title-err" role="alert">
            {error}
          </span>
        )}
      </span>
    );
  }

  return (
    <span className={`ns-inline-title-wrap ${className ?? ''}`}>
      {doubleClickEdit ? (
        <button
          type="button"
          className="ns-inline-title-text"
          title={title}
          data-testid={testIdPrefix ? `${testIdPrefix}-text` : undefined}
          onDoubleClick={() => setEditing(true)}
          onClick={(event) => {
            if (event.detail === 0) setEditing(true);
          }}
        >
          {title}
        </button>
      ) : (
        <span
          className="ns-inline-title-text"
          title={title}
          data-testid={testIdPrefix ? `${testIdPrefix}-text` : undefined}
        >
          {title}
        </span>
      )}
      {showEditButton && (
        <button
          type="button"
          className="ns-inline-edit-btn"
          data-testid={testIdPrefix ? `${testIdPrefix}-edit-btn` : undefined}
          title="重命名"
          aria-label="重命名"
          onClick={(e) => {
            if (stopRowClick) e.stopPropagation();
            setEditing(true);
          }}
        >
          ✎
        </button>
      )}
    </span>
  );
}

export interface TagPopoverPosition {
  readonly mode: 'floating' | 'sheet';
  readonly placement: 'up' | 'down';
  readonly left: number;
  readonly top?: number;
  readonly bottom?: number;
  readonly width: number;
  readonly maxHeight: number;
}

export function computeTagPopoverPosition(
  triggerRect: {
    readonly left: number;
    readonly right: number;
    readonly top: number;
    readonly bottom: number;
  },
  viewport: { readonly width: number; readonly height: number },
  align: 'left' | 'right' = 'left',
  island?: Pick<DOMRect, 'bottom'>,
): TagPopoverPosition {
  if (viewport.width <= 639) {
    return {
      mode: 'sheet',
      placement: 'up',
      left: 0,
      width: viewport.width,
      maxHeight: Math.round(viewport.height * 0.65),
    };
  }
  const margin = 8;
  const gap = island ? 8 : 6;
  const bottom = island?.bottom ?? triggerRect.bottom;
  const width = Math.min(248, Math.max(176, viewport.width - margin * 2));
  const rawLeft = align === 'right' ? triggerRect.right - width : triggerRect.left;
  const left = Math.max(margin, Math.min(rawLeft, viewport.width - width - margin));
  const spaceBelow = Math.max(0, viewport.height - bottom - gap - margin);
  const spaceAbove = Math.max(0, triggerRect.top - gap - margin);
  const placement: 'up' | 'down' = spaceBelow < 240 && spaceAbove > spaceBelow ? 'up' : 'down';
  if (placement === 'up') {
    return {
      mode: 'floating',
      placement,
      left,
      bottom: Math.max(margin, viewport.height - triggerRect.top + gap),
      width,
      maxHeight: Math.max(140, Math.min(320, spaceAbove)),
    };
  }
  return {
    mode: 'floating',
    placement,
    left,
    top: Math.max(margin, bottom + gap),
    width,
    maxHeight: Math.max(140, Math.min(320, spaceBelow)),
  };
}

export interface TagPickerPopoverProps {
  readonly tags: readonly string[];
  readonly allTags: readonly { readonly tag: string; readonly count: number }[];
  readonly onChangeTags: (nextTags: readonly string[]) => Promise<void> | void;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly triggerLabel?: string;
  readonly triggerTitle?: string;
  readonly hideTrigger?: boolean;
  readonly align?: 'left' | 'right';
  readonly disabled?: boolean;
  readonly testId?: string;
}

export function TagPickerPopover({
  tags,
  allTags,
  onChangeTags,
  open: controlledOpen,
  onOpenChange,
  triggerLabel,
  triggerTitle = '管理标签',
  hideTrigger = false,
  align = 'left',
  disabled = false,
  testId,
}: TagPickerPopoverProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isOpen = controlledOpen ?? uncontrolledOpen;
  const setOpen = useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [controlledOpen, onOpenChange],
  );

  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [popoverPos, setPopoverPos] = useState<TagPopoverPosition | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const normalizedTags = useMemo(() => normalizeTaskTags(tags), [tags]);
  const selectedKeys = useMemo(() => new Set(normalizedTags.map((t) => t.toLowerCase())), [normalizedTags]);
  const atLimit = normalizedTags.length >= MAX_TASK_TAGS;

  useLayoutEffect(() => {
    if (!isOpen) {
      setPopoverPos(null);
      return;
    }
    const updatePosition = () => {
      if (!wrapRef.current) return;
      const island = wrapRef.current.closest('.hud-identity')?.getBoundingClientRect();
      const rect = hideTrigger && island ? island : wrapRef.current.getBoundingClientRect();
      setPopoverPos(
        computeTagPopoverPosition(
          rect,
          { width: window.innerWidth, height: window.innerHeight },
          align,
          island,
        ),
      );
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [isOpen, align, hideTrigger]);

  useEffect(() => {
    if (!isOpen) {
      setQuery('');
      setError('');
      return;
    }
    const id = window.setTimeout(() => inputRef.current?.focus({ preventScroll: true }), 0);
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!wrapRef.current?.contains(target) && !popoverRef.current?.contains(target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.clearTimeout(id);
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [isOpen, setOpen]);

  const cleanQuery = query.trim().replace(/\s+/g, ' ').slice(0, MAX_TASK_TAG_LENGTH);
  const cleanQueryKey = cleanQuery.toLowerCase();

  const candidateTags = useMemo(() => {
    const map = new Map<string, { tag: string; count: number; selected: boolean }>();
    for (const t of normalizedTags) {
      map.set(t.toLowerCase(), { tag: t, count: 0, selected: true });
    }
    for (const item of allTags) {
      const key = item.tag.toLowerCase();
      const existing = map.get(key);
      if (existing) {
        existing.count = item.count;
      } else {
        map.set(key, { tag: item.tag, count: item.count, selected: false });
      }
    }
    const list = [...map.values()];
    const filtered = cleanQueryKey
      ? list.filter((item) => item.tag.toLowerCase().includes(cleanQueryKey))
      : list;
    return filtered.sort((a, b) => {
      if (a.selected !== b.selected) return a.selected ? -1 : 1;
      if (b.count !== a.count) return b.count - a.count;
      return a.tag.localeCompare(b.tag, 'zh-Hans-CN');
    });
  }, [normalizedTags, allTags, cleanQueryKey]);

  const hasExactMatch = useMemo(() => {
    if (!cleanQueryKey) return true;
    if (selectedKeys.has(cleanQueryKey)) return true;
    return allTags.some((t) => t.tag.toLowerCase() === cleanQueryKey);
  }, [cleanQueryKey, selectedKeys, allTags]);

  const applyTags = async (next: readonly string[]) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await onChangeTags(normalizeTaskTags(next));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const toggleTag = (tag: string) => {
    const key = tag.toLowerCase();
    if (selectedKeys.has(key)) {
      void applyTags(normalizedTags.filter((t) => t.toLowerCase() !== key));
      return;
    }
    if (atLimit) {
      setError(`最多 ${MAX_TASK_TAGS} 个标签`);
      return;
    }
    void applyTags([...normalizedTags, tag]);
  };

  const createAndSelect = async () => {
    if (!cleanQuery || hasExactMatch) return;
    if (atLimit) {
      setError(`最多 ${MAX_TASK_TAGS} 个标签`);
      return;
    }
    setQuery('');
    await applyTags([...normalizedTags, cleanQuery]);
  };

  const showQuickSuggestions = allTags.length === 0 && !cleanQueryKey;
  const floatingStyle: CSSProperties | undefined =
    popoverPos?.mode === 'floating'
      ? {
          position: 'fixed',
          left: popoverPos.left,
          top: popoverPos.top ?? 'auto',
          bottom: popoverPos.bottom ?? 'auto',
          width: popoverPos.width,
          maxHeight: popoverPos.maxHeight,
        }
      : undefined;

  return (
    <div ref={wrapRef} className="ns-tag-picker-wrap">
      {!hideTrigger && (
        <button
          type="button"
          className="ns-tag-add-btn"
          data-testid={testId ? `${testId}-trigger` : undefined}
          title={triggerTitle}
          aria-label={triggerTitle}
          aria-expanded={isOpen}
          disabled={disabled}
          onClick={(e) => {
            e.stopPropagation();
            setOpen(!isOpen);
          }}
        >
          {triggerLabel ?? (normalizedTags.length > 0 ? '+' : '+ 标签')}
        </button>
      )}
      {isOpen && (
        <>
          <div className="ns-tag-popover-backdrop" aria-hidden="true" />
          <div
            ref={popoverRef}
            className="ns-tag-popover"
            data-testid={testId ? `${testId}-popover` : 'tag-picker-popover'}
            data-align={align}
            data-placement={popoverPos?.placement ?? 'down'}
            style={floatingStyle}
            role="dialog"
            aria-label="管理标签"
          >
            <div className="ns-tag-popover-head">
              <input
                ref={inputRef}
                type="text"
                className="ns-tag-popover-input"
                data-testid="tag-picker-input"
                placeholder="搜索或新建标签…"
                maxLength={MAX_TASK_TAG_LENGTH}
                value={query}
                disabled={busy}
                onChange={(e) => {
                  setQuery(e.target.value);
                  if (error) setError('');
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Enter' && cleanQuery) {
                    e.preventDefault();
                    if (!hasExactMatch) {
                      void createAndSelect();
                    } else {
                      const exact = candidateTags.find((c) => c.tag.toLowerCase() === cleanQueryKey);
                      if (exact) {
                        setQuery('');
                        toggleTag(exact.tag);
                      }
                    }
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setOpen(false);
                  }
                }}
              />
              <button
                type="button"
                className="ns-tag-popover-close"
                aria-label="关闭"
                onClick={() => setOpen(false)}
              >
                ✕
              </button>
            </div>

            {atLimit && <div className="ns-tag-popover-hint">已达上限（最多 {MAX_TASK_TAGS} 个标签）</div>}
            {error && (
              <div className="ns-tag-popover-err" role="alert">
                {error}
              </div>
            )}

            <div className="ns-tag-popover-list">
              {!hasExactMatch && cleanQuery && (
                <button
                  type="button"
                  className="ns-tag-popover-create"
                  data-testid="tag-picker-create-btn"
                  disabled={busy || atLimit}
                  onClick={() => void createAndSelect()}
                >
                  回车创建「{cleanQuery}」
                </button>
              )}

              {candidateTags.map((item) => (
                <button
                  key={item.tag}
                  type="button"
                  className="ns-tag-popover-item"
                  data-selected={item.selected ? 'true' : 'false'}
                  disabled={busy || (!item.selected && atLimit)}
                  onClick={() => toggleTag(item.tag)}
                >
                  <span className="ns-tag-popover-check" aria-hidden="true">
                    {item.selected ? '✓' : ''}
                  </span>
                  <span className="ns-tag-popover-name">#{item.tag}</span>
                  {item.count > 0 && <span className="ns-tag-popover-count">{item.count}</span>}
                </button>
              ))}

              {showQuickSuggestions && (
                <div className="ns-tag-popover-suggest">
                  <span className="ns-tag-popover-suggest-label">快捷建议</span>
                  <div className="ns-tag-popover-suggest-row">
                    {INITIAL_TAG_SUGGESTIONS.map((sug) => (
                      <button
                        key={sug}
                        type="button"
                        className="ns-tag-suggest-chip"
                        disabled={busy || atLimit}
                        onClick={() => toggleTag(sug)}
                      >
                        + {sug}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {!showQuickSuggestions && candidateTags.length === 0 && hasExactMatch && (
                <div className="ns-tag-popover-empty">暂无匹配标签</div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export interface InlineTagListProps {
  readonly tags?: readonly string[];
  readonly maxVisible?: number;
  readonly activeTag?: string;
  readonly onTagClick?: (tag: string) => void;
  readonly allTags: readonly { readonly tag: string; readonly count: number }[];
  readonly onChangeTags: (nextTags: readonly string[]) => Promise<void> | void;
  readonly pickerOpen?: boolean;
  readonly onPickerOpenChange?: (open: boolean) => void;
  readonly hideAddButton?: boolean;
  readonly disabled?: boolean;
  readonly testId?: string;
}

export function InlineTagList({
  tags,
  maxVisible = 2,
  activeTag,
  onTagClick,
  allTags,
  onChangeTags,
  pickerOpen,
  onPickerOpenChange,
  hideAddButton = false,
  disabled = false,
  testId,
}: InlineTagListProps) {
  const list = useMemo(() => normalizeTaskTags(tags), [tags]);
  const visible = list.slice(0, maxVisible);
  const overflowCount = Math.max(0, list.length - visible.length);
  const activeKey = activeTag?.toLowerCase();

  return (
    <div className="ns-inline-tags">
      {visible.map((tag) => {
        const isActive = Boolean(activeKey && tag.toLowerCase() === activeKey);
        return (
          <span key={tag} className="ns-tag-pill" data-active={isActive ? 'true' : 'false'}>
            <button
              type="button"
              className="ns-tag-pill-btn"
              title={`#${tag}${onTagClick ? '（点击筛选）' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                onTagClick?.(tag);
              }}
            >
              #{tag}
            </button>
            <button
              type="button"
              className="ns-tag-pill-remove"
              title={`移除标签 ${tag}`}
              aria-label={`移除标签 ${tag}`}
              disabled={disabled}
              onClick={(e) => {
                e.stopPropagation();
                void onChangeTags(list.filter((t) => t.toLowerCase() !== tag.toLowerCase()));
              }}
            >
              ×
            </button>
          </span>
        );
      })}
      {overflowCount > 0 && (
        <button
          type="button"
          className="ns-tag-overflow-pill"
          title={list
            .slice(maxVisible)
            .map((t) => `#${t}`)
            .join(' ')}
          onClick={(e) => {
            e.stopPropagation();
            onPickerOpenChange?.(true);
          }}
        >
          +{overflowCount}
        </button>
      )}
      <TagPickerPopover
        tags={list}
        allTags={allTags}
        onChangeTags={onChangeTags}
        {...(pickerOpen !== undefined ? { open: pickerOpen } : {})}
        {...(onPickerOpenChange !== undefined ? { onOpenChange: onPickerOpenChange } : {})}
        hideTrigger={hideAddButton}
        disabled={disabled}
        {...(testId !== undefined ? { testId } : {})}
      />
    </div>
  );
}
