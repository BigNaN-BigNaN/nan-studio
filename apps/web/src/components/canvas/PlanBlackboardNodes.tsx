import { type CanvasStickyNote, getStickyDisplayTitle, normalizeStickyTitle } from '@nan-studio/protocol';
import type { Node, NodeProps } from '@xyflow/react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  computeStickyTextareaHeightPx,
  isStickyBodyOverLimit,
  shouldClampStickyBody,
  shouldEnterStickyBodyEdit,
  shouldShowStickyExpandToggle,
} from './canvasViewModel.js';

export interface StickyRfNodeData extends Record<string, unknown> {
  readonly kindTag: 'bbSticky';
  readonly sticky: CanvasStickyNote;
  readonly isChecked: boolean;
  readonly isMultiSelectActive: boolean;
  readonly isDimmed?: boolean;
  readonly onUpdateStickyTitle: (stickyId: string, tag: string) => void;
  readonly onUpdateStickyText: (stickyId: string, text: string) => void;
}

export function PlanStickyRfNode({ data, selected }: NodeProps<Node<StickyRfNodeData>>) {
  const {
    sticky,
    isChecked,
    isMultiSelectActive,
    isDimmed = false,
    onUpdateStickyTitle,
    onUpdateStickyText,
  } = data;

  const displayTitle = getStickyDisplayTitle(sticky);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(displayTitle ?? '');
  const [isEditingBody, setIsEditingBody] = useState(false);
  const [expandedLong, setExpandedLong] = useState(false);
  const [isLongContent, setIsLongContent] = useState(false);

  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const readonlyBodyRef = useRef<HTMLButtonElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (editingTitle) {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    }
  }, [editingTitle]);

  useEffect(() => {
    if (!isEditingBody) return;
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    const len = el.value.length;
    el.setSelectionRange(len, len);
  }, [isEditingBody]);

  const syncBodyMetrics = useCallback(() => {
    if (isEditingBody) {
      const el = textareaRef.current;
      if (!el) return;
      el.style.height = 'auto';
      const fullH = el.scrollHeight;
      el.style.height = `${computeStickyTextareaHeightPx(fullH)}px`;
      setIsLongContent(isStickyBodyOverLimit(sticky.text, fullH));
      return;
    }

    const el = readonlyBodyRef.current;
    if (!el) return;
    const wasClamped = el.classList.contains('is-clamped');
    if (wasClamped) el.classList.remove('is-clamped');
    const fullH = el.scrollHeight;
    if (wasClamped) el.classList.add('is-clamped');
    const exceeds = isStickyBodyOverLimit(sticky.text, fullH);
    setIsLongContent(exceeds);
    if (!exceeds) {
      setExpandedLong(false);
    }
  }, [sticky.text, isEditingBody]);

  useLayoutEffect(() => {
    syncBodyMetrics();
  }, [syncBodyMetrics]);

  const commitTitle = () => {
    onUpdateStickyTitle(sticky.id, normalizeStickyTitle(titleDraft));
    setEditingTitle(false);
  };

  const showClamp = shouldClampStickyBody({ isEditingBody, isLongContent, expandedLong });

  return (
    <div
      className={`bb-sticky bb-sticky-${sticky.color} ${selected ? 'is-selected' : ''} ${isChecked ? 'is-multi-selected' : ''} ${isDimmed ? 'is-focus-dimmed' : ''}`}
      style={{ width: sticky.width }}
      data-cm-type="bb-sticky"
      data-cm-id={sticky.id}
      data-sticky-id={sticky.id}
      data-testid={`canvas-sticky-${sticky.id}`}
    >
      {isMultiSelectActive && isChecked && (
        <div className="bb-select-check" aria-hidden="true">
          ✓
        </div>
      )}

      <div className="bb-sticky-top">
        {editingTitle ? (
          <input
            ref={titleInputRef}
            type="text"
            className="bb-sticky-title-input nodrag nopan nowheel"
            aria-label="便签标题"
            placeholder="输入标题，清空恢复无标题"
            value={titleDraft}
            onMouseDown={(ev) => ev.stopPropagation()}
            onChange={(ev) => setTitleDraft(ev.target.value)}
            onBlur={commitTitle}
            onKeyDown={(ev) => {
              if (ev.key === 'Enter') {
                ev.preventDefault();
                commitTitle();
              } else if (ev.key === 'Escape') {
                ev.preventDefault();
                setEditingTitle(false);
                setTitleDraft(displayTitle ?? '');
              }
            }}
          />
        ) : displayTitle ? (
          <button
            type="button"
            className="bb-sticky-header nodrag nopan"
            title="点击编辑标题"
            onClick={(ev) => {
              ev.stopPropagation();
              setTitleDraft(displayTitle);
              setEditingTitle(true);
            }}
          >
            {displayTitle}
          </button>
        ) : (
          <button
            type="button"
            className="bb-sticky-add-title nodrag nopan"
            data-testid={`sticky-add-title-${sticky.id}`}
            onClick={(ev) => {
              ev.stopPropagation();
              setTitleDraft('');
              setEditingTitle(true);
            }}
          >
            + 添加标题
          </button>
        )}
      </div>

      {isEditingBody ? (
        <textarea
          ref={textareaRef}
          className="bb-sticky-body is-editing nodrag nopan nowheel"
          aria-label="便签内容"
          placeholder="输入想法或需求批注…"
          value={sticky.text}
          rows={2}
          onMouseDown={(ev) => ev.stopPropagation()}
          onClick={(ev) => ev.stopPropagation()}
          onBlur={() => setIsEditingBody(false)}
          onKeyDown={(ev) => {
            if (ev.key === 'Escape') {
              ev.preventDefault();
              ev.stopPropagation();
              setIsEditingBody(false);
            }
          }}
          onChange={(ev) => onUpdateStickyText(sticky.id, ev.target.value)}
        />
      ) : (
        <button
          ref={readonlyBodyRef}
          type="button"
          aria-label="编辑便签内容"
          className={`bb-sticky-body ${showClamp ? 'is-clamped' : ''}`}
          data-testid={`sticky-body-${sticky.id}`}
          onMouseDown={(ev) => {
            dragStartRef.current = { x: ev.clientX, y: ev.clientY };
          }}
          onClick={(ev) => {
            const start = dragStartRef.current;
            dragStartRef.current = null;
            const dragDistancePx = start ? Math.hypot(ev.clientX - start.x, ev.clientY - start.y) : 0;
            if (
              shouldEnterStickyBodyEdit({
                ctrlKey: ev.ctrlKey,
                metaKey: ev.metaKey,
                shiftKey: ev.shiftKey,
                dragDistancePx,
              })
            ) {
              ev.stopPropagation();
              setIsEditingBody(true);
            }
          }}
        >
          {sticky.text.length > 0 ? (
            sticky.text
          ) : (
            <span className="bb-sticky-body-placeholder">输入想法或需求批注…</span>
          )}
        </button>
      )}

      {shouldShowStickyExpandToggle({ isEditingBody, isLongContent }) && (
        <button
          type="button"
          className="bb-sticky-expand-btn nodrag nopan"
          data-testid={`sticky-expand-${sticky.id}`}
          onMouseDown={(ev) => ev.stopPropagation()}
          onClick={(ev) => {
            ev.stopPropagation();
            setExpandedLong((v) => !v);
          }}
        >
          {expandedLong ? '收起 ▴' : '展开全文 ▾'}
        </button>
      )}
    </div>
  );
}
