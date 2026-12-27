import type { Part, StreamFrame } from '@nan-studio/protocol';
import { asPlanId, asRunId, asTurnId } from '@nan-studio/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AssistantTurn } from './AssistantTurn.js';
import { extractEditDiff } from './extractEditDiff.js';
import { coalesceParts, groupTurnParts } from './groupTurnParts.js';
import { MarkdownView, parseMarkdownBlocks, renderInline } from './MarkdownView.js';
import { normalizeLiveParts } from './normalizeLiveParts.js';
import { formatOrchestratorPlanForCopy, parseOrchestratorPlanText } from './orchestratorPlanFormat.js';
import { ToolCard } from './ToolCard.js';
import { UserBubble } from './UserBubble.js';

describe('conversation rendering helpers', () => {
  it('[WEB-N04] renders Chinese tool names without rewriting inputs or custom tools', () => {
    for (const [name, label] of [
      ['command_execution', '执行命令'],
      ['read_file', '读取文件'],
      ['write_file', '写入文件'],
      ['custom_reader', 'custom_reader'],
    ] as const) {
      const html = renderToStaticMarkup(
        createElement(ToolCard, {
          tool: { kind: 'tool', id: '1', name, category: 'look', input: 'README.md', status: 'ok' },
        }),
      );
      expect(html).toContain(`>${label}<`);
      expect(html).toContain('README.md');
      if (name !== label) expect(html).not.toContain(name);
    }
  });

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

  it('folds Plan prompt Context JSON wrapper in UserBubble cleanly', () => {
    const wrapped = [
      'Plan plan-mxrjbh60 prompt:',
      '两个工作完成了是不是可以合回主线了',
      'Context:',
      '{"brief":{"title":"优化工作台"},"nodeCount":3}',
    ].join('\n');
    const html = renderToStaticMarkup(
      createElement(UserBubble, { index: 2, session: 'resumed', text: wrapped }),
    );
    expect(html).toContain('两个工作完成了是不是可以合回主线了');
    expect(html).toContain('上下文快照');
    expect(html).not.toContain('Plan plan-mxrjbh60 prompt:');
  });

  it('parses Orchestrator fenced JSON reply + propose_branch steps into readable Markdown and action cards', () => {
    const raw = [
      '```json',
      JSON.stringify(
        {
          summary: '暂不建议直接合回主线，需先清理旧基线。',
          steps: [
            {
              kind: 'reply',
              markdown: '**请勿直接执行 Land**。\n\n1. 分支 1 无代码改动\n2. 分支 2 落后主线',
            },
            {
              kind: 'propose_branch',
              title: '干净迁移 UI 改动',
              goal: '基于最新 main 迁移 OverviewView 与 styles.css',
              agentId: 'ns-web-dev',
              includeGate: true,
            },
          ],
        },
        null,
        2,
      ),
      '```',
    ].join('\n');

    const parsed = parseOrchestratorPlanText(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.replies).toHaveLength(1);
    expect(parsed?.actions).toHaveLength(1);
    expect(parsed?.actions[0]?.label).toBe('规划分支');
    expect(parsed?.actions[0]?.meta).toEqual(['@ns-web-dev', '含门禁']);

    const copyText = formatOrchestratorPlanForCopy(parsed!);
    expect(copyText).toContain('**请勿直接执行 Land**');
    expect(copyText).toContain('[规划分支] 干净迁移 UI 改动');

    const html = renderToStaticMarkup(
      createElement(AssistantTurn, {
        engine: 'agy',
        parseOrchestratorOutput: true,
        parts: [{ kind: 'text', text: raw }],
        turn: {
          turnId: asTurnId('turn_orch_1'),
          index: 2,
          session: 'resumed',
          status: 'completed',
          model: 'gemini-4-neon-medium',
          origin: { kind: 'assistant', planId: asPlanId('plan-1') },
          permission: { mode: 'ask' },
          startedAtMs: 1,
          endedAtMs: 2,
          inputRef: { sha256: 'inline', size: 10, mime: 'text/plain' },
        },
      }),
    );
    expect(html).toContain('data-testid="orchestrator-plan-view"');
    expect(html).toContain('<strong>请勿直接执行 Land</strong>');
    expect(html).toContain('干净迁移 UI 改动');
    expect(html).toContain('data-testid="orch-branch-prompt-fold"');
    expect(html).toContain('分支提示词');
    expect(html).not.toContain(
      '<details class="ns-orch-branch-fold" data-testid="orch-branch-prompt-fold" open',
    );
    expect(html).toContain('查看原始规划 JSON');
  });

  it('keeps non-branch action details expanded while folding propose_branch details by default', () => {
    const raw = [
      '```json',
      JSON.stringify({
        summary: '分支与等待节点示例',
        steps: [
          {
            kind: 'propose_branch',
            tempId: 'b1',
            title: '子分支 A',
            goal: '这是应当默认折叠的分支提示词',
          },
          {
            kind: 'arm_wait',
            wait: { label: '人工确认', reason: '这是等待节点说明' },
          },
        ],
      }),
      '```',
    ].join('\n');

    const html = renderToStaticMarkup(
      createElement(AssistantTurn, {
        engine: 'agy',
        parseOrchestratorOutput: true,
        parts: [{ kind: 'text', text: raw }],
        turn: {
          turnId: asTurnId('turn_orch_2'),
          index: 1,
          session: 'new',
          status: 'completed',
          model: 'gemini-4-neon-medium',
          origin: { kind: 'assistant', planId: asPlanId('plan-1') },
          permission: { mode: 'ask' },
          startedAtMs: 1,
          endedAtMs: 2,
          inputRef: { sha256: 'inline', size: 10, mime: 'text/plain' },
        },
      }),
    );

    expect(html).toContain(
      '<details class="ns-orch-branch-fold" data-testid="orch-branch-prompt-fold"><summary class="ns-orch-branch-fold-summary">分支提示词</summary>',
    );
    expect(html).toContain('这是应当默认折叠的分支提示词');
    expect(html).toContain('<div class="ns-orch-action-detail muted">这是等待节点说明</div>');
  });

  it('extracts partial streaming Orchestrator JSON fields without dumping raw escaped JSON', () => {
    const streamingPartial =
      '```json\n{\n  "summary": "正在核查分支状态",\n  "steps": [\n    {\n      "kind": "reply",\n      "markdown": "第一行结论\\n第二行建议';
    const parsed = parseOrchestratorPlanText(streamingPartial, { isStreaming: true });
    expect(parsed).not.toBeNull();
    expect(parsed?.streaming).toBe(true);
    expect(parsed?.summary).toBe('正在核查分支状态');
    expect(parsed?.replies[0]).toBe('第一行结论\n第二行建议');
  });

  it('does not render invalid or retried orchestrator JSON as 规划结论 [PLAN-C02]', () => {
    const invalidJson = JSON.stringify({
      summary: '看似正常的摘要',
      steps: [{ kind: 'propose_branch', title: '分支A', goal: '目标A' }],
    });
    const baseTurn = {
      turnId: asTurnId('turn-invalid'),
      runId: asRunId('run-1'),
      index: 0,
      session: 'new' as const,
      status: 'completed' as const,
      model: 'stub-model',
      origin: { kind: 'assistant' as const, planId: asPlanId('plan-1') },
      permission: { mode: 'ask' as const },
      startedAtMs: 1,
      endedAtMs: 2,
      inputRef: { sha256: 'inline', size: 10, mime: 'text/plain' },
    };

    const invalidHtml = renderToStaticMarkup(
      createElement(AssistantTurn, {
        engine: 'codex',
        parseOrchestratorOutput: true,
        orchestratorTurnOutcome: 'invalid',
        orchestratorError: '第 1 步：锁由系统处理',
        parts: [{ kind: 'text', text: invalidJson }],
        turn: baseTurn,
      }),
    );
    expect(invalidHtml).not.toContain('规划结论');
    expect(invalidHtml).toContain('提案无效（未创建节点）');
    expect(invalidHtml).toContain('未创建原因：第 1 步：锁由系统处理');
    expect(invalidHtml).toContain('查看原始输出');

    const retriedHtml = renderToStaticMarkup(
      createElement(AssistantTurn, {
        engine: 'codex',
        parseOrchestratorOutput: true,
        orchestratorTurnOutcome: 'retried',
        parts: [{ kind: 'text', text: invalidJson }],
        turn: baseTurn,
      }),
    );
    expect(retriedHtml).not.toContain('规划结论');
    expect(retriedHtml).toContain('校验未通过（已触发自动纠错）');
  });
});
