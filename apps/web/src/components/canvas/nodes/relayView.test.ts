import { asPlanNodeId } from '@nan-studio/protocol';
import { expect, it } from 'vitest';
import { parseFlowDocumentSafe } from '../../flows/flowGraphLayout.js';
import { relayLayout } from '../layout/relayLayout.js';
import { relayView } from './relayView.js';
import { relayStep } from './stageFlowModel.js';

it('[PLAN-R09] each relay owns one flat set of steps regardless of the previous fold', () => {
  const step = (key: string, owner?: string) => ({
    id: asPlanNodeId(key),
    kind: 'work' as const,
    status: 'completed' as const,
    draft: false,
    title: key,
    ...(owner ? { relayOwner: asPlanNodeId(owner) } : {}),
  });
  const relay = (key: string, source: string, owner?: string) => ({
    ...step(key, owner),
    kind: 'planner' as const,
    relay: { source: asPlanNodeId(source), settings: { prompt: '检查' } },
  });
  const nodes = [
    step('source'),
    relay('outer', 'source'),
    step('a', 'outer'),
    relay('inner', 'a', 'outer'),
    step('b', 'inner'),
    relay('third', 'b', 'inner'),
    step('c', 'third'),
    relay('last', 'c', 'third'),
  ];
  const graph = relayView(nodes, {
    outer: { collapsed: true },
    inner: { collapsed: false },
    third: { collapsed: false },
  });
  expect([...graph.hidden]).toEqual(['a']);
  expect(graph.endpoint('a')).toBe('outer');
  expect(graph.totals.get('outer')?.total).toBe(1);
  expect(graph.totals.get('inner')?.total).toBe(1);
  expect(graph.rounds.get('last')).toBe(4);
  const visible = nodes.map(graph.presentation).filter((n) => !graph.hidden.has(n.id));
  const rects = new Map(visible.map((n) => [n.id, { x: 0, y: 0, width: 260, height: 110 }]));
  const layout = relayLayout(
    visible,
    [
      ['outer', 'inner'],
      ['b', 'third'],
      ['c', 'last'],
    ].map(([from, to]) => ({ from: from!, to: to!, kind: 'branch' })),
    rects,
  );
  for (const [a, b] of [
    ['outer', 'inner'],
    ['inner', 'third'],
    ['third', 'last'],
  ] as const) {
    const r = layout.positions.get(a)!;
    expect(layout.positions.get(b)!.x).toBeGreaterThan(r.x + r.width);
  }
});

it('retains prompt references through light flow editor reload', () => {
  const relay = { prompt: 'audit', asset: true, auto: false };
  const value = parseFlowDocumentSafe(JSON.stringify({ profile: 'lite', nodes: [], edges: [], relay }));
  expect(value?.relay).toEqual(relay);
});

it('[PLAN-R08] keeps parallel children inside the frame and the fixed successor outside', () => {
  const nodes = ['owner', 'a', 'b', 'join', 'next'].map((s, i) => ({
    id: asPlanNodeId(s),
    title: s,
    kind: 'work' as const,
    status: 'completed' as const,
    draft: false,
    ...(i > 0 && i < 4 ? { relayOwner: asPlanNodeId('owner') } : {}),
  }));
  const rects = new Map(
    nodes.map((n) => [n.id, { x: n.id === 'next' ? 340 : 0, y: 0, width: 260, height: 100 }]),
  );
  const { positions, frames } = relayLayout(
    nodes,
    ['a', 'b'].map((from) => ({ from, to: 'join', kind: 'join' })),
    rects,
  );
  expect([...frames]).toEqual(['owner']);
  const a = positions.get('a')!,
    b = positions.get('b')!,
    join = positions.get('join')!,
    owner = positions.get('owner')!;
  expect(b.y).toBeGreaterThan(a.y + a.height);
  expect(join.x).toBeGreaterThan(a.x + a.width);
  expect(owner.width).toBeGreaterThan(join.x + join.width);
  expect(positions.get('next')?.x).toBeGreaterThan(owner.width);
  expect(rects.get(asPlanNodeId('next'))?.x).toBe(340);
});

it('[WORK-H01] keeps ordered relay settings and the execution target when reopening the editor', () => {
  const relays = [
    { prompt: 'first', asset: true, auto: true },
    { prompt: 'second', auto: false },
  ];
  const doc = { nodes: [], edges: [], relays, executionMode: 'target_direct' };
  expect(parseFlowDocumentSafe(JSON.stringify(doc))).toMatchObject(doc);
  expect(parseFlowDocumentSafe(JSON.stringify({ ...doc, relay: relays[0] }))).toBeNull();
  expect(parseFlowDocumentSafe(JSON.stringify({ ...doc, relays: [null] }))).toBeNull();
});

it('[PLAN-B33] 固定棒次和派生接力按各自来源编号，保留全部并行状态', () => {
  const step = (name: string) => ({
    id: asPlanNodeId(name),
    title: name,
    kind: 'run' as const,
    status: 'running' as const,
    draft: false,
  });
  const relay = (name: string, from: string) => ({
    ...step(name),
    kind: 'planner' as const,
    relay: { source: asPlanNodeId(from), settings: { prompt: '验收' } },
  });
  const a = relay('a', 'start');
  const one = { ...step('one'), relayOwner: a.id };
  const two = { ...step('two'), relayOwner: a.id };
  const graph = relayView(
    [step('start'), a, one, two, relay('b', 'a'), relay('nested', 'one'), relay('other', 'new')],
    {},
  );
  expect([...graph.rounds.values()]).toEqual([1, 2, 2, 1]);
  expect(
    graph.descendants
      .get(a.id)
      ?.map(relayStep)
      .map((s) => s.status),
  ).toEqual(['running', 'running']);
  expect(relayStep({ ...one, status: 'failed' }).status).toBe('conflict');
  expect(relayStep({ ...two, status: 'waiting' }).status).toBe('waiting');
});

it('[PLAN-R09] keeps detached members visible and manual groups exclusive without rewriting execution owners', () => {
  const rows = [
    { id: 'entry', kind: 'planner', relay: { source: 'root' } },
    { id: 'first', kind: 'work', relayOwner: 'entry' },
    { id: 'second', kind: 'work', relayOwner: 'entry' },
    { id: 'third', kind: 'work' },
  ] as unknown as Parameters<typeof relayView>[0];
  const view = relayView(
    rows,
    { first: { groupOwner: null }, third: { groupOwner: 'entry' } },
    new Set(['second']),
  );
  expect([...view.hidden]).toEqual(['third']);
  expect(view.endpoint('third')).toBe('entry');
  expect(view.totals.get('entry')?.total).toBe(1);
  expect(rows[1]?.relayOwner).toBe('entry');
});
