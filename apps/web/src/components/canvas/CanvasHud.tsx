import { type ReactNode, useEffect, useRef, useState } from 'react';
import './canvasHud.css';

const paths = {
  settings: 'M3 7h6m4 0h8M3 17h10m4 0h4M9 4h4v6H9zM13 14h4v6h-4z',
  assistant: 'M10 3Q10 12 2 12Q10 12 10 21Q10 12 18 12Q10 12 10 3ZM19 2v6m-3-3h6',
  branch:
    'M6 8v8m12-8c0 5-12 3-12 8M3 5a3 3 0 1 0 6 0a3 3 0 1 0-6 0M15 5a3 3 0 1 0 6 0a3 3 0 1 0-6 0M3 19a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
  layout: 'M9 2h6v5H9zM2 17h6v5H2zM16 17h6v5h-6zM12 7v5M5 17v-5h14v5',
  fit: 'M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5',
  usage: 'M4 19v-6m5 6V5m6 14V9m5 10V3',
  down: 'M6 9l6 6 6-6',
  up: 'M6 15l6-6 6 6',
  pin: 'M8 3h8l-1 8 4 4H5l4-4zM12 15v6',
  rename: 'M4 16L16 4l4 4-12 12H4zM13 7l4 4',
  tag: 'M3 3h9l9 9-9 9-9-9zM8 8h.5',
  export: 'M12 15V3m-5 5 5-5 5 5M4 13v7h16v-7',
  done: 'M4 12l5 5L20 6',
  history: 'M3 5v6h6M3 11a9 9 0 1 1 2 7M12 7v5l3 2',
  prev: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
  locate: 'M12 1v4m0 14v4M1 12h4m14 0h4M10 12a2 2 0 1 0 4 0a2 2 0 1 0-4 0M4 12a8 8 0 1 0 16 0a8 8 0 1 0-16 0',
  link: 'M9 15l6-6m-4-3 2-2a5 5 0 0 1 7 7l-2 2M6 11l-2 2a5 5 0 0 0 7 7l2-2',
};
export function HudIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      stroke="currentColor"
      fill="none"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}

export function HudMenu({
  label,
  trigger,
  children,
  up = false,
  right = false,
  testId,
  className = '',
}: {
  label: string;
  trigger: ReactNode;
  children: ReactNode;
  up?: boolean;
  right?: boolean;
  testId?: string | undefined;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing && !document.querySelector('dialog[open],.ns-tag-popover')) {
        e.stopPropagation();
        setOpen(false);
        root.current?.querySelector('button')?.focus();
      }
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    window.addEventListener('keydown', onEscape, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
      window.removeEventListener('keydown', onEscape, true);
    };
  }, [open]);
  return (
    <div ref={root} className={'hud-menu ' + className}>
      <button
        type="button"
        title={label}
        aria-label={label}
        data-testid={testId}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {trigger}
        <HudIcon name={up ? 'up' : 'down'} />
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={label}
          className="hud-sheet"
          data-up={up}
          data-right={right}
          onKeyDown={(e) => {
            if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || !(e.target instanceof HTMLButtonElement))
              return;
            const buttons = Array.from(
              e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'),
            ).filter((button) => button.offsetWidth);
            const index = buttons.indexOf(e.target);
            if (index < 0) return;
            e.preventDefault();
            buttons[(index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
          }}
          onClick={(e) => {
            if (
              !(e.target as Element).closest('.branch-route-chip') &&
              (e.target as Element).closest('button:not([data-keep-open])')
            )
              setOpen(false);
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}
