import {
  decideMilestone,
  finishPlanning,
  LEAD,
  outOfBudget,
  readVerdict,
  type WishChange,
  wishOf,
  withMilestone,
} from '@nan-studio/core';
import {
  type AgentConfig,
  type AnyCommand,
  type Attachment,
  asAgentId,
  IMAGE_LIMITS,
  type PlanId,
  type PlanNode,
  type PlanNodeId,
  type PlanState,
  type RunId,
  type RunState,
  type WishAgentChoice,
  type WishCandidateNode,
  type WishJob,
  type WishMilestoneNode,
  type WishRootNode,
  type WishTreeTask,
  type WorkspaceId,
  wishRemaining,
} from '@nan-studio/protocol';

import type { StudioEnginePorts } from '../ports/index.js';

const LEAD_AGENT = '__wish_lead';
const memberAgent = (id: string) => '__wish_' + id;
const WATCHDOG_MS = 10 * 60_000;
const FORMAT_RETRIES = 2;
const WORKING = new Set(['making', 'checking', 'pausing']);

export interface WishTreeIO {
  readonly ports: StudioEnginePorts;
  readonly planId: PlanId;
  readonly rootId: PlanNodeId;
  readonly workspaceId: WorkspaceId;
  readonly projectRoot: string;
  readonly state: () => PlanState;
  readonly change: (id: PlanNodeId, rev: number, change: WishChange) => Promise<void>;
  readonly dispatch: (cmd: AnyCommand) => Promise<void>;
  /** Members only exist inside the wish, so the host learns about them right before a turn. */
  readonly register: (id: RunId, agent: AgentConfig) => void;
  readonly run: (id: RunId) => RunState | undefined;
  readonly text: (run: RunState, turn: number) => Promise<string>;
  readonly materials: () => Promise<{ readonly text: string; readonly images: readonly Attachment[] }>;
}

/** Every run that belongs to a tree node, so the host can hide and guard them. */
export function wishRuns(node: PlanNode): readonly RunId[] {
  const t = node.wishTree;
  if (t?.role === 'wish') return t.planning.status === 'running' ? [t.planning.runId] : [];
  if (t?.role !== 'milestone') return [];
  return [...(t.lead ? [t.lead.runId] : []), ...t.tasks.map((x) => x.runId)];
}

const leadPersona =
  '你是许愿负责人。用户心里有画面，但说不清，看到成品才知道像不像。你的任务是用最少的里程碑，让他尽早看到、用到、纠正。你只规划和调度，不写代码、不改文件、不代替用户做决定。';

const planningRules = `每次只把下一个里程碑写具体，后续各写一句话。
1. 先写你的理解，分成：他说过的、你猜的、他可能没想到的。不得把猜测写成他说过的。
2. 里程碑必须是他能亲自验收的结果，不能是“完成架构”这类内部进度。
3. 最可能理解错或做不成的排在最前。
4. 靠感觉判断的交 2 到 3 份，差别须是取舍不同，不能只换配色。有对错的，或他说了只要一份的，只交 1 份。每份都是能单独打开的完整成品，各有自己的目录，不要把几种做法放进同一个成品里切换。
5. 难回头的选择必须问他，最多 3 个，附上你的建议。没有就留空。其余自己决定。
6. 写清怎么验收：怎么打开、试哪几步、应该看到什么。成品拿到就能用，不能要求他安装环境或自己编译。
7. 他选定或打回后，先说明这改变了你的哪些理解，再重排。
8. 做不到的直接说。
9. 规划 2 到 5 名成员，含一名不参与制作的检查员，小里程碑 2 名就够。为每人写出完整提示词：做什么、从哪开始、不能改坏什么、做完交什么。制作的提示词写通用做法，具体做哪一份由开工后的派活决定，不要让一个人一次做完几份。不要写目录路径，不要指定模型。
10. 预算的轮数包含你自己、制作、检查和返修，每触发一次算一轮。
用简短的简体中文，不写内部术语。`;

const planningFormat = `只输出一个 JSON 对象，不要其他文字：
{"understanding":{"said":["他说过的"],"guessed":["你猜的"],"unconsidered":["他可能没想到的"]},
"changes":"和上次相比路线变了什么，依据他的哪句话",
"next":{"title":"十字以内的名称","card":{"why":"为什么先做这一步","outcomes":["到时他能做什么"],
"variants":[{"name":"名称","tradeoff":"一句话取舍"}],"acceptance":["怎么验收"],"excluded":["这次不做什么"],
"questions":[{"text":"问题","advice":"你的建议和理由","options":["选项"]}],
"team":[{"name":"制作一","duty":"职责","role":"maker","handoffTo":"检查员","prompt":"完整提示词"},{"name":"检查员","duty":"职责","role":"checker","handoffTo":"负责人","prompt":"完整提示词"}],
"scope":["从哪个版本开始、是否联网或安装"],"budget":{"minutes":60,"turns":20}}},
"later":["后续里程碑，每个一句话"]}`;

const leadFormat = `只输出一个 JSON 对象，不要其他文字：{"reply":"可省略","actions":[动作]}。动作：
{"type":"assign","member":"成员名称","variant":"成品编号","instruction":"要他做什么"} 派活或让他接着改
{"type":"relay","task":"已完成的任务编号","member":"成员名称","instruction":"你的补充要求"} 把那次的原文和文件原样转交
{"type":"cancel","task":"任务编号"} 叫停
{"type":"wait"} 继续等其他人
{"type":"ask","reason":"为什么需要他决定","options":["选项"]} 找用户决定，须是唯一动作
{"type":"submit","candidates":[{"variant":"成品编号","summary":"一句话说明","open":"怎么打开","steps":["建议试的步骤"],"notDone":["没做"],"notVerified":["没验证"],"issues":["已知问题"]}]} 全部通过检查后交给用户选，须是唯一动作
规则：reply 会直接发给用户，只在他需要知道或回应他的留言时写，用一两句大白话，不要汇报派活、等待和转交。每个成品编号都要单独 assign，做出各自的文件，再各自检查通过，不能用一份代替几份。成品做完先 relay 给检查员。检查员退回就 relay 给原来的制作。不同成品可以同时进行，同一个人一次只能做一件。需要改变约定、做不成或反复修不好时用 ask。没试到的写进 notVerified，不能说通过。`;

const bullet = (items: readonly string[]) => items.map((s) => '- ' + s).join('\n');

function history(root: WishRootNode) {
  const u = root.understanding;
  return [
    '用户说过的话和做过的选择（按时间）：\n' + bullet(root.remarks.map((r) => r.text)),
    u.said.length || u.guessed.length
      ? '你上次的理解：\n' + bullet([...u.said, ...u.guessed.map((g) => g + '（猜的）')])
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export class WishTreeDriver {
  private busy = false;
  private dirty = false;
  private disposed = false;
  private cancel?: () => void;

  constructor(private readonly io: WishTreeIO) {}

  dispose() {
    this.disposed = true;
    this.cancel?.();
  }

  wake() {
    if (this.disposed) return;
    this.dirty = true;
    if (this.busy) return;
    void this.loop().catch(() => {
      // Losing the only wake-up would freeze the wish, so a failed write is tried again.
      this.cancel?.();
      if (!this.disposed) this.cancel = this.io.ports.timer.schedule(1000, () => this.wake());
    });
  }

  private async loop() {
    this.busy = true;
    try {
      while (this.dirty && !this.disposed) {
        this.dirty = false;
        await this.step();
      }
    } finally {
      this.busy = false;
    }
  }

  private async step() {
    const plan = this.io.state();
    const root = wishOf(plan, this.io.rootId, 'wish');
    if (!root) return this.dispose();
    this.cancel?.();
    if (plan.status !== 'active') {
      // A paused plan finishes what is running. A closed one has to stop spending right away.
      if (plan.status === 'paused') return;
      for (const n of plan.nodes)
        if (n.wishTree?.treeId === root.id) for (const id of wishRuns(n)) await this.abort(id);
      return this.dispose();
    }
    await this.plan(plan, root);
    const wakes: number[] = [];
    for (const n of plan.nodes) {
      const node = wishOf(plan, n.id, 'milestone');
      if (node?.wishTree.treeId !== root.id) continue;
      if (WORKING.has(node.wishTree.phase)) {
        const at = await this.milestone(plan, root.wishTree, node, node.wishTree);
        if (at !== undefined) wakes.push(at);
      } else await this.quiet(node.wishTree);
    }
    if (wakes.length && !this.disposed) {
      const delay = Math.min(2_147_483_647, Math.max(1, Math.min(...wakes) - this.now()));
      this.cancel = this.io.ports.timer.schedule(delay, () => this.wake());
    }
  }

  private now() {
    return this.io.ports.clock.nowMs();
  }
  private ctx() {
    return { nowMs: this.now(), newId: this.io.ports.ids.next.bind(this.io.ports.ids) };
  }

  private async plan(plan: PlanState, root: PlanNode & { readonly wishTree: WishRootNode }) {
    const w = root.wishTree;
    if (w.planning.status !== 'running') return;
    const { runId, attempt, request, error } = w.planning;
    const run = this.io.run(runId);
    const turn = run?.turns[attempt - 1];
    if (!turn) {
      if (run?.activeTurnId) return;
      const target = wishOf(plan, request.target, 'milestone')?.wishTree.card;
      const base = wishOf(plan, w.current, 'candidate');
      const given = attempt === 1 ? await this.io.materials() : { text: '', images: [] };
      const prompt =
        attempt > 1
          ? '上次的回复不能用：' + error + '。请改正后重新输出完整的 JSON。\n' + planningFormat
          : [
              planningRules,
              history(w),
              given.text ? '参考资料：\n' + given.text : '',
              base
                ? '用户目前确认的版本：' + base.title + '。' + base.wishTree.summary
                : '还没有确认过任何版本。',
              '项目目录（只读，需要时查看）：' + this.io.projectRoot,
              target ? '正在修改的里程碑：\n' + JSON.stringify(target) : '',
              '这次要做的：' + request.reason,
              planningFormat,
            ]
              .filter(Boolean)
              .join('\n\n');
      try {
        await this.send(
          runId,
          root.id,
          LEAD_AGENT,
          w.lead,
          '许愿负责人',
          this.io.projectRoot,
          prompt,
          given.images,
        );
      } catch (e) {
        await this.settlePlan(plan, root.id, w.rev, runId, { error: '负责人启动失败：' + message(e) });
      }
      return;
    }
    if (turn.status === 'running' || run?.activeTurnId) return this.refuse(run);
    await this.settlePlan(
      plan,
      root.id,
      w.rev,
      runId,
      turn.status === 'completed'
        ? { text: await this.io.text(run!, attempt) }
        : { error: turn.error?.message ?? '负责人的规划被中断' },
    );
  }
  private async settlePlan(
    plan: PlanState,
    id: PlanNodeId,
    rev: number,
    runId: RunId,
    reply: { readonly text?: string; readonly error?: string },
  ) {
    const change = finishPlanning(plan, id, runId, reply, this.ctx());
    if (typeof change !== 'string') await this.io.change(id, rev, change);
  }

  /** One transition per call. Saving wakes the driver again for the next one. */
  private async milestone(
    plan: PlanState,
    root: WishRootNode,
    node: PlanNode,
    m: WishMilestoneNode,
  ): Promise<number | undefined> {
    const now = this.now();
    const save = (next: Partial<WishMilestoneNode>) =>
      this.io.change(node.id, m.rev, { nodes: [withMilestone(node, { ...m, ...next, rev: m.rev + 1 })] });
    const left = wishRemaining(m, now);
    const running = m.tasks.filter((t) => t.status === 'running');
    if (left.ms === 0) {
      await this.quiet(m);
      const tasks = m.tasks.map((t) =>
        t.status === 'running' || t.status === 'queued' ? { ...t, status: 'cancelled' as const } : t,
      );
      await save({ ...outOfBudget(m, this.ctx()), tasks, ...idle(m) });
      return;
    }

    for (const t of running) {
      const run = this.io.run(t.runId);
      const turn = run?.turns[t.turn - 1];
      if (!turn) {
        if (run?.activeTurnId) continue;
        try {
          await this.sendTask(plan, node, m, t);
        } catch (e) {
          await save(settled(m, t, { status: 'failed', reply: '启动失败：' + message(e) }));
          return;
        }
        continue;
      }
      if (turn.status === 'running' || run?.activeTurnId) {
        await this.refuse(run);
        continue;
      }
      await save(await this.collect(node, m, t, run!));
      return;
    }

    const lead = m.lead;
    if (lead?.waiting) {
      const run = this.io.run(lead.runId);
      const turn = run?.turns[lead.turn - 1];
      if (!turn && !run?.activeTurnId) await this.sendLead(root, node, m);
      else if (turn && turn.status !== 'running' && !run?.activeTurnId) {
        await this.answer(plan, node, m, lead, run!, turn);
        return;
      } else await this.refuse(run);
    }

    if (m.phase === 'pausing') {
      if (running.length || lead?.waiting) return now + left.ms;
      await save({ phase: 'paused', usedMs: m.usedMs + Math.max(0, now - (m.since ?? now)), since: null });
      return;
    }
    const queued = m.tasks.find((t) => t.status === 'queued');
    if (queued && left.turns > 0) {
      // Paid for before it is sent, so a restart resumes the turn instead of buying it twice.
      await save({
        usedTurns: m.usedTurns + 1,
        tasks: m.tasks.map((t) =>
          t.id === queued.id ? { ...t, status: 'running' as const, due: now + WATCHDOG_MS } : t,
        ),
      });
      return;
    }
    if (m.queue.length && !lead?.waiting && left.turns > 0) {
      await save({
        usedTurns: m.usedTurns + 1,
        queue: [],
        lead: {
          runId: lead?.runId ?? this.io.ports.ids.next('run'),
          turn: (lead?.turn ?? 0) + 1,
          retries: 0,
          waiting: true,
          reason: m.queue.join('\n'),
        },
      });
      return;
    }
    if (left.turns === 0 && !running.length && !lead?.waiting) {
      const tasks = m.tasks.map((t) => (t.status === 'queued' ? { ...t, status: 'cancelled' as const } : t));
      await save({ ...outOfBudget(m, this.ctx()), tasks });
      return;
    }
    const late = running.filter((t) => now >= t.due);
    if (late.length) {
      await save({
        tasks: m.tasks.map((t) => (late.includes(t) ? { ...t, due: now + WATCHDOG_MS } : t)),
        queue: [...m.queue, ...late.map((t) => t.id + ' 十分钟还没做完，请判断继续等还是叫停')],
      });
      return;
    }
    return Math.min(now + left.ms, ...running.map((t) => t.due));
  }

  private async collect(node: PlanNode, m: WishMilestoneNode, t: WishTreeTask, run: RunState) {
    const turn = run.turns[t.turn - 1]!;
    const member = m.card?.team.find((a) => a.id === t.member);
    if (turn.status !== 'completed')
      return settled(m, t, {
        status: 'failed',
        reply: turn.error?.message ?? turn.abortReason ?? '执行被中断',
      });
    const reply = await this.io.text(run, t.turn);
    if (member?.role === 'checker') {
      const verdict = readVerdict(reply);
      return settled(m, t, { status: 'completed', reply, ...(verdict ? { verdict } : {}) });
    }
    let complete = true;
    const files =
      this.io.ports.blobStore.collectDelivery?.(jobKey(node.id, t.variant), () => {
        complete = false;
      }) ?? [];
    return settled(m, t, {
      status: 'completed',
      reply: complete ? reply : reply + '\n（有文件没能收集，请检查目录里是否有链接）',
      files: files.map((f) => ({ ...f, deliverySource: node.id })),
    });
  }

  private async answer(
    plan: PlanState,
    node: PlanNode,
    m: WishMilestoneNode,
    lead: NonNullable<WishMilestoneNode['lead']>,
    run: RunState,
    turn: RunState['turns'][number],
  ) {
    const put = (next: Partial<WishMilestoneNode>) =>
      this.io.change(node.id, m.rev, { nodes: [withMilestone(node, { ...m, ...next, rev: m.rev + 1 })] });
    const stuck = (reason: string) =>
      put({
        phase: 'deciding',
        usedMs: m.usedMs + Math.max(0, this.now() - (m.since ?? this.now())),
        since: null,
        lead: { ...lead, waiting: false },
        decision: { reason, options: ['再试一次'] },
      });
    if (turn.status !== 'completed') {
      await stuck('负责人中断了：' + (turn.error?.message ?? turn.abortReason ?? '原因不明'));
      return;
    }
    let change: WishChange;
    try {
      change = decideMilestone(
        plan,
        node.id,
        {
          text: await this.io.text(run, lead.turn),
          ids: { run: () => this.io.ports.ids.next('run') },
        },
        this.ctx(),
      );
    } catch (e) {
      if (lead.retries >= FORMAT_RETRIES || wishRemaining(m, this.now()).turns === 0)
        await stuck('负责人没能给出可执行的安排：' + message(e));
      else
        await put({
          usedTurns: m.usedTurns + 1,
          lead: {
            ...lead,
            turn: lead.turn + 1,
            retries: lead.retries + 1,
            reason: '上次的安排不能执行：' + message(e) + '。请改正后重新输出完整的 JSON。',
          },
        });
      return;
    }
    await this.io.change(node.id, m.rev, {
      ...change,
      nodes: change.nodes.map((n) => {
        const t = n.wishTree;
        if (t?.role === 'milestone') return { ...n, wishTree: { ...t, lead: { ...lead, waiting: false } } };
        if (t?.role !== 'candidate') return n;
        const location = this.directory(node.id, t.label);
        return { ...n, wishTree: { ...t, acceptance: { ...t.acceptance, location } } };
      }) as readonly PlanNode[],
    });
  }

  private directory(milestone: PlanNodeId, label: string) {
    return this.io.ports.blobStore.deliveryDirectory?.(jobKey(milestone, label)) ?? this.io.projectRoot;
  }

  private product(plan: PlanState, id: PlanNodeId | undefined) {
    const c: WishCandidateNode | undefined = wishOf(plan, id, 'candidate')?.wishTree;
    return c && c.label + '「' + c.name + '」，在 ' + this.directory(c.milestone, c.label);
  }

  private async sendTask(plan: PlanState, node: PlanNode, m: WishMilestoneNode, t: WishTreeTask) {
    const member = m.card!.team.find((a) => a.id === t.member)!;
    const job = m.jobs.find((j) => j.label === t.variant);
    const dir = this.directory(node.id, t.variant);
    const source = m.tasks.find((x) => x.id === t.relayedFrom);
    const checker = member.role === 'checker';
    const prompt = [
      t.turn === 1 ? '你的任务说明：\n' + member.prompt : '',
      t.turn === 1 ? this.agreement(m) : '',
      job && !checker && t.turn === 1 ? this.starting(plan, job) : '',
      source
        ? m.card!.team.find((a) => a.id === source.member)?.name + ' 的原话：\n' + (source.reply ?? '')
        : '',
      '这次要做的（成品 ' + t.variant + (job ? '「' + job.name + '」' : '') + '）：\n' + t.instruction,
      checker
        ? '成品目录：' +
          dir +
          '\n不要修改里面的文件。照验收方式实际试用，也检查以前确认过的功能。只写你真的试过的结果，没试到的单独列为未验证。最后一行只写「结论：通过」或「结论：退回」。'
        : '只做成品 ' +
          t.variant +
          '，其他编号另有安排，不要做进来。只在这个目录里工作，成品直接放在里面，不要放依赖包、自测记录和中间文件：' +
          dir +
          '\n需要参考现有项目时可以读取 ' +
          this.io.projectRoot +
          '，不要修改它。做完后写清怎么打开、试哪几步、还有什么没做。',
    ]
      .filter(Boolean)
      .join('\n\n');
    await this.send(t.runId, node.id, memberAgent(member.id), member.choice!, member.name, dir, prompt, []);
  }

  private agreement(m: WishMilestoneNode) {
    const c = m.card!;
    const answers = c.questions.map((q) => q.text + ' 用户选择：' + q.answer);
    return [
      '和用户约定的交付：\n' + bullet(c.outcomes),
      '验收方式：\n' + bullet(c.acceptance),
      c.excluded.length ? '这次不做：\n' + bullet(c.excluded) : '',
      answers.length ? '用户已经决定：\n' + bullet(answers) : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  private starting(plan: PlanState, job: WishJob) {
    const base = this.product(plan, job.base);
    const refs = (job.refs ?? []).map((id) => this.product(plan, id)).filter(Boolean) as string[];
    return [
      base ? '从这一版开始，先复制到自己的目录再改，不要动原来的文件：' + base : '从零开始制作。',
      refs.length ? '只作参考，不要直接拼接：\n' + bullet(refs) : '',
      job.request ? '用户的要求：' + job.request : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  private async sendLead(root: WishRootNode, node: PlanNode, m: WishMilestoneNode) {
    const lead = m.lead!;
    const left = wishRemaining(m, this.now());
    const names = new Map(m.card!.team.map((a) => [a.id, a.name]));
    const retry = lead.retries > 0;
    const prompt = [
      lead.turn === 1 ? history(root) : '',
      lead.turn === 1 ? '里程碑「' + node.title + '」已开工。\n' + this.agreement(m) : '',
      lead.turn === 1
        ? '成员：\n' +
          bullet(
            m.card!.team.map(
              (a) => a.name + '（' + (a.role === 'checker' ? '检查' : '制作') + '）：' + a.duty,
            ),
          )
        : '',
      '这一轮要交的成品：\n' +
        bullet(m.jobs.map((j) => j.label + '「' + j.name + '」' + (j.request ? '，要求：' + j.request : ''))),
      retry
        ? ''
        : '任务进展：\n' +
          (bullet(
            m.tasks.map(
              (t) =>
                t.id +
                ' ' +
                names.get(t.member) +
                ' 成品 ' +
                t.variant +
                ' ' +
                statusText[t.status] +
                (t.verdict ? '，检查' + (t.verdict === 'pass' ? '通过' : '退回') : '') +
                (t.files ? '，文件 ' + t.files.length + ' 个' : ''),
            ),
          ) || '还没有派活'),
      '唤醒原因：\n' + lead.reason,
      '剩余 ' +
        Math.floor(left.ms / 60_000) +
        ' 分钟、' +
        left.turns +
        ' 轮。' +
        (left.low ? '额度只剩两成，请收尾：只做检查、返修和提交。' : ''),
      leadFormat,
    ]
      .filter(Boolean)
      .join('\n\n');
    try {
      await this.send(
        lead.runId,
        node.id,
        LEAD_AGENT,
        root.lead,
        '许愿负责人',
        this.io.projectRoot,
        prompt,
        [],
      );
    } catch (e) {
      await this.io.change(node.id, m.rev, {
        nodes: [
          withMilestone(node, {
            ...m,
            rev: m.rev + 1,
            phase: 'deciding',
            usedMs: m.usedMs + Math.max(0, this.now() - (m.since ?? this.now())),
            since: null,
            lead: { ...lead, turn: lead.turn - 1, waiting: false },
            decision: { reason: '负责人启动失败：' + message(e), options: ['再试一次'] },
          }),
        ],
      });
    }
  }

  private async send(
    runId: RunId,
    planNodeId: PlanNodeId,
    agent: string,
    choice: WishAgentChoice,
    title: string,
    cwd: string,
    prompt: string,
    images: readonly Attachment[],
  ) {
    const persona =
      agent === LEAD_AGENT
        ? leadPersona
        : '你是许愿团队的「' + title + '」，只做分派给你的事，如实报告结果。';
    this.io.register(runId, {
      schemaVersion: 1,
      id: asAgentId(agent),
      name: title,
      engine: choice.engine,
      permission: { mode: 'auto' },
      timeouts: this.io.ports.compileEnv.getModelSettings?.(this.io.workspaceId)?.timeouts ?? {
        idleSec: 1800,
        hardSec: null,
      },
      studioAccess: [],
      requiredLocks: [],
      persona,
      personaRef: await this.io.ports.blobStore.put(new TextEncoder().encode(persona), 'text/markdown'),
      layer: 'workspace',
    });
    if (!this.io.run(runId))
      await this.io.dispatch({
        type: 'run.create',
        runId,
        agentId: asAgentId(agent),
        engine: choice.engine,
        model: choice.model,
        ...(choice.modelConfig ? { modelConfig: choice.modelConfig } : {}),
        workspaceId: this.io.workspaceId,
        planId: this.io.planId,
        planNodeId,
        cwd,
        title,
        permission: { mode: 'auto' },
      });
    const usable =
      this.io.run(runId)?.config.capabilities.images === 'none'
        ? []
        : images.slice(0, IMAGE_LIMITS.MAX_IMAGES_PER_TURN);
    await this.io.dispatch({
      type: 'run.send',
      runId,
      text: prompt,
      ...(usable.length ? { images: usable } : {}),
    });
  }

  /** Nobody is watching these sessions, so an extra permission request would hang forever. */
  private async refuse(run: RunState | undefined) {
    if (!run?.pendingPermission) return;
    await this.io.dispatch({
      type: 'permission.decide',
      runId: run.id,
      requestId: run.pendingPermission.requestId,
      decision: 'deny',
    });
  }

  private async quiet(m: WishMilestoneNode) {
    for (const id of new Set([...(m.lead ? [m.lead.runId] : []), ...m.tasks.map((t) => t.runId)]))
      await this.abort(id);
  }

  private async abort(id: RunId) {
    const run = this.io.run(id);
    if (run?.activeTurnId && run.status !== 'stopping')
      await this.io.dispatch({ type: 'run.abort', runId: id, reason: '许愿已停下' });
  }
}

const statusText: Record<WishTreeTask['status'], string> = {
  queued: '排队中',
  running: '进行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已叫停',
};
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const jobKey = (milestone: PlanNodeId, label: string) => JSON.stringify(['wish-tree', milestone, label]);
const idle = (m: WishMilestoneNode) => (m.lead ? { lead: { ...m.lead, waiting: false } } : {});
function settled(
  m: WishMilestoneNode,
  t: WishTreeTask,
  result: Pick<WishTreeTask, 'status' | 'reply'> & Partial<WishTreeTask>,
): Partial<WishMilestoneNode> {
  const name = m.card?.team.find((a) => a.id === t.member)?.name ?? t.member;
  const verdict = result.verdict === 'pass' ? '，检查通过' : result.verdict === 'return' ? '，检查退回' : '';
  return {
    tasks: m.tasks.map((x) => (x.id === t.id ? { ...x, ...result } : x)),
    queue: [
      ...m.queue,
      t.id +
        ' ' +
        name +
        '（成品 ' +
        t.variant +
        '）' +
        statusText[result.status] +
        verdict +
        '：' +
        (result.reply ?? '').slice(-800),
    ],
  };
}
