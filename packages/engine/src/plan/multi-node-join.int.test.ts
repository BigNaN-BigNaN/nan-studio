import { buildModelCatalog } from '@nan-studio/core';
import type { AnyEnvelope, PlanNodeId, WorkspaceConfig } from '@nan-studio/protocol';
import {
  asAgentId,
  asLeaseId,
  asPlanId,
  asPlanNodeId,
  asRequestId,
  asWorkspaceId,
  inlineWish,
  makeError,
  makeStreamId,
  newWish,
  ok,
  researchFiles,
  researchWish,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import { createStudioEngine } from '../factory.js';
import type { AssistantPlanner, NodeRunner, WorkspaceOps } from '../ports/index.js';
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
} from '../testing/index.js';

function createJoinHarness(opts?: {
  readonly answer?: (text: string) => string | Promise<string>;
  readonly workspaceConfigs?: Readonly<Record<string, WorkspaceConfig>>;
  readonly workspaceOps?: WorkspaceOps;
  readonly assistantPlanner?: AssistantPlanner;
  readonly sampleFiles?: boolean;
  readonly requestPermission?: (decision: string) => void;
  readonly canvas?: import('../ports/index.js').PlanCanvasSidecarPort;
  readonly onPrompt?: (prompt: string, images: number) => void;
  readonly blobStore?: InMemoryBlobStore;
  readonly templates?: Record<string, unknown>;
  readonly relayPrompt?: (id: string) => string | undefined;
  readonly eventStore?: InMemoryEventStore;
  readonly ids?: SequentialIds;
  readonly imagesCapability?: 'via_file' | 'none';
  readonly onTurn?: (req: {
    readonly prompt: string;
    readonly images?: readonly import('@nan-studio/protocol').Attachment[];
  }) => void;
  readonly onNodeExecute?: (nodeName: string, goal: string, cwd?: string) => void;
}) {
  const eventStore = opts?.eventStore ?? new InMemoryEventStore();
  const streamStore = new InMemoryStreamStore();
  const blobStore = opts?.blobStore ?? new InMemoryBlobStore();
  if (opts?.sampleFiles)
    Object.assign(blobStore, {
      verifyInput: (ref: { sha256: string; size: number }) => ref.sha256 === 'sample' && ref.size === 6,
      deliveryDirectory: () => '/sandbox/outputs',
      localTextPath: () => '/sandbox/blobs/sample',
      collectDelivery: () => [
        { nodeId: 'local', path: 'test.md', blob: { sha256: 'sample', mime: 'text/plain', size: 6 } },
      ],
    });
  const clock = new FakeClock(5000);
  const timer = new FakeTimer(true);
  const ids = opts?.ids ?? new SequentialIds();
  const registry = new InMemoryEngineRegistry();

  const devAgent = {
    schemaVersion: 1,
    id: asAgentId('developer'),
    name: 'Developer',
    engine: 'native' as const,
    model: 'fake-model',
    permission: { mode: 'auto' as const },
    timeouts: { idleSec: 60, hardSec: null },
    studioAccess: [],
    requiredLocks: [],
    persona: 'Dev persona',
    personaRef: { sha256: 'p1', size: 11, mime: 'text/plain' },
    layer: 'builtin' as const,
  };

  const defaultWsId = asWorkspaceId('ws-1');
  const workspaces: Readonly<Record<string, WorkspaceConfig>> = opts?.workspaceConfigs ?? {
    [defaultWsId]: {
      id: defaultWsId,
      title: 'Main WS',
      rootPath: '/repo/main',
      isolation: 'serial',
    },
  };

  const compileEnv: InMemoryCompileEnvReader = {
    getCompileEnv: () => ({
      configGeneration: 1,
      templates: opts?.templates ?? {},
      agents: {
        [devAgent.id]: {
          id: devAgent.id,
          name: devAgent.name,
          status: 'valid',
          config: devAgent,
          diagnostics: [],
        },
      },
      workspaces: {},
    }),
    getAgent: (id: string) => (id === 'developer' ? devAgent : undefined),
    getWorkspace: (id: string) => workspaces[id],
    getDefaultWorkspaceId: () => defaultWsId,
  } as unknown as InMemoryCompileEnvReader;

  let executedCount = 0;
  const executedWorkIds: string[] = [];
  const fakeDriver = {
    id: 'native' as const,
    async probe() {
      return {
        id: 'native' as const,
        available: true,
        models: ['fake-model'],
        capabilities: {
          resume: true,
          permissionModes: ['read_only' as const, 'auto' as const],
          toolFilter: 'none' as const,
          systemPrompt: 'fold_into_prompt' as const,
          images: opts?.imagesCapability ?? ('via_file' as const),
          mcp: 'via_assets_sync' as const,
        },
      };
    },
    async runTurn(
      req: {
        readonly turnId: unknown;
        readonly prompt: string;
        readonly images?: readonly import('@nan-studio/protocol').Attachment[];
        readonly cwd: string;
      },
      _signal: unknown,
      _sink: unknown,
      hooks: import('../ports/index.js').TurnHooks,
    ) {
      executedCount++;
      if (opts?.requestPermission && !req.prompt.includes('仅输出 JSON 对象'))
        opts.requestPermission(
          await hooks.requestPermission!({
            requestId: asRequestId('extra'),
            category: 'shell',
            tool: 'shell',
            summary: '临时提权',
          }),
        );
      opts?.onPrompt?.(req.prompt, req.images?.length ?? 0);
      opts?.onTurn?.({ prompt: req.prompt, ...(req.images ? { images: req.images } : {}) });
      opts?.onNodeExecute?.('n1', req.prompt, req.cwd);
      return {
        kind: 'completed' as const,
        ...(opts?.answer ? { sessionId: 'fake-continuation' } : {}),
        finalText: (await opts?.answer?.(req.prompt)) ?? `Done ${String(req.turnId)}`,
        transcript: { turnId: req.turnId as never, parts: [{ kind: 'text' as const, text: 'ok' }] },
      };
    },
  };
  registry.register(fakeDriver as never);
  for (const id of ['codex', 'cursor'] as const) {
    registry.register({
      ...fakeDriver,
      id,
      probe: async () => ({
        ...(await fakeDriver.probe()),
        id,
        catalog: buildModelCatalog({
          engine: id,
          source: { kind: 'cache', origin: 'dynamic' },
          options: [
            {
              id: 'fake-model',
              label: 'Test',
              capabilities: { reasoningEfforts: ['medium', 'high'], fast: { modes: ['on', 'off'] } },
            },
          ],
        }),
      }),
    } as never);
  }
  const nodeRunner: NodeRunner = {
    async execute(req) {
      executedCount++;
      executedWorkIds.push(req.workId);
      const goal =
        typeof req.input === 'object' && req.input && 'goal' in req.input
          ? String((req.input as { goal?: unknown }).goal ?? '')
          : '';
      opts?.onNodeExecute?.(req.nodeId, goal, req.cwd);
      return {
        kind: 'completed',
        output: { summary: `Done ${req.workId}` },
      };
    },
  };

  const engine = createStudioEngine({
    eventStore,
    streamStore,
    blobStore,
    clock,
    timer,
    ids,
    nodeRunner,
    engines: registry,
    compileEnv,
    promptAssembler: new SimplePromptAssembler(blobStore),
    credentials: new NoopTurnCredentialIssuer(),
    ...(opts?.canvas ? { planCanvasSidecar: opts.canvas } : {}),
    ...(opts?.workspaceOps ? { workspaceOps: opts.workspaceOps } : {}),
    ...(opts?.assistantPlanner ? { assistantPlanner: opts.assistantPlanner } : {}),
    ...(opts?.relayPrompt ? { relayPrompt: opts.relayPrompt } : {}),
  });

  return {
    engine,
    clock,
    timer,
    eventStore,
    ids,
    getExecutedCount: () => executedCount,
    executedWorkIds,
  };
}

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe('Engine Multi-Node Join Scheduling, Restart Recovery & Workspace Strategy [PLAN-P09] [PLAN-A05]', () => {
  it('[PLAN-A09] commits only the latest topology across replay and rolls back a failed replacement append', async () => {
    const eventStore = new InMemoryEventStore();
    const planId = asPlanId('p-replacement');
    let round = 0;
    const h = createJoinHarness({
      eventStore,
      assistantPlanner: {
        async propose() {
          const title = `第${++round}版`;
          return ok({
            summary: title,
            steps: [
              { kind: 'propose_branch', nodeKind: 'run', tempId: 'a', title: `${title}甲`, goal: '执行' },
              { kind: 'propose_branch', nodeKind: 'run', tempId: 'b', title: `${title}乙`, goal: '执行' },
              {
                kind: 'propose_join',
                title: `${title}汇合`,
                dependsOn: [asPlanNodeId('a'), asPlanNodeId('b')],
              },
            ],
          });
        },
      },
    });
    const client = h.engine.client;
    await client.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws-1') },
      title: '规划',
      goal: '规划',
    });
    await client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'planner',
      title: '规划',
      goal: '第一版',
    });
    await flushMicrotasks();
    const current = () => h.engine.host.getPlan(planId)!;
    const anchorNodeId = current().nodes[0]!.id;
    const adjust = async () => {
      const result = await client.dispatch({ type: 'assistant.chat', planId, anchorNodeId, text: '修改' });
      expect(result.ok).toBe(true);
      await flushMicrotasks();
    };
    for (let i = 1; i <= 3; i++) {
      if (i > 1) await adjust();
      expect(
        current()
          .nodes.filter((n) => n.draft)
          .map((n) => n.title),
      ).toEqual([`第${i}版甲`, `第${i}版乙`, `第${i}版汇合`]);
      expect(current().edges).toHaveLength(4);
      const ids = new Set(current().nodes.map((n) => n.id));
      for (const edge of current().edges) expect(ids.has(edge.from) && ids.has(edge.to)).toBe(true);
    }
    const previous = current();
    const append = eventStore.append.bind(eventStore);
    let injected = false;
    eventStore.append = async (stream, seq, batch) => {
      if (batch.some((e) => e.type === 'plan.branch_removed')) {
        injected = true;
        expect(batch.some((e) => e.type === 'plan.join_added')).toBe(true);
        eventStore.failNextAppend = true;
      }
      return append(stream, seq, batch);
    };
    await adjust();
    expect(injected).toBe(true);
    // One failed write is retried. The user only hears about it when the store stays broken.
    expect(current().nodes.find((n) => n.id === anchorNodeId)?.status).not.toBe('failed');
    for (const ms of [100, 1000, 5000]) {
      h.timer.advanceBy(ms);
      await flushMicrotasks();
    }
    eventStore.append = append;
    expect(current().nodes.filter((n) => n.draft)).toEqual(previous.nodes.filter((n) => n.draft));
    expect(current().edges).toEqual(previous.edges);
    expect(current().assistantRequests).toBeUndefined();
    expect(current().nodes.find((n) => n.id === anchorNodeId)).toMatchObject({
      status: 'failed',
      plannerProgress: { kind: 'failed', message: expect.stringContaining('保存失败') },
    });
    expect(current().timeline.at(-1)).toMatchObject({
      kind: 'note',
      anchorNodeId,
      text: expect.stringContaining('请重试'),
    });
    const replay = createJoinHarness({ eventStore, ids: h.ids });
    await replay.engine.host.recoverAll();
    expect(replay.engine.host.getPlan(planId)?.nodes.filter((n) => n.draft)).toEqual(
      previous.nodes.filter((n) => n.draft),
    );
    expect(replay.engine.host.getPlan(planId)?.edges).toEqual(previous.edges);
    expect(replay.engine.host.getPlan(planId)?.assistantRequests).toBeUndefined();
    await adjust();
    expect(
      current()
        .nodes.filter((n) => n.draft)
        .map((n) => n.title),
    ).toEqual(['第5版甲', '第5版乙', '第5版汇合']);
    expect(current().assistantRequests).toBeUndefined();
  });

  it('[PLAN-P09] runs downstream exactly once after multi-node join and prevents duplicate dispatch across host recovery', async () => {
    const eventStore = new InMemoryEventStore();
    const capturedGoals: string[] = [];

    const planner: AssistantPlanner = {
      async propose(ctx) {
        expect(ctx.selectedNodes?.map((n) => n.id)).toHaveLength(2);
        const [a, b] = ctx.selectedNodes!;
        return ok({
          summary: '汇合A与B并启动联调',
          steps: [
            {
              kind: 'propose_join',
              tempId: 'j_main',
              title: '汇合上游',
              dependsOn: [a!.id as PlanNodeId, b!.id as PlanNodeId],
            },
            {
              kind: 'propose_branch',
              parentNodeId: 'j_main' as PlanNodeId,
              title: '下游联调任务',
              goal: '聚合验证结果',
              includeGate: false,
            },
          ],
        });
      },
    };

    const h1 = createJoinHarness({
      eventStore,
      assistantPlanner: planner,
      onNodeExecute: (_nid, goal) => capturedGoals.push(goal),
    });

    const planId = asPlanId('p-eng-join');
    await h1.engine.client.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws-1') },
      title: 'Engine Join Plan',
      goal: 'Test multi-node join',
    });

    // Add A & B as draft first, then add planner referencing A & B
    await h1.engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'work',
      title: '任务 A',
      goal: '输出 A 产物',
      draft: true,
      includeGate: false,
    });
    await h1.engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'work',
      title: '任务 B',
      goal: '输出 B 产物',
      draft: true,
      includeGate: false,
    });
    const st0 = await h1.engine.client.getPlan(planId);
    expect(st0.ok).toBe(true);
    if (!st0.ok) return;
    const nodeA = st0.value.nodes.find((n) => n.title === '任务 A')!;
    const nodeB = st0.value.nodes.find((n) => n.title === '任务 B')!;

    await h1.engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      detached: true,
      kind: 'planner',
      title: '规划任务',
      goal: '等任务A和任务B全部完成后运行下游联调',
      draft: false,
      sourceRefs: { nodeIds: [nodeA.id, nodeB.id], materialIds: [] },
    });
    await flushMicrotasks();

    const st1 = await h1.engine.client.getPlan(planId);
    expect(st1.ok).toBe(true);
    if (!st1.ok) return;
    const joinNode = st1.value.nodes.find((n) => n.kind === 'join')!;
    const downNode = st1.value.nodes.find((n) => n.title === '下游联调任务')!;
    expect(joinNode.draft).toBe(true);
    expect(downNode.draft).toBe(true);

    // Confirm join & downstream while A and B are still drafts -> blocked, 0 executed
    await h1.engine.client.dispatch({
      type: 'plan.branch_confirm',
      planId,
      planNodeIds: [joinNode.id, downNode.id],
    });
    await flushMicrotasks();
    expect(h1.getExecutedCount()).toBe(0);

    // Confirm A -> A executes (count=1), join still blocked on B
    await h1.engine.client.dispatch({
      type: 'plan.branch_confirm',
      planId,
      planNodeIds: [nodeA.id],
    });
    await flushMicrotasks();
    expect(h1.getExecutedCount()).toBe(1);

    // Simulate server restart while join is still waiting on B
    const h2 = createJoinHarness({ eventStore, ids: h1.ids, assistantPlanner: planner });
    await h2.engine.host.recoverAll();
    await flushMicrotasks();
    expect(h2.getExecutedCount()).toBe(0);

    // Confirm B on recovered host -> B executes (count=1), join completes, downstream executes ONCE (count=2)
    await h2.engine.client.dispatch({
      type: 'plan.branch_confirm',
      planId,
      planNodeIds: [nodeB.id],
    });
    await flushMicrotasks(12);
    expect(h2.getExecutedCount()).toBe(2);

    const stDone = await h2.engine.client.getPlan(planId);
    expect(stDone.ok).toBe(true);
    if (stDone.ok) {
      expect(stDone.value.nodes.find((n) => n.id === joinNode.id)?.status).toBe('completed');
      expect(stDone.value.nodes.find((n) => n.id === downNode.id)?.status).toBe('completed');
      expect(stDone.value.workIds).toHaveLength(3);
    }

    // Second restart after completion -> ZERO duplicate work dispatches!
    const h3 = createJoinHarness({ eventStore, ids: h1.ids, assistantPlanner: planner });
    await h3.engine.host.recoverAll();
    await flushMicrotasks();
    expect(h3.getExecutedCount()).toBe(0);
    const stAfterRestart = await h3.engine.client.getPlan(planId);
    expect(stAfterRestart.ok && stAfterRestart.value.workIds).toHaveLength(3);

    // Third check: crash window right after plan.node_ready (with dispatchKey persisted, before workId linked)
    const esCrash = new InMemoryEventStore();
    const hCrash = createJoinHarness({ eventStore: esCrash });
    const crashPlanId = asPlanId('p-crash-window');
    await hCrash.engine.client.dispatch({
      type: 'plan.create',
      planId: crashPlanId,
      scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws-1') },
      title: 'Crash Window Plan',
      goal: 'Test dispatchKey reconciliation',
    });
    await hCrash.engine.client.dispatch({
      type: 'plan.branch_add',
      planId: crashPlanId,
      kind: 'work',
      title: 'Upstream',
      draft: false,
      includeGate: false,
    });
    await flushMicrotasks();
    const stCrash0 = await hCrash.engine.client.getPlan(crashPlanId);
    if (!stCrash0.ok) return;
    const upNode = stCrash0.value.nodes.find((n) => n.title === 'Upstream')!;
    await hCrash.engine.client.dispatch({
      type: 'plan.join_add',
      planId: crashPlanId,
      title: 'Join Crash',
      dependsOn: [upNode.id],
      draft: false,
    });
    const stCrash1 = await hCrash.engine.client.getPlan(crashPlanId);
    if (!stCrash1.ok) return;
    const joinCrash = stCrash1.value.nodes.find((n) => n.kind === 'join')!;
    await hCrash.engine.client.dispatch({
      type: 'plan.branch_add',
      planId: crashPlanId,
      parentNodeId: joinCrash.id,
      kind: 'work',
      title: 'Downstream Crash',
      draft: false,
      includeGate: false,
    });
    await flushMicrotasks();
    const stCrashDone = await hCrash.engine.client.getPlan(crashPlanId);
    expect(
      stCrashDone.ok && stCrashDone.value.nodes.find((n) => n.title === 'Downstream Crash')?.status,
    ).toBe('completed');
    const downCrash = stCrashDone.ok
      ? stCrashDone.value.nodes.find((n) => n.title === 'Downstream Crash')!
      : undefined;
    const downWorkId = downCrash?.kind === 'work' ? downCrash.workId : undefined;
    const upWorkNode = stCrashDone.ok
      ? stCrashDone.value.nodes.find((n) => n.title === 'Upstream')!
      : undefined;
    const upWorkId = upWorkNode?.kind === 'work' ? upWorkNode.workId : undefined;
    expect(downCrash?.dispatchKey).toBeTruthy();
    expect(downWorkId).toBeTruthy();
    expect(upWorkId).toBeTruthy();

    const planStreamId = makeStreamId('plan', crashPlanId);
    const fullPlanEvents = await esCrash.read(planStreamId, 0);
    const downReadyIndex = fullPlanEvents.findIndex((e) => {
      const p = e.payload as {
        readonly planNodeId?: string;
        readonly dispatchKey?: string;
        readonly node?: { readonly id?: string; readonly dispatchKey?: string };
      };
      return (
        ((e.type === 'plan.node_ready' || e.type === 'plan.branch_confirmed') &&
          p.planNodeId === downCrash!.id &&
          Boolean(p.dispatchKey)) ||
        (e.type === 'plan.branch_added' && p.node?.id === downCrash!.id && Boolean(p.node?.dispatchKey))
      );
    });
    expect(downReadyIndex).toBeGreaterThanOrEqual(0);
    const planEventsAtDispatch = fullPlanEvents.slice(0, downReadyIndex + 1);
    const upWorkEvents = await esCrash.read(makeStreamId('work', upWorkId!), 0);
    const downWorkEvents = await esCrash.read(makeStreamId('work', downWorkId!), 0);

    // Crash window A: plan.node_ready (with dispatchKey) persisted, crash BEFORE work.create
    const esNoWork = new InMemoryEventStore();
    await esNoWork.append(planStreamId, 0, planEventsAtDispatch as readonly AnyEnvelope[]);
    await esNoWork.append(makeStreamId('work', upWorkId!), 0, upWorkEvents as readonly AnyEnvelope[]);

    const idsForWindowA = new SequentialIds();
    for (let k = 0; k < 20; k++) idsForWindowA.next('work');
    const hRecNoWork = createJoinHarness({ eventStore: esNoWork, ids: idsForWindowA });
    await hRecNoWork.engine.host.recoverAll();
    await flushMicrotasks(12);
    expect(hRecNoWork.getExecutedCount()).toBe(1);
    const stAfterWindowA = await hRecNoWork.engine.client.getPlan(crashPlanId);
    expect(stAfterWindowA.ok).toBe(true);
    if (stAfterWindowA.ok) {
      const recoveredDown = stAfterWindowA.value.nodes.find((n) => n.id === downCrash!.id);
      expect(recoveredDown?.status).toBe('completed');
      expect(recoveredDown?.kind === 'work' ? recoveredDown.workId : undefined).toBeTruthy();
      expect(stAfterWindowA.value.workIds).toHaveLength(2);
    }
    const hRecNoWorkAgain = createJoinHarness({ eventStore: esNoWork, ids: hRecNoWork.ids });
    await hRecNoWorkAgain.engine.host.recoverAll();
    await flushMicrotasks();
    expect(hRecNoWorkAgain.getExecutedCount()).toBe(0);

    // Crash window B: work.created (with matching dispatchKey) & completed persisted, crash BEFORE plan.node_synced linked workId
    const esUnlinkedWork = new InMemoryEventStore();
    await esUnlinkedWork.append(planStreamId, 0, planEventsAtDispatch as readonly AnyEnvelope[]);
    await esUnlinkedWork.append(makeStreamId('work', upWorkId!), 0, upWorkEvents as readonly AnyEnvelope[]);
    await esUnlinkedWork.append(
      makeStreamId('work', downWorkId!),
      0,
      downWorkEvents as readonly AnyEnvelope[],
    );

    const hRecUnlinked = createJoinHarness({ eventStore: esUnlinkedWork, ids: hCrash.ids });
    await hRecUnlinked.engine.host.recoverAll();
    await flushMicrotasks(12);
    expect(hRecUnlinked.getExecutedCount()).toBe(0);
    const stAfterWindowB = await hRecUnlinked.engine.client.getPlan(crashPlanId);
    expect(stAfterWindowB.ok).toBe(true);
    if (stAfterWindowB.ok) {
      const reconciledDown = stAfterWindowB.value.nodes.find((n) => n.id === downCrash!.id);
      expect(reconciledDown?.kind === 'work' ? reconciledDown.workId : undefined).toBe(downWorkId);
      expect(reconciledDown?.status).toBe('completed');
      expect(stAfterWindowB.value.workIds).toEqual([upWorkId, downWorkId]);
    }
    const hRecUnlinkedAgain = createJoinHarness({ eventStore: esUnlinkedWork, ids: hCrash.ids });
    await hRecUnlinkedAgain.engine.host.recoverAll();
    await flushMicrotasks();
    expect(hRecUnlinkedAgain.getExecutedCount()).toBe(0);
  });

  it('[PLAN-P09] respects workspace isolation mismatch (workType parallel vs serial workspace) and cross-branch join without implicit text aggregation', async () => {
    const wsId = asWorkspaceId('ws-serial');
    const mountCalls: string[] = [];
    const fakeOps: WorkspaceOps = {
      async probeTopology(targetWsId) {
        return ok({ workspaceId: targetWsId, kind: 'non_git', repos: [], probedAtMs: 5000 });
      },
      async mount(opts) {
        mountCalls.push(opts.leaseId);
        return ok({
          effectiveCwd: `/wt/${opts.leaseId}`,
          repos: [
            {
              relPath: '.',
              worktreePath: `/wt/${opts.leaseId}`,
              branch: opts.branchName ?? 'feat/b',
              targetBranch: opts.targetBranch ?? 'main',
              baseCommit: 'abc',
              dirty: false,
              ahead: 0,
              behind: 0,
            },
          ],
        });
      },
      async sync() {
        return { ok: false, error: makeError('GIT_FAILED', 'noop') };
      },
      async land() {
        return { ok: true };
      },
      async abortLanding() {},
      async release() {},
      async verify() {
        return { intact: true };
      },
    };

    const executedCwds: (string | undefined)[] = [];
    const executedGoals: string[] = [];
    const h = createJoinHarness({
      workspaceConfigs: {
        [wsId]: {
          id: wsId,
          title: 'Non-git or Serial Dir',
          rootPath: '/plain/dir',
          isolation: 'serial',
        },
      },
      workspaceOps: fakeOps,
      onNodeExecute: (_nid, goal, cwd) => {
        executedCwds.push(cwd);
        executedGoals.push(goal);
      },
    });

    // Even if plan is created with canvasIsolation='parallel' (e.g. workType default mismatch),
    // serial/non-worktree workspace MUST NOT mount worktrees and runs in workspace root.
    const planId = asPlanId('p-iso-check');
    await h.engine.client.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: 'Isolation Safety Plan',
      goal: 'Verify workspace decides isolation',
      canvasIsolation: 'parallel',
      defaultWorkspaceId: wsId,
    });
    await h.engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'work',
      title: '分支1',
      goal: '完成模块1',
      draft: false,
      includeGate: false,
    });
    await h.engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'work',
      title: '分支2',
      goal: '完成模块2',
      draft: false,
      includeGate: false,
    });
    await flushMicrotasks();
    expect(mountCalls).toHaveLength(0);

    const st = await h.engine.client.getPlan(planId);
    expect(st.ok).toBe(true);
    if (!st.ok) return;
    const b1 = st.value.nodes.find((n) => n.title === '分支1')!;
    const b2 = st.value.nodes.find((n) => n.title === '分支2')!;

    await h.engine.client.dispatch({
      type: 'plan.join_add',
      planId,
      title: '跨分支汇合',
      dependsOn: [b1.id, b2.id],
      draft: false,
    });
    const stWithJoin = await h.engine.client.getPlan(planId);
    expect(stWithJoin.ok).toBe(true);
    if (!stWithJoin.ok) return;
    const j = stWithJoin.value.nodes.find((n) => n.kind === 'join')!;
    await h.engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      parentNodeId: j.id,
      kind: 'work',
      title: '汇总任务',
      goal: '读取上下游汇总',
      draft: false,
      includeGate: false,
    });
    await flushMicrotasks();
    expect(mountCalls).toHaveLength(0);
    expect(executedCwds.every((cwd) => cwd === '/plain/dir')).toBe(true);
    expect(executedGoals.length).toBeGreaterThanOrEqual(3);
    expect(executedGoals.some((g) => g.includes('已汇合上游 2 项任务'))).toBe(false);
  });

  it('[PLAN-P09] avoids duplicate git branch inheritance when two distinct worktree leases merge at join', async () => {
    const wsId = asWorkspaceId('ws-wt');
    const executedCwds: (string | undefined)[] = [];
    const h = createJoinHarness({
      workspaceConfigs: {
        [wsId]: {
          id: wsId,
          title: 'Git Repo',
          rootPath: '/repo/git',
          isolation: 'worktree',
        },
      },
      onNodeExecute: (_nid, _goal, cwd) => {
        executedCwds.push(cwd);
      },
    });
    // Verify engine works cleanly with default workspace root when no ambiguous lease mounted
    const planId = asPlanId('p-wt-multi');
    await h.engine.client.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId: wsId },
      title: 'Cross-Branch Join',
      goal: 'Multi-parent context only',
      canvasIsolation: 'direct',
      defaultWorkspaceId: wsId,
    });
    await h.engine.client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'work',
      title: '任务1',
      draft: false,
      includeGate: false,
    });
    await flushMicrotasks();
    expect(executedCwds).toEqual(['/repo/git']);
    void asLeaseId;
  });
});

it('[PLAN-R02] [PLAN-R03] [PLAN-F02] [PLAN-R07] relay executes nested planning, preserves downstream order and replays once', async () => {
  const prompts: string[] = [];
  const jobs: string[] = [];
  const h = createJoinHarness({
    sampleFiles: true,
    onNodeExecute: (_, goal) => jobs.push(goal),
    relayPrompt: (id) => (id === 'check' ? '读取检查结果' : id === 'follow' ? '按{{:范围}}复查' : undefined),
    assistantPlanner: {
      async propose(req) {
        prompts.push(req.prompt);
        if (prompts.length === 1)
          return ok({
            summary: '继续',
            steps: [
              {
                kind: 'propose_branch',
                title: '修复',
                goal: '修复',
                agentId: asAgentId('developer'),
                includeGate: false,
                relayPrompt: '重新验证 {{prompt:follow | ["清单"]}} 和 {{prompt:follow | ["截图"]}}',
              },
            ],
          });
        return ok({
          summary: '验证通过',
          relayOutcome: { kind: 'no_followup' as const, reason: '验收清单已清零' },
          steps: [],
        });
      },
    },
  });
  const planId = asPlanId('relay-chain');
  const { client, host } = h.engine;
  const current = () => host.getPlan(planId)!;
  await client.dispatch({
    type: 'plan.create',
    planId,
    title: '联验',
    goal: '联验',
    scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws-1') },
    settings: { branchAssist: 'auto' },
  });
  await client.dispatch({
    type: 'plan.branch_add',
    planId,
    kind: 'work',
    title: '检查',
    goal: '检查',
    draft: true,
    includeGate: false,
  });
  const source = current().nodes.find((n) => n.title === '检查')!;
  await client.dispatch({
    type: 'plan.branch_add',
    planId,
    kind: 'work',
    title: '归档',
    goal: '归档',
    parentNodeId: source.id,
    draft: false,
    includeGate: false,
  });
  expect(
    (
      await client.dispatch({
        type: 'plan.branch_patch',
        planId,
        planNodeId: source.id,
        relay: { prompt: 'check', asset: true, auto: true },
      })
    ).ok,
  ).toBe(true);
  // [PLAN-R01] [PLAN-F04] Editing instructions must not re-add a removed input.
  const relayNode = () => current().nodes.find((n) => n.relay?.source === source.id)!;
  const patch = { type: 'plan.branch_patch' as const, planId, planNodeId: relayNode().id };
  const empty = { nodeIds: [], materialIds: [] };
  expect(
    (
      await client.dispatch({
        ...patch,
        sourceRefs: { ...empty, nodeIds: [current().nodes.find((n) => n.title === '归档')!.id] },
      })
    ).ok,
  ).toBe(false);
  expect((await client.dispatch({ ...patch, sourceRefs: empty })).ok).toBe(true);
  expect(relayNode().sourceRefs?.nodeIds).toEqual([]);
  expect(
    (
      await client.dispatch({
        ...patch,
        planNodeId: source.id,
        relay: { ...relayNode().relay!.settings, prompt: 'check', asset: true, auto: true },
      })
    ).ok,
  ).toBe(true);
  expect(relayNode().sourceRefs?.nodeIds).toEqual([]);
  expect((await client.dispatch({ ...patch, sourceRefs: { ...empty, nodeIds: [source.id] } })).ok).toBe(true);
  await client.dispatch({ type: 'plan.branch_confirm', planId, planNodeIds: [source.id] });
  await flushMicrotasks(18);
  expect(
    prompts,
    current()
      .nodes.map((n) => [n.title, n.status, n.deliverySummary])
      .join(';'),
  ).toHaveLength(2);
  expect(prompts[0]).toContain('读取检查结果');
  expect((await client.dispatch({ ...patch, sourceRefs: empty })).ok).toBe(false);
  expect(prompts[0]).toContain('test.md');
  expect(jobs[0]).toContain('/sandbox/outputs');
  expect(jobs[1]).not.toContain('/sandbox/blobs/sample');
  expect(prompts[1]).not.toContain('读取检查结果');
  expect(prompts[1]).toContain('重新验证 按清单复查 和 按截图复查');
  expect(prompts[1]).not.toContain('{{prompt:');
  expect(
    current()
      .nodes.filter((n) => n.relay)
      .at(-1),
  ).toMatchObject({ status: 'completed', deliverySummary: '无需后续工作 · 验收清单已清零' });
  expect(current().nodes.find((n) => n.title === '归档')?.status).toBe('completed');
  expect(h.getExecutedCount()).toBe(3);
  const replay = createJoinHarness({ eventStore: h.eventStore, ids: h.ids });
  await replay.engine.host.recoverAll();
  await flushMicrotasks();
  expect(replay.getExecutedCount()).toBe(0);
  expect(replay.engine.host.getPlan(planId)?.nodes.filter((n) => n.relay)).toHaveLength(2);
});

it('[WORK-H01] [WORK-H02] restores one new relay per flow instance and blocks on an unavailable asset', async () => {
  let calls = 0;
  const h = createJoinHarness({
    templates: { sample: { relay: { asset: true, prompt: 'missing' } } },
    assistantPlanner: {
      async propose() {
        calls++;
        return ok({ summary: '无需后续工作', steps: [] });
      },
    },
  });
  const { client, host } = h.engine;
  const planId = asPlanId('flow-relay');
  await client.dispatch({
    type: 'plan.create',
    planId,
    title: '模板',
    goal: '模板',
    scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws-1') },
  });
  for (const title of ['甲', '乙'])
    expect(
      (
        await client.dispatch({
          type: 'plan.branch_add',
          planId,
          title,
          kind: 'work',
          flowId: 'sample',
          draft: true,
          includeGate: false,
          goal: '运行',
        })
      ).ok,
    ).toBe(true);
  const nodes = host.getPlan(planId)!.nodes;
  expect(new Set(nodes.filter((n) => n.relay).map((n) => n.relay?.source)).size).toBe(2);
  const source = nodes.find((n) => n.title === '甲')!;
  await client.dispatch({ type: 'plan.branch_patch', planId, planNodeId: source.id, flowId: '' });
  await client.dispatch({ type: 'plan.branch_confirm', planId, planNodeIds: [source.id] });
  await flushMicrotasks();
  expect(calls).toBe(0);
  const relay = host.getPlan(planId)!.nodes.find((n) => n.relay?.source === source.id)!;
  expect(
    relay.status,
    JSON.stringify(host.getPlan(planId)!.nodes.map((n) => [n.title, n.status, n.deliverySummary])),
  ).toBe('failed');
  expect(relay.deliverySummary).toContain('missing');
});

it.each([true, false])(
  '[PLAN-R10] [PLAN-R11] three outer nodes run ten changes, two repairs and a clean retest within shared limits, isolated=%s',
  async (isolated) => {
    const lands: string[] = [];
    const mountCalls: string[] = [];
    const fakeOps: WorkspaceOps = {
      async probeTopology(targetWsId) {
        return ok({ workspaceId: targetWsId, kind: 'single_git' as const, repos: [], probedAtMs: 5000 });
      },
      async mount(opts) {
        mountCalls.push(opts.leaseId);
        return ok({
          effectiveCwd: `/wt/${opts.leaseId}`,
          repos: [
            {
              relPath: '.',
              worktreePath: `/wt/${opts.leaseId}`,
              branch: opts.branchName ?? 'feat/b',
              targetBranch: opts.targetBranch ?? 'main',
              baseCommit: 'abc',
              dirty: false,
              ahead: 0,
              behind: 0,
            },
          ],
        });
      },
      async sync() {
        return { ok: false, error: makeError('GIT_FAILED', 'noop') };
      },
      async land(req) {
        lands.push(req.targetBranch ?? '');
        return { ok: true };
      },
      async abortLanding() {},
      async release() {},
      async verify() {
        return { intact: true };
      },
    };

    const prompts: string[] = [];
    const h = createJoinHarness({
      ...(isolated
        ? {
            workspaceOps: fakeOps,
            workspaceConfigs: {
              'ws-1': {
                id: asWorkspaceId('ws-1'),
                title: '隔离',
                rootPath: '/repo',
                isolation: 'worktree' as const,
                worktree: { maxSlots: 16, defaultBaseBranch: 'main' },
              },
            },
          }
        : {}),
      sampleFiles: true,
      assistantPlanner: {
        async propose(req) {
          prompts.push(req.prompt);
          if (prompts.length > 2)
            return ok({
              summary: '无需后续工作，BugList 为空',
              steps: [{ kind: 'reply' as const, markdown: '结束' }],
            });
          const fix = prompts.length === 2;
          const tasks = Array.from({ length: fix ? 2 : 10 }, (_, i) => ({
            kind: 'propose_branch' as const,
            tempId: 'job' + i,
            title: (fix ? '修复' : '需求') + i,
            goal: '开发并自测',
            agentId: asAgentId('developer'),
            includeGate: false,
          }));
          return ok({
            summary: '拆分',
            steps: [
              ...(isolated
                ? tasks.flatMap((t, i) => [
                    { kind: 'propose_branch_fork' as const, tempId: 'fork' + i, title: '拉分支' + i },
                    { ...t, parentNodeId: asPlanNodeId('fork' + i) },
                  ])
                : tasks),
              {
                kind: isolated ? ('propose_branch_merge' as const) : ('propose_join' as const),
                title: '汇合',
                tempId: 'all',
                dependsOn: tasks.map((t) => asPlanNodeId(t.tempId)),
              },
              {
                kind: 'propose_branch' as const,
                title: '回归',
                goal: '输出BugList',
                agentId: asAgentId('developer'),
                includeGate: false,
                parentNodeId: asPlanNodeId('all'),
                ...(fix ? { relayPrompt: '复验清单' } : {}),
              },
            ],
          });
        },
      },
    });
    const { client, host } = h.engine;
    const planId = asPlanId('three');
    const current = () => host.getPlan(planId)!;
    await client.dispatch({
      type: 'plan.create',
      planId,
      title: '验收',
      goal: '验收',
      scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws-1') },
      settings: { branchAssist: 'auto', maxConcurrentWorks: 3, maxRelayRounds: 2 },
    });
    await client.dispatch({
      type: 'plan.branch_add',
      kind: 'work',
      title: '截图',
      goal: '截图',
      planId,
      draft: true,
      includeGate: false,
      relay: { prompt: '开发', auto: true },
    });
    const src = current().nodes.find((n) => n.title === '截图')!;
    const first = current().nodes.find((n) => n.relay)!;
    expect(
      (
        await client.dispatch({
          type: 'plan.branch_patch',
          planId,
          planNodeId: first.id,
          relay: { prompt: '修复', auto: true },
        })
      ).ok,
    ).toBe(true);
    await client.dispatch({ type: 'plan.branch_confirm', planId, planNodeIds: [src.id] });
    await flushMicrotasks(80);
    const dump = () =>
      current()
        .nodes.map((n) => [n.title, n.status, 'errorMessage' in n ? n.errorMessage : '', n.deliverySummary])
        .join(';');
    expect(prompts, dump()).toHaveLength(2);
    expect(prompts[1]).toContain('test.md');
    expect(h.getExecutedCount(), dump()).toBe(15);
    let peak = 0;
    for (const { current: state } of host.projectPlanEvents(
      await h.eventStore.read(makeStreamId('plan', planId), 0),
    )) {
      const executing = state.nodes.filter(
        (n) => n.kind === 'work' && (n.status === 'running' || (n.status === 'pending' && !!n.dispatchKey)),
      );
      peak = Math.max(peak, executing.length);
    }
    expect(peak).toBe(3);
    if (isolated) {
      expect(lands).toHaveLength(12);
      expect(lands).not.toContain('main');
      expect(new Set(lands).size).toBe(1);
      expect(new Set(mountCalls).size).toBe(13);
    }
    expect(current().nodes.filter((n) => !n.relayOwner && n.kind !== 'root')).toHaveLength(3);
    await client.dispatch({ type: 'plan.set_settings', planId, settings: { maxRelayRounds: 3 } });
    await flushMicrotasks(15);
    expect(prompts, dump()).toHaveLength(3);
    expect(
      current()
        .nodes.filter((n) => n.relay)
        .every((n) => n.status === 'completed'),
      dump(),
    ).toBe(true);
  },
);

it('[PLAN-R12] executes nested template instances and passes the goal to their leaves', async () => {
  const jobs: string[] = [];
  const templates = {
    outer: {
      id: 'outer',
      name: '外层',
      subPlan: [{ id: 'inner', kind: 'work', flowId: 'inner', title: '内层', parents: [] }],
    },
    inner: {
      id: 'inner',
      name: '内层',
      subPlan: [
        {
          id: 'test',
          kind: 'work',
          title: '验证',
          goal: '自测 {{work.goal}}',
          agentId: 'developer',
          includeGate: false,
          parents: [],
        },
      ],
    },
  };
  const h = createJoinHarness({ templates, onNodeExecute: (_, goal) => jobs.push(goal) });
  const planId = asPlanId('subplan');
  const { client, host } = h.engine;
  await client.dispatch({
    type: 'plan.create',
    planId,
    title: '验收',
    goal: '验收',
    scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws-1') },
  });
  for (const goal of ['第一项', '第二项']) {
    const r = await client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'work',
      title: '子规划',
      flowId: 'outer',
      goal,
      draft: false,
    });
    expect(r.ok, JSON.stringify(r)).toBe(true);
  }
  await flushMicrotasks(22);
  const nodes = host.getPlan(planId)!.nodes;
  expect(jobs, JSON.stringify(nodes).slice(-1600)).toHaveLength(2);
  expect(jobs.join('')).toContain('自测 第一项');
  expect(jobs.join('')).toContain('自测 第二项');
  expect(nodes.filter((n) => n.relayOwner && n.status === 'completed')).toHaveLength(4);
  templates.inner.subPlan[0] = Object.assign(templates.inner.subPlan[0]!, {
    flowId: 'outer',
    agentId: undefined,
  });
  expect(
    (
      await client.dispatch({
        type: 'plan.branch_add',
        planId,
        kind: 'work',
        title: '无效',
        flowId: 'outer',
        draft: false,
      })
    ).ok,
  ).toBe(false);
});

function testFlow(id: string) {
  return {
    id,
    name: id,
    profile: 'blueprint',
    schemaVersion: 1,
    nodes: [
      { id: 'start', kind: 'start', name: '开始' },
      {
        id: 'task',
        kind: 'task',
        name: '验证',
        executor: { kind: 'agent', agentRef: 'developer', prompt: { template: '{{work.goal}}' } },
      },
      { id: 'end', kind: 'end', name: '结束' },
    ],
    edges: [
      { from: 'start', to: 'task' },
      { from: 'task', to: 'end' },
    ],
  };
}

it.each(['work', 'run', 'template'] as const)(
  '[PLAN-R13] never substitutes a worker for a missing %s, including retries',
  async (kind) => {
    const templates: Record<string, unknown> = {};
    const h = createJoinHarness({ templates });
    const { client, host } = h.engine;
    const planId = asPlanId('missing-' + kind);
    const plan = () => host.getPlan(planId)!;
    const target = () => plan().nodes.find((n) => n.title === '任务')!;
    await client.dispatch({
      type: 'plan.create',
      planId,
      scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws-1') },
      title: '旧规划',
      goal: '原目标',
    });
    const added = await client.dispatch({
      type: 'plan.branch_add',
      kind: kind === 'run' ? 'run' : 'work',
      planId,
      ...(kind === 'template' ? { flowId: 'retired' } : { agentId: asAgentId('retired') }),
      title: '任务',
      goal: '旧目标',
      draft: false,
      includeGate: false,
    });
    expect(added.ok, JSON.stringify(added)).toBe(true);
    await flushMicrotasks(3);
    const id = target().id;
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(target()).toMatchObject({
        id,
        status: 'failed',
        deliverySummary: expect.stringContaining('retired'),
      });
      expect(h.getExecutedCount()).toBe(0);
      if (attempt === 1 && kind === 'template') templates['retired'] = testFlow('retired');
      const result = await client.dispatch({
        type: 'plan.node_retry',
        planId,
        planNodeId: id,
        seenSeq: plan().lastSeq,
      });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      await flushMicrotasks(4);
    }
    expect(target().status).toBe(kind === 'template' ? 'completed' : 'failed');
    expect(target().failedAttempts).toHaveLength(2);
    expect(h.getExecutedCount()).toBe(kind === 'template' ? 1 : 0);
  },
);

it('[WORK-H01] [PLAN-R11] attaches both template relays once and puts downstream work after the tail', async () => {
  const relays = [
    { prompt: 'demand', asset: true, auto: true },
    { prompt: 'fix', asset: true, auto: true },
  ];
  const prompts: string[] = [];
  const h = createJoinHarness({
    templates: { experience: { ...testFlow('experience'), relays } },
    relayPrompt: (id) => '执行' + id,
    assistantPlanner: {
      async propose(req) {
        prompts.push(req.prompt);
        return ok({ summary: '无需后续工作，已核验', steps: [{ kind: 'reply' as const, markdown: '完成' }] });
      },
    },
  });
  const { client, host } = h.engine;
  const planId = asPlanId('chain');
  const plan = () => host.getPlan(planId)!;
  await client.dispatch({
    type: 'plan.create',
    planId,
    scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws-1') },
    title: '接力',
    goal: '验收',
  });
  const result = await client.dispatch({
    type: 'plan.branch_add',
    kind: 'work',
    planId,
    flowId: 'experience',
    title: '体验',
    goal: '截图',
    draft: true,
  });
  expect(result.ok, JSON.stringify(result)).toBe(true);
  const source = plan().nodes.find((n) => n.title === '体验')!;
  const patch = await client.dispatch({
    type: 'plan.branch_patch',
    planId,
    planNodeId: source.id,
    flowId: 'experience',
  });
  expect(patch.ok, JSON.stringify(patch)).toBe(true);
  const relayNodes = plan().nodes.filter((n) => n.relay);
  expect(relayNodes.map((n) => n.relay?.settings)).toEqual(relays);
  expect(relayNodes[1]?.relay?.source).toBe(relayNodes[0]?.id);
  await client.dispatch({
    type: 'plan.branch_add',
    kind: 'work',
    planId,
    parentNodeId: source.id,
    title: '下游',
    draft: true,
  });
  const after = plan().nodes.find((n) => n.title === '下游')!;
  expect(plan().edges.find((e) => e.to === after.id)?.from).toBe(relayNodes[1]?.id);
  await client.dispatch({ type: 'plan.branch_confirm', planId, planNodeIds: [source.id] });
  await flushMicrotasks(12);
  expect(
    prompts.map((p) => p.split('\n')[0]),
    JSON.stringify(plan().nodes),
  ).toEqual(['执行demand', '执行fix']);
  expect(h.getExecutedCount()).toBe(1);
});

it.each(['plan', 'planner', 'canvas'] as const)(
  '[PLAN-A01] [PLAN-R11] [WORK-H01] %s creates one full relay chain before confirmation and preserves the downstream dependency',
  async (entry) => {
    const relays = [
      { prompt: 'ns-fix-relay', auto: true, asset: true, includeMaterials: true },
      { prompt: 'verify', auto: true, asset: true },
    ];
    const step = {
      kind: 'propose_branch' as const,
      nodeKind: 'work' as const,
      tempId: 'retest',
      flowId: 'ns-retest',
      title: '全量回归',
      goal: '验证',
      includeGate: false,
    };
    const later = {
      kind: 'propose_branch' as const,
      title: '后续',
      goal: '后续',
      includeGate: false,
      flowId: 'check',
    };
    const calls: string[] = [];
    const h = createJoinHarness({
      sampleFiles: true,
      templates: {
        check: testFlow('check'),
        'ns-retest': {
          id: 'ns-retest',
          name: '回归与修复',
          relays,
          subPlan: [
            {
              id: 'verify',
              kind: 'work',
              title: '逐项复验',
              flowId: 'check',
              parents: [],
              takeInputs: true,
              publishOutput: true,
              includeGate: false,
            },
          ],
        },
      },
      relayPrompt: (id) => '接力验证-' + id,
      assistantPlanner: {
        async propose(req) {
          if (!req.prompt.startsWith('接力验证-'))
            return ok({
              summary: '回归',
              steps: [
                { ...step, relayPrompt: '不可覆盖模板内置接力' },
                { ...later, parentNodeId: asPlanNodeId('retest') },
              ],
            });
          calls.push(req.prompt.split('\n')[0]!);
          return ok({ summary: '无需后续工作，已清零', steps: [{ kind: 'reply', markdown: '完成' }] });
        },
      },
    });
    const { client, host } = h.engine;
    const planId = asPlanId('same-' + entry);
    const plan = () => host.getPlan(planId)!;
    await client.dispatch({
      type: 'plan.create',
      planId,
      title: '测试',
      goal: '回归',
      scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws-1') },
    });
    if (entry === 'plan') await client.dispatch({ type: 'assistant.chat', planId, text: '请安排全量回归' });
    else if (entry === 'planner')
      await client.dispatch({
        type: 'plan.branch_add',
        planId,
        kind: 'planner',
        title: '规划任务',
        goal: '请安排全量回归',
        draft: false,
      });
    else {
      await client.dispatch({
        type: 'plan.branch_add',
        planId,
        kind: 'work',
        flowId: step.flowId,
        title: step.title,
        goal: step.goal,
        draft: true,
      });
      const parentNodeId = plan().nodes.find((n) => n.title === step.title)!.id;
      await client.dispatch({
        type: 'plan.branch_add',
        planId,
        kind: 'work',
        parentNodeId,
        flowId: later.flowId,
        title: later.title,
        goal: later.goal,
        draft: true,
        includeGate: false,
      });
    }
    await flushMicrotasks(4);
    const source = plan().nodes.find((n) => n.title === step.title);
    expect(source, JSON.stringify(plan().timeline)).toMatchObject({ kind: 'planner', draft: true });
    const chain = plan().nodes.filter((n) => n.relay);
    expect(chain.map((n) => n.relay?.settings)).toEqual(relays);
    expect(chain.every((n) => n.status === 'pending')).toBe(true);
    expect(chain[0]?.relay?.source).toBe(source!.id);
    expect(chain[0]?.sourceRefs?.nodeIds).toEqual([source!.id]);
    expect(chain[1]?.relay?.source).toBe(chain[0]!.id);
    const tail = plan().nodes.find((n) => n.title === later.title)!;
    expect(plan().edges.find((e) => e.to === tail.id)?.from).toBe(chain[1]!.id);
    expect(calls).toHaveLength(0);
    const result = await client.dispatch({
      type: 'plan.branch_confirm',
      planId,
      planNodeIds: [source!.id, tail.id],
    });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    await flushMicrotasks(12);
    expect(calls, JSON.stringify(plan().nodes)).toEqual(['接力验证-ns-fix-relay', '接力验证-verify']);
    expect(
      plan()
        .nodes.filter((n) => n.relay)
        .map((n) => n.status),
    ).toEqual(['completed', 'completed']);
    expect(plan().nodes.find((n) => n.id === tail.id)?.status).toBe('completed');
    expect(h.getExecutedCount()).toBe(2);
  },
);

it.each(['plan', 'planner'] as const)(
  '[PLAN-A01] [PLAN-R12] %s honors branch automation and runs a template relay once',
  async (entry) => {
    let relayed = 0;
    const h = createJoinHarness({
      templates: {
        check: testFlow('check'),
        retest: {
          id: 'retest',
          name: '回归',
          relay: { prompt: 'verify', auto: true },
          subPlan: [
            { id: 'task', kind: 'work', title: '检查', flowId: 'check', parents: [], includeGate: false },
          ],
        },
      },
      assistantPlanner: {
        async propose(req) {
          if (req.prompt.startsWith('verify')) {
            relayed++;
            return ok({ summary: '无需后续工作', steps: [{ kind: 'reply', markdown: '通过' }] });
          }
          return ok({
            summary: '回归',
            steps: [
              { kind: 'propose_branch', title: '回归', goal: '检查', flowId: 'retest', includeGate: false },
            ],
          });
        },
      },
    });
    const { client, host } = h.engine;
    const planId = asPlanId('auto-' + entry);
    await client.dispatch({
      type: 'plan.create',
      planId,
      title: '测试',
      goal: '回归',
      scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws-1') },
      settings: { branchAssist: 'auto' },
    });
    if (entry === 'plan') await client.dispatch({ type: 'assistant.chat', planId, text: '执行回归' });
    else
      await client.dispatch({
        type: 'plan.branch_add',
        planId,
        kind: 'planner',
        title: '规划任务',
        goal: '执行回归',
        draft: false,
      });
    await flushMicrotasks(12);
    expect(relayed, JSON.stringify(host.getPlan(planId)?.nodes)).toBe(1);
    expect(h.getExecutedCount()).toBe(1);
  },
);

it('[WORK-B08] [PLAN-R12] reuses the regression template on demand, then stops on a clean report', async () => {
  const prompts: string[] = [];
  const h = createJoinHarness({
    templates: {
      report: testFlow('report'),
      retest: {
        id: 'retest',
        name: '回归与修复',
        relay: { prompt: '复验清单', auto: true },
        subPlan: [
          {
            id: 'verify',
            kind: 'work',
            title: '完整回归',
            flowId: 'report',
            publishOutput: true,
            parents: [],
            includeGate: false,
          },
        ],
      },
    },
    sampleFiles: true,
    assistantPlanner: {
      async propose(req) {
        prompts.push(req.prompt);
        if (prompts.length === 1)
          return ok({
            summary: '修复并复验',
            steps: [
              {
                kind: 'propose_branch' as const,
                tempId: 'job',
                title: '修复',
                goal: '复现并修复',
                agentId: asAgentId('developer'),
                includeGate: false,
              },
              {
                kind: 'propose_branch' as const,
                title: '复验',
                goal: '复验原编号',
                flowId: 'retest',
                parentNodeId: asPlanNodeId('job'),
                includeGate: false,
              },
            ],
          });
        return ok({ summary: '无需后续工作，已清零', steps: [{ kind: 'reply' as const, markdown: '通过' }] });
      },
    },
  });
  const { client, host } = h.engine;
  const planId = asPlanId('regression');
  await client.dispatch({
    type: 'plan.create',
    planId,
    scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws-1') },
    title: '回归',
    goal: '测试',
  });
  const result = await client.dispatch({
    type: 'plan.branch_add',
    kind: 'work',
    planId,
    flowId: 'retest',
    title: '回归',
    goal: '全量',
    draft: false,
  });
  expect(result.ok, JSON.stringify(result)).toBe(true);
  await flushMicrotasks(20);
  const nodes = host.getPlan(planId)!.nodes;
  expect(prompts, JSON.stringify(nodes.map((n) => [n.title, n.status, n.deliverySummary]))).toHaveLength(2);
  expect(prompts.every((p) => p.includes('test.md'))).toBe(true);
  expect(nodes.filter((n) => n.relay).map((n) => n.status)).toEqual(['completed', 'completed']);
  expect(h.getExecutedCount()).toBe(3);
});

it('[WORK-B08] [PLAN-R08] runs a single supplemental regression and accepts a wait decision without dispatching repairs', async () => {
  const prompts: string[] = [];
  const goal = '补测 1/1\n提交 abc123，保留 R13-001，补齐接力截图';
  const h = createJoinHarness({
    sampleFiles: true,
    templates: {
      report: testFlow('report'),
      retest: {
        ...testFlow('retest'),
        relay: { prompt: 'check', asset: true, auto: true },
        subPlan: [
          {
            id: 'verify',
            kind: 'work',
            title: '回归',
            flowId: 'report',
            publishOutput: true,
            parents: [],
            goal: '{{work.goal}}',
            includeGate: false,
          },
        ],
      },
    },
    relayPrompt: (id) => (id === 'check' ? '检查本轮报告' : undefined),
    assistantPlanner: {
      async propose(req) {
        prompts.push(req.prompt);
        if (prompts.length === 1) {
          return ok({
            summary: '只补证据',
            steps: [
              {
                kind: 'propose_branch',
                nodeKind: 'work',
                title: '补测',
                flowId: 'retest',
                goal,
                includeGate: false,
              },
            ],
          });
        }
        return ok({
          summary: '补测后仍缺证据',
          steps: [
            {
              kind: 'request_human',
              prompt: '缺少接力截图',
              options: [{ label: '补齐原件' }, { label: '暂缓' }],
            },
          ],
        });
      },
    },
  });
  const { client, host } = h.engine;
  const planId = asPlanId('supplement');
  await client.dispatch({
    type: 'plan.create',
    planId,
    scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws-1') },
    title: '回归',
    goal: '验证接力',
  });
  const started = await client.dispatch({
    type: 'plan.branch_add',
    planId,
    kind: 'work',
    flowId: 'retest',
    title: '回归',
    goal: '验证接力',
    draft: false,
  });
  expect(started.ok, JSON.stringify(started)).toBe(true);
  await flushMicrotasks(20);
  const nodes = host.getPlan(planId)!.nodes;
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).not.toContain(goal);
  expect(prompts[1]).toContain('test.md');
  expect(nodes.filter((n) => n.kind === 'work').map((n) => n.goal)).toEqual(['验证接力', goal]);
  expect(nodes.filter((n) => n.relay).at(-1)).toMatchObject({
    status: 'awaiting_approval',
    plannerProgress: { kind: 'clarifying', question: { title: '缺少接力截图' } },
  });
  expect(h.getExecutedCount()).toBe(2);
});

it('[WORK-B13] keeps both pinned inputs private to the producer and pauses on a structured clarification', async () => {
  const blobStore = new InMemoryBlobStore();
  const materials = await Promise.all(
    ['v1', 'v2'].map(async (id) => {
      const name = `proposal-${id}.html`;
      const blob = await blobStore.put(new TextEncoder().encode(id), 'application/octet-stream');
      return {
        id,
        title: name,
        source: { kind: 'files', snapshotHash: 'snapshot-' + id },
        snapshot: { kind: 'files', items: [{ name, blob }] },
      };
    }),
  );
  const canvas = {
    readWithRevision: () => ok({ state: { materials } }),
  } as unknown as import('../ports/index.js').PlanCanvasSidecarPort;
  const prompts: string[] = [];
  const h = createJoinHarness({
    blobStore,
    canvas,
    templates: { review: { ...testFlow('review'), relay: { prompt: '核对定稿', auto: true } } },
    assistantPlanner: {
      async propose(req) {
        prompts.push(req.prompt);
        return ok({
          summary: '多份定稿',
          steps: [
            {
              kind: 'request_human' as const,
              prompt: '请只选择一份定稿',
              options: [{ label: '重新选择' }, { label: '暂缓交付' }],
            },
          ],
        });
      },
    },
  });
  const { client, host } = h.engine;
  const planId = asPlanId('scope-review');
  await client.dispatch({
    type: 'plan.create',
    planId,
    scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws-1') },
    title: '定稿',
    goal: '按定稿',
  });
  await client.dispatch({
    type: 'plan.branch_add',
    kind: 'work',
    planId,
    flowId: 'review',
    title: '核对',
    goal: '核对定稿',
    draft: true,
    sourceRefs: { nodeIds: [], materialIds: materials.map((m) => m.id) },
  });
  const source = host.getPlan(planId)!.nodes.find((n) => n.kind === 'work')!;
  const originals = materials.splice(0);
  expect(h.getExecutedCount()).toBe(0);
  const confirm = { type: 'plan.branch_confirm', planId, planNodeIds: [source.id] } as const;
  expect(await client.dispatch(confirm)).toMatchObject({
    ok: false,
    error: { message: expect.stringContaining('引用素材已移除') },
  });
  expect(host.getPlan(planId)!.nodes.find((n) => n.id === source.id)?.draft).toBe(true);
  expect(h.getExecutedCount()).toBe(0);
  materials.push(...originals);
  expect(await client.dispatch(confirm)).toMatchObject({ ok: true });
  await flushMicrotasks(15);
  const nodes = host.getPlan(planId)!.nodes;
  expect(prompts).toHaveLength(1);
  for (const id of ['v1', 'v2']) {
    expect(prompts[0]).not.toContain(`proposal-${id}.html`);
    expect(prompts[0]).not.toContain('snapshot-' + id);
  }
  expect(nodes.find((n) => n.relay)).toMatchObject({
    status: 'awaiting_approval',
    plannerProgress: { kind: 'clarifying' },
  });
  expect(nodes.some((n) => n.kind === 'branch_fork')).toBe(false);
  expect(h.getExecutedCount()).toBe(1);
});

it('[PLAN-F04] [PLAN-F05] binds original files through command, replay, isolated acceptance and actual engine dispatch', async () => {
  const blobStore = new InMemoryBlobStore();
  const materials = await Promise.all(
    ['需求.md', '全图.png', '右栏.png', '步骤.png'].map(async (name, i) => ({
      id: 'mat' + i,
      title: name,
      source: { kind: 'files', snapshotHash: 'capture' + i },
      snapshot: {
        kind: i ? 'image' : 'files',
        items: [
          {
            name,
            blob: await blobStore.put(
              new TextEncoder().encode('验收原件' + i),
              i ? 'image/png' : 'text/plain',
            ),
          },
        ],
      },
    })),
  );
  const canvas = {
    readWithRevision: () => ok({ state: { materials } }),
  } as unknown as import('../ports/index.js').PlanCanvasSidecarPort;
  const prompts: { prompt: string; images: number }[] = [];
  const h = createJoinHarness({
    canvas,
    blobStore,
    onPrompt: (prompt, images) => prompts.push({ prompt, images }),
  });
  const { host, client } = h.engine;
  const planId = asPlanId('file-receipt');
  const workspaceId = asWorkspaceId('ws-1');
  await client.dispatch({
    type: 'plan.create',
    planId,
    title: '验收',
    goal: '按原稿',
    scope: { kind: 'workspace', workspaceId },
  });
  const create = await client.dispatch({
    type: 'plan.branch_add',
    planId,
    kind: 'run',
    title: '交付',
    agentId: asAgentId('developer'),
    workspaceId,
    goal: '开发',
    draft: true,
    sourceRefs: { nodeIds: [], materialIds: materials.map((m) => m.id) },
  });
  expect(create).toMatchObject({ ok: true });
  const nodes = () => host.getPlan(planId)!.nodes;
  const src = nodes().find((n) => n.title === '交付')!;
  expect(src.sourceRefs?.pins).toHaveLength(4);
  expect(await client.dispatch({ type: 'plan.branch_confirm', planId, planNodeIds: [src.id] })).toMatchObject(
    { ok: true },
  );
  await flushMicrotasks(35);
  expect(nodes().find((n) => n.id === src.id)?.inputReceipt?.files).toHaveLength(4);
  expect(prompts[0]?.prompt).toContain('验收原件0');
  expect(prompts[0]?.images).toBe(3);
  const verify = await client.dispatch({
    type: 'plan.branch_add',
    planId,
    kind: 'run',
    title: '复验',
    goal: '复验',
    workspaceId,
    agentId: asAgentId('developer'),
    draft: false,
    parentNodeId: src.id,
    sourceRefs: {
      review: true,
      reviewSources: { requirement: 'mat0', proposal: 'mat1', delivery: src.id },
      nodeIds: [src.id],
      materialIds: materials.map((m) => m.id),
    },
  });
  materials.splice(0);
  expect(verify).toMatchObject({ ok: true });
  await flushMicrotasks(35);
  expect(prompts[1]?.prompt).toContain('独立验收');
  expect(prompts[1]?.images).toBe(3);
  const original = nodes().find((n) => n.title === '复验')!;
  const again = await client.dispatch({
    type: 'plan.branch_add',
    planId,
    kind: 'run',
    title: '重新执行',
    goal: '核对',
    agentId: asAgentId('developer'),
    workspaceId,
    draft: true,
    repeatOf: original.id,
    sourceRefs: { nodeIds: [src.id], materialIds: ['mat0', 'mat1'] },
  });
  expect(again).toMatchObject({ ok: true });
  const copy = nodes().find((n) => n.repeatOf === original.id);
  expect(copy?.sourceRefs?.pins).toHaveLength(2);
  expect(copy?.inputReceipt).toBeUndefined();
  expect(original.inputReceipt?.files.length).toBeGreaterThanOrEqual(4);
  const replay = createJoinHarness({ canvas, blobStore, eventStore: h.eventStore, ids: h.ids });
  await replay.engine.host.recoverAll();
  expect(
    replay.engine.host.getPlan(planId)?.nodes.find((n) => n.title === '复验')?.inputReceipt?.review,
  ).toBe(true);
  expect(replay.getExecutedCount()).toBe(0);
});

describe('许愿事件调度', () => {
  const planId = asPlanId('wish-test');
  const agent = 'developer';
  async function launch(h: ReturnType<typeof createJoinHarness>, def = newWish(agent)) {
    const { client } = h.engine;
    expect(
      (
        await client.dispatch({
          type: 'plan.create',
          planId,
          title: '测试许愿',
          goal: '测试',
          scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws-1') },
          defaultWorkspaceId: asWorkspaceId('ws-1'),
        })
      ).ok,
    ).toBe(true);
    const added = await client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'run',
      title: '愿望',
      goal: '完成验证',
      wish: def,
      detached: true,
    });
    expect(added).toMatchObject({ ok: true });
    const get = async () => {
      const r = await client.getPlan(planId);
      if (!r.ok) throw Error(r.error.message);
      return r.value.nodes.find((n) => n.wish)!;
    };
    const n = await get();
    expect(n.draft).toBe(true);
    const confirm = await client.dispatch({ type: 'plan.branch_confirm', planId, planNodeIds: [n.id] });
    expect(confirm).toMatchObject({ ok: true });
    await flushMicrotasks(2);
    return {
      get,
      control: async (control: import('@nan-studio/protocol').WishControl) => {
        const res = await client.dispatch({ type: 'plan.wish_control', planId, planNodeId: n.id, control });
        expect(res).toMatchObject({ ok: true });
        await flushMicrotasks(2);
      },
    };
  }
  const decision = (...actions: unknown[]) =>
    JSON.stringify({ summary: '已核对结果', waitFor: 'all', actions });
  const chat = { type: 'dispatch_chat', mode: 'new', resource: 'r1', instruction: '执行测试' };
  const done = { type: 'finish', outcome: 'achieved', deliverables: [] };
  it('[WISH-A02] resolves mixed prompt references at confirmation, keeps the original and freezes each run', async () => {
    let version = '初版';
    const def = newWish(agent);
    def.playbookRef = 'policy';
    def.requirements = '交付 {{prompt:policy}}，{{prompt:check | ["结果"]}}';
    def.resources[0]!.usage = '请{{prompt:check | ["出处"]}}，并遵守{{prompt:policy}}';
    const create = () => {
      const replies = [decision(chat), decision(done)];
      const worker: string[] = [];
      const h = createJoinHarness({
        relayPrompt: (id) =>
          id === 'policy' ? version + '规范' : id === 'check' ? version + '核查{{:目标}}' : undefined,
        answer: (p) => {
          if (p.includes('仅输出 JSON 对象')) {
            version = '新版';
            return replies.shift()!;
          }
          worker.push(p);
          return '完成';
        },
      });
      return { h, worker };
    };
    const first = create();
    const { get } = await launch(first.h, def);
    const n = await get();
    expect(n.well?.phase).toBe('achieved');
    expect(n.frozenWish?.source).toEqual(def);
    expect(n.wish?.playbook).toBe('初版规范');
    expect(n.wish?.requirements).toBe('交付 初版规范，初版核查结果');
    expect(first.worker[0]).toContain('请初版核查出处，并遵守初版规范');
    const next = await launch(create().h, n.frozenWish!.source!);
    expect((await next.get()).wish?.playbook).toBe('新版规范');
    expect((await next.get()).wish?.resources[0]?.usage).toBe('请新版核查出处，并遵守新版规范');
    expect((await get()).wish?.playbook).toBe('初版规范');
  });
  it('[WISH-A02] leaves a draft editable when a duty references a missing prompt', async () => {
    const h = createJoinHarness({ answer: () => decision(done) });
    await launch(h);
    const { client } = h.engine;
    const def = newWish(agent);
    def.resources[0]!.usage = '{{prompt:missing}}';
    expect(
      await client.dispatch({
        type: 'plan.branch_add',
        planId,
        kind: 'run',
        title: '缺失引用',
        goal: '验证',
        wish: def,
        detached: true,
      }),
    ).toMatchObject({ ok: true });
    const draft = h.engine.host.getPlan(planId)!.nodes.find((n) => n.title === '缺失引用')!;
    expect(
      await client.dispatch({ type: 'plan.branch_confirm', planId, planNodeIds: [draft.id] }),
    ).toMatchObject({ ok: false, error: { message: expect.stringContaining('missing') } });
    expect(h.engine.host.getPlan(planId)!.nodes.find((n) => n.id === draft.id)?.draft).toBe(true);
  });
  it('[WISH-A01] [WISH-A02] freezes independent inline executors and sends their CLI, model and permissions', async () => {
    const replies = [decision(chat), decision(done)];
    const h = createJoinHarness({
      answer: (p) => (p.includes('仅输出 JSON 对象') ? replies.shift()! : '完成'),
    });
    const def = inlineWish('codex');
    def.captain.modelConfig = { model: 'fake-model', fast: 'on', reasoningEffort: 'high' };
    def.resources[0] = {
      ...def.resources[0]!,
      engine: 'cursor',
      permission: 'read_only',
      model: 'fake-model',
      assets: { skills: ['review'] },
    };
    const { get } = await launch(h, def);
    const n = await get();
    expect(n.well?.phase, n.well?.summary).toBe('achieved');
    const captain = h.engine.host.getRun(n.well!.captain)!;
    const worker = h.engine.host.getRun(n.well!.tasks[0]!.runId!)!;
    expect(captain.config).toMatchObject({
      engine: 'codex',
      permission: { mode: 'auto' },
      resolvedModelConfig: { fast: 'on', reasoningEffort: 'high' },
    });
    expect(worker.config).toMatchObject({
      engine: 'cursor',
      model: 'fake-model',
      permission: { mode: 'read_only' },
    });
    if (worker.origin.kind !== 'chat' || captain.origin.kind !== 'chat') throw Error('expected chat runs');
    expect(worker.origin.agentId).not.toBe(captain.origin.agentId);
    expect(n.frozenWish?.agents[worker.origin.agentId]?.assets?.skills).toEqual(['review']);
    expect(n.wish?.resources[0]?.ref).toBe('');
  });
  it('[WISH-A01] [WISH-A03] [WISH-A04] [WISH-A08] validates membership, waits for both workers, resumes and cuts only selected files', async () => {
    const instructions = [
      'bad json',
      decision(chat, chat),
      decision({ ...chat, mode: 'continue', key: 's1' }),
      decision({ ...done, deliverables: ['s1#2:1'] }),
    ];
    const h = createJoinHarness({
      sampleFiles: true,
      answer: (p) => (p.includes('仅输出 JSON 对象') ? instructions.shift()! : '已交付'),
    });
    const { get } = await launch(h);
    const n = await get();
    expect(n.well?.summary).toBe('已核对结果');
    expect(n.status).toBe('completed');
    expect(n.well?.rounds).toBe(3);
    expect(n.well?.turn).toBe(4);
    expect(n.well?.tasks.map((t) => t.status)).toEqual(['completed', 'completed', 'completed']);
    expect(n.well!.tasks[2]?.runId).toBe(n.well!.tasks[0]?.runId);
    expect(n.artifactRefs).toHaveLength(1);
    expect(h.engine.host.listRuns()).toHaveLength(0);
    expect(
      (await h.engine.client.dispatch({ type: 'run.send', runId: n.well!.captain, text: '注入' })).ok,
    ).toBe(false);
  });
  it('[WISH-A06] [WISH-A07] freezes elapsed time, resumes, exhausts, and extends the same session', async () => {
    const replies = [decision({ type: 'schedule_check', afterSeconds: 20 }), decision(done)];
    const h = createJoinHarness({ answer: () => replies.shift()! });
    const { get, control } = await launch(h, { ...newWish(agent), maxRounds: 1 });
    expect((await get()).well?.phase).toBe('waiting');
    await control({ action: 'pause' });
    expect((await get()).well?.phase).toBe('paused');
    h.clock.advance(6000000);
    h.timer.advanceBy(6000000);
    await control({ action: 'extend', rounds: 1 });
    await control({ action: 'resume', advice: '继续' });
    expect((await get()).well).toMatchObject({ phase: 'achieved', rounds: 2, usedMs: 0 });
  });
  it('[WISH-A06] keeps the last scene after timeout and never revives a stopped well', async () => {
    const h = createJoinHarness({ answer: () => decision({ type: 'schedule_check', afterSeconds: 120 }) });
    const { get, control } = await launch(h, { ...newWish(agent), maxMinutes: 1 });
    h.clock.advance(60000);
    h.timer.advanceBy(60000);
    await flushMicrotasks(1);
    expect((await get()).well?.phase).toBe('exhausted');
    await control({ action: 'extend', minutes: 2 });
    expect((await get()).well?.turn).toBe(2);
    await control({ action: 'stop' });
    h.clock.advance(600000);
    h.timer.advanceBy(600000);
    expect((await get()).well?.phase).toBe('stopped');
  });
  it('[WISH-A03] [WISH-A05] uses the chosen read-only captain and denies extra permissions within the pool', async () => {
    const permissions: string[] = [];
    const jobs = [decision(chat), decision(done)];
    const h = createJoinHarness({
      requestPermission: (v) => permissions.push(v),
      answer: (p) => (p.includes('仅输出 JSON 对象') ? jobs.shift()! : '执行完毕'),
    });
    const { get } = await launch(h, { ...newWish(agent), captain: { ref: agent, permission: 'read_only' } });
    const well = (await get()).well!;
    expect(h.engine.host.getRun(well.captain)?.config.permission?.mode).toBe('read_only');
    expect(permissions).toEqual(['deny']);
    expect(well.notes.map((r) => r.text).join('')).toContain('临时提权');
    expect(h.engine.host.getInbox()).toEqual([]);
    expect(well.phase).toBe('achieved');
  });
  it('[WISH-A05] delegates a gate, records the captain and keeps the work private', async () => {
    const flow = testFlow('review');
    const commands = [
      decision({ type: 'dispatch_flow', resource: 'qa', instruction: '核查' }),
      decision({
        type: 'resolve_work',
        key: 's1',
        decision: 'reject',
        instruction: '请重新验证',
        target: 'task',
      }),
      decision({ type: 'resolve_work', key: 's1', decision: 'approve', instruction: '复核通过' }),
      decision(done),
    ];
    const h = createJoinHarness({
      templates: {
        review: {
          ...flow,
          nodes: [...flow.nodes, { id: 'g1', kind: 'gate', name: '审批', gate: { form: 'plain' } }],
          edges: [
            flow.edges[0],
            { from: 'task', to: 'g1' },
            { from: 'g1', to: 'end', exit: 'approve' },
            { from: 'g1', to: 'task', back: { kind: 'reject' } },
          ],
        },
      },
      answer: (p) => (p.includes('仅输出 JSON 对象') ? commands.shift()! : '报告完成'),
    });
    const { get } = await launch(h, {
      ...newWish(agent),
      resources: [{ id: 'qa', kind: 'flow', name: '核查', ref: 'review', usage: '复核' }],
    });
    const well = (await get()).well!;
    expect(well.tasks[0]?.summary).toContain('报告完成');
    expect(well.tasks[0]?.status).toBe('completed');
    expect(well.notes.map((r) => r.text).join('')).toContain('队长代批：请重新验证');
    expect(well.notes.map((r) => r.text).join('')).toContain('队长代批：复核通过');
    expect(well.phase).toBe('achieved');
    expect(h.engine.host.listWorks()).toEqual([]);
    expect(h.engine.host.getInbox()).toEqual([]);
  });
  it('[WISH-A06] [WISH-A08] holds back downstream until the same team retries an unachieved goal', async () => {
    const jobs = [decision({ ...done, outcome: 'unachieved' }), decision(done)];
    const h = createJoinHarness({
      answer: (p) => (p.includes('仅输出 JSON 对象') ? jobs.shift()! : '下游完成'),
    });
    const { get, control } = await launch(h);
    const n = await get();
    expect(n.well?.phase).toBe('unachieved');
    const client = h.engine.client;
    expect(
      (
        await client.dispatch({
          type: 'plan.branch_patch',
          planId,
          planNodeId: n.id,
          wish: researchWish(agent),
        })
      ).ok,
    ).toBe(false);
    expect(
      await client.dispatch({
        type: 'plan.branch_add',
        planId,
        kind: 'run',
        title: '下游',
        goal: '检查结论',
        agentId: asAgentId(agent),
        draft: false,
        parentNodeId: n.id,
      }),
    ).toMatchObject({ ok: true });
    await flushMicrotasks(2);
    expect(h.getExecutedCount()).toBe(1);
    await control({ action: 'resume', minutes: 3, advice: '换个验证路径' });
    expect((await get()).well).toMatchObject({ phase: 'achieved', captain: n.well!.captain, rounds: 2 });
    expect(h.getExecutedCount()).toBe(3);
  });
  it('[WISH-A05] preserves ownership of removed cards on replay and cleans up when the plan is deleted', async () => {
    const jobs = [decision(chat), decision(done)];
    const h = createJoinHarness({
      answer: (p) => (p.includes('仅输出 JSON 对象') ? jobs.shift()! : '已核查'),
    });
    const { get } = await launch(h);
    const n = await get();
    const remove = await h.engine.client.dispatch({
      type: 'plan.completed_node_delete',
      by: 'human',
      planId,
      planNodeId: n.id,
      expectedSeq: h.engine.host.getPlan(planId)!.lastSeq,
    });
    expect(remove).toMatchObject({ ok: true });
    const replay = createJoinHarness({ ids: h.ids, eventStore: h.eventStore });
    await replay.engine.host.recoverAll();
    expect(replay.engine.host.listRuns()).toHaveLength(0);
    expect(replay.engine.host.getRun(n.well!.captain)).toBeTruthy();
    expect((await replay.engine.host.deletePlan(planId)).ok).toBe(true);
    expect(replay.engine.host.getRun(n.well!.captain)).toBeUndefined();
    expect(replay.engine.host.getRun(n.well!.tasks[0]!.runId!)).toBeUndefined();
  });
  it('[WISH-A04] restores a sleeping captain with one alarm after replay', async () => {
    const h = createJoinHarness({ answer: () => decision({ type: 'schedule_check', afterSeconds: 5 }) });
    const { get } = await launch(h);
    const before = await get();
    const replay = createJoinHarness({ ids: h.ids, eventStore: h.eventStore, answer: () => decision(done) });
    await replay.engine.host.recoverAll();
    await flushMicrotasks(1);
    expect(replay.getExecutedCount()).toBe(0);
    replay.clock.advance(5000);
    replay.timer.advanceBy(5000);
    await flushMicrotasks(2);
    const after = replay.engine.host.getPlan(planId)!.nodes.find((n) => n.wish)!;
    expect(after.well).toMatchObject({ phase: 'achieved', captain: before.well?.captain, rounds: 2 });
    expect(replay.getExecutedCount()).toBe(1);
  });
  it('[WISH-A08] forwards the final summary and attachments to downstream references', async () => {
    const prompts: string[] = [];
    const actions = [decision(chat), decision({ ...done, deliverables: ['s1#1:1'] })];
    const h = createJoinHarness({
      answer: (p) => (p.includes('仅输出 JSON 对象') ? actions.shift()! : '执行完成'),
      sampleFiles: true,
      onPrompt: (p) => prompts.push(p),
    });
    const { get } = await launch(h);
    const n = await get();
    expect(n.status).toBe('completed');
    expect(
      await h.engine.client.dispatch({
        type: 'plan.branch_add',
        planId,
        kind: 'run',
        agentId: asAgentId(agent),
        title: '下游核对',
        parentNodeId: n.id,
        sourceRefs: { nodeIds: [n.id], materialIds: [] },
        goal: '下游核对',
        draft: false,
      }),
    ).toMatchObject({ ok: true });
    await flushMicrotasks(2);
    expect(prompts.at(-1)).toContain('下游核对');
    expect(prompts.at(-1)).toContain('已核对结果');
    expect(prompts.at(-1)).toContain('test.md');
  });
  it('[WISH-A10] refuses a research success lacking the mandatory documents', async () => {
    const h = createJoinHarness({ answer: () => decision(done) });
    const { get } = await launch(h, researchWish(agent));
    const n = await get();
    expect(n.well?.summary).toContain('四份非空');
    expect(n.well?.phase).toBe('failed');
    expect(n.status).toBe('failed');
  });

  it.each([true, false])(
    '[WISH-A10] checks actual Markdown and distinct primary sources (sufficient=%s)',
    async (enough) => {
      const blobStore = new InMemoryBlobStore();
      const row = '|路径|甲|乙|丙|丁|戊|己|';
      const bodies = [
        '文'.repeat(3000),
        [row, '|---'.repeat(7) + '|', row, row, row].join('\n'),
        '阶段 1 阶段 2 阶段 3 风险 1 风险 2 风险 3',
        Array.from({ length: 10 }, (_, i) => '一手 https://source.invalid/' + (enough ? i : 1)).join('\n'),
      ];
      const files = await Promise.all(
        bodies.map(async (text, i) => ({
          path: researchFiles[i],
          blob: await blobStore.put(new TextEncoder().encode(text), 'text/markdown'),
        })),
      );
      Object.assign(blobStore, { collectDelivery: () => files });
      const jobs = [decision(chat, { ...chat, resource: 'r3' })];
      const h = createJoinHarness({
        blobStore,
        answer: (p) =>
          p.includes('仅输出 JSON 对象')
            ? (jobs.shift() ?? decision({ ...done, deliverables: files.map((_, i) => 's1#1:' + (i + 1)) }))
            : '已完成核查',
      });
      const { get } = await launch(h, researchWish(agent));
      const n = await get();
      expect(n.well?.phase).toBe(enough ? 'achieved' : 'failed');
      if (!enough) expect(n.well?.summary).toContain('不同网址');
      else expect(n.artifactRefs).toHaveLength(4);
    },
  );
  it('[WISH-A04] wakes once for any, queues replies during thinking, does not reenter the captain', async () => {
    let release!: (s: string) => void, second!: (s: string) => void;
    const waiting = new Promise<string>((r) => (release = r));
    const pending = new Promise<string>((r) => (second = r));
    const jobs = [
      JSON.stringify({
        summary: '分头核查',
        waitFor: 'any',
        actions: [chat, { ...chat, instruction: '延迟任务' }],
      }),
      waiting,
      decision(done),
    ];
    const h = createJoinHarness({
      answer: (p) =>
        p.includes('仅输出 JSON 对象') ? jobs.shift()! : p.includes('延迟任务') ? pending : '第一个已完成',
    });
    const { get } = await launch(h);
    expect((await get()).well).toMatchObject({ rounds: 2, phase: 'thinking' });
    second('第二个已完成');
    await flushMicrotasks(2);
    expect((await get()).well?.queue.join('')).toContain('第二个已完成');
    expect(h.getExecutedCount()).toBe(4);
    release(decision({ type: 'wait' }));
    await flushMicrotasks(2);
    expect((await get()).well).toMatchObject({ phase: 'achieved', rounds: 3 });
  });
  it('[WISH-A07] drains active tasks without dispatch during pause, supplies advice at resume', async () => {
    let release!: (s: string) => void;
    const pending = new Promise<string>((r) => (release = r));
    const jobs = [decision(chat), decision(done)];
    const h = createJoinHarness({
      answer: (p) => (p.includes('仅输出 JSON 对象') ? jobs.shift()! : pending),
    });
    const { control, get } = await launch(h);
    await control({ action: 'pause' });
    expect((await get()).well?.phase).toBe('pausing');
    release('静止点');
    await flushMicrotasks(2);
    expect((await get()).well?.phase).toBe('paused');
    await control({ action: 'resume', advice: '只验收现有成果' });
    expect((await get()).well?.timeline.at(-1)?.reason).toContain('只验收现有成果');
  });
  it('[WISH-A04] wakes on watchdog and allows cancellation, no revival on late reply', async () => {
    let release!: (s: string) => void;
    const pending = new Promise<string>((r) => (release = r));
    const jobs = [decision(chat), decision({ type: 'cancel_task', key: 's1' }), decision(done)];
    const h = createJoinHarness({
      answer: (p) => (p.includes('仅输出 JSON 对象') ? jobs.shift()! : pending),
    });
    const { get } = await launch(h, { ...newWish(agent), watchdogMinutes: 1 });
    h.clock.advance(60000);
    h.timer.advanceBy(60000);
    await flushMicrotasks(2);
    release('晚到');
    await flushMicrotasks(2);
    const n = await get();
    expect(n.well?.timeline[1]?.reason).toContain('超时提醒');
    expect(n.well?.tasks[0]?.status).toBe('cancelled');
    expect(n.well?.phase).toBe('achieved');
  });
  it('[WISH-A01] [WISH-A03] rejects out-of-roster dispatches atomically and refuses a foreign delivery', async () => {
    const jobs = [
      decision(chat, { ...chat, resource: 'foreign' }),
      decision({ ...done, deliverables: ['s5#1:1'] }),
      decision({ type: 'wait' }),
    ];
    const h = createJoinHarness({ answer: () => jobs.shift()! });
    const { get } = await launch(h);
    const n = await get();
    expect(n.well).toMatchObject({ phase: 'failed', rounds: 1, turn: 3, tasks: [] });
    expect(h.getExecutedCount()).toBe(3);
    expect(n.well?.notes.map((t) => t.text).join('')).toContain('交付编号不属于本次许愿');
  });
  it('[PLAN-P15] [WISH-A07] permanently deletes paused and stopped wish nodes after preflight and isolates historical sessions', async () => {
    for (const mode of ['pause', 'stop'] as const) {
      let release!: (s: string) => void;
      const pending = new Promise<string>((r) => (release = r));
      const jobs = [decision(chat), decision(done)];
      const h = createJoinHarness({
        answer: (p) => (p.includes('仅输出 JSON 对象') ? jobs.shift()! : pending),
      });
      const { get, control } = await launch(h);
      await control({ action: mode });
      if (mode === 'pause') {
        expect((await get()).well?.phase).toBe('pausing');
        release('阶段成果');
        await flushMicrotasks(4);
      } else {
        const stoppingTarget = await get();
        expect(stoppingTarget.well?.phase).toBe('stopped');
        expect(await h.engine.client.previewCompletedNodeDelete(planId, stoppingTarget.id)).toMatchObject({
          ok: true,
          value: { status: 'active' },
        });
        release('已中止');
        await flushMicrotasks(4);
      }
      const target = await get();
      expect(target.well?.phase).toBe(mode === 'pause' ? 'paused' : 'stopped');

      const previewRes = await h.engine.client.previewCompletedNodeDelete(planId, target.id);
      expect(previewRes).toMatchObject({
        ok: true,
        value: { planId, planNodeId: target.id, status: 'allowed', downstreamCount: 0 },
      });
      if (!previewRes.ok) throw Error(previewRes.error.message);
      const deleted = await h.engine.client.dispatch({
        type: 'plan.completed_node_delete',
        planId,
        planNodeId: target.id,
        expectedSeq: previewRes.value.expectedSeq,
        by: 'human',
      });
      expect(deleted.ok).toBe(true);
      const after = await h.engine.client.getPlan(planId);
      expect(after.ok && after.value.nodes.some((n) => n.id === target.id)).toBe(false);
      const runs = await h.engine.client.listRuns();
      expect(runs.ok && runs.value.some((r) => r.id === target.well?.captain)).toBe(false);
    }
  });

  it('[WISH-A03] [WISH-A08] delivers new worker screenshots to captain once, forwards cited image IDs to workers, and enforces turn limits', async () => {
    const blobs = new InMemoryBlobStore();
    const pngSha = (n: number) => `${String(n).padStart(2, '0')}${'a'.repeat(62)}`;
    let deliveryRound = 0;
    Object.assign(blobs, {
      deliveryDirectory: () => '/sandbox/outputs',
      localTextPath: (sha: string) => `/sandbox/blobs/${sha}`,
      collectDelivery: () => {
        deliveryRound++;
        if (deliveryRound === 1) {
          return [
            {
              nodeId: 'local',
              path: 'before-1440x900-light.png',
              blob: { sha256: pngSha(1), mime: 'image/png', size: 1200 },
            },
            {
              nodeId: 'local',
              path: 'acceptance-report.md',
              blob: { sha256: pngSha(99), mime: 'text/plain', size: 200 },
            },
          ];
        }
        if (deliveryRound === 2) return [];
        return Array.from({ length: 10 }, (_, i) => ({
          nodeId: 'local',
          path: `after-${i + 1}.png`,
          blob: { sha256: pngSha(10 + i), mime: 'image/png', size: 1000 },
        }));
      },
    });
    const turns: Array<{ prompt: string; images: readonly { name?: string; sha: string }[] }> = [];
    const jobs = [
      decision({ type: 'dispatch_chat', mode: 'new', resource: 'r1', label: '采基线', instruction: '截图' }),
      decision({
        type: 'dispatch_chat',
        mode: 'new',
        resource: 'r1',
        label: '按图修复',
        instruction: '请修复 s1#1:1 里的对比度问题',
      }),
      decision({
        type: 'dispatch_chat',
        mode: 'new',
        resource: 'r1',
        label: '批量截图',
        instruction: '复验',
      }),
      decision({ type: 'finish', outcome: 'achieved', deliverables: ['s1#1:1', 's1#1:2'] }),
    ];
    const h = createJoinHarness({
      blobStore: blobs,
      onTurn: (req) =>
        turns.push({
          prompt: req.prompt,
          images: (req.images ?? []).map((img) => ({
            ...(img.name ? { name: img.name } : {}),
            sha: img.blob.sha256,
          })),
        }),
      answer: (p) => (p.includes('仅输出 JSON 对象') ? jobs.shift()! : '已完成'),
    });
    const { get } = await launch(h);
    expect((await get()).well?.phase).toBe('achieved');

    const captainTurns = turns.filter((t) => t.prompt.includes('仅输出 JSON 对象'));
    const workerTurns = turns.filter((t) => !t.prompt.includes('仅输出 JSON 对象'));
    expect(captainTurns).toHaveLength(4);
    expect(workerTurns).toHaveLength(3);

    // Captain turn 1: no initial images.
    expect(captainTurns[0]?.images).toEqual([]);
    // Captain turn 2: receives new PNG (and ignores text report) with delivery ID + filename label.
    expect(captainTurns[1]?.images).toEqual([{ name: 's1#1:1 before-1440x900-light.png', sha: pngSha(1) }]);
    expect(captainTurns[1]?.prompt).toContain(
      '本轮已附上 1 张新交付图片（s1#1:1 before-1440x900-light.png）',
    );
    // Worker turn 2: receives s1#1:1 because captain's instruction cited s1#1:1.
    expect(workerTurns[1]?.images).toEqual([{ name: 's1#1:1 before-1440x900-light.png', sha: pngSha(1) }]);
    // Captain turn 3: does NOT re-send already-seen s1#1:1.
    expect(captainTurns[2]?.images).toEqual([]);
    // Captain turn 4: caps 10 new PNGs to the 8 newest and warns about the 2 skipped.
    expect(captainTurns[3]?.images).toHaveLength(8);
    expect(captainTurns[3]?.images.map((i) => i.sha)).toEqual(
      Array.from({ length: 8 }, (_, i) => pngSha(12 + i)),
    );
    expect(captainTurns[3]?.prompt).toContain('另有 2 张超出单轮图片上限未附上');
  });

  it('[WISH-A03] skips image attachments safely and warns captain when engine capability is images=none', async () => {
    const blobs = new InMemoryBlobStore();
    Object.assign(blobs, {
      deliveryDirectory: () => '/sandbox/outputs',
      collectDelivery: () => [
        {
          nodeId: 'local',
          path: 'before.png',
          blob: { sha256: 'b'.repeat(64), mime: 'image/png', size: 1000 },
        },
      ],
    });
    const captainTurns: Array<{ prompt: string; imageCount: number }> = [];
    const jobs = [decision(chat), decision(done)];
    const h = createJoinHarness({
      blobStore: blobs,
      imagesCapability: 'none',
      onTurn: (req) => {
        if (req.prompt.includes('仅输出 JSON 对象')) {
          captainTurns.push({ prompt: req.prompt, imageCount: req.images?.length ?? 0 });
        }
      },
      answer: (p) => (p.includes('仅输出 JSON 对象') ? jobs.shift()! : '已截图'),
    });
    const { get } = await launch(h);
    expect((await get()).well?.phase).toBe('achieved');
    expect(captainTurns[1]?.imageCount).toBe(0);
    expect(captainTurns[1]?.prompt).toContain('当前队长引擎不支持图片附件');
    expect(captainTurns[1]?.prompt).toContain('未实际查看原图不得宣称已审图');
  });
});
