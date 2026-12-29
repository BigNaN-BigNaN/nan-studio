import type { CanvasWorkBoxOverride } from '@nan-studio/protocol';
import type { CanvasNode } from '../display/canvasDisplayTypes.js';

export function relayView(
  nodes: readonly CanvasNode[],
  display: Readonly<Record<string, CanvasWorkBoxOverride>>,
  manual: ReadonlySet<string> = new Set(),
) {
  const descendants = new Map<string, CanvasNode[]>();
  const hidden = new Set<string>();
  const totals = new Map<string, { total: number; done: number; blocked: number }>();
  const rounds = new Map<string, number>();
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const node of nodes) {
    if (!node.relay) continue;
    // Fixed chains point at the preceding planner. Derived chains point at a step in its group.
    const seen = new Set<string>([node.id]);
    let round = 1;
    let parent = byId.get(node.relay.source) ?? (node.relayOwner && byId.get(node.relayOwner));
    while (parent && !seen.has(parent.id)) {
      seen.add(parent.id);
      if (parent.relay) round++;
      const previous = parent.relay?.source ?? parent.relayOwner;
      parent = previous ? byId.get(previous) : undefined;
    }
    rounds.set(node.id, round);
  }
  // Execution ancestry remains immutable. A relay is always a peer on the canvas.
  const owners = new Map<string, string>();
  const ownerOf = (node: CanvasNode) => {
    if (node.relay || manual.has(node.id)) return undefined;
    const selected = display[node.id]?.groupOwner;
    if (selected !== undefined) {
      if (!selected || selected === node.id) return undefined;
      const group = byId.get(selected as CanvasNode['id']);
      if (group?.kind !== 'planner' || (!group.relay && group.relayOwner) || manual.has(selected))
        return undefined;
      return group.id;
    }
    let parent = node.relayOwner;
    const seen = new Set<string>([node.id]);
    while (parent) {
      if (seen.has(parent)) return undefined;
      seen.add(parent);
      const group = byId.get(parent);
      if (!group) return undefined;
      if (group.relay || !group.relayOwner) return manual.has(parent) ? undefined : parent;
      parent = group.relayOwner;
    }
    return undefined;
  };
  for (const node of nodes) {
    const parent = ownerOf(node);
    if (!parent) continue;
    owners.set(node.id, parent);
    const members = descendants.get(parent) ?? [];
    members.push(node);
    descendants.set(parent, members);
    const progress = totals.get(parent) ?? { total: 0, done: 0, blocked: 0 };
    progress.total++;
    if (node.status === 'completed') progress.done++;
    if (
      node.draft ||
      node.mergeStatus === 'conflict' ||
      ['failed', 'cancelled', 'awaiting_approval'].includes(node.status)
    )
      progress.blocked++;
    totals.set(parent, progress);
  }
  const collapsed = (id: string) => display[id]?.collapsed ?? !!byId.get(id as CanvasNode['id'])?.relay;
  for (const [id, parent] of owners) if (collapsed(parent)) hidden.add(id);
  const endpoint = (id: string) => (hidden.has(id) ? (owners.get(id) ?? id) : id);
  const presentation = (n: CanvasNode): CanvasNode => {
    const owner = owners.get(n.id);
    if (owner === n.relayOwner) return n;
    const { relayOwner: _, ...rest } = n;
    return owner ? { ...rest, relayOwner: owner as CanvasNode['id'] } : rest;
  };
  return { hidden, totals, descendants, rounds, owners, endpoint, collapsed, presentation };
}
