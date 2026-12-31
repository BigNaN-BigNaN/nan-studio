import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';

const storageKey = 'nan.canvas.panel.width';
export function clampPanelWidth(width: number, wish = false) {
  return Math.min(960, Math.max(wish ? 450 : 480, width));
}
const wishKey = storageKey + '.wish';
function initialWidth(wish: boolean, key: string) {
  try {
    const saved = Number(localStorage.getItem(key));
    return wish && !saved ? 0 : clampPanelWidth(saved || 480, wish);
  } catch {
    return wish ? 0 : 480;
  }
}

export function CanvasPanel({
  children,
  testId,
  label,
  className = '',
  onClose,
  actions,
  wide = false,
}: {
  children: ReactNode;
  testId: string;
  label: ReactNode;
  className?: string;
  onClose: () => void;
  actions?: ReactNode;
  /** Products are judged in here, so the preview needs most of the screen. */
  wide?: boolean;
}) {
  const wish = testId === 'plan-wish-modal';
  const key = wide ? storageKey + '.wish-tree' : wish ? wishKey : storageKey;
  const [width, setWidth] = useState(() => initialWidth(wish, key));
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
    const next = wish && !value ? 0 : clampPanelWidth(value, wish);
    setWidth(next);
    try {
      localStorage.setItem(key, String(next));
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
      style={{
        width: full
          ? 'calc(100% - 24px)'
          : width || (wide ? 'clamp(480px, 60vw, 960px)' : 'clamp(450px, calc(45vw - 90px), 540px)'),
      }}
      onWheel={(e) => e.stopPropagation()}
    >
      {!full && (
        <button
          type="button"
          className="canvas-panel-resize"
          aria-label="调整面板宽度"
          title="拖动调整宽度，双击恢复默认"
          onDoubleClick={() => resize(wish ? 0 : 480)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault();
              e.stopPropagation();
              resize((width || panel.current?.clientWidth || 480) + (e.key === 'ArrowLeft' ? 20 : -20));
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
