import {
  EXTERNAL_CLI_ENGINES,
  type RunId,
  researchFiles,
  type WishAction,
  type WishControl,
  type WishDefinition,
  type WishState,
  type WishTask,
  type WorkId,
  wishArtifacts,
  wishElapsed,
  wishTaskId,
} from '@nan-studio/protocol';

import { isModelConfig } from '../kernel/model.js';

function validText(t: unknown): t is string {
  return typeof t === 'string' && !!t.trim();
}
function count(n: unknown) {
  return Number.isSafeInteger(n) && Number(n) > 0 && Number(n) <= 1000000;
}
function validRole(r: WishDefinition['captain']) {
  return (
    r &&
    (validText(r.ref) || (r.ref === '' && !!r.engine)) &&
    (r.engine === undefined || EXTERNAL_CLI_ENGINES.includes(r.engine)) &&
    (r.assets === undefined ||
      (r.ref === '' &&
        !!r.assets &&
        typeof r.assets === 'object' &&
        !Array.isArray(r.assets) &&
        Object.entries(r.assets).every(
          ([key, values]) =>
            ['rules', 'skills', 'mcp'].includes(key) && Array.isArray(values) && values.every(validText),
        ))) &&
    (r.permission === undefined || ['read_only', 'ask', 'auto'].includes(r.permission)) &&
    (r.model === undefined || typeof r.model === 'string') &&
    (r.modelConfig === undefined || isModelConfig(r.modelConfig))
  );
}
export function wishError(d: WishDefinition) {
  if (
    !d ||
    !validText(d.name) ||
    [d.description, d.playbookRef, d.requirementsRef].some((x) => x !== undefined && typeof x !== 'string') ||
    (d.version !== undefined && !count(d.version)) ||
    (d.research !== undefined && typeof d.research !== 'boolean') ||
    !validRole(d.captain) ||
    typeof d.playbook !== 'string' ||
    typeof d.requirements !== 'string'
  )
    return '请检查团队名称、队长的执行引擎或智能体，以及任务要求';
  if (
    !Array.isArray(d.resources) ||
    !d.resources.length ||
    d.resources.some(
      (r) =>
        !validRole(r) ||
        (r.kind === 'flow' && (!validText(r.ref) || !!r.engine || !!r.assets)) ||
        !validText(r.id) ||
        !validText(r.name) ||
        typeof r.usage !== 'string' ||
        !['flow', 'chat'].includes(r.kind),
    ) ||
    new Set(d.resources.map((r) => r.id)).size !== d.resources.length
  )
    return '请配置合法且编号唯一的单聊或子规划资源';
  if (
    d.research &&
    !['r1', 'r2', 'r3'].every((id) => d.resources.some((r) => r.id === id && r.kind === 'chat'))
  )
    return '联网调研须保留资料调研、方案分析和反方审查三个角色，可更换智能体';
  if (![d.maxRounds, d.maxMinutes, d.watchdogMinutes].every(count)) return '轮次、时长和提醒间隔必须为正整数';
  return '';
}
// The captain and reviewers assess evidence and factual quality. These checks only enforce the measurable format.
export function researchError([report = '', comparison = '', rollout = '', sources = '']: readonly string[]) {
  if (report.replace(/\s/g, '').length < 3000) return '调研报告正文不足 3000 字';
  const rows = comparison.split(/\r?\n/).map((line) =>
    line
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
      .map((s) => s.trim()),
  );
  const full = (row: string[]) => row.length >= 7 && row.every(Boolean);
  const table = rows.some(
    (row, i) =>
      i > 0 &&
      row.length >= 7 &&
      row.every((cell) => /^:?-{3,}:?$/.test(cell)) &&
      full(rows[i - 1]!) &&
      rows.slice(i + 1, i + 4).filter(full).length === 3,
  );
  if (!table) return '方案对比需要 Markdown 表格，首列方案名，至少 3 行方案和 6 列维度';
  for (const label of ['阶段', '风险'])
    for (const index of [1, 2, 3]) {
      if (!rollout.replace(/\s/g, '').includes(label + index))
        return '推荐实施方案中未找到标注：' + label + ' ' + index;
    }
  const links = new Set<string>(),
    primary = new Set<string>();
  for (const line of sources.split(/\r?\n/)) {
    const link = line.match(/https?:\/\/[^\s\])>，。；|]+/i)?.[0];
    if (!link) continue;
    links.add(link);
    if (line.includes('一手') && !line.includes('非一手')) primary.add(link);
  }
  if (links.size < 10 || primary.size < 5)
    return '参考资料请每行一个不同网址，至少 10 条，其中至少 5 行标注一手';
  return '';
}
export function resting(w: WishState) {
  return !['thinking', 'waiting', 'pausing'].includes(w.phase);
}
export function settleWish(w: WishState, phase: WishState['phase'], now: number, summary: string) {
  w.usedMs = Math.min(w.budgetMs, wishElapsed(w, now));
  if (phase === 'paused') w.pausedAt = now;
  w.since = null;
  w.phase = phase;
  w.summary = summary;
  if (phase !== 'paused') {
    w.pending = [];
    w.all = [];
    w.alarm = null;
  }
}
export function controlWish(current: WishState, c: WishControl, now: number): WishState | string {
  const w = { ...current, rev: current.rev + 1 };
  if (!c || ['stopped', 'achieved', 'failed'].includes(w.phase)) return '本次许愿已结束';
  const rounds = c.rounds ?? 0,
    minutes = c.minutes ?? 0;
  if (
    (rounds !== 0 && !count(rounds)) ||
    (minutes !== 0 && !count(minutes)) ||
    (c.advice !== undefined && typeof c.advice !== 'string')
  )
    return '请检查追加预算和补充意见';
  let note = '';
  if (c.action === 'stop') {
    note = '用户停止许愿';
    settleWish(w, 'stopped', now, note);
  } else if (c.action === 'pause' && (w.phase === 'thinking' || w.phase === 'waiting')) {
    w.phase = 'pausing';
    note = '用户请求暂停';
  } else if (c.action === 'extend' || c.action === 'resume') {
    if (c.action === 'extend' && !minutes && !rounds) return '请增加轮次或时长';
    if (c.action === 'resume' && !resting(w)) return '当前没有暂停';
    w.limit += rounds;
    w.budgetMs += minutes * 60000;
    note = rounds || minutes ? '追加 ' + rounds + ' 轮、' + minutes + ' 分钟' : '';
    if (resting(w) && (c.action === 'resume' || w.phase !== 'paused')) {
      if (w.phase !== 'paused' && !minutes && !rounds) return '继续前请追加预算';
      if (w.usedMs >= w.budgetMs || w.rounds >= w.limit) return '请补足耗尽的预算';
      note += ' 恢复执行' + (c.advice?.trim() ? '，补充意见：' + c.advice.trim() : '');
      const pause = Math.max(0, now - (w.pausedAt ?? now));
      delete w.pausedAt;
      if (w.phase === 'paused') {
        w.tasks = w.tasks.map((t) => ({ ...t, due: t.due + pause }));
        if (w.alarm) w.alarm += pause;
      }
      w.phase = 'waiting';
      w.since = now;
      w.queue = [...w.queue, note];
      w.summary = '';
      w.all = [];
    } else if (c.advice?.trim()) return '只能在恢复时补充意见';
  } else return '当前状态不允许该操作';
  w.notes = [...w.notes, { at: now, text: note }];
  return w;
}
export function activeTask(t: WishTask) {
  return t.status === 'queued' || t.status === 'running';
}
export function startDecision(w: WishState, now: number) {
  if (w.rounds >= w.limit) {
    settleWish(w, 'exhausted', now, '决策轮次已耗尽');
    return;
  }
  w.rounds++;
  w.turn++;
  w.phase = 'thinking';
  w.reason = w.queue.join('\n') || '许愿启动';
  w.queue = [];
  w.all = [];
  w.retries = 0;
}
export function currentTask(w: WishState, key?: string) {
  return w.tasks.filter((t) => t.key === key).at(-1);
}
// Validate a complete decision against a private copy before exposing any side effects.
export function decideWish(
  w: WishState,
  d: WishDefinition,
  text: string,
  now: number,
  ids: { run: () => RunId; work: () => WorkId },
): WishState {
  const start = text.indexOf('{'),
    end = text.lastIndexOf('}');
  const decision = JSON.parse(text.slice(start, end + 1)) as {
    summary: string;
    actions: WishAction[];
    waitFor?: 'any' | 'all';
  };
  const { summary, actions } = decision;
  if (
    !validText(summary) ||
    !Array.isArray(actions) ||
    !actions.length ||
    actions.length > 64 ||
    (decision.waitFor && !['any', 'all'].includes(decision.waitFor))
  )
    throw Error('需要摘要及有效动作列表');
  const next: WishState = {
    ...w,
    phase: 'waiting',
    tasks: [...w.tasks],
    pending: [],
    all: [],
    timeline: [
      ...w.timeline,
      { round: w.rounds, turn: w.turn, at: now, reason: w.reason, summary, actions: [] },
    ],
  };
  const touched = new Set<string>();
  for (const raw of actions) {
    const a = { ...raw };
    if (
      [a.key, a.resource, a.label, a.instruction, a.target].some(
        (s) => s !== undefined && typeof s !== 'string',
      )
    )
      throw Error('动作中的编号、主题和指令应为文本');
    const t = currentTask(w, a.key);
    if (a.key && touched.has(a.key)) throw Error('同一批次不能重复控制一个任务');
    if (a.key) touched.add(a.key);
    switch (a.type) {
      case 'finish': {
        if (
          actions.length !== 1 ||
          !['achieved', 'unachieved'].includes(a.outcome ?? '') ||
          !Array.isArray(a.deliverables ?? [])
        )
          throw Error('收口须为唯一动作，包含结果与交付编号');
        if (new Set(a.deliverables ?? []).size !== (a.deliverables?.length ?? 0)) throw Error('交付编号重复');
        const files = wishArtifacts(w);
        next.files = (a.deliverables ?? []).map((id) => {
          const f = files.find((x) => x.id === id);
          if (!f) throw Error('交付编号不属于本次许愿');
          return { ...f.file, deliveryRound: 1 };
        });
        if (
          d.research &&
          a.outcome === 'achieved' &&
          (!researchFiles.every((name) =>
            next.files.some((f) => f.path?.split(/[\\/]/).at(-1) === name && f.blob?.size),
          ) ||
            !['r1', 'r3'].every((id) => w.tasks.some((t) => t.resource === id && t.status === 'completed')))
        )
          throw Error('请完成四份非空调研文档、资料调研及独立反方审查');
        settleWish(next, a.outcome === 'achieved' ? 'achieved' : 'unachieved', now, summary);
        break;
      }
      case 'dispatch_chat':
      case 'dispatch_flow': {
        const chat = a.type === 'dispatch_chat',
          reuse = chat && a.mode === 'continue';
        const resource = d.resources.find(
          (r) => r.id === (reuse ? t?.resource : a.resource) && r.kind === (chat ? 'chat' : 'flow'),
        );
        if (
          !resource ||
          !validText(a.instruction) ||
          (reuse && (!t?.runId || activeTask(t) || (!!a.resource && a.resource !== t.resource))) ||
          (chat && !reuse && a.mode !== 'new') ||
          (a.input !== undefined && (typeof a.input !== 'object' || !a.input || Array.isArray(a.input)))
        )
          throw Error('资源越界、缺少指令或会话无法续接');
        a.key = reuse ? t!.key : 's' + (next.tasks.length + 1);
        a.label = reuse ? t!.label : validText(a.label) ? a.label : resource.name;
        const task: WishTask = {
          key: a.key,
          label: a.label,
          resource: resource.id,
          turn: reuse ? t!.turn + 1 : 1,
          instruction: a.instruction,
          status: 'queued',
          due: now + d.watchdogMinutes * 60000,
          ...(chat ? { runId: reuse ? t!.runId! : ids.run() } : { workId: ids.work() }),
          ...(a.input ? { input: a.input } : {}),
        };
        next.tasks.push(task);
        if (decision.waitFor === 'all') next.all!.push(wishTaskId(task));
        break;
      }
      case 'resolve_work':
        if (
          !t?.workId ||
          !t.gate ||
          t.status !== 'blocked' ||
          !['approve', 'reject', 'signoff', 'reply'].includes(a.decision ?? '') ||
          (a.decision === 'reply' && !validText(a.instruction)) ||
          (a.branch !== undefined && typeof a.branch !== 'boolean')
        )
          throw Error('只能代批本次许愿中待处理的子规划');
        a.gateId = t.gate.id;
        a.attempt = t.gate.attempt;
        next.pending!.push(a);
        break;
      case 'cancel_task':
        if (!t || (!activeTask(t) && t.status !== 'blocked')) throw Error('只能停止本次许愿中正在执行的任务');
        next.pending!.push(a);
        break;
      case 'schedule_check':
        if (!count(a.afterSeconds)) throw Error('预约秒数无效');
        next.alarm = now + a.afterSeconds! * 1000;
        break;
      case 'wait':
        break;
      default:
        throw Error('未知动作');
    }
    next.timeline.at(-1)!.actions.push(a);
  }
  if (
    next.phase === 'waiting' &&
    !next.pending?.length &&
    !next.tasks.some(activeTask) &&
    !next.alarm &&
    !next.queue.length
  )
    throw Error('没有可等待的任务，请派发、预约或收口');
  return next;
}
