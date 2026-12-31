import type { CanvasAnnotationRegion } from '@nan-studio/protocol';
import { useReactFlow, useViewport } from '@xyflow/react';
import { type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from 'react';
import type { DisplaySidecar as PlanCanvasSidecarState } from '../display/canvasSidecarStore.js';
import { deleteSidecarItems, updateAnnotationInSidecar } from '../display/canvasSidecarStore.js';
import {
  ANNOTATION_PALETTE,
  type AnnotationInteractionMode,
  type AnnotationResizeHandle,
  computeHandPanViewport,
  formatAnnotationLabel,
  isHandAnnotationClick,
  parseAnnotationLabel,
  resizeAnnotationRect,
} from './canvasAnnotationModel.js';

const RESIZE_HANDLES: readonly AnnotationResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export interface CanvasAnnotationBackdropProps {
  readonly annotations: readonly CanvasAnnotationRegion[];
  readonly draftAnnotations: Readonly<Record<string, CanvasAnnotationRegion>>;
  readonly selectedSidecarIds: readonly string[];
}

/**
 * Pure visual backdrop layer rendered at z-index 0 (below ReactFlow edges and cards).
 * Always pointer-events: none so interior clicks, marquee selection, and edges pass through.
 */
export function CanvasAnnotationBackdrop({
  annotations,
  draftAnnotations,
  selectedSidecarIds,
}: CanvasAnnotationBackdropProps) {
  const { x: vpX, y: vpY, zoom } = useViewport();
  if (annotations.length === 0) return null;

  const selectedSet = new Set(selectedSidecarIds);

  return (
    <div className="bb-annotation-backdrop-root" aria-hidden="true">
      <div className="bb-world-layer" style={{ transform: `translate(${vpX}px, ${vpY}px) scale(${zoom})` }}>
        {annotations.map((raw) => {
          const region = draftAnnotations[raw.id] ?? raw;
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
  readonly draftAnnotations: Readonly<Record<string, CanvasAnnotationRegion>>;
  readonly onDraftAnnotationsChange: (drafts: Readonly<Record<string, CanvasAnnotationRegion>>) => void;
  readonly selectedSidecarIds: readonly string[];
  readonly isMultiSelectActive: boolean;
  readonly editingAnnotationId: string | null;
  readonly interactionMode: AnnotationInteractionMode;
  readonly onSelectAnnotation: (annotationId: string, additive: boolean) => void;
  readonly onMultiDragStart?: () => void;
  readonly onMultiDragMove?: (dx: number, dy: number) => void;
  readonly onMultiDragEnd?: (dx: number, dy: number) => void;
  readonly onStartEdit: (annotationId: string | null) => void;
  readonly onUpdateSidecar: (
    updater: (prev: PlanCanvasSidecarState) => PlanCanvasSidecarState,
    recordUndo?: boolean,
  ) => void;
}

export function CanvasAnnotationControls({
  annotations,
  draftAnnotations,
  onDraftAnnotationsChange,
  selectedSidecarIds,
  isMultiSelectActive,
  editingAnnotationId,
  interactionMode,
  onSelectAnnotation,
  onMultiDragStart,
  onMultiDragMove,
  onMultiDragEnd,
  onStartEdit,
  onUpdateSidecar,
}: CanvasAnnotationControlsProps) {
  const { x: vpX, y: vpY, zoom } = useViewport();
  const { getViewport, setViewport } = useReactFlow();
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const draftRef = useRef<CanvasAnnotationRegion | null>(null);

  const [editTitle, setEditTitle] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const composingRef = useRef(false);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const editorRef = useRef<HTMLFormElement | null>(null);

  // Fill the editor once per edit. Saving replaces the annotation objects while the user is typing.
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;
  const editingExists = annotations.some((a) => a.id === editingAnnotationId);
  useEffect(() => {
    if (!editingAnnotationId || !editingExists) return;
    const target = annotationsRef.current.find((a) => a.id === editingAnnotationId);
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
  }, [editingAnnotationId, editingExists]);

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
      if (ev.button !== 0 || interactionMode === 'passthrough') return;
      if (
        (ev.target as HTMLElement | null)?.closest(
          '.bb-annotation-toolbar, .bb-annotation-editor, .bb-annotation-resize, input, textarea',
        )
      ) {
        return;
      }

      const additive = ev.shiftKey || ev.ctrlKey || ev.metaKey;

      if (interactionMode === 'hand') {
        ev.stopPropagation();
        const startClientX = ev.clientX;
        const startClientY = ev.clientY;
        const startVp = getViewport();
        let dragged = false;

        const onMove = (m: PointerEvent) => {
          const dx = m.clientX - startClientX;
          const dy = m.clientY - startClientY;
          if (!dragged && !isHandAnnotationClick(dx, dy)) {
            dragged = true;
          }
          if (dragged) {
            void setViewport(computeHandPanViewport(startVp, dx, dy));
          }
        };
        const cleanup = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
        };
        const onUp = (u: PointerEvent) => {
          cleanup();
          if (!dragged && isHandAnnotationClick(u.clientX - startClientX, u.clientY - startClientY)) {
            onSelectAnnotation(region.id, additive);
          }
        };
        const onCancel = () => {
          cleanup();
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
        return;
      }

      ev.stopPropagation();

      if (additive) {
        onSelectAnnotation(region.id, true);
        return;
      }

      const isAlreadyInMulti = isMultiSelectActive && selectedSidecarIds.includes(region.id);
      if (!isAlreadyInMulti) {
        onSelectAnnotation(region.id, false);
      }

      const startClientX = ev.clientX;
      const startClientY = ev.clientY;
      const startX = region.x;
      const startY = region.y;
      let moved = false;
      let lastDx = 0;
      let lastDy = 0;

      const onMove = (m: PointerEvent) => {
        const dx = (m.clientX - startClientX) / zoomRef.current;
        const dy = (m.clientY - startClientY) / zoomRef.current;
        if (!moved && Math.hypot(m.clientX - startClientX, m.clientY - startClientY) < 3) {
          return;
        }
        if (!moved) {
          moved = true;
          if (isAlreadyInMulti) {
            onMultiDragStart?.();
          }
        }
        lastDx = Math.round(dx);
        lastDy = Math.round(dy);
        if (isAlreadyInMulti) {
          onMultiDragMove?.(lastDx, lastDy);
          return;
        }
        const next: CanvasAnnotationRegion = {
          ...region,
          x: Math.round(startX + dx),
          y: Math.round(startY + dy),
        };
        draftRef.current = next;
        onDraftAnnotationsChange({ [region.id]: next });
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        if (isAlreadyInMulti) {
          if (moved) {
            onMultiDragEnd?.(lastDx, lastDy);
          }
          return;
        }
        const finalDraft = draftRef.current;
        draftRef.current = null;
        onDraftAnnotationsChange({});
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
    [
      interactionMode,
      getViewport,
      setViewport,
      isMultiSelectActive,
      selectedSidecarIds,
      onSelectAnnotation,
      onMultiDragStart,
      onMultiDragMove,
      onMultiDragEnd,
      onDraftAnnotationsChange,
      onUpdateSidecar,
    ],
  );

  const startResize = useCallback(
    (ev: ReactPointerEvent, region: CanvasAnnotationRegion, handle: AnnotationResizeHandle) => {
      if (ev.button !== 0 || interactionMode !== 'select') return;
      ev.stopPropagation();
      ev.preventDefault();
      onSelectAnnotation(region.id, false);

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
        onDraftAnnotationsChange({ [region.id]: next });
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        const finalDraft = draftRef.current;
        draftRef.current = null;
        onDraftAnnotationsChange({});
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
    [interactionMode, onSelectAnnotation, onDraftAnnotationsChange, onUpdateSidecar],
  );

  if (annotations.length === 0) return null;

  const selectedSet = new Set(selectedSidecarIds);
  const rootModeClass =
    interactionMode === 'passthrough' ? 'is-passthrough' : interactionMode === 'hand' ? 'is-hand' : '';

  return (
    <div className={`bb-annotation-controls-root ${rootModeClass}`.trim()}>
      <div className="bb-world-layer" style={{ transform: `translate(${vpX}px, ${vpY}px) scale(${zoom})` }}>
        {annotations.map((raw) => {
          const region = draftAnnotations[raw.id] ?? raw;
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
                  onClick={(ev) => ev.stopPropagation()}
                  onPointerDown={(ev) => startDragMove(ev, region)}
                  onKeyDown={(ev) => {
                    if (ev.key === 'Enter' || ev.key === 'F2') {
                      ev.preventDefault();
                      ev.stopPropagation();
                      onSelectAnnotation(region.id, false);
                      onStartEdit(region.id);
                    }
                  }}
                  onDoubleClick={(ev) => {
                    ev.stopPropagation();
                    onSelectAnnotation(region.id, false);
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

              {/* Floating Toolbar when single-selected */}
              {isSelected && !isEditing && !isMultiSelectActive && (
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

              {/* 8 Resize Handles when single-selected in select mode */}
              {interactionMode === 'select' &&
                isSelected &&
                !isMultiSelectActive &&
                RESIZE_HANDLES.map((h) => (
                  <button
                    key={h}
                    type="button"
                    aria-label={`调整大小 (${h})`}
                    data-testid={`annotation-resize-${h}-${region.id}`}
                    className={`bb-annotation-resize is-${h}`}
                    onClick={(ev) => ev.stopPropagation()}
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
