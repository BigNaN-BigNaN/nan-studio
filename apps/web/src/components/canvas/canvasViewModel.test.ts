import {
  type CanvasArea,
  type CanvasStickyNote,
  getStickyDisplayTitle,
  normalizeStickyTitle,
  type PlanNodeId,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import type { PlanRenderEdge } from '../../views/planLayout.js';
import {
  buildCollapsedAreaOwnerMap,
  computePlanEdgeFlowState,
  isStickyBodyOverLimit,
  reconcileCanvasSelection,
  remapEdgesForCollapsedAreas,
  shouldClampStickyBody,
} from './canvasViewModel.js';

describe('reconcileCanvasSelection (AC-1)', () => {
  it('returns changed=false when selected ID sets match previous state (idempotent anti-loop)', () => {
    const res = reconcileCanvasSelection(
      [
        { id: 'w-1', kindTag: 'planNode', nodeKind: 'work' },
        { id: 'sticky-1', kindTag: 'bbSticky' },
        { id: 'area-1', kindTag: 'bbArea' },
      ],
      ['w-1' as PlanNodeId],
      ['area-1', 'sticky-1'],
    );
    expect(res.changed).toBe(false);
    expect(res.sidecarChanged).toBe(false);
    expect(res.planChanged).toBe(false);
    expect(res.addedPlanIds).toEqual([]);
    expect(res.removedPlanIds).toEqual([]);
  });

  it('isolates bbArea/bbSticky from planNode and excludes root node', () => {
    const res = reconcileCanvasSelection(
      [
        { id: 'root', kindTag: 'planNode', nodeKind: 'root' },
        { id: 'w-1', kindTag: 'planNode', nodeKind: 'work' },
        { id: 'w-2', kindTag: 'planNode', nodeKind: 'work' },
        { id: 'sticky-1', kindTag: 'bbSticky' },
        { id: 'area-1', kindTag: 'bbArea' },
      ],
      ['w-1' as PlanNodeId],
      [],
    );
    expect(res.changed).toBe(true);
    expect(res.sidecarChanged).toBe(true);
    expect(res.planChanged).toBe(true);
    expect(res.nextSidecarIds).toEqual(['sticky-1', 'area-1']);
    expect(res.addedPlanIds).toEqual(['w-2']);
    expect(res.removedPlanIds).toEqual([]);
  });

  it('ignores single-node selection (< 2) so Ctrl+Click multi-select is preserved', () => {
    const res = reconcileCanvasSelection(
      [{ id: 'w-1', kindTag: 'planNode', nodeKind: 'work' }],
      ['w-1' as PlanNodeId, 'w-2' as PlanNodeId],
      ['sticky-1'],
    );
    expect(res.changed).toBe(false);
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

describe('Area collapsed edge remapping (AC-4.1)', () => {
  const areas: readonly CanvasArea[] = [
    {
      id: 'area-1',
      title: 'Auth',
      color: 'blue',
      x: 100,
      y: 100,
      width: 340,
      height: 240,
      collapsed: true,
    },
  ];

  const nid = (id: string) => id as PlanNodeId;
  const nodes = [{ id: nid('root') }, { id: nid('w-1') }, { id: nid('w-2') }, { id: nid('join-1') }];
  const renderEdges: readonly PlanRenderEdge[] = [
    { id: 'e1', from: nid('root'), to: nid('w-1'), kind: 'branch', dashed: false },
    { id: 'e2', from: nid('w-1'), to: nid('w-2'), kind: 'branch', dashed: false },
    { id: 'e3', from: nid('w-2'), to: nid('join-1'), kind: 'join', dashed: false },
  ];

  it('remaps external edges onto collapsed area handles and drops internal self-loops', () => {
    const owners = buildCollapsedAreaOwnerMap(nodes, areas, {
      'w-1': { areaId: 'area-1' },
      'w-2': { areaId: 'area-1' },
    });
    const remapped = remapEdgesForCollapsedAreas(renderEdges, owners);
    expect(remapped.map((r) => `${r.mappedSource}->${r.mappedTarget}`)).toEqual([
      'root->area-1',
      'area-1->join-1',
    ]);
    expect(remapped.every((r) => r.isRerouted)).toBe(true);
  });
});

describe('Sticky note untitled & 6-line collapse (AC-4.3)', () => {
  it('treats blank or legacy default title as untitled', () => {
    const blankSticky: CanvasStickyNote = {
      id: 's-1',
      areaId: null,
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
  });
});
