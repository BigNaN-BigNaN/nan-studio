import {
  asLockBucketId,
  asPlanNodeId,
  asWorkspaceId,
  type LockBucketState,
  type PlanNode,
  type WorkspaceConfig,
} from '@nan-studio/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AgentResourceLocks } from '../assets/AgentResourceLocks.js';
import { PlanNodeLocks } from './PlanNodeLocks.js';
import { lockQueuePosition, ResourceLockStatus, workspaceLockBuckets } from './ResourceLockStatus.js';

const lockConfig = vi.hoisted(() => ({
  settings: { globalResourceLocks: [{ id: 'pool', label: '联调浏览器池', capacity: 2 }] },
}));
vi.mock('../../studio/StudioContext.js', () => ({ useStudio: () => ({ config: lockConfig }) }));

const workspace: WorkspaceConfig = {
  id: asWorkspaceId('studio'),
  title: '工作区',
  rootPath: 'D:/studio',
  isolation: 'direct',
  resourceLocksEnabled: false,
  globalLockRefs: ['pool'],
  resourceLocks: [{ id: 'pool', label: '工作区浏览器', capacity: 1, enabled: false }],
};

describe('资源锁展示', () => {
  it('[CHAT-A07] separates scoped bindings, keeps legacy values and shows the disabled switch', () => {
    const props = { workspace, selected: ['global:pool', 'workspace:pool', 'legacy'] };
    const view = renderToStaticMarkup(createElement(AgentResourceLocks, props));
    const edit = renderToStaticMarkup(createElement(AgentResourceLocks, { ...props, onChange: vi.fn() }));
    for (const html of [view, edit]) {
      expect(html).toContain('联调浏览器池');
      expect(html).toContain('工作区浏览器');
      expect(html).toContain('未配置锁');
      expect(html).toContain('已停用');
      expect(html).toContain('以下配置已保留但暂不生效');
    }
    expect(view).not.toContain('type="checkbox"');
    expect(edit).toContain('agent-lock-check-global:pool');
    expect(edit).toContain('agent-lock-check-workspace:pool');
    expect(edit).toContain('移除资源锁 legacy');
    expect(edit).not.toContain('type="text"');
    const restored = renderToStaticMarkup(
      createElement(AgentResourceLocks, {
        ...props,
        workspace: {
          ...workspace,
          resourceLocks: [...(workspace.resourceLocks ?? []), { id: 'legacy', label: '旧锁定义' }],
        },
      }),
    );
    expect(restored).toContain('旧锁定义');
    expect(restored).not.toContain('未配置锁');
  });

  it('[PLAN-B12] uses scoped protocol projections and current queue order without exposing keys', () => {
    const owner = { kind: 'external', leaseToken: 'private-token' } as const;
    const participant = { title: '外部进程 · 联调', target: { kind: 'external', label: '联调' } } as const;
    const first = { ownerKey: 'internal-first', owner, participant, enqueuedAtMs: 1 };
    const second = { ...first, ownerKey: 'internal-second' };
    const bucket: LockBucketState = {
      bucket: asLockBucketId('internal-bucket'),
      capacity: 1,
      resource: { id: 'pool', name: '联调浏览器池', scope: 'global', definition: 'configured' },
      holders: [{ ownerKey: 'internal-holder', owner, participant, acquiredAtMs: 1, generation: 4 }],
      waiters: [first, second],
    };
    expect(lockQueuePosition(bucket, second.ownerKey)).toBe(2);
    expect(lockQueuePosition({ ...bucket, waiters: [second] }, second.ownerKey)).toBe(1);
    expect(workspaceLockBuckets({ updatedAtMs: 1, buckets: { [bucket.bucket]: bucket } }, workspace)).toEqual(
      [bucket],
    );
    const html = renderToStaticMarkup(
      createElement(ResourceLockStatus, { bucket, waitingOwnerKey: second.ownerKey }),
    );
    expect(html).toContain('联调浏览器池');
    expect(html).toContain('占用 1/1');
    expect(html).toContain('#2');
    expect(html).toContain('外部进程 · 联调');
    expect(html).not.toContain('internal-');
    expect(html).not.toContain('private-token');
    expect(html).not.toContain('<button');
  });
});

it.each([
  { released: true, deferred: false },
  { released: true, deferred: true },
  { released: false, deferred: true },
])(
  '[PLAN-C06] shows confirmed release and deferred result independently ($released/$deferred)',
  ({ released, deferred }) => {
    const message = '尚有其他活跃路径使用该锁';
    const node: PlanNode = {
      id: asPlanNodeId('release'),
      kind: 'lock_release',
      status: 'completed',
      title: '释放全部',
      draft: false,
      releasedBuckets: released ? [asLockBucketId('res:global:pool')] : [],
      ...(deferred ? { errorMessage: message } : {}),
    };
    const html = renderToStaticMarkup(createElement(PlanNodeLocks, { node, workspace }));
    expect(html.includes('本节点已归还')).toBe(released);
    expect(html.includes('联调浏览器池')).toBe(released);
    expect(html.includes(message)).toBe(deferred);
    expect(html).not.toContain('res:global:pool');
    expect(html).not.toContain('本节点未归还资源锁');
  },
);
