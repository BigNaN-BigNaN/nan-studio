import type {
  ArtifactTransferRef,
  Attachment,
  ExternalCliEngineId,
  ModelConfig,
  PlanNodeId,
  RunId,
} from '../index.js';

export interface WishAgentChoice {
  readonly engine: ExternalCliEngineId;
  readonly model: string;
  readonly modelConfig?: ModelConfig;
}

export interface WishMember {
  readonly id: string;
  readonly name: string;
  readonly duty: string;
  readonly role: 'maker' | 'checker';
  readonly handoffTo: string;
  readonly prompt: string;
  /** Prompts edited by the user survive a replan. */
  readonly edited?: boolean;
  readonly choice?: WishAgentChoice;
}

export interface WishVariant {
  readonly id: string;
  readonly name: string;
  readonly tradeoff: string;
}

export interface WishQuestion {
  readonly id: string;
  readonly text: string;
  readonly advice: string;
  readonly options: readonly string[];
  readonly answer?: string;
}

export interface WishBudget {
  readonly minutes: number;
  readonly turns: number;
}

/** Everything the user confirms before a milestone starts. */
export interface WishCard {
  readonly why: string;
  readonly outcomes: readonly string[];
  readonly variants: readonly WishVariant[];
  readonly acceptance: readonly string[];
  readonly excluded: readonly string[];
  readonly questions: readonly WishQuestion[];
  readonly team: readonly WishMember[];
  readonly scope: readonly string[];
  readonly budget: WishBudget;
}

export interface WishUnderstanding {
  readonly said: readonly string[];
  readonly guessed: readonly string[];
  readonly unconsidered: readonly string[];
}

export interface WishRemark {
  readonly at: number;
  readonly text: string;
  readonly kind: 'wish' | 'note' | 'choice' | 'revise' | 'mix' | 'reject' | 'restart' | 'decision';
  readonly images?: readonly Attachment[];
  readonly materialIds?: readonly string[];
}

/** One product being made in the current round. */
export interface WishJob {
  readonly label: string;
  readonly name: string;
  readonly base?: PlanNodeId;
  readonly refs?: readonly PlanNodeId[];
  readonly request?: string;
}

export type WishMilestonePhase =
  'draft' | 'making' | 'checking' | 'deciding' | 'choosing' | 'pausing' | 'paused' | 'achieved' | 'stopped';

export interface WishTreeTask {
  readonly id: string;
  readonly member: string;
  readonly variant: string;
  readonly runId: RunId;
  readonly turn: number;
  readonly status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  readonly instruction: string;
  /** The platform passes this reply on verbatim. */
  readonly relayedFrom?: string;
  readonly reply?: string;
  readonly files?: readonly ArtifactTransferRef[];
  readonly verdict?: 'pass' | 'return';
  readonly due: number;
}

export interface WishMessage {
  readonly at: number;
  readonly from: string;
  readonly to: string;
  readonly text: string;
  readonly original?: string;
  readonly relayed?: boolean;
  readonly returned?: boolean;
  readonly task?: string;
}

export interface WishAcceptance {
  readonly location: string;
  readonly open: string;
  readonly steps: readonly string[];
  readonly notDone: readonly string[];
  readonly notVerified: readonly string[];
  readonly issues: readonly string[];
}

/** Why the lead was asked to plan. Without a target it proposes the next milestone. */
export interface WishPlanRequest {
  readonly reason: string;
  readonly target?: PlanNodeId;
  readonly member?: string;
}

export type WishAct =
  | { readonly kind: 'note'; readonly text: string; readonly materialIds?: readonly string[] }
  | { readonly kind: 'retry_plan' }
  | { readonly kind: 'set_lead'; readonly lead: WishAgentChoice }
  | { readonly kind: 'edit_card'; readonly card: WishCard }
  | { readonly kind: 'replan'; readonly reason: string; readonly member?: string }
  | { readonly kind: 'restore_plan' | 'show_existing' }
  | { readonly kind: 'start' | 'pause' | 'resume' | 'stop' }
  | { readonly kind: 'extend'; readonly minutes: number; readonly turns: number }
  | { readonly kind: 'decide'; readonly text: string }
  | { readonly kind: 'choose' | 'restart' }
  | { readonly kind: 'revise'; readonly text: string }
  | { readonly kind: 'mix'; readonly candidates: readonly PlanNodeId[]; readonly text: string }
  | { readonly kind: 'reject'; readonly text: string };

export interface WishRootNode {
  readonly role: 'wish';
  readonly treeId: PlanNodeId;
  readonly rev: number;
  readonly lead: WishAgentChoice;
  readonly remarks: readonly WishRemark[];
  readonly understanding: WishUnderstanding;
  readonly planning:
    | { readonly status: 'idle' }
    | {
        readonly status: 'running';
        readonly runId: RunId;
        readonly attempt: number;
        readonly request: WishPlanRequest;
        readonly error?: string;
      }
    | { readonly status: 'failed'; readonly message: string; readonly request: WishPlanRequest };
  /** What the last replan changed and why. */
  readonly changes?: string;
  /** The accepted candidate that the live branch continues from. */
  readonly current?: PlanNodeId;
}

export interface WishMilestoneNode {
  readonly role: 'milestone';
  readonly treeId: PlanNodeId;
  readonly rev: number;
  readonly phase: WishMilestonePhase;
  /** Later milestones only carry a title until they come next. */
  readonly card?: WishCard;
  readonly previousCard?: WishCard;
  readonly teamStale?: boolean;
  readonly base?: PlanNodeId;
  readonly usedMs: number;
  readonly since: number | null;
  readonly usedTurns: number;
  readonly lead?: {
    readonly runId: RunId;
    readonly turn: number;
    readonly retries: number;
    /** The turn is paid for and its answer has not been applied yet. */
    readonly waiting: boolean;
    readonly reason: string;
  };
  readonly jobs: readonly WishJob[];
  readonly queue: readonly string[];
  readonly tasks: readonly WishTreeTask[];
  readonly messages: readonly WishMessage[];
  readonly decision?: {
    readonly reason: string;
    readonly options: readonly string[];
    readonly budget?: boolean;
  };
}

export interface WishCandidateNode {
  readonly role: 'candidate';
  readonly treeId: PlanNodeId;
  readonly rev: number;
  readonly milestone: PlanNodeId;
  readonly label: string;
  readonly name: string;
  readonly summary: string;
  readonly acceptance: WishAcceptance;
  readonly files: readonly ArtifactTransferRef[];
  readonly basedOn?: readonly PlanNodeId[];
  readonly status: 'open' | 'accepted' | 'passed_over';
}

export type WishTreeNode = WishRootNode | WishMilestoneNode | WishCandidateNode;

export const wishPhaseLabel: Record<WishMilestonePhase, string> = {
  draft: '草稿',
  making: '制作中',
  checking: '检查中',
  deciding: '需要你决定',
  choosing: '等你选',
  pausing: '暂停中',
  paused: '已暂停',
  achieved: '已达成',
  stopped: '已停止',
};

/** Later milestones are only the lead's outlook, so they do not wait for anyone. */
export function wishNeedsUser(t: WishTreeNode): boolean {
  if (t.role === 'wish') return t.planning.status === 'failed';
  if (t.role === 'candidate') return false;
  return t.phase === 'choosing' || t.phase === 'deciding' || (t.phase === 'draft' && !!t.card);
}

/** What a wish node is doing right now, or nothing when it is at rest. */
export function wishActivity(t: WishTreeNode): string | undefined {
  if (t.role === 'wish') return t.planning.status === 'running' ? '规划中' : undefined;
  if (t.role === 'candidate' || !['making', 'checking', 'pausing'].includes(t.phase)) return;
  return wishPhaseLabel[t.phase];
}

/** The short form of a wish node for its canvas card. */
export function wishCardOf(t: WishTreeNode, live: ReadonlySet<PlanNodeId>, id: PlanNodeId) {
  const faded = t.role !== 'wish' && !live.has(id) ? { faded: true } : {};
  if (t.role === 'wish') {
    const { planning } = t;
    const state =
      planning.status === 'running' ? '规划中' : planning.status === 'failed' ? '规划失败' : '已规划';
    return {
      role: t.role,
      state,
      line: planning.status === 'failed' ? planning.message : (t.changes ?? ''),
      ...(planning.status === 'failed' ? { needsUser: true } : {}),
    };
  }
  if (t.role === 'candidate')
    return {
      role: t.role,
      state: t.status === 'accepted' ? '已选定' : t.status === 'passed_over' ? '未选' : '等你选',
      line: t.summary,
      ...faded,
    };
  const last = t.messages.at(-1);
  const line =
    t.phase === 'draft'
      ? (t.card?.outcomes[0] ?? '')
      : t.decision
        ? t.decision.reason
        : last
          ? last.from + ' → ' + last.to + '：' + last.text
          : '';
  const budget = t.card?.budget;
  return {
    role: t.role,
    state: t.phase === 'draft' && t.card ? '待开工' : wishPhaseLabel[t.phase],
    line: line.slice(0, 120),
    ...(t.phase === 'choosing' || t.phase === 'deciding' || (t.phase === 'draft' && t.card)
      ? { needsUser: true }
      : {}),
    ...(budget && t.phase !== 'draft'
      ? {
          remaining: {
            ms: Math.max(0, budget.minutes * 60_000 - t.usedMs),
            totalMs: budget.minutes * 60_000,
            since: t.since,
            turns: Math.max(0, budget.turns - t.usedTurns),
            totalTurns: budget.turns,
          },
        }
      : {}),
    ...faded,
  };
}

/** Nodes on the branch the user is following, plus everything still open. */
export function liveWishNodes(
  nodes: readonly { readonly id: PlanNodeId; readonly wishTree?: WishTreeNode }[],
): ReadonlySet<PlanNodeId> {
  const byId = new Map(nodes.map((n) => [n.id, n.wishTree]));
  const live = new Set<PlanNodeId>();
  for (const { id, wishTree: t } of nodes) {
    if (t?.role === 'wish') {
      let at = t.current;
      while (at && !live.has(at)) {
        live.add(at);
        const c = byId.get(at);
        if (c?.role !== 'candidate') break;
        live.add(c.milestone);
        const m = byId.get(c.milestone);
        at = m?.role === 'milestone' ? m.base : undefined;
      }
    } else if (t?.role === 'milestone' && t.phase !== 'achieved' && t.phase !== 'stopped') live.add(id);
    else if (t?.role === 'candidate' && t.status === 'open') live.add(id);
  }
  return live;
}

export const WISH_LOW_BUDGET = 0.2;

export function wishRemaining(m: WishMilestoneNode, now: number) {
  const budget = m.card?.budget ?? { minutes: 0, turns: 0 };
  const total = budget.minutes * 60_000;
  const used = m.usedMs + (m.since === null ? 0 : Math.max(0, now - m.since));
  const ms = Math.max(0, total - used);
  const turns = Math.max(0, budget.turns - m.usedTurns);
  return {
    ms,
    turns,
    spent: ms === 0 || turns === 0,
    low: ms <= total * WISH_LOW_BUDGET || turns <= budget.turns * WISH_LOW_BUDGET,
  };
}

/** Items the user still has to settle, in the order the page lists them. */
export function wishMissing(m: WishMilestoneNode, lead: WishAgentChoice | undefined): readonly string[] {
  const card = m.card;
  if (!card) return ['负责人还没有规划这一步'];
  const open = card.questions.filter((q) => !q.answer?.trim()).length;
  const chosen = (c: WishAgentChoice | undefined) => !!c?.engine && !!c.model.trim();
  return [
    ...(card.outcomes.length ? [] : ['交付内容没填']),
    ...(open ? [open + ' 个问题没回答'] : []),
    ...(m.teamStale ? ['重新规划团队'] : []),
    ...(chosen(lead) ? [] : ['负责人没选模型']),
    ...card.team.flatMap((a) => [
      ...(chosen(a.choice) ? [] : [a.name + '没选模型']),
      ...(a.prompt.trim() ? [] : [a.name + '没有提示词']),
    ]),
    ...(card.budget.minutes > 0 && card.budget.turns > 0 ? [] : ['预算没填']),
  ];
}
