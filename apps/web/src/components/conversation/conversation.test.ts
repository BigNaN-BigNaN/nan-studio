import type { Part, StreamFrame } from '@nan-studio/protocol';
import { asTurnId } from '@nan-studio/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { extractEditDiff } from './extractEditDiff.js';
import { coalesceParts, groupTurnParts } from './groupTurnParts.js';
import { MarkdownView, parseMarkdownBlocks, renderInline } from './MarkdownView.js';
import { normalizeLiveParts } from './normalizeLiveParts.js';
import { UserBubble } from './UserBubble.js';

describe('conversation rendering helpers', () => {
  it('normalizes live StreamFrame[] into the same Part[] sequence as Transcript.parts', () => {
    const turnId = asTurnId('turn_1');
    const frames: StreamFrame[] = [
      { turnId, offset: 0, atMs: 10, kind: 'reasoning', data: 'First ' },
      { turnId, offset: 1, atMs: 11, kind: 'reasoning', data: 'thought.' },
      {
        turnId,
        offset: 2,
        atMs: 12,
        kind: 'tool',
        data: JSON.stringify({
          phase: 'start',
          id: 'tc_1',
          name: 'read_file',
          category: 'look',
          input: '{"path":"README.md"}',
        }),
      },
      {
        turnId,
        offset: 3,
        atMs: 13,
        kind: 'tool',
        data: JSON.stringify({
          phase: 'output',
          id: 'tc_1',
          name: 'read_file',
          category: 'look',
          output: 'hello world',
        }),
      },
      {
        turnId,
        offset: 4,
        atMs: 14,
        kind: 'tool',
        data: JSON.stringify({
          phase: 'end',
          id: 'tc_1',
          name: 'read_file',
          category: 'look',
          status: 'ok',
          output: 'hello world',
        }),
      },
      { turnId, offset: 5, atMs: 15, kind: 'text', data: 'Hello ' },
      { turnId, offset: 6, atMs: 16, kind: 'text', data: '**world**' },
    ];

    expect(normalizeLiveParts(frames)).toEqual([
      { kind: 'reasoning', text: 'First thought.' },
      {
        kind: 'tool',
        id: 'tc_1',
        name: 'read_file',
        category: 'look',
        input: '{"path":"README.md"}',
        output: 'hello world',
        status: 'ok',
      },
      { kind: 'text', text: 'Hello **world**' },
    ]);
  });

  it('coalesces fragmented text chunks and groups >= 3 consecutive tool calls', () => {
    const tool = (id: string): Part => ({
      kind: 'tool',
      id,
      name: 'shell',
      category: 'shell',
      status: 'ok',
    });

    const parts: Part[] = [
      { kind: 'text', text: 'Step ' },
      { kind: 'text', text: 'one' },
      tool('t1'),
      tool('t2'),
      { kind: 'text', text: 'Middle' },
      tool('t3'),
      tool('t4'),
      tool('t5'),
    ];

    const coalesced = coalesceParts(parts);
    expect(coalesced[0]).toEqual({ kind: 'text', text: 'Step one' });

    const segments = groupTurnParts(parts);
    expect(segments.map((s) => s.kind)).toEqual(['part', 'tool', 'tool', 'part', 'tool_group']);
    const groupSeg = segments[4];
    expect(groupSeg?.kind).toBe('tool_group');
    if (groupSeg?.kind === 'tool_group') {
      expect(groupSeg.tools).toHaveLength(3);
    }
  });

  it('extracts minimal red/green diff from JSON old_string/new_string and Codex apply_patch', () => {
    const jsonEdit: Extract<Part, { kind: 'tool' }> = {
      kind: 'tool',
      id: 'e1',
      name: 'edit_file',
      category: 'edit',
      input: JSON.stringify({
        file_path: 'src/app.ts',
        old_string: 'const a = 1;\nconst b = 2;',
        new_string: 'const a = 1;\nconst b = 3;',
      }),
      status: 'ok',
    };
    const d1 = extractEditDiff(jsonEdit);
    expect(d1).not.toBeNull();
    expect(d1?.totalAdditions).toBe(1);
    expect(d1?.totalDeletions).toBe(1);
    expect(d1?.hunks[0]?.filePath).toBe('src/app.ts');

    const patchEdit: Extract<Part, { kind: 'tool' }> = {
      kind: 'tool',
      id: 'e2',
      name: 'apply_patch',
      category: 'edit',
      input: [
        '*** Begin Patch',
        '*** Update File: foo.txt',
        '@@ -1,2 +1,2 @@',
        ' line1',
        '-old',
        '+new',
        '*** End Patch',
      ].join('\n'),
      status: 'ok',
    };
    const d2 = extractEditDiff(patchEdit);
    expect(d2?.hunks[0]?.filePath).toBe('foo.txt');
    expect(d2?.totalAdditions).toBe(1);
    expect(d2?.totalDeletions).toBe(1);

    const noDiff: Extract<Part, { kind: 'tool' }> = {
      kind: 'tool',
      id: 'e3',
      name: 'edit_file',
      category: 'edit',
      input: 'plain text without diff markers',
      status: 'ok',
    };
    expect(extractEditDiff(noDiff)).toBeNull();
  });

  it('parses headings, lists, pipe tables, blockquotes, and unclosed streaming fences safely', () => {
    const md = [
      '# 标题一',
      '',
      '- 项一',
      '- 项二',
      '',
      '| 列A | 列B |',
      '| :--- | ---: |',
      '| x | 1 |',
      '',
      '> 引用内容',
      '',
      '```ts',
      'const x = 1;',
    ].join('\n');

    const blocks = parseMarkdownBlocks(md);
    expect(blocks.map((b) => b.kind)).toEqual(['heading', 'list', 'table', 'blockquote', 'code']);
    const codeBlock = blocks[4];
    expect(codeBlock?.kind).toBe('code');
    if (codeBlock?.kind === 'code') {
      expect(codeBlock.lang).toBe('ts');
      expect(codeBlock.unclosed).toBe(true);
      expect(codeBlock.code).toBe('const x = 1;');
    }
  });

  it('renders bold, italic, strikethrough, code, links, and nested inline tokens without regex loop', () => {
    const sample = [
      '1. **操作系统与工作目录**',
      '2. **Node.js 与 pnpm**',
      '3. **a** **b** *italic* ~~strike~~ `inline` [link](https://example.com)',
      '4. **NaN-Studio 通道约定（依据 [AGENTS.md](file:///D:/nan-studio/AGENTS.md)）**',
    ].join('\n');

    const html = renderToStaticMarkup(createElement(MarkdownView, { text: sample }));
    expect(html).toContain('<strong>操作系统与工作目录</strong>');
    expect(html).toContain('<strong>Node.js 与 pnpm</strong>');
    expect(html).toContain('<strong>a</strong> <strong>b</strong> <em>italic</em> <del>strike</del>');
    expect(html).toContain('<code class="ns-md-code">inline</code>');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain(
      '<strong>NaN-Studio 通道约定（依据 <code class="ns-md-code" title="本地文件链接（已降级只读展示）">AGENTS.md (file:///D:/nan-studio/AGENTS.md)</code>）</strong>',
    );

    const nestedHtml = renderToStaticMarkup(
      createElement(MarkdownView, { text: '**outer ~~del~~ `code`** and ~~outer *inner* **bold**~~' }),
    );
    expect(nestedHtml).toContain(
      '<strong>outer <del>del</del> <code class="ns-md-code">code</code></strong>',
    );
    expect(nestedHtml).toContain('<del>outer <em>inner</em> <strong>bold</strong></del>');

    const nodes = renderInline('**outer ~~del~~**', 'k');
    expect(nodes).toHaveLength(1);
  });

  it('renders UserBubble image thumbnails when images are attached', () => {
    const html = renderToStaticMarkup(
      createElement(UserBubble, {
        index: 1,
        session: 'new',
        text: '请看这张图',
        images: [
          {
            blob: { sha256: 'b'.repeat(64), size: 512, mime: 'image/png' },
            name: 'shot.png',
          },
        ],
      }),
    );
    expect(html).toContain('data-testid="conv-user-images"');
    expect(html).toContain(`/api/blobs/${'b'.repeat(64)}`);
    expect(html).toContain('请看这张图');
  });
});
