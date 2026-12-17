import type { FlowEdge, FlowNode, NodeId } from '@nan-studio/protocol';

export function computeForwardAdjacency(
  nodes: readonly FlowNode[],
  edges: readonly FlowEdge[],
): {
  readonly forwardOut: ReadonlyMap<NodeId, readonly FlowEdge[]>;
  readonly forwardIn: ReadonlyMap<NodeId, readonly FlowEdge[]>;
} {
  const forwardOut = new Map<NodeId, FlowEdge[]>();
  const forwardIn = new Map<NodeId, FlowEdge[]>();
  for (const n of nodes) {
    forwardOut.set(n.id, []);
    forwardIn.set(n.id, []);
  }
  for (const e of edges) {
    if (e.back) continue;
    forwardOut.get(e.from)?.push(e);
    forwardIn.get(e.to)?.push(e);
  }
  return { forwardOut, forwardIn };
}

export function computeReachable(
  startId: NodeId,
  forwardOut: ReadonlyMap<NodeId, readonly FlowEdge[]>,
): ReadonlySet<NodeId> {
  const visited = new Set<NodeId>();
  const queue: NodeId[] = [startId];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (visited.has(cur)) continue;
    visited.add(cur);
    for (const e of forwardOut.get(cur) ?? []) {
      if (!visited.has(e.to)) queue.push(e.to);
    }
  }
  return visited;
}

/** Iterative dominator map over forward edges from `startId`. */
export function computeDominators(
  startId: NodeId,
  nodes: readonly FlowNode[],
  edges: readonly FlowEdge[],
): ReadonlyMap<NodeId, ReadonlySet<NodeId>> {
  const { forwardOut, forwardIn } = computeForwardAdjacency(nodes, edges);
  const reachable = computeReachable(startId, forwardOut);
  const dom = new Map<NodeId, Set<NodeId>>();

  for (const id of reachable) {
    if (id === startId) {
      dom.set(id, new Set([startId]));
    } else {
      dom.set(id, new Set(reachable));
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const id of reachable) {
      if (id === startId) continue;
      const preds = (forwardIn.get(id) ?? []).map((e) => e.from).filter((p) => reachable.has(p));
      if (preds.length === 0) continue;
      const next = new Set<NodeId>(dom.get(preds[0]!) ?? []);
      for (let i = 1; i < preds.length; i++) {
        const pDom = dom.get(preds[i]!);
        if (!pDom) continue;
        for (const x of [...next]) {
          if (!pDom.has(x)) next.delete(x);
        }
      }
      next.add(id);
      const prev = dom.get(id)!;
      if (next.size !== prev.size || [...next].some((x) => !prev.has(x))) {
        dom.set(id, next);
        changed = true;
      }
    }
  }

  return dom;
}

/**
 * Scope path = stack of `<forkId>:<branchEdgeId>` representing nested fork branches.
 * Nodes with the exact same scope key share the same scope (Doc 05).
 */
export function computeForkScopes(
  startId: NodeId,
  nodes: readonly FlowNode[],
  edges: readonly FlowEdge[],
): {
  readonly scopeKey: ReadonlyMap<NodeId, string>;
  readonly forkPairs: ReadonlyMap<NodeId, NodeId>;
} {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const { forwardOut, forwardIn } = computeForwardAdjacency(nodes, edges);
  const scopeKey = new Map<NodeId, string>();
  const forkPairs = new Map<NodeId, NodeId>();
  const queue: { id: NodeId; stack: readonly string[] }[] = [{ id: startId, stack: [] }];
  const visited = new Set<NodeId>();

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (visited.has(cur.id)) continue;
    visited.add(cur.id);
    const node = nodeMap.get(cur.id);
    if (!node) continue;

    let effectiveStack = cur.stack;
    if (node.kind === 'join' && effectiveStack.length > 0) {
      const top = effectiveStack[effectiveStack.length - 1]!;
      const forkId = top.split(':')[0] as NodeId;
      forkPairs.set(forkId, node.id);
      effectiveStack = effectiveStack.slice(0, -1);
    }

    scopeKey.set(cur.id, effectiveStack.join('/'));

    const outs = forwardOut.get(cur.id) ?? [];
    for (const e of outs) {
      const nextStack = node.kind === 'fork' ? [...effectiveStack, `${node.id}:${e.id}`] : effectiveStack;
      if (!visited.has(e.to)) {
        const target = nodeMap.get(e.to);
        if (target?.kind === 'join') {
          const preds = forwardIn.get(e.to) ?? [];
          if (preds.every((p) => visited.has(p.from))) {
            queue.push({ id: e.to, stack: nextStack });
          } else {
            // Delay join until all branches visited; push anyway if stack can close
            queue.push({ id: e.to, stack: nextStack });
          }
        } else {
          queue.push({ id: e.to, stack: nextStack });
        }
      }
    }
  }

  return { scopeKey, forkPairs };
}

/**
 * Reset candidates for a back-edge S -> T:
 * All nodes reachable from T via forward edges within the same scope (excluding T; bounded at paired join/end).
 */
export function computeResetCandidates(
  targetId: NodeId,
  sourceId: NodeId,
  nodes: readonly FlowNode[],
  edges: readonly FlowEdge[],
  scopeKey: ReadonlyMap<NodeId, string>,
): readonly NodeId[] {
  const { forwardOut } = computeForwardAdjacency(nodes, edges);
  const targetScope = scopeKey.get(targetId) ?? '';
  const result: NodeId[] = [];
  const visited = new Set<NodeId>([targetId]);
  const queue: NodeId[] = [];

  for (const e of forwardOut.get(targetId) ?? []) {
    queue.push(e.to);
  }

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (visited.has(cur)) continue;
    visited.add(cur);
    const curScope = scopeKey.get(cur) ?? '';
    // Stop if exiting target's scope (e.g. entering outer join)
    if (curScope.length < targetScope.length) continue;
    if (curScope === targetScope) {
      result.push(cur);
    }
    if (cur === sourceId) {
      // S itself is included in reset candidates, do not reset beyond S? Wait: Doc 05 says
      // all nodes reachable from T within scope (excluding T, bounded by paired join or end).
      // Continue forward so all reachable within scope up to join/end are included.
    }
    for (const e of forwardOut.get(cur) ?? []) {
      if (!visited.has(e.to)) queue.push(e.to);
    }
  }

  return result;
}
