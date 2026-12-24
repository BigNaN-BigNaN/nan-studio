import { asPlanId, asPlanNodeId, asWorkspaceId } from '@nan-studio/protocol';
import { expect, it, vi } from 'vitest';
import { validateLockDestination } from './lockNavigation.js';

it('[PLAN-C10] validates plan and workspace before routing and distinguishes missing from network failure', async () => {
  const target = {
    kind: 'plan_node',
    planId: asPlanId('plan'),
    planNodeId: asPlanNodeId('node'),
    workspaceId: asWorkspaceId('studio'),
  } as const;
  const plan = {
    id: target.planId,
    scope: { kind: 'workspace', workspaceId: target.workspaceId },
    nodes: [{ id: target.planNodeId }],
  };
  const client = { getPlan: vi.fn(), getRun: vi.fn(), getWork: vi.fn() };
  client.getPlan.mockResolvedValueOnce({ ok: true, value: plan });
  await expect(validateLockDestination(client, target)).resolves.toBeNull();
  client.getPlan.mockResolvedValueOnce({ ok: true, value: { ...plan, nodes: [] } });
  await expect(validateLockDestination(client, target)).resolves.toBe('目标任务或节点已不存在');
  client.getPlan.mockResolvedValueOnce({ ok: false, error: { code: 'STORE_UNAVAILABLE' } });
  await expect(validateLockDestination(client, target)).resolves.toBe('无法加载目标，请重试');
});
