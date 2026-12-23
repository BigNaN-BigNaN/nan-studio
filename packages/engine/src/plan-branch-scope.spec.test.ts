import {
  asAgentId,
  asAgentRef,
  asLeaseId,
  asNodeId,
  asPlanEdgeId,
  asPlanId,
  asPlanNodeId,
  type asRunId,
  asWorkId,
  asWorkspaceId,
  type EngineStatus,
  initialPlanState,
  type LeaseId,
  type LeaseState,
  type PlanState,
  type WorkState,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import { createStudioEngine } from './factory.js';
import {
  buildStructuredUpstreamContext,
  collectUpstreamBranchLeasesForMerge,
  indirectUpstreamIds,
  resolveInheritedBranchLease,
} from './plan-branch-scope.js';
import type { EngineDriver, TurnRequest } from './ports/index.js';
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
} from './testing/index.js';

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
          title: '轻度流修复',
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
    expect(ctx).toContain('【轻度流 · 轻度流修复】');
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
  function setupEngine() {
    const wsId = asWorkspaceId('ws_v2');
    const eventStore = new InMemoryEventStore();
    const streamStore = new InMemoryStreamStore();
    const blobStore = new InMemoryBlobStore();
    const clock = new FakeClock(1000);
    const timer = new FakeTimer(true);
    const ids = new SequentialIds();
    const registry = new InMemoryEngineRegistry();
    const turnRequests: TurnRequest[] = [];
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
      async runTurn(req) {
        turnRequests.push(req);
        const reply = `turn-${++turnSeq}:${req.prompt.slice(0, 40)}`;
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
      getWorkspace: (id: string) =>
        id === wsId
          ? {
              id: wsId,
              title: 'Test Repo',
              rootPath: '/repo',
              isolation: 'worktree' as const,
              worktree: { defaultBaseBranch: 'main' },
            }
          : undefined,
      getDefaultWorkspaceId: () => wsId,
    } as unknown as InMemoryCompileEnvReader;

    const engine = createStudioEngine({
      eventStore,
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
        preflightLand: async (req) => ({
          targetBranch: req.targetBranch ?? 'main',
          checkedAtMs: 1000,
          ahead: 1,
          behind: 0,
          targetDirty: false,
          ready: true,
        }),
        probeTopology: async () => ({
          ok: true as const,
          value: {
            workspaceId: wsId,
            probedAtMs: 1000,
            kind: 'single_git' as const,
            repos: [{ relPath: '.', kind: 'git' as const, branch: 'main' }],
          },
        }),
        mount: async (req) => ({
          ok: true as const,
          value: {
            effectiveCwd: `/repo/.worktrees/${req.leaseId}`,
            repos: [
              {
                relPath: '.',
                worktreePath: `/repo/.worktrees/${req.leaseId}`,
                branch: req.branchName ?? `feat/${req.leaseId}`,
                baseCommit: 'abc123',
                baseBranch: req.parentBranch ?? 'main',
                targetBranch: req.targetBranch ?? req.parentBranch ?? 'main',
                ...(req.parentBranch ? { parentBranch: req.parentBranch } : {}),
              },
            ],
          },
        }),
        sync: async () => ({ ok: true as const, mount: { effectiveCwd: '/repo', repos: [] } }),
        land: async (req) => {
          activeLands++;
          if (activeLands > maxConcurrentLands) maxConcurrentLands = activeLands;
          landCalls.push({
            leaseId: req.leaseId,
            ...(req.targetBranch ? { targetBranch: req.targetBranch } : {}),
          });
          await new Promise((r) => setTimeout(r, 15));
          activeLands--;
          return { ok: true as const };
        },
        abortLanding: async () => {},
        release: async () => {},
        verify: async () => ({ intact: true }),
      },
    });

    return {
      wsId,
      engine,
      turnRequests,
      landCalls,
      getMaxConcurrentLands: () => maxConcurrentLands,
    };
  }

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
  it('[PLAN-C01] spawns run node, syncs multi-turn deliverySummary, and passes upstream context to chained run', async () => {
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
    const rootId = plan0.value.nodes.find((n) => n.kind === 'root')!.id;

    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId: rootId,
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
    expect(turnRequests.at(-1)?.prompt).toContain('[上游上下文]');
    expect(turnRequests.at(-1)?.prompt).toContain('turn-2:');
  });

  it('[PLAN-C04] [PLAN-C05] enforces branch inheritance, cross-branch isolation, merge queue serialization, and main approval gate', async () => {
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
    const rootId = plan0.value.nodes.find((n) => n.kind === 'root')!.id;

    // Fork A and Fork B
    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId: rootId,
      kind: 'branch_fork',
      title: 'Fork A',
      branchName: 'feat/a',
      baseBranch: 'main',
      draft: false,
    });
    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId: rootId,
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

    // Two branch_merge nodes targeting main both pause at awaiting_approval
    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId: forkA.id,
      kind: 'branch_merge',
      title: 'Merge A to main',
      targetBranch: 'main',
      requiresApproval: true,
      draft: false,
    });
    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId: forkB.id,
      kind: 'branch_merge',
      title: 'Merge B to main',
      targetBranch: 'main',
      requiresApproval: true,
      draft: false,
    });

    await waitUntil(async () => {
      const p = await engine.client.getPlan(planId);
      const merges = p.ok ? p.value.nodes.filter((n) => n.kind === 'branch_merge') : [];
      return merges.length === 2 && merges.every((m) => m.status === 'awaiting_approval');
    });
    expect(landCalls).toHaveLength(0);

    const pMerges = await engine.client.getPlan(planId);
    if (!pMerges.ok) throw new Error('missing plan');
    const mergeA = pMerges.value.nodes.find((n) => n.title === 'Merge A to main')!;
    const mergeB = pMerges.value.nodes.find((n) => n.title === 'Merge B to main')!;

    // Approve both concurrently -> serialized via targetBranchMergeQueues
    await Promise.all([
      engine.client.dispatch({
        type: 'plan.land_approve',
        planId,
        planNodeId: mergeA.id,
        targetBranch: 'main',
      }),
      engine.client.dispatch({
        type: 'plan.land_approve',
        planId,
        planNodeId: mergeB.id,
        targetBranch: 'main',
      }),
    ]);

    await waitUntil(async () => {
      const p = await engine.client.getPlan(planId);
      const merges = p.ok ? p.value.nodes.filter((n) => n.kind === 'branch_merge') : [];
      return merges.length === 2 && merges.every((m) => m.status === 'completed');
    });

    expect(landCalls).toHaveLength(2);
    expect(getMaxConcurrentLands()).toBe(1);
  });

  it('[PLAN-C05] respects explicit baseBranch on branch_fork instead of locking back to upstream parent branch', async () => {
    const { wsId, engine } = setupEngine();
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
    const rootId = plan0.value.nodes.find((n) => n.kind === 'root')!.id;

    // Parent fork from main -> feat/parent
    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId: rootId,
      kind: 'branch_fork',
      title: 'Fork Parent',
      branchName: 'feat/parent',
      baseBranch: 'main',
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
      return forks.length === 3 && forks.every((f) => f.status === 'completed' && f.leaseId);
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
    expect(forkNested.baseBranch).toBe('feat/parent');
    expect(forkNested.targetBranch).toBe('feat/parent');
  });
});
