import {
  type ArtifactTransferRef,
  type ConfigSnapshotPublic,
  type PlanNode,
  type RunState,
  type WishState,
  type WishTask,
  wishPhaseText,
  wishTaskId,
} from '@nan-studio/protocol';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { useConversationSession } from '../conversation/useConversationSession.js';
import { Alarm, BudgetTracks, Duration } from './BudgetTracks.js';
import { Swimlane } from './Swimlane.js';
import { splitReport } from './splitReport.js';
import { Actions, type Desk, Rich, states, type Target, TaskRow } from './WishContent.js';
import { Gallery, Preview } from './WishGallery.js';
import { Reader } from './WishReader.js';
import { WishEditor } from './WishTeam.js';
import { buildIndex, clock, intent, lanes, phaseMode, phaseTone, previewText } from './wishModel.js';
import './workbench.css';

const colors = ['var(--accent)', 'var(--ask)', 'var(--wait)', 'var(--gate)', 'var(--ok)'];
const time = (ms: number) =>
  new Date(ms).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
function Activity({ id, captain }: { captain: boolean; id: RunState['id'] }) {
  const { runDetail: run, liveFrames } = useConversationSession({ runId: id, bodyTurn: 'none' });
  const frame = run?.activeTurnId ? liveFrames[run.activeTurnId]?.at(-1) : undefined;
  const turn = run?.turns.at(-1);
  return (
    <small className="wt-meta">
      {turn && !turn.endedAtMs && (
        <span>
          {captain ? '思考中 · ' : '已运行 '}
          <Duration start={turn.startedAtMs} />
        </span>
      )}
      <span>
        {' '}
        {run?.lockWait
          ? '等待资源锁'
          : frame?.kind === 'reasoning'
            ? '正在分析'
            : frame?.kind === 'tool'
              ? '正在调用工具'
              : frame?.kind === 'text'
                ? splitReport([frame.data]).tools.length
                  ? '正在调用工具'
                  : previewText(frame.data, 52)
                : turn && !turn.endedAtMs
                  ? null
                  : captain
                    ? '正在分析与决策'
                    : null}
      </span>
    </small>
  );
}
function useRuns(w: WishState) {
  const { client } = useStudio();
  const [runs, set] = useState(new Map<string, RunState>());
  const cache = useRef(new Map<string, string>());
  useEffect(() => {
    const ids = new Map([[w.captain, w.turn + w.phase]]);
    for (const t of w.tasks) if (t.runId) ids.set(t.runId, t.turn + t.status);
    for (const [id, key] of ids) {
      if (cache.current.get(id) === key) continue;
      cache.current.set(id, key);
      void client.getRun(id).then((r) => {
        if (cache.current.get(id) !== key) return;
        if (r.ok) set((prev) => new Map(prev).set(id, r.value));
        else cache.current.delete(id);
      });
    }
  }, [client, w]);
  return runs;
}
const filters = ['全部', '派发', '审批/打回', '等待', '收口'];
function Timeline({ desk, reverse, flip }: { desk: Desk; reverse: boolean; flip: (value: boolean) => void }) {
  const { w, open } = desk;
  const [filter, pick] = useState(0);
  const waits = new Map(lanes(w, desk.index).map((r) => [r.round.round, r]));
  const entries = [...w.timeline, ...w.notes].sort((a, b) => (a.at - b.at) * (reverse ? -1 : 1));
  return (
    <>
      <div className="wt-options wt-filter">
        {filters.map((f, i) => (
          <button type="button" key={f} aria-pressed={filter === i} onClick={() => pick(i)}>
            {f}
          </button>
        ))}
        <button type="button" onClick={() => flip(!reverse)}>
          {reverse ? '↓ 最新' : '↑ 最早'}
        </button>
      </div>
      {entries.map((r) => {
        if ('text' in r)
          return (
            !filter && (
              <p key={r.at + r.text}>
                {time(r.at)} · {r.text}
              </p>
            )
          );
        if (
          filter &&
          !r.actions.some(
            (a) =>
              ({
                dispatch_chat: 1,
                dispatch_flow: 1,
                cancel_task: 1,
                resolve_work: 2,
                wait: 3,
                schedule_check: 3,
                finish: 4,
              })[a.type] === filter,
          )
        )
          return null;
        const event = waits.get(r.round);
        const finish = r.actions.find((a) => a.type === 'finish');
        const wait =
          r.actions.length > 0 && r.actions.every((a) => a.type === 'wait' || a.type === 'schedule_check');
        if (wait)
          return (
            <details
              key={r.round}
              className="wt-heart"
              aria-current={!desk.view?.task && desk.view?.turn === r.turn}
            >
              <summary>
                第 {r.round} 轮 · {time(r.at)} · 等待{' '}
                {event?.waiting.map((id) => desk.names.get(id)).join('、') || '反馈'}{' '}
                {event?.next && clock(event.next - r.at)}
              </summary>
              <button type="button" onClick={() => open({ turn: r.turn })}>
                前往队长本轮对话 ↗
              </button>
              <Rich text={r.reason} />
              <Rich text={r.summary} />
              <Actions r={r} desk={desk} />
            </details>
          );
        return (
          <section
            className="wt-round"
            aria-current={!desk.view?.task && desk.view?.turn === r.turn}
            key={r.round}
          >
            <div className="wt-line">
              <strong>第 {r.round} 轮</strong>
              <small>{time(r.at)}</small>
              <button type="button" className="wt-link" onClick={() => open({ turn: r.turn })}>
                前往队长本轮对话 ↗
              </button>
            </div>
            <details>
              <summary>唤醒原因与团队回报</summary>
              <Rich text={r.reason} />
            </details>
            {finish && r.summary.trim() === w.summary.trim() ? (
              <details>
                <summary>
                  收口 · 选定 {finish.deliverables?.length ?? 0} 份交付　查看完整
                  {finish.outcome === 'achieved' ? '达成' : ''}结论
                </summary>
                <Rich text={r.summary} />
              </details>
            ) : (
              <>
                <div className="wt-decision">
                  <Rich text={r.summary} />
                  <div>
                    <Actions r={r} desk={desk} />
                  </div>
                </div>
              </>
            )}
          </section>
        );
      })}
    </>
  );
}
type Props = {
  node: PlanNode;
  w: WishState;
  config: ConfigSnapshotPublic;
  again: ReactNode;
  controls: ReactNode;
  budgetForm: ReactNode;
  files: (refs: readonly ArtifactTransferRef[]) => void;
};
export function Workbench({ node, w: snapshot, again, config, controls, budgetForm, files }: Props) {
  // Canvas refreshes deserialize the whole plan. Keep the snapshot and action references together.
  const [w, remember] = useState(snapshot);
  if (snapshot.rev !== w.rev) remember(snapshot);
  const { client } = useStudio();
  const [tab, select] = useState(0),
    [role, choose] = useState(''),
    [view, focus] = useState<Target>();
  const runs = useRuns(w);
  const list = useRef<HTMLDivElement>(null),
    position = useRef(0);
  const [reverse, flip] = useState(true);
  const [sheet, setSheet] = useState<'usage' | 'config'>();
  const modal = useRef<HTMLDialogElement>(null);
  const index = useMemo(() => buildIndex(w), [w]);
  const d = node.wish!;
  const names = new Map(d.resources.map((r) => [r.id, r.name]));
  const mode = phaseMode(w.phase),
    live = mode === 'live';
  function open(v: Target) {
    if (!view || list.current?.clientHeight) position.current = list.current?.scrollTop ?? 0;
    focus(v);
  }
  function back() {
    focus(undefined);
    requestAnimationFrame(() => {
      if (list.current) list.current.scrollTop = position.current;
    });
  }
  function go(n: number) {
    select(n);
    focus(undefined);
    if (list.current) list.current.scrollTop = 0;
  }
  const desk: Desk = {
    view,
    w,
    index,
    names,
    open,
    metrics: (t) => {
      const turn = t.runId && runs.get(t.runId)?.turns[t.turn - 1];
      return turn && (turn.endedAtMs !== undefined || (live && t.status === 'running')) ? (
        <>
          <Duration start={turn.startedAtMs} end={turn.endedAtMs} /> ·{' '}
        </>
      ) : null;
    },
  };
  const members = [{ ...d.captain, id: '', name: '队长' }, ...d.resources].map((r, i) => {
    const tasks = index.byRole.get(r.id) ?? [];
    const task = tasks.find((t) => t.status === 'running') ?? tasks.at(-1);
    const run = r.id ? task?.runId : w.captain;
    const info = run ? runs.get(run) : undefined;
    const tokens = i
      ? tasks.reduce<number | undefined>(
          (n, t) => (t.tokens === undefined ? n : (n ?? 0) + t.tokens),
          undefined,
        )
      : w.captainTokens;
    const modelName = info?.turns.at(-1)?.model || info?.config.model || r.model || r.modelConfig?.model;
    const effort = r.modelConfig?.reasoningEffort;
    const active = live && (i ? task?.status === 'running' : w.phase === 'thinking');
    return {
      ...r,
      task,
      tasks,
      run,
      tokens,
      active,
      color: colors[i % colors.length],
      count: i ? tasks.length : w.turn,
      model:
        [
          info?.config.engine || r.engine || r.ref,
          modelName || '模型未上报',
          effort && !modelName?.endsWith('-' + effort) ? effort : '',
          r.modelConfig?.fast === 'on' ? '高速' : '',
        ]
          .filter(Boolean)
          .join(' · ') || '模型未上报',
    };
  });
  const total = members.reduce((n, m) => n + (m.tokens ?? 0), 0);
  const percent = (n?: number) => (total && n !== undefined ? ((100 * n) / total).toFixed(1) + '%' : '—');
  const pending = w.tasks.filter((t) => ['queued', 'running', 'blocked'].includes(t.status));
  const last = w.timeline.at(-1);
  function cost(title: string, n: number | undefined, color: string | undefined) {
    const pct = percent(n);
    return (
      <div className="wt-cost">
        <span title={title}>{title}</span>
        <div className="wt-bar">
          <span style={{ width: pct === '—' ? '0%' : pct, background: color }} />
        </div>
        <span>{n?.toLocaleString() ?? '未上报'}</span>
        <span>{pct}</span>
      </div>
    );
  }
  const jump = (kind: 'usage' | 'config') => {
    setSheet(kind);
    modal.current?.showModal();
  };
  const team = (detail: boolean) => (
    <section className="wt-team">
      <h3>
        {detail ? (
          <>
            {' '}
            用量构成 · {members.some((m) => m.tokens !== undefined) ? total.toLocaleString() : '未上报'} Token
          </>
        ) : (
          '团队与投入'
        )}
      </h3>
      {(w.partial ||
        w.tasks.some((t) => t.partial || t.tokens === undefined) ||
        w.captainTokens === undefined) && <small>部分上报，占比按已知用量计算</small>}
      <div className="wt-bar">
        {members.map((m) => (
          <span key={m.id} style={{ width: percent(m.tokens), background: m.color }} />
        ))}
      </div>
      {members.map((m) => (
        <div key={m.id} className="wt-member">
          <details>
            <summary>
              <b style={{ color: m.color }}>●</b> {m.name} <small title={m.model}>{m.model}</small>
              <span>
                {m.count}
                {m.id ? ' 项' : ' 轮'}
              </span>
              <span>{percent(m.tokens)}</span>
            </summary>
            <p>{m.tokens?.toLocaleString() ?? '未上报'} Token</p>
            {!m.id &&
              runs
                .get(w.captain)
                ?.turns.map((t, i) => (
                  <div key={t.turnId}>{cost('第 ' + (i + 1) + ' 轮', t.usage?.totalTokens, m.color)}</div>
                ))}
            {m.tasks.map((t) => (
              <div key={wishTaskId(t)}>
                {cost(
                  '第 ' + t.turn + ' 次' + (t.partial ? '（部分）' : '') + ' · ' + intent(t),
                  t.tokens,
                  m.color,
                )}
              </div>
            ))}
          </details>
          {!detail && (
            <button
              type="button"
              className="wt-link"
              disabled={!m.count}
              onClick={() => open(m.task ? { task: m.task, turn: m.task.turn } : { turn: w.turn })}
            >
              对话 →
            </button>
          )}
        </div>
      ))}
      {!detail && (
        <button type="button" className="wt-link" onClick={() => go(1)}>
          历经 {w.timeline.length} 轮协作 · 查看完整协作脉络 →
        </button>
      )}
    </section>
  );
  const [image, zoom] = useState<number>();
  const inputs = (node.initialImages ?? []).map(
    (a, i) => ({ path: a.name || '附图 ' + (i + 1), blob: a.blob }) as ArtifactTransferRef,
  );
  const tasks = role ? (index.byRole.get(role) ?? []) : [];
  const depleted = [w.rounds >= w.limit && '轮次', w.usedMs >= w.budgetMs && '时长']
    .filter(Boolean)
    .join('和');
  const gallery = { desk, node, batch: files };
  const task = view?.task ? index.tasks.get(wishTaskId(view.task)) : undefined;
  return (
    <div className="wt" data-tone={phaseTone[w.phase]} data-mode={mode} data-focus={!!view}>
      <header className="wt-head">
        <div className="wt-command">
          <strong className="wt-status" title={d.name}>
            {live ? '●' : '✦'} {wishPhaseText[w.phase]}
          </strong>

          <button type="button" className="wt-token" title="用量与预算明细" onClick={() => jump('usage')}>
            {!live && mode !== 'resume' && w.rounds + ' 轮 · ' + clock(w.usedMs) + ' · '}
            {total
              ? total >= 1e6
                ? (total / 1e6).toFixed(2) + 'M'
                : total.toLocaleString()
              : members.some((m) => m.tokens === 0)
                ? '0'
                : '未上报'}{' '}
            Token
          </button>
          <button type="button" onClick={() => jump('config')}>
            配置
          </button>
          {controls}
        </div>
        {(live || mode === 'resume') && <BudgetTracks {...w} />}
        {live && budgetForm}
        <dialog
          className="wt-sheet"
          onKeyDown={(e) => e.stopPropagation()}
          aria-label={sheet === 'usage' ? '用量与预算明细' : '愿望与配置'}
          ref={modal}
          onClose={() => setSheet(undefined)}
        >
          <div className="wt-line">
            <h3>{sheet === 'usage' ? '用量与预算明细' : '愿望与配置'}</h3>
            <button type="button" aria-label="关闭" onClick={() => modal.current?.close()}>
              ×
            </button>
          </div>
          {sheet === 'usage' ? (
            <>
              <BudgetTracks {...w} />
              {team(true)}
            </>
          ) : sheet === 'config' ? (
            <>
              <Rich text={node.goal ?? node.title} />
              {inputs.map((a, i) => (
                <button
                  type="button"
                  className="wt-input-image"
                  key={a.blob!.sha256 + a.path}
                  onClick={() => zoom(i)}
                >
                  <img src={client.getBlobUrl(a.blob!.sha256)} alt={a.path || '愿望附件'} />
                </button>
              ))}
              {image !== undefined && (
                <Preview
                  desk={desk}
                  initial
                  items={inputs}
                  start={image}
                  close={() => zoom(undefined)}
                  show={(s) => zoom(s.start)}
                />
              )}
              <WishEditor
                config={config}
                value={d}
                models={members.map((m) => m.model)}
                locked
                onChange={() => {}}
              />
            </>
          ) : null}
        </dialog>
      </header>
      <nav>
        {['总览', '协作脉络', '团队与对话', '交付成果'].map((s, i) => (
          <button type="button" key={s} aria-pressed={tab === i} onClick={() => go(i)}>
            {s}
            <small>{[live ? '实时' : '', w.timeline.length, members.length, w.files.length][i]}</small>
          </button>
        ))}
      </nav>
      <div className="wt-stage">
        <div className="wt-scroll wt-main" ref={list}>
          {tab === 0 && (
            <div className="wt-overview">
              <section className="wt-hero" data-mode={mode}>
                <div className="wt-line">
                  <h3>{live ? '此刻现场' : mode === 'done' ? '达成结论' : '执行诊断'}</h3>
                </div>

                {live ? (
                  <>
                    <h3>
                      {w.phase === 'pausing'
                        ? '已停止派发，等待在途任务结束'
                        : w.phase === 'thinking'
                          ? '队长正在进行第 ' + w.rounds + ' 轮决策'
                          : pending.length
                            ? '等待 ' +
                              pending.map((t) => names.get(t.resource)).join('、') +
                              ' · ' +
                              (w.all?.length ? '全部完成' : '任一完成')
                            : '等待下一次唤醒'}
                    </h3>
                    {w.phase === 'waiting' && !!w.alarm && <Alarm phase={w.phase} alarm={w.alarm} />}
                  </>
                ) : mode === 'resume' ? (
                  <>
                    <Rich
                      text={
                        w.summary?.trim() ||
                        (w.phase === 'paused'
                          ? '执行已暂停'
                          : w.phase === 'unachieved'
                            ? '尚未满足达成条件'
                            : (depleted || '预算') + '已耗尽')
                      }
                      clip
                    />
                    <p>{depleted && '请追加' + depleted + '。'}保留协作记录，可附上补充意见继续。</p>
                  </>
                ) : (
                  <Rich
                    text={
                      w.summary ||
                      (w.phase === 'stopped' ? '本次许愿已停止' : w.phase === 'failed' ? '本次执行失败' : '')
                    }
                    clip
                  />
                )}
                {live && (
                  <div className="wt-roster">
                    {members.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        disabled={!m.count}
                        onClick={() => open(m.task ? { task: m.task, turn: m.task.turn } : { turn: w.turn })}
                      >
                        <b style={{ color: m.color }}>
                          {m.active ? '● ' : ''}
                          {m.name}
                        </b>
                        <span>
                          {m.task
                            ? states[m.task.status] + ' · ' + intent(m.task)
                            : m.id
                              ? '待命'
                              : wishPhaseText[w.phase]}
                          {m.active && m.run && <Activity captain={!m.id} id={m.run} />}
                        </span>
                        <small>{m.active ? '实时查看' : '查看对话'} →</small>
                      </button>
                    ))}
                  </div>
                )}
                {mode === 'resume' && budgetForm}
                {mode === 'ended' && (
                  <>
                    <p>已保留全部协作记录与过程文件</p>
                    {again}{' '}
                    <button type="button" onClick={() => go(3)}>
                      查看保留文件
                    </button>
                  </>
                )}
                {(live || !w.files.length) &&
                  (w.files.length > 0 || w.tasks.some((t) => t.files?.length)) && (
                    <button type="button" onClick={() => go(3)}>
                      {w.files.length
                        ? '已产出 ' + w.files.length + ' 份交付 · 查看 →'
                        : '已产出 ' +
                          w.tasks.reduce((n, t) => n + (t.files?.length ?? 0), 0) +
                          ' 份阶段文件 · 查看 →'}
                    </button>
                  )}
              </section>
              {!live && w.files.length > 0 && (
                <section className="wt-secondary">
                  <Gallery {...gallery} more={() => go(3)} />
                </section>
              )}
              {!live && team(false)}
              {live && (
                <div className="wt-recent">
                  {last && (
                    <section>
                      <h3>最新决策 · 第 {last.round} 轮</h3>
                      <Rich text={last.summary} clip />
                      <Actions desk={desk} r={last} />
                    </section>
                  )}
                  {pending.map((t) => (
                    <TaskRow key={wishTaskId(t)} desk={desk} t={t} />
                  ))}
                </div>
              )}
            </div>
          )}
          {tab === 1 && (
            <>
              <details open>
                <summary>协同泳道</summary>
                <Swimlane desk={desk} members={members} runs={runs} />
              </details>
              <Timeline desk={desk} reverse={reverse} flip={flip} />
            </>
          )}
          {tab === 2 && (
            <>
              <div className="wt-strip wt-tabs">
                {members.map((m) => (
                  <button
                    type="button"
                    key={m.id}
                    title={m.model}
                    aria-pressed={role === m.id}
                    onClick={() => {
                      choose(m.id);
                      focus(undefined);
                    }}
                  >
                    <b>
                      <span style={{ color: m.color }}>●</span> {m.name} · {m.count}
                      {m.active && <i />}
                    </b>
                  </button>
                ))}
              </div>
              <button type="button" onClick={() => flip(!reverse)}>
                {reverse ? '↓ 最新' : '↑ 最早'}
              </button>
              {role ? (
                (reverse ? [...tasks].reverse() : tasks).map((t) => (
                  <TaskRow compact key={wishTaskId(t)} t={t} desk={desk} />
                ))
              ) : (
                <>
                  {w.phase === 'thinking' && (
                    <button type="button" onClick={() => open({ turn: w.turn })}>
                      当前决策 ↗
                    </button>
                  )}

                  {[...w.timeline]
                    .sort((a, b) => (a.at - b.at) * (reverse ? -1 : 1))
                    .map((r) => (
                      <button
                        type="button"
                        className="wt-card wt-plain"
                        aria-current={!view?.task && view?.turn === r.turn}
                        key={r.round}
                        onClick={() => open({ turn: r.turn })}
                      >
                        <strong>
                          第 {r.round} 轮 · {time(r.at)} ↗
                        </strong>
                        <span>{previewText(r.summary, 100)}</span>
                      </button>
                    ))}
                </>
              )}
            </>
          )}
          {tab === 3 && <Gallery {...gallery} />}
        </div>
        {view && (
          <Reader
            key={(task ? wishTaskId(task) : 'captain') + view.turn + view.gate?.attempt}
            desk={desk}
            view={task ? { ...view, task } : view}
            back={back}
            files={(t) => files(t.files ?? [])}
          />
        )}
      </div>
    </div>
  );
}
