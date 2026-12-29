import type { CanvasRect } from '@nan-studio/protocol';
import type { Edge } from '@xyflow/react';
import type { PlanRenderEdge } from '../../../views/planning/planLayout.js';
import type { EdgeRoute } from './elkOrthogonalLayout.js';
export interface PlanRfEdgeData extends Record<string, unknown> {
  readonly route?: EdgeRoute | undefined;
  readonly renderEdge?: PlanRenderEdge;
  readonly flowEditor?: boolean;
  readonly isBack?: boolean;
  readonly laneY?: number;
  readonly chosen?: boolean;
  readonly label?: string;
  readonly obstacles?: readonly CanvasRect[];
  readonly isDimmed?: boolean;
  readonly isFlowing?: boolean;
  readonly count?: number;
  readonly lane?: number;
  readonly originals?: readonly string[];
}
export function projectEdges(edges: Edge<PlanRfEdgeData>[], mapping: ReadonlyMap<string, string>) {
  if (!mapping.size && !edges.some((e) => e.data?.count)) return edges;
  const buckets = new Map<string, Edge<PlanRfEdgeData>>();
  const rank = (edge: Edge<PlanRfEdgeData>) =>
    edge.data?.isFlowing ? 2 : edge.style?.strokeDasharray ? 1 : 0;
  for (const edge of edges) {
    const source = mapping.get(edge.source) ?? edge.source,
      target = mapping.get(edge.target) ?? edge.target;
    if (source === target) continue;
    if (source === edge.source && target === edge.target) {
      buckets.set(edge.id, edge);
      continue;
    }
    const reference = edge.data?.renderEdge?.kind === 'source_ref' || edge.id.startsWith('origin-');
    const id = `bundle:${JSON.stringify([source, target, reference])}`;
    const old = buckets.get(id);
    const winner = old && rank(old) >= rank(edge) ? old : edge;
    const originals = [...(old?.data?.originals ?? []), edge.id];
    const count = (old?.data?.count ?? 0) + (reference ? (edge.data?.renderEdge?.count ?? 1) : 1);
    buckets.set(id, {
      ...winner,
      id,
      source,
      target,
      ...(source !== edge.source ? { sourceHandle: reference ? 'ref-out' : 'out' } : {}),
      ...(target !== edge.target ? { targetHandle: reference ? 'ref-in' : 'in' } : {}),
      type: 'orthogonal',
      data: {
        ...winner.data,
        route: undefined,
        obstacles: [],
        originals,
        count,
        ...(count > 1 ? { label: `×${count}` } : {}),
      },
    });
  }
  const pairs = new Map<string, Edge<PlanRfEdgeData>[]>();
  for (const edge of buckets.values()) {
    if (!edge.data?.count) continue;
    const key = JSON.stringify([edge.source, edge.target].sort());
    const list = pairs.get(key) ?? [];
    list.push(edge);
    pairs.set(key, list);
  }
  for (const list of pairs.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.id.localeCompare(b.id));
    for (const [i, e] of list.entries())
      buckets.set(e.id, { ...e, data: { ...e.data, lane: 36 * (i - (list.length - 1) / 2) } });
  }
  return Array.from(buckets.values());
}

export function bundleCurve(x: number, y: number, tx: number, ty: number, lane: number) {
  const bend = Math.max(36, Math.abs(tx - x) * 0.35);
  const midX = (x + tx) / 2,
    midY = (y + ty) / 2 + lane;
  return [
    `M${x},${y} C${x + bend},${y} ${midX - bend / 2},${midY} ${midX},${midY} S${tx - bend},${ty} ${tx},${ty}`,
    midX,
    midY,
  ] as const;
}
