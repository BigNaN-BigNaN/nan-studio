import {
  asPlanNodeId,
  type PlanEdge,
  type PlanNode,
  type PlanState,
  previewPlanRedraft,
  type RepairProposal,
} from '@nan-studio/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  FailureActions,
  landingLabel,
  previewRepairEdges,
  RecoveryContext,
  RedraftDialog,
} from './NodeRecovery.js';

const failed = {
  id: asPlanNodeId('merge'),
  kind: 'branch_merge',
  title: '合回主线',
  targetBranch: 'main',
  draft: false,
  status: 'failed',
  mergeErrorMessage: '验证失败',
} satisfies PlanNode;
function renderFailure(node: PlanNode, detail = false, busy = false) {
  return renderToStaticMarkup(
    createElement(
      RecoveryContext.Provider,
      {
        value: {
          busy: new Set(busy ? [node.id] : []),
          preview: null,
          retry: vi.fn(),
          plan: vi.fn(),
          details: vi.fn(),
        },
      },
      createElement(FailureActions, { node, detail }),
    ),
  );
}
describe('[PLAN-P12] 失败节点处置', () => {
  it.each([
    'work',
    'run',
    'planner',
    'branch_fork',
    'branch_merge',
    'land',
    'lock_acquire',
    'lock_release',
    'join',
    'wait',
  ] as const)('%s 卡片和详情均支持重试与继续规划', (kind) => {
    const node = { ...failed, kind } as PlanNode;
    for (const detail of [true, false]) {
      const html = renderFailure(node, detail);
      expect(html).toContain('重试');
      expect(html).toContain('继续规划');
      expect(html).toContain('验证失败');
      expect(html).not.toContain('冲突 0');
    }
    expect(renderFailure(node, false, true)).toContain('重试中');
    expect(renderFailure({ ...node, status: 'running' })).toBe('');
  });
  it('[GIT-R01][GIT-L06] 展示实际冲突路径，历史冲突状态无专用处置入口', () => {
    const html = renderFailure(
      { ...failed, mergeStatus: 'resolving', mergeConflictFiles: ['a.ts', 'b.ts'] },
      true,
    );
    expect(html).toContain('冲突 2');
    expect(html).toContain('a.ts');
    expect(html).toContain('b.ts');
    expect(html).not.toMatch(/解冲突|审批|体检|确认合入/);
  });
  it('[GIT-L07][PLAN-C05][GIT-Q02] 区分排队、合入、完成及失败', () => {
    expect(landingLabel({ ...failed, status: 'running', mergeStatus: 'queued' })).toBe('排队合入');
    expect(landingLabel({ ...failed, status: 'running', mergeStatus: 'merging' })).toBe('合入中');
    expect(landingLabel({ ...failed, status: 'completed', mergeStatus: 'merged' })).toBe('已合入');
    expect(landingLabel(failed)).toBe('合入失败');
  });
});
it('[PLAN-P11] 预览区分汇合与串行链，确认框列出数量和汇合节点', () => {
  const first = { ...failed, status: 'pending' as const };
  const join = {
    ...first,
    kind: 'join' as const,
    id: asPlanNodeId('join'),
    title: '汇合成果',
    dependsOn: [first.id, asPlanNodeId('other')],
  };
  const tail = { ...first, id: asPlanNodeId('tail') };
  const plan = {
    nodes: [first, join, tail],
    edges: [{ id: 'e', kind: 'branch', from: join.id, to: tail.id }],
  } as unknown as PlanState;
  const preview = previewPlanRedraft(plan, first.id);
  expect(preview.nodeIds).toEqual([first.id, join.id, tail.id]);
  expect(preview.requiresConfirmation).toBe(true);
  const html = renderToStaticMarkup(
    createElement(RedraftDialog, { plan, preview, busy: false, confirm: vi.fn(), cancel: vi.fn() }),
  );
  expect(html).toContain('汇合成果');
  expect(html).toContain('3 个节点');
  expect(html).toContain('取消');
  expect(previewPlanRedraft(plan, tail.id).requiresConfirmation).toBe(false);
  expect(previewPlanRedraft({ ...plan, nodes: [failed, join, tail] }, first.id).nodeIds).toEqual([]);
});

it('[PLAN-P12] 修复预览替换受阻边并保留其余依赖，取消后直接恢复快照', () => {
  const original: PlanEdge = {
    id: 'blocked' as PlanEdge['id'],
    from: failed.id,
    to: asPlanNodeId('publish'),
    kind: 'branch',
    draft: false,
  };
  const parallel = { ...original, id: 'parallel' as PlanEdge['id'], from: asPlanNodeId('verified') };
  const edges = [original, parallel];
  const repairTailNodeId = asPlanNodeId('repair');
  const proposal: RepairProposal = {
    id: 'fix' as RepairProposal['id'],
    failedAttemptId: 'attempt' as RepairProposal['failedAttemptId'],
    failedNodeId: failed.id,
    draftNodeIds: [repairTailNodeId],
    reconnect: [{ originalEdgeId: original.id, repairTailNodeId, downstreamNodeId: original.to }],
  };
  expect(previewRepairEdges(edges, [proposal])).toEqual([
    parallel,
    { ...original, from: repairTailNodeId, kind: 'repair', draft: true },
  ]);
  expect(previewRepairEdges(edges, [])).toBe(edges);
  expect(original.from).toBe(failed.id);
});
