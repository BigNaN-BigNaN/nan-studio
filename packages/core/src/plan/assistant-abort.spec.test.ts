import type { IdKind, IdOf, PlanEvent, PlanState } from '@nan-studio/protocol';
import {
  asAgentId,
  asPlanId,
  asPlanNodeId,
  asWorkspaceId,
  makeAssistantNodeRunId,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import type { DecideContext } from '../kernel/decider.js';
import { type PlanEffect, type PlanInput, planDecider } from './decider.js';

function makeCtx(): DecideContext {
  let seq = 0;
  return {
    nowMs: 1000,
    newId: <K extends IdKind>(kind: K): IdOf<K> => `${kind}_${++seq}` as IdOf<K>,
  };
}

function applyPlan(
  state: PlanState,
  input: PlanInput,
  ctx: DecideContext,
): {
  readonly state: PlanState;
  readonly events: readonly import('@nan-studio/protocol').EventEnvelope<
    PlanEvent['type'],
    PlanEvent['payload']
  >[];
  readonly effects: readonly PlanEffect[];
} {
  const res = planDecider.decide(state, input, ctx);
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  let next = state;
  const effects: PlanEffect[] = [];
  for (const ev of res.value) {
    next = planDecider.evolve(next, ev);
    effects.push(...planDecider.react(next, ev));
  }
  return { state: next, events: res.value, effects };
}

describe('planDecider assistant.abort [PLAN-A08]', () => {
  function startDetached() {
    const ctx = makeCtx();
    const planId = asPlanId('p_detached');
    const created = applyPlan(
      planDecider.initial,
      {
        source: 'command',
        command: { type: 'plan.create', planId, scope: { kind: 'global' }, title: '测试', goal: '测试' },
      },
      ctx,
    );
    const { state } = applyPlan(
      created.state,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId,
          kind: 'planner',
          title: '规划任务',
          goal: '接力后合回',
          detached: true,
          draft: false,
        },
      },
      ctx,
    );
    const id = state.nodes.find((n) => n.kind === 'planner')!.id;
    const run = makeAssistantNodeRunId(planId, id);
    const requestSeq = state.assistantRequests![run]!.requestSeq;
    return { ctx, state, id, run, requestSeq, planId };
  }

  it('[PLAN-A08] stops an immediately started planner without returning to running or redispatching on restart', () => {
    const { ctx, state, id, run, requestSeq, planId } = startDetached();
    const stopping = applyPlan(
      state,
      { source: 'command', command: { type: 'assistant.abort', planId, anchorNodeId: id, requestSeq } },
      ctx,
    );
    const stopped = applyPlan(
      stopping.state,
      { source: 'signal', signal: { type: 'planner.aborted', anchorNodeId: id, requestSeq } },
      ctx,
    );
    expect(stopped.state.nodes.find((n) => n.id === id)?.status).toBe('cancelled');
    expect(stopped.state.assistantRequests?.[run]?.status).toBe('aborted');
    const recover = (s: PlanState) =>
      applyPlan(s, { source: 'signal', signal: { type: 'host.recovered' } }, ctx);
    const legacy = { ...stopped.state, nodes: state.nodes };
    for (const s of [state, stopping.state, legacy, stopped.state]) {
      const recovered = recover(s);
      expect(recovered.state.nodes.find((n) => n.id === id)?.status).toBe('cancelled');
      expect(recovered.effects).not.toContainEqual(expect.objectContaining({ kind: 'run_planner' }));
      expect(recover(recovered.state).events).toEqual([]);
    }
    const resumed = applyPlan(
      stopped.state,
      {
        source: 'command',
        command: { type: 'assistant.chat', planId, anchorNodeId: id, text: '继续', intent: 'task' },
      },
      ctx,
    );
    expect(resumed.state.nodes.find((n) => n.id === id)?.status).toBe('running');
    expect(resumed.effects.filter((e) => e.kind === 'run_planner')).toHaveLength(1);
  });

  it('[PLAN-A10] removes a legacy spinning card even when its request is already gone', () => {
    const { ctx, state, id, planId } = startDetached();
    const { assistantRequests: _requests, ...orphaned } = state;
    const result = applyPlan(
      orphaned,
      {
        source: 'command',
        command: { type: 'plan.branch_remove', planId, planNodeId: id },
      },
      ctx,
    );
    expect(result.events.map((e) => e.type)).toEqual(['plan.branch_removed']);
    expect(result.state.nodes).toEqual([]);
    expect(result.state.plannerProgressByAnchor).toBeUndefined();
    expect(result.effects).not.toContainEqual(expect.objectContaining({ kind: 'abort_assistant_planner' }));
  });

  it('[PLAN-A10] removes only the confirmed planner, cancels its turn and drops late signals', () => {
    const { ctx, state, id, run, requestSeq, planId } = startDetached();
    const other = applyPlan(
      state,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId,
          kind: 'planner',
          draft: false,
          title: '规划任务',
          goal: '另一项任务',
          detached: true,
        },
      },
      ctx,
    ).state;
    const command = {
      type: 'plan.branch_remove',
      planId,
      planNodeId: id,
      by: 'human',
      expectedSeq: other.lastSeq,
    } as const;
    const remove = (s: PlanState) => planDecider.decide(s, { source: 'command', command }, ctx);
    expect(remove(state)).toMatchObject({ ok: false, error: { code: 'STALE_VIEW' } });
    expect(
      planDecider.decide(other, { source: 'command', command: { ...command, by: 'assistant' } }, ctx).ok,
    ).toBe(false);
    const sibling = other.nodes.find((n) => n.id !== id)!;
    expect(
      remove({
        ...other,
        nodes: [other.nodes[0]!, { ...sibling, sourceRefs: { nodeIds: [id], materialIds: [] } }],
      }),
    ).toMatchObject({ ok: false, error: { code: 'INVALID_STATE_TRANSITION' } });
    expect(
      remove({
        ...other,
        nodes: [other.nodes[0]!, { ...sibling, plannerDraftOrigin: { anchorNodeId: id, requestSeq } }],
      }).ok,
    ).toBe(false);
    const deleted = applyPlan(other, { source: 'command', command }, ctx);
    expect(deleted.state.nodes).toEqual([sibling]);
    expect(deleted.state.assistantRequests?.[run]).toBeUndefined();
    expect(deleted.state.assistantRequests?.[makeAssistantNodeRunId(planId, sibling.id)]?.status).toBe(
      'running',
    );
    expect(deleted.state.plannerProgressByAnchor?.[id]).toBeUndefined();
    expect(deleted.effects.filter((e) => e.kind === 'abort_assistant_planner')).toEqual([
      expect.objectContaining({ anchorNodeId: id, requestSeq }),
    ]);
    for (const signal of [
      { type: 'planner.aborted', anchorNodeId: id, requestSeq },
      { type: 'planner.progress', anchorNodeId: id, requestSeq, progress: { kind: 'planning' } },
      {
        type: 'planner.proposed',
        anchorNodeId: id,
        requestSeq,
        proposal: {
          summary: '迟到',
          steps: [{ kind: 'propose_branch', title: '不要创建', goal: '不要创建' }],
        },
      },
    ] as const)
      expect(applyPlan(deleted.state, { source: 'signal', signal }, ctx).events).toEqual([]);
  });

  it('[PLAN-A08] tracks requestSeq per anchor, supports two-phase abort without cancelling plan/creating drafts, and drops late proposals', () => {
    const ctx = makeCtx();
    let s = applyPlan(
      planDecider.initial,
      {
        source: 'command',
        command: {
          type: 'plan.create',
          planId: asPlanId('p_abort_1'),
          scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws1') },
          title: 'Plan Abort Test',
          goal: 'Verify assistant.abort',
        },
      },
      ctx,
    ).state;

    const branchAdd = applyPlan(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          kind: 'planner',
          title: 'Planner Task',
          agentId: asAgentId('dev'),
          draft: false,
        },
      },
      ctx,
    );
    s = branchAdd.state;
    const plannerNode = s.nodes.find((n) => n.kind === 'planner')!;

    // 1. Send assistant.chat on root and on planner node independently
    const rootChat = applyPlan(
      s,
      {
        source: 'command',
        command: { type: 'assistant.chat', planId: s.id, text: 'Root plan question' },
      },
      ctx,
    );
    s = rootChat.state;
    const rootRunId = makeAssistantNodeRunId(s.id, undefined, undefined);
    const rootReqSeq = s.assistantRequests?.[rootRunId]?.requestSeq;
    expect(rootReqSeq).toBeGreaterThan(0);
    expect(s.assistantRequests?.[rootRunId]?.status).toBe('running');
    expect(rootChat.effects.some((e) => e.kind === 'run_planner' && e.requestSeq === rootReqSeq)).toBe(true);

    const plannerChat = applyPlan(
      s,
      {
        source: 'command',
        command: {
          type: 'assistant.chat',
          planId: s.id,
          anchorNodeId: plannerNode.id,
          text: 'Plan subtask',
          intent: 'task',
        },
      },
      ctx,
    );
    s = plannerChat.state;
    const plannerRunId = makeAssistantNodeRunId(s.id, plannerNode.id, undefined);
    const plannerReqSeq = s.assistantRequests?.[plannerRunId]?.requestSeq;
    expect(plannerReqSeq).toBeGreaterThan(rootReqSeq!);
    expect(s.nodes.find((n) => n.id === plannerNode.id)?.status).toBe('running');

    // 2. Invalid requestSeq or stale requestSeq is rejected
    const invalidSeq = planDecider.decide(
      s,
      {
        source: 'command',
        command: { type: 'assistant.abort', planId: s.id, requestSeq: 0 },
      },
      ctx,
    );
    expect(invalidSeq.ok).toBe(false);
    if (!invalidSeq.ok) expect(invalidSeq.error.code).toBe('INVALID_COMMAND_PAYLOAD');

    const staleSeq = planDecider.decide(
      s,
      {
        source: 'command',
        command: { type: 'assistant.abort', planId: s.id, requestSeq: rootReqSeq! + 999 },
      },
      ctx,
    );
    expect(staleSeq.ok).toBe(false);
    if (!staleSeq.ok) expect(staleSeq.error.code).toBe('INVALID_STATE_TRANSITION');

    // 3. Abort root assistant -> enters stopping without disturbing planner node request
    const rootAbortReq = applyPlan(
      s,
      {
        source: 'command',
        command: { type: 'assistant.abort', planId: s.id, requestSeq: rootReqSeq! },
      },
      ctx,
    );
    s = rootAbortReq.state;
    expect(s.assistantRequests?.[rootRunId]?.status).toBe('stopping');
    expect(s.assistantRequests?.[plannerRunId]?.status).toBe('running');
    expect(rootAbortReq.effects).toContainEqual({
      kind: 'abort_assistant_planner',
      planId: s.id,
      requestSeq: rootReqSeq!,
    });

    // Sending new root assistant.chat while stopping is rejected
    const chatWhileStopping = planDecider.decide(
      s,
      { source: 'command', command: { type: 'assistant.chat', planId: s.id, text: 'wait' } },
      ctx,
    );
    expect(chatWhileStopping.ok).toBe(false);
    if (!chatWhileStopping.ok) expect(chatWhileStopping.error.code).toBe('INVALID_STATE_TRANSITION');

    // Duplicate assistant.abort is idempotent
    const dupAbort = applyPlan(
      s,
      {
        source: 'command',
        command: { type: 'assistant.abort', planId: s.id, requestSeq: rootReqSeq! },
      },
      ctx,
    );
    expect(dupAbort.events).toEqual([]);

    // 4. Late planner.proposed arriving while stopping converts to plan.assistant_aborted and creates NO drafts
    const nodeCountBefore = s.nodes.length;
    const timelineLenBefore = s.timeline.length;
    const lateRootProposal = applyPlan(
      s,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          requestSeq: rootReqSeq!,
          proposal: {
            summary: 'Late proposal should be dropped',
            steps: [{ kind: 'propose_branch', title: 'Should Not Exist', goal: 'No' }],
          },
        },
      },
      ctx,
    );
    s = lateRootProposal.state;
    expect(lateRootProposal.events.map((e) => e.type)).toEqual(['plan.assistant_aborted']);
    expect(s.assistantRequests?.[rootRunId]?.status).toBe('aborted');
    expect(s.nodes.length).toBe(nodeCountBefore);
    expect(s.timeline.length).toBe(timelineLenBefore);
    expect(s.status).toBe('active');

    // Subsequent late proposal for aborted requestSeq is completely ignored
    const afterAborted = applyPlan(
      s,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          requestSeq: rootReqSeq!,
          proposal: {
            summary: 'Ignored',
            steps: [{ kind: 'reply', markdown: 'Ignored' }],
          },
        },
      },
      ctx,
    );
    expect(afterAborted.events).toEqual([]);

    // 5. Abort planner node -> planner.aborted restores planner node status from running back to pending
    s = applyPlan(
      s,
      {
        source: 'command',
        command: {
          type: 'assistant.abort',
          planId: s.id,
          anchorNodeId: plannerNode.id,
          requestSeq: plannerReqSeq!,
        },
      },
      ctx,
    ).state;
    s = applyPlan(
      s,
      {
        source: 'signal',
        signal: {
          type: 'planner.aborted',
          anchorNodeId: plannerNode.id,
          requestSeq: plannerReqSeq!,
          reason: 'user_stop',
        },
      },
      ctx,
    ).state;
    expect(s.assistantRequests?.[plannerRunId]?.status).toBe('aborted');
    expect(s.nodes.find((n) => n.id === plannerNode.id)?.status).toBe('pending');
    expect(s.nodes.length).toBe(nodeCountBefore);
    expect(s.status).toBe('active');

    // 6. Can continue chatting on root after abort
    const nextChat = applyPlan(
      s,
      {
        source: 'command',
        command: { type: 'assistant.chat', planId: s.id, text: 'Continue root chat' },
      },
      ctx,
    );
    s = nextChat.state;
    expect(s.assistantRequests?.[rootRunId]?.status).toBe('running');
  });

  it('[PLAN-A08] host.recovered marks inflight assistantRequests aborted and restores running planner nodes', () => {
    const ctx = makeCtx();
    let s = applyPlan(
      planDecider.initial,
      {
        source: 'command',
        command: {
          type: 'plan.create',
          planId: asPlanId('p_recover'),
          scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws1') },
          title: 'Recover',
          goal: 'Recover active assistant',
        },
      },
      ctx,
    ).state;
    s = applyPlan(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          kind: 'planner',
          title: 'P1',
          draft: false,
        },
      },
      ctx,
    ).state;
    const plannerId = asPlanNodeId(s.nodes.find((n) => n.kind === 'planner')!.id);
    s = applyPlan(
      s,
      {
        source: 'command',
        command: {
          type: 'assistant.chat',
          planId: s.id,
          anchorNodeId: plannerId,
          text: 'Plan',
          intent: 'task',
        },
      },
      ctx,
    ).state;
    expect(s.nodes.find((n) => n.id === plannerId)?.status).toBe('running');

    const rec = applyPlan(s, { source: 'signal', signal: { type: 'host.recovered' } }, ctx);
    s = rec.state;
    const runId = makeAssistantNodeRunId(s.id, plannerId, undefined);
    expect(s.assistantRequests?.[runId]?.status).toBe('aborted');
    expect(s.nodes.find((n) => n.id === plannerId)?.status).toBe('pending');
  });
});
