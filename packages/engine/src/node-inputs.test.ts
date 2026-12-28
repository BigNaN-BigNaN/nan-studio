import {
  type CanvasMaterialNode,
  asPlanNodeId as id,
  type PlanNode,
  type PlanNodeSourceRefs,
  type PlanState,
} from '@nan-studio/protocol';
import { expect, it } from 'vitest';
import { freezeSources, inputImages, renderInputs, resolveInputs } from './node-inputs.js';
import { InMemoryBlobStore } from './testing/index.js';

async function fixture() {
  const blobStore = new InMemoryBlobStore();
  const materials: CanvasMaterialNode[] = [];
  for (const [i, name] of ['需求.md', '图一.png', '图二.png', '图三.png'].entries()) {
    const blob = await blobStore.put(new TextEncoder().encode('需求' + i), i ? 'image/png' : 'text/plain');
    materials.push({
      id: 'mat' + i,
      x: 0,
      y: 0,
      width: 200,
      height: 100,
      createdAtMs: 1,
      title: name,
      snapshot: { kind: i ? 'image' : 'files', items: [{ name, blob }] },
      source: { kind: 'files', snapshotHash: 'snapshot' + i },
    } as CanvasMaterialNode);
  }
  const ports = {
    blobStore,
    planCanvasSidecar: { readWithRevision: () => ({ ok: true, value: { state: { materials } } }) },
  } as unknown as Parameters<typeof freezeSources>[2];
  const plan = { nodes: [], edges: [] } as unknown as PlanState;
  const refs = await freezeSources(plan, { materialIds: materials.map((m) => m.id), nodeIds: [] }, ports);
  const node = (key: string, kind: string, extra: object = {}) =>
    ({ id: id(key), title: key, kind, status: 'completed', draft: false, ...extra }) as PlanNode;
  const req = node('p', 'planner', { sourceRefs: refs });
  const origin = { plannerDraftOrigin: { anchorNodeId: req.id, requestSeq: 1 } };
  const src = node('a', 'work', {
    ...origin,
    artifactRefs: refs.pins?.map((x, i) => ({
      path: String(i) + '.png',
      blob: x.blob,
      deliverySource: id('a'),
      deliveryRound: 1,
    })),
  });
  const fork = node('b', 'branch_fork');
  const target = node('d', 'work', origin);
  const build = (nodes: PlanNode[], links: string[][]) =>
    ({
      ...plan,
      nodes,
      edges: links.map(([from, to]) => ({ from, to, kind: 'branch', draft: false })),
    }) as unknown as PlanState;
  return { node, req, src, fork, target, refs, build, ports, materials, origin };
}
it('[PLAN-F04] binds the four original inputs across fork, retry and repair without depending on the live canvas', async () => {
  const { node, req, target, fork, build, materials, ports } = await fixture();
  materials.length = 0;
  const plan = build(
    [
      req,
      fork,
      target,
      node('repair', 'work', { repairOf: target.id }),
      node('relay', 'planner', { relay: { source: target.id, settings: { prompt: '检查' } } }),
    ],
    [
      ['p', 'b'],
      ['b', 'd'],
    ],
  );
  for (const endpoint of ['d', 'repair', 'relay']) {
    const r = await resolveInputs(plan, id(endpoint), ports);
    expect(r.files.map((f) => f.name)).toEqual(['需求.md', '图一.png', '图二.png', '图三.png']);
    expect(inputImages(r.files)).toHaveLength(3);
    expect(await renderInputs(r, ports.blobStore)).toContain('需求0');
    await expect(
      renderInputs(r, { ...ports.blobStore, get: async () => null, put: ports.blobStore.put }),
    ).rejects.toThrow(/必需引用/);
  }
});
it('[PLAN-F04] resolves upstream deliveries across controls, isolates siblings and pins a chosen round', async () => {
  const { node, src, fork, build, ports, req } = await fixture();
  const prev = {
    ...src,
    previousDeliveries: [
      { round: 2, files: src.artifactRefs!.slice(0, 1).map((f) => ({ ...f, deliveryRound: 2 })) },
    ],
  };
  const sourceRefs: PlanNodeSourceRefs = { nodeIds: [src.id], materialIds: [], rounds: { a: 2 } };
  const plan = build(
    [req, prev, fork, node('d', 'work'), node('other', 'work'), node('manual', 'work', { sourceRefs })],
    [
      ['a', 'b'],
      ['b', 'd'],
    ],
  );
  expect((await resolveInputs(plan, id('d'), ports)).files.filter((f) => f.round)).toHaveLength(4);
  expect((await resolveInputs(plan, id('manual'), ports)).files.filter((f) => f.round)).toHaveLength(1);
  expect((await resolveInputs(plan, id('other'), ports)).files).toHaveLength(0);
});
it('[PLAN-F04] keeps original pins when a second producer and review have no surviving planner', async () => {
  const { node, src, req, ports, build } = await fixture();
  const work = node('middle', 'work');
  const receipt = await resolveInputs(build([src, req, work], [['a', 'middle']]), work.id, ports);
  const delivered = node('middle', 'work', {
    inputReceipt: receipt,
    artifactRefs: src
      .artifactRefs!.slice(0, 1)
      .map((f) => ({ ...f, path: '实际版本.zip', deliverySource: work.id })),
  });
  const review = node('review', 'work', {
    sourceRefs: { nodeIds: [work.id], materialIds: [], review: true },
  });
  const result = await resolveInputs(build([delivered, review], []), review.id, ports);
  expect(result.files.map((f) => f.name)).toEqual([
    '需求.md',
    '图一.png',
    '图二.png',
    '图三.png',
    '实际版本.zip',
  ]);
  expect(result.sources).toContain(req.id);
  await expect(
    resolveInputs(build([{ ...delivered, status: 'running' }, review], []), review.id, ports),
  ).rejects.toThrow(/尚未完成交付/);
});
it('[PLAN-F05] independent review requires the source requirements and a review target', async () => {
  const { node, req, src, build, origin, ports } = await fixture();
  const reviewer = node('review', 'work', {
    ...origin,
    sourceRefs: { review: true, nodeIds: [], materialIds: [] },
  });
  await expect(resolveInputs(build([req, reviewer], []), reviewer.id, ports)).rejects.toThrow(/独立验收/);
  const r = await resolveInputs(build([req, reviewer, src], [['a', 'review']]), reviewer.id, ports);
  expect(r.review).toBe(true);
  expect(r.files.filter((f) => f.materialId)).toHaveLength(4);
  expect(r.files.filter((f) => f.round)).toHaveLength(4);
});

it('[PLAN-F04] restores a missing inline original only when both revision and content still match', async () => {
  const { req, build } = await fixture();
  const plan = build([req], []);
  const original = new InMemoryBlobStore();
  const image = await original.put(new TextEncoder().encode('需求'), 'text/plain');
  const input = { source: req.id, name: '原稿', materialId: 'm', snapshotHash: 'snapshot', blob: image };
  const { recoverInput } = await import('./node-inputs.js');
  for (const [hash, text, ok] of [
    ['changed', '需求', false],
    ['snapshot', '被替换', false],
    ['snapshot', '需求', true],
  ] as const) {
    const ports = {
      blobStore: new InMemoryBlobStore(),
      planCanvasSidecar: {
        readWithRevision: () => ({
          ok: true,
          value: {
            state: {
              materials: [{ id: 'm', source: { snapshotHash: hash }, snapshot: { kind: 'text', text } }],
            },
          },
        }),
      },
    } as unknown as Parameters<typeof recoverInput>[2];
    expect(await recoverInput(input, plan, ports)).toBe(ok);
  }
});
