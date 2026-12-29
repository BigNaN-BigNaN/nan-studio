import { join } from 'node:path';
import {
  asAgentId,
  asAgentRef,
  asEventId,
  asLeaseId,
  asNodeId,
  asPlanEdgeId,
  asPlanId,
  asPlanNodeId,
  asRunId,
  asTurnId,
  asWorkId,
  asWorkspaceId,
  type EngineStatus,
  getRunPlanId,
  initialPlanState,
  isPlanDeleteReview,
  isStandaloneChatRun,
  type LeaseId,
  type LeaseState,
  makeError,
  makeStreamId,
  type PlanState,
  type WorkState,
} from '@nan-studio/protocol';
import { describe, expect, it, vi } from 'vitest';

// Vitest provides the test-only sandbox alias outside the engine's production dependencies.
interface TestSandbox {
  createGitRepo(name: string, opts: { initialFiles: Record<string, string> }): Promise<string>;
  runGit(cwd: string, args: readonly string[]): Promise<{ code: number; stdout: string; stderr: string }>;
  dispose(): Promise<void>;
}

import { createStudioEngine } from '../factory.js';
import type { EngineDriver, TurnRequest, WorkspaceOps } from '../ports/index.js';
import {
  FakeClock,
  FakeTimer,
  InMemoryBlobStore,
  type InMemoryCompileEnvReader,
  InMemoryEngineRegistry,
  InMemoryEventStore,
  InMemoryStreamStore,
  NoopTurnCredentialIssuer,
  SequentialIds,
  SimplePromptAssembler,
  SimulatedNodeRunner,
} from '../testing/index.js';
import {
  buildStructuredUpstreamContext,
  collectUpstreamBranchLeasesForMerge,
  indirectUpstreamIds,
  mountedPlanLeases,
  resolveInheritedBranchLease,
} from './plan-branch-scope.js';

function makeLeaseState(
  id: string,
  branchName: string,
  targetBranch: string,
  opts?: { readonly parentBranch?: string; readonly status?: LeaseState['status'] },
): LeaseState {
  return {
    id: asLeaseId(id),
    owner: { kind: 'plan', planId: asPlanId('p1') },
    workspaceId: asWorkspaceId('ws1'),
    strategy: 'worktree',
    status: opts?.status ?? 'mounted',
    branchName,
    targetBranch,
    ...(opts?.parentBranch ? { parentBranch: opts.parentBranch } : {}),
    mount: {
      effectiveCwd: `/repo/.worktrees/${id}`,
      repos: [
        {
          relPath: '.',
          worktreePath: `/repo/.worktrees/${id}`,
          branch: branchName,
          baseCommit: 'abc',
          baseBranch: targetBranch,
          targetBranch,
        },
      ],
    },
    lastSeq: 2,
    createdAtMs: 1000,
    updatedAtMs: 1000,
  };
}

function makePlanState(nodes: PlanState['nodes'], edges: PlanState['edges']): PlanState {
  return {
    ...initialPlanState,
    id: asPlanId('p1'),
    scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws1') },
    status: 'active',
    canvasIsolation: 'parallel',
    branchAssist: 'propose',
    joinAssist: 'propose',
    nodes,
    edges,
    lastSeq: 1,
    updatedAtMs: 1000,
  };
}

describe('plan-branch-scope helpers', () => {
  it('[PLAN-C05] excludes stale and foreign mounts with identical branch names', () => {
    const plan = makePlanState([], []);
    const own = makeLeaseState('own', 'same', 'main');
    const other = {
      ...own,
      id: asLeaseId('other'),
      owner: { kind: 'plan', planId: asPlanId('other') } as const,
    };
    const released = makeLeaseState('old', 'same', 'main', { status: 'released' });
    const elsewhere = { ...own, id: asLeaseId('elsewhere'), workspaceId: asWorkspaceId('other') };
    const leases = new Map([other, released, elsewhere, own].map((l) => [l.id, l]));
    expect([...mountedPlanLeases(plan, own.workspaceId, leases).keys()]).toEqual([own.id]);
  });

  const rootId = asPlanNodeId('root');
  const forkA = asPlanNodeId('fork_a');
  const forkB = asPlanNodeId('fork_b');
  const runA = asPlanNodeId('run_a');
  const runB = asPlanNodeId('run_b');
  const multiNode = asPlanNodeId('multi');
  const detachedNode = asPlanNodeId('detached');
  const mergeA = asPlanNodeId('merge_a');
  const postMerge = asPlanNodeId('post_merge');

  const leaseA = makeLeaseState('lease_a', 'feat/a', 'main');
  const leaseB = makeLeaseState('lease_b', 'feat/b', 'main');
  const leaseParent = makeLeaseState('lease_parent', 'feat/parent', 'main');
  const leaseChild = makeLeaseState('lease_child', 'feat/child', 'feat/parent', {
    parentBranch: 'feat/parent',
  });

  const activeLeases = new Map<LeaseId, LeaseState>([
    [leaseA.id, leaseA],
    [leaseB.id, leaseB],
    [leaseParent.id, leaseParent],
    [leaseChild.id, leaseChild],
  ]);

  it('[PLAN-C04] [PLAN-C05] resolves single branch inheritance, rejects cross-branch multi-parent, and resets after merge', () => {
    const plan = makePlanState(
      [
        { id: rootId, kind: 'root', title: 'Root', draft: false, status: 'completed' },
        {
          id: forkA,
          kind: 'branch_fork',
          title: 'Fork A',
          draft: false,
          status: 'completed',
          leaseId: leaseA.id,
          branchName: 'feat/a',
        },
        {
          id: forkB,
          kind: 'branch_fork',
          title: 'Fork B',
          draft: false,
          status: 'completed',
          leaseId: leaseB.id,
          branchName: 'feat/b',
        },
        { id: runA, kind: 'run', title: 'Run A', draft: false, status: 'completed' },
        { id: runB, kind: 'run', title: 'Run B', draft: false, status: 'completed' },
        { id: multiNode, kind: 'run', title: 'Multi', draft: false, status: 'pending' },
        { id: detachedNode, kind: 'run', title: 'Detached', draft: false, status: 'pending' },
        {
          id: mergeA,
          kind: 'branch_merge',
          title: 'Merge Child',
          draft: false,
          status: 'completed',
          targetBranch: 'feat/parent',
        },
        { id: postMerge, kind: 'run', title: 'After Merge', draft: false, status: 'pending' },
      ],
      [
        { id: asPlanEdgeId('e1'), from: rootId, to: forkA, kind: 'sys', draft: false },
        { id: asPlanEdgeId('e2'), from: rootId, to: forkB, kind: 'sys', draft: false },
        { id: asPlanEdgeId('e3'), from: forkA, to: runA, kind: 'branch', draft: false },
        { id: asPlanEdgeId('e4'), from: forkB, to: runB, kind: 'branch', draft: false },
        { id: asPlanEdgeId('e5'), from: runA, to: multiNode, kind: 'input', draft: false },
        { id: asPlanEdgeId('e6'), from: runB, to: multiNode, kind: 'input', draft: false },
        { id: asPlanEdgeId('e7'), from: mergeA, to: postMerge, kind: 'sys', draft: false },
      ],
    );

    expect(resolveInheritedBranchLease(plan, runA, activeLeases)?.leaseId).toBe(leaseA.id);
    expect(resolveInheritedBranchLease(plan, multiNode, activeLeases)).toBeUndefined();
    expect(resolveInheritedBranchLease(plan, detachedNode, activeLeases)).toBeUndefined();
    expect(resolveInheritedBranchLease(plan, postMerge, activeLeases)?.leaseId).toBe(leaseParent.id);
  });

  it('[PLAN-C05] collects upstream branch leases for merge and detects main target', () => {
    const mergeMain = asPlanNodeId('merge_main');
    const mergeSub = asPlanNodeId('merge_sub');
    const forkChild = asPlanNodeId('fork_child');
    const plan = makePlanState(
      [
        { id: rootId, kind: 'root', title: 'Root', draft: false, status: 'completed' },
        {
          id: forkA,
          kind: 'branch_fork',
          title: 'Fork A',
          draft: false,
          status: 'completed',
          leaseId: leaseA.id,
          branchName: 'feat/a',
        },
        {
          id: forkChild,
          kind: 'branch_fork',
          title: 'Fork Child',
          draft: false,
          status: 'completed',
          leaseId: leaseChild.id,
          branchName: 'feat/child',
        },
        {
          id: mergeMain,
          kind: 'branch_merge',
          title: 'Merge Main',
          draft: false,
          status: 'pending',
          targetBranch: 'main',
        },
        {
          id: mergeSub,
          kind: 'branch_merge',
          title: 'Merge Sub',
          draft: false,
          status: 'pending',
          targetBranch: 'feat/parent',
        },
      ],
      [
        { id: asPlanEdgeId('e1'), from: forkA, to: mergeMain, kind: 'sys', draft: false },
        { id: asPlanEdgeId('e2'), from: forkChild, to: mergeSub, kind: 'sys', draft: false },
      ],
    );

    const mainRes = collectUpstreamBranchLeasesForMerge(plan, mergeMain, activeLeases, 'main');
    expect(mainRes.isMainTarget).toBe(true);
    expect(mainRes.leases.map((l) => l.leaseId)).toEqual([leaseA.id]);

    const subRes = collectUpstreamBranchLeasesForMerge(plan, mergeSub, activeLeases, 'main');
    expect(subRes.isMainTarget).toBe(false);
    expect(subRes.targetBranch).toBe('feat/parent');
    expect(subRes.leases.map((l) => l.leaseId)).toEqual([leaseChild.id]);
  });

  it('[PLAN-P08] [PLAN-C03] builds structured upstream context including lite-flow step summaries and run output', () => {
    const workId = asWorkId('w_lite');
    const workNodeId = asPlanNodeId('n_work');
    const runNodeId = asPlanNodeId('n_run');
    const targetId = asPlanNodeId('n_target');

    const workState = {
      id: workId,
      plan: {
        nodes: [
          { id: asNodeId('s1'), name: '分析', kind: 'task' },
          { id: asNodeId('s2'), name: '验证', kind: 'task' },
        ],
      },
      nodes: {
        s1: { status: 'completed', output: { summary: '定位到状态竞态原因' } },
        s2: { status: 'completed', output: { summary: `${'长'.repeat(30000)}回归测试全部通过` } },
      },
    } as unknown as WorkState;

    const plan = makePlanState(
      [
        {
          id: workNodeId,
          kind: 'work',
          title: '子规划修复',
          draft: false,
          status: 'completed',
          folded: true,
          workId,
          stepProgress: '2/2',
        },
        {
          id: runNodeId,
          kind: 'run',
          title: '方案讨论',
          draft: false,
          status: 'completed',
          deliverySummary: `${'长'.repeat(3000)}采用串行队列合入方案`,
        },
        {
          id: targetId,
          kind: 'run',
          title: '汇总执行',
          draft: false,
          status: 'pending',
          sourceRefs: { nodeIds: [workNodeId, runNodeId], materialIds: [] },
        },
      ],
      [
        { id: asPlanEdgeId('e1'), from: workNodeId, to: targetId, kind: 'input', draft: false },
        { id: asPlanEdgeId('e2'), from: runNodeId, to: targetId, kind: 'input', draft: false },
      ],
    );

    const ancestor = asPlanNodeId('ancestor');
    expect([
      ...indirectUpstreamIds(
        {
          ...plan,
          edges: [
            ...plan.edges,
            { id: asPlanEdgeId('e3'), from: ancestor, to: workNodeId, kind: 'input', draft: false },
            { id: asPlanEdgeId('e4'), from: ancestor, to: runNodeId, kind: 'input', draft: false },
            { id: asPlanEdgeId('e5'), from: asPlanNodeId('draft'), to: ancestor, kind: 'input', draft: true },
          ],
        },
        targetId,
      ),
    ]).toEqual([ancestor]);
    const ctx = buildStructuredUpstreamContext(plan, targetId, { [workId]: workState });
    expect(ctx).toContain('[上游上下文]');
    expect(ctx).toContain('【子规划 · 子规划修复】');
    expect(ctx).toContain('定位到状态竞态原因');
    expect(ctx).toContain('回归测试全部通过');
    expect(ctx).toContain('采用串行队列合入方案');
    expect(buildStructuredUpstreamContext({ ...plan, edges: [] }, targetId, { [workId]: workState })).toBe(
      ctx,
    );
  });
});

async function waitUntil(pred: () => Promise<boolean>, timeoutMs = 1500): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await pred()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`waitUntil timed out after ${timeoutMs}ms`);
}

describe('EngineHost Plan Canvas v2 integration', () => {
  function setupEngine(
    conflictOnce = false,
    defaultBaseBranch = 'main',
    conflictIndex = 0,
    throwPreflight = false,
    onTurn?: (signal: AbortSignal) => Promise<void>,
    batch?: { repo: string; sandbox: TestSandbox },
    duringRetryLand?: () => Promise<void>,
    response?: string,
  ) {
    const batchRepo = batch?.repo;
    const wsId = asWorkspaceId('ws_v2');
    const eventStore = new InMemoryEventStore();
    const streamStore = new InMemoryStreamStore();
    const blobStore = new InMemoryBlobStore();
    const clock = new FakeClock(1000);
    const timer = new FakeTimer(true);
    const ids = new SequentialIds();
    const registry = new InMemoryEngineRegistry();
    const turnRequests: TurnRequest[] = [];
    let competingLease: LeaseId | undefined;
    const landCalls: { leaseId: string; targetBranch?: string }[] = [];
    let activeLands = 0;
    let maxConcurrentLands = 0;
    let turnSeq = 0;

    const fakeDriver: EngineDriver = {
      id: 'native',
      async probe(): Promise<EngineStatus> {
        return {
          id: 'native',
          available: true,
          models: ['fake-model'],
          capabilities: {
            resume: true,
            permissionModes: ['ask', 'auto'],
            toolFilter: 'none',
            systemPrompt: 'native',
            images: 'native',
            mcp: 'native',
          },
        };
      },
      async runTurn(req, signal) {
        turnRequests.push(req);
        if (onTurn) await onTurn(signal);
        const reply = response ?? `turn-${++turnSeq}:${req.prompt.slice(0, 40)}`;
        return {
          kind: 'completed',
          finalText: reply,
          transcript: { turnId: req.turnId, parts: [{ kind: 'text', text: reply }] },
        };
      },
    };
    registry.register(fakeDriver);

    const fakeAgent = {
      schemaVersion: 1,
      id: asAgentId('developer'),
      name: 'Developer',
      engine: 'native' as const,
      model: 'fake-model',
      permission: { mode: 'ask' as const },
      timeouts: { idleSec: 60, hardSec: null },
      studioAccess: [],
      requiredLocks: [],
      persona: 'Dev persona',
      personaRef: { sha256: 'p1', size: 11, mime: 'text/plain' },
      layer: 'builtin' as const,
    };

    const compileEnv = {
      getCompileEnv: () => ({
        configGeneration: 1,
        defaultWorkspaceId: wsId,
        agents: { developer: { id: asAgentRef('developer'), status: 'valid' } },
        workspaces: { [wsId]: { id: wsId } },
      }),
      getAgent: (id: string) => (id === 'developer' ? fakeAgent : undefined),
      getGlobalResourceLocks: () => [{ id: 'auto-recovery', capacity: 1, scope: 'global' }],
      getWorkspace: (id: string) =>
        id === wsId
          ? {
              id: wsId,
              title: 'Test Repo',
              rootPath: batchRepo ?? '/repo',
              isolation: 'worktree' as const,
              worktree: { defaultBaseBranch },
            }
          : undefined,
      getDefaultWorkspaceId: () => wsId,
    } as unknown as InMemoryCompileEnvReader;

    const repairRequests: { prompt: string; repairBrief?: { text: string }; cwd?: string }[] = [];
    const sync = vi.fn<WorkspaceOps['sync']>(async () => ({
      ok: true,
      mount: { effectiveCwd: '/repo', repos: [] },
    }));
    const verify = vi.fn<WorkspaceOps['verify']>(async () => ({ intact: true }));
    const engine = createStudioEngine({
      assistantPlanner: {
        async propose(context) {
          repairRequests.push(context);
          if (batchRepo)
            return {
              ok: true,
              value: {
                summary: '合并修复',
                steps: Array.from({ length: 5 }, (_, i) => ({
                  kind: 'propose_branch' as const,
                  nodeKind: 'run' as const,
                  agentId: asAgentId('developer'),
                  title: i === 4 ? '集中冒烟' : `修复${i}`,
                  goal: i === 4 ? '一次集成验证' : `解决失败${i}`,
                  tempId: `stage${i}`,
                  ...(i ? { parentNodeId: asPlanNodeId(`stage${i - 1}`) } : {}),
                })),
              },
            };
          return {
            ok: true,
            value: {
              summary: '保留合并现场',
              steps: [
                {
                  kind: 'propose_branch',
                  title: '检查现场',
                  goal: '检查原分支',
                  nodeKind: 'run',
                  agentId: asAgentId('developer'),
                },
              ],
            },
          };
        },
      },
      eventStore,
      ...(response
        ? {
            assistantPlanner: {
              async propose() {
                return {
                  ok: true as const,
                  value: { summary: '讨论', steps: [{ kind: 'reply' as const, markdown: '讨论' }] },
                };
              },
            },
          }
        : {}),
      streamStore,
      blobStore,
      clock,
      ids,
      timer,
      nodeRunner: new SimulatedNodeRunner(timer, {}),
      engines: registry,
      compileEnv,
      promptAssembler: new SimplePromptAssembler(blobStore),
      credentials: new NoopTurnCredentialIssuer(),
      workspaceOps: {
        preflightLand: async (req) => {
          if (throwPreflight) {
            throwPreflight = false;
            throw Error('预检执行失败');
          }
          return {
            targetBranch: req.targetBranch ?? 'main',
            checkedAtMs: 1000,
            ahead: 1,
            behind: 0,
            targetDirty: false,
            ready: true,
          };
        },
        probeTopology: async () => ({
          ok: true as const,
          value: {
            workspaceId: wsId,
            probedAtMs: 1000,
            kind: 'single_git' as const,
            repos: [{ relPath: '.', kind: 'git' as const, branch: 'main' }],
          },
        }),
        mount: async (req) => {
          if (req.branchName === 'feat/competing') competingLease = req.leaseId;
          const cwd = batchRepo
            ? join(batchRepo, '.worktrees', req.leaseId)
            : `/repo/.worktrees/${req.leaseId}`;
          if (batch) {
            const created = await batch.sandbox.runGit(batch.repo, [
              'worktree',
              'add',
              '-q',
              '-b',
              req.branchName ?? req.leaseId,
              cwd,
              'HEAD',
            ]);
            if (created.code !== 0) throw new Error(created.stderr);
          }
          return {
            ok: true as const,
            value: {
              effectiveCwd: cwd,
              repos: [
                {
                  relPath: '.',
                  worktreePath: cwd,
                  branch: req.branchName ?? `feat/${req.leaseId}`,
                  baseCommit: 'abc123',
                  baseBranch: req.parentBranch ?? 'main',
                  targetBranch: req.targetBranch ?? req.parentBranch ?? 'main',
                  ...(req.parentBranch ? { parentBranch: req.parentBranch } : {}),
                },
              ],
            },
          };
        },
        sync,
        land: async (req) => {
          activeLands++;
          if (activeLands > maxConcurrentLands) maxConcurrentLands = activeLands;
          landCalls.push({
            leaseId: req.leaseId,
            ...(req.targetBranch ? { targetBranch: req.targetBranch } : {}),
          });
          if (duringRetryLand && landCalls.filter((c) => c.leaseId === req.leaseId).length === 2)
            await duringRetryLand();
          await new Promise((r) => setTimeout(r, 15));
          activeLands--;
          if (
            conflictOnce &&
            (batchRepo
              ? landCalls.length <= 4
              : competingLease === req.leaseId || landCalls[conflictIndex]?.leaseId === req.leaseId) &&
            landCalls.filter((c) => c.leaseId === req.leaseId).length === 1
          ) {
            return {
              ok: false as const,
              kind: 'conflict' as const,
              conflictFiles: ['a.ts'],
              error: makeError('LANDING_CONFLICT', 'conflict'),
            };
          }
          return { ok: true as const };
        },
        abortLanding: async () => {},
        release: async () => {},
        verify,
      },
    });

    return {
      wsId,
      engine,
      eventStore,
      compileEnv,
      blobStore,
      turnRequests,
      landCalls,
      repairRequests,
      sync,
      verify,
      getMaxConcurrentLands: () => maxConcurrentLands,
    };
  }

  it('[PLAN-P07] only releases confirmed leases and keeps changes scoped to the selected plan', async () => {
    const { wsId, engine, landCalls } = setupEngine();
    const { host, client } = engine;
    const planId = asPlanId('delete-with-work');
    const outside = asLeaseId('unrelated');
    const execute = async (command: Parameters<typeof client.dispatch>[0]) => {
      const res = await client.dispatch(command);
      if (!res.ok) throw Error(res.error.message);
    };
    await execute({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: '删除验证',
      goal: '验收',
    });
    await execute({
      type: 'plan.branch_add',
      planId,
      kind: 'work',
      title: '执行任务',
      goal: '检查',
      agentId: asAgentId('developer'),
      includeGate: true,
      draft: false,
    });
    await waitUntil(async () => host.getPlan(planId)!.nodes.some((n) => n.status === 'awaiting_approval'));
    const workId = host.getPlan(planId)!.workIds[0]!;
    const mount = { type: 'lease.mount', strategy: 'worktree', workspaceId: wsId } as const;
    await execute({
      ...mount,
      leaseId: outside,
      owner: { kind: 'plan', planId: asPlanId('other') },
      branchName: 'keep',
    });
    await waitUntil(async () => host.getLease(outside)?.status === 'mounted');
    if (!host.listLeases().some((l) => l.owner.kind === 'work' && l.owner.workId === workId)) {
      const leaseId = asLeaseId('for-work');
      await execute({ ...mount, leaseId, owner: { kind: 'work', workId }, branchName: 'work/check' });
      await waitUntil(async () => host.getLease(leaseId)?.status === 'mounted');
    }
    const result = await client.deletePlan(planId);
    if (result.ok || !isPlanDeleteReview(result.error.details)) throw Error('缺少二次确认清单');
    const review = result.error.details;
    expect(review.leases.some((l) => l.id === outside)).toBe(false);
    expect(review.leases.some((l) => host.getLease(l.id)?.owner.kind === 'work')).toBe(true);
    const modified = { ...review, leases: review.leases.map((l) => ({ ...l, branches: ['keep'] })) };
    expect((await client.deletePlan(planId, modified)).ok).toBe(false);
    expect(review.leases.every((l) => host.getLease(l.id)?.status === 'mounted')).toBe(true);
    expect(await client.deletePlan(planId, review)).toMatchObject({ ok: true });
    expect(host.getPlan(planId)).toBeUndefined();
    expect(host.getLease(outside)?.status).toBe('mounted');
    expect(landCalls).toEqual([]);
  });

  it.each(['dirty', 'conflict', 'moved'])(
    '[GIT-S05] [PLAN-P12] binds work to the verified source after a refused sync (%s)',
    async (mode) => {
      const { wsId, engine, sync, verify, landCalls, repairRequests, turnRequests } = setupEngine();
      const { client, host } = engine;
      const planId = asPlanId('sync-' + mode);
      const plan = () => host.getPlan(planId)!;
      const execute = async (command: Parameters<typeof client.dispatch>[0]) => {
        const result = await client.dispatch(command);
        if (!result.ok) throw Error(result.error.message);
      };
      await execute({
        type: 'plan.create',
        planId,
        scope: { kind: 'workspace', workspaceId: wsId },
        title: '同步',
        goal: '在源工作树上验证',
      });
      await execute({
        type: 'plan.branch_add',
        planId,
        kind: 'branch_fork',
        title: '分支',
        branchName: 'feat/compact',
        baseBranch: 'main',
        draft: false,
      });
      await waitUntil(async () => plan().nodes[0]?.status === 'completed');
      const fork = plan().nodes[0]!;
      if (fork.kind !== 'branch_fork' || !fork.leaseId) throw Error('未创建分支');
      const leaseId = fork.leaseId;
      const source = host.getLease(leaseId)!;
      sync.mockResolvedValueOnce(
        mode === 'conflict'
          ? { ok: false, error: makeError('LANDING_CONFLICT', '冲突'), conflictFiles: ['one.ts'] }
          : { ok: false, error: makeError('GIT_FAILED', '本地修改会被覆盖', { dirty: true }) },
      );
      await execute({ type: 'lease.sync', leaseId, seenSeq: source.lastSeq });
      await waitUntil(
        async () => host.getLease(leaseId)?.status === (mode === 'conflict' ? 'conflict' : 'blocked'),
      );
      if (mode === 'moved') verify.mockResolvedValue({ intact: false });
      await execute({
        type: 'plan.branch_add',
        planId,
        parentNodeId: fork.id,
        kind: 'work',
        title: '验证',
        goal: '验证',
        agentId: asAgentId('developer'),
        includeGate: false,
        draft: false,
      });
      const task = () => plan().nodes.find((n) => n.title === '验证')!;
      await waitUntil(async () => task().status === 'failed' || task().status === 'completed');
      const n = task();
      if (n.kind !== 'work') throw Error('未创建工作');
      if (mode === 'dirty') {
        expect(n.status, n.deliverySummary).toBe('completed');
        expect(verify).toHaveBeenCalledWith({ workspaceId: wsId, leaseId });
        const work = await client.getWork(n.workId!);
        expect(work.ok && work.value.workspaces[wsId]).toMatchObject({
          leaseId,
          cwd: source.mount!.effectiveCwd,
        });
      } else {
        expect(n).toMatchObject({ status: 'failed', failedLeaseId: leaseId });
        expect(n.workId).toBeUndefined();
        if (mode === 'conflict') {
          expect(n.mergeConflictFiles).toEqual(['one.ts']);
          expect(n.deliverySummary).toContain('继续规划');
          await execute({
            type: 'plan.set_settings',
            planId,
            settings: { recovery: { mode: 'assisted', scope: 'node', maxAttempts: 2 } },
          });
          await waitUntil(async () => plan().recoveries?.[0]?.phase.status === 'awaiting_confirmation');
          expect(repairRequests[0]?.cwd).toBe(source.mount!.effectiveCwd);
          expect(turnRequests).toHaveLength(0);
          await execute({
            type: 'plan.repair_confirm',
            planId,
            repairId: plan().repairs![0]!.id,
            seenSeq: plan().lastSeq,
          });
          await waitUntil(async () => plan().recoveries?.[0]?.phase.status === 'succeeded');
          expect(turnRequests[0]?.cwd).toBe(source.mount!.effectiveCwd);
        }
      }
      expect(landCalls).toHaveLength(0);
    },
  );

  it('[PLAN-C11] resolves the exact completed transcript and rejects stale or spoofed references', async () => {
    const body = `${'长回复'.repeat(900)}结尾`;
    const { engine, wsId, blobStore, eventStore, compileEnv } = setupEngine(
      false,
      'main',
      0,
      false,
      undefined,
      undefined,
      undefined,
      body,
    );
    const planId = asPlanId('p-reply');
    const client = engine.client;
    await client.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: '规划',
      goal: '规划',
    });
    await client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'run',
      agentId: asAgentId('developer'),
      title: '单聊',
      goal: '讨论',
      draft: false,
    });
    await waitUntil(async () => {
      const plan = await client.getPlan(planId);
      return plan.ok && !!plan.value.nodes[0]?.latestCompletedReply;
    });
    const source = engine.host.getPlan(planId)!.nodes[0]!;
    const ref = source.latestCompletedReply!;
    expect(ref.preview).toHaveLength(2000);
    const plannerInput = { kind: 'conversation', sourceNodeId: source.id, turnId: ref.turnId } as const;
    const command = {
      type: 'plan.branch_add',
      kind: 'planner',
      planId,
      title: '规划',
      parentNodeId: source.id,
      plannerInput,
    } as const;
    expect(
      (await client.dispatch({ ...command, plannerInput: { ...plannerInput, turnId: asTurnId('stale') } }))
        .ok,
    ).toBe(false);
    expect((await client.dispatch({ ...command, parentNodeId: asPlanNodeId('bad') })).ok).toBe(false);
    const getBlob = blobStore.get.bind(blobStore);
    blobStore.get = async () => null;
    expect((await client.dispatch(command)).ok).toBe(false);
    blobStore.get = getBlob;
    expect((await client.dispatch(command)).ok).toBe(true);
    expect(
      (await client.dispatch({ ...command, plannerInput: { ...plannerInput, supplement: '限定' } })).ok,
    ).toBe(true);
    const plan = engine.host.getPlan(planId)!;
    const timer = new FakeTimer(true);
    const replay = createStudioEngine({
      eventStore,
      streamStore: new InMemoryStreamStore(),
      blobStore,
      clock: new FakeClock(2000),
      timer,
      ids: new SequentialIds(),
      engines: new InMemoryEngineRegistry(),
      compileEnv,
      promptAssembler: new SimplePromptAssembler(blobStore),
      nodeRunner: new SimulatedNodeRunner(timer, {}),
      credentials: new NoopTurnCredentialIssuer(),
    });
    await replay.host.recoverAll();
    expect(replay.host.getPlan(planId)?.nodes[0]?.latestCompletedReply).toEqual(ref);
    expect(plan.nodes.filter((n) => n.kind === 'planner').map((n) => n.goal)).toEqual([
      '请按所选引用规划任务',
      '限定',
    ]);
    expect(
      plan.timeline.flatMap((e) => (e.kind === 'note' && e.by === 'human' && e.anchorNodeId ? [e.text] : [])),
    ).toEqual(['请按所选引用规划任务', '限定']);
    expect(plan.nodes.filter((n) => n.kind === 'planner').map((n) => n.sourceRefs?.nodeIds)).toEqual([
      [source.id],
      [source.id],
    ]);
  });

  it('[PLAN-C02] compiles a local flow into a real Work without a catalog entry', async () => {
    const { wsId, engine } = setupEngine();
    const planId = asPlanId('inline-plan');
    await engine.client.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: '测试',
      goal: '任务',
    });
    const task = {
      id: 'verify',
      kind: 'task',
      name: '验收',
      executor: {
        kind: 'agent',
        agentRef: asAgentRef('developer'),
        prompt: { template: '验证 {{work.goal}}' },
      },
    } as const;
    const inlineFlow = {
      id: 'inline',
      profile: 'lite',
      schemaVersion: 1,
      name: '临时',
      nodes: [{ kind: 'start', id: 's', name: '开始' }, task, { kind: 'end', id: 'e', name: '结束' }],
      edges: [
        { from: 's', to: 'verify' },
        { from: 'verify', to: 'e' },
      ],
    } as const;
    const add = { type: 'plan.branch_add', planId, kind: 'work', title: '验收', inlineFlow } as const;
    expect((await engine.client.dispatch({ ...add, inlineFlow: { ...inlineFlow, edges: [] } })).ok).toBe(
      false,
    );
    expect(await engine.client.dispatch(add)).toMatchObject({ ok: true });
    const plan = await engine.client.getPlan(planId);
    if (!plan.ok) throw new Error('plan missing');
    const draft = plan.value.nodes.find((n) => n.kind === 'work');
    expect(draft).toMatchObject({ inlineFlow, draft: true });
    expect(
      (await engine.client.dispatch({ type: 'plan.branch_confirm', planId, planNodeIds: [draft!.id] })).ok,
    ).toBe(true);
    await waitUntil(async () => {
      const state = await engine.client.getPlan(planId);
      const node = state.ok ? state.value.nodes.find((n) => n.kind === 'work') : undefined;
      if (node?.kind !== 'work' || !node.workId) return false;
      const work = await engine.client.getWork(node.workId);
      return work.ok && work.value.plan.nodes.some((n) => n.id === 'verify');
    });
  });
  it('[PLAN-C01] spawns run node, syncs multi-turn deliverySummary, and only sends the selected complete turn to an explicitly linked run', async () => {
    const { wsId, engine, turnRequests } = setupEngine();
    const planId = asPlanId('plan_run_chain');
    await engine.client.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: 'Run Chain',
      goal: 'Chain chat nodes',
    });
    const plan0 = await engine.client.getPlan(planId);
    if (!plan0.ok) throw new Error('plan create failed');
    expect(plan0.value.nodes).toEqual([]);
    expect(plan0.value.edges).toEqual([]);

    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'run',
      title: '第一步对话',
      goal: '输出接口草稿',
      agentId: asAgentId('developer'),
      draft: false,
    });

    await waitUntil(async () => {
      const p = await engine.client.getPlan(planId);
      const n = p.ok ? p.value.nodes.find((x) => x.kind === 'run') : undefined;
      return Boolean(n && n.kind === 'run' && n.runId && n.status === 'completed');
    });

    const p1 = await engine.client.getPlan(planId);
    if (!p1.ok) throw new Error('missing plan');
    const firstRunNode = p1.value.nodes.find((x) => x.kind === 'run') as {
      id: ReturnType<typeof asPlanNodeId>;
      runId: ReturnType<typeof asRunId>;
      deliverySummary?: string;
    };
    expect(firstRunNode.deliverySummary).toContain('turn-1:');

    // Second turn updates deliverySummary
    await engine.client.dispatch({
      type: 'run.send',
      runId: firstRunNode.runId,
      text: '补充错误处理',
    });
    await waitUntil(async () => {
      const p = await engine.client.getPlan(planId);
      const n = p.ok ? p.value.nodes.find((x) => x.id === firstRunNode.id) : undefined;
      return Boolean(n?.deliverySummary?.includes('turn-2:'));
    });

    // Chain next run node downstream
    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId: firstRunNode.id,
      sourceRefs: { nodeIds: [firstRunNode.id], materialIds: [] },
      kind: 'run',
      title: '第二步对话',
      goal: '编写测试用例',
      agentId: asAgentId('developer'),
      draft: false,
    });

    await waitUntil(async () => {
      const p = await engine.client.getPlan(planId);
      const n = p.ok ? p.value.nodes.find((x) => x.title === '第二步对话') : undefined;
      return Boolean(n && n.status === 'completed');
    });
    expect(turnRequests.at(-1)?.prompt).toContain('本轮用户消息：补充错误处理');
    expect(turnRequests.at(-1)?.prompt).not.toContain('turn-1:');
    expect(turnRequests.at(-1)?.prompt).toContain('turn-2:');
  });

  it('[PLAN-C04] [PLAN-C05] enforces branch inheritance, cross-branch isolation, merge queue serialization, and [GIT-Q01] [GIT-L07] automatic main landing', async () => {
    const { wsId, engine, turnRequests, landCalls, getMaxConcurrentLands } = setupEngine();
    const planId = asPlanId('plan_branch_sys');
    await engine.client.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: 'Branch System Nodes',
      goal: 'Verify fork/merge nodes',
    });
    const plan0 = await engine.client.getPlan(planId);
    if (!plan0.ok) throw new Error('plan create failed');
    expect(plan0.value.nodes).toEqual([]);
    expect(plan0.value.edges).toEqual([]);

    // Fork A and Fork B
    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'branch_fork',
      title: 'Fork A',
      branchName: 'feat/a',
      baseBranch: 'main',
      draft: false,
    });
    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'branch_fork',
      title: 'Fork B',
      branchName: 'feat/b',
      baseBranch: 'main',
      draft: false,
    });

    await waitUntil(async () => {
      const p = await engine.client.getPlan(planId);
      const forks = p.ok ? p.value.nodes.filter((n) => n.kind === 'branch_fork') : [];
      return forks.length === 2 && forks.every((f) => f.status === 'completed' && f.leaseId);
    });

    const pForks = await engine.client.getPlan(planId);
    if (!pForks.ok) throw new Error('missing plan');
    const forkA = pForks.value.nodes.find((n) => n.title === 'Fork A') as Extract<
      PlanState['nodes'][number],
      { kind: 'branch_fork' }
    >;
    const forkB = pForks.value.nodes.find((n) => n.title === 'Fork B') as Extract<
      PlanState['nodes'][number],
      { kind: 'branch_fork' }
    >;

    // Single-parent run inherits Fork A cwd
    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId: forkA.id,
      kind: 'run',
      title: 'Single Branch Run',
      goal: 'Edit in A',
      agentId: asAgentId('developer'),
      draft: false,
    });
    await waitUntil(async () => {
      const p = await engine.client.getPlan(planId);
      return Boolean(
        p.ok && p.value.nodes.find((n) => n.title === 'Single Branch Run')?.status === 'completed',
      );
    });
    expect(turnRequests.at(-1)?.cwd).toBe(forkA.effectiveCwd);

    // Multi-parent cross-branch run inherits NO git branch (workspace root cwd)
    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeIds: [forkA.id, forkB.id],
      kind: 'run',
      title: 'Cross Branch Run',
      goal: 'Compare A and B',
      agentId: asAgentId('developer'),
      draft: false,
    });
    await waitUntil(async () => {
      const p = await engine.client.getPlan(planId);
      return Boolean(
        p.ok && p.value.nodes.find((n) => n.title === 'Cross Branch Run')?.status === 'completed',
      );
    });
    expect(turnRequests.at(-1)?.cwd).toBe('/repo');

    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId: forkA.id,
      kind: 'branch_merge',
      title: 'Merge A to main',
      targetBranch: 'main',

      draft: false,
    });
    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId: forkB.id,
      kind: 'branch_merge',
      title: 'Merge B to main',
      targetBranch: 'main',

      draft: false,
    });

    await waitUntil(async () => {
      const p = await engine.client.getPlan(planId);
      const merges = p.ok ? p.value.nodes.filter((n) => n.kind === 'branch_merge') : [];
      return merges.length === 2 && merges.every((m) => m.status === 'completed');
    });

    expect(landCalls).toHaveLength(2);
    expect(getMaxConcurrentLands()).toBe(1);
  });
  it.each([true, false])(
    '[GIT-Q02] [PLAN-P12] resumes a multi-source merge at the failed lease only',
    async (releaseFailed) => {
      const { wsId, engine, landCalls } = setupEngine(true, 'main', 1);
      const planId = asPlanId('multi-retry');
      const plan = () => engine.host.getPlan(planId)!;
      expect(
        (
          await engine.client.dispatch({
            type: 'plan.create',
            scope: { kind: 'workspace', workspaceId: wsId },
            planId,
            title: '多来源',
            goal: '按来源恢复',
          })
        ).ok,
      ).toBe(true);
      for (const branchName of ['feat/first', 'feat/second']) {
        expect(
          (
            await engine.client.dispatch({
              type: 'plan.branch_add',
              kind: 'branch_fork',
              planId,
              title: branchName,
              branchName,
              baseBranch: 'main',
              draft: false,
            })
          ).ok,
        ).toBe(true);
      }
      await waitUntil(
        async () =>
          plan().nodes.filter((n) => n.kind === 'branch_fork' && n.status === 'completed').length === 2,
      );
      const forks = plan().nodes.filter((n) => n.kind === 'branch_fork');
      const merge = () => plan().nodes.find((n) => n.kind === 'branch_merge')!;
      expect(
        (
          await engine.client.dispatch({
            type: 'plan.branch_add',
            kind: 'branch_merge',
            title: '合回两个分支',
            parentNodeIds: forks.map((n) => n.id),
            planId,
            targetBranch: 'main',
            releaseAfter: false,
            draft: false,
          })
        ).ok,
      ).toBe(true);
      await waitUntil(async () => merge()?.status === 'failed');
      expect(merge().failedLeaseId).toBe(forks[1]!.leaseId);
      if (releaseFailed) {
        const lost = engine.host.getLease(forks[1]!.leaseId!)!;
        expect(
          (await engine.client.dispatch({ type: 'lease.release', leaseId: lost.id, seenSeq: lost.lastSeq }))
            .ok,
        ).toBe(true);
        await waitUntil(async () => engine.host.getLease(lost.id)?.status === 'released');
        expect(engine.host.getLease(forks[0]!.leaseId!)?.status).toBe('mounted');
        const request = await engine.client.dispatch({
          type: 'assistant.chat',
          planId,
          anchorNodeId: merge().id,
          text: '继续规划',
        });
        expect(request.ok).toBe(false);
        if (!request.ok) expect(request.error.message).toContain('失效');
        expect(plan().repairs ?? []).toHaveLength(0);
        return;
      }
      expect(merge().mergedLeaseIds).toEqual([forks[0]!.leaseId]);
      expect(
        (
          await engine.client.dispatch({
            type: 'plan.node_retry',
            planId,
            planNodeId: merge().id,
            seenSeq: plan().lastSeq,
          })
        ).ok,
      ).toBe(true);
      await waitUntil(async () => merge().status === 'completed');
      expect(landCalls.map((c) => c.leaseId)).toEqual([
        forks[0]!.leaseId,
        forks[1]!.leaseId,
        forks[1]!.leaseId,
      ]);
      expect(merge().failedAttempts?.[0]?.leaseId).toBe(forks[1]!.leaseId);
      expect(merge().failedAttempts?.[0]?.conflictFiles).toEqual(['a.ts']);
    },
  );
  it.each([true, false])(
    '[GIT-L06] legacy landing terminates on a thrown preflight or a conflict and frees the queue',
    async (throws) => {
      const { engine, wsId, landCalls } = setupEngine(!throws, 'main', 0, throws);
      const planId = asPlanId('legacy-failure');
      const leaseId = asLeaseId('legacy-source');
      await engine.client.dispatch({
        type: 'plan.create',
        planId,
        scope: { kind: 'workspace', workspaceId: wsId },
        title: '旧版合入',
        goal: '保留现场',
      });
      expect(
        (
          await engine.client.dispatch({
            type: 'lease.mount',
            leaseId,
            owner: { kind: 'plan', planId },
            workspaceId: wsId,
            strategy: 'worktree',
            branchName: 'feat/legacy',
            targetBranch: 'main',
          })
        ).ok,
      ).toBe(true);
      await waitUntil(async () => engine.host.getLease(leaseId)?.status === 'mounted');
      const land = () => engine.host.getPlan(planId)?.nodes.find((n) => n.kind === 'land');
      expect(
        (
          await engine.client.dispatch({
            type: 'plan.branch_add',
            kind: 'land',
            planId,
            title: '旧版合入',
            targetBranch: 'main',
            draft: false,
          })
        ).ok,
      ).toBe(true);
      await waitUntil(async () => land()?.status === 'failed');
      expect(land()).toMatchObject({ failedLeaseId: leaseId, mergeStatus: throws ? 'idle' : 'conflict' });
      if (throws) expect(land()?.mergeErrorSummary).toContain('预检执行失败');
      else
        expect(land()).toMatchObject({
          mergeConflictFiles: ['a.ts'],
          mergeErrorSummary: expect.stringContaining('冲突'),
        });
      const next = asLeaseId('next-source');
      await engine.client.dispatch({
        type: 'lease.mount',
        leaseId: next,
        owner: { kind: 'plan', planId: asPlanId('second-landing') },
        workspaceId: wsId,
        strategy: 'worktree',
        branchName: 'feat/next',
        targetBranch: 'main',
      });
      await waitUntil(async () => engine.host.getLease(next)?.status === 'mounted');
      expect(
        (
          await engine.client.dispatch({
            type: 'lease.land',
            leaseId: next,
            seenSeq: engine.host.getLease(next)!.lastSeq,
            releaseAfter: false,
            targetBranch: 'main',
          })
        ).ok,
      ).toBe(true);
      expect(landCalls.at(-1)?.leaseId).toBe(next);
    },
  );

  it('[PLAN-P14] [PLAN-P12] batches four isolated conflicts, runs one smoke turn and dispatches downstream once', async () => {
    const { createTestSandbox } = await vi.importActual<{ createTestSandbox: () => TestSandbox }>(
      '@nan-studio/test-sandbox',
    );
    const sandbox = createTestSandbox();
    try {
      const repo = await sandbox.createGitRepo('batch', { initialFiles: { 'source.txt': 'base' } });
      const { wsId, engine, repairRequests, turnRequests, landCalls } = setupEngine(
        true,
        'main',
        0,
        false,
        undefined,
        { repo, sandbox },
      );
      const planId = asPlanId('batch');
      const snapshot = () => engine.host.getPlan(planId)!;
      expect(
        (
          await engine.client.dispatch({
            type: 'plan.create',
            scope: { kind: 'workspace', workspaceId: wsId },
            planId,
            title: '汇合',
            goal: '集中验证',
            settings: { recovery: { mode: 'automatic', scope: 'join_first', maxAttempts: 2 } },
          })
        ).ok,
      ).toBe(true);
      for (const index of [1, 2, 3, 4, 5]) {
        const branchName = `site-${index}`;
        expect(
          (
            await engine.client.dispatch({
              type: 'plan.branch_add',
              kind: 'branch_fork',
              planId,
              title: branchName,
              branchName,
              baseBranch: 'main',
              draft: false,
            })
          ).ok,
        ).toBe(true);
      }
      await waitUntil(
        async () =>
          snapshot().nodes.filter((n) => n.kind === 'branch_fork' && n.status === 'completed').length === 5,
        10000,
      );
      const sites = snapshot().nodes.filter((n) => n.kind === 'branch_fork');
      for (const site of sites)
        expect(
          (
            await engine.client.dispatch({
              type: 'plan.branch_add',
              kind: 'branch_merge',
              planId,
              parentNodeId: site.id,
              title: `合回${site.title}`,
              targetBranch: 'main',
              draft: true,
            })
          ).ok,
        ).toBe(true);
      const inputs = snapshot()
        .nodes.filter((n) => n.kind === 'branch_merge')
        .map((n) => n.id);
      expect(
        (
          await engine.client.dispatch({
            type: 'plan.join_add',
            planId,
            title: '汇合',
            dependsOn: inputs,
            draft: false,
          })
        ).ok,
      ).toBe(true);
      const junction = snapshot().nodes.find((n) => n.kind === 'join')!;
      expect(
        (
          await engine.client.dispatch({
            type: 'plan.branch_add',
            planId,
            parentNodeId: junction.id,
            title: '原下游',
            kind: 'run',
            agentId: asAgentId('developer'),
            draft: false,
          })
        ).ok,
      ).toBe(true);
      expect(
        (await engine.client.dispatch({ type: 'plan.branch_confirm', planId, planNodeIds: inputs })).ok,
      ).toBe(true);
      await waitUntil(async () => snapshot().nodes.filter((n) => n.status === 'failed').length === 4, 5000);
      await waitUntil(
        async () => snapshot().nodes.some((n) => n.title === '原下游' && n.status === 'completed'),
        5000,
      );
      expect(repairRequests).toHaveLength(1);
      expect(repairRequests[0]).toMatchObject({ repairPolicy: { managed: true, siteCount: 4 } });
      for (const id of inputs) expect(repairRequests[0]?.prompt).toContain(id);
      const record = snapshot().recoveries![0]!;
      expect(record.failures).toHaveLength(4);
      expect(record.successfulNodeIds).toHaveLength(1);
      const successful = snapshot().nodes.find((n) => n.id === record.successfulNodeIds[0])!;
      expect(successful.deliverySummary).toBeTruthy();
      expect(repairRequests[0]?.prompt).toContain(successful.deliverySummary);
      expect(snapshot().nodes.filter((n) => n.title === '原下游' && n.status === 'completed')).toHaveLength(
        1,
      );
      expect(turnRequests).toHaveLength(6);
      for (const [i, f] of record.failures.entries()) {
        const leaseId = snapshot().nodes.find((n) => n.id === f.nodeId)!.failedLeaseId!;
        expect(turnRequests[i]?.cwd).toBe(join(repo, '.worktrees', leaseId));
        expect(
          (await sandbox.runGit(turnRequests[i]!.cwd!, ['branch', '--show-current'])).stdout.trim(),
        ).toBe(engine.host.getLease(leaseId)?.branchName);
        expect(landCalls.filter((x) => x.leaseId === leaseId)).toHaveLength(2);
      }
      expect(turnRequests.filter((t) => t.prompt.includes('一次集成验证'))).toHaveLength(1);
      expect(landCalls).toHaveLength(9);
      expect(record.phase.status).toBe('succeeded');
    } finally {
      await sandbox.dispose();
    }
  }, 20000);
  it.each([true, false, 'automatic', 'assisted', 'cancel', 'delayed', 'landing'] as const)(
    '[PLAN-C09] [WS-R06] [GIT-Q02] [GIT-L06] [GIT-R01] [PLAN-P13] [PLAN-P12] mixed manual and automatic landings and generic conflict repair %s',
    async (mode) => {
      let finishTurn = () => {};
      let stopRequested = false;
      const releaseBeforeExecution = mode === true;
      const automatic = typeof mode === 'string';
      const { wsId, engine, landCalls, getMaxConcurrentLands, repairRequests, turnRequests } = setupEngine(
        true,
        'main',
        0,
        false,
        mode === 'delayed'
          ? async (signal) => {
              if (stopRequested) return;
              await new Promise<void>((resolve) => {
                finishTurn = resolve;
                signal.addEventListener(
                  'abort',
                  () => {
                    stopRequested = true;
                  },
                  { once: true },
                );
              });
            }
          : undefined,
        undefined,
        mode === 'landing'
          ? async () => {
              await new Promise<void>((resolve) => {
                finishTurn = resolve;
                stopRequested = true;
              });
            }
          : undefined,
      );
      const planId = asPlanId('queue_conflict');
      const gate = automatic
        ? await engine.host.acquireExternalLock({ lockId: 'global:auto-recovery' })
        : undefined;
      expect(
        (
          await engine.client.dispatch({
            type: 'plan.create',
            scope: { kind: 'workspace', workspaceId: wsId },
            planId,
            ...(automatic
              ? {
                  settings: {
                    recovery: {
                      mode:
                        mode === 'cancel' || mode === 'delayed' || mode === 'landing'
                          ? ('automatic' as const)
                          : mode,
                      scope: 'join_first' as const,
                      maxAttempts: 2,
                    },
                  },
                }
              : {}),
            title: '排队恢复',
            goal: '验证不同合入来源',
          })
        ).ok,
      ).toBe(true);
      for (const branchName of ['feat/one', 'feat/two', 'feat/three', 'feat/parent']) {
        expect(
          (
            await engine.client.dispatch({
              type: 'plan.branch_add',
              kind: 'branch_fork',
              title: branchName,
              branchName,
              baseBranch: 'main',
              planId,
              draft: false,
            })
          ).ok,
        ).toBe(true);
      }
      const nodes = () => engine.host.getPlan(planId)?.nodes ?? [];
      await waitUntil(
        async () => nodes().filter((n) => n.kind === 'branch_fork' && n.status === 'completed').length === 4,
      );
      const [one, two, three] = nodes().filter((n) => n.kind === 'branch_fork');
      if (!one || !two?.leaseId || !three) throw new Error('来源分支未挂载');
      await engine.client.dispatch({
        type: 'plan.branch_add',
        kind: 'branch_merge',
        parentNodeId: one.id,
        title: '首个合回',
        planId,
        targetBranch: 'main',
        draft: false,
      });
      const merge = () => nodes().find((n) => n.title === '首个合回');
      await waitUntil(async () => landCalls.length > 0);
      expect(engine.host.getLocks().landingQueues).toContainEqual(
        expect.objectContaining({
          targetBranch: 'main',
          capacity: 1,
          members: [expect.objectContaining({ status: 'running', leaseId: one.leaseId })],
        }),
      );
      const downstream = await engine.client.dispatch({
        type: 'plan.branch_add',
        kind: 'run',
        parentNodeId: merge()!.id,
        planId,
        title: '受阻下游',
        draft: false,
      });
      expect(downstream.ok).toBe(true);
      const lease = engine.host.getLease(two.leaseId)!;
      const manual = engine.client.dispatch({
        type: 'lease.land',
        leaseId: lease.id,
        seenSeq: lease.lastSeq,
        targetBranch: 'main',
        releaseAfter: false,
      });
      await engine.client.dispatch({
        type: 'plan.branch_add',
        kind: 'branch_merge',
        parentNodeId: three.id,
        planId,
        title: '不同目标',
        targetBranch: 'feat/parent',
        draft: false,
      });
      expect((await manual).ok).toBe(true);
      await waitUntil(async () => nodes().find((n) => n.title === '不同目标')?.status === 'completed');
      expect(merge()).toMatchObject({
        status: 'failed',
        mergeStatus: 'conflict',
        mergeConflictFiles: ['a.ts'],
      });
      expect(engine.host.getLease(one.leaseId!)?.status).toBe('conflict');
      if (mode === 'automatic' || mode === 'landing')
        await waitUntil(
          async () => engine.host.getPlan(planId)?.recoveries?.[0]?.phase.status === 'waiting_lock',
        );
      if (mode !== 'automatic') expect(nodes().find((n) => n.title === '受阻下游')?.status).toBe('pending');
      expect(landCalls.filter((c) => c.targetBranch === 'main').map((c) => c.leaseId)).toEqual([
        one.leaseId,
        two.leaseId,
      ]);
      expect(getMaxConcurrentLands()).toBe(2);

      // [PLAN-P12] Proposal and execution must both use the failed source, even in conflict.
      const failed = merge()!;
      const cwd = engine.host.getLease(one.leaseId!)?.mount?.effectiveCwd;
      if (!automatic) expect(cwd).toBeTruthy();
      if (automatic) {
        const snapshot = () => engine.host.getPlan(planId)!;
        await waitUntil(async () => !!snapshot().recoveries?.length);
        if (mode === 'assisted') {
          await waitUntil(async () => snapshot().recoveries?.[0]?.phase.status === 'awaiting_confirmation');
          expect(turnRequests).toHaveLength(0);
          expect(
            (
              await engine.client.dispatch({
                type: 'plan.repair_confirm',
                planId,
                repairId: snapshot().repairs![0]!.id,
                seenSeq: snapshot().lastSeq,
              })
            ).ok,
          ).toBe(true);
        }
        await waitUntil(async () => snapshot().recoveries?.[0]?.phase.status === 'waiting_lock');
        expect(turnRequests).toHaveLength(0);
        expect(
          Object.values(engine.host.getLocks().buckets).some((bucket) =>
            bucket.waiters.some((w) => w.owner.kind === 'plan_node' && w.owner.planId === planId),
          ),
        ).toBe(true);
        if (!gate) throw new Error('未创建测试闸门');
        if (mode === 'cancel') {
          const rec = snapshot().recoveries![0]!;
          expect(
            (
              await engine.client.dispatch({
                type: 'plan.recovery_cancel',
                planId,
                recoveryId: rec.id,
                seenSeq: snapshot().lastSeq,
              })
            ).ok,
          ).toBe(true);
          expect(snapshot().recoveries?.[0]?.phase.status).toBe('cancelled');
          expect(Object.values(engine.host.getLocks().buckets).every((b) => !b.waiters.length)).toBe(true);
          expect(snapshot().repairs).toHaveLength(0);
        }
        engine.host.releaseExternalLock({ bucket: gate.bucket, leaseToken: gate.leaseToken });
        if (mode === 'cancel') {
          expect(turnRequests).toHaveLength(0);
          return;
        }
        if (mode === 'delayed' || mode === 'landing') {
          await waitUntil(async () => (mode === 'landing' ? stopRequested : turnRequests.length === 1));
          const other = asPlanId('queued-repair');
          const second = () => engine.host.getPlan(other)!;
          if (mode === 'delayed') {
            expect(
              (
                await engine.client.dispatch({
                  type: 'plan.create',
                  scope: { kind: 'workspace', workspaceId: wsId },
                  planId: other,
                  title: '排队规划',
                  goal: '验证互斥',
                  settings: { recovery: { mode: 'automatic', scope: 'node', maxAttempts: 1 } },
                })
              ).ok,
            ).toBe(true);
            expect(
              (
                await engine.client.dispatch({
                  type: 'plan.branch_add',
                  planId: other,
                  kind: 'branch_fork',
                  title: '新现场',
                  branchName: 'feat/competing',
                  baseBranch: 'main',
                  draft: false,
                })
              ).ok,
            ).toBe(true);
            await waitUntil(async () =>
              second().nodes.some((n) => n.kind === 'branch_fork' && n.status === 'completed'),
            );
            const origin = second().nodes.find((n) => n.kind === 'branch_fork')!;
            expect(
              (
                await engine.client.dispatch({
                  type: 'plan.branch_add',
                  kind: 'branch_merge',
                  planId: other,
                  parentNodeId: origin.id,
                  title: '第二规划合回',
                  targetBranch: 'main',
                  draft: false,
                })
              ).ok,
            ).toBe(true);
            await waitUntil(async () => second().recoveries?.[0]?.phase.status === 'waiting_lock');
          }
          const waiting =
            mode === 'landing'
              ? await engine.host.acquireExternalLock({ lockId: 'global:auto-recovery' })
              : undefined;
          const bucket = gate.bucket;
          if (waiting) expect(waiting.granted).toBe(false);
          const recovery = snapshot().recoveries![0]!;
          try {
            expect(
              (
                await engine.client.dispatch({
                  type: 'plan.recovery_cancel',
                  planId,
                  recoveryId: recovery.id,
                  seenSeq: snapshot().lastSeq,
                })
              ).ok,
            ).toBe(true);
            await waitUntil(async () => stopRequested);
            expect(engine.host.getLocks().buckets[bucket]?.holders[0]?.owner).toMatchObject({
              kind: 'plan_node',
              planId,
            });
            expect(engine.host.getLocks().buckets[bucket]?.waiters).toHaveLength(1);
            if (mode === 'delayed') {
              expect(turnRequests).toHaveLength(1);
              expect(engine.host.getLocks().buckets[bucket]?.waiters[0]?.owner).toMatchObject({
                kind: 'plan_node',
                planId: other,
              });
            }
          } finally {
            finishTurn();
          }
          if (waiting) {
            await waitUntil(
              async () => engine.host.getLocks().buckets[bucket]?.holders[0]?.owner.kind === 'external',
            );
            engine.host.releaseExternalLock({ bucket, leaseToken: waiting.leaseToken });
          } else {
            await waitUntil(async () => second().recoveries?.[0]?.phase.status === 'succeeded');
            expect(turnRequests).toHaveLength(2);
            expect(engine.host.getLocks().buckets[bucket]?.holders).toHaveLength(0);
          }
          expect(landCalls.filter((c) => c.leaseId === one.leaseId)).toHaveLength(mode === 'landing' ? 2 : 1);
          return;
        }
        await waitUntil(async () => snapshot().recoveries?.[0]?.phase.status === 'succeeded');
        expect(repairRequests).toHaveLength(1);
        expect(engine.host.getLocks().landingQueues ?? []).toHaveLength(0);
        expect(landCalls.filter((c) => c.leaseId === one.leaseId)).toHaveLength(2);
        expect(
          Object.entries(engine.host.getLocks().buckets).find(
            ([id]) => id === 'res:global:auto-recovery',
          )?.[1].holders,
        ).toHaveLength(0);
        expect(turnRequests[0]?.cwd).toBe(repairRequests[0]?.cwd);
        expect(turnRequests[0]?.cwd).toContain(one.leaseId);
        expect(merge()?.status).toBe('failed');
        await waitUntil(async () => nodes().find((n) => n.title === '受阻下游')?.status !== 'pending');
        return;
      }
      const chat = await engine.client.dispatch({
        type: 'assistant.chat',
        planId,
        anchorNodeId: failed.id,
        text: '继续规划',
      });
      expect(chat.ok).toBe(true);
      await waitUntil(async () => repairRequests.length > 0);
      expect(repairRequests[0]).toMatchObject({ repairPolicy: { managed: false, anchorId: failed.id } });
      expect(repairRequests[0]?.cwd).toBe(cwd);
      for (const value of ['a.ts', 'feat/one', 'main', '受阻下游', '执行记录', '产物'])
        expect(repairRequests[0]?.repairBrief?.text).toContain(value);
      expect(repairRequests[0]?.prompt).toBe('继续规划');
      await waitUntil(async () => !!engine.host.getPlan(planId)?.repairs?.length);
      const plan = engine.host.getPlan(planId)!;
      expect(plan.timeline).toContainEqual(
        expect.objectContaining({ kind: 'note', by: 'human', anchorNodeId: failed.id, text: '继续规划' }),
      );
      const proposal = plan.repairs![0]!;
      if (releaseBeforeExecution) {
        const source = engine.host.getLease(one.leaseId!)!;
        await engine.client.dispatch({ type: 'lease.release', leaseId: source.id, seenSeq: source.lastSeq });
        await waitUntil(async () => engine.host.getLease(source.id)?.status === 'released');
      }
      const confirm = await engine.client.dispatch({
        type: 'plan.repair_confirm',
        planId,
        repairId: proposal.id,
        seenSeq: plan.lastSeq,
      });
      expect(confirm.ok).toBe(true);
      if (releaseBeforeExecution) {
        await waitUntil(async () => nodes().some((n) => n.repairOf === failed.id && n.status === 'failed'));
        expect(turnRequests).toHaveLength(0);
        expect(nodes().find((n) => n.title === '受阻下游')?.status).toBe('pending');
        return;
      }
      await waitUntil(async () => nodes().some((n) => n.repairOf === failed.id && n.status === 'completed'));
      expect(turnRequests[0]?.cwd).toBe(cwd);
      expect(merge()).toMatchObject({ status: 'failed', mergeConflictFiles: ['a.ts'] });
      await waitUntil(async () => nodes().find((n) => n.title === '受阻下游')?.status !== 'pending');
    },
  );
  it('[PLAN-P10] [PLAN-C05] respects explicit baseBranch on branch_fork instead of locking back to upstream parent branch', async () => {
    const { wsId, engine } = setupEngine(false, 'develop');
    const planId = asPlanId('plan_explicit_base');
    await engine.client.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: 'Explicit Base Branch',
      goal: 'Allow selecting target/base branch when forking',
    });
    const plan0 = await engine.client.getPlan(planId);
    if (!plan0.ok) throw new Error('plan create failed');
    expect(plan0.value.nodes).toEqual([]);
    expect(plan0.value.edges).toEqual([]);

    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'branch_fork',
      title: 'Stale',
      branchName: 'feat/stale',
      baseBranch: 'deleted',
      draft: false,
    });
    await waitUntil(
      async () =>
        engine.host.getPlan(planId)?.nodes.some((n) => n.title === 'Stale' && n.status === 'failed') ?? false,
    );
    expect(engine.host.getPlan(planId)?.nodes.find((n) => n.title === 'Stale')).toMatchObject({
      errorMessage: expect.stringContaining('重新选择'),
    });

    expect(engine.host.listPlans().find((plan) => plan.id === planId)?.attentionNodes).toContainEqual(
      expect.objectContaining({
        kind: 'failed',
        nodeId: engine.host.getPlan(planId)?.nodes.find((n) => n.title === 'Stale')?.id,
        title: 'Stale',
        reason: expect.stringContaining('重新选择'),
      }),
    );

    // Parent fork from the workspace baseline
    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'branch_fork',
      title: 'Fork Parent',
      branchName: 'feat/parent',
      baseBranch: 'develop',
      draft: false,
    });
    await waitUntil(async () => {
      const p = await engine.client.getPlan(planId);
      const f = p.ok ? p.value.nodes.find((n) => n.title === 'Fork Parent') : undefined;
      return Boolean(f && f.kind === 'branch_fork' && f.status === 'completed' && f.leaseId);
    });
    const p1 = await engine.client.getPlan(planId);
    if (!p1.ok) throw new Error('missing plan');
    const forkParent = p1.value.nodes.find((n) => n.title === 'Fork Parent') as Extract<
      PlanState['nodes'][number],
      { kind: 'branch_fork' }
    >;

    expect(p1.value.edges).toEqual([]);
    expect(forkParent).toMatchObject({ baseBranch: 'develop', targetBranch: 'develop' });

    // Child fork explicitly targeting `develop` must NOT be locked back to `feat/parent`
    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId: forkParent.id,
      kind: 'branch_fork',
      title: 'Fork From Develop',
      branchName: 'feat/from-dev',
      baseBranch: 'develop',
      draft: false,
    });
    // Nested fork without explicit baseBranch inherits `feat/parent`
    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId: forkParent.id,
      kind: 'branch_fork',
      title: 'Fork Nested Default',
      branchName: 'feat/nested',
      draft: false,
    });

    await waitUntil(async () => {
      const p = await engine.client.getPlan(planId);
      const forks = p.ok ? p.value.nodes.filter((n) => n.kind === 'branch_fork') : [];
      return (
        forks.length === 4 &&
        forks.every(
          (f) =>
            f.kind === 'branch_fork' &&
            (f.title === 'Stale' ? f.status === 'failed' : f.status === 'completed' && f.leaseId),
        )
      );
    });

    const p2 = await engine.client.getPlan(planId);
    if (!p2.ok) throw new Error('missing plan');
    const forkDevelop = p2.value.nodes.find((n) => n.title === 'Fork From Develop') as Extract<
      PlanState['nodes'][number],
      { kind: 'branch_fork' }
    >;
    const forkNested = p2.value.nodes.find((n) => n.title === 'Fork Nested Default') as Extract<
      PlanState['nodes'][number],
      { kind: 'branch_fork' }
    >;
    expect(forkDevelop.baseBranch).toBe('develop');
    expect(forkDevelop.targetBranch).toBe('develop');
    expect(p2.value.edges).toContainEqual(
      expect.objectContaining({ from: forkParent.id, to: forkNested.id }),
    );
    expect(forkNested.baseBranch).toBe('feat/parent');
    expect(forkNested.targetBranch).toBe('feat/parent');
  });

  it('[WEB-N02] [PLAN-C01] projects planId onto plan run nodes (including legacy streams) and cleans up on deletePlan', async () => {
    const { wsId, engine, eventStore, compileEnv } = setupEngine();
    const planId = asPlanId('plan_ownership_1');
    const standaloneRunId = asRunId('run_standalone_visible');

    // 1. Standalone chat run has no planId and counts as standalone
    await engine.client.dispatch({
      type: 'run.create',
      runId: standaloneRunId,
      agentId: asAgentId('developer'),
      workspaceId: wsId,
      title: '独立单聊',
    });

    // 2. Plan run node + assistant chat + child work
    await engine.client.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId: wsId },
      canvasIsolation: 'direct',
      title: 'Ownership Plan',
      goal: 'Keep plan runs isolated',
    });
    const plan0 = await engine.client.getPlan(planId);
    if (!plan0.ok) throw new Error('missing plan');
    expect(plan0.value.nodes).toEqual([]);

    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'run',
      title: '规划内对话节点',
      goal: '分析接口边界',
      agentId: asAgentId('developer'),
      draft: false,
    });
    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'work',
      title: '规划内子工作',
      goal: '执行子流',
      agentId: asAgentId('developer'),
      draft: false,
    });

    await waitUntil(async () => {
      const p = await engine.client.getPlan(planId);
      const runNode = p.ok ? p.value.nodes.find((n) => n.kind === 'run') : undefined;
      const workNode = p.ok ? p.value.nodes.find((n) => n.kind === 'work') : undefined;
      return Boolean(
        runNode?.kind === 'run' &&
          runNode.runId &&
          runNode.status === 'completed' &&
          workNode?.kind === 'work' &&
          workNode.workId,
      );
    });

    const p1 = await engine.client.getPlan(planId);
    if (!p1.ok) throw new Error('missing plan');
    const runNode = p1.value.nodes.find((n) => n.kind === 'run') as Extract<
      PlanState['nodes'][number],
      { kind: 'run' }
    >;
    const planRunId = runNode.runId!;

    const runStateRes = await engine.client.getRun(planRunId);
    expect(runStateRes.ok).toBe(true);
    if (runStateRes.ok) {
      expect(runStateRes.value.origin.kind).toBe('chat');
      if (runStateRes.value.origin.kind === 'chat') {
        expect(runStateRes.value.origin.planId).toBe(planId);
        expect(runStateRes.value.origin.planNodeId).toBe(runNode.id);
      }
    }

    const runsRes = await engine.client.listRuns();
    expect(runsRes.ok).toBe(true);
    if (runsRes.ok) {
      const standaloneSummary = runsRes.value.find((r) => r.id === standaloneRunId);
      const planNodeSummary = runsRes.value.find((r) => r.id === planRunId);
      const workRuns = runsRes.value.filter((r) => r.origin.kind === 'work');

      expect(standaloneSummary?.planId).toBeUndefined();
      expect(standaloneSummary && isStandaloneChatRun(standaloneSummary)).toBe(true);

      expect(planNodeSummary?.planId).toBe(planId);
      expect(planNodeSummary?.planNodeId).toBe(runNode.id);
      expect(planNodeSummary && getRunPlanId(planNodeSummary)).toBe(planId);
      expect(planNodeSummary && isStandaloneChatRun(planNodeSummary)).toBe(false);

      expect(workRuns.length).toBeGreaterThan(0);
      for (const wr of workRuns) {
        expect(wr.planId).toBe(planId);
        expect(isStandaloneChatRun(wr)).toBe(false);
      }
    }

    // 3. Legacy persisted run without origin.planId still resolves planId via planRunLinks on restart
    const legacyPlanId = asPlanId('plan_legacy_1');
    const legacyRunId = asRunId('run_legacy_node');
    const legacyNodeId = asPlanNodeId('n_legacy_run');
    await eventStore.append(makeStreamId('run', legacyRunId), 0, [
      {
        streamId: makeStreamId('run', legacyRunId),
        seq: 1,
        eventId: asEventId('ev_leg_1'),
        occurredAtMs: 1000,
        type: 'run.opened',
        payload: {
          runId: legacyRunId,
          title: '旧版画布对话',
          origin: { kind: 'chat', agentId: asAgentId('developer'), workspaceId: wsId },
          config: {
            engine: 'codex',
            cwd: '/repo',
            capabilities: {
              resume: true,
              permissionModes: ['read_only', 'auto'],
              toolFilter: 'none',
              systemPrompt: 'fold_into_prompt',
              images: 'none',
              mcp: 'via_assets_sync',
            },
            workspaceId: wsId,
          },
        },
      },
    ]);
    await eventStore.append(makeStreamId('plan', legacyPlanId), 0, [
      {
        streamId: makeStreamId('plan', legacyPlanId),
        seq: 1,
        eventId: asEventId('ev_leg_p1'),
        occurredAtMs: 1000,
        type: 'plan.created',
        payload: {
          planId: legacyPlanId,
          scope: { kind: 'workspace', workspaceId: wsId },
          workTypeId: 'general',
          brief: { title: 'Legacy Plan', goal: 'Test legacy projection', revision: 1 },
          canvasIsolation: 'parallel',
          branchAssist: 'propose',
          joinAssist: 'propose',
          settings: {
            workTypeId: 'general',
            isolation: 'parallel',
            branchAssist: 'propose',
            joinAssist: 'propose',
          },
        },
      },
      {
        streamId: makeStreamId('plan', legacyPlanId),
        seq: 2,
        eventId: asEventId('ev_leg_p2'),
        occurredAtMs: 1001,
        type: 'plan.branch_added',
        payload: {
          node: {
            id: legacyNodeId,
            kind: 'run',
            title: '旧版对话节点',
            draft: false,
            status: 'completed',
            runId: legacyRunId,
          },
          edgeIds: [],
        },
      },
    ]);

    const registry2 = new InMemoryEngineRegistry();
    const restartedBlobStore = new InMemoryBlobStore();
    const restartedTimer = new FakeTimer(true);
    const restarted = createStudioEngine({
      eventStore,
      streamStore: new InMemoryStreamStore(),
      blobStore: restartedBlobStore,
      clock: new FakeClock(2000),
      timer: restartedTimer,
      ids: new SequentialIds(),
      engines: registry2,
      compileEnv,
      promptAssembler: new SimplePromptAssembler(restartedBlobStore),
      nodeRunner: new SimulatedNodeRunner(restartedTimer, {}),
      credentials: new NoopTurnCredentialIssuer(),
    });
    await restarted.host.recoverAll();
    const restartedRuns = await restarted.client.listRuns();
    expect(restartedRuns.ok).toBe(true);
    if (restartedRuns.ok) {
      const legacySummary = restartedRuns.value.find((r) => r.id === legacyRunId);
      expect(legacySummary?.planId).toBe(legacyPlanId);
      expect(legacySummary?.planNodeId).toBe(legacyNodeId);
      expect(legacySummary && isStandaloneChatRun(legacySummary)).toBe(false);
    }

    // 4. deletePlan removes plan-owned chat runs (including legacy run nodes) while keeping standalone runs intact
    expect((await restarted.client.deletePlan(planId)).ok).toBe(true);
    expect((await restarted.client.deletePlan(legacyPlanId)).ok).toBe(true);
    expect((await restarted.client.getRun(planRunId)).ok).toBe(false);
    expect((await restarted.client.getRun(legacyRunId)).ok).toBe(false);
    expect((await restarted.client.getRun(standaloneRunId)).ok).toBe(true);
  });

  it('[WEB-N02] [PLAN-C01] retains plan ownership across non-archived run node removal and restart until deletePlan', async () => {
    const { wsId, engine, eventStore, compileEnv } = setupEngine();
    const legacyPlanId = asPlanId('plan_legacy_removed_run');
    const legacyRunId = asRunId('run_legacy_removed');
    const legacyNodeId = asPlanNodeId('n_legacy_removed');
    const standaloneRunId = asRunId('run_standalone_keep');

    await engine.client.dispatch({
      type: 'run.create',
      runId: standaloneRunId,
      agentId: asAgentId('developer'),
      workspaceId: wsId,
      title: '独立单聊',
    });

    // Legacy run stream without origin.planId + plan with non-completed run node (non-archived on remove)
    await eventStore.append(makeStreamId('run', legacyRunId), 0, [
      {
        streamId: makeStreamId('run', legacyRunId),
        seq: 1,
        eventId: asEventId('ev_rem_r1'),
        occurredAtMs: 1000,
        type: 'run.opened',
        payload: {
          runId: legacyRunId,
          title: '旧版待移除规划对话',
          origin: { kind: 'chat', agentId: asAgentId('developer'), workspaceId: wsId },
          config: {
            engine: 'codex',
            cwd: '/repo',
            capabilities: {
              resume: true,
              permissionModes: ['read_only', 'auto'],
              toolFilter: 'none',
              systemPrompt: 'fold_into_prompt',
              images: 'none',
              mcp: 'via_assets_sync',
            },
            workspaceId: wsId,
          },
        },
      },
    ]);
    await eventStore.append(makeStreamId('plan', legacyPlanId), 0, [
      {
        streamId: makeStreamId('plan', legacyPlanId),
        seq: 1,
        eventId: asEventId('ev_rem_p1'),
        occurredAtMs: 1000,
        type: 'plan.created',
        payload: {
          planId: legacyPlanId,
          scope: { kind: 'workspace', workspaceId: wsId },
          workTypeId: 'general',
          brief: { title: 'Legacy Removed Plan', goal: 'Test removal + restart', revision: 1 },
          canvasIsolation: 'direct',
          branchAssist: 'propose',
          joinAssist: 'propose',
          settings: {
            workTypeId: 'general',
            isolation: 'direct',
            branchAssist: 'propose',
            joinAssist: 'propose',
          },
        },
      },
      {
        streamId: makeStreamId('plan', legacyPlanId),
        seq: 2,
        eventId: asEventId('ev_rem_p2'),
        occurredAtMs: 1001,
        type: 'plan.branch_added',
        payload: {
          node: {
            id: legacyNodeId,
            kind: 'run',
            title: '旧版对话节点',
            draft: false,
            status: 'pending',
          },
          by: 'human',
        },
      },
      {
        streamId: makeStreamId('plan', legacyPlanId),
        seq: 3,
        eventId: asEventId('ev_rem_p3'),
        occurredAtMs: 1002,
        type: 'plan.node_synced',
        payload: {
          planNodeId: legacyNodeId,
          runId: legacyRunId,
          nodeStatus: 'failed',
        },
      },
    ]);

    // Step 1: Start host, verify recovery, then non-archived remove the run node
    const timer1 = new FakeTimer(true);
    const blobs1 = new InMemoryBlobStore();
    const host1 = createStudioEngine({
      eventStore,
      streamStore: new InMemoryStreamStore(),
      blobStore: blobs1,
      clock: new FakeClock(1500),
      timer: timer1,
      ids: new SequentialIds(),
      engines: new InMemoryEngineRegistry(),
      compileEnv,
      promptAssembler: new SimplePromptAssembler(blobs1),
      nodeRunner: new SimulatedNodeRunner(timer1, {}),
      credentials: new NoopTurnCredentialIssuer(),
    });
    await host1.host.recoverAll();

    expect(
      (
        await host1.client.dispatch({
          type: 'plan.branch_remove',
          planId: legacyPlanId,
          planNodeId: legacyNodeId,
        })
      ).ok,
    ).toBe(true);

    const planAfterRemove = await host1.client.getPlan(legacyPlanId);
    expect(planAfterRemove.ok).toBe(true);
    if (planAfterRemove.ok) {
      expect(planAfterRemove.value.nodes.some((n) => n.id === legacyNodeId)).toBe(false);
    }
    await waitUntil(async () => {
      const r = await host1.client.getRun(legacyRunId);
      return r.ok && r.value.status === 'closed';
    });

    // Step 2: Restart host from eventStore and verify the removed legacy run still carries plan ownership
    const timer2 = new FakeTimer(true);
    const blobs2 = new InMemoryBlobStore();
    const host2 = createStudioEngine({
      eventStore,
      streamStore: new InMemoryStreamStore(),
      blobStore: blobs2,
      clock: new FakeClock(2000),
      timer: timer2,
      ids: new SequentialIds(),
      engines: new InMemoryEngineRegistry(),
      compileEnv,
      promptAssembler: new SimplePromptAssembler(blobs2),
      nodeRunner: new SimulatedNodeRunner(timer2, {}),
      credentials: new NoopTurnCredentialIssuer(),
    });
    await host2.host.recoverAll();

    const runsAfterRestart = await host2.client.listRuns();
    expect(runsAfterRestart.ok).toBe(true);
    if (runsAfterRestart.ok) {
      const legacySummary = runsAfterRestart.value.find((r) => r.id === legacyRunId);
      expect(legacySummary).toBeDefined();
      expect(legacySummary?.planId).toBe(legacyPlanId);
      expect(legacySummary?.planNodeId).toBe(legacyNodeId);
      expect(legacySummary && isStandaloneChatRun(legacySummary)).toBe(false);

      const standaloneSummary = runsAfterRestart.value.find((r) => r.id === standaloneRunId);
      expect(standaloneSummary && isStandaloneChatRun(standaloneSummary)).toBe(true);
    }

    // Step 3: deletePlan cleans up the legacy run stream even though its node was already removed
    expect((await host2.client.deletePlan(legacyPlanId)).ok).toBe(true);
    expect((await host2.client.getRun(legacyRunId)).ok).toBe(false);
    expect((await host2.client.getRun(standaloneRunId)).ok).toBe(true);
  });
});
