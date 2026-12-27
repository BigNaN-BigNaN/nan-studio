import type { CanvasWorkBoxOverride } from '@nan-studio/protocol';
import type { CanvasNode } from './canvasDisplayTypes.js';

export function relayView(
  nodes: readonly CanvasNode[],
  display: Readonly<Record<string, CanvasWorkBoxOverride>>,
) {
  const descendants = new Map<string, CanvasNode[]>();
  const hidden = new Set<string>();
  const totals = new Map<string, { total: number; done: number; blocked: number }>();
  const owners = new Map(nodes.map((n) => [String(n.id), n.relayOwner]));
  for (const node of nodes) {
    let parent = node.relayOwner;
    const seen = new Set<string>();
    while (parent && !seen.has(parent)) {
      seen.add(parent);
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
      if (display[parent]?.collapsed !== false) hidden.add(node.id);
      parent = owners.get(parent);
    }
  }
  return { hidden, totals, descendants };
}
