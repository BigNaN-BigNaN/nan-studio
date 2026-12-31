import { RemoteStudioClient } from '@nan-studio/client';
import {
  asPlanNodeId,
  createEmptyCanvasSidecar,
  err,
  makeError,
  ok,
  type RunId,
  type TurnId,
} from '@nan-studio/protocol';
import { describe, expect, it, vi } from 'vitest';
import { parseMarkdownChecklist } from '../../conversation/MarkdownView.js';
import { editGroups } from '../layout/canvasGroups.js';
import {
  cachedMaterialText,
  changeMaterialBody,
  fetchMaterialBlobText,
  fullText,
  materialSidecarChange,
} from '../materials/materialContent.js';
import type { DisplaySidecar as PlanCanvasSidecarState } from './canvasSidecarStore.js';
import { addMaterialInSidecar, mergeSidecarStatesOnConflict } from './canvasSidecarStore.js';
import {
  applyCanvasDrag,
  migrateCanvasPositions,
  SidecarSaveQueue,
  sidecarEdit,
} from './sidecarSaveQueue.js';

const original = '- [ ] 今天\n- [ ] 明天';
function legacyClient(options: ConstructorParameters<typeof RemoteStudioClient>[0]) {
  const client = new RemoteStudioClient(options);
  Object.defineProperties(client, {
    getPlanCanvasDisplaySnapshot: { value: undefined },
    savePlanCanvasDisplaySnapshot: { value: undefined },
  });
  return client;
}
const originalState = addMaterialInSidecar(createEmptyCanvasSidecar(), {
  id: 'm',
  x: 20,
  y: 40,
  draft: {
    title: '轮次',
    createdAtMs: 1,
    source: {
      kind: 'turn',
      runId: 'run_1' as RunId,
      turnId: 'turn_1' as TurnId,
      turnIndex: 0,
      snapshotHash: 'a'.repeat(64),
    },
    snapshot: { kind: 'turn', assistantText: original, userPrompt: '安排', partCount: 1, truncated: false },
  },
});
const text = (s: PlanCanvasSidecarState) => fullText(s.materials.filter((m) => 'snapshot' in m)[0]!);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

const state = { ...originalState, materials: originalState.materials.filter((m) => 'snapshot' in m) };
function setup() {
  const client = legacyClient({ baseUrl: 'http://localhost' });
  const adapter = client as Required<import('./canvasSidecarStore.js').PlanCanvasSidecarClient>;
  const save = vi.spyOn(adapter, 'savePlanCanvasSidecarSnapshot');
  const report = vi.fn();
  const publish = vi.fn<(state: PlanCanvasSidecarState) => void>();
  const queue = new SidecarSaveQueue({
    client,
    planId: 'p',
    initial: Promise.resolve({ state, revision: 1 }),
    publish,
    report,
  });
  function check(source: string, index: number) {
    return materialSidecarChange(client, 'm', {
      edit: { kind: 'check', source, item: parseMarkdownChecklist(source)[index]!, checked: true },
    });
  }
  return { client, queue, save, report, publish, check };
}

describe('素材清单保存队列', () => {
  it('[PLAN-B20] 正文缓存淘汰后使用当前卡片已加载的全文完成勾选', async () => {
    const { client } = setup();
    const source = `${original}\n${'完整正文'.repeat(4000)}`;
    const originalRef = { sha256: 'c'.repeat(64), mime: 'text/plain', size: 1 };
    const editedRef = { ...originalRef, sha256: 'd'.repeat(64) };
    const material = state.materials.filter((m) => 'snapshot' in m)[0]!;
    if (material.snapshot.kind !== 'turn') throw Error('fixture');
    const withBlob = {
      ...state,
      materials: [{ ...material, snapshot: { ...material.snapshot, fullContent: originalRef } }],
    };
    const fetch = vi.spyOn(client, 'fetchBlob').mockImplementation(async (sha) =>
      ok({
        bytes: new TextEncoder().encode(sha === originalRef.sha256 ? source : sha),
        mime: 'text/plain',
      }),
    );
    const upload = vi.spyOn(client, 'uploadBlob').mockResolvedValue(ok(editedRef));
    const rendered = await fetchMaterialBlobText(client, originalRef.sha256);
    for (let index = 0; index < 41; index++) {
      await fetchMaterialBlobText(client, index.toString(16).padStart(64, '0'));
    }
    expect(cachedMaterialText(withBlob.materials[0]!)).toBeUndefined();
    const change = materialSidecarChange(client, material.id, {
      edit: {
        kind: 'check',
        source: rendered,
        sourceBlobSha: originalRef.sha256,
        item: parseMarkdownChecklist(rendered)[0]!,
        checked: true,
      },
    });
    const expected = source.replace('- [ ] 今天', '- [x] 今天');
    expect(text(change.project(withBlob))).toBe(expected);
    const saved = await change.prepare!(withBlob);
    expect(saved.materials.filter((m) => 'snapshot' in m)[0]?.snapshot).toMatchObject({
      fullContent: originalRef,
      editedBody: { kind: 'blob', ref: editedRef },
    });
    expect(new TextDecoder().decode(upload.mock.calls[0]![0])).toBe(expected);
    expect(fetch).toHaveBeenCalledTimes(42);
  });

  it('[PLAN-B19] 无本地写入时重新读取另一客户端已保存的正文', async () => {
    const { client, queue, save } = setup();
    const remote = {
      ...state,
      materials: [changeMaterialBody(state.materials[0]!, { kind: 'text', text: '远端正文' })],
    };
    const get = vi
      .spyOn(client, 'getPlanCanvasSidecarSnapshot')
      .mockResolvedValue(ok({ state: remote, revision: 2 }));
    expect(await queue.reload({ requireSaved: true })).toEqual({ state: remote, revision: 2 });
    expect(save).not.toHaveBeenCalled();
    expect(get).toHaveBeenCalledOnce();
  });

  it.each([true, false])('[PLAN-B20] 首次保存成功或失败（%s）时重放下一次勾选', async (firstSucceeds) => {
    const { queue, save, report, publish, check } = setup();
    const started = deferred<void>();
    const firstResponse =
      deferred<
        Awaited<
          ReturnType<
            Required<
              import('./canvasSidecarStore.js').PlanCanvasSidecarClient
            >['savePlanCanvasSidecarSnapshot']
          >
        >
      >();
    save
      .mockImplementationOnce(() => {
        started.resolve();
        return firstResponse.promise;
      })
      .mockImplementation(async (_id, next) => ok({ state: next, revision: 3 }));
    const firstChange = check(original, 0);
    const first = queue.enqueue(firstChange);
    const drained = queue.flush();
    await started.promise;
    const second = queue.enqueue(check(text(firstChange.project(state)), 1));
    const sent = save.mock.calls[0]![1];
    firstResponse.resolve(
      firstSucceeds
        ? ok({ state: sent, revision: 2 })
        : err(makeError('INVALID_COMMAND_PAYLOAD', '写入失败')),
    );
    expect(await first).toBe(firstSucceeds);
    expect(await second).toBe(true);
    await drained;
    const expected = firstSucceeds ? '- [x] 今天\n- [x] 明天' : '- [ ] 今天\n- [x] 明天';
    expect(publish.mock.calls.slice(1).map(([next]) => text(next))).toEqual([expected, expected]);
    expect(report).toHaveBeenCalledTimes(firstSucceeds ? 0 : 1);
    expect(fullText(save.mock.calls[1]![1].materials.filter((m) => 'snapshot' in m)[0]!, 'original')).toBe(
      original,
    );
  });

  it('[PLAN-B20] 远端正文更新和本地移卡在冲突后同时保留', async () => {
    const { client, queue, save } = setup();
    const material = state.materials.filter((m) => 'snapshot' in m)[0]!;
    const remote = {
      ...state,
      materials: [changeMaterialBody(material, { kind: 'text', text: '远端正文' })],
    };
    const local = { ...state, materials: [{ ...material, x: 400 }] };
    vi.spyOn(
      client as Required<import('./canvasSidecarStore.js').PlanCanvasSidecarClient>,
      'getPlanCanvasSidecarSnapshot',
    ).mockResolvedValue(ok({ state: remote, revision: 2 }));
    save
      .mockResolvedValueOnce(
        err(makeError('INVALID_STATE_TRANSITION', '版本冲突', { reason: 'sidecar_revision_conflict' })),
      )
      .mockImplementation(async (_id, next) => ok({ state: next, revision: 3 }));
    const result = queue.enqueue({
      project: (latest) => mergeSidecarStatesOnConflict({ base: state, local, remote: latest }),
    });
    await queue.flush();
    expect(await result).toBe(true);
    expect(save.mock.calls[1]![1].materials[0]?.x).toBe(400);
    expect(text(save.mock.calls[1]![1])).toBe('远端正文');
  });

  it('[PLAN-B20] 远端勾选另一项时按位置重放本地意图', async () => {
    const { client, queue, save, check } = setup();
    const remote = check(original, 0).project(state);
    vi.spyOn(
      client as Required<import('./canvasSidecarStore.js').PlanCanvasSidecarClient>,
      'getPlanCanvasSidecarSnapshot',
    ).mockResolvedValue(ok({ state: remote, revision: 2 }));
    save
      .mockResolvedValueOnce(
        err(makeError('INVALID_STATE_TRANSITION', '版本冲突', { reason: 'sidecar_revision_conflict' })),
      )
      .mockImplementation(async (_id, next) => ok({ state: next, revision: 3 }));
    const result = queue.enqueue(check(original, 1));
    await queue.flush();
    expect(await result).toBe(true);
    expect(text(save.mock.calls[1]![1])).toBe('- [x] 今天\n- [x] 明天');
  });
});

describe('canvas display persistence', () => {
  it('[PLAN-B09] [PLAN-B10] migrates only valid, missing positions and clears only coordinates on reset', () => {
    const remote = { ...state, workOverrides: { a: { position: { x: 4, y: 8 } }, b: { collapsed: true } } };
    const local = migrateCanvasPositions(
      remote,
      { a: { x: 1, y: 2 }, b: { x: -2, y: 5 }, orphan: { x: 3, y: 3 }, broken: { x: NaN, y: 2 } },
      new Set(['a', 'b', 'broken']),
    );
    expect(local.workOverrides).toEqual({
      a: { position: { x: 4, y: 8 } },
      b: { collapsed: true, position: { x: -2, y: 5 } },
    });
    const reset = { ...local, workOverrides: { b: { collapsed: true } } };
    const latest = { ...local, workOverrides: { b: { ...local.workOverrides['b'], height: 123 } } };
    expect(mergeSidecarStatesOnConflict({ base: local, local: reset, remote: latest }).workOverrides).toEqual(
      { b: { collapsed: true, height: 123 } },
    );
  });
  it('[PLAN-B23] preserves independent fields during conflict replay', () => {
    const remote = {
      ...state,
      workOverrides: { a: { width: 422, bodyExpanded: true } },
      groupOverrides: { g: { collapsed: true } },
    };
    const local = {
      ...state,
      workOverrides: { a: { collapsed: true, stagesOpen: false } },
      viewport: { x: -99, y: 3, zoom: 0.6 },
    };
    const merged = mergeSidecarStatesOnConflict({ base: state, local, remote });
    expect(merged.workOverrides['a']).toEqual({
      collapsed: true,
      stagesOpen: false,
      width: 422,
      bodyExpanded: true,
    });
    expect(merged.viewport).toEqual(local.viewport);
    expect(merged.groupOverrides).toEqual(remote.groupOverrides);
  });
  it('[PLAN-B23] [PLAN-B10] coalesces rapid movements and flushes on leave', async () => {
    vi.useFakeTimers();
    try {
      const { queue, save } = setup();
      save.mockImplementation(async (_id, next) => ok({ state: next, revision: 2 }));
      const move = (x: number) => queue.move({ x, y: 0, zoom: 1 });
      for (let x = 0; x < 20; x++) move(x);
      await vi.advanceTimersByTimeAsync(299);
      expect(save).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(save).toHaveBeenCalledTimes(1);
      expect(save.mock.calls[0]?.[1].viewport?.x).toBe(19);
      move(20);
      move(21);
      await queue.leave();
      await vi.advanceTimersByTimeAsync(500);
      expect(save).toHaveBeenCalledTimes(2);
      expect(save.mock.calls[1]?.[1].viewport?.x).toBe(21);
    } finally {
      vi.useRealTimers();
    }
  });
  it('[PLAN-B23] retains failed preferences and retries with subsequent edits', async () => {
    const { queue, save, publish } = setup();
    save
      .mockResolvedValueOnce(err(makeError('INVALID_COMMAND_PAYLOAD', 'offline')))
      .mockImplementation(async (_id, next) => ok({ state: next, revision: 2 }));
    const viewport = { x: 1, y: 10, zoom: 0.6 };
    void queue.enqueue({ displayOnly: true, project: (prev) => ({ ...prev, viewport }) });
    expect(await queue.flush()).toBeNull();
    expect(publish.mock.calls.at(-1)?.[0].viewport).toEqual(viewport);
    expect(save).toHaveBeenCalledTimes(1);
    void queue.enqueue({
      displayOnly: true,
      project: (prev) => ({ ...prev, workOverrides: { w: { collapsed: true } } }),
    });
    expect((await queue.flush())?.state).toMatchObject({
      viewport,
      workOverrides: { w: { collapsed: true } },
    });
  });
});

it('[PLAN-B23] keeps new content after a network failure and drops only what the server refuses', async () => {
  vi.useFakeTimers();
  try {
    const { queue, save, publish } = setup();
    const moved = { ...state, materials: state.materials.map((m) => ({ ...m, title: '改名' })) };
    const title = () => publish.mock.calls.at(-1)?.[0].materials[0]?.title;
    save
      .mockResolvedValueOnce(err(makeError('STORE_UNAVAILABLE', 'offline')))
      .mockImplementation(async (_id, next) => ok({ state: next, revision: 2 }));
    void queue.enqueue(sidecarEdit(state, moved));
    expect(await queue.flush()).toBeNull();
    expect(title()).toBe('改名');
    // The retry needs no further edit.
    await vi.advanceTimersByTimeAsync(5000);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1]?.[1].materials[0]?.title).toBe('改名');

    save.mockResolvedValue(err(makeError('INVALID_COMMAND_PAYLOAD', 'refused')));
    void queue.enqueue(
      sidecarEdit(moved, { ...moved, materials: moved.materials.map((m) => ({ ...m, title: '被拒绝' })) }),
    );
    expect(await queue.flush()).toBeNull();
    expect(title()).toBe('改名');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(save).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

it('[PLAN-B23] [PLAN-B09] replays unconfirmed movement after page exit and scopes it to one plan', async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
      removeItem: (k: string) => storage.delete(k),
    },
  });
  try {
    const { queue, client, save } = setup();
    const viewport = { x: 23, y: -17, zoom: 0.8 };
    save
      .mockResolvedValueOnce(err(makeError('INVALID_COMMAND_PAYLOAD', 'offline')))
      .mockImplementation(async (_id, next) => ok({ state: next, revision: 4 }));
    queue.move(viewport);
    await queue.leave();
    const restore = (planId: string) => {
      const publish = vi.fn<(state: PlanCanvasSidecarState) => void>();
      const next = new SidecarSaveQueue({
        client,
        planId,
        publish,
        report: vi.fn(),
        initial: Promise.resolve({ state: { ...state, workOverrides: { a: { width: 420 } } }, revision: 3 }),
      });
      return next;
    };
    const other = restore('other');
    expect((await other.flush())?.state.viewport).toBeUndefined();
    const reopened = restore('p');
    expect((await reopened.flush())?.state).toMatchObject({ viewport, workOverrides: { a: { width: 420 } } });
    expect(save).toHaveBeenCalledTimes(2);
    expect((await restore('p').flush())?.state.viewport).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('[PLAN-B09] [PLAN-B10] removes legacy coordinates only after confirmation and keeps reset positions empty', async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
      removeItem: (k: string) => storage.delete(k),
    },
  });
  const key = 'nan-studio:canvas-pos:migration';
  storage.set(key, JSON.stringify({ w: { x: 1, y: 3 } }));
  try {
    const { client, save } = setup();
    const restore = () =>
      new SidecarSaveQueue({
        planId: 'migration',
        nodeIds: new Set(['w']),
        client,
        initial: Promise.resolve({ state, revision: 1 }),
        publish: vi.fn(),
        report: vi.fn(),
      });
    save
      .mockResolvedValueOnce(err(makeError('INVALID_COMMAND_PAYLOAD', 'offline')))
      .mockImplementation(async (_id, next) => ok({ state: next, revision: 2 }));
    const q = restore();
    expect(await q.flush()).toBeNull();
    expect(storage.has(key)).toBe(true);
    expect((await q.flush())?.state.workOverrides['w']?.position).toEqual({ x: 1, y: 3 });
    expect(storage.has(key)).toBe(false);
    expect((await restore().flush())?.state.workOverrides['w']).toBeUndefined();
    expect(save).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('[PLAN-B23] [PLAN-B24] keeps the latest field edits without restoring deleted material', () => {
  const local = {
    ...state,
    workOverrides: { n: { collapsed: true, stagesOpen: true, stageHistoryOpen: true, bodyExpanded: true } },
    materialOverrides: { m: { collapsed: true } },
  };
  const remote = {
    ...state,
    materials: [],
    workOverrides: { n: { width: 420, height: 260 } },
    groupOverrides: { g: { collapsed: true } },
  };
  const result = mergeSidecarStatesOnConflict({ base: state, local, remote });
  expect(result.materials).toEqual([]);
  expect(result.materialOverrides?.['m']).toBeUndefined();
  expect(result.workOverrides['n']).toEqual({ ...local.workOverrides.n, ...remote.workOverrides.n });
  expect(result.groupOverrides).toEqual(remote.groupOverrides);
});

it('[PLAN-B09] [PLAN-B10] [PLAN-B23] keeps automatic neighbors fixed when a sibling moves and folds', async () => {
  const { queue, save } = setup();
  const root = { x: 36, y: 46 };
  const work = { x: 380, y: 87 };
  queue.rememberLayout(state, { root, w: { x: 342, y: 36 } });
  void queue.enqueue({
    displayOnly: true,
    project: (prev) => ({
      ...prev,
      workOverrides: { ...prev.workOverrides, w: { position: work, collapsed: true } },
    }),
  });
  queue.move({ x: 310, y: 141, zoom: 0.86 });
  save.mockImplementation(async (_id, next) => ok({ state: next, revision: 2 }));
  const saved = await queue.leave();
  expect(save).toHaveBeenCalledTimes(1);
  expect(saved?.state.workOverrides).toMatchObject({
    root: { position: root },
    w: { position: work, collapsed: true },
  });
  const fresh = { ...state, workOverrides: { root: { position: { x: -80, y: 20 } }, w: { width: 416 } } };
  expect(migrateCanvasPositions(fresh, { root, w: work }, new Set(['root', 'w'])).workOverrides).toEqual({
    root: { position: { x: -80, y: 20 } },
    w: { width: 416, position: work },
  });
});

it('[PLAN-B10] [PLAN-B23] UX-04 失败卡只修正自动位置，保存冲突时保留另一端的手拖位置', async () => {
  const { client, queue, save } = setup();
  const draft = queue.rememberLayout(state, { fork: { x: 36, y: -105 } });
  const moved = { fork: { x: 36, y: -198 } };
  const corrected = queue.rememberLayout(draft, moved, 'failure');
  expect(corrected.workOverrides['fork']?.position).toEqual({ ...moved.fork, automatic: true });
  const manual = { x: 420, y: -40 };
  const remote = applyCanvasDrag(draft, {
    positions: { fork: manual },
    materials: new Map(),
    annotations: new Map(),
  });
  expect(queue.rememberLayout(remote, moved, 'failure')).toBe(remote);
  vi.spyOn(
    client as Required<import('./canvasSidecarStore.js').PlanCanvasSidecarClient>,
    'getPlanCanvasSidecarSnapshot',
  ).mockResolvedValue(ok({ state: remote, revision: 2 }));
  save
    .mockResolvedValueOnce(
      err(makeError('INVALID_STATE_TRANSITION', 'conflict', { reason: 'sidecar_revision_conflict' })),
    )
    .mockImplementation(async (_id, next) => ok({ state: next, revision: 3 }));
  expect((await queue.flush())?.state.workOverrides['fork']?.position).toEqual(manual);
  expect(save).toHaveBeenCalledTimes(2);
});

describe('canvas drag durability', () => {
  const annotation = { id: 'area', x: 7, y: 9, width: 180, height: 90, color: 'blue' };
  const base = { ...state, annotations: [annotation] };
  const position = { x: 520, y: -120 };
  const pos = { x: 125, y: 40 };
  const drag = (mixed: boolean) =>
    applyCanvasDrag(base, {
      positions: { w: position },
      materials: new Map([['m', pos]]),
      annotations: mixed ? new Map([['area', { x: 112, y: 9 }]]) : new Map(),
    });

  it.each([false, true])(
    '[PLAN-B10] [PLAN-B23] leave before debounce and recover plan and material drags after failed save (mixed %s)',
    async (mixed) => {
      const cache = new Map<string, string>();
      vi.stubGlobal('window', {
        localStorage: {
          getItem: (k: string) => cache.get(k) ?? null,
          setItem: (k: string, v: string) => cache.set(k, v),
          removeItem: (k: string) => cache.delete(k),
        },
      });
      try {
        const { client, save } = setup();
        const open = (initial: PlanCanvasSidecarState) =>
          new SidecarSaveQueue({
            client,
            planId: 'drag',
            initial: Promise.resolve({ state: initial, revision: 1 }),
            publish: vi.fn(),
            report: vi.fn(),
          });
        const queue = open(base);
        await queue.flush();
        const local = drag(mixed);
        if (!mixed) expect(local.annotations).toBe(base.annotations);
        const first =
          deferred<
            Awaited<
              ReturnType<
                Required<
                  import('./canvasSidecarStore.js').PlanCanvasSidecarClient
                >['savePlanCanvasSidecarSnapshot']
              >
            >
          >();
        save
          .mockReturnValueOnce(first.promise)
          .mockImplementation(async (_id, next) => ok({ state: next, revision: 2 }));
        void queue.enqueue(sidecarEdit(base, local));
        queue.schedule();
        const leaving = queue.leave();
        const remote = {
          ...base,
          materials: [{ ...state.materials[0]!, title: 'server', y: 240 }],
          annotations: [{ ...annotation, label: 'server' }],
        };
        const reloaded = open(remote);
        const restored = await reloaded.flush();
        expect(restored?.state.workOverrides['w']?.position).toEqual(position);
        expect(restored?.state.materials[0]).toMatchObject({ ...pos, title: 'server' });
        expect(restored?.state.annotations?.[0]).toMatchObject({ x: mixed ? 112 : 7, label: 'server' });
        first.resolve(err(makeError('INVALID_COMMAND_PAYLOAD', 'offline')));
        expect(await leaving).toBeNull();
        expect((await queue.flush())?.state.workOverrides['w']?.position).toEqual(position);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it('[PLAN-B23] keeps the trailing timer when an earlier write returns', async () => {
    vi.useFakeTimers();
    try {
      const { queue, save } = setup();
      const first =
        deferred<
          Awaited<
            ReturnType<
              Required<
                import('./canvasSidecarStore.js').PlanCanvasSidecarClient
              >['savePlanCanvasSidecarSnapshot']
            >
          >
        >();
      save
        .mockReturnValueOnce(first.promise)
        .mockImplementation(async (_id, next) => ok({ state: next, revision: 3 }));
      queue.move({ x: 1, y: 0, zoom: 1 });
      await vi.advanceTimersByTimeAsync(300);
      queue.move({ x: 2, y: 0, zoom: 1 });
      await vi.advanceTimersByTimeAsync(220);
      first.resolve(ok({ state: save.mock.calls[0]![1], revision: 2 }));
      await vi.advanceTimersByTimeAsync(49);
      queue.move({ x: 3, y: 0, zoom: 1 });
      await vi.advanceTimersByTimeAsync(299);
      expect(save).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(save).toHaveBeenCalledTimes(2);
      expect(save.mock.calls[1]?.[1].viewport?.x).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('[PLAN-B23] [PLAN-B10] replays the entire material point against a concurrent vertical move', async () => {
    const { client, queue, save } = setup();
    const remote = { ...base, materials: [{ ...base.materials[0]!, title: 'remote', y: 200 }] };
    vi.spyOn(
      client as Required<import('./canvasSidecarStore.js').PlanCanvasSidecarClient>,
      'getPlanCanvasSidecarSnapshot',
    ).mockResolvedValue(ok({ state: remote, revision: 2 }));
    save
      .mockResolvedValueOnce(
        err(makeError('INVALID_STATE_TRANSITION', 'conflict', { reason: 'sidecar_revision_conflict' })),
      )
      .mockImplementation(async (_id, next) => ok({ state: next, revision: 3 }));
    void queue.enqueue(sidecarEdit(base, drag(false)));
    const saved = await queue.flush();
    expect(save).toHaveBeenCalledTimes(2);
    expect(saved?.state.materials[0]).toMatchObject({ ...pos, title: 'remote' });
  });
});

it('[PLAN-B23] [PLAN-B25] 版本冲突后并存两端新组，保存失败仍保留折叠态与重命名并可重试', async () => {
  const { client, queue, save, publish } = setup();
  const create = (keys: string[]) =>
    editGroups(state, new Map(), { kind: 'create', ids: keys.map(asPlanNodeId) });
  const local = create(['A', 'B']);
  const remote = create(['C', 'D']);
  const group = local.groups?.[0];
  if (!group) throw Error('建组失败');
  vi.spyOn(
    client as Required<import('./canvasSidecarStore.js').PlanCanvasSidecarClient>,
    'getPlanCanvasSidecarSnapshot',
  ).mockResolvedValue(ok({ state: remote, revision: 2 }));
  save
    .mockResolvedValueOnce(
      err(makeError('INVALID_STATE_TRANSITION', '版本冲突', { reason: 'sidecar_revision_conflict' })),
    )
    .mockImplementationOnce(async (_, next) => ok({ state: next, revision: 3 }))
    .mockResolvedValueOnce(err(makeError('INVALID_COMMAND_PAYLOAD', 'offline')))
    .mockImplementation(async (_, next) => ok({ state: next, revision: 4 }));
  const created = queue.enqueue(sidecarEdit(state, local));
  await queue.flush();
  expect(await created).toBe(true);
  const merged = save.mock.calls[1]?.[1];
  expect(merged?.groups).toHaveLength(2);
  if (!merged) throw Error('缺少重放快照');
  const renamed = editGroups(merged, new Map(), { kind: 'rename', group, name: '远程核对' });
  const edit = queue.enqueue(sidecarEdit(merged, renamed));
  await queue.flush();
  expect(await edit).toBe(false);
  const optimistic = publish.mock.calls.at(-1)?.[0];
  expect(optimistic?.groups?.find((g) => g.id === group.id)?.name).toBe('远程核对');
  queue.move({ x: 10, y: 15, zoom: 1 });
  await queue.flush();
  const saved = save.mock.calls.at(-1)?.[1];
  expect(saved?.groups).toEqual(renamed.groups);
  expect(saved?.groupOverrides?.[group.id]?.collapsed).toBe(true);
});
