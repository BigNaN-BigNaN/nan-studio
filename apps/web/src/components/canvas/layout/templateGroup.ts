import {
  asCanvasGroupId,
  type CanvasNodeIndexEntry,
  type CanvasPoint,
  type CanvasStep,
  type PlanNodeId,
  type PlanWorkflowGraph,
  workflowNodeId,
} from '@nan-studio/protocol';
import type { CanvasNode } from '../display/canvasDisplayTypes.js';
import type { DisplaySidecar as PlanCanvasSidecarState } from '../display/canvasSidecarStore.js';
import { groupAt, memberPositions } from './canvasGroups.js';

export function expandWorkflows(rows: readonly CanvasNode[], index?: readonly CanvasNodeIndexEntry[]) {
  const owners = new Map(index?.filter((n) => n.templateGraph?.nodes.length).map((n) => [n.id, n]));
  const steps = new Map<string, CanvasStep>();
  const wires = new Map<string, PlanWorkflowGraph['edges'][number]['wire']>();
  const entry = new Map<string, PlanNodeId>(),
    exit = new Map<string, PlanNodeId>();
  const edges: PlanWorkflowGraph['edges'] = [];
  const nodes = owners.size
    ? rows.flatMap((row): CanvasNode[] => {
        const graph = owners.get(row.id)?.templateGraph;
        if (!graph) return [row];
        for (const n of graph.nodes) {
          steps.set(n.id, n.step);
          if (n.step.kind === 'start') entry.set(row.id, n.id);
          if (n.step.kind === 'end') exit.set(row.id, n.id);
        }
        for (const edge of graph.edges) {
          wires.set(edge.id, edge.wire);
          edges.push(edge);
        }
        return graph.nodes.map((n) => ({
          ...n,
          ...(row.status === 'archived' || row.status === 'superseded' ? { status: row.status } : {}),
          ...(row.relayOwner ? { relayOwner: row.relayOwner } : {}),
        }));
      })
    : rows;
  return { nodes, edges, owners, entry, exit, steps, wires };
}

type Positions = Readonly<Record<string, CanvasPoint>>;
export function instancePositions(state: PlanCanvasSidecarState) {
  const points: Record<string, CanvasPoint> = {};
  for (const [id, box] of Object.entries(state.workOverrides)) if (box.position) points[id] = box.position;
  for (const group of state.groups ?? []) Object.assign(points, memberPositions(group));
  return points;
}

// Seed an ordinary editable group once. Keep scheduler ownership independent
// of regrouping, dissolving, renaming or dragging individual cards.
export function placeWorkflow(
  state: PlanCanvasSidecarState,
  owner: PlanNodeId,
  title: string,
  ids: readonly string[],
  layout: Positions,
  source: Positions = {},
  edit = false,
): PlanCanvasSidecarState {
  const id = asCanvasGroupId('workflow-' + owner);
  const old = state.groups?.find((g) => g.id === id);
  const saved = state.workOverrides[owner];
  if (!edit && (saved?.workflowGrouped || old)) return state;
  const points = ids.map((key) => source[key]).filter((p): p is CanvasPoint => !!p);
  const origin = old?.anchor ??
    saved?.position ??
    layout[workflowNodeId(owner, ids[0] ?? '')] ?? { x: 70, y: 100 };
  const dx = origin.x - Math.min(...points.map((p) => p.x)),
    dy = origin.y - Math.min(...points.map((p) => p.y));
  const positions: Record<string, CanvasPoint> = {};
  const workOverrides = { ...state.workOverrides, [owner]: { ...saved, workflowGrouped: true as const } };
  const used = new Set(
    state.groups?.filter((g) => g.id !== id).flatMap((g) => g.members.map((m) => m.nodeId)),
  );
  for (const key of ids) {
    const nodeId = workflowNodeId(owner, key);
    if (used.has(nodeId)) continue;
    const p = source[key];
    const position = p ? { x: p.x + dx, y: p.y + dy } : layout[nodeId];
    if (!position) continue;
    positions[nodeId] = position;
    workOverrides[nodeId] = { ...workOverrides[nodeId], position };
  }
  const members = ids
    .map((key) => workflowNodeId(owner, key))
    .filter((k) => positions[k])
    .map((nodeId) => ({ nodeId, offset: { x: 0, y: 0 } }));
  if (members.length < 2 || (!old && saved?.workflowGrouped)) return { ...state, workOverrides };
  const group = groupAt({ id, name: old?.name ?? title, anchor: origin, members }, positions);
  const groups = old ? state.groups!.map((g) => (g.id === id ? group : g)) : [...(state.groups ?? []), group];
  return {
    ...state,
    groups,
    workOverrides,
    groupOverrides: {
      ...state.groupOverrides,
      [id]: state.groupOverrides?.[id] ?? { collapsed: saved?.collapsed ?? false },
    },
  };
}
