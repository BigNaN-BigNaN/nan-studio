import { asPlanEdgeId, asPlanId, asPlanNodeId, type PlanNodeStatus } from '@nan-studio/protocol';
import { expect, it, vi } from 'vitest';
import type { CanvasPlan } from '../display/canvasDisplayTypes.js';
import { incomingEdgeReason, planEdgeMenu } from './planEdgeMenu.js';

const from = asPlanNodeId('source');
const to = asPlanNodeId('target');
const edge = { id: asPlanEdgeId('selected'), kind: 'join', from, to, draft: false } as const;

function plan(status: PlanNodeStatus): CanvasPlan {
  return {
    id: asPlanId('canvas'),
    workIds: [],
    nodes: [
      { id: from, kind: 'work', status: 'completed', title: '上游', draft: false },
      { id: to, kind: 'join', status, title: '汇合', draft: status === 'draft' },
    ],
    edges: [{ ...edge, id: asPlanEdgeId('other'), from: asPlanNodeId('another') }, edge],
  };
}

it('[PLAN-C13] 已完成来源仍可向可编辑目标连线，右键只断开指定依赖', async () => {
  for (const status of ['draft', 'pending', 'failed', 'cancelled'] as const) {
    const disconnect = vi.fn(async () => {});
    const canvas = plan(status);
    const [item] = planEdgeMenu(canvas, edge.id, disconnect);
    if (item?.kind !== 'item') throw new Error('缺少断开连接菜单');
    expect(item.label).toBe('断开连接');
    expect(item.disabled).toBeFalsy();
    await item.onSelect();
    expect(disconnect.mock.calls).toEqual([[edge.id]]);
  }
});

it('[PLAN-C13] 输入端口与菜单使用相同的禁用原因，禁用项不能提交', async () => {
  for (const status of [
    'running',
    'completed',
    'waiting',
    'awaiting_approval',
    'archived',
    'superseded',
  ] as const) {
    const canvas = plan(status);
    const disconnect = vi.fn(async () => {});
    const [item] = planEdgeMenu(canvas, edge.id, disconnect);
    if (item?.kind !== 'item' || !canvas.nodes[1]) throw new Error('缺少目标或菜单');
    expect(item.disabled).toBe(true);
    expect(item.disabledReason).toBe(incomingEdgeReason(canvas.nodes[1]));
    expect(item.label).toContain(item.disabledReason);
    await item.onSelect();
    expect(disconnect).not.toHaveBeenCalled();
  }
});

it('[PLAN-C13] 引用线和汇总线没有单条依赖操作', () => {
  for (const id of ['origin-1', 'view:2']) {
    expect(planEdgeMenu(plan('draft'), id, vi.fn())).toEqual([]);
  }
});
