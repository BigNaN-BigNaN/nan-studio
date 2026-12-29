import {
  asMaterialBatchId,
  asMaterialDraftId,
  asPlanId,
  asPlanNodeId,
  asRunId,
  type CanvasMaterialNode,
  ok,
  type PendingMaterialBatch,
  type PlanNode,
} from '@nan-studio/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MaterialSourcesBar } from './MaterialDialog.js';
import {
  canTriggerMaterialDraftRetry,
  computeMaterialDraftSelection,
  MaterialDraftConfirmList,
} from './MaterialDraftConfirmList.js';

describe('MaterialDraftConfirmList', () => {
  const sampleBatch: PendingMaterialBatch = {
    batchId: asMaterialBatchId('mb_1'),
    scopeRunId: asRunId(`assistant_${asPlanId('plan_1')}`),
    sourceRefs: { nodeIds: [], materialIds: ['mat_src_1'] },
    drafts: [
      {
        draftId: asMaterialDraftId('md_1'),
        title: '模块一：鉴权需求',
        text: '# 鉴权需求\n支持登录与令牌刷新。',
      },
      {
        draftId: asMaterialDraftId('md_2'),
        title: '模块二：画布交互',
        text: '# 画布交互\n支持多选与来源引用连线。',
      },
    ],
    createdAtMs: 1700000000000,
  };

  it('[PLAN-A06] renders pending material drafts with source summary, editable titles, and confirm/dismiss actions', () => {
    const html = renderToStaticMarkup(
      createElement(MaterialDraftConfirmList, {
        batch: sampleBatch,
        sourceSummary: '原始素材 A',
        onConfirmBatch: async () => ok({}),
        onDismissBatch: async () => ok({}),
      }),
    );

    expect(html).toContain('待确认素材草稿 · 2 份');
    expect(html).toContain('源自：原始素材 A');
    expect(html).toContain('模块一：鉴权需求');
    expect(html).toContain('模块二：画布交互');
    expect(html).toContain('展开正文');
    expect(html).toContain('批量放到画布 (2 份)');
    expect(html).toContain('忽略草稿');
  });

  it('[PLAN-A07] renders confirmed notice banner after batch is cleared', () => {
    const html = renderToStaticMarkup(
      createElement(MaterialDraftConfirmList, {
        batch: null,
        confirmedNoticeCount: 2,
        onConfirmBatch: async () => ok({}),
        onDismissBatch: async () => ok({}),
      }),
    );

    expect(html).toContain('已创建 2 份素材到画布');
  });

  it('[PLAN-A06] tracks selection, title edits, empty gating, and keeps dismiss retry independent of selection', () => {
    const checked = new Set<string>([sampleBatch.drafts[0]!.draftId]);
    const edits = { [sampleBatch.drafts[0]!.draftId]: '  新标题  ' };
    const sel = computeMaterialDraftSelection(sampleBatch.drafts, checked, edits);
    expect(sel.selectedItems).toEqual([{ draftId: sampleBatch.drafts[0]!.draftId, title: '新标题' }]);
    expect(sel.hasEmptyTitle).toBe(false);

    const emptyTitleSel = computeMaterialDraftSelection(sampleBatch.drafts, checked, {
      [sampleBatch.drafts[0]!.draftId]: '   ',
    });
    expect(emptyTitleSel.hasEmptyTitle).toBe(true);

    // Dismiss retry remains enabled even when 0 items are selected or title is empty (V-1)
    expect(
      canTriggerMaterialDraftRetry({
        failedAction: 'dismiss',
        submitting: null,
        selectedCount: 0,
        hasEmptyTitle: true,
      }),
    ).toBe(true);

    // Confirm retry is disabled when 0 items are selected or title is empty
    expect(
      canTriggerMaterialDraftRetry({
        failedAction: 'confirm',
        submitting: null,
        selectedCount: 0,
        hasEmptyTitle: false,
      }),
    ).toBe(false);
    expect(
      canTriggerMaterialDraftRetry({
        failedAction: 'confirm',
        submitting: null,
        selectedCount: 1,
        hasEmptyTitle: true,
      }),
    ).toBe(false);
  });

  it('[PLAN-A07] MaterialDialog renders multi-source locate buttons and missing-source notice', () => {
    const srcMat: CanvasMaterialNode = {
      id: 'mat_src_1',
      x: 40,
      y: 40,
      width: 256,
      height: 136,
      title: '原始素材 A',
      createdAtMs: 1700000000000,
      source: { kind: 'text', snapshotHash: 'abcdef0123456789abcdef0123456789' },
      snapshot: { kind: 'text', text: '原文内容' },
    };
    const derivedMat: CanvasMaterialNode = {
      id: 'mat_derived_1',
      x: 340,
      y: 40,
      width: 256,
      height: 136,
      title: '派生素材 1',
      createdAtMs: 1700000001000,
      source: {
        kind: 'text',
        snapshotHash: '1234567890abcdef1234567890abcdef',
        sourceRefs: {
          nodeIds: [asPlanNodeId('pn_1')],
          materialIds: ['mat_src_1', 'mat_deleted'],
        },
      },
      snapshot: { kind: 'text', text: '派生内容' },
    };
    const planNodes: readonly PlanNode[] = [
      {
        id: asPlanNodeId('pn_1'),
        kind: 'work',
        title: '鉴权开发',
        draft: false,
        status: 'completed',
        folded: false,
      },
    ];

    const html = renderToStaticMarkup(
      createElement(MaterialSourcesBar, {
        material: derivedMat,
        allMaterials: [srcMat, derivedMat],
        planNodes,
        onLocate: () => {},
      }),
    );

    expect(html).toContain('定位来源 · 鉴权开发');
    expect(html).toContain('定位来源素材 · 原始素材 A');
    expect(html).toContain('原素材已移除');
  });
});
