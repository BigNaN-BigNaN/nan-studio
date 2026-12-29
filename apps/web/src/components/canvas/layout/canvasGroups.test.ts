import { asPlanNodeId, createEmptyCanvasSidecar, normalizeCanvasGroups } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import { mergeSidecarStatesOnConflict as merge } from '../display/canvasSidecarStore.js';
import { applyCanvasDrag } from '../display/sidecarSaveQueue.js';
import {
  arrangeGroups,
  avoidCards,
  correctExpandedGroup,
  editGroups,
  groupBounds,
  groupKey,
  groupSize,
  groupSummary,
  measuredCenter,
  memberPositions,
  restoreSurvivors,
} from './canvasGroups.js';
import { bundleCurve, projectEdges } from './groupEdges.js';

const a = asPlanNodeId('a'),
  b = asPlanNodeId('b'),
  c = asPlanNodeId('c'),
  d = asPlanNodeId('d');
const cards = new Map(
  [a, b, c, d].map(
    (id, i) =>
      [
        String(id),
        { x: 40 + 500 * Math.floor(i / 2), y: 80 + (i % 2) * 200, width: 320, height: 120 },
      ] as const,
  ),
);
const initial: import('../display/canvasSidecarStore.js').DisplaySidecar = createEmptyCanvasSidecar();
const create = (state = initial, ids = [a, b]) => editGroups(state, cards, { kind: 'create', ids });
const get = (state: typeof initial, index = 0) => {
  const group = state.groups?.[index];
  if (!group) throw Error('缺少分组');
  return group;
};
describe('[PLAN-B25] [PLAN-B09] 分组展示', () => {
  it('过滤无效成员，跨组转移一次提交，撤销恢复原有归属，重做再次解散', () => {
    const first = create();
    const second = create(first, [c, d]);
    const group = get(second, 1);
    expect(group.name).toBe('组 2');
    const after = editGroups(second, cards, { kind: 'add', ids: [a], group });
    expect(after.groups).toHaveLength(1);
    expect(get(after).members.map((m) => m.nodeId)).toEqual([c, d, a]);
    const undo = merge({ base: after, local: second, remote: after });
    expect(undo.groups).toEqual(second.groups);
    expect(merge({ base: second, local: after, remote: undo }).groups).toEqual(after.groups);
    expect(normalizeCanvasGroups(second.groups, new Set([a, c, d]))).toEqual([group]);
    expect(normalizeCanvasGroups(second.groups, new Set([a, b, c, d]))).toEqual(second.groups);
  });
  it('成员不足自动解散，释放节点，保留独立折叠和正文', () => {
    const base = create({ ...initial, workOverrides: { a: { collapsed: true, bodyExpanded: true } } });
    const state = editGroups(base, cards, { kind: 'remove', group: get(base), ids: [b] });
    expect(state.groups).toEqual([]);
    expect(state.workOverrides[a]).toMatchObject({
      collapsed: true,
      bodyExpanded: true,
      position: { x: 40, y: 80 },
    });
  });
  it('审批优先于失败且按组内顺序定位，完成与异常分别统计', () => {
    const members = [
      { id: a, status: 'failed' },
      { id: b, status: 'awaiting_approval' },
      { id: c, status: 'completed' },
    ] as const;
    expect(
      groupSummary(members, (n) => (n.id === a ? '失败' : n.id === b ? '待审批' : undefined)),
    ).toMatchObject({ done: 1, total: 3, count: 2, first: { id: b } });
  });
});
describe('[PLAN-B26] [PLAN-B10] 空间与连线', () => {
  it('折叠整理移动仅修改锚点，展开绕开新障碍且保留相对位置，展开后移动单成员可恢复', () => {
    const state = create();
    const group = get(state);
    const moved = arrangeGroups(state, { [groupKey(group)]: { x: 540, y: 80 } });
    expect(get(moved).members).toEqual(group.members);
    const open = editGroups(moved, cards, { kind: 'toggle', group: get(moved) });
    const bounds = groupBounds(get(open), cards);
    expect(
      bounds.x + bounds.width <= 540 || bounds.x >= 860 || bounds.y >= 400 || bounds.y + bounds.height <= 80,
    ).toBe(true);
    expect(get(open).members).toEqual(group.members);
    expect(open.workOverrides[c]).toBeUndefined();
    const drag = applyCanvasDrag(open, {
      positions: { [b]: { x: 202, y: 20 } },
      materials: new Map(),
      annotations: new Map(),
    });
    expect(memberPositions(get(drag))[b]).toEqual({ x: 202, y: 20 });
  });
  it('投影隐藏内部边，反向、来源和主依赖独立计数并采用流动样式', () => {
    const edges = [
      { id: 'inside', source: a, target: b },
      { id: 'in', source: c, target: a },
      { id: 'in2', source: c, target: b, data: { isFlowing: true } },
      { id: 'back', source: a, target: c },
      { id: 'origin-a', source: c, target: a },
      { id: 'origin-b', source: c, target: b },
    ];
    const out = projectEdges(
      edges,
      new Map([
        [a, 'group'],
        [b, 'group'],
      ]),
    );
    expect(out).toHaveLength(3);
    expect(out.map((e) => e.data?.count)).toEqual([2, 1, 2]);
    expect(out[0]).toMatchObject({ source: c, target: 'group', data: { isFlowing: true } });
    expect(out[1]).toMatchObject({ source: 'group', target: c });
    expect(edges[0]?.source).toBe(a);
  });
});
it('[PLAN-B23] 分组冲突合并保留远端新增与改名，锚点整体覆盖，删除优先于移动', () => {
  const base = create(),
    group = get(base);
  const local = editGroups(base, cards, { kind: 'move', group, delta: { x: 45, y: 0 } });
  const remote = create(editGroups(base, cards, { kind: 'rename', group, name: '验收' }), [c, d]);
  const merged = merge({ base, local, remote });
  expect(merged.groups).toHaveLength(2);
  expect(get(merged)).toMatchObject({ name: '验收', anchor: get(local).anchor });
  expect(merge({ base, local, remote: initial }).groups).toEqual([]);
});

describe('[PLAN-B25] [PLAN-B09] 成员恢复与撤销', () => {
  it('移动后真实删除一名成员，剩余成员在最新锚点避障释放，解除折叠偏好', () => {
    const state = create(),
      g = get(state);
    const moved = editGroups(state, cards, { kind: 'move', group: g, delta: { x: 500, y: 0 } });
    const cleaned = restoreSurvivors(moved, [], new Set([a, c, d]), cards);
    expect(cleaned.groups).toEqual([]);
    expect(cleaned.groupOverrides?.[g.id]).toBeUndefined();
    const position = cleaned.workOverrides[a]?.position;
    expect(position).toBeDefined();
    expect(position?.x).toBe(540);
    expect(position?.y).not.toBe(80);
    const empty = restoreSurvivors(moved, [], new Set([b]), new Map());
    expect(empty.workOverrides[b]?.position).toEqual({ x: 540, y: 280 });
  });
  it('连续撤销与重做保留成员顺序及远端新增成员', () => {
    const base = create(initial, [a, b, c]);
    const one = editGroups(base, cards, { kind: 'remove', ids: [b], group: get(base) });
    const two = editGroups(one, cards, { kind: 'remove', ids: [a], group: get(one) });
    const restore = merge({ base: two, local: one, remote: two });
    expect(get(restore).members).toEqual(get(one).members);
    const undo = merge({ base: one, local: base, remote: restore });
    expect(get(undo).members).toEqual(get(base).members);
    const redo = merge({ base, local: one, remote: undo });
    expect(get(redo).members).toEqual(get(one).members);
    expect(merge({ base: one, local: two, remote: redo }).groups).toEqual([]);
    for (const id of [a, b]) {
      const removed = editGroups(base, cards, { kind: 'remove', ids: [id], group: get(base) });
      const remote = editGroups(removed, cards, { kind: 'add', group: get(removed), ids: [d] });
      const restored = merge({ base: removed, local: base, remote });
      expect(get(restored).members.map((m) => m.nodeId)).toEqual([a, b, c, d]);
    }
  });
});
it('[PLAN-B10] 新增卡片避开组卡，实测高度增长后只平移当前组，坐标稳定后停止修正', () => {
  const state = create(),
    g = get(state);
  const compact = { ...g.anchor, width: 300, height: 74 };
  expect(avoidCards(compact, [compact])).not.toEqual({ x: 0, y: 0 });
  const open = editGroups(state, cards, { kind: 'toggle', group: g });
  const measurements = new Map<string, import('@nan-studio/protocol').CanvasRect>(cards);
  measurements.set(b, { x: 40, y: 280, width: 452, height: 460 });
  measurements.set(c, { x: 60, y: 605, width: 300, height: 100 });
  const corrected = correctExpandedGroup(open, get(open), measurements);
  expect(get(corrected).anchor).not.toEqual(get(open).anchor);
  expect(get(corrected).members).toEqual(get(open).members);
  expect(corrected.workOverrides[c]).toEqual(open.workOverrides[c]);
  expect(correctExpandedGroup(corrected, get(corrected), measurements)).toBe(corrected);
  expect(measuredCenter(measurements.get(b) ?? groupBounds(g, cards))).toEqual({ x: 266, y: 510 });
  expect(measuredCenter({ x: 40, y: 280, width: 328, height: 46 })).toEqual({ x: 204, y: 303 });
});
it('[PLAN-B26] 同端点正反向、两类路径与计数中心分离并保留侧边锚点', () => {
  const result = projectEdges(
    ['e', 'origin-a', 'reverse', 'origin-reverse'].map((id, i) => ({
      id,
      source: i < 2 ? a : c,
      target: i < 2 ? c : a,
    })),
    new Map([[a, 'group']]),
  );
  const curves = result.map((e) => bundleCurve(20, 40, 380, 40, e.data?.lane ?? 0));
  expect(new Set(curves.map(([path]) => path)).size).toBe(4);
  expect(new Set(curves.map(([, x, y]) => `${x}:${y}`)).size).toBe(4);
  for (const [path, x, y] of curves) {
    expect(path.startsWith('M20,40 ')).toBe(true);
    expect(path.endsWith('380,40')).toBe(true);
    expect(path).toContain(`${x},${y}`);
  }
});

it('[PLAN-B26] 同端点汇聚只改变可见端点，展开后依赖、来源与独立下游按原数据恢复', () => {
  const edges = Object.freeze([
    { id: 'incoming', source: c, target: a },
    { id: 'internal', source: a, target: b },
    { id: 'child', source: b, target: d },
  ]);
  const group = get(create());
  const projection = new Map(group.members.map((m) => [String(m.nodeId), groupKey(group)]));
  const frozen = edges.map((e) => Object.freeze({ ...e }));
  const visible = projectEdges(frozen, projection);
  expect(visible.map((e) => [e.source, e.target])).toEqual([
    [c, groupKey(group)],
    [groupKey(group), d],
  ]);
  expect(projectEdges(frozen, new Map())).toEqual(edges);
  expect(group.members.map((m) => m.nodeId)).toEqual([a, b]);
});

it('[PLAN-B25] 完成、推进与混合异常共用折叠外框，异常计数与首项独立', () => {
  expect(groupSize.height).toBeGreaterThanOrEqual(64);
  expect(groupSize.height).toBeLessThanOrEqual(76);
  const done = { id: a, status: 'completed' } as const;
  const active = { id: b, status: 'running' } as const;
  const mixed = groupSummary(
    [done, { id: b, status: 'failed' }, { id: c, status: 'awaiting_approval' }, { ...active, id: d }],
    (node) => {
      if (node.status === 'failed') return '失败';
      if (node.status === 'awaiting_approval') return '待审批';
      return undefined;
    },
  );
  expect(mixed).toEqual({ total: 4, done: 1, count: 2, first: { id: c, label: '待审批' } });
  expect(groupSummary([done, active], () => undefined)).toEqual({
    total: 2,
    done: 1,
    count: 0,
    first: undefined,
  });
  expect(groupSummary([done, { ...active, status: 'completed' }], () => undefined)).toMatchObject({
    total: 2,
    done: 2,
    count: 0,
  });
});
