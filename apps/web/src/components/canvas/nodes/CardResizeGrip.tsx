import { useReactFlow } from '@xyflow/react';
import { useRef } from 'react';

export type CardSize = { width: number; height: number };
export function sharedCardWidth(display?: {
  readonly compactSize?: CardSize;
  readonly expandedSize?: CardSize;
}) {
  return display?.compactSize?.width ?? display?.expandedSize?.width;
}
export type ResizeCard = (size: CardSize | undefined) => void;

export function CardResizeGrip({
  onSize,
  minWidth = 192,
  minHeight = 60,
}: {
  onSize: ResizeCard;
  minWidth?: number;
  minHeight?: number;
}) {
  const flow = useReactFlow();
  const drag = useRef<{
    pointer: number;
    x: number;
    y: number;
    width: number;
    height: number;
    zoom: number;
  } | null>(null);
  const change = (width: number, height: number) =>
    onSize({ width: Math.max(minWidth, Math.round(width)), height: Math.max(minHeight, Math.round(height)) });
  return (
    <button
      type="button"
      className="bb-resize-handle nodrag nopan"
      aria-label="调整节点大小"
      title="拖动调整大小，双击恢复自动尺寸"
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary) return;
        const card = e.currentTarget.parentElement;
        if (!card) return;
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = {
          pointer: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          width: card.offsetWidth,
          height: card.offsetHeight,
          zoom: flow.getZoom(),
        };
      }}
      onPointerMove={(e) => {
        const start = drag.current;
        if (!start || e.pointerId !== start.pointer) return;
        e.stopPropagation();
        change(
          start.width + (e.clientX - start.x) / start.zoom,
          start.height + (e.clientY - start.y) / start.zoom,
        );
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onSize(undefined);
      }}
      onKeyDown={(e) => {
        const card = e.currentTarget.parentElement;
        if (!card) return;
        e.stopPropagation();
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSize(undefined);
          return;
        }
        const dx = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        const dy = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
        if (!dx && !dy) return;
        e.preventDefault();
        change(card.offsetWidth + dx * 12, card.offsetHeight + dy * 12);
      }}
    >
      <svg
        width="12"
        height="12"
        viewBox="0 0 12 12"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      >
        <path d="M2 10L10 2M7 10L10 7" />
      </svg>
    </button>
  );
}
