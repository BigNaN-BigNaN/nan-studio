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
import { Actions, type Desk, Rich, states, type Target, TaskRow } from './WishContent.js';
import { Gallery } from './WishGallery.js';
import { Reader } from './WishReader.js';
import { WishEditor } from './WishTeam.js';
import { buildIndex, clock, intent, lanes, phaseMode, phaseTone, previewText } from './wishModel.js';
import './workbench.css';

const colors = ['var(--accent)', 'var(--ask)', 'var(--wait)', 'var(--gate)', 'var(--ok)'];
const time = (ms: number) => new Date(ms).toLocaleTimeString('zh-CN', { hour12: false });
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
                ? frame.data.slice(-80)
                : turn && !turn.endedAtMs
                  ? null
                  : captain
                    ? '正在分析与决策'
                    : '进行中'}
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
        if (r.ok && cache.current.get(id) === key) set((prev) => new Map(prev).set(id, r.value));
      });
    }
  }, [client, w]);
  return runs;
}
const filters = ['全部', '派发', '审批/打回', '等待', '收口'];
function Timeline({ desk }: { desk: Desk }) {
  const { w, open } = desk;
  const [filter, pick] = useState(0),
    [reverse, flip] = useState(true);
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
        const wait = r.actions.length === 1 && r.actions[0]?.type === 'wait';
        return (
          <section className="wt-round" key={r.round}>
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
            {wait ? (
              <details>
                <summary>
                  ◷ 等待 {event?.waiting.map((id) => desk.names.get(id)).join('、') || '团队反馈'} ·{' '}
                  {event?.next ? clock(event.next - r.at) : '等待下一次决策'}
                </summary>
                <Rich text={r.summary} />
              </details>
            ) : finish && r.summary.trim() === w.summary.trim() ? (
              <details>
                <summary>
                  收口 · 选定 {finish.deliverables?.length ?? 0} 份交付　查看完整
                  {finish.outcome === 'achieved' ? '达成' : ''}结论
                </summary>
                <Rich text={r.summary} />
              </details>
            ) : (
              <>
                <Rich text={r.summary} />
                <Actions r={r} desk={desk} />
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
  controls: ReactNode;
  budgetForm: ReactNode;
  files: (refs: readonly ArtifactTransferRef[]) => void;
};
export function Workbench({ node, w: snapshot, config, controls, budgetForm, files }: Props) {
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
  const showForm = !!budgetForm;
  useEffect(() => {
    if (showForm && list.current) list.current.scrollTop = 0;
  }, [showForm]);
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
          info?.turns.at(-1)?.model || info?.config.model || r.model || r.modelConfig?.model,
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
  const roster = (
    <section>
      <h3>
        {live ? '团队现场' : '协作投入'} · {members.length} 人
      </h3>
      <div className="wt-people" data-live={live}>
        {members.map((m) => (
          <button
            type="button"
            key={m.id}
            className="wt-person"
            style={{ borderTopColor: m.color }}
            disabled={!m.count}
            onClick={() => open(m.task ? { task: m.task, turn: m.task.turn } : { turn: w.turn })}
          >
            <div className="wt-line">
              <span className="wt-avatar" style={{ color: m.color }}>
                {m.name[0]}
              </span>
              <b>{m.name}</b>
              {m.active && <i />}
            </div>
            <small className="wt-model" title={m.model}>
              {m.model}
            </small>
            {live ? (
              <>
                {m.task ? (
                  <b>
                    {states[m.task.status]} · {intent(m.task)}
                  </b>
                ) : m.id ? (
                  '待命'
                ) : (
                  wishPhaseText[w.phase]
                )}
                {m.active && m.run && <Activity captain={!m.id} id={m.run} />}
              </>
            ) : (
              <>
                <div className="wt-line">
                  <small>{m.count} 轮</small>
                  <strong>{percent(m.tokens)}</strong>
                </div>
                <div className="wt-bar">
                  <span style={{ width: percent(m.tokens), background: m.color }} />
                </div>
              </>
            )}
            <small>{m.active ? '实时查看' : '查看对话'} ↗</small>
          </button>
        ))}
      </div>
    </section>
  );
  const usage = useRef<HTMLElement>(null),
    settings = useRef<HTMLDetailsElement>(null);
  function jump(kind: 'usage' | 'config') {
    go(0);
    requestAnimationFrame(() => {
      if (kind === 'config' && settings.current) settings.current.open = true;
      const target = kind === 'config' ? settings.current : usage.current;
      target?.scrollIntoView({ block: 'start' });
    });
  }
  const gallery = { desk, node, batch: files };
  const task = view?.task ? index.tasks.get(wishTaskId(view.task)) : undefined;
  return (
    <div className="wt" data-tone={phaseTone[w.phase]} data-mode={mode} data-focus={!!view}>
      <header className="wt-head">
        <div className="wt-command">
          <strong className="wt-status" title={d.name}>
            {live ? '●' : '✦'} {wishPhaseText[w.phase]}
          </strong>
          <button type="button" className="wt-token" title="查看用量构成" onClick={() => jump('usage')}>
            {total
              ? total >= 1e6
                ? (total / 1e6).toFixed(2) + 'M'
                : total.toLocaleString()
              : members.some((m) => m.tokens === 0)
                ? '0'
                : '未上报'}{' '}
            Token
            <div className="wt-bar">
              {members.map((m) => (
                <span key={m.id} style={{ width: percent(m.tokens), background: m.color }} />
              ))}
            </div>
          </button>
          <button type="button" onClick={() => jump('config')}>
            配置
          </button>
          {controls}
        </div>
        <BudgetTracks {...w} />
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
          {budgetForm}
          {tab === 0 && (
            <div className="wt-overview">
              <section className="wt-hero" data-mode={mode}>
                <div className="wt-line">
                  <h3>{live ? '团队动态' : mode === 'done' ? '达成结论' : '执行诊断'}</h3>
                  <button type="button" className="wt-link" onClick={() => go(3)}>
                    {w.files.length
                      ? '最终交付 ' + w.files.length + ' 份'
                      : '阶段成果 ' + w.tasks.filter((t) => t.files?.length).length + ' 组'}{' '}
                    ↗
                  </button>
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
                ) : (
                  mode === 'resume' && (
                    <p>
                      {w.rounds >= w.limit ? '请追加轮次。' : ''}
                      {w.usedMs >= w.budgetMs ? '请追加分钟。' : ''}
                      保留协作记录，可附上补充意见继续。
                    </p>
                  )
                )}
                {!(
                  w.phase === 'exhausted' &&
                  /^(?:决策轮次|轮数|运行时间|时间)(?:预算)?已耗尽[。！]?$/.test(w.summary?.trim() ?? '')
                ) &&
                  (w.summary || (mode === 'ended' && w.reason)) && <Rich text={w.summary || w.reason} clip />}
                {mode === 'ended' && <p>已保留本次协作记录，可查看阶段文件或再许一愿。</p>}
              </section>
              {(!live || w.files.length > 0) && (
                <div className="wt-secondary">
                  <Gallery {...gallery} more={() => go(3)} />
                </div>
              )}
              <Swimlane desk={desk} members={members} runs={runs} />
              <div className="wt-primary">{roster}</div>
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
              <section ref={usage} className="wt-card wt-usage">
                <h3>
                  用量构成 · {members.some((m) => m.tokens !== undefined) ? total.toLocaleString() : '未上报'}{' '}
                  Token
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
                  <details key={m.id}>
                    <summary>
                      <b style={{ color: m.color }}>●</b> {m.name}
                      <span>
                        {m.tokens?.toLocaleString() ?? '未上报'}　{percent(m.tokens)}
                      </span>
                    </summary>
                    <div className="wt-bar">
                      <span style={{ width: percent(m.tokens), background: m.color }} />
                    </div>
                    {!m.id &&
                      runs
                        .get(w.captain)
                        ?.turns.map((t, i) => (
                          <div key={t.turnId}>
                            {cost('第 ' + (i + 1) + ' 轮', t.usage?.totalTokens, m.color)}
                          </div>
                        ))}
                    {m.tasks.map((t) => (
                      <div key={wishTaskId(t)}>
                        {cost(
                          wishTaskId(t) + (t.partial ? '（部分）' : '') + ' · ' + intent(t),
                          t.tokens,
                          m.color,
                        )}
                      </div>
                    ))}
                  </details>
                ))}
              </section>
              <details ref={settings} className="wt-card wt-settings">
                <summary>原始愿望与执行配置</summary>
                <Rich text={node.goal ?? node.title} />
                {node.initialImages?.map((a) => (
                  <img key={a.blob.sha256} src={client.getBlobUrl(a.blob.sha256)} alt="愿望附件" />
                ))}
                <WishEditor config={config} value={d} locked onChange={() => {}} />
              </details>
            </div>
          )}
          {tab === 1 && <Timeline desk={desk} />}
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
              {role ? (
                (index.byRole.get(role) ?? []).map((t) => <TaskRow key={wishTaskId(t)} t={t} desk={desk} />)
              ) : (
                <>
                  {w.phase === 'thinking' && (
                    <button type="button" onClick={() => open({ turn: w.turn })}>
                      当前决策 ↗
                    </button>
                  )}
                  {w.timeline.map((r) => (
                    <button
                      type="button"
                      className="wt-card wt-plain"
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
