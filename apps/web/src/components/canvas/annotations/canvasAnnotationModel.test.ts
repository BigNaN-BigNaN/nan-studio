import { createEmptyCanvasSidecar } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import {
  addAnnotationInSidecar,
  addMaterialInSidecar,
  deleteSidecarItems,
  updateAnnotationInSidecar,
} from '../display/canvasSidecarStore.js';
import {
  ANNOTATION_PALETTE,
  computeAnnotationWrapRect,
  computeHandPanViewport,
  createAnnotationRegion,
  DEFAULT_ANNOTATION_COLOR,
  formatAnnotationLabel,
  isHandAnnotationClick,
  isRectFullyContained,
  MIN_ANNOTATION_HEIGHT,
  MIN_ANNOTATION_WIDTH,
  parseAnnotationLabel,
  resizeAnnotationRect,
  selectAnnotationsInMarquee,
  toggleAnnotationSelection,
} from './canvasAnnotationModel.js';

describe('canvasAnnotationModel [PLAN-B13]', () => {
  it('encodes and decodes title + optional description in protocol label cleanly', () => {
    expect(parseAnnotationLabel(undefined)).toEqual({ title: '', description: '' });
    expect(parseAnnotationLabel('核心模块')).toEqual({ title: '核心模块', description: '' });
    expect(parseAnnotationLabel('核心模块\n第一行说明\n第二行说明')).toEqual({
      title: '核心模块',
      description: '第一行说明\n第二行说明',
    });

    expect(formatAnnotationLabel('  ', '  ')).toBeUndefined();
    expect(formatAnnotationLabel('核心模块', '   ')).toBe('核心模块');
    expect(formatAnnotationLabel('核心模块\n换行', '补充说明')).toBe('核心模块 换行\n补充说明');
    expect(formatAnnotationLabel('', '仅有描述')).toBe('\n仅有描述');
  });

  it('computes enclosing wrap rect with padding and minimum size guarantees', () => {
    const wrapped = computeAnnotationWrapRect([
      { x: 100, y: 120, width: 280, height: 140 },
      { x: 440, y: 200, width: 260, height: 160 },
    ]);
    expect(wrapped).toEqual({
      x: 72,
      y: 68,
      width: 656,
      height: 320,
    });

    const tinyWrapped = computeAnnotationWrapRect([{ x: 0, y: 0, width: 40, height: 20 }]);
    expect(tinyWrapped.width).toBeGreaterThanOrEqual(MIN_ANNOTATION_WIDTH);
    expect(tinyWrapped.height).toBeGreaterThanOrEqual(MIN_ANNOTATION_HEIGHT);
  });

  it('resizes from all handles while clamping to minimum dimensions without drifting opposite edge', () => {
    const initial = { x: 100, y: 100, width: 300, height: 200 };

    // Dragging NW inward past minimum stops at right/bottom anchor
    const nwClamped = resizeAnnotationRect(initial, 'nw', 250, 180);
    expect(nwClamped).toEqual({
      x: 100 + 300 - MIN_ANNOTATION_WIDTH,
      y: 100 + 200 - MIN_ANNOTATION_HEIGHT,
      width: MIN_ANNOTATION_WIDTH,
      height: MIN_ANNOTATION_HEIGHT,
    });

    // Dragging SE outward expands width/height while keeping x/y
    const seExpanded = resizeAnnotationRect(initial, 'se', 50, 40);
    expect(seExpanded).toEqual({ x: 100, y: 100, width: 350, height: 240 });
  });

  it('adds, updates, recolors, and deletes only annotation region in sidecar without touching other items', () => {
    let state: import('../display/canvasSidecarStore.js').DisplaySidecar = createEmptyCanvasSidecar();
    state = addMaterialInSidecar(state, {
      id: 'mat-1',
      x: 120,
      y: 140,
      draft: {
        title: '保留素材',
        createdAtMs: 1700000000000,
        source: {
          kind: 'artifact',
          sha256: 'a'.repeat(64),
          size: 12,
          mime: 'text/plain',
          snapshotHash: '0123456789abcdef',
        },
        snapshot: { kind: 'artifact', text: 'hello', binary: false, truncated: false },
      },
    });

    const region = createAnnotationRegion({
      id: 'anno-1',
      x: 80,
      y: 80,
      label: formatAnnotationLabel('分组标题', '分组说明'),
    });
    expect(region.color).toBe(DEFAULT_ANNOTATION_COLOR);

    state = addAnnotationInSidecar(state, region);
    expect(state.annotations).toHaveLength(1);

    const nextColor = ANNOTATION_PALETTE[2]!.value;
    state = updateAnnotationInSidecar(state, 'anno-1', {
      x: 110,
      width: 420,
      color: nextColor,
      label: formatAnnotationLabel('新标题', ''),
    });
    expect(state.annotations?.[0]).toEqual({
      id: 'anno-1',
      x: 110,
      y: 80,
      width: 420,
      height: 240,
      color: nextColor,
      label: '新标题',
    });

    // Deleting only the annotation box leaves materials untouched
    const afterDelete = deleteSidecarItems(state, ['anno-1']);
    expect(afterDelete.annotations).toHaveLength(0);
    expect(afterDelete.materials).toHaveLength(1);
    expect(afterDelete.materials[0]?.id).toBe('mat-1');
  });

  it('selects annotation regions only when marquee fully encloses them and supports additive toggle', () => {
    const anno1 = createAnnotationRegion({ id: 'anno-1', x: 100, y: 100, width: 300, height: 200 });
    const anno2 = createAnnotationRegion({ id: 'anno-2', x: 500, y: 100, width: 280, height: 200 });

    // Interior marquee inside anno-1 must NOT select anno-1
    expect(isRectFullyContained({ x: 120, y: 120, width: 200, height: 120 }, anno1)).toBe(false);
    expect(
      selectAnnotationsInMarquee({ x: 120, y: 120, width: 200, height: 120 }, [anno1, anno2], [], false),
    ).toEqual([]);

    // Partially overlapping marquee must NOT select anno-1
    expect(
      selectAnnotationsInMarquee({ x: 50, y: 120, width: 200, height: 120 }, [anno1, anno2], [], false),
    ).toEqual([]);

    // Fully enclosing marquee selects anno-1
    expect(
      selectAnnotationsInMarquee({ x: 90, y: 90, width: 320, height: 220 }, [anno1, anno2], [], false),
    ).toEqual(['anno-1']);

    // Additive marquee adds anno-2 while keeping anno-1
    expect(
      selectAnnotationsInMarquee(
        { x: 490, y: 90, width: 300, height: 220 },
        [anno1, anno2],
        ['anno-1'],
        true,
      ),
    ).toEqual(['anno-1', 'anno-2']);

    // Subtractive marquee (re-enclosing anno-1 with additive=true) deselects anno-1 while keeping anno-2
    expect(
      selectAnnotationsInMarquee(
        { x: 90, y: 90, width: 320, height: 220 },
        [anno1, anno2],
        ['anno-1', 'anno-2'],
        true,
      ),
    ).toEqual(['anno-2']);

    // Shift/Ctrl/Meta click toggles add & remove
    expect(toggleAnnotationSelection('anno-2', ['anno-1'], true)).toEqual(['anno-1', 'anno-2']);
    expect(toggleAnnotationSelection('anno-1', ['anno-1', 'anno-2'], true)).toEqual(['anno-2']);
    expect(toggleAnnotationSelection('anno-2', ['anno-1'], false)).toEqual(['anno-2']);
  });

  it('distinguishes click (<4px) vs pan drag (>=4px) in hand mode and computes pan viewport', () => {
    expect(isHandAnnotationClick(0, 0)).toBe(true);
    expect(isHandAnnotationClick(2, 2)).toBe(true); // ~2.83px < 4px
    expect(isHandAnnotationClick(3, 0)).toBe(true);
    expect(isHandAnnotationClick(4, 0)).toBe(false);
    expect(isHandAnnotationClick(3, 3)).toBe(false); // ~4.24px >= 4px

    expect(computeHandPanViewport({ x: 100, y: 50, zoom: 1.2 }, 30, -20)).toEqual({
      x: 130,
      y: 30,
      zoom: 1.2,
    });
  });
});
