import type {
  AttemptRecord,
  BlackboardWrite,
  BlobRef,
  FlowNode,
  GateContext,
  NodeId,
  NodeState,
  RunId,
  WorkState,
} from '@nan-studio/protocol';

export interface GateQuickOption {
  readonly id: string;
  /** Short chip label shown in the decision bar */
  readonly label: string;
  /** Concrete instruction sent as gate comment when confirmed */
  readonly value: string;
  /** Whether this option is marked as recommended in the output */
  readonly recommended?: boolean;
}

export interface UpstreamDeliverable {
  readonly nodeId: NodeId;
  readonly nodeName: string;
  readonly status: NodeState['status'];
  readonly attempt: number;
  readonly summary?: string;
  readonly turnId?: string | null;
  readonly runId: RunId | null;
  readonly artifacts: readonly BlobRef[];
}

export interface GateReviewModel {
  readonly gateNode: FlowNode;
  readonly gateState: NodeState | undefined;
  readonly gateContext: GateContext | null;
  readonly primarySummary: string | null;
  readonly primarySourceNode: UpstreamDeliverable | null;
  readonly nextStepName: string | null;
  readonly quickOptions: readonly GateQuickOption[];
  readonly upstreamDeliverables: readonly UpstreamDeliverable[];
  readonly blackboardWrites: readonly BlackboardWrite[];
  readonly priorDecisions: readonly AttemptRecord[];
  readonly rejectTargets: readonly FlowNode[];
  readonly defaultRejectTargetId: string;
}

const CONFIRM_SECTION_RE =
  /^#{1,4}\s*.*(待确认|请确认|需要确认|确认事项|确认点|决策点|方案选择|可选方案|拍板|Open Questions?|Decisions?)/i;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const RECOMMEND_HINT_RE = /(推荐|建议选择|建议采用|首选|优先选择|recommended)/i;
const OPTION_LINE_RE =
  /^\s*(?:[-*+]\s+|\d+[.)、]\s+|#{2,5}\s+)?(?:\*\*)?\s*((?:方案|选项|策略|路径|路线|Option|Plan)\s*[A-Za-z0-9]+)\s*(?:\*\*)?\s*(?:[（(][^）)\n]{1,18}[）)])?\s*(?:\*\*)?\s*[:：\-—–]?\s*(.*)$/i;

function stripMdInline(raw: string): string {
  return raw
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1).trimEnd()}…`;
}

function extractPrioritySection(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const collected: string[] = [];
  let activeLevel = 0;

  for (const line of lines) {
    const hm = line.match(HEADING_RE);
    if (hm?.[1]) {
      const level = hm[1].length;
      if (CONFIRM_SECTION_RE.test(line)) {
        activeLevel = level;
        collected.push(line);
        continue;
      }
      if (activeLevel > 0 && level <= activeLevel) {
        activeLevel = 0;
      }
    }
    if (activeLevel > 0) {
      collected.push(line);
    }
  }
  return collected.join('\n').trim();
}

function scanOptionsFromText(text: string): GateQuickOption[] {
  const results: GateQuickOption[] = [];
  const seenKeys = new Set<string>();
  const lines = text.split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('```')) continue;
    const match = rawLine.match(OPTION_LINE_RE);
    if (!match?.[1]) continue;

    const code = match[1].replace(/\s+/g, ' ').trim();
    const key = code.toLowerCase().replace(/\s+/g, '');
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const restClean = stripMdInline(match[2] || '');
    const isRecommended = RECOMMEND_HINT_RE.test(rawLine);
    const detailClean = restClean
      .replace(/^[\s*`]*[（(]\s*(?:推荐|首选|建议|recommended)\s*[）)]\s*[\s*`]*[:：\-—–]?\s*/i, '')
      .replace(/[（(]\s*(?:推荐|首选|建议|recommended)\s*[）)]/gi, '')
      .replace(/^[\s*`]*[:：\-—–]+\s*/, '')
      .replace(/^\*+\s*/, '')
      .trim();

    const firstClause = detailClean.split(/[。；;！!]/)[0]?.trim() ?? '';
    const shortDetail = firstClause ? truncateText(firstClause, 22) : '';
    const baseLabel = shortDetail ? `${code} · ${shortDetail}` : code;
    const label = isRecommended ? `${baseLabel}（推荐）` : baseLabel;
    const value = shortDetail ? `按${code}执行：${shortDetail}` : `按${code}执行`;

    results.push({
      id: `opt-${key}`,
      label,
      value,
      ...(isRecommended ? { recommended: true } : {}),
    });
    if (results.length >= 5) break;
  }

  return results;
}

/**
 * Extract actionable quick-decision chips from a step's Markdown output.
 * Mirrors nan-dsh-plugin's gate-options extraction behavior.
 */
export function extractGateQuickOptions(markdown: string | null | undefined): readonly GateQuickOption[] {
  const text = (markdown ?? '').trim();
  if (!text) return [];

  const prioritySection = extractPrioritySection(text);
  let options = prioritySection ? scanOptionsFromText(prioritySection) : [];
  if (options.length === 0) {
    options = scanOptionsFromText(text);
  }

  const hasExplicitRecommend = options.some((o) => o.recommended);
  const mentionsRecommend = RECOMMEND_HINT_RE.test(prioritySection || text);

  options.sort((a, b) => Number(Boolean(b.recommended)) - Number(Boolean(a.recommended)));

  if (!hasExplicitRecommend && mentionsRecommend) {
    options.unshift({
      id: 'opt-recommended',
      label: '按推荐继续',
      value: '按推荐方案继续',
      recommended: true,
    });
  }

  return options.slice(0, 6);
}

export function extractNodeRunId(nodeState: NodeState | undefined): RunId | null {
  if (!nodeState) return null;
  if (nodeState.status === 'running' || nodeState.status === 'failed') {
    if (nodeState.runId) return nodeState.runId;
  }
  for (let i = nodeState.history.length - 1; i >= 0; i--) {
    const rid = nodeState.history[i]?.runId;
    if (rid) return rid;
  }
  return null;
}

function extractNodeSummary(nodeState: NodeState | undefined): string | undefined {
  if (!nodeState) return undefined;
  if (nodeState.status === 'completed' && nodeState.output?.summary?.trim()) {
    return nodeState.output.summary;
  }
  for (let i = nodeState.history.length - 1; i >= 0; i--) {
    const summary = nodeState.history[i]?.output?.summary;
    if (summary?.trim()) return summary;
  }
  return undefined;
}

export function extractNodeArtifacts(nodeState: NodeState | undefined): readonly BlobRef[] {
  if (!nodeState) return [];
  if (nodeState.status === 'completed' && nodeState.output?.artifacts?.length) {
    return nodeState.output.artifacts;
  }
  for (let i = nodeState.history.length - 1; i >= 0; i--) {
    const artifacts = nodeState.history[i]?.output?.artifacts;
    if (artifacts?.length) return artifacts;
  }
  return [];
}

/**
 * Find the next downstream task step name after a gate node, if any.
 */
export function findNextStepName(work: WorkState, gateNodeId: NodeId): string | null {
  const outgoingIds = work.plan.edges.filter((e) => e.from === gateNodeId && !e.back).map((e) => e.to);
  for (const tid of outgoingIds) {
    const target = work.plan.nodes.find((n) => n.id === tid);
    if (target?.kind === 'task') return target.name;
  }
  const gateIdx = work.plan.nodes.findIndex((n) => n.id === gateNodeId);
  if (gateIdx >= 0) {
    for (let i = gateIdx + 1; i < work.plan.nodes.length; i++) {
      const candidate = work.plan.nodes[i];
      if (candidate?.kind === 'task') return candidate.name;
    }
  }
  return null;
}

/**
 * Resolve all reviewable content for a gate node:
 * - gateContext.summary (when awaiting)
 * - upstream task nodes' outputs, artifacts, and runIds (for full transcript inspection)
 * - extracted quick-decision option chips from Markdown
 * - next downstream step name
 * - non-voided blackboard writes
 * - prior approval/rejection attempts
 * - reject targets and default target
 */
export function buildGateReviewModel(work: WorkState, gateNode: FlowNode): GateReviewModel {
  const gateState = work.nodes[gateNode.id];
  const gateContext = gateState?.status === 'awaiting' ? gateState.context : null;

  // 1. Find upstream task nodes via incoming forward edges
  const incomingNodeIds = work.plan.edges.filter((e) => e.to === gateNode.id && !e.back).map((e) => e.from);

  const upstreamTaskNodes: FlowNode[] = [];
  const seenIds = new Set<string>();
  for (const id of incomingNodeIds) {
    const n = work.plan.nodes.find((candidate) => candidate.id === id);
    if (n?.kind === 'task' && !seenIds.has(n.id)) {
      seenIds.add(n.id);
      upstreamTaskNodes.push(n);
    }
  }

  // Fallback: nearest preceding task node in plan order if no direct task edges
  if (upstreamTaskNodes.length === 0) {
    const gateIdx = work.plan.nodes.findIndex((n) => n.id === gateNode.id);
    const limit = gateIdx >= 0 ? gateIdx : work.plan.nodes.length;
    for (let i = limit - 1; i >= 0; i--) {
      const candidate = work.plan.nodes[i];
      if (candidate?.kind === 'task') {
        upstreamTaskNodes.push(candidate);
        break;
      }
    }
  }

  const upstreamDeliverables: UpstreamDeliverable[] = upstreamTaskNodes.map((n) => {
    const ns = work.nodes[n.id];
    const summary = extractNodeSummary(ns);
    return {
      nodeId: n.id,
      nodeName: n.name,
      status: ns?.status ?? 'pending',
      attempt: ns?.attempt ?? 0,
      ...(summary !== undefined ? { summary } : {}),
      turnId:
        ns?.history
          .slice()
          .reverse()
          .find((h) => h.output?.summary === summary)?.turnId ?? null,
      runId: extractNodeRunId(ns),
      artifacts: extractNodeArtifacts(ns),
    };
  });

  const contextSummary = gateContext?.summary?.trim() ? gateContext.summary : null;
  const primarySourceNode =
    upstreamDeliverables.find((d) => d.summary === contextSummary) ??
    upstreamDeliverables.find((d) => Boolean(d.summary)) ??
    upstreamDeliverables.find((d) => Boolean(d.runId)) ??
    upstreamDeliverables[0] ??
    null;

  const primarySummary = contextSummary ?? primarySourceNode?.summary ?? null;
  const quickOptions = extractGateQuickOptions(primarySummary);
  const nextStepName = findNextStepName(work, gateNode.id);

  // 2. Non-voided blackboard writes
  const blackboardWrites = work.blackboard.writes.filter((w) => !w.voided);

  // 3. Prior decisions on this gate
  const priorDecisions = gateState?.history ?? [];

  // 4. Reject targets (prefer explicit gateContext.rejectTargets, fallback to reject edges)
  const rejectTargetIds =
    gateContext && gateContext.rejectTargets.length > 0
      ? gateContext.rejectTargets
      : work.plan.edges.filter((e) => e.from === gateNode.id && e.back?.kind === 'reject').map((e) => e.to);

  const rejectTargets = rejectTargetIds
    .map((tid) => work.plan.nodes.find((n) => n.id === tid))
    .filter((n): n is FlowNode => Boolean(n));

  const defaultRejectTargetId =
    (gateContext?.defaultRejectTarget && rejectTargets.some((t) => t.id === gateContext.defaultRejectTarget)
      ? gateContext.defaultRejectTarget
      : rejectTargets[0]?.id) ?? '';

  return {
    gateNode,
    gateState,
    gateContext,
    primarySummary,
    primarySourceNode,
    nextStepName,
    quickOptions,
    upstreamDeliverables,
    blackboardWrites,
    priorDecisions,
    rejectTargets,
    defaultRejectTargetId,
  };
}
