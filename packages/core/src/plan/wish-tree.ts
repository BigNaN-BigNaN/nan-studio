import {
  EXTERNAL_CLI_ENGINES,
  type PlanEdge,
  type PlanNode,
  type PlanNodeId,
  type PlanNodeStatus,
  type PlanState,
  type RunId,
  type WishAcceptance,
  type WishAct,
  type WishAgentChoice,
  type WishCandidateNode,
  type WishCard,
  type WishJob,
  type WishMember,
  type WishMessage,
  type WishMilestoneNode,
  type WishPlanRequest,
  type WishRemark,
  type WishRootNode,
  type WishTreeNode,
  type WishTreeTask,
  wishMissing,
  wishRemaining,
} from '@nan-studio/protocol';

import type { DecideContext } from '../kernel/decider.js';

export interface WishChange {
  readonly nodes: readonly PlanNode[];
  readonly edges?: readonly PlanEdge[];
  readonly removedNodeIds?: readonly PlanNodeId[];
}
type Outcome = WishChange | string;
type Ctx = Pick<DecideContext, 'nowMs' | 'newId'>;
type Of<R extends WishTreeNode['role']> = PlanNode & {
  readonly wishTree: Extract<WishTreeNode, { role: R }>;
};

export const LEAD = '负责人';
export const USER = '你';
const FORMAT_RETRIES = 2;
const WATCHDOG_MS = 10 * 60_000;

const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter(text).map((s) => s.trim()) : []);
const count = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) > 0 && Number(v) <= 100_000;

export function wishOf<R extends WishTreeNode['role']>(
  state: PlanState,
  id: PlanNodeId | undefined,
  role: R,
): Of<R> | undefined {
  const node = state.nodes.find((n) => n.id === id);
  return node?.wishTree?.role === role ? (node as Of<R>) : undefined;
}
function treeNodes<R extends WishTreeNode['role']>(state: PlanState, treeId: PlanNodeId, role: R) {
  return state.nodes.filter((n) => n.wishTree?.role === role && n.wishTree.treeId === treeId) as Of<R>[];
}
export function validChoice(c: WishAgentChoice | undefined): c is WishAgentChoice {
  return !!c && EXTERNAL_CLI_ENGINES.includes(c.engine) && text(c.model);
}

const milestoneStatus: Record<WishMilestoneNode['phase'], PlanNodeStatus> = {
  draft: 'draft',
  making: 'running',
  checking: 'running',
  pausing: 'running',
  deciding: 'awaiting_approval',
  choosing: 'awaiting_approval',
  paused: 'waiting',
  achieved: 'completed',
  stopped: 'cancelled',
};
export function withMilestone(node: PlanNode, m: WishMilestoneNode): PlanNode {
  return { ...node, draft: m.phase === 'draft', status: milestoneStatus[m.phase], wishTree: m };
}
function withRoot(node: PlanNode, w: WishRootNode): PlanNode {
  const status = { idle: 'completed', running: 'running', failed: 'failed' } as const;
  return { ...node, status: status[w.planning.status], wishTree: w };
}
function edge(ctx: Ctx, from: PlanNodeId, to: PlanNodeId, draft: boolean): PlanEdge {
  return { id: ctx.newId('plan_edge'), from, to, kind: 'branch', draft };
}
function ask(node: Of<'wish'>, request: WishPlanRequest, ctx: Ctx, more: Partial<WishRootNode> = {}) {
  return withRoot(node, {
    ...node.wishTree,
    ...more,
    rev: node.wishTree.rev + 1,
    planning: { status: 'running', runId: ctx.newId('run'), attempt: 1, request },
  });
}
function remark(w: WishRootNode, item: Omit<WishRemark, 'at'>, ctx: Ctx) {
  return [...w.remarks, { at: ctx.nowMs, ...item }];
}
function stopClock(m: WishMilestoneNode, now: number) {
  return { usedMs: m.usedMs + (m.since === null ? 0 : Math.max(0, now - m.since)), since: null };
}

export function startWishTree(
  state: PlanState,
  cmd: {
    readonly text: string;
    readonly lead: WishAgentChoice;
    readonly images?: PlanNode['initialImages'];
    readonly materialIds?: readonly string[];
    readonly workspaceId?: PlanNode['workspaceId'];
  },
  ctx: Ctx,
): Outcome {
  if (!text(cmd.text)) return '请写下你的愿望';
  if (!validChoice(cmd.lead)) return '请选择负责人的命令行引擎和模型';
  const workspaceId = cmd.workspaceId ?? state.defaultWorkspaceId;
  const id = ctx.newId('plan_node');
  const goal = cmd.text.trim();
  return {
    nodes: [
      {
        id,
        kind: 'run',
        title: goal.split('\n')[0]!.slice(0, 26),
        goal,
        draft: false,
        status: 'running',
        ...(workspaceId ? { workspaceId } : {}),
        ...(cmd.images?.length ? { initialImages: cmd.images } : {}),
        ...(cmd.materialIds?.length ? { sourceRefs: { nodeIds: [], materialIds: cmd.materialIds } } : {}),
        wishTree: {
          role: 'wish',
          treeId: id,
          rev: 1,
          lead: cmd.lead,
          remarks: [
            {
              at: ctx.nowMs,
              text: goal,
              kind: 'wish',
              ...(cmd.images?.length ? { images: cmd.images } : {}),
              ...(cmd.materialIds?.length ? { materialIds: cmd.materialIds } : {}),
            },
          ],
          understanding: { said: [], guessed: [], unconsidered: [] },
          planning: {
            status: 'running',
            runId: ctx.newId('run'),
            attempt: 1,
            request: { reason: '用户刚许下愿望，请提出第一个里程碑' },
          },
        },
      },
    ],
  };
}

function parseJson(raw: string): Record<string, unknown> {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end < start) throw Error('回复里没有 JSON 对象');
  const value: unknown = JSON.parse(raw.slice(start, end + 1));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('需要一个 JSON 对象');
  return value as Record<string, unknown>;
}
const record = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/** Reject a card the lead cannot be held to. User choices are checked later, at start. */
function parseCard(raw: unknown): WishCard {
  const c = record(raw);
  const outcomes = texts(c['outcomes']);
  const acceptance = texts(c['acceptance']);
  if (!text(c['why'])) throw Error('缺少 why：为什么先做这一步');
  if (!outcomes.length) throw Error('缺少 outcomes：到时用户能做哪几件事');
  if (!acceptance.length) throw Error('缺少 acceptance：用户怎么验收');
  const variants = (Array.isArray(c['variants']) ? c['variants'] : []).map((v, i) => {
    const x = record(v);
    if (!text(x['name']) || !text(x['tradeoff'])) throw Error('variants 每份都要写 name 和 tradeoff');
    return { id: String.fromCharCode(65 + i), name: x['name'].trim(), tradeoff: x['tradeoff'].trim() };
  });
  if (!variants.length || variants.length > 3) throw Error('variants 需要 1 到 3 份');
  const questions = (Array.isArray(c['questions']) ? c['questions'] : []).map((q, i) => {
    const x = record(q);
    if (!text(x['text']) || !text(x['advice'])) throw Error('questions 每个都要写 text 和 advice');
    return { id: 'q' + (i + 1), text: x['text'], advice: x['advice'], options: texts(x['options']) };
  });
  if (questions.length > 3) throw Error('questions 最多 3 个');
  const team = (Array.isArray(c['team']) ? c['team'] : []).map((a, i): WishMember => {
    const x = record(a);
    if (![x['name'], x['duty'], x['prompt']].every(text))
      throw Error('team 每名成员都要写 name、duty 和 prompt');
    if (x['role'] !== 'maker' && x['role'] !== 'checker') throw Error('team 的 role 只能是 maker 或 checker');
    return {
      id: 'm' + (i + 1),
      name: String(x['name']).trim(),
      duty: String(x['duty']).trim(),
      role: x['role'],
      handoffTo: text(x['handoffTo']) ? x['handoffTo'].trim() : LEAD,
      prompt: String(x['prompt']).trim(),
    };
  });
  if (team.length < 2 || team.length > 5) throw Error('team 需要 2 到 5 名成员');
  if (new Set(team.map((a) => a.name)).size !== team.length) throw Error('team 的成员名称不能重复');
  if (team.some((a) => a.name === LEAD || a.name === USER)) throw Error('team 不能包含负责人或用户');
  if (!team.some((a) => a.role === 'checker') || !team.some((a) => a.role === 'maker'))
    throw Error('team 至少一名 maker 和一名不参与制作的 checker');
  const budget = record(c['budget']);
  if (!count(budget['minutes']) || !count(budget['turns']))
    throw Error('budget 的 minutes 和 turns 须为正整数');
  // One lead turn, one make and one check per variant is the least that can reach the user.
  const least = variants.length * 2 + 3;
  if (budget['turns'] < least) throw Error('budget.turns 太少，至少需要 ' + least + ' 轮');
  return {
    why: c['why'].trim(),
    outcomes,
    variants,
    acceptance,
    excluded: texts(c['excluded']),
    questions,
    team,
    scope: texts(c['scope']),
    budget: { minutes: budget['minutes'], turns: budget['turns'] },
  };
}

/** The user's models follow the same role. Edited prompts only follow the same member. */
function keepChoices(card: WishCard, previous: readonly WishMember[], only?: string): WishCard {
  return {
    ...card,
    team: card.team.map((a) => {
      const same = previous.find((p) => p.name === a.name);
      if (same && only && same.id !== only) return { ...same, id: a.id };
      const choice = same?.choice ?? previous.find((p) => p.role === a.role && p.choice)?.choice;
      return {
        ...a,
        // Asking for a rewrite of one member is the one case where an edited prompt may go.
        ...(same?.edited && same.id !== only ? { prompt: same.prompt, edited: true } : {}),
        ...(choice ? { choice } : {}),
      };
    }),
  };
}

const emptyMilestone = {
  role: 'milestone',
  rev: 1,
  phase: 'draft',
  usedMs: 0,
  since: null,
  usedTurns: 0,
  jobs: [],
  queue: [],
  tasks: [],
  messages: [],
} as const;

function applyProposal(state: PlanState, root: Of<'wish'>, raw: string, ctx: Ctx): WishChange {
  const p = parseJson(raw);
  const planning = root.wishTree.planning;
  const request = planning.status === 'idle' ? { reason: '' } : planning.request;
  const u = record(p['understanding']);
  const understanding = {
    said: texts(u['said']),
    guessed: texts(u['guessed']),
    unconsidered: texts(u['unconsidered']),
  };
  if (!understanding.said.length) throw Error('缺少 understanding.said：用户说过的话');
  const next = record(p['next']);
  if (!text(next['title'])) throw Error('缺少 next.title：下一个里程碑的名称');
  const title = next['title'].trim().slice(0, 40);
  const card = parseCard(next['card']);
  const later = texts(p['later']).slice(0, 6);
  const treeId = root.id;
  const drafts = treeNodes(state, treeId, 'milestone').filter((n) => n.wishTree.phase === 'draft');
  const target = drafts.find((n) => n.id === request.target);
  const latest = treeNodes(state, treeId, 'milestone')
    .filter((n) => n.wishTree.card && n.wishTree.phase !== 'draft')
    .at(-1);
  const known = target?.wishTree.card?.team ?? latest?.wishTree.card?.team ?? [];
  const base = target?.wishTree.base ?? root.wishTree.current;
  const parent = base ?? treeId;
  const id = target?.id ?? ctx.newId('plan_node');
  const workspace = root.workspaceId ? { workspaceId: root.workspaceId } : {};
  const nodes: PlanNode[] = [
    withRoot(root, {
      ...root.wishTree,
      rev: root.wishTree.rev + 1,
      understanding,
      planning: { status: 'idle' },
      ...(text(p['changes']) ? { changes: p['changes'].trim() } : {}),
    }),
    {
      id,
      kind: 'run',
      title,
      draft: true,
      status: 'draft',
      ...workspace,
      wishTree: {
        ...emptyMilestone,
        treeId,
        rev: (target?.wishTree.rev ?? 0) + 1,
        card: keepChoices(card, known, request.member),
        ...(target?.wishTree.card ? { previousCard: target.wishTree.card } : {}),
        ...(base ? { base } : {}),
      },
    },
  ];
  const edges = target ? [] : [edge(ctx, parent, id, true)];
  let from = id;
  for (const line of later) {
    const laterId = ctx.newId('plan_node');
    nodes.push({
      id: laterId,
      kind: 'run',
      title: line.slice(0, 40),
      goal: line,
      draft: true,
      status: 'draft',
      ...workspace,
      wishTree: { ...emptyMilestone, treeId },
    });
    edges.push(edge(ctx, from, laterId, true));
    from = laterId;
  }
  return { nodes, edges, removedNodeIds: drafts.filter((n) => n.id !== id).map((n) => n.id) };
}

/** Called once the lead's planning turn ends. A malformed proposal is sent back with the reason. */
export function finishPlanning(
  state: PlanState,
  rootId: PlanNodeId,
  runId: RunId,
  reply: { readonly text?: string; readonly error?: string },
  ctx: Ctx,
): Outcome {
  const root = wishOf(state, rootId, 'wish');
  const planning = root?.wishTree.planning;
  if (!root || planning?.status !== 'running' || planning.runId !== runId) return '规划已经结束';
  const fail = (message: string): WishChange => ({
    nodes: [
      withRoot(root, {
        ...root.wishTree,
        rev: root.wishTree.rev + 1,
        planning: { status: 'failed', message, request: planning.request },
      }),
    ],
  });
  if (reply.error !== undefined) return fail(reply.error);
  try {
    return applyProposal(state, root, reply.text ?? '', ctx);
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    if (planning.attempt > FORMAT_RETRIES) return fail('负责人连续三次没有写出合格的里程碑：' + error);
    return {
      nodes: [
        withRoot(root, {
          ...root.wishTree,
          rev: root.wishTree.rev + 1,
          planning: { ...planning, attempt: planning.attempt + 1, error },
        }),
      ],
    };
  }
}

const say = (m: WishMilestoneNode, message: Omit<WishMessage, 'at'>, ctx: Ctx): readonly WishMessage[] => [
  ...m.messages,
  { at: ctx.nowMs, ...message },
];
const revised = (label: string, taken: ReadonlySet<string>) => {
  const letter = label.replace(/\d+$/, '');
  let n = 2;
  while (taken.has(letter + n)) n++;
  return letter + n;
};

/** Reopen a milestone for another round. Everything delivered so far stays on the canvas. */
function rework(node: Of<'milestone'>, jobs: readonly WishJob[], note: string, ctx: Ctx): Outcome {
  const m = node.wishTree;
  const left = wishRemaining(m, ctx.nowMs);
  if (left.spent || left.turns < 3) return '剩余预算不够再做一轮，请先追加';
  return {
    nodes: [
      withMilestone(node, {
        ...m,
        rev: m.rev + 1,
        phase: 'making',
        since: ctx.nowMs,
        jobs,
        queue: [...m.queue, note],
        messages: say(m, { from: USER, to: LEAD, text: note }, ctx),
      }),
    ],
  };
}

function validCard(current: WishCard, next: WishCard): string {
  if (!next || !Array.isArray(next.team) || !Array.isArray(next.variants)) return '里程碑内容不完整';
  if (
    next.team.length !== current.team.length ||
    next.team.some((a, i) => a.id !== current.team[i]!.id || a.role !== current.team[i]!.role)
  )
    return '增减成员请让负责人重新规划';
  if (next.team.some((a) => a.choice && !validChoice(a.choice))) return '请选择可用的命令行引擎和模型';
  if (!count(next.budget?.minutes) || !count(next.budget.turns)) return '预算须为正整数';
  if (!next.variants.length || next.variants.length > 3) return '一次交付 1 到 3 份';
  return '';
}

export function actOnWish(state: PlanState, id: PlanNodeId, rev: number, act: WishAct, ctx: Ctx): Outcome {
  const node = state.nodes.find((n) => n.id === id);
  const tree = node?.wishTree;
  if (!node || !tree) return '这不是许愿节点';
  if (tree.rev !== rev) return '内容已更新，请核对后再操作';
  const root = wishOf(state, tree.treeId, 'wish');
  if (!root) return '找不到所属的愿望';
  const w = root.wishTree;
  if (tree.role === 'wish') return actOnRoot(root, act, ctx);
  if (tree.role === 'candidate') return actOnCandidate(state, root, node as Of<'candidate'>, act, ctx);

  const milestone = node as Of<'milestone'>;
  const m = tree;
  const put = (next: Partial<WishMilestoneNode>): WishChange => ({
    nodes: [withMilestone(node, { ...m, ...next, rev: m.rev + 1 })],
  });
  const working = m.phase === 'making' || m.phase === 'checking';
  switch (act.kind) {
    case 'edit_card': {
      if (m.phase !== 'draft' || !m.card) return '开工后不能修改约定';
      const problem = validCard(m.card, act.card);
      if (problem) return problem;
      const delivery = (c: WishCard) => JSON.stringify([c.outcomes, c.variants, c.acceptance, c.excluded]);
      const previous = m.card;
      return put({
        card: {
          ...act.card,
          team: act.card.team.map((a, i) =>
            a.prompt === previous.team[i]!.prompt ? a : { ...a, edited: true },
          ),
        },
        teamStale: !!m.teamStale || delivery(act.card) !== delivery(previous),
      });
    }
    case 'replan': {
      if (m.phase !== 'draft' || !m.card) return '只有还没开工的里程碑可以重新规划';
      if (w.planning.status === 'running') return '负责人正在规划，请稍等';
      const member = act.member ? m.card.team.find((a) => a.id === act.member) : undefined;
      if (act.member && !member) return '找不到这名成员';
      const reason =
        (member ? '只重写「' + member.name + '」的提示词，其余不变' : '重新规划这个里程碑') +
        (text(act.reason) ? '。用户的原因：' + act.reason.trim() : '');
      return { nodes: [ask(root, { reason, target: id, ...(member ? { member: member.id } : {}) }, ctx)] };
    }
    case 'restore_plan':
      if (m.phase !== 'draft' || !m.previousCard || !m.card) return '没有上一版规划';
      return put({ card: m.previousCard, previousCard: m.card, teamStale: false });
    case 'start': {
      if (m.phase !== 'draft' || !m.card) return '这个里程碑还不能开工';
      if (w.planning.status === 'running') return '负责人正在规划，请稍等';
      const missing = wishMissing(m, w.lead);
      if (missing.length) return '还差：' + missing.join('、');
      return put({
        phase: 'making',
        since: ctx.nowMs,
        jobs: m.card.variants.map((v) => ({
          label: v.id,
          name: v.name,
          ...(m.base ? { base: m.base } : {}),
        })),
        queue: ['用户已确认约定，请派活'],
      });
    }
    case 'note': {
      if (!text(act.text)) return '请写下留言';
      if (m.phase === 'draft' || m.phase === 'achieved' || m.phase === 'stopped')
        return '这个里程碑没有在进行，请在愿望节点留言';
      const note = act.text.trim();
      return {
        nodes: [
          withMilestone(node, {
            ...m,
            rev: m.rev + 1,
            queue: [...m.queue, '用户留言：' + note],
            messages: say(m, { from: USER, to: LEAD, text: note }, ctx),
          }),
          withRoot(root, {
            ...w,
            rev: w.rev + 1,
            remarks: remark(
              w,
              { text: note, kind: 'note', ...(act.materialIds ? { materialIds: act.materialIds } : {}) },
              ctx,
            ),
          }),
        ],
      };
    }
    case 'pause':
      return working ? put({ phase: 'pausing' }) : '当前没有在制作';
    case 'resume':
      return m.phase === 'paused'
        ? put({ phase: 'making', since: ctx.nowMs, queue: [...m.queue, '用户让你继续'] })
        : '当前没有暂停';
    case 'stop':
      if (m.phase === 'draft' || m.phase === 'achieved' || m.phase === 'stopped') return '当前没有在进行';
      return put({ phase: 'stopped', ...stopClock(m, ctx.nowMs), queue: [] });
    case 'extend': {
      if (!m.card || m.phase === 'draft' || m.phase === 'achieved' || m.phase === 'stopped')
        return '当前不能追加预算';
      const add = [act.minutes, act.turns];
      if (add.some((n) => n !== 0 && !count(n)) || !add.some(Boolean)) return '请填写要追加的分钟或轮数';
      const card = {
        ...m.card,
        budget: { minutes: m.card.budget.minutes + act.minutes, turns: m.card.budget.turns + act.turns },
      };
      // A milestone that stopped only for budget goes on by itself once topped up.
      const resumed = m.decision?.budget && !wishRemaining({ ...m, card }, ctx.nowMs).spent;
      if (!resumed) return put({ card });
      const { decision: _, ...rest } = m;
      return {
        nodes: [
          withMilestone(node, {
            ...rest,
            card,
            rev: m.rev + 1,
            phase: 'making',
            since: ctx.nowMs,
            queue: [...m.queue, '用户追加了预算，请继续'],
          }),
        ],
      };
    }
    case 'decide': {
      if (m.phase !== 'deciding' || !text(act.text)) return '当前没有需要决定的事';
      if (wishRemaining(m, ctx.nowMs).spent) return '预算已扣完，请先追加，或先看现有版本';
      const { decision: _, ...rest } = m;
      const answer = act.text.trim();
      return {
        nodes: [
          withMilestone(node, {
            ...rest,
            rev: m.rev + 1,
            phase: 'making',
            since: ctx.nowMs,
            queue: [...m.queue, '用户决定：' + answer],
            messages: say(m, { from: USER, to: LEAD, text: answer }, ctx),
          }),
          withRoot(root, {
            ...w,
            rev: w.rev + 1,
            remarks: remark(w, { text: answer, kind: 'decision' }, ctx),
          }),
        ],
      };
    }
    case 'show_existing':
      return showExisting(state, milestone, ctx);
    case 'mix': {
      if (m.phase !== 'choosing') return '等成品都出来后再混着选';
      const chosen = [...new Set(act.candidates)].map((c) => wishOf(state, c, 'candidate'));
      if (chosen.length < 2 || chosen.some((c) => c?.wishTree.milestone !== id))
        return '请在同一个里程碑里选至少两份';
      if (!text(act.text)) return '请写明各要哪部分';
      const labels = treeNodes(state, w.treeId, 'candidate')
        .filter((c) => c.wishTree.milestone === id)
        .map((c) => c.wishTree.label.charCodeAt(0));
      const label = String.fromCharCode(Math.max(...labels) + 1);
      const names = chosen.map((c) => c!.wishTree.label);
      return withRemark(
        root,
        rework(
          milestone,
          [
            {
              label,
              name: names.join(' 和 ') + ' 混合',
              ...(m.base ? { base: m.base } : {}),
              refs: chosen.map((c) => c!.id),
              request: act.text.trim(),
            },
          ],
          '混着选 ' + names.join('、') + '：' + act.text.trim(),
          ctx,
        ),
        { text: '混着选 ' + names.join('、') + '：' + act.text.trim(), kind: 'mix' },
        ctx,
      );
    }
    case 'reject': {
      if (m.phase !== 'choosing' || !m.card) return '等成品出来后才能打回';
      if (!text(act.text)) return '请写明哪里不对';
      const taken = new Set(
        treeNodes(state, w.treeId, 'candidate')
          .filter((c) => c.wishTree.milestone === id)
          .map((c) => c.wishTree.label),
      );
      const jobs = m.card.variants.map((v) => ({
        label: taken.has(v.id) ? revised(v.id, taken) : v.id,
        name: v.name,
        ...(m.base ? { base: m.base } : {}),
        request: act.text.trim(),
      }));
      const note = '都不对，打回：' + act.text.trim();
      return withRemark(root, rework(milestone, jobs, note, ctx), { text: note, kind: 'reject' }, ctx);
    }
    default:
      return '里程碑不支持这个操作';
  }
}

function withRemark(root: Of<'wish'>, out: Outcome, item: Omit<WishRemark, 'at'>, ctx: Ctx): Outcome {
  if (typeof out === 'string') return out;
  const w = root.wishTree;
  return {
    ...out,
    nodes: [...out.nodes, withRoot(root, { ...w, rev: w.rev + 1, remarks: remark(w, item, ctx) })],
  };
}

function actOnRoot(root: Of<'wish'>, act: WishAct, ctx: Ctx): Outcome {
  const w = root.wishTree;
  const put = (next: Partial<WishRootNode>): WishChange => ({
    nodes: [withRoot(root, { ...w, ...next, rev: w.rev + 1 })],
  });
  switch (act.kind) {
    case 'set_lead':
      return validChoice(act.lead) ? put({ lead: act.lead }) : '请选择负责人的命令行引擎和模型';
    case 'retry_plan':
      return w.planning.status === 'failed' ? { nodes: [ask(root, w.planning.request, ctx)] } : '不需要重试';
    case 'note':
      if (!text(act.text)) return '请写下留言';
      return put({
        remarks: remark(
          w,
          {
            text: act.text.trim(),
            kind: 'note',
            ...(act.materialIds ? { materialIds: act.materialIds } : {}),
          },
          ctx,
        ),
      });
    default:
      return '愿望节点不支持这个操作';
  }
}

function actOnCandidate(
  state: PlanState,
  root: Of<'wish'>,
  node: Of<'candidate'>,
  act: WishAct,
  ctx: Ctx,
): Outcome {
  const c = node.wishTree;
  const w = root.wishTree;
  const milestone = wishOf(state, c.milestone, 'milestone');
  if (!milestone) return '找不到所属的里程碑';
  const m = milestone.wishTree;
  const siblings = treeNodes(state, w.treeId, 'candidate').filter(
    (n) => n.wishTree.milestone === c.milestone,
  );
  const accept = () =>
    siblings.map((n) => ({
      ...n,
      wishTree: {
        ...n.wishTree,
        rev: n.wishTree.rev + 1,
        status: n.id === node.id ? ('accepted' as const) : ('passed_over' as const),
      },
    }));
  const name = milestone.title + ' 的 ' + c.label + '「' + c.name + '」';
  switch (act.kind) {
    case 'choose': {
      if (m.phase !== 'choosing') return '这个里程碑没有在等你选';
      if (w.planning.status === 'running') return '负责人正在规划，请稍等';
      const note = '选定了' + name;
      return {
        nodes: [
          ...accept(),
          withMilestone(milestone, {
            ...m,
            rev: m.rev + 1,
            phase: 'achieved',
            ...stopClock(m, ctx.nowMs),
            messages: say(m, { from: USER, to: LEAD, text: '就它，' + c.label }, ctx),
          }),
          ask(root, { reason: '用户' + note + '。请据此重排后续并提出下一个里程碑' }, ctx, {
            current: node.id,
            remarks: remark(w, { text: note, kind: 'choice' }, ctx),
          }),
        ],
      };
    }
    case 'restart': {
      if (w.planning.status === 'running') return '负责人正在规划，请稍等';
      if (m.phase === 'choosing') return '请直接选定这一份';
      const busy = treeNodes(state, w.treeId, 'milestone').find((n) =>
        ['making', 'checking', 'pausing', 'deciding', 'choosing', 'paused'].includes(n.wishTree.phase),
      );
      if (busy) return '「' + busy.title + '」还在进行，请先完成或停止它';
      if (w.current === node.id) return '后面的里程碑已经从这一份继续';
      const note = '从' + name + '重新开始';
      return {
        nodes: [
          ...accept(),
          ask(root, { reason: '用户决定' + note + '。请从这一版提出下一个里程碑' }, ctx, {
            current: node.id,
            remarks: remark(w, { text: note, kind: 'restart' }, ctx),
          }),
        ],
      };
    }
    case 'revise': {
      if (m.phase !== 'choosing') return '这个里程碑没有在等你选';
      if (!text(act.text)) return '请写明要改什么';
      const label = revised(c.label, new Set(siblings.map((n) => n.wishTree.label)));
      const note = '改改 ' + c.label + '：' + act.text.trim();
      return withRemark(
        root,
        rework(milestone, [{ label, name: c.name, base: node.id, request: act.text.trim() }], note, ctx),
        { text: note, kind: 'revise' },
        ctx,
      );
    }
    default:
      return '成品不支持这个操作';
  }
}

export interface WishSubmission {
  readonly job: WishJob;
  readonly task: WishTreeTask;
  readonly summary: string;
  readonly acceptance: WishAcceptance;
}

function deliver(
  node: Of<'milestone'>,
  items: readonly WishSubmission[],
  note: string,
  ctx: Ctx,
): WishChange {
  const m = node.wishTree;
  const nodes: PlanNode[] = [];
  const edges: PlanEdge[] = [];
  for (const { job, task, summary, acceptance } of items) {
    const id = ctx.newId('plan_node');
    const candidate: WishCandidateNode = {
      role: 'candidate',
      treeId: m.treeId,
      rev: 1,
      milestone: node.id,
      label: job.label,
      name: job.name,
      summary,
      acceptance,
      files: task.files ?? [],
      ...(job.base || job.refs ? { basedOn: [...(job.base ? [job.base] : []), ...(job.refs ?? [])] } : {}),
      status: 'open',
    };
    nodes.push({
      id,
      kind: 'run',
      title: job.label + ' · ' + job.name,
      goal: summary,
      draft: false,
      status: 'completed',
      deliverySummary: summary,
      artifactRefs: task.files ?? [],
      ...(node.workspaceId ? { workspaceId: node.workspaceId } : {}),
      wishTree: candidate,
    });
    edges.push(edge(ctx, node.id, id, false));
  }
  const { decision: _, ...rest } = m;
  nodes.push(
    withMilestone(node, {
      ...rest,
      rev: m.rev + 1,
      phase: 'choosing',
      ...stopClock(m, ctx.nowMs),
      jobs: [],
      queue: [],
      messages: say(m, { from: LEAD, to: USER, text: note }, ctx),
    }),
  );
  return { nodes, edges };
}

const made = (m: WishMilestoneNode, label: string) => {
  const makers = new Set(m.card?.team.filter((a) => a.role === 'maker').map((a) => a.id));
  return m.tasks
    .filter(
      (t) => t.variant === label && makers.has(t.member) && t.status === 'completed' && !!t.files?.length,
    )
    .at(-1);
};
const checked = (m: WishMilestoneNode, task: WishTreeTask) =>
  m.tasks.filter((t) => t.relayedFrom === task.id && t.verdict).at(-1)?.verdict;

/** The user may look at what exists when a milestone is stuck. Unchecked work is labelled as such. */
function showExisting(state: PlanState, node: Of<'milestone'>, ctx: Ctx): Outcome {
  const m = node.wishTree;
  if (m.phase !== 'deciding') return '当前不需要提前查看';
  const items = m.jobs.flatMap((job): WishSubmission[] => {
    const task = made(m, job.label);
    if (!task) return [];
    const verdict = checked(m, task);
    return [
      {
        job,
        task,
        summary: job.name,
        acceptance: {
          location: '',
          open: '打开下方文件',
          steps: m.card?.acceptance ?? [],
          notDone: [],
          notVerified: verdict === 'pass' ? [] : ['这份还没有通过检查'],
          issues: verdict === 'return' ? ['检查员退回过，问题还没修完'] : [],
        },
      },
    ];
  });
  const earlier = treeNodes(state, m.treeId, 'candidate').some((c) => c.wishTree.milestone === node.id);
  if (!items.length && !earlier) return '还没有可以查看的版本';
  return deliver(node, items, '先看现有的版本', ctx);
}

export interface LeadTurn {
  readonly text: string;
  readonly ids: { readonly run: () => RunId };
}

/** Validates a whole decision before anything runs. Throws with a reason the lead can act on. */
export function decideMilestone(state: PlanState, id: PlanNodeId, turn: LeadTurn, ctx: Ctx): WishChange {
  const node = wishOf(state, id, 'milestone');
  if (!node?.wishTree.card) throw Error('里程碑不存在');
  const m = node.wishTree;
  const card = node.wishTree.card;
  const raw = parseJson(turn.text);
  const actions = Array.isArray(raw['actions']) ? raw['actions'].map(record) : [];
  if (!actions.length || actions.length > 16) throw Error('actions 需要 1 到 16 个动作');
  const low = wishRemaining(m, ctx.nowMs).low;
  const tasks = [...m.tasks];
  let messages = m.messages;
  const add = (message: Omit<WishMessage, 'at'>) => {
    messages = [...messages, { at: ctx.nowMs, ...message }];
  };
  const memberName = (memberId: string) => card.team.find((a) => a.id === memberId)?.name ?? memberId;
  const cancelled = new Set<string>();
  if (text(raw['reply'])) add({ from: LEAD, to: USER, text: raw['reply'].trim() });

  for (const a of actions) {
    switch (a['type']) {
      case 'assign':
      case 'relay': {
        const member = card.team.find((x) => x.name === a['member'] || x.id === a['member']);
        if (!member) throw Error('只能派给名单里的成员：' + card.team.map((x) => x.name).join('、'));
        const source = a['type'] === 'relay' ? tasks.find((t) => t.id === a['task']) : undefined;
        if (a['type'] === 'relay' && source?.status !== 'completed')
          throw Error('relay 的 task 须是已完成的任务编号');
        const label = source?.variant ?? a['variant'];
        const job = m.jobs.find((j) => j.label === label);
        if (!job) throw Error('variant 只能是：' + m.jobs.map((j) => j.label).join('、'));
        if (!text(a['instruction'])) throw Error(a['type'] + ' 缺少 instruction');
        if (tasks.some((t) => t.member === member.id && ['queued', 'running'].includes(t.status)))
          throw Error(member.name + ' 还在忙，请等他做完');
        if (member.role === 'checker' && !source?.files?.length)
          throw Error('检查员只能通过 relay 接收有文件的成品');
        const before = tasks.filter((t) => t.member === member.id && t.variant === job.label).at(-1);
        if (low && member.role === 'maker' && !made(m, job.label))
          throw Error('预算只剩两成，不能再开新的制作，请检查、返修或提交');
        const taskId = 't' + (tasks.length + 1);
        tasks.push({
          id: taskId,
          member: member.id,
          variant: job.label,
          runId: before?.runId ?? turn.ids.run(),
          turn: (before?.turn ?? 0) + 1,
          status: 'queued',
          instruction: a['instruction'].trim(),
          ...(source ? { relayedFrom: source.id } : {}),
          due: ctx.nowMs + WATCHDOG_MS,
        });
        add({
          from: source ? memberName(source.member) : LEAD,
          to: member.name,
          text: a['instruction'].trim(),
          task: taskId,
          ...(source ? { relayed: true, original: source.reply ?? '' } : {}),
          ...(source?.verdict === 'return' ? { returned: true } : {}),
        });
        break;
      }
      case 'cancel': {
        const i = tasks.findIndex((t) => t.id === a['task'] && ['queued', 'running'].includes(t.status));
        if (i < 0) throw Error('cancel 的 task 须是正在进行的任务编号');
        cancelled.add(tasks[i]!.id);
        tasks[i] = { ...tasks[i]!, status: 'cancelled' };
        add({ from: LEAD, to: memberName(tasks[i]!.member), text: '停下这一步', task: tasks[i]!.id });
        break;
      }
      case 'wait':
        break;
      case 'ask': {
        if (actions.length !== 1) throw Error('ask 须是唯一的动作');
        if (!text(a['reason'])) throw Error('ask 缺少 reason');
        const { lead: _, ...rest } = m;
        return {
          nodes: [
            withMilestone(node, {
              ...rest,
              ...(m.lead ? { lead: m.lead } : {}),
              rev: m.rev + 1,
              phase: 'deciding',
              ...stopClock(m, ctx.nowMs),
              messages: say({ ...m, messages }, { from: LEAD, to: USER, text: a['reason'].trim() }, ctx),
              decision: { reason: a['reason'].trim(), options: texts(a['options']).slice(0, 4) },
            }),
          ],
        };
      }
      case 'submit': {
        if (actions.length !== 1) throw Error('submit 须是唯一的动作');
        const list = Array.isArray(a['candidates']) ? a['candidates'].map(record) : [];
        const labels = list.map((c) => c['variant']);
        if (new Set(labels).size !== m.jobs.length || m.jobs.some((j) => !labels.includes(j.label)))
          throw Error(
            'submit 须一次交齐：' + m.jobs.map((j) => j.label).join('、') + '。做不成时用 ask 找用户',
          );
        const items = m.jobs.map((job): WishSubmission => {
          const c = list.find((x) => x['variant'] === job.label)!;
          const task = made(m, job.label);
          if (!task) throw Error(job.label + ' 还没有产出文件');
          if (checked(m, task) !== 'pass') throw Error(job.label + ' 的最新版本还没有通过检查员');
          if (!text(c['summary']) || !text(c['open'])) throw Error(job.label + ' 缺少 summary 或 open');
          const steps = texts(c['steps']);
          if (!steps.length) throw Error(job.label + ' 缺少 steps：建议用户试哪几步');
          return {
            job,
            task,
            summary: c['summary'].trim(),
            acceptance: {
              location: text(c['location']) ? c['location'].trim() : '',
              open: c['open'].trim(),
              steps,
              notDone: texts(c['notDone']),
              notVerified: texts(c['notVerified']),
              issues: texts(c['issues']),
            },
          };
        });
        return deliver(
          { ...node, wishTree: { ...m, messages } },
          items,
          '做好了 ' + items.length + ' 份，请你选',
          ctx,
        );
      }
      default:
        throw Error('未知动作：' + String(a['type']));
    }
  }
  const active = tasks.filter((t) => t.status === 'queued' || t.status === 'running');
  if (!active.length) throw Error('没有人在做事，请派活、提交或找用户决定');
  const checking = active.every((t) => card.team.find((x) => x.id === t.member)?.role === 'checker');
  return {
    nodes: [
      withMilestone(node, {
        ...m,
        rev: m.rev + 1,
        phase: m.phase === 'pausing' ? 'pausing' : checking ? 'checking' : 'making',
        tasks,
        messages,
      }),
    ],
  };
}

/** A checker has to end with an explicit verdict. Anything else does not count as a pass. */
export function readVerdict(reply: string): 'pass' | 'return' | undefined {
  const last =
    reply
      .trim()
      .split(/\r?\n/)
      .at(-1)
      ?.replace(/[*`\s]/g, '') ?? '';
  if (/^结论[:：]通过[。.]?$/.test(last)) return 'pass';
  if (/^结论[:：]退回[。.]?$/.test(last)) return 'return';
  return;
}

export function outOfBudget(m: WishMilestoneNode, ctx: Ctx): WishMilestoneNode {
  const reason = '预算扣完了。已经做出来的都还在，你可以追加预算继续，也可以先看现有的版本。';
  return {
    ...m,
    phase: 'deciding',
    ...stopClock(m, ctx.nowMs),
    messages: say(m, { from: LEAD, to: USER, text: reason }, ctx),
    decision: { reason, options: [], budget: true },
  };
}

/** Cancelling a plan ends every wish in it. Finished work keeps its state. */
export function stopWishes(state: PlanState, ctx: Ctx): readonly PlanNode[] {
  return state.nodes.flatMap((n): PlanNode[] => {
    const t = n.wishTree;
    if (t?.role === 'wish' && t.planning.status === 'running')
      return [
        withRoot(n, {
          ...t,
          rev: t.rev + 1,
          planning: { status: 'failed', message: '规划已取消', request: t.planning.request },
        }),
      ];
    if (t?.role !== 'milestone' || ['draft', 'achieved', 'stopped'].includes(t.phase)) return [];
    return [
      withMilestone(n, { ...t, rev: t.rev + 1, phase: 'stopped', ...stopClock(t, ctx.nowMs), queue: [] }),
    ];
  });
}

/** Links and generic edits stay with the platform. Returns why a command may not touch wish nodes. */
export function wishBoundary(state: PlanState, ids: readonly (PlanNodeId | undefined)[]): string {
  const hit = state.nodes.find((n) => n.wishTree && ids.includes(n.id));
  return hit ? '「' + hit.title + '」是许愿节点，连线由负责人安排。需要用它的成品时，请切出素材' : '';
}

/** The whole tree goes at once, and only while nothing in it is running. */
export function wishTreeRemoval(state: PlanState, id: PlanNodeId): WishChange | string | undefined {
  const tree = state.nodes.find((n) => n.id === id)?.wishTree;
  if (!tree) return;
  if (tree.role !== 'wish') return '许愿里的节点不能单独删除，可以在愿望节点上删除整棵树';
  const all = state.nodes.filter((n) => n.wishTree?.treeId === tree.treeId);
  const busy = all.some(
    (n) =>
      (n.wishTree?.role === 'wish' && n.wishTree.planning.status === 'running') ||
      (n.wishTree?.role === 'milestone' &&
        !['draft', 'paused', 'achieved', 'stopped'].includes(n.wishTree.phase)),
  );
  if (busy) return '许愿还在进行，请先停止再删除';
  return { nodes: [], removedNodeIds: all.map((n) => n.id) };
}
