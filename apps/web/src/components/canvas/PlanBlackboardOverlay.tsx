import {
  type CanvasInkStroke,
  type CanvasRect,
  hitTestInkOwner,
  type PlanCanvasSidecarState,
  type PlanNode,
} from '@nan-studio/protocol';
import { useViewport } from '@xyflow/react';
import { type MouseEvent as ReactMouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { addStrokeInSidecar } from './canvasSidecarStore.js';

export type BlackboardTool = 'select' | 'hand' | 'pen';

const PEN_COLORS: readonly { readonly value: string; readonly label: string }[] = [
  { value: '#f85149', label: '红笔' },
  { value: '#58a6ff', label: '蓝笔' },
  { value: '#e3b341', label: '荧光黄' },
  { value: '#3fb950', label: '绿笔' },
];

export interface PlanBlackboardOverlayProps {
  readonly planNodes: readonly PlanNode[];
  readonly nodePositions: Readonly<Record<string, { readonly x: number; readonly y: number }>>;
  readonly nodeSizes: Readonly<Record<string, { readonly width: number; readonly height: number }>>;
  readonly sidecar: PlanCanvasSidecarState;
  readonly tool: BlackboardTool;
  readonly penColor: string;
  readonly selectedSidecarIds: readonly string[];
  readonly onChangeTool: (tool: BlackboardTool) => void;
  readonly onChangePenColor: (color: string) => void;
  readonly onUpdateSidecar: (
    updater: (prev: PlanCanvasSidecarState) => PlanCanvasSidecarState,
    recordUndo?: boolean,
  ) => void;
  readonly onUndo: () => void;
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
  const spacePanRef = useRef(false);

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

  // Global keyboard shortcuts: Q (select), W (hand), E (pen), Space (hold-to-pan), Ctrl+Z (undo), Delete
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing) return;
      const typing = isTypingTarget(ev.target);
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z' && !typing) {
        ev.preventDefault();
        onUndo();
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
      const key = ev.key.toLowerCase();
      if (key === 'q') onChangeTool('select');
      else if (key === 'w') onChangeTool('hand');
      else if (key === 'e') onChangeTool('pen');
      else if ((key === 'delete' || key === 'backspace') && selectedSidecarIds.length > 0) {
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
  }, [onChangeTool, onUndo, onDeleteSelection, onSpacePanChange, selectedSidecarIds.length]);

  const workRectList = useMemo(() => {
    const list: {
      readonly id: string;
      readonly rect: CanvasRect;
      readonly collapsed: boolean;
      readonly areaId: string | null;
    }[] = [];
    for (const n of planNodes) {
      if (n.kind !== 'work') continue;
      const pos = nodePositions[n.id];
      if (!pos) continue;
      const sz = nodeSizes[n.id] ?? { width: 320, height: 150 };
      const ov = sidecar.workOverrides[n.id];
      list.push({
        id: n.id,
        rect: {
          x: pos.x,
          y: pos.y,
          width: ov?.width ?? sz.width,
          height: ov?.height ?? sz.height,
        },
        collapsed: Boolean(ov?.collapsed),
        areaId: ov?.areaId ?? null,
      });
    }
    return list;
  }, [planNodes, nodePositions, nodeSizes, sidecar.workOverrides]);

  const handlePenMouseDown = useCallback(
    (ev: ReactMouseEvent<HTMLDivElement>) => {
      if (tool !== 'pen' || ev.button !== 0) return;
      ev.stopPropagation();
      const pt = clientToFlow(ev.clientX, ev.clientY);
      const owner = hitTestInkOwner(pt, sidecar.areas, workRectList);
      const initial: CanvasInkStroke = {
        id: `stroke-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        ownerType: owner.ownerType,
        ownerId: owner.ownerId,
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
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        const finalStroke = draftStrokeRef.current;
        draftStrokeRef.current = null;
        setDraftStroke(null);
        if (finalStroke && finalStroke.points.length >= 2) {
          onUpdateSidecar((prev) => addStrokeInSidecar(prev, finalStroke), true);
        }
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [tool, clientToFlow, sidecar.areas, workRectList, penColor, onUpdateSidecar],
  );

  const allStrokes = useMemo(
    () => (draftStroke ? [...sidecar.strokes, draftStroke] : sidecar.strokes),
    [sidecar.strokes, draftStroke],
  );

  const collapsedAreaIds = useMemo(
    () => new Set(sidecar.areas.filter((a) => a.collapsed).map((a) => a.id)),
    [sidecar.areas],
  );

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

      {/* Viewport-synced Scoped Freehand Ink SVG */}
      <div className="bb-world-layer" style={{ transform: `translate(${vpX}px, ${vpY}px) scale(${zoom})` }}>
        <svg className="bb-ink-svg" viewBox="0 0 6000 6000" aria-hidden="true">
          <defs>
            {sidecar.areas
              .filter((a) => !a.collapsed)
              .map((a) => (
                <clipPath key={`clip-a-${a.id}`} id={`bb-clip-area-${a.id}`}>
                  <rect x={a.x + svgOffset} y={a.y + svgOffset} width={a.width} height={a.height} rx={16} />
                </clipPath>
              ))}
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
            let clipUrl: string | undefined;
            if (stroke.ownerType === 'area' && stroke.ownerId) {
              if (collapsedAreaIds.has(stroke.ownerId)) return null;
              clipUrl = `url(#bb-clip-area-${stroke.ownerId})`;
            } else if (stroke.ownerType === 'work' && stroke.ownerId) {
              const workInfo = workRectList.find((w) => w.id === stroke.ownerId);
              if (!workInfo || workInfo.collapsed) return null;
              if (workInfo.areaId && collapsedAreaIds.has(workInfo.areaId)) return null;
              clipUrl = `url(#bb-clip-work-${stroke.ownerId})`;
            }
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

      {/* Minimal 3-Tool Icon Dock: Q (选择) / W (抓手) / E (画笔) */}
      <div className="bb-dock" data-testid="blackboard-dock">
        <button
          type="button"
          className={`bb-dock-btn ${tool === 'select' ? 'active' : ''}`}
          data-testid="bb-tool-select"
          title="选择 / 框选 / Ctrl+点多选 (Q)"
          aria-label="选择工具 (Q)"
          onClick={() => onChangeTool('select')}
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
          onClick={() => onChangeTool('hand')}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M18 11V6a2 2 0 0 0-4 0v5M14 10V4a2 2 0 0 0-4 0v6M10 10.5V6a2 2 0 0 0-4 0v8c0 4.4 3.6 8 8 8h1a7 7 0 0 0 7-7v-4a2 2 0 0 0-4 0" />
          </svg>
          <span className="bb-dock-kbd">W</span>
        </button>
        <button
          type="button"
          className={`bb-dock-btn ${tool === 'pen' ? 'active' : ''}`}
          data-testid="bb-tool-pen"
          title="自由画笔 · 自动归属 Area/Global (E · Ctrl+Z 撤回)"
          aria-label="画笔工具 (E)"
          onClick={() => onChangeTool('pen')}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
          </svg>
          <span className="bb-dock-kbd">E</span>
        </button>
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
      </div>
    </div>
  );
}
