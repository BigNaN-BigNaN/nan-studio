import {
  type WishAction,
  type WishPhase,
  type WishState,
  type WishTask,
  wishTaskId,
} from '@nan-studio/protocol';
export function clock(ms: number) {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
}
export function budgetValues(rounds: number, limit: number, elapsed: number, max: number) {
  const time = Math.min(max, Math.floor(elapsed / 1000) * 1000);
  return [
    [rounds, limit],
    [elapsed, max],
  ].map(([value = 0, cap = 0], i) => {
    const ratio = cap > 0 ? Math.min(1, Math.max(0, value / cap)) : 0;
    const used = i ? time : value;
    return {
      label: i ? '运行时间' : '决策轮数',
      ratio,
      percent: (ratio * 100).toFixed(1) + '%',
      value: i ? clock(used) + ' / ' + clock(cap) : used + ' / ' + cap + ' 轮',
      left: i ? clock(cap - used) : Math.max(0, cap - used) + ' 轮',
    };
  });
}
export function phaseMode(p: WishPhase) {
  return p === 'achieved'
    ? 'done'
    : p === 'thinking' || p === 'waiting' || p === 'pausing'
      ? 'live'
      : p === 'paused' || p === 'unachieved' || p === 'exhausted'
        ? 'resume'
        : 'ended';
}
export function previewText(text: string, limit: number) {
  const plain = text
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*`]/g, '')
    .trim();
  const chars = Array.from(plain);
  return chars.length > limit
    ? chars
        .slice(0, limit - 1)
        .join('')
        .trimEnd() + '…'
    : plain;
}
export function intent(t: WishTask) {
  const text = (t.instruction || t.summary || t.label)
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*`]/g, '')
    .replace(/（(需(?:打磨|修复|优化|调整)[^）]+)）/g, '。$1。')
    .replace(/(?:file:\/\/|\b[a-z]:[\\/])[^\s）)]+/gi, '');
  const review = text.match(/(V\d+)\s*改动进行[^。\n]{0,70}全场景实测/);
  if (review) return review[1] + ' · 全场景实测与验收';
  const repeat = text.match(/(?:独立|浏览器)[^。\n]{0,48}(V\d+)\s*复验/);
  if (repeat) return repeat[1] + ' · 独立复验';
  const focus = text.match(/(?:按以下|的)\s*(V\d+\s*(?:极致)?(?:收尾打磨|打磨清单))/i)?.[1];
  if (focus)
    return /清单$/.test(focus) && text.includes('修复') ? focus.replace(/清单$/, ' · 修复验收问题') : focus;
  const clauses = text
    .split(/[。！；\n，：]/)
    .map((x) =>
      x
        .trim()
        .replace(/^[-·•\s]+/, '')
        .replace(/^(?:现在)?(?:请你?)?(?:仅做一次|同时|按以下|做一次)?(?:队长制定的)?/, '')
        .replace(/^\d+[.、]\s*/, '')
        .replace(/[（(].*$/, '')
        .replace(/^.*[）)]/, ''),
    )
    .filter(
      (x) =>
        x.length >= 4 &&
        !/^(?:需打磨\s*V\d+$|高度精准|小改动|快速完成)|已完成|已更新|已经|先不要|已基于|你好|非常|辛苦|^你的|^参考|^并已|^但验收报告|^程序员现状|^阅读|^先完整阅读/.test(
          x,
        ),
    );
  const score = (x: string) =>
    (/全场景实测|进行真实无头|盘点与技术评估/.test(x) ? 6 : 0) +
    (/修复|改造|验证|盘点|打磨|交付|复验|实测|实施|验收报告/.test(x) ? 4 : 0) +
    (/^(完成|实施|修复|针对|继续|根据|验证|执行|进行|本轮)/.test(x) ? 2 : 0) +
    (/需打磨|需修复|收尾|代码改造|复验/.test(x) ? 2 : 0) -
    (x.length > 42 ? 3 : 0);
  const line = clauses
    .slice(0, 10)
    .reduce((best, x) => (score(x) > score(best) ? x : best), clauses[0] || t.label);
  const version = text.match(
    /(?:需打磨\s*|完成\s*|进行\s*|\s)(V\d+)\s*(?:收尾|复验|验收|改动|打磨|修复|极致收尾|）)/i,
  )?.[1];
  const stage = version ?? text.match(/需打磨\s*(V\d+)/i)?.[1];
  return (stage && !line.includes(stage) ? stage + ' · ' : '') + previewText(line, 46);
}
export function captainReply(raw: string) {
  try {
    const data = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
    if (
      typeof data?.summary === 'string' &&
      Array.isArray(data.actions) &&
      data.actions.every(
        (a: unknown) => a && typeof a === 'object' && 'type' in a && typeof a.type === 'string',
      )
    )
      return {
        summary: data.summary as string,
        wait: data.waitFor === 'all' ? '全部完成' : data.waitFor === 'any' ? '任一完成' : '',
      };
  } catch {}
  return undefined;
}
export function buildIndex(w: WishState) {
  const tasks = new Map(w.tasks.map((t) => [wishTaskId(t), t]));
  const byRole = new Map<string, WishTask[]>(),
    sources = new Map<string, WishTask>(),
    turns = new Map<string, number>(),
    actions = new Map<WishAction, WishTask>();
  for (const t of w.tasks) {
    const group = byRole.get(t.resource) ?? [];
    group.push(t);
    byRole.set(t.resource, group);
    for (const file of t.files ?? []) if (file.blob) sources.set(file.blob.sha256, t);
  }
  for (const r of w.timeline)
    for (const a of r.actions) {
      if (!a.key) continue;
      if (a.type === 'dispatch_chat' || a.type === 'dispatch_flow')
        turns.set(a.key, (turns.get(a.key) ?? 0) + 1);
      const task = tasks.get(a.key + '#' + turns.get(a.key));
      if (task) actions.set(a, task);
    }
  return {
    tasks,
    byRole,
    sources,
    actions,
    rounds: new Map(w.timeline.map((r) => [r.turn, r])),
    selected: new Set(w.files.map((f) => f.blob?.sha256)),
  };
}

export const phaseTone = {
  achieved: 'ok',
  thinking: 'live',
  waiting: 'live',
  pausing: 'pause',
  paused: 'pause',
  exhausted: 'warn',
  unachieved: 'warn',
  failed: 'danger',
  stopped: 'neutral',
} as const;
export function alarmVisible(phase: WishPhase, alarm: number | null | undefined, now: number) {
  return phase === 'waiting' && !!alarm && alarm > now;
}
export function budgetReady(w: WishState, r: number, m: number) {
  return (
    [r, m].every((x) => Number.isSafeInteger(x) && x >= 0 && x <= 1000000) &&
    (w.phase === 'paused' || r + m > 0) &&
    (phaseMode(w.phase) !== 'resume' || (w.rounds < w.limit + r && w.usedMs < w.budgetMs + m * 60000))
  );
}
export function lanes(w: WishState, index: ReturnType<typeof buildIndex>) {
  const start = new Map<string, number>();
  const waiting = new Map<string, string>();
  return w.timeline.map((round, i) => {
    const returns = [];
    // Watchdog notices and cited deliverables also contain task keys. Only
    // the engine's status line acknowledges a dispatch.
    for (const match of round.reason.matchAll(
      /^([^\s]+#\d+) [^\n]*? · (?:等待代批|已完成|已停止|失败|排队中)(?: |$)/gm,
    )) {
      const key = match[1]!,
        from = start.get(key),
        task = index.tasks.get(key);
      if (task && from !== undefined) {
        returns.push({ task, from });
        start.delete(key);
        waiting.delete(key);
      }
    }
    const nodes = round.actions.flatMap((action) => {
      const task = index.actions.get(action);
      if (!task) return [];
      const key = wishTaskId(task);
      if (action.type !== 'cancel_task') {
        start.set(key, i);
        waiting.set(key, task.resource);
      } else {
        waiting.delete(key);
        start.delete(key);
      }
      return [{ action, task }];
    });
    return { round, nodes, returns, waiting: [...new Set(waiting.values())], next: w.timeline[i + 1]?.at };
  });
}
