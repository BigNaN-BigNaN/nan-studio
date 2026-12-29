import {
  asLockBucketId,
  asPlanId,
  asPlanNodeId,
  DEFAULT_RECOVERY_POLICY,
  type LockBucketState,
  type PlanRecovery,
} from '@nan-studio/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { workspaceLockBuckets } from '../../locks/ResourceLockStatus.js';
import { hasFailure, RecoveryContext, RecoveryStatus, recoveryFor, recoveryLabel } from './NodeRecovery.js';
import { RecoverySettings } from './RecoverySettings.js';

const source = asPlanNodeId('failed');
const target = asPlanNodeId('join');
const node = asPlanNodeId('repair');
const planId = asPlanId('plan');
const policy = { ...DEFAULT_RECOVERY_POLICY, mode: 'automatic', maxAttempts: 2 } as const;
const record: PlanRecovery = {
  id: 'r' as PlanRecovery['id'],
  target: { kind: 'join', nodeId: target },
  failures: [{ nodeId: source, attemptId: 'a' as PlanRecovery['failures'][number]['attemptId'] }],
  successfulNodeIds: [asPlanNodeId('ok')],
  attemptsUsed: 2,
  policy,
  phase: { status: 'paused', reason: 'limit_reached' },
};
it('[PLAN-P13] 手动恢复默认禁用次数，两种自动策略采用规划上限', () => {
  const render = (value?: PlanRecovery['policy']) =>
    renderToStaticMarkup(createElement(RecoverySettings, { policy: value, onChange: () => {} }));
  const defaultForm = render();
  expect(defaultForm).toContain('disabled');
  expect(defaultForm).toContain('3 次');
  for (const mode of ['assisted', 'automatic'] as const) {
    const html = render({ ...policy, mode });
    expect(html).not.toContain('disabled');
    expect(html).toContain('10 次');
    expect(html).toContain(mode === 'assisted' ? '需确认' : '自动执行');
  }
  expect(recoveryLabel(record)).toContain('2/2');
  expect(recoveryLabel(record)).toContain('已暂停');
});
it('[PLAN-P14] 同一汇合和失败来源复用恢复进度，忽略被替代的记录', () => {
  const waiting: PlanRecovery = { ...record, phase: { status: 'waiting_upstreams' }, waitingNodeIds: [node] };
  const rows: PlanRecovery[] = [waiting, { ...record, phase: { status: 'superseded' } }];
  expect(recoveryFor(rows, target)).toBe(waiting);
  expect(recoveryFor(rows, source)).toBe(waiting);
  expect(recoveryFor(rows, node)).toBeUndefined();
  expect(recoveryLabel(waiting)).toContain('1 项失败');
});
it('[WS-R06] 工作区未引用修复锁也显示跨规划排队顺位与持有状态', () => {
  const owner = { kind: 'plan_node', planId, planNodeId: node } as const;
  const bucket: LockBucketState = {
    bucket: asLockBucketId('test'),
    resource: { id: 'auto-recovery', name: '全局修复锁', scope: 'global', definition: 'configured' },
    capacity: 1,
    holders: [],
    waiters: [
      { ownerKey: 'first', owner: { ...owner, planId: asPlanId('other') }, enqueuedAtMs: 1 },
      { ownerKey: 'second', owner, enqueuedAtMs: 2 },
    ],
  };
  const snapshot = { updatedAtMs: 1, buckets: { [bucket.bucket]: bucket } };
  expect(
    workspaceLockBuckets(snapshot, {
      id: 'ws' as import('@nan-studio/protocol').WorkspaceId,
      title: '测试',
      rootPath: '.',
      isolation: 'direct',
    }),
  ).toEqual([bucket]);
  const group = { repairId: 'repair' as import('@nan-studio/protocol').RepairId, nodeIds: [node] };
  const waiting: PlanRecovery = { ...record, phase: { ...group, status: 'waiting_lock' } };
  expect(recoveryLabel(waiting, snapshot, planId)).toContain('第 2 位');
  expect(recoveryLabel(waiting, null, planId)).not.toContain('第');
  const running: PlanRecovery = { ...record, phase: { ...group, status: 'running' } };
  expect(recoveryLabel(running, null, planId)).not.toContain('持有');
  expect(
    recoveryLabel(
      running,
      {
        ...snapshot,
        buckets: {
          [bucket.bucket]: {
            ...bucket,
            waiters: [],
            holders: [{ owner, ownerKey: 'second', acquiredAtMs: 3 }],
          },
        },
      },
      planId,
    ),
  ).toContain('持有');
});

it('[GIT-R01] 合回冲突沿用失败修复，普通完成节点保留完成状态', () => {
  const base = { id: source, kind: 'work', title: '合回', draft: false, status: 'completed' } as const;
  expect(hasFailure(base)).toBe(false);
  expect(hasFailure({ ...base, mergeStatus: 'conflict' })).toBe(true);
});

it('[PLAN-P13] 助理草稿提供确认和放弃，暂停后才出现恢复入口', () => {
  const actions = {
    busy: new Set<import('@nan-studio/protocol').PlanNodeId>(),
    preview: null,
    retry: () => {},
    plan: () => {},
    details: () => {},
  };
  const render = (phase: PlanRecovery['phase']) =>
    renderToStaticMarkup(
      createElement(
        RecoveryContext.Provider,
        { value: actions },
        createElement(RecoveryStatus, { record: { ...record, phase }, detail: true }),
      ),
    );
  const draft = render({
    status: 'awaiting_confirmation',
    repairId: 'group' as import('@nan-studio/protocol').RepairId,
    nodeIds: [node],
  });
  expect(draft).toContain('确认执行');
  expect(draft).toContain('放弃草稿');
  expect(draft).not.toContain('重置次数');
  const paused = render(record.phase);
  expect(paused).toContain('重置次数');
  expect(paused).not.toContain('确认执行');
  expect(render({ status: 'planning' })).toContain('取消恢复');
  expect(render({ status: 'succeeded' })).not.toContain('<button');
});
