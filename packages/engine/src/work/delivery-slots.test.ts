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
