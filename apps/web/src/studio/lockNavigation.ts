import type { RemoteStudioClient } from '@nan-studio/client';
import type { LockNavigationTarget } from '@nan-studio/protocol';

type Destination = Exclude<LockNavigationTarget, { kind: 'external' | 'unavailable' }>;
type NavigationClient = Pick<RemoteStudioClient, 'getPlan' | 'getRun' | 'getWork'>;
const MISSING = '目标任务或节点已不存在';
const FAILED = '无法加载目标，请重试';

export async function validateLockDestination(
  client: NavigationClient,
  target: Destination,
): Promise<string | null> {
  switch (target.kind) {
    case 'plan_node': {
      const result = await client.getPlan(target.planId);
      if (!result.ok) return result.error.code === 'PLAN_NOT_FOUND' ? MISSING : FAILED;
      const plan = result.value;
      const workspaceId = plan.scope.kind === 'workspace' ? plan.scope.workspaceId : plan.defaultWorkspaceId;
      return (!workspaceId || workspaceId === target.workspaceId) &&
        plan.nodes.some((node) => node.id === target.planNodeId)
        ? null
        : MISSING;
    }
    case 'chat': {
      const result = await client.getRun(target.runId);
      if (!result.ok) return result.error.code === 'RUN_NOT_FOUND' ? MISSING : FAILED;
      const run = result.value;
      if (run.origin.kind !== 'chat') return MISSING;
      return (run.config.workspaceId ?? run.origin.workspaceId) === target.workspaceId ? null : MISSING;
    }
    case 'work': {
      const result = await client.getWork(target.workId);
      if (!result.ok) return result.error.code === 'WORK_NOT_FOUND' ? MISSING : FAILED;
      return result.value.workspaceId === target.workspaceId ? null : MISSING;
    }
  }
}
