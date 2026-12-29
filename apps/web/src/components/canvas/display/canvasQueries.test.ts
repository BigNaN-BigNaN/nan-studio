import type { RemoteStudioClient } from '@nan-studio/client';
import {
  asPlanEdgeId,
  asPlanId,
  asPlanNodeId,
  asWorkId,
  type CanvasDetailTarget,
  type CanvasDetailValue,
  createEmptyCanvasSidecar,
  ok,
  type PlanCanvasSummary,
} from '@nan-studio/protocol';
import { expect, it, vi } from 'vitest';
import { editGroups } from '../layout/canvasGroups.js';
import { canvasContent, projectedJoin } from '../layout/canvasViewModel.js';
import { projectCanvasPlan } from '../layout/useCanvasView.js';
import {
  coalesceRefresh,
  DetailPool,
  detailKey,
  keyOf,
  type Region,
  readDetails,
  SummaryCursor,
  viewScope,
  visibleTargets,
} from './canvasQueries.js';
import { displayWrite } from './canvasSidecarStore.js';

const id = asPlanId('large');
const ids = Array.from({ length: 500 }, (_, n) => asPlanNodeId('n' + n));
const nodes = ids.map((id, i) => ({
  id,
  kind: 'work' as const,
  status: 'running' as const,
  title: '任务',
  draft: false,
  workId: asWorkId('w' + i),
  detailVersion: '1',
  pendingProposal: false,
}));
const example = {
  version: { planId: id, displayRevision: 1, planSeq: 10 },
  cards: nodes.slice(0, 50),
  nodeIndex: nodes,
  edges: [],
  groups: [],
  plan: {
    id,
    scope: { kind: 'global' },
    title: '规划',
    status: 'active',
    canvasIsolation: 'shared',
    workTypeId: 'w',
    createdAtMs: 1,
    updatedAtMs: 1,
  },
} satisfies PlanCanvasSummary;

it('[PLAN-B31] 规划变化不清空未变卡片的正文，换工作或编辑后必须重读', () => {
  const node = { ...nodes[0]!, nodeRevision: 1 };
  const target = { kind: 'body' as const, nodeId: node.id, detailVersion: '1' };
  const key = (planSeq: number, card: typeof node) =>
    detailKey({ ...example, version: { ...example.version, planSeq }, cards: [card] }, target);
  expect(key(11, node)).toBe(key(10, node));
  expect(key(11, { ...node, nodeRevision: 2 })).not.toBe(key(10, node));
  expect(key(11, { ...node, workId: asWorkId('next') })).not.toBe(key(10, node));
});

it('[PLAN-A09] 只投影最新快照中的草稿和连线，丢弃移除卡片的缓存正文', () => {
  const [anchor, retained, ...drafts] = nodes;
  if (!anchor || !retained) throw Error('缺少测试节点');
  const cached = new Map<string, Region>();
  for (const draft of drafts.slice(0, 3)) {
    cached.set(draft.id, {
      values: new Map([['body', { kind: 'body', goal: draft.id }]]),
      pending: new Map(),
    });
    const snapshot: PlanCanvasSummary = {
      ...example,
      cards: [anchor, retained, draft],
      nodeIndex: [anchor, retained, { ...draft, draft: true }],
      edges: [
        {
          edgeId: asPlanEdgeId(`to-${draft.id}`),
          edgeKind: 'branch',
          family: 'topology',
          count: 1,
          pattern: 'dashed',
          from: { kind: 'node', id: anchor.id },
          to: { kind: 'node', id: draft.id },
        },
      ],
    };
    const projected = projectCanvasPlan(snapshot, cached, undefined, null);
    expect(projected.nodes.at(-1)?.goal).toBe(draft.id);
    expect(projected.nodes.map((n) => n.id)).toEqual([anchor.id, retained.id, draft.id]);
    expect(projected.edges).toEqual([
      { id: `to-${draft.id}`, kind: 'branch', from: anchor.id, to: draft.id, draft: true },
    ]);
  }
});
const state = createEmptyCanvasSidecar();
const signal = new AbortController();
it('[PLAN-B11] [GIT-M03] UX-06 展开拉出分支正文复用卡片来源，兼容无来源的旧响应', () => {
  const fork = {
    id: asPlanNodeId('fork'),
    kind: 'branch_fork',
    title: '拉出分支',
    draft: false,
    status: 'completed',
    detailVersion: '-',
    pendingProposal: false,
  } as const;
  const summary = { ...example, cards: [fork], nodeIndex: [fork] };
  const expanded = { ...state, workOverrides: { [fork.id]: { bodyExpanded: true } } };
  expect(visibleTargets(summary, expanded).map((t) => t.kind)).toEqual(['card']);
  const legacy = {
    kind: 'card',
    currentStages: [],
    branchName: 'feature/child',
    targetBranch: 'main',
  } as const;
  const content = (card: CanvasDetailValue) => {
    const region: Region = { values: new Map([['card', card]]), pending: new Map() };
    const plan = projectCanvasPlan(summary, new Map([[fork.id, region]]), undefined, null);
    return canvasContent(plan.nodes[0]!);
  };
  expect(content({ ...legacy, baseBranch: 'feature/root' })).toBe('拉出分支 feature/root → feature/child');
  expect(content(legacy)).toBe('拉出分支 工作区基线 → feature/child');
});
it('[PLAN-B27] [PLAN-B09] 五百节点先确定五组折叠范围，未展开正文、阶段及隐藏成员不进入查询', () => {
  const rects = new Map(ids.map((id, i) => [id, { x: i * 380, y: 0, width: 320, height: 200 }]));
  let display: import('./canvasSidecarStore.js').DisplaySidecar = state;
  for (let i = 50; i < 500; i += 90)
    display = editGroups(display, rects, { kind: 'create', ids: ids.slice(i, i + 90) });
  const scope = viewScope(display, false);
  expect(scope.collapsedGroups.map((g) => g.memberIds.length)).toEqual([90, 90, 90, 90, 90]);
  const targets = visibleTargets(example, {
    ...display,
    workOverrides: Object.fromEntries(
      ids.map((n, i) => [n, { collapsed: i % 3 === 1, bodyExpanded: i >= 50, stagesOpen: i >= 50 }]),
    ),
  });
  expect(targets.map((t) => ('nodeId' in t ? t.nodeId : null))).toEqual(ids.slice(0, 50));
  expect(targets.every((t) => t.kind === 'card')).toBe(true);
});
it('[PLAN-B24] [PLAN-B27] 仅按可见卡片偏好加载正文和阶段，忽略旧历史偏好', () => {
  const [n] = nodes;
  if (!n) throw Error();
  const expanded = {
    ...state,
    workOverrides: { [n.id]: { bodyExpanded: true, stagesOpen: true, stageHistoryOpen: true } },
  };
  const single = { ...example, cards: [n] };
  expect(visibleTargets(single, expanded).map((t) => t.kind)).toEqual(['card', 'body', 'stages']);
  expect(
    visibleTargets(single, {
      ...expanded,
      workOverrides: { [n.id]: { ...expanded.workOverrides[n.id], collapsed: true } },
    }),
  ).toEqual(visibleTargets(single, expanded));
});
it('[PLAN-B27] 折叠后淘汰最旧的闲置项，保留活动详情并限制超大正文', () => {
  const pool = new DetailPool();
  const value = { kind: 'card', currentStages: [] } as const;
  for (let i = 0; i < 500; i++) pool.put(String(i), value);
  pool.retain(new Set(['0']));
  expect(pool.stats).toMatchObject({ active: 1, idle: 120 });
  expect(pool.read('0')).toBe(value);
  expect(pool.read('379')).toBeUndefined();
  expect(pool.read('380')).toBe(value);
  pool.retain(new Set());
  expect(pool.read('381')).toBeUndefined();
  pool.put('large', { kind: 'body', goal: 'a'.repeat(16 * 1024 * 1024) });
  pool.retain(new Set());
  expect(pool.read('large')).toBeUndefined();
  expect(pool.stats.bytes).toBeLessThanOrEqual(16 * 1024 * 1024);
});
it('[PLAN-B27] 服务端重新排序查询字段后仍命中同一张卡片，正文与不同阶段键互相独立', () => {
  const target = { nodeId: ids[0]!, detailVersion: '1', kind: 'card' } as const;
  expect(detailKey(example, target)).toBe(
    detailKey(example, { kind: 'card', nodeId: target.nodeId, detailVersion: '1' }),
  );
  expect(detailKey(example, target)).not.toBe(detailKey(example, { ...target, kind: 'body' }));
});
it('[PLAN-B23] 折叠成员任务进度变化不使无关的可见工作详情失效', () => {
  const target = visibleTargets(example, state)[0]!;
  const changed = { ...example, version: { ...example.version, planSeq: 11 } };
  expect(detailKey(changed, target)).toBe(detailKey(example, target));
  expect(
    detailKey({ ...changed, version: { ...changed.version, planId: asPlanId('next') } }, target),
  ).not.toBe(detailKey(example, target));
});
it('[PLAN-B25] [PLAN-B27] 批量去重、失败后仅重试缺失项，取消后丢弃迟到响应', async () => {
  const pool = new DetailPool();
  const targets = visibleTargets(example, state);
  const query = vi.fn<RemoteStudioClient['queryPlanCanvasDetails']>();
  const client = { queryPlanCanvasDetails: query };
  const read = (items: CanvasDetailTarget[], controller = signal) =>
    readDetails(client, example, viewScope(state, false), items, pool, controller.signal);
  const loaded = (target: CanvasDetailTarget) => ({
    kind: 'loaded' as const,
    target,
    version: '1',
    value: { kind: 'card', currentStages: [] } satisfies CanvasDetailValue,
  });
  query.mockResolvedValueOnce(ok(targets.slice(1).map(loaded)));
  expect(await read([...targets, ...targets])).toEqual(new Set([JSON.stringify([ids[0], 'card'])]));
  expect(query.mock.calls[0]?.[1].targets.length).toBe(50);
  query.mockResolvedValueOnce(ok([loaded(targets[0]!)]));
  expect((await read(targets))?.size).toBe(0);
  expect(query.mock.calls[1]?.[1].targets.length).toBe(1);
  pool.retain(new Set());
  const cancel = new AbortController();
  const target = { ...targets[0]!, kind: 'body', nodeId: ids[0]!, detailVersion: '2' } as const;
  query.mockImplementationOnce(async () => {
    cancel.abort();
    return ok([loaded(target)]);
  });
  await read([target], cancel);
  expect(pool.stats.active).toBe(0);
});
it('[PLAN-B23] [PLAN-B24] 移动素材只写展示字段，明确删除才移除未读正文', () => {
  const meta = {
    id: 'asset',
    kind: 'text' as const,
    title: '正文',
    x: 10,
    y: 20,
    width: 300,
    height: 200,
    createdAtMs: 1,
  };
  const before = { ...state, materials: [meta] };
  const write = displayWrite({ ...before, materials: [{ ...meta, x: 50 }] }, 5, before);
  expect(write.state.materials[0]?.x).toBe(50);
  expect(write.upsertMaterials).toEqual([]);
  expect(write.removeMaterialIds).toEqual([]);
  expect(displayWrite(state, 5, before).removeMaterialIds).toEqual(['asset']);
});

it('[PLAN-B17] 全部上游收纳后保留真实进度与首项阻塞', () => {
  const join = projectedJoin({
    progress: { kind: 'blocked', reason: 'waiting', completed: 2, total: 5 },
    firstBlocker: {
      id: ids[1]!,
      title: '等待检查',
      kind: 'work',
      status: 'running',
      ready: false,
      statusLabel: '执行中',
      blockReason: 'waiting',
    },
  });
  expect(join.progressText).toBe('已完成 2/5');
  expect(join.blockSummary).toContain('等待检查');
});

it('[PLAN-B27] 展开读取期间删除成员、推进任务或切换规划，迟到的候选不能提交', () => {
  const cursor = new SummaryCursor(id);
  const before = cursor.begin();
  expect(cursor.commit(before, example)).toBe(true);
  const expansion = cursor.begin();
  expect(cursor.accepts(expansion, example)).toBe(true);
  const current = { ...example, nodeIndex: nodes.slice(1), version: { ...example.version, planSeq: 11 } };
  expect(cursor.commit(cursor.begin(), current)).toBe(true);
  expect(cursor.commit(expansion, example)).toBe(false);
  expect(cursor.commit(cursor.begin(), example)).toBe(false);
  expect(
    cursor.commit(cursor.begin(), { ...current, plan: { ...current.plan, id: asPlanId('other') } }),
  ).toBe(false);
  const newer = { ...current, nodeIndex: current.nodeIndex.map((n) => ({ ...n, detailVersion: '8' })) };
  expect(cursor.commit(cursor.begin(), newer)).toBe(true);
  expect(cursor.commit(cursor.begin(), current)).toBe(false);
});

it('[PLAN-B23] 慢摘要期间的连续通知合并为一轮后续读取', async () => {
  let release: () => void = () => {};
  const first = new Promise<void>((r) => {
    release = r;
  });
  const load = vi.fn(async () => {
    await first;
  });
  const refresh = coalesceRefresh(load);
  const pending = refresh();
  for (let i = 0; i < 100; i++) void refresh();
  expect(load).toHaveBeenCalledTimes(1);
  release();
  await pending;
  expect(load).toHaveBeenCalledTimes(2);
});

it('[PLAN-B24] 正文成功、阶段及相邻卡片失败，只重试指定区域', async () => {
  const pool = new DetailPool();
  const card = visibleTargets(example, state)[0]!;
  const body = { ...card, nodeId: ids[0]!, kind: 'body', detailVersion: '1' } as const;
  const stages = { ...body, kind: 'stages' } as const;
  const other = { ...body, nodeId: ids[1]! };
  const query = vi.fn<RemoteStudioClient['queryPlanCanvasDetails']>();
  const load = (targets: CanvasDetailTarget[]) =>
    readDetails(
      { queryPlanCanvasDetails: query },
      example,
      viewScope(state, false),
      targets,
      pool,
      signal.signal,
    );
  query.mockResolvedValueOnce(
    ok([{ kind: 'loaded', target: body, version: '1', value: { kind: 'body', goal: '已加载' } }]),
  );
  expect(await load([body, stages, other])).toEqual(new Set([keyOf(stages), keyOf(other)]));
  query.mockResolvedValueOnce(
    ok([{ kind: 'loaded', target: stages, version: '1', value: { kind: 'stages', stages: [] } }]),
  );
  expect(await load([stages])).toEqual(new Set());
  expect(query.mock.calls[1]?.[1].targets).toEqual([stages]);
  expect(pool.read(detailKey(example, body))).toMatchObject({ goal: '已加载' });
  expect(pool.read(detailKey(example, other))).toBeUndefined();
});

it('[PLAN-B27] 二十轮切换组后只有可见卡片详情保持活跃', () => {
  const pool = new DetailPool();
  const value = { kind: 'card', currentStages: [] } as const;
  const keep = new Set(ids.slice(0, 33).map(String));
  for (const k of keep) pool.put(k, value);
  for (let i = 0; i < 20; i++) {
    const start = 50 + (i % 5) * 90;
    const members = ids.slice(start, start + 90);
    for (const m of members) pool.put(m, value);
    expect(pool.stats.active).toBe(123);
    pool.retain(keep);
    expect(pool.stats.active).toBe(33);
    expect(pool.stats.idle).toBeLessThanOrEqual(120);
    expect(pool.stats.bytes).toBeLessThanOrEqual(16 * 1024 * 1024);
  }
});
