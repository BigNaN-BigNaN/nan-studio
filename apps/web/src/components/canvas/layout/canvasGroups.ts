import {
  asCanvasGroupId,
  type CanvasRect,
  type CanvasNodeGroup as Group,
  normalizeCanvasGroups,
  type PlanNode,
  type PlanNodeId,
  type CanvasPoint as Point,
} from '@nan-studio/protocol';
import type { DisplaySidecar as State } from '../display/canvasSidecarStore.js';

import { defaultCardSize } from './canvasViewModel.js';

export const groupKey = (g: Group) => `canvas-group:${g.id}`;
export const groupSize = { width: 300, height: 74 };
export function memberPositions(g: Group) {
  return Object.fromEntries(
    g.members.map((m) => [m.nodeId, { x: g.anchor.x + m.offset.x, y: g.anchor.y + m.offset.y }]),
  );
}
export function groupBounds(
  g: Group,
  rects: ReadonlyMap<string, CanvasRect>,
  manual?: import('@nan-studio/protocol').CanvasBoxSize,
) {
  const positions = memberPositions(g);
  const boxes = g.members.map((m) => ({
    ...defaultCardSize,
    ...rects.get(m.nodeId),
    ...(positions[m.nodeId] ?? g.anchor),
  }));
  const x = Math.min(...boxes.map((b) => b.x)) - 16;
  const y = Math.min(...boxes.map((b) => b.y)) - 64;
  return {
    x,
    y,
    width: Math.max(300, manual?.width ?? 0, Math.max(...boxes.map((b) => b.x + b.width)) + 16 - x),
    height: Math.max(manual?.height ?? 0, Math.max(...boxes.map((b) => b.y + b.height)) + 16 - y),
  };
}

export function avoidCards(box: CanvasRect, others: readonly CanvasRect[]) {
  const xs = new Set([box.x]),
    ys = new Set([box.y]);
  const clear = (x: number, y: number) =>
    others.every(
      (b) => x >= b.x + b.width || x + box.width <= b.x || y >= b.y + b.height || y + box.height <= b.y,
    );
  if (clear(box.x, box.y)) return { x: 0, y: 0 };
  for (const b of others) {
    xs.add(b.x + b.width + 20);
    xs.add(b.x - box.width - 20);
    ys.add(b.y + b.height + 20);
    ys.add(b.y - box.height - 20);
  }
  let distance = Infinity;
  let shift = { x: 0, y: 0 };
  for (const x of xs)
    for (const y of ys) {
      const dx = x - box.x,
        dy = y - box.y;
      const d = dx * dx + dy * dy;
      if (d < distance && clear(x, y)) {
        distance = d;
        shift = { x: dx, y: dy };
      }
    }
  return shift;
}

export function groupAt(g: Group, positions: Readonly<Record<string, Point>>): Group {
  const x = Math.min(...g.members.map((m) => (positions[m.nodeId] ?? g.anchor).x)),
    y = Math.min(...g.members.map((m) => (positions[m.nodeId] ?? g.anchor).y));
  return {
    ...g,
    anchor: { x, y },
    members: g.members.map(({ nodeId }) => ({
      nodeId,
      offset: { x: (positions[nodeId] ?? g.anchor).x - x, y: (positions[nodeId] ?? g.anchor).y - y },
    })),
  };
}

export function editGroups(
  state: State,
  rects: ReadonlyMap<string, CanvasRect>,
  action:
    | { kind: 'create'; ids: readonly PlanNodeId[] }
    | { kind: 'add' | 'remove'; group: Group; ids: readonly PlanNodeId[] }
    | { kind: 'toggle' | 'dissolve'; group: Group }
    | { kind: 'rename'; group: Group; name: string }
    | { kind: 'move'; group: Group; delta: Point },
) {
  const groups = state.groups ?? [];
  if (action.kind === 'create' && new Set(action.ids).size < 2) return state;
  const groupOverrides = { ...state.groupOverrides };
  const workOverrides = { ...state.workOverrides };
  const positions: Record<string, Point> = {};
  const occupied = new Map(rects);
  for (const g of groups)
    if (groupOverrides[g.id]?.collapsed) for (const m of g.members) occupied.delete(m.nodeId);
  for (const g of groups) {
    Object.assign(positions, memberPositions(g));
    if (!groupOverrides[g.id]?.collapsed) {
      for (const m of g.members) occupied.delete(m.nodeId);
      occupied.set(groupKey(g), groupBounds(g, rects, groupOverrides[g.id]?.expandedSize));
    }
  }
  const place = (g: Group) => {
    occupied.delete(groupKey(g));
    const delta = avoidCards(
      groupBounds(g, rects, groupOverrides[g.id]?.expandedSize),
      Array.from(occupied.values()),
    );
    const moved = { ...g, anchor: { x: g.anchor.x + delta.x, y: g.anchor.y + delta.y } };
    Object.assign(positions, memberPositions(moved));
    occupied.set(groupKey(g), groupBounds(moved, rects, groupOverrides[g.id]?.expandedSize));
    return moved;
  };
  const selected = new Set('ids' in action ? action.ids : []);
  const next: Group[] = [];
  for (let g of groups) {
    const collapsed = groupOverrides[g.id]?.collapsed;
    if ('group' in action && action.group.id === g.id) {
      switch (action.kind) {
        case 'rename':
          g = { ...g, name: action.name.trim() || g.name };
          break;
        case 'move':
          g = { ...g, anchor: { x: g.anchor.x + action.delta.x, y: g.anchor.y + action.delta.y } };
          if (!collapsed) Object.assign(positions, memberPositions(g));
          break;
        case 'toggle':
          groupOverrides[g.id] = { ...groupOverrides[g.id], collapsed: !collapsed };
          if (collapsed) g = place(g);
          else {
            occupied.delete(groupKey(g));
            const delta = avoidCards(
              { ...g.anchor, ...(groupOverrides[g.id]?.compactSize ?? groupSize) },
              Array.from(occupied.values()),
            );
            g = { ...g, anchor: { x: g.anchor.x + delta.x, y: g.anchor.y + delta.y } };
          }
          break;
        case 'dissolve':
          if (collapsed) place(g);
          delete groupOverrides[g.id];
          continue;
        case 'add':
        case 'remove':
          break;
      }
    }
    const adding = action.kind === 'add' && action.group.id === g.id;
    const members = g.members.filter((m) => !selected.has(m.nodeId) || adding);
    if (adding) {
      for (const nodeId of selected)
        if (!members.some((m) => m.nodeId === nodeId)) {
          const point = positions[nodeId] ?? rects.get(nodeId);
          if (point) {
            positions[nodeId] = point;
            members.push({ nodeId, offset: { x: point.x - g.anchor.x, y: point.y - g.anchor.y } });
          }
        }
    }
    if (adding && !collapsed) g = groupAt({ ...g, members }, positions);
    if (members.length !== g.members.length) {
      if (members.length < 2) {
        if (collapsed) place(g);
        delete groupOverrides[g.id];
        continue;
      }
      if (collapsed) {
        const released = g.members.filter((m) => !members.includes(m) && action.kind === 'remove');
        for (const m of released) {
          const box = {
            ...defaultCardSize,
            ...rects.get(m.nodeId),
            ...(positions[m.nodeId] ?? g.anchor),
          };
          const delta = avoidCards(box, [
            ...occupied.values(),
            { ...g.anchor, ...(groupOverrides[g.id]?.compactSize ?? groupSize) },
          ]);
          positions[m.nodeId] = { x: box.x + delta.x, y: box.y + delta.y };
          occupied.set(m.nodeId, { ...box, ...(positions[m.nodeId] ?? g.anchor) });
        }
      }
      g = { ...g, members };
    }
    next.push(g);
  }
  if (action.kind === 'create' && selected.size >= 2) {
    let index = 1;
    while (groups.some((g) => g.name === `组 ${index}`)) index++;
    const members = Array.from(selected, (nodeId) => {
      positions[nodeId] ??= rects.get(nodeId) ?? { x: 0, y: 0 };
      return { nodeId, offset: { x: 0, y: 0 } };
    });
    let g = groupAt(
      { id: asCanvasGroupId(crypto.randomUUID()), anchor: { x: 0, y: 0 }, members, name: `组 ${index}` },
      positions,
    );
    for (const id of selected) occupied.delete(id);
    const delta = avoidCards(
      { ...g.anchor, ...(groupOverrides[g.id]?.compactSize ?? groupSize) },
      Array.from(occupied.values()),
    );
    g = { ...g, anchor: { x: g.anchor.x + delta.x, y: g.anchor.y + delta.y } };
    next.push(g);
    groupOverrides[g.id] = { collapsed: true };
  }
  for (const g of next)
    if (groupOverrides[g.id]?.collapsed) for (const m of g.members) delete positions[m.nodeId];
  for (const [id, position] of Object.entries(positions))
    workOverrides[id] = { ...workOverrides[id], position };
  return { ...state, groups: next, groupOverrides, workOverrides };
}

export function mergeGroups(base: State, local: State, remote: State) {
  const groups = new Map((remote.groups ?? []).map((g) => [g.id, g]));
  const before = new Map((base.groups ?? []).map((g) => [g.id, g]));
  const after = new Map((local.groups ?? []).map((g) => [g.id, g]));
  const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;
  for (const id of before.keys()) {
    if (!after.has(id)) groups.delete(id);
  }
  for (const [id, g] of after) {
    const old = before.get(id),
      latest = groups.get(id);
    if (old && !latest) continue;
    const previous = new Map(old?.members.map((m) => [m.nodeId, m]));
    const members = new Map((latest ?? g).members.map((m) => [m.nodeId, m]));
    for (const key of previous.keys()) if (!g.members.some((m) => m.nodeId === key)) members.delete(key);
    for (const m of g.members) {
      const prev = previous.get(m.nodeId);
      if (!prev) {
        for (const [otherId, other] of groups)
          if (otherId !== id && other.members.some((n) => n.nodeId === m.nodeId)) {
            groups.set(otherId, { ...other, members: other.members.filter((n) => n.nodeId !== m.nodeId) });
          }
        members.set(m.nodeId, m);
      } else if (!same(prev.offset, m.offset) && members.has(m.nodeId)) members.set(m.nodeId, m);
    }
    groups.set(id, {
      id,
      name: latest && old?.name === g.name ? latest.name : g.name,
      anchor: latest && old && same(old.anchor, g.anchor) ? latest.anchor : g.anchor,
      members: [
        ...g.members.flatMap((m) => members.get(m.nodeId) ?? []),
        ...Array.from(members.values()).filter((m) => !g.members.some((n) => n.nodeId === m.nodeId)),
      ],
    });
  }
  // Insert restored groups at their former index, retaining the remote order for concurrent additions.
  const order = Array.from(groups.keys());
  const ids = Array.from(after.keys());
  for (const [index, id] of ids.entries()) {
    if (before.has(id)) continue;
    const next = ids.slice(index + 1).find((key) => order.includes(key));
    if (!next) continue;
    order.splice(order.indexOf(id), 1);
    order.splice(order.indexOf(next), 0, id);
  }
  return normalizeCanvasGroups(order.map((id) => groups.get(id)));
}

export function groupSummary<N extends Pick<PlanNode, 'id' | 'status'>>(
  nodes: readonly N[],
  issue: (node: N) => string | undefined,
) {
  const problems = nodes.flatMap((node) => {
    const label = issue(node);
    return label ? [{ label, id: node.id }] : [];
  });
  const priority = ['待审批', '冲突', '失败', '等待输入', '等待资源锁'];
  problems.sort((a, b) => priority.indexOf(a.label) - priority.indexOf(b.label));
  return {
    done: nodes.filter((n) => n.status === 'completed').length,
    total: nodes.length,
    first: problems[0],
    count: problems.length,
  };
}

export function arrangeGroups(state: State, positions: Readonly<Record<string, Point>>) {
  const workOverrides = { ...state.workOverrides };
  const groups = state.groups?.map((g) => {
    const anchor = positions[groupKey(g)];
    if (anchor) return { ...g, anchor };
    if (state.groupOverrides?.[g.id]?.collapsed) return g;
    return groupAt(g, { ...memberPositions(g), ...positions });
  });
  for (const [id, position] of Object.entries(positions))
    if (!id.startsWith('canvas-group:'))
      workOverrides[id] = { ...workOverrides[id], position: { ...position, automatic: true } };
  return { ...state, workOverrides, ...(groups ? { groups } : {}) };
}

export function moveMembers(state: State, positions: Readonly<Record<string, Point>>) {
  if (!state.groups?.length) return state;
  return {
    ...state,
    groups: state.groups.map((g) =>
      state.groupOverrides?.[g.id]?.collapsed ? g : groupAt(g, { ...memberPositions(g), ...positions }),
    ),
  };
}

// Use persisted offsets even when normalization has already dropped the invalid group.
export function restoreSurvivors(
  state: State,
  groups: readonly Group[],
  eligible: ReadonlySet<PlanNodeId>,
  rects: ReadonlyMap<string, CanvasRect>,
) {
  const groupOverrides = { ...state.groupOverrides };
  const workOverrides = { ...state.workOverrides };
  const occupied = new Map(rects);
  for (const original of state.groups ?? []) {
    if (groups.some((g) => g.id === original.id)) continue;
    delete groupOverrides[original.id];
    occupied.delete(groupKey(original));
    const positions = memberPositions(original);
    for (const m of original.members) {
      if (!eligible.has(m.nodeId)) continue;
      occupied.delete(m.nodeId);
      const box = {
        ...defaultCardSize,
        ...rects.get(m.nodeId),
        ...(positions[m.nodeId] ?? original.anchor),
      };
      const shift = avoidCards(box, Array.from(occupied.values()));
      const position = { x: box.x + shift.x, y: box.y + shift.y };
      workOverrides[m.nodeId] = { ...workOverrides[m.nodeId], position };
      occupied.set(m.nodeId, { ...box, ...position });
    }
  }
  return { ...state, groups, groupOverrides, workOverrides };
}

export function correctExpandedGroup(state: State, g: Group, visible: ReadonlyMap<string, CanvasRect>) {
  const others = new Map(visible);
  for (const m of g.members) others.delete(m.nodeId);
  const delta = avoidCards(groupBounds(g, visible), Array.from(others.values()));
  if (!delta.x && !delta.y) return state;
  return editGroups(state, visible, { kind: 'move', group: g, delta });
}

export function measuredCenter(rect: CanvasRect) {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}
