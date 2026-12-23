import type { CanvasInkStroke } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import {
  buildInkWorkRectList,
  DEFAULT_INK_ERASER_RADIUS,
  eraseInkStrokes,
  isStrokeVisibleInWorkRects,
} from './canvasInkModel.js';

function makeStroke(
  id: string,
  points: readonly (readonly [number, number])[],
  opts?: {
    readonly color?: string;
    readonly ownerType?: 'global' | 'work';
    readonly ownerId?: string;
  },
): CanvasInkStroke {
  const color = opts?.color ?? '#f85149';
  if (opts?.ownerType === 'work' && opts.ownerId) {
    return {
      id,
      ownerType: 'work',
      ownerId: opts.ownerId,
      color,
      points,
    };
  }
  return {
    id,
    ownerType: 'global',
    ownerId: null,
    color,
    points,
  };
}

describe('canvasInkModel', () => {
  it('[PLAN-B15] splits a stroke into preserved segments on partial click or drag erase', () => {
    const stroke = makeStroke('s1', [
      [0, 0],
      [100, 0],
      [200, 0],
    ]);

    // Erase the middle around x=100
    const after = eraseInkStrokes({
      strokes: [stroke],
      from: { x: 100, y: 0 },
      to: { x: 100, y: 0 },
      radius: 15,
      workRects: [],
    });

    expect(after).toHaveLength(2);
    expect(after[0]!.id).toBe('s1');
    expect(after[1]!.id).toBe('s1__e1');
    expect(after[0]!.color).toBe('#f85149');
    expect(after[0]!.ownerType).toBe('global');
    expect(after[0]!.points[0]).toEqual([0, 0]);
    expect(after[0]!.points[after[0]!.points.length - 1]![0]).toBeCloseTo(85, 1);
    expect(after[1]!.points[0]![0]).toBeCloseTo(115, 1);
    expect(after[1]!.points[after[1]!.points.length - 1]).toEqual([200, 0]);
  });

  it('[PLAN-B15] erases sparse segments where both endpoints lie outside the eraser capsule', () => {
    const sparse = makeStroke('sparse', [
      [0, 0],
      [300, 0],
    ]);

    const after = eraseInkStrokes({
      strokes: [sparse],
      from: { x: 150, y: -20 },
      to: { x: 150, y: 20 },
      radius: 12,
      workRects: [],
    });

    expect(after).toHaveLength(2);
    expect(after[0]!.points[0]).toEqual([0, 0]);
    expect(after[0]!.points[1]![0]).toBeCloseTo(138, 1);
    expect(after[1]!.points[0]![0]).toBeCloseTo(162, 1);
    expect(after[1]!.points[1]).toEqual([300, 0]);
  });

  it('[PLAN-B15] returns the exact input array reference on empty drag with no hit', () => {
    const strokes = [
      makeStroke('s1', [
        [0, 0],
        [50, 0],
      ]),
    ];

    const after = eraseInkStrokes({
      strokes,
      from: { x: 200, y: 200 },
      to: { x: 300, y: 300 },
      radius: DEFAULT_INK_ERASER_RADIUS,
      workRects: [],
    });

    expect(after).toBe(strokes);
  });

  it('[PLAN-B15] protects hidden strokes inside collapsed work cards while erasing visible ones', () => {
    const workRects = buildInkWorkRectList({
      planNodes: [
        { id: 'w1', kind: 'work' },
        { id: 'w2', kind: 'work' },
      ],
      nodePositions: {
        w1: { x: 0, y: 0 },
        w2: { x: 400, y: 0 },
      },
      nodeSizes: {
        w1: { width: 300, height: 150 },
        w2: { width: 300, height: 150 },
      },
      workOverrides: {
        w1: { collapsed: true },
        w2: { collapsed: false },
      },
    });

    const hiddenStroke = makeStroke(
      's-hidden',
      [
        [20, 20],
        [80, 20],
      ],
      { ownerType: 'work', ownerId: 'w1', color: '#58a6ff' },
    );
    const visibleWorkStroke = makeStroke(
      's-vis',
      [
        [420, 20],
        [480, 20],
      ],
      { ownerType: 'work', ownerId: 'w2', color: '#3fb950' },
    );

    expect(isStrokeVisibleInWorkRects(hiddenStroke, workRects)).toBe(false);
    expect(isStrokeVisibleInWorkRects(visibleWorkStroke, workRects)).toBe(true);

    const after = eraseInkStrokes({
      strokes: [hiddenStroke, visibleWorkStroke],
      from: { x: 0, y: 20 },
      to: { x: 500, y: 20 },
      radius: 15,
      workRects,
    });

    expect(after).toHaveLength(1);
    expect(after[0]).toBe(hiddenStroke);
  });

  it('[PLAN-B15] preserves owner metadata and color when a work-scoped stroke is partially erased', () => {
    const workRects = buildInkWorkRectList({
      planNodes: [{ id: 'w2', kind: 'work' }],
      nodePositions: { w2: { x: 0, y: 0 } },
      nodeSizes: { w2: { width: 300, height: 150 } },
      workOverrides: {},
    });
    const workStroke = makeStroke(
      'ws1',
      [
        [10, 50],
        [200, 50],
      ],
      { ownerType: 'work', ownerId: 'w2', color: '#58a6ff' },
    );

    const after = eraseInkStrokes({
      strokes: [workStroke],
      from: { x: 100, y: 50 },
      to: { x: 100, y: 50 },
      radius: 12,
      workRects,
    });

    expect(after).toHaveLength(2);
    for (const seg of after) {
      expect(seg.ownerType).toBe('work');
      expect(seg.ownerId).toBe('w2');
      expect(seg.color).toBe('#58a6ff');
    }
  });

  it('[PLAN-B15] keeps all stroke IDs unique across repeated partial erases', () => {
    const initial = [
      makeStroke('s', [
        [0, 0],
        [300, 0],
      ]),
    ];

    const pass1 = eraseInkStrokes({
      strokes: initial,
      from: { x: 200, y: 0 },
      to: { x: 200, y: 0 },
      radius: 10,
      workRects: [],
    });
    expect(pass1.map((s) => s.id)).toEqual(['s', 's__e1']);

    const pass2 = eraseInkStrokes({
      strokes: pass1,
      from: { x: 100, y: 0 },
      to: { x: 100, y: 0 },
      radius: 10,
      workRects: [],
    });

    const ids = pass2.map((s) => s.id);
    expect(ids).toEqual(['s', 's__e2', 's__e1']);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('[PLAN-B15] restricts work-scoped erasure to the visible work card clip rect', () => {
    const workRects = buildInkWorkRectList({
      planNodes: [{ id: 'w1', kind: 'work' }],
      nodePositions: { w1: { x: 0, y: 0 } },
      nodeSizes: { w1: { width: 100, height: 100 } },
      workOverrides: {},
    });
    const workStroke = makeStroke(
      'ws-clip',
      [
        [20, 50],
        [200, 50],
      ],
      { ownerType: 'work', ownerId: 'w1', color: '#58a6ff' },
    );

    // Erasing outside the visible work card rect must not alter the stroke
    const outside = eraseInkStrokes({
      strokes: [workStroke],
      from: { x: 150, y: 50 },
      to: { x: 150, y: 50 },
      radius: 12,
      workRects,
    });
    expect(outside).toBe(outside);
    expect(outside).toEqual([workStroke]);

    // Erasing inside the visible work card rect splits only inside [0..100]
    const inside = eraseInkStrokes({
      strokes: [workStroke],
      from: { x: 50, y: 50 },
      to: { x: 50, y: 50 },
      radius: 12,
      workRects,
    });
    expect(inside).toHaveLength(2);
    expect(inside[0]!.points[0]).toEqual([20, 50]);
    expect(inside[0]!.points[1]![0]).toBeCloseTo(38, 1);
    expect(inside[1]!.points[0]![0]).toBeCloseTo(62, 1);
    expect(inside[1]!.points[1]).toEqual([200, 50]);
  });
});
