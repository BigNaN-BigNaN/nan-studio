import type { FlowNode, WorkState } from '@nan-studio/protocol';
import { type ReactNode, useEffect, useRef, useState } from 'react';

export const statusLabels: Readonly<Record<string, string>> = {
  loading: '加载中',
  draft: '草稿',
  pending: '待执行',
  waiting: '等待中',
  queued: '排队中',
  running: '执行中',
  coworking: '待回复',
  stopped: '已暂停',
  stopping: '停止中',
  awaiting: '待审批',
  awaiting_approval: '待审批',
  awaiting_permission: '待授权',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  closed: '已关闭',
  aborted: '已中止',
  interrupted: '已中断',
  idle: '空闲',
  superseded: '已替代',
  archived: '已归档',
};
export function stepStatus(work: WorkState, id: FlowNode['id']) {
  const state = work.nodes[id];
  return state?.status === 'running' && state.awaitingPermission
    ? 'awaiting_permission'
    : (state?.status ?? 'pending');
}

export function ConversationHeader({
  title,
  work,
  step,
  status,
  delivery,
  onStep,
  actions,
  disabled,
}: {
  title: string;
  work: WorkState | null;
  step: FlowNode | null;
  status: string;
  delivery: boolean | null;
  onStep: (id: string | null) => void;
  actions: ReactNode;
  disabled: boolean;
}) {
  const [menu, setMenu] = useState<'steps' | 'more' | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const steps = work?.plan.nodes.filter((n) => n.kind === 'task' || n.kind === 'gate') ?? [];
  useEffect(() => {
    if (!menu) return;
    function outside(event: PointerEvent) {
      if (!ref.current?.contains(event.target as Node)) setMenu(null);
    }
    function dismissMenu(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setMenu(null);
      }
    }
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', dismissMenu, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', dismissMenu, true);
    };
  }, [menu]);
  return (
    <div className="node-conv-heading" ref={ref}>
      <strong title={title}>{title}</strong>
      {step &&
        (steps.length > 1 ? (
          <button
            type="button"
            className="node-step-toggle"
            title={step.name}
            aria-label={`切换步骤 · ${step.name}`}
            aria-expanded={menu === 'steps'}
            disabled={disabled}
            onClick={() => setMenu(menu === 'steps' ? null : 'steps')}
          >
            <span>{step.name}</span>⌄
          </button>
        ) : (
          <span className="node-single-step" title={step.name}>
            {step.name}
          </span>
        ))}
      <span className="node-conv-status" data-status={status}>
        {statusLabels[status] ?? '等待中'}
      </span>
      <button
        type="button"
        className="node-more-toggle"
        title="更多"
        aria-label="更多"
        aria-expanded={menu === 'more'}
        disabled={disabled}
        onClick={() => setMenu(menu === 'more' ? null : 'more')}
      >
        •••
      </button>
      {menu === 'steps' && work && (
        <section className="node-conv-menu" aria-label="选择步骤">
          {delivery !== null && (
            <button
              type="button"
              aria-current={delivery ? 'step' : undefined}
              onClick={() => {
                setMenu(null);
                onStep(null);
              }}
            >
              最终交付
            </button>
          )}
          {steps.map((n, i) => {
            const state = stepStatus(work, n.id);
            return (
              <button
                type="button"
                key={n.id}
                data-testid={`node-conv-step-${n.id}`}
                aria-current={!delivery && step?.id === n.id ? 'step' : undefined}
                onClick={() => {
                  setMenu(null);
                  onStep(n.id);
                }}
              >
                <span className="node-step-name" title={n.name}>
                  {i + 1} · {n.name}
                </span>
                <span className="node-conv-status" data-status={state}>
                  {statusLabels[state]}
                </span>
              </button>
            );
          })}
        </section>
      )}
      {menu === 'more' && (
        <section
          className="node-conv-menu node-actions-menu"
          aria-label="更多操作"
          onKeyDown={(e) => {
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
            e.preventDefault();
            const buttons = Array.from(
              e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
            );
            const i = buttons.indexOf(e.target as HTMLButtonElement);
            buttons[(i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
          }}
          onClick={(e) => {
            if ((e.target as HTMLElement).closest('button')) setMenu(null);
          }}
        >
          {actions}
        </section>
      )}
    </div>
  );
}
