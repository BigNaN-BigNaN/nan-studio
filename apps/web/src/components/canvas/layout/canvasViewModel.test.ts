import { asPlanNodeId, asRunId, asWorkId, asWorkspaceId, type PlanNodeId } from '@nan-studio/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CanvasNodeSecondLine } from '../nodes/CanvasNodeSecondLine.js';
import { expectedIdentity, identityLabel } from './canvasModels.js';
import {
  buildJoinCardPresentation,
  buildNodeSecondLineMeta,
  canvasContent,
  canvasDensity,
  canvasUsage,
  computePlanEdgeFlowState,
  estimatePlanNodeDefaultSize,
  findNonOverlapPositionForNewItem,
  formatMultiDeleteConfirmMessage,
  isCanvasNodeDraggable,
  isMarkdownMaterialBodyOverLimit,
  isMaterialBodyOverLimit,
  isValidMeasuredNodeBox,
  partitionPlanNodesForDelete,
  plannedModelRequest,
  projectionLabel,
  reconcileCanvasSelection,
  reconcilePlanNodePositions,
  resolvePlanEdgeLinePattern,
  resolvePlanNodeRectSize,
  selectForegroundInMarquee,
  shouldFitCanvas,
  shouldRenderPlanOutHandle,
} from './canvasViewModel.js';

describe('reconcileCanvasSelection (AC-1)', () => {
  it('returns changed=false when selected ID sets match previous state (idempotent anti-loop)', () => {
    const res = reconcileCanvasSelection(
      [
        { id: 'w-1', kindTag: 'planNode', nodeKind: 'work' },
        { id: 'mat-1', kindTag: 'bbMaterial' },
      ],
      ['w-1' as PlanNodeId],
      ['mat-1'],
    );
    expect(res.changed).toBe(false);
    expect(res.sidecarChanged).toBe(false);
    expect(res.planChanged).toBe(false);
    expect(res.addedPlanIds).toEqual([]);
    expect(res.removedPlanIds).toEqual([]);
  });

  it('isolates bbMaterial from planNode and excludes root node', () => {
    const res = reconcileCanvasSelection(
      [
        { id: 'root', kindTag: 'planNode', nodeKind: 'root' },
        { id: 'w-1', kindTag: 'planNode', nodeKind: 'work' },
        { id: 'w-2', kindTag: 'planNode', nodeKind: 'work' },
        { id: 'mat-1', kindTag: 'bbMaterial' },
      ],
      ['w-1' as PlanNodeId],
      [],
    );
    expect(res.changed).toBe(true);
    expect(res.sidecarChanged).toBe(true);
    expect(res.planChanged).toBe(true);
    expect(res.nextSidecarIds).toEqual(['mat-1']);
    expect(res.addedPlanIds).toEqual(['w-2']);
    expect(res.removedPlanIds).toEqual([]);
  });

  it('[PLAN-B06] drops stale members when narrowing a selection', () => {
    const res = reconcileCanvasSelection(
      [{ id: 'w-1', kindTag: 'planNode', nodeKind: 'work' }],
      ['w-1' as PlanNodeId, 'w-2' as PlanNodeId],
      ['mat-1'],
    );
    expect(res.removedPlanIds).toEqual(['w-2']);
    expect(res.nextSidecarIds).toEqual([]);
  });
});

describe('computePlanEdgeFlowState (AC-2)', () => {
  it('never animates outgoing edges when target is completed or pending (even from running root)', () => {
    expect(computePlanEdgeFlowState({ targetStatus: 'completed', dashed: false })).toEqual({
      isFlowing: false,
      isConflict: false,
      isDraft: false,
      animated: false,
    });
    expect(computePlanEdgeFlowState({ targetStatus: 'pending', dashed: false })).toEqual({
      isFlowing: false,
      isConflict: false,
      isDraft: false,
      animated: false,
    });
  });

  it('animates only when target is running or resolving merge conflict and not draft', () => {
    expect(computePlanEdgeFlowState({ targetStatus: 'running', dashed: false }).animated).toBe(true);
    expect(
      computePlanEdgeFlowState({
        targetStatus: 'completed',
        targetEffectiveMergeStatus: 'resolving',
        dashed: false,
      }).animated,
    ).toBe(true);
    expect(computePlanEdgeFlowState({ targetStatus: 'running', dashed: true })).toEqual({
      isFlowing: false,
      isConflict: false,
      isDraft: true,
      animated: false,
    });
  });

  it('marks conflict when target effective merge status is conflict', () => {
    const state = computePlanEdgeFlowState({
      targetStatus: 'completed',
      targetEffectiveMergeStatus: 'conflict',
      dashed: false,
    });
    expect(state.isConflict).toBe(true);
    expect(state.animated).toBe(false);
  });
});

describe('resolvePlanEdgeLinePattern [PLAN-B14]', () => {
  it('[PLAN-B14] renders static dashed lines for dependency edges targeting draft, pending, or waiting nodes', () => {
    const depKinds = ['branch', 'join', 'land', 'input', 'sys', 'wait', 'wait_blocks'] as const;
    const unexecutedStatuses = ['draft', 'pending', 'waiting'] as const;

    for (const kind of depKinds) {
      for (const targetStatus of unexecutedStatuses) {
        expect(
          resolvePlanEdgeLinePattern({
            kind,
            targetStatus,
            dashed: kind === 'wait' || kind === 'wait_blocks',
          }),
        ).toBe('static_dashed');
      }
    }

    expect(
      resolvePlanEdgeLinePattern({
        kind: 'branch',
        targetStatus: 'completed',
        targetDraft: true,
        dashed: false,
      }),
    ).toBe('static_dashed');
  });

  it('[PLAN-B14] keeps flowing dashed lines for running and resolving targets', () => {
    expect(
      resolvePlanEdgeLinePattern({
        kind: 'branch',
        targetStatus: 'running',
        dashed: false,
      }),
    ).toBe('flowing_dashed');

    expect(
      resolvePlanEdgeLinePattern({
        kind: 'land',
        targetStatus: 'completed',
        targetEffectiveMergeStatus: 'resolving',
        dashed: false,
      }),
    ).toBe('flowing_dashed');
  });

  it('[PLAN-B14] renders solid lines for completed and terminal targets including wait edges', () => {
    const terminalStatuses = ['completed', 'failed', 'cancelled', 'archived', 'superseded'] as const;
    for (const targetStatus of terminalStatuses) {
      expect(
        resolvePlanEdgeLinePattern({
          kind: 'branch',
          targetStatus,
          dashed: false,
        }),
      ).toBe('solid');
      expect(
        resolvePlanEdgeLinePattern({
          kind: 'wait_blocks',
          targetStatus,
          dashed: true,
        }),
      ).toBe('solid');
    }
  });

  it('[PLAN-B14] preserves independent source_ref fine-dotted semantics across all target statuses', () => {
    for (const targetStatus of ['draft', 'pending', 'waiting', 'running', 'completed'] as const) {
      expect(
        resolvePlanEdgeLinePattern({
          kind: 'source_ref',
          targetStatus,
          dashed: true,
        }),
      ).toBe('source_ref');
    }
  });
});

describe('Material snapshot 5-line collapse [PLAN-B03]', () => {
  it('detects when material snapshot summary exceeds 5 lines', () => {
    const sixLines = '1\n2\n3\n4\n5\n6';
    expect(isMaterialBodyOverLimit(sixLines, 120)).toBe(true);
    expect(isMaterialBodyOverLimit('1\n2\n3', 54)).toBe(false);
  });
});

describe('Canvas free drag & non-overlap new item placement [PLAN-B09][PLAN-B10]', () => {
  it('allows dragging nodes in select and hand modes without any extra toggle, disabling only in pen mode [PLAN-B10]', () => {
    expect(isCanvasNodeDraggable('select')).toBe(true);
    expect(isCanvasNodeDraggable('hand')).toBe(true);
    expect(isCanvasNodeDraggable('pen')).toBe(false);
  });

  it('places a newly added material or node at a non-overlapping free spot without moving existing items [PLAN-B10]', () => {
    const existing = [
      { x: 100, y: 100, width: 328, height: 148 },
      { x: 460, y: 100, width: 210, height: 88 },
    ];

    // Non-overlapping desired position stays exact
    expect(
      findNonOverlapPositionForNewItem({
        id: 'sticky-free',
        desired: { x: 800, y: 100, width: 210, height: 88 },
        existingObstacles: existing,
      }),
    ).toEqual({ x: 800, y: 100 });

    // Overlapping desired position shifts away from existing obstacles
    const placed = findNonOverlapPositionForNewItem({
      id: 'sticky-overlap',
      desired: { x: 150, y: 120, width: 210, height: 88 },
      existingObstacles: existing,
    });
    const placedRect = { x: placed.x, y: placed.y, width: 210, height: 88 };
    for (const obs of existing) {
      const overlaps =
        placedRect.x < obs.x + obs.width &&
        placedRect.x + placedRect.width > obs.x &&
        placedRect.y < obs.y + obs.height &&
        placedRect.y + placedRect.height > obs.y;
      expect(overlaps).toBe(false);
    }
  });

  it('preserves persisted manualPositions and existing prevPositions across layout updates, only placing new nodes [PLAN-B09][PLAN-B10]', () => {
    const result = reconcilePlanNodePositions({
      nodeIds: ['root', 'work-1', 'draft-2', 'join-3', 'new-work-4'],
      elkPositions: {
        root: { x: 10, y: 10 },
        'work-1': { x: 300, y: 10 },
        'draft-2': { x: 300, y: 200 },
        'join-3': { x: 700, y: 100 },
        'new-work-4': { x: 500, y: 300 }, // overlaps manual work-1 below
      },
      prevPositions: {
        root: { x: 20, y: 40 },
        'draft-2': { x: 280, y: 240 },
      },
      manualPositions: {
        'work-1': { x: 500, y: 300 },
        'join-3': { x: 900, y: 150 },
      },
      nodeSizes: {
        root: { width: 220, height: 114 },
        'work-1': { width: 328, height: 148 },
        'draft-2': { width: 328, height: 148 },
        'join-3': { width: 328, height: 148 },
        'new-work-4': { width: 328, height: 148 },
      },
      materialRects: [{ x: 500, y: 480, width: 210, height: 88 }],
    });

    // Persisted manual & existing positions are never overwritten by ELK
    expect(result['root']).toEqual({ x: 20, y: 40 });
    expect(result['work-1']).toEqual({ x: 500, y: 300 });
    expect(result['draft-2']).toEqual({ x: 280, y: 240 });
    expect(result['join-3']).toEqual({ x: 900, y: 150 });

    // New node avoids overlapping work-1 (500, 300, 328x148)
    const newPos = result['new-work-4']!;
    const overlapsWork1 =
      newPos.x < 500 + 328 && newPos.x + 328 > 500 && newPos.y < 300 + 148 && newPos.y + 148 > 300;
    expect(overlapsWork1).toBe(false);
  });

  it('uses fresh ELK positions for all nodes when forceReset is true [PLAN-B10]', () => {
    const result = reconcilePlanNodePositions({
      nodeIds: ['root', 'work-1'],
      elkPositions: {
        root: { x: 36, y: 36 },
        'work-1': { x: 360, y: 36 },
      },
      prevPositions: {
        root: { x: 100, y: 100 },
      },
      manualPositions: {
        'work-1': { x: 800, y: 500 },
      },
      nodeSizes: {},
      materialRects: [],
      forceReset: true,
    });
    expect(result).toEqual({
      root: { x: 36, y: 36 },
      'work-1': { x: 360, y: 36 },
    });
  });

  it('expands serial draft nodes to the right of a manually moved planner node without moving history [PLAN-B10][PLAN-C02]', () => {
    const result = reconcilePlanNodePositions({
      nodeIds: ['root', 'planner-1', 'draft-a', 'draft-b'],
      elkPositions: {
        root: { x: 36, y: 36 },
        'planner-1': { x: 300, y: 36 },
        'draft-a': { x: 586, y: 19 },
        'draft-b': { x: 972, y: 19 },
      },
      prevPositions: {
        root: { x: 36, y: 36 },
      },
      manualPositions: {
        'planner-1': { x: 900, y: 600 },
      },
      nodeSizes: {
        root: { width: 220, height: 112 },
        'planner-1': { width: 200, height: 84 },
        'draft-a': { width: 300, height: 118 },
        'draft-b': { width: 300, height: 118 },
      },
      materialRects: [],
      edges: [
        { from: 'root', to: 'planner-1' },
        { from: 'planner-1', to: 'draft-a' },
        { from: 'draft-a', to: 'draft-b' },
      ],
    });

    // Historical nodes remain untouched
    expect(result['root']).toEqual({ x: 36, y: 36 });
    expect(result['planner-1']).toEqual({ x: 900, y: 600 });
    // Serial draft-a right of planner-1 (900 + 200 + 56 = 1156), vertically centered (600 + 42 - 59 = 583)
    expect(result['draft-a']).toEqual({ x: 1156, y: 583 });
    // Serial draft-b right of draft-a (1156 + 300 + 56 = 1512), vertically centered with draft-a
    expect(result['draft-b']).toEqual({ x: 1512, y: 583 });
  });

  it('aligns parallel draft nodes in the same column centered vertically, and centers join node to the right [PLAN-B10][PLAN-C02]', () => {
    const result = reconcilePlanNodePositions({
      nodeIds: ['planner-1', 'p-1', 'p-2', 'p-1-next', 'join-1'],
      elkPositions: {
        'planner-1': { x: 36, y: 36 },
        'p-1': { x: 322, y: 36 },
        'p-2': { x: 322, y: 202 },
        'p-1-next': { x: 708, y: 36 },
        'join-1': { x: 1094, y: 120 },
      },
      prevPositions: {},
      manualPositions: {
        'planner-1': { x: 500, y: 400 },
      },
      nodeSizes: {
        'planner-1': { width: 200, height: 84 },
        'p-1': { width: 300, height: 118 },
        'p-2': { width: 300, height: 118 },
        'p-1-next': { width: 300, height: 118 },
        'join-1': { width: 280, height: 114 },
      },
      materialRects: [],
      edges: [
        { from: 'planner-1', to: 'p-1' },
        { from: 'planner-1', to: 'p-2' },
        { from: 'p-1', to: 'p-1-next' },
        { from: 'p-1-next', to: 'join-1' },
        { from: 'p-2', to: 'join-1' },
      ],
      gap: 48,
    });

    expect(result['planner-1']).toEqual({ x: 500, y: 400 });
    // Parallel p-1 and p-2 share same column x = 500 + 200 + 56 = 756, centered around planner centerY = 442
    // totalH = 118 + 48 + 118 = 284 => startY = 442 - 142 = 300
    expect(result['p-1']).toEqual({ x: 756, y: 300 });
    expect(result['p-2']).toEqual({ x: 756, y: 466 });
    // p-1-next is in col 1 (x = 756 + 300 + 56 = 1112) aligned with p-1
    expect(result['p-1-next']).toEqual({ x: 1112, y: 300 });
    // join-1 is in col 2 (x = 1112 + 300 + 56 = 1468) centered vertically between p-1-next (300..418) and p-2 (466..584) => center 442 => y = 385
    expect(result['join-1']).toEqual({ x: 1468, y: 385 });
  });

  it('avoids nearby historical nodes and materials without moving them, and supports negative pan/zoom coordinates [PLAN-B10][PLAN-C02]', () => {
    const result = reconcilePlanNodePositions({
      nodeIds: ['planner-1', 'old-node', 'draft-1', 'draft-2'],
      elkPositions: {
        'planner-1': { x: 36, y: 36 },
        'old-node': { x: 322, y: 36 },
        'draft-1': { x: 322, y: 200 },
        'draft-2': { x: 708, y: 200 },
      },
      prevPositions: {
        'old-node': { x: -114, y: -217 }, // blocks ideal spot right of planner-1 at (-400, -200)
      },
      manualPositions: {
        'planner-1': { x: -400, y: -200 },
      },
      nodeSizes: {
        'planner-1': { width: 200, height: 84 },
        'old-node': { width: 300, height: 118 },
        'draft-1': { width: 300, height: 118 },
        'draft-2': { width: 300, height: 118 },
      },
      materialRects: [{ x: -114, y: -51, width: 220, height: 96 }],
      edges: [
        { from: 'planner-1', to: 'draft-1' },
        { from: 'draft-1', to: 'draft-2' },
      ],
      gap: 48,
    });

    // Historical nodes & planner stay put at negative coordinates
    expect(result['planner-1']).toEqual({ x: -400, y: -200 });
    expect(result['old-node']).toEqual({ x: -114, y: -217 });

    // draft-1 avoids both old-node and materialRect
    const d1 = result['draft-1']!;
    const overlapsOld = d1.x < -114 + 300 && d1.x + 300 > -114 && d1.y < -217 + 118 && d1.y + 118 > -217;
    const overlapsMat = d1.x < -114 + 220 && d1.x + 300 > -114 && d1.y < -51 + 96 && d1.y + 118 > -51;
    expect(overlapsOld).toBe(false);
    expect(overlapsMat).toBe(false);

    // draft-2 is placed to the right of draft-1
    const d2 = result['draft-2']!;
    expect(d2.x).toBeGreaterThan(d1.x + 300);
  });
});

describe('Plan node sizing, measurement validation, and handle visibility [PLAN-B11]', () => {
  it('returns unified default widths and heights aligned with CSS card specs', () => {
    for (const kind of ['root', 'land', 'wait'] as const) {
      expect(estimatePlanNodeDefaultSize({ kind })).toEqual({ width: 260, height: 44 });
    }
    for (const kind of [
      'planner',
      'work',
      'run',
      'join',
      'branch_fork',
      'branch_merge',
      'lock_acquire',
      'lock_release',
    ] as const) {
      expect(estimatePlanNodeDefaultSize({ kind })).toEqual({ width: 260, height: 68 });
    }
  });

  it('resolves rect sizes consistently with override > measured > default priority', () => {
    expect(resolvePlanNodeRectSize({ kind: 'land' }, { measuredWidth: 280, measuredHeight: 164 })).toEqual({
      width: 280,
      height: 164,
    });
    expect(
      resolvePlanNodeRectSize(
        { kind: 'work', workId: 'w-1' },
        { overrideWidth: 400, overrideHeight: 260, measuredWidth: 328, measuredHeight: 180 },
      ),
    ).toEqual({ width: 400, height: 260 });
  });

  it('accepts tall measured cards (> defaultHeight + 80) while rejecting degenerate measurements', () => {
    expect(isValidMeasuredNodeBox(328, 320)).toBe(true);
    expect(isValidMeasuredNodeBox(280, 240)).toBe(true);
    expect(isValidMeasuredNodeBox(0, 120)).toBe(false);
    expect(isValidMeasuredNodeBox(328, 10)).toBe(false);
    expect(isValidMeasuredNodeBox(Number.NaN, 150)).toBe(false);
  });

  it('hides right output handle on terminal land nodes unless they have outgoing edges', () => {
    expect(shouldRenderPlanOutHandle('land', false)).toBe(false);
    expect(shouldRenderPlanOutHandle('land', true)).toBe(true);
    expect(shouldRenderPlanOutHandle('root', false)).toBe(true);
    expect(shouldRenderPlanOutHandle('work', false)).toBe(true);
    expect(shouldRenderPlanOutHandle('join', false)).toBe(true);
  });
});

it('[PLAN-B11] limits conversation content to a linked reply and distinguishes missing usage', () => {
  const base = {
    id: asPlanNodeId('a'),
    title: '标题',
    draft: false,
    status: 'completed',
    goal: '不要显示提示词',
  } as const;
  expect(canvasContent({ ...base, kind: 'run', deliverySummary: '启动失败' })).toBeUndefined();
  expect(canvasContent({ ...base, kind: 'run', runId: asRunId('r'), deliverySummary: '回复' })).toBe('回复');
  expect(canvasContent({ ...base, kind: 'work', folded: false, deliverySummary: '步骤输出' })).toBe(
    '步骤输出',
  );
  expect(canvasContent({ ...base, kind: 'branch_merge', targetBranch: 'main' })).toContain('合回分支 → main');
  expect(canvasUsage([])).toContain('未上报');
  const usage = {
    status: 'complete',
    totalTokens: 12,
    inputTokens: 8,
    outputTokens: 4,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    turnCount: 1,
    reportedTurnCount: 1,
    unreportedTurnCount: 0,
  } as const;
  expect(canvasUsage([{ model: 'A', usage }, { model: 'A', usage }, { model: 'B' }])).toBe(
    'A / B · 24 Token（部分）',
  );
});

it('[PLAN-B11] buildNodeSecondLineMeta formats agent alias, model tooltip, tokens, and timing states', () => {
  const empty = buildNodeSecondLineMeta({
    agentNames: [],
    models: [],
    runs: [],
  });
  expect(renderToStaticMarkup(createElement(CanvasNodeSecondLine, { meta: empty }))).toBe('');
  expect(
    renderToStaticMarkup(createElement(CanvasNodeSecondLine, { meta: empty, showEmpty: true })),
  ).toContain('>—</div>');
  expect(empty).toEqual({
    agentAlias: '—',
    modelTooltip: '模型：—',
    tokenText: '—',
    tokenTooltip: '尚无 Token 用量记录',
    hasDurationData: false,
  });

  const draftWithAgent = buildNodeSecondLineMeta({
    agentNames: ['前端开发'],
    models: ['gpt-6.3-astra'],
    runs: [],
  });
  expect(renderToStaticMarkup(createElement(CanvasNodeSecondLine, { meta: empty, work: true }))).toBe('');
  const workInfo = renderToStaticMarkup(
    createElement(CanvasNodeSecondLine, { meta: draftWithAgent, work: true }),
  );
  expect(workInfo).toContain('class="work-agent">前端开发</span>');
  // The card renders the shared model badge separately from usage.
  expect(workInfo).not.toContain('gpt-6.3-astra');
  expect(workInfo).not.toContain('work-metrics');
  expect(draftWithAgent.agentAlias).toBe('前端开发');
  expect(draftWithAgent.modelTooltip).toBe('模型：gpt-6.3-astra');
  expect(draftWithAgent.tokenText).toBe('—');
  expect(draftWithAgent.hasDurationData).toBe(false);

  const running = buildNodeSecondLineMeta({
    agentNames: ['前端开发'],
    models: ['fallback-model'],
    runs: [
      {
        model: 'gpt-6.3-astra',
        timing: { accumulatedActiveMs: 5_000, activeSegmentStartedAtMs: 10_000 },
        usage: {
          status: 'complete',
          totalTokens: 1_500,
          inputTokens: 1_000,
          outputTokens: 500,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          turnCount: 1,
          reportedTurnCount: 1,
          unreportedTurnCount: 0,
        },
      },
    ],
  });
  expect(running.agentAlias).toBe('前端开发');
  expect(running.modelTooltip).toBe('模型：已记录 · gpt-6.3-astra');
  expect(running.tokenText).toBe('1.5k Token');
  expect(running.timing).toEqual({ accumulatedActiveMs: 5_000, activeSegmentStartedAtMs: 10_000 });
  expect(running.hasDurationData).toBe(true);

  const paused = buildNodeSecondLineMeta({
    agentNames: ['架构师'],
    models: ['gpt-6.3-astra'],
    runs: [
      {
        model: 'gpt-6.3-astra',
        timing: { accumulatedActiveMs: 12_000, activeSegmentStartedAtMs: null },
      },
    ],
  });
  expect(paused.timing?.activeSegmentStartedAtMs).toBeNull();
  expect(paused.timing?.accumulatedActiveMs).toBe(12_000);
  expect(paused.hasDurationData).toBe(true);
  expect(paused.tokenText).toBe('—');

  const unreported = buildNodeSecondLineMeta({
    agentNames: ['测试'],
    models: [],
    runs: [
      {
        model: 'gpt-6.3-astra',
        activeDurationMs: 3_200,
        usage: {
          status: 'unreported',
          totalTokens: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          turnCount: 1,
          reportedTurnCount: 0,
          unreportedTurnCount: 1,
        },
      },
    ],
    isTerminal: true,
  });
  expect(unreported.tokenText).toBe('Token 未上报');
  expect(unreported.timing?.accumulatedActiveMs).toBe(3_200);
  expect(unreported.hasDurationData).toBe(true);
});

describe('multi-select annotation reconciliation & unified delete [PLAN-B06] [PLAN-B13]', () => {
  it('preserves selected background annotation IDs when ReactFlow updates foreground selection', () => {
    const annoIds = new Set(['anno-1', 'anno-2']);
    const res = reconcileCanvasSelection(
      [{ id: 'w-1', kindTag: 'planNode', nodeKind: 'work' }],
      [],
      ['anno-1'],
      annoIds,
    );
    expect(res.changed).toBe(true);
    expect(res.addedPlanIds).toEqual(['w-1']);
    expect(res.nextSidecarIds).toEqual(['anno-1']);
  });

  it('formats unified delete confirmation message with only non-zero counts and cascade warning', () => {
    expect(formatMultiDeleteConfirmMessage({ nodeCount: 2, materialCount: 1, annotationCount: 3 })).toBe(
      '确认删除选中的 2 个节点、1 个素材、3 个注释区域？未选中的下游草稿节点可能被级联删除，节点删除/归档后不可撤销。',
    );
    expect(formatMultiDeleteConfirmMessage({ nodeCount: 0, materialCount: 0, annotationCount: 2 })).toBe(
      '确认删除选中的 2 个注释区域？',
    );
  });

  it('supports partial-intersection foreground marquee with additive and subtractive toggling', () => {
    const fgNodes = [
      { id: 'root', kindTag: 'planNode', nodeKind: 'root', rect: { x: 0, y: 0, width: 220, height: 100 } },
      { id: 'w-1', kindTag: 'planNode', nodeKind: 'work', rect: { x: 100, y: 100, width: 328, height: 148 } },
      { id: 'mat-1', kindTag: 'bbMaterial', rect: { x: 500, y: 100, width: 280, height: 160 } },
    ];
    // Partial intersection on w-1 edge selects w-1, excludes root
    const first = selectForegroundInMarquee(
      { x: 10, y: 10, width: 120, height: 120 },
      fgNodes,
      [],
      [],
      false,
    );
    expect(first).toEqual({ nextPlanIds: ['w-1'], nextMaterialIds: [] });

    // Additive marquee hitting mat-1 preserves w-1 and adds mat-1
    const added = selectForegroundInMarquee(
      { x: 480, y: 120, width: 40, height: 40 },
      fgNodes,
      first.nextPlanIds,
      first.nextMaterialIds,
      true,
    );
    expect(added).toEqual({ nextPlanIds: ['w-1'], nextMaterialIds: ['mat-1'] });

    // Subtractive marquee hitting w-1 removes w-1 while keeping mat-1
    const subtracted = selectForegroundInMarquee(
      { x: 110, y: 110, width: 20, height: 20 },
      fgNodes,
      added.nextPlanIds,
      added.nextMaterialIds,
      true,
    );
    expect(subtracted).toEqual({ nextPlanIds: [], nextMaterialIds: ['mat-1'] });
  });

  it('partitions selected plan nodes into join-first order and excludes root', () => {
    const { joinNodes, branchNodes } = partitionPlanNodesForDelete([
      { id: asPlanNodeId('root'), kind: 'root', title: '根', status: 'completed', draft: false },
      { id: asPlanNodeId('w-1'), kind: 'work', title: '任务', status: 'pending', draft: true },
      { id: asPlanNodeId('j-1'), kind: 'join', title: '汇合', status: 'pending', draft: true },
    ] as never);
    expect(joinNodes.map((n) => n.id)).toEqual(['j-1']);
    expect(branchNodes.map((n) => n.id)).toEqual(['w-1']);
  });

  it('[PLAN-B01] disables node dragging in pen, eraser, and rect-eraser modes while allowing select and hand', () => {
    expect(isCanvasNodeDraggable('select')).toBe(true);
    expect(isCanvasNodeDraggable('hand')).toBe(true);
    expect(isCanvasNodeDraggable('pen')).toBe(false);
    expect(isCanvasNodeDraggable('eraser')).toBe(false);
    expect(isCanvasNodeDraggable('rect-eraser')).toBe(false);
  });

  it('[PLAN-B03] checks markdown material body height limit without line-count truncation', () => {
    expect(isMarkdownMaterialBodyOverLimit(96)).toBe(false);
    expect(isMarkdownMaterialBodyOverLimit(118)).toBe(false);
    expect(isMarkdownMaterialBodyOverLimit(119)).toBe(true);
  });

  it.each(['resolving', 'resolved'] as const)(
    '[PLAN-B17] [GIT-R01] 历史合入状态 %s 在缺失租约摘要时仍阻塞汇合',
    (mergeStatus) => {
      const dep = {
        id: asPlanNodeId('source'),
        folded: false,
        workId: asWorkId('previous-work'),
        kind: 'work',
        title: '历史分支',
        status: 'completed',
        draft: false,
        mergeStatus,
      } as const;
      const join = {
        id: asPlanNodeId('join'),
        kind: 'join',
        title: '汇合',
        status: 'waiting',
        draft: false,
        dependsOn: [dep.id],
      } as const;
      const card = buildJoinCardPresentation([dep, join], join, {});
      expect(card.progressText).toBe('已完成 0/1');
      expect(card.badgeLabel).toBe('上游冲突');
      expect(card.blockSummary).toContain('合入冲突');
      expect(card.details).toMatchObject([
        { id: dep.id, ready: false, statusLabel: '合入冲突', mergeStatus: 'conflict' },
      ]);
    },
  );

  it('[PLAN-B17] builds join card presentation with completion count, block priority, and empty/invalid states', () => {
    const depA = {
      id: asPlanNodeId('w-a'),
      kind: 'work',
      title: '前端开发',
      status: 'completed',
      draft: false,
    };
    const depB = {
      id: asPlanNodeId('w-b'),
      kind: 'work',
      title: '后端开发',
      status: 'failed',
      draft: false,
    };
    const depC = {
      id: asPlanNodeId('w-c'),
      kind: 'work',
      title: '分支合入任务',
      status: 'completed',
      mergeStatus: 'conflict',
      draft: false,
    };
    const joinBlocked = {
      id: asPlanNodeId('j-1'),
      kind: 'join',
      title: '汇合',
      status: 'waiting',
      draft: false,
      dependsOn: [depA.id, depB.id, depC.id],
    } as const;

    const blockedPres = buildJoinCardPresentation(
      [depA, depB, depC, joinBlocked] as never,
      joinBlocked as never,
    );
    expect(blockedPres.progressText).toBe('已完成 1/3');
    expect(blockedPres.badgeLabel).toBe('上游冲突');
    expect(blockedPres.badgeTone).toBe('red');
    expect(blockedPres.blockSummary).toContain('分支合入任务');

    const emptyJoin = { ...joinBlocked, dependsOn: [] };
    const emptyPres = buildJoinCardPresentation([emptyJoin] as never, emptyJoin as never);
    expect(emptyPres.badgeLabel).toBe('暂无上游依赖');
    expect(emptyPres.progressText).toBe('暂无上游依赖');
  });
});

it('[PLAN-B24] plan cards preserve custom dimensions across node kinds', () => {
  for (const kind of [
    'root',
    'planner',
    'work',
    'run',
    'branch_fork',
    'branch_merge',
    'lock_acquire',
    'lock_release',
    'join',
    'wait',
    'land',
  ] as const) {
    const sizes = { overrideWidth: 490, overrideHeight: 260, measuredWidth: 490, measuredHeight: 260 };
    expect(resolvePlanNodeRectSize({ kind }, sizes)).toEqual({ width: 490, height: 260 });
  }
});

it('[PLAN-B23] fits once unless a restored viewport or a user gesture wins the layout race', () => {
  let count = 0;
  let hasMoved = false;
  for (const _ of ['initial', 'content', 'topology']) {
    if (shouldFitCanvas({ explicit: false, hasViewport: false, hasMoved })) {
      count++;
      hasMoved = true;
    }
  }
  expect(count).toBe(1);
  expect(shouldFitCanvas({ explicit: false, hasViewport: true, hasMoved: false })).toBe(false);
  expect(shouldFitCanvas({ explicit: false, hasViewport: false, hasMoved: true })).toBe(false);
  expect(shouldFitCanvas({ explicit: true, hasViewport: true, hasMoved: true })).toBe(true);
});

it('[PLAN-B29] distinguishes frozen projections and never fills missing history from a profile', () => {
  const config = {
    engine: 'codex',
    target: { kind: 'model', id: 'stored' },
    sources: {},
    fast: 'off',
    reasoningEffort: 'high',
    autoCompact: { kind: 'tokens', tokens: 340000 },
  } as const;
  expect(projectionLabel({ kind: 'expected', config })).toContain('预计使用 · stored');
  expect(projectionLabel({ kind: 'recorded', config })).toBe(
    '已记录 · stored · 推理 高 · 高速关闭 · 压缩 340000',
  );
  expect(projectionLabel({ kind: 'unknown', legacyModel: 'legacy' })).toBe('已记录 · legacy');
  expect(projectionLabel({ kind: 'unknown' })).toBe('—');
  expect(
    buildNodeSecondLineMeta({ runs: [{}], models: ['current'], agentNames: [], isTerminal: true })
      .modelTooltip,
  ).toBe('模型：—');
});

it('[PLAN-B29] renders an unmodified active profile for a pending task and isolates node previews by workspace', () => {
  const ws = asWorkspaceId('here');
  const base = plannedModelRequest('developer', 'codex', { workspaceId: ws });
  const other = plannedModelRequest('developer', 'codex', { workspaceId: asWorkspaceId('other') });
  const custom = plannedModelRequest('developer', 'codex', { workspaceId: ws, override: { model: 'other' } });
  expect(base.request).toEqual({ engine: 'codex', agentRef: 'developer', workspaceId: ws });
  expect(new Set([base.key, other.key, custom.key]).size).toBe(3);
  const config = {
    engine: 'codex',
    target: { kind: 'model', id: 'main' },
    sources: {},
    reasoningEffort: 'high',
    fast: 'off',
  } as const;
  const label = identityLabel(expectedIdentity(new Map(), base.key, 'codex', config));
  expect(label).toContain('预计使用 · main');
  expect(label).toContain('高速关闭');
  expect(expectedIdentity(new Map([[base.key, config]]), custom.key, 'codex').config).toEqual({});
  const meta = buildNodeSecondLineMeta({
    runs: [],
    models: [identityLabel(expectedIdentity(new Map([[base.key, config]]), base.key, 'codex'))],
    agentNames: ['开发'],
    isTerminal: false,
  });
  expect(renderToStaticMarkup(createElement(CanvasNodeSecondLine, { meta }))).toContain(
    `title="模型：${label}"`,
  );
});

it('[PLAN-B30] 缩放分档仅改变信息密度，保留手动尺寸', () => {
  const size = { overrideWidth: 362, overrideHeight: 218 };
  expect(canvasDensity(0.18)).toBe('normal');
  expect([0.59, 0.6, 1, 1.01].map((zoom) => canvasDensity(zoom, true))).toEqual([
    'compact',
    'normal',
    'normal',
    'detail',
  ]);
  expect(resolvePlanNodeRectSize({ kind: 'work' }, size)).toEqual({ width: 362, height: 218 });
});

it('[PLAN-B33] preserves each concurrent timing segment without counting paused intervals', () => {
  const runs = [100, 200, null].map((activeSegmentStartedAtMs) => ({
    timing: { accumulatedActiveMs: 900, activeSegmentStartedAtMs },
  }));
  const meta = buildNodeSecondLineMeta({ agentNames: [], models: [], runs });
  expect(meta.timing).toEqual({ accumulatedActiveMs: 2700, activeSegmentStartedAtMs: 200 });
  expect(meta.concurrentStarts).toEqual([100]);
  const frozen = buildNodeSecondLineMeta({
    agentNames: [],
    models: [],
    runs,
    timing: { accumulatedActiveMs: 1000, activeSegmentStartedAtMs: null },
  });
  expect(frozen.concurrentStarts).toBeUndefined();
  expect(frozen.timing?.accumulatedActiveMs).toBe(1000);
});
