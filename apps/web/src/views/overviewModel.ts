import type { UnifiedTaskItem } from '../studio/taskSidebarModel.js';

export type HomeLaunchMode = 'launch' | 'chat';

export interface HomeTaskPartition {
  readonly waitingItems: readonly UnifiedTaskItem[];
  readonly focusItems: readonly UnifiedTaskItem[];
}

export function partitionHomeTasks(items: readonly UnifiedTaskItem[]): HomeTaskPartition {
  const waitingItems: UnifiedTaskItem[] = [];
  const focusItems: UnifiedTaskItem[] = [];

  for (const item of items) {
    if (item.bucket === 'waiting') {
      waitingItems.push(item);
      continue;
    }
    if (item.pinned || item.bucket === 'active') {
      focusItems.push(item);
    }
  }

  waitingItems.sort((a, b) => b.sortTimestamp - a.sortTimestamp);
  focusItems.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.pinned && b.pinned) {
      const aPin = a.pinnedAtMs ?? a.sortTimestamp;
      const bPin = b.pinnedAtMs ?? b.sortTimestamp;
      if (aPin !== bPin) return bPin - aPin;
    }
    return b.sortTimestamp - a.sortTimestamp;
  });

  return { waitingItems, focusItems };
}
