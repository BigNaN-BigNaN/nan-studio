import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { towardMenu } from '../../interaction/canvasMenu.js';
import {
  type ContextMenuItem,
  computeMenuPosition,
  computeSubmenuPosition,
} from '../../interaction/contextMenuModel.js';
import { useInteraction } from '../../interaction/InteractionContext.js';
import { formatBindingForDisplay, getPrimaryDisplayShortcut } from '../../interaction/keymapModel.js';
import { IconChevronRight } from '../Icons.js';
import { MenuIcon } from './MenuIcon.js';

function isInteractiveItem(
  item: ContextMenuItem | undefined,
): item is Exclude<ContextMenuItem, { readonly kind: 'separator' }> {
  if (!item || item.kind === 'separator') return false;
  if (item.kind === 'item' && item.disabled) return false;
  if (item.kind === 'submenu' && item.children.length === 0) return false;
  return true;
}

function findNextIndex(items: readonly ContextMenuItem[], current: number, delta: 1 | -1): number {
  if (items.length === 0) return -1;
  let idx = current;
  for (let i = 0; i < items.length; i++) {
    idx = (idx + delta + items.length) % items.length;
    if (isInteractiveItem(items[idx])) return idx;
  }
  return -1;
}

export function ContextMenuOverlay() {
  const { contextMenu, closeContextMenu, prefs, isMac } = useInteraction();
  const mouse = useRef(true);
  const [query, setQuery] = useState('');
  const timer = useRef<number | undefined>(undefined);
  const origin = useRef({ x: 0, y: 0 });
  const filter = useRef<HTMLInputElement>(null);
  const cancel = () => window.clearTimeout(timer.current);
  useEffect(() => {
    if (!contextMenu) return;
    setQuery('');
    return () => window.clearTimeout(timer.current);
  }, [contextMenu]);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const submenuRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const [pos, setPos] = useState<{ readonly left: number; readonly top: number }>({ left: 0, top: 0 });
  const [activeIdx, setActiveIdx] = useState<number>(-1);
  const [openSubmenuId, setOpenSubmenuId] = useState<string | null>(null);
  const [subActiveIdx, setSubActiveIdx] = useState<number>(-1);
  const [bridge, setBridge] = useState<React.CSSProperties>({});
  const [subPos, setSubPos] = useState<{ readonly left: number; readonly top: number }>({
    left: 0,
    top: 0,
  });
  const [resolved, setResolved] = useState<{
    source: readonly ContextMenuItem[];
    items: readonly ContextMenuItem[];
  }>();
  useEffect(() => {
    setResolved(undefined);
    const source = contextMenu?.items;
    if (!source?.some((item) => item.kind === 'item' && item.resolveItem)) return;
    let live = true;
    void Promise.all(
      source.map((item) =>
        item.kind === 'item' && item.resolveItem
          ? item.resolveItem().catch(() => ({
              ...item,
              disabled: true,
              disabledReason: '检查失败，请重新打开菜单',
            }))
          : item,
      ),
    ).then((items) => {
      if (live) setResolved({ source, items });
    });
    return () => {
      live = false;
    };
  }, [contextMenu]);
  const items =
    resolved && resolved.source === contextMenu?.items ? resolved.items : (contextMenu?.items ?? []);

  const highlighted = items[activeIdx];
  useEffect(() => {
    return highlighted?.kind === 'item' ? highlighted.onPreview?.() : undefined;
  }, [highlighted]);
  const activeSubmenu = useMemo(() => {
    if (!openSubmenuId) return null;
    const hit = items.find((it) => it.kind === 'submenu' && it.id === openSubmenuId);
    return hit && hit.kind === 'submenu' ? hit : null;
  }, [items, openSubmenuId]);

  useEffect(() => {
    if (!contextMenu) {
      setActiveIdx(-1);
      setOpenSubmenuId(null);
      setSubActiveIdx(-1);
      return;
    }
    const first = findNextIndex(contextMenu.items, -1, 1);
    setActiveIdx(contextMenu.items[0]?.canvas ? -1 : first);
    setOpenSubmenuId(null);
    setSubActiveIdx(-1);
  }, [contextMenu]);

  useLayoutEffect(() => {
    if (!contextMenu || !items.length || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    setPos(
      computeMenuPosition(
        { x: contextMenu.x, y: contextMenu.y },
        { width: rect.width || 220, height: rect.height || 240 },
        { width: window.innerWidth, height: window.innerHeight },
      ),
    );
    if (!submenuRef.current) menuRef.current.focus({ preventScroll: true });
  }, [contextMenu, items]);

  useLayoutEffect(() => {
    if (!activeSubmenu || !submenuRef.current) return;
    const parentIdx = items.findIndex((it) => it.kind === 'submenu' && it.id === activeSubmenu.id);
    const parentBtn = parentIdx >= 0 ? itemRefs.current[parentIdx] : null;
    if (!parentBtn) return;
    const parentRect = parentBtn.getBoundingClientRect();
    const frame = menuRef.current!.getBoundingClientRect();
    const panel = submenuRef.current;
    if (query) panel.scrollTop = 0;
    panel.style.maxWidth = '';
    const room = Math.max(frame.left, window.innerWidth - frame.right) - 12;
    if (room >= 200) panel.style.maxWidth = room + 'px';
    const subRect = panel.getBoundingClientRect();
    const position: { left: number; top: number } = computeSubmenuPosition(
      { left: frame.left, right: frame.right, top: parentRect.top },
      { width: subRect.width || 180, height: subRect.height || 180 },
      { width: window.innerWidth, height: window.innerHeight },
    );
    const right = position.left >= frame.right;
    const overlaps = !right && position.left + subRect.width > frame.left;
    if (overlaps) {
      if (parentRect.bottom + 4 + subRect.height <= window.innerHeight - 8)
        position.top = parentRect.bottom + 4;
      else if (parentRect.top >= subRect.height + 12) position.top = parentRect.top - 4 - subRect.height;
    }
    setBridge({
      position: 'fixed',
      pointerEvents: 'auto',
      left: right ? frame.right : frame.left - 4,
      width: overlaps ? 0 : 4,
      top: position.top,
      height: subRect.height,
    });
    setSubPos(position);
  }, [activeSubmenu, items, query]);

  useEffect(() => {
    if (!contextMenu) return;

    const onMouseDown = (ev: MouseEvent) => {
      const target = ev.target as Node | null;
      if (menuRef.current?.contains(target) || submenuRef.current?.contains(target)) {
        return;
      }
      closeContextMenu(false);
    };

    const onWheel = (ev: Event) => {
      const target = ev.target as Node | null;
      if (menuRef.current?.contains(target) || submenuRef.current?.contains(target)) {
        return;
      }
      closeContextMenu(false);
    };

    const onWindowBlurOrResize = () => closeContextMenu(false);

    document.addEventListener('mousedown', onMouseDown, { capture: true });
    document.addEventListener('wheel', onWheel, { capture: true, passive: true });
    window.addEventListener('resize', onWindowBlurOrResize);
    window.addEventListener('blur', onWindowBlurOrResize);

    return () => {
      document.removeEventListener('mousedown', onMouseDown, { capture: true });
      document.removeEventListener('wheel', onWheel, { capture: true });
      window.removeEventListener('resize', onWindowBlurOrResize);
      window.removeEventListener('blur', onWindowBlurOrResize);
    };
  }, [contextMenu, closeContextMenu]);

  const children = useMemo(
    () =>
      activeSubmenu?.children.filter(
        (x) =>
          !query.trim() ||
          (x.kind !== 'separator' &&
            [x.label, x.subtitle, x.badge, x.section, x.id]
              .join(' ')
              .toLowerCase()
              .includes(query.trim().toLowerCase())),
      ) ?? [],
    [activeSubmenu, query],
  );
  const closeChild = () => {
    cancel();
    setOpenSubmenuId(null);
    setSubActiveIdx(-1);
    setQuery('');
    menuRef.current?.focus({ preventScroll: true });
  };
  const run = (item?: ContextMenuItem) => {
    if (item?.kind !== 'item' || item.disabled) return;
    cancel();
    closeContextMenu(false);
    void item.onSelect();
  };
  const open = (idx: number, keyboard: boolean) => {
    cancel();
    const item = items[idx];
    setActiveIdx(idx);
    setQuery('');
    if (item?.kind !== 'submenu') menuRef.current?.focus({ preventScroll: true });
    setOpenSubmenuId(item?.kind === 'submenu' ? item.id : null);
    setSubActiveIdx(keyboard && item?.kind === 'submenu' ? findNextIndex(item.children, -1, 1) : -1);
  };
  const move = (idx: number, x: number, y: number) => {
    if (activeIdx === idx && (items[idx]?.kind !== 'submenu' || activeSubmenu)) {
      cancel();
      origin.current = { x, y };
      return;
    }
    const rect = submenuRef.current?.getBoundingClientRect();
    cancel();
    const apply = () => {
      origin.current = { x, y };
      open(idx, false);
    };
    if (!rect) {
      apply();
      return;
    }
    timer.current = window.setTimeout(apply, towardMenu(origin.current, { x, y }, rect) ? 420 : 65);
  };
  useLayoutEffect(() => {
    if (!contextMenu) return;
    const key = (ev: KeyboardEvent) => {
      if (ev.isComposing) return;
      mouse.current = false;
      cancel();
      ev.stopImmediatePropagation();
      const input = ev.target === filter.current;
      const k = ev.key;
      if (input && k === 'ArrowLeft' && !query) {
        ev.preventDefault();
        closeChild();
        return;
      }
      if (input && !['Escape', 'ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Home', 'End'].includes(k)) return;
      ev.preventDefault();
      const list = activeSubmenu ? children : items;
      const idx = activeSubmenu ? subActiveIdx : activeIdx;
      if (k === 'Escape' || k === 'ArrowLeft') {
        if (activeSubmenu) closeChild();
        else if (k === 'Escape') closeContextMenu(true);
        return;
      }
      if (['ArrowDown', 'ArrowUp', 'Tab', 'Home', 'End'].includes(k)) {
        const prev = k === 'ArrowUp' || k === 'End' || (k === 'Tab' && ev.shiftKey);
        const next = findNextIndex(
          list,
          k === 'Home' ? -1 : k === 'End' || (idx < 0 && prev) ? 0 : idx,
          prev ? -1 : 1,
        );
        if (activeSubmenu) setSubActiveIdx(next);
        else setActiveIdx(next);
        const panel = activeSubmenu ? submenuRef.current : menuRef.current;
        panel
          ?.querySelector<HTMLElement>('[data-index="' + next + '"]')
          ?.scrollIntoView({ block: 'nearest' });
        return;
      }
      if (k === 'Enter' || k === ' ' || k === 'ArrowRight') {
        const current = list[idx];
        if (input && idx < 0 && k === 'Enter' && query.trim()) {
          run(list[findNextIndex(list, -1, 1)]);
          return;
        }
        if (activeSubmenu && idx < 0) {
          setSubActiveIdx(findNextIndex(list, -1, 1));
          return;
        }
        if (current?.kind === 'submenu') open(idx, true);
        else if (k !== 'ArrowRight') run(current);
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });
  useLayoutEffect(() => {
    if (!activeSubmenu) return;
    if (activeSubmenu.searchable) filter.current?.focus({ preventScroll: true });
    else submenuRef.current?.focus({ preventScroll: true });
  }, [activeSubmenu]);
  if (!contextMenu) return null;
  const canvas = items.some((x) => x.canvas);
  const panel = (sub: boolean) => {
    const list = sub ? children : items;
    const index = sub ? subActiveIdx : activeIdx;
    const id = sub ? 'cm-sub' : 'cm-main';
    const search = sub && activeSubmenu?.searchable;
    const rich = sub && (activeSubmenu?.id === 'insert-template' || list.some((x) => x.subtitle));
    const activeId = index >= 0 ? id + '-' + index : undefined;
    return (
      <div
        key={sub ? activeSubmenu?.id : 'main'}
        ref={sub ? submenuRef : menuRef}
        className={[
          'cm-menu',
          canvas ? 'cm-canvas' : '',
          sub ? 'cm-submenu' : '',
          rich ? 'cm-rich' : '',
        ].join(' ')}
        id={id}
        role="menu"
        aria-label={sub ? activeSubmenu?.label : '上下文菜单'}
        aria-activedescendant={activeId}
        tabIndex={-1}
        data-testid={sub ? 'studio-context-submenu' : 'studio-context-menu'}
        style={sub ? subPos : pos}
        onMouseEnter={sub ? cancel : undefined}
        onScroll={() => {
          if (!sub && activeSubmenu) closeChild();
        }}
      >
        {search && (
          <div className="cm-filter">
            <input
              ref={filter}
              aria-label="筛选模板"
              aria-activedescendant={activeId}
              aria-controls="cm-sub"
              placeholder="筛选模板…"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setSubActiveIdx(-1);
                if (submenuRef.current) submenuRef.current.scrollTop = 0;
              }}
            />
          </div>
        )}
        {search && !list.length && (
          <div role="status" className="cm-section">
            没有匹配的模板
          </div>
        )}
        {list.map((item, idx) => {
          if (item.kind === 'separator') return <hr key={item.id} className="cm-sep" />;
          const branch = item.kind === 'submenu';
          const expanded = !sub && branch && activeSubmenu?.id === item.id;
          const disabled = !branch && item.disabled;
          const danger = !branch && item.danger;
          const hint = branch
            ? null
            : item.binding
              ? formatBindingForDisplay(item.binding, isMac)
              : item.actionId
                ? (getPrimaryDisplayShortcut(item.actionId, prefs, isMac) ?? item.shortcutHint)
                : item.shortcutHint;
          const desc =
            (disabled &&
              (canvas || item.danger) &&
              item.disabledReason &&
              !item.label.includes(item.disabledReason) &&
              item.disabledReason) ||
            item.subtitle;

          return (
            <div key={item.id} role="none">
              {canvas && danger && idx > 0 && !item.section && list[idx - 1]?.kind !== 'separator' && (
                <hr className="cm-sep" />
              )}
              {item.section && list[idx - 1]?.section !== item.section && (
                <div className="cm-section">
                  {item.section}
                  {item.sectionNote && <small>{item.sectionNote}</small>}
                </div>
              )}
              <button
                type="button"
                role={item.swatch ? 'menuitemradio' : 'menuitem'}
                {...(item.swatch ? { 'aria-checked': item.checked } : {})}
                aria-label={item.label}
                aria-describedby={desc ? id + '-desc-' + idx : undefined}
                id={id + '-' + idx}
                data-index={idx}
                tabIndex={-1}
                ref={(el) => {
                  if (!sub) itemRefs.current[idx] = el;
                }}
                data-testid={'cm-item-' + item.id}
                disabled={disabled}
                title={(disabled && item.disabledReason) || desc || (canvas ? item.label : undefined)}
                aria-haspopup={branch ? 'menu' : undefined}
                aria-expanded={branch ? expanded : undefined}
                aria-controls={expanded ? 'cm-sub' : undefined}
                className={[
                  'cm-item',
                  expanded && subActiveIdx >= 0 ? 'cm-parent' : index === idx ? 'active' : '',
                  danger ? 'danger' : '',
                  disabled ? 'disabled' : '',
                ].join(' ')}
                onMouseDown={(ev) => ev.preventDefault()}
                onMouseMove={(ev) => {
                  mouse.current = true;
                  if (sub) {
                    cancel();
                    setSubActiveIdx(idx);
                  } else move(idx, ev.clientX, ev.clientY);
                }}
                onMouseEnter={(ev) => {
                  if (!mouse.current) return;
                  if (sub) {
                    cancel();
                    setSubActiveIdx(idx);
                  } else move(idx, ev.clientX, ev.clientY);
                }}
                onClick={() => (branch ? open(idx, false) : run(item))}
              >
                {canvas &&
                  (item.swatch ? (
                    <span className="cm-dot" style={{ background: item.swatch }} />
                  ) : (
                    <MenuIcon id={item.id} label={item.label} />
                  ))}
                <span className="cm-item-label">
                  {item.label}
                  {desc && (
                    <small id={id + '-desc-' + idx} className={disabled ? 'cm-disabled-reason' : 'cm-desc'}>
                      {desc}
                    </small>
                  )}
                </span>
                {item.badge && (
                  <span className={item.badge === '需确认' ? 'cm-badge warning' : 'cm-badge'}>
                    {item.badge}
                  </span>
                )}
                {item.checked && <span aria-hidden="true">✓</span>}
                {hint && <span className="cm-kbd mono">{hint}</span>}
                {branch && (
                  <span className="cm-item-right">
                    <IconChevronRight />
                  </span>
                )}
              </button>
            </div>
          );
        })}
      </div>
    );
  };
  return (
    <div className="cm-layer">
      {panel(false)}
      {activeSubmenu && <div aria-hidden="true" style={bridge} onMouseEnter={cancel} />}
      {activeSubmenu && panel(true)}
    </div>
  );
}
