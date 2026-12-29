import type { PlanEdge, PlanNode, PlanNodeId } from '@nan-studio/protocol';

export interface PlanLayoutNodeCoord {
  readonly id: string;
  readonly layer: number;
  readonly row: number;
  readonly x: number;
  readonly y: number;
}

export interface PlanRenderEdge {
  readonly count?: number;
  readonly id: string;
  readonly from: string;
  readonly to: PlanNodeId;
  readonly kind:
    | 'branch'
    | 'wait'
    | 'join'
    | 'wait_blocks'
    | 'land'
    | 'input'
    | 'sys'
    | 'source_ref'
    | 'repair';
  readonly dashed: boolean;
  readonly sourceIsMaterial?: boolean;
  readonly targetIsMaterial?: boolean;
}

export interface PlanGraphLayout {
  readonly coords: ReadonlyMap<string, PlanLayoutNodeCoord>;
  readonly renderEdges: readonly PlanRenderEdge[];
  readonly width: number;
  readonly height: number;
}

export function buildPlanRenderEdges(
  nodes: readonly PlanNode[],
  edges: readonly PlanEdge[],
  opts?: {
    readonly selectedNodeId?: string | null;
    readonly materialIds?: ReadonlySet<string>;
  },
): readonly PlanRenderEdge[] {
  const result: PlanRenderEdge[] = [];
  const seen = new Set<string>();
  const nodeIdSet = new Set<string>(nodes.map((n) => n.id));

  for (const e of edges) {
    const key = `${e.from}->${e.to}:${e.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({
      id: e.id,
      from: e.from,
      to: e.to,
      kind: e.kind,
      dashed: e.draft || e.kind === 'wait',
    });
  }

  for (const n of nodes) {
    if (n.kind === 'join') {
      for (const dep of n.dependsOn) {
        const key = `${dep}->${n.id}:join`;
        if (seen.has(key)) continue;
        seen.add(key);
        result.push({
          id: `join-${dep}-${n.id}`,
          from: dep,
          to: n.id,
          kind: 'join',
          dashed: n.draft,
        });
      }
    } else if (n.kind === 'wait') {
      for (const blocked of n.blocks) {
        const key = `${n.id}->${blocked}:wait_blocks`;
        if (seen.has(key)) continue;
        seen.add(key);
        result.push({
          id: `wait-block-${n.id}-${blocked}`,
          from: n.id,
          to: blocked,
          kind: 'wait_blocks',
          dashed: true,
        });
      }
    }
  }

  // Collect all references for focus and counts. They never participate in layout.
  for (const selected of nodes) {
    if (selected?.sourceRefs) {
      for (const srcNodeId of selected.sourceRefs.nodeIds) {
        if (!nodeIdSet.has(srcNodeId) || srcNodeId === selected.id) continue;
        const key = `${srcNodeId}->${selected.id}:source_ref`;
        if (seen.has(key)) continue;
        seen.add(key);
        result.push({
          id: `sref-n-${srcNodeId}-${selected.id}`,
          from: srcNodeId,
          to: selected.id,
          kind: 'source_ref',
          dashed: true,
          sourceIsMaterial: false,
          ...(selected.sourceRefs.slots?.[srcNodeId]?.length
            ? { count: new Set(selected.sourceRefs.slots[srcNodeId]).size }
            : {}),
        });
      }
      // v1.2.0 stored stickyIds instead. Legacy stickies are not pinned materials.
      for (const srcMaterialId of selected.sourceRefs.materialIds ?? []) {
        if (opts?.materialIds && !opts.materialIds.has(srcMaterialId)) continue;
        const key = `${srcMaterialId}->${selected.id}:source_ref`;
        if (seen.has(key)) continue;
        seen.add(key);
        result.push({
          id: `sref-m-${srcMaterialId}-${selected.id}`,
          from: srcMaterialId,
          to: selected.id,
          kind: 'source_ref',
          dashed: true,
          sourceIsMaterial: true,
        });
      }
    }
  }

  return result;
}

export interface PlanLayoutOptions {
  readonly showArchived?: boolean;
  readonly manualPositions?: Readonly<Record<string, { readonly x: number; readonly y: number }>>;
}

export function layoutPlanGraph(
  nodes: readonly PlanNode[],
  edges: readonly PlanEdge[],
  opts?: PlanLayoutOptions,
): PlanGraphLayout {
  const showArchived = opts?.showArchived ?? false;
  const visibleNodes = showArchived ? nodes : nodes.filter((n) => n.status !== 'archived');
  const visibleIds = new Set<string>(visibleNodes.map((n) => n.id));
  const visibleEdges = edges.filter((e) => visibleIds.has(e.from) && visibleIds.has(e.to));

  const renderEdges = buildPlanRenderEdges(visibleNodes, visibleEdges).filter(
    (e) => e.kind !== 'source_ref' && visibleIds.has(e.from) && visibleIds.has(e.to),
  );
  const nodeIds = new Set<string>(visibleNodes.map((n) => n.id));
  const incoming = new Map<string, Set<string>>();
  const outgoing = new Map<string, Set<string>>();

  for (const n of visibleNodes) {
    incoming.set(n.id, new Set());
    outgoing.set(n.id, new Set());
  }

  for (const e of renderEdges) {
    if (!nodeIds.has(e.from) || !nodeIds.has(e.to) || e.from === e.to) continue;
    outgoing.get(e.from)!.add(e.to);
    incoming.get(e.to)!.add(e.from);
  }

  const inDegree = new Map<string, number>();
  const layer = new Map<string, number>();
  const queue: string[] = [];

  for (const n of visibleNodes) {
    const deg = incoming.get(n.id)!.size;
    inDegree.set(n.id, deg);
    layer.set(n.id, n.kind === 'root' ? 0 : 1);
    if (deg === 0) {
      if (n.kind === 'root') layer.set(n.id, 0);
      queue.push(n.id);
    }
  }

  // Kahn topological longest-path layering
  const visited = new Set<string>();
  while (queue.length > 0) {
    const cur = queue.shift()!;
    visited.add(cur);
    const curLayer = layer.get(cur) ?? 0;
    for (const nxt of outgoing.get(cur) ?? []) {
      const prevLayer = layer.get(nxt) ?? 0;
      if (curLayer + 1 > prevLayer) {
        layer.set(nxt, curLayer + 1);
      }
      const nextDeg = (inDegree.get(nxt) ?? 1) - 1;
      inDegree.set(nxt, nextDeg);
      if (nextDeg === 0) {
        queue.push(nxt);
      }
    }
  }

  // Cycle / disconnected fallback: preserve kind hierarchy
  for (const n of visibleNodes) {
    if (!visited.has(n.id)) {
      layer.set(n.id, n.kind === 'root' ? 0 : n.kind === 'join' ? 2 : n.kind === 'land' ? 3 : 1);
    }
  }

  // Group nodes per layer in stable order
  const byLayer = new Map<number, PlanNode[]>();
  for (const n of visibleNodes) {
    const l = layer.get(n.id) ?? 0;
    let list = byLayer.get(l);
    if (!list) {
      list = [];
      byLayer.set(l, list);
    }
    list.push(n);
  }

  const colWidth = 260;
  const rowHeight = 160;
  const padX = 24;
  const padY = 24;

  const coords = new Map<string, PlanLayoutNodeCoord>();
  let maxLayer = 0;
  let maxRows = 1;
  let maxX = 0;
  let maxY = 0;

  for (const [l, list] of byLayer) {
    if (l > maxLayer) maxLayer = l;
    if (list.length > maxRows) maxRows = list.length;
    list.forEach((n, row) => {
      const manual = opts?.manualPositions?.[n.id];
      const x = manual ? manual.x : padX + l * colWidth;
      const y = manual ? manual.y : padY + row * rowHeight;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      coords.set(n.id, {
        id: n.id,
        layer: l,
        row,
        x,
        y,
      });
    });
  }

  return {
    coords,
    renderEdges,
    width: Math.max(640, padX * 2 + (maxLayer + 1) * colWidth, maxX + 280),
    height: Math.max(460, padY * 2 + maxRows * rowHeight, maxY + 200),
  };
}
