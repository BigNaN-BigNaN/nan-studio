import { describe, expect, it } from 'vitest';
import {
  buildAgentPromptPreviewSegments,
  expandDynamicPromptRefs,
  extractPromptPlaceholders,
  findDynamicPromptRefs,
  formatPromptAsset,
  makePromptSlotRaw,
  serializeDynamicPromptRef,
  tokenizeAgentPrompt,
  tokenizePromptAsset,
  validatePromptFormatArgs,
} from './prompt-format.js';

describe('prompt-format & reference capsules (protocol)', () => {
  it('extracts and formats positional & named placeholders while respecting escape', () => {
    const tpl = '请作为 {{:角色}} 检查 {{}}，并保留 \\{{:字面量}}。';
    const slots = extractPromptPlaceholders(tpl);
    expect(slots).toHaveLength(2);
    expect(slots[0]).toMatchObject({ index: 0, label: '角色', displayLabel: '角色', raw: '{{:角色}}' });
    expect(slots[1]).toMatchObject({ index: 1, label: '', displayLabel: '参数 2', raw: '{{}}' });

    expect(makePromptSlotRaw(' 关注点 ')).toBe('{{:关注点}}');
    expect(makePromptSlotRaw()).toBe('{{}}');

    expect(validatePromptFormatArgs(tpl, ['架构师'])).toMatchObject({ ok: false, expected: 2, actual: 1 });
    expect(formatPromptAsset(tpl, ['架构师', 'config'])).toBe(
      '请作为 架构师 检查 config，并保留 {{:字面量}}。',
    );

    const tokens = tokenizePromptAsset(tpl);
    expect(tokens.filter((t) => t.kind === 'placeholder')).toHaveLength(2);
  });

  it('scans balanced {{prompt:<id> | [...]}} refs with nested brackets, pipes, and quotes', () => {
    const raw = serializeDynamicPromptRef('pr-review', ['a|b}}["x"]', 'line1\nline2']);
    const text = `前言 ${raw} 后缀 {{prompt:checklist}}`;
    const refs = findDynamicPromptRefs(text);
    expect(refs).toHaveLength(2);
    expect(refs[0]).toMatchObject({
      ref: 'pr-review',
      args: ['a|b}}["x"]', 'line1\nline2'],
    });
    expect(refs[1]).toMatchObject({ ref: 'checklist', args: [] });

    const toks = tokenizeAgentPrompt(`工作区 {{workspace.path}} ${raw} {{input}}`);
    expect(toks.map((t) => t.kind)).toEqual(['text', 'var', 'text', 'prompt_ref', 'text', 'var']);
  });

  it('expands dynamic refs strictly by exact id and exposes errors on missing/mismatch', () => {
    const prompts = [
      { id: 'pr-review', title: 'PR 审查', content: '角色={{:角色}} 模块={{:模块}}' },
      { id: 'checklist', title: '安全清单', content: '禁止硬编码密钥。' },
    ] as const;

    const okRes = expandDynamicPromptRefs(
      '{{prompt:pr-review | ["架构师", "runtime"]}}\n{{prompt:checklist}}',
      prompts,
    );
    expect(okRes).toEqual({
      ok: true,
      value: '角色=架构师 模块=runtime\n禁止硬编码密钥。',
    });

    const missingRes = expandDynamicPromptRefs('{{prompt:missing}}', prompts);
    expect(missingRes.ok).toBe(false);

    const mismatchRes = expandDynamicPromptRefs('{{prompt:pr-review | ["only-one"]}}', prompts);
    expect(mismatchRes.ok).toBe(false);

    const segs = buildAgentPromptPreviewSegments(
      '在 {{workspace.path}} 下：{{prompt:pr-review | ["审核员", "web"]}}',
      prompts,
      'D:\\nan-studio',
    );
    expect(segs.some((s) => s.kind === 'var' && s.resolvedValue === 'D:\\nan-studio')).toBe(true);
    expect(segs.some((s) => s.kind === 'arg' && s.value === '审核员')).toBe(true);
  });
});
