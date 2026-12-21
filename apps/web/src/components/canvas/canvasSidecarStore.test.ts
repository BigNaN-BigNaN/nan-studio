import { createEmptyCanvasSidecar, ok, type PlanCanvasSidecarState, type PlanId } from '@nan-studio/protocol';
import { describe, expect, it, vi } from 'vitest';
import {
  addStickyInSidecar,
  addStrokeInSidecar,
  buildAssistantBriefFromSelection,
  deleteSidecarItems,
  loadPlanCanvasSidecarFromServer,
  type PlanCanvasSidecarClient,
  savePlanCanvasSidecarToServer,
} from './canvasSidecarStore.js';

describe('canvasSidecarStore', () => {
  it('adds and deletes stickies and ink strokes without area dependencies', () => {
    let s = createEmptyCanvasSidecar();
    s = addStickyInSidecar(s, { id: 's1', x: 40, y: 40, text: '先和策划对齐' });
    expect(s.stickies).toHaveLength(1);
    expect(s.stickies[0]?.tag).toBe('');

    s = addStrokeInSidecar(s, {
      id: 'st1',
      ownerType: 'global',
      ownerId: null,
      color: '#f85149',
      points: [
        [20, 20],
        [60, 60],
      ],
    });
    expect(s.strokes).toHaveLength(1);

    const afterDelete = deleteSidecarItems(s, ['s1', 'st1']);
    expect(afterDelete.stickies).toHaveLength(0);
    expect(afterDelete.strokes).toHaveLength(0);
  });

  it('silently ignores legacy areas/areaId and downgrades area strokes to global on load', async () => {
    const legacyPayload = {
      schemaVersion: 1,
      areas: [
        { id: 'a1', title: '旧区域', color: 'blue', x: 0, y: 0, width: 300, height: 200, collapsed: false },
      ],
      stickies: [
        {
          id: 's1',
          areaId: 'a1',
          x: 10,
          y: 10,
          width: 210,
          height: 88,
          color: 'yellow',
          tag: '',
          text: '保留便签',
        },
      ],
      strokes: [
        {
          id: 'st-area',
          ownerType: 'area',
          ownerId: 'a1',
          color: '#f85149',
          points: [
            [10, 10],
            [20, 20],
          ],
        },
        {
          id: 'st-work',
          ownerType: 'work',
          ownerId: 'w1',
          color: '#58a6ff',
          points: [
            [5, 5],
            [15, 15],
          ],
        },
      ],
      workOverrides: { w1: { areaId: 'a1', width: 320, collapsed: true } },
    } as unknown as PlanCanvasSidecarState;

    const mockClient: PlanCanvasSidecarClient = {
      getPlanCanvasSidecar: vi.fn(async () => ok(legacyPayload)),
      savePlanCanvasSidecar: vi.fn(async (_id: PlanId, st) => ok(st)),
    };

    const loaded = await loadPlanCanvasSidecarFromServer(mockClient, 'plan_legacy');
    expect('areas' in loaded).toBe(false);
    expect(loaded.stickies).toHaveLength(1);
    expect(loaded.stickies[0]).not.toHaveProperty('areaId');
    expect(loaded.stickies[0]?.text).toBe('保留便签');
    expect(loaded.strokes).toEqual([
      {
        id: 'st-area',
        ownerType: 'global',
        ownerId: null,
        color: '#f85149',
        points: [
          [10, 10],
          [20, 20],
        ],
      },
      {
        id: 'st-work',
        ownerType: 'work',
        ownerId: 'w1',
        color: '#58a6ff',
        points: [
          [5, 5],
          [15, 15],
        ],
      },
    ]);
    expect(loaded.workOverrides['w1']).toEqual({ width: 320, collapsed: true });
  });

  it('loads and saves sidecar via server client with safe fallback', async () => {
    const remoteState = addStickyInSidecar(createEmptyCanvasSidecar(), {
      id: 'remote-s1',
      x: 20,
      y: 20,
      text: '服务端便签',
    });
    const mockClient: PlanCanvasSidecarClient = {
      getPlanCanvasSidecar: vi.fn(async () => ok(remoteState)),
      savePlanCanvasSidecar: vi.fn(async (_id: PlanId, st) => ok(st)),
    };

    const loaded = await loadPlanCanvasSidecarFromServer(mockClient, 'plan_1');
    expect(loaded.stickies).toHaveLength(1);
    expect(loaded.stickies[0]?.id).toBe('remote-s1');

    await savePlanCanvasSidecarToServer(mockClient, 'plan_1', loaded);
    expect(mockClient.savePlanCanvasSidecar).toHaveBeenCalledTimes(1);
  });

  it('builds a structured assistant brief from selected stickies and nodes', () => {
    const brief = buildAssistantBriefFromSelection({
      selectedStickies: [
        {
          id: 's1',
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
    expect(brief).toContain('先做 Token 统计');
    expect(brief).toContain('propose_branch');
  });
});
