import {
  type CanvasMaterialNode,
  createEmptyCanvasSidecar,
  type ExtractedMaterialDraft,
  err,
  makeError,
  ok,
  type PlanCanvasSidecarState,
  type PlanId,
  type RunId,
  type TurnId,
} from '@nan-studio/protocol';
import { describe, expect, it, vi } from 'vitest';
import { createAnnotationRegion } from '../annotations/canvasAnnotationModel.js';
import { eraseInkStrokes } from '../annotations/canvasInkModel.js';
import {
  addMaterialInSidecar,
  addStrokeInSidecar,
  buildAssistantBriefFromSelection,
  deleteSidecarItems,
  formatMaterialDisplayTitle,
  formatMaterialSnapshotSummary,
  getMaterialKindLabel,
  hasSidecarContent,
  loadPlanCanvasSidecarFromServer,
  mergeSidecarStatesOnConflict,
  type PlanCanvasSidecarClient,
  savePlanCanvasSidecarToServer,
  updateMaterialTitleInSidecar,
} from './canvasSidecarStore.js';

function makeTurnDraft(title = '方案结论'): ExtractedMaterialDraft {
  return {
    title,
    createdAtMs: 1700000000000,
    source: {
      kind: 'turn',
      runId: 'run_1' as RunId,
      turnId: 'turn_1' as TurnId,
      turnIndex: 1,
      snapshotHash: 'abcdef0123456789abcdef0123456789',
    },
    snapshot: {
      kind: 'turn',
      userPrompt: '请整理统计方案',
      assistantText: '建议先做 Token 统计并固定版本。',
      partCount: 1,
      truncated: false,
    },
  };
}

describe('canvasSidecarStore', () => {
  it('[PLAN-B28] keeps the guide hidden for annotations or ink until the final item is cleared', () => {
    const empty = createEmptyCanvasSidecar();
    expect(hasSidecarContent(empty)).toBe(false);
    const region = createAnnotationRegion({ id: 'area', x: 0, y: 0 });
    expect(hasSidecarContent({ ...empty, annotations: [region] })).toBe(true);
    const ink = addStrokeInSidecar(empty, {
      id: 'mark',
      ownerType: 'global',
      ownerId: null,
      color: '#f85149',
      points: [
        [12, 16],
        [22, 27],
      ],
    });
    expect(hasSidecarContent(ink)).toBe(true);
    expect(hasSidecarContent(deleteSidecarItems(ink, ['mark']))).toBe(false);
  });

  it('adds, renames, and deletes pinned materials and ink strokes without area dependencies', () => {
    let s: import('./canvasSidecarStore.js').DisplaySidecar = createEmptyCanvasSidecar();
    s = addMaterialInSidecar(s, { id: 'm1', x: 40, y: 40, draft: makeTurnDraft() });
    expect(s.materials).toHaveLength(1);
    expect(s.materials[0]?.title).toBe('方案结论');

    s = updateMaterialTitleInSidecar(s, 'm1', '修订后结论');
    expect(s.materials[0]?.title).toBe('修订后结论');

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

    const afterDelete = deleteSidecarItems(s, ['m1', 'st1']);
    expect(afterDelete.materials).toHaveLength(0);
    expect(afterDelete.strokes).toHaveLength(0);
  });

  it('silently ignores legacy areas/stickies and downgrades area strokes to global on load', async () => {
    const validMaterial: CanvasMaterialNode = {
      id: 'm1',
      x: 10,
      y: 10,
      width: 256,
      height: 136,
      title: '保留素材',
      createdAtMs: 1700000000000,
      source: makeTurnDraft().source,
      snapshot: makeTurnDraft().snapshot,
    };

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
          text: '旧便签',
        },
      ],
      materials: [validMaterial],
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
    expect('stickies' in loaded).toBe(false);
    expect(loaded.materials).toHaveLength(1);
    expect(loaded.materials[0]?.title).toBe('保留素材');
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
    const remoteState = addMaterialInSidecar(createEmptyCanvasSidecar(), {
      id: 'remote-m1',
      x: 20,
      y: 20,
      draft: makeTurnDraft('服务端素材'),
    });
    const mockClient: PlanCanvasSidecarClient = {
      getPlanCanvasSidecar: vi.fn(async () => ok(remoteState)),
      savePlanCanvasSidecar: vi.fn(async (_id: PlanId, st) => ok(st)),
    };

    const loaded = await loadPlanCanvasSidecarFromServer(mockClient, 'plan_1');
    expect(loaded.materials).toHaveLength(1);
    expect(loaded.materials[0]?.id).toBe('remote-m1');

    await savePlanCanvasSidecarToServer(mockClient, 'plan_1', loaded);
    expect(mockClient.savePlanCanvasSidecar).toHaveBeenCalledTimes(1);
  });

  it('[PLAN-B03] builds a structured assistant brief preserving multiline markdown from selected materials', () => {
    const mdText = '## 标题\n\n- **要点一**\n- `code`';
    const state = addMaterialInSidecar(createEmptyCanvasSidecar(), {
      id: 'm1',
      x: 10,
      y: 10,
      draft: makeTurnDraft('Token 统计方案'),
    });
    const state2 = addMaterialInSidecar(state, {
      id: 'm2',
      x: 20,
      y: 20,
      draft: {
        title: 'Markdown 素材',
        createdAtMs: 2,
        source: { kind: 'text', snapshotHash: 'mdhash123456' },
        snapshot: { kind: 'text', text: mdText },
      },
    });
    const brief = buildAssistantBriefFromSelection({
      selectedMaterials: state2.materials.filter((m) => 'snapshot' in m),
      selectedNodes: [],
    });
    expect(brief).toContain('Token 统计方案');
    expect(brief).toContain('建议先做 Token 统计并固定版本');
    expect(brief).toContain(mdText);
    expect(brief).toContain('propose_branch');
  });

  it('[PLAN-B15] persists partially erased ink strokes through sidecar save and reload', async () => {
    const initial = addStrokeInSidecar(createEmptyCanvasSidecar(), {
      id: 'stroke-1',
      ownerType: 'global',
      ownerId: null,
      color: '#f85149',
      points: [
        [0, 0],
        [200, 0],
      ],
    });
    const erased = {
      ...initial,
      strokes: eraseInkStrokes({
        strokes: initial.strokes,
        from: { x: 100, y: 0 },
        to: { x: 100, y: 0 },
        radius: 12,
        workRects: [],
      }),
    };

    let stored: PlanCanvasSidecarState = createEmptyCanvasSidecar();
    const mockClient: PlanCanvasSidecarClient = {
      getPlanCanvasSidecar: vi.fn(async () => ok(stored)),
      savePlanCanvasSidecar: vi.fn(async (_planId: PlanId, next: PlanCanvasSidecarState) => {
        stored = next;
        return ok(next);
      }),
    };

    await savePlanCanvasSidecarToServer(mockClient, 'plan_erase' as PlanId, erased);
    const reloaded = await loadPlanCanvasSidecarFromServer(mockClient, 'plan_erase' as PlanId);
    expect(reloaded.strokes).toHaveLength(2);
    expect(reloaded.strokes.map((s) => s.id)).toEqual(['stroke-1', 'stroke-1__e1']);
  });

  it('[PLAN-B03] formats turn, artifact, and diff material snapshots deterministically', () => {
    const turnMat: CanvasMaterialNode = {
      id: 'm_turn',
      x: 0,
      y: 0,
      width: 256,
      height: 136,
      title: '轮次',
      createdAtMs: 1,
      source: makeTurnDraft().source,
      snapshot: makeTurnDraft().snapshot,
    };
    expect(getMaterialKindLabel('turn')).toBe('轮次结论');
    expect(formatMaterialSnapshotSummary(turnMat)).toContain('建议先做 Token 统计并固定版本');
    expect(
      formatMaterialDisplayTitle({
        title: '对话轮次 #2',
        source: turnMat.source,
      }),
    ).toBe('对话轮次');
    expect(
      formatMaterialDisplayTitle({
        title: '自定义结论标题',
        source: turnMat.source,
      }),
    ).toBe('自定义结论标题');

    const artMat: CanvasMaterialNode = {
      id: 'm_art',
      x: 0,
      y: 0,
      width: 256,
      height: 136,
      title: '设计文档',
      createdAtMs: 1,
      source: {
        kind: 'artifact',
        sha256: 'deadbeef01234567deadbeef01234567',
        size: 128,
        mime: 'text/markdown',
        path: 'docs/design.md',
        snapshotHash: 'deadbeef01234567deadbeef01234567',
      },
      snapshot: {
        kind: 'artifact',
        text: '# 设计\n正文内容',
        binary: false,
        truncated: false,
      },
    };
    expect(getMaterialKindLabel('artifact')).toBe('产物文件');
    expect(formatMaterialSnapshotSummary(artMat)).toContain('# 设计');

    const diffMat: CanvasMaterialNode = {
      id: 'm_diff',
      x: 0,
      y: 0,
      width: 256,
      height: 136,
      title: '改动',
      createdAtMs: 1,
      source: {
        kind: 'diff',
        relPath: 'src/index.ts',
        leftLabel: 'main',
        rightLabel: 'feat',
        snapshotHash: 'cafebabe01234567cafebabe01234567',
      },
      snapshot: {
        kind: 'diff',
        files: [{ path: 'src/index.ts', status: 'modified', insertions: 10, deletions: 2, binary: false }],
        totalInsertions: 10,
        totalDeletions: 2,
        truncated: false,
      },
    };
    expect(getMaterialKindLabel('diff')).toBe('代码改动');
    expect(formatMaterialSnapshotSummary(diffMat)).toContain('1 个文件（+10 / -2）：src/index.ts');
  });

  it('[PLAN-A07] merges local dragged material positions with remote batch additions and propagates save conflicts', async () => {
    let local: import('./canvasSidecarStore.js').DisplaySidecar = createEmptyCanvasSidecar();
    local = addMaterialInSidecar(local, { id: 'm_orig', x: 240, y: 180, draft: makeTurnDraft('本地改名') });

    let remote: import('./canvasSidecarStore.js').DisplaySidecar = createEmptyCanvasSidecar();
    remote = addMaterialInSidecar(remote, { id: 'm_orig', x: 40, y: 40, draft: makeTurnDraft('旧标题') });
    remote = addMaterialInSidecar(remote, {
      id: 'm_batch_1',
      x: 340,
      y: 40,
      draft: makeTurnDraft('批量新素材'),
    });

    const base = { ...remote, materials: remote.materials.slice(0, 1) };
    const merged = mergeSidecarStatesOnConflict({ base, local, remote });
    expect(merged.materials.map((m) => m.id)).toEqual(['m_orig', 'm_batch_1']);
    expect(merged.materials.find((m) => m.id === 'm_orig')?.x).toBe(240);
    expect(merged.materials.find((m) => m.id === 'm_orig')?.title).toBe('本地改名');
    expect(merged.materials.find((m) => m.id === 'm_batch_1')?.title).toBe('批量新素材');

    const conflictClient: PlanCanvasSidecarClient = {
      getPlanCanvasSidecar: vi.fn(async () => ok(remote)),
      savePlanCanvasSidecar: vi.fn(async () => ok(remote)),
      savePlanCanvasSidecarSnapshot: vi.fn(async () =>
        err(makeError('INVALID_STATE_TRANSITION', '侧车版本冲突', { reason: 'sidecar_revision_conflict' })),
      ),
    };
    const saveRes = await savePlanCanvasSidecarToServer(conflictClient, 'p_conflict', local, {
      expectedRevision: 1,
    });
    expect(saveRes.ok).toBe(false);
    if (!saveRes.ok) {
      expect(saveRes.conflict).toBe(true);
      expect(saveRes.message).toContain('侧车版本冲突');
    }
  });
});
