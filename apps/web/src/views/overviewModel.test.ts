import { asPlanId, asRunId, asWorkId, asWorkspaceId } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import type { UnifiedTaskItem } from '../studio/taskSidebarModel.js';
import { partitionHomeTasks } from './overviewModel.js';

describe('overviewModel', () => {
  it('partitions waiting items into todo and pinned/active items into focus without duplicates', () => {
    const ws1 = asWorkspaceId('ws-1');
    const items: readonly UnifiedTaskItem[] = [
      {
        kind: 'plan',
        id: asPlanId('c-wait-pinned'),
        key: 'plan:c-wait-pinned',
        title: '待确认且置顶的规划',
        workspaceId: ws1,
        pinned: true,
        pinnedAtMs: 500,
        tags: [],
        bucket: 'waiting',
        statusLabel: '待确认',
        attentionCount: 1,
        sortTimestamp: 300,
        updatedAtMs: 300,
        summary: {} as never,
      },
      {
        kind: 'work',
        id: asWorkId('w-active'),
        key: 'work:w-active',
        title: '进行中的任务',
        workspaceId: ws1,
        pinned: false,
        tags: [],
        bucket: 'active',
        statusLabel: '运行中',
        attentionCount: 0,
        sortTimestamp: 400,
        updatedAtMs: 400,
        summary: {} as never,
      },
      {
        kind: 'chat',
        id: asRunId('r-pinned-history'),
        key: 'chat:r-pinned-history',
        title: '已置顶的对话',
        workspaceId: ws1,
        pinned: true,
        pinnedAtMs: 250,
        tags: [],
        bucket: 'history',
        statusLabel: '已完成',
        attentionCount: 0,
        sortTimestamp: 100,
        updatedAtMs: 100,
        summary: {} as never,
      },
      {
        kind: 'plan',
        id: asPlanId('c-pinned-newer'),
        key: 'plan:c-pinned-newer',
        title: '更新置顶的规划',
        workspaceId: ws1,
        pinned: true,
        pinnedAtMs: 600,
        tags: [],
        bucket: 'active',
        statusLabel: '进行中',
        attentionCount: 0,
        sortTimestamp: 150,
        updatedAtMs: 150,
        summary: {} as never,
      },
      {
        kind: 'chat',
        id: asRunId('r-history'),
        key: 'chat:r-history',
        title: '普通历史对话',
        workspaceId: ws1,
        pinned: false,
        tags: [],
        bucket: 'history',
        statusLabel: '已完成',
        attentionCount: 0,
        sortTimestamp: 500,
        updatedAtMs: 500,
        summary: {} as never,
      },
      {
        kind: 'plan',
        id: asPlanId('p-history'),
        key: 'plan:p-history',
        title: '已完成历史规划',
        workspaceId: ws1,
        pinned: false,
        tags: [],
        bucket: 'history',
        statusLabel: '已完成',
        attentionCount: 0,
        sortTimestamp: 650,
        updatedAtMs: 650,
        summary: {} as never,
      },
    ];

    const { waitingItems, focusItems, historyItems } = partitionHomeTasks(items);

    expect(waitingItems.map((i) => i.key)).toEqual(['plan:c-wait-pinned']);
    expect(focusItems.map((i) => i.key)).toEqual([
      'plan:c-pinned-newer',
      'chat:r-pinned-history',
      'work:w-active',
    ]);
    expect(historyItems.map((i) => i.key)).toEqual(['plan:p-history', 'chat:r-history']);
  });

  it('returns empty arrays when no items match todo or focus', () => {
    const { waitingItems, focusItems, historyItems } = partitionHomeTasks([]);
    expect(waitingItems).toEqual([]);
    expect(focusItems).toEqual([]);
    expect(historyItems).toEqual([]);
  });
});
