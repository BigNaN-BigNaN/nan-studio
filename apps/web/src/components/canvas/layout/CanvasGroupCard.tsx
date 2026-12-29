import type { CanvasNodeGroup, PlanNodeId } from '@nan-studio/protocol';
import {
  Handle,
  type Node,
  type NodeProps,
  Position,
  useReactFlow,
  useViewport,
  ViewportPortal,
} from '@xyflow/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CardResizeGrip, type ResizeCard } from '../nodes/CardResizeGrip.js';
import { ReferenceBadge } from '../ReferenceBadge.js';
import type { editGroups, groupSummary } from './canvasGroups.js';

export type GroupData = {
  kindTag: 'group';
  onSize: ResizeCard;
  save?: () => void;
  locate?: { label: string; approval: boolean; focus: () => void };
  open?: () => void;
  action?: string;
  pending?: { pending: boolean; retry: () => void } | null;
  group: CanvasNodeGroup;
  collapsed: boolean;
  summary: ReturnType<typeof groupSummary>;
  selectedIds: readonly PlanNodeId[];
  names: ReadonlyMap<PlanNodeId, string>;
  edit: (action: Parameters<typeof editGroups>[2], focus?: PlanNodeId) => void;
};

export function CanvasGroupCard({
  data,
  positionAbsoluteX,
  positionAbsoluteY,
  width,
  height,
}: NodeProps<Node<GroupData>>) {
  const { group, collapsed, summary, edit, selectedIds, names } = data;
  const container = useRef<HTMLFieldSetElement>(null);
  const [editing, setEditing] = useState(false);
  const focusInput = useCallback((input: HTMLInputElement | null) => input?.focus(), []);
  const [menu, setMenu] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const flow = useReactFlow();
  const openMenu = () => {
    setChoosing(false);
    setMenu(!menu);
  };
  useEffect(() => {
    if (!menu) return;
    const dismiss = (e: PointerEvent) => {
      if (e.target instanceof Element && !container.current?.contains(e.target)) setMenu(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [menu]);
  const { zoom } = useViewport();
  const add = selectedIds.filter((id) => !group.members.some((m) => m.nodeId === id));
  const candidates = Array.from(names).filter(([id]) => !group.members.some((m) => m.nodeId === id));
  const toggle = () => edit({ kind: 'toggle', group });
  const complete = !summary.first && summary.total === summary.done;
  const title = collapsed ? '展开分组' : '折叠分组';
  return (
    <fieldset
      ref={container}
      aria-label={group.name}
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setMenu(false);
      }}
      className={`canvas-group ${collapsed ? 'compact' : 'expanded'}`}
      style={{ '--group-hit': `${Math.min(80, Math.max(38, 38 / zoom))}px` } as React.CSSProperties}
    >
      {!collapsed && (
        <ViewportPortal>
          <div
            aria-hidden="true"
            className="canvas-group-backdrop"
            style={{ left: positionAbsoluteX, top: positionAbsoluteY, width, height }}
          />
        </ViewportPortal>
      )}
      {collapsed && (
        <>
          <ReferenceBadge />
          <Handle
            type="target"
            position={Position.Bottom}
            id="ref-in"
            className="passive-ref"
            isConnectable={false}
          />
          <Handle
            type="source"
            position={Position.Bottom}
            id="ref-out"
            className="passive-ref"
            isConnectable={false}
          />
          <Handle type="target" position={Position.Left} id="in" className="plan-rf-handle" />
          <Handle type="source" position={Position.Right} id="out" className="plan-rf-handle" />
        </>
      )}
      <header>
        <button
          type="button"
          title={title}
          aria-label={title}
          className="nodrag nopan"
          disabled={!!data.pending}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (e.detail < 2) toggle();
          }}
        >
          {collapsed ? '▸' : '▾'}
        </button>
        {editing ? (
          <input
            className="nodrag nowheel"
            aria-label="分组名称"
            data-handles-escape=""
            ref={focusInput}
            defaultValue={group.name}
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') e.currentTarget.value = group.name;
              if (['Escape', 'Enter'].includes(e.key) && !e.nativeEvent.isComposing) e.currentTarget.blur();
            }}
            onBlur={(e) => {
              setEditing(false);
              if (e.target.value.trim() && e.target.value.trim() !== group.name)
                edit({ kind: 'rename', group, name: e.target.value });
            }}
          />
        ) : (
          <button
            type="button"
            className="group-name"
            onClick={() => {
              if (collapsed && zoom < 0.75)
                void flow.setCenter(group.anchor.x + 150, group.anchor.y + 37, { zoom: 0.94, duration: 180 });
            }}
            title={group.name}
            onDoubleClick={() => setEditing(true)}
          >
            {group.name}
          </button>
        )}
        <span className={collapsed && complete ? 'group-complete' : undefined}>
          {collapsed
            ? `${complete ? '✓ 全部完成 ' : ''}${summary.done}/${summary.total}`
            : `${summary.total} 个节点`}
        </span>
        {data.locate && !collapsed && (
          <button
            type="button"
            className="nodrag nopan group-locate"
            data-approval={data.locate.approval || undefined}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={data.locate.focus}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="7" />
              <circle cx="12" cy="12" r="2" />
              <path d="M12 2v3m0 14v3M2 12h3m14 0h3" />
            </svg>
            {data.locate.label}
          </button>
        )}
        {data.open && (
          <button type="button" className="nodrag" onClick={data.open}>
            {data.action}
          </button>
        )}
        <button
          type="button"
          className="nodrag"
          aria-label="分组更多"
          aria-expanded={menu}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            e.currentTarget.focus();
            openMenu();
          }}
        >
          •••
        </button>
      </header>
      {collapsed && !summary.first && summary.done < summary.total && (
        <progress aria-label="分组进度" value={summary.done} max={summary.total} />
      )}
      {collapsed && data.pending && (
        <div className="group-request nodrag nopan" role="status">
          {data.pending.pending ? '正在加载分组详情…' : '加载分组详情失败'}
          {!data.pending.pending && (
            <button type="button" aria-label={`重试加载${group.name}`} onClick={data.pending.retry}>
              重试
            </button>
          )}
        </div>
      )}
      {collapsed && summary.first && (
        <button
          type="button"
          className="group-alert nodrag nopan"
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (e.detail < 2) edit({ kind: 'toggle', group }, summary.first?.id);
          }}
        >
          <span>
            {summary.count} 项异常 · {summary.first.label} ›
          </span>
        </button>
      )}
      {menu && (
        <div
          role="toolbar"
          aria-label="管理分组"
          className="group-menu nodrag nowheel"
          style={{
            zoom: Math.max(1, Math.min(2.5, 1 / zoom)),
            top: 48 / Math.max(1, Math.min(2.5, 1 / zoom)),
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setMenu(false);
          }}
        >
          {choosing ? (
            <>
              <button type="button" onClick={() => setChoosing(false)}>
                ‹ 返回
              </button>
              {candidates.map(([id, title]) => (
                <button
                  key={id}
                  type="button"
                  title={title}
                  onClick={() => {
                    setMenu(false);
                    edit({ kind: 'add', group, ids: [id] });
                  }}
                >
                  {title}
                </button>
              ))}
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  setMenu(false);
                  setEditing(true);
                }}
              >
                重命名
              </button>
              <button
                type="button"
                disabled={!candidates.length}
                onClick={() => {
                  setMenu(false);
                  if (add.length) edit({ kind: 'add', group, ids: add });
                  else {
                    setMenu(true);
                    setChoosing(true);
                  }
                }}
              >
                {add.length ? '添加选中节点到分组' : '添加成员'}
              </button>
              {group.members.map((m) => (
                <button
                  key={m.nodeId}
                  type="button"
                  title={names.get(m.nodeId)}
                  onClick={() => {
                    setMenu(false);
                    edit({ kind: 'remove', group, ids: [m.nodeId] });
                  }}
                >
                  移出分组 · {names.get(m.nodeId)}
                </button>
              ))}
              {data.save && (
                <button
                  type="button"
                  onClick={() => {
                    setMenu(false);
                    data.save?.();
                  }}
                >
                  分组另存为规划模板
                </button>
              )}
              <button type="button" onClick={() => edit({ kind: 'dissolve', group })}>
                解散分组
              </button>
            </>
          )}
        </div>
      )}
      <CardResizeGrip
        onSize={data.onSize}
        minWidth={collapsed ? 260 : 200}
        minHeight={collapsed ? 74 : 100}
      />
    </fieldset>
  );
}
