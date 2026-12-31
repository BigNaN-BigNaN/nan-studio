import type { IdKind, IdOf, RunConfig, RunState } from '@nan-studio/protocol';
import {
  asAgentId,
  asNodeId,
  asPlanId,
  asPlanNodeId,
  asRequestId,
  asRunId,
  asTurnId,
  asWorkId,
  asWorkspaceId,
  getRunPlanId,
  isStandaloneChatRun,
  makeError,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import type { DecideContext } from '../kernel/decider.js';
import { type RunInput, runDecider } from './decider.js';

function makeCtx(): DecideContext {
  let i = 0;
  return {
    nowMs: 2000,
    newId: <K extends IdKind>(k: K): IdOf<K> => `${k}_${++i}` as IdOf<K>,
  };
}

function step(state: RunState, input: RunInput, ctx: DecideContext): RunState {
  const res = runDecider.decide(state, input, ctx);
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value.reduce((s, e) => runDecider.evolve(s, e), state);
}

const codexConfig: RunConfig = {
  engine: 'codex',
  cwd: '/repo',
  capabilities: {
    resume: true,
    permissionModes: ['read_only', 'auto'],
    toolFilter: 'none',
    systemPrompt: 'fold_into_prompt',
    images: 'via_file',
    mcp: 'via_assets_sync',
  },
};

describe('runDecider (T0)', () => {
  it('supports chat run.send allocating distinct turnIds and run.handoff (AC-C3, AC-C5)', () => {
    const ctx = makeCtx();
    let s = step(
      runDecider.initial,
      {
        source: 'command',
        command: {
          type: 'run.create',
          runId: asRunId('r1'),
          agentId: asAgentId('dev'),
          workspaceId: asWorkspaceId('ws1'),
          openConfig: codexConfig,
        },
      },
      ctx,
    );
    s = step(s, { source: 'command', command: { type: 'run.send', runId: s.id, text: 'hello' } }, ctx);
    const t1 = s.activeTurnId!;
    expect(t1).toBeTruthy();

    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'turn.outcome',
          turnId: t1,
          outcome: {
            kind: 'completed',
            finalText: 'done 1',
            sessionId: 'sess-1',
            transcript: { turnId: t1, parts: [] },
            logRef: { turnId: t1, runId: s.id, frameCount: 1, byteSize: 10 },
            transcriptRef: { sha256: 'abc', size: 10, mime: 'application/json' },
          },
        },
      },
      ctx,
    );

    s = step(s, { source: 'command', command: { type: 'run.send', runId: s.id, text: 'next' } }, ctx);
    const t2 = s.activeTurnId!;
    expect(t2).not.toBe(t1);
    expect(s.turns[1]?.session).toBe('resumed');

    // Handoff closes Run
    s = step(s, { source: 'command', command: { type: 'run.handoff', runId: s.id, note: 'take over' } }, ctx);
    expect(s.status).toBe('closed');
    // The reply in progress is stopped too, because a closed run has no stop button.
    expect(s.activeTurnId).toBeFalsy();
    expect(s.turns[1]?.status).toBe('aborted');
  });

  it('[WORK-W07] redirects on cwd_changed or engine_mismatch (AC-R2) and handles permission ask/decide', () => {
    const ctx = makeCtx();
    const s1 = step(
      runDecider.initial,
      {
        source: 'signal',
        signal: {
          type: 'turn.requested',
          targetRunId: asRunId('r_work'),
          turnId: asTurnId('t1'),
          title: 'Task',
          origin: { kind: 'work', workId: asWorkId('w1'), nodeId: asNodeId('n1'), attempt: 1 },
          runOrigin: { kind: 'work', workId: asWorkId('w1'), nodeId: asNodeId('n1') },
          open: codexConfig,
          model: 'gpt-5',
          permission: { mode: 'auto' },
          inputRef: { sha256: 'in1', size: 5, mime: 'text/plain' },
          mode: 'new',
          drive: {
            cwd: '/repo',
            engine: 'codex',
            model: 'gpt-5',
            prompt: 'go',
            permission: { mode: 'auto' },
            timeouts: { idleMs: 1000, hardMs: null },
            origin: { kind: 'work', workId: asWorkId('w1'), nodeId: asNodeId('n1') },
            studioAccess: [],
          },
        },
      },
      ctx,
    );
    // [WORK-G06] A preview must never become the work deliverable.
    const full = `${'交'.repeat(30000)}末尾验收条件`;
    const result = runDecider.decide(
      s1,
      {
        source: 'signal',
        signal: {
          type: 'turn.outcome',
          turnId: asTurnId('t1'),
          outcome: {
            kind: 'completed',
            finalText: full,
            transcript: { turnId: asTurnId('t1'), parts: [] },
            logRef: { turnId: asTurnId('t1'), runId: s1.id, frameCount: 1, byteSize: 5 },
            transcriptRef: { sha256: 'tr1', size: 5, mime: 'application/json' },
          },
        },
      },
      ctx,
    );
    if (!result.ok) throw new Error(result.error.message);
    const event = result.value.at(-1)!;
    const after = runDecider.evolve(s1, event);
    expect(after.turns[0]?.summary).toHaveLength(2000);
    expect(runDecider.react(after, event)).toContainEqual(
      expect.objectContaining({
        kind: 'report_outcome',
        outcome: expect.objectContaining({ finalText: full }),
      }),
    );
    const sDone = step(
      s1,
      {
        source: 'signal',
        signal: {
          type: 'turn.outcome',
          turnId: asTurnId('t1'),
          outcome: {
            kind: 'completed',
            finalText: 'ok',
            sessionId: 'sess-w',
            transcript: { turnId: asTurnId('t1'), parts: [] },
            logRef: { turnId: asTurnId('t1'), runId: s1.id, frameCount: 1, byteSize: 5 },
            transcriptRef: { sha256: 'tr1', size: 5, mime: 'application/json' },
          },
        },
      },
      ctx,
    );

    const switched = runDecider.decide(
      {
        ...sDone,
        config: {
          ...sDone.config,
          model: 'gpt-5',
          resolvedModelConfig: {
            engine: 'codex',
            target: { kind: 'model', id: 'gpt-5' },
            sources: {},
            fast: 'off',
          },
        },
      },
      {
        source: 'signal',
        signal: {
          type: 'turn.requested',
          turnId: asTurnId('t2'),
          title: 'Task',
          origin: { kind: 'work', workId: asWorkId('w1'), nodeId: asNodeId('n1'), attempt: 2 },
          runOrigin: { kind: 'work', workId: asWorkId('w1'), nodeId: asNodeId('n1') },
          open: { ...codexConfig, cwd: '/repo' },
          model: 'gpt-5',
          permission: { mode: 'auto' },
          inputRef: { sha256: 'in2', size: 5, mime: 'text/plain' },
          mode: 'continue',
          drive: {
            resolvedModelConfig: {
              engine: 'codex',
              target: { kind: 'model', id: 'gpt-5' },
              sources: {},
              fast: 'on',
            },
            cwd: '/repo',
            engine: 'codex',
            model: 'gpt-5',
            prompt: 'go2',
            permission: { mode: 'auto' },
            timeouts: { idleMs: 1000, hardMs: null },
            origin: { kind: 'work', workId: asWorkId('w1'), nodeId: asNodeId('n1') },
            studioAccess: [],
          },
        },
      },
      ctx,
    );
    expect(switched).toMatchObject({
      ok: true,
      value: [{ type: 'turn.redirected', payload: { reason: 'model_mismatch' } }],
    });
    const redirRes = runDecider.decide(
      sDone,
      {
        source: 'signal',
        signal: {
          type: 'turn.requested',
          turnId: asTurnId('t2'),
          title: 'Task',
          origin: { kind: 'work', workId: asWorkId('w1'), nodeId: asNodeId('n1'), attempt: 2 },
          runOrigin: { kind: 'work', workId: asWorkId('w1'), nodeId: asNodeId('n1') },
          open: { ...codexConfig, cwd: '/repo-worktree' },
          model: 'gpt-5',
          permission: { mode: 'auto' },
          inputRef: { sha256: 'in2', size: 5, mime: 'text/plain' },
          mode: 'continue',
          drive: {
            cwd: '/repo-worktree',
            engine: 'codex',
            model: 'gpt-5',
            prompt: 'go2',
            permission: { mode: 'auto' },
            timeouts: { idleMs: 1000, hardMs: null },
            origin: { kind: 'work', workId: asWorkId('w1'), nodeId: asNodeId('n1') },
            studioAccess: [],
          },
        },
      },
      ctx,
    );
    expect(redirRes.ok).toBe(true);
    if (redirRes.ok) {
      expect(redirRes.value[0]?.type).toBe('turn.redirected');
      expect((redirRes.value[0]?.payload as { reason: string } | undefined)?.reason).toBe('cwd_changed');
    }

    // Permission ask -> decide
    const sActive = step(
      sDone,
      { source: 'command', command: { type: 'run.send', runId: sDone.id, text: 'edit' } },
      ctx,
    );
    const activeTurn = sActive.activeTurnId!;
    const sAsked = step(
      sActive,
      {
        source: 'signal',
        signal: {
          type: 'permission.asked',
          turnId: activeTurn,
          request: { requestId: asRequestId('req1'), tool: 'bash', category: 'shell', summary: 'rm -rf' },
        },
      },
      ctx,
    );
    expect(sAsked.status).toBe('awaiting_permission');
    const sDecided = step(
      sAsked,
      {
        source: 'command',
        command: {
          type: 'permission.decide',
          runId: sAsked.id,
          requestId: asRequestId('req1'),
          decision: 'deny',
        },
      },
      ctx,
    );
    expect(sDecided.status).toBe('running');

    // run.update_meta: supports title, pin, tags (including on closed run) and preserves updatedAtMs
    const closed = step(
      sDecided,
      { source: 'command', command: { type: 'run.close', runId: sDecided.id } },
      ctx,
    );
    const prevUpdatedAt = closed.updatedAtMs;
    const renamed = step(
      closed,
      {
        source: 'command',
        command: {
          type: 'run.update_meta',
          runId: closed.id,
          title: '  Renamed   Chat  ',
          pinned: true,
          tags: ['排查', ' 排查 ', '发布'],
        },
      },
      { ...ctx, nowMs: prevUpdatedAt + 5000 },
    );
    expect(renamed.title).toBe('Renamed Chat');
    expect(renamed.pinned).toBe(true);
    expect(renamed.pinnedAtMs).toBe(prevUpdatedAt + 5000);
    expect(renamed.tags).toEqual(['排查', '发布']);
    expect(renamed.updatedAtMs).toBe(prevUpdatedAt);

    const emptyTitle = runDecider.decide(
      renamed,
      { source: 'command', command: { type: 'run.update_meta', runId: renamed.id, title: '   ' } },
      ctx,
    );
    expect(emptyTitle.ok).toBe(false);
    if (!emptyTitle.ok) expect(emptyTitle.error.code).toBe('INVALID_COMMAND_PAYLOAD');

    const unpinned = step(
      renamed,
      { source: 'command', command: { type: 'run.update_meta', runId: renamed.id, pinned: false } },
      ctx,
    );
    expect(unpinned.pinned).toBe(false);
    expect(unpinned.pinnedAtMs).toBeUndefined();
  });

  it('[WEB-N02] [PLAN-C01] persists planId and planNodeId on plan-owned chat runs and turns', () => {
    const ctx = makeCtx();
    const planId = asPlanId('plan_chat_1');
    const planNodeId = asPlanNodeId('node_run_1');

    let planRun = step(
      runDecider.initial,
      {
        source: 'command',
        command: {
          type: 'run.create',
          runId: asRunId('r_plan_chat'),
          agentId: asAgentId('dev'),
          workspaceId: asWorkspaceId('ws1'),
          planId,
          planNodeId,
          openConfig: codexConfig,
        },
      },
      ctx,
    );
    expect(planRun.origin).toEqual({
      kind: 'chat',
      agentId: asAgentId('dev'),
      workspaceId: asWorkspaceId('ws1'),
      planId,
      planNodeId,
    });
    expect(getRunPlanId(planRun)).toBe(planId);
    expect(isStandaloneChatRun(planRun)).toBe(false);

    planRun = step(
      planRun,
      { source: 'command', command: { type: 'run.send', runId: planRun.id, text: '执行节点对话' } },
      ctx,
    );
    expect(planRun.turns[0]?.origin).toEqual({
      kind: 'chat',
      planId,
      planNodeId,
    });

    const standaloneRun = step(
      runDecider.initial,
      {
        source: 'command',
        command: {
          type: 'run.create',
          runId: asRunId('r_standalone_chat'),
          agentId: asAgentId('dev'),
          workspaceId: asWorkspaceId('ws1'),
          openConfig: codexConfig,
        },
      },
      ctx,
    );
    expect(getRunPlanId(standaloneRun)).toBeUndefined();
    expect(isStandaloneChatRun(standaloneRun)).toBe(true);
  });

  it('[CHAT-T07] supports two-phase stop, preserves partial outputs/sessionId, rejects stale targets/approvals, and prevents late completion races', () => {
    const ctx = makeCtx();
    let s = step(
      runDecider.initial,
      {
        source: 'command',
        command: {
          type: 'run.create',
          runId: asRunId('r_stop'),
          agentId: asAgentId('dev'),
          workspaceId: asWorkspaceId('ws1'),
          openConfig: codexConfig,
        },
      },
      ctx,
    );

    // 1. Start turn 1 and move into awaiting_permission
    s = step(s, { source: 'command', command: { type: 'run.send', runId: s.id, text: 'run tool' } }, ctx);
    const t1 = s.activeTurnId!;
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'permission.asked',
          turnId: t1,
          request: {
            requestId: asRequestId('req_1'),
            tool: 'write_file',
            category: 'edit',
            summary: 'edit a.ts',
          },
        },
      },
      ctx,
    );
    expect(s.status).toBe('awaiting_permission');

    // 2. Abort turn 1 -> transitions to stopping (not idle), clears pendingPermission
    const abortRes1 = runDecider.decide(
      s,
      { source: 'command', command: { type: 'run.abort', runId: s.id, turnId: t1, reason: '用户停止' } },
      ctx,
    );
    expect(abortRes1.ok).toBe(true);
    if (!abortRes1.ok) return;
    expect(abortRes1.value.map((e) => e.type)).toEqual(['turn.abort_requested']);
    const abortEffects = runDecider.react(runDecider.evolve(s, abortRes1.value[0]!), abortRes1.value[0]!);
    expect(abortEffects).toEqual([{ kind: 'abort_drive', turnId: t1, reason: '用户停止' }]);
    s = runDecider.evolve(s, abortRes1.value[0]!);
    expect(s.status).toBe('stopping');
    expect(s.activeTurnId).toBe(t1);
    expect(s.pendingPermission).toBeNull();
    expect(s.turns[0]?.status).toBe('stopping');

    // 3. Stale permission.decide, send while stopping, and duplicate abort are handled properly
    const stalePerm = runDecider.decide(
      s,
      {
        source: 'command',
        command: {
          type: 'permission.decide',
          runId: s.id,
          requestId: asRequestId('req_1'),
          decision: 'allow',
        },
      },
      ctx,
    );
    expect(stalePerm.ok).toBe(false);
    if (!stalePerm.ok) expect(stalePerm.error.code).toBe('INVALID_STATE_TRANSITION');

    const sendWhileStopping = runDecider.decide(
      s,
      { source: 'command', command: { type: 'run.send', runId: s.id, text: 'too early' } },
      ctx,
    );
    expect(sendWhileStopping.ok).toBe(false);
    if (!sendWhileStopping.ok) expect(sendWhileStopping.error.code).toBe('INVALID_STATE_TRANSITION');

    const dupAbort = runDecider.decide(
      s,
      { source: 'command', command: { type: 'run.abort', runId: s.id, turnId: t1 } },
      ctx,
    );
    expect(dupAbort.ok).toBe(true);
    if (dupAbort.ok) expect(dupAbort.value).toEqual([]);

    // 4. Late completed outcome after stop must emit turn.aborted (never turn.completed) and keep session/refs/usage
    const lateComplete = runDecider.decide(
      s,
      {
        source: 'signal',
        signal: {
          type: 'turn.outcome',
          turnId: t1,
          outcome: {
            kind: 'completed',
            finalText: 'partial output before stop',
            sessionId: 'sess-stop-1',
            usage: { inputTokens: 12, outputTokens: 5, totalTokens: 17, source: 'reported' },
            transcript: { turnId: t1, parts: [{ kind: 'text', text: 'partial output before stop' }] },
            logRef: { turnId: t1, runId: s.id, frameCount: 2, byteSize: 42 },
            transcriptRef: { sha256: 'tr_stop_1', size: 30, mime: 'application/json' },
          },
        },
      },
      ctx,
    );
    expect(lateComplete.ok).toBe(true);
    if (!lateComplete.ok) return;
    expect(lateComplete.value.map((e) => e.type)).toEqual(['run.session_bound', 'turn.aborted']);
    for (const ev of lateComplete.value) {
      s = runDecider.evolve(s, ev);
    }
    expect(s.status).toBe('idle');
    expect(s.activeTurnId).toBeNull();
    expect(s.sessionId).toBe('sess-stop-1');
    expect(s.turns[0]?.status).toBe('aborted');
    expect(s.turns[0]?.abortCause).toBe('user_stop');
    expect(s.turns[0]?.logRef?.frameCount).toBe(2);
    expect(s.turns[0]?.transcriptRef?.sha256).toBe('tr_stop_1');
    expect(s.turns[0]?.usage?.totalTokens).toBe(17);

    // 5. Idempotent abort on already-aborted turnId returns empty ok; follow-up turn starts & stale turnId is rejected
    const abortedDup = runDecider.decide(
      s,
      { source: 'command', command: { type: 'run.abort', runId: s.id, turnId: t1 } },
      ctx,
    );
    expect(abortedDup.ok).toBe(true);
    if (abortedDup.ok) expect(abortedDup.value).toEqual([]);

    s = step(s, { source: 'command', command: { type: 'run.send', runId: s.id, text: 'continue' } }, ctx);
    const t2 = s.activeTurnId!;
    expect(t2).not.toBe(t1);
    expect(s.turns[1]?.session).toBe('resumed');

    // Stopping with t1 when t2 is active must NOT touch t2 (Wait: t1 is aborted so t1 returns ok([]) or error? Since t1 is already aborted, try a non-existent or completed turnId!)
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'turn.outcome',
          turnId: t2,
          outcome: {
            kind: 'completed',
            finalText: 'done t2',
            transcript: { turnId: t2, parts: [] },
            logRef: { turnId: t2, runId: s.id, frameCount: 1, byteSize: 10 },
            transcriptRef: { sha256: 'tr_2', size: 10, mime: 'application/json' },
          },
        },
      },
      ctx,
    );
    // Aborting an already-completed turnId t2 must fail with INVALID_STATE_TRANSITION
    const abortCompleted = runDecider.decide(
      s,
      { source: 'command', command: { type: 'run.abort', runId: s.id, turnId: t2 } },
      ctx,
    );
    expect(abortCompleted.ok).toBe(false);
    if (!abortCompleted.ok) expect(abortCompleted.error.code).toBe('INVALID_STATE_TRANSITION');
  });

  it('[PLAN-B18] work-origin turn.aborted reports outcome back to work decider with cause and logRef', () => {
    const ctx = makeCtx();
    let s = step(
      runDecider.initial,
      {
        source: 'signal',
        signal: {
          type: 'turn.requested',
          targetRunId: asRunId('r_work_stop'),
          turnId: asTurnId('t_w1'),
          title: 'Work Task',
          origin: { kind: 'work', workId: asWorkId('w1'), nodeId: asNodeId('impl'), attempt: 1 },
          runOrigin: { kind: 'work', workId: asWorkId('w1'), nodeId: asNodeId('impl') },
          open: codexConfig,
          model: 'gpt-5',
          permission: { mode: 'auto' },
          inputRef: { sha256: 'in1', size: 5, mime: 'text/plain' },
          mode: 'new',
          drive: {
            cwd: '/repo',
            engine: 'codex',
            model: 'gpt-5',
            prompt: 'go',
            permission: { mode: 'auto' },
            timeouts: { idleMs: 1000, hardMs: null },
            origin: { kind: 'work', workId: asWorkId('w1'), nodeId: asNodeId('impl') },
            studioAccess: [],
          },
        },
      },
      ctx,
    );
    s = step(
      s,
      { source: 'command', command: { type: 'run.abort', runId: s.id, turnId: asTurnId('t_w1') } },
      ctx,
    );
    const outRes = runDecider.decide(
      s,
      {
        source: 'signal',
        signal: {
          type: 'turn.outcome',
          turnId: asTurnId('t_w1'),
          outcome: {
            kind: 'aborted',
            sessionId: 'w-sess-1',
            logRef: { turnId: asTurnId('t_w1'), runId: s.id, frameCount: 3, byteSize: 30 },
            transcriptRef: { sha256: 'tr_w1', size: 20, mime: 'application/json' },
          },
        },
      },
      ctx,
    );
    expect(outRes.ok).toBe(true);
    if (!outRes.ok) return;
    let after = s;
    const effects = outRes.value.flatMap((ev) => {
      after = runDecider.evolve(after, ev);
      return runDecider.react(after, ev);
    });
    expect(effects).toContainEqual(
      expect.objectContaining({
        kind: 'report_outcome',
        origin: { kind: 'work', workId: asWorkId('w1'), nodeId: asNodeId('impl'), attempt: 1 },
        turnId: asTurnId('t_w1'),
        runId: s.id,
        outcome: expect.objectContaining({
          kind: 'aborted',
          cause: 'user_stop',
          logRef: { turnId: asTurnId('t_w1'), runId: s.id, frameCount: 3, byteSize: 30 },
        }),
      }),
    );
  });

  it('[CHAT-T07] preserves observable persistence/kill failure during stopping instead of masking as turn.aborted', () => {
    const ctx = makeCtx();
    let s = step(
      runDecider.initial,
      {
        source: 'command',
        command: {
          type: 'run.create',
          runId: asRunId('r_persist_fail'),
          agentId: asAgentId('dev'),
          workspaceId: asWorkspaceId('ws1'),
          title: 'Persist Fail',
          openConfig: codexConfig,
        },
      },
      ctx,
    );
    s = step(s, { source: 'command', command: { type: 'run.send', runId: s.id, text: 'hello' } }, ctx);
    const tId = s.activeTurnId!;
    s = step(s, { source: 'command', command: { type: 'run.abort', runId: s.id, turnId: tId } }, ctx);
    expect(s.status).toBe('stopping');

    const failLogRef = { turnId: tId, runId: s.id, frameCount: 2, byteSize: 12 };
    const failErr = makeError('STORE_UNAVAILABLE', '保存对话正文失败：disk full', {
      stage: 'transcript_put',
    });
    const outRes = runDecider.decide(
      s,
      {
        source: 'signal',
        signal: {
          type: 'turn.outcome',
          turnId: tId,
          outcome: {
            kind: 'failed',
            error: failErr,
            sessionId: 'sess_keep',
            logRef: failLogRef,
            preserveFailureDuringStop: true,
          },
        },
      },
      ctx,
    );
    expect(outRes.ok).toBe(true);
    if (!outRes.ok) return;

    let after = s;
    for (const ev of outRes.value) {
      after = runDecider.evolve(after, ev);
    }
    expect(after.status).toBe('idle');
    expect(after.sessionId).toBe('sess_keep');
    const failedTurn = after.turns[0];
    expect(failedTurn?.status).toBe('failed');
    if (failedTurn?.status === 'failed') {
      expect(failedTurn.error?.code).toBe('STORE_UNAVAILABLE');
      expect(failedTurn.logRef).toEqual(failLogRef);
    }
  });

  it('[CHAT-T05] remembers an approval for the same tool only, within the chosen turn or conversation', () => {
    const ctx = makeCtx();
    const ask = (s: RunState, id: string, tool: string) =>
      step(
        s,
        {
          source: 'signal',
          signal: {
            type: 'permission.asked',
            turnId: s.activeTurnId!,
            request: { requestId: asRequestId(id), tool, category: 'shell', summary: tool },
          },
        },
        ctx,
      );
    const allow = (s: RunState, id: string, remember?: 'turn' | 'run') =>
      step(
        s,
        {
          source: 'command',
          command: {
            type: 'permission.decide',
            runId: s.id,
            requestId: asRequestId(id),
            decision: 'allow',
            ...(remember ? { remember } : {}),
          },
        },
        ctx,
      );
    let s = step(
      runDecider.initial,
      {
        source: 'command',
        command: {
          type: 'run.create',
          runId: asRunId('r_grant'),
          agentId: asAgentId('dev'),
          workspaceId: asWorkspaceId('ws1'),
          openConfig: codexConfig,
        },
      },
      ctx,
    );
    s = step(s, { source: 'command', command: { type: 'run.send', runId: s.id, text: 'x' } }, ctx);
    s = ask(allow(ask(s, '1', 'a'), '1'), '2', 'a');
    expect(s.status).toBe('awaiting_permission');
    s = ask(allow(s, '2', 'run'), '3', 'a');
    expect(s.status).toBe('running');
    s = ask(s, '4', 'b');
    expect(s.status).toBe('awaiting_permission');
    s = ask(allow(s, '4', 'turn'), '5', 'b');
    expect(s.status).toBe('running');
    expect(
      ask({ ...s, turns: s.turns, permissionGrants: s.permissionGrants!.filter((g) => !g.turnId) }, '6', 'b')
        .status,
    ).toBe('awaiting_permission');
  });
});
