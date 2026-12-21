import {
  type CanvasArea,
  type CanvasInkStroke,
  type CanvasRect,
  type CanvasStickyNote,
  hitTestInkOwner,
  type PlanCanvasSidecarState,
  type PlanNode,
  type PlanNodeId,
} from '@nan-studio/protocol';
import { useViewport } from '@xyflow/react';
import { type MouseEvent as ReactMouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addAreaInSidecar,
  addStickyInSidecar,
  addStrokeInSidecar,
  buildAssistantBriefFromSelection,
  deleteSidecarItems,
  moveAreaInSidecar,
  resizeAreaInSidecar,
  toggleAreaCollapseInSidecar,
} from './canvasSidecarStore.js';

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
  readonly multiSelectedPlanNodeIds: readonly PlanNodeId[];
  readonly selectedSidecarIds: readonly string[];
  readonly onChangeTool: (tool: BlackboardTool) => void;
  readonly onChangePenColor: (color: string) => void;
  readonly onUpdateSidecar: (
    updater: (prev: PlanCanvasSidecarState) => PlanCanvasSidecarState,
    recordUndo?: boolean,
  ) => void;
  readonly onUndo: () => void;
  readonly onToggleSelectSidecarId: (id: string, additive: boolean) => void;
  readonly onClearSidecarSelection: () => void;
  readonly onMoveOwnedPlanNodes: (areaId: string, dx: number, dy: number) => void;
  readonly onSendSelectionToAssistant?: (briefMarkdown: string) => void;
}

interface ContextMenuState {
  readonly x: number;
  readonly y: number;
  readonly flowX: number;
  readonly flowY: number;
  readonly targetKind: 'canvas' | 'sticky' | 'area';
  readonly targetId?: string;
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

export function PlanBlackboardOverlay({
  planNodes,
  nodePositions,
  nodeSizes,
  sidecar,
  tool,
  penColor,
  multiSelectedPlanNodeIds,
  selectedSidecarIds,
  onChangeTool,
  onChangePenColor,
  onUpdateSidecar,
  onUndo,
  onToggleSelectSidecarId,
  onClearSidecarSelection,
  onMoveOwnedPlanNodes,
  onSendSelectionToAssistant,
}: PlanBlackboardOverlayProps) {
  const { x: vpX, y: vpY, zoom } = useViewport();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [draftStroke, setDraftStroke] = useState<CanvasInkStroke | null>(null);
  const draftStrokeRef = useRef<CanvasInkStroke | null>(null);

  const selectedSidecarSet = useMemo(() => new Set(selectedSidecarIds), [selectedSidecarIds]);
  const totalSelectedCount = multiSelectedPlanNodeIds.length + selectedSidecarIds.length;
  const isMultiSelectActive = totalSelectedCount >= 2;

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

  // Close context menu on outside click or Escape
  useEffect(() => {
    if (!ctxMenu) return undefined;
    const onDown = (ev: MouseEvent) => {
      if ((ev.target as HTMLElement | null)?.closest('.bb-context-menu')) return;
      setCtxMenu(null);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setCtxMenu(null);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  // Global keyboard shortcuts: Q (select), W (hand), E (pen), Ctrl+Z (undo), Delete
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      const target = ev.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z' && !isTyping) {
        ev.preventDefault();
        onUndo();
        return;
      }
      if (isTyping) return;
      const key = ev.key.toLowerCase();
      if (key === 'q') onChangeTool('select');
      else if (key === 'w') onChangeTool('hand');
      else if (key === 'e') onChangeTool('pen');
      else if ((key === 'delete' || key === 'backspace') && selectedSidecarIds.length > 0) {
        ev.preventDefault();
        onUpdateSidecar((prev) => deleteSidecarItems(prev, selectedSidecarIds), true);
        onClearSidecarSelection();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onChangeTool, onUndo, onUpdateSidecar, onClearSidecarSelection, selectedSidecarIds]);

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

  // Freehand Pen Drawing Capture (only active in 'pen' mode)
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

  // Drag Area (moves Area + owned stickies + owned strokes + owned plan nodes; enforces non-overlap)
  const startAreaDrag = useCallback(
    (ev: ReactMouseEvent, area: CanvasArea) => {
      if (ev.button !== 0 || tool !== 'select') return;
      if ((ev.target as HTMLElement | null)?.closest('button, [contenteditable="true"], .bb-resize-handle')) {
        return;
      }
      ev.stopPropagation();
      if (ev.ctrlKey || ev.metaKey) {
        onToggleSelectSidecarId(area.id, true);
        return;
      }
      const startX = ev.clientX;
      const startY = ev.clientY;
      let lastX = area.x;
      let lastY = area.y;

      const onMove = (m: MouseEvent) => {
        const targetX = area.x + (m.clientX - startX) / zoom;
        const targetY = area.y + (m.clientY - startY) / zoom;
        let movedDelta = { dx: 0, dy: 0 };
        onUpdateSidecar((prev) => {
          const res = moveAreaInSidecar(prev, area.id, targetX, targetY);
          movedDelta = { dx: res.dx, dy: res.dy };
          return res.sidecar;
        }, false);
        const appliedDx = targetX - lastX;
        const appliedDy = targetY - lastY;
        lastX = targetX;
        lastY = targetY;
        if (movedDelta.dx !== 0 || movedDelta.dy !== 0) {
          onMoveOwnedPlanNodes(area.id, movedDelta.dx, movedDelta.dy);
        } else if (appliedDx !== 0 || appliedDy !== 0) {
          // area blocked by collision; no-op
        }
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [tool, zoom, onToggleSelectSidecarId, onUpdateSidecar, onMoveOwnedPlanNodes],
  );

  const startAreaResize = useCallback(
    (ev: ReactMouseEvent, area: CanvasArea) => {
      if (ev.button !== 0) return;
      ev.stopPropagation();
      const startX = ev.clientX;
      const startY = ev.clientY;
      const origW = area.width;
      const origH = area.height;
      const onMove = (m: MouseEvent) => {
        const w = origW + (m.clientX - startX) / zoom;
        const h = origH + (m.clientY - startY) / zoom;
        onUpdateSidecar((prev) => resizeAreaInSidecar(prev, area.id, w, h), false);
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [zoom, onUpdateSidecar],
  );

  const startStickyDrag = useCallback(
    (ev: ReactMouseEvent, sticky: CanvasStickyNote) => {
      if (ev.button !== 0 || tool !== 'select') return;
      if (!ev.ctrlKey && !ev.metaKey && (ev.target as HTMLElement | null)?.closest('.bb-sticky-body')) {
        return;
      }
      ev.stopPropagation();
      if (ev.ctrlKey || ev.metaKey) {
        ev.preventDefault();
        onToggleSelectSidecarId(sticky.id, true);
        return;
      }
      const startX = ev.clientX;
      const startY = ev.clientY;
      const origX = sticky.x;
      const origY = sticky.y;
      const onMove = (m: MouseEvent) => {
        const nx = Math.round(origX + (m.clientX - startX) / zoom);
        const ny = Math.round(origY + (m.clientY - startY) / zoom);
        onUpdateSidecar(
          (prev) => ({
            ...prev,
            stickies: prev.stickies.map((s) => (s.id === sticky.id ? { ...s, x: nx, y: ny } : s)),
          }),
          false,
        );
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        onUpdateSidecar((prev) => {
          const cur = prev.stickies.find((s) => s.id === sticky.id);
          if (!cur) return prev;
          const cx = cur.x + cur.width / 2;
          const cy = cur.y + cur.height / 2;
          const hit = prev.areas.find(
            (a) => !a.collapsed && cx >= a.x && cx <= a.x + a.width && cy >= a.y && cy <= a.y + a.height,
          );
          return {
            ...prev,
            stickies: prev.stickies.map((s) =>
              s.id === sticky.id ? { ...s, areaId: hit ? hit.id : null } : s,
            ),
          };
        }, false);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [tool, zoom, onToggleSelectSidecarId, onUpdateSidecar],
  );

  const handleSendSelectedToAi = useCallback(() => {
    if (!onSendSelectionToAssistant) return;
    const selectedStickies = sidecar.stickies.filter((s) => selectedSidecarSet.has(s.id));
    const selectedAreas = sidecar.areas.filter((a) => selectedSidecarSet.has(a.id));
    const selectedNodeIdSet = new Set<string>(multiSelectedPlanNodeIds);
    const selectedNodes = planNodes.filter((n) => selectedNodeIdSet.has(n.id));
    const brief = buildAssistantBriefFromSelection({
      selectedStickies,
      selectedAreas,
      selectedNodes,
    });
    onSendSelectionToAssistant(brief);
    onClearSidecarSelection();
  }, [
    onSendSelectionToAssistant,
    sidecar.stickies,
    sidecar.areas,
    selectedSidecarSet,
    multiSelectedPlanNodeIds,
    planNodes,
    onClearSidecarSelection,
  ]);

  const handlePackSelectionIntoArea = useCallback(() => {
    const rects: CanvasRect[] = [];
    const stickyIds = new Set<string>();
    for (const s of sidecar.stickies) {
      if (selectedSidecarSet.has(s.id)) {
        rects.push({ x: s.x, y: s.y, width: s.width, height: s.height });
        stickyIds.add(s.id);
      }
    }
    for (const nid of multiSelectedPlanNodeIds) {
      const p = nodePositions[nid];
      if (!p) continue;
      const sz = nodeSizes[nid] ?? { width: 320, height: 150 };
      rects.push({ x: p.x, y: p.y, width: sz.width, height: sz.height });
    }
    if (rects.length === 0) return;
    const minX = Math.min(...rects.map((r) => r.x)) - 28;
    const minY = Math.min(...rects.map((r) => r.y)) - 36;
    const maxX = Math.max(...rects.map((r) => r.x + r.width)) + 28;
    const maxY = Math.max(...rects.map((r) => r.y + r.height)) + 28;
    const areaId = `area-${Date.now()}`;
    onUpdateSidecar((prev) => {
      const next = addAreaInSidecar(prev, {
        id: areaId,
        title: '多选分组 Area',
        x: minX,
        y: minY,
        width: maxX - minX,
        height: maxY - minY,
      });
      return {
        ...next,
        stickies: next.stickies.map((s) => (stickyIds.has(s.id) ? { ...s, areaId } : s)),
      };
    }, true);
    onClearSidecarSelection();
  }, [
    sidecar.stickies,
    selectedSidecarSet,
    multiSelectedPlanNodeIds,
    nodePositions,
    nodeSizes,
    onUpdateSidecar,
    onClearSidecarSelection,
  ]);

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
      {/* Pen drawing capture layer */}
      {tool === 'pen' && (
        <div
          className="bb-pen-capture"
          role="application"
          aria-label="黑板画笔绘制层"
          data-testid="blackboard-pen-capture"
          onMouseDown={handlePenMouseDown}
        />
      )}

      {/* Viewport-synced Areas, Stickies & Scoped Ink */}
      <div className="bb-world-layer" style={{ transform: `translate(${vpX}px, ${vpY}px) scale(${zoom})` }}>
        {/* Areas */}
        {sidecar.areas.map((area) => {
          const stickyCount = sidecar.stickies.filter((s) => s.areaId === area.id).length;
          const strokeCount = sidecar.strokes.filter(
            (st) => st.ownerType === 'area' && st.ownerId === area.id,
          ).length;
          const isSelected = selectedSidecarSet.has(area.id);
          return (
            <div
              key={area.id}
              role="application"
              aria-label={area.title}
              data-testid={`canvas-area-${area.id}`}
              className={`bb-area bb-area-${area.color} ${area.collapsed ? 'is-collapsed' : ''} ${isSelected ? 'is-selected' : ''}`}
              style={{
                left: area.x,
                top: area.y,
                width: area.collapsed ? Math.min(340, Math.max(240, area.width)) : area.width,
                ...(area.collapsed ? {} : { height: area.height }),
              }}
              onMouseDown={(ev) => startAreaDrag(ev, area)}
              onContextMenu={(ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                const flowPt = clientToFlow(ev.clientX, ev.clientY);
                setCtxMenu({
                  x: ev.clientX,
                  y: ev.clientY,
                  flowX: flowPt.x,
                  flowY: flowPt.y,
                  targetKind: 'area',
                  targetId: area.id,
                });
              }}
            >
              {isMultiSelectActive && isSelected && (
                <div className="bb-select-check" aria-hidden="true">
                  ✓
                </div>
              )}
              <div className="bb-area-header">
                <div className="bb-area-title-pill">
                  <button
                    type="button"
                    className="bb-collapse-btn"
                    title={area.collapsed ? '展开 Area' : '折叠 Area'}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      onUpdateSidecar((prev) => toggleAreaCollapseInSidecar(prev, area.id), false);
                    }}
                  >
                    {area.collapsed ? '▸' : '▾'}
                  </button>
                  <input
                    type="text"
                    className="bb-area-title-text"
                    aria-label="Area 标题"
                    value={area.title}
                    onMouseDown={(ev) => ev.stopPropagation()}
                    onChange={(ev) => {
                      const nextTitle = ev.target.value;
                      onUpdateSidecar(
                        (prev) => ({
                          ...prev,
                          areas: prev.areas.map((a) => (a.id === area.id ? { ...a, title: nextTitle } : a)),
                        }),
                        false,
                      );
                    }}
                  />
                </div>
              </div>
              {area.collapsed && (
                <div className="bb-area-summary">
                  {stickyCount > 0 && <span className="pill">{stickyCount} 便签</span>}
                  {strokeCount > 0 && <span className="pill">{strokeCount} 涂鸦</span>}
                  {stickyCount === 0 && strokeCount === 0 && <span className="pill">已折叠区域</span>}
                </div>
              )}
              {!area.collapsed && (
                <button
                  type="button"
                  className="bb-resize-handle"
                  aria-label="调整 Area 大小"
                  title="拖拽随时扩展 Area 大小"
                  onMouseDown={(ev) => startAreaResize(ev, area)}
                />
              )}
            </div>
          );
        })}

        {/* Stickies */}
        {sidecar.stickies.map((sticky) => {
          if (sticky.areaId && collapsedAreaIds.has(sticky.areaId)) return null;
          const isSelected = selectedSidecarSet.has(sticky.id);
          return (
            <div
              key={sticky.id}
              role="application"
              aria-label={sticky.tag}
              data-testid={`canvas-sticky-${sticky.id}`}
              className={`bb-sticky bb-sticky-${sticky.color} ${isSelected ? 'is-selected' : ''}`}
              style={{ left: sticky.x, top: sticky.y, width: sticky.width, minHeight: sticky.height }}
              onMouseDown={(ev) => startStickyDrag(ev, sticky)}
              onContextMenu={(ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                if (!selectedSidecarSet.has(sticky.id)) {
                  onToggleSelectSidecarId(sticky.id, false);
                }
                const flowPt = clientToFlow(ev.clientX, ev.clientY);
                setCtxMenu({
                  x: ev.clientX,
                  y: ev.clientY,
                  flowX: flowPt.x,
                  flowY: flowPt.y,
                  targetKind: 'sticky',
                  targetId: sticky.id,
                });
              }}
            >
              {isMultiSelectActive && isSelected && (
                <div className="bb-select-check" aria-hidden="true">
                  ✓
                </div>
              )}
              <div className="bb-sticky-header">{sticky.tag}</div>
              <textarea
                className="bb-sticky-body"
                aria-label="便签内容"
                value={sticky.text}
                rows={3}
                onMouseDown={(ev) => {
                  if (!ev.ctrlKey && !ev.metaKey) ev.stopPropagation();
                }}
                onChange={(ev) => {
                  const nextText = ev.target.value;
                  onUpdateSidecar(
                    (prev) => ({
                      ...prev,
                      stickies: prev.stickies.map((s) => (s.id === sticky.id ? { ...s, text: nextText } : s)),
                    }),
                    false,
                  );
                }}
              />
            </div>
          );
        })}

        {/* Scoped Freehand Ink SVG */}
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

      {/* Multi-select floating action bar for sidecar + plan nodes */}
      {selectedSidecarIds.length > 0 && totalSelectedCount >= 2 && (
        <div className="bb-multiselect-bar" data-testid="blackboard-multiselect-bar">
          <span className="pill accent">已多选 {totalSelectedCount} 项</span>
          <button type="button" className="bb-action-btn" onClick={handlePackSelectionIntoArea}>
            打成 Area
          </button>
          {onSendSelectionToAssistant && (
            <button
              type="button"
              className="bb-action-btn primary"
              data-testid="blackboard-send-to-ai-btn"
              onClick={handleSendSelectedToAi}
            >
              交给助理拆灰卡
            </button>
          )}
          <button
            type="button"
            className="bb-action-btn danger"
            onClick={() => {
              onUpdateSidecar((prev) => deleteSidecarItems(prev, selectedSidecarIds), true);
              onClearSidecarSelection();
            }}
          >
            删除
          </button>
        </div>
      )}

      {/* Minimal 3-Tool Icon Dock (Q / W / E) */}
      <div className="bb-dock" data-testid="blackboard-dock">
        <button
          type="button"
          className={`bb-dock-btn ${tool === 'select' ? 'active' : ''}`}
          data-testid="bb-tool-select"
          title="选择 / Ctrl+点多选 (Q)"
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

      {/* Custom Context Menu for Sidecar Items */}
      {ctxMenu && (
        <div
          className="bb-context-menu"
          role="menu"
          style={{
            left: Math.min(window.innerWidth - 210, ctxMenu.x),
            top: Math.min(window.innerHeight - 200, ctxMenu.y),
          }}
        >
          {onSendSelectionToAssistant && (
            <button
              type="button"
              role="menuitem"
              className="bb-ctx-item ai"
              onClick={() => {
                setCtxMenu(null);
                handleSendSelectedToAi();
              }}
            >
              <span>交给助理拆灰卡</span>
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className="bb-ctx-item"
            onClick={() => {
              const { flowX, flowY } = ctxMenu;
              setCtxMenu(null);
              onUpdateSidecar(
                (prev) => addStickyInSidecar(prev, { id: `sticky-${Date.now()}`, x: flowX, y: flowY }),
                true,
              );
            }}
          >
            <span>在此处新建便签</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="bb-ctx-item"
            onClick={() => {
              const { flowX, flowY } = ctxMenu;
              setCtxMenu(null);
              onUpdateSidecar(
                (prev) => addAreaInSidecar(prev, { id: `area-${Date.now()}`, x: flowX, y: flowY }),
                true,
              );
            }}
          >
            <span>在此处新建 Area</span>
          </button>
          <div className="bb-ctx-sep" />
          <button
            type="button"
            role="menuitem"
            className="bb-ctx-item danger"
            onClick={() => {
              const ids =
                selectedSidecarIds.length > 0
                  ? selectedSidecarIds
                  : ctxMenu.targetId
                    ? [ctxMenu.targetId]
                    : [];
              setCtxMenu(null);
              if (ids.length > 0) {
                onUpdateSidecar((prev) => deleteSidecarItems(prev, ids), true);
                onClearSidecarSelection();
              }
            }}
          >
            <span>删除</span>
            <span className="mono muted">Del</span>
          </button>
        </div>
      )}
    </div>
  );
}
