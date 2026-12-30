import { type CanvasInkStroke, hitTestInkOwner } from '@nan-studio/protocol';
import { useViewport } from '@xyflow/react';
import { type MouseEvent as ReactMouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildInkWorkRectList,
  eraseInkStrokes,
  eraseInkStrokesInRect,
  INK_ERASER_SIZE_MAX,
  INK_ERASER_SIZE_MIN,
  INK_ERASER_SIZE_PRESETS,
  isStrokeVisibleInWorkRects,
  loadInkEraserSize,
  normalizeInkRect,
  saveInkEraserSize,
} from './annotations/canvasInkModel.js';
import type { CanvasNode } from './display/canvasDisplayTypes.js';
import type { DisplaySidecar as PlanCanvasSidecarState } from './display/canvasSidecarStore.js';
import { addStrokeInSidecar } from './display/canvasSidecarStore.js';

export type PenSubTool = 'pen' | 'eraser' | 'rect-eraser';
export type BlackboardTool = 'select' | 'hand' | PenSubTool;

function isPenGroupTool(tool: BlackboardTool): tool is PenSubTool {
  return tool === 'pen' || tool === 'eraser' || tool === 'rect-eraser';
}

function renderPenSubToolIcon(subTool: PenSubTool) {
  if (subTool === 'eraser') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21" />
        <path d="M22 21H7" />
        <path d="m5 11 9 9" />
      </svg>
    );
  }
  if (subTool === 'rect-eraser') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 7V5a1 1 0 0 1 1-1h2" />
        <path d="M11 4h2" />
        <path d="M17 4h2a1 1 0 0 1 1 1v2" />
        <path d="M20 11v2" />
        <path d="M4 11v2" />
        <path d="M4 17v2a1 1 0 0 0 1 1h2" />
        <path d="M11 20h2" />
        <path d="M17 20h2a1 1 0 0 0 1-1v-2" />
        <path d="m9 15 6-6" />
        <path d="m9 9 6 6" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
    </svg>
  );
}

const PEN_COLORS: readonly { readonly value: string; readonly label: string }[] = [
  { value: '#f85149', label: '红笔' },
  { value: '#58a6ff', label: '蓝笔' },
  { value: '#e3b341', label: '荧光黄' },
  { value: '#3fb950', label: '绿笔' },
];

export interface PlanBlackboardOverlayProps {
  readonly planNodes: readonly CanvasNode[];
  readonly nodePositions: Readonly<Record<string, { readonly x: number; readonly y: number }>>;
  readonly nodeSizes: Readonly<Record<string, { readonly width: number; readonly height: number }>>;
  readonly sidecar: PlanCanvasSidecarState;
  readonly tool: BlackboardTool;
  readonly penColor: string;
  readonly selectedSidecarIds: readonly string[];
  readonly canDeleteSelection?: boolean;
  readonly deleteDisabled?: boolean;
  readonly onChangeTool: (tool: BlackboardTool) => void;
  readonly onChangePenColor: (color: string) => void;
  readonly onUpdateSidecar: (
    updater: (prev: PlanCanvasSidecarState) => PlanCanvasSidecarState,
    recordUndo?: boolean,
  ) => void;
  readonly onUndo: (redo?: boolean) => void;
  readonly onDeleteSelection: () => void;
  readonly onSpacePanChange?: (active: boolean) => void;
}

function buildSmoothPath(points: readonly (readonly [number, number])[], offset: number): string {
  if (points.length < 2) return '';
  let d = `M ${points[0]![0] + offset} ${points[0]![1] + offset}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const cur = points[i]!;
    const next = points[i + 1]!;
    const xc = (cur[0] + next[0]) / 2 + offset;
    const yc = (cur[1] + next[1]) / 2 + offset;
    d += ` Q ${cur[0] + offset} ${cur[1] + offset}, ${xc} ${yc}`;
  }
  const last = points[points.length - 1]!;
  d += ` L ${last[0] + offset} ${last[1] + offset}`;
  return d;
}

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return (
    el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable
  );
}

export function PlanBlackboardOverlay({
  planNodes,
  nodePositions,
  nodeSizes,
  sidecar,
  tool,
  penColor,
  selectedSidecarIds,
  canDeleteSelection,
  deleteDisabled = false,
  onChangeTool,
  onChangePenColor,
  onUpdateSidecar,
  onUndo,
  onDeleteSelection,
  onSpacePanChange,
}: PlanBlackboardOverlayProps) {
  const { x: vpX, y: vpY, zoom } = useViewport();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [draftStroke, setDraftStroke] = useState<CanvasInkStroke | null>(null);
  const draftStrokeRef = useRef<CanvasInkStroke | null>(null);
  const [draftEraserStrokes, setDraftEraserStrokes] = useState<readonly CanvasInkStroke[] | null>(null);
  const draftEraserStrokesRef = useRef<readonly CanvasInkStroke[] | null>(null);
  const [eraserCursor, setEraserCursor] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const [rectEraserBox, setRectEraserBox] = useState<{
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  } | null>(null);
  const [eraserSize, setEraserSize] = useState<number>(() => loadInkEraserSize());
  const [lastPenSubTool, setLastPenSubTool] = useState<PenSubTool>('pen');
  const [penPopoverOpen, setPenPopoverOpen] = useState(false);
  const spacePanRef = useRef(false);
  const activeGestureCleanupRef = useRef<(() => void) | null>(null);

  const clientToFlow = useCallback(
    (clientX: number, clientY: number): { readonly x: number; readonly y: number } => {
      const rect = rootRef.current?.getBoundingClientRect();
      const relX = clientX - (rect?.left ?? 0);
      const relY = clientY - (rect?.top ?? 0);
      return {
        x: (relX - vpX) / zoom,
        y: (relY - vpY) / zoom,
      };
    },
    [vpX, vpY, zoom],
  );

  useEffect(() => {
    if (!penPopoverOpen) return;
    const close = (event: PointerEvent) => {
      if ((event.target as Element).closest('.hud-island,.canvas-panel')) setPenPopoverOpen(false);
    };
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, [penPopoverOpen]);

  // Global keyboard shortcuts: Q (select), W (hand), E (pen), Space (hold-to-pan), Ctrl+Z (undo), Delete
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (
        ev.isComposing ||
        (ev.target instanceof Element && ev.target.closest('.hud-sheet,.ns-tag-popover')) ||
        (ev.code === 'Space' && ev.target instanceof Element && ev.target.closest('button'))
      )
        return;
      const editor = document.querySelector('[data-testid="subplan-workspace"]');
      if (editor && !editor.contains(rootRef.current)) return;
      const typing = isTypingTarget(ev.target);
      if ((ev.ctrlKey || ev.metaKey) && ['z', 'y'].includes(ev.key.toLowerCase()) && !typing) {
        ev.preventDefault();
        onUndo(ev.shiftKey || ev.key.toLowerCase() === 'y');
        return;
      }
      if (typing) return;
      if (ev.code === 'Space' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        ev.preventDefault();
        if (!spacePanRef.current) {
          spacePanRef.current = true;
          onSpacePanChange?.(true);
        }
        return;
      }
      if (ev.key === 'Escape') {
        if (activeGestureCleanupRef.current) {
          ev.preventDefault();
          activeGestureCleanupRef.current();
          return;
        }
        if (penPopoverOpen) {
          ev.preventDefault();
          setPenPopoverOpen(false);
          return;
        }
      }
      const key = ev.key.toLowerCase();
      if (!ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        if (key === 'q') {
          setPenPopoverOpen(false);
          onChangeTool('select');
          return;
        }
        if (key === 'w') {
          setPenPopoverOpen(false);
          onChangeTool('hand');
          return;
        }
        if (key === 'e') {
          onChangeTool('pen');
          return;
        }
        if (key === 'r') {
          onChangeTool('eraser');
          return;
        }
      }
      if (
        (key === 'delete' || key === 'backspace') &&
        tool === 'select' &&
        !deleteDisabled &&
        (canDeleteSelection ?? selectedSidecarIds.length > 0)
      ) {
        ev.preventDefault();
        onDeleteSelection();
      }
    };
    const releaseSpacePan = () => {
      if (spacePanRef.current) {
        spacePanRef.current = false;
        onSpacePanChange?.(false);
      }
    };
    const onKeyUp = (ev: KeyboardEvent) => {
      if (ev.code === 'Space') releaseSpacePan();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', releaseSpacePan);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', releaseSpacePan);
    };
  }, [
    tool,
    deleteDisabled,
    canDeleteSelection,
    onChangeTool,
    onUndo,
    onDeleteSelection,
    onSpacePanChange,
    penPopoverOpen,
    selectedSidecarIds.length,
  ]);

  const workRectList = useMemo(
    () =>
      buildInkWorkRectList({
        planNodes,
        nodePositions,
        nodeSizes,
        workOverrides: sidecar.workOverrides,
      }),
    [planNodes, nodePositions, nodeSizes, sidecar.workOverrides],
  );

  useEffect(() => {
    if (isPenGroupTool(tool)) {
      setLastPenSubTool(tool);
    } else {
      setPenPopoverOpen(false);
    }
    if (tool !== 'eraser') {
      setEraserCursor(null);
    }
    if (tool !== 'rect-eraser') {
      setRectEraserBox(null);
    }
    if (!isPenGroupTool(tool)) {
      activeGestureCleanupRef.current?.();
    }
  }, [tool]);

  useEffect(() => {
    return () => {
      activeGestureCleanupRef.current?.();
    };
  }, []);

  const handlePenMouseDown = useCallback(
    (ev: ReactMouseEvent<HTMLDivElement>) => {
      if (tool !== 'pen' || ev.button !== 0) return;
      ev.stopPropagation();
      setPenPopoverOpen(false);
      activeGestureCleanupRef.current?.();
      const pt = clientToFlow(ev.clientX, ev.clientY);
      const owner = hitTestInkOwner(pt, workRectList);
      const initial: CanvasInkStroke = {
        id: `stroke-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        ...owner,
        color: penColor,
        points: [[pt.x, pt.y]],
      };
      draftStrokeRef.current = initial;
      setDraftStroke(initial);

      const onMove = (m: MouseEvent) => {
        const cur = draftStrokeRef.current;
        if (!cur) return;
        const nextPt = clientToFlow(m.clientX, m.clientY);
        const updated: CanvasInkStroke = {
          ...cur,
          points: [...cur.points, [nextPt.x, nextPt.y]],
        };
        draftStrokeRef.current = updated;
        setDraftStroke(updated);
      };
      const cleanup = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        window.removeEventListener('blur', onCancel);
        activeGestureCleanupRef.current = null;
        draftStrokeRef.current = null;
        setDraftStroke(null);
      };
      const onCancel = () => {
        cleanup();
      };
      const onUp = () => {
        const finalStroke = draftStrokeRef.current;
        cleanup();
        if (finalStroke && finalStroke.points.length >= 2) {
          onUpdateSidecar((prev) => addStrokeInSidecar(prev, finalStroke), true);
        }
      };
      activeGestureCleanupRef.current = cleanup;
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      window.addEventListener('blur', onCancel);
    },
    [tool, clientToFlow, workRectList, penColor, onUpdateSidecar],
  );

  const handleEraserMouseDown = useCallback(
    (ev: ReactMouseEvent<HTMLDivElement>) => {
      if (tool !== 'eraser' || ev.button !== 0) return;
      ev.stopPropagation();
      setPenPopoverOpen(false);
      activeGestureCleanupRef.current?.();
      const startPt = clientToFlow(ev.clientX, ev.clientY);
      const baseStrokes = sidecar.strokes;
      const radius = eraserSize / 2;
      let lastPt = startPt;
      let currentStrokes = eraseInkStrokes({
        strokes: baseStrokes,
        from: startPt,
        to: startPt,
        radius,
        workRects: workRectList,
      });
      draftEraserStrokesRef.current = currentStrokes;
      if (currentStrokes !== baseStrokes) {
        setDraftEraserStrokes(currentStrokes);
      }

      const updateCursor = (clientX: number, clientY: number) => {
        const rect = rootRef.current?.getBoundingClientRect();
        if (!rect) return;
        setEraserCursor({ x: clientX - rect.left, y: clientY - rect.top });
      };

      const onMove = (m: MouseEvent) => {
        updateCursor(m.clientX, m.clientY);
        const nextPt = clientToFlow(m.clientX, m.clientY);
        const updated = eraseInkStrokes({
          strokes: currentStrokes,
          from: lastPt,
          to: nextPt,
          radius,
          workRects: workRectList,
        });
        lastPt = nextPt;
        if (updated !== currentStrokes) {
          currentStrokes = updated;
          draftEraserStrokesRef.current = updated;
          setDraftEraserStrokes(updated);
        }
      };

      const cleanup = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        window.removeEventListener('blur', onCancel);
        activeGestureCleanupRef.current = null;
        draftEraserStrokesRef.current = null;
        setDraftEraserStrokes(null);
      };

      const onCancel = () => {
        cleanup();
      };

      const onUp = () => {
        const finalStrokes = draftEraserStrokesRef.current;
        cleanup();
        if (finalStrokes && finalStrokes !== baseStrokes) {
          onUpdateSidecar((prev) => ({ ...prev, strokes: finalStrokes }), true);
        }
      };

      activeGestureCleanupRef.current = cleanup;
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      window.addEventListener('blur', onCancel);
    },
    [tool, clientToFlow, eraserSize, sidecar.strokes, workRectList, onUpdateSidecar],
  );

  const handleRectEraserMouseDown = useCallback(
    (ev: ReactMouseEvent<HTMLDivElement>) => {
      if (tool !== 'rect-eraser' || ev.button !== 0) return;
      ev.stopPropagation();
      setPenPopoverOpen(false);
      activeGestureCleanupRef.current?.();
      const startClient = { x: ev.clientX, y: ev.clientY };
      const startFlow = clientToFlow(ev.clientX, ev.clientY);
      const baseStrokes = sidecar.strokes;
      draftEraserStrokesRef.current = baseStrokes;

      const updateRectBox = (clientX: number, clientY: number) => {
        const rootRect = rootRef.current?.getBoundingClientRect();
        if (!rootRect) return;
        const left = Math.min(startClient.x, clientX) - rootRect.left;
        const top = Math.min(startClient.y, clientY) - rootRect.top;
        const width = Math.abs(clientX - startClient.x);
        const height = Math.abs(clientY - startClient.y);
        setRectEraserBox({ left, top, width, height });
      };

      updateRectBox(ev.clientX, ev.clientY);

      const onMove = (m: MouseEvent) => {
        updateRectBox(m.clientX, m.clientY);
        const nextFlow = clientToFlow(m.clientX, m.clientY);
        const flowRect = normalizeInkRect(startFlow, nextFlow);
        const updated = eraseInkStrokesInRect({
          strokes: baseStrokes,
          rect: flowRect,
          workRects: workRectList,
        });
        draftEraserStrokesRef.current = updated;
        setDraftEraserStrokes(updated === baseStrokes ? null : updated);
      };

      const cleanup = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        window.removeEventListener('blur', onCancel);
        activeGestureCleanupRef.current = null;
        draftEraserStrokesRef.current = null;
        setDraftEraserStrokes(null);
        setRectEraserBox(null);
      };

      const onCancel = () => {
        cleanup();
      };

      const onUp = () => {
        const finalStrokes = draftEraserStrokesRef.current;
        cleanup();
        if (finalStrokes && finalStrokes !== baseStrokes) {
          onUpdateSidecar((prev) => ({ ...prev, strokes: finalStrokes }), true);
        }
      };

      activeGestureCleanupRef.current = cleanup;
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      window.addEventListener('blur', onCancel);
    },
    [tool, clientToFlow, sidecar.strokes, workRectList, onUpdateSidecar],
  );

  const handleSelectPenMain = useCallback(() => {
    if (!isPenGroupTool(tool)) {
      onChangeTool(lastPenSubTool);
      setPenPopoverOpen(true);
      return;
    }
    setPenPopoverOpen((prev) => !prev);
  }, [tool, lastPenSubTool, onChangeTool]);

  const handleEraserSizeChange = useCallback((nextSize: number) => {
    setEraserSize(saveInkEraserSize(nextSize));
  }, []);

  const activePenSubTool: PenSubTool = isPenGroupTool(tool) ? tool : lastPenSubTool;

  const allStrokes = useMemo(() => {
    if (draftEraserStrokes !== null) return draftEraserStrokes;
    return draftStroke ? [...sidecar.strokes, draftStroke] : sidecar.strokes;
  }, [sidecar.strokes, draftStroke, draftEraserStrokes]);

  const svgOffset = 3000;

  return (
    <div ref={rootRef} className="bb-overlay-root">
      {tool === 'pen' && (
        <div
          className="bb-pen-capture"
          role="application"
          aria-label="黑板画笔绘制层"
          data-testid="blackboard-pen-capture"
          onMouseDown={handlePenMouseDown}
        />
      )}
      {tool === 'eraser' && (
        <div
          className="bb-eraser-capture"
          role="application"
          aria-label="黑板橡皮擦层"
          data-testid="blackboard-eraser-capture"
          onMouseDown={handleEraserMouseDown}
          onMouseMove={(ev) => {
            const rect = rootRef.current?.getBoundingClientRect();
            if (!rect) return;
            setEraserCursor({ x: ev.clientX - rect.left, y: ev.clientY - rect.top });
          }}
          onMouseLeave={() => setEraserCursor(null)}
        >
          {eraserCursor && (
            <div
              className="bb-eraser-cursor"
              data-testid="bb-eraser-cursor"
              aria-hidden="true"
              style={{
                left: eraserCursor.x,
                top: eraserCursor.y,
                width: eraserSize * zoom,
                height: eraserSize * zoom,
              }}
            />
          )}
        </div>
      )}
      {tool === 'rect-eraser' && (
        <div
          className="bb-rect-eraser-capture"
          role="application"
          aria-label="黑板矩形区域擦除层"
          data-testid="blackboard-rect-eraser-capture"
          onMouseDown={handleRectEraserMouseDown}
        >
          {rectEraserBox && rectEraserBox.width > 0 && rectEraserBox.height > 0 && (
            <div
              className="bb-rect-eraser-box"
              data-testid="bb-rect-eraser-box"
              aria-hidden="true"
              style={{
                left: rectEraserBox.left,
                top: rectEraserBox.top,
                width: rectEraserBox.width,
                height: rectEraserBox.height,
              }}
            />
          )}
        </div>
      )}

      {/* Viewport-synced Scoped Freehand Ink SVG */}
      <div className="bb-world-layer" style={{ transform: `translate(${vpX}px, ${vpY}px) scale(${zoom})` }}>
        <svg className="bb-ink-svg" viewBox="0 0 6000 6000" aria-hidden="true">
          <defs>
            {workRectList
              .filter((w) => !w.collapsed)
              .map((w) => (
                <clipPath key={`clip-w-${w.id}`} id={`bb-clip-work-${w.id}`}>
                  <rect
                    x={w.rect.x + svgOffset}
                    y={w.rect.y + svgOffset}
                    width={w.rect.width}
                    height={w.rect.height}
                    rx={14}
                  />
                </clipPath>
              ))}
          </defs>
          {allStrokes.map((stroke) => {
            if (stroke.points.length < 2) return null;
            if (!isStrokeVisibleInWorkRects(stroke, workRectList)) return null;
            const clipUrl =
              stroke.ownerType === 'work' && stroke.ownerId
                ? `url(#bb-clip-work-${stroke.ownerId})`
                : undefined;
            const isHighlighter = stroke.color === '#e3b341';
            return (
              <path
                key={stroke.id}
                d={buildSmoothPath(stroke.points, svgOffset)}
                clipPath={clipUrl}
                fill="none"
                stroke={stroke.color}
                strokeWidth={isHighlighter ? 14 : 3.2}
                strokeOpacity={isHighlighter ? 0.34 : 0.88}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            );
          })}
        </svg>
      </div>

      {/* Minimal 3-Tool Icon Dock: Q (选择) / W (抓手) / E (画笔与擦除浮层) */}
      <div className="bb-dock-wrap">
        {penPopoverOpen && (
          <section className="bb-pen-popover" data-testid="bb-pen-popover" aria-label="画笔与擦除工具设置">
            <div className="bb-pen-subtools">
              <button
                type="button"
                className={`bb-subtool-btn ${tool === 'pen' ? 'active' : ''}`}
                data-testid="bb-subtool-pen"
                title="自由画笔 (E)"
                onClick={() => onChangeTool('pen')}
              >
                {renderPenSubToolIcon('pen')}
                <span>画笔</span>
                <span className="bb-subtool-kbd">E</span>
              </button>
              <button
                type="button"
                className={`bb-subtool-btn ${tool === 'eraser' ? 'active' : ''}`}
                data-testid="bb-subtool-eraser"
                title="自由橡皮擦 (R)"
                onClick={() => onChangeTool('eraser')}
              >
                {renderPenSubToolIcon('eraser')}
                <span>橡皮擦</span>
                <span className="bb-subtool-kbd">R</span>
              </button>
              <button
                type="button"
                className={`bb-subtool-btn ${tool === 'rect-eraser' ? 'active' : ''}`}
                data-testid="bb-subtool-rect-eraser"
                title="矩形区域擦除 (拖动框选裁切，Esc 取消)"
                onClick={() => onChangeTool('rect-eraser')}
              >
                {renderPenSubToolIcon('rect-eraser')}
                <span>区域擦除</span>
              </button>
            </div>
            {tool === 'pen' && (
              <div className="bb-pen-colors">
                {PEN_COLORS.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    className={`bb-color-dot ${penColor === c.value ? 'active' : ''}`}
                    style={{ background: c.value }}
                    title={c.label}
                    aria-label={c.label}
                    onClick={() => onChangePenColor(c.value)}
                  />
                ))}
              </div>
            )}
            {tool === 'eraser' && (
              <div className="bb-eraser-size-panel" data-testid="bb-eraser-size-panel">
                <div className="bb-eraser-presets">
                  {INK_ERASER_SIZE_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className={`bb-eraser-preset-btn ${eraserSize === preset.size ? 'active' : ''}`}
                      data-testid={`bb-eraser-preset-${preset.id}`}
                      title={`${preset.label} (${preset.size}px)`}
                      onClick={() => handleEraserSizeChange(preset.size)}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <input
                  type="range"
                  className="bb-eraser-size-slider"
                  data-testid="bb-eraser-size-slider"
                  aria-label="橡皮擦尺寸"
                  min={INK_ERASER_SIZE_MIN}
                  max={INK_ERASER_SIZE_MAX}
                  step={1}
                  value={eraserSize}
                  onChange={(ev) => handleEraserSizeChange(Number(ev.target.value))}
                />
                <span className="bb-eraser-size-value" data-testid="bb-eraser-size-value">
                  {eraserSize}px
                </span>
              </div>
            )}
          </section>
        )}
        <div className="bb-dock" data-testid="blackboard-dock">
          <button
            type="button"
            className={`bb-dock-btn ${tool === 'select' ? 'active' : ''}`}
            data-testid="bb-tool-select"
            title="选择 / 框选 / Ctrl+点多选 (Q)"
            aria-label="选择工具 (Q)"
            onClick={() => {
              setPenPopoverOpen(false);
              onChangeTool('select');
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 4l7 16 2.5-6.5L20 11z" />
            </svg>
            <span className="bb-dock-kbd">Q</span>
          </button>
          <button
            type="button"
            className={`bb-dock-btn ${tool === 'hand' ? 'active' : ''}`}
            data-testid="bb-tool-hand"
            title="抓手平移 (W / 按住 Space)"
            aria-label="抓手工具 (W)"
            onClick={() => {
              setPenPopoverOpen(false);
              onChangeTool('hand');
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M18 11V6a2 2 0 0 0-4 0v5M14 10V4a2 2 0 0 0-4 0v6M10 10.5V6a2 2 0 0 0-4 0v8c0 4.4 3.6 8 8 8h1a7 7 0 0 0 7-7v-4a2 2 0 0 0-4 0" />
            </svg>
            <span className="bb-dock-kbd">W</span>
          </button>
          <button
            type="button"
            className={`bb-dock-btn ${isPenGroupTool(tool) ? 'active' : ''}`}
            data-testid="bb-tool-pen"
            title="画笔 / 橡皮擦 / 区域擦除 (E 绘制 · R 橡皮擦 · 再次点击展开或收起)"
            aria-label="画笔工具组 (E)"
            aria-expanded={penPopoverOpen}
            onClick={handleSelectPenMain}
          >
            {renderPenSubToolIcon(activePenSubTool)}
            <span className="bb-dock-kbd">{activePenSubTool === 'eraser' ? 'R' : 'E'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
