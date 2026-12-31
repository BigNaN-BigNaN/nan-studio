import { asFederatedNodeId, type DeliverySlot } from '@nan-studio/protocol';
import { expect, it } from 'vitest';
import { InMemoryBlobStore } from '../testing/index.js';
import { bindDeliveries, checkReport, cleanRegression } from './delivery-slots.js';

it('[WORK-B20] checks missing, duplicate, invalid, incomplete and valid empty reports independently', async () => {
  const blobs = new InMemoryBlobStore();
  const slot: DeliverySlot = {
    id: 'bugs',
    name: '缺陷清单',
    type: 'list',
    required: 'always',
    file: 'BugList.json',
    exposed: true,
  };
  const file = async (text: string) => ({
    nodeId: asFederatedNodeId('local'),
    path: 'BugList.json',
    blob: await blobs.put(new TextEncoder().encode(text), 'application/json'),
  });
  const ok = await file('[]');
  await expect(bindDeliveries([slot], [], blobs, false)).rejects.toThrow(/缺少/);
  await expect(bindDeliveries([slot], [ok, ok], blobs, false)).rejects.toThrow(/多份/);
  for (const value of ['[', '{}', '{"bugs":[],"complete":false}'])
    await expect(bindDeliveries([slot], [await file(value)], blobs, false)).rejects.toThrow(/格式/);
  await expect(bindDeliveries([slot], [ok], blobs, false)).resolves.toMatchObject([{ deliverySlot: 'bugs' }]);
  const image: DeliverySlot = { id: 'img', name: '截图', type: 'image', many: true, required: 'ui' };
  await expect(bindDeliveries([image], [], blobs, false)).resolves.toEqual([]);
  await expect(bindDeliveries([image], [], blobs, true)).rejects.toThrow(/截图/);
});

it('[WORK-B20] 复验按原编号核对本轮证据，空清单才允许结束修复', async () => {
  const old = new Set(['A', 'B']),
    files = new Set(['run.log']);
  const item = (id: string) => ({ id, result: 'pass', evidence: [{ path: 'run.log' }] });
  const report = { complete: true, bugs: [], verified: [item('A'), item('B')] };
  expect(() => checkReport(report, old, files)).not.toThrow();
  expect(() => checkReport({ ...report, verified: [item('A')] }, old, files)).toThrow(/B/);
  expect(() => checkReport(report, old, new Set())).toThrow(/证据/);
  expect(() =>
    checkReport({ ...report, verified: [item('A'), { id: 'B', result: 'missing' }] }, old, files),
  ).toThrow(/B/);
  const blobs = new InMemoryBlobStore();
  const file = async (text: string) => ({
    source: 'source' as never,
    name: 'BugList.json',
    blob: await blobs.put(new TextEncoder().encode(text), 'application/json'),
  });
  expect(await cleanRegression([await file('[]')], blobs)).toBe(true);
  expect(await cleanRegression([], blobs)).toBe(false);
  expect(await cleanRegression([await file('[{"id":"A"}]')], blobs)).toBe(false);
});

it('[WORK-B08] 未完成的报告列明缺口后可以交付，未复验的原编号留到下一轮', async () => {
  const blobs = new InMemoryBlobStore();
  const put = (value: unknown) =>
    blobs.put(new TextEncoder().encode(JSON.stringify(value)), 'application/json');
  const slot: DeliverySlot = {
    id: 'bugs',
    name: '缺陷清单',
    type: 'list',
    required: 'always',
    file: 'BugList.json',
  };
  const log = {
    nodeId: asFederatedNodeId('local'),
    path: 'run.log',
    blob: await blobs.put(new TextEncoder().encode('ok'), 'text/plain'),
  };
  const input = async (value: unknown) => ({
    source: 'source' as never,
    name: 'BugList.json',
    blob: await put(value),
  });
  const deliver = async (value: unknown, previous: unknown) =>
    bindDeliveries(
      [slot],
      [{ nodeId: asFederatedNodeId('local'), path: 'BugList.json', blob: await put(value) }, log],
      blobs,
      false,
      [await input(previous)],
    );
  const evidence = [{ path: 'run.log' }];
  const pass = (id: string) => ({ id, result: 'pass', evidence });
  const gap = (checkId: string) => ({ checkId, missing: '截图' });
  const first = { complete: true, bugs: [{ id: 'BUG-1', evidence }] };
  const partial = {
    complete: false,
    scope: { required: [{ id: 'check' }, { id: 'shots' }] },
    checks: [pass('check'), { id: 'shots', result: 'missing' }],
    bugs: [],
    verified: [{ id: 'BUG-1', result: 'missing' }],
    gaps: [gap('shots'), gap('BUG-1')],
    blockedReason: '缺少截图',
  };
  await expect(deliver(partial, first)).resolves.toMatchObject([{ deliverySlot: 'bugs' }]);
  expect(await cleanRegression([await input(partial)], blobs)).toBe(false);

  await expect(deliver({ ...partial, gaps: [] }, first)).rejects.toThrow(/逐项列出缺口/);
  await expect(deliver({ ...partial, gaps: [{ checkId: 'shots' }] }, first)).rejects.toThrow(/缺口须写明/);
  await expect(deliver({ ...partial, gaps: [gap('BUG-1')] }, first)).rejects.toThrow(/shots/);
  await expect(deliver({ ...partial, gaps: [gap('shots')] }, first)).rejects.toThrow(/BUG-1/);
  await expect(deliver({ ...partial, complete: true }, first)).rejects.toThrow(/未完成项/);

  const full = { complete: true, bugs: [], checks: [pass('check'), pass('shots')], verified: [] };
  await expect(deliver(full, partial)).rejects.toThrow(/BUG-1/);
  await expect(deliver({ ...full, verified: [pass('BUG-1')] }, partial)).resolves.toHaveLength(1);
});
