import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  type ContextMenuItem,
  computeMenuPosition,
  computeSubmenuPosition,
} from '../../interaction/contextMenuModel.js';
import { useInteraction } from '../../interaction/InteractionContext.js';
import { getPrimaryDisplayShortcut } from '../../interaction/keymapModel.js';
import { IconChevronRight } from '../Icons.js';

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
  const menuRef = useRef<HTMLDivElement | null>(null);
  const submenuRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const [pos, setPos] = useState<{ readonly left: number; readonly top: number }>({ left: 0, top: 0 });
  const [activeIdx, setActiveIdx] = useState<number>(-1);
  const [openSubmenuId, setOpenSubmenuId] = useState<string | null>(null);
  const [subActiveIdx, setSubActiveIdx] = useState<number>(-1);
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
    setActiveIdx(first);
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
    menuRef.current.focus({ preventScroll: true });
  }, [contextMenu, items]);

  useLayoutEffect(() => {
    if (!activeSubmenu || !submenuRef.current) return;
    const parentIdx = items.findIndex((it) => it.kind === 'submenu' && it.id === activeSubmenu.id);
    const parentBtn = parentIdx >= 0 ? itemRefs.current[parentIdx] : null;
    if (!parentBtn) return;
    const parentRect = parentBtn.getBoundingClientRect();
    const subRect = submenuRef.current.getBoundingClientRect();
    setSubPos(
      computeSubmenuPosition(
        { left: parentRect.left, right: parentRect.right, top: parentRect.top },
        { width: subRect.width || 180, height: subRect.height || 180 },
        { width: window.innerWidth, height: window.innerHeight },
      ),
    );
  }, [activeSubmenu, items]);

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

  if (!contextMenu) return null;

  const runMenuItem = (item: ContextMenuItem | undefined) => {
    if (item?.kind !== 'item' || item.disabled) return;
    closeContextMenu(true);
    void item.onSelect();
  };

  const handleKeyDown = (ev: React.KeyboardEvent<HTMLDivElement>) => {
    if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      if (activeSubmenu) {
        setOpenSubmenuId(null);
        setSubActiveIdx(-1);
      } else {
        closeContextMenu(true);
      }
      return;
    }

    if (activeSubmenu) {
      if (ev.key === 'ArrowLeft') {
        ev.preventDefault();
        ev.stopPropagation();
        setOpenSubmenuId(null);
        setSubActiveIdx(-1);
        return;
      }
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        ev.stopPropagation();
        setSubActiveIdx((prev) => findNextIndex(activeSubmenu.children, prev, 1));
        return;
      }
      if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        ev.stopPropagation();
        setSubActiveIdx((prev) => findNextIndex(activeSubmenu.children, prev, -1));
        return;
      }
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        ev.stopPropagation();
        runMenuItem(activeSubmenu.children[subActiveIdx]);
        return;
      }
      return;
    }

    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      ev.stopPropagation();
      setActiveIdx((prev) => findNextIndex(items, prev, 1));
      return;
    }
    if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      ev.stopPropagation();
      setActiveIdx((prev) => findNextIndex(items, prev, -1));
      return;
    }
    if (ev.key === 'Home') {
      ev.preventDefault();
      ev.stopPropagation();
      setActiveIdx(findNextIndex(items, -1, 1));
      return;
    }
    if (ev.key === 'End') {
      ev.preventDefault();
      ev.stopPropagation();
      setActiveIdx(findNextIndex(items, 0, -1));
      return;
    }
    if (ev.key === 'ArrowRight') {
      const cur = items[activeIdx];
      if (cur && cur.kind === 'submenu' && cur.children.length > 0) {
        ev.preventDefault();
        ev.stopPropagation();
        setOpenSubmenuId(cur.id);
        setSubActiveIdx(findNextIndex(cur.children, -1, 1));
      }
      return;
    }
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      ev.stopPropagation();
      const cur = items[activeIdx];
      if (cur && cur.kind === 'submenu' && cur.children.length > 0) {
        setOpenSubmenuId(cur.id);
        setSubActiveIdx(findNextIndex(cur.children, -1, 1));
        return;
      }
      runMenuItem(cur);
    }
  };

  const renderShortcut = (item: Extract<ContextMenuItem, { readonly kind: 'item' }>) => {
    if (item.actionId) {
      return getPrimaryDisplayShortcut(item.actionId, prefs, isMac) ?? item.shortcutHint;
    }
    return item.shortcutHint;
  };

  return (
    <div className="cm-layer">
      <div
        ref={menuRef}
        className="cm-menu"
        role="menu"
        tabIndex={-1}
        data-testid="studio-context-menu"
        style={{ left: pos.left, top: pos.top }}
        onKeyDown={handleKeyDown}
      >
        {items.map((item, idx) => {
          if (item.kind === 'separator') {
            return <hr key={item.id} className="cm-sep" />;
          }
          if (item.kind === 'submenu') {
            const isOpen = openSubmenuId === item.id;
            return (
              <button
                key={item.id}
                ref={(el) => {
                  itemRefs.current[idx] = el;
                }}
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={isOpen}
                className={`cm-item ${activeIdx === idx || isOpen ? 'active' : ''}`}
                onMouseEnter={() => {
                  setActiveIdx(idx);
                  setOpenSubmenuId(item.id);
                  setSubActiveIdx(findNextIndex(item.children, -1, 1));
                }}
                onClick={() => {
                  setOpenSubmenuId(item.id);
                  setSubActiveIdx(findNextIndex(item.children, -1, 1));
                }}
              >
                <span className="cm-item-label">{item.label}</span>
                <span className="cm-item-right">
                  <IconChevronRight />
                </span>
              </button>
            );
          }

          const kbd = renderShortcut(item);
          return (
            <button
              key={item.id}
              ref={(el) => {
                itemRefs.current[idx] = el;
              }}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              title={item.disabled ? item.disabledReason : undefined}
              data-testid={`cm-item-${item.id}`}
              className={`cm-item ${activeIdx === idx ? 'active' : ''} ${item.danger ? 'danger' : ''} ${
                item.disabled ? 'disabled' : ''
              }`}
              onMouseEnter={() => {
                setActiveIdx(idx);
                setOpenSubmenuId(null);
              }}
              onClick={() => runMenuItem(item)}
            >
              <span className="cm-item-label">
                {item.label}
                {item.disabled && item.disabledReason && item.danger && (
                  <small className="cm-disabled-reason">{item.disabledReason}</small>
                )}
              </span>
              {kbd && <span className="cm-kbd mono">{kbd}</span>}
            </button>
          );
        })}
      </div>

      {activeSubmenu && (
        <div
          ref={submenuRef}
          className="cm-menu cm-submenu"
          role="menu"
          data-testid="studio-context-submenu"
          style={{ left: subPos.left, top: subPos.top }}
        >
          {activeSubmenu.children.map((sub, sIdx) => {
            if (sub.kind === 'separator') {
              return <hr key={sub.id} className="cm-sep" />;
            }
            if (sub.kind === 'submenu') return null;
            const kbd = renderShortcut(sub);
            return (
              <button
                key={sub.id}
                type="button"
                role="menuitem"
                disabled={sub.disabled}
                title={sub.disabled ? sub.disabledReason : undefined}
                data-testid={`cm-item-${sub.id}`}
                className={`cm-item ${subActiveIdx === sIdx ? 'active' : ''} ${sub.danger ? 'danger' : ''} ${
                  sub.disabled ? 'disabled' : ''
                }`}
                onMouseEnter={() => setSubActiveIdx(sIdx)}
                onClick={() => runMenuItem(sub)}
              >
                <span className="cm-item-label">{sub.label}</span>
                {kbd && <span className="cm-kbd mono">{kbd}</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
