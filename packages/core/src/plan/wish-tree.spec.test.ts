import {
  asPlanId,
  asPlanNodeId,
  asRunId,
  evolvePlan,
  type IdKind,
  type IdOf,
  type PlanCommand,
  type PlanNodeId,
  type PlanState,
  type WishAct,
  type WishMilestoneNode,
  wishActivity,
  wishMissing,
  wishRemaining,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';

import { planCompletion } from './completion.js';
import { type PlanSignal, planDecider } from './decider.js';
import { decideMilestone, finishPlanning, outOfBudget, readVerdict, withMilestone } from './wish-tree.js';

const planId = asPlanId('p1');
const choice = { engine: 'codebuddy' as const, model: 'hy4std' };

function proposal(over: Record<string, unknown> = {}, title = '定方向') {
  return JSON.stringify({
    understanding: { said: ['能看文本'], guessed: ['个人使用'], unconsidered: ['编码不同'] },
    changes: '第一次规划',
    next: {
      title,
      card: {
        why: '先看方向',
        outcomes: ['打开一份文本'],
        variants: [
          { name: '安静', tradeoff: '少按钮' },
          { name: '齐全', tradeoff: '按钮多' },
        ],
        acceptance: ['点开网页'],
        excluded: ['编辑'],
        questions: [{ text: '要深色吗', advice: '先不要', options: ['要', '不要'] }],
        team: [
          { name: '制作一', duty: '做网页', role: 'maker', handoffTo: '检查员', prompt: '写一个网页' },
          { name: '检查员', duty: '试用', role: 'checker', handoffTo: '负责人', prompt: '逐份试用' },
        ],
        scope: ['不联网'],
        budget: { minutes: 60, turns: 20 },
        ...over,
      },
    },
    later: ['搜索', '导出'],
  });
}

function world() {
  let seq = 0;
  let now = 1000;
  const ctx = {
    get nowMs() {
      return now;
    },
    newId: <K extends IdKind>(k: K) => (k + '_' + ++seq) as IdOf<K>,
  };
  let state: PlanState = planDecider.initial;
  const apply = (input: Parameters<typeof planDecider.decide>[1]) => {
    const r = planDecider.decide(state, input, ctx);
    if (!r.ok) return r.error.message;
    for (const e of r.value) state = evolvePlan(state, e as never);
    return '';
  };
  const send = (command: PlanCommand) => apply({ source: 'command', command } as never);
  const signal = (s: PlanSignal) => apply({ source: 'signal', signal: s });
  send({ type: 'plan.create', planId, scope: { kind: 'global' }, title: 'p', goal: 'g' });
  const node = (role: string, match: (n: PlanState['nodes'][number]) => boolean = () => true) =>
    state.nodes.filter((n) => n.wishTree?.role === role && match(n));
  const act = (id: PlanNodeId, a: WishAct) =>
    send({
      type: 'plan.wish_act',
      planId,
      planNodeId: id,
      rev: state.nodes.find((n) => n.id === id)!.wishTree!.rev,
      act: a,
    });
  const root = () => node('wish')[0]!;
  const plan = (text: string) => {
    const w = root().wishTree!;
    if (w.role !== 'wish' || w.planning.status !== 'running') throw Error('not planning');
    const change = finishPlanning(state, root().id, w.planning.runId, { text }, ctx);
    if (typeof change === 'string') throw Error(change);
    return signal({ type: 'wish.tree', planNodeId: root().id, rev: w.rev, change });
  };
  const next = () => node('milestone').find((n) => (n.wishTree as WishMilestoneNode).phase !== 'achieved')!;
  const m = (id = next().id) => state.nodes.find((n) => n.id === id)!.wishTree as WishMilestoneNode;
  const lead = (id: PlanNodeId, ...actions: object[]) => {
    const change = decideMilestone(
      state,
      id,
      { text: JSON.stringify({ actions }), ids: { run: () => ctx.newId('run') } },
      ctx,
    );
    return signal({ type: 'wish.tree', planNodeId: id, rev: m(id).rev, change });
  };
  /** Finish a task the way the engine reports it. */
  const finish = (id: PlanNodeId, member: string, more: object = {}) => {
    const cur = m(id);
    const target = state.nodes.find((n) => n.id === id)!;
    const tasks = cur.tasks.map((t) =>
      t.member === member && t.status === 'queued' ? { ...t, status: 'completed' as const, ...more } : t,
    );
    return signal({
      type: 'wish.tree',
      planNodeId: id,
      rev: cur.rev,
      change: { nodes: [withMilestone(target, { ...cur, rev: cur.rev + 1, tasks })] },
    });
  };
  const files = [{ nodeId: 'local', path: 'index.html' }];
  const ready = () => {
    const id = next().id;
    const card = m(id).card!;
    expect(
      act(id, {
        kind: 'edit_card',
        card: {
          ...card,
          questions: card.questions.map((q) => ({ ...q, answer: '不要' })),
          team: card.team.map((a) => ({ ...a, choice })),
        },
      }),
    ).toBe('');
    return id;
  };
  const make = (id: PlanNodeId) => {
    for (const { label } of m(id).jobs) {
      expect(lead(id, { type: 'assign', member: '制作一', variant: label, instruction: '开始' })).toBe('');
      finish(id, 'm1', { reply: label + ' 做好了', files });
      const made = m(id).tasks.at(-1)!.id;
      expect(lead(id, { type: 'relay', task: made, member: '检查员', instruction: '请验' })).toBe('');
      finish(id, 'm2', { reply: '结论：通过', verdict: 'pass' });
    }
    const candidates = m(id).jobs.map((j) => ({
      variant: j.label,
      summary: '可以打开',
      open: '双击',
      steps: ['打开示例'],
    }));
    expect(lead(id, { type: 'submit', candidates })).toBe('');
  };
  send({ type: 'plan.wish_start', planId, text: '做一个文本查看网页', lead: choice });
  return {
    ctx,
    send,
    signal,
    act,
    plan,
    root,
    node,
    next,
    m,
    lead,
    finish,
    ready,
    make,
    files,
    state: () => state,
    tick: (ms: number) => {
      now += ms;
    },
  };
}

describe('wish tree', () => {
  it('[WISH-B01] starts from one sentence and a chosen lead', () => {
    const w = world();
    expect(w.root()).toMatchObject({ status: 'running', goal: '做一个文本查看网页' });
    expect(w.state().edges).toEqual([]);
    expect(w.send({ type: 'plan.wish_start', planId, text: ' ', lead: choice })).toMatch(/愿望/);
    expect(
      w.send({ type: 'plan.wish_start', planId, text: 'x', lead: { engine: 'codex', model: '' } }),
    ).toMatch(/模型/);
  });

  it('[WISH-B02] refuses links between a wish and anything else', () => {
    const w = world();
    w.plan(proposal());
    w.send({ type: 'plan.branch_add', planId, detached: true, kind: 'work', title: '普通', goal: 'x' });
    const plain = w.state().nodes.find((n) => n.kind === 'work')!.id;
    const target = w.next().id;
    expect(w.send({ type: 'plan.edge_add', planId, fromNodeId: plain, toNodeId: target })).toMatch(
      /许愿节点/,
    );
    expect(w.send({ type: 'plan.edge_remove', planId, edgeId: w.state().edges[0]!.id })).toMatch(/许愿节点/);
    expect(
      w.send({ type: 'plan.branch_add', planId, parentNodeId: target, kind: 'work', title: 'x', goal: 'x' }),
    ).toMatch(/切出素材/);
    expect(
      w.send({
        type: 'plan.branch_add',
        planId,
        kind: 'work',
        title: 'x',
        goal: 'x',
        sourceRefs: { nodeIds: [target], materialIds: [] },
      }),
    ).toMatch(/切出素材/);
    const remove = { type: 'plan.completed_node_delete' as const, planId, by: 'human' as const };
    expect(w.send({ type: 'plan.branch_remove', planId, planNodeId: w.root().id })).toMatch(/愿望节点/);
    expect(w.send({ ...remove, planNodeId: target, expectedSeq: w.state().lastSeq })).toMatch(/单独删除/);
    expect(w.send({ ...remove, planNodeId: w.root().id, expectedSeq: 1 })).toMatch(/已变化/);
    const before = w.state().nodes.length;
    w.send({ type: 'plan.branch_confirm', planId });
    expect(w.state().nodes).toHaveLength(before);
    expect(w.next().draft).toBe(true);
    const foreign = { ...w.next(), id: asPlanNodeId('other'), wishTree: { ...w.m(), treeId: plain } };
    expect(
      w.signal({
        type: 'wish.tree',
        planNodeId: w.root().id,
        rev: w.root().wishTree!.rev,
        change: { nodes: [foreign] },
      }),
    ).toMatch(/变化/);
  });

  it('[WISH-B03] returns a malformed proposal twice, then stops with a reason and can retry', () => {
    const w = world();
    w.plan('没有 JSON');
    w.plan(proposal({ team: [] }));
    expect(w.root().wishTree).toMatchObject({ planning: { status: 'running', attempt: 3 } });
    w.plan(proposal({ budget: { minutes: 1, turns: 2 } }));
    expect(w.root()).toMatchObject({ status: 'failed', wishTree: { planning: { status: 'failed' } } });
    expect(w.act(w.root().id, { kind: 'retry_plan' })).toBe('');
    expect(w.plan(proposal())).toBe('');
    expect(w.root().wishTree).toMatchObject({ understanding: { said: ['能看文本'] } });
  });

  it('[WISH-B05] needs every answer and model before starting', () => {
    const w = world();
    w.plan(proposal());
    const id = w.next().id;
    expect(wishMissing(w.m(id), choice)).toEqual(['1 个问题没回答', '制作一没选模型', '检查员没选模型']);
    expect(w.act(id, { kind: 'start' })).toMatch(/还差/);
    w.ready();
    expect(w.act(id, { kind: 'start' })).toBe('');
    expect(w.m(id)).toMatchObject({ phase: 'making', jobs: [{ label: 'A' }, { label: 'B' }] });
  });

  it('[WISH-B06] keeps edited prompts and models through a replan and can go back', () => {
    const w = world();
    w.plan(proposal());
    const id = w.ready();
    const card = w.m(id).card!;
    const team = card.team.map((a, i) => (i ? a : { ...a, prompt: '我改过的' }));
    w.act(id, { kind: 'edit_card', card: { ...card, team, excluded: ['导出'] } });
    expect(w.m(id).teamStale).toBe(true);
    expect(w.act(id, { kind: 'start' })).toMatch(/重新规划/);
    expect(w.act(id, { kind: 'replan', reason: '更轻' })).toBe('');
    w.plan(proposal({ why: '第二版' }));
    expect(w.m(id).card!.team[0]).toMatchObject({ prompt: '我改过的', edited: true, choice });
    expect(w.m(id).teamStale).toBeUndefined();
    expect(w.act(id, { kind: 'restore_plan' })).toBe('');
    expect(w.m(id).card!.why).toBe('先看方向');
    expect(w.act(id, { kind: 'replan', reason: '', member: 'm1' })).toBe('');
    w.plan(proposal());
    expect(w.m(id).card!.team[0]).toMatchObject({ prompt: '写一个网页', choice });
    expect(w.m(id).card!.team[0]!.edited).toBeUndefined();
  });

  it('[WISH-B07] [WISH-B08] only schedules listed members and relays replies verbatim', () => {
    const w = world();
    w.plan(proposal());
    const id = w.ready();
    w.act(id, { kind: 'start' });
    expect(() => w.lead(id, { type: 'assign', member: '路人', variant: 'A', instruction: 'x' })).toThrow(
      /名单/,
    );
    expect(() => w.lead(id, { type: 'wait' })).toThrow(/没有人在做事/);
    w.lead(id, { type: 'assign', member: '制作一', variant: 'A', instruction: '开始' });
    w.finish(id, 'm1', { reply: '原话，一字不改', files: w.files });
    w.lead(id, { type: 'relay', task: 't1', member: '检查员', instruction: '重点看编码' });
    expect(w.m(id)).toMatchObject({ phase: 'checking' });
    expect(w.m(id).messages.at(-1)).toMatchObject({
      from: '制作一',
      to: '检查员',
      relayed: true,
      original: '原话，一字不改',
      text: '重点看编码',
    });
  });

  it('[WISH-B09] refuses products that were not checked in their latest version', () => {
    expect(readVerdict('试过了\n**结论：通过**')).toBe('pass');
    expect(readVerdict('结论：退回')).toBe('return');
    expect(readVerdict('结论：通过，但是还有问题')).toBeUndefined();
    const w = world();
    w.plan(proposal({ variants: [{ name: '安静', tradeoff: '少' }] }));
    const id = w.ready();
    w.act(id, { kind: 'start' });
    const submit = {
      type: 'submit',
      candidates: [{ variant: 'A', summary: 's', open: 'o', steps: ['1'] }],
    };
    expect(() => w.lead(id, submit)).toThrow(/没有产出/);
    w.lead(id, { type: 'assign', member: '制作一', variant: 'A', instruction: '开始' });
    w.finish(id, 'm1', { reply: '好了', files: w.files });
    expect(() => w.lead(id, submit)).toThrow(/没有通过/);
    w.lead(id, { type: 'relay', task: 't1', member: '检查员', instruction: '验' });
    w.finish(id, 'm2', { reply: '结论：通过', verdict: 'pass' });
    w.lead(id, { type: 'assign', member: '制作一', variant: 'A', instruction: '再改改' });
    w.finish(id, 'm1', { reply: '又改了', files: w.files });
    expect(() => w.lead(id, submit)).toThrow(/没有通过/);
  });

  it('[WISH-B10] counts down, reserves the last part for checking and tops up in place', () => {
    const w = world();
    w.plan(proposal());
    const id = w.ready();
    w.act(id, { kind: 'start' });
    w.tick(49 * 60_000);
    expect(wishRemaining(w.m(id), w.ctx.nowMs)).toMatchObject({ ms: 11 * 60_000, turns: 20, low: true });
    expect(() => w.lead(id, { type: 'assign', member: '制作一', variant: 'A', instruction: '开始' })).toThrow(
      /两成/,
    );
    const target = w.state().nodes.find((n) => n.id === id)!;
    const cur = w.m(id);
    w.signal({
      type: 'wish.tree',
      planNodeId: id,
      rev: cur.rev,
      change: {
        nodes: [withMilestone(target, { ...outOfBudget(cur, w.ctx), usedTurns: 20, rev: cur.rev + 1 })],
      },
    });
    expect(w.state().nodes.find((n) => n.id === id)!.status).toBe('awaiting_approval');
    w.tick(60 * 60_000);
    expect(wishRemaining(w.m(id), w.ctx.nowMs).ms).toBe(11 * 60_000);
    expect(w.act(id, { kind: 'decide', text: '继续' })).toMatch(/追加/);
    expect(w.act(id, { kind: 'extend', minutes: 0, turns: 10 })).toBe('');
    expect(w.m(id).phase).toBe('making');
    expect(wishRemaining(w.m(id), w.ctx.nowMs).turns).toBe(10);
  });

  it('[WISH-B04] [WISH-B12] only the user completes a milestone and later drafts are replaced', () => {
    const w = world();
    w.plan(proposal());
    const id = w.ready();
    w.act(id, { kind: 'start' });
    w.make(id);
    expect(w.m(id).phase).toBe('choosing');
    const [a, b] = w.node('candidate');
    const oldDrafts = w.node('milestone', (n) => n.draft).map((n) => n.id);
    expect(oldDrafts).toHaveLength(2);
    expect(w.act(b!.id, { kind: 'choose' })).toBe('');
    expect(w.m(id).phase).toBe('achieved');
    w.plan(proposal({}, '搜索文本'));
    const after = w.state();
    expect(after.nodes.some((n) => oldDrafts.includes(n.id))).toBe(false);
    expect(after.nodes.find((n) => n.id === id)!.status).toBe('completed');
    expect(after.nodes.find((n) => n.id === a!.id)!.wishTree).toMatchObject({ status: 'passed_over' });
    const next = w.next();
    expect(next.wishTree).toMatchObject({ base: b!.id });
    expect(after.edges.some((e) => e.from === b!.id && e.to === next.id)).toBe(true);
    expect(w.m(next.id).card!.team.every((x) => x.choice?.model === 'hy4std')).toBe(true);
  });

  it('[WISH-B13] keeps earlier products when revising, mixing or rejecting', () => {
    const w = world();
    w.plan(proposal());
    const id = w.ready();
    w.act(id, { kind: 'start' });
    w.make(id);
    const [a, b] = w.node('candidate');
    expect(w.act(a!.id, { kind: 'revise', text: '' })).toMatch(/写明/);
    expect(w.act(a!.id, { kind: 'revise', text: '字大一点' })).toBe('');
    expect(w.m(id).jobs).toEqual([{ label: 'A2', name: '安静', base: a!.id, request: '字大一点' }]);
    w.make(id);
    expect(w.act(id, { kind: 'mix', candidates: [a!.id], text: 'x' })).toMatch(/至少两份/);
    expect(w.act(id, { kind: 'extend', minutes: 0, turns: 20 })).toBe('');
    expect(w.act(id, { kind: 'mix', candidates: [a!.id, b!.id], text: 'A 的字加 B 的按钮' })).toBe('');
    expect(w.m(id).jobs[0]).toMatchObject({ label: 'C', refs: [a!.id, b!.id] });
    expect(w.m(id).jobs[0]!.base).toBeUndefined();
    w.make(id);
    expect(w.act(id, { kind: 'reject', text: '都太花' })).toBe('');
    expect(w.m(id).jobs.map((j) => j.label)).toEqual(['A3', 'B2']);
    expect(w.node('candidate')).toHaveLength(4);
  });

  it('[WISH-B14] grows a new branch from an earlier product and can switch back', () => {
    const w = world();
    w.plan(proposal());
    const id = w.ready();
    w.act(id, { kind: 'start' });
    w.make(id);
    const [a, b] = w.node('candidate');
    w.act(a!.id, { kind: 'choose' });
    w.plan(proposal({}, '第二步'));
    expect(w.act(b!.id, { kind: 'restart' })).toBe('');
    w.plan(proposal({}, '另一条路'));
    expect(w.root().wishTree).toMatchObject({ current: b!.id });
    expect((w.root().wishTree as { remarks: readonly unknown[] }).remarks).toHaveLength(3);
    expect(w.act(a!.id, { kind: 'restart' })).toBe('');
  });

  it('[WISH-B11] only reports what waits for the user', () => {
    const w = world();
    const reasons = () => planCompletion(w.state()).issues.map((i) => i.reason);
    expect(reasons()).toEqual(['许愿规划中']);
    w.plan(proposal());
    expect(w.node('milestone')).toHaveLength(3);
    expect(reasons()).toEqual(['里程碑待开工']);
    const id = w.ready();
    w.act(id, { kind: 'start' });
    expect(reasons()).toEqual(['制作中']);
    expect(wishActivity(w.m(id))).toBe('制作中');
    w.make(id);
    expect(reasons()).toEqual(['等你选成品']);
    expect(wishActivity(w.m(id))).toBeUndefined();
  });

  it('[WISH-B18] pauses, stops and refuses outdated views', () => {
    const w = world();
    w.plan(proposal());
    const id = w.ready();
    w.act(id, { kind: 'start' });
    const stale = {
      type: 'plan.wish_act' as const,
      planId,
      planNodeId: id,
      rev: 1,
      act: { kind: 'stop' as const },
    };
    expect(w.send(stale)).toMatch(/已更新/);
    expect(w.act(id, { kind: 'pause' })).toBe('');
    expect(w.m(id).phase).toBe('pausing');
    expect(w.act(id, { kind: 'stop' })).toBe('');
    expect(w.state().nodes.find((n) => n.id === id)!.status).toBe('cancelled');
    expect(finishPlanning(w.state(), w.root().id, asRunId('late'), { text: '' }, w.ctx)).toMatch(/结束/);
    const { lastSeq } = w.state();
    expect(
      w.send({
        type: 'plan.completed_node_delete',
        planId,
        planNodeId: w.root().id,
        expectedSeq: lastSeq,
        by: 'human',
      }),
    ).toBe('');
    expect(w.state().nodes.filter((n) => n.wishTree)).toEqual([]);
  });
});
