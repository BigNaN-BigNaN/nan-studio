import { createEmptyCanvasSidecar, rectsOverlap } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import {
  addAreaInSidecar,
  addStickyInSidecar,
  addStrokeInSidecar,
  buildAssistantBriefFromSelection,
  moveAreaInSidecar,
  toggleAreaCollapseInSidecar,
} from './canvasSidecarStore.js';

describe('canvasSidecarStore', () => {
  it('enforces non-overlapping Areas on creation and drag while moving owned stickies and strokes', () => {
    let s = createEmptyCanvasSidecar();
    s = addAreaInSidecar(s, { id: 'a1', title: '脑暴区', x: 0, y: 0, width: 300, height: 240 });
    s = addAreaInSidecar(s, { id: 'a2', title: '开发区', x: 50, y: 50, width: 300, height: 240 });

    const a1 = s.areas.find((a) => a.id === 'a1')!;
    const a2 = s.areas.find((a) => a.id === 'a2')!;
    expect(rectsOverlap(a1, a2, 20)).toBe(false);

    s = addStickyInSidecar(s, { id: 's1', x: 40, y: 40, text: '先和策划对齐' });
    expect(s.stickies[0]?.areaId).toBe('a1');

    s = addStrokeInSidecar(s, {
      id: 'st1',
      ownerType: 'area',
      ownerId: 'a1',
      color: '#f85149',
      points: [
        [20, 20],
        [60, 60],
      ],
    });

    const moved = moveAreaInSidecar(s, 'a1', -100, -50);
    expect(moved.dx).toBe(-100);
    expect(moved.dy).toBe(-50);
    expect(moved.sidecar.stickies[0]?.x).toBe(-60);
    expect(moved.sidecar.strokes[0]?.points[0]).toEqual([-80, -30]);

    const collapsed = toggleAreaCollapseInSidecar(moved.sidecar, 'a1');
    expect(collapsed.areas.find((a) => a.id === 'a1')?.collapsed).toBe(true);
  });

  it('builds a structured assistant brief from selected stickies and areas', () => {
    const brief = buildAssistantBriefFromSelection({
      selectedAreas: [
        {
          id: 'a1',
          title: 'v0.2 规划',
          color: 'blue',
          x: 0,
          y: 0,
          width: 300,
          height: 200,
          collapsed: false,
        },
      ],
      selectedStickies: [
        {
          id: 's1',
          areaId: 'a1',
          x: 10,
          y: 10,
          width: 200,
          height: 100,
          color: 'yellow',
          tag: '便签',
          text: '先做 Token 统计',
        },
      ],
      selectedNodes: [],
    });
    expect(brief).toContain('v0.2 规划');
    expect(brief).toContain('先做 Token 统计');
    expect(brief).toContain('propose_branch');
  });
});
