import type { ResolvedModelConfig } from '@nan-studio/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { canvasIdentities, expectedIdentity, runtimeIdentity } from '../canvas/layout/canvasModels.js';
import openai from './brands/openai.svg';
import { ModelBadge } from './ModelBadge.js';

const frozen: ResolvedModelConfig = {
  engine: 'cursor',
  target: { kind: 'model', id: 'claude-sonnet-4.5' },
  fast: 'off',
  reasoningEffort: 'high',
  contextWindow: 256000,
  sources: {},
};
const badge = (props: Parameters<typeof ModelBadge>[0]) =>
  renderToStaticMarkup(createElement(ModelBadge, props));
describe('[CHAT-E07] 全站模型摘要', () => {
  it('编辑和展示只保留执行引擎图标，悬停保留品牌和参数', () => {
    for (const editable of [true, false]) {
      const html = badge({ config: frozen, engine: 'codex', source: 'recorded', editable });
      expect(html.match(/class="mb-icon"/g)).toHaveLength(1);
      expect(html).toContain('title="Cursor"');
      expect(html).toContain('Cursor · Anthropic');
      expect(html).toContain('已记录');
      expect(html).toContain('data-fast="off"');
      expect(html).toContain('推理 高');
      expect(html).toContain('256K');
      expect(html.includes('mb-caret')).toBe(editable);
    }
  });
  it('Codex 固定使用 GPT 图标，纯模型名称不推断引擎图标', () => {
    for (const model of ['gpt-6.3-astra', 'claude-sonnet', '@custom']) {
      const html = badge({ engine: 'codex', model });
      expect(html.match(/class="mb-icon"/g)).toHaveLength(1);
      expect(html).toContain('title="Codex"');
      expect(html).toContain(renderToStaticMarkup(openai));
      expect(badge({ model })).not.toContain('mb-icon');
    }
  });
  it('展示高速和精确容量，特殊名称和仅引擎场景不猜测缺失参数', () => {
    const html = badge({
      engine: 'agy',
      config: { model: 'gemini-3', contextWindow: 1048576, fast: 'on' },
      compact: true,
    });
    expect(html).toContain('AGY · Google');
    expect(html).toContain('data-fast="on"');
    expect(html).toContain('1048576');
    expect(badge({ engine: 'native' })).not.toContain('mb-limit');
    expect(badge({ model: '@unknown', engine: 'cursor' })).not.toContain('OpenAI');
    expect(
      badge({ engine: 'cursor', config: { model: '@main' }, aliases: { main: 'deepseek-v3' } }),
    ).toContain('DeepSeek');
    expect(badge({})).toBe('');
  });
  it('[PLAN-B29] 只读历史和冻结配置，覆盖预览失败时不回填当前方案', () => {
    const old = runtimeIdentity({
      modelProjection: { kind: 'unknown', legacyModel: 'gpt-4' },
      resolvedModelConfig: frozen,
    });
    expect(badge({ ...old })).not.toContain('256K');
    expect(badge({ ...old })).toContain('gpt-4');
    const actual = runtimeIdentity({ modelProjection: { kind: 'recorded', config: frozen } });
    const planned = expectedIdentity(new Map(), 'agent', 'cursor', frozen, { model: 'other' });
    expect(badge(planned)).toContain('预计使用');
    expect(badge(planned)).not.toContain('256K');
    expect(badge(expectedIdentity(new Map([['agent', null]]), 'agent', 'cursor', frozen))).toContain(
      '无法解析',
    );
    expect(canvasIdentities([actual, actual, planned, undefined])).toHaveLength(2);
  });
});
