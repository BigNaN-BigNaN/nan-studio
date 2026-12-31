import {
  type AnyCommand,
  EXTERNAL_CLI_ENGINES,
  type ExternalCliEngineId,
  isWebFile,
  type PlanNode,
  type PlanNodeId,
  type PlanState,
  type WishAct,
  type WishAgentChoice,
  type WishCandidateNode,
  type WishCard,
  type WishMember,
  type WishMessage,
  type WishMilestoneNode,
  type WishRootNode,
  wishMissing,
  wishPhaseLabel,
  wishRemaining,
} from '@nan-studio/protocol';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { formatEngineLabel } from '../../studio/usageFormatters.js';
import { WebDocument } from '../canvas/materials/WebMaterial.js';
import { MarkdownView } from '../conversation/MarkdownView.js';
import { ModelConfigField } from '../engines/ModelSelect.js';
import { phaseTone, WishMeter, WishPill } from './WishMeter.js';
import './wishTree.css';

type NodeOf<T> = PlanNode & { readonly wishTree: T };
/** `ahead` counts our own saves that this render has not seen yet. */
type Act = (id: PlanNodeId, act: WishAct, ahead?: number) => Promise<boolean>;
type Files = (node: PlanNode) => void;

const lines = (s: string) =>
  s
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean);

export function ChoiceField({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value: WishAgentChoice | undefined;
  onChange: (value: WishAgentChoice) => void;
  disabled?: boolean;
}) {
  const { engines } = useStudio();
  const engine = value?.engine;
  const meta = engines.find((e) => e.id === engine);
  const picker = (
    <select
      aria-label={label + '的命令行引擎'}
      disabled={disabled}
      value={engine ?? ''}
      onChange={(e) => onChange({ engine: e.target.value as ExternalCliEngineId, model: '' })}
    >
      <option value="" disabled>
        选择引擎
      </option>
      {EXTERNAL_CLI_ENGINES.map((id) => (
        <option key={id} value={id}>
          {formatEngineLabel(id)}
        </option>
      ))}
    </select>
  );
  if (!engine) return picker;
  return (
    <>
      <ModelConfigField
        engineId={engine}
        {...(meta ? { engineMeta: meta } : {})}
        disabled={!!disabled}
        value={{ ...value?.modelConfig, ...(value?.model ? { model: value.model } : {}) }}
        onChange={(config) => onChange({ engine, model: config.model ?? '', modelConfig: config })}
        engineSelect={picker}
      />
      {!value?.model && <small className="wm-pick">请选择模型</small>}
    </>
  );
}

function Confirm({
  title,
  text,
  action,
  onCancel,
  onConfirm,
}: {
  title: string;
  text: string;
  action: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  return (
    <div className="wm-notice" role="alertdialog" aria-label={title}>
      <strong>{title}</strong>
      <p>{text}</p>
      <div className="wm-end">
        <button type="button" ref={cancel} onClick={onCancel}>
          取消
        </button>
        <button type="button" className="danger" onClick={onConfirm}>
          {action}
        </button>
      </div>
    </div>
  );
}

function Ask({
  title,
  placeholder,
  action,
  children,
  blocked = false,
  onCancel,
  onSubmit,
}: {
  title: string;
  placeholder: string;
  action: string;
  children?: ReactNode;
  blocked?: boolean;
  onCancel: () => void;
  onSubmit: (text: string) => void;
}) {
  const [text, setText] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => input.current?.focus(), []);
  return (
    <form
      className="wm-notice"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim() && !blocked) onSubmit(text.trim());
      }}
    >
      {children}
      <label>
        <strong>{title}</strong>
        <textarea
          ref={input}
          rows={3}
          value={text}
          placeholder={placeholder}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <div className="wm-end">
        <button type="button" onClick={onCancel}>
          取消
        </button>
        <button type="submit" className="primary" disabled={!text.trim() || blocked}>
          {action}
        </button>
      </div>
    </form>
  );
}

function Extend({
  onSubmit,
  onCancel,
}: {
  onSubmit: (minutes: number, turns: number) => void;
  onCancel?: () => void;
}) {
  const [minutes, setMinutes] = useState(30);
  const [turns, setTurns] = useState(10);
  return (
    <form
      className="wm-row"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(minutes, turns);
      }}
    >
      <label className="wm-number">
        追加分钟
        <input
          type="number"
          min={0}
          value={minutes}
          onChange={(e) => setMinutes(e.target.valueAsNumber || 0)}
        />
      </label>
      <label className="wm-number">
        追加轮数
        <input type="number" min={0} value={turns} onChange={(e) => setTurns(e.target.valueAsNumber || 0)} />
      </label>
      <button type="submit" disabled={!minutes && !turns}>
        追加预算
      </button>
      {onCancel && (
        <button type="button" className="wm-quiet" onClick={onCancel}>
          取消
        </button>
      )}
    </form>
  );
}

function Remaining({ m }: { m: WishMilestoneNode }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (m.since === null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(timer);
  }, [m.since]);
  if (!m.card) return null;
  const left = wishRemaining(m, Math.max(now, m.since ?? 0));
  return (
    <div className="wm-budget">
      <WishMeter left={left.ms / 60_000} total={m.card.budget.minutes} unit="分钟" />
      <WishMeter left={left.turns} total={m.card.budget.turns} unit="轮" />
    </div>
  );
}

/** Reads as a list. It only turns into an input when the user wants to change it. */
function Field({
  title,
  items,
  onChange,
  empty = '没有',
}: {
  title: string;
  items: readonly string[];
  onChange: (items: readonly string[]) => void;
  empty?: string;
}) {
  const [text, setText] = useState<string>();
  const editing = text !== undefined;
  return (
    <section className="wm-field">
      <div className="wm-field-head">
        <h4>{title}</h4>
        <button
          type="button"
          className="wm-quiet"
          aria-label={(editing ? '完成修改：' : '修改：') + title}
          onClick={() => setText(editing ? undefined : items.join('\n'))}
        >
          {editing ? '完成' : '修改'}
        </button>
      </div>
      {editing ? (
        <textarea
          aria-label={title + '，每行一条'}
          rows={Math.max(3, items.length + 1)}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            onChange(lines(e.target.value));
          }}
        />
      ) : items.length ? (
        <ul>
          {items.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
      ) : (
        <small>{empty}</small>
      )}
    </section>
  );
}

const sections = [
  ['deliver', '交付'],
  ['ask', '要你拍板的'],
  ['team', '团队'],
  ['scope', '范围'],
  ['budget', '预算'],
] as const;

function Draft({
  root,
  node,
  act,
}: {
  root: NodeOf<WishRootNode>;
  node: NodeOf<WishMilestoneNode>;
  act: Act;
}) {
  const m = node.wishTree;
  const saved = m.card!;
  const [card, setCard] = useState(saved);
  const [base, setBase] = useState(m.rev);
  const [at, setAt] = useState<(typeof sections)[number][0]>('deliver');
  const [open, setOpen] = useState('');
  const [why, setWhy] = useState('');
  const [bulk, setBulk] = useState<WishAgentChoice>();
  const [busy, setBusy] = useState(false);
  // A newer plan from the lead replaces the form. Saving our own edits also lands here.
  if (base !== m.rev) {
    setBase(m.rev);
    setCard(saved);
  }
  const planning = root.wishTree.planning.status === 'running';
  const locked = busy || planning;
  const dirty = JSON.stringify(card) !== JSON.stringify(saved);
  const delivery = (c: WishCard) => JSON.stringify([c.outcomes, c.variants, c.acceptance, c.excluded]);
  const stale = !!m.teamStale || delivery(card) !== delivery(saved);
  const missing = wishMissing({ ...m, card, teamStale: stale }, root.wishTree.lead);
  const set = (next: Partial<WishCard>) => setCard({ ...card, ...next });
  const patch = (id: string, next: Partial<WishMember>) =>
    set({ team: card.team.map((a) => (a.id === id ? { ...a, ...next } : a)) });
  async function save() {
    return !dirty || act(node.id, { kind: 'edit_card', card });
  }
  async function run(next: WishAct) {
    setBusy(true);
    try {
      if (await save()) await act(node.id, next, dirty ? 1 : 0);
    } finally {
      setBusy(false);
    }
  }
  const unanswered = card.questions.filter((q) => !q.answer?.trim()).length;
  const unset = card.team.filter((a) => !a.choice?.model || !a.prompt.trim()).length;
  const status: Record<string, [string, boolean]> = {
    deliver: [card.variants.length + ' 份', false],
    ask: unanswered ? [unanswered + ' 个待答', true] : [card.questions.length ? '已答' : '没有', false],
    team: stale ? ['需重新规划', true] : unset ? ['差 ' + unset + ' 个', true] : ['已选好', false],
    scope: [card.scope.length + ' 条', false],
    budget:
      card.budget.minutes > 0 && card.budget.turns > 0
        ? [card.budget.minutes + ' 分钟', false]
        : ['没填', true],
  };
  const checker = card.team.find((a) => a.role === 'checker')?.choice;
  const same =
    checker?.model &&
    card.team.some(
      (a) => a.role === 'maker' && a.choice?.engine === checker.engine && a.choice.model === checker.model,
    );
  return (
    <>
      <div className="wm-head">
        <WishPill tone="wait">待开工</WishPill>
        <span className="wm-missing" role="status">
          {planning
            ? '负责人正在规划…'
            : missing.length
              ? '还差：' + missing.join('、')
              : '都填好了，可以开工'}
        </span>
        <div className="wm-head-actions">
          <button type="button" disabled={!dirty || locked} onClick={() => void save()}>
            保存修改
          </button>
          <button
            type="button"
            className="primary"
            data-testid="wish-start"
            disabled={!!missing.length || locked}
            onClick={() => void run({ kind: 'start' })}
          >
            开工
          </button>
        </div>
      </div>
      <div className="wm-split">
        <nav className="wm-nav" aria-label="开工前确认">
          {sections.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={at === id} onClick={() => setAt(id)}>
              {label}
              <small data-need={status[id]![1]}>{status[id]![0]}</small>
            </button>
          ))}
        </nav>
        <fieldset className="wm-view" key={at} disabled={locked}>
          {at === 'deliver' && (
            <>
              <p className="wm-lede">{card.why}</p>
              <Field title="到时你能" items={card.outcomes} onChange={(outcomes) => set({ outcomes })} />
              <section className="wm-field">
                <h4>交 {card.variants.length} 份</h4>
                <div>
                  {card.variants.map((v) => (
                    <div className="wm-variant" key={v.id}>
                      <b>{v.id}</b>
                      <span>
                        <strong>{v.name}</strong>
                        <small>{v.tradeoff}</small>
                      </span>
                      {card.variants.length > 1 && (
                        <button
                          type="button"
                          className="wm-quiet"
                          aria-label={'不要 ' + v.id + ' ' + v.name}
                          onClick={() => set({ variants: card.variants.filter((x) => x.id !== v.id) })}
                        >
                          不要这份
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </section>
              <Field
                title="怎么验收"
                items={card.acceptance}
                onChange={(acceptance) => set({ acceptance })}
              />
              <Field title="这次不做" items={card.excluded} onChange={(excluded) => set({ excluded })} />
              <small>改了这里，团队需要重新规划。</small>
            </>
          )}
          {at === 'ask' &&
            (card.questions.length ? (
              card.questions.map((q) => {
                const answer = (value: string) =>
                  set({
                    questions: card.questions.map((x) => (x.id === q.id ? { ...x, answer: value } : x)),
                  });
                return (
                  <section className="wm-question" key={q.id}>
                    <h4>{q.text}</h4>
                    <p className="wm-lede">负责人建议：{q.advice}</p>
                    <div className="wm-options">
                      {q.options.map((o) => (
                        <button key={o} type="button" aria-pressed={q.answer === o} onClick={() => answer(o)}>
                          {o}
                        </button>
                      ))}
                    </div>
                    <input
                      aria-label={'回答：' + q.text}
                      placeholder="或者自己写"
                      value={q.options.includes(q.answer ?? '') ? '' : (q.answer ?? '')}
                      onChange={(e) => answer(e.target.value)}
                    />
                  </section>
                );
              })
            ) : (
              <p className="wm-lede">这一步没有需要你拍板的事。</p>
            ))}
          {at === 'team' && (
            <>
              {stale && (
                <div className="wm-notice" data-tone="wait" role="alert">
                  交付改过了，现在的提示词可能对不上，请重新规划团队。
                </div>
              )}
              <div className="wm-row">
                <span>全部成员用</span>
                <span className="wm-choice">
                  <ChoiceField label="全部成员" value={bulk} onChange={setBulk} />
                </span>
                <button
                  type="button"
                  disabled={!bulk?.model}
                  onClick={() => bulk && set({ team: card.team.map((a) => ({ ...a, choice: bulk })) })}
                >
                  应用
                </button>
              </div>
              <div className="wm-members">
                <div className="wm-member">
                  <span className="wm-member-main">
                    <strong>负责人</strong>
                    <span>只调度，不亲自动手</span>
                  </span>
                  <span className="wm-choice">
                    <ChoiceField
                      label="负责人"
                      value={root.wishTree.lead}
                      onChange={(lead) => void act(root.id, { kind: 'set_lead', lead })}
                    />
                  </span>
                </div>
                {card.team.map((a) => (
                  <div className="wm-member" key={a.id}>
                    <span className="wm-member-main">
                      <strong>{a.name}</strong>
                      <span title={a.duty}>
                        {a.duty}
                        {a.edited ? '，提示词你改过' : ''}
                      </span>
                    </span>
                    <span className="wm-choice">
                      <ChoiceField
                        label={a.name}
                        value={a.choice}
                        onChange={(choice) => patch(a.id, { choice })}
                      />
                    </span>
                    <button
                      type="button"
                      className="wm-quiet"
                      aria-expanded={open === a.id}
                      onClick={() => setOpen(open === a.id ? '' : a.id)}
                    >
                      {open === a.id ? '收起' : '提示词'}
                    </button>
                    {open === a.id && (
                      <>
                        <textarea
                          rows={10}
                          aria-label={a.name + '的提示词'}
                          value={a.prompt}
                          onChange={(e) => patch(a.id, { prompt: e.target.value })}
                        />
                        <button
                          type="button"
                          onClick={() => void run({ kind: 'replan', reason: why, member: a.id })}
                        >
                          让负责人重写这个
                        </button>
                      </>
                    )}
                  </div>
                ))}
              </div>
              {same && <small>检查员和制作用了同一个模型，建议换一个，免得有一样的盲区。</small>}
              <section className="wm-field">
                <h4>对团队不满意？</h4>
                <div className="wm-row">
                  <input
                    aria-label="重新规划的原因"
                    placeholder="哪里不合适，可不填"
                    value={why}
                    onChange={(e) => setWhy(e.target.value)}
                  />
                  <button type="button" onClick={() => void run({ kind: 'replan', reason: why })}>
                    重新规划
                  </button>
                  {m.previousCard && (
                    <button
                      type="button"
                      className="wm-quiet"
                      onClick={() => void run({ kind: 'restore_plan' })}
                    >
                      换回上一版
                    </button>
                  )}
                </div>
              </section>
            </>
          )}
          {at === 'scope' && (
            <>
              <Field title="范围" items={card.scope} onChange={(scope) => set({ scope })} />
              <p className="wm-lede">每份成品有自己的目录，不会改动你的项目。</p>
            </>
          )}
          {at === 'budget' && (
            <>
              <div className="wm-row">
                {(
                  [
                    ['minutes', '分钟'],
                    ['turns', '轮'],
                  ] as const
                ).map(([k, label]) => (
                  <label className="wm-number" key={k}>
                    <input
                      type="number"
                      min={1}
                      value={card.budget[k] || ''}
                      onChange={(e) =>
                        set({ budget: { ...card.budget, [k]: Math.trunc(e.target.valueAsNumber) || 0 } })
                      }
                    />
                    {label}
                  </label>
                ))}
              </div>
              <p className="wm-lede">
                开工时是满的，边做边扣，任何一个扣完就停下来找你。负责人和成员每触发一次扣一轮，暂停和等你的时候不扣时间。
              </p>
            </>
          )}
        </fieldset>
      </div>
    </>
  );
}

function Timeline({ node, files }: { node: NodeOf<WishMilestoneNode>; files: Files }) {
  const m = node.wishTree;
  const [picked, setPicked] = useState<number>();
  const list = useRef<HTMLDivElement>(null);
  const at = picked ?? m.messages.length - 1;
  const message = m.messages[at] as WishMessage | undefined;
  // The files shown with a handover are those the sender had finished by then.
  const task = m.tasks.find((t) => t.id === message?.task);
  const source = m.tasks.find((t) => t.id === task?.relayedFrom);
  const delivered = source?.files ?? task?.files ?? [];
  const count = m.messages.length;
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow new messages while nothing is picked
  useEffect(() => {
    if (picked === undefined) list.current?.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }, [count, picked]);
  return (
    <div className="wm-split" data-detail={picked !== undefined}>
      <div className="wm-line">
        <div className="wm-team">
          {m.card?.team.map((a) => (
            <span
              key={a.id}
              data-on={m.tasks.some((t) => t.member === a.id && ['running', 'queued'].includes(t.status))}
            >
              {a.name}
            </span>
          ))}
        </div>
        {!count && <p className="wm-lede">负责人正在安排，稍等一下。</p>}
        <div ref={list}>
          {m.messages.map((x, i) => (
            <button
              key={x.task ?? x.at + x.from + x.text}
              type="button"
              className="wm-message"
              aria-pressed={i === at}
              data-returned={!!x.returned}
              data-user={x.from === '你'}
              onClick={() => setPicked(i)}
            >
              <span className="wm-who">
                <span>
                  {x.from} → {x.to}
                </span>
                <small>
                  {new Date(x.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                </small>
              </span>
              <span className="wm-text">{x.text}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="wm-view" key={at}>
        <button type="button" className="wm-back" onClick={() => setPicked(undefined)}>
          返回时间轴
        </button>
        {message && (
          <>
            <div>
              <h3>
                {message.from} → {message.to}
              </h3>
              {message.relayed && <small>由负责人转交</small>}
            </div>
            {delivered.length > 0 && (
              <div className="wm-files">
                <span>
                  <strong>过程交付 {(source ?? task)!.variant}</strong>
                  <small>还在制作中，可以看和留言，不能选定</small>
                </span>
                <button type="button" onClick={() => files({ ...node, artifactRefs: delivered } as PlanNode)}>
                  查看文件
                </button>
              </div>
            )}
            <section className="wm-block">
              {message.original !== undefined && <h4>负责人的要求</h4>}
              <MarkdownView text={message.text} />
            </section>
            {message.original !== undefined && (
              <section className="wm-block">
                <h4>{message.from}的原话</h4>
                <MarkdownView text={message.original || '没有留下文字'} />
              </section>
            )}
            {task?.reply ? (
              <section className="wm-block">
                <h4>{message.to}的回复</h4>
                <MarkdownView text={task.reply} />
              </section>
            ) : (
              task && ['running', 'queued'].includes(task.status) && <small>{message.to}正在处理…</small>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Product({ node, files }: { node: NodeOf<WishCandidateNode>; files: Files }) {
  const c = node.wishTree;
  const attachments = c.files.flatMap((f) => (f.blob ? [{ name: f.path ?? '文件', blob: f.blob }] : []));
  const page =
    attachments.find((f) => /(^|[\\/])index\.html?$/i.test(f.name) && isWebFile(f)) ??
    attachments.find((f) => isWebFile(f));
  const [copied, setCopied] = useState('');
  const list = (title: string, items: readonly string[]) =>
    items.length > 0 && (
      <section>
        <h4>{title}</h4>
        <ul>
          {items.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
      </section>
    );
  const copy = () =>
    navigator.clipboard.writeText(c.acceptance.location).then(
      () => setCopied('已复制'),
      () => setCopied('复制失败'),
    );
  return (
    <div className="wm-product">
      <div className="wm-preview">
        {page ? (
          <WebDocument key={node.id} files={attachments} entry={page} source="" />
        ) : (
          <div className="wm-empty">这份成品不能在这里直接打开，请按说明验收。</div>
        )}
      </div>
      <div className="wm-notes">
        <p>{c.summary}</p>
        {list('建议试一试', c.acceptance.steps)}
        {list('已知问题', c.acceptance.issues)}
        {list('没验证', c.acceptance.notVerified)}
        {list('没做', c.acceptance.notDone)}
        <section>
          <h4>打开</h4>
          <p>{c.acceptance.open}</p>
          <span className="wm-path" title={c.acceptance.location}>
            {c.acceptance.location}
          </span>
          <div className="wm-row">
            <button type="button" onClick={() => void copy()}>
              {copied || '复制目录'}
            </button>
            <button type="button" onClick={() => files(node)}>
              文件与素材
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}

function Choose({
  milestone,
  candidates,
  initial,
  act,
  files,
}: {
  milestone: NodeOf<WishMilestoneNode>;
  candidates: readonly NodeOf<WishCandidateNode>[];
  initial: PlanNodeId | undefined;
  act: Act;
  files: Files;
}) {
  const [id, setId] = useState(initial);
  const [form, setForm] = useState<'revise' | 'mix' | 'reject' | 'extend'>();
  const [mixed, setMixed] = useState<readonly PlanNodeId[]>([]);
  const { phase } = milestone.wishTree;
  const open = phase === 'choosing';
  const ended = phase === 'achieved' || phase === 'stopped';
  // Start with the first of a fresh batch, or with the newest one after a rework.
  const newest = candidates.at(-1);
  const reworked =
    !!newest &&
    (/\d/.test(newest.wishTree.label) ||
      newest.wishTree.basedOn?.some((x) => candidates.some((c) => c.id === x)));
  const current = candidates.find((c) => c.id === id) ?? (reworked ? newest : candidates[0]);
  if (!current) return <p>还没有成品。</p>;
  const label = current.wishTree.label;
  const send = async (target: PlanNodeId, next: WishAct) => {
    if (await act(target, next)) setForm(undefined);
  };
  const close = () => setForm(undefined);
  return (
    <div className="wm-choose">
      <div className="wm-tabs" role="tablist" aria-label="成品">
        {candidates.map((c) => (
          <button
            key={c.id}
            type="button"
            role="tab"
            aria-selected={c.id === current.id}
            title={c.wishTree.summary}
            onClick={() => setId(c.id)}
          >
            {c.title}
            {c.wishTree.status === 'accepted' ? '，已选定' : ''}
          </button>
        ))}
      </div>
      <Product key={current.id} node={current} files={files} />
      {form === 'revise' && (
        <Ask
          title={'改改 ' + label}
          placeholder="哪里要改？原来的会保留"
          action="开始改"
          onCancel={close}
          onSubmit={(text) => void send(current.id, { kind: 'revise', text })}
        />
      )}
      {form === 'reject' && (
        <Ask
          title="都不对，打回重做"
          placeholder="哪里不对？现有的几份都会保留，重做会消耗剩余预算"
          action="打回"
          onCancel={close}
          onSubmit={(text) => void send(milestone.id, { kind: 'reject', text })}
        />
      )}
      {form === 'mix' && (
        <Ask
          title="各要哪部分"
          placeholder="例如：用 A 的布局，加上 B 的配色"
          action="重新做一份"
          blocked={mixed.length < 2}
          onCancel={close}
          onSubmit={(text) => void send(milestone.id, { kind: 'mix', candidates: mixed, text })}
        >
          <div className="wm-row">
            <span>至少选两份</span>
            {candidates.map((c) => (
              <label key={c.id} className="wm-check">
                <input
                  type="checkbox"
                  checked={mixed.includes(c.id)}
                  onChange={(e) =>
                    setMixed(e.target.checked ? [...mixed, c.id] : mixed.filter((x) => x !== c.id))
                  }
                />
                {c.title}
              </label>
            ))}
          </div>
        </Ask>
      )}
      {form === 'extend' && (
        <div className="wm-notice">
          <Extend
            onCancel={close}
            onSubmit={(minutes, turns) => void send(milestone.id, { kind: 'extend', minutes, turns })}
          />
        </div>
      )}
      {!form && (
        <div className="wm-foot">
          {open ? (
            <>
              <button type="button" className="wm-quiet" onClick={() => setForm('reject')}>
                都不对，打回
              </button>
              <button type="button" className="wm-quiet" onClick={() => setForm('extend')}>
                追加预算
              </button>
              {candidates.length > 1 && (
                <button
                  type="button"
                  className="wm-push"
                  onClick={() => {
                    setMixed([current.id]);
                    setForm('mix');
                  }}
                >
                  混着选
                </button>
              )}
              <button
                type="button"
                className={candidates.length > 1 ? '' : 'wm-push'}
                onClick={() => setForm('revise')}
              >
                改改这份
              </button>
              <button
                type="button"
                className="primary"
                data-testid="wish-choose"
                onClick={() => void act(current.id, { kind: 'choose' })}
              >
                就它，{label}
              </button>
            </>
          ) : ended ? (
            <button
              type="button"
              className="wm-push"
              onClick={() => void act(current.id, { kind: 'restart' })}
            >
              从 {label} 重新开始
            </button>
          ) : (
            <small>新的一版还在做，做好后一起选。</small>
          )}
        </div>
      )}
    </div>
  );
}

function Root({ node, act }: { node: NodeOf<WishRootNode>; act: Act }) {
  const w = node.wishTree;
  const u = w.understanding;
  const group = (title: string, items: readonly string[]) =>
    items.length > 0 && (
      <section className="wm-field">
        <h4>{title}</h4>
        <ul>
          {items.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
      </section>
    );
  return (
    <>
      <div className="wm-head">
        <WishPill
          tone={w.planning.status === 'running' ? 'run' : w.planning.status === 'failed' ? 'danger' : 'idle'}
        >
          {w.planning.status === 'running'
            ? '规划中'
            : w.planning.status === 'failed'
              ? '规划失败'
              : '已规划'}
        </WishPill>
        <span className="wm-choice">
          <span>负责人</span>
          <ChoiceField
            label="负责人"
            value={w.lead}
            onChange={(lead) => void act(node.id, { kind: 'set_lead', lead })}
          />
        </span>
      </div>
      <div className="wm-view">
        {w.planning.status === 'failed' && (
          <div className="wm-notice" role="alert">
            <p>{w.planning.message}</p>
            <div className="wm-end">
              <button
                type="button"
                className="primary"
                onClick={() => void act(node.id, { kind: 'retry_plan' })}
              >
                重试
              </button>
            </div>
          </div>
        )}
        <p>{node.goal ?? node.title}</p>
        {w.changes && (
          <section className="wm-field">
            <h4>最近一次重排</h4>
            <p>{w.changes}</p>
          </section>
        )}
        {group('你说过的', u.said)}
        {group('负责人猜的', u.guessed)}
        {group('你可能没想到的', u.unconsidered)}
        {w.remarks.length > 1 && (
          <section className="wm-field">
            <h4>一路上的留言和选择</h4>
            <ol>
              {w.remarks.slice(1).map((r) => (
                <li key={r.at + r.kind + r.text}>{r.text}</li>
              ))}
            </ol>
          </section>
        )}
      </div>
    </>
  );
}

export function WishTreePanel({
  plan,
  node,
  execute,
  files,
  error,
}: {
  plan: PlanState;
  node: PlanNode;
  execute: (cmd: AnyCommand) => Promise<boolean>;
  files: Files;
  error?: string | undefined;
}) {
  const tree = node.wishTree!;
  const nodes = plan.nodes.filter((n) => n.wishTree?.treeId === tree.treeId);
  const root = nodes.find((n) => n.wishTree?.role === 'wish') as NodeOf<WishRootNode> | undefined;
  const milestone = (
    tree.role === 'milestone'
      ? node
      : tree.role === 'candidate'
        ? nodes.find((n) => n.id === tree.milestone)
        : undefined
  ) as NodeOf<WishMilestoneNode> | undefined;
  const [history, setHistory] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [note, setNote] = useState('');
  const act: Act = (id, next, ahead = 0) => {
    const target = plan.nodes.find((n) => n.id === id);
    if (!target?.wishTree) return Promise.resolve(false);
    return execute({
      type: 'plan.wish_act',
      planId: plan.id,
      planNodeId: id,
      rev: target.wishTree.rev + ahead,
      act: next,
    });
  };
  if (!root) return <p>找不到所属的愿望。</p>;
  const m = milestone?.wishTree;
  const candidates = nodes.filter(
    (n) => n.wishTree?.role === 'candidate' && n.wishTree.milestone === milestone?.id,
  ) as NodeOf<WishCandidateNode>[];
  const working = m?.phase === 'making' || m?.phase === 'checking';
  const ended = m?.phase === 'achieved' || m?.phase === 'stopped';
  const products = candidates.length > 0 && (m?.phase === 'choosing' || ended || tree.role === 'candidate');
  const canNote = !m || (m.phase !== 'draft' && !ended);

  let body: ReactNode;
  if (!milestone || !m) body = <Root node={root} act={act} />;
  else if (m.phase === 'draft')
    body = m.card ? (
      <Draft key={milestone.id} root={root} node={milestone} act={act} />
    ) : (
      <div className="wm-view">
        <p>{milestone.goal ?? milestone.title}</p>
        <p className="wm-lede">
          还没轮到这一步。前面的里程碑选定后，负责人会写出完整约定，也可能调整或去掉它。
        </p>
      </div>
    );
  else if (products && !history)
    body = (
      <Choose
        key={milestone.id}
        milestone={milestone}
        candidates={candidates}
        initial={tree.role === 'candidate' ? node.id : undefined}
        act={act}
        files={files}
      />
    );
  else body = <Timeline key={milestone.id} node={milestone} files={files} />;

  return (
    <div className="wish-tree">
      {m && m.phase !== 'draft' && (
        <div className="wm-head">
          <WishPill tone={phaseTone[m.phase]} testId="wish-phase">
            {wishPhaseLabel[m.phase]}
          </WishPill>
          <Remaining m={m} />
          <div className="wm-head-actions">
            {products && (
              <button type="button" onClick={() => setHistory(!history)}>
                {history ? '看成品' : '看时间轴'}
              </button>
            )}
            {working && (
              <button type="button" onClick={() => void act(milestone!.id, { kind: 'pause' })}>
                暂停
              </button>
            )}
            {m.phase === 'paused' && (
              <button
                type="button"
                className="primary"
                onClick={() => void act(milestone!.id, { kind: 'resume' })}
              >
                继续
              </button>
            )}
            {!ended && (
              <button type="button" className="wm-quiet" onClick={() => setStopping(true)}>
                停止
              </button>
            )}
          </div>
        </div>
      )}
      {stopping && milestone && (
        <Confirm
          title={'停止「' + milestone.title + '」？'}
          text="正在做的会中断，不能再继续这个里程碑。已有成品和过程交付都保留，可以从以前的成品重新开始。"
          action="停止"
          onCancel={() => setStopping(false)}
          onConfirm={() => {
            setStopping(false);
            void act(milestone.id, { kind: 'stop' });
          }}
        />
      )}
      {m?.phase === 'deciding' && m.decision && milestone && (
        <div className="wm-notice" data-tone="wait" role="alert">
          <strong>需要你决定</strong>
          <p>{m.decision.reason}</p>
          <div className="wm-options">
            {m.decision.options.map((o) => (
              <button
                key={o}
                type="button"
                onClick={() => void act(milestone.id, { kind: 'decide', text: o })}
              >
                {o}
              </button>
            ))}
            <button type="button" onClick={() => void act(milestone.id, { kind: 'show_existing' })}>
              先看现有的版本
            </button>
          </div>
          <Extend onSubmit={(minutes, turns) => void act(milestone.id, { kind: 'extend', minutes, turns })} />
        </div>
      )}
      {error && (
        <p className="wm-error" role="alert">
          {error}
        </p>
      )}
      {body}
      {canNote && (
        <form
          className="wm-note"
          onSubmit={(e) => {
            e.preventDefault();
            const text = note.trim();
            if (!text) return;
            const target = milestone ?? root;
            const next: WishAct = m?.phase === 'deciding' ? { kind: 'decide', text } : { kind: 'note', text };
            void act(target.id, next).then((ok) => ok && setNote(''));
          }}
        >
          <input
            aria-label="给负责人留言"
            placeholder={m?.phase === 'deciding' ? '直接写下你的决定' : '给负责人留言，不用先暂停'}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <button type="submit" disabled={!note.trim()}>
            发送
          </button>
        </form>
      )}
    </div>
  );
}
