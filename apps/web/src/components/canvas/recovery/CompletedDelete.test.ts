import { asPlanId, asPlanNodeId, type CompletedNodeDeletePreview } from '@nan-studio/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CanvasNode } from '../display/canvasDisplayTypes.js';
import { CompletedDeleteDialog, completedDeleteItem } from './CompletedDelete.js';

const planId = asPlanId('p');
const node = {
  id: asPlanNodeId('join'),
  kind: 'join',
  title: '交付检查',
  status: 'completed',
  draft: false,
  dependsOn: [],
} satisfies CanvasNode;
const preview = {
  planId,
  planNodeId: node.id,
  expectedSeq: 42,
  downstreamCount: 3,
  status: 'allowed',
  message: '',
} satisfies CompletedNodeDeletePreview;

describe('[PLAN-P15] 删除已完成节点', () => {
  it('根节点、草稿和未完成节点没有入口', () => {
    const client = { previewCompletedNodeDelete: vi.fn() };
    for (const target of [
      { ...node, kind: 'root' },
      { ...node, draft: true },
      { ...node, status: 'running' },
      { ...node, status: 'failed' },
      { ...node, status: 'cancelled' },
    ] as const) {
      expect(completedDeleteItem(client, planId, target, vi.fn())).toBeUndefined();
    }
    expect(client.previewCompletedNodeDelete).not.toHaveBeenCalled();
  });
  it.each([
    ['active', '下游正在执行'],
    ['shared', '其他分支共享下游'],
    ['ineligible', '节点已变化'],
  ] as const)('预检 %s 时禁用并显示原因', async (status, message) => {
    const open = vi.fn();
    const item = completedDeleteItem(
      { previewCompletedNodeDelete: async () => ({ ok: true, value: { ...preview, status, message } }) },
      planId,
      node,
      open,
    );
    expect(item?.disabled).toBe(true);
    const resolved = await item?.resolveItem?.();
    expect(resolved).toMatchObject({ disabled: true, disabledReason: message });
    await resolved?.onSelect();
    expect(open).not.toHaveBeenCalled();
  });
  it('预检允许后只打开对应版本的二次确认', async () => {
    const open = vi.fn();
    const item = completedDeleteItem(
      { previewCompletedNodeDelete: async () => ({ ok: true, value: preview }) },
      planId,
      node,
      open,
    );
    const resolved = await item?.resolveItem?.();
    expect(resolved?.danger).toBe(true);
    expect(resolved?.disabled).toBeFalsy();
    expect(open).not.toHaveBeenCalled();
    await resolved?.onSelect();
    expect(open).toHaveBeenCalledWith({ preview, title: node.title });
  });
  it('按预检计数展示删除范围，叶节点不显示下游数', () => {
    const render = (downstreamCount: number) =>
      renderToStaticMarkup(
        createElement(CompletedDeleteDialog, {
          target: { title: node.title, preview: { ...preview, downstreamCount } },
          cancel: vi.fn(),
          confirm: vi.fn(),
        }),
      );
    expect(render(3)).toContain('及其 3 个下游节点');
    expect(render(0)).not.toContain('下游');
    expect(render(0)).toContain('确认删除');
  });

  it('[WISH-A07] 已暂停和已停止的许愿节点在右键菜单提供删除入口，运行中与草稿不提供', async () => {
    const baseWishPreview = {
      name: '优化许愿',
      captain: '队长',
      resources: 2,
      progress: 1,
      limit: 10,
      elapsedMs: 1000,
      since: null,
      deliveries: 0,
      minutes: 60,
      latest: '已暂停',
    };
    const makePreviewWish = (
      phase: 'paused' | 'stopped' | 'thinking' | 'pausing',
      draft = false,
    ): CanvasNode => ({
      id: asPlanNodeId(`wish-${phase}`),
      kind: 'run',
      title: `许愿-${phase}`,
      status: phase === 'stopped' ? 'cancelled' : phase === 'paused' ? 'waiting' : 'running',
      draft,
      wishPreview: { ...baseWishPreview, phase },
    });

    for (const phase of ['paused', 'stopped'] as const) {
      const target = makePreviewWish(phase);
      const open = vi.fn();
      const item = completedDeleteItem(
        {
          previewCompletedNodeDelete: async () => ({
            ok: true,
            value: { ...preview, planNodeId: target.id, downstreamCount: 0 },
          }),
        },
        planId,
        target,
        open,
      );
      expect(item?.label).toBe('删除节点');
      const resolved = await item?.resolveItem?.();
      expect(resolved?.danger).toBe(true);
      expect(resolved?.disabled).toBeFalsy();
      await resolved?.onSelect();
      expect(open).toHaveBeenCalledWith({
        preview: { ...preview, planNodeId: target.id, downstreamCount: 0 },
        title: target.title,
      });
    }

    const client = { previewCompletedNodeDelete: vi.fn() };
    for (const target of [
      makePreviewWish('thinking'),
      makePreviewWish('pausing'),
      makePreviewWish('paused', true),
    ]) {
      expect(completedDeleteItem(client, planId, target, vi.fn())).toBeUndefined();
    }
    expect(client.previewCompletedNodeDelete).not.toHaveBeenCalled();
  });
});
