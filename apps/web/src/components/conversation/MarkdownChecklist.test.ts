import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MarkdownView, parseMarkdownChecklist, setMarkdownChecklistItem } from './MarkdownView.js';

describe('Markdown 清单', () => {
  it('[PLAN-B20] 忽略代码，保留列表标记、重复项和原始换行', () => {
    const source = [
      '- [ ] 重复',
      '* [X] 已完成',
      '+ [ ] 重复',
      '',
      '```md',
      '- [ ] 代码',
      '```',
      '',
      '    - [ ] 缩进代码',
      '`- [ ] 行内代码`',
    ].join('\r\n');
    const items = parseMarkdownChecklist(source);
    expect(items.map(({ checked }) => checked)).toEqual([false, true, false]);
    expect(setMarkdownChecklistItem(source, items[2]!, true)).toBe(source.replace('+ [ ]', '+ [x]'));
    expect(setMarkdownChecklistItem(source, items[1]!, false)).toBe(source.replace('* [X]', '* [ ]'));
    expect(() => setMarkdownChecklistItem('无清单', items[0]!, true)).toThrow('清单内容已变更');
  });

  it('[PLAN-B20] 会话清单只读，画布清单允许键盘聚焦', () => {
    const text = '- [x] 完成\n- [ ] 待办';
    const readOnly = renderToStaticMarkup(createElement(MarkdownView, { text }));
    const editable = renderToStaticMarkup(
      createElement(MarkdownView, { text, checklist: { onChange: () => undefined } }),
    );
    expect(readOnly.match(/disabled/g)).toHaveLength(2);
    expect(editable).not.toContain('disabled');
    expect(editable).toContain('nodrag nopan');
    expect(editable).toContain('is-done');
  });
});
