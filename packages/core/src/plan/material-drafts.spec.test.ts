import type { IdKind, IdOf, PlanNode, PlanState } from '@nan-studio/protocol';
import {
  asAgentId,
  asMaterialBatchId,
  asPlanId,
  asPlanNodeId,
  asWorkspaceId,
  evolvePlan,
  initialPlanState,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import type { DecideContext } from '../kernel/decider.js';
import { type PlanInput, planDecider } from './decider.js';

function makeCtx(startMs = 10_000): DecideContext {
  let i = 0;
  return {
    nowMs: startMs,
    newId: <K extends IdKind>(k: K): IdOf<K> => `${k}_${++i}` as IdOf<K>,
  };
}

function step(state: PlanState, input: PlanInput, ctx: DecideContext) {
  const res = planDecider.decide(state, input, ctx);
  if (!res.ok) throw new Error(`Decide failed (${res.error.code}): ${res.error.message}`);
  let s = state;
  const effects: ReturnType<typeof planDecider.react>[number][] = [];
  for (const ev of res.value) {
    s = evolvePlan(s, ev);
    effects.push(...planDecider.react(s, ev));
  }
  return { state: s, events: res.value, effects };
}

function createBasePlan(
  ctx: DecideContext,
  opts?: { readonly branchAssist?: 'off' | 'propose' | 'auto' },
): PlanState {
  const res = step(
    initialPlanState,
    {
      source: 'command',
      command: {
        type: 'plan.create',
        planId: asPlanId('plan_mat_1'),
        scope: { kind: 'workspace', workspaceId: asWorkspaceId('ws_1') },
        title: '素材规划',
        goal: '验证素材拆分与合并',
        branchAssist: opts?.branchAssist ?? 'propose',
        joinAssist: 'off',
      },
    },
    ctx,
  );
  return res.state;
}

describe('planDecider material drafts [PLAN-A06] [PLAN-A07]', () => {
  it('[PLAN-A06] rejects mixed execution + draft_materials atomically even if propose_branch appears first', () => {
    const ctx = makeCtx();
    const base = createBasePlan(ctx);

    const beforeNodes = structuredClone(base.nodes);
    const beforeEdges = structuredClone(base.edges);
    const beforeWorkIds = structuredClone(base.workIds);

    const mixedRes = step(
      base,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          proposal: {
            summary: '混合提案',
            steps: [
              {
                kind: 'propose_branch',
                tempId: 'b1',
                title: '不应创建的任务',
                goal: '不应存在',
                agentId: asAgentId('dev'),
              },
              {
                kind: 'draft_materials',
                items: [{ title: '素材1', text: '正文1' }],
              },
            ],
          },
        },
      },
      ctx,
    );

    expect(mixedRes.state.nodes).toEqual(beforeNodes);
    expect(mixedRes.state.edges).toEqual(beforeEdges);
    expect(mixedRes.state.workIds).toEqual(beforeWorkIds);
    expect(mixedRes.state.pendingMaterialDrafts ?? []).toHaveLength(0);
    expect(mixedRes.effects).toHaveLength(0);
    const lastNote = mixedRes.state.timeline[mixedRes.state.timeline.length - 1];
    expect(lastNote?.kind === 'note' && lastNote.validationError).toBeTruthy();
  });

  it('[PLAN-A06] rejects empty items, empty title, whitespace text, and mismatched explicit intent with zero side effects', () => {
    const ctx = makeCtx();
    const base = createBasePlan(ctx);

    for (const badSteps of [
      [{ kind: 'draft_materials' as const, items: [] }],
      [{ kind: 'draft_materials' as const, items: [{ title: ' ', text: '正文' }] }],
      [{ kind: 'draft_materials' as const, items: [{ title: '标题', text: '   ' }] }],
      [
        { kind: 'draft_materials' as const, items: [{ title: 'A', text: '1' }] },
        { kind: 'draft_materials' as const, items: [{ title: 'B', text: '2' }] },
      ],
      [
        { kind: 'draft_materials' as const, items: [{ title: 'A', text: '1' }] },
        { kind: 'request_human' as const, prompt: '追问' },
      ],
    ]) {
      const r = step(
        base,
        {
          source: 'signal',
          signal: {
            type: 'planner.proposed',
            proposal: { summary: '坏批次', steps: badSteps },
          },
        },
        ctx,
      );
      expect(r.state.nodes).toEqual(base.nodes);
      expect(r.state.edges).toEqual(base.edges);
      expect(r.state.workIds).toEqual(base.workIds);
      expect(r.state.pendingMaterialDrafts ?? []).toHaveLength(0);
    }

    // Explicit intent=material forbids propose_branch; explicit intent=task forbids draft_materials
    const matIntentWithBranch = step(
      base,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          intent: 'material',
          proposal: {
            summary: '越权分支',
            steps: [
              {
                kind: 'propose_branch',
                title: 'Task',
                goal: 'Goal',
                agentId: asAgentId('dev'),
              },
            ],
          },
        },
      },
      ctx,
    );
    expect(matIntentWithBranch.state.nodes).toEqual(base.nodes);
    expect(matIntentWithBranch.state.edges).toEqual(base.edges);

    const taskIntentWithMaterials = step(
      base,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          intent: 'task',
          proposal: {
            summary: '越权素材',
            steps: [{ kind: 'draft_materials', items: [{ title: 'M1', text: 'Body' }] }],
          },
        },
      },
      ctx,
    );
    expect(taskIntentWithMaterials.state.pendingMaterialDrafts ?? []).toHaveLength(0);
  });

  it('[PLAN-A06] [PLAN-C02] keeps planner node status untouched across selection disambiguation, material drafts, failures, and confirmation', () => {
    const ctx = makeCtx();
    const base = createBasePlan(ctx, { branchAssist: 'off' });

    // Create a completed planner node to verify material/selection operations never touch its status
    const addPlanner = step(
      base,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: base.id,
          kind: 'planner',
          title: '已有规划节点',
          goal: '完成规划',
          draft: false,
        },
      },
      ctx,
    );
    const plannerNode = addPlanner.state.nodes.find((n) => n.kind === 'planner')!;
    const completedPlannerState = step(
      addPlanner.state,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: plannerNode.id,
          proposal: { summary: '回复', steps: [{ kind: 'reply', markdown: '分析完成' }] },
        },
      },
      ctx,
    ).state;
    const frozenNodes = structuredClone(completedPlannerState.nodes);
    expect(frozenNodes.find((n) => n.id === plannerNode.id)?.status).toBe('completed');

    // 1. Selection chat on planner node does NOT flip status to running
    const selChat = step(
      completedPlannerState,
      {
        source: 'command',
        command: {
          type: 'assistant.chat',
          planId: base.id,
          anchorNodeId: plannerNode.id,
          entry: 'selection',
          sourceRefs: { nodeIds: [plannerNode.id], materialIds: ['mat_src_1'] },
          text: '帮我拆成三块',
        },
      },
      ctx,
    );
    expect(selChat.state.nodes).toEqual(frozenNodes);
    expect(selChat.effects).toEqual([
      expect.objectContaining({
        kind: 'run_planner',
        entry: 'selection',
        sourceRefs: { nodeIds: [plannerNode.id], materialIds: ['mat_src_1'] },
      }),
    ]);

    // 2. Ambiguous request_human persists decisionOptions in timeline and leaves nodes untouched
    const clarify = step(
      selChat.state,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: plannerNode.id,
          proposal: {
            summary: '请确认拆分方式',
            steps: [
              {
                kind: 'request_human',
                prompt: '请问希望生成画布素材还是拆分为规划任务？',
                options: [
                  { label: '仅生成素材草稿（不创建执行任务）', value: 'material', recommended: true },
                  { label: '拆分为规划任务分支（供后续派发执行）', value: 'task' },
                ],
              },
            ],
          },
        },
      },
      ctx,
    );
    expect(clarify.state.nodes).toEqual(frozenNodes);
    const clarifyNote = clarify.state.timeline[clarify.state.timeline.length - 1];
    expect(clarifyNote?.kind === 'note' ? clarifyNote.decisionOptions : undefined).toHaveLength(2);

    // 3. Explicit intent=material works even with branchAssist=off, preserves sourceRefs, and keeps nodes identical
    const matChat = step(
      clarify.state,
      {
        source: 'command',
        command: {
          type: 'assistant.chat',
          planId: base.id,
          anchorNodeId: plannerNode.id,
          intent: 'material',
          sourceRefs: { nodeIds: [plannerNode.id], materialIds: ['mat_src_1'] },
          text: '生成素材草稿',
        },
      },
      ctx,
    );
    expect(matChat.state.nodes).toEqual(frozenNodes);

    const proposed = step(
      matChat.state,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: plannerNode.id,
          intent: 'material',
          sourceRefs: { nodeIds: [plannerNode.id], materialIds: ['mat_src_1'] },
          proposal: {
            summary: '拆出 2 份素材草稿',
            steps: [
              { kind: 'reply', markdown: '已拆分如下 2 份素材草稿：' },
              {
                kind: 'draft_materials',
                items: [
                  { title: '模块一', text: '鉴权模块说明' },
                  { title: '模块二', text: '画布交互说明' },
                ],
              },
            ],
          },
        },
      },
      ctx,
    );
    expect(proposed.state.nodes).toEqual(frozenNodes);
    expect(proposed.state.edges).toEqual(completedPlannerState.edges);
    expect(proposed.state.workIds).toEqual(completedPlannerState.workIds);
    expect(proposed.state.pendingMaterialDrafts).toHaveLength(1);
    const batch1 = proposed.state.pendingMaterialDrafts![0]!;
    expect(batch1.sourceRefs).toEqual({ nodeIds: [plannerNode.id], materialIds: ['mat_src_1'] });

    // 4. Multi-turn refinement without explicit sourceRefs inherits batch1.sourceRefs
    const refined = step(
      proposed.state,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: plannerNode.id,
          intent: 'material',
          proposal: {
            summary: '调整后 2 份素材草稿',
            steps: [
              {
                kind: 'draft_materials',
                items: [
                  { title: '鉴权与权限', text: '补充边界条件' },
                  { title: '画布渲染', text: '补充虚线规范' },
                ],
              },
            ],
          },
        },
      },
      ctx,
    );
    expect(refined.state.nodes).toEqual(frozenNodes);
    expect(refined.state.pendingMaterialDrafts).toHaveLength(1);
    const batch2 = refined.state.pendingMaterialDrafts![0]!;
    expect(batch2.batchId).not.toBe(batch1.batchId);
    expect(batch2.sourceRefs).toEqual({ nodeIds: [plannerNode.id], materialIds: ['mat_src_1'] });

    // 5. Confirming batch2 emits plan.material_draft_resolved with deterministic materialIds and zero execution changes
    const confirm = step(
      refined.state,
      {
        source: 'command',
        command: {
          type: 'plan.material_draft_resolve',
          planId: base.id,
          batchId: batch2.batchId,
          anchorNodeId: plannerNode.id,
          action: 'confirm',
          expectedSidecarRevision: 0,
          items: [
            {
              draftId: batch2.drafts[0]!.draftId,
              title: '鉴权需求（定稿）',
              rect: { x: 400, y: 120, width: 280, height: 180 },
            },
          ],
        },
      },
      ctx,
    );
    expect(confirm.state.nodes).toEqual(frozenNodes);
    expect(confirm.state.edges).toEqual(completedPlannerState.edges);
    expect(confirm.state.workIds).toEqual(completedPlannerState.workIds);
    expect(confirm.state.pendingMaterialDrafts).toEqual([]);
    expect(confirm.effects).toEqual([]);
    expect(confirm.events[0]?.type).toBe('plan.material_draft_resolved');
  });

  it('[PLAN-P10] [PLAN-A07] confirms a global material batch without creating a canvas node', () => {
    const ctx = makeCtx();
    const empty = createBasePlan(ctx);
    const proposed = step(
      empty,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          proposal: {
            summary: 'Draft',
            steps: [{ kind: 'draft_materials', items: [{ title: 'Note', text: 'Body' }] }],
          },
        },
      },
      ctx,
    ).state;
    const batch = proposed.pendingMaterialDrafts![0]!;
    expect(batch.anchorNodeId).toBeUndefined();
    const confirmed = step(
      proposed,
      {
        source: 'command',
        command: {
          type: 'plan.material_draft_resolve',
          planId: empty.id,
          batchId: batch.batchId,
          action: 'confirm',
          expectedSidecarRevision: 0,
          items: [
            {
              draftId: batch.drafts[0]!.draftId,
              title: 'Note',
              rect: { x: 0, y: 0, width: 200, height: 120 },
            },
          ],
        },
      },
      ctx,
    );
    expect(confirmed.state.pendingMaterialDrafts).toEqual([]);
    expect(confirmed.state.nodes).toEqual([]);
    expect(confirmed.state.edges).toEqual([]);
    expect(confirmed.events.map((event) => event.type)).toContain('plan.material_draft_resolved');
  });

  it('[PLAN-A07] validates resolve command boundaries (empty selection, duplicate draft, bad rect, scope mismatch, dismiss)', () => {
    const ctx = makeCtx();
    const base = createBasePlan(ctx);
    const nodeA: PlanNode = {
      id: asPlanNodeId('node_a'),
      kind: 'run',
      title: '对话节点',
      draft: false,
      status: 'completed',
    };
    const withNode: PlanState = { ...base, nodes: [...base.nodes, nodeA] };

    const proposed = step(
      withNode,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: nodeA.id,
          proposal: {
            summary: '草稿',
            steps: [
              {
                kind: 'draft_materials',
                items: [{ title: '结论', text: '正文' }],
              },
            ],
          },
        },
      },
      ctx,
    ).state;

    const batch = proposed.pendingMaterialDrafts![0]!;
    expect(batch.sourceRefs).toEqual({ nodeIds: [nodeA.id], materialIds: [] });
    const draftId = batch.drafts[0]!.draftId;

    // Empty items rejected
    const emptyErr = planDecider.decide(
      proposed,
      {
        source: 'command',
        command: {
          type: 'plan.material_draft_resolve',
          planId: base.id,
          batchId: batch.batchId,
          anchorNodeId: nodeA.id,
          action: 'confirm',
          expectedSidecarRevision: 0,
          items: [],
        },
      },
      ctx,
    );
    expect(emptyErr.ok).toBe(false);
    if (!emptyErr.ok) expect(emptyErr.error.code).toBe('INVALID_COMMAND_PAYLOAD');

    // Duplicate draftId rejected
    const dupErr = planDecider.decide(
      proposed,
      {
        source: 'command',
        command: {
          type: 'plan.material_draft_resolve',
          planId: base.id,
          batchId: batch.batchId,
          anchorNodeId: nodeA.id,
          action: 'confirm',
          expectedSidecarRevision: 0,
          items: [
            { draftId, title: 'A', rect: { x: 0, y: 0, width: 200, height: 120 } },
            { draftId, title: 'B', rect: { x: 0, y: 150, width: 200, height: 120 } },
          ],
        },
      },
      ctx,
    );
    expect(dupErr.ok).toBe(false);

    // Invalid rect rejected
    const badRectErr = planDecider.decide(
      proposed,
      {
        source: 'command',
        command: {
          type: 'plan.material_draft_resolve',
          planId: base.id,
          batchId: batch.batchId,
          anchorNodeId: nodeA.id,
          action: 'confirm',
          expectedSidecarRevision: 0,
          items: [{ draftId, title: 'A', rect: { x: 0, y: 0, width: 0, height: 120 } }],
        },
      },
      ctx,
    );
    expect(badRectErr.ok).toBe(false);

    // Scope mismatch (root trying to confirm nodeA's batch) rejected
    const scopeErr = planDecider.decide(
      proposed,
      {
        source: 'command',
        command: {
          type: 'plan.material_draft_resolve',
          planId: base.id,
          batchId: batch.batchId,
          action: 'confirm',
          expectedSidecarRevision: 0,
          items: [{ draftId, title: 'A', rect: { x: 0, y: 0, width: 200, height: 120 } }],
        },
      },
      ctx,
    );
    expect(scopeErr.ok).toBe(false);
    if (!scopeErr.ok) expect(scopeErr.error.code).toBe('INVALID_STATE_TRANSITION');

    // Unknown batch rejected
    const missingErr = planDecider.decide(
      proposed,
      {
        source: 'command',
        command: {
          type: 'plan.material_draft_resolve',
          planId: base.id,
          batchId: asMaterialBatchId('mb_missing'),
          anchorNodeId: nodeA.id,
          action: 'dismiss',
        },
      },
      ctx,
    );
    expect(missingErr.ok).toBe(false);

    // Valid dismiss clears pendingMaterialDrafts with zero node/edge changes
    const dismissed = step(
      proposed,
      {
        source: 'command',
        command: {
          type: 'plan.material_draft_resolve',
          planId: base.id,
          batchId: batch.batchId,
          anchorNodeId: nodeA.id,
          action: 'dismiss',
        },
      },
      ctx,
    );
    expect(dismissed.state.pendingMaterialDrafts).toEqual([]);
    expect(dismissed.state.nodes).toEqual(proposed.nodes);
    expect(dismissed.state.edges).toEqual(proposed.edges);
    expect(dismissed.effects).toEqual([]);
  });

  it('[PLAN-A06] keeps completed planner node status and deliverySummary untouched on plain-text material chat, clarify, error, and multi-turn refinement', () => {
    const ctx = makeCtx();
    const base = createBasePlan(ctx);

    const addPlanner = step(
      base,
      {
        source: 'command',
        command: {
          type: 'plan.branch_add',
          planId: base.id,
          kind: 'planner',
          title: '已有规划任务',
          goal: '先做方案',
          draft: false,
        },
      },
      ctx,
    );
    const plannerNode = addPlanner.state.nodes.find((n) => n.kind === 'planner')!;
    const completedState = step(
      addPlanner.state,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: plannerNode.id,
          proposal: {
            summary: '初版方案完成',
            steps: [
              {
                kind: 'propose_branch',
                title: '初始分支',
                goal: '完成初始需求',
                agentId: asAgentId('dev'),
              },
            ],
          },
        },
      },
      ctx,
    ).state;

    const frozenNodes = structuredClone(completedState.nodes);
    const frozenEdges = structuredClone(completedState.edges);
    const frozenWorkIds = structuredClone(completedState.workIds);
    expect(frozenNodes.find((n) => n.id === plannerNode.id)?.status).toBe('completed');
    expect(frozenNodes.find((n) => n.id === plannerNode.id)?.deliverySummary).toBe('初版方案完成');

    // 1. Plain-text assistant.chat WITHOUT intent/entry does NOT flip planner to running or clear deliverySummary
    const plainChat = step(
      completedState,
      {
        source: 'command',
        command: {
          type: 'assistant.chat',
          planId: base.id,
          anchorNodeId: plannerNode.id,
          text: '帮我拆成三份素材',
        },
      },
      ctx,
    );
    expect(plainChat.state.nodes).toEqual(frozenNodes);
    expect(plainChat.state.edges).toEqual(frozenEdges);
    expect(plainChat.state.workIds).toEqual(frozenWorkIds);

    // 2. Clarifying request_human leaves nodes/edges/workIds identical
    const clarify = step(
      plainChat.state,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: plannerNode.id,
          proposal: {
            summary: '追问意图',
            steps: [
              {
                kind: 'request_human',
                prompt: '请确认需要生成素材还是拆任务？',
                options: [
                  { label: '仅生成素材草稿（不创建执行任务）', value: 'material', recommended: true },
                  { label: '拆分为规划任务分支（供后续派发执行）', value: 'task' },
                ],
              },
            ],
          },
        },
      },
      ctx,
    );
    expect(clarify.state.nodes).toEqual(frozenNodes);
    expect(clarify.state.edges).toEqual(frozenEdges);
    expect(clarify.state.workIds).toEqual(frozenWorkIds);

    // 3. Validation error on completed planner node without intent='task' does NOT mark it failed
    const errRes = step(
      clarify.state,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: plannerNode.id,
          proposal: {
            summary: '校验失败',
            validationError: '草稿标题不能为空',
            validationIssues: [{ stepIndex: 0, field: 'items[0].title', reason: '草稿标题不能为空' }],
            steps: [{ kind: 'reply', markdown: '校验失败' }],
          },
        },
      },
      ctx,
    );
    expect(errRes.state.nodes).toEqual(frozenNodes);
    expect(errRes.state.edges).toEqual(frozenEdges);
    expect(errRes.state.workIds).toEqual(frozenWorkIds);

    // 4. Plain-text material draft proposal + multi-turn plain-text adjustment + confirm leave nodes/edges/workIds identical
    const draft1 = step(
      errRes.state,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: plannerNode.id,
          proposal: {
            summary: '生成 2 份素材',
            steps: [
              {
                kind: 'draft_materials',
                items: [
                  { title: '素材1', text: '正文1' },
                  { title: '素材2', text: '正文2' },
                ],
              },
            ],
          },
        },
      },
      ctx,
    );
    expect(draft1.state.nodes).toEqual(frozenNodes);
    expect(draft1.state.edges).toEqual(frozenEdges);
    expect(draft1.state.workIds).toEqual(frozenWorkIds);

    const refineChat = step(
      draft1.state,
      {
        source: 'command',
        command: {
          type: 'assistant.chat',
          planId: base.id,
          anchorNodeId: plannerNode.id,
          text: '把素材2改短一点',
        },
      },
      ctx,
    );
    expect(refineChat.state.nodes).toEqual(frozenNodes);

    const draft2 = step(
      refineChat.state,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          anchorNodeId: plannerNode.id,
          proposal: {
            summary: '调整后素材',
            steps: [
              {
                kind: 'draft_materials',
                items: [
                  { title: '素材1', text: '正文1' },
                  { title: '素材2（精简）', text: '精简正文2' },
                ],
              },
            ],
          },
        },
      },
      ctx,
    );
    expect(draft2.state.nodes).toEqual(frozenNodes);

    const batch = draft2.state.pendingMaterialDrafts![0]!;
    const confirmed = step(
      draft2.state,
      {
        source: 'command',
        command: {
          type: 'plan.material_draft_resolve',
          planId: base.id,
          batchId: batch.batchId,
          anchorNodeId: plannerNode.id,
          action: 'confirm',
          expectedSidecarRevision: 0,
          items: [
            {
              draftId: batch.drafts[0]!.draftId,
              title: '素材1',
              rect: { x: 400, y: 120, width: 280, height: 180 },
            },
          ],
        },
      },
      ctx,
    );
    expect(confirmed.state.nodes).toEqual(frozenNodes);
    expect(confirmed.state.edges).toEqual(frozenEdges);
    expect(confirmed.state.workIds).toEqual(frozenWorkIds);
  });

  it('[PLAN-P10] [PLAN-B06] creates detached derived task nodes with sourceRefs for both direct selection and clarify-then-task paths', () => {
    const ctx = makeCtx();
    const base = createBasePlan(ctx);
    const srcNode: PlanNode = {
      id: asPlanNodeId('src_node_1'),
      kind: 'run',
      title: '上游节点',
      draft: false,
      status: 'completed',
    };
    const withSrc: PlanState = { ...base, nodes: [...base.nodes, srcNode] };
    const refs = { nodeIds: [srcNode.id], materialIds: ['mat_src_1'] };

    // Path A: direct task instruction from selection (entry='selection', sourceRefs)
    const directChat = step(
      withSrc,
      {
        source: 'command',
        command: {
          type: 'assistant.chat',
          planId: base.id,
          entry: 'selection',
          sourceRefs: refs,
          text: '基于选中项创建规划任务并拉出分支',
        },
      },
      ctx,
    );
    expect(directChat.effects).toEqual([
      expect.objectContaining({
        kind: 'run_planner',
        entry: 'selection',
        sourceRefs: refs,
      }),
    ]);

    const directProposed = step(
      directChat.state,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          entry: 'selection',
          sourceRefs: refs,
          proposal: {
            summary: '无父派生任务',
            steps: [
              {
                kind: 'propose_branch_fork',
                tempId: 'f1',
                title: '拉出派生分支',
              },
              {
                kind: 'propose_branch',
                tempId: 'w1',
                parentNodeId: asPlanNodeId('f1'),
                title: '派生任务1',
                goal: '基于选区执行',
                agentId: asAgentId('dev'),
              },
            ],
          },
        },
      },
      ctx,
    );
    const forkNode = directProposed.state.nodes.find((n) => n.title === '拉出派生分支')!;
    const workNode = directProposed.state.nodes.find((n) => n.title === '派生任务1')!;
    expect(forkNode.sourceRefs).toBeUndefined();
    expect(workNode.sourceRefs).toEqual({ explicit: true, nodeIds: [], materialIds: [] });
    // Top-level derived node has ZERO incoming edges (not attached to root or src_node_1)
    expect(directProposed.state.edges.filter((e) => e.to === forkNode.id)).toEqual([]);
    // Internal tempId chain f1 -> w1 stays connected
    expect(directProposed.state.edges.filter((e) => e.to === workNode.id)).toHaveLength(1);
    expect(directProposed.state.edges.find((e) => e.to === workNode.id)?.from).toBe(forkNode.id);

    // Path B: selection -> request_human clarify -> user chooses intent='task' without repeating sourceRefs/entry
    const ambChat = step(
      withSrc,
      {
        source: 'command',
        command: {
          type: 'assistant.chat',
          planId: base.id,
          entry: 'selection',
          sourceRefs: refs,
          text: '帮我处理选区',
        },
      },
      ctx,
    );
    const clarify = step(
      ambChat.state,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          entry: 'selection',
          sourceRefs: refs,
          proposal: {
            summary: '确认意图',
            steps: [
              {
                kind: 'request_human',
                prompt: '请确认',
                options: [
                  { label: '仅生成素材草稿', value: 'material' },
                  { label: '拆分为规划任务分支', value: 'task' },
                ],
              },
            ],
          },
        },
      },
      ctx,
    );
    const taskChoice = step(
      clarify.state,
      {
        source: 'command',
        command: {
          type: 'assistant.chat',
          planId: base.id,
          intent: 'task',
          text: '拆分为规划任务分支',
        },
      },
      ctx,
    );
    // Inherited entry='selection' and sourceRefs across the request_human decision entry!
    expect(taskChoice.effects).toEqual([
      expect.objectContaining({
        kind: 'run_planner',
        intent: 'task',
        entry: 'selection',
        sourceRefs: refs,
      }),
    ]);

    const taskProposed = step(
      taskChoice.state,
      {
        source: 'signal',
        signal: {
          type: 'planner.proposed',
          intent: 'task',
          entry: 'selection',
          sourceRefs: refs,
          proposal: {
            summary: '追问后派生产出',
            steps: [
              {
                kind: 'propose_branch',
                title: '追问后派生节点',
                sourceRefs: refs,
                goal: '基于选中内容开发',
                nodeKind: 'run',
                agentId: asAgentId('dev'),
              },
            ],
          },
        },
      },
      ctx,
    );
    const derivedAfterClarify = taskProposed.state.nodes.find((n) => n.title === '追问后派生节点')!;
    expect(derivedAfterClarify.sourceRefs).toEqual({ ...refs, explicit: true });
    expect(taskProposed.state.edges.filter((e) => e.to === derivedAfterClarify.id)).toEqual([]);
  });
});
