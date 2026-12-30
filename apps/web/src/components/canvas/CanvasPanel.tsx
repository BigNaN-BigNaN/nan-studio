import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';

const storageKey = 'nan.canvas.panel.width';
export function clampPanelWidth(width: number) {
  return Math.min(960, Math.max(480, width));
}
function initialWidth() {
  try {
    return clampPanelWidth(Number(localStorage.getItem(storageKey)) || 480);
  } catch {
    return 480;
  }
}

export function CanvasPanel({
  children,
  testId,
  label,
  className = '',
  onClose,
  actions,
}: {
  children: ReactNode;
  testId: string;
  label: ReactNode;
  className?: string;
  onClose: () => void;
  actions?: ReactNode;
}) {
  const [width, setWidth] = useState(initialWidth);
  const [full, setFull] = useState(false);
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = panel.current;
    const shell = el?.closest<HTMLElement>('.canvas-shell-unified');
    if (!el || !shell) return;
    const measure = () => {
      const available = el.getBoundingClientRect().left - shell.getBoundingClientRect().left;
      shell.style.setProperty('--hud-width', available < 252 ? '100%' : available + 'px');
      shell.toggleAttribute('data-panel-cover', available < 252);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(shell);
    measure();
    return () => {
      observer.disconnect();
      shell.style.removeProperty('--hud-width');
      shell.removeAttribute('data-panel-cover');
    };
  }, []);
  const chat = testId === 'node-conversation-modal';
  const planner = testId === 'planner-node-drawer';
  function resize(value: number) {
    const next = clampPanelWidth(value);
    setWidth(next);
    try {
      localStorage.setItem(storageKey, String(next));
    } catch {
      /* Storage is optional. */
    }
  }
  return (
    <aside
      ref={panel}
      className={`canvas-panel ${className}`}
      data-testid={testId}
      data-full={full}
      style={{ width: full ? 'calc(100% - 24px)' : width }}
      onWheel={(e) => e.stopPropagation()}
    >
      {!full && (
        <button
          type="button"
          className="canvas-panel-resize"
          aria-label="调整面板宽度"
          title="拖动调整宽度，双击恢复默认"
          onDoubleClick={() => resize(480)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault();
              e.stopPropagation();
              resize(width + (e.key === 'ArrowLeft' ? 20 : -20));
            }
          }}
          onPointerDown={(e) => {
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              const right = e.currentTarget.parentElement?.getBoundingClientRect().right;
              if (right) resize(right - e.clientX);
            }
          }}
        />
      )}
      <header className="canvas-panel-head">
        <div className="canvas-panel-title">{label}</div>
        {actions}
        <button
          type="button"
          aria-label={full ? '还原' : '最大化'}
          title={full ? '还原' : '最大化'}
          data-testid={chat ? 'node-conv-expand-btn' : undefined}
          onClick={() => setFull((v) => !v)}
        >
          {full ? '⤡' : '⤢'}
        </button>
        <button
          type="button"
          aria-label="关闭"
          title="关闭 (Esc)"
          data-testid={
            chat ? 'node-conv-close-btn' : planner ? 'planner-drawer-close-btn' : 'plan-modal-close-btn'
          }
          onClick={onClose}
        >
          ×
        </button>
      </header>
      {children}
    </aside>
  );
}
