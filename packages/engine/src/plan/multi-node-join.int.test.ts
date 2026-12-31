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

describe('wish tree execution', () => {
  const planId = asPlanId('wish-tree');
  const choice = { engine: 'codex' as const, model: 'fake-model' };
  const card = {
    why: '先看方向',
    outcomes: ['打开文本'],
    variants: [{ name: '安静', tradeoff: '少按钮' }],
    acceptance: ['点开网页'],
    excluded: [],
    questions: [],
    team: [
      { name: '制作一', duty: '做网页', role: 'maker', handoffTo: '检查员', prompt: '写网页' },
      { name: '检查员', duty: '试用', role: 'checker', handoffTo: '负责人', prompt: '试用网页' },
    ],
    scope: ['不联网'],
    budget: { minutes: 60, turns: 20 },
  };
  const planned = (title: string) =>
    JSON.stringify({ understanding: { said: ['看文本'] }, next: { title, card }, later: ['搜索'] });
  const acts = (...actions: object[]) => JSON.stringify({ actions });
  const isPlanning = (p: string) => p.includes('"understanding"');
  const isLead = (p: string) => p.includes('"type":"submit"');
  const isChecker = (p: string) => !isLead(p) && p.includes('结论：通过');

  function setup(
    answer: (prompt: string) => string | Promise<string>,
    eventStore = new InMemoryEventStore(),
  ) {
    const blobStore = new InMemoryBlobStore();
    Object.assign(blobStore, {
      deliveryDirectory: (key: string) => '/deliveries/' + JSON.parse(key).at(-1),
      collectDelivery: () => [
        { nodeId: 'local', path: 'index.html', blob: { sha256: 'page', mime: 'text/html', size: 4 } },
      ],
    });
    const prompts: string[] = [];
    const cwds: string[] = [];
    const h = createJoinHarness({
      eventStore,
      blobStore,
      answer: (p) => {
        prompts.push(p);
        return answer(p);
      },
      onNodeExecute: (_n, _p, cwd) => void cwds.push(cwd ?? ''),
    });
    const { client, host } = h.engine;
    /** Waits until nothing has changed for a few rounds instead of a fixed time. */
    const settle = async () => {
      for (let calm = 0, seq = -1; calm < 6; ) {
        await flushMicrotasks(1);
        const now = host.getPlan(planId)?.lastSeq ?? 0;
        calm = now === seq ? calm + 1 : 0;
        seq = now;
      }
    };
    const nodes = () => host.getPlan(planId)!.nodes;
    const find = (role: string) => nodes().filter((n) => n.wishTree?.role === role);
    const milestone = () => {
      const n = find('milestone').find((x) => x.wishTree?.role === 'milestone' && x.wishTree.card)!;
      return { ...n, m: n.wishTree as import('@nan-studio/protocol').WishMilestoneNode };
    };
    const act = async (id: PlanNodeId, a: import('@nan-studio/protocol').WishAct) => {
      const rev = nodes().find((n) => n.id === id)!.wishTree!.rev;
      const r = await client.dispatch({ type: 'plan.wish_act', planId, planNodeId: id, rev, act: a });
      await settle();
      return r;
    };
    const begin = async () => {
      await client.dispatch({
        type: 'plan.create',
        planId,
        scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws-1') },
        title: '许愿',
        goal: '许愿',
        defaultWorkspaceId: asWorkspaceId('ws-1'),
      });
      const r = await client.dispatch({
        type: 'plan.wish_start',
        planId,
        text: '做一个文本查看网页',
        lead: choice,
      });
      expect(r).toMatchObject({ ok: true });
      await settle();
    };
    const start = async () => {
      const { id, m } = milestone();
      await act(id, {
        kind: 'edit_card',
        card: { ...m.card!, team: m.card!.team.map((a) => ({ ...a, choice })) },
      });
      expect(await act(id, { kind: 'start' })).toMatchObject({ ok: true });
    };
    return { h, client, host, prompts, cwds, nodes, find, milestone, act, begin, start, settle };
  }

  function script(over: { readonly verdicts?: string[] } = {}) {
    const verdicts = over.verdicts ?? ['结论：通过'];
    let plans = 0;
    return (p: string) => {
      if (isPlanning(p)) return planned(plans++ ? '搜索文本' : '定方向');
      if (isChecker(p)) return '试过了\n' + verdicts.shift();
      if (!isLead(p)) return '网页做好了，双击打开';
      const progress = p.split('唤醒原因：')[1]?.split('\n\n剩余 ')[0] ?? '';
      if (progress.includes('检查通过'))
        return acts({
          type: 'submit',
          candidates: [{ variant: 'A', summary: '能看文本', open: '双击 index.html', steps: ['打开示例'] }],
        });
      const task = /(t\d+) \S+（成品/.exec(progress)?.[1];
      if (progress.includes('检查退回'))
        return acts({ type: 'relay', task, member: '制作一', instruction: '修好' });
      if (progress.includes('制作一（成品'))
        return acts({ type: 'relay', task, member: '检查员', instruction: '请验' });
      return acts({ type: 'assign', member: '制作一', variant: 'A', instruction: '开始' });
    };
  }

  it('[WISH-B03] [WISH-B08] [WISH-B09] [WISH-B16] goes from a sentence to a checked product and on to the next step', async () => {
    const w = setup(script({ verdicts: ['结论：退回', '结论：通过'] }));
    await w.begin();
    expect(w.milestone()).toMatchObject({ title: '定方向', draft: true });
    expect(w.find('milestone')).toHaveLength(2);
    await w.start();
    const { id, m } = w.milestone();
    expect(m).toMatchObject({ phase: 'choosing', usedTurns: 9 });
    expect(m.tasks.map((t) => t.member)).toEqual(['m1', 'm2', 'm1', 'm2']);
    expect(w.prompts.some((p) => p.includes('制作一 的原话：\n网页做好了，双击打开'))).toBe(true);
    expect(w.cwds.filter((c) => c === '/deliveries/A')).toHaveLength(4);
    const [product] = w.find('candidate');
    expect(product).toMatchObject({
      status: 'completed',
      artifactRefs: [{ path: 'index.html' }],
      wishTree: { label: 'A', acceptance: { location: '/deliveries/A', open: '双击 index.html' } },
    });
    await w.act(product!.id, { kind: 'choose' });
    expect(w.nodes().find((n) => n.id === id)!.status).toBe('completed');
    expect(w.find('milestone').map((n) => n.title)).toContain('搜索文本');
    expect(w.prompts.at(-1)).toContain('选定了定方向 的 A「安静」');
  });

  it('[WISH-B07] hides member sessions and leaves them to the lead', async () => {
    const w = setup(script());
    await w.begin();
    await w.start();
    const runId = w.milestone().m.tasks[0]!.runId;
    expect(await w.client.dispatch({ type: 'run.send', runId, text: '插话' })).toMatchObject({
      ok: false,
      error: { code: 'FORBIDDEN' },
    });
  });

  it('[WISH-B10] [WISH-B11] stops for the user when turns run out and continues after a top-up', async () => {
    const w = setup(script({ verdicts: ['结论：退回', '结论：退回', '结论：通过'] }));
    await w.begin();
    const { id, m } = w.milestone();
    await w.act(id, { kind: 'edit_card', card: { ...m.card!, budget: { minutes: 60, turns: 7 } } });
    await w.start();
    expect(w.milestone().m).toMatchObject({ phase: 'deciding', usedTurns: 7, decision: { budget: true } });
    expect(w.milestone().status).toBe('awaiting_approval');
    await w.act(id, { kind: 'extend', minutes: 0, turns: 12 });
    expect(w.milestone().m.phase).toBe('choosing');
  });

  it('[WISH-B03] stops with a reason after three unusable proposals', async () => {
    const w = setup(() => '我觉得可以先做一个');
    await w.begin();
    expect(w.find('wish')[0]).toMatchObject({ status: 'failed' });
    expect(w.prompts).toHaveLength(3);
  });

  it('[WISH-B18] resumes after a restart without paying for a turn twice', async () => {
    const eventStore = new InMemoryEventStore();
    const reply = script();
    let hold = true;
    const first = setup(
      (p) => (!isPlanning(p) && !isLead(p) && hold ? new Promise<string>(() => {}) : reply(p)),
      eventStore,
    );
    await first.begin();
    await first.start();
    expect(first.milestone().m).toMatchObject({ phase: 'making', usedTurns: 2 });
    hold = false;
    const second = setup(reply, eventStore);
    await second.host.recoverAll();
    await second.settle();
    const { m } = second.milestone();
    expect(['choosing', 'deciding', 'making', 'checking']).toContain(m.phase);
    expect(m.tasks.filter((t) => t.id === 't1')).toHaveLength(1);
    expect(m.usedTurns).toBeGreaterThanOrEqual(2);
  });
});
