import { describe, expect, it } from 'vitest';
import {
  appendContributionNode,
  diffMissingBuiltinNodes,
  findContributionNode,
  moveContributionNodeSibling,
  normalizeAssistantPromptTreeConfig,
  removeContributionNode,
  updateContributionNode,
  validateContributionTree,
} from './prompt-tree-helpers.js';
import type { PromptContributionNode } from './work-types.js';

describe('prompt-tree-helpers', () => {
  const sampleTree: readonly PromptContributionNode[] = [
    {
      id: 'group.base',
      kind: 'group',
      title: '基座',
      children: [
        { id: 'base.persona', kind: 'persona', title: '人设' },
        { id: 'base.qa', kind: 'asset', title: '问答', assetKey: 'orchestrator-qa' },
      ],
    },
    {
      id: 'slot.roster',
      kind: 'slot',
      title: '名册',
      slotKey: 'roster',
    },
  ];

  it('finds, appends, updates, reorders, and removes nodes immutably', () => {
    expect(findContributionNode(sampleTree, 'base.qa')?.kind).toBe('asset');
    expect(findContributionNode(sampleTree, 'missing')).toBeUndefined();

    const appended = appendContributionNode(sampleTree, 'group.base', {
      id: 'base.custom',
      kind: 'inline',
      title: '自定义',
      text: 'hello',
    });
    expect(findContributionNode(appended, 'base.custom')?.kind).toBe('inline');

    const updated = updateContributionNode(appended, 'base.custom', (n) => ({ ...n, enabled: false }));
    expect(findContributionNode(updated, 'base.custom')?.enabled).toBe(false);

    const moved = moveContributionNodeSibling(updated, 'base.custom', 'up');
    const baseChildren = (moved[0] as Extract<PromptContributionNode, { kind: 'group' }>).children;
    expect(baseChildren.map((c) => c.id)).toEqual(['base.persona', 'base.custom', 'base.qa']);

    const removed = removeContributionNode(moved, 'base.custom');
    expect(findContributionNode(removed, 'base.custom')).toBeUndefined();
  });

  it('diffs missing builtin nodes and validates tree health warnings', () => {
    const partial: readonly PromptContributionNode[] = [
      {
        id: 'group.base',
        kind: 'group',
        title: '基座',
        children: [{ id: 'base.persona', kind: 'persona', title: '人设' }],
      },
    ];
    const diff = diffMissingBuiltinNodes(partial, sampleTree);
    expect(diff.map((d) => d.node.id)).toEqual(['base.qa', 'slot.roster']);
    expect(diff[0]?.parentId).toBe('group.base');
    expect(diff[1]?.parentId).toBeNull();

    const warnings = validateContributionTree(partial, new Set(['orchestrator-qa']));
    expect(warnings.some((w) => w.code === 'missing_roster')).toBe(true);
    expect(warnings.some((w) => w.code === 'missing_planning_prompt')).toBe(true);

    const brokenAssetTree: readonly PromptContributionNode[] = [
      ...sampleTree,
      { id: 'bad.asset', kind: 'asset', title: '缺失资产', assetKey: 'does-not-exist' },
    ];
    const brokenWarnings = validateContributionTree(brokenAssetTree, new Set(['orchestrator-qa']));
    expect(brokenWarnings.some((w) => w.code === 'missing_asset' && w.nodeId === 'bad.asset')).toBe(true);
  });

  it('normalizes raw PromptTree JSON configs safely', () => {
    expect(normalizeAssistantPromptTreeConfig(null)).toBeNull();
    expect(normalizeAssistantPromptTreeConfig({ nodes: 'bad' })).toBeNull();
    const norm = normalizeAssistantPromptTreeConfig({
      schemaVersion: 1,
      id: 'assistant',
      baseBuiltinVersion: 2,
      nodes: [
        {
          id: 'g1',
          kind: 'group',
          title: '分组',
          autoHeading: true,
          headingLevel: 2,
          children: [{ id: 's1', kind: 'slot', title: '名册', slotKey: 'roster' }],
        },
        { kind: 'unknown' },
      ],
    });
    expect(norm).not.toBeNull();
    expect(norm?.nodes).toHaveLength(1);
    expect(norm?.baseBuiltinVersion).toBe(2);
  });
});
