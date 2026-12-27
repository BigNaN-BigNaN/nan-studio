import type { PromptContributionNode } from '@nan-studio/protocol';
import { moveContributionNode, moveContributionNodeSibling } from '@nan-studio/protocol';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  collectMovableGroupTargets,
  computeDropTargetMove,
  countTotalNodes,
  type DropPosition,
  formatWhenSummary,
  getSiblingPosition,
  NODE_KIND_LABELS,
  nextMenuFocusIndex,
} from './assistantPromptOutlineModel.js';

export interface AssistantPromptOutlineProps {
  readonly nodes: readonly PromptContributionNode[];
  readonly selectedNodeId: string | null;
  readonly disabled?: boolean;
  readonly onSelectNode: (nodeId: string) => void;
  readonly onMutateNodes: (next: readonly PromptContributionNode[]) => void;
  readonly onAddNode: (parentId: string | null, kind: PromptContributionNode['kind']) => void;
  readonly onDeleteNode: (nodeId: string) => void;
  readonly onToggleEnabled: (nodeId: string, enabled: boolean) => void;
}

const ADD_KINDS: readonly {
  readonly kind: PromptContributionNode['kind'];
  readonly label: string;
}[] = [
  { kind: 'inline', label: '提示词' },
  { kind: 'group', label: '分组' },
  { kind: 'persona', label: '助理人设' },
];

type OpenMenuState =
  | { readonly kind: 'add-root'; readonly x: number; readonly y: number }
  | { readonly kind: 'node'; readonly nodeId: string; readonly x: number; readonly y: number };

interface DragHoverState {
  readonly targetId: string;
  readonly position: DropPosition;
}

function computeMenuCoords(rect: DOMRect, menuWidth: number, estimatedHeight: number) {
  const pad = 8;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1080;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  let x = rect.right - menuWidth;
  if (x < pad) x = pad;
  if (x + menuWidth > vw - pad) x = Math.max(pad, vw - menuWidth - pad);
  let y = rect.bottom + 4;
  if (y + estimatedHeight > vh - pad && rect.top - estimatedHeight - 4 >= pad) {
    y = rect.top - estimatedHeight - 4;
  } else if (y + estimatedHeight > vh - pad) {
    y = Math.max(pad, vh - estimatedHeight - pad);
  }
  return { x, y };
}

function getFocusableMenuItems(container: HTMLElement | null): HTMLButtonElement[] {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not([disabled])'));
}

export function AssistantPromptOutline({
  nodes,
  selectedNodeId,
  disabled = false,
  onSelectNode,
  onMutateNodes,
  onAddNode,
  onDeleteNode,
  onToggleEnabled,
}: AssistantPromptOutlineProps) {
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const matches = (n: PromptContributionNode): boolean =>
    n.title.toLowerCase().includes(query) || (n.kind === 'group' && n.children.some(matches));
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [openMenu, setOpenMenu] = useState<OpenMenuState | null>(null);
  const [showMoveTargets, setShowMoveTargets] = useState(false);
  const [dragNodeId, setDragNodeId] = useState<string | null>(null);
  const [dragHover, setDragHover] = useState<DragHoverState | null>(null);
  const [rootDropActive, setRootDropActive] = useState(false);

  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const totalCount = countTotalNodes(nodes);

  const closeMenu = useCallback((opts?: { readonly restoreFocus?: boolean }) => {
    setOpenMenu(null);
    setShowMoveTargets(false);
    if (opts?.restoreFocus && menuTriggerRef.current?.isConnected) {
      const trigger = menuTriggerRef.current;
      queueMicrotask(() => {
        if (trigger.isConnected) trigger.focus();
      });
    }
  }, []);

  useEffect(() => {
    if (!openMenu) return;
    const raf = requestAnimationFrame(() => {
      const items = getFocusableMenuItems(menuRef.current);
      items[0]?.focus();
    });
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      closeMenu({ restoreFocus: false });
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeMenu({ restoreFocus: true });
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenu, closeMenu]);

  const handleMenuKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        closeMenu({ restoreFocus: true });
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
        const items = getFocusableMenuItems(e.currentTarget);
        const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
        const nextIndex = nextMenuFocusIndex(currentIndex, items.length, e.key);
        if (nextIndex >= 0) {
          e.preventDefault();
          items[nextIndex]?.focus();
        }
      }
    },
    [closeMenu],
  );

  const handleMenuBlur = useCallback(
    (e: React.FocusEvent<HTMLDivElement>) => {
      const nextTarget = e.relatedTarget as Node | null;
      if (nextTarget && e.currentTarget.contains(nextTarget)) return;
      closeMenu({ restoreFocus: false });
    },
    [closeMenu],
  );

  const clearDrag = () => {
    setDragNodeId(null);
    setDragHover(null);
    setRootDropActive(false);
  };

  const handleDragOverRow = (e: React.DragEvent<HTMLDivElement>, node: PromptContributionNode) => {
    if (disabled || !dragNodeId || dragNodeId === node.id) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5;
    let position: DropPosition;
    if (node.kind === 'group') {
      if (ratio < 0.28) position = 'before';
      else if (ratio > 0.72) position = 'after';
      else position = 'inside';
    } else {
      position = ratio < 0.5 ? 'before' : 'after';
    }
    const move = computeDropTargetMove(nodes, dragNodeId, node.id, position);
    if (!move) {
      setDragHover(null);
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setRootDropActive(false);
    setDragHover((prev) =>
      prev && prev.targetId === node.id && prev.position === position
        ? prev
        : { targetId: node.id, position },
    );
  };

  const handleDropOnRow = (e: React.DragEvent<HTMLDivElement>, node: PromptContributionNode) => {
    e.preventDefault();
    const sourceId = dragNodeId || e.dataTransfer.getData('text/plain');
    const pos = dragHover?.targetId === node.id ? dragHover.position : 'after';
    clearDrag();
    if (disabled || !sourceId || sourceId === node.id) return;
    const move = computeDropTargetMove(nodes, sourceId, node.id, pos);
    if (!move) return;
    const next = moveContributionNode(nodes, {
      nodeId: sourceId,
      targetParentId: move.targetParentId,
      targetIndex: move.targetIndex,
    });
    if (next !== nodes) {
      if (pos === 'inside') {
        setCollapsedGroups((p) => ({ ...p, [node.id]: false }));
      }
      onMutateNodes(next);
    }
  };

  const handleDropOnRootEnd = (e: React.DragEvent<HTMLFieldSetElement>) => {
    e.preventDefault();
    const sourceId = dragNodeId || e.dataTransfer.getData('text/plain');
    clearDrag();
    if (disabled || !sourceId) return;
    const sourcePos = getSiblingPosition(nodes, sourceId);
    if (!sourcePos) return;
    const targetIndex = sourcePos.parentId === null ? Math.max(0, nodes.length - 1) : nodes.length;
    const next = moveContributionNode(nodes, {
      nodeId: sourceId,
      targetParentId: null,
      targetIndex,
    });
    if (next !== nodes) onMutateNodes(next);
  };

  const handleRowKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, node: PromptContributionNode) => {
    if (disabled) return;
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const dir = e.key === 'ArrowUp' ? 'up' : 'down';
      const next = moveContributionNodeSibling(nodes, node.id, dir);
      if (next !== nodes) onMutateNodes(next);
      return;
    }
    if (node.kind === 'group' && e.key === 'ArrowRight' && collapsedGroups[node.id]) {
      e.preventDefault();
      setCollapsedGroups((p) => ({ ...p, [node.id]: false }));
      return;
    }
    if (node.kind === 'group' && e.key === 'ArrowLeft' && !collapsedGroups[node.id]) {
      e.preventDefault();
      setCollapsedGroups((p) => ({ ...p, [node.id]: true }));
    }
  };

  const renderRows = (list: readonly PromptContributionNode[], depth: number) =>
    list.map((node) => {
      if (query && !matches(node)) return null;
      const isGroup = node.kind === 'group';
      const isCollapsed = !query && isGroup && Boolean(collapsedGroups[node.id]);
      const isSelected = selectedNodeId === node.id;
      const isEnabled = node.enabled !== false;
      const hasWhen = Boolean(node.when?.facets || node.when?.hasSlots);
      const isDragging = dragNodeId === node.id;
      const hoverPos = dragHover?.targetId === node.id ? dragHover.position : null;
      const rowClasses = [
        'assistant-outline-row',
        isSelected ? 'active' : '',
        !isEnabled ? 'disabled' : '',
        isDragging ? 'is-dragging' : '',
        hoverPos === 'before' ? 'drop-before' : '',
        hoverPos === 'after' ? 'drop-after' : '',
        hoverPos === 'inside' ? 'drop-inside' : '',
      ]
        .filter(Boolean)
        .join(' ');

      return (
        <div key={node.id} className="assistant-outline-branch">
          <div
            className={rowClasses}
            role="treeitem"
            aria-selected={isSelected}
            aria-expanded={isGroup ? !isCollapsed : undefined}
            tabIndex={-1}
            style={{ paddingLeft: 6 + depth * 14 }}
            data-testid={`assistant-tree-node-${node.id}`}
            draggable={!disabled}
            onDragStart={(e) => {
              if (disabled) return;
              setDragNodeId(node.id);
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', node.id);
            }}
            onDragOver={(e) => handleDragOverRow(e, node)}
            onDragLeave={() => {
              setDragHover((prev) => (prev?.targetId === node.id ? null : prev));
            }}
            onDrop={(e) => handleDropOnRow(e, node)}
            onDragEnd={clearDrag}
          >
            {isGroup ? (
              <button
                type="button"
                className="assistant-outline-caret"
                aria-label={isCollapsed ? `展开分组 ${node.title}` : `收起分组 ${node.title}`}
                aria-expanded={!isCollapsed}
                disabled={disabled}
                onClick={() => setCollapsedGroups((p) => ({ ...p, [node.id]: !p[node.id] }))}
              >
                {isCollapsed ? '▸' : '▾'}
              </button>
            ) : (
              <span className="assistant-outline-caret-spacer" aria-hidden="true" />
            )}

            <input
              type="checkbox"
              className="assistant-outline-check"
              aria-label={`启用 ${node.title}`}
              data-testid={`assistant-tree-toggle-${node.id}`}
              checked={isEnabled}
              disabled={disabled}
              onChange={(e) => onToggleEnabled(node.id, e.target.checked)}
            />

            <button
              type="button"
              className="assistant-outline-select"
              disabled={disabled}
              title={node.title}
              aria-current={isSelected ? 'true' : undefined}
              onClick={() => onSelectNode(node.id)}
              onKeyDown={(e) => handleRowKeyDown(e, node)}
            >
              <span className="assistant-outline-title">{node.title}</span>
              {hasWhen && (
                <span title={formatWhenSummary(node.when)} className="assistant-outline-cond">
                  条件
                </span>
              )}
            </button>

            <button
              type="button"
              className="assistant-outline-more"
              aria-label={`${node.title} 更多操作`}
              aria-haspopup="menu"
              aria-expanded={openMenu?.kind === 'node' && openMenu.nodeId === node.id}
              data-testid={`assistant-tree-more-${node.id}`}
              disabled={disabled}
              onClick={(e) => {
                e.stopPropagation();
                if (openMenu?.kind === 'node' && openMenu.nodeId === node.id) {
                  closeMenu({ restoreFocus: true });
                  return;
                }
                menuTriggerRef.current = e.currentTarget;
                const rect = e.currentTarget.getBoundingClientRect();
                const coords = computeMenuCoords(rect, 210, isGroup ? 290 : 200);
                setShowMoveTargets(false);
                setOpenMenu({ kind: 'node', nodeId: node.id, ...coords });
              }}
            >
              ⋯
            </button>
          </div>

          {isGroup && !isCollapsed && node.children.length > 0 && renderRows(node.children, depth + 1)}
        </div>
      );
    });

  const activeMenuNode = openMenu?.kind === 'node' ? findNodeById(nodes, openMenu.nodeId) : undefined;
  const activeMenuPos = activeMenuNode ? getSiblingPosition(nodes, activeMenuNode.id) : null;
  const activeMoveTargets = activeMenuNode ? collectMovableGroupTargets(nodes, activeMenuNode.id) : [];

  return (
    <nav className="assistant-outline-panel" aria-label="功能大纲" data-testid="assistant-tree-panel">
      <div className="assistant-outline-head">
        <div className="row assistant-outline-head-meta" style={{ gap: 6, minWidth: 0 }}>
          <strong style={{ fontSize: 13 }}>功能大纲</strong>
          <span className="muted" style={{ fontSize: 11.5 }}>
            {totalCount}
          </span>
        </div>
        <button
          type="button"
          className="assistant-outline-add-btn"
          aria-haspopup="menu"
          aria-expanded={openMenu?.kind === 'add-root'}
          data-testid="assistant-tree-add-btn"
          disabled={disabled}
          onClick={(e) => {
            if (openMenu?.kind === 'add-root') {
              closeMenu({ restoreFocus: true });
              return;
            }
            menuTriggerRef.current = e.currentTarget;
            const rect = e.currentTarget.getBoundingClientRect();
            const coords = computeMenuCoords(rect, 168, 220);
            setOpenMenu({ kind: 'add-root', ...coords });
          }}
        >
          + 新增
        </button>
      </div>

      <input
        style={{ margin: '8px 12px 0', width: 'auto' }}
        type="search"
        aria-label="搜索提示词"
        placeholder="搜索提示词"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {query && !nodes.some(matches) && (
        <span className="muted" style={{ padding: 12 }}>
          未找到匹配的提示词
        </span>
      )}
      {nodes.length === 0 ? (
        <div className="assistant-outline-empty" data-testid="assistant-tree-empty">
          <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
            暂无功能规则
          </p>
          <button type="button" disabled={disabled} onClick={() => onAddNode(null, 'inline')}>
            新增第一条规则
          </button>
        </div>
      ) : (
        <div className="assistant-outline-list" role="tree" aria-label="功能规则树">
          {renderRows(nodes, 0)}
          <fieldset
            className={`assistant-outline-root-drop ${rootDropActive ? 'active' : ''}`}
            aria-label="根层级末尾放置区"
            onDragOver={(e) => {
              if (disabled || !dragNodeId) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              setDragHover(null);
              setRootDropActive(true);
            }}
            onDragLeave={() => setRootDropActive(false)}
            onDrop={handleDropOnRootEnd}
          />
        </div>
      )}

      {openMenu?.kind === 'add-root' && (
        <div
          ref={menuRef}
          role="menu"
          className="assistant-outline-menu"
          style={{ left: openMenu.x, top: openMenu.y, width: 168 }}
          data-testid="assistant-tree-add-menu"
          onKeyDown={handleMenuKeyDown}
          onBlur={handleMenuBlur}
        >
          {ADD_KINDS.map((item) => (
            <button
              key={item.kind}
              type="button"
              role="menuitem"
              className="assistant-outline-menu-item"
              onClick={() => {
                onAddNode(null, item.kind);
                closeMenu({ restoreFocus: false });
              }}
            >
              新增{item.label}
            </button>
          ))}
        </div>
      )}

      {openMenu?.kind === 'node' && activeMenuNode && activeMenuPos && (
        <div
          ref={menuRef}
          role="menu"
          className="assistant-outline-menu"
          style={{ left: openMenu.x, top: openMenu.y, width: 210 }}
          data-testid={`assistant-tree-menu-${activeMenuNode.id}`}
          onKeyDown={handleMenuKeyDown}
          onBlur={handleMenuBlur}
        >
          <div className="assistant-outline-menu-meta">
            <span>{NODE_KIND_LABELS[activeMenuNode.kind]}</span>
            <span className="assistant-outline-menu-name" title={activeMenuNode.title}>
              {activeMenuNode.title}
            </span>
          </div>

          {activeMenuNode.kind === 'group' && (
            <>
              <div className="assistant-outline-menu-sep" />
              {ADD_KINDS.filter((k) => k.kind !== 'persona').map((item) => (
                <button
                  key={item.kind}
                  type="button"
                  role="menuitem"
                  className="assistant-outline-menu-item"
                  onClick={() => {
                    setCollapsedGroups((p) => ({ ...p, [activeMenuNode.id]: false }));
                    onAddNode(activeMenuNode.id, item.kind);
                    closeMenu();
                  }}
                >
                  在此分组新增{item.label}
                </button>
              ))}
            </>
          )}

          <div className="assistant-outline-menu-sep" />

          <button
            type="button"
            role="menuitem"
            className="assistant-outline-menu-item"
            disabled={activeMenuPos.index === 0}
            onClick={() => {
              onMutateNodes(moveContributionNodeSibling(nodes, activeMenuNode.id, 'up'));
              closeMenu({ restoreFocus: true });
            }}
          >
            上移
          </button>
          <button
            type="button"
            role="menuitem"
            className="assistant-outline-menu-item"
            disabled={activeMenuPos.index >= activeMenuPos.total - 1}
            onClick={() => {
              onMutateNodes(moveContributionNodeSibling(nodes, activeMenuNode.id, 'down'));
              closeMenu({ restoreFocus: true });
            }}
          >
            下移
          </button>

          <button
            type="button"
            role="menuitem"
            className="assistant-outline-menu-item"
            aria-expanded={showMoveTargets}
            disabled={activeMoveTargets.length <= 1 && activeMoveTargets[0]?.isCurrentParent}
            onClick={() => setShowMoveTargets((v) => !v)}
          >
            <span>移动到分组</span>
            <span className="muted">{showMoveTargets ? '▾' : '▸'}</span>
          </button>

          {showMoveTargets && (
            <div className="assistant-outline-submenu" data-testid="assistant-tree-move-targets">
              {activeMoveTargets.map((target) => (
                <button
                  key={target.parentId ?? '__root__'}
                  type="button"
                  role="menuitem"
                  className="assistant-outline-menu-item"
                  style={{ paddingLeft: 12 + target.depth * 10 }}
                  disabled={target.isCurrentParent}
                  onClick={() => {
                    const next = moveContributionNode(nodes, {
                      nodeId: activeMenuNode.id,
                      targetParentId: target.parentId,
                      targetIndex: target.childCount,
                    });
                    if (next !== nodes) {
                      if (target.parentId) {
                        setCollapsedGroups((p) => ({ ...p, [target.parentId!]: false }));
                      }
                      onMutateNodes(next);
                    }
                    closeMenu({ restoreFocus: true });
                  }}
                >
                  <span className="assistant-outline-menu-name">{target.label}</span>
                  {target.isCurrentParent && <span className="muted">当前</span>}
                </button>
              ))}
            </div>
          )}

          <div className="assistant-outline-menu-sep" />

          <button
            type="button"
            role="menuitem"
            className="assistant-outline-menu-item is-danger"
            data-testid={`assistant-tree-del-${activeMenuNode.id}`}
            onClick={() => {
              onDeleteNode(activeMenuNode.id);
              closeMenu();
            }}
          >
            删除
          </button>
        </div>
      )}
    </nav>
  );
}

function findNodeById(
  nodes: readonly PromptContributionNode[],
  id: string,
): PromptContributionNode | undefined {
  for (const n of nodes) {
    if (n.id === id) return n;
    if (n.kind === 'group') {
      const hit = findNodeById(n.children, id);
      if (hit) return hit;
    }
  }
  return undefined;
}
