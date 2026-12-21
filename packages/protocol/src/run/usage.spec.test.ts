import { describe, expect, it } from 'vitest';
import {
  aggregateTurnsTokenUsage,
  aggregateUsageStats,
  asAgentId,
  asEventId,
  asNodeId,
  asPlanEdgeId,
  asPlanId,
  asPlanNodeId,
  asRequestId,
  asRunId,
  asStreamId,
  asTurnId,
  asWorkId,
  asWorkspaceId,
  evolvePlan,
  evolveRun,
  evolveWork,
  initialActiveTiming,
  initialPlanState,
  initialRunState,
  initialWorkState,
  pauseTimingSegment,
  resolveActiveTimingMs,
  startTimingSegment,
} from '../index.js';
import type { EventEnvelope } from '../kernel/envelope.js';
import type { PlanEvent } from '../plan/events.js';
import type { WorkEvent } from '../work/events.js';
import type { RunEvent } from './events.js';
import type { RunState } from './state.js';

function makeRunEnv<T extends RunEvent['type']>(
  seq: number,
  atMs: number,
  type: T,
  payload: Extract<RunEvent, { type: T }>['payload'],
): EventEnvelope<RunEvent['type'], RunEvent['payload']> {
  return {
    streamId: asStreamId('run:r_test'),
    seq,
    eventId: asEventId(`ev_${seq}`),
    occurredAtMs: atMs,
    type,
    payload,
  };
}

function makeWorkEnv<T extends WorkEvent['type']>(
  seq: number,
  atMs: number,
  type: T,
  payload: Extract<WorkEvent, { type: T }>['payload'],
): EventEnvelope<WorkEvent['type'], WorkEvent['payload']> {
  return {
    streamId: asStreamId('work:w_test'),
    seq,
    eventId: asEventId(`wev_${seq}`),
    occurredAtMs: atMs,
    type,
    payload,
  };
}

function makePlanEnv<T extends PlanEvent['type']>(
  seq: number,
  atMs: number,
  type: T,
  payload: Extract<PlanEvent, { type: T }>['payload'],
): EventEnvelope<PlanEvent['type'], PlanEvent['payload']> {
  return {
    streamId: asStreamId('plan:p_test'),
    seq,
    eventId: asEventId(`pev_${seq}`),
    occurredAtMs: atMs,
    type,
    payload,
  };
}

describe('ActiveTimingState & evolveRun / evolveWork / evolvePlan timing', () => {
  it('computes segmented active timing and start/pause idempotency', () => {
    let t = initialActiveTiming();
    expect(resolveActiveTimingMs(t, 5000)).toBe(0);

    t = startTimingSegment(t, 1000);
    t = startTimingSegment(t, 2000); // idempotent: keeps 1000
    expect(t.activeSegmentStartedAtMs).toBe(1000);
    expect(resolveActiveTimingMs(t, 4500)).toBe(3500);

    t = pauseTimingSegment(t, 4500);
    expect(t).toEqual({ accumulatedActiveMs: 3500, activeSegmentStartedAtMs: null });
    expect(resolveActiveTimingMs(t, 9999)).toBe(3500);
  });

  it('excludes permission approval wait and restart interruption gap in evolveRun', () => {
    const runId = asRunId('r_test');
    const wsId = asWorkspaceId('ws_1');
    const t1 = asTurnId('t_1');
    const req1 = asRequestId('req_1');

    let rs = initialRunState;
    rs = evolveRun(
      rs,
      makeRunEnv(1, 1000, 'run.opened', {
        runId,
        title: 'Test Run',
        origin: { kind: 'chat', agentId: asAgentId('dev'), workspaceId: wsId },
        config: {
          engine: 'codex',
          cwd: '/repo',
          model: 'gpt-5.4',
          capabilities: {
            resume: true,
            permissionModes: ['read_only', 'auto', 'ask'],
            toolFilter: 'none',
            systemPrompt: 'fold_into_prompt',
            images: 'via_file',
            mcp: 'via_assets_sync',
          },
        },
      }),
    );
    expect(rs.timing).toEqual({ accumulatedActiveMs: 0, activeSegmentStartedAtMs: null });

    rs = evolveRun(
      rs,
      makeRunEnv(2, 2000, 'turn.started', {
        turnId: t1,
        index: 1,
        origin: { kind: 'chat' },
        session: 'new',
        model: 'gpt-5.4',
        permission: { mode: 'ask' },
        inputRef: { sha256: 'in1', size: 5, mime: 'text/plain' },
      }),
    );
    // Active [2000..5000] = 3000ms
    rs = evolveRun(
      rs,
      makeRunEnv(3, 5000, 'permission.requested', {
        turnId: t1,
        requestId: req1,
        tool: 'bash',
        category: 'shell',
        summary: 'run ls',
      }),
    );
    expect(rs.timing).toEqual({ accumulatedActiveMs: 3000, activeSegmentStartedAtMs: null });
    // Even while awaiting permission at 50_000ms, active duration remains 3000ms
    expect(resolveActiveTimingMs(rs.timing, 50_000)).toBe(3000);

    // Approved at 25_000ms -> 20_000ms wait excluded
    rs = evolveRun(
      rs,
      makeRunEnv(4, 25_000, 'permission.decided', {
        requestId: req1,
        decision: 'allow',
        by: 'human',
      }),
    );
    // Active [25_000..29_000] = 4000ms
    rs = evolveRun(
      rs,
      makeRunEnv(5, 29_000, 'turn.completed', {
        turnId: t1,
        summary: 'done',
        usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150, source: 'reported' },
        logRef: { turnId: t1, runId: null, frameCount: 1, byteSize: 10 },
        transcriptRef: { sha256: 'tr1', size: 10, mime: 'application/json' },
      }),
    );

    expect(rs.timing).toEqual({ accumulatedActiveMs: 7000, activeSegmentStartedAtMs: null });
    expect(rs.turns[0]?.timing).toEqual({ accumulatedActiveMs: 7000, activeSegmentStartedAtMs: null });
  });

  it('deduplicates parallel branches and excludes gate/queue/permission waits in evolveWork', () => {
    const workId = asWorkId('w_test');
    const nA = asNodeId('n_a');
    const nB = asNodeId('n_b');
    const gate = asNodeId('g_1');
    const nC = asNodeId('n_c');

    let ws = initialWorkState;
    ws = evolveWork(
      ws,
      makeWorkEnv(1, 1000, 'work.created', {
        workId,
        title: 'Parallel Work',
        goal: 'Test union timing',
        plan: {
          irVersion: 1,
          profile: 'blueprint',
          nodes: [
            { id: nA, kind: 'task', name: 'A' },
            { id: nB, kind: 'task', name: 'B' },
            { id: gate, kind: 'gate', name: 'Gate' },
            { id: nC, kind: 'task', name: 'C' },
          ],
          edges: [],
          blackboard: { vars: [], files: [] },
        },
        planSource: { kind: 'linear' },
        input: {},
        definitions: { configGeneration: 1, agents: {} },
      }),
    );
    ws = evolveWork(ws, makeWorkEnv(2, 1500, 'work.started', {}));
    // Queued for lock/lease at 1500 -> still 0ms active
    ws = evolveWork(ws, makeWorkEnv(3, 1500, 'node.queued', { nodeId: nA, waitingFor: [] }));
    expect(ws.timing).toEqual({ accumulatedActiveMs: 0, activeSegmentStartedAtMs: null });

    // Branch A runs [2000..12000], overlapping Branch B runs [4000..14000] -> union [2000..14000] = 12000ms
    ws = evolveWork(
      ws,
      makeWorkEnv(4, 2000, 'node.started', {
        nodeId: nA,
        attempt: 1,
        cause: 'initial',
        turnId: asTurnId('t_a'),
      }),
    );
    ws = evolveWork(
      ws,
      makeWorkEnv(5, 4000, 'node.started', {
        nodeId: nB,
        attempt: 1,
        cause: 'initial',
        turnId: asTurnId('t_b'),
      }),
    );
    // Permission pause on A while B is still running -> Work remains active!
    ws = evolveWork(
      ws,
      makeWorkEnv(6, 5000, 'node.permission_paused', { nodeId: nA, requestId: asRequestId('req_a') }),
    );
    expect(ws.timing?.activeSegmentStartedAtMs).toBe(2000);
    ws = evolveWork(
      ws,
      makeWorkEnv(7, 6000, 'node.permission_resumed', { nodeId: nA, requestId: asRequestId('req_a') }),
    );
    ws = evolveWork(ws, makeWorkEnv(8, 12000, 'node.completed', { nodeId: nA, attempt: 1, by: 'runner' }));
    expect(ws.timing?.activeSegmentStartedAtMs).toBe(2000);

    ws = evolveWork(ws, makeWorkEnv(9, 14000, 'node.completed', { nodeId: nB, attempt: 1, by: 'runner' }));
    expect(ws.timing).toEqual({ accumulatedActiveMs: 12000, activeSegmentStartedAtMs: null });

    // Gate awaits approval [14000..44000] (30s excluded!)
    ws = evolveWork(
      ws,
      makeWorkEnv(10, 14000, 'node.awaiting', {
        nodeId: gate,
        attempt: 1,
        context: { form: 'report', rejectTargets: [] },
      }),
    );
    expect(resolveActiveTimingMs(ws.timing, 44000)).toBe(12000);
    ws = evolveWork(ws, makeWorkEnv(11, 44000, 'node.completed', { nodeId: gate, attempt: 1, by: 'human' }));

    // Node C starts at 44000, pauses for permission [46000..56000] (10s excluded!), completes at 59000 -> +5000ms
    ws = evolveWork(
      ws,
      makeWorkEnv(12, 44000, 'node.started', {
        nodeId: nC,
        attempt: 1,
        cause: 'initial',
        turnId: asTurnId('t_c'),
      }),
    );
    ws = evolveWork(
      ws,
      makeWorkEnv(13, 46000, 'node.permission_paused', { nodeId: nC, requestId: asRequestId('req_c') }),
    );
    expect(ws.timing).toEqual({ accumulatedActiveMs: 14000, activeSegmentStartedAtMs: null });
    ws = evolveWork(
      ws,
      makeWorkEnv(14, 56000, 'node.permission_resumed', { nodeId: nC, requestId: asRequestId('req_c') }),
    );
    ws = evolveWork(ws, makeWorkEnv(15, 59000, 'node.completed', { nodeId: nC, attempt: 1, by: 'runner' }));
    ws = evolveWork(ws, makeWorkEnv(16, 59000, 'work.completed', {}));

    expect(ws.timing).toEqual({ accumulatedActiveMs: 17000, activeSegmentStartedAtMs: null });
  });

  it('deduplicates parallel plan branches and excludes pause & approval waits in evolvePlan', () => {
    const planId = asPlanId('p_test');
    const rootId = asPlanNodeId('root');
    const b1 = asPlanNodeId('b_1');
    const b2 = asPlanNodeId('b_2');
    const land = asPlanNodeId('land_1');

    let ps = initialPlanState;
    ps = evolvePlan(
      ps,
      makePlanEnv(1, 1000, 'plan.created', {
        planId,
        scope: { kind: 'global' },
        brief: { title: 'Plan Timing', goal: 'Test', revision: 1 },
        rootNodeId: rootId,
        canvasIsolation: 'parallel',
        branchAssist: 'propose',
        joinAssist: 'propose',
      }),
    );
    // Root node alone does NOT tick Plan timing
    expect(ps.timing).toEqual({ accumulatedActiveMs: 0, activeSegmentStartedAtMs: null });

    ps = evolvePlan(
      ps,
      makePlanEnv(2, 1500, 'plan.branch_added', {
        node: { id: b1, kind: 'work', title: 'B1', draft: true, status: 'draft', folded: false },
        edge: { id: asPlanEdgeId('e1'), from: rootId, to: b1, kind: 'branch', draft: true },
        by: 'human',
      }),
    );
    ps = evolvePlan(
      ps,
      makePlanEnv(3, 1600, 'plan.branch_added', {
        node: { id: b2, kind: 'work', title: 'B2', draft: true, status: 'draft', folded: false },
        edge: { id: asPlanEdgeId('e2'), from: rootId, to: b2, kind: 'branch', draft: true },
        by: 'human',
      }),
    );
    ps = evolvePlan(
      ps,
      makePlanEnv(4, 1700, 'plan.branch_added', {
        node: { id: land, kind: 'land', title: 'Land', draft: true, status: 'draft' },
        edge: { id: asPlanEdgeId('e3'), from: b1, to: land, kind: 'land', draft: true },
        by: 'human',
      }),
    );

    // Confirm both branches at 2000 & 3000 -> active from 2000
    ps = evolvePlan(
      ps,
      makePlanEnv(5, 2000, 'plan.branch_confirmed', { planNodeId: b1, workId: asWorkId('w1') }),
    );
    ps = evolvePlan(
      ps,
      makePlanEnv(6, 3000, 'plan.branch_confirmed', { planNodeId: b2, workId: asWorkId('w2') }),
    );
    expect(ps.timing?.activeSegmentStartedAtMs).toBe(2000);

    // Pause plan [5000..15000] (10s excluded!)
    ps = evolvePlan(ps, makePlanEnv(7, 5000, 'plan.paused', { reason: 'lunch' }));
    expect(ps.timing).toEqual({ accumulatedActiveMs: 3000, activeSegmentStartedAtMs: null });
    ps = evolvePlan(ps, makePlanEnv(8, 15000, 'plan.resumed', {}));
    expect(ps.timing?.activeSegmentStartedAtMs).toBe(15000);

    // b1 enters awaiting_approval at 18000 while b2 still running -> stays active
    ps = evolvePlan(
      ps,
      makePlanEnv(9, 18000, 'plan.node_synced', {
        planNodeId: b1,
        workId: asWorkId('w1'),
        workStatus: 'awaiting_approval',
        workTimingActive: false,
      }),
    );
    expect(ps.timing?.activeSegmentStartedAtMs).toBe(15000);

    // b2 completes at 20000 -> 0 active running nodes -> pauses at 20000 (+5000ms = 8000ms)
    ps = evolvePlan(
      ps,
      makePlanEnv(10, 20000, 'plan.node_synced', {
        planNodeId: b2,
        workId: asWorkId('w2'),
        workStatus: 'completed',
        workTimingActive: false,
      }),
    );
    expect(ps.timing).toEqual({ accumulatedActiveMs: 8000, activeSegmentStartedAtMs: null });

    // b1 approved & completed at 50000, land ready (awaiting_approval) -> still 8000ms
    ps = evolvePlan(
      ps,
      makePlanEnv(11, 50000, 'plan.node_synced', {
        planNodeId: b1,
        workId: asWorkId('w1'),
        workStatus: 'completed',
        workTimingActive: false,
      }),
    );
    ps = evolvePlan(ps, makePlanEnv(12, 50000, 'plan.land_ready', { planNodeId: land }));
    expect(ps.timing).toEqual({ accumulatedActiveMs: 8000, activeSegmentStartedAtMs: null });

    // Land approved at 60000 -> completes at 62000 (+2000ms = 10000ms)
    ps = evolvePlan(
      ps,
      makePlanEnv(13, 60000, 'plan.land_approved', { planNodeId: land, style: 'merge', releaseAfter: true }),
    );
    ps = evolvePlan(
      ps,
      makePlanEnv(14, 62000, 'plan.land_completed', { planNodeId: land, targetBranch: 'main' }),
    );
    ps = evolvePlan(ps, makePlanEnv(15, 62000, 'plan.closed', { status: 'done' }));

    expect(ps.timing).toEqual({ accumulatedActiveMs: 10000, activeSegmentStartedAtMs: null });
  });
});

describe('aggregateTurnsTokenUsage & aggregateUsageStats', () => {
  it('aggregates byEngine and byEngineModel with unreported fallback and duration invariants', () => {
    const wsA = asWorkspaceId('ws_a');
    const wsB = asWorkspaceId('ws_b');

    const runs: RunState[] = [
      {
        ...initialRunState,
        id: asRunId('r_codex'),
        lastSeq: 3,
        origin: { kind: 'chat', agentId: asAgentId('dev'), workspaceId: wsA },
        config: { ...initialRunState.config, engine: 'codex', model: 'gpt-5.4', workspaceId: wsA },
        turns: [
          {
            turnId: asTurnId('t1'),
            index: 1,
            origin: { kind: 'chat' },
            status: 'completed',
            session: 'new',
            model: 'gpt-5.4',
            permission: { mode: 'auto' },
            inputRef: { sha256: 'i1', size: 1, mime: 'text/plain' },
            startedAtMs: 1000,
            endedAtMs: 6000,
            timing: { accumulatedActiveMs: 4000, activeSegmentStartedAtMs: null },
            usage: {
              inputTokens: 100,
              outputTokens: 50,
              totalTokens: 150,
              cacheReadTokens: 20,
              source: 'reported',
            },
          },
          {
            turnId: asTurnId('t2'),
            index: 2,
            origin: { kind: 'chat' },
            status: 'completed',
            session: 'resumed',
            model: 'o3',
            permission: { mode: 'auto' },
            inputRef: { sha256: 'i2', size: 1, mime: 'text/plain' },
            startedAtMs: 7000,
            endedAtMs: 10_000,
            timing: { accumulatedActiveMs: 3000, activeSegmentStartedAtMs: null },
            usage: { inputTokens: 200, outputTokens: 100, totalTokens: 300, source: 'reported' },
          },
        ],
      },
      {
        ...initialRunState,
        id: asRunId('r_cursor'),
        lastSeq: 2,
        origin: { kind: 'work', workId: asWorkId('w1'), nodeId: asNodeId('n1') },
        config: { ...initialRunState.config, engine: 'cursor', model: 'composer-2.5', workspaceId: wsB },
        turns: [
          {
            turnId: asTurnId('t3'),
            index: 1,
            origin: { kind: 'work', workId: asWorkId('w1'), nodeId: asNodeId('n1'), attempt: 1 },
            status: 'completed',
            session: 'new',
            model: 'default',
            permission: { mode: 'auto' },
            inputRef: { sha256: 'i3', size: 1, mime: 'text/plain' },
            startedAtMs: 2000,
            endedAtMs: 7000,
            timing: { accumulatedActiveMs: 5000, activeSegmentStartedAtMs: null },
            usage: { source: 'unreported' },
          },
        ],
      },
    ];

    const turnAgg = aggregateTurnsTokenUsage(runs[0]!.turns);
    expect(turnAgg).toEqual({
      inputTokens: 300,
      outputTokens: 150,
      totalTokens: 450,
      cacheReadTokens: 20,
      cacheWriteTokens: 0,
      turnCount: 2,
      reportedTurnCount: 2,
      unreportedTurnCount: 0,
      status: 'complete',
    });

    const stats = aggregateUsageStats(runs, { nowMs: 20_000 });
    expect(stats.totals.totalTokens).toBe(450);
    expect(stats.totals.activeDurationMs).toBe(12_000);
    expect(stats.totals.reportedTurnCount).toBe(2);
    expect(stats.totals.unreportedTurnCount).toBe(1);
    expect(stats.totals.usageStatus).toBe('partial');

    const codexEng = stats.byEngine.find((e) => e.engine === 'codex');
    expect(codexEng?.activeDurationMs).toBe(7000);
    expect(codexEng?.totalTokens).toBe(450);
    expect(codexEng?.models.map((m) => m.model).sort()).toEqual(['gpt-5.4', 'o3']);
    const modelDurationSum = codexEng!.models.reduce((acc, m) => acc + m.activeDurationMs, 0);
    expect(modelDurationSum).toBe(codexEng!.activeDurationMs);

    const cursorEng = stats.byEngine.find((e) => e.engine === 'cursor');
    expect(cursorEng?.usageStatus).toBe('unreported');
    expect(cursorEng?.unreportedTurnCount).toBe(1);
    expect(cursorEng?.models[0]?.model).toBe('composer-2.5'); // falls back from turn.model 'default' to run.config.model

    // Workspace & engine filtering
    const wsAStats = aggregateUsageStats(runs, { nowMs: 20_000, query: { workspaceId: wsA } });
    expect(wsAStats.byEngine).toHaveLength(1);
    expect(wsAStats.totals.turnCount).toBe(2);
    expect(wsAStats.totals.usageStatus).toBe('complete');

    // Time window filtering
    const windowed = aggregateUsageStats(runs, {
      nowMs: 20_000,
      query: { sinceMs: 5000, untilMs: 8000 },
    });
    expect(windowed.totals.turnCount).toBe(1);
    expect(windowed.byEngineModel[0]?.model).toBe('o3');
  });
});
