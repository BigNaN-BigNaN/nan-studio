import { describe, expect, it } from 'vitest';
import {
  asEventId,
  asMaterialBatchId,
  asMaterialDraftId,
  asPlanEdgeId,
  asPlanId,
  asPlanNodeId,
  asRunId,
  asStreamId,
  type CanvasMaterialNode,
  type CanvasMaterialSnapshot,
  collectMaterialSourceRefs,
  evolvePlan,
  initialPlanState,
  isCanvasMaterialNodeValid,
  makeAssistantNodeRunId,
  type PendingMaterialBatch,
  type PlanEvent,
  type PlanEventEnvelope,
  resolveCanvasMaterialBody,
} from '../index.js';

function makePlanEnv<T extends PlanEvent['type']>(
  seq: number,
  at: number,
  type: T,
  payload: Extract<PlanEvent, { readonly type: T }>['payload'],
): PlanEventEnvelope {
  return {
    eventId: asEventId(`evt_${seq}`),
    streamId: asStreamId('plan:p1'),
    seq,
    occurredAtMs: at,
    type,
    payload,
  };
}

describe('protocol material sidecar & pendingMaterialDrafts [PLAN-A06] [PLAN-A07]', () => {
  it('[PLAN-P01] [PLAN-P10] [PLAN-A01] replays empty and historical plans with a shared global assistant identity', () => {
    const planId = asPlanId('p1');
    const rootNodeId = asPlanNodeId('original');
    const created = {
      planId,
      scope: { kind: 'global' },
      brief: { title: 'Replay', goal: 'Test', revision: 1 },
      canvasIsolation: 'parallel',
      branchAssist: 'propose',
      joinAssist: 'propose',
    } as const;
    const empty = evolvePlan(initialPlanState, makePlanEnv(1, 1000, 'plan.created', created));
    expect(empty.nodes).toEqual([]);
    expect(empty.edges).toEqual([]);
    expect(empty.brief).toEqual(created.brief);
    const legacy = evolvePlan(
      initialPlanState,
      makePlanEnv(1, 1000, 'plan.created', { ...created, rootNodeId }),
    );
    expect(legacy.nodes).toMatchObject([{ kind: 'root', id: rootNodeId, title: 'Replay' }]);
    const child = asPlanNodeId('child');
    const handoff = makePlanEnv(2, 1100, 'plan.handoff_claimed', {
      runId: asRunId('chat'),
      title: 'Chat',
      planNodeId: child,
      edgeId: asPlanEdgeId('legacy-edge'),
    });
    expect(evolvePlan(legacy, handoff).edges).toMatchObject([
      { from: rootNodeId, to: child, id: 'legacy-edge' },
    ]);
    expect(evolvePlan(empty, handoff).edges).toEqual([]);
    expect(makeAssistantNodeRunId(planId, rootNodeId, rootNodeId)).toBe(
      makeAssistantNodeRunId(planId, undefined, undefined),
    );
    expect(makeAssistantNodeRunId(planId, asPlanNodeId('child'), undefined)).not.toBe(
      makeAssistantNodeRunId(planId, undefined, undefined),
    );
  });
  it('[PLAN-B19] selects the current body independently from the original full reply', () => {
    const fullContent = { sha256: 'a'.repeat(64), size: 10, mime: 'text/plain' };
    const ref = { ...fullContent, sha256: 'b'.repeat(64) };
    const original = { kind: 'blob', ref: fullContent };
    const snap = {
      kind: 'turn',
      userPrompt: 'Question',
      assistantText: 'Reply',
      partCount: 1,
      truncated: true,
    } satisfies CanvasMaterialSnapshot;
    expect(resolveCanvasMaterialBody(snap)).toEqual({ kind: 'inline', text: 'Reply' });
    expect(resolveCanvasMaterialBody({ ...snap, fullContent })).toEqual(original);
    const edited = { ...snap, fullContent, editedBody: { kind: 'blob' as const, ref } };
    expect(resolveCanvasMaterialBody(edited)).toEqual({ kind: 'blob', ref });
    expect(resolveCanvasMaterialBody(edited, 'original')).toEqual(original);
  });

  it('[PLAN-A07] validates sourceRefs on CanvasMaterialNode and deduplicates legacy planNodeId in collectMaterialSourceRefs', () => {
    const nodeA = asPlanNodeId('node_a');
    const nodeB = asPlanNodeId('node_b');

    const baseNode: CanvasMaterialNode = {
      id: 'mat_new',
      x: 100,
      y: 120,
      width: 280,
      height: 180,
      title: '拆分需求模块',
      createdAtMs: 1_000,
      source: {
        kind: 'text',
        snapshotHash: '0123456789abcdef0123456789abcdef',
        planNodeId: nodeA,
        sourceRefs: {
          nodeIds: [nodeA, nodeB],
          materialIds: ['mat_src_1', 'mat_src_2'],
        },
      },
      snapshot: { kind: 'text', text: '# 模块一\n内容' },
    };

    expect(isCanvasMaterialNodeValid(baseNode)).toBe(true);
    expect(collectMaterialSourceRefs(baseNode.source)).toEqual({
      nodeIds: [nodeA, nodeB],
      materialIds: ['mat_src_1', 'mat_src_2'],
    });

    // Reject duplicate nodeIds
    expect(
      isCanvasMaterialNodeValid({
        ...baseNode,
        source: {
          kind: 'text',
          snapshotHash: '0123456789abcdef0123456789abcdef',
          sourceRefs: { nodeIds: [nodeA, nodeA], materialIds: [] },
        },
      }),
    ).toBe(false);

    // Reject duplicate materialIds
    expect(
      isCanvasMaterialNodeValid({
        ...baseNode,
        source: {
          kind: 'text',
          snapshotHash: '0123456789abcdef0123456789abcdef',
          sourceRefs: { nodeIds: [], materialIds: ['mat_1', 'mat_1'] },
        },
      }),
    ).toBe(false);

    // Reject self-reference
    expect(
      isCanvasMaterialNodeValid({
        ...baseNode,
        source: {
          kind: 'text',
          snapshotHash: '0123456789abcdef0123456789abcdef',
          sourceRefs: { nodeIds: [], materialIds: ['mat_new'] },
        },
      }),
    ).toBe(false);

    // Reject empty/whitespace materialId
    expect(
      isCanvasMaterialNodeValid({
        ...baseNode,
        source: {
          kind: 'text',
          snapshotHash: '0123456789abcdef0123456789abcdef',
          sourceRefs: { nodeIds: [], materialIds: ['  '] },
        },
      }),
    ).toBe(false);
  });

  it('[PLAN-A06] [PLAN-A01] [PLAN-B09] folds pendingMaterialDrafts per scopeRunId, ignores stale resolves, and isolates assistant_reset', () => {
    const planId = asPlanId('p1');
    const rootId = asPlanNodeId('root');
    const nodeA = asPlanNodeId('node_a');
    let state = evolvePlan(
      initialPlanState,
      makePlanEnv(1, 1000, 'plan.created', {
        planId,
        scope: { kind: 'global' },
        brief: { title: 'Test', goal: 'Test', revision: 1 },
        rootNodeId: rootId,
        canvasIsolation: 'parallel',
        branchAssist: 'propose',
        joinAssist: 'propose',
      }),
    );

    const rootScope = makeAssistantNodeRunId(planId, undefined, rootId);
    const nodeAScope = makeAssistantNodeRunId(planId, nodeA, rootId);
    expect(rootScope).toBe(asRunId('assistant_p1'));
    expect(nodeAScope).toBe(asRunId('assistant_p1_node_a'));

    const batchRoot1: PendingMaterialBatch = {
      batchId: asMaterialBatchId('mb_root_1'),
      scopeRunId: rootScope,
      sourceRefs: { nodeIds: [], materialIds: ['mat_0'] },
      drafts: [{ draftId: asMaterialDraftId('md_1'), title: 'R1', text: 'root 1' }],
      createdAtMs: 1100,
    };
    const batchNodeA: PendingMaterialBatch = {
      batchId: asMaterialBatchId('mb_nodeA_1'),
      scopeRunId: nodeAScope,
      anchorNodeId: nodeA,
      sourceRefs: { nodeIds: [nodeA], materialIds: [] },
      drafts: [{ draftId: asMaterialDraftId('md_2'), title: 'A1', text: 'node A 1' }],
      createdAtMs: 1200,
    };
    const batchRoot2: PendingMaterialBatch = {
      batchId: asMaterialBatchId('mb_root_2'),
      scopeRunId: rootScope,
      sourceRefs: { nodeIds: [], materialIds: ['mat_0'] },
      drafts: [{ draftId: asMaterialDraftId('md_3'), title: 'R2', text: 'root 2' }],
      createdAtMs: 1300,
    };

    state = evolvePlan(state, makePlanEnv(2, 1100, 'plan.material_draft_proposed', { batch: batchRoot1 }));
    state = evolvePlan(state, makePlanEnv(3, 1200, 'plan.material_draft_proposed', { batch: batchNodeA }));
    expect(state.pendingMaterialDrafts).toHaveLength(2);

    // Replacing root scope does not touch nodeA scope
    state = evolvePlan(state, makePlanEnv(4, 1300, 'plan.material_draft_proposed', { batch: batchRoot2 }));
    expect(state.pendingMaterialDrafts).toHaveLength(2);
    expect(state.pendingMaterialDrafts?.find((b) => b.scopeRunId === rootScope)?.batchId).toBe(
      asMaterialBatchId('mb_root_2'),
    );
    expect(state.pendingMaterialDrafts?.find((b) => b.scopeRunId === nodeAScope)?.batchId).toBe(
      asMaterialBatchId('mb_nodeA_1'),
    );

    // Late resolve of old batchRoot1 does NOT clear batchRoot2
    state = evolvePlan(
      state,
      makePlanEnv(5, 1350, 'plan.material_draft_resolved', {
        batchId: asMaterialBatchId('mb_root_1'),
        scopeRunId: rootScope,
        result: { kind: 'dismissed' },
      }),
    );
    expect(state.pendingMaterialDrafts?.find((b) => b.scopeRunId === rootScope)?.batchId).toBe(
      asMaterialBatchId('mb_root_2'),
    );

    // Resetting nodeA clears only nodeA's pending batch, keeping root's pending batch
    state = evolvePlan(state, makePlanEnv(6, 1400, 'plan.assistant_reset', { anchorNodeId: nodeA }));
    expect(state.pendingMaterialDrafts).toHaveLength(1);
    expect(state.pendingMaterialDrafts?.[0]?.batchId).toBe(asMaterialBatchId('mb_root_2'));

    // Resolving root batch clears it cleanly
    state = evolvePlan(
      state,
      makePlanEnv(7, 1500, 'plan.material_draft_resolved', {
        batchId: asMaterialBatchId('mb_root_2'),
        scopeRunId: rootScope,
        result: { kind: 'confirmed', materialIds: ['mat_mb_root_2_md_3'] },
      }),
    );
    expect(state.pendingMaterialDrafts).toEqual([]);
  });
});
