import { type ReactNode, useId, useRef } from 'react';

export function FlowMenu({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <div className="template-menu-anchor">
      <button
        type="button"
        className="template-more"
        aria-label={label}
        title={label}
        ref={anchor}
        popoverTarget={id}
      >
        •••
      </button>
      <div
        className="template-popover"
        id={id}
        onToggle={(event) => {
          const menu = event.currentTarget;
          const rect = anchor.current?.getBoundingClientRect();
          if (!rect || !menu.matches(':popover-open')) return;
          menu.style.left =
            Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, rect.right - menu.offsetWidth)) + 'px';
          const below = rect.bottom + 5;
          const above = rect.top - 5 - menu.offsetHeight;
          menu.style.top = Math.max(8, below + menu.offsetHeight <= innerHeight - 8 ? below : above) + 'px';
        }}
        popover="auto"
        onClickCapture={(e) => {
          if ((e.target as Element).closest('button,a')) e.currentTarget.hidePopover();
        }}
      >
        {children}
      </div>
    </div>
  );
}
