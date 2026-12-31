import type { Attachment, IdKind, IdOf, PlanEvent, PlanNode, PlanState } from '@nan-studio/protocol';
import {
  asAgentId,
  asFederatedNodeId,
  asPlanId,
  asPlanNodeId,
  asRunId,
  asWorkId,
  asWorkspaceId,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import type { DecideContext } from '../kernel/decider.js';
import { type PlanEffect, type PlanInput, planDecider } from './decider.js';

function makeCtx(): DecideContext {
  let i = 0;
  return {
    nowMs: 5000,
    newId: <K extends IdKind>(k: K): IdOf<K> => `${k}_${++i}` as IdOf<K>,
  };
}

// Replay the historical creation payload for tests that exercise root-specific behavior.
function replayLegacyCreation(state: PlanState, event: Parameters<typeof planDecider.evolve>[1]) {
  return planDecider.evolve(
    state,
    event.type === 'plan.created'
      ? {
          ...event,
          payload: {
            ...(event.payload as Extract<PlanEvent, { type: 'plan.created' }>['payload']),
            rootNodeId: asPlanNodeId('legacy-root'),
          },
        }
      : event,
  );
}

function step(
  state: PlanState,
  input: PlanInput,
  ctx: DecideContext,
  evolve = planDecider.evolve,
): PlanState {
  const res = planDecider.decide(state, input, ctx);
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.value.reduce(evolve, state);
}

describe('planDecider topological tree & latches (T0)', () => {
  it('[CMD-O05] [CMD-O08] keeps draft proposals staged and rechecks readiness once after pause and recovery', () => {
    const ctx = makeCtx();
    const planId = asPlanId('drafts');
    let s = step(
      planDecider.initial,
      {
        source: 'command',
        command: {
          type: 'plan.create',
          scope: { kind: 'global' },
          title: '演示',
          goal: '演示',
          planId,
          branchAssist: 'auto',
        },
      },
      ctx,
    );
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          proposal: {
            draftOnly: true,
            summary: '草稿',
            steps: [
              { kind: 'propose_branch', tempId: 'a', title: '编写报告', goal: '编写报告' },
              {
                kind: 'propose_branch',
                tempId: 'b',
                title: '评审报告',
                goal: '评审报告',
                parentNodeId: asPlanNodeId('a'),
                sourceRefs: { nodeIds: [asPlanNodeId('a')], materialIds: [] },
              },
            ],
          },
        },
      },
      ctx,
    );
    expect(s.nodes).toHaveLength(2);
    expect(s.nodes.every((n) => n.draft && !n.dispatchKey)).toBe(true);
    expect(s.nodes[1]?.sourceRefs?.nodeIds).toEqual([s.nodes[0]!.id]);
    expect(s.edges[0]?.from).toBe(s.nodes[0]!.id);
    s = step(s, { source: 'command', command: { type: 'plan.pause', planId } }, ctx);
    s = step(s, { source: 'command', command: { type: 'plan.branch_confirm', planId } }, ctx);
    s = step(s, { source: 'signal', signal: { type: 'host.recovered' } }, ctx);
    expect(s.nodes.some((n) => n.dispatchKey)).toBe(false);
    s = step(s, { source: 'command', command: { type: 'plan.resume', planId } }, ctx);
    expect(s.nodes.filter((n) => n.dispatchKey)).toHaveLength(1);
    const again = step(s, { source: 'command', command: { type: 'plan.resume', planId } }, ctx);
    expect(again.lastSeq).toBe(s.lastSeq);
  });
  it('stores draft gray cards as events (A6), defaults isolation to parallel (A7), and confirms into spawn_work', () => {
    const ctx = makeCtx();
    let s = step(
      planDecider.initial,
      {
        source: 'command',
        command: {
          type: 'plan.create',
          planId: asPlanId('c1'),
          scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws1') },
          title: 'Big Feature',
          goal: 'Ship multi-branch feature',
          defaultNodeId: asFederatedNodeId('node-a'),
        },
      },
      ctx,
    );
    expect(s.canvasIsolation).toBe('parallel');
    expect(s.branchAssist).toBe('propose');
    expect(s.joinAssist).toBe('propose');

    // Add 2 draft gray cards
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          kind: 'work',
          title: 'Backend API',
          agentId: asAgentId('developer'),
        },
      },
      ctx,
    );
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          kind: 'work',
          title: 'Frontend UI',
          agentId: asAgentId('developer'),
        },
      },
      ctx,
    );
    const workBranches = s.nodes.filter((n) => n.kind === 'work');
    expect(workBranches).toHaveLength(2);
    expect(workBranches.every((b) => b.draft && b.nodeId === 'node-a')).toBe(true);

    // Join references both branches
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.join_add',
          planId: s.id,
          title: 'Integrate',
          dependsOn: workBranches.map((b) => b.id),
          integrateNodeId: asFederatedNodeId('node-b'),
        },
      },
      ctx,
    );

    // Latch: cannot remove branch still referenced by Join
    const rmBlocked = planDecider.decide(
      s,
      {
        source: 'command',
        command: { type: 'plan.branch_remove', planId: s.id, planNodeId: workBranches[0]!.id },
      },
      ctx,
    );
    expect(rmBlocked.ok).toBe(false);
    if (!rmBlocked.ok) expect(rmBlocked.error.code).toBe('PLAN_BRANCH_REFERENCED');

    // Confirm drafts emits spawn_work with nodeId
    const confRes = planDecider.decide(
      s,
      { source: 'command', command: { type: 'plan.branch_confirm', planId: s.id } },
      ctx,
    );
    expect(confRes.ok).toBe(true);
    if (!confRes.ok) return;
    let next = s;
    const spawnEffects = confRes.value.flatMap((ev) => {
      next = planDecider.evolve(next, ev);
      return planDecider.react(next, ev);
    });
    expect(spawnEffects.filter((e) => e.kind === 'spawn_work')).toHaveLength(2);
  });

  it('enforces assist switches, workspace scope (AC-S4), never silent land (AC-S5), isolation latches, and wait rehydrate (AC-S2)', () => {
    const ctx = makeCtx();
    let s = step(
      planDecider.initial,
      {
        source: 'command',
        command: {
          type: 'plan.create',
          planId: asPlanId('c2'),
          scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws1') },
          title: 'Scoped',
          goal: 'G',
        },
      },
      ctx,
      replayLegacyCreation,
    );

    // Cross-workspace branch forbidden
    const cross = planDecider.decide(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          kind: 'work',
          title: 'Escape',
          workspaceId: asWorkspaceId('ws_other'),
        },
      },
      ctx,
    );
    expect(cross.ok).toBe(false);

    // Isolation switch latches
    const redSwitch = planDecider.decide(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.set_isolation',
          planId: s.id,
          isolation: 'shared',
          hasDirtyOrLanding: 'landing_or_conflict',
        },
      },
      ctx,
    );
    expect(redSwitch.ok).toBe(false);
    if (!redSwitch.ok) expect(redSwitch.error.code).toBe('ISOLATION_SWITCH_BLOCKED');

    const yellowBlocked = planDecider.decide(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.set_isolation',
          planId: s.id,
          isolation: 'shared',
          hasDirtyOrLanding: 'dirty_unlanded',
        },
      },
      ctx,
    );
    expect(yellowBlocked.ok).toBe(false);

    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.set_isolation',
          planId: s.id,
          isolation: 'shared',
          hasDirtyOrLanding: 'dirty_unlanded',
          confirmDiscard: true,
        },
      },
      ctx,
    );
    expect(s.canvasIsolation).toBe('shared');

    // Armed wait survives rehydrate & emits schedule_wake
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          kind: 'wait',
          title: 'Art delivery',
          draft: false,
          wakeAtMs: 99999,
        },
      },
      ctx,
    );
    const rehydrateEffects = planDecider.rehydrate?.(s) ?? [];
    expect(rehydrateEffects.some((e) => e.kind === 'schedule_wake' && e.atMs === 99999)).toBe(true);

    // Planner proposing suggest_land + cross-workspace spawn_work does NOT land or spawn cross-workspace
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          proposal: {
            summary: 'plan',
            steps: [
              { kind: 'suggest_land', leaseId: 'l1' as never },
              {
                kind: 'spawn_work',
                source: { kind: 'inline', profile: 'linear' },
                title: 'Forbidden',
                goal: 'G',
                workspaceId: asWorkspaceId('ws_other'),
              },
            ],
          },
        },
      },
      ctx,
    );
    expect(s.nodes.some((n) => n.title === 'Forbidden')).toBe(false);

    // Handoff claim
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.claim_handoff',
          planId: s.id,
          runId: asRunId('r1'),
          draftWorkId: asWorkId('w_draft'),
          title: 'From chat',
        },
      },
      ctx,
    );
    expect(s.workIds).toContain(asWorkId('w_draft'));
    expect(s.edges).toContainEqual(
      expect.objectContaining({
        from: asPlanNodeId('legacy-root'),
        to: s.nodes.find((n) => n.kind === 'work' && n.workId === asWorkId('w_draft'))?.id,
      }),
    );
  });

  it('forbids assistant branch_remove and join_remove by default while allowing human removal (B2) and enforces mutually exclusive work unfold (M5)', () => {
    const ctx = makeCtx();
    let s = step(
      planDecider.initial,
      {
        source: 'command',
        command: {
          type: 'plan.create',
          planId: asPlanId('c_b2'),
          scope: { kind: 'global' },
          title: 'Removal & Fold Test',
          goal: 'Verify B2 and M5',
        },
      },
      ctx,
    );

    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.branch_add', planId: s.id, kind: 'work', title: 'Branch A', draft: true },
      },
      ctx,
    );
    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.branch_add', planId: s.id, kind: 'work', title: 'Branch B', draft: true },
      },
      ctx,
    );
    const workNodes = s.nodes.filter((n) => n.kind === 'work');
    expect(workNodes).toHaveLength(2);
    const branchA = workNodes[0]!;
    const branchB = workNodes[1]!;

    const findWork = (st: PlanState, id: string) =>
      st.nodes.find((n): n is Extract<PlanNode, { kind: 'work' }> => n.id === id && n.kind === 'work');

    // Unfolding A then unfolding B keeps both unfolded; folding A leaves B unfolded
    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.branch_patch', planId: s.id, planNodeId: branchA.id, folded: false },
      },
      ctx,
    );
    expect(findWork(s, branchA.id)?.folded).toBe(false);

    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.branch_patch', planId: s.id, planNodeId: branchB.id, folded: false },
      },
      ctx,
    );
    expect(findWork(s, branchA.id)?.folded).toBe(false);
    expect(findWork(s, branchB.id)?.folded).toBe(false);

    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.branch_patch', planId: s.id, planNodeId: branchA.id, folded: true },
      },
      ctx,
    );
    expect(findWork(s, branchA.id)?.folded).toBe(true);
    expect(findWork(s, branchB.id)?.folded).toBe(false);

    // Add join on branchA
    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.join_add', planId: s.id, title: 'Join A', dependsOn: [branchA.id] },
      },
      ctx,
    );
    const joinNode = s.nodes.find((n) => n.kind === 'join')!;

    // B2: assistant remove join -> FORBIDDEN
    const assistantJoinRm = planDecider.decide(
      s,
      {
        source: 'command',
        command: { type: 'plan.join_remove', planId: s.id, planNodeId: joinNode.id, by: 'assistant' },
      },
      ctx,
    );
    expect(assistantJoinRm.ok).toBe(false);
    if (!assistantJoinRm.ok) expect(assistantJoinRm.error.code).toBe('FORBIDDEN');

    // B2: assistant remove branch -> FORBIDDEN
    const assistantBranchRm = planDecider.decide(
      s,
      {
        source: 'command',
        command: { type: 'plan.branch_remove', planId: s.id, planNodeId: branchB.id, by: 'assistant' },
      },
      ctx,
    );
    expect(assistantBranchRm.ok).toBe(false);
    if (!assistantBranchRm.ok) expect(assistantBranchRm.error.code).toBe('FORBIDDEN');

    // B2: human remove join & unreferenced branch -> succeeds
    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.join_remove', planId: s.id, planNodeId: joinNode.id, by: 'human' },
      },
      ctx,
    );
    expect(s.nodes.some((n) => n.id === joinNode.id)).toBe(false);

    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.branch_remove', planId: s.id, planNodeId: branchB.id },
      },
      ctx,
    );
    expect(s.nodes.some((n) => n.id === branchB.id)).toBe(false);
  });

  it('stores workTypeId + execution settings on plan.create, enforces latches and forbids assistant on plan.set_settings, and syncs legacy fields', () => {
    const ctx = makeCtx();
    let s = step(
      planDecider.initial,
      {
        source: 'command',
        command: {
          type: 'plan.create',
          planId: asPlanId('c_settings'),
          scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws1') },
          title: 'Bugfix Plan',
          goal: 'Fix crash',
          workTypeId: 'bugfix',
          settings: {
            isolation: 'shared',
            lockPolicy: 'strict',
            requiredLocks: ['build'],
            landingMode: 'merge_local',
            gatePolicy: 'required',
            branchAssist: 'propose',
            joinAssist: 'off',
            autoConfirmDrafts: false,
            extraFacets: { severity: 'p0' },
          },
        },
      },
      ctx,
    );

    expect(s.workTypeId).toBe('bugfix');
    expect(s.canvasIsolation).toBe('shared');
    expect(s.branchAssist).toBe('propose');
    expect(s.joinAssist).toBe('off');
    expect(s.settings.lockPolicy).toBe('strict');
    expect(s.settings.requiredLocks).toEqual(['build']);
    expect(s.settings.extraFacets).toEqual({ severity: 'p0' });

    // Assistant cannot mutate execution settings directly
    const byAssistant = planDecider.decide(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.set_settings',
          planId: s.id,
          settings: { lockPolicy: 'none' },
          by: 'assistant',
        },
      },
      ctx,
    );
    expect(byAssistant.ok).toBe(false);
    if (!byAssistant.ok) expect(byAssistant.error.code).toBe('FORBIDDEN');

    // Isolation switch through plan.set_settings respects latch
    const blockedIso = planDecider.decide(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.set_settings',
          planId: s.id,
          settings: { isolation: 'direct' },
          hasDirtyOrLanding: 'landing_or_conflict',
        },
      },
      ctx,
    );
    expect(blockedIso.ok).toBe(false);
    if (!blockedIso.ok) expect(blockedIso.error.code).toBe('ISOLATION_SWITCH_BLOCKED');

    // Valid settings update syncs canvasIsolation / branchAssist / joinAssist and appends timeline
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.set_settings',
          planId: s.id,
          workTypeId: 'doc-design',
          settings: {
            isolation: 'direct',
            lockPolicy: 'none',
            requiredLocks: [],
            gatePolicy: 'optional',
            branchAssist: 'auto',
            joinAssist: 'propose',
            extraFacets: { audience: 'internal' },
          },
        },
      },
      ctx,
    );

    expect(s.workTypeId).toBe('doc-design');
    expect(s.canvasIsolation).toBe('direct');
    expect(s.branchAssist).toBe('auto');
    expect(s.joinAssist).toBe('propose');
    expect(s.settings.gatePolicy).toBe('optional');
    expect(s.settings.extraFacets).toEqual({ audience: 'internal' });
    expect(s.timeline.some((t) => t.kind === 'settings_changed' && t.workTypeId === 'doc-design')).toBe(true);
    expect(s.timeline.some((t) => t.kind === 'isolation_changed' && t.to === 'direct')).toBe(true);

    // Gate policy optional defaults includeGate to false on newly added branch unless overridden
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          kind: 'work',
          title: 'Write Doc',
        },
      },
      ctx,
    );
    const added = s.nodes.find((n) => n.kind === 'work');
    expect(added?.includeGate).toBe(false);
  });

  it('cascade-removes dashed draft subtrees, cleans waits/blocks, and respects Join latch unless detachFromJoins', () => {
    const ctx = makeCtx();
    let s = step(
      planDecider.initial,
      {
        source: 'command',
        command: {
          type: 'plan.create',
          planId: asPlanId('c_cascade'),
          scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws1') },
          title: 'Cascade Remove',
          goal: 'Test draft subtree deletion',
        },
      },
      ctx,
    );

    // A (committed) -> B (draft) -> C (draft)
    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.branch_add', planId: s.id, kind: 'work', title: 'Node A', draft: false },
      },
      ctx,
    );
    const nodeA = s.nodes.find((n) => n.title === 'Node A')!;

    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          parentNodeId: nodeA.id,
          kind: 'work',
          title: 'Draft B',
          draft: true,
        },
      },
      ctx,
    );
    const nodeB = s.nodes.find((n) => n.title === 'Draft B')!;

    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          parentNodeId: nodeB.id,
          kind: 'wait',
          title: 'Draft Wait C',
          blocks: [nodeA.id],
          draft: true,
        },
      },
      ctx,
    );
    const nodeC = s.nodes.find((n) => n.title === 'Draft Wait C')!;
    expect(s.waits).toHaveLength(1);

    // Draft Join referencing only Draft B
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.join_add',
          planId: s.id,
          title: 'Draft Join',
          dependsOn: [nodeB.id],
          draft: true,
        },
      },
      ctx,
    );
    const draftJoin = s.nodes.find((n) => n.kind === 'join')!;

    // Cascade removing Draft B deletes B, C (and its waitArm), and empties+removes draft Join
    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.branch_remove', planId: s.id, planNodeId: nodeB.id },
      },
      ctx,
    );
    expect(s.nodes.some((n) => n.id === nodeB.id)).toBe(false);
    expect(s.nodes.some((n) => n.id === nodeC.id)).toBe(false);
    expect(s.nodes.some((n) => n.id === draftJoin.id)).toBe(false);
    expect(s.waits).toHaveLength(0);
    expect(s.nodes.some((n) => n.id === nodeA.id)).toBe(true);

    // Add Draft D & committed Wait blocking Draft D, plus committed Join depending on D
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          parentNodeId: nodeA.id,
          kind: 'work',
          title: 'Draft D',
          draft: true,
        },
      },
      ctx,
    );
    const nodeD = s.nodes.find((n) => n.title === 'Draft D')!;
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          parentNodeId: nodeA.id,
          kind: 'wait',
          title: 'Wait X',
          blocks: [nodeD.id],
          draft: false,
        },
      },
      ctx,
    );
    const waitX = s.nodes.find((n) => n.title === 'Wait X')!;
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.join_add',
          planId: s.id,
          title: 'Solid Join',
          dependsOn: [nodeA.id, nodeD.id],
          draft: false,
        },
      },
      ctx,
    );
    const solidJoin = s.nodes.find((n) => n.kind === 'join')!;

    // Blocked without detachFromJoins
    const blocked = planDecider.decide(
      s,
      { source: 'command', command: { type: 'plan.branch_remove', planId: s.id, planNodeId: nodeD.id } },
      ctx,
    );
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error.code).toBe('PLAN_BRANCH_REFERENCED');

    // Succeeds with detachFromJoins: true and cleans waitX.blocks
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_remove',
          planId: s.id,
          planNodeId: nodeD.id,
          detachFromJoins: true,
        },
      },
      ctx,
    );
    expect(s.nodes.some((n) => n.id === nodeD.id)).toBe(false);
    const updatedJoin = s.nodes.find((n) => n.id === solidJoin.id);
    expect(updatedJoin?.kind === 'join' ? updatedJoin.dependsOn : []).toEqual([nodeA.id]);
    const updatedWait = s.nodes.find((n) => n.id === waitX.id);
    expect(updatedWait?.kind === 'wait' ? updatedWait.blocks : []).toEqual([]);
  });

  it('forks alternative B2 from upstream A when replacing committed B, supersedes/cancels B, prunes draft C, and supports parallel B2', () => {
    const ctx = makeCtx();
    let s = step(
      planDecider.initial,
      {
        source: 'command',
        command: {
          type: 'plan.create',
          planId: asPlanId('c_fork'),
          scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws1') },
          title: 'Fork Alternative',
          goal: 'Fork B2 from A',
        },
      },
      ctx,
    );

    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.branch_add', planId: s.id, kind: 'work', title: 'Node A', draft: false },
      },
      ctx,
    );
    const nodeA = s.nodes.find((n) => n.title === 'Node A')!;

    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          parentNodeId: nodeA.id,
          kind: 'work',
          title: 'Node B',
          draft: false,
        },
      },
      ctx,
    );
    const nodeB = s.nodes.find((n) => n.title === 'Node B')!;

    // Link running work to B
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'work.linked_status',
          planNodeId: nodeB.id,
          workId: asWorkId('work_b'),
          workStatus: 'running',
        },
      },
      ctx,
    );

    // Hang a draft C off B
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          parentNodeId: nodeB.id,
          kind: 'work',
          title: 'Draft C under B',
          draft: true,
        },
      },
      ctx,
    );
    const nodeC = s.nodes.find((n) => n.title === 'Draft C under B')!;

    // Fork B2 replacing B
    const forkRes = planDecider.decide(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_fork_alternative',
          planId: s.id,
          targetNodeId: nodeB.id,
          title: 'Node B2',
          goal: 'New approach',
          cancelOriginal: true,
        },
      },
      ctx,
    );
    expect(forkRes.ok).toBe(true);
    if (!forkRes.ok) return;

    const forkEffects = forkRes.value.flatMap((ev) => {
      s = planDecider.evolve(s, ev);
      return planDecider.react(s, ev);
    });

    expect(forkEffects.some((e) => e.kind === 'cancel_work' && e.workId === 'work_b')).toBe(true);
    const bAfter = s.nodes.find((n) => n.id === nodeB.id)!;
    const b2 = s.nodes.find((n) => n.title === 'Node B2')!;
    expect(bAfter.status).toBe('superseded');
    expect(bAfter.supersededBy).toBe(b2.id);
    expect(b2.draft).toBe(true);
    expect(b2.forkedFrom).toBe(nodeB.id);
    expect(s.edges.some((e) => e.from === nodeA.id && e.to === b2.id)).toBe(true);
    expect(s.nodes.some((n) => n.id === nodeC.id)).toBe(false);

    // Parallel alternative without cancelling original
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          parentNodeId: nodeA.id,
          kind: 'work',
          title: 'Node D',
          draft: false,
        },
      },
      ctx,
    );
    const nodeD = s.nodes.find((n) => n.title === 'Node D')!;
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_fork_alternative',
          planId: s.id,
          targetNodeId: nodeD.id,
          title: 'Node D2',
          cancelOriginal: false,
        },
      },
      ctx,
    );
    expect(s.nodes.find((n) => n.id === nodeD.id)?.status).toBe('pending');
    expect(s.nodes.find((n) => n.title === 'Node D2')?.forkedFrom).toBe(nodeD.id);
  });

  it('enforces topologyEditAssist (off/propose/auto), resolves proposals, and routes anchorNodeId through planner', () => {
    const ctx = makeCtx();
    let s = step(
      planDecider.initial,
      {
        source: 'command',
        command: {
          type: 'plan.create',
          planId: asPlanId('c_assist'),
          scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws1') },
          title: 'Assist Switch',
          goal: 'Check topologyEditAssist',
          settings: { topologyEditAssist: 'off' },
        },
      },
      ctx,
    );

    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.branch_add', planId: s.id, kind: 'work', title: 'Anchor A', draft: false },
      },
      ctx,
    );
    const anchorA = s.nodes.find((n) => n.title === 'Anchor A')!;

    // 1. assistant.chat with anchorNodeId emits run_planner with anchorNodeId, and planner.proposed uses it
    const chatRes = planDecider.decide(
      s,
      {
        source: 'command',
        command: { type: 'assistant.chat', planId: s.id, text: 'Add child', anchorNodeId: anchorA.id },
      },
      ctx,
    );
    expect(chatRes.ok).toBe(true);
    if (!chatRes.ok) return;
    const chatEffects = chatRes.value.flatMap((ev) => {
      s = planDecider.evolve(s, ev);
      return planDecider.react(s, ev);
    });
    expect(chatEffects.some((e) => e.kind === 'run_planner' && e.anchorNodeId === anchorA.id)).toBe(true);

    // Mixed valid + topologyEditAssist=off step rejects the entire batch atomically
    const countBeforeRejected = s.nodes.length;
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: anchorA.id,
          proposal: {
            summary: 'Add child under A & try remove A',
            steps: [
              { kind: 'propose_branch', title: 'Child Draft', goal: 'Do child' },
              { kind: 'propose_remove_node', planNodeId: anchorA.id, reason: 'Off should reject' },
            ],
          },
        },
      },
      ctx,
    );
    expect(s.nodes.length).toBe(countBeforeRejected);
    expect(s.timeline.at(-1)).toMatchObject({
      kind: 'note',
      anchorNodeId: anchorA.id,
      validationError: expect.stringContaining('第2步'),
    });

    // Valid-only batch attaches child under anchorA
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: anchorA.id,
          proposal: {
            summary: 'Add child under A',
            steps: [{ kind: 'propose_branch', title: 'Child Draft', goal: 'Do child' }],
          },
        },
      },
      ctx,
    );
    const childDraft = s.nodes.find((n) => n.title === 'Child Draft')!;
    expect(s.edges.some((e) => e.from === anchorA.id && e.to === childDraft.id)).toBe(true);
    expect(s.nodes.find((n) => n.id === anchorA.id)?.pendingProposal).toBeUndefined();

    // 2. topologyEditAssist = propose records proposal on node; dismiss & accept work
    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.set_assist', planId: s.id, topologyEditAssist: 'propose' },
      },
      ctx,
    );
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          proposal: {
            summary: 'Propose patch and fork',
            steps: [
              {
                kind: 'propose_patch_node',
                planNodeId: childDraft.id,
                title: 'Child Renamed',
                reason: 'Clarify',
              },
              {
                kind: 'propose_fork_alternative',
                planNodeId: anchorA.id,
                title: 'Anchor A2',
                cancelOriginal: false,
              },
            ],
          },
        },
      },
      ctx,
    );
    expect(s.nodes.find((n) => n.id === childDraft.id)?.pendingProposal?.kind).toBe('patch');
    expect(s.nodes.find((n) => n.id === anchorA.id)?.pendingProposal?.kind).toBe('fork_alternative');

    // Accept patch on childDraft, dismiss fork on anchorA
    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.proposal_resolve', planId: s.id, planNodeId: childDraft.id, action: 'accept' },
      },
      ctx,
    );
    expect(s.nodes.find((n) => n.id === childDraft.id)?.title).toBe('Child Renamed');
    expect(s.nodes.find((n) => n.id === childDraft.id)?.pendingProposal).toBeUndefined();

    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.proposal_resolve', planId: s.id, planNodeId: anchorA.id, action: 'dismiss' },
      },
      ctx,
    );
    expect(s.nodes.find((n) => n.id === anchorA.id)?.pendingProposal).toBeUndefined();

    // 3. topologyEditAssist = auto lets assistant remove draft directly, while committed node removal still proposes
    s = step(
      s,
      { source: 'command', command: { type: 'plan.set_assist', planId: s.id, topologyEditAssist: 'auto' } },
      ctx,
    );
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          proposal: {
            summary: 'Auto delete draft & propose delete committed',
            steps: [
              { kind: 'propose_remove_node', planNodeId: childDraft.id },
              { kind: 'propose_remove_node', planNodeId: anchorA.id, reason: 'Needs human check' },
            ],
          },
        },
      },
      ctx,
    );
    expect(s.nodes.some((n) => n.id === childDraft.id)).toBe(false);
    expect(s.nodes.some((n) => n.id === anchorA.id)).toBe(true);
    expect(s.nodes.find((n) => n.id === anchorA.id)?.pendingProposal?.kind).toBe('remove');
  });

  it('supports reparenting via plan.branch_patch while rejecting cycles, and wait blocks editing', () => {
    const ctx = makeCtx();
    let s = step(
      planDecider.initial,
      {
        source: 'command',
        command: {
          type: 'plan.create',
          planId: asPlanId('c_reparent'),
          scope: { kind: 'global' },
          title: 'Reparent & Wait Blocks',
          goal: 'Check reparenting',
        },
      },
      ctx,
    );
    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.branch_add', planId: s.id, kind: 'work', title: 'W1', draft: true },
      },
      ctx,
    );
    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.branch_add', planId: s.id, kind: 'work', title: 'W2', draft: true },
      },
      ctx,
    );
    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.branch_add', planId: s.id, kind: 'wait', title: 'Wait1', draft: true },
      },
      ctx,
    );
    const w1 = s.nodes.find((n) => n.title === 'W1')!;
    const w2 = s.nodes.find((n) => n.title === 'W2')!;
    const wait1 = s.nodes.find((n) => n.title === 'Wait1')!;

    // Reparent W2 under W1
    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.branch_patch', planId: s.id, planNodeId: w2.id, parentNodeId: w1.id },
      },
      ctx,
    );
    expect(s.edges.some((e) => e.from === w1.id && e.to === w2.id)).toBe(true);

    // Reparenting W1 under W2 must reject cycle
    const cyc = planDecider.decide(
      s,
      {
        source: 'command',
        command: { type: 'plan.branch_patch', planId: s.id, planNodeId: w1.id, parentNodeId: w2.id },
      },
      ctx,
    );
    expect(cyc.ok).toBe(false);
    if (!cyc.ok) expect(cyc.error.code).toBe('INVALID_STATE_TRANSITION');

    // Edit wait blocks
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_patch',
          planId: s.id,
          planNodeId: wait1.id,
          blocks: [w2.id, asPlanNodeId('missing')],
        },
      },
      ctx,
    );
    const updatedWait = s.nodes.find((n) => n.id === wait1.id);
    expect(updatedWait?.kind === 'wait' ? updatedWait.blocks : []).toEqual([w2.id]);
  });

  it('binds Sub Plan flowId on Plan work branches and handles orchestrator draft_lite_flow with workspace ACL', () => {
    const ctx = makeCtx();
    let s = step(
      planDecider.initial,
      {
        source: 'command',
        command: {
          type: 'plan.create',
          planId: asPlanId('c_lite_bind'),
          scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws1') },
          title: 'Lite Bind',
          goal: 'Bind Sub Plan template',
        },
      },
      ctx,
      replayLegacyCreation,
    );

    // Add draft branch bound to a Sub Plan template, then patch & confirm
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          kind: 'work',
          title: 'Run Feature Flow',
          goal: 'Implement feature',
          flowId: 'dev-review',
          draft: true,
        },
      },
      ctx,
    );
    const workNode = s.nodes.find((n) => n.title === 'Run Feature Flow')!;
    expect(workNode.kind === 'work' ? workNode.flowId : undefined).toBe('dev-review');

    const confirmRes = planDecider.decide(
      s,
      {
        source: 'command',
        command: { type: 'plan.branch_confirm', planId: s.id, planNodeIds: [workNode.id] },
      },
      ctx,
    );
    expect(confirmRes.ok).toBe(true);
    if (!confirmRes.ok) return;
    const effects = confirmRes.value.flatMap((ev) => {
      s = planDecider.evolve(s, ev);
      return planDecider.react(s, ev);
    });
    const spawnEff = effects.find((e) => e.kind === 'spawn_work');
    expect(spawnEff?.kind === 'spawn_work' ? spawnEff.flowId : undefined).toBe('dev-review');
    expect(spawnEff?.kind === 'spawn_work' ? spawnEff.source.kind : undefined).toBe('template');

    // Orchestrator proposes global draft_lite_flow in workspace Plan -> rejected atomically (AC-S4)
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          proposal: {
            summary: 'Propose global lite flow (blocked)',
            steps: [
              {
                kind: 'draft_lite_flow',
                layer: 'workspace',
                id: 'ws-flow-blocked',
                flowJson: {
                  schemaVersion: 1,
                  id: 'ws-flow-blocked',
                  name: 'WS Flow',
                  profile: 'lite',
                  nodes: [],
                  edges: [],
                },
              },
              {
                kind: 'draft_lite_flow',
                layer: 'global',
                id: 'global-forbidden',
                flowJson: {
                  schemaVersion: 1,
                  id: 'global-forbidden',
                  name: 'Global',
                  profile: 'lite',
                  nodes: [],
                  edges: [],
                },
              },
            ],
          },
        },
      },
      ctx,
    );
    expect(s.pendingFlowDrafts?.length ?? 0).toBe(0);

    // Valid workspace-only draft_lite_flow succeeds
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          proposal: {
            summary: 'Propose workspace lite flow',
            steps: [
              {
                kind: 'draft_lite_flow',
                layer: 'workspace',
                id: 'ws-flow',
                flowJson: {
                  schemaVersion: 1,
                  id: 'ws-flow',
                  name: 'WS Flow',
                  profile: 'lite',
                  nodes: [],
                  edges: [],
                },
              },
            ],
          },
        },
      },
      ctx,
    );
    expect(s.pendingFlowDrafts?.length).toBe(1);
    expect(s.pendingFlowDrafts?.[0]?.flowId).toBe('ws-flow');

    const draftId = s.pendingFlowDrafts![0]!.draftId;
    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.flow_draft_resolve', planId: s.id, draftId, action: 'accept' },
      },
      ctx,
    );
    expect(s.pendingFlowDrafts?.length).toBe(0);

    // plan.update_meta works even after plan.close and preserves updatedAtMs
    const closed = step(
      s,
      { source: 'command', command: { type: 'plan.close', planId: s.id, status: 'cancelled' } },
      ctx,
    );
    const prevUpdated = closed.updatedAtMs;
    const updated = step(
      closed,
      {
        source: 'command',
        command: {
          type: 'plan.update_meta',
          planId: closed.id,
          title: 'New Plan Title',
          pinned: true,
          tags: ['架构', '发布'],
        },
      },
      { ...ctx, nowMs: prevUpdated + 4000 },
    );
    expect(updated.brief.title).toBe('New Plan Title');
    expect(updated.nodes.find((n) => n.kind === 'root')?.title).toBe('New Plan Title');
    expect(updated.pinned).toBe(true);
    expect(updated.pinnedAtMs).toBe(prevUpdated + 4000);
    expect(updated.tags).toEqual(['架构', '发布']);
    expect(updated.updatedAtMs).toBe(prevUpdated);
  });

  it('forwards images through assistant.chat into plan.timeline_appended and run_planner effect', () => {
    const ctx = makeCtx();
    let s = step(
      planDecider.initial,
      {
        source: 'command',
        command: {
          type: 'plan.create',
          planId: asPlanId('c_images'),
          scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws1') },
          title: 'Image Chat Plan',
          goal: 'Plan from screenshot',
        },
      },
      ctx,
    );

    const images: readonly Attachment[] = [
      {
        blob: { sha256: 'a'.repeat(64), size: 1234, mime: 'image/png' },
        name: 'mockup.png',
      },
    ];

    const res = planDecider.decide(
      s,
      {
        source: 'command',
        command: {
          type: 'assistant.chat',
          planId: s.id,
          text: '按截图拆分模块',
          images,
        },
      },
      ctx,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const effects = res.value.flatMap((ev) => {
      s = planDecider.evolve(s, ev);
      return planDecider.react(s, ev);
    });

    const lastEntry = s.timeline[s.timeline.length - 1];
    expect(lastEntry?.kind).toBe('note');
    if (lastEntry?.kind === 'note') {
      expect(lastEntry.images).toEqual(images);
    }

    const plannerEff = effects.find((e) => e.kind === 'run_planner');
    expect(plannerEff?.kind).toBe('run_planner');
    if (plannerEff?.kind === 'run_planner') {
      expect(plannerEff.images).toEqual(images);
    }
  });

  it('[PLAN-P10] resolves same-turn tempId in propose_branch + propose_join, rejects dangling dependsOn atomically, and waits for merged before firing Join', () => {
    const ctx = makeCtx();
    let s = step(
      planDecider.initial,
      {
        source: 'command',
        command: {
          type: 'plan.create',
          planId: asPlanId('c_tempid_join'),
          scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws1') },
          title: '10-Branch Polish',
          goal: 'Parallel polish + overall delivery',
        },
      },
      ctx,
    );

    // Dangling dependsOn rejects entire batch atomically without creating partial branches
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          proposal: {
            summary: 'Invalid batch with dangling dependsOn',
            steps: [
              { kind: 'propose_branch', tempId: 'b1', title: 'Part 1', goal: 'Edit header' },
              {
                kind: 'propose_join',
                title: 'Broken Delivery',
                dependsOn: ['b1' as never, 'nonexistent' as never],
              },
            ],
          },
        },
      },
      ctx,
    );
    expect(s.nodes.filter((n) => n.kind !== 'root')).toHaveLength(0);
    expect(s.timeline.at(-1)).toMatchObject({
      kind: 'note',
      validationError: expect.stringContaining('第2步'),
    });

    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          proposal: {
            summary: 'Split 2 branches and wire join via tempId',
            steps: [
              { kind: 'propose_branch', tempId: 'b1', title: 'Part 1', goal: 'Edit header' },
              { kind: 'propose_branch', tempId: 'b2', title: 'Part 2', goal: 'Edit sidebar' },
              {
                kind: 'propose_join',
                title: 'Overall Delivery',
                dependsOn: ['b1' as never, 'b2' as never],
              },
              { kind: 'request_human', prompt: '请确认上述 2 个分支草稿' },
              { kind: 'suggest_land', planNodeId: 'b1' as never, reason: '待全部完成后合回 main' },
            ],
          },
        },
      },
      ctx,
    );

    const b1 = s.nodes.find((n) => n.title === 'Part 1')!;
    const b2 = s.nodes.find((n) => n.title === 'Part 2')!;
    const joinNode = s.nodes.find((n) => n.kind === 'join')!;
    expect(b1).toBeDefined();
    expect(b2).toBeDefined();
    expect(joinNode).toBeDefined();
    expect(s.edges.filter((edge) => edge.to === b1.id || edge.to === b2.id)).toEqual([]);
    if (joinNode.kind === 'join') {
      expect(joinNode.dependsOn).toEqual([b1.id, b2.id]);
    }
    expect(s.timeline.some((e) => e.kind === 'note' && e.text.includes('请确认上述 2 个分支草稿'))).toBe(
      true,
    );
    expect(
      s.timeline.some((e) => e.kind === 'note' && e.text.includes('建议审阅总 Diff 后手动合并分支')),
    ).toBe(true);

    // Confirm all drafts
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_confirm',
          planId: s.id,
          planNodeIds: [b1.id, b2.id, joinNode.id],
        },
      },
      ctx,
    );

    // Both branches complete task execution, with mergeStatus = 'queued' -> Join MUST NOT fire yet
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'work.linked_status',
          planNodeId: b1.id,
          workId: asWorkId('w1'),
          workStatus: 'completed',
          mergeStatus: 'queued',
        },
      },
      ctx,
    );
    const res2Queued = planDecider.decide(
      s,
      {
        source: 'signal',
        signal: {
          type: 'work.linked_status',
          planNodeId: b2.id,
          workId: asWorkId('w2'),
          workStatus: 'completed',
          mergeStatus: 'queued',
        },
      },
      ctx,
    );
    expect(res2Queued.ok).toBe(true);
    if (!res2Queued.ok) return;
    expect(res2Queued.value.some((e) => e.type === 'plan.branch_confirmed')).toBe(false);
    for (const ev of res2Queued.value) s = planDecider.evolve(s, ev);

    // b1 merges first -> still waiting on b2
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'work.merge_status',
          planNodeId: b1.id,
          workId: asWorkId('w1'),
          mergeStatus: 'merged',
          targetBranch: 'plan/c_tempid_join',
        },
      },
      ctx,
    );

    // b2 finishes merging -> Join completes as a pure sync barrier without spawning CLI!
    const res2Merged = planDecider.decide(
      s,
      {
        source: 'signal',
        signal: {
          type: 'work.merge_status',
          planNodeId: b2.id,
          workId: asWorkId('w2'),
          mergeStatus: 'merged',
          targetBranch: 'plan/c_tempid_join',
        },
      },
      ctx,
    );
    expect(res2Merged.ok).toBe(true);
    if (!res2Merged.ok) return;
    expect(
      res2Merged.value.some(
        (e) =>
          e.type === 'plan.join_completed' &&
          (e.payload as { readonly planNodeId?: string }).planNodeId === joinNode.id,
      ),
    ).toBe(true);
    for (const ev of res2Merged.value) {
      s = planDecider.evolve(s, ev);
      const effs = planDecider.react(s, ev);
      expect(effs.some((ef) => (ef as { kind: string }).kind === 'spawn_integration_work')).toBe(false);
    }
    const doneJoin = s.nodes.find((n) => n.id === joinNode.id);
    expect(doneJoin?.status).toBe('completed');
    expect(doneJoin?.deliverySummary).toContain('已汇合上游 2 项任务');
  });

  it('orchestrates [Work A, Work B] -> Join -> Land Gate -> target_direct Release Work', () => {
    const ctx = makeCtx();
    let s = step(
      planDecider.initial,
      {
        source: 'command',
        command: {
          type: 'plan.create',
          planId: asPlanId('c_land_release'),
          scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws1') },
          title: 'v0.1.6 研发到发布',
          goal: '并行开发 -> 捆扎 -> 合入 main -> 发布',
          canvasIsolation: 'parallel',
        },
      },
      ctx,
      replayLegacyCreation,
    );
    const rootId = s.nodes.find((n) => n.kind === 'root')!.id;
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          parentNodeId: rootId,
          kind: 'work',
          title: '功能 A',
          draft: true,
        },
      },
      ctx,
    );
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          parentNodeId: rootId,
          kind: 'work',
          title: '功能 B',
          draft: true,
        },
      },
      ctx,
    );
    const works = s.nodes.filter((n) => n.kind === 'work');
    expect(works).toHaveLength(2);
    const [wA, wB] = works as [(typeof works)[0], (typeof works)[0]];

    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.join_add',
          planId: s.id,
          title: '捆扎汇总',
          dependsOn: [wA.id, wB.id],
          draft: true,
        },
      },
      ctx,
    );
    const joinNode = s.nodes.find((n) => n.kind === 'join')!;

    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          parentNodeId: joinNode.id,
          kind: 'land',
          title: '合入 main',
          targetBranch: 'main',
          landingStyle: 'merge',
          releaseAfter: true,
          draft: true,
        },
      },
      ctx,
    );
    const landNode = s.nodes.find((n) => n.kind === 'land')!;

    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          parentNodeId: landNode.id,
          kind: 'work',
          title: '自动发版 v0.1.6',
          flowId: 'nan-release-flow',
          executionMode: 'target_direct',
          draft: true,
        },
      },
      ctx,
    );
    const releaseNode = s.nodes.find((n) => n.kind === 'work' && n.title === '自动发版 v0.1.6')!;

    // Confirm all drafts -> ONLY wA & wB should spawn; releaseNode must wait behind Land Gate
    const confirmRes = planDecider.decide(
      s,
      { source: 'command', command: { type: 'plan.branch_confirm', planId: s.id } },
      ctx,
    );
    expect(confirmRes.ok).toBe(true);
    if (!confirmRes.ok) return;
    const confirmEffects: PlanEffect[] = [];
    for (const ev of confirmRes.value) {
      s = planDecider.evolve(s, ev);
      confirmEffects.push(...planDecider.react(s, ev));
    }
    const initialSpawns = confirmEffects.filter((e) => e.kind === 'spawn_work');
    expect(initialSpawns.map((e) => e.planNodeId)).toEqual([wA.id, wB.id]);

    // Complete & merge wA and wB -> Join auto-completes and landing starts automatically
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'work.linked_status',
          planNodeId: wA.id,
          workId: asWorkId('w_a'),
          workStatus: 'completed',
          deliverySummary: 'A 已完成',
          mergeStatus: 'merged',
        },
      },
      ctx,
    );
    const bDoneRes = planDecider.decide(
      s,
      {
        source: 'signal',
        signal: {
          type: 'work.linked_status',
          planNodeId: wB.id,
          workId: asWorkId('w_b'),
          workStatus: 'completed',
          deliverySummary: 'B 已完成',
          mergeStatus: 'merged',
        },
      },
      ctx,
    );
    expect(bDoneRes.ok).toBe(true);
    if (!bDoneRes.ok) return;
    const bDoneEffects: PlanEffect[] = [];
    for (const ev of bDoneRes.value) {
      s = planDecider.evolve(s, ev);
      bDoneEffects.push(...planDecider.react(s, ev));
    }
    expect(s.nodes.find((n) => n.id === joinNode.id)?.status).toBe('completed');
    expect(s.nodes.find((n) => n.id === landNode.id)?.status).toBe('running');
    expect(bDoneEffects).toContainEqual(
      expect.objectContaining({ kind: 'execute_land', planNodeId: landNode.id }),
    );
    // If landing fails -> fails and does NOT spawn release work
    const failRes = planDecider.decide(
      s,
      {
        source: 'signal',
        signal: {
          type: 'land.failed',
          planNodeId: landNode.id,
          errorCode: 'LANDING_BLOCKED_DIRTY',
          errorMessage: 'main has uncommitted changes',
        },
      },
      ctx,
    );
    expect(failRes.ok).toBe(true);
    if (!failRes.ok) return;
    for (const ev of failRes.value) {
      s = planDecider.evolve(s, ev);
      expect(planDecider.react(s, ev)).toEqual([]);
    }
    expect(s.nodes.find((n) => n.id === landNode.id)?.status).toBe('failed');
    const retry = planDecider.decide(
      s,
      {
        source: 'command',
        command: { type: 'plan.node_retry', planId: s.id, planNodeId: landNode.id, seenSeq: s.lastSeq },
      },
      ctx,
    );
    if (!retry.ok) throw retry.error;
    for (const ev of retry.value) s = planDecider.evolve(s, ev);
    const landedRes = planDecider.decide(
      s,
      {
        source: 'signal',
        signal: {
          type: 'land.completed',
          planNodeId: landNode.id,
          targetBranch: 'main',
          sourceBranch: 'plan/c_land_release',
        },
      },
      ctx,
    );
    expect(landedRes.ok).toBe(true);
    if (!landedRes.ok) return;
    const landedEffects: PlanEffect[] = [];
    for (const ev of landedRes.value) {
      s = planDecider.evolve(s, ev);
      landedEffects.push(...planDecider.react(s, ev));
    }
    expect(s.nodes.find((n) => n.id === landNode.id)?.status).toBe('completed');
    const relSpawn = landedEffects.find((e) => e.kind === 'spawn_work');
    expect(relSpawn).toMatchObject({
      kind: 'spawn_work',
      planNodeId: releaseNode.id,
      executionMode: 'target_direct',
    });
  });

  it('waits for parent work node completion and auto-merge before spawning chained child work nodes', () => {
    const ctx = makeCtx();
    let s = step(
      planDecider.initial,
      {
        source: 'command',
        command: {
          type: 'plan.create',
          planId: asPlanId('c_chain_works'),
          scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws1') },
          title: 'Sequential Work Chain',
          goal: 'Ensure child work waits for parent work to finish and merge',
          canvasIsolation: 'parallel',
        },
      },
      ctx,
      replayLegacyCreation,
    );
    const rootId = s.nodes.find((n) => n.kind === 'root')!.id;

    // root -> Work A -> Work B -> Work C (all drafts)
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          parentNodeId: rootId,
          kind: 'work',
          title: 'Work A',
          draft: true,
        },
      },
      ctx,
    );
    const workA = s.nodes.find((n) => n.title === 'Work A')!;

    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          parentNodeId: workA.id,
          kind: 'work',
          title: 'Work B',
          draft: true,
        },
      },
      ctx,
    );
    const workB = s.nodes.find((n) => n.title === 'Work B')!;

    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          parentNodeId: workB.id,
          kind: 'work',
          title: 'Work C',
          draft: true,
        },
      },
      ctx,
    );
    const workC = s.nodes.find((n) => n.title === 'Work C')!;

    // Confirm all three at once -> ONLY Work A should spawn; Work B and Work C must wait
    const confirmRes = planDecider.decide(
      s,
      { source: 'command', command: { type: 'plan.branch_confirm', planId: s.id } },
      ctx,
    );
    expect(confirmRes.ok).toBe(true);
    if (!confirmRes.ok) return;
    const confirmEffects: PlanEffect[] = [];
    for (const ev of confirmRes.value) {
      s = planDecider.evolve(s, ev);
      confirmEffects.push(...planDecider.react(s, ev));
    }
    const initialSpawns = confirmEffects.filter((e) => e.kind === 'spawn_work').map((e) => e.planNodeId);
    expect(initialSpawns).toEqual([workA.id]);
    expect(s.nodes.find((n) => n.id === workB.id)?.status).toBe('pending');
    expect(s.nodes.find((n) => n.id === workC.id)?.status).toBe('pending');

    // Work A completes but auto-merge is queued -> Work B MUST still wait
    const aQueuedRes = planDecider.decide(
      s,
      {
        source: 'signal',
        signal: {
          type: 'work.linked_status',
          planNodeId: workA.id,
          workId: asWorkId('w_a'),
          workStatus: 'completed',
          mergeStatus: 'queued',
          deliverySummary: 'Work A done',
        },
      },
      ctx,
    );
    expect(aQueuedRes.ok).toBe(true);
    if (!aQueuedRes.ok) return;
    const aQueuedEffects: PlanEffect[] = [];
    for (const ev of aQueuedRes.value) {
      s = planDecider.evolve(s, ev);
      aQueuedEffects.push(...planDecider.react(s, ev));
    }
    expect(aQueuedEffects.filter((e) => e.kind === 'spawn_work')).toEqual([]);
    expect(s.nodes.find((n) => n.id === workB.id)?.status).toBe('pending');

    // Work A finishes merging -> Work B wakes up and spawns; Work C still waits
    const aMergedRes = planDecider.decide(
      s,
      {
        source: 'signal',
        signal: {
          type: 'work.merge_status',
          planNodeId: workA.id,
          workId: asWorkId('w_a'),
          mergeStatus: 'merged',
          targetBranch: 'plan/c_chain_works',
        },
      },
      ctx,
    );
    expect(aMergedRes.ok).toBe(true);
    if (!aMergedRes.ok) return;
    const aMergedEffects: PlanEffect[] = [];
    for (const ev of aMergedRes.value) {
      s = planDecider.evolve(s, ev);
      aMergedEffects.push(...planDecider.react(s, ev));
    }
    expect(aMergedEffects.filter((e) => e.kind === 'spawn_work').map((e) => e.planNodeId)).toEqual([
      workB.id,
    ]);
    expect(s.nodes.find((n) => n.id === workB.id)?.status).toBe('running');
    expect(s.nodes.find((n) => n.id === workC.id)?.status).toBe('pending');

    // Work B completes without auto-merge -> Work C immediately wakes up and spawns
    const bDoneRes = planDecider.decide(
      s,
      {
        source: 'signal',
        signal: {
          type: 'work.linked_status',
          planNodeId: workB.id,
          workId: asWorkId('w_b'),
          workStatus: 'completed',
          deliverySummary: 'Work B done',
        },
      },
      ctx,
    );
    expect(bDoneRes.ok).toBe(true);
    if (!bDoneRes.ok) return;
    const bDoneEffects: PlanEffect[] = [];
    for (const ev of bDoneRes.value) {
      s = planDecider.evolve(s, ev);
      bDoneEffects.push(...planDecider.react(s, ev));
    }
    expect(bDoneEffects.filter((e) => e.kind === 'spawn_work').map((e) => e.planNodeId)).toEqual([workC.id]);
    expect(s.nodes.find((n) => n.id === workC.id)?.status).toBe('running');
  });

  it('[PLAN-C12] requires confirmation after reparenting a pending work to a ready parent', () => {
    const ctx = makeCtx();
    let s = step(
      planDecider.initial,
      {
        source: 'command',
        command: {
          type: 'plan.create',
          planId: asPlanId('c_auto_chain'),
          scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws1') },
          title: 'Auto Chain',
          goal: 'Planner auto chain',
          branchAssist: 'auto',
        },
      },
      ctx,
      replayLegacyCreation,
    );
    const rootId = s.nodes.find((n) => n.kind === 'root')!.id;

    // Planner proposes b1 -> b2 in auto mode: only b1 spawns immediately
    const planRes = planDecider.decide(
      s,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          proposal: {
            summary: 'Chain b1 -> b2',
            steps: [
              { kind: 'propose_branch', tempId: 'b1', title: 'Step 1', goal: 'First' },
              {
                kind: 'propose_branch',
                tempId: 'b2',
                title: 'Step 2',
                goal: 'Second',
                parentNodeId: 'b1' as never,
              },
            ],
          },
        },
      },
      ctx,
    );
    expect(planRes.ok).toBe(true);
    if (!planRes.ok) return;
    const planEffects: PlanEffect[] = [];
    for (const ev of planRes.value) {
      s = planDecider.evolve(s, ev);
      planEffects.push(...planDecider.react(s, ev));
    }
    const b1 = s.nodes.find((n) => n.title === 'Step 1')!;
    const b2 = s.nodes.find((n) => n.title === 'Step 2')!;
    expect(planEffects.filter((e) => e.kind === 'spawn_work').map((e) => e.planNodeId)).toEqual([b1.id]);
    expect(b2.status).toBe('pending');

    // A ready parent does not authorize execution after a manual edit.
    const reparentRes = planDecider.decide(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_patch',
          planId: s.id,
          planNodeId: b2.id,
          parentNodeId: rootId,
        },
      },
      ctx,
    );
    expect(reparentRes.ok).toBe(true);
    if (!reparentRes.ok) return;
    const reparentEffects: PlanEffect[] = [];
    for (const ev of reparentRes.value) {
      s = planDecider.evolve(s, ev);
      reparentEffects.push(...planDecider.react(s, ev));
    }
    expect(reparentEffects).toEqual([]);
    expect(s.nodes.find((n) => n.id === b2.id)).toMatchObject({ draft: true, status: 'draft' });
    expect(s.edges.filter((e) => e.to === b2.id)).toMatchObject([{ from: rootId, draft: true }]);
    const confirmed = planDecider.decide(
      s,
      { source: 'command', command: { type: 'plan.branch_confirm', planId: s.id, planNodeIds: [b2.id] } },
      ctx,
    );
    expect(confirmed.ok).toBe(true);
    if (!confirmed.ok) return;
    const effects = confirmed.value.flatMap((ev) => {
      s = planDecider.evolve(s, ev);
      return planDecider.react(s, ev);
    });
    expect(effects.filter((e) => e.kind === 'spawn_work').map((e) => e.planNodeId)).toEqual([b2.id]);
    expect(s.nodes.find((n) => n.id === b2.id)).toMatchObject({ draft: false, status: 'pending' });
  });

  it('guards anchored sub-node planner.proposed against mutating existing nodes or mounting outside anchor subtree even when topologyEditAssist is auto', () => {
    const ctx = makeCtx();
    let s = step(
      planDecider.initial,
      {
        source: 'command',
        command: {
          type: 'plan.create',
          planId: asPlanId('c_anchor_guard'),
          scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws1') },
          title: 'Anchor Guard',
          goal: 'Ensure anchored sub-node cannot mutate sibling or root',
          settings: {
            branchAssist: 'propose',
            joinAssist: 'propose',
            topologyEditAssist: 'auto',
          },
        },
      },
      ctx,
      replayLegacyCreation,
    );
    const rootId = s.nodes.find((n) => n.kind === 'root')!.id;

    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.branch_add', planId: s.id, kind: 'work', title: 'Anchor Node', draft: false },
      },
      ctx,
    );
    const anchorNode = s.nodes.find((n) => n.title === 'Anchor Node')!;

    s = step(
      s,
      {
        source: 'command',
        command: { type: 'plan.branch_add', planId: s.id, kind: 'work', title: 'Sibling Node', draft: true },
      },
      ctx,
    );
    const siblingNode = s.nodes.find((n) => n.title === 'Sibling Node')!;

    // Mixed batch containing any unauthorized step rejects the whole batch atomically (zero partial nodes)
    const countBeforeInvalid = s.nodes.length;
    for (const badStep of [
      {
        kind: 'propose_branch' as const,
        title: 'Unauthorized Root Child',
        goal: 'Blocked',
        parentNodeId: rootId,
      },
      {
        kind: 'propose_branch' as const,
        title: 'Unauthorized Sibling Child',
        goal: 'Blocked',
        parentNodeId: siblingNode.id,
      },
      {
        kind: 'propose_join' as const,
        title: 'Cross-Branch Join',
        dependsOn: ['c1' as never, siblingNode.id],
      },
      {
        kind: 'arm_wait' as const,
        wait: { waitId: 'w_bad', label: 'Wait Under Sibling', reason: 'Hijack', status: 'armed' as const },
        parentNodeId: siblingNode.id,
      },
      { kind: 'propose_patch_node' as const, planNodeId: siblingNode.id, title: 'Hijacked Sibling' },
      { kind: 'propose_remove_node' as const, planNodeId: siblingNode.id },
      { kind: 'propose_fork_alternative' as const, planNodeId: anchorNode.id, title: 'Hijack Fork' },
    ]) {
      s = step(
        s,
        {
          source: 'signal',
          signal: {
            type: 'planner.proposed',
            anchorNodeId: anchorNode.id,
            proposal: {
              summary: 'Mixed valid downward and unauthorized step',
              steps: [
                { kind: 'propose_branch', tempId: 'c1', title: 'Should Roll Back', goal: 'Atomic guard' },
                badStep,
              ],
            },
          },
        },
        ctx,
      );
      expect(s.nodes.length).toBe(countBeforeInvalid);
      expect(s.nodes.some((n) => n.title === 'Should Roll Back')).toBe(false);
    }

    // Pure valid downward batch succeeds cleanly
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: anchorNode.id,
          proposal: {
            summary: 'Valid downward subtree',
            steps: [
              { kind: 'propose_branch', tempId: 'c1', title: 'Downstream 1', goal: 'Attached to anchor' },
              {
                kind: 'propose_branch',
                tempId: 'c2',
                title: 'Downstream 2',
                goal: 'Explicit anchor parent',
                parentNodeId: anchorNode.id,
              },
              {
                kind: 'propose_branch',
                tempId: 'c3',
                title: 'Chained Downstream 3',
                goal: 'Attached to c1',
                parentNodeId: 'c1' as never,
              },
              {
                kind: 'propose_join',
                title: 'Downstream Join',
                dependsOn: ['c2' as never, 'c3' as never],
              },
              {
                kind: 'arm_wait',
                wait: { waitId: 'w_ok', label: 'Wait Under Anchor', reason: 'Verify', status: 'armed' },
              },
              { kind: 'reply', markdown: 'Anchored reply kept' },
            ],
          },
        },
      },
      ctx,
    );

    const d1 = s.nodes.find((n) => n.title === 'Downstream 1')!;
    const d2 = s.nodes.find((n) => n.title === 'Downstream 2')!;
    const d3 = s.nodes.find((n) => n.title === 'Chained Downstream 3')!;
    const joinOk = s.nodes.find((n) => n.title === 'Downstream Join')!;
    const waitOk = s.nodes.find((n) => n.title === 'Wait Under Anchor')!;
    expect(d1).toBeDefined();
    expect(d2).toBeDefined();
    expect(d3).toBeDefined();
    expect(joinOk).toBeDefined();
    expect(waitOk).toBeDefined();

    // Edges attach strictly inside anchorNode subtree
    expect(s.edges.some((e) => e.from === anchorNode.id && e.to === d1.id)).toBe(true);
    expect(s.edges.some((e) => e.from === anchorNode.id && e.to === d2.id)).toBe(true);
    expect(s.edges.some((e) => e.from === d1.id && e.to === d3.id)).toBe(true);
    expect(s.edges.some((e) => e.from === anchorNode.id && e.to === waitOk.id)).toBe(true);

    expect(s.nodes.find((n) => n.id === siblingNode.id)?.title).toBe('Sibling Node');
    expect(s.nodes.find((n) => n.id === siblingNode.id)?.pendingProposal).toBeUndefined();
    expect(s.nodes.find((n) => n.id === anchorNode.id)?.pendingProposal).toBeUndefined();
    expect(s.timeline.some((e) => e.kind === 'note' && e.text === 'Anchored reply kept')).toBe(true);

    // Missing/deleted anchorNodeId blocks topology mutation fallback to root
    const nodeCountBefore = s.nodes.length;
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: 'deleted_node_id' as never,
          proposal: {
            summary: 'Missing anchor fallback guard',
            steps: [{ kind: 'propose_branch', title: 'Should Not Attach To Root', goal: 'Blocked' }],
          },
        },
      },
      ctx,
    );
    expect(s.nodes.length).toBe(nodeCountBefore);
  });

  it('defaults land node landingStyle and execution style to squash', () => {
    const ctx = makeCtx();
    let s = step(
      planDecider.initial,
      {
        source: 'command',
        command: {
          type: 'plan.create',
          planId: asPlanId('c_land_squash'),
          scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws1') },
          title: 'Default Squash Plan',
          goal: 'Verify default squash landing style',
          canvasIsolation: 'parallel',
        },
      },
      ctx,
      replayLegacyCreation,
    );
    const rootId = s.nodes.find((n) => n.kind === 'root')!.id;
    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          parentNodeId: rootId,
          kind: 'land',
          title: '合入 main',
          targetBranch: 'main',
          draft: false,
        },
      },
      ctx,
    );
    const landNode = s.nodes.find((n) => n.kind === 'land')!;
    expect(landNode.kind === 'land' ? landNode.landingStyle : undefined).toBe('squash');

    expect(landNode.status).toBe('running');
  });
  it('assistant.reset clears scoped timeline chat entries while preserving isolation/settings/other anchors and emits reset_assistant_session', () => {
    const ctx = makeCtx();
    let s = step(
      planDecider.initial,
      {
        source: 'command',
        command: {
          type: 'plan.create',
          planId: asPlanId('c_reset'),
          scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws1') },
          title: 'Reset Chat Plan',
          goal: 'Verify assistant.reset',
          canvasIsolation: 'shared',
        },
      },
      ctx,
      replayLegacyCreation,
    );
    const rootId = s.nodes.find((n) => n.kind === 'root')!.id;

    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: s.id,
          parentNodeId: rootId,
          kind: 'work',
          title: 'Branch A',
          draft: true,
        },
      },
      ctx,
    );
    const branchA = s.nodes.find((n) => n.kind === 'work')!;

    s = step(
      s,
      {
        source: 'command',
        command: {
          type: 'plan.set_isolation',
          planId: s.id,
          isolation: 'parallel',
        },
      },
      ctx,
    );
    s = step(
      s,
      {
        source: 'command',
        command: { type: 'assistant.chat', planId: s.id, text: 'Root user note' },
      },
      ctx,
    );
    s = step(
      s,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          proposal: { summary: 'Root decision', steps: [{ kind: 'reply', markdown: 'Root reply' }] },
        },
      },
      ctx,
    );
    s = step(
      s,
      {
        source: 'command',
        command: { type: 'assistant.chat', planId: s.id, anchorNodeId: branchA.id, text: 'Branch A note' },
      },
      ctx,
    );

    // Unknown anchorNodeId fails
    const badReset = planDecider.decide(
      s,
      {
        source: 'command',
        command: { type: 'assistant.reset', planId: s.id, anchorNodeId: 'missing_node' as never },
      },
      ctx,
    );
    expect(badReset.ok).toBe(false);

    // Reset sub-node first: removes only Branch A note, keeps root note/decision and isolation_changed
    const branchResetRes = planDecider.decide(
      s,
      {
        source: 'command',
        command: { type: 'assistant.reset', planId: s.id, anchorNodeId: branchA.id },
      },
      ctx,
    );
    expect(branchResetRes.ok).toBe(true);
    if (!branchResetRes.ok) return;
    s = planDecider.evolve(s, branchResetRes.value[0]!);
    const branchEffects = planDecider.react(s, branchResetRes.value[0]!);
    expect(branchEffects).toEqual([
      {
        kind: 'reset_assistant_session',
        planId: s.id,
        anchorNodeId: branchA.id,
        rootNodeId: rootId,
      },
    ]);
    expect(s.timeline.some((e) => e.kind === 'note' && e.anchorNodeId === branchA.id)).toBe(false);
    expect(s.timeline.some((e) => e.kind === 'note' && e.text === 'Root user note')).toBe(true);
    expect(s.timeline.some((e) => e.kind === 'decision' && e.summary === 'Root decision')).toBe(true);
    expect(s.timeline.some((e) => e.kind === 'isolation_changed')).toBe(true);

    // Re-add branch note, then reset root: clears root notes & decisions, preserves branch note & isolation_changed
    s = step(
      s,
      {
        source: 'command',
        command: { type: 'assistant.chat', planId: s.id, anchorNodeId: branchA.id, text: 'Branch A note 2' },
      },
      ctx,
    );
    const rootResetRes = planDecider.decide(
      s,
      { source: 'command', command: { type: 'assistant.reset', planId: s.id } },
      ctx,
    );
    expect(rootResetRes.ok).toBe(true);
    if (!rootResetRes.ok) return;
    s = planDecider.evolve(s, rootResetRes.value[0]!);
    const rootEffects = planDecider.react(s, rootResetRes.value[0]!);
    expect(rootEffects).toEqual([
      {
        kind: 'reset_assistant_session',
        planId: s.id,
        rootNodeId: rootId,
      },
    ]);
    expect(s.timeline.some((e) => e.kind === 'note' && !e.anchorNodeId)).toBe(false);
    expect(s.timeline.some((e) => e.kind === 'decision')).toBe(false);
    expect(s.timeline.some((e) => e.kind === 'note' && e.anchorNodeId === branchA.id)).toBe(true);
    expect(s.timeline.some((e) => e.kind === 'isolation_changed')).toBe(true);
  });

  describe('slots, late reports and waits', () => {
    const planId = asPlanId('slots');
    const cmd = (
      s: PlanState,
      command: Extract<PlanInput, { source: 'command' }>['command'],
      ctx: DecideContext,
    ) => step(s, { source: 'command', command }, ctx);
    const sig = (
      s: PlanState,
      signal: Extract<PlanInput, { source: 'signal' }>['signal'],
      ctx: DecideContext,
    ) => step(s, { source: 'signal', signal }, ctx);
    const create = (ctx: DecideContext, maxConcurrentWorks: number) =>
      cmd(
        planDecider.initial,
        {
          type: 'plan.create',
          planId,
          scope: { kind: 'global' },
          title: '名额',
          goal: '名额',
          settings: { maxConcurrentWorks },
        },
        ctx,
      );
    const add = (
      s: PlanState,
      title: string,
      kind: 'work' | 'run' | 'wait',
      ctx: DecideContext,
      draft = false,
    ) => cmd(s, { type: 'plan.branch_add', planId, kind, title, goal: title, draft }, ctx);
    const byTitle = (s: PlanState, title: string) => s.nodes.find((n) => n.title === title)!;

    it('[PLAN-R10] gives a freed slot to a queued task when another fails or is removed', () => {
      const ctx = makeCtx();
      let s = create(ctx, 1);
      for (const title of ['甲', '乙', '丙']) s = add(s, title, 'work', ctx);
      expect(s.nodes.filter((n) => n.dispatchKey).map((n) => n.title)).toEqual(['甲']);
      s = sig(
        s,
        {
          type: 'work.linked_status',
          planNodeId: byTitle(s, '甲').id,
          workId: asWorkId('w1'),
          workStatus: 'failed',
        },
        ctx,
      );
      expect(byTitle(s, '乙').dispatchKey).toBeDefined();
      expect(byTitle(s, '丙').dispatchKey).toBeUndefined();
      s = cmd(s, { type: 'plan.branch_remove', planId, planNodeId: byTitle(s, '乙').id, by: 'human' }, ctx);
      expect(byTitle(s, '丙').dispatchKey).toBeDefined();
    });

    it('closes the replaced conversation and ignores its late completion', () => {
      const ctx = makeCtx();
      let s = add(create(ctx, 5), '旧对话', 'run', ctx);
      const old = byTitle(s, '旧对话');
      const runId = asRunId('r1');
      const report = (nodeStatus: 'running' | 'completed') =>
        ({ type: 'run.linked_status', planNodeId: old.id, runId, nodeStatus }) as const;
      s = sig(s, report('running'), ctx);
      const res = planDecider.decide(
        s,
        {
          source: 'command',
          command: {
            type: 'plan.branch_fork_alternative',
            planId,
            targetNodeId: old.id,
            cancelOriginal: true,
            by: 'human',
          },
        },
        ctx,
      );
      if (!res.ok) throw new Error(res.error.message);
      const after = res.value.reduce(planDecider.evolve, s);
      const effects = res.value.flatMap((e) => planDecider.react(after, e));
      expect(effects).toContainEqual(expect.objectContaining({ kind: 'close_run', runId }));
      expect(byTitle(sig(after, report('completed'), ctx), '旧对话').status).toBe('superseded');
    });
  });
});
