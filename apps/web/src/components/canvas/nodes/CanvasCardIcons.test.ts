import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { CardStatus, NodeKindIcon } from './CanvasCardIcons.js';

it('[PLAN-B11] 类型图标提供中文名称', () => {
  for (const kind of ['planner', 'run', 'work', 'join', 'land', 'lock_acquire'] as const) {
    const html = renderToStaticMarkup(createElement(NodeKindIcon, { kind }));
    expect(html).toContain('<path');
    expect(html).toMatch(/aria-label="[一-龥]+"/);
  }
});

it.each([
  ['muted', '待启动', '●'],
  ['blue', '执行中', '●'],
  ['green', '已完成', '✓'],
  ['red', '失败', '⊗'],
  ['amber', '待审批', '!'],
  ['muted', '已取消', '⊘'],
])('[PLAN-B11] %s 状态 %s 具有独立图标与提示', (tone, label, symbol) => {
  const html = renderToStaticMarkup(
    createElement(CardStatus, { tone, label, cancelled: label === '已取消' }),
  );
  expect(html).toContain('st-' + tone);
  expect(html).toContain('title="' + label + '"');
  expect(html).toContain(symbol);
});
