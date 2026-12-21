import {
  type CanvasArea,
  type CanvasStickyNote,
  COLLAPSED_AREA_HEIGHT,
  getStickyDisplayTitle,
  normalizeStickyTitle,
} from '@nan-studio/protocol';
import { Handle, type Node, type NodeProps, Position, useUpdateNodeInternals } from '@xyflow/react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  isStickyBodyOverLimit,
  STICKY_LINE_HEIGHT_PX,
  STICKY_MAX_COLLAPSED_LINES,
  shouldClampStickyBody,
} from './canvasViewModel.js';

export interface AreaRfNodeData extends Record<string, unknown> {
  readonly kindTag: 'bbArea';
  readonly area: CanvasArea;
  readonly workCount: number;
  readonly completedCount: number;
  readonly conflictCount: number;
  readonly pendingGateCount: number;
  readonly stickyCount: number;
  readonly strokeCount: number;
  readonly isChecked: boolean;
  readonly isMultiSelectActive: boolean;
  readonly isDimmed?: boolean;
  readonly onToggleCollapse: (areaId: string) => void;
  readonly onRenameArea: (areaId: string, title: string) => void;
  readonly onResizeArea: (areaId: string, width: number, height: number) => void;
}

export interface StickyRfNodeData extends Record<string, unknown> {
  readonly kindTag: 'bbSticky';
  readonly sticky: CanvasStickyNote;
  readonly isChecked: boolean;
  readonly isMultiSelectActive: boolean;
  readonly isDimmed?: boolean;
  readonly onUpdateStickyTitle: (stickyId: string, tag: string) => void;
  readonly onUpdateStickyText: (stickyId: string, text: string) => void;
}

function formatAreaCollapsedSummary(data: AreaRfNodeData): string {
  const statusParts: string[] = [];
  if (data.completedCount > 0) statusParts.push(`${data.completedCount} 完成`);
  if (data.conflictCount > 0) statusParts.push(`${data.conflictCount} 冲突`);
  if (data.pendingGateCount > 0) statusParts.push(`${data.pendingGateCount} 待验收`);
  const statusSegment = statusParts.length > 0 ? statusParts.join('/') : '待启动';
  return `${data.workCount} 个 Work · ${statusSegment} · ${data.stickyCount} 便签`;
}

export function PlanAreaRfNode({ data, selected }: NodeProps<Node<AreaRfNodeData>>) {
  const {
    area,
    isChecked,
    isMultiSelectActive,
    isDimmed = false,
    onToggleCollapse,
    onRenameArea,
    onResizeArea,
  } = data;

  const updateNodeInternals = useUpdateNodeInternals();
  const prevCollapsedRef = useRef(area.collapsed);
  const collapsedWidth = Math.min(340, Math.max(240, area.width));

  useEffect(() => {
    if (prevCollapsedRef.current === area.collapsed) return;
    prevCollapsedRef.current = area.collapsed;
    const raf = window.requestAnimationFrame(() => {
      updateNodeInternals(area.id);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [area.id, area.collapsed, updateNodeInternals]);

  return (
    <div
      className={`bb-area bb-area-drag-handle bb-area-${area.color} ${area.collapsed ? 'is-collapsed' : ''} ${selected ? 'is-selected' : ''} ${isChecked ? 'is-multi-selected' : ''} ${isDimmed ? 'is-focus-dimmed' : ''}`}
      style={{
        width: area.collapsed ? collapsedWidth : area.width,
        ...(area.collapsed ? { minHeight: COLLAPSED_AREA_HEIGHT } : { height: area.height }),
      }}
      data-cm-type="bb-area"
      data-cm-id={area.id}
      data-area-id={area.id}
      data-testid={`canvas-area-${area.id}`}
    >
      <Handle type="target" position={Position.Left} id="in" className="bb-area-handle" />
      <Handle type="source" position={Position.Right} id="out" className="bb-area-handle" />

      {isMultiSelectActive && isChecked && (
        <div className="bb-select-check" aria-hidden="true">
          ✓
        </div>
      )}

      <div className="bb-area-header bb-area-drag-handle">
        <div className="bb-area-title-pill">
          <button
            type="button"
            className="bb-collapse-btn nodrag nopan"
            data-testid={`area-collapse-${area.id}`}
            title={area.collapsed ? '展开 Area' : '折叠 Area'}
            aria-label={area.collapsed ? '展开 Area' : '折叠 Area'}
            onClick={(ev) => {
              ev.stopPropagation();
              onToggleCollapse(area.id);
            }}
          >
            {area.collapsed ? '▸' : '▾'}
          </button>
          <input
            type="text"
            className="bb-area-title-text nodrag nopan nowheel"
            aria-label="Area 标题"
            value={area.title}
            onMouseDown={(ev) => ev.stopPropagation()}
            onChange={(ev) => onRenameArea(area.id, ev.target.value)}
          />
        </div>
      </div>

      {area.collapsed && (
        <div className="bb-area-summary" data-testid={`area-summary-${area.id}`}>
          <span className="bb-area-summary-text">{formatAreaCollapsedSummary(data)}</span>
        </div>
      )}

      {!area.collapsed && (
        <button
          type="button"
          className="bb-resize-handle nodrag nopan"
          aria-label="调整 Area 大小"
          title="拖拽扩展 Area 大小"
          onMouseDown={(ev) => {
            if (ev.button !== 0) return;
            ev.stopPropagation();
            const startX = ev.clientX;
            const startY = ev.clientY;
            const origW = area.width;
            const origH = area.height;
            const onMove = (m: MouseEvent) => {
              onResizeArea(area.id, origW + (m.clientX - startX), origH + (m.clientY - startY));
            };
            const onUp = () => {
              window.removeEventListener('mousemove', onMove);
              window.removeEventListener('mouseup', onUp);
            };
            window.addEventListener('mousemove', onMove);
            window.addEventListener('mouseup', onUp);
          }}
        />
      )}
    </div>
  );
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
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (editingTitle) {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    }
  }, [editingTitle]);

  const syncTextareaHeight = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const fullH = el.scrollHeight;
    const maxCollapsedH = STICKY_LINE_HEIGHT_PX * STICKY_MAX_COLLAPSED_LINES;
    const exceeds = isStickyBodyOverLimit(sticky.text, fullH);
    setIsLongContent(exceeds);
    if (!isEditingBody && exceeds && !expandedLong) {
      el.style.height = `${maxCollapsedH}px`;
    } else {
      el.style.height = `${Math.max(44, fullH)}px`;
    }
  }, [sticky.text, isEditingBody, expandedLong]);

  useLayoutEffect(() => {
    syncTextareaHeight();
  }, [syncTextareaHeight]);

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

      <textarea
        ref={bodyRef}
        className={`bb-sticky-body nodrag nopan nowheel ${showClamp ? 'is-clamped' : ''}`}
        aria-label="便签内容"
        placeholder="输入想法或需求批注…"
        value={sticky.text}
        rows={2}
        onMouseDown={(ev) => {
          if (!ev.ctrlKey && !ev.metaKey) ev.stopPropagation();
        }}
        onFocus={() => setIsEditingBody(true)}
        onBlur={() => setIsEditingBody(false)}
        onChange={(ev) => onUpdateStickyText(sticky.id, ev.target.value)}
      />

      {!isEditingBody && isLongContent && (
        <button
          type="button"
          className="bb-sticky-expand-btn nodrag nopan"
          data-testid={`sticky-expand-${sticky.id}`}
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
