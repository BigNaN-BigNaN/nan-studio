import { createEmptyCanvasSidecar, ok, type PlanId, rectsOverlap } from '@nan-studio/protocol';
import { describe, expect, it, vi } from 'vitest';
import {
  addAreaInSidecar,
  addStickyInSidecar,
  addStrokeInSidecar,
  assignSelectionToAreaInSidecar,
  buildAssistantBriefFromSelection,
  loadPlanCanvasSidecarFromServer,
  moveAreaInSidecar,
  type PlanCanvasSidecarClient,
  packSelectionIntoAreaInSidecar,
  savePlanCanvasSidecarToServer,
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
    expect(s.stickies[0]?.tag).toBe('');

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

  it('packs selected works and stickies into a new Area and assigns items into an existing Area', () => {
    let s = createEmptyCanvasSidecar();
    s = addStickyInSidecar(s, { id: 's1', x: 100, y: 100, text: '便签 1' });
    s = packSelectionIntoAreaInSidecar(s, {
      areaId: 'a-pack',
      title: '打包区',
      selectedWorkIds: ['w1'],
      selectedStickyIds: ['s1'],
      workRectsById: { w1: { x: 350, y: 120, width: 260, height: 140 } },
    });

    const packedArea = s.areas.find((a) => a.id === 'a-pack');
    expect(packedArea).toBeDefined();
    expect(s.stickies.find((st) => st.id === 's1')?.areaId).toBe('a-pack');
    expect(s.workOverrides['w1']?.areaId).toBe('a-pack');

    s = addStickyInSidecar(s, { id: 's2', x: 750, y: 380, text: '便签 2' });
    s = assignSelectionToAreaInSidecar(s, {
      areaId: 'a-pack',
      selectedWorkIds: [],
      selectedStickyIds: ['s2'],
      workRectsById: { w1: { x: 350, y: 120, width: 260, height: 140 } },
    });

    const expanded = s.areas.find((a) => a.id === 'a-pack')!;
    expect(s.stickies.find((st) => st.id === 's2')?.areaId).toBe('a-pack');
    expect(expanded.x + expanded.width).toBeGreaterThanOrEqual(750 + 210);
    expect(expanded.y + expanded.height).toBeGreaterThanOrEqual(380 + 88);
  });

  it('loads and saves sidecar via server client with safe fallback', async () => {
    const remoteState = addAreaInSidecar(createEmptyCanvasSidecar(), {
      id: 'remote-a1',
      title: '服务端区域',
      x: 20,
      y: 20,
    });
    const mockClient: PlanCanvasSidecarClient = {
      getPlanCanvasSidecar: vi.fn(async () => ok(remoteState)),
      savePlanCanvasSidecar: vi.fn(async (_id: PlanId, st) => ok(st)),
    };

    const loaded = await loadPlanCanvasSidecarFromServer(mockClient, 'plan_1');
    expect(loaded.areas).toHaveLength(1);
    expect(loaded.areas[0]?.id).toBe('remote-a1');

    await savePlanCanvasSidecarToServer(mockClient, 'plan_1', loaded);
    expect(mockClient.savePlanCanvasSidecar).toHaveBeenCalledTimes(1);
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
          tag: '',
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
