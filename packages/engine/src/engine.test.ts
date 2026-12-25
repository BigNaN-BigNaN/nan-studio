import type { AnyEnvelope, CanvasMaterialNode, PlanEvent, StreamFrame } from '@nan-studio/protocol';
import {
  ASSISTANT_AGENT_ID,
  asAgentId,
  asAgentRef,
  asLeaseId,
  asNodeId,
  asPlanId,
  asRequestId,
  asRunId,
  asTurnId,
  asWorkId,
  asWorkspaceId,
  createEmptyCanvasSidecar,
  evolveWork,
  type InboxItem,
  initialWorkState,
  makeAssistantNodeRunId,
  makeError,
  makeStreamId,
  ok,
  STUDIO_GUIDE_AGENT_ID,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import { createStudioEngine } from './factory.js';
import type {
  CompileEnvReader,
  EngineDriver,
  StreamSink,
  StudioEnginePorts,
  TurnHooks,
  TurnOutcome,
  TurnRequest,
} from './ports/index.js';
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

function createTestHarness(
  script = {},
  opts: Partial<Pick<StudioEnginePorts, 'assistantPlanner' | 'planCanvasSidecar' | 'blobStore'>> = {},
) {
  const eventStore = new InMemoryEventStore();
  const streamStore = new InMemoryStreamStore();
  const blobStore = opts.blobStore ?? new InMemoryBlobStore();
  const clock = new FakeClock(1000);
  const timer = new FakeTimer(true);
  const ids = new SequentialIds();
  const registry = new InMemoryEngineRegistry();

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

  const compileEnv: InMemoryCompileEnvReader = {
    getCompileEnv: () => ({ configGeneration: 1, agents: {}, workspaces: {} }),
    getAgent: (id: string) => (id === 'developer' ? fakeAgent : undefined),
    getWorkspace: () => undefined,
    getDefaultWorkspaceId: () => undefined,
  } as unknown as InMemoryCompileEnvReader;

  const engine = createStudioEngine({
    eventStore,
    streamStore,
    blobStore,
    clock,
    ids,
    timer,
    nodeRunner: new SimulatedNodeRunner(timer, script),
    engines: registry,
    compileEnv,
    promptAssembler: new SimplePromptAssembler(blobStore),
    credentials: new NoopTurnCredentialIssuer(),
    ...(opts.assistantPlanner ? { assistantPlanner: opts.assistantPlanner } : {}),
    ...(opts.planCanvasSidecar ? { planCanvasSidecar: opts.planCanvasSidecar } : {}),
  });
  return { engine, eventStore, streamStore, clock, timer, registry };
}

async function flushMicrotasks(n = 8) {
  for (let i = 0; i < n; i++) {
    await new Promise((r) => queueMicrotask(() => r(undefined)));
  }
}

describe('StudioEngine (T1)', () => {
  it('[PLAN-B19] [PLAN-B20] freezes the assistant input and references the latest complete edited checklist', async () => {
    const blobs = Object.assign(new InMemoryBlobStore(), {
      localTextPath: (sha256: string) => `/blobs/${sha256}`,
    });
    const originalRef = await blobs.put(new TextEncoder().encode('- [ ] Original'), 'text/plain');
    const latest = `- [x] Edited\n${'正文'.repeat(7_000)}`;
    const editedRef = await blobs.put(new TextEncoder().encode(latest), 'text/plain');
    const snapshot = {
      kind: 'turn' as const,
      userPrompt: 'Question',
      assistantText: '- [ ] Ori',
      fullContent: originalRef,
      partCount: 1,
      truncated: true,
    };
    let material: CanvasMaterialNode = {
      id: 'material',
      title: 'Turn',
      x: 0,
      y: 0,
      width: 200,
      height: 100,
      createdAtMs: 0,
      source: {
        kind: 'turn',
        runId: asRunId('run'),
        turnId: asTurnId('turn'),
        turnIndex: 1,
        snapshotHash: 'a'.repeat(64),
      },
      snapshot,
    };
    const captured: string[] = [];
    const unexpectedWrite = () => {
      throw new Error('Unexpected sidecar write');
    };
    const { engine } = createTestHarness(
      {},
      {
        blobStore: blobs,
        planCanvasSidecar: {
          readWithRevision: () =>
            ok({
              state: { ...createEmptyCanvasSidecar(), materials: [material] },
              revision: 1,
            }),
          writeChecked: unexpectedWrite,
          commitMaterialBatch: unexpectedWrite,
          listMaterialBatchReceipts: () => [],
          isMatchingConfirmReceipt: () => false,
        },
        assistantPlanner: {
          async propose(ctx) {
            captured.push(ctx.sourceMaterials?.[0]?.text ?? '');
            return ok({ summary: 'Reply', steps: [{ kind: 'reply', markdown: 'Reply' }] });
          },
        },
      },
    );
    const planId = asPlanId('plan_material_version');
    expect(
      await engine.client.dispatch({
        type: 'plan.create',
        planId,
        scope: { kind: 'global' },
        title: 'Versions',
        goal: 'Check snapshots',
      }),
    ).toMatchObject({ ok: true });
    const request = {
      type: 'assistant.chat' as const,
      planId,
      text: 'Read selected material',
      sourceRefs: { nodeIds: [], materialIds: [material.id] },
    };
    const stop = engine.client.subscribe(makeStreamId('plan', planId), { afterSeq: 0 }, (event) => {
      if (event.type !== 'plan.timeline_appended') return;
      const { entry } = event.payload as Extract<PlanEvent, { type: 'plan.timeline_appended' }>['payload'];
      if (entry.kind === 'note' && entry.by === 'human' && entry.text === request.text) {
        material = { ...material, snapshot: { ...snapshot, editedBody: { kind: 'blob', ref: editedRef } } };
      }
    });
    expect(await engine.client.dispatch(request)).toMatchObject({ ok: true });
    expect(await engine.client.dispatch(request)).toMatchObject({ ok: true });
    await flushMicrotasks();
    expect(captured[0]).toBe('- [ ] Original');
    expect(captured[1]).toContain('- [x] Edited');
    const blobId = /\/blobs\/([^\]]+)/.exec(captured[1] ?? '')?.[1];
    expect(blobId).toBeDefined();
    expect(new TextDecoder().decode((await blobs.get(blobId!))!)).toBe(latest);
    const plan = await engine.client.getPlan(planId);
    expect(
      plan.ok &&
        plan.value.timeline.flatMap((entry) =>
          entry.kind === 'note' && entry.by === 'human' && entry.text === request.text
            ? [entry.sourceMaterials?.[0]?.text]
            : [],
        ),
    ).toEqual(captured);
    stop();
    material = {
      ...material,
      snapshot: { ...snapshot, editedBody: { kind: 'blob', ref: { ...editedRef, sha256: 'missing' } } },
    };
    expect(await engine.client.dispatch(request)).toMatchObject({
      ok: false,
      error: { code: 'BLOB_NOT_FOUND' },
    });
  });

  it('enforces persist-before-broadcast and leaves state unchanged on append failure (AC-10)', async () => {
    const { engine, eventStore } = createTestHarness();
    const wid = asWorkId('w_fail');
    const received: AnyEnvelope[] = [];
    engine.client.subscribe(makeStreamId('work', wid), { afterSeq: 0 }, (e) => received.push(e));

    eventStore.failNextAppend = true;
    const res = await engine.client.dispatch({
      type: 'work.create',
      workId: wid,
      title: 'Test',
      goal: 'Goal',
      source: {
        kind: 'linear',
        steps: [{ kind: 'task', id: asNodeId('t1'), name: 'T1', executor: { kind: 'simulated' } }],
      },
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('STORE_UNAVAILABLE');
    expect(received).toHaveLength(0);
    expect((await engine.client.getWork(wid)).ok).toBe(false);
  });

  it('runs end-to-end linear flow with SimulatedNodeRunner, subscribe(afterSeq) convergence, and stream replay (AC-8, AC-9)', async () => {
    const { engine, timer } = createTestHarness({
      Plan: {
        durationMs: 20,
        frames: [
          { atMs: 5, kind: 'text', data: 'line 1' },
          { atMs: 10, kind: 'text', data: 'line 2' },
        ],
        outcome: { kind: 'completed', summary: 'planned' },
      },
    });
    const wid = asWorkId('w1');
    const streamId = makeStreamId('work', wid);
    const events: AnyEnvelope[] = [];

    const cRes = await engine.client.dispatch({
      type: 'work.create',
      workId: wid,
      title: 'Demo',
      goal: 'Ship',
      source: {
        kind: 'linear',
        steps: [
          { kind: 'task', id: asNodeId('p'), name: 'Plan', executor: { kind: 'simulated' } },
          { kind: 'gate', id: asNodeId('g'), name: 'Review' },
        ],
      },
    });
    expect(cRes.ok).toBe(true);

    const unsub = engine.client.subscribe(streamId, { afterSeq: 0 }, (e) => events.push(e));
    await engine.client.dispatch({ type: 'work.start', workId: wid });

    timer.advanceBy(30);
    await flushMicrotasks();

    const wAwaiting = await engine.client.getWork(wid);
    expect(wAwaiting.ok).toBe(true);
    if (!wAwaiting.ok) return;
    expect(wAwaiting.value.status).toBe('awaiting_approval');

    const gState = wAwaiting.value.nodes[asNodeId('g')];
    expect(gState?.status).toBe('awaiting');
    if (gState) {
      await engine.client.dispatch({
        type: 'node.approve',
        workId: wid,
        nodeId: asNodeId('g'),
        attempt: gState.attempt,
      });
    }

    await flushMicrotasks();
    const wDone = await engine.client.getWork(wid);
    expect(wDone.ok).toBe(true);
    if (wDone.ok) {
      expect(wDone.value.status).toBe('completed');
      const folded = events.reduce((s, e) => evolveWork(s, e as never), initialWorkState);
      expect(folded).toEqual(wDone.value);
    }

    const replayed: StreamFrame[] = [];
    const unsubStream = engine.client.subscribeStream(asTurnId('turn_1'), { fromOffset: 0 }, (frames) =>
      replayed.push(...frames),
    );
    await flushMicrotasks();
    expect(replayed.map((f) => f.data)).toEqual(['line 1', 'line 2']);

    unsub();
    unsubStream();
  });

  it('bridges native EngineDriver ask permission -> inbox -> permission.decide (AC-A4) and Plan spawn_work', async () => {
    const { engine, registry } = createTestHarness();
    const fakeDriver: EngineDriver = {
      id: 'native',
      probe: async () => ({
        id: 'native',
        available: true,
        models: ['fake-model'],
        capabilities: {
          resume: true,
          permissionModes: ['read_only', 'auto', 'ask'],
          toolFilter: 'fine',
          systemPrompt: 'native',
          images: 'native',
          mcp: 'native',
        },
      }),
      runTurn: async (req: TurnRequest, _sig: AbortSignal, sink, hooks: TurnHooks): Promise<TurnOutcome> => {
        sink.write('text', 'checking...');
        const decision = await hooks.requestPermission?.({
          requestId: 'req_1' as never,
          tool: 'edit_file',
          category: 'edit',
          summary: 'Write foo.ts',
        });
        return {
          kind: 'completed',
          finalText: `permission=${decision}`,
          sessionId: 'sess_native_1',
          transcript: { turnId: req.turnId, parts: [{ kind: 'text', text: `permission=${decision}` }] },
        };
      },
    };
    registry.register(fakeDriver);

    const runId = asRunId('chat_1');
    await engine.client.dispatch({
      type: 'run.create',
      runId,
      agentId: asAgentId('developer'),
      workspaceId: asWorkspaceId('ws1'),
    });
    await engine.client.dispatch({ type: 'run.send', runId, text: 'edit file' });
    await flushMicrotasks();

    const inbox = await engine.client.getInbox();
    expect(inbox.ok).toBe(true);
    if (!inbox.ok) return;
    const permItem = inbox.value.find((i) => i.kind === 'permission');
    expect(permItem?.kind).toBe('permission');
    if (permItem?.kind === 'permission') {
      await engine.client.dispatch({
        type: 'permission.decide',
        runId,
        requestId: permItem.requestId,
        decision: 'allow',
      });
    }
    await flushMicrotasks();

    const rAfter = await engine.client.getRun(runId);
    expect(rAfter.ok).toBe(true);
    if (rAfter.ok) {
      expect(rAfter.value.status).toBe('idle');
      expect(rAfter.value.turns[0]?.summary).toBe('permission=allow');
    }

    // Plan spawn_work smoke
    const cid = asPlanId('c_eng');
    await engine.client.dispatch({
      type: 'plan.create',
      planId: cid,
      scope: { kind: 'global' },
      title: 'Plan',
      goal: 'Goal',
    });
    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId: cid,
      kind: 'work',
      title: 'Branch 1',
      draft: true,
    });
    await engine.client.dispatch({ type: 'plan.branch_confirm', planId: cid });
    await flushMicrotasks();
    const cState = await engine.client.getPlan(cid);
    expect(cState.ok).toBe(true);
    if (cState.ok) {
      expect(cState.value.workIds.length).toBe(1);
    }

    // Verify summary projections include planId / workspaceId / pinned / tags
    await engine.client.dispatch({
      type: 'run.update_meta',
      runId,
      title: 'Renamed Engine Chat',
      pinned: true,
      tags: ['排障'],
    });
    const runsRes = await engine.client.listRuns?.();
    expect(runsRes?.ok).toBe(true);
    if (runsRes?.ok) {
      const rSum = runsRes.value.find((r) => r.id === runId);
      expect(rSum?.title).toBe('Renamed Engine Chat');
      expect(rSum?.pinned).toBe(true);
      expect(rSum?.tags).toEqual(['排障']);
      expect(rSum?.lastReplyAtMs).toBeDefined();
    }

    const worksRes = await engine.client.listWorks();
    expect(worksRes.ok).toBe(true);
    if (worksRes.ok) {
      const childWork = worksRes.value.find((w) => w.planId === cid);
      expect(childWork).toBeDefined();
      expect(childWork?.planId).toBe(cid);
    }
  });

  it('serially auto-merges completed child work branches into parent planning branch without landing to main', async () => {
    const eventStore = new InMemoryEventStore();
    const streamStore = new InMemoryStreamStore();
    const blobStore = new InMemoryBlobStore();
    const clock = new FakeClock(2000);
    const timer = new FakeTimer(true);
    const ids = new SequentialIds();
    const registry = new InMemoryEngineRegistry();
    const wsId = asWorkspaceId('ws_plan');

    const landedCalls: { readonly leaseId: string; readonly targetBranch?: string }[] = [];
    let activeLands = 0;
    let maxConcurrentLands = 0;

    const compileEnv: InMemoryCompileEnvReader = {
      getCompileEnv: () => ({
        configGeneration: 1,
        agents: {},
        workspaces: {
          [wsId]: {
            id: wsId,
            name: 'PlanWS',
            rootPath: '/repo',
            repos: [{ relPath: '.', vcs: 'git' as const, defaultBranch: 'main' }],
            isolation: { mode: 'worktree' as const, maxSlots: 8, baseBranch: 'main' },
          },
        },
      }),
      getAgent: () => undefined,
      getWorkspace: (id: string) =>
        id === wsId
          ? {
              id: wsId,
              name: 'PlanWS',
              rootPath: '/repo',
              repos: [{ relPath: '.', vcs: 'git' as const, defaultBranch: 'main' }],
              isolation: { mode: 'worktree' as const, maxSlots: 8, baseBranch: 'main' },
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
        probeTopology: async () => ({
          ok: true as const,
          value: {
            workspaceId: wsId,
            probedAtMs: 2000,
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
                branch: req.owner.kind === 'plan' ? 'plan/ui-opt' : `plan/${req.leaseId}`,
                baseCommit: 'abc123',
                baseBranch: req.parentBranch ?? 'main',
                targetBranch: req.targetBranch ?? req.parentBranch ?? 'main',
                ...(req.parentBranch ? { parentBranch: req.parentBranch } : {}),
              },
            ],
          },
        }),
        sync: async () => ({
          ok: true as const,
          mount: { effectiveCwd: '/repo', repos: [] },
        }),
        land: async (req) => {
          activeLands++;
          if (activeLands > maxConcurrentLands) maxConcurrentLands = activeLands;
          landedCalls.push({
            leaseId: req.leaseId,
            ...(req.targetBranch ? { targetBranch: req.targetBranch } : {}),
          });
          await new Promise((r) => setTimeout(r, 5));
          activeLands--;
          return { ok: true as const };
        },
        abortLanding: async () => {},
        release: async () => {},
        verify: async () => ({ intact: true }),
      },
    });

    const cid = asPlanId('c_auto_merge');
    await engine.client.dispatch({
      type: 'plan.create',
      planId: cid,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: 'UI Polish Plan',
      goal: 'Polish 2 UI areas',
      canvasIsolation: 'parallel',
      settings: { autoMergeToParentBranch: true },
    });

    // Mount parent planning branch (plan/ui-opt -> main)
    await engine.client.dispatch({
      type: 'lease.mount',
      owner: { kind: 'plan', planId: cid },
      workspaceId: wsId,
      strategy: 'worktree',
      targetBranch: 'main',
    });
    await flushMicrotasks(12);

    // Add 2 parallel child branches without manual gates
    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId: cid,
      kind: 'work',
      title: 'Req 1',
      goal: 'Fix header',
      workspaceId: wsId,
      includeGate: false,
      draft: true,
    });
    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId: cid,
      kind: 'work',
      title: 'Req 2',
      goal: 'Fix sidebar',
      workspaceId: wsId,
      includeGate: false,
      draft: true,
    });
    await engine.client.dispatch({ type: 'plan.branch_confirm', planId: cid });

    // GIT-M07: Child works no longer auto-mount separate worktrees; wait for both works to complete
    // while sharing the parent planning branch.
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 10));
      const c = await engine.client.getPlan(cid);
      if (c.ok) {
        const workNodes = c.value.nodes.filter((n) => n.kind === 'work');
        if (workNodes.length === 2 && workNodes.every((n) => n.status === 'completed')) {
          break;
        }
      }
    }

    const finalPlan = await engine.client.getPlan(cid);
    expect(finalPlan.ok).toBe(true);
    if (finalPlan.ok) {
      const workNodes = finalPlan.value.nodes.filter((n) => n.kind === 'work');
      expect(workNodes).toHaveLength(2);
      expect(workNodes.every((n) => n.status === 'completed')).toBe(true);
      expect(landedCalls).toHaveLength(0);
    }

    // No automatic child landings or landings into main occurred
    expect(maxConcurrentLands).toBe(0);

    // Parent planning lease remains mounted (human must land plan/ui-opt -> main explicitly)
    const leasesRes = await engine.client.listLeases?.();
    expect(leasesRes?.ok).toBe(true);
    if (leasesRes?.ok) {
      const parentLease = leasesRes.value.find((l) => l.owner.kind === 'plan' && l.owner.planId === cid);
      expect(parentLease?.status).toBe('mounted');
      expect(parentLease?.branchName).toBe('plan/ui-opt');
    }
  });

  it('isolates assistant chat sessions per node while keeping same-node followups in the same session', async () => {
    const eventStore = new InMemoryEventStore();
    const streamStore = new InMemoryStreamStore();
    const blobStore = new InMemoryBlobStore();
    const clock = new FakeClock(3000);
    const timer = new FakeTimer(true);
    const ids = new SequentialIds();
    const registry = new InMemoryEngineRegistry();

    const driver: EngineDriver = {
      id: 'native',
      async probe() {
        return {
          id: 'native',
          available: true,
          models: ['fake-model'],
          capabilities: {
            resume: true,
            permissionModes: ['read_only', 'auto', 'ask'],
            toolFilter: 'fine',
            systemPrompt: 'native',
            images: 'native',
            mcp: 'native',
          },
        };
      },
      async runTurn(req: TurnRequest, _sig: AbortSignal, sink, hooks: TurnHooks): Promise<TurnOutcome> {
        hooks.onSession?.(`sess_${req.runId}`);
        sink.write('text', `reply:${req.runId}:${req.session.mode}`);
        return {
          kind: 'completed',
          finalText: `reply:${req.runId}`,
          sessionId: `sess_${req.runId}`,
          transcript: { turnId: req.turnId, parts: [{ kind: 'text', text: `reply:${req.runId}` }] },
        };
      },
    };
    registry.register(driver);

    const compileEnv: InMemoryCompileEnvReader = {
      getCompileEnv: () => ({ configGeneration: 1, agents: {}, workspaces: {} }),
      getAgent: () => undefined,
      getWorkspace: () => undefined,
      getDefaultWorkspaceId: () => undefined,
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
      assistantPlanner: {
        async propose(ctx, sig) {
          const outcome = await ctx.executeFormalTurn?.(
            {
              cwd: '.',
              engine: 'native',
              model: 'fake-model',
              prompt: ctx.prompt,
              permission: { mode: 'ask' },
              timeouts: { idleMs: 10000, hardMs: null },
              studioAccess: [],
            },
            sig,
          );
          const text = outcome?.kind === 'completed' ? outcome.finalText : 'ok';
          return {
            ok: true,
            value: {
              summary: text,
              steps: [{ kind: 'reply', markdown: text }],
            },
          };
        },
      },
    });

    const cid = asPlanId('c_node_sess');
    await engine.client.dispatch({
      type: 'plan.create',
      planId: cid,
      scope: { kind: 'global' },
      title: 'Plan Session Isolation',
      goal: 'Verify per-node session isolation',
    });
    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId: cid,
      kind: 'work',
      title: 'Branch One',
      draft: true,
    });
    await flushMicrotasks(8);

    const cRes = await engine.client.getPlan(cid);
    expect(cRes.ok).toBe(true);
    if (!cRes.ok) return;
    expect(cRes.value.edges).toEqual([]);
    const branchNode = cRes.value.nodes.find((n) => n.kind === 'work')!;

    await engine.client.dispatch({ type: 'assistant.chat', planId: cid, text: 'Root turn 1' });
    await engine.client.dispatch({
      type: 'assistant.chat',
      planId: cid,
      anchorNodeId: branchNode.id,
      text: 'Branch turn 1',
    });

    const rootRunId = makeAssistantNodeRunId(cid, undefined, undefined);
    const branchRunId = makeAssistantNodeRunId(cid, branchNode.id, undefined);
    expect(rootRunId).not.toBe(branchRunId);

    for (let i = 0; i < 20; i++) {
      await flushMicrotasks(6);
      const rRoot = await engine.client.getRun(rootRunId);
      const rBranch = await engine.client.getRun(branchRunId);
      if (
        rRoot.ok &&
        rBranch.ok &&
        rRoot.value.turns.length === 1 &&
        rRoot.value.status === 'idle' &&
        rBranch.value.turns.length === 1 &&
        rBranch.value.status === 'idle'
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, 10));
    }

    await engine.client.dispatch({
      type: 'assistant.chat',
      planId: cid,
      anchorNodeId: branchNode.id,
      text: 'Branch turn 2',
    });

    for (let i = 0; i < 20; i++) {
      await flushMicrotasks(6);
      const rBranch = await engine.client.getRun(branchRunId);
      if (rBranch.ok && rBranch.value.turns.length === 2 && rBranch.value.status === 'idle') {
        break;
      }
      await new Promise((r) => setTimeout(r, 10));
    }

    const rootRun = await engine.client.getRun(rootRunId);
    const branchRun = await engine.client.getRun(branchRunId);
    expect(rootRun.ok).toBe(true);
    expect(branchRun.ok).toBe(true);
    if (rootRun.ok && branchRun.ok) {
      expect(rootRun.value.turns).toHaveLength(1);
      expect(branchRun.value.turns).toHaveLength(2);
      expect(rootRun.value.sessionId).toBe(`sess_${rootRunId}`);
      expect(branchRun.value.sessionId).toBe(`sess_${branchRunId}`);
    }

    expect(engine.host.listRuns().find((r) => r.id === branchRunId)).toMatchObject({
      planId: cid,
      planNodeId: branchNode.id,
      planNodeTitle: 'Branch One',
      title: 'Branch One',
    });
    expect(engine.host.listRuns().find((r) => r.id === rootRunId)?.planNodeTitle).toBe(
      'Plan Session Isolation',
    );
    await engine.client.deletePlan?.(cid);
    expect((await engine.client.getRun(rootRunId)).ok).toBe(false);
    expect((await engine.client.getRun(branchRunId)).ok).toBe(false);
  });

  it('runs full 10-branch parallel Plan end-to-end: auto-mounts parent plan/* branch, skips studio-guide to dispatch to worker agent, forbids assistant from executing work, serially merges 10/10, and launches overall delivery Join', async () => {
    const eventStore = new InMemoryEventStore();
    const streamStore = new InMemoryStreamStore();
    const blobStore = new InMemoryBlobStore();
    const clock = new FakeClock(5000);
    const timer = new FakeTimer(true);
    const ids = new SequentialIds();
    const registry = new InMemoryEngineRegistry();
    const wsId = asWorkspaceId('ws_10branch');

    const executedTaskPrompts: string[] = [];
    const mountedOwners: string[] = [];
    const landedCalls: { readonly leaseId: string; readonly targetBranch?: string }[] = [];
    let activeLands = 0;
    let maxConcurrentLands = 0;

    const driver: EngineDriver = {
      id: 'codex',
      async probe() {
        return {
          id: 'codex',
          available: true,
          models: ['gpt-5-codex'],
          capabilities: {
            resume: true,
            permissionModes: ['read_only', 'auto'],
            toolFilter: 'none',
            systemPrompt: 'fold_into_prompt',
            images: 'via_file',
            mcp: 'via_assets_sync',
          },
        };
      },
      async runTurn(req: TurnRequest): Promise<TurnOutcome> {
        executedTaskPrompts.push(req.prompt);
        return {
          kind: 'completed',
          finalText: `交付完成: ${req.prompt.slice(0, 40)}`,
          sessionId: `sess_${req.runId}`,
          transcript: { turnId: req.turnId, parts: [{ kind: 'text', text: 'done' }] },
        };
      },
    };
    registry.register(driver);

    const workerAgentId = asAgentId('dev-worker');
    const agentsCatalog = {
      [STUDIO_GUIDE_AGENT_ID]: {
        schemaVersion: 1 as const,
        id: STUDIO_GUIDE_AGENT_ID,
        name: 'Studio 配置与答疑',
        layer: 'builtin' as const,
        engine: 'codex' as const,
        permission: { mode: 'auto' as const },
        timeouts: { idleSec: 600, hardSec: null },
        persona: 'Config guide only',
        personaRef: { sha256: 'guide-sha', size: 17, mime: 'text/markdown' },
        studioAccess: ['config.write:agents'],
        requiredLocks: [],
      },
      [workerAgentId]: {
        schemaVersion: 1 as const,
        id: workerAgentId,
        name: '开发执行智能体',
        layer: 'workspace' as const,
        engine: 'codex' as const,
        permission: { mode: 'auto' as const },
        timeouts: { idleSec: 600, hardSec: null },
        persona: 'You implement code changes.',
        personaRef: { sha256: 'worker-sha', size: 27, mime: 'text/markdown' },
        studioAccess: [],
        requiredLocks: [],
      },
    };
    const compileEnv: InMemoryCompileEnvReader = {
      getCompileEnv: () => ({
        configGeneration: 1,
        agents: {
          [STUDIO_GUIDE_AGENT_ID]: {
            id: asAgentRef(STUDIO_GUIDE_AGENT_ID),
            status: 'valid' as const,
            engine: 'codex' as const,
            permission: { mode: 'auto' as const },
            capabilities: {
              resume: true,
              permissionModes: ['read_only' as const, 'auto' as const],
              toolFilter: 'none' as const,
              systemPrompt: 'fold_into_prompt' as const,
              images: 'via_file' as const,
              mcp: 'via_assets_sync' as const,
            },
            requiredLocks: [],
          },
          [workerAgentId]: {
            id: asAgentRef(workerAgentId),
            status: 'valid' as const,
            engine: 'codex' as const,
            permission: { mode: 'auto' as const },
            capabilities: {
              resume: true,
              permissionModes: ['read_only' as const, 'auto' as const],
              toolFilter: 'none' as const,
              systemPrompt: 'fold_into_prompt' as const,
              images: 'via_file' as const,
              mcp: 'via_assets_sync' as const,
            },
            requiredLocks: [],
          },
        },
        workspaces: {
          [wsId]: {
            id: wsId,
            name: 'TenBranchWS',
            rootPath: '/repo-10',
            repos: [{ relPath: '.', vcs: 'git' as const, defaultBranch: 'main' }],
            isolation: { mode: 'worktree' as const, maxSlots: 16, baseBranch: 'main' },
          },
        },
      }),
      getAgent: (id: string) => agentsCatalog[id as keyof typeof agentsCatalog],
      getWorkspace: (id: string) =>
        id === wsId
          ? {
              id: wsId,
              name: 'TenBranchWS',
              rootPath: '/repo-10',
              repos: [{ relPath: '.', vcs: 'git' as const, defaultBranch: 'main' }],
              isolation: 'worktree' as const,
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
      assistantPlanner: {
        async resolveRuntimeConfig() {
          return {
            ok: true as const,
            value: {
              name: 'NaN 助理',
              engine: 'codex',
              model: 'gpt-5-codex',
              permission: { mode: 'auto' },
              timeouts: { idleSec: 600, hardSec: null },
              studioAccess: [],
            },
          };
        },
        async propose() {
          const branchSteps = Array.from({ length: 10 }, (_, idx) => ({
            kind: 'propose_branch' as const,
            tempId: `b${idx + 1}`,
            title: `优化部位 ${idx + 1}`,
            goal: `仅修改 src/part-${idx + 1}.ts，禁止触碰其他模块`,
            includeGate: false,
          }));
          return {
            ok: true as const,
            value: {
              summary: '已拆分为 10 个独立部位修改分支 + 末端整体交付节点',
              steps: [
                ...branchSteps,
                {
                  kind: 'propose_join' as const,
                  title: '10 项整体交付总验收',
                  dependsOn: Array.from({ length: 10 }, (_, idx) => `b${idx + 1}` as never),
                },
              ],
            },
          };
        },
      },
      workspaceOps: {
        probeTopology: async () => ({
          ok: true as const,
          value: {
            workspaceId: wsId,
            probedAtMs: 5000,
            kind: 'single_git' as const,
            repos: [{ relPath: '.', kind: 'git' as const, branch: 'main' }],
          },
        }),
        mount: async (req) => {
          mountedOwners.push(req.owner.kind);
          return {
            ok: true as const,
            value: {
              effectiveCwd: `/repo-10/.worktrees/${req.leaseId}`,
              repos: [
                {
                  relPath: '.',
                  worktreePath: `/repo-10/.worktrees/${req.leaseId}`,
                  branch: req.owner.kind === 'plan' ? 'plan/opt-x' : `plan/${req.leaseId}`,
                  baseCommit: 'abc123',
                  baseBranch: req.parentBranch ?? 'main',
                  targetBranch: req.targetBranch ?? req.parentBranch ?? 'main',
                  ...(req.parentBranch ? { parentBranch: req.parentBranch } : {}),
                },
              ],
            },
          };
        },
        sync: async () => ({ ok: true as const, mount: { effectiveCwd: '/repo-10', repos: [] } }),
        land: async (req) => {
          activeLands++;
          if (activeLands > maxConcurrentLands) maxConcurrentLands = activeLands;
          await new Promise((r) => setTimeout(r, 3));
          landedCalls.push({
            leaseId: req.leaseId,
            ...(req.targetBranch ? { targetBranch: req.targetBranch } : {}),
          });
          activeLands--;
          return { ok: true as const };
        },
        abortLanding: async () => {},
        release: async () => {},
        verify: async () => ({ intact: true }),
      },
    });

    // 0. Assistant (__assistant__) is strictly forbidden from executing Work or running with auto permission
    const illegalWork = await engine.client.dispatch({
      type: 'work.create',
      workId: asWorkId('w_illegal_asst'),
      title: 'Illegal assistant work',
      goal: 'Should reject',
      workspaceId: wsId,
      source: {
        kind: 'linear',
        steps: [
          {
            kind: 'task',
            id: asNodeId('n1'),
            name: 'Illegal step',
            executor: {
              kind: 'agent',
              agentRef: asAgentRef(ASSISTANT_AGENT_ID),
              prompt: { template: 'do work' },
            },
          },
        ],
      },
    });
    expect(illegalWork.ok).toBe(false);
    if (!illegalWork.ok) {
      expect(illegalWork.error.code).toBe('INVALID_COMMAND_PAYLOAD');
    }

    const illegalAutoRun = await engine.client.dispatch({
      type: 'run.create',
      runId: asRunId('r_illegal_auto_asst'),
      agentId: ASSISTANT_AGENT_ID,
      workspaceId: wsId,
      permission: { mode: 'auto' },
    });
    expect(illegalAutoRun.ok).toBe(false);
    if (!illegalAutoRun.ok) {
      expect(illegalAutoRun.error.code).toBe('PERMISSION_UNSUPPORTED');
    }

    // 1. User creates Plan "优化 X" WITHOUT manually mounting any parent branch first
    const cid = asPlanId('c_opt_x_10');
    await engine.client.dispatch({
      type: 'plan.create',
      planId: cid,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: '优化 X',
      goal: '分 10 个部位优化 X 并整体交付',
      canvasIsolation: 'parallel',
      settings: { autoMergeToParentBranch: true },
    });

    // 2. User chats in N0 asking assistant to split 10 branches + overall delivery Join
    await engine.client.dispatch({
      type: 'assistant.chat',
      planId: cid,
      text: '帮我拉 10 个需求 10 个分支做不同部位修改，最后整体交付',
    });

    for (let i = 0; i < 30; i++) {
      await flushMicrotasks(8);
      const c = await engine.client.getPlan(cid);
      if (c.ok && c.value.nodes.filter((n) => n.draft).length === 11) break;
      await new Promise((r) => setTimeout(r, 10));
    }

    const drafted = await engine.client.getPlan(cid);
    expect(drafted.ok).toBe(true);
    if (!drafted.ok) return;
    const draftIds = drafted.value.nodes.filter((n) => n.draft).map((n) => n.id);
    expect(draftIds).toHaveLength(11); // 10 work branches + 1 join node

    // 3. Human confirms all 11 draft nodes
    await engine.client.dispatch({
      type: 'plan.branch_confirm',
      planId: cid,
      planNodeIds: draftIds,
    });

    // Wait for 10 branches to execute, serially merge into plan/opt-x, and complete pure-barrier Join
    for (let i = 0; i < 80; i++) {
      await new Promise((r) => setTimeout(r, 15));
      const c = await engine.client.getPlan(cid);
      if (c.ok) {
        const joinNode = c.value.nodes.find((n) => n.kind === 'join');
        if (joinNode?.kind === 'join' && joinNode.status === 'completed') {
          break;
        }
      }
    }

    const finalPlan = await engine.client.getPlan(cid);
    expect(finalPlan.ok).toBe(true);
    if (!finalPlan.ok) return;

    const workNodes = finalPlan.value.nodes.filter((n) => n.kind === 'work');
    const joinNode = finalPlan.value.nodes.find((n) => n.kind === 'join');
    expect(workNodes).toHaveLength(10);
    expect(workNodes.every((n) => n.status === 'completed')).toBe(true);

    // Parent planning branch was auto-mounted once; GIT-M07: child works inherit & share it without auto-forking
    expect(mountedOwners.filter((k) => k === 'plan')).toHaveLength(1);
    expect(mountedOwners.filter((k) => k === 'work')).toHaveLength(0);

    // Join node acted as a pure sync barrier: completed with aggregated summary and did NOT spawn an extra CLI!
    expect(joinNode?.status).toBe('completed');
    expect(joinNode?.deliverySummary).toContain('已汇合上游 10 项任务');
    expect(executedTaskPrompts).toHaveLength(10);
    expect(
      executedTaskPrompts.filter((p) => p.includes('[执行环境与 Git 上下文]') && p.includes('plan/opt-x')),
    ).toHaveLength(10);
  });

  it('strips template autoMount: true when parent plan runs in direct isolation mode without a plan branch', async () => {
    const eventStore = new InMemoryEventStore();
    const streamStore = new InMemoryStreamStore();
    const blobStore = new InMemoryBlobStore();
    const clock = new FakeClock(6000);
    const timer = new FakeTimer(true);
    const ids = new SequentialIds();
    const wsId = asWorkspaceId('ws_direct_tpl');

    const mountedOwners: string[] = [];
    const registry = new InMemoryEngineRegistry();

    const compileEnv: InMemoryCompileEnvReader = {
      getCompileEnv: () => ({
        configGeneration: 1,
        agents: {},
        workspaces: {
          [wsId]: {
            id: wsId,
            name: 'DirectWS',
            rootPath: '/repo-direct',
            repos: [{ relPath: '.', vcs: 'git' as const, defaultBranch: 'main' }],
            isolation: { mode: 'worktree' as const, maxSlots: 4, baseBranch: 'main' },
          },
        },
        templates: {
          'direct-release-tpl': {
            schemaVersion: 1,
            id: 'direct-release-tpl',
            name: 'Direct Release Template',
            profile: 'lite' as const,
            nodes: [
              { id: 'start', kind: 'start' as const, name: '开始' },
              {
                id: 'prepare',
                kind: 'task' as const,
                name: '发版准备',
                workspace: wsId,
                autoMount: true,
                executor: { kind: 'simulated' as const },
              },
              { id: 'end', kind: 'end' as const, name: '完成' },
            ],
            edges: [
              { id: 'e1', from: 'start', to: 'prepare' },
              { id: 'e2', from: 'prepare', to: 'end' },
            ],
          },
        },
      }),
      getAgent: () => undefined,
      getWorkspace: (id: string) =>
        id === wsId
          ? {
              id: wsId,
              name: 'DirectWS',
              rootPath: '/repo-direct',
              repos: [{ relPath: '.', vcs: 'git' as const, defaultBranch: 'main' }],
              isolation: 'worktree' as const,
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
      assistantPlanner: {
        async propose() {
          return {
            ok: true as const,
            value: {
              summary: '在主线直接运行发版流',
              steps: [
                {
                  kind: 'propose_branch' as const,
                  tempId: 'rel',
                  title: '发布 0.1.5',
                  goal: '直接在 main 发版',
                  flowId: 'direct-release-tpl',
                },
              ],
            },
          };
        },
      },
      workspaceOps: {
        probeTopology: async () => ({
          ok: true as const,
          value: {
            workspaceId: wsId,
            probedAtMs: 6000,
            kind: 'single_git' as const,
            repos: [{ relPath: '.', kind: 'git' as const, branch: 'main' }],
          },
        }),
        mount: async (req) => {
          mountedOwners.push(req.owner.kind);
          return {
            ok: true as const,
            value: {
              effectiveCwd: `/repo-direct/.worktrees/${req.leaseId}`,
              repos: [],
            },
          };
        },
        sync: async () => ({ ok: true as const, mount: { effectiveCwd: '/repo-direct', repos: [] } }),
        land: async () => ({ ok: true as const }),
        abortLanding: async () => {},
        release: async () => {},
        verify: async () => ({ intact: true }),
      },
    });

    const cid = asPlanId('c_direct_release');
    await engine.client.dispatch({
      type: 'plan.create',
      planId: cid,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: '直接主线发版',
      goal: '不用拉 worktree，直接主线操作',
      canvasIsolation: 'direct',
    });

    await engine.client.dispatch({
      type: 'assistant.chat',
      planId: cid,
      text: '直接发版',
    });

    for (let i = 0; i < 20; i++) {
      await flushMicrotasks(8);
      const c = await engine.client.getPlan(cid);
      if (c.ok && c.value.nodes.some((n) => n.draft)) break;
      await new Promise((r) => setTimeout(r, 10));
    }

    const drafted = await engine.client.getPlan(cid);
    expect(drafted.ok).toBe(true);
    if (!drafted.ok) return;
    const draftIds = drafted.value.nodes.filter((n) => n.draft).map((n) => n.id);
    expect(draftIds).toHaveLength(1);

    await engine.client.dispatch({
      type: 'plan.branch_confirm',
      planId: cid,
      planNodeIds: draftIds,
    });

    for (let i = 0; i < 40; i++) {
      await flushMicrotasks(8);
      const c = await engine.client.getPlan(cid);
      const workNode = c.ok ? c.value.nodes.find((n) => n.kind === 'work') : undefined;
      if (workNode?.status === 'completed') break;
      await new Promise((r) => setTimeout(r, 10));
    }

    const after = await engine.client.getPlan(cid);
    expect(after.ok).toBe(true);
    if (!after.ok) return;
    const workNode = after.value.nodes.find((n) => n.kind === 'work');
    expect(workNode?.kind).toBe('work');
    expect(workNode?.status).toBe('completed');
    // No plan or worktree lease should be mounted in direct mode!
    expect(mountedOwners).toEqual([]);
    if (workNode?.kind === 'work' && workNode.workId) {
      const work = await engine.client.getWork(workNode.workId);
      expect(work.ok).toBe(true);
      if (work.ok) {
        const prepareNode = work.value.plan.nodes.find((n) => n.id === 'prepare');
        expect(prepareNode?.autoMount).toBe(false);
        expect(work.value.workspaces[wsId]?.leaseId).toBeNull();
      }
    }
  });

  it('chains parallel works -> Join -> Land Gate -> target_direct release flow without mounting release worktree', async () => {
    const eventStore = new InMemoryEventStore();
    const streamStore = new InMemoryStreamStore();
    const blobStore = new InMemoryBlobStore();
    const clock = new FakeClock(7000);
    const timer = new FakeTimer(true);
    const ids = new SequentialIds();
    const wsId = asWorkspaceId('ws_chain_rel');
    const registry = new InMemoryEngineRegistry();

    const mountedOwners: string[] = [];
    const landCalls: {
      readonly leaseId: string;
      readonly style: string;
      readonly targetBranch?: string;
      readonly commitContext?: { readonly title?: string; readonly items?: readonly string[] };
    }[] = [];
    let preflightReady = false;

    const compileEnv: InMemoryCompileEnvReader = {
      getCompileEnv: () => ({
        configGeneration: 1,
        agents: {},
        workspaces: {
          [wsId]: {
            id: wsId,
            name: 'ReleaseChainWS',
            rootPath: '/repo-rel',
            repos: [{ relPath: '.', vcs: 'git' as const, defaultBranch: 'main' }],
            isolation: { mode: 'worktree' as const, maxSlots: 6, baseBranch: 'main' },
          },
        },
        templates: {
          'nan-release-flow': {
            schemaVersion: 1,
            id: 'nan-release-flow',
            name: '自动发版流',
            profile: 'lite' as const,
            executionMode: 'target_direct' as const,
            nodes: [
              { id: 'start', kind: 'start' as const, name: '开始' },
              {
                id: 'prepare',
                kind: 'task' as const,
                name: '发版准备',
                workspace: wsId,
                autoMount: true,
                executor: { kind: 'simulated' as const },
              },
              { id: 'end', kind: 'end' as const, name: '完成' },
            ],
            edges: [
              { id: 'e1', from: 'start', to: 'prepare' },
              { id: 'e2', from: 'prepare', to: 'end' },
            ],
          },
        },
      }),
      getAgent: () => undefined,
      getWorkspace: (id: string) =>
        id === wsId
          ? {
              id: wsId,
              name: 'ReleaseChainWS',
              rootPath: '/repo-rel',
              repos: [{ relPath: '.', vcs: 'git' as const, defaultBranch: 'main' }],
              isolation: 'worktree' as const,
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
        probeTopology: async () => ({
          ok: true as const,
          value: {
            workspaceId: wsId,
            probedAtMs: 7000,
            kind: 'single_git' as const,
            repos: [{ relPath: '.', kind: 'git' as const, branch: 'main' }],
          },
        }),
        mount: async (req) => {
          mountedOwners.push(req.owner.kind);
          return {
            ok: true as const,
            value: {
              effectiveCwd: `/repo-rel/.worktrees/${req.leaseId}`,
              repos: [
                {
                  relPath: '.',
                  worktreePath: `/repo-rel/.worktrees/${req.leaseId}`,
                  branch: req.owner.kind === 'plan' ? 'plan/c_chain_rel' : `work/${req.leaseId}`,
                  baseCommit: 'head0',
                  baseBranch: req.parentBranch ?? 'main',
                  targetBranch: req.targetBranch ?? req.parentBranch ?? 'main',
                  ...(req.parentBranch ? { parentBranch: req.parentBranch } : {}),
                },
              ],
            },
          };
        },
        sync: async () => ({ ok: true as const, mount: { effectiveCwd: '/repo-rel', repos: [] } }),
        land: async (req) => {
          landCalls.push({
            leaseId: req.leaseId,
            style: req.style,
            ...(req.targetBranch ? { targetBranch: req.targetBranch } : {}),
            ...(req.commitContext ? { commitContext: req.commitContext } : {}),
          });
          return { ok: true as const };
        },
        preflightLand: async (opts) => ({
          checkedAtMs: clock.nowMs(),
          ...(opts.branchName ? { sourceBranch: opts.branchName } : {}),
          targetBranch: opts.targetBranch ?? 'main',
          ready: preflightReady,
          alreadyLanded: false,
          ahead: 2,
          behind: 0,
          targetDirty: !preflightReady,
          ...(!preflightReady
            ? {
                targetDirtyFiles: ['dirty.txt'],
                blockerCode: 'LANDING_BLOCKED_DIRTY',
                blockerMessage: '目标分支 main 存在未提交改动',
              }
            : {}),
        }),
        abortLanding: async () => {},
        release: async () => {},
        verify: async () => ({ intact: true }),
      },
    });

    const cid = asPlanId('c_chain_rel');
    await engine.client.dispatch({
      type: 'plan.create',
      planId: cid,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: 'v0.1.6 发布链路',
      goal: '并行改完 -> 捆扎 -> 合入 main -> 直跑发版流',
      canvasIsolation: 'parallel',
      settings: { gatePolicy: 'optional', autoMergeToParentBranch: true },
    });

    const created = await engine.client.getPlan(cid);
    expect(created).toMatchObject({ ok: true, value: { nodes: [], edges: [] } });

    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId: cid,
      kind: 'work',
      title: '改动 A',
      includeGate: false,
      draft: true,
    });
    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId: cid,
      kind: 'work',
      title: '改动 B',
      includeGate: false,
      draft: true,
    });
    const withWorks = await engine.client.getPlan(cid);
    const workNodes = withWorks.ok ? withWorks.value.nodes.filter((n) => n.kind === 'work') : [];
    expect(workNodes).toHaveLength(2);

    await engine.client.dispatch({
      type: 'plan.join_add',
      planId: cid,
      title: '汇合捆扎',
      dependsOn: workNodes.map((n) => n.id),
      draft: true,
    });
    const withJoin = await engine.client.getPlan(cid);
    const joinId = withJoin.ok ? withJoin.value.nodes.find((n) => n.kind === 'join')!.id : ('' as never);

    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId: cid,
      parentNodeId: joinId,
      kind: 'land',
      title: '合入 main',
      targetBranch: 'main',
      draft: true,
    });
    const withLand = await engine.client.getPlan(cid);
    const landId = withLand.ok ? withLand.value.nodes.find((n) => n.kind === 'land')!.id : ('' as never);

    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId: cid,
      parentNodeId: landId,
      kind: 'work',
      title: '发布 v0.1.6',
      flowId: 'nan-release-flow',
      executionMode: 'target_direct',
      draft: true,
    });

    await engine.client.dispatch({ type: 'plan.branch_confirm', planId: cid });

    // Wait until Join completes and Land Gate finishes initial preflight (blocked because dirty)
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 15));
      const c = await engine.client.getPlan(cid);
      const ln = c.ok ? c.value.nodes.find((n) => n.id === landId) : undefined;
      if (ln?.kind === 'land' && ln.status === 'awaiting_approval' && ln.preflight) break;
    }

    const blockedPlan = await engine.client.getPlan(cid);
    expect(blockedPlan.ok).toBe(true);
    if (!blockedPlan.ok) return;
    const landBefore = blockedPlan.value.nodes.find((n) => n.id === landId);
    expect(landBefore?.kind).toBe('land');
    if (landBefore?.kind === 'land') {
      expect(landBefore.preflight?.ready).toBe(false);
      expect(landBefore.preflight?.targetDirtyFiles).toEqual(['dirty.txt']);
    }

    // User cleans main repo and re-runs preflight + approves land
    preflightReady = true;
    await engine.client.dispatch({ type: 'plan.land_preflight', planId: cid, planNodeId: landId });
    await flushMicrotasks(8);
    await engine.client.dispatch({ type: 'plan.land_approve', planId: cid, planNodeId: landId });

    // Wait for release work to complete
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 15));
      const c = await engine.client.getPlan(cid);
      const rel = c.ok ? c.value.nodes.find((n) => n.title === '发布 v0.1.6') : undefined;
      if (rel?.status === 'completed') break;
    }

    const donePlan = await engine.client.getPlan(cid);
    expect(donePlan.ok).toBe(true);
    if (!donePlan.ok) return;
    expect(donePlan.value.nodes.find((n) => n.id === landId)?.status).toBe('completed');
    const relNode = donePlan.value.nodes.find((n) => n.title === '发布 v0.1.6');
    expect(relNode?.status).toBe('completed');
    // GIT-M07: Only 1 plan mount; child feature works share it and release work MUST NOT mount a worktree!
    expect(mountedOwners).toEqual(['plan']);
    const planLandCall = landCalls.find((c) => c.targetBranch === 'main');
    expect(planLandCall).toBeDefined();
    expect(planLandCall?.style).toBe('squash');
    expect(planLandCall?.commitContext?.title).toBe('v0.1.6 发布链路');
    expect(planLandCall?.commitContext?.items).toEqual(['改动 A', '改动 B']);
    if (relNode?.kind === 'work' && relNode.workId) {
      const relWork = await engine.client.getWork(relNode.workId);
      expect(relWork.ok).toBe(true);
      if (relWork.ok) {
        expect(relWork.value.plan.nodes.find((n) => n.id === 'prepare')?.autoMount).toBe(false);
        expect(relWork.value.workspaces[wsId]?.leaseId).toBeNull();
        expect(relWork.value.goal).toContain('target_direct');
      }
    }
  });

  it('honors template target_direct executionMode even when plan work node specifies inherit', async () => {
    const eventStore = new InMemoryEventStore();
    const streamStore = new InMemoryStreamStore();
    const blobStore = new InMemoryBlobStore();
    const clock = new FakeClock(8000);
    const timer = new FakeTimer(true);
    const ids = new SequentialIds();
    const wsId = asWorkspaceId('ws_inherit_rel');
    const registry = new InMemoryEngineRegistry();
    const mountedOwners: string[] = [];

    const compileEnv: InMemoryCompileEnvReader = {
      getCompileEnv: () => ({
        configGeneration: 1,
        agents: {},
        workspaces: {
          [wsId]: {
            id: wsId,
            name: 'InheritRelWS',
            rootPath: '/repo-inherit-rel',
            repos: [{ relPath: '.', vcs: 'git' as const, defaultBranch: 'main' }],
            isolation: { mode: 'worktree' as const, maxSlots: 4, baseBranch: 'main' },
          },
        },
        templates: {
          'nan-release-flow': {
            schemaVersion: 1,
            id: 'nan-release-flow',
            name: '自动发版流',
            profile: 'lite' as const,
            executionMode: 'target_direct' as const,
            nodes: [
              { id: 'start', kind: 'start' as const, name: '开始' },
              {
                id: 'prepare',
                kind: 'task' as const,
                name: '发版准备',
                workspace: wsId,
                autoMount: true,
                executor: { kind: 'simulated' as const },
              },
              { id: 'end', kind: 'end' as const, name: '完成' },
            ],
            edges: [
              { id: 'e1', from: 'start', to: 'prepare' },
              { id: 'e2', from: 'prepare', to: 'end' },
            ],
          },
        },
      }),
      getAgent: () => undefined,
      getWorkspace: (id: string) =>
        id === wsId
          ? {
              id: wsId,
              name: 'InheritRelWS',
              rootPath: '/repo-inherit-rel',
              repos: [{ relPath: '.', vcs: 'git' as const, defaultBranch: 'main' }],
              isolation: 'worktree' as const,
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
        probeTopology: async () => ({
          ok: true as const,
          value: {
            workspaceId: wsId,
            probedAtMs: 8000,
            kind: 'single_git' as const,
            repos: [{ relPath: '.', kind: 'git' as const, branch: 'main' }],
          },
        }),
        mount: async (req) => {
          mountedOwners.push(req.owner.kind);
          return {
            ok: true as const,
            value: {
              effectiveCwd: `/repo-inherit-rel/.worktrees/${req.leaseId}`,
              repos: [
                {
                  relPath: '.',
                  worktreePath: `/repo-inherit-rel/.worktrees/${req.leaseId}`,
                  branch: req.owner.kind === 'plan' ? 'plan/c_inherit_rel' : `work/${req.leaseId}`,
                  baseCommit: 'head0',
                  baseBranch: req.parentBranch ?? 'main',
                  targetBranch: req.targetBranch ?? req.parentBranch ?? 'main',
                  ...(req.parentBranch ? { parentBranch: req.parentBranch } : {}),
                },
              ],
            },
          };
        },
        sync: async () => ({ ok: true as const, mount: { effectiveCwd: '/repo-inherit-rel', repos: [] } }),
        land: async () => ({ ok: true as const }),
        abortLanding: async () => {},
        release: async () => {},
        verify: async () => ({ intact: true }),
      },
    });

    const cid = asPlanId('c_inherit_rel');
    await engine.client.dispatch({
      type: 'plan.create',
      planId: cid,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: 'v0.1.6 直接发版',
      goal: '测试节点 inherit 回落到模板 target_direct',
      canvasIsolation: 'parallel',
    });
    const initPlan = await engine.client.getPlan(cid);
    expect(initPlan).toMatchObject({ ok: true, value: { nodes: [], edges: [] } });

    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId: cid,
      kind: 'work',
      title: '发布 v0.1.6',
      flowId: 'nan-release-flow',
      executionMode: 'inherit',
      draft: true,
    });
    await engine.client.dispatch({ type: 'plan.branch_confirm', planId: cid });

    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 15));
      const c = await engine.client.getPlan(cid);
      const rel = c.ok ? c.value.nodes.find((n) => n.title === '发布 v0.1.6') : undefined;
      if (rel?.status === 'completed') break;
    }

    const donePlan = await engine.client.getPlan(cid);
    expect(donePlan.ok).toBe(true);
    if (!donePlan.ok) return;
    const relNode = donePlan.value.nodes.find((n) => n.title === '发布 v0.1.6');
    expect(relNode?.status).toBe('completed');
    // Neither plan lease nor work lease should be mounted for a target_direct flow.
    expect(mountedOwners).toHaveLength(0);
    if (relNode?.kind === 'work' && relNode.workId) {
      const relWork = await engine.client.getWork(relNode.workId);
      expect(relWork.ok).toBe(true);
      if (relWork.ok) {
        expect(relWork.value.plan.nodes.find((n) => n.id === 'prepare')?.autoMount).toBe(false);
        expect(relWork.value.workspaces[wsId]?.leaseId).toBeNull();
        expect(relWork.value.goal).toContain('target_direct');
      }
    }
  });

  it('transitions lease from landing to blocked with INTERNAL_ERROR when workspaceOps.land throws', async () => {
    const eventStore = new InMemoryEventStore();
    const streamStore = new InMemoryStreamStore();
    const blobStore = new InMemoryBlobStore();
    const clock = new FakeClock(9000);
    const timer = new FakeTimer(true);
    const ids = new SequentialIds();
    const registry = new InMemoryEngineRegistry();
    const wsId = asWorkspaceId('ws_land_throw');

    const compileEnv: InMemoryCompileEnvReader = {
      getCompileEnv: () => ({
        configGeneration: 1,
        agents: {},
        workspaces: {
          [wsId]: {
            id: wsId,
            name: 'LandThrowWS',
            rootPath: '/repo-land-throw',
            repos: [{ relPath: '.', vcs: 'git' as const, defaultBranch: 'main' }],
            isolation: { mode: 'worktree' as const, maxSlots: 4, baseBranch: 'main' },
          },
        },
      }),
      getAgent: () => undefined,
      getWorkspace: (id: string) =>
        id === wsId
          ? {
              id: wsId,
              name: 'LandThrowWS',
              rootPath: '/repo-land-throw',
              repos: [{ relPath: '.', vcs: 'git' as const, defaultBranch: 'main' }],
              isolation: { mode: 'worktree' as const, maxSlots: 4, baseBranch: 'main' },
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
        probeTopology: async () => ({
          ok: true as const,
          value: {
            workspaceId: wsId,
            probedAtMs: 9000,
            kind: 'single_git' as const,
            repos: [{ relPath: '.', kind: 'git' as const, branch: 'main' }],
          },
        }),
        mount: async (req) => ({
          ok: true as const,
          value: {
            effectiveCwd: `/repo-land-throw/.worktrees/${req.leaseId}`,
            repos: [
              {
                relPath: '.',
                worktreePath: `/repo-land-throw/.worktrees/${req.leaseId}`,
                branch: `work/${req.leaseId}`,
                baseCommit: 'abc123',
                baseBranch: 'main',
                targetBranch: 'main',
              },
            ],
          },
        }),
        sync: async () => {
          throw new Error('sync exploded');
        },
        land: async () => {
          throw new Error('land exploded');
        },
        abortLanding: async () => {},
        release: async () => {
          throw new Error('release exploded');
        },
        verify: async () => ({ intact: true }),
      },
    });

    const leaseId = asLeaseId('l_land_throw');
    await engine.client.dispatch({
      type: 'lease.mount',
      leaseId,
      owner: { kind: 'work', workId: asWorkId('w_land_throw') },
      workspaceId: wsId,
      strategy: 'worktree',
      targetBranch: 'main',
    });
    await flushMicrotasks(12);

    const mountedRes = await engine.client.getLease(leaseId);
    expect(mountedRes.ok).toBe(true);
    if (!mountedRes.ok) return;
    expect(mountedRes.value.status).toBe('mounted');

    await engine.client.dispatch({
      type: 'lease.land',
      leaseId,
      seenSeq: mountedRes.value.lastSeq,
      style: 'merge',
      targetBranch: 'main',
    });
    await flushMicrotasks(12);

    const blockedRes = await engine.client.getLease(leaseId);
    expect(blockedRes.ok).toBe(true);
    if (!blockedRes.ok) return;
    expect(blockedRes.value.status).toBe('blocked');
    expect(blockedRes.value.error?.code).toBe('INTERNAL_ERROR');
    expect(blockedRes.value.error?.message).toContain('land exploded');
    expect(blockedRes.value.landing?.blockedError?.code).toBe('INTERNAL_ERROR');
    expect(blockedRes.value.landing?.blockedError?.message).toContain('land exploded');

    const summariesRes = await engine.client.listLeases?.();
    expect(summariesRes?.ok).toBe(true);
    if (summariesRes?.ok) {
      const summary = summariesRes.value.find((item) => item.id === leaseId);
      expect(summary?.status).toBe('blocked');
      expect(summary?.blockedError?.code).toBe('INTERNAL_ERROR');
      expect(summary?.blockedError?.message).toContain('land exploded');
    }

    // Also verify release throwing still transitions lease to released instead of getting stuck
    await engine.client.dispatch({
      type: 'lease.release',
      leaseId,
      seenSeq: blockedRes.value.lastSeq,
      dirty: 'discard',
    });
    await flushMicrotasks(12);

    const releasedRes = await engine.client.getLease(leaseId);
    expect(releasedRes.ok).toBe(true);
    if (releasedRes.ok) {
      expect(releasedRes.value.status).toBe('released');
    }
  });

  it('passes explicit commitMessage and work title commitContext to WorkspaceOps.land', async () => {
    const eventStore = new InMemoryEventStore();
    const streamStore = new InMemoryStreamStore();
    const blobStore = new InMemoryBlobStore();
    const clock = new FakeClock(9500);
    const timer = new FakeTimer(true);
    const ids = new SequentialIds();
    const wsId = asWorkspaceId('ws_land_ctx');
    const registry = new InMemoryEngineRegistry();
    const recorded: {
      readonly style: string;
      readonly commitMessage?: string;
      readonly commitContext?: { readonly title?: string; readonly items?: readonly string[] };
    }[] = [];

    const compileEnv: InMemoryCompileEnvReader = {
      getCompileEnv: () => ({
        configGeneration: 1,
        agents: {},
        workspaces: {
          [wsId]: {
            id: wsId,
            name: 'LandCtxWS',
            rootPath: '/repo-ctx',
            repos: [{ relPath: '.', vcs: 'git' as const, defaultBranch: 'main' }],
            isolation: { mode: 'worktree' as const, maxSlots: 4, baseBranch: 'main' },
          },
        },
        templates: {},
      }),
      getAgent: () => undefined,
      getWorkspace: (id: string) =>
        id === wsId
          ? {
              id: wsId,
              name: 'LandCtxWS',
              rootPath: '/repo-ctx',
              repos: [{ relPath: '.', vcs: 'git' as const, defaultBranch: 'main' }],
              isolation: 'worktree' as const,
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
        probeTopology: async () => ({
          ok: true as const,
          value: {
            workspaceId: wsId,
            probedAtMs: 9500,
            kind: 'single_git' as const,
            repos: [{ relPath: '.', kind: 'git' as const, branch: 'main' }],
          },
        }),
        mount: async (req) => ({
          ok: true as const,
          value: {
            effectiveCwd: `/repo-ctx/.worktrees/${req.leaseId}`,
            repos: [
              {
                relPath: '.',
                worktreePath: `/repo-ctx/.worktrees/${req.leaseId}`,
                branch: `work/${req.leaseId}`,
                baseCommit: 'abc',
                baseBranch: 'main',
                targetBranch: 'main',
              },
            ],
          },
        }),
        sync: async () => ({ ok: true as const, mount: { effectiveCwd: '/repo-ctx', repos: [] } }),
        land: async (req) => {
          recorded.push({
            style: req.style,
            ...(req.commitMessage !== undefined ? { commitMessage: req.commitMessage } : {}),
            ...(req.commitContext !== undefined ? { commitContext: req.commitContext } : {}),
          });
          return { ok: true as const };
        },
        abortLanding: async () => {},
        release: async () => {},
        verify: async () => ({ intact: true }),
      },
    });

    const workId = asWorkId('w_land_ctx');
    await engine.client.dispatch({
      type: 'work.create',
      workId,
      title: '优化分支合入日志',
      goal: '测试 commitContext 与 commitMessage',
      workspaceId: wsId,
      source: {
        kind: 'linear',
        steps: [{ kind: 'task', id: asNodeId('s1'), name: '步骤一', executor: { kind: 'simulated' } }],
      },
    });

    const leaseId = asLeaseId('l_land_ctx');
    await engine.client.dispatch({
      type: 'lease.mount',
      leaseId,
      owner: { kind: 'work', workId },
      workspaceId: wsId,
      strategy: 'worktree',
      targetBranch: 'main',
    });
    await flushMicrotasks(12);

    const mounted = await engine.client.getLease(leaseId);
    expect(mounted.ok).toBe(true);
    if (!mounted.ok) return;

    await engine.client.dispatch({
      type: 'lease.land',
      leaseId,
      seenSeq: mounted.value.lastSeq,
      commitMessage: 'feat: custom work landing commit',
      releaseAfter: false,
    });
    await flushMicrotasks(12);

    expect(recorded).toEqual([
      {
        style: 'squash',
        commitMessage: 'feat: custom work landing commit',
        commitContext: { title: '优化分支合入日志' },
      },
    ]);
  });

  it('forwards mounted worktree cwd to nodeRunner.execute for run_node effects', async () => {
    const eventStore = new InMemoryEventStore();
    const streamStore = new InMemoryStreamStore();
    const blobStore = new InMemoryBlobStore();
    const clock = new FakeClock(7000);
    const timer = new FakeTimer(true);
    const ids = new SequentialIds();
    const registry = new InMemoryEngineRegistry();
    const wsId = asWorkspaceId('ws_wt_run_node');

    const executedReqs: { readonly nodeId: string; readonly cwd?: string }[] = [];

    const compileEnv: InMemoryCompileEnvReader = {
      getCompileEnv: () => ({
        configGeneration: 1,
        agents: {},
        workspaces: {
          [wsId]: {
            id: wsId,
            name: 'WtRunNodeWS',
            rootPath: '/repo-wt',
            repos: [{ relPath: '.', vcs: 'git' as const, defaultBranch: 'main' }],
            isolation: { mode: 'worktree' as const, maxSlots: 4, baseBranch: 'main' },
          },
        },
      }),
      getAgent: () => undefined,
      getWorkspace: (id: string) =>
        id === wsId
          ? {
              id: wsId,
              name: 'WtRunNodeWS',
              rootPath: '/repo-wt',
              repos: [{ relPath: '.', vcs: 'git' as const, defaultBranch: 'main' }],
              isolation: { mode: 'worktree' as const, maxSlots: 4, baseBranch: 'main' },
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
      nodeRunner: {
        async execute(req, _signal, sink) {
          executedReqs.push({ nodeId: req.nodeId, ...(req.cwd !== undefined ? { cwd: req.cwd } : {}) });
          sink.write('text', `ran ${req.nodeId} in ${req.cwd ?? 'unset'}`);
          return { kind: 'completed', output: { summary: 'ok' } };
        },
      },
      engines: registry,
      compileEnv,
      promptAssembler: new SimplePromptAssembler(blobStore),
      credentials: new NoopTurnCredentialIssuer(),
      workspaceOps: {
        probeTopology: async () => ({
          ok: true as const,
          value: {
            workspaceId: wsId,
            probedAtMs: 7000,
            kind: 'single_git' as const,
            repos: [{ relPath: '.', kind: 'git' as const, branch: 'main' }],
          },
        }),
        mount: async (req) => ({
          ok: true as const,
          value: {
            effectiveCwd: `/repo-wt/.worktrees/${req.leaseId}`,
            repos: [
              {
                relPath: '.',
                worktreePath: `/repo-wt/.worktrees/${req.leaseId}`,
                branch: `work/${req.leaseId}`,
                baseCommit: 'abc123',
                baseBranch: 'main',
                targetBranch: 'main',
              },
            ],
          },
        }),
        sync: async () => ({ ok: true as const, mount: { effectiveCwd: '/repo-wt', repos: [] } }),
        land: async () => ({ ok: true as const }),
        abortLanding: async () => {},
        release: async () => {},
        verify: async () => ({ intact: true }),
      },
    });

    const wid = asWorkId('w_wt_run_node');
    const createRes = await engine.client.dispatch({
      type: 'work.create',
      workId: wid,
      workspaceId: wsId,
      title: 'Worktree sys_op test',
      goal: 'Run sys_op inside worktree',
      source: {
        kind: 'document',
        document: {
          schemaVersion: 1,
          id: 'doc_wt_sysop',
          name: 'WT SysOp',
          profile: 'lite',
          nodes: [
            { id: 'start', kind: 'start', name: 'Start' },
            {
              id: 'check_explicit',
              kind: 'task',
              name: 'Check Explicit WS',
              workspace: wsId,
              autoMount: true,
              executor: { kind: 'sys_op', op: 'proc.shellExec', args: { command: 'echo hi' } },
            },
            {
              id: 'check_fallback',
              kind: 'task',
              name: 'Check Fallback WS',
              executor: { kind: 'sys_op', op: 'proc.shellExec', args: { command: 'echo bye' } },
            },
            { id: 'end', kind: 'end', name: 'End' },
          ],
          edges: [
            { id: 'e1', from: 'start', to: 'check_explicit' },
            { id: 'e2', from: 'check_explicit', to: 'check_fallback' },
            { id: 'e3', from: 'check_fallback', to: 'end' },
          ],
        },
      },
    });
    expect(createRes.ok).toBe(true);

    await engine.client.dispatch({ type: 'work.start', workId: wid });
    await flushMicrotasks(20);

    const workRes = await engine.client.getWork(wid);
    expect(workRes.ok).toBe(true);
    if (!workRes.ok) return;
    expect(workRes.value.status).toBe('completed');

    const boundCwd = workRes.value.workspaces[wsId]?.cwd;
    expect(boundCwd).toMatch(/^\/repo-wt\/\.worktrees\//);
    expect(executedReqs).toEqual([
      { nodeId: 'check_explicit', cwd: boundCwd },
      { nodeId: 'check_fallback', cwd: boundCwd },
    ]);
  });

  it('syncLinkedPlanFromWork computes branch-pruned stepProgress (2/2 instead of 2/5) on completed linked work', async () => {
    const eventStore = new InMemoryEventStore();
    const streamStore = new InMemoryStreamStore();
    const blobStore = new InMemoryBlobStore();
    const clock = new FakeClock(5000);
    const timer = new FakeTimer(true);
    const ids = new SequentialIds();
    const registry = new InMemoryEngineRegistry();

    const branchedFlowDoc = {
      schemaVersion: 1,
      id: 'bp_branch_progress',
      name: 'Branched Progress Flow',
      profile: 'blueprint' as const,
      blackboard: { vars: [{ name: 'fast', type: 'boolean' as const, default: true }], files: [] },
      nodes: [
        { id: 'start', kind: 'start' as const, name: 'Start' },
        { id: 't1', kind: 'task' as const, name: 'T1', executor: { kind: 'simulated' as const } },
        { id: 'b1', kind: 'branch' as const, name: 'B1', condition: 'vars.fast == true' },
        { id: 't2', kind: 'task' as const, name: 'T2', executor: { kind: 'simulated' as const } },
        { id: 't3', kind: 'task' as const, name: 'T3', executor: { kind: 'simulated' as const } },
        { id: 't4', kind: 'task' as const, name: 'T4', executor: { kind: 'simulated' as const } },
        { id: 't5', kind: 'task' as const, name: 'T5', executor: { kind: 'simulated' as const } },
        { id: 'end', kind: 'end' as const, name: 'End' },
      ],
      edges: [
        { id: 'e1', from: 'start', to: 't1' },
        { id: 'e2', from: 't1', to: 'b1' },
        { id: 'e3', from: 'b1', to: 't2', exit: 'true' },
        { id: 'e4', from: 't2', to: 'end' },
        { id: 'e5', from: 'b1', to: 't3', exit: 'false' },
        { id: 'e6', from: 't3', to: 't4' },
        { id: 'e7', from: 't4', to: 't5' },
        { id: 'e8', from: 't5', to: 'end' },
      ],
    };

    const compileEnv: InMemoryCompileEnvReader = {
      getCompileEnv: () => ({
        configGeneration: 1,
        agents: {},
        workspaces: {},
        templates: { bp_branch_progress: branchedFlowDoc },
      }),
      getAgent: () => undefined,
      getWorkspace: () => undefined,
      getDefaultWorkspaceId: () => undefined,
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
    });

    const cid = asPlanId('c_branch_prog');
    await engine.client.dispatch({
      type: 'plan.create',
      planId: cid,
      scope: { kind: 'global' },
      title: 'Branch Progress Plan',
      goal: 'Verify pruned stepProgress',
    });
    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId: cid,
      kind: 'work',
      title: 'Branched Work',
      flowId: 'bp_branch_progress',
      draft: true,
    });
    await engine.client.dispatch({ type: 'plan.branch_confirm', planId: cid });
    await flushMicrotasks(30);

    const cRes = await engine.client.getPlan(cid);
    expect(cRes.ok).toBe(true);
    if (!cRes.ok) return;
    const workNode = cRes.value.nodes.find((n) => n.kind === 'work');
    expect(workNode?.kind).toBe('work');
    if (workNode?.kind !== 'work') return;
    expect(workNode.workStatus).toBe('completed');
    expect(workNode.stepProgress).toBe('2/2');
  });

  it('resolves lease conflict with bound work agent or roster non-readonly agent in effectiveCwd with permission:auto, supports run.send follow-up, and never auto-lands', async () => {
    const eventStore = new InMemoryEventStore();
    const streamStore = new InMemoryStreamStore();
    const blobStore = new InMemoryBlobStore();
    const clock = new FakeClock(9000);
    const ids = new SequentialIds();
    const timer = new FakeTimer(true);
    const registry = new InMemoryEngineRegistry();

    const turnRequests: TurnRequest[] = [];
    let landCount = 0;

    registry.register({
      id: 'codex',
      probe: async () => ({
        id: 'codex',
        available: true,
        models: ['gpt-5'],
        capabilities: {
          resume: true,
          permissionModes: ['read_only', 'auto'],
          toolFilter: 'none',
          systemPrompt: 'fold_into_prompt',
          images: 'via_file',
          mcp: 'via_assets_sync',
        },
      }),
      runTurn: async (req: TurnRequest, _signal: AbortSignal, sink: StreamSink, hooks: TurnHooks) => {
        turnRequests.push(req);
        hooks.onSession(`sess_${turnRequests.length}`);
        if (turnRequests.length === 1)
          await hooks.requestPermission?.({
            requestId: 'resolve_work' as never,
            tool: 'edit_file',
            category: 'edit',
            summary: 'Resolve conflict',
          });
        sink.write('text', `resolved in ${req.cwd}`);
        return {
          kind: 'completed',
          finalText: `冲突已在 ${req.cwd} 修复并完成验证，请人工点击继续合并。`,
          sessionId: `sess_${turnRequests.length}`,
          transcript: { turnId: req.turnId, parts: [{ kind: 'text', text: 'done' }] },
        };
      },
    });

    const wsId = asWorkspaceId('ws_conf');
    const coderAgent = {
      schemaVersion: 1,
      id: asAgentId('coder'),
      name: 'Coder',
      engine: 'codex' as const,
      model: 'gpt-5',
      permission: { mode: 'auto' as const },
      timeouts: { idleSec: 60, hardSec: null },
      studioAccess: ['read'],
      requiredLocks: [],
      persona: '你是工作区开发者，工作目录 {{workspace.path}}。',
      personaRef: { sha256: 'p_coder', size: 10, mime: 'text/markdown' },
      layer: 'workspace' as const,
    };
    const reviewerRoAgent = {
      schemaVersion: 1,
      id: asAgentId('ro_reviewer'),
      name: 'ReadOnlyReviewer',
      engine: 'codex' as const,
      model: 'gpt-5',
      permission: { mode: 'read_only' as const },
      timeouts: { idleSec: 60, hardSec: null },
      studioAccess: [],
      requiredLocks: [],
      persona: '只读审阅者',
      personaRef: { sha256: 'p_ro', size: 10, mime: 'text/markdown' },
      layer: 'workspace' as const,
    };
    const helperAgent = {
      schemaVersion: 1,
      id: asAgentId('fixer'),
      name: 'Fixer',
      engine: 'codex' as const,
      model: 'gpt-5',
      permission: { mode: 'ask' as const },
      timeouts: { idleSec: 60, hardSec: null },
      studioAccess: [],
      requiredLocks: [],
      persona: '冲突修复专家 @ {{workspace.path}}',
      personaRef: { sha256: 'p_fixer', size: 10, mime: 'text/markdown' },
      layer: 'workspace' as const,
    };

    const agentsMap = {
      [coderAgent.id]: coderAgent,
      [reviewerRoAgent.id]: reviewerRoAgent,
      [helperAgent.id]: helperAgent,
    };

    const compileEnv: InMemoryCompileEnvReader = {
      getCompileEnv: () => ({
        configGeneration: 1,
        defaultWorkspaceId: wsId,
        agents: {
          coder: {
            id: asAgentRef('coder'),
            status: 'valid',
            engine: 'codex',
            capabilities: {
              resume: true,
              permissionModes: ['read_only', 'auto'],
              toolFilter: 'none',
              systemPrompt: 'fold_into_prompt',
              images: 'via_file',
              mcp: 'via_assets_sync',
            },
          },
          ro_reviewer: {
            id: asAgentRef('ro_reviewer'),
            status: 'valid',
            engine: 'codex',
            capabilities: {
              resume: true,
              permissionModes: ['read_only', 'auto'],
              toolFilter: 'none',
              systemPrompt: 'fold_into_prompt',
              images: 'via_file',
              mcp: 'via_assets_sync',
            },
          },
          fixer: {
            id: asAgentRef('fixer'),
            status: 'valid',
            engine: 'codex',
            capabilities: {
              resume: true,
              permissionModes: ['read_only', 'auto'],
              toolFilter: 'none',
              systemPrompt: 'fold_into_prompt',
              images: 'via_file',
              mcp: 'via_assets_sync',
            },
          },
        },
        workspaces: {
          [wsId]: { id: wsId, name: 'ConflictWS', rootPath: '/repo-conf' },
        },
      }),
      getAgent: (id: string) => agentsMap[id as keyof typeof agentsMap],
      getWorkspace: (id: string) =>
        id === wsId
          ? {
              id: wsId,
              title: 'ConflictWS',
              rootPath: '/repo-conf',
              isolation: 'worktree' as const,
              landing: {
                mode: 'merge_local' as const,
                style: 'merge' as const,
                verifyCommand: 'pnpm test:unit',
              },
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
      nodeRunner: {
        execute: async () => ({ kind: 'completed', output: { summary: 'work done' } }),
      },
      engines: registry,
      compileEnv,
      promptAssembler: {
        assemble: async () => ({
          prompt: 'work prompt',
          inputRef: await blobStore.put(new Uint8Array([1]), 'text/plain'),
        }),
        expandPersona: (persona, opts) => ({
          ok: true,
          value: persona.replace(/\{\{\s*workspace\.path\s*\}\}/g, opts?.cwd ?? ''),
        }),
      },
      credentials: new NoopTurnCredentialIssuer(),
      workspaceOps: {
        probeTopology: async () => ({
          ok: true as const,
          value: {
            workspaceId: wsId,
            probedAtMs: 9000,
            kind: 'single_git' as const,
            repos: [{ relPath: '.', kind: 'git' as const, branch: 'main' }],
          },
        }),
        mount: async (req) => ({
          ok: true as const,
          value: {
            effectiveCwd: `/repo-conf/.worktrees/${req.leaseId}`,
            repos: [
              {
                relPath: '.',
                worktreePath: `/repo-conf/.worktrees/${req.leaseId}`,
                branch: 'feat/resolve-me',
                baseCommit: 'deadbeef',
                baseBranch: 'main',
                targetBranch: 'main',
              },
            ],
          },
        }),
        sync: async () => ({ ok: true as const, mount: { effectiveCwd: '/repo-conf', repos: [] } }),
        land: async () => {
          landCount++;
          return {
            ok: false as const,
            kind: 'conflict' as const,
            conflictFiles: ['src/conflict.ts'],
            error: makeError('LANDING_CONFLICT', 'conflict in src/conflict.ts'),
          };
        },
        abortLanding: async () => {},
        release: async () => {},
        verify: async () => ({ intact: true }),
      },
    });

    // Create work bound to `coder`
    const wid = asWorkId('w_conf');
    await engine.client.dispatch({
      type: 'work.create',
      workId: wid,
      workspaceId: wsId,
      title: 'Conflict Work',
      goal: 'Implement feature',
      source: {
        kind: 'linear',
        steps: [
          {
            kind: 'task',
            id: asNodeId('t1'),
            name: 'Dev',
            workspace: wsId,
            executor: { kind: 'agent', agentRef: asAgentRef('coder'), prompt: { template: 'do it' } },
          },
        ],
      },
    });

    const leaseId = asLeaseId('l_conf_engine');
    await engine.client.dispatch({
      type: 'lease.mount',
      leaseId,
      owner: { kind: 'work', workId: wid },
      workspaceId: wsId,
      branchName: 'feat/resolve-me',
      targetBranch: 'main',
    });
    await flushMicrotasks(20);

    const mounted = await engine.client.getLease(leaseId);
    expect(mounted.ok && mounted.value.status).toBe('mounted');
    if (!mounted.ok) return;

    await engine.client.dispatch({
      type: 'lease.land',
      leaseId,
      seenSeq: mounted.value.lastSeq,
      style: 'merge',
    });
    await flushMicrotasks(20);
    expect(landCount).toBe(1);

    const conflicted = await engine.client.getLease(leaseId);
    expect(conflicted.ok && conflicted.value.status).toBe('conflict');
    if (!conflicted.ok) return;

    // 1. Read-only agent must be rejected
    const roReject = await engine.client.dispatch({
      type: 'lease.resolve_conflict',
      leaseId,
      seenSeq: conflicted.value.lastSeq,
      agentId: asAgentId('ro_reviewer'),
    });
    expect(roReject.ok).toBe(false);
    if (!roReject.ok) expect(roReject.error.code).toBe('PERMISSION_UNSUPPORTED');

    // 2. Omitting agentId automatically selects bound work node agent (`coder`)
    const resolveRes = await engine.client.dispatch({
      type: 'lease.resolve_conflict',
      leaseId,
      seenSeq: conflicted.value.lastSeq,
    });
    expect(resolveRes.ok).toBe(true);
    await flushMicrotasks(30);

    const leaseAfter = await engine.client.getLease(leaseId);
    expect(leaseAfter.ok).toBe(true);
    if (!leaseAfter.ok) return;
    expect(leaseAfter.value.status).toBe('conflict');
    expect(leaseAfter.value.conflictResolveRunId).toBeTruthy();
    const firstRunId = leaseAfter.value.conflictResolveRunId!;
    expect(engine.host.listRuns().find((r) => r.id === firstRunId)).toMatchObject({
      leaseId,
      origin: { kind: 'lease', leaseId },
      status: 'awaiting_permission',
    });
    const permission = engine.host
      .getInbox()
      .find((item) => item.kind === 'permission' && item.runId === firstRunId);
    expect(permission).toMatchObject({ kind: 'permission', runId: firstRunId, leaseId });
    if (permission?.kind !== 'permission') throw new Error('missing work approval');
    expect(
      await engine.client.dispatch({
        type: 'permission.decide',
        runId: firstRunId,
        requestId: permission.requestId,
        decision: 'allow',
      }),
    ).toMatchObject({ ok: true });
    await flushMicrotasks(30);

    const leasesList = await engine.client.listLeases();
    expect(leasesList.ok).toBe(true);
    if (leasesList.ok) {
      const sum = leasesList.value.find((l) => l.id === leaseId);
      expect(sum?.conflictFiles).toEqual(['src/conflict.ts']);
      expect(sum?.conflictResolveRunId).toBe(firstRunId);
    }

    expect(turnRequests).toHaveLength(1);
    const req1 = turnRequests[0]!;
    expect(req1.cwd).toBe(`/repo-conf/.worktrees/${leaseId}`);
    expect(req1.permission).toEqual({ mode: 'auto' });
    expect(req1.systemPrompt).toContain(`/repo-conf/.worktrees/${leaseId}`);
    expect(req1.prompt).toContain('feat/resolve-me');
    expect(req1.prompt).toContain('main');
    expect(req1.prompt).toContain('src/conflict.ts');
    expect(req1.prompt).toContain('pnpm test:unit');
    expect(req1.prompt).toContain('git add');
    expect(req1.prompt).toContain('git commit');
    expect(req1.prompt).toContain('lease.land');

    // AC-3: Run completion must NEVER auto-trigger lease.land / continue_landing
    expect(landCount).toBe(1);

    // Follow-up run.send preserves lease origin, agentId, effectiveCwd, and permission:auto
    const runState1 = await engine.client.getRun(firstRunId);
    expect(runState1.ok).toBe(true);
    if (runState1.ok) {
      expect(runState1.value.origin).toEqual({ kind: 'lease', leaseId, agentId: asAgentId('coder') });
      expect(runState1.value.status).toBe('idle');
    }
    const followRes = await engine.client.dispatch({
      type: 'run.send',
      runId: firstRunId,
      text: '请再检查一下 git status',
    });
    expect(followRes.ok).toBe(true);
    await flushMicrotasks(30);
    expect(turnRequests).toHaveLength(2);
    expect(turnRequests[1]!.cwd).toBe(`/repo-conf/.worktrees/${leaseId}`);
    expect(turnRequests[1]!.permission).toEqual({ mode: 'auto' });
    expect(turnRequests[1]!.systemPrompt).toContain(`/repo-conf/.worktrees/${leaseId}`);

    // 3. Explicit non-read-only roster agent override (`fixer`) also runs with permission:auto
    const resolveExplicit = await engine.client.dispatch({
      type: 'lease.resolve_conflict',
      leaseId,
      seenSeq: engine.host.getLease(leaseId)!.lastSeq,
      agentId: asAgentId('fixer'),
    });
    expect(resolveExplicit.ok).toBe(true);
    await flushMicrotasks(30);
    expect(turnRequests).toHaveLength(3);
    expect(turnRequests[2]!.agent?.id).toBe(asAgentId('fixer'));
    expect(turnRequests[2]!.permission).toEqual({ mode: 'auto' });
    expect(landCount).toBe(1);
  });

  it('[PLAN-A01] [PLAN-P10] assistant.reset deletes the scoped assistant run, clears timeline history, aborts in-flight turns, and restarts a fresh session', async () => {
    const eventStore = new InMemoryEventStore();
    const streamStore = new InMemoryStreamStore();
    const blobStore = new InMemoryBlobStore();
    const clock = new FakeClock(7000);
    const timer = new FakeTimer(true);
    const ids = new SequentialIds();
    const registry = new InMemoryEngineRegistry();

    const capturedSessions: Array<{ readonly mode: string; readonly sessionId?: string }> = [];
    const capturedContinuations: boolean[] = [];

    const mockDriver: EngineDriver = {
      id: 'codex',
      async probe() {
        return {
          id: 'codex',
          available: true,
          models: ['gpt-5'],
          capabilities: {
            resume: true,
            permissionModes: ['read_only', 'auto'],
            toolFilter: 'none',
            systemPrompt: 'fold_into_prompt',
            images: 'via_file',
            mcp: 'via_assets_sync',
          },
        };
      },
      async runTurn(
        req: TurnRequest,
        signal: AbortSignal,
        sink: StreamSink,
        hooks: TurnHooks,
      ): Promise<TurnOutcome> {
        capturedSessions.push(req.session);
        if (signal.aborted) return { kind: 'aborted' };
        const sessionId = `sess_fresh_${capturedSessions.length}`;
        hooks.onSession?.(sessionId);
        sink.write('text', `reply:${req.prompt}`);
        return {
          kind: 'completed',
          finalText: `reply:${req.prompt}`,
          sessionId,
          transcript: { turnId: req.turnId, parts: [{ kind: 'text', text: `reply:${req.prompt}` }] },
        };
      },
    };
    registry.register(mockDriver);

    const compileEnv: InMemoryCompileEnvReader = {
      getCompileEnv: () => ({ configGeneration: 1, agents: {}, workspaces: {} }),
      getAgent: () => undefined,
      getWorkspace: () => ({
        id: asWorkspaceId('ws1'),
        title: 'WS1',
        rootPath: '/repo',
        configMode: 'repo' as const,
        isolation: 'worktree' as const,
      }),
      getDefaultWorkspaceId: () => asWorkspaceId('ws1'),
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
      assistantPlanner: {
        async propose(ctx, signal) {
          capturedContinuations.push(Boolean(ctx.isContinuation));
          const outcome = await ctx.executeFormalTurn!(
            {
              cwd: '/repo',
              engine: 'codex',
              model: 'gpt-5',
              prompt: ctx.prompt,
              permission: { mode: 'read_only' },
              timeouts: { idleMs: 1000, hardMs: null },
              studioAccess: [],
            },
            signal,
          );
          if (outcome.kind === 'aborted') {
            return { ok: true, value: { summary: 'Aborted', steps: [] } };
          }
          return {
            ok: true,
            value: {
              summary: 'Assistant reply',
              steps: [{ kind: 'reply', markdown: outcome.kind === 'completed' ? outcome.finalText : '' }],
            },
          };
        },
      },
    });

    const cid = asPlanId('plan_reset_test');
    await engine.client.dispatch({
      type: 'plan.create',
      planId: cid,
      scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws1') },
      title: 'Reset Assistant Plan',
      goal: 'Verify session restart',
    });
    const p0 = await engine.client.getPlan(cid);
    expect(p0.ok).toBe(true);
    if (!p0.ok) return;
    expect(p0.value.nodes).toEqual([]);
    const rootRunId = makeAssistantNodeRunId(cid, undefined, undefined);

    await engine.client.dispatch({ type: 'assistant.chat', planId: cid, text: 'Turn 1' });
    for (let i = 0; i < 20; i++) {
      await flushMicrotasks(6);
      const r = await engine.client.getRun(rootRunId);
      if (r.ok && r.value.turns.length === 1 && r.value.status === 'idle') break;
      await new Promise((res) => setTimeout(res, 10));
    }

    await engine.client.dispatch({ type: 'assistant.chat', planId: cid, text: 'Turn 2' });
    for (let i = 0; i < 20; i++) {
      await flushMicrotasks(6);
      const r = await engine.client.getRun(rootRunId);
      if (r.ok && r.value.turns.length === 2 && r.value.status === 'idle') break;
      await new Promise((res) => setTimeout(res, 10));
    }

    expect(capturedContinuations).toEqual([false, true]);
    expect(capturedSessions[0]?.mode).toBe('new');
    expect(capturedSessions[1]?.mode).toBe('resume');

    // Reset session: deletes run and clears timeline notes/decisions
    const resetRes = await engine.client.dispatch({ type: 'assistant.reset', planId: cid });
    expect(resetRes.ok).toBe(true);

    const deletedRun = await engine.client.getRun(rootRunId);
    expect(deletedRun.ok).toBe(false);

    const planAfterReset = await engine.client.getPlan(cid);
    expect(planAfterReset.ok).toBe(true);
    if (planAfterReset.ok) {
      expect(planAfterReset.value.timeline.filter((e) => e.kind === 'note' || e.kind === 'decision')).toEqual(
        [],
      );
    }

    // Next chat starts a brand-new session (mode='new', isContinuation=false)
    await engine.client.dispatch({ type: 'assistant.chat', planId: cid, text: 'Fresh Turn 1' });
    for (let i = 0; i < 20; i++) {
      await flushMicrotasks(6);
      const r = await engine.client.getRun(rootRunId);
      if (r.ok && r.value.turns.length === 1 && r.value.status === 'idle') break;
      await new Promise((res) => setTimeout(res, 10));
    }

    const freshRun = await engine.client.getRun(rootRunId);
    expect(freshRun.ok).toBe(true);
    if (freshRun.ok) {
      expect(freshRun.value.turns).toHaveLength(1);
      expect(freshRun.value.turns[0]?.index).toBe(1);
      expect(freshRun.value.turns[0]?.session).toBe('new');
    }
    expect(capturedContinuations[2]).toBe(false);
    expect(capturedSessions[2]).toEqual({ mode: 'new' });
  });

  it('[WORK-W06] tracks stage runtime details and active duration across permission waits and recovery', async () => {
    const eventStore = new InMemoryEventStore();
    const streamStore = new InMemoryStreamStore();
    const blobStore = new InMemoryBlobStore();
    const clock = new FakeClock(10_000);
    const timer = new FakeTimer(true);
    const ids = new SequentialIds();
    const registry = new InMemoryEngineRegistry();
    const wsId = asWorkspaceId('ws_stats');

    let releaseWorkTurn: (() => void) | undefined;
    registry.register({
      id: 'codex',
      async probe() {
        return {
          id: 'codex',
          available: true,
          models: ['gpt-5.4'],
          defaultModel: 'gpt-5.4',
          capabilities: {
            resume: true,
            permissionModes: ['read_only', 'auto', 'ask'],
            toolFilter: 'none',
            systemPrompt: 'fold_into_prompt',
            images: 'via_file',
            mcp: 'via_assets_sync',
          },
        };
      },
      async runTurn(req, _signal, sink, hooks) {
        if (req.prompt.includes('work-node')) {
          sink.write('text', 'work in progress');
          clock.advance(2000);
          const permPromise = hooks.requestPermission?.({
            requestId: asRequestId('perm_w1'),
            tool: 'bash',
            category: 'shell',
            summary: 'run check',
          });
          await new Promise<void>((resolve) => {
            releaseWorkTurn = resolve;
          });
          await permPromise;
          clock.advance(3000);
          return {
            kind: 'completed',
            finalText: 'work done',
            sessionId: 'sess_codex_1',
            usage: { inputTokens: 120, outputTokens: 80, totalTokens: 200, source: 'reported' },
            transcript: { turnId: req.turnId, parts: [{ kind: 'text', text: 'work done' }] },
          };
        }
        clock.advance(1500);
        return {
          kind: 'completed',
          finalText: 'chat done',
          sessionId: 'sess_chat_1',
          usage: { inputTokens: 50, outputTokens: 25, totalTokens: 75, source: 'reported' },
          transcript: { turnId: req.turnId, parts: [{ kind: 'text', text: 'chat done' }] },
        };
      },
    });
    registry.register({
      id: 'cursor',
      async probe() {
        return {
          id: 'cursor',
          available: true,
          models: ['composer-2.5'],
          defaultModel: 'composer-2.5',
          capabilities: {
            resume: true,
            permissionModes: ['read_only', 'auto'],
            toolFilter: 'none',
            systemPrompt: 'fold_into_prompt',
            images: 'via_file',
            mcp: 'via_assets_sync',
          },
        };
      },
      async runTurn(req) {
        clock.advance(4000);
        return {
          kind: 'completed',
          finalText: 'cursor done',
          sessionId: 'sess_cursor_1',
          usage: { source: 'unreported' },
          transcript: { turnId: req.turnId, parts: [{ kind: 'text', text: 'cursor done' }] },
        };
      },
    });

    const agentsMap = {
      codex_dev: {
        schemaVersion: 1 as const,
        id: asAgentId('codex_dev'),
        name: 'Codex Dev',
        engine: 'codex' as const,
        model: 'gpt-5.4',
        persona: 'dev',
        personaRef: { sha256: 'p_codex', size: 3, mime: 'text/plain' },
        layer: 'workspace' as const,
        permission: { mode: 'ask' as const },
        timeouts: { idleSec: 60, hardSec: null },
        requiredLocks: [],
        studioAccess: [],
      },
      cursor_dev: {
        schemaVersion: 1 as const,
        id: asAgentId('cursor_dev'),
        name: 'Cursor Dev',
        engine: 'cursor' as const,
        model: 'composer-2.5',
        persona: 'dev',
        personaRef: { sha256: 'p_cursor', size: 3, mime: 'text/plain' },
        layer: 'workspace' as const,
        permission: { mode: 'auto' as const },
        timeouts: { idleSec: 60, hardSec: null },
        requiredLocks: [],
        studioAccess: [],
      },
    };
    const workspacesMap = {
      [wsId]: {
        id: wsId,
        title: 'StatsWS',
        rootPath: '/repo',
        configMode: 'repo' as const,
        isolation: 'serial' as const,
      },
    };
    const compileEnv: CompileEnvReader = {
      getCompileEnv: () => ({
        configGeneration: 1,
        agents: {
          codex_dev: { id: asAgentRef('codex_dev'), status: 'valid', engine: 'codex', model: 'gpt-5.4' },
          cursor_dev: {
            id: asAgentRef('cursor_dev'),
            status: 'valid',
            engine: 'cursor',
            model: 'composer-2.5',
          },
        },
        workspaces: {
          [wsId]: { id: wsId, title: 'StatsWS', rootPath: '/repo', isolation: 'serial' },
        },
        defaultWorkspaceId: wsId,
      }),
      getAgent: (id) =>
        id === 'codex_dev' ? agentsMap.codex_dev : id === 'cursor_dev' ? agentsMap.cursor_dev : undefined,
      getWorkspace: (id) => (id === wsId ? workspacesMap[wsId] : undefined),
      getDefaultWorkspaceId: () => wsId,
    };

    const makeEngine = () =>
      createStudioEngine({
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
      });

    const engine1 = makeEngine();

    // 1. Cursor chat run (4000ms, unreported usage)
    const cursorRunId = asRunId('run_cursor_chat');
    await engine1.client.dispatch({
      type: 'run.create',
      runId: cursorRunId,
      agentId: asAgentId('cursor_dev'),
      workspaceId: wsId,
      title: 'Cursor Chat',
    });
    await engine1.client.dispatch({ type: 'run.send', runId: cursorRunId, text: 'hello cursor' });
    await flushMicrotasks(12);

    // 2. Plan with Codex work node hitting permission wait
    const planId = asPlanId('plan_stats');
    await engine1.client.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: 'Stats Plan',
      goal: 'Measure active duration',
      canvasIsolation: 'direct',
    });
    await engine1.client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'work',
      title: 'Codex Work',
      goal: 'work-node execute',
      agentId: asAgentId('codex_dev'),
      workspaceId: wsId,
      includeGate: false,
      draft: true,
    });
    await engine1.client.dispatch({ type: 'plan.branch_confirm', planId });

    // Wait until the codex work turn hits permission.requested and pauses Work timing
    let permItem: Extract<InboxItem, { readonly kind: 'permission' }> | undefined;
    let workId = asWorkId('missing');
    for (let i = 0; i < 40; i++) {
      await flushMicrotasks(6);
      const inboxMid = await engine1.client.getInbox();
      if (inboxMid.ok) {
        const found = inboxMid.value.find((item) => item.kind === 'permission');
        if (found?.kind === 'permission') {
          permItem = found;
        }
      }
      const planMid = await engine1.client.getPlan(planId);
      if (planMid.ok && planMid.value.workIds[0]) {
        workId = planMid.value.workIds[0];
        const wRes = await engine1.client.getWork(workId);
        if (
          permItem &&
          wRes.ok &&
          Object.values(wRes.value.nodes).some((n) => n.status === 'running' && n.awaitingPermission)
        ) {
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 5));
    }

    expect(permItem?.kind).toBe('permission');
    const worksMid = await engine1.client.listWorks();
    const workSummaryMid = worksMid.ok ? worksMid.value.find((w) => w.id === workId) : undefined;
    expect(workSummaryMid?.activeDurationMs).toBe(2000);

    clock.advance(25_000);

    const pausedWork = await engine1.client.getWork(workId);
    const pausedNode = pausedWork.ok
      ? Object.values(pausedWork.value.nodes).find(
          (node) => node.status === 'running' && node.awaitingPermission,
        )
      : undefined;
    expect(pausedNode).toMatchObject({
      status: 'running',
      turnId: permItem?.turnId,
      runId: permItem?.runId,
      runtime: {
        model: 'gpt-5.4',
        timing: { accumulatedActiveMs: 2000, activeSegmentStartedAtMs: null },
      },
    });
    expect(pausedNode?.runtime?.usage).toBeUndefined();
    expect(pausedWork.ok && pausedWork.value.definitions.agents['codex_dev']?.name).toBe('Codex Dev');
    expect(pausedNode?.status).toBe('running');
    if (pausedNode?.status === 'running') {
      const frames: StreamFrame[] = [];
      await engine1.host.streamHub.flush(pausedNode.turnId);
      const unsubscribe = engine1.client.subscribeStream(pausedNode.turnId, { fromOffset: 0 }, (batch) =>
        frames.push(...batch),
      );
      try {
        await expect.poll(() => frames).toMatchObject([{ kind: 'text', data: 'work in progress' }]);
      } finally {
        unsubscribe();
      }
    }

    if (permItem?.kind === 'permission') {
      await engine1.client.dispatch({
        type: 'permission.decide',
        runId: permItem.runId,
        requestId: permItem.requestId,
        decision: 'allow',
      });
    }
    releaseWorkTurn?.();
    for (let i = 0; i < 40; i++) {
      await flushMicrotasks(6);
      const wRes = await engine1.client.getWork(workId);
      if (wRes.ok && wRes.value.status === 'completed') break;
      await new Promise((r) => setTimeout(r, 5));
    }

    // Close plan
    await engine1.client.dispatch({ type: 'plan.close', planId, status: 'done' });

    const worksAfter = await engine1.client.listWorks();
    const workSum = worksAfter.ok ? worksAfter.value.find((w) => w.id === workId) : undefined;
    // Active = 2000ms before permission + 3000ms after permission = 5000ms (25_000ms excluded!)
    expect(workSum?.activeDurationMs).toBe(5000);
    expect(workSum?.usage).toMatchObject({
      inputTokens: 120,
      outputTokens: 80,
      totalTokens: 200,
      reportedTurnCount: 1,
      unreportedTurnCount: 0,
      status: 'complete',
    });

    const plansAfter = await engine1.client.listPlans();
    const planSum = plansAfter.ok ? plansAfter.value.find((p) => p.id === planId) : undefined;
    expect(planSum?.activeDurationMs).toBe(5000);
    expect(planSum?.usage?.totalTokens).toBe(200);

    // 3. Simulate server restart: new host instance recovers from eventStore
    clock.advance(60_000);
    const engine2 = makeEngine();
    await engine2.host.recoverAll();

    const recoveredWork = await engine2.client.getWork(workId);
    expect(recoveredWork.ok && recoveredWork.value.nodes[pausedNode!.id]).toMatchObject({
      status: 'completed',
      output: { summary: 'work done' },
      runtime: {
        model: 'gpt-5.4',
        timing: { accumulatedActiveMs: 5000, activeSegmentStartedAtMs: null },
        usage: { totalTokens: 200 },
      },
    });

    const recoveredPlans = await engine2.client.listPlans();
    const recoveredPlanSum = recoveredPlans.ok
      ? recoveredPlans.value.find((p) => p.id === planId)
      : undefined;
    expect(recoveredPlanSum?.activeDurationMs).toBe(5000);
    expect(recoveredPlanSum?.usage?.totalTokens).toBe(200);

    const usageStatsRes = await engine2.client.getUsageStats({ workspaceId: wsId });
    expect(usageStatsRes.ok).toBe(true);
    if (usageStatsRes.ok) {
      expect(usageStatsRes.value.totals).toMatchObject({
        totalTokens: 200,
        activeDurationMs: 9000, // 5000 (codex) + 4000 (cursor)
        reportedTurnCount: 1,
        unreportedTurnCount: 1,
        usageStatus: 'partial',
      });
      const codexRow = usageStatsRes.value.byEngine.find((e) => e.engine === 'codex');
      const cursorRow = usageStatsRes.value.byEngine.find((e) => e.engine === 'cursor');
      expect(codexRow?.activeDurationMs).toBe(5000);
      expect(codexRow?.models[0]?.model).toBe('gpt-5.4');
      expect(cursorRow?.activeDurationMs).toBe(4000);
      expect(cursorRow?.usageStatus).toBe('unreported');
    }
  });

  it('[WEB-N07] syncs plan node mergeStatus across conflict -> resolving -> auto-continue -> merged and clears conflict state', async () => {
    const wsId = asWorkspaceId('ws_plan_conflict');
    let landAttempt = 0;
    let verifyOk = false;

    const eventStore = new InMemoryEventStore();
    const streamStore = new InMemoryStreamStore();
    const blobStore = new InMemoryBlobStore();
    const clock = new FakeClock(1000);
    const timer = new FakeTimer(true);
    const ids = new SequentialIds();
    const registry = new InMemoryEngineRegistry();
    const codexDriver: EngineDriver = {
      id: 'codex',
      probe: async () => ({
        id: 'codex',
        available: true,
        models: ['gpt-5'],
        capabilities: {
          resume: true,
          permissionModes: ['read_only', 'ask', 'auto'],
          toolFilter: 'none',
          systemPrompt: 'fold_into_prompt',
          images: 'via_file',
          mcp: 'via_assets_sync',
        },
      }),
      runTurn: async (
        req: TurnRequest,
        _signal: AbortSignal,
        _sink: StreamSink,
        _hooks: TurnHooks,
      ): Promise<TurnOutcome> => ({
        kind: 'completed',
        finalText: 'resolved conflict and committed',
        sessionId: 'sess-conf-1',
        transcript: { turnId: req.turnId, parts: [] },
      }),
    };
    registry.register(codexDriver);

    const coderAgent = {
      schemaVersion: 1 as const,
      id: asAgentId('coder'),
      name: '开发智能体',
      engine: 'codex' as const,
      model: 'gpt-5',
      permission: { mode: 'auto' as const },
      timeouts: { idleSec: 60, hardSec: null },
      studioAccess: [],
      requiredLocks: [],
      persona: 'Work in {{workspace.path}}',
      personaRef: { sha256: 'p1', size: 10, mime: 'text/markdown' },
      layer: 'workspace' as const,
    };

    const compileEnv = {
      getCompileEnv: () => ({
        agents: {
          coder: {
            id: asAgentRef('coder'),
            status: 'valid',
            engine: 'codex',
            capabilities: {
              resume: true,
              permissionModes: ['read_only', 'ask', 'auto'],
              toolFilter: 'none',
              systemPrompt: 'fold_into_prompt',
              images: 'via_file',
              mcp: 'via_assets_sync',
            },
          },
        },
        workspaces: { [wsId]: { id: wsId, name: 'PlanConflictRepo', rootPath: '/repo-plan' } },
      }),
      getAgent: (id: string) => (id === 'coder' ? coderAgent : undefined),
      getWorkspace: (id: string) =>
        id === wsId
          ? {
              schemaVersion: 1 as const,
              id: wsId,
              title: 'PlanConflictRepo',
              rootPath: '/repo-plan',
              isolation: 'worktree' as const,
              landing: {
                mode: 'merge_local' as const,
                style: 'squash' as const,
                verifyCommand: 'pnpm check',
              },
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
      nodeRunner: new SimulatedNodeRunner(timer),
      engines: registry,
      compileEnv,
      promptAssembler: new SimplePromptAssembler(blobStore),
      credentials: new NoopTurnCredentialIssuer(),
      workspaceOps: {
        probeTopology: async () => ({
          ok: true as const,
          value: {
            workspaceId: wsId,
            probedAtMs: 1000,
            kind: 'single_git' as const,
            repos: [{ relPath: '.', kind: 'git' as const, branch: 'main' }],
          },
        }),
        mount: async (opts) => {
          const branch =
            opts.branchName ?? (opts.owner.kind === 'plan' ? 'plan/v019' : `work/${opts.leaseId}`);
          return {
            ok: true as const,
            value: {
              effectiveCwd: `/repo-plan/.worktrees/${opts.leaseId}`,
              repos: [
                {
                  relPath: '.',
                  worktreePath: `/repo-plan/.worktrees/${opts.leaseId}`,
                  branch,
                  baseCommit: 'abc123',
                  baseBranch: opts.targetBranch ?? 'main',
                  targetBranch: opts.targetBranch ?? 'main',
                  ...(opts.parentBranch ? { parentBranch: opts.parentBranch } : {}),
                },
              ],
            },
          };
        },
        sync: async () => ({ ok: true as const, mount: { effectiveCwd: '/repo-plan', repos: [] } }),
        land: async () => {
          landAttempt += 1;
          if (landAttempt === 1) {
            return {
              ok: false as const,
              kind: 'conflict' as const,
              conflictFiles: ['apps/web/src/App.tsx'],
              error: makeError('LANDING_CONFLICT', 'Merge conflict in apps/web/src/App.tsx'),
            };
          }
          return { ok: true as const };
        },
        abortLanding: async () => {},
        release: async () => {},
        verify: async () => ({ intact: true }),
      },
      leaseConflictResolver: {
        inspectConflicts: async ({ fallbackFiles }) => fallbackFiles ?? ['apps/web/src/App.tsx'],
        verifyConflictResolved: async () => {
          if (!verifyOk) {
            return {
              ok: false as const,
              conflictFiles: ['apps/web/src/App.tsx'],
              error: '仍有 1 个文件残留冲突标记',
            };
          }
          return { ok: true as const };
        },
        buildConflictPrompt: (input) => ({
          ok: true as const,
          value: { prompt: `resolve ${input.conflictFiles.join(', ')}` },
        }),
      },
    });

    const cid = asPlanId('plan_conf_sync');
    await engine.client.dispatch({
      type: 'plan.create',
      planId: cid,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: 'v0.1.9',
      goal: '测试冲突自动续合回写状态',
      canvasIsolation: 'parallel',
      settings: { autoMergeToParentBranch: true },
    });

    await engine.client.dispatch({
      type: 'lease.mount',
      owner: { kind: 'plan', planId: cid },
      workspaceId: wsId,
      strategy: 'worktree',
      branchName: 'plan/v019',
      targetBranch: 'main',
    });
    await flushMicrotasks(12);

    await engine.client.dispatch({
      type: 'plan.branch_add',
      planId: cid,
      kind: 'work',
      title: '修复登录态持久化',
      goal: '修复登录态',
      agentId: asAgentId('coder'),
      includeGate: false,
      draft: true,
    });
    await flushMicrotasks(6);

    // Mount child work lease before confirming draft? No — confirm creates workId, so pause?
    // Actually create the work node with draft: false and let driver finish after explicit lease.mount,
    // OR wait for work creation then explicitly mount + trigger lease.land if already completed.
    await engine.client.dispatch({ type: 'plan.branch_confirm', planId: cid });
    await flushMicrotasks(12);

    const beforePlan = await engine.client.getPlan(cid);
    const createdWorkNode = beforePlan.ok ? beforePlan.value.nodes.find((n) => n.kind === 'work') : undefined;
    const planLeaseList = await engine.client.listLeases();
    const parentPlanLease = planLeaseList.ok
      ? planLeaseList.value.find((l) => l.owner.kind === 'plan' && l.owner.planId === cid)
      : undefined;
    if (createdWorkNode?.kind === 'work' && createdWorkNode.workId && parentPlanLease) {
      const mountAck = await engine.client.dispatch({
        type: 'lease.mount',
        owner: { kind: 'work', workId: createdWorkNode.workId },
        workspaceId: wsId,
        strategy: 'worktree',
        parent: {
          leaseId: parentPlanLease.id,
          forkId: 'fork' as never,
          branch: 'plan/v019',
        },
        targetBranch: 'plan/v019',
        parentBranch: 'plan/v019',
        targetBranchLocked: true,
      });
      await flushMicrotasks(12);
      if (mountAck.ok) {
        const lid = mountAck.value.streamId.slice('lease:'.length) as never;
        const mountedLease = await engine.client.getLease(lid);
        if (mountedLease.ok && mountedLease.value.status === 'mounted') {
          await engine.client.dispatch({
            type: 'lease.land',
            leaseId: mountedLease.value.id,
            seenSeq: mountedLease.value.lastSeq,
            targetBranch: 'plan/v019',
            style: 'squash',
            releaseAfter: true,
          });
        }
      }
    }

    // Wait for child work lease land to hit conflict
    for (let i = 0; i < 40; i++) {
      await flushMicrotasks(10);
      const p = await engine.client.getPlan(cid);
      const wn = p.ok ? p.value.nodes.find((n) => n.kind === 'work') : undefined;
      if (wn?.mergeStatus === 'conflict') break;
    }

    const planAtConflict = await engine.client.getPlan(cid);
    expect(planAtConflict.ok).toBe(true);
    if (!planAtConflict.ok) return;
    const workNode = planAtConflict.value.nodes.find((n) => n.kind === 'work');
    expect(
      engine.host.listPlans().find((p) => p.id === planAtConflict.value.id)?.attentionNodes,
    ).toContainEqual(expect.objectContaining({ kind: 'merge-blocked', nodeId: workNode?.id }));
    expect(
      engine.host.listWorks().find((w) => workNode?.kind === 'work' && w.id === workNode.workId),
    ).toMatchObject({
      planId: planAtConflict.value.id,
      planNodeId: workNode?.id,
    });
    expect(workNode?.mergeStatus).toBe('conflict');
    expect(workNode?.mergeConflictFiles).toEqual(['apps/web/src/App.tsx']);

    const leasesAtConflict = await engine.client.listLeases();
    expect(leasesAtConflict.ok).toBe(true);
    if (!leasesAtConflict.ok) return;
    const workLease = leasesAtConflict.value.find(
      (l) => l.owner.kind === 'work' && l.owner.workId === workNode?.workId,
    );
    expect(workLease?.status).toBe('conflict');
    if (!workLease) return;

    // 1. First AI resolve fails verification -> stays conflict with clear error summary
    const firstResolve = await engine.client.dispatch({
      type: 'lease.resolve_conflict',
      leaseId: workLease.id,
      seenSeq: workLease.lastSeq,
      autoContinue: true,
    });
    expect(firstResolve.ok).toBe(true);
    await flushMicrotasks(40);

    const planAfterFail = await engine.client.getPlan(cid);
    expect(planAfterFail.ok).toBe(true);
    if (planAfterFail.ok) {
      const wn = planAfterFail.value.nodes.find((n) => n.kind === 'work');
      expect(wn?.mergeStatus).toBe('conflict');
      expect(wn?.mergeErrorSummary).toContain('残留冲突标记');
    }

    // 2. Second AI resolve passes verification -> auto-continues landing -> plan node becomes merged!
    verifyOk = true;
    const leaseBeforeRetry = await engine.client.getLease(workLease.id);
    expect(leaseBeforeRetry.ok).toBe(true);
    if (!leaseBeforeRetry.ok) return;

    const secondResolve = await engine.client.dispatch({
      type: 'lease.resolve_conflict',
      leaseId: workLease.id,
      seenSeq: leaseBeforeRetry.value.lastSeq,
      autoContinue: true,
    });
    expect(secondResolve.ok).toBe(true);

    for (let i = 0; i < 40; i++) {
      await flushMicrotasks(10);
      const p = await engine.client.getPlan(cid);
      const wn = p.ok ? p.value.nodes.find((n) => n.kind === 'work') : undefined;
      if (wn?.mergeStatus === 'merged') break;
    }

    const planFinal = await engine.client.getPlan(cid);
    expect(planFinal.ok).toBe(true);
    if (planFinal.ok) {
      const wn = planFinal.value.nodes.find((n) => n.kind === 'work');
      expect(engine.host.listPlans().find((p) => p.id === cid)?.attentionNodes).toEqual([]);
      expect(wn?.mergeStatus).toBe('merged');
      expect(wn?.mergeConflictFiles).toEqual([]);
      expect(wn?.mergeErrorSummary).toBeUndefined();
      expect(wn?.mergeResolveRunId).toBeUndefined();
    }
    expect(landAttempt).toBe(2);
  });

  it('supports cowork multi-turn run.send, blackboard.patch, node.cowork_signoff, and work.stage_append continuing (workId, agentId) Run (AC-3, AC-4)', async () => {
    const turnRequests: TurnRequest[] = [];
    const driver: EngineDriver = {
      id: 'codex',
      probe: async () => ({
        id: 'codex',
        available: true,
        models: ['gpt-5'],
        capabilities: {
          resume: true,
          permissionModes: ['read_only', 'auto'],
          toolFilter: 'none',
          systemPrompt: 'native',
          images: 'via_file',
          mcp: 'via_assets_sync',
        },
      }),
      runTurn: async (req, _sig, _sink, hooks) => {
        turnRequests.push(req);
        const sessionId =
          req.session.mode === 'resume' ? req.session.sessionId : `sess_${turnRequests.length}`;
        hooks.onSession(sessionId);
        return {
          kind: 'completed',
          finalText: `reply_${turnRequests.length}:${req.prompt.slice(0, 40)}`,
          sessionId,
          transcript: { turnId: req.turnId, parts: [{ kind: 'text', text: `reply_${turnRequests.length}` }] },
        };
      },
    };

    const eventStore = new InMemoryEventStore();
    const streamStore = new InMemoryStreamStore();
    const blobStore = new InMemoryBlobStore();
    const clock = new FakeClock(1000);
    const timer = new FakeTimer(true);
    const ids = new SequentialIds();
    const registry = new InMemoryEngineRegistry();
    registry.register(driver);

    const productAgent = {
      schemaVersion: 1 as const,
      id: asAgentId('ns-product'),
      name: 'Product',
      engine: 'codex' as const,
      model: 'gpt-5',
      permission: { mode: 'read_only' as const },
      timeouts: { idleSec: 60, hardSec: null },
      studioAccess: ['read'],
      requiredLocks: [],
      persona: 'Product persona for {{workspace.path}}',
      personaRef: { sha256: 'p_prod', size: 10, mime: 'text/plain' },
      layer: 'workspace' as const,
    };
    const devAgent = {
      schemaVersion: 1 as const,
      id: asAgentId('ns-core-dev'),
      name: 'CoreDev',
      engine: 'codex' as const,
      model: 'gpt-5',
      permission: { mode: 'auto' as const },
      timeouts: { idleSec: 60, hardSec: null },
      studioAccess: ['read'],
      requiredLocks: [],
      persona: 'Dev persona',
      personaRef: { sha256: 'p_dev', size: 10, mime: 'text/plain' },
      layer: 'workspace' as const,
    };

    const compileEnv: CompileEnvReader = {
      getCompileEnv: () => ({
        configGeneration: 1,
        defaultWorkspaceId: asWorkspaceId('ws_main'),
        agents: {
          'ns-product': {
            id: asAgentRef('ns-product'),
            status: 'valid',
            engine: 'codex',
            model: 'gpt-5',
            permission: { mode: 'read_only' },
            capabilities: {
              resume: true,
              permissionModes: ['read_only', 'auto'],
              toolFilter: 'none',
              systemPrompt: 'native',
              images: 'via_file',
              mcp: 'via_assets_sync',
            },
          },
          'ns-core-dev': {
            id: asAgentRef('ns-core-dev'),
            status: 'valid',
            engine: 'codex',
            model: 'gpt-5',
            permission: { mode: 'auto' },
            capabilities: {
              resume: true,
              permissionModes: ['read_only', 'auto'],
              toolFilter: 'none',
              systemPrompt: 'native',
              images: 'via_file',
              mcp: 'via_assets_sync',
            },
          },
        },
        workspaces: { ws_main: { id: asWorkspaceId('ws_main') } },
      }),
      getAgent: (id) => (id === 'ns-product' ? productAgent : id === 'ns-core-dev' ? devAgent : undefined),
      getWorkspace: (id) =>
        id === 'ws_main'
          ? {
              schemaVersion: 1,
              id: asWorkspaceId('ws_main'),
              title: 'Main',
              rootPath: '/repo/main',
              isolation: 'direct',
              configMode: 'repo',
            }
          : undefined,
      getDefaultWorkspaceId: () => asWorkspaceId('ws_main'),
    };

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
      promptAssembler: {
        async assemble(req) {
          const prompt = `${req.input.node.name}: ${req.input.work.goal}`;
          const inputRef = await blobStore.put(new TextEncoder().encode(prompt), 'text/plain');
          return {
            prompt,
            ...(req.agent?.persona ? { systemPrompt: req.agent.persona } : {}),
            inputRef,
          };
        },
        expandPersona(persona, opts) {
          return { ok: true, value: persona.replace('{{workspace.path}}', opts?.cwd ?? '.') };
        },
      },
      credentials: new NoopTurnCredentialIssuer(),
    });

    const wid = asWorkId('w_cowork_e2e');
    const createRes = await engine.client.dispatch({
      type: 'work.create',
      workId: wid,
      title: 'Cowork & Stage Append',
      goal: 'Ship dynamic stage & cowork',
      workspaceId: asWorkspaceId('ws_main'),
      source: {
        kind: 'linear',
        steps: [
          {
            kind: 'task',
            id: asNodeId('spec'),
            name: '产品策划',
            mode: 'cowork',
            executor: { kind: 'agent', agentRef: asAgentRef('ns-product'), prompt: { template: 'spec' } },
          },
          {
            kind: 'task',
            id: asNodeId('impl'),
            name: '核心实现',
            mode: 'auto',
            executor: { kind: 'agent', agentRef: asAgentRef('ns-core-dev'), prompt: { template: 'impl' } },
          },
          { kind: 'gate', id: asNodeId('gate'), name: '验收门禁' },
        ],
      },
    });
    expect(createRes.ok).toBe(true);

    await engine.client.dispatch({ type: 'work.start', workId: wid });
    await flushMicrotasks(20);

    // 1. spec entered coworking after turn 1, impl has not started yet
    const wAfterT1 = await engine.client.getWork(wid);
    expect(wAfterT1.ok).toBe(true);
    if (!wAfterT1.ok) return;
    const specCowork = wAfterT1.value.nodes[asNodeId('spec')]!;
    expect(specCowork.status).toBe('coworking');
    expect(wAfterT1.value.nodes[asNodeId('impl')]?.status).toBe('pending');
    if (specCowork.status !== 'coworking' || !specCowork.runId) return;
    const productRunId = specCowork.runId;

    // 2. Multi-turn cowork dialogue via run.send resolves work-origin agent persona & updates coworking output
    const sendRes = await engine.client.dispatch({
      type: 'run.send',
      runId: productRunId,
      text: '补充边界情况：断网重连也要幂等',
    });
    expect(sendRes.ok).toBe(true);
    await flushMicrotasks(20);

    expect(turnRequests).toHaveLength(2);
    expect(turnRequests[1]!.session).toEqual({ mode: 'resume', sessionId: 'sess_1' });
    expect(turnRequests[1]!.systemPrompt).toBe('Product persona for /repo/main');
    expect(turnRequests[1]!.cwd).toBe('/repo/main');

    const wAfterSend = await engine.client.getWork(wid);
    expect(wAfterSend.ok).toBe(true);
    if (!wAfterSend.ok) return;
    const specAfterSend = wAfterSend.value.nodes[asNodeId('spec')]!;
    expect(specAfterSend.status).toBe('coworking');
    if (specAfterSend.status === 'coworking') {
      expect(specAfterSend.output?.summary).toContain('reply_2:');
    }

    // 3. Patch blackboard during coworking, then signoff locks version and runs impl -> gate awaiting
    const patchRes = await engine.client.dispatch({
      type: 'blackboard.patch',
      workId: wid,
      name: 'vars.spec',
      value: 'spec-final-v2',
      seenSeq: wAfterSend.value.lastSeq,
    });
    expect(patchRes.ok).toBe(true);

    const wBeforeSignoff = await engine.client.getWork(wid);
    if (!wBeforeSignoff.ok) return;
    const signoffRes = await engine.client.dispatch({
      type: 'node.cowork_signoff',
      workId: wid,
      nodeId: asNodeId('spec'),
      attempt: 1,
      seenSeq: wBeforeSignoff.value.lastSeq,
      comment: '规格已锁定',
    });
    expect(signoffRes.ok).toBe(true);
    await flushMicrotasks(25);

    const wAtGate = await engine.client.getWork(wid);
    expect(wAtGate.ok).toBe(true);
    if (!wAtGate.ok) return;
    expect(wAtGate.value.blackboard.lockedSeq).toBe(wBeforeSignoff.value.lastSeq);
    expect(wAtGate.value.nodes[asNodeId('spec')]?.status).toBe('completed');
    expect(wAtGate.value.nodes[asNodeId('impl')]?.status).toBe('completed');
    expect(wAtGate.value.nodes[asNodeId('gate')]?.status).toBe('awaiting');

    // 4. Invalid work.stage_append checks in EngineHost (assistant forbidden, unknown agent rejected)
    const badAssistant = await engine.client.dispatch({
      type: 'work.stage_append',
      workId: wid,
      name: 'bad',
      agentRef: asAgentRef(ASSISTANT_AGENT_ID),
    });
    expect(badAssistant.ok).toBe(false);
    if (!badAssistant.ok) expect(badAssistant.error.code).toBe('INVALID_COMMAND_PAYLOAD');

    const badAgent = await engine.client.dispatch({
      type: 'work.stage_append',
      workId: wid,
      name: 'missing',
      agentRef: asAgentRef('nonexistent-agent'),
    });
    expect(badAgent.ok).toBe(false);
    if (!badAgent.ok) expect(badAgent.error.code).toBe('AGENT_NOT_FOUND');

    // 5. Append dynamic spec-revise before gate assigned to ns-product -> reuses productRunId & resumes sess_1!
    const appendRes = await engine.client.dispatch({
      type: 'work.stage_append',
      workId: wid,
      nodeId: asNodeId('spec_revise'),
      name: '策划修订',
      stageId: 'spec-revise',
      mode: 'cowork',
      agentRef: asAgentRef('ns-product'),
      prompt: '根据验收退回意见修订规格',
      beforeNodeId: asNodeId('gate'),
    });
    expect(appendRes.ok).toBe(true);
    await flushMicrotasks(25);

    const wDuringRevise = await engine.client.getWork(wid);
    expect(wDuringRevise.ok).toBe(true);
    if (!wDuringRevise.ok) return;
    const reviseNode = wDuringRevise.value.nodes[asNodeId('spec_revise')]!;
    expect(reviseNode.status).toBe('coworking');
    if (reviseNode.status === 'coworking') {
      expect(reviseNode.runId).toBe(productRunId);
    }

    const productRun = await engine.client.getRun(productRunId);
    expect(productRun.ok).toBe(true);
    if (productRun.ok) {
      expect(productRun.value.turns).toHaveLength(3);
      expect(productRun.value.turns[2]?.session).toBe('resumed');
      expect(productRun.value.turns[2]?.origin).toEqual({
        kind: 'work',
        workId: wid,
        nodeId: asNodeId('spec_revise'),
        attempt: 1,
      });
    }

    // Signoff spec_revise -> gate awaiting -> approve -> work completed & runs closed
    const signoffRevise = await engine.client.dispatch({
      type: 'node.cowork_signoff',
      workId: wid,
      nodeId: asNodeId('spec_revise'),
      attempt: 1,
    });
    expect(signoffRevise.ok).toBe(true);
    await flushMicrotasks(20);

    const wAtGate2 = await engine.client.getWork(wid);
    expect(wAtGate2.ok).toBe(true);
    if (!wAtGate2.ok) return;
    expect(wAtGate2.value.nodes[asNodeId('gate')]?.status).toBe('awaiting');

    const approveRes = await engine.client.dispatch({
      type: 'node.approve',
      workId: wid,
      nodeId: asNodeId('gate'),
      attempt: 2,
    });
    expect(approveRes.ok).toBe(true);
    await flushMicrotasks(20);

    const wFinal = await engine.client.getWork(wid);
    expect(wFinal.ok).toBe(true);
    if (wFinal.ok) {
      expect(wFinal.value.status).toBe('completed');
    }
    const productRunClosed = await engine.client.getRun(productRunId);
    expect(productRunClosed.ok).toBe(true);
    if (productRunClosed.ok) {
      expect(productRunClosed.value.status).toBe('closed');
    }
  });
});
