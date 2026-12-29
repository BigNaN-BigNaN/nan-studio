import { asPlanNodeId, type PlanProposal, proposalSlots } from '@nan-studio/protocol';
import { expect, it } from 'vitest';
import { checkReferenceScope } from './reference-scope.js';
import { snapshotSubPlan } from './sub-plan.js';

it('[PLAN-F07] 对同名定稿和偏离指定范围的分支整批澄清', () => {
  const catalog = {
    nodes: [{ id: 'other', title: '接力与子规划优化' }],
    materials: [
      { id: 'one', title: '侧栏定稿', version: 'v1' },
      { id: 'two', title: '侧栏定稿', version: 'v2' },
    ],
  };
  const selected = { nodeIds: [], materialIds: ['one'] };
  const proposal: PlanProposal = {
    summary: '开发',
    steps: [{ kind: 'propose_branch', title: '侧栏开发', goal: '按原件开发', sourceRefs: selected }],
  };
  const check = (p: PlanProposal, refs = selected) =>
    checkReferenceScope(p, '按定稿开发', refs, catalog, '测试');
  expect(check(proposal)).toEqual(proposal);
  const switched: PlanProposal = {
    ...proposal,
    steps: [
      {
        kind: 'propose_branch',
        title: '侧栏',
        goal: '按定稿开发',
        sourceRefs: { nodeIds: [], materialIds: ['two'] },
      },
    ],
  };
  expect(check(switched).steps).toMatchObject([{ kind: 'request_human' }]);
  const drift: PlanProposal = {
    ...proposal,
    steps: [{ kind: 'propose_branch_fork', title: '拉出独立分支 · 接力与子规划优化' }],
  };
  expect(
    checkReferenceScope(drift, '按定稿开发', selected, { ...catalog, nodes: [] }, '接力与子规划优化').steps,
  ).toMatchObject([{ kind: 'request_human' }]);
  expect(
    checkReferenceScope(
      drift,
      '确认沿用拟议范围：拉出独立分支 · 接力与子规划优化',
      selected,
      catalog,
      '测试',
    ),
  ).toEqual(drift);
  expect(check(proposal, { materialIds: [], nodeIds: [] }).steps).toMatchObject([
    {
      kind: 'request_human',
      options: [{ label: expect.stringContaining('v1') }, { label: expect.stringContaining('v2') }],
    },
  ]);
  expect(
    check({
      ...proposal,
      steps: [{ kind: 'propose_branch_fork', title: '拉出独立分支 · 接力与子规划优化' }, ...proposal.steps],
    }).steps,
  ).toMatchObject([{ kind: 'request_human' }]);
});
it('[PLAN-R12] 组合模板绑定前序临时编号的公开交付，不创建父节点', () => {
  const doc = {
    id: 'outer',
    name: '独立验收',
    profile: 'canvas' as const,
    schemaVersion: 1,
    nodes: [],
    edges: [],
    subPlan: [
      { id: 'first', kind: 'work' as const, title: '回归', flowId: 'child', parents: [] },
      {
        id: 'next',
        kind: 'work' as const,
        title: '修复',
        parents: [],
        references: [{ from: 'first', slot: 'bugs' }],
      },
    ],
  };
  const catalog = {
    child: {
      ...doc,
      id: 'child',
      subPlan: undefined,
      nodes: [{ id: 't', deliverySlots: [{ id: 'bugs', exposed: true }] }],
    },
  };
  const published = snapshotSubPlan(
    {
      ...doc,
      subPlan: ['left', 'right'].map((id) => ({
        id,
        kind: 'work',
        parents: [],
        flowId: 'child',
        title: id,
        publishOutput: true,
      })),
    },
    '目标',
    catalog,
  );
  const outputs = proposalSlots(published);
  expect(outputs).toHaveLength(2);
  expect(outputs[0]?.id).not.toBe(outputs[1]?.id);
  const proposal = snapshotSubPlan(doc, '目标', catalog);
  expect(proposal.steps[1]).toMatchObject({
    sourceRefs: { nodeIds: [asPlanNodeId('first')], slots: { first: ['bugs'] } },
  });
  expect(proposal.steps[1]).not.toHaveProperty('parentNodeId');
  expect(() => snapshotSubPlan(doc, '目标', { child: { ...catalog.child, nodes: [] } })).toThrow(/重新选择/);
});
