import type { CanvasRect, CanvasWorkBoxOverride } from '@nan-studio/protocol';
import type { CanvasNode } from '../display/canvasDisplayTypes.js';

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
    if (node.relay || !node.relayOwner || !rects.has(node.relayOwner)) continue;
    const list = members.get(node.relayOwner) ?? [];
    list.push(node.id);
    members.set(node.relayOwner, list);
    owners.set(node.id, node.relayOwner);
  }
  const positions = new Map<string, CanvasRect>();
  const frames = new Set<string>();
  const depth = new Map<string, number>();
  if (!members.size && !nodes.some((n) => n.relay)) return { positions, frames, depth, owners };
  const links = edges.filter((e) => e.kind !== 'source_ref');
  // Pack each level separately. Only visible children participate in the layout.
  const children = new Map<string, Map<string, CanvasRect>>();
  const sizes = new Map(rects);

  const pack = (id: string) => {
    const ids = members.get(id);
    if (!ids || frames.has(id)) return;
    frames.add(id);
    for (const child of ids) pack(child);
    const headerHeight = 124;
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
  // Arrange roots in dependency order, even when stored coordinates came from nested frames.
  const roots = nodes.filter((n) => !owners.has(n.id));
  const root = (id: string) => owners.get(id) ?? id;
  const before = new Map<string, Set<string>>();
  for (const edge of links) {
    const from = root(edge.from),
      to = root(edge.to);
    if (from === to) continue;
    const prev = before.get(to) ?? new Set<string>();
    prev.add(from);
    before.set(to, prev);
  }
  const remaining = new Set(roots.map((n) => String(n.id)));
  const ordered: CanvasNode[] = [];
  while (remaining.size) {
    const ready = roots.filter(
      (n) => remaining.has(n.id) && ![...(before.get(n.id) ?? [])].some((id) => remaining.has(id)),
    );
    if (!ready.length) {
      ordered.push(...roots.filter((n) => remaining.has(n.id)));
      break;
    }
    ready.sort((a, b) => rects.get(a.id)!.x - rects.get(b.id)!.x);
    for (const n of ready) {
      remaining.delete(n.id);
      ordered.push(n);
    }
  }
  for (const n of ordered) {
    const rect = { ...sizes.get(n.id)! };
    if (n.relay) {
      const prior = [...(before.get(n.id) ?? [])]
        .map((i) => positions.get(i))
        .filter((r): r is CanvasRect => !!r);
      if (prior.length) {
        const prev = prior.reduce((a, b) => (a.x + a.width > b.x + b.width ? a : b));
        if (!display[n.id]?.flatPosition || display[n.id]?.position?.automatic) {
          rect.x = prev.x + prev.width + 62;
          rect.y = prev.y;
        }
        while (
          placed.some(
            (p) =>
              p.x + p.width + 50 > rect.x &&
              p.x < rect.x + rect.width + 50 &&
              p.y < rect.y + rect.height + 16 &&
              p.y + p.height + 16 > rect.y,
          )
        ) {
          rect.y = Math.max(
            ...placed
              .filter(
                (p) =>
                  p.x + p.width + 50 > rect.x &&
                  p.x < rect.x + rect.width + 50 &&
                  p.y < rect.y + rect.height + 16,
              )
              .map((p) => p.y + p.height + 28),
          );
        }
      }
    }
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
