import type { CanvasRect, CanvasWorkBoxOverride } from '@nan-studio/protocol';
import type { CanvasNode } from './canvasDisplayTypes.js';

type Link = { readonly from: string; readonly to: string; readonly kind: string };
export function relayLayout(
  nodes: readonly CanvasNode[],
  edges: readonly Link[],
  rects: ReadonlyMap<string, CanvasRect>,
  display: Readonly<Record<string, CanvasWorkBoxOverride>> = {},
) {
  const members = new Map<string, string[]>();
  const owners = new Map<string, string>();
  for (const node of nodes) {
    if (!node.relayOwner || !rects.has(node.relayOwner)) continue;
    const list = members.get(node.relayOwner) ?? [];
    list.push(node.id);
    members.set(node.relayOwner, list);
    owners.set(node.id, node.relayOwner);
  }
  const positions = new Map<string, CanvasRect>();
  const frames = new Set<string>();
  const depth = new Map<string, number>();
  if (!members.size) return { positions, frames, depth, owners };
  const links = edges.filter((e) => e.kind !== 'source_ref');
  // Pack each level separately. Only visible children participate in the layout.
  const children = new Map<string, Map<string, CanvasRect>>();
  const sizes = new Map(rects);
  const byId = new Map<string, CanvasNode>(nodes.map((n) => [n.id, n]));
  const pack = (id: string) => {
    const ids = members.get(id);
    if (!ids || frames.has(id)) return;
    frames.add(id);
    for (const child of ids) pack(child);
    const node = byId.get(id);
    const headerHeight =
      node?.artifactRefs?.length || node?.previousDeliveries?.length || node?.initialImages?.length
        ? 186
        : 142;
    const remaining = new Set(ids);
    const local = new Map<string, CanvasRect>();
    let x = 22,
      height = 0;
    while (remaining.size) {
      const column = ids.filter(
        (child) => remaining.has(child) && !links.some((e) => e.to === child && remaining.has(e.from)),
      );
      if (!column.length) column.push(...remaining);
      let y = headerHeight,
        width = 0;
      for (const child of column) {
        const size = sizes.get(child)!;
        local.set(child, { ...size, x, y });
        y += size.height + 22;
        width = Math.max(width, size.width);
        remaining.delete(child);
      }
      x += width + 66;
      height = Math.max(height, y);
    }
    children.set(id, local);
    const manual = display[id]?.expandedSize;
    sizes.set(id, {
      ...rects.get(id)!,
      width: Math.max(308, x - 44, manual?.width ?? 0),
      height: Math.max(height, manual?.height ?? 0),
    });
  };
  for (const id of members.keys()) pack(id);
  const place = (id: string, rect: CanvasRect, level: number) => {
    if (positions.has(id)) return;
    positions.set(id, rect);
    depth.set(id, level);
    for (const [child, r] of children.get(id) ?? [])
      place(child, { ...r, x: rect.x + r.x, y: rect.y + r.y }, level + 1);
  };
  // Make temporary space for expanded frames without persisting moves of surrounding cards.
  const placed: CanvasRect[] = [];
  for (const n of nodes
    .filter((n) => !owners.has(n.id))
    .sort((a, b) => rects.get(a.id)!.x - rects.get(b.id)!.x)) {
    const rect = { ...sizes.get(n.id)! };
    for (const obstacle of placed.slice().sort((a, b) => a.x - b.x)) {
      if (
        rect.x < obstacle.x + obstacle.width + 52 &&
        rect.x + rect.width > obstacle.x &&
        rect.y < obstacle.y + obstacle.height + 16 &&
        rect.y + rect.height > obstacle.y - 16
      )
        rect.x = obstacle.x + obstacle.width + 52;
    }
    placed.push(rect);
    place(n.id, rect, 0);
  }
  return { positions, frames, depth, owners };
}
