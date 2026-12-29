import { asPlanId } from '@nan-studio/protocol';
import { describe, expect, it, vi } from 'vitest';
import { applySelfHostTemplate, type DogfoodTemplateSpec } from './self-host.js';

const planId = asPlanId('draft');
const template: Pick<DogfoodTemplateSpec, 'branches' | 'join'> = {
  branches: [
    { kind: 'work', key: 'first', title: '一', draft: true },
    { kind: 'work', key: 'second', title: '二', draft: true },
    { kind: 'wait', key: 'hold', title: '确认', waitReason: '需要确认', blocksKey: 'second', draft: false },
  ],
  join: { title: '汇合', goal: '核对', dependsOnKeys: ['first', 'second'], draft: true },
};
const receipt = (seq: number) => ({
  ok: true,
  value: { streamId: 'plan:draft', fromSeq: seq, toSeq: seq + 1 },
});
const added = (seq: number, id: string) => ({ type: 'plan.branch_added', seq, payload: { node: { id } } });
const events = (...value: ReturnType<typeof added>[]) => ({ ok: true, value });

describe('[PLAN-P18] 自举模板', () => {
  it('只使用本次写入范围内的节点连接等待和汇合', async () => {
    const dispatch = vi
      .fn()
      .mockResolvedValueOnce(receipt(3))
      .mockResolvedValueOnce(receipt(6))
      .mockResolvedValueOnce(receipt(9))
      .mockResolvedValueOnce(receipt(12));
    const getStreamEvents = vi
      .fn()
      .mockResolvedValueOnce(events(added(2, 'old'), added(4, 'one'), added(5, 'other')))
      .mockResolvedValueOnce(events(added(6, 'two'), added(8, 'other')))
      .mockResolvedValueOnce(events(added(10, 'wait')));
    const result = await applySelfHostTemplate(
      { dispatch, getStreamEvents },
      planId,
      undefined,
      template,
      undefined,
    );
    expect(result).toEqual({ ok: true, value: planId });
    expect(getStreamEvents.mock.calls).toEqual([
      ['plan:draft', 2],
      ['plan:draft', 5],
      ['plan:draft', 8],
    ]);
    expect(dispatch.mock.calls[2]?.[0]).toMatchObject({ kind: 'wait', blocks: ['two'] });
    expect(dispatch.mock.calls[3]?.[0]).toMatchObject({ type: 'plan.join_add', dependsOn: ['one', 'two'] });
  });
  it('写入回执没有对应的新增事件时保留已有节点并停止', async () => {
    const dispatch = vi.fn().mockResolvedValue(receipt(3));
    const getStreamEvents = vi.fn().mockResolvedValue(events(added(5, 'other')));
    const result = await applySelfHostTemplate(
      { dispatch, getStreamEvents },
      planId,
      undefined,
      template,
      undefined,
    );
    expect(result).toMatchObject({ ok: false, error: { code: 'STALE_VIEW' } });
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
  it('第二次写入失败后不再创建等待和汇合', async () => {
    const failed = { ok: false, error: { code: 'FORBIDDEN', message: '不能写入' } };
    const dispatch = vi.fn().mockResolvedValueOnce(receipt(3)).mockResolvedValueOnce(failed);
    const getStreamEvents = vi.fn().mockResolvedValue(events(added(3, 'one')));
    expect(
      await applySelfHostTemplate({ dispatch, getStreamEvents }, planId, undefined, template, undefined),
    ).toEqual(failed);
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(getStreamEvents).toHaveBeenCalledTimes(1);
  });
});
