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
  });

  it('redirects on cwd_changed or engine_mismatch (AC-R2) and handles permission ask/decide', () => {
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
});
