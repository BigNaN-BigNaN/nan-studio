import {
  type AnyCommand,
  type ArtifactTransferRef,
  type ConfigSnapshotPublic,
  type PlanNode,
  type PlanState,
  type RunId,
  type WishAction,
  type WishControl,
  type WishTask,
  type WorkState,
  wishElapsed,
  wishPhaseText,
  wishTaskId,
} from '@nan-studio/protocol';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { ConversationTranscript } from '../conversation/ConversationTranscript.js';
import { MarkdownView } from '../conversation/MarkdownView.js';
import { useConversationSession } from '../conversation/useConversationSession.js';
import { SaveWishTemplate } from './SaveWishTemplate.js';
import { WishEditor } from './WishTeam.js';

const taskStatus = {
  queued: '排队中',
  running: '执行中',
  blocked: '等待队长',
  completed: '已完成',
  cancelled: '已停止',
  failed: '失败',
};
const actionText = {
  dispatch_chat: '新开会话',
  dispatch_flow: '启动子规划',
  resolve_work: '队长代批',
  cancel_task: '叫停',
  schedule_check: '预约检查',
  wait: '继续等待',
  finish: '收口交付',
};
function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
function tokens(n?: number, partial?: boolean) {
  return n === undefined ? '未上报' : n.toLocaleString() + (partial ? '（部分）' : '');
}
function Activity({ runId }: { runId: RunId }) {
  const { runDetail, liveFrames } = useConversationSession({ runId });
  const frame = runDetail?.activeTurnId ? liveFrames[runDetail.activeTurnId]?.at(-1) : undefined;
  const line = runDetail?.lockWait
    ? '等待资源锁'
    : frame?.kind === 'reasoning'
      ? '正在分析'
      : frame?.kind === 'tool'
        ? '正在调用工具'
        : frame?.data.trim().slice(-110);
  return line ? <small className="wish-activity">{line}</small> : null;
}
type Focus = { gate?: WishAction | undefined; title: string; runId?: RunId; turn?: number; task?: WishTask };
function Peek({ view, files }: { view: Focus; files: (refs: readonly ArtifactTransferRef[]) => void }) {
  const { client } = useStudio();
  const session = useConversationSession({ runId: view.runId ?? null });
  const run = session.runDetail;
  const [all, whole] = useState(!view.turn);
  const focus = view.turn ? run?.turns[view.turn - 1] : undefined;
  const [work, setWork] = useState<WorkState>();
  const id = view.task?.workId;
  const gate = useRef<HTMLDivElement>(null);
  const ready = !!work;
  useLayoutEffect(() => {
    if (ready) gate.current?.scrollIntoView({ block: 'nearest' });
  }, [ready]);
  useEffect(() => {
    if (!id) return;
    let live = true;
    const load = async () => {
      const r = await client.getWork(id);
      if (r.ok && live) setWork(r.value);
    };
    void load();
    const timer = window.setInterval(() => void load(), 2500);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [client, id]);
  return (
    <div className="wish-peek">
      {view.task?.files?.length ? (
        <button type="button" onClick={() => files(view.task!.files!)}>
          预览与摘取 {view.task.files.length} 份交付
        </button>
      ) : null}
      {id ? (
        <>
          {work?.plan.nodes.map((n) => {
            const s = work.nodes[n.id];
            return (
              <section key={n.id} className="wish-box">
                <b>{n.name}</b>
                {s?.status === 'awaiting' && <p>{s.context.summary ?? '等待队长代批'}</p>}
                {s?.history.map((h) => (
                  <div
                    key={h.attempt}
                    {...(view.gate?.gateId === n.id && view.gate.attempt === h.attempt
                      ? { className: 'wish-focus', ref: gate }
                      : {})}
                  >
                    <small>第 {h.attempt} 次</small>
                    <p>{h.comment ?? h.rejection?.reason}</p>
                    {h.output?.summary && <MarkdownView text={h.output.summary} />}
                  </div>
                ))}
                {s?.status === 'failed' && <p>{s.error.message}</p>}
              </section>
            );
          }) ?? '读取子规划…'}
        </>
      ) : run ? (
        <>
          {focus && run.turns.length > 1 && (
            <button type="button" className="wish-jump" onClick={() => whole(!all)}>
              {all ? '只看选中轮次' : '查看完整会话（共 ' + run.turns.length + ' 轮）'}
            </button>
          )}
          <ConversationTranscript
            sessionKey={run.id + '-' + (all ? 'all' : view.turn)}
            turns={!all && focus ? [focus] : run.turns}
            transcripts={session.transcripts}
            liveFrames={session.liveFrames}
            inputTexts={session.inputTexts}
            focusTurnId={focus?.turnId}
            engine={run.config.engine}
            getBlobUrl={(sha) => client.getBlobUrl(sha)}
            compact
          />
        </>
      ) : (
        (session.loadError ?? '读取会话…')
      )}
    </div>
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
  const [view, setView] = useState<Focus>();
  const scroll = useRef<number | null>(null);
  function show(target?: Focus) {
    if (target && log.current?.clientHeight) scroll.current = log.current.scrollTop;
    setView(target);
  }
  const [tab, select] = useState(0);
  const [budget, openBudget] = useState(false);
  const [rounds, addRounds] = useState(0);
  const [minutes, addMinutes] = useState(0);
  const [advice, say] = useState('');
  const [invalid, flag] = useState(false);
  const [busy, lock] = useState(false);
  const [note, info] = useState('');
  const [now, tick] = useState(Date.now);
  const [reverse, flip] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const w = node.well;
  const base = { planId: plan.id, planNodeId: node.id };
  useEffect(() => {
    if (!w?.since) return;
    const timer = window.setInterval(() => tick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [w?.since]);
  const count = w?.timeline.length ?? 0;
  useLayoutEffect(() => {
    if (!log.current || view) return;
    if (scroll.current !== null) {
      log.current.scrollTop = scroll.current;
      scroll.current = null;
    } else if (tab === 0 && count) log.current.scrollTop = reverse ? 0 : log.current.scrollHeight;
  }, [count, reverse, view, tab]);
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
  const elapsed = wishElapsed(w, now);
  const running = w.phase === 'thinking' || w.phase === 'waiting',
    suspended = ['exhausted', 'unachieved', 'paused'].includes(w.phase);
  const active = w.tasks.filter((t) => ['running', 'blocked', 'queued'].includes(t.status));
  const reported = [w.captainTokens, ...w.tasks.map((t) => t.tokens)].filter((t) => t !== undefined);
  const total = tokens(
    reported.length ? reported.reduce((sum, n) => sum + n, 0) : undefined,
    !!w.partial || w.tasks.some((t) => t.partial || t.tokens === undefined),
  );
  function open(t: WishTask, gate?: WishAction) {
    show({
      title:
        t.label +
        ' · ' +
        (gate?.gateId ? '代批 ' + gate.gateId + ' 第 ' + gate.attempt + ' 次' : '第 ' + t.turn + ' 轮'),
      gate,
      task: t,
      ...(t.runId ? { runId: t.runId, turn: t.turn } : {}),
    });
  }
  function task(t: WishTask, live = false) {
    return (
      <button type="button" key={wishTaskId(t)} className="wish-link" onClick={() => open(t)}>
        <span>
          {t.key} · {t.workId ? '子规划' : '单聊'} · {t.label} #{t.turn}
          {live && t.status === 'running' && t.runId && <Activity runId={t.runId} />}
        </span>
        <small>{taskStatus[t.status]} ↗</small>
      </button>
    );
  }
  function action(a: WishAction, i: number, round: number) {
    const index = w!.timeline
      .slice(0, round)
      .flatMap((r) => r.actions)
      .filter((x) => x.key === a.key && x.type === 'dispatch_chat').length;
    const t = w!.tasks.find((t) => t.key === a.key && (t.workId || t.turn === index));
    const label = a.type === 'dispatch_chat' && a.mode === 'continue' ? '续聊' : actionText[a.type];
    return (
      <div key={i + '-' + a.type}>
        {t ? (
          <button type="button" className="wish-link" onClick={() => open(t, a)}>
            <span>
              {label} · {t.key} {t.label} #{t.turn}{' '}
              {a.type === 'resolve_work' &&
                a.decision &&
                { approve: '通过', reject: '打回', reply: '回复', signoff: '签收' }[a.decision]}
            </span>
            <small>{taskStatus[t.status]} ↗</small>
          </button>
        ) : (
          <small>
            {label} {a.afterSeconds ? a.afterSeconds + ' 秒后' : ''}
          </small>
        )}
      </div>
    );
  }
  return (
    <div className="wish-board">
      <div className="wish-line">
        <strong className="wish-star">✦ {wishPhaseText[w.phase]}</strong>
        <small>
          第 {w.rounds} / {w.limit} 轮 · {clock(elapsed)} / {w.budgetMs / 60000} 分钟
        </small>
      </div>
      <progress max={1} value={Math.min(1, Math.max(elapsed / w.budgetMs, w.rounds / w.limit))} />
      <details>
        <summary>
          {node.wish!.name} · 队长 {d.captain.ref || d.captain.engine} · 配置与愿望
        </summary>
        <p>{node.goal}</p>
        {node.initialImages?.map((a) => (
          <img key={a.blob.sha256} src={client.getBlobUrl(a.blob.sha256)} width={100} alt="愿望附件" />
        ))}
        <WishEditor config={config} value={node.wish!} onChange={set} locked />
      </details>
      <details>
        <summary>累计用量　{total} 词元</summary>
        <p>队长　{tokens(w.captainTokens, w.partial)}</p>
        {w.tasks.map((t) => (
          <div key={wishTaskId(t)}>
            {t.label} #{t.turn}　{tokens(t.tokens, t.partial)}
          </div>
        ))}
      </details>
      <div className="wish-tools">
        {running && (
          <button type="button" disabled={busy} onClick={() => void control({ action: 'pause' })}>
            暂停
          </button>
        )}
        {(running || suspended) && (
          <button type="button" disabled={busy} onClick={() => openBudget(!budget)}>
            {running ? '追加预算' : w.phase === 'paused' ? '继续执行' : '追加预算并继续'}
          </button>
        )}
        {(running || suspended || w.phase === 'pausing') && (
          <button
            type="button"
            className="danger"
            disabled={busy}
            onClick={() => {
              if (window.confirm('停止队长和全部团队任务？本次停止后不能原地继续。'))
                void control({ action: 'stop' });
            }}
          >
            停止许愿
          </button>
        )}
        {w.since === null && (
          <button
            type="button"
            onClick={async () => {
              if (
                await execute({
                  type: 'plan.branch_add',
                  kind: 'run',
                  title: node.title,
                  goal,
                  wish: d,
                  draft: true,
                  detached: true,
                  planId: plan.id,
                  ...(node.initialImages ? { images: node.initialImages } : {}),
                  ...(node.sourceRefs ? { sourceRefs: node.sourceRefs } : {}),
                })
              )
                info('已创建新草稿');
            }}
          >
            再许一愿
          </button>
        )}
        {saveTemplate}
      </div>
      {note && <small>{note}</small>}
      {budget && (
        <div className="wish-box">
          <div className="wish-row">
            <label>
              追加轮次
              <input
                type="number"
                min="0"
                value={rounds}
                onChange={(e) => addRounds(Number(e.target.value))}
              />
            </label>
            <label>
              追加分钟
              <input
                type="number"
                min="0"
                value={minutes}
                onChange={(e) => addMinutes(Number(e.target.value))}
              />
            </label>
          </div>
          {suspended && (
            <textarea
              placeholder="恢复时给队长的补充意见（可选）"
              value={advice}
              onChange={(e) => say(e.target.value)}
            />
          )}
          <div className="wish-line">
            新上限 {w.limit + rounds} 轮 · {w.budgetMs / 60000 + minutes} 分钟
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void control({ action: suspended ? 'resume' : 'extend', rounds, minutes, advice })
              }
            >
              确认{suspended ? '继续' : '追加'}
            </button>
          </div>
        </div>
      )}
      {w.summary && (
        <div className="wish-box">
          <MarkdownView text={w.summary} />
        </div>
      )}
      {active.length > 0 && (
        <details open>
          <summary>当前活动 · {active.length}</summary>
          {active.map((t) => task(t, true))}
        </details>
      )}
      <div className="wish-tabs">
        {['决策时间轴', '团队任务', '最终产出'].map((s, i) => (
          <button
            type="button"
            key={s}
            aria-pressed={tab === i}
            onClick={() => {
              select(i);
              show(undefined);
            }}
          >
            {s}
          </button>
        ))}
      </div>
      <div className="wish-split" data-detail={!!view}>
        <div className="wish-log" ref={log}>
          {tab === 0 && (
            <>
              <div className="wish-line">
                <small>共 {count} 次决策</small>
                <button type="button" onClick={() => flip(!reverse)}>
                  {reverse ? '最新在前' : '最早在前'}
                </button>
              </div>
              {(reverse ? [...w.timeline].reverse() : w.timeline).map((r) => (
                <section className="wish-round" key={r.round}>
                  <div className="wish-line">
                    <strong>第 {r.round} 轮</strong>
                    <small>{new Date(r.at).toLocaleTimeString()}</small>
                  </div>
                  <small>{r.reason}</small>
                  <p>{r.summary}</p>
                  <button
                    type="button"
                    className="wish-jump"
                    onClick={() =>
                      show({ title: '队长 · 第 ' + r.round + ' 轮', runId: w.captain, turn: r.turn })
                    }
                  >
                    前往队长本轮对话 ↗
                  </button>
                  {r.actions.map((a, i) => action(a, i, r.round))}
                </section>
              ))}
              {w.phase === 'thinking' && (
                <button
                  type="button"
                  className="wish-link"
                  onClick={() => show({ title: '队长 · 当前轮', runId: w.captain, turn: w.turn })}
                >
                  第 {w.rounds} 轮 · 正在决策 ↗
                </button>
              )}
              {w.notes.map((r) => (
                <p key={r.at + '-' + r.text}>
                  <small>
                    {new Date(r.at).toLocaleTimeString()}　{r.text}
                  </small>
                </p>
              ))}
            </>
          )}
          {tab === 1 && (
            <>
              <button
                type="button"
                className="wish-link"
                onClick={() => show({ title: '队长会话', runId: w.captain })}
              >
                队长 · {d.captain.ref || d.captain.engine}　{w.turn} 轮 ↗
              </button>
              {d.resources.map((r) => (
                <section key={r.id}>
                  <div className="wish-heading">{r.name}</div>
                  {w.tasks.filter((t) => t.resource === r.id).map((t) => task(t))}
                </section>
              ))}
            </>
          )}
          {tab === 2 && (
            <>
              {w.files.length ? (
                <button className="wish-link" type="button" onClick={() => files(w.files)}>
                  预览、下载或转为素材 · {w.files.length} 份文件 ↗
                </button>
              ) : (
                <p>暂无最终交付文件</p>
              )}
              {w.files.map((f) => (
                <p key={f.path + '-' + f.blob?.sha256 + '-' + f.summary}>
                  {f.path} · {f.summary}
                </p>
              ))}
              <div className="wish-heading">阶段性成果</div>
              {w.tasks
                .filter((t) => t.files?.length)
                .map((t) => (
                  <button
                    className="wish-link"
                    type="button"
                    key={wishTaskId(t)}
                    onClick={() => files(t.files!)}
                  >
                    {t.label} #{t.turn} · {t.files?.length} 份文件 ↗
                  </button>
                ))}
            </>
          )}
        </div>
        {view && (
          <aside>
            <div className="wish-line">
              <button type="button" onClick={() => show(undefined)}>
                ‹ 返回
              </button>
              <b>
                {node.title} / {view.title}
              </b>
            </div>
            <Peek
              key={view.title + view.task?.key}
              view={
                view.task
                  ? {
                      ...view,
                      task: w.tasks.find((t) => wishTaskId(t) === wishTaskId(view.task!)) ?? view.task,
                    }
                  : view
              }
              files={files}
            />
          </aside>
        )}
      </div>
    </div>
  );
}
