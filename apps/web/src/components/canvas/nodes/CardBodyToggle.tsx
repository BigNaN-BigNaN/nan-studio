import { useViewport } from '@xyflow/react';
export function CardBodyToggle({
  label,
  expanded,
  onToggle,
}: {
  readonly label?: string;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  const { zoom } = useViewport();
  const bodyLabel = label ?? (expanded ? '收起正文' : '展开正文');
  return (
    <button
      type="button"
      className="canvas-body-toggle nodrag nopan"
      style={{ '--body-hit': `${Math.min(60, 36 / zoom)}px` } as React.CSSProperties}
      aria-label={bodyLabel}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      title={bodyLabel}
      aria-expanded={!!expanded}
      onClick={(e) => {
        e.stopPropagation();
        if (e.detail < 2) onToggle();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M3 6l5 5 5-5" stroke="currentColor" strokeWidth="1.6" fill="none" />
      </svg>
    </button>
  );
}
