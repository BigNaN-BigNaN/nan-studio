import {
  asPlanNodeId,
  asRunId,
  type CanvasStickyNote,
  getStickyDisplayTitle,
  normalizeStickyTitle,
  type PlanNodeId,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import {
  canvasContent,
  canvasUsage,
  computePlanEdgeFlowState,
  computeStickyTextareaHeightPx,
  estimatePlanNodeDefaultSize,
  findNonOverlapPositionForNewItem,
  isCanvasNodeDraggable,
  isStickyBodyOverLimit,
  isValidMeasuredNodeBox,
  reconcileCanvasSelection,
  reconcilePlanNodePositions,
  resolvePlanNodeRectSize,
  shouldClampStickyBody,
  shouldEnterStickyBodyEdit,
  shouldRenderPlanOutHandle,
  shouldShowStickyExpandToggle,
} from './canvasViewModel.js';

describe('reconcileCanvasSelection (AC-1)', () => {
  it('returns changed=false when selected ID sets match previous state (idempotent anti-loop)', () => {
    const res = reconcileCanvasSelection(
      [
        { id: 'w-1', kindTag: 'planNode', nodeKind: 'work' },
        { id: 'sticky-1', kindTag: 'bbSticky' },
      ],
      ['w-1' as PlanNodeId],
      ['sticky-1'],
    );
    expect(res.changed).toBe(false);
    expect(res.sidecarChanged).toBe(false);
    expect(res.planChanged).toBe(false);
    expect(res.addedPlanIds).toEqual([]);
    expect(res.removedPlanIds).toEqual([]);
  });

  it('isolates bbSticky from planNode and excludes root node', () => {
    const res = reconcileCanvasSelection(
      [
        { id: 'root', kindTag: 'planNode', nodeKind: 'root' },
        { id: 'w-1', kindTag: 'planNode', nodeKind: 'work' },
        { id: 'w-2', kindTag: 'planNode', nodeKind: 'work' },
        { id: 'sticky-1', kindTag: 'bbSticky' },
      ],
      ['w-1' as PlanNodeId],
      [],
    );
    expect(res.changed).toBe(true);
    expect(res.sidecarChanged).toBe(true);
    expect(res.planChanged).toBe(true);
    expect(res.nextSidecarIds).toEqual(['sticky-1']);
    expect(res.addedPlanIds).toEqual(['w-2']);
    expect(res.removedPlanIds).toEqual([]);
  });

  it('[PLAN-B06] drops stale members when narrowing a selection', () => {
    const res = reconcileCanvasSelection(
      [{ id: 'w-1', kindTag: 'planNode', nodeKind: 'work' }],
      ['w-1' as PlanNodeId, 'w-2' as PlanNodeId],
      ['sticky-1'],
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

describe('Sticky note untitled & 6-line collapse (AC-4.3)', () => {
  it('treats blank or legacy default title as untitled', () => {
    const blankSticky: CanvasStickyNote = {
      id: 's-1',
      x: 0,
      y: 0,
      width: 210,
      height: 88,
      color: 'yellow',
      tag: '',
      text: 'hello',
    };
    expect(getStickyDisplayTitle(blankSticky)).toBeNull();
    expect(normalizeStickyTitle('   ')).toBe('');
    expect(normalizeStickyTitle('  接口规范  ')).toBe('接口规范');
  });

  it('clamps >6 lines only when not editing and not expanded', () => {
    const sevenLines = '1\n2\n3\n4\n5\n6\n7';
    expect(isStickyBodyOverLimit(sevenLines, 140)).toBe(true);
    expect(isStickyBodyOverLimit('1\n2\n3', 57)).toBe(false);
    expect(shouldClampStickyBody({ isEditingBody: false, isLongContent: true, expandedLong: false })).toBe(
      true,
    );
    expect(shouldClampStickyBody({ isEditingBody: true, isLongContent: true, expandedLong: false })).toBe(
      false,
    );
    expect(shouldClampStickyBody({ isEditingBody: false, isLongContent: true, expandedLong: true })).toBe(
      false,
    );
    expect(shouldShowStickyExpandToggle({ isEditingBody: false, isLongContent: true })).toBe(true);
    expect(shouldShowStickyExpandToggle({ isEditingBody: true, isLongContent: true })).toBe(false);
    expect(shouldShowStickyExpandToggle({ isEditingBody: false, isLongContent: false })).toBe(false);
    expect(computeStickyTextareaHeightPx(24)).toBe(44);
    expect(computeStickyTextareaHeightPx(160)).toBe(160);
  });

  it('enters body edit mode only on non-modifier clicks without drag [PLAN-B03]', () => {
    expect(shouldEnterStickyBodyEdit({ ctrlKey: false, metaKey: false, dragDistancePx: 0 })).toBe(true);
    expect(shouldEnterStickyBodyEdit({ ctrlKey: false, metaKey: false, dragDistancePx: 4 })).toBe(true);
    expect(shouldEnterStickyBodyEdit({ ctrlKey: false, metaKey: false, dragDistancePx: 5 })).toBe(false);
    expect(shouldEnterStickyBodyEdit({ ctrlKey: true, metaKey: false, dragDistancePx: 0 })).toBe(false);
    expect(shouldEnterStickyBodyEdit({ ctrlKey: false, metaKey: true, dragDistancePx: 0 })).toBe(false);
    expect(
      shouldEnterStickyBodyEdit({ ctrlKey: false, metaKey: false, shiftKey: true, dragDistancePx: 0 }),
    ).toBe(false);
  });
});

describe('Canvas free drag & non-overlap new item placement [PLAN-B09][PLAN-B10]', () => {
  it('allows dragging nodes in select and hand modes without any extra toggle, disabling only in pen mode [PLAN-B10]', () => {
    expect(isCanvasNodeDraggable('select')).toBe(true);
    expect(isCanvasNodeDraggable('hand')).toBe(true);
    expect(isCanvasNodeDraggable('pen')).toBe(false);
  });

  it('places a newly added sticky or node at a non-overlapping free spot without moving existing items [PLAN-B10]', () => {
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
      stickyRects: [{ x: 500, y: 480, width: 210, height: 88 }],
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
      stickyRects: [],
      forceReset: true,
    });
    expect(result).toEqual({
      root: { x: 36, y: 36 },
      'work-1': { x: 360, y: 36 },
    });
  });
});

describe('Plan node sizing, measurement validation, and handle visibility [PLAN-B11]', () => {
  it('returns unified default widths and heights aligned with CSS card specs', () => {
    expect(estimatePlanNodeDefaultSize({ kind: 'root' })).toEqual({ width: 220, height: 112 });
    expect(estimatePlanNodeDefaultSize({ kind: 'join' })).toEqual({ width: 280, height: 114 });
    expect(estimatePlanNodeDefaultSize({ kind: 'land' })).toEqual({ width: 280, height: 114 });
    expect(estimatePlanNodeDefaultSize({ kind: 'run' })).toEqual({ width: 300, height: 118 });
    expect(estimatePlanNodeDefaultSize({ kind: 'planner' })).toEqual({ width: 200, height: 84 });
    expect(estimatePlanNodeDefaultSize({ kind: 'branch_fork' })).toEqual({ width: 252, height: 90 });
    expect(estimatePlanNodeDefaultSize({ kind: 'branch_merge' })).toEqual({ width: 252, height: 90 });
    expect(estimatePlanNodeDefaultSize({ kind: 'wait' })).toEqual({ width: 328, height: 114 });
    expect(estimatePlanNodeDefaultSize({ kind: 'work' })).toEqual({ width: 328, height: 114 });
    expect(estimatePlanNodeDefaultSize({ kind: 'work', workId: 'w-1' })).toEqual({ width: 328, height: 148 });
    expect(estimatePlanNodeDefaultSize({ kind: 'work', flowId: 'f-1' })).toEqual({ width: 328, height: 148 });
    expect(estimatePlanNodeDefaultSize({ kind: 'work', workId: 'w-1' }, { isCollapsed: true })).toEqual({
      width: 328,
      height: 46,
    });
    expect(
      estimatePlanNodeDefaultSize(
        { kind: 'work', workId: 'w-1' },
        { isExpanded: true, subflowSize: { width: 520, height: 340 } },
      ),
    ).toEqual({ width: 520, height: 340 });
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
    expect(
      resolvePlanNodeRectSize(
        { kind: 'work', workId: 'w-1' },
        {
          isCollapsed: true,
          overrideWidth: 400,
          overrideHeight: 260,
          measuredWidth: 328,
          measuredHeight: 46,
        },
      ),
    ).toEqual({ width: 328, height: 46 });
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
