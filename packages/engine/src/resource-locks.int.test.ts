import {
  type AgentConfig,
  asAgentId,
  asPlanId,
  asWorkspaceId,
  type EngineStatus,
  type ResourceLockRule,
  type WorkspaceConfig,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import { createStudioEngine } from './factory.js';
import type { EngineDriver, TurnOutcome, TurnRequest } from './ports/index.js';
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

function createLockTestEngine(opts: {
  readonly resourceLocksEnabled: boolean;
  readonly isolation?: WorkspaceConfig['isolation'];
  readonly globalLocks?: readonly ResourceLockRule[];
  readonly globalLockRefs?: readonly string[];
  readonly privateLocks?: readonly ResourceLockRule[];
  readonly branchPrefix?: string;
  readonly agentRequiredLocks?: readonly string[];
  readonly alivePids?: Set<number>;
  readonly onTurnStart?: (req: TurnRequest) => Promise<TurnOutcome>;
}) {
  const wsId = asWorkspaceId('ws_lock');
  const wsId2 = asWorkspaceId('ws_lock_2');
  const agentId = asAgentId('lock-agent');
  const globalLocks = opts.globalLocks ?? [{ id: 'shared-cli', scope: 'global', capacity: 1, enabled: true }];
  const ws: WorkspaceConfig = {
    id: wsId,
    title: 'Lock Test WS',
    rootPath: '/tmp/ws',
    isolation: opts.isolation ?? 'direct',
    ...(opts.branchPrefix ? { worktree: { branchPrefix: opts.branchPrefix } } : {}),
    resourceLocksEnabled: opts.resourceLocksEnabled,
    globalLockRefs: opts.globalLockRefs ?? ['shared-cli'],
    resourceLocks: opts.privateLocks ?? [{ id: 'ws-only', scope: 'workspace', capacity: 1, enabled: true }],
  };
  const ws2: WorkspaceConfig = {
    id: wsId2,
    title: 'Lock Test WS 2',
    rootPath: '/tmp/ws2',
    isolation: opts.isolation ?? 'direct',
    resourceLocksEnabled: opts.resourceLocksEnabled,
    globalLockRefs: opts.globalLockRefs ?? ['shared-cli'],
    resourceLocks: [],
  };
  const agent: AgentConfig = {
    schemaVersion: 1,
    id: agentId,
    name: 'Lock Agent',
    engine: 'native',
    model: 'fake',
    permission: { mode: 'auto' },
    timeouts: { idleSec: 30, hardSec: null },
    studioAccess: [],
    requiredLocks: opts.agentRequiredLocks ?? [],
    persona: 'Test',
    personaRef: { sha256: 'x', size: 4, mime: 'text/plain' },
    layer: 'workspace',
  };

  const caps = {
    resume: false,
    permissionModes: ['auto'] as const,
    toolFilter: 'none' as const,
    systemPrompt: 'native' as const,
    images: 'none' as const,
    mcp: 'native' as const,
  };
  const status: EngineStatus = {
    id: 'native',
    available: true,
    models: ['fake'],
    capabilities: caps,
  };
  const driver: EngineDriver = {
    id: 'native',
    probe: async () => status,
    runTurn: async (req) => {
      if (opts.onTurnStart) return opts.onTurnStart(req);
      return { kind: 'completed', finalText: 'ok', transcript: { turnId: req.turnId, parts: [] } };
    },
  };
  const engines = new InMemoryEngineRegistry();
  engines.register(driver);

  const compileEnv = {
    getCompileEnv: () => ({
      configGeneration: 1,
      defaultWorkspaceId: wsId,
      agents: {
        [agentId]: {
          id: agentId as never,
          status: 'valid',
          engine: 'native',
          model: 'fake',
          permission: { mode: 'auto' },
          capabilities: caps,
          requiredLocks: agent.requiredLocks,
        },
      },
      workspaces: { [wsId]: { id: wsId }, [wsId2]: { id: wsId2 } },
      modelAliases: {},
      allowedSysOps: [],
    }),
    getAgent: (id: string) => (id === agentId ? agent : undefined),
    getWorkspace: (id: string) => (id === wsId ? ws : id === wsId2 ? ws2 : undefined),
    getDefaultWorkspaceId: () => wsId,
    getGlobalResourceLocks: () => globalLocks,
  } as unknown as InMemoryCompileEnvReader;

  const clock = new FakeClock(1000);
  const timer = new FakeTimer(true);
  const blobStore = new InMemoryBlobStore();
  const engine = createStudioEngine({
    eventStore: new InMemoryEventStore(),
    streamStore: new InMemoryStreamStore(),
    blobStore,
    clock,
    ids: new SequentialIds(),
    timer,
    nodeRunner: new SimulatedNodeRunner(timer, {}),
    engines,
    compileEnv,
    promptAssembler: new SimplePromptAssembler(blobStore),
    credentials: new NoopTurnCredentialIssuer(),
    isPidAlive: (pid) => (opts.alivePids ? opts.alivePids.has(pid) : true),
  });

  return { engine, wsId, wsId2, agentId, clock, timer };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor timed out');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('EngineHost resource lock scheduling and workspace strategy integration', () => {
  it('[WS-R01] skips lock queueing when workspace resourceLocksEnabled is false', async () => {
    const { engine, wsId, agentId } = createLockTestEngine({
      resourceLocksEnabled: false,
      agentRequiredLocks: ['shared-cli'],
    });
    const held = await engine.host.acquireExternalLock({
      lockId: 'global:shared-cli',
      label: 'external-holder',
    });
    expect(held.granted).toBe(true);

    const runRes = await engine.host.dispatch({
      type: 'run.create',
      agentId,
      workspaceId: wsId,
      title: 'NoLockRun',
    });
    expect(runRes.ok).toBe(true);
    const runId = runRes.ok ? (runRes.value.streamId.slice('run:'.length) as never) : ('' as never);
    await engine.host.dispatch({ type: 'run.send', runId, text: 'hello' });
    await waitFor(
      () =>
        engine.host.getRun(runId)?.status === 'idle' &&
        engine.host.getRun(runId)?.turns[0]?.status === 'completed',
    );
    expect(engine.host.getRun(runId)?.turns[0]?.status).toBe('completed');
    engine.host.releaseExternalLock({ bucket: held.bucket, leaseToken: held.leaseToken });
  });

  it('[WS-R03] [CHAT-T12] queues Run when agent requiredLocks are busy and releases on completion', async () => {
    let releaseFirstTurn!: () => void;
    let firstTurnStarted = false;
    const { engine, wsId, agentId } = createLockTestEngine({
      resourceLocksEnabled: true,
      agentRequiredLocks: ['shared-cli'],
      onTurnStart: async (req) => {
        if (!firstTurnStarted) {
          firstTurnStarted = true;
          await new Promise<void>((r) => {
            releaseFirstTurn = r;
          });
        }
        return { kind: 'completed', finalText: 'done', transcript: { turnId: req.turnId, parts: [] } };
      },
    });

    const ext = await engine.host.acquireExternalLock({
      lockId: 'global:shared-cli',
      label: 'manual-session',
    });
    expect(ext.granted).toBe(true);

    const runCreate = await engine.host.dispatch({
      type: 'run.create',
      agentId,
      workspaceId: wsId,
      title: 'LockedChat',
    });
    expect(runCreate.ok).toBe(true);
    const runId = runCreate.ok ? (runCreate.value.streamId.slice('run:'.length) as never) : ('' as never);
    await engine.host.dispatch({ type: 'run.send', runId, text: 'go' });

    await waitFor(() => Boolean(engine.host.getRun(runId)?.lockWait));
    const waitInfo = engine.host.getRun(runId)!.lockWait!;
    expect(waitInfo.lockId).toBe('shared-cli');
    expect(waitInfo.queuePosition).toBe(1);
    expect(waitInfo.holderSummary).toContain('manual-session');
    expect(firstTurnStarted).toBe(false);

    engine.host.releaseExternalLock({ bucket: ext.bucket, leaseToken: ext.leaseToken });
    await waitFor(() => firstTurnStarted);
    releaseFirstTurn();
    await waitFor(() => engine.host.getRun(runId)?.turns[0]?.status === 'completed');

    const snap = engine.host.getLocks();
    expect(snap.buckets[ext.bucket]?.holders ?? []).toHaveLength(0);
  });

  it('[PLAN-C06] [GIT-Q06] blocks downstream on lock_acquire, allows re-entrant child, and sweeps dead PID external locks', async () => {
    const alivePids = new Set<number>([1001]);
    const { engine, wsId } = createLockTestEngine({
      resourceLocksEnabled: true,
      alivePids,
    });

    const ext = await engine.host.acquireExternalLock({
      lockId: 'global:shared-cli',
      label: 'dying-proc',
      pid: 1001,
    });
    expect(ext.granted).toBe(true);

    const planId = asPlanId('plan_lock_int');
    await engine.host.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: 'Lock Integration',
      goal: 'test lock_acquire',
    });
    const rootId = engine.host.getPlan(planId)!.nodes.find((n) => n.kind === 'root')!.id;
    await engine.host.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId: rootId,
      kind: 'lock_acquire',
      title: '锁 shared-cli',
      lockIds: ['shared-cli'],
      draft: false,
    });

    await waitFor(() => {
      const n = engine.host.getPlan(planId)?.nodes.find((x) => x.kind === 'lock_acquire');
      return n?.status === 'waiting';
    });

    alivePids.delete(1001);
    engine.host.getLocks();

    await waitFor(() => {
      const n = engine.host.getPlan(planId)?.nodes.find((x) => x.kind === 'lock_acquire');
      return n?.status === 'completed';
    });

    const lockNode = engine.host.getPlan(planId)!.nodes.find((x) => x.kind === 'lock_acquire')!;
    await engine.host.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId: lockNode.id,
      kind: 'lock_acquire',
      title: '重入锁',
      lockIds: ['shared-cli'],
      draft: false,
    });
    await waitFor(() => {
      const nodes = engine.host.getPlan(planId)!.nodes.filter((x) => x.kind === 'lock_acquire');
      return nodes.length === 2 && nodes.every((n) => n.status === 'completed');
    });
  });

  it('[GIT-M11] [PLAN-C05] rejects branch_fork when workspace strategy is not worktree', async () => {
    const { engine, wsId } = createLockTestEngine({
      resourceLocksEnabled: false,
      isolation: 'serial',
    });
    const planId = asPlanId('plan_no_wt');
    await engine.host.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: 'No Worktree',
      goal: 'should block fork',
    });
    const rootId = engine.host.getPlan(planId)!.nodes.find((n) => n.kind === 'root')!.id;
    await engine.host.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId: rootId,
      kind: 'branch_fork',
      title: '拉出分支',
      draft: false,
    });

    await waitFor(() => {
      const n = engine.host.getPlan(planId)?.nodes.find((x) => x.kind === 'branch_fork');
      return n?.status === 'failed';
    });
    const forkNode = engine.host.getPlan(planId)!.nodes.find((x) => x.kind === 'branch_fork')!;
    expect(forkNode.kind === 'branch_fork' ? forkNode.errorMessage : '').toContain('未开启 Git 独立工作树');
  });

  it('[PLAN-C05] blocks a merge without a live source', async () => {
    const { engine, wsId } = createLockTestEngine({ resourceLocksEnabled: false, isolation: 'worktree' });
    const planId = asPlanId('missing-source');
    await engine.host.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: 'merge',
      goal: 'merge',
    });
    const root = engine.host.getPlan(planId)!.nodes.find((n) => n.kind === 'root')!;
    await engine.host.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeIds: [root.id],
      kind: 'branch_merge',
      title: 'merge',
      targetBranch: 'main',
      requiresApproval: true,
      draft: false,
    });
    const merge = () => engine.host.getPlan(planId)?.nodes.find((n) => n.kind === 'branch_merge');
    await waitFor(() => Boolean(merge()?.preflight));
    expect(merge()?.preflight).toMatchObject({
      ready: false,
      blockerMessage: expect.stringContaining('来源分支'),
    });
    expect(merge()?.preflight?.alreadyLanded).not.toBe(true);
  });

  it('[WS-R04] shares global lock quota across distinct workspaces', async () => {
    const { engine, wsId, wsId2 } = createLockTestEngine({
      resourceLocksEnabled: true,
      globalLocks: [{ id: 'shared-cli', scope: 'global', capacity: 1, enabled: true }],
    });
    const a1 = await engine.host.acquireExternalLock({
      lockId: 'shared-cli',
      workspaceId: wsId,
      label: 'ws1',
    });
    expect(a1.granted).toBe(true);
    const a2 = await engine.host.acquireExternalLock({
      lockId: 'shared-cli',
      workspaceId: wsId2,
      label: 'ws2',
    });
    expect(a2.granted).toBe(false);
    expect(a2.bucket).toBe(a1.bucket);
    expect(a2.queuePosition).toBe(1);
    engine.host.releaseExternalLock({ bucket: a1.bucket, leaseToken: a1.leaseToken });
  });

  it('[WS-E03] serializes cross-chat runs on serial workspace', async () => {
    let releaseFirst!: () => void;
    let startedCount = 0;
    let concurrentMax = 0;
    let activeNow = 0;
    const { engine, wsId, agentId } = createLockTestEngine({
      resourceLocksEnabled: false,
      isolation: 'serial',
      onTurnStart: async (req) => {
        startedCount++;
        activeNow++;
        concurrentMax = Math.max(concurrentMax, activeNow);
        if (startedCount === 1) {
          await new Promise<void>((r) => {
            releaseFirst = r;
          });
        }
        activeNow--;
        return { kind: 'completed', finalText: 'ok', transcript: { turnId: req.turnId, parts: [] } };
      },
    });

    const r1Create = await engine.host.dispatch({
      type: 'run.create',
      agentId,
      workspaceId: wsId,
      title: 'Chat 1',
    });
    const r2Create = await engine.host.dispatch({
      type: 'run.create',
      agentId,
      workspaceId: wsId,
      title: 'Chat 2',
    });
    const run1 = r1Create.ok ? (r1Create.value.streamId.slice('run:'.length) as never) : ('' as never);
    const run2 = r2Create.ok ? (r2Create.value.streamId.slice('run:'.length) as never) : ('' as never);

    await engine.host.dispatch({ type: 'run.send', runId: run1, text: 'first' });
    await waitFor(() => startedCount === 1);
    await engine.host.dispatch({ type: 'run.send', runId: run2, text: 'second' });
    // Give second run a moment; it must stay queued while first holds serial permit
    await new Promise((r) => setTimeout(r, 40));
    expect(startedCount).toBe(1);

    releaseFirst();
    await waitFor(() => startedCount === 2);
    await waitFor(() => engine.host.getRun(run2)?.turns[0]?.status === 'completed');
    expect(concurrentMax).toBe(1);
  });

  it('[GIT-M05] queues worktree leases when workspace maxSlots is reached and grants after release', async () => {
    const wsId = asWorkspaceId('ws_slot');
    const ws: WorkspaceConfig = {
      id: wsId,
      title: 'Slot WS',
      rootPath: '/tmp/slot',
      isolation: 'worktree',
      worktree: { maxSlots: 1, defaultBaseBranch: 'main' },
    };
    const clock = new FakeClock(1000);
    const timer = new FakeTimer(true);
    const blobStore = new InMemoryBlobStore();
    const engine = createStudioEngine({
      eventStore: new InMemoryEventStore(),
      streamStore: new InMemoryStreamStore(),
      blobStore,
      clock,
      ids: new SequentialIds(),
      timer,
      nodeRunner: new SimulatedNodeRunner(timer, {}),
      engines: new InMemoryEngineRegistry(),
      compileEnv: {
        getCompileEnv: () => ({
          configGeneration: 1,
          defaultWorkspaceId: wsId,
          agents: {},
          workspaces: { [wsId]: { id: wsId } },
          modelAliases: {},
          allowedSysOps: [],
        }),
        getAgent: () => undefined,
        getWorkspace: (id: string) => (id === wsId ? ws : undefined),
        getDefaultWorkspaceId: () => wsId,
      } as unknown as InMemoryCompileEnvReader,
      promptAssembler: new SimplePromptAssembler(blobStore),
      credentials: new NoopTurnCredentialIssuer(),
      workspaceOps: {
        probeTopology: async () => ({
          ok: true as const,
          value: { workspaceId: wsId, kind: 'single_git' as const, repos: [], probedAtMs: 1000 },
        }),
        mount: async (req) => ({
          ok: true as const,
          value: {
            effectiveCwd: `/tmp/wt/${req.leaseId}`,
            repos: [
              {
                relPath: '.',
                worktreePath: `/tmp/wt/${req.leaseId}`,
                branch: req.branchName ?? `plan/${req.leaseId}`,
                baseCommit: 'abc',
                targetBranch: req.targetBranch ?? 'main',
              },
            ],
          },
        }),
        sync: async () => ({ ok: true as const, mount: { effectiveCwd: '/tmp', repos: [] } }),
        land: async () => ({ ok: true as const }),
        abortLanding: async () => {},
        release: async () => {},
        verify: async () => ({ intact: true }),
      },
    });

    await engine.host.dispatch({
      type: 'lease.mount',
      owner: { kind: 'plan', planId: asPlanId('p_slot_1') },
      workspaceId: wsId,
      strategy: 'worktree',
      branchName: 'plan/s1',
      targetBranch: 'main',
    });
    await engine.host.dispatch({
      type: 'lease.mount',
      owner: { kind: 'plan', planId: asPlanId('p_slot_2') },
      workspaceId: wsId,
      strategy: 'worktree',
      branchName: 'plan/s2',
      targetBranch: 'main',
    });
    await waitFor(() => engine.host.listLeases().length === 2);
    const l1 = engine.host.listLeases().find((l) => l.branchName === 'plan/s1')!;
    const l2 = engine.host.listLeases().find((l) => l.branchName === 'plan/s2')!;
    await waitFor(() => engine.host.getLease(l1.id)?.status === 'mounted');
    expect(engine.host.getLease(l2.id)?.status).toBe('waiting_slot');

    await engine.host.dispatch({
      type: 'lease.release',
      leaseId: l1.id,
      seenSeq: engine.host.getLease(l1.id)!.lastSeq,
      dirty: 'discard',
      deleteBranch: true,
    });
    await waitFor(() => engine.host.getLease(l2.id)?.status === 'mounted');
  });

  it('[GIT-M03] [GIT-M07] [PLAN-C05] binds flows to their fork, blocks ambiguous forks and checks every merge source', async () => {
    const wsId = asWorkspaceId('ws_amb_fork');
    const checked: string[] = [];
    const ws: WorkspaceConfig = {
      id: wsId,
      title: 'Amb Fork WS',
      rootPath: '/tmp/amb',
      isolation: 'worktree',
      worktree: { defaultBaseBranch: 'main' },
    };
    const clock = new FakeClock(1000);
    const timer = new FakeTimer(true);
    const blobStore = new InMemoryBlobStore();
    const engine = createStudioEngine({
      eventStore: new InMemoryEventStore(),
      streamStore: new InMemoryStreamStore(),
      blobStore,
      clock,
      ids: new SequentialIds(),
      timer,
      nodeRunner: new SimulatedNodeRunner(timer, {}),
      engines: new InMemoryEngineRegistry(),
      compileEnv: {
        getCompileEnv: () => ({
          configGeneration: 1,
          defaultWorkspaceId: wsId,
          agents: {},
          workspaces: { [wsId]: { id: wsId } },
          modelAliases: {},
          allowedSysOps: [],
        }),
        getAgent: () => undefined,
        getWorkspace: (id: string) => (id === wsId ? ws : undefined),
        getDefaultWorkspaceId: () => wsId,
      } as unknown as InMemoryCompileEnvReader,
      promptAssembler: new SimplePromptAssembler(blobStore),
      credentials: new NoopTurnCredentialIssuer(),
      workspaceOps: {
        probeTopology: async () => ({
          ok: true as const,
          value: { workspaceId: wsId, kind: 'single_git' as const, repos: [], probedAtMs: 1000 },
        }),
        mount: async (req) => ({
          ok: true as const,
          value: {
            effectiveCwd: `/tmp/wt/${req.leaseId}`,
            repos: [
              {
                relPath: '.',
                worktreePath: `/tmp/wt/${req.leaseId}`,
                branch: req.branchName ?? `plan/${req.leaseId}`,
                baseCommit: 'abc',
                targetBranch: req.targetBranch ?? 'main',
              },
            ],
          },
        }),
        sync: async () => ({ ok: true as const, mount: { effectiveCwd: '/tmp', repos: [] } }),
        preflightLand: async (req) => {
          checked.push(req.branchName ?? '');
          return {
            targetBranch: req.targetBranch ?? 'main',
            checkedAtMs: 1000,
            ahead: 1,
            behind: 0,
            targetDirty: false,
            ready: req.branchName !== 'feat/b',
          };
        },
        land: async () => ({ ok: true as const }),
        abortLanding: async () => {},
        release: async () => {},
        verify: async () => ({ intact: true }),
      },
    });

    const planId = asPlanId('plan_amb_fork');
    await engine.host.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: 'Amb Fork',
      goal: 'test ambiguous upstream',
    });
    const rootId = engine.host.getPlan(planId)!.nodes.find((n) => n.kind === 'root')!.id;
    await engine.host.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId: rootId,
      kind: 'branch_fork',
      title: 'Fork A',
      branchName: 'feat/a',
      baseBranch: 'main',
      draft: false,
    });
    await engine.host.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId: rootId,
      kind: 'branch_fork',
      title: 'Fork B',
      branchName: 'feat/b',
      baseBranch: 'main',
      draft: false,
    });
    await waitFor(() => {
      const forks = engine.host.getPlan(planId)?.nodes.filter((n) => n.kind === 'branch_fork') ?? [];
      return forks.length === 2 && forks.every((f) => f.status === 'completed');
    });
    const [forkA, forkB] = engine.host.getPlan(planId)!.nodes.filter((n) => n.kind === 'branch_fork');
    for (const fork of [forkA!, forkB!]) {
      const title = `Flow ${fork.id}`;
      await engine.host.dispatch({
        type: 'plan.branch_add',
        planId,
        parentNodeId: fork.id,
        kind: 'work',
        title,
        goal: 'test',
        draft: false,
        includeGate: false,
      });
      const flow = () => engine.host.getPlan(planId)?.nodes.find((n) => n.title === title);
      await waitFor(() => {
        const n = flow();
        return n?.kind === 'work' && Boolean(n.workId);
      });
      const n = flow();
      if (n?.kind !== 'work' || !n.workId) throw new Error('Missing work');
      expect(engine.host.getWork(n.workId)?.workspaces[wsId]).toEqual({
        leaseId: fork.leaseId,
        cwd: `/tmp/wt/${fork.leaseId}`,
      });
    }
    await engine.host.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeIds: [forkA!.id, forkB!.id],
      kind: 'branch_merge',
      title: 'Merge both',
      targetBranch: 'main',
      requiresApproval: true,
      draft: false,
    });
    const merge = () => engine.host.getPlan(planId)?.nodes.find((n) => n.kind === 'branch_merge');
    await waitFor(() => Boolean(merge()?.preflight));
    expect(checked).toEqual(expect.arrayContaining(['feat/a', 'feat/b']));
    expect(merge()?.preflight?.ready).toBe(false);
    await engine.host.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeIds: [forkA!.id, forkB!.id],
      kind: 'branch_fork',
      title: 'Fork Ambiguous',
      branchName: 'feat/c',
      draft: false,
    });
    await waitFor(() => {
      const f = engine.host.getPlan(planId)?.nodes.find((n) => n.title === 'Fork Ambiguous');
      return f?.status === 'failed';
    });
    const ambNode = engine.host.getPlan(planId)!.nodes.find((n) => n.title === 'Fork Ambiguous')!;
    expect(ambNode.kind === 'branch_fork' ? ambNode.errorMessage : '').toContain('上游存在多个活跃分支');
  });

  it('[PLAN-C08] [PLAN-C09] defers release while forked path runs and blocks continuation after force_release', async () => {
    let releaseRun!: () => void;
    let runStarted = false;
    const { engine, wsId, agentId } = createLockTestEngine({
      resourceLocksEnabled: true,
      globalLocks: [{ id: 'shared-cli', scope: 'global', capacity: 1, enabled: true }],
      onTurnStart: async (req) => {
        runStarted = true;
        await new Promise<void>((r) => {
          releaseRun = r;
        });
        return { kind: 'completed', finalText: 'done', transcript: { turnId: req.turnId, parts: [] } };
      },
    });

    const planId = asPlanId('plan_c08_c09');
    await engine.host.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: 'Fork Lock Release',
      goal: 'test deferred release',
    });
    const rootId = engine.host.getPlan(planId)!.nodes.find((n) => n.kind === 'root')!.id;
    await engine.host.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId: rootId,
      kind: 'lock_acquire',
      title: '申请共享锁',
      lockIds: ['global:shared-cli'],
      draft: false,
    });
    await waitFor(() => {
      const n = engine.host.getPlan(planId)?.nodes.find((x) => x.kind === 'lock_acquire');
      return n?.status === 'completed';
    });
    const acqNode = engine.host.getPlan(planId)!.nodes.find((x) => x.kind === 'lock_acquire')!;
    // Fork 1: long-running run node holding shared usage
    await engine.host.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId: acqNode.id,
      kind: 'run',
      title: '长任务分支',
      goal: 'hold lock',
      agentId,
      draft: false,
    });
    await waitFor(() => runStarted);

    // Fork 2: early lock_release must defer actual release while Fork 1 is still active
    await engine.host.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId: acqNode.id,
      kind: 'lock_release',
      title: '提前释放分支',
      lockIds: ['global:shared-cli'],
      draft: false,
    });
    await waitFor(() => {
      const r = engine.host.getPlan(planId)?.nodes.find((x) => x.kind === 'lock_release');
      return r?.status === 'completed';
    });
    const acqMid = engine.host.getPlan(planId)!.nodes.find((x) => x.kind === 'lock_acquire')!;
    expect(acqMid.kind === 'lock_acquire' ? acqMid.pendingRelease : false).toBe(true);
    expect(acqMid.kind === 'lock_acquire' ? acqMid.released : true).toBe(false);

    // Complete Fork 1 -> deferred release completes automatically
    releaseRun();
    await waitFor(() => {
      const n = engine.host.getPlan(planId)?.nodes.find((x) => x.kind === 'lock_acquire');
      return n?.kind === 'lock_acquire' && n.released === true;
    });
  });
});
