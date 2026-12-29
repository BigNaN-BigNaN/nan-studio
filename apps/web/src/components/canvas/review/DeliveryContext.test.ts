import { asTurnId, type RunState } from '@nan-studio/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { DeliveryContext, ReviewBody } from './DeliveryContext.js';

it('[WORK-G06] shows a long body and only recovers matching legacy text', () => {
  const text = '文'.repeat(30000).concat('第三点验收');
  const summary = text.slice(0, 2000);
  const turnId = asTurnId('turn');
  expect(renderToStaticMarkup(createElement(ReviewBody, { summary: text, transcript: undefined }))).toContain(
    '第三点验收',
  );
  for (const transcript of [
    { turnId, finalText: text, parts: [] },
    { turnId, parts: [{ kind: 'text' as const, text }] },
  ]) {
    const html = renderToStaticMarkup(createElement(ReviewBody, { summary, transcript }));
    expect(html).toContain('第三点验收');
    expect(html).toContain('恢复完整正文');
  }
  const missing = renderToStaticMarkup(
    createElement(ReviewBody, { summary, transcript: { turnId, parts: [], finalText: '其他轮次' } }),
  );
  expect(missing).toContain('正文可能不完整');
  expect(missing).not.toContain('其他轮次');
});

it('[PLAN-P08] displays stored prompts by turn with the original fallback notice', () => {
  const run = {
    turns: [
      { turnId: 'old', model: 'a', inputRef: { sha256: 'one' } },
      { turnId: 'new', model: 'b', inputRef: { sha256: 'two' } },
    ],
  } as unknown as RunState;
  const html = renderToStaticMarkup(
    createElement(DeliveryContext, { run, texts: { one: '第一轮任务', two: '预算不足，请读取全文文件' } }),
  );
  expect(html).toContain('第一轮任务');
  expect(html).toContain('预算不足，请读取全文文件');
  expect(html.indexOf('预算不足')).toBeLessThan(html.indexOf('第一轮任务'));
});
