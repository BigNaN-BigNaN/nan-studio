import {
  getWorkspaceDisplayName,
  type PlanCompletion,
  type PlanSummary,
  planCompletionBlocker,
} from '@nan-studio/protocol';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useInteraction } from '../../interaction/InteractionContext.js';
import { useStudio } from '../../studio/StudioContext.js';
import { HudMenu } from '../canvas/CanvasHud.js';

function issueGroup(item: PlanCompletion['issues'][number]) {
  return item.branch ? item.reason.split(' · ')[0] || item.reason : item.reason;
}
function issueCounts(report: PlanCompletion, groupBranches = false) {
  const groups = new Map<string, number>();
  for (const i of report.issues) {
    const key = groupBranches ? issueGroup(i) : i.reason;
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  return Array.from(groups);
}

function completionSummary(report: PlanCompletion) {
  if (report.issues.length) return report.completedWorks + ' 项工作已完成';
  return report.completedWorks
    ? report.completedWorks + ' 项工作已完成，交付无待办'
    : '没有独立工作项，仅结束规划并保留记录';
}

export function FinishDialog({ target, close }: { target: PlanSummary; close: () => void }) {
  const { client, config, dispatchResult, refresh, snapshotError, authRequired } = useStudio();
  const { showToast } = useInteraction();
  const [checked, setChecked] = useState<PlanSummary>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [unknown, setUnknown] = useState(false);
  const ws = config?.workspaces.find((w) => w.id === target.workspaceId);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let live = true;
    if (reload) setUnknown(true);
    setChecked(undefined);
    setError('');
    void client
      .listPlans()
      .then((r) => {
        if (!live) return;
        if (!r.ok) {
          setError(r.error.message);
          return;
        }
        const p = r.value.find((x) => x.id === target.id);
        if (!p) {
          setError('找不到这条规划，请刷新列表');
          return;
        }
        if (p.status === 'done') {
          showToast('「' + p.title + '」已完成，可在列表下方回看');
          void refresh();
          close();
          return;
        }
        setChecked(p);
        setUnknown(false);
        if (!p.completion) {
          setUnknown(true);
          setError('未取得交付记录，请重新核对');
          return;
        }
        if (p.lastSeq !== target.lastSeq && !reload) {
          setUnknown(true);
          setError('规划已变化，请重新核对当前范围。');
        }
      })
      .catch(() => {
        if (live) setError('暂时无法核对，请重试');
      });
    return () => {
      live = false;
    };
  }, [client, target, reload, refresh, close, showToast]);
  const report = checked?.completion;
  const reason =
    snapshotError || authRequired || !navigator.onLine
      ? '连接或权限已变化，请刷新'
      : checked?.importedMode === 'feedback' || checked?.status === 'cancelled'
        ? '当前规划无法标记完成'
        : report && planCompletionBlocker(report)?.reason;
  async function submit() {
    if (!checked || !report || busy || reason || unknown) return;
    setBusy(true);
    try {
      const res = await dispatchResult({
        type: 'plan.close',
        planId: checked.id,
        status: 'done',
        expectedSeq: checked.lastSeq,
      });
      if (!res.ok) {
        setError(res.error.message);
        setChecked(undefined);
        setUnknown(true);
        return;
      }
      showToast('「' + checked.title + '」已完成，可在列表下方回看');
      close();
      void refresh();
    } catch {
      setError('提交结果未知，请先核对记录');
      setUnknown(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      className="card"
      style={{ width: 'min(440px,92vw)', margin: 'auto', color: 'var(--text)', overflowWrap: 'anywhere' }}
      aria-label="标记规划完成"
      ref={(el) => {
        if (el && !el.open) {
          el.showModal();
          cancel.current?.focus();
        }
      }}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="col" style={{ gap: 14 }}>
        <strong>确认将「{checked?.title ?? target.title}」标记完成？</strong>
        <div>
          {ws ? getWorkspaceDisplayName(ws) : '全局'} ·{' '}
          {!report ? (error ? '等待重新核对' : '核对中…') : (reason ?? completionSummary(report))}
        </div>
        {report && !reason && report.issues.length > 0 && (
          <div>
            <strong>
              {issueCounts(report)
                .map(([name, count]) => `${name} ${count} 项`)
                .join('、')}
            </strong>
            <div>这些事项将保留原状态，不会自动审批或启动后续工作。</div>
          </div>
        )}
        {report?.locks.length ? <div>将归还资源锁 · {report.locks.join('、')}</div> : null}
        <div>保留画布与历史记录，不合入分支。完成后无法直接撤销，需要继续时可另建规划。</div>
        {error && <span role="alert">{error}</span>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button ref={cancel} type="button" disabled={busy} onClick={close}>
            取消
          </button>
          {unknown || (!checked && error) || (checked && reason) ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                void refresh();
                setReload((v) => v + 1);
              }}
            >
              重新核对
            </button>
          ) : (
            <button type="button" disabled={!report || busy || !!reason} className="primary" onClick={submit}>
              {busy ? '提交中…' : '确认完成'}
            </button>
          )}
        </div>
      </div>
    </dialog>
  );
}

export function canFinish(plan: Pick<PlanSummary, 'status' | 'completion' | 'importedMode'>) {
  return (
    plan.importedMode !== 'feedback' &&
    plan.status !== 'done' &&
    plan.status !== 'cancelled' &&
    !!plan.completion &&
    !planCompletionBlocker(plan.completion)
  );
}

export function PlanFinish({
  plan,
  nodes,
  gate,
  readOnly,
  secondary,
  actions,
  onFinish,
}: {
  plan: PlanSummary;
  nodes: readonly { id: string; title: string; wishPreview?: { phase?: string }; well?: { phase: string } }[];
  gate: string | undefined;
  readOnly: boolean;
  secondary: boolean;
  actions: ReactNode;
  onFinish: () => void;
}) {
  const { openHomeTarget, snapshotError, refresh } = useStudio();
  const report = plan.completion;
  if (readOnly || plan.status === 'cancelled')
    return <span>{plan.status === 'cancelled' ? '已取消' : '只读现场'}</span>;
  if ((snapshotError || !report) && !gate)
    return (
      <button type="button" onClick={() => void refresh()}>
        交付待核对 · 刷新
      </button>
    );
  const achieved = nodes.filter((n) => (n.wishPreview?.phase ?? n.well?.phase) === 'achieved').length;
  const historic = plan.status === 'done';
  const issues = report?.issues ?? [];
  const current = (report && planCompletionBlocker(report)) || issues[0];
  const text =
    gate ??
    (historic
      ? '✓ 已完成'
      : current
        ? issueGroup(current) + (issues.length > 1 ? ' · ' + issues.length + ' 项' : '')
        : plan.status === 'paused'
          ? '已暂停'
          : report?.completedWorks
            ? report.completedWorks + ' 项工作已完成'
            : achieved
              ? achieved + ' 项许愿已达成'
              : '暂无独立工作项');
  const titles = new Map(nodes.map((node) => [node.id, node.title]));
  const finish = !snapshotError && canFinish(plan) && (
    <button type="button" data-testid="canvas-close-plan-done-btn" onClick={onFinish}>
      标记完成
    </button>
  );
  return (
    <>
      <HudMenu
        up
        label="全部状态"
        testId="plan-status-btn"
        trigger={
          <>
            {!historic && <i data-wait={!!gate || current?.attention} />}
            <span title={text}>{text}</span>
          </>
        }
      >
        <strong>
          {historic
            ? issues.some((item) => item.reason === '等待交付' || item.reason === '待补交')
              ? '结束时缺少交付'
              : '整条规划已完成 · 记录已保留'
            : '本规划'}{' '}
          · {issues.length} 项
        </strong>
        <div className="hud-issues">
          {report &&
            issueCounts(report, true).map(([reason, count]) => (
              <section key={reason} data-wait={issues.some((i) => issueGroup(i) === reason && i.attention)}>
                <strong>
                  {reason} · {count} 项
                </strong>
                {issues
                  .filter((item) => issueGroup(item) === reason)
                  .map((item, index) => {
                    const title = item.branch
                      ? item.reason.slice(reason.length + 3) || '规划分支'
                      : ((item.nodeId ? titles.get(item.nodeId) : undefined) ?? plan.title);
                    return (
                      <button
                        type="button"
                        key={item.leaseId ?? item.nodeId ?? reason + String(index)}
                        title={title}
                        onClick={() =>
                          void openHomeTarget({
                            kind: 'plan',
                            planId: plan.id,
                            ...(item.nodeId ? { nodeId: item.nodeId } : {}),
                            ...(item.branch ? { branch: true } : {}),
                            ...(item.leaseId ? { leaseId: item.leaseId } : {}),
                            ...(!item.nodeId && !item.branch ? { globalAssistant: true } : {}),
                          })
                        }
                      >
                        <span>{title}</span>
                        <small>
                          {historic ? '查看原记录' : item.branch ? '去对比' : '查看'}{' '}
                          <span aria-hidden="true">›</span>
                        </small>
                      </button>
                    );
                  })}
              </section>
            ))}
          {!issues.length && (
            <span>
              {achieved && !report?.completedWorks ? text : (report?.completedWorks ?? 0) + ' 项工作已完成'} ·
              无待办
            </span>
          )}
        </div>
        <div className="hud-actions">
          {actions}
          {secondary && finish}
        </div>
      </HudMenu>
      {!secondary && finish}
    </>
  );
}
