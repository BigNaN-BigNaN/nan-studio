import type {
  AnyCommand,
  ArtifactTransferRef,
  ConfigSnapshotPublic,
  PlanNode,
  PlanState,
  RunId,
  WishControl,
} from '@nan-studio/protocol';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { repeatWish } from './repeatWish.js';
import { SaveWishTemplate } from './SaveWishTemplate.js';
import { WishEditor } from './WishTeam.js';
import { Workbench } from './Workbench.js';
import { budgetReady } from './wishModel.js';

function AdditionalActions({ children }: { children: ReactNode }) {
  const [open, toggle] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) toggle(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !(event.target instanceof HTMLInputElement)) {
        event.stopPropagation();
        toggle(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside, true);
    window.addEventListener('keydown', closeOnEscape, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside, true);
      window.removeEventListener('keydown', closeOnEscape, true);
    };
  }, [open]);
  return (
    <div className="wt-extra" ref={root}>
      <button
        ref={trigger}
        type="button"
        aria-label="更多操作"
        aria-expanded={open}
        onClick={() => toggle(!open)}
      >
        ⋯
      </button>
      <div className="wt-popup" data-open={open}>
        {children}
      </div>
    </div>
  );
}
function BudgetDialog({ children, close }: { children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      className="wt-sheet"
      ref={ref}
      aria-label="追加预算"
      onCancel={close}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="wt-line">
        <h3>追加预算</h3>
        <button type="button" aria-label="关闭" onClick={close}>
          ×
        </button>
      </div>
      {children}
    </dialog>
  );
}
export function WishPanel({
  node,
  plan,
  config,
  error,
  execute,
  files,
}: {
  node: PlanNode;
  plan: PlanState;
  config: ConfigSnapshotPublic | null | undefined;
  error?: string | undefined;
  execute: (cmd: AnyCommand) => Promise<boolean>;
  files: (refs: readonly ArtifactTransferRef[]) => void;
}) {
  const { client } = useStudio();
  const [d, set] = useState(node.frozenWish?.source ?? node.wish!);
  const [goal, describe] = useState(node.goal ?? node.title);
  const [budget, openBudget] = useState(false);
  const [rounds, addRounds] = useState(0);
  const [minutes, addMinutes] = useState(0);
  const [advice, say] = useState('');
  const [invalid, flag] = useState(false);
  const [busy, lock] = useState(false);
  const [note, info] = useState('');
  const w = node.well;
  const cancelBudget = () => {
    openBudget(false);
    addMinutes(0);
    addRounds(0);
  };
  const base = { planId: plan.id, planNodeId: node.id };
  if (!config) return <p>正在加载团队配置…</p>;
  const control = async (c: WishControl) => {
    lock(true);
    try {
      if (await execute({ type: 'plan.wish_control', ...base, control: c })) {
        openBudget(false);
        addRounds(0);
        addMinutes(0);
        say('');
      }
    } finally {
      lock(false);
    }
  };
  const save = async (start: boolean) => {
    lock(true);
    try {
      if (
        !(await execute({
          type: 'plan.branch_patch',
          ...base,
          wish: d,
          goal,
          title: goal.trim().slice(0, 26),
        }))
      )
        return;
      if (start) await execute({ type: 'plan.branch_confirm', planId: plan.id, planNodeIds: [node.id] });
      else info('已保存草稿');
    } finally {
      lock(false);
    }
  };
  const saveTemplate = (
    <SaveWishTemplate
      value={d}
      workspaceId={node.workspaceId ?? plan.defaultWorkspaceId}
      disabled={invalid || busy}
    />
  );
  if (node.draft)
    return (
      <div className="wish-board wish-draft">
        <div className="wish-line">
          <strong>
            <span className="wish-star">✦</span> 本次愿望
          </strong>
          {saveTemplate}
        </div>
        <label>
          <textarea
            aria-label="本次愿望"
            placeholder="你希望团队完成什么？"
            rows={3}
            value={goal}
            onChange={(e) => describe(e.target.value)}
          />
        </label>
        {node.initialImages?.map((a) => (
          <img key={a.blob.sha256} width={100} alt="愿望附件" src={client.getBlobUrl(a.blob.sha256)} />
        ))}
        {node.sourceRefs && node.sourceRefs.nodeIds.length + node.sourceRefs.materialIds.length > 0 && (
          <small>
            上游引用 · {node.sourceRefs.nodeIds.length} 个节点，{node.sourceRefs.materialIds.length} 份素材
          </small>
        )}
        <WishEditor onInvalidChange={flag} config={config} value={d} onChange={set} />
        <div className="wish-submit">
          {error ? <small role="alert">{error}</small> : note}
          <button type="button" disabled={busy || invalid || !goal.trim()} onClick={() => void save(false)}>
            保存草稿
          </button>
          <button
            type="button"
            className="primary"
            disabled={busy || invalid || !goal.trim()}
            onClick={() => void save(true)}
          >
            开始许愿
          </button>
        </div>
      </div>
    );
  if (!w) return <p>✦ 许愿已确认，等待上游或可用执行名额。</p>;
  const running = w.phase === 'thinking' || w.phase === 'waiting',
    suspended = ['exhausted', 'unachieved', 'paused'].includes(w.phase);
  function stop() {
    if (window.confirm('停止队长和全部团队任务？本次停止后不能原地继续。')) void control({ action: 'stop' });
  }
  const again = (
    <button
      type="button"
      disabled={busy}
      onClick={async () => {
        lock(true);
        try {
          if (await execute(repeatWish(node, plan.id))) info('已创建新草稿');
        } finally {
          lock(false);
        }
      }}
    >
      再许一愿
    </button>
  );
  const form = (
    <div className="wish-box wt-budget-form">
      <div className="wish-row">
        <label>
          追加轮次
          <input type="number" min="0" value={rounds} onChange={(e) => addRounds(Number(e.target.value))} />
        </label>
        <label>
          追加分钟
          <input type="number" min="0" value={minutes} onChange={(e) => addMinutes(Number(e.target.value))} />
        </label>
      </div>
      <div className="wt-options">
        {[5, 10].map((n) => (
          <button
            key={n}
            type="button"
            aria-pressed={rounds === n}
            onClick={() => addRounds(rounds === n ? 0 : n)}
          >
            +{n} 轮
          </button>
        ))}
        {[15, 30].map((n) => (
          <button
            key={n}
            type="button"
            aria-pressed={minutes === n}
            onClick={() => addMinutes(minutes === n ? 0 : n)}
          >
            +{n} 分钟
          </button>
        ))}
      </div>
      {suspended && (
        <textarea
          aria-label="给队长补充意见"
          placeholder="恢复时给队长的补充意见（可选）"
          value={advice}
          onChange={(e) => say(e.target.value)}
        />
      )}
      {w.phase === 'unachieved' && !budgetReady(w, rounds, minutes) && (
        <small>请先追加轮次或时长后再继续</small>
      )}
      <div className="wish-line">
        {!suspended && (
          <button type="button" onClick={cancelBudget}>
            取消
          </button>
        )}
        {suspended && (
          <button className="danger" type="button" disabled={busy} onClick={stop}>
            结束许愿
          </button>
        )}
        新上限 {w.limit + rounds} 轮 · {w.budgetMs / 60000 + minutes} 分钟
        <button
          type="button"
          disabled={busy || !budgetReady(w, rounds, minutes)}
          onClick={() => void control({ action: suspended ? 'resume' : 'extend', rounds, minutes, advice })}
        >
          {suspended ? (w.phase === 'paused' ? '继续执行' : '追加预算并继续') : '确认追加'}
        </button>
      </div>
    </div>
  );
  return (
    <Workbench
      again={again}
      node={node}
      w={w}
      files={files}
      config={config}
      controls={
        <>
          <div className="wish-tools">
            {running && (
              <button type="button" disabled={busy} onClick={() => void control({ action: 'pause' })}>
                暂停
              </button>
            )}
            {running && (
              <button
                type="button"
                disabled={busy}
                aria-expanded={budget}
                onClick={() => openBudget(!budget)}
              >
                追加预算
              </button>
            )}
            <AdditionalActions>
              {w.since === null && again}
              {saveTemplate}
              {(running || suspended || w.phase === 'pausing') && (
                <button className="danger" type="button" disabled={busy} onClick={stop}>
                  停止许愿
                </button>
              )}
            </AdditionalActions>
          </div>
          {note && <small>{note}</small>}
          {error && <div role="alert">{error}</div>}
        </>
      }
      budgetForm={
        suspended ? form : running && budget ? <BudgetDialog close={cancelBudget}>{form}</BudgetDialog> : null
      }
    />
  );
}
