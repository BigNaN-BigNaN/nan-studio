import type { CanvasAnnotationRegion, PlanCanvasSidecarState } from '@nan-studio/protocol';
import { useViewport } from '@xyflow/react';
import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from 'react';
import {
  ANNOTATION_PALETTE,
  type AnnotationResizeHandle,
  formatAnnotationLabel,
  parseAnnotationLabel,
  resizeAnnotationRect,
} from './canvasAnnotationModel.js';
import { deleteSidecarItems, updateAnnotationInSidecar } from './canvasSidecarStore.js';

const RESIZE_HANDLES: readonly AnnotationResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export interface CanvasAnnotationBackdropProps {
  readonly annotations: readonly CanvasAnnotationRegion[];
  readonly draftAnnotation: CanvasAnnotationRegion | null;
  readonly selectedSidecarIds: readonly string[];
}

/**
 * Pure visual backdrop layer rendered at z-index 0 (below ReactFlow edges and cards).
 * Always pointer-events: none so interior clicks, marquee selection, and edges pass through.
 */
export function CanvasAnnotationBackdrop({
  annotations,
  draftAnnotation,
  selectedSidecarIds,
}: CanvasAnnotationBackdropProps) {
  const { x: vpX, y: vpY, zoom } = useViewport();
  if (annotations.length === 0 && !draftAnnotation) return null;

  const selectedSet = new Set(selectedSidecarIds);

  return (
    <div className="bb-annotation-backdrop-root" aria-hidden="true">
      <div className="bb-world-layer" style={{ transform: `translate(${vpX}px, ${vpY}px) scale(${zoom})` }}>
        {annotations.map((raw) => {
          const region = draftAnnotation?.id === raw.id ? draftAnnotation : raw;
          const isSelected = selectedSet.has(region.id);
          return (
            <div
              key={region.id}
              className={`bb-annotation-fill ${isSelected ? 'is-selected' : ''}`}
              data-testid={`canvas-annotation-backdrop-${region.id}`}
              style={
                {
                  left: region.x,
                  top: region.y,
                  width: region.width,
                  height: region.height,
                  '--anno-color': region.color,
                } as React.CSSProperties
              }
            />
          );
        })}
      </div>
    </div>
  );
}

export interface CanvasAnnotationControlsProps {
  readonly annotations: readonly CanvasAnnotationRegion[];
  readonly draftAnnotation: CanvasAnnotationRegion | null;
  readonly onDraftAnnotationChange: (draft: CanvasAnnotationRegion | null) => void;
  readonly selectedSidecarIds: readonly string[];
  readonly editingAnnotationId: string | null;
  readonly passthrough: boolean;
  readonly onSelectAnnotation: (annotationId: string) => void;
  readonly onStartEdit: (annotationId: string | null) => void;
  readonly onUpdateSidecar: (
    updater: (prev: PlanCanvasSidecarState) => PlanCanvasSidecarState,
    recordUndo?: boolean,
  ) => void;
}

export function CanvasAnnotationControls({
  annotations,
  draftAnnotation,
  onDraftAnnotationChange,
  selectedSidecarIds,
  editingAnnotationId,
  passthrough,
  onSelectAnnotation,
  onStartEdit,
  onUpdateSidecar,
}: CanvasAnnotationControlsProps) {
  const { x: vpX, y: vpY, zoom } = useViewport();
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const draftRef = useRef<CanvasAnnotationRegion | null>(draftAnnotation);
  draftRef.current = draftAnnotation;

  const [editTitle, setEditTitle] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const composingRef = useRef(false);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const editorRef = useRef<HTMLFormElement | null>(null);

  // Sync editor fields when entering edit mode
  useEffect(() => {
    if (!editingAnnotationId) return;
    const target = annotations.find((a) => a.id === editingAnnotationId);
    if (!target) return;
    const parsed = parseAnnotationLabel(target.label);
    setEditTitle(parsed.title);
    setEditDesc(parsed.description);
    composingRef.current = false;
    const timer = window.setTimeout(() => {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [editingAnnotationId, annotations]);

  const commitEdit = useCallback(
    (annotationId: string, nextTitle: string, nextDesc: string) => {
      composingRef.current = false;
      const nextLabel = formatAnnotationLabel(nextTitle, nextDesc);
      onUpdateSidecar((prev) => updateAnnotationInSidecar(prev, annotationId, { label: nextLabel }), true);
      onStartEdit(null);
    },
    [onUpdateSidecar, onStartEdit],
  );

  // Commit on outside click while editing
  useEffect(() => {
    if (!editingAnnotationId) return;
    const onOutsidePointerDown = (ev: PointerEvent) => {
      const target = ev.target as Node | null;
      if (editorRef.current && target && editorRef.current.contains(target)) return;
      commitEdit(editingAnnotationId, editTitle, editDesc);
    };
    window.addEventListener('pointerdown', onOutsidePointerDown, true);
    return () => window.removeEventListener('pointerdown', onOutsidePointerDown, true);
  }, [editingAnnotationId, editTitle, editDesc, commitEdit]);

  const startDragMove = useCallback(
    (ev: ReactPointerEvent, region: CanvasAnnotationRegion) => {
      if (ev.button !== 0 || passthrough) return;
      if ((ev.target as HTMLElement | null)?.closest('button, input, textarea')) return;
      ev.stopPropagation();
      onSelectAnnotation(region.id);

      const startClientX = ev.clientX;
      const startClientY = ev.clientY;
      const startX = region.x;
      const startY = region.y;
      let moved = false;

      const onMove = (m: PointerEvent) => {
        const dx = (m.clientX - startClientX) / zoomRef.current;
        const dy = (m.clientY - startClientY) / zoomRef.current;
        if (!moved && Math.hypot(m.clientX - startClientX, m.clientY - startClientY) < 3) {
          return;
        }
        moved = true;
        const next: CanvasAnnotationRegion = {
          ...region,
          x: Math.round(startX + dx),
          y: Math.round(startY + dy),
        };
        draftRef.current = next;
        onDraftAnnotationChange(next);
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        const finalDraft = draftRef.current;
        draftRef.current = null;
        onDraftAnnotationChange(null);
        if (moved && finalDraft && (finalDraft.x !== startX || finalDraft.y !== startY)) {
          onUpdateSidecar(
            (prev) =>
              updateAnnotationInSidecar(prev, region.id, {
                x: finalDraft.x,
                y: finalDraft.y,
              }),
            true,
          );
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [passthrough, onSelectAnnotation, onDraftAnnotationChange, onUpdateSidecar],
  );

  const startResize = useCallback(
    (ev: ReactPointerEvent, region: CanvasAnnotationRegion, handle: AnnotationResizeHandle) => {
      if (ev.button !== 0 || passthrough) return;
      ev.stopPropagation();
      ev.preventDefault();
      onSelectAnnotation(region.id);

      const startClientX = ev.clientX;
      const startClientY = ev.clientY;
      const initialRect = {
        x: region.x,
        y: region.y,
        width: region.width,
        height: region.height,
      };
      let resized = false;

      const onMove = (m: PointerEvent) => {
        const dx = (m.clientX - startClientX) / zoomRef.current;
        const dy = (m.clientY - startClientY) / zoomRef.current;
        resized = true;
        const nextRect = resizeAnnotationRect(initialRect, handle, dx, dy);
        const next: CanvasAnnotationRegion = { ...region, ...nextRect };
        draftRef.current = next;
        onDraftAnnotationChange(next);
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        const finalDraft = draftRef.current;
        draftRef.current = null;
        onDraftAnnotationChange(null);
        if (resized && finalDraft) {
          onUpdateSidecar(
            (prev) =>
              updateAnnotationInSidecar(prev, region.id, {
                x: finalDraft.x,
                y: finalDraft.y,
                width: finalDraft.width,
                height: finalDraft.height,
              }),
            true,
          );
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [passthrough, onSelectAnnotation, onDraftAnnotationChange, onUpdateSidecar],
  );

  if (annotations.length === 0) return null;

  const selectedSet = new Set(selectedSidecarIds);

  return (
    <div className={`bb-annotation-controls-root ${passthrough ? 'is-passthrough' : ''}`}>
      <div className="bb-world-layer" style={{ transform: `translate(${vpX}px, ${vpY}px) scale(${zoom})` }}>
        {annotations.map((raw) => {
          const region = draftAnnotation?.id === raw.id ? draftAnnotation : raw;
          const isSelected = selectedSet.has(region.id);
          const isEditing = editingAnnotationId === region.id;
          const { title, description } = parseAnnotationLabel(region.label);

          return (
            <div
              key={region.id}
              className={`bb-annotation-frame ${isSelected ? 'is-selected' : ''}`}
              style={
                {
                  left: region.x,
                  top: region.y,
                  width: region.width,
                  height: region.height,
                  '--anno-color': region.color,
                } as React.CSSProperties
              }
            >
              {/* Thin perimeter strips for click/drag without blocking interior cards/marquee */}
              <div className="bb-annotation-edge is-top" onPointerDown={(ev) => startDragMove(ev, region)} />
              <div
                className="bb-annotation-edge is-right"
                onPointerDown={(ev) => startDragMove(ev, region)}
              />
              <div
                className="bb-annotation-edge is-bottom"
                onPointerDown={(ev) => startDragMove(ev, region)}
              />
              <div className="bb-annotation-edge is-left" onPointerDown={(ev) => startDragMove(ev, region)} />

              {/* Header Pill */}
              {!isEditing ? (
                <button
                  type="button"
                  className="bb-annotation-header"
                  data-cm-type="bb-annotation"
                  data-cm-id={region.id}
                  data-annotation-id={region.id}
                  data-testid={`canvas-annotation-${region.id}`}
                  onPointerDown={(ev) => startDragMove(ev, region)}
                  onKeyDown={(ev) => {
                    if (ev.key === 'Enter' || ev.key === 'F2') {
                      ev.preventDefault();
                      ev.stopPropagation();
                      onSelectAnnotation(region.id);
                      onStartEdit(region.id);
                    }
                  }}
                  onDoubleClick={(ev) => {
                    ev.stopPropagation();
                    onSelectAnnotation(region.id);
                    onStartEdit(region.id);
                  }}
                >
                  <span className={`bb-annotation-title ${title ? '' : 'is-placeholder'}`}>
                    {title || '未命名区域'}
                  </span>
                  {description && <span className="bb-annotation-desc">{description}</span>}
                </button>
              ) : (
                <form
                  ref={editorRef}
                  className="bb-annotation-editor nodrag nopan nowheel"
                  data-testid={`annotation-editor-${region.id}`}
                  onPointerDown={(ev) => ev.stopPropagation()}
                  onMouseDown={(ev) => ev.stopPropagation()}
                  onSubmit={(ev) => {
                    ev.preventDefault();
                    commitEdit(region.id, editTitle, editDesc);
                  }}
                >
                  <input
                    ref={titleInputRef}
                    type="text"
                    className="bb-annotation-title-input nodrag nopan nowheel"
                    aria-label="注释区域标题"
                    placeholder="注释标题（可选）"
                    data-testid={`annotation-title-input-${region.id}`}
                    value={editTitle}
                    onChange={(ev) => setEditTitle(ev.target.value)}
                    onCompositionStart={() => {
                      composingRef.current = true;
                    }}
                    onCompositionEnd={() => {
                      composingRef.current = false;
                    }}
                    onKeyDown={(ev) => {
                      ev.stopPropagation();
                      if (composingRef.current || ev.nativeEvent.isComposing || ev.keyCode === 229) {
                        return;
                      }
                      if (ev.key === 'Enter') {
                        ev.preventDefault();
                        commitEdit(region.id, editTitle, editDesc);
                      } else if (ev.key === 'Escape') {
                        ev.preventDefault();
                        onStartEdit(null);
                      }
                    }}
                  />
                  <textarea
                    rows={2}
                    className="bb-annotation-desc-input nodrag nopan nowheel"
                    aria-label="注释区域描述"
                    placeholder="补充说明（可选）"
                    data-testid={`annotation-desc-input-${region.id}`}
                    value={editDesc}
                    onChange={(ev) => setEditDesc(ev.target.value)}
                    onCompositionStart={() => {
                      composingRef.current = true;
                    }}
                    onCompositionEnd={() => {
                      composingRef.current = false;
                    }}
                    onKeyDown={(ev) => {
                      ev.stopPropagation();
                      if (composingRef.current || ev.nativeEvent.isComposing || ev.keyCode === 229) {
                        return;
                      }
                      if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
                        ev.preventDefault();
                        commitEdit(region.id, editTitle, editDesc);
                      } else if (ev.key === 'Escape') {
                        ev.preventDefault();
                        onStartEdit(null);
                      }
                    }}
                  />
                  <div className="bb-annotation-editor-actions">
                    <button
                      type="button"
                      className="bb-annotation-editor-btn"
                      onClick={() => onStartEdit(null)}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="bb-annotation-editor-btn is-primary"
                      data-testid={`annotation-save-${region.id}`}
                      onClick={() => commitEdit(region.id, editTitle, editDesc)}
                    >
                      保存
                    </button>
                  </div>
                </form>
              )}

              {/* Floating Toolbar when selected */}
              {isSelected && !isEditing && (
                <div
                  className="bb-annotation-toolbar nodrag nopan nowheel"
                  data-testid={`annotation-toolbar-${region.id}`}
                  onPointerDown={(ev) => ev.stopPropagation()}
                >
                  <fieldset className="bb-annotation-palette" aria-label="注释区域色板">
                    {ANNOTATION_PALETTE.map((c) => (
                      <button
                        key={c.value}
                        type="button"
                        className={`bb-color-dot ${region.color === c.value ? 'active' : ''}`}
                        style={{ background: c.value }}
                        title={c.label}
                        aria-label={`切换颜色：${c.label}`}
                        onClick={() =>
                          onUpdateSidecar(
                            (prev) => updateAnnotationInSidecar(prev, region.id, { color: c.value }),
                            true,
                          )
                        }
                      />
                    ))}
                  </fieldset>
                  <button
                    type="button"
                    className="bb-annotation-action-btn"
                    data-testid={`annotation-edit-${region.id}`}
                    onClick={() => onStartEdit(region.id)}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    className="bb-annotation-action-btn danger"
                    data-testid={`annotation-delete-${region.id}`}
                    title="仅删除注释框，保留框内卡片"
                    onClick={() => onUpdateSidecar((prev) => deleteSidecarItems(prev, [region.id]), true)}
                  >
                    删除
                  </button>
                </div>
              )}

              {/* 8 Resize Handles when selected */}
              {isSelected &&
                RESIZE_HANDLES.map((h) => (
                  <button
                    key={h}
                    type="button"
                    aria-label={`调整大小 (${h})`}
                    data-testid={`annotation-resize-${h}-${region.id}`}
                    className={`bb-annotation-resize is-${h}`}
                    onPointerDown={(ev) => startResize(ev, region, h)}
                  />
                ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
