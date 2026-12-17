import type { AnyEnvelope, StreamFrame } from '@nan-studio/protocol';
import {
  asAgentId,
  asCaseId,
  asNodeId,
  asRunId,
  asTurnId,
  asWorkId,
  asWorkspaceId,
  evolveWork,
  initialWorkState,
  makeStreamId,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import { createStudioEngine } from './factory.js';
import type { EngineDriver, TurnHooks, TurnOutcome, TurnRequest } from './ports/index.js';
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

function createTestHarness(script = {}) {
  const eventStore = new InMemoryEventStore();
  const streamStore = new InMemoryStreamStore();
  const blobStore = new InMemoryBlobStore();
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
  });
  return { engine, eventStore, streamStore, clock, timer, registry };
}

async function flushMicrotasks(n = 8) {
  for (let i = 0; i < n; i++) {
    await new Promise((r) => queueMicrotask(() => r(undefined)));
  }
}

describe('StudioEngine (T1)', () => {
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
    expect(replayed.map((f) => f.data)).toEqual(['line 2']);

    unsub();
    unsubStream();
  });

  it('bridges native EngineDriver ask permission -> inbox -> permission.decide (AC-A4) and Case spawn_work', async () => {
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

    // Case spawn_work smoke
    const cid = asCaseId('c_eng');
    await engine.client.dispatch({
      type: 'case.create',
      caseId: cid,
      scope: { kind: 'global' },
      title: 'Case',
      goal: 'Goal',
    });
    await engine.client.dispatch({
      type: 'case.branch_add',
      caseId: cid,
      kind: 'work',
      title: 'Branch 1',
      draft: true,
    });
    await engine.client.dispatch({ type: 'case.branch_confirm', caseId: cid });
    await flushMicrotasks();
    const cState = await engine.client.getCase(cid);
    expect(cState.ok).toBe(true);
    if (cState.ok) {
      expect(cState.value.workIds.length).toBe(1);
    }

    // Verify summary projections include caseId / workspaceId / pinned / tags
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
      const childWork = worksRes.value.find((w) => w.caseId === cid);
      expect(childWork).toBeDefined();
      expect(childWork?.caseId).toBe(cid);
    }
  });
});
