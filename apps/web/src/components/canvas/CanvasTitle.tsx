import { useCallback, useEffect, useRef } from 'react';

export interface CanvasTitleEditor {
  readonly active: string | null;
  readonly start: (id: string | null) => void;
  readonly save: (id: string, title: string) => void;
}

export function CanvasTitle({
  id,
  title,
  editor,
  material = false,
  collapsed = false,
}: {
  id: string;
  title: string;
  editor: CanvasTitleEditor;
  material?: boolean;
  collapsed?: boolean;
}) {
  const timer = useRef<number | undefined>(undefined);
  const composing = useRef(false);
  const focus = useCallback((input: HTMLInputElement | null) => {
    input?.focus({ preventScroll: true });
    input?.select();
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const label = material ? '素材标题' : '节点标题';
  const className = material
    ? collapsed
      ? 'plan-work-collapsed-title'
      : 'bb-material-title-row'
    : 'plan-rf-node-title';
  const edit = () => {
    window.clearTimeout(timer.current);
    editor.start(id);
  };
  return (
    <span className={className + ' canvas-editable-title'} title={title}>
      {editor.active === id ? (
        <input
          type="text"
          className="canvas-title-input nodrag nopan nowheel"
          aria-label={label}
          data-handles-escape=""
          defaultValue={title}
          ref={focus}
          onDoubleClick={(ev) => ev.stopPropagation()}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          onKeyDown={(ev) => {
            ev.stopPropagation();
            if (composing.current || ev.nativeEvent.isComposing || ev.keyCode === 229) return;
            if (ev.key !== 'Enter' && ev.key !== 'Escape') return;
            ev.preventDefault();
            if (ev.key === 'Escape') ev.currentTarget.value = title;
            ev.currentTarget.blur();
          }}
          onBlur={(ev) => {
            composing.current = false;
            const next = ev.currentTarget.value.trim();
            editor.start(null);
            if (next && next !== title) editor.save(id, next);
          }}
        />
      ) : (
        <>
          {material ? (
            <button
              type="button"
              className="bb-material-title-btn nodrag nopan"
              title="点击重命名素材"
              onClick={(ev) => {
                ev.stopPropagation();
                window.clearTimeout(timer.current);
                if (ev.detail === 0) edit();
                else if (ev.detail === 1) timer.current = window.setTimeout(edit, 300);
              }}
            >
              {title}
            </button>
          ) : (
            title
          )}
          <button
            type="button"
            className="canvas-title-edit nodrag nopan"
            aria-label={material ? '重命名素材' : '编辑节点标题'}
            title="重命名 (F2)"
            onClick={(ev) => {
              ev.stopPropagation();
              edit();
            }}
          >
            <svg
              viewBox="0 0 24 24"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m15 5 4 4M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15Z" />
            </svg>
          </button>
        </>
      )}
    </span>
  );
}
