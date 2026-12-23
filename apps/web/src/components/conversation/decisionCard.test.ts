import type { AssistantDecisionOption, AssistantDecisionQuestion, Part } from '@nan-studio/protocol';
import { asPlanId, asTurnId } from '@nan-studio/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AssistantTurn } from './AssistantTurn.js';
import { DecisionCard } from './DecisionCard.js';
import {
  extractFallbackDecisionOptions,
  formatDecisionReply,
  getDecisionSubmitLabel,
  isMultiOptionChosenFromReply,
  isSingleOptionChosenFromReply,
  parseDecisionReply,
  unwrapUserReplyText,
} from './decisionReply.js';
import { parseOrchestratorPlanText } from './orchestratorPlanFormat.js';
import { ToolGroupCard } from './ToolGroupCard.js';
import { UserBubble } from './UserBubble.js';

describe('decisionReply helpers', () => {
  const optA: AssistantDecisionOption = {
    label: '方案 A：增量重构',
    description: '只修改必要组件',
    value: '按方案 A 执行增量重构',
    recommended: true,
  };
  const optB: AssistantDecisionOption = {
    label: '方案 B：重写',
    value: '按方案 B 执行重写',
  };

  const q1: AssistantDecisionQuestion = {
    id: 'q1',
    title: '架构策略',
    options: [optA, optB],
  };
  const q2: AssistantDecisionQuestion = {
    id: 'q2',
    title: '测试范围',
    options: [{ label: '单测 + 截图', recommended: true }, { label: '仅单测' }],
  };

  it('formats single and multi-question replies with optional remark and parses them back', () => {
    const singleReply = formatDecisionReply({ singleOption: optA, remark: '优先保证稳定性' });
    expect(singleReply).toBe('按方案 A 执行增量重构\n\n补充备注：\n优先保证稳定性');
    expect(parseDecisionReply(singleReply)).toEqual({
      choicesText: '按方案 A 执行增量重构',
      remarkText: '优先保证稳定性',
    });
    expect(isSingleOptionChosenFromReply(singleReply, optA)).toBe(true);
    expect(isSingleOptionChosenFromReply(singleReply, optB)).toBe(false);

    const multiReply = formatDecisionReply({
      multiSelections: [
        { question: q1, option: optB },
        { question: q2, option: q2.options[0]! },
      ],
      remark: '注意边界',
    });
    expect(multiReply).toContain('已确认以下决策：');
    expect(multiReply).toContain('1. 架构策略：按方案 B 执行重写');
    expect(multiReply).toContain('2. 测试范围：单测 + 截图');
    expect(isMultiOptionChosenFromReply(multiReply, q1, optB)).toBe(true);
    expect(isMultiOptionChosenFromReply(multiReply, q1, optA)).toBe(false);
    expect(isMultiOptionChosenFromReply(multiReply, q2, q2.options[0]!)).toBe(true);
  });

  it('does not falsely match option text inside the remark body', () => {
    const reply = formatDecisionReply({
      singleOption: optA,
      remark: '不要按方案 B 执行重写',
    });
    expect(isSingleOptionChosenFromReply(reply, optA)).toBe(true);
    expect(isSingleOptionChosenFromReply(reply, optB)).toBe(false);
  });

  it('computes submit labels for recommended, custom, remark, and incomplete states', () => {
    expect(
      getDecisionSubmitLabel({
        submitting: false,
        totalQuestions: 1,
        selectedCount: 1,
        hasAnyRecommended: true,
        allMatchRecommended: true,
        hasRemark: false,
      }),
    ).toBe('采纳推荐方案');

    expect(
      getDecisionSubmitLabel({
        submitting: false,
        totalQuestions: 2,
        selectedCount: 2,
        hasAnyRecommended: true,
        allMatchRecommended: true,
        hasRemark: true,
      }),
    ).toBe('采纳推荐并附备注');

    expect(
      getDecisionSubmitLabel({
        submitting: false,
        totalQuestions: 2,
        selectedCount: 1,
        hasAnyRecommended: true,
        allMatchRecommended: false,
        hasRemark: false,
      }),
    ).toBe('还有 1 项待选');
  });

  it('extracts fallback options from plain Markdown option lists', () => {
    const md = [
      '### 方案选择',
      '- **方案 A**（推荐）：沿用现有协议扩展字段，改动最小',
      '- **方案 B**：新建独立事件类型，需同步改造后端',
    ].join('\n');
    const opts = extractFallbackDecisionOptions(md);
    expect(opts).toHaveLength(2);
    expect(opts[0]?.recommended).toBe(true);
    expect(opts[0]?.label).toContain('方案 A');
    expect(opts[1]?.label).toContain('方案 B');
  });

  it('unwraps Plan prompt wrapper when matching historical replies', () => {
    const wrapped = 'Plan plan-1 prompt:\n按方案 A 执行增量重构\nContext:\n{"nodeCount":2}';
    expect(unwrapUserReplyText(wrapped)).toBe('按方案 A 执行增量重构');
  });
});

describe('orchestratorPlanFormat structured request_human & compact rendering', () => {
  it('parses structured request_human options and questions while keeping plain prompt compatible', () => {
    const raw = JSON.stringify({
      summary: '需要拍板执行方案',
      steps: [
        {
          kind: 'request_human',
          prompt: '请选择分支策略',
          options: [
            { label: '方案 A', description: '单分支', recommended: true },
            { label: '方案 B', description: '双分支并行' },
          ],
        },
        {
          kind: 'request_human',
          prompt: '纯文本确认',
        },
      ],
    });
    const parsed = parseOrchestratorPlanText(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.decisions).toHaveLength(1);
    expect(parsed?.decisions[0]?.options).toHaveLength(2);
    expect(parsed?.actions).toHaveLength(1);
    expect(parsed?.actions[0]?.label).toBe('需你确认');
  });

  it('renders DecisionCard in active mode (preselecting recommended) and archived read-only mode', () => {
    const activeHtml = renderToStaticMarkup(
      createElement(DecisionCard, {
        request: {
          prompt: '请选择执行策略',
          options: [{ label: '方案 A', recommended: true }, { label: '方案 B' }],
        },
        isActive: true,
        onSubmit: () => {},
      }),
    );
    expect(activeHtml).toContain('data-testid="orchestrator-decision-card"');
    expect(activeHtml).toContain('data-active="true"');
    expect(activeHtml).toContain('data-selected="true"');
    expect(activeHtml).toContain('采纳推荐方案');
    expect(activeHtml).toContain('补充备注（可选，Enter 提交）');

    const archivedHtml = renderToStaticMarkup(
      createElement(DecisionCard, {
        request: {
          prompt: '请选择执行策略',
          options: [{ label: '方案 A', recommended: true }, { label: '方案 B' }],
        },
        isActive: false,
        nextUserReply: '方案 B\n\n补充备注：\n先走 B',
      }),
    );
    expect(archivedHtml).toContain('data-active="false"');
    expect(archivedHtml).toContain('已回复');
    expect(archivedHtml).toContain('data-chosen="true"');
    expect(archivedHtml).toContain('已选');
    expect(archivedHtml).toContain('先走 B');
    expect(archivedHtml).not.toContain('data-testid="decision-submit-btn"');
  });

  it('renders compact UserBubble, AssistantTurn, and ToolGroupCard without noisy chrome', () => {
    const userHtml = renderToStaticMarkup(
      createElement(UserBubble, { index: 1, session: 'new', text: 'hello', compact: true }),
    );
    expect(userHtml).toContain('is-compact');
    expect(userHtml).not.toContain('第 1 轮');
    expect(userHtml).not.toContain('新会话');

    const tools: readonly Extract<Part, { kind: 'tool' }>[] = [
      { kind: 'tool', id: 't1', name: 'read_file', category: 'look', status: 'ok' },
      { kind: 'tool', id: 't2', name: 'edit_file', category: 'edit', status: 'ok' },
      { kind: 'tool', id: 't3', name: 'shell', category: 'shell', status: 'ok' },
    ];
    const groupHtml = renderToStaticMarkup(
      createElement(ToolGroupCard, { tools, isStreaming: false, compact: true }),
    );
    expect(groupHtml).toContain('is-compact');
    expect(groupHtml).toContain('3 次工具调用');
    expect(groupHtml).not.toContain('ns-conv-tool-group-cats');

    const turnHtml = renderToStaticMarkup(
      createElement(AssistantTurn, {
        engine: 'agy',
        compact: true,
        parseOrchestratorOutput: true,
        parts: [{ kind: 'text', text: '规划已完成' }],
        turn: {
          turnId: asTurnId('turn_compact_1'),
          index: 1,
          session: 'new',
          status: 'completed',
          model: 'gemini-4-neon-medium',
          origin: { kind: 'assistant', planId: asPlanId('plan-1') },
          permission: { mode: 'ask' },
          startedAtMs: 1,
          endedAtMs: 2,
          inputRef: { sha256: 'inline', size: 10, mime: 'text/plain' },
          usage: { inputTokens: 10, outputTokens: 20 },
        },
      }),
    );
    expect(turnHtml).toContain('is-compact');
    expect(turnHtml).toContain('conv-compact-actions-turn_compact_1');
    expect(turnHtml).not.toContain('ns-conv-usage');
  });

  it('[PLAN-A06] formats draft_materials steps into readable Chinese action cards without exposing raw JSON', () => {
    const raw = JSON.stringify({
      summary: '已生成 2 份素材草稿',
      steps: [
        { kind: 'reply', markdown: '已按要求拆出两份需求素材，请在上方预览确认。' },
        {
          kind: 'draft_materials',
          items: [
            { title: '模块一：鉴权', text: '登录与会话校验' },
            { title: '模块二：画布', text: '防重叠排布' },
          ],
        },
      ],
    });
    const parsed = parseOrchestratorPlanText(raw);
    expect(parsed).not.toBeNull();
    expect(parsed?.actions).toHaveLength(1);
    expect(parsed?.actions[0]?.label).toBe('素材草稿');
    expect(parsed?.actions[0]?.title).toBe('生成 2 份素材草稿');
    expect(parsed?.actions[0]?.detail).toContain('模块一：鉴权');
  });
});
