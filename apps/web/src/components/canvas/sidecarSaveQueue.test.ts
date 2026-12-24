import { RemoteStudioClient } from '@nan-studio/client';
import {
  createEmptyCanvasSidecar,
  err,
  makeError,
  ok,
  type PlanCanvasSidecarState,
  type RunId,
  type TurnId,
} from '@nan-studio/protocol';
import { describe, expect, it, vi } from 'vitest';
import { parseMarkdownChecklist } from '../conversation/MarkdownView.js';
import { addMaterialInSidecar, mergeSidecarStatesOnConflict } from './canvasSidecarStore.js';
import {
  cachedMaterialText,
  changeMaterialBody,
  fetchMaterialBlobText,
  fullText,
  materialSidecarChange,
} from './materialContent.js';
import { SidecarSaveQueue } from './sidecarSaveQueue.js';

const original = '- [ ] 今天\n- [ ] 明天';
const state = addMaterialInSidecar(createEmptyCanvasSidecar(), {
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
const text = (s: PlanCanvasSidecarState) => fullText(s.materials[0]!);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

function setup() {
  const client = new RemoteStudioClient({ baseUrl: 'http://localhost' });
  const save = vi.spyOn(client, 'savePlanCanvasSidecarSnapshot');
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
    const material = state.materials[0]!;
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
    expect(saved.materials[0]?.snapshot).toMatchObject({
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
      deferred<Awaited<ReturnType<RemoteStudioClient['savePlanCanvasSidecarSnapshot']>>>();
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
    expect(fullText(save.mock.calls[1]![1].materials[0]!, 'original')).toBe(original);
  });

  it('[PLAN-B20] 远端正文更新和本地移卡在冲突后同时保留', async () => {
    const { client, queue, save } = setup();
    const material = state.materials[0]!;
    const remote = {
      ...state,
      materials: [changeMaterialBody(material, { kind: 'text', text: '远端正文' })],
    };
    const local = { ...state, materials: [{ ...material, x: 400 }] };
    vi.spyOn(client, 'getPlanCanvasSidecarSnapshot').mockResolvedValue(ok({ state: remote, revision: 2 }));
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
    vi.spyOn(client, 'getPlanCanvasSidecarSnapshot').mockResolvedValue(ok({ state: remote, revision: 2 }));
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
