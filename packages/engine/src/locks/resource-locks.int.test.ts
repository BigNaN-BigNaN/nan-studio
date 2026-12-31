import {
  type AgentConfig,
  asAgentId,
  asAgentRef,
  asLockBucketId,
  asNodeId,
  asPlanId,
  asRunId,
  asWorkId,
  asWorkspaceId,
  type EngineStatus,
  err,
  makeError,
  type ResourceLockRule,
  type WorkspaceConfig,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import { createStudioEngine } from '../factory.js';
import type {
  EngineDriver,
  ExternalLockLeaseRecord,
  ExternalLockLeaseStore,
  TurnOutcome,
  TurnRequest,
} from '../ports/index.js';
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

function createLockTestEngine(opts: {
  readonly missingAgent?: boolean;
  readonly unavailableBuiltin?: boolean;
  readonly resourceLocksEnabled: boolean;
  readonly isolation?: WorkspaceConfig['isolation'];
  readonly globalLocks?: readonly ResourceLockRule[];
  readonly globalLockRefs?: readonly string[];
  readonly privateLocks?: readonly ResourceLockRule[];
  readonly branchPrefix?: string;
  readonly agentRequiredLocks?: readonly string[];
  readonly alivePids?: Set<number>;
  readonly externalLockLeases?: ExternalLockLeaseStore;
  readonly events?: InMemoryEventStore;
  readonly ids?: SequentialIds;
  readonly onTurnStart?: (req: TurnRequest, signal: AbortSignal) => Promise<TurnOutcome>;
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
    layer: opts.unavailableBuiltin ? 'builtin' : 'workspace',
  };

  const caps = {
    resume: false,
    permissionModes: ['auto'] as const,
    toolFilter: 'none' as const,
    systemPrompt: 'native' as const,
    images: 'via_file' as const,
    mcp: 'native' as const,
  };
  const status: EngineStatus = {
    id: 'native',
    available: !opts.unavailableBuiltin,
    models: ['fake'],
    capabilities: caps,
  };
  const driver: EngineDriver = {
    id: 'native',
    probe: async () => status,
    runTurn: async (req, signal) => {
      if (opts.onTurnStart) return opts.onTurnStart(req, signal);
      return { kind: 'completed', finalText: 'ok', transcript: { turnId: req.turnId, parts: [] } };
    },
  };
  const engines = new InMemoryEngineRegistry();
  engines.register(driver);
  if (opts.unavailableBuiltin)
    engines.register({
      ...driver,
      id: 'codex',
      probe: async () => ({ ...status, id: 'codex', available: true }),
    });
  const compileEnv = {
    getCompileEnv: () => ({
      configGeneration: 1,
      defaultWorkspaceId: wsId,
      agents: {
        ...(opts.missingAgent
          ? {}
          : {
              [agentId]: {
                id: agentId as never,
                status: 'valid',
                engine: 'native',
                model: 'fake',
                permission: { mode: 'auto' },
                capabilities: caps,
                requiredLocks: agent.requiredLocks,
              },
            }),
      },
      workspaces: { [wsId]: { id: wsId }, [wsId2]: { id: wsId2 } },
      modelAliases: {},
      allowedSysOps: [],
    }),
    getAgent: (id: string) => (id === agentId && !opts.missingAgent ? agent : undefined),
    getWorkspace: (id: string) => (id === wsId ? ws : id === wsId2 ? ws2 : undefined),
    getDefaultWorkspaceId: () => wsId,
    getGlobalResourceLocks: () => globalLocks,
  } as unknown as InMemoryCompileEnvReader;

  const clock = new FakeClock(1000);
  const timer = new FakeTimer(true);
  const blobStore = new InMemoryBlobStore();
  const engine = createStudioEngine({
    eventStore: opts.events ?? new InMemoryEventStore(),
    streamStore: new InMemoryStreamStore(),
    blobStore,
    clock,
    ids: opts.ids ?? new SequentialIds(),
    timer,
    nodeRunner: new SimulatedNodeRunner(timer, {}),
    engines,
    compileEnv,
    promptAssembler: new SimplePromptAssembler(blobStore),
    credentials: new NoopTurnCredentialIssuer(),
    ...(opts.externalLockLeases ? { externalLockLeases: opts.externalLockLeases } : {}),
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
  it('[WS-R03] [CHAT-T12] releases a partial acquisition on abort and exposes current queue participants', async () => {
    const { engine, wsId, agentId } = createLockTestEngine({
      resourceLocksEnabled: true,
      agentRequiredLocks: ['ws-only', 'z-legacy'],
    });
    const held = await engine.host.acquireExternalLock({ workspaceId: wsId, lockId: 'z-legacy', pid: 123 });
    const runId = asRunId('partial');
    await engine.host.dispatch({
      type: 'run.create',
      runId,
      workspaceId: wsId,
      agentId,
      title: 'Waiting chat',
    });
    await engine.host.dispatch({ type: 'run.send', runId, text: 'wait' });
    await waitFor(() => Boolean(engine.host.getRun(runId)?.lockWait));
    const updates: unknown[] = [];
    const unsubscribe = engine.host.subscribeList('runs', (change) => updates.push(...change.items));
    const waiting = engine.host.listRuns().find((run) => run.id === runId);
    expect(waiting?.lockWait).toEqual(engine.host.getRun(runId)?.lockWait);
    expect(updates).toContainEqual(waiting);
    const queried = await engine.client.getLocks();
    if (!queried.ok) throw new Error(queried.error.message);
    const snapshot = queried.value;
    const queued = snapshot.buckets[held.bucket]?.waiters[0];
    expect(queued?.ownerKey).toBe(engine.host.getRun(runId)?.lockWait?.ownerKey);
    expect(queued?.participant?.target).toEqual({ kind: 'chat', workspaceId: wsId, runId });
    expect(snapshot.buckets[held.bucket]?.holders[0]?.participant?.target).toEqual({
      kind: 'external',
      pid: 123,
    });
    const partial = asLockBucketId(`res:${wsId}:ws-only`);
    expect(snapshot.buckets[partial]?.holders).toHaveLength(1);
    await engine.host.dispatch({ type: 'run.abort', runId });
    await waitFor(() => engine.host.getRun(runId)?.turns[0]?.status === 'aborted');
    const released = engine.host.listRuns().find((run) => run.id === runId);
    expect(released?.lockWait).toBeUndefined();
    expect(updates.slice(1)).toContainEqual(released);
    unsubscribe();
    const after = engine.host.getLocks();
    expect(after.revision).toBeGreaterThan(snapshot.revision!);
    expect(after.buckets[partial]?.holders).toEqual([]);
    expect(after.buckets[held.bucket]?.waiters).toEqual([]);
  });

  it('[GIT-Q05] runs each flow agent step with a fresh acquisition and reuses explicit work locks', async () => {
    const acquired: string[] = [];
    const { engine, wsId, agentId } = createLockTestEngine({
      resourceLocksEnabled: true,
      agentRequiredLocks: ['ws-only', 'z-legacy'],
      onTurnStart: async (req) => {
        const snapshot = engine.host.getLocks();
        const workBucket = snapshot.buckets[asLockBucketId(`res:${wsId}:ws-only`)];
        const turnBucket = snapshot.buckets[asLockBucketId(`res:${wsId}:z-legacy`)];
        expect(workBucket?.holders.map((holder) => holder.owner.kind)).toEqual(['work']);
        expect(turnBucket?.holders).toHaveLength(1);
        expect(turnBucket?.holders[0]?.owner).toMatchObject({ kind: 'run', turnId: req.turnId });
        acquired.push(turnBucket!.holders[0]!.ownerKey);
        return { kind: 'completed', finalText: 'done', transcript: { turnId: req.turnId, parts: [] } };
      },
    });
    const workId = asWorkId('lock-steps');
    const executor = { kind: 'agent', agentRef: asAgentRef(agentId), prompt: { template: 'test' } } as const;
    const created = await engine.host.dispatch({
      type: 'work.create',
      workId,
      title: 'Lock steps',
      goal: 'Test',
      workspaceId: wsId,
      source: {
        kind: 'linear',
        steps: [
          { kind: 'task', id: asNodeId('first'), name: 'first', executor, locks: ['ws-only'] },
          { kind: 'task', id: asNodeId('second'), name: 'second', executor, locks: ['ws-only'] },
        ],
      },
    });
    expect(created.ok ? true : created.error).toBe(true);
    expect((await engine.host.dispatch({ type: 'work.start', workId })).ok).toBe(true);
    await waitFor(() => ['completed', 'failed'].includes(engine.host.getWork(workId)?.status ?? ''));
    expect(engine.host.getWork(workId)?.nodes).toEqual(
      expect.objectContaining({
        first: expect.objectContaining({ status: 'completed' }),
        second: expect.objectContaining({ status: 'completed' }),
      }),
    );
    expect(new Set(acquired).size).toBe(2);
    expect(Object.values(engine.host.getLocks().buckets).every((bucket) => !bucket.holders.length)).toBe(
      true,
    );
  });

  it.each([false, true])(
    '[PLAN-C06] [PLAN-C07] [PLAN-C09] preserves unrelated explicit locks (force release: %s)',
    async (force) => {
      let started = false;
      let aborted = false;
      let finish!: () => void;
      const { engine, wsId, agentId } = createLockTestEngine({
        resourceLocksEnabled: true,
        agentRequiredLocks: ['shared-cli', 'ws-only'],
        onTurnStart: async (request, signal) => {
          const snapshot = engine.host.getLocks();
          const shared = snapshot.buckets[asLockBucketId('res:global:shared-cli')];
          expect(shared?.holders.map((holder) => holder.owner.kind)).toEqual(['plan_node']);
          expect(shared?.waiters).toEqual([]);
          const local = snapshot.buckets[asLockBucketId(`res:${wsId}:ws-only`)];
          expect(local?.holders[0]?.participant?.target).toMatchObject({
            kind: 'plan_node',
            workspaceId: wsId,
          });
          started = true;
          await new Promise<void>((resolve) => {
            finish = resolve;
            signal.addEventListener(
              'abort',
              () => {
                aborted = true;
                resolve();
              },
              { once: true },
            );
          });
          const transcript = { turnId: request.turnId, parts: [] };
          return aborted
            ? { kind: 'aborted', transcript }
            : { kind: 'completed', finalText: 'ok', transcript };
        },
      });
      const planId = asPlanId('plan-work-lock');
      await engine.host.dispatch({
        type: 'plan.create',
        planId,
        title: 'Lock plan',
        goal: 'test',
        scope: { kind: 'workspace', workspaceId: wsId },
      });
      await engine.host.dispatch({
        type: 'plan.branch_add',
        planId,
        kind: 'lock_acquire',
        title: 'Acquire',
        lockIds: ['shared-cli', 'z-retained'],
        draft: false,
      });
      await waitFor(
        () =>
          engine.host
            .getPlan(planId)
            ?.nodes.some((node) => node.kind === 'lock_acquire' && node.status === 'completed') === true,
      );
      const acquire = engine.host.getPlan(planId)!.nodes.find((node) => node.kind === 'lock_acquire')!;
      const created = await engine.host.dispatch({
        type: 'plan.branch_add',
        planId,
        parentNodeId: acquire.id,
        kind: 'work',
        title: 'Work child',
        goal: 'Execute',
        agentId,
        draft: false,
        includeGate: false,
      });
      expect(created.ok).toBe(true);
      await waitFor(() => started);
      const bucket = asLockBucketId('res:global:shared-cli');
      const holder = engine.host.getLocks().buckets[bucket]!.holders[0]!;
      const retained = await engine.host.acquireExternalLock({ workspaceId: wsId, lockId: 'z-retained' });
      expect(retained.queuePosition).toBe(1);
      if (force) {
        expect(
          engine.host.forceReleaseLock({
            bucket,
            ownerKey: holder.ownerKey,
            expectedGeneration: holder.generation!,
          }).ok,
        ).toBe(true);
        await waitFor(
          () =>
            engine.host
              .getPlan(planId)
              ?.nodes.some(
                (node) =>
                  node.kind === 'lock_acquire' &&
                  node.revokedByForceRelease &&
                  !node.released &&
                  node.acquiredBuckets?.length === 1 &&
                  node.acquiredBuckets[0] === retained.bucket,
              ) === true,
        );
        expect(aborted).toBe(true);
        expect(engine.host.getLocks().buckets[bucket]?.holders).toEqual([]);
      } else {
        finish();
        const workNode = engine.host.getPlan(planId)!.nodes.find((node) => node.kind === 'work');
        if (workNode?.kind !== 'work' || !workNode.workId) throw new Error('Missing work');
        await waitFor(() => engine.host.getWork(workNode.workId!)?.status === 'completed');
        expect(engine.host.getLocks().buckets[bucket]?.holders).toHaveLength(1);
      }
      const local = asLockBucketId(`res:${wsId}:ws-only`);
      await waitFor(() => engine.host.getLocks().buckets[local]?.holders.length === 0);
      const other = engine.host.getLocks().buckets[retained.bucket]!;
      expect(other.holders.map((entry) => entry.owner.kind)).toEqual(['plan_node']);
      expect(other.waiters).toHaveLength(1);
    },
  );

  it('[GIT-Q05] rejects a cycle through a work owner and returns the partial turn locks', async () => {
    const { engine, wsId, agentId } = createLockTestEngine({
      resourceLocksEnabled: true,
      agentRequiredLocks: ['a-gate', 'x', 'y'],
    });
    const gate = await engine.host.acquireExternalLock({ workspaceId: wsId, lockId: 'a-gate' });
    for (const lock of ['x', 'y']) {
      const workId = asWorkId(lock);
      expect(
        (
          await engine.host.dispatch({
            type: 'work.create',
            workId,
            title: lock,
            goal: 'test',
            workspaceId: wsId,
            source: {
              kind: 'linear',
              steps: [
                {
                  kind: 'task',
                  id: asNodeId('step'),
                  name: lock,
                  locks: [lock],
                  executor: { kind: 'agent', agentRef: asAgentRef(agentId), prompt: { template: 'test' } },
                },
              ],
            },
          })
        ).ok,
      ).toBe(true);
      expect((await engine.host.dispatch({ type: 'work.start', workId })).ok).toBe(true);
      await waitFor(
        () => engine.host.getLocks().buckets[gate.bucket]?.waiters.length === (lock === 'x' ? 1 : 2),
      );
    }
    const changes: unknown[] = [];
    const unsubscribe = engine.host.subscribeList('works', (change) => {
      if (change.kind === 'upsert') changes.push(...change.items);
    });
    engine.host.releaseExternalLock({ bucket: gate.bucket, leaseToken: gate.leaseToken });
    await waitFor(
      () =>
        engine.host.getWork(asWorkId('x'))?.status === 'failed' &&
        engine.host.getWork(asWorkId('y'))?.status === 'completed',
    );
    unsubscribe();
    const failed = engine.host.listWorks().find((w) => w.id === 'x');
    expect(failed?.failureReason).toBeTruthy();
    expect(changes).toContainEqual(failed);
    expect(engine.host.listWorks().find((w) => w.id === 'y')?.failureReason).toBeUndefined();
    expect(engine.host.getWork(asWorkId('x'))?.nodes[asNodeId('step')]).toMatchObject({
      error: { code: 'INVALID_STATE_TRANSITION' },
    });
    expect(
      Object.values(engine.host.getLocks().buckets).every(
        (entry) => !entry.holders.length && !entry.waiters.length,
      ),
    ).toBe(true);
  });

  it('[GIT-Q06] waits for explicit work locks before running a recovered attempt', async () => {
    const events = new InMemoryEventStore();
    const ids = new SequentialIds();
    let firstStarted = false;
    const first = createLockTestEngine({
      resourceLocksEnabled: true,
      events,
      ids,
      onTurnStart: () => {
        firstStarted = true;
        return new Promise(() => {});
      },
    });
    const workId = asWorkId('recover-lock');
    expect(
      (
        await first.engine.host.dispatch({
          type: 'work.create',
          workId,
          title: 'Recover',
          goal: 'test',
          workspaceId: first.wsId,
          source: {
            kind: 'linear',
            steps: [
              {
                kind: 'task',
                id: asNodeId('step'),
                name: 'recover',
                onInterrupt: 'rerun',
                locks: ['ws-only'],
                executor: {
                  kind: 'agent',
                  agentRef: asAgentRef(first.agentId),
                  prompt: { template: 'test' },
                },
              },
            ],
          },
        })
      ).ok,
    ).toBe(true);
    await first.engine.host.dispatch({ type: 'work.start', workId });
    await waitFor(() => firstStarted);
    const bucket = asLockBucketId(`res:${first.wsId}:ws-only`);
    let newStarts = 0;
    const after = createLockTestEngine({
      resourceLocksEnabled: true,
      events,
      ids,
      externalLockLeases: {
        load: () => [{ bucket, owner: { kind: 'external', leaseToken: 'survivor' }, expiresAtMs: 10_000 }],
        save: () => {},
      },
      onTurnStart: async (req) => {
        newStarts++;
        return { kind: 'completed', finalText: 'ok', transcript: { turnId: req.turnId, parts: [] } };
      },
    });
    await after.engine.host.recoverAll();
    expect(after.engine.host.getWork(workId)?.nodes[asNodeId('step')]?.status).toBe('queued');
    expect(after.engine.host.getLocks().buckets[bucket]?.waiters).toHaveLength(1);
    expect(newStarts).toBe(0);
    after.engine.host.releaseExternalLock({ bucket, leaseToken: 'survivor' });
    await waitFor(() => after.engine.host.getWork(workId)?.status === 'completed');
    expect(newStarts).toBe(1);
    expect(after.engine.host.getWork(workId)?.nodes[asNodeId('step')]).toMatchObject({ attempt: 2 });
  });

  it('[GIT-Q06] recovers live external leases, prunes dead ones, and rejects stale or queued force release', async () => {
    let records: readonly ExternalLockLeaseRecord[] = [];
    const store = {
      load: () => records,
      save: (next: readonly ExternalLockLeaseRecord[]) => {
        records = next;
      },
    };
    const alivePids = new Set([10, 11]);
    const opts = { resourceLocksEnabled: true, alivePids, externalLockLeases: store };
    const first = createLockTestEngine(opts);
    const live = await first.engine.host.acquireExternalLock({
      workspaceId: first.wsId,
      lockId: 'shared-cli',
      pid: 10,
    });
    await first.engine.host.acquireExternalLock({ workspaceId: first.wsId, lockId: 'ws-only', pid: 11 });
    expect(records).toHaveLength(2);
    alivePids.delete(11);
    const second = createLockTestEngine(opts);
    await second.engine.host.recoverAll();
    expect(records.map((record) => record.owner.pid)).toEqual([10]);
    const waiter = await second.engine.host.acquireExternalLock({
      workspaceId: second.wsId2,
      lockId: 'shared-cli',
      leaseToken: 'queued-new',
    });
    expect(waiter.queuePosition).toBe(1);
    const bucket = second.engine.host.getLocks().buckets[live.bucket]!;
    const holder = bucket.holders[0]!;
    const req = { bucket: live.bucket, ownerKey: holder.ownerKey };
    expect(
      second.engine.host.forceReleaseLock({ ...req, expectedGeneration: holder.generation! + 1 }).ok,
    ).toBe(false);
    expect(second.engine.host.forceReleaseLock({ ...req, ownerKey: bucket.waiters[0]!.ownerKey }).ok).toBe(
      false,
    );
    expect(second.engine.host.forceReleaseLock({ ...req, expectedGeneration: holder.generation! }).ok).toBe(
      true,
    );
    expect(second.engine.host.getLocks().buckets[live.bucket]?.holders[0]?.ownerKey).toBe(
      bucket.waiters[0]!.ownerKey,
    );
    expect(records.map((record) => record.owner.leaseToken)).toEqual([waiter.leaseToken]);
  });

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

  it('[PLAN-P15] rechecks lock ownership and version, then replays permanent deletion after restart', async () => {
    const opts = { events: new InMemoryEventStore(), ids: new SequentialIds(), resourceLocksEnabled: true };
    const { engine, wsId } = createLockTestEngine(opts);
    const planId = asPlanId('completed-delete');
    const plan = () => engine.host.getPlan(planId)!;
    await engine.host.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: '删除',
      goal: '删除',
    });
    const lockIds = ['shared-cli'];
    await engine.host.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'lock_acquire',
      title: '申请',
      lockIds,
      draft: false,
    });
    await waitFor(() => plan().nodes.some((n) => n.kind === 'lock_acquire' && n.status === 'completed'));
    const planNodeId = plan().nodes.find((n) => n.kind === 'lock_acquire')!.id;
    const preview = () => engine.client.previewCompletedNodeDelete(planId, planNodeId);
    expect(await preview()).toMatchObject({ ok: true, value: { status: 'active' } });
    const remove = (expectedSeq: number) =>
      engine.client.dispatch({
        type: 'plan.completed_node_delete',
        planId,
        planNodeId,
        expectedSeq,
        by: 'human',
      });
    expect((await remove(plan().lastSeq)).ok).toBe(false);
    await engine.host.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId: planNodeId,
      kind: 'lock_release',
      title: '释放',
      lockIds,
      draft: false,
    });
    await waitFor(() => plan().nodes.some((n) => n.kind === 'lock_release' && n.status === 'completed'));
    const ready = await preview();
    if (!ready.ok) throw Error(ready.error.message);
    expect(ready.value).toMatchObject({ status: 'allowed', downstreamCount: 1 });
    await engine.host.dispatch({ type: 'plan.update_meta', planId, title: '新标题' });
    expect(await remove(ready.value.expectedSeq)).toMatchObject({ ok: false, error: { code: 'STALE_VIEW' } });
    expect((await remove(plan().lastSeq)).ok).toBe(true);
    expect(plan().nodes.every((n) => n.kind === 'root')).toBe(true);
    const restored = createLockTestEngine(opts).engine;
    await restored.host.recoverAll();
    expect(restored.host.getPlan(planId)?.nodes).toEqual(plan().nodes);
    expect(restored.host.getPlan(planId)?.edges).toEqual([]);
  });

  it('[PLAN-P11] cancels a global lock waiter, replays the draft and reacquires only on confirmation', async () => {
    const events = new InMemoryEventStore(),
      ids = new SequentialIds(),
      alivePids = new Set([1001]);
    const opts = { events, ids, alivePids, resourceLocksEnabled: true };
    const { engine, wsId, wsId2 } = createLockTestEngine(opts);
    const held = await engine.host.acquireExternalLock({
      workspaceId: wsId,
      lockId: 'global:shared-cli',
      label: 'outside',
      pid: 1001,
    });
    expect(held.granted).toBe(true);
    const planId = asPlanId('redraft-lock');
    await engine.host.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId: wsId2 },
      title: '等待锁',
      goal: '退回草稿',
    });
    await engine.host.dispatch({
      type: 'plan.branch_add',
      kind: 'lock_acquire',
      title: '申请全局锁',
      planId,
      lockIds: ['shared-cli'],
      draft: false,
    });
    const lock = () => engine.host.getPlan(planId)?.nodes.find((n) => n.kind === 'lock_acquire');
    await waitFor(() => lock()?.status === 'waiting');
    const node = lock()!;
    const preview = await engine.client.previewPlanRedraft(planId, node.id);
    if (!preview.ok) throw Error(preview.error.message);
    expect(preview.value.nodeIds).toEqual([node.id]);
    expect(Object.values(engine.host.getLocks().buckets).some((bucket) => bucket.holders.length > 0)).toBe(
      true,
    );
    expect(
      (
        await engine.host.dispatch({
          type: 'plan.subgraph_redraft',
          planId,
          planNodeId: node.id,
          confirmedNodeIds: [node.id],
          seenSeq: preview.value.seenSeq,
        })
      ).ok,
    ).toBe(true);
    await waitFor(() => Object.values(engine.host.getLocks().buckets).every((b) => !b.waiters.length));
    expect(lock()).toMatchObject({ draft: true, status: 'draft' });
    expect(lock()?.waitingBucket).toBeUndefined();
    alivePids.delete(1001);
    engine.host.getLocks();
    const restored = createLockTestEngine(opts).engine;
    await restored.host.recoverAll();
    const restoredLock = () => restored.host.getPlan(planId)?.nodes.find((n) => n.id === node.id);
    expect(restoredLock()?.status).toBe('draft');
    expect(
      (await restored.host.dispatch({ type: 'plan.branch_confirm', planId, planNodeIds: [node.id] })).ok,
    ).toBe(true);
    await waitFor(() => restoredLock()?.status === 'completed');
    expect(restoredLock()?.dispatchKey).not.toEqual(node.dispatchKey);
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
    await engine.host.dispatch({
      type: 'plan.branch_add',
      planId,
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
    await engine.host.dispatch({
      type: 'plan.branch_add',
      planId,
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
    await engine.host.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'branch_merge',
      title: 'merge',
      targetBranch: 'main',
      draft: false,
    });
    const merge = () => engine.host.getPlan(planId)?.nodes.find((n) => n.kind === 'branch_merge');
    await waitFor(() => merge()?.status === 'failed');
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
    await engine.host.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'branch_fork',
      title: 'Fork A',
      branchName: 'feat/a',
      baseBranch: 'main',
      draft: false,
    });
    await engine.host.dispatch({
      type: 'plan.branch_add',
      planId,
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
      draft: false,
    });
    const merge = () => engine.host.getPlan(planId)?.nodes.find((n) => n.kind === 'branch_merge');
    await waitFor(() => merge()?.status === 'failed');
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
    await engine.host.dispatch({
      type: 'plan.branch_add',
      planId,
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

it('[WORK-W07] freezes distinct model overrides on two stages for one agent', async () => {
  const events = new InMemoryEventStore();
  const ids = new SequentialIds();
  const first = createLockTestEngine({ resourceLocksEnabled: true, agentRequiredLocks: [], events, ids });
  const { engine, wsId, agentId } = first;
  const workId = asWorkId('two-models');
  const res = await engine.host.dispatch({
    type: 'work.create',
    workId,
    title: 'models',
    goal: 'test',
    workspaceId: wsId,
    source: {
      kind: 'linear',
      steps: ['first', 'second'].map((model) => ({
        kind: 'task',
        id: asNodeId(model),
        name: model,
        executor: {
          kind: 'agent',
          agentRef: asAgentRef(agentId),
          prompt: { template: 'test' },
          overrides: { modelConfig: { model } },
        },
      })),
    },
  });
  expect(res).toMatchObject({ ok: true });
  const appended = await engine.host.dispatch({
    type: 'work.stage_append',
    workId,
    nodeId: asNodeId('third'),
    name: 'third',
    afterNodeId: asNodeId('second'),
    executor: {
      kind: 'agent',
      agentRef: asAgentRef(agentId),
      prompt: { template: 'test' },
      overrides: { modelConfig: { model: 'third' } },
    },
  });
  expect(appended).toMatchObject({ ok: true });
  const calls: TurnRequest[] = [];
  const restored = createLockTestEngine({
    resourceLocksEnabled: true,
    events,
    ids,
    missingAgent: true,
    agentRequiredLocks: [],
    onTurnStart: async (req) => {
      calls.push(req);
      return { kind: 'completed', finalText: 'ok', transcript: { turnId: req.turnId, parts: [] } };
    },
  });
  await restored.engine.host.recoverAll();
  const rejected = await restored.engine.host.dispatch({
    type: 'work.stage_append',
    workId,
    nodeId: asNodeId('fourth'),
    name: 'fourth',
    afterNodeId: asNodeId('third'),
    executor: {
      kind: 'agent',
      agentRef: asAgentRef(agentId),
      prompt: { template: 'test' },
      overrides: { modelConfig: { model: 'fourth' } },
    },
  });
  expect(rejected).toMatchObject({ ok: false, error: { code: 'AGENT_UNAVAILABLE' } });
  const work = restored.engine.host.getWork(workId);
  expect(work?.definitions.nodeAgents?.['fourth']).toBeUndefined();
  expect(work?.definitions.agents[agentId]?.model).toBe('fake');
  expect(await restored.engine.host.dispatch({ type: 'work.start', workId })).toMatchObject({ ok: true });
  await waitFor(() => calls.length === 3);
  expect(calls.map((call) => call.model)).toEqual(['first', 'second', 'third']);
  expect(calls.map((call) => call.resolvedModelConfig?.target)).toEqual(
    ['first', 'second', 'third'].map((id) => ({ kind: 'model', id })),
  );
  expect(work?.definitions.nodeModelConfigs).toMatchObject({
    first: { target: { kind: 'model', id: 'first' }, sources: { model: 'node_override' } },
    third: { target: { kind: 'model', id: 'third' } },
    second: { target: { kind: 'model', id: 'second' } },
  });
});

it('[CHAT-A08] rejects the unavailable active builtin engine even with another available driver', async () => {
  const { engine, agentId, wsId } = createLockTestEngine({
    resourceLocksEnabled: false,
    unavailableBuiltin: true,
  });
  const runId = asRunId('no-fallback');
  const result = await engine.host.dispatch({
    type: 'run.create',
    runId,
    workspaceId: wsId,
    agentId,
    title: 'test',
  });
  expect(result).toMatchObject({ ok: false, error: { code: 'ENGINE_UNAVAILABLE' } });
  expect(engine.host.getRun(runId)?.config.engine).not.toBe('codex');

  describe('failure and cancellation paths', () => {
    const setup = (opts: Partial<Parameters<typeof createLockTestEngine>[0]> = {}) => {
      const t = createLockTestEngine({ resourceLocksEnabled: true, ...opts });
      const planId = asPlanId('p_paths');
      const { host } = t.engine;
      const createPlan = () =>
        host.dispatch({
          type: 'plan.create',
          planId,
          scope: { kind: 'workspace', workspaceId: t.wsId },
          title: '规划',
          goal: '规划',
        });
      const add = (kind: 'work' | 'run' | 'lock_acquire' | 'branch_fork', extra: object = {}) =>
        host.dispatch({
          type: 'plan.branch_add',
          planId,
          kind,
          title: kind,
          goal: kind,
          agentId: t.agentId,
          draft: false,
          ...extra,
        } as never);
      const node = () => host.getPlan(planId)?.nodes.at(-1);
      return { ...t, host, planId, createPlan, add, node };
    };
    /** Runs `after` once the matching command has been handled, before the engine continues. */
    const intercept = (
      host: ReturnType<typeof setup>['host'],
      type: string,
      after: (cmd: never, res: never, dispatch: typeof host.dispatch) => unknown,
    ) => {
      const dispatch = host.dispatch.bind(host) as typeof host.dispatch;
      host.dispatch = (async (cmd: never, ...rest: never[]) => {
        const res = await (dispatch as (...a: unknown[]) => Promise<unknown>)(cmd, ...rest);
        if ((cmd as { type: string }).type !== type) return res;
        return (await after(cmd, res as never, dispatch)) ?? res;
      }) as typeof host.dispatch;
    };

    it('ends the turn as failed when starting it throws', async () => {
      const { host, wsId, agentId } = setup();
      host.ports.credentials.issue = () => {
        throw new Error('凭证服务不可用');
      };
      const runId = asRunId('throws');
      await host.dispatch({ type: 'run.create', runId, workspaceId: wsId, agentId, title: 'x' });
      await host.dispatch({ type: 'run.send', runId, text: 'x' });
      await waitFor(() => host.getRun(runId)?.turns[0]?.status === 'failed');
      expect(host.getRun(runId)?.activeTurnId).toBeFalsy();
    });

    it('saves the turn result once a failed store write recovers', async () => {
      const events = new InMemoryEventStore();
      const { host, wsId, agentId, timer } = setup({ events });
      const append = events.append.bind(events);
      let failed = 0;
      events.append = async (stream, seq, batch) => {
        if (!failed && batch.some((e) => e.type === 'turn.completed')) {
          failed++;
          events.failNextAppend = true;
        }
        return append(stream, seq, batch);
      };
      const runId = asRunId('retry');
      await host.dispatch({ type: 'run.create', runId, workspaceId: wsId, agentId, title: 'x' });
      await host.dispatch({ type: 'run.send', runId, text: 'x' });
      await waitFor(() => failed === 1);
      await new Promise((r) => setTimeout(r, 20));
      expect(host.getRun(runId)?.turns[0]?.status).toBe('running');
      timer.advanceBy(100);
      await waitFor(() => host.getRun(runId)?.turns[0]?.status === 'completed');
    });

    it('keeps other members waiting when one member of a serial group gives up', async () => {
      const { host, wsId } = setup();
      const serial = host as unknown as {
        acquireSerialPermit(
          user: string,
          group: string,
          bucket: ReturnType<typeof asLockBucketId>,
          opts?: { signal: AbortSignal },
        ): Promise<boolean>;
        releaseSerialPermit(user: string): boolean;
      };
      const bucket = asLockBucketId(`serial:${wsId}`);
      const holders = () => host.getLocks().buckets[bucket]?.holders.length ?? 0;
      expect(await serial.acquireSerialPermit('x', 'plan_fork:1', bucket)).toBe(true);

      const abort = new AbortController();
      const a = serial.acquireSerialPermit('a', 'plan_fork:2', bucket, { signal: abort.signal });
      const b = serial.acquireSerialPermit('b', 'plan_fork:2', bucket);
      abort.abort();
      expect(await a).toBe(false);
      serial.releaseSerialPermit('x');
      expect(await b).toBe(true);

      // Asking twice must not need two releases.
      expect(await serial.acquireSerialPermit('b', 'plan_fork:2', bucket)).toBe(true);
      expect(holders()).toBe(1);
      serial.releaseSerialPermit('b');
      expect(holders()).toBe(0);
    });

    it('marks the plan node failed when its first message cannot be sent', async () => {
      const { host, createPlan, add, node } = setup();
      intercept(host, 'run.send', () => err(makeError('INTERNAL_ERROR', '无法发送')));
      await createPlan();
      await add('run');
      await waitFor(() => node()?.status === 'failed');
      expect(node()?.deliverySummary).toContain('无法发送');
    });

    it('cancels a task whose plan node was removed while it was being created', async () => {
      const { host, planId, createPlan, add, node } = setup();
      let workId: string | undefined;
      intercept(host, 'work.create', async (cmd, _res, dispatch) => {
        workId = (cmd as { workId: string }).workId;
        await dispatch({ type: 'plan.branch_remove', planId, planNodeId: node()!.id, by: 'human' });
      });
      await createPlan();
      await add('work');
      await waitFor(() => Boolean(workId) && host.getWork(workId as never)?.status === 'cancelled');
    });

    it('fails a branch node that a restart left without a lease', async () => {
      const events = new InMemoryEventStore();
      const ids = new SequentialIds();
      const { host, planId, createPlan, add, node } = setup({ events, ids, isolation: 'worktree' });
      const dispatch = host.dispatch.bind(host) as typeof host.dispatch;
      host.dispatch = ((cmd: never, ...rest: never[]) =>
        (cmd as { type: string }).type === 'lease.mount'
          ? new Promise(() => {})
          : (dispatch as (...a: unknown[]) => unknown)(cmd, ...rest)) as typeof host.dispatch;
      await createPlan();
      await add('branch_fork', { branchName: 'feature/x' });
      await waitFor(() => node()?.status === 'running');

      const restarted = setup({ events, ids, isolation: 'worktree' });
      await restarted.host.recoverAll();
      await waitFor(() => restarted.host.getPlan(planId)?.nodes.at(-1)?.status === 'failed');
    });

    it('releases the resource locks of a deleted plan', async () => {
      const { host, planId, wsId, createPlan, add, node } = setup();
      await createPlan();
      await add('lock_acquire', { lockIds: ['ws-only'] });
      await waitFor(() => node()?.status === 'completed');
      const holders = () => host.getLocks().buckets[asLockBucketId(`res:${wsId}:ws-only`)]?.holders;
      expect(holders()).toHaveLength(1);
      expect((await host.deletePlan(planId)).ok).toBe(true);
      expect(holders() ?? []).toHaveLength(0);
    });
  });
});
