import type { CanvasNodeIndexEntry, CanvasWorkBoxOverride } from '@nan-studio/protocol';
import { type FlowPoint, layoutFlowGraph } from '../../flows/flowGraphLayout.js';

type Topology = NonNullable<CanvasNodeIndexEntry['templateGraph']>;
export type TemplateStep = Topology['steps'][number];
export const stepKey = (owner: string, step: string) => owner + '::sub::' + step;

// Editor coordinates can be negative. Store coordinates relative to the template
// frame so moving a group never rewrites its members or the source asset.
export function placeTemplateSteps(
  owner: string,
  steps: readonly { id: string; kind: string }[],
  positions: Readonly<Record<string, FlowPoint>>,
) {
  const boxes = steps.flatMap((step) => {
    const point = positions[step.id];
    return point &&
      Number.isFinite(point.x) &&
      Number.isFinite(point.y) &&
      (step.kind === 'task' || step.kind === 'gate')
      ? [{ step, point }]
      : [];
  });
  const left = Math.min(...boxes.map((b) => b.point.x));
  const top = Math.min(...boxes.map((b) => b.point.y));
  return Object.fromEntries(
    boxes.map(({ step, point }) => [
      stepKey(owner, step.id),
      { position: { x: point.x - left + 36, y: point.y - top + 70 } },
    ]),
  );
}

// Keep the executable graph intact. On the plan, represent routing decisions
// as links between actions, without turning the conditions into fake tasks.
export function templateGroup(
  owner: string,
  graph: Topology,
  overrides: Readonly<Record<string, CanvasWorkBoxOverride>>,
) {
  const steps = graph.steps.filter((s) => s.kind === 'task' || s.kind === 'gate');
  const visible = new Set(steps.map((s) => s.id));
  const out = new Map<string, Topology['edges'][number][]>();
  for (const edge of graph.edges) {
    const list = out.get(edge.from) ?? [];
    list.push(edge);
    out.set(edge.from, list);
  }
  const edges: Topology['edges'][number][] = [];
  for (const step of steps) {
    const seen = new Set<string>();
    const pending = [...(out.get(step.id) ?? [])];
    for (const item of pending) {
      const key = (item.back?.kind ?? 'forward') + ':' + item.to;
      if (seen.has(key)) continue;
      seen.add(key);
      if (visible.has(item.to)) {
        edges.push({ ...item, from: step.id });
        continue;
      }
      for (const next of out.get(item.to) ?? [])
        pending.push({ ...next, ...(item.back ? { back: item.back } : {}) });
    }
  }
  const collapsed = overrides[owner]?.collapsed === true;
  const positions = Object.fromEntries(
    steps.flatMap((s) => {
      const p = overrides[stepKey(owner, s.id)]?.position;
      return p ? [[s.id, { x: Math.max(20, p.x), y: Math.max(62, p.y) - 30 }]] : [];
    }),
  );
  const layout = layoutFlowGraph(steps, edges, positions);
  const members = steps.map((step) => {
    const box = layout.nodes[step.id]!;
    return {
      step,
      id: stepKey(owner, step.id),
      position: { x: box.x, y: box.y + 30 },
      width: box.width,
      height: box.height,
    };
  });
  const width = collapsed ? 335 : Math.max(424, ...members.map((n) => n.position.x + n.width + 36));
  const bottom = Math.max(164, ...members.map((n) => n.position.y + n.height));
  let lanes = 0;
  const links = edges.map((edge) => {
    const a = members.find((n) => n.step.id === edge.from)!;
    const b = members.find((n) => n.step.id === edge.to)!;
    if (!edge.back && b.position.x - a.position.x - a.width < 120 && b.position.x > a.position.x) return edge;
    const y = bottom + 26 + lanes++ * 28;
    return { ...edge, bypass: y - a.position.y - a.height / 2 };
  });
  const height = collapsed ? 76 : bottom + 32 + lanes * 28;
  return { width, height, collapsed, members, edges: links };
}
export type TemplateGroup = ReturnType<typeof templateGroup>;
