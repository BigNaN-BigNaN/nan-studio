import { expect, it } from 'vitest';
import { dragged, nodeMenu, sortedTemplates, templateFilterKey, towardMenu } from './canvasMenu.js';
import { computeSubmenuPosition } from './contextMenuModel.js';
import { formatBindingForDisplay } from './keymapModel.js';

const flow = (name: string, id = name, layer = 'workspace') => ({ name, id, layer });
it('[PLAN-C14] 模板按阶段、中文自然顺序和来源排列，覆盖不重复', () => {
  expect(sortedTemplates([])).toEqual([]);
  expect(sortedTemplates([flow('个人 · 教程')])[0]?.label).toBe('个人 · 教程');
  const rows = [
    '轻量 · 小改',
    '标准 · 开发',
    '正式 · 审查',
    '需求 · 讨论',
    '完整 · 按定稿',
    '完整 · 体验',
    '回归 · 单次',
    '回归 · 全量',
    '功能验证 · 演示',
    '发布 · 版本发布（需确认）',
  ].map((name) => flow(name));
  const result = sortedTemplates([...rows].reverse());
  expect(result.map((x) => x.entry)).toEqual(rows);
  expect(result.at(-1)).toMatchObject({ label: '版本发布', badge: '需确认' });
  const custom = Array.from({ length: 50 }, (_, n) => flow('模板' + (n + 1)));
  expect(
    sortedTemplates([
      ...custom.reverse(),
      flow('被覆盖', '模板1', 'global'),
      flow('模板0', 'extra', 'builtin'),
    ]).map((x) => x.label),
  ).toEqual([...custom.reverse().map((x) => x.name), '模板0']);
  expect(sortedTemplates([flow('重复', 'z'), flow('重复', 'a')])[0]?.entry.id).toBe('a');
});
it('[PLAN-C14] 左右斜向保护与拖动阈值', () => {
  for (const sign of [1, -1]) {
    const bounds = { left: sign === 1 ? 100 : -200, right: sign === 1 ? 200 : -100, top: -80, bottom: 80 };
    expect(towardMenu({ x: 0, y: 0 }, { x: 50 * sign, y: 43 }, bounds)).toBe(true);
    expect(towardMenu({ x: 0, y: 0 }, { x: 2 * sign, y: 30 }, bounds)).toBe(false);
  }
  expect(dragged({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(false);
  expect(dragged({ x: 0, y: 0 }, { x: 4, y: 4 })).toBe(true);
  expect(
    computeSubmenuPosition(
      { left: 8, right: 210, top: 0 },
      { width: 210, height: 300 },
      { width: 640, height: 400 },
    ),
  ).toEqual({ left: 214, top: 8 });
});
it('[PLAN-C14] 分组收拢，危险操作置底，平台键位独立', () => {
  const items = nodeMenu(
    ['relay-delete', 'relay-attach-x', 'relay-detach', 'plan-node-retry'].map((id) => ({
      kind: 'item',
      id,
      label: id,
      onSelect: () => {},
    })),
  );
  expect(items.map((x) => x.id)).toEqual(['plan-node-retry', 'groups', 'relay-delete']);
  expect(items[1]).toMatchObject({
    kind: 'submenu',
    children: [{ id: 'relay-attach-x' }, { id: 'relay-detach' }],
  });
  expect(formatBindingForDisplay('Mod+Shift+Z', true)).toBe('⌘⇧Z');
  expect(formatBindingForDisplay('Mod+Z', false)).toBe('Ctrl+Z');
});

it('[PLAN-C14] 确认标记独立于模板分类', () => {
  expect(sortedTemplates([flow('数据迁移（需确认）'), flow('标准 · 开发（需确认）')])).toMatchObject([
    { section: '日常开发', badge: '需确认' },
    { section: '自定义模板', label: '数据迁移', badge: '需确认' },
  ]);
});

it('[PLAN-C14] 斜杠直达筛选，已聚焦时保留正常输入', () => {
  const key = { key: '/', keyCode: 191, isComposing: false, ctrlKey: false, metaKey: false, altKey: false };
  expect(templateFilterKey(key, false)).toBe('focus');
  expect(templateFilterKey(key, true)).toBe('menu');
  expect(templateFilterKey({ ...key, ctrlKey: true }, false)).toBe('menu');
  expect(templateFilterKey({ ...key, key: 'x' }, false)).toBe('type');
});

it('[PLAN-C14] 输入法触发键聚焦筛选，选词期间保留确认、退出及方向键', () => {
  const base = {
    key: 'Process',
    keyCode: 0,
    isComposing: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
  };
  for (const event of [base, { ...base, key: 'a', keyCode: 229 }, { ...base, key: 'a', isComposing: true }]) {
    expect(templateFilterKey(event, false)).toBe('focus-ime');
    expect(templateFilterKey(event, true)).toBe('compose');
  }
  for (const key of ['Enter', 'Escape', 'ArrowLeft', 'ArrowDown', 'ArrowUp']) {
    expect(templateFilterKey({ ...base, key, isComposing: true }, true)).toBe('compose');
    expect(templateFilterKey({ ...base, key }, true)).toBe('menu');
  }
});
