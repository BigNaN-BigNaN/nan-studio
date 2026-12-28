import {
  currentNodeTurn,
  type NodeId,
  type NodeState,
  type WorkConversation,
  type WorkState,
} from '@nan-studio/protocol';

export function gateSourceIds(state: WorkState, gateId: NodeId) {
  const tasks = new Set(state.plan.nodes.filter((n) => n.kind === 'task').map((n) => n.id));
  // Walk through joins and branches, stopping at the nearest task on each forward path.
  const incoming = new Map<NodeId, NodeId[]>();
  for (const edge of state.plan.edges) {
    if (edge.back) continue;
    const list = incoming.get(edge.to) ?? [];
    list.push(edge.from);
    incoming.set(edge.to, list);
  }
  const sources = new Set<NodeId>();
  const visited = new Set<NodeId>();
  const queue = [gateId];
  for (const id of queue) {
    if (visited.has(id)) continue;
    visited.add(id);
    if (tasks.has(id)) sources.add(id);
    else queue.push(...(incoming.get(id) ?? []));
  }
  return state.plan.nodes.filter((n) => sources.has(n.id)).map((n) => n.id);
}

function priority(node: NodeState | undefined) {
  if (node?.status === 'awaiting' || (node?.status === 'running' && node.awaitingPermission)) return 0;
  if (node?.status === 'failed') return 1;
  if (node?.status === 'coworking' || node?.status === 'stopped') return 2;
  if (node?.status === 'running') return 3;
  if (node?.status === 'completed' || node?.status === 'cancelled') return 4;
  return 5;
}

function activity(node: NodeState | undefined) {
  if (!node) return;
  if ('startedAtMs' in node) return node.startedAtMs;
  if (node.status === 'queued') return node.since;
  const last = node.history.at(-1);
  return last?.attempt === node.attempt ? last.endedAtMs : undefined;
}

export function workConversation(
  work: WorkState,
  turnTimes: ReadonlyMap<NodeId, number> = new Map(),
): WorkConversation {
  const steps = work.plan.nodes.filter((n) => n.kind === 'task' || n.kind === 'gate');
  const retry: NodeId[] = [];
  const cascade: NodeId[] = [];
  const gateSources: Record<string, readonly NodeId[]> = {};
  const idle = !Object.values(work.nodes).some((n) => n.status === 'running');
  let preferredStep: NodeId | null = null;
  let lastOutputStep: NodeId | null = null;
  const time = (id: NodeId) => turnTimes.get(id) ?? activity(work.nodes[id]);
  function newer(id: NodeId, prev: NodeId) {
    const left = time(id),
      right = time(prev);
    return left !== undefined && right !== undefined && left > right;
  }
  for (const { id, kind } of steps) {
    const node = work.nodes[id];
    const rank = priority(node);
    if (
      preferredStep === null ||
      rank < priority(work.nodes[preferredStep]) ||
      (rank === priority(work.nodes[preferredStep]) && newer(id, preferredStep))
    )
      preferredStep = id;
    if (!node) continue;
    if (node.status === 'failed' || node.status === 'stopped') retry.push(id);
    if (kind === 'gate') {
      if (node.status !== 'pending' && !(node.status === 'awaiting' && node.context.sourceNodeIds))
        gateSources[id] = gateSourceIds(work, id);
      continue;
    }
    if (idle && (node.status === 'completed' || node.status === 'failed') && work.status !== 'cancelled')
      cascade.push(id);
    if (node.status !== 'completed' || node.stale) continue;
    const turn = currentNodeTurn(node);
    const output = node.output ?? (turn && 'output' in turn ? turn.output : undefined);
    if (
      (output?.summary?.trim() || output?.artifacts?.length) &&
      (lastOutputStep === null || newer(id, lastOutputStep))
    )
      lastOutputStep = id;
  }
  return {
    gateSources,
    preferredStep: work.status === 'completed' && lastOutputStep ? lastOutputStep : preferredStep,
    lastOutputStep,
    retry,
    cascade,
    cancel: work.status === 'running' || work.status === 'awaiting_approval',
  };
}
