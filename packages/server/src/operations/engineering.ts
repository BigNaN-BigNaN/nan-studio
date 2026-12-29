import { asLeaseId, asWorkId, type CommandResult, makeStreamId, ok } from '@nan-studio/protocol';
import { deny, type OperationContext, safeProjectPath } from './context.js';

import { lockOperation } from './locks.js';

async function workspaceList({ ws }: OperationContext): Promise<CommandResult<unknown>> {
  return ok([{ id: ws.id, title: ws.title, isolation: ws.isolation }]);
}

async function gitLeaseList({ workspaceId, host }: OperationContext): Promise<CommandResult<unknown>> {
  return ok(
    host
      .listLeases()
      .filter((l) => l.workspaceId === workspaceId)
      .map(({ id, status, strategy, branchName, targetBranch }) => ({
        id,
        status,
        strategy,
        branchName,
        targetBranch,
      })),
  );
}

async function manageLock(
  { scope, ws, p, host }: OperationContext,
  op: 'lock.list' | 'lock.acquire' | 'lock.heartbeat' | 'lock.release',
): Promise<CommandResult<unknown>> {
  return lockOperation(host, ws, scope, op, p);
}

async function workspaceTopology({
  workspaceId,
  workspaceOps,
}: OperationContext): Promise<CommandResult<unknown>> {
  return workspaceOps.probeTopology(workspaceId);
}

async function gitBranchList({
  workspaceId,
  workspaceOps,
}: OperationContext): Promise<CommandResult<unknown>> {
  return workspaceOps.listBranches(workspaceId);
}

async function inspectWorkOrLease(
  { deps, workspaceId, p, host, review, workInScope }: OperationContext,
  op: 'work.diff' | 'work.decisions' | 'git.lease.get' | 'git.lease.diff',
): Promise<CommandResult<unknown>> {
  const path = p['path'] as string | undefined;
  const relPath = p['relPath'] as string | undefined;
  const lease = p['leaseId'] ? host.getLease(asLeaseId(String(p['leaseId']))) : undefined;
  if (p['leaseId'] && lease?.workspaceId !== workspaceId) return deny();
  if (!safeProjectPath(path) || !safeProjectPath(relPath)) return deny();
  if (op === 'git.lease.get' && lease) {
    const { id, lastSeq, status, branchName, targetBranch, landing, strategy, dirty } = lease;
    return ok({
      id,
      seq: lastSeq,
      status,
      branchName,
      targetBranch,
      strategy,
      dirty,
      landingTarget: landing?.targetBranch,
      conflicts: landing?.conflictFiles,
    });
  }
  if (op === 'git.lease.diff' && lease)
    return path ? review.getLeaseDiffFile(lease, path, relPath) : review.getLeaseDiffSummary(lease, relPath);
  const work = host.getWork(asWorkId(String(p['workId'])));
  if (!work || !workInScope(work.id) || Object.keys(work.workspaces).some((id) => id !== workspaceId))
    return deny();
  if (op === 'work.decisions')
    return ok(review.getDecisionChain(await deps.eventStore.read(makeStreamId('work', work.id), 0)));
  const args = { work, ...(lease ? { lease } : {}), ...(relPath ? { relPath } : {}) };
  return path ? review.getWorkDiffFile({ ...args, path }) : review.getWorkDiffSummary(args);
}

export const engineeringHandlers = {
  'workspace.list': workspaceList,
  'git.lease.list': gitLeaseList,
  'lock.list': (ctx: OperationContext) => manageLock(ctx, 'lock.list'),
  'lock.acquire': (ctx: OperationContext) => manageLock(ctx, 'lock.acquire'),
  'lock.heartbeat': (ctx: OperationContext) => manageLock(ctx, 'lock.heartbeat'),
  'lock.release': (ctx: OperationContext) => manageLock(ctx, 'lock.release'),
  'workspace.topology': workspaceTopology,
  'git.branch.list': gitBranchList,
  'work.diff': (ctx: OperationContext) => inspectWorkOrLease(ctx, 'work.diff'),
  'work.decisions': (ctx: OperationContext) => inspectWorkOrLease(ctx, 'work.decisions'),
  'git.lease.get': (ctx: OperationContext) => inspectWorkOrLease(ctx, 'git.lease.get'),
  'git.lease.diff': (ctx: OperationContext) => inspectWorkOrLease(ctx, 'git.lease.diff'),
};
