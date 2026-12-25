import { describe, expect, it } from 'vitest';
import {
  appendContributionNode,
  contributionIds,
  diffMissingBuiltinNodes,
  findContributionNode,
  moveContributionNode,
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

  it('[WS-A01] moves nodes across siblings, groups, root and nested groups immutably', () => {
    const untouchedGroup: PromptContributionNode = {
      id: 'group.untouched',
      kind: 'group',
      title: '未变动分组',
      children: [{ id: 'untouched.slot', kind: 'slot', title: '工作区', slotKey: 'workspaceContext' }],
    };
    const nestedGroup: PromptContributionNode = {
      id: 'group.nested',
      kind: 'group',
      title: '子分组',
      when: { facets: { interactionMode: ['plan_root'] } },
      autoHeading: true,
      headingLevel: 3,
      children: [
        {
          id: 'nested.inline',
          kind: 'inline',
          title: '禁用内联',
          text: 'keep me',
          enabled: false,
          when: { facets: { branchAssist: ['propose'] } },
        },
      ],
    };
    const tree: readonly PromptContributionNode[] = [
      {
        id: 'group.base',
        kind: 'group',
        title: '基座',
        children: [
          { id: 'base.persona', kind: 'persona', title: '人设' },
          { id: 'base.qa', kind: 'asset', title: '问答', assetKey: 'orchestrator-qa' },
          nestedGroup,
        ],
      },
      { id: 'slot.roster', kind: 'slot', title: '名册', slotKey: 'roster' },
      untouchedGroup,
    ];
    const originalIds = [...contributionIds(tree)].sort();

    // 1. Same-parent reorder inside group (targetIndex calculated after removal)
    const reorderedGroup = moveContributionNode(tree, {
      nodeId: 'base.persona',
      targetParentId: 'group.base',
      targetIndex: 2,
    });
    const baseAfterReorder = reorderedGroup[0] as Extract<PromptContributionNode, { kind: 'group' }>;
    expect(baseAfterReorder.children.map((c) => c.id)).toEqual(['base.qa', 'group.nested', 'base.persona']);
    expect(reorderedGroup[2]).toBe(untouchedGroup);
    expect([...contributionIds(reorderedGroup)].sort()).toEqual(originalIds);

    // 2. Same-parent reorder at root (end insertion after removal)
    const reorderedRoot = moveContributionNode(tree, {
      nodeId: 'group.base',
      targetParentId: null,
      targetIndex: 2,
    });
    expect(reorderedRoot.map((n) => n.id)).toEqual(['slot.roster', 'group.untouched', 'group.base']);
    expect(reorderedRoot[0]).toBe(tree[1]);
    expect(reorderedRoot[2]).toBe(tree[0]);

    // 3. Cross-group move from root into nested group, preserving untouched branches
    const movedIntoNested = moveContributionNode(tree, {
      nodeId: 'slot.roster',
      targetParentId: 'group.nested',
      targetIndex: 1,
    });
    const nestedAfterInsert = findContributionNode(movedIntoNested, 'group.nested') as Extract<
      PromptContributionNode,
      { kind: 'group' }
    >;
    expect(nestedAfterInsert.children.map((c) => c.id)).toEqual(['nested.inline', 'slot.roster']);
    expect(movedIntoNested.map((n) => n.id)).toEqual(['group.base', 'group.untouched']);
    expect(movedIntoNested[1]).toBe(untouchedGroup);
    expect([...contributionIds(movedIntoNested)].sort()).toEqual(originalIds);

    // 4. Move node with subtree and metadata from nested group up to root, preserving exact node reference
    const movedSubtreeToRoot = moveContributionNode(tree, {
      nodeId: 'group.nested',
      targetParentId: null,
      targetIndex: 1,
    });
    expect(movedSubtreeToRoot.map((n) => n.id)).toEqual([
      'group.base',
      'group.nested',
      'slot.roster',
      'group.untouched',
    ]);
    expect(movedSubtreeToRoot[1]).toBe(nestedGroup);
    expect(movedSubtreeToRoot[3]).toBe(untouchedGroup);
    expect(findContributionNode(movedSubtreeToRoot, 'nested.inline')).toEqual({
      id: 'nested.inline',
      kind: 'inline',
      title: '禁用内联',
      text: 'keep me',
      enabled: false,
      when: { facets: { branchAssist: ['propose'] } },
    });

    // 5. Original tree remains untouched
    expect(tree.map((n) => n.id)).toEqual(['group.base', 'slot.roster', 'group.untouched']);
    expect((tree[0] as Extract<PromptContributionNode, { kind: 'group' }>).children.map((c) => c.id)).toEqual(
      ['base.persona', 'base.qa', 'group.nested'],
    );
  });

  it('[WS-A01] returns the original tree reference for invalid or no-op moves', () => {
    const tree: readonly PromptContributionNode[] = [
      {
        id: 'group.base',
        kind: 'group',
        title: '基座',
        children: [
          { id: 'base.persona', kind: 'persona', title: '人设' },
          {
            id: 'group.child',
            kind: 'group',
            title: '子组',
            children: [{ id: 'child.inline', kind: 'inline', title: '内联', text: 'x' }],
          },
        ],
      },
      { id: 'slot.roster', kind: 'slot', title: '名册', slotKey: 'roster' },
    ];

    // Missing source
    expect(moveContributionNode(tree, { nodeId: 'missing', targetParentId: null, targetIndex: 0 })).toBe(
      tree,
    );
    // Missing target parent
    expect(
      moveContributionNode(tree, { nodeId: 'slot.roster', targetParentId: 'missing', targetIndex: 0 }),
    ).toBe(tree);
    // Target parent is not a group
    expect(
      moveContributionNode(tree, { nodeId: 'slot.roster', targetParentId: 'base.persona', targetIndex: 0 }),
    ).toBe(tree);
    // Self as target
    expect(
      moveContributionNode(tree, { nodeId: 'group.base', targetParentId: 'group.base', targetIndex: 0 }),
    ).toBe(tree);
    // Direct child or deep descendant as target (would create cycle)
    expect(
      moveContributionNode(tree, { nodeId: 'group.base', targetParentId: 'group.child', targetIndex: 0 }),
    ).toBe(tree);
    // Out-of-bounds, negative, non-integer targetIndex
    expect(
      moveContributionNode(tree, { nodeId: 'base.persona', targetParentId: 'group.base', targetIndex: 2 }),
    ).toBe(tree);
    expect(moveContributionNode(tree, { nodeId: 'slot.roster', targetParentId: null, targetIndex: 2 })).toBe(
      tree,
    );
    expect(
      moveContributionNode(tree, { nodeId: 'slot.roster', targetParentId: 'group.base', targetIndex: 3 }),
    ).toBe(tree);
    expect(moveContributionNode(tree, { nodeId: 'slot.roster', targetParentId: null, targetIndex: -1 })).toBe(
      tree,
    );
    expect(
      moveContributionNode(tree, { nodeId: 'slot.roster', targetParentId: null, targetIndex: 0.5 }),
    ).toBe(tree);
    expect(
      moveContributionNode(tree, { nodeId: 'slot.roster', targetParentId: null, targetIndex: Number.NaN }),
    ).toBe(tree);
    // No-op move (same parent and same index)
    expect(moveContributionNode(tree, { nodeId: 'slot.roster', targetParentId: null, targetIndex: 1 })).toBe(
      tree,
    );
    expect(
      moveContributionNode(tree, { nodeId: 'base.persona', targetParentId: 'group.base', targetIndex: 0 }),
    ).toBe(tree);

    // Duplicate IDs in tree
    const dupTree: readonly PromptContributionNode[] = [
      ...tree,
      { id: 'slot.roster', kind: 'inline', title: '重复', text: 'dup' },
    ];
    expect(
      moveContributionNode(dupTree, { nodeId: 'slot.roster', targetParentId: 'group.base', targetIndex: 0 }),
    ).toBe(dupTree);
  });
});
