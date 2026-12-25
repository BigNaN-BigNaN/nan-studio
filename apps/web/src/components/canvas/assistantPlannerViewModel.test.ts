import {
  type AttemptId,
  asPlanId,
  asPlanNodeId,
  asTurnId,
  type PlanNode,
  type TimelineEntry,
  type TurnRecord,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import {
  deriveAssistantPlannerViewState,
  formatValidationIssue,
  resolveClarificationOptionIntent,
} from './assistantPlannerViewModel.js';

function makeTurn(opts: {
  readonly id: string;
  readonly index: number;
  readonly status: TurnRecord['status'];
  readonly sha: string;
}): TurnRecord {
  return {
    turnId: asTurnId(opts.id),
    index: opts.index,
    session: 'new',
    status: opts.status,
    model: 'stub-model',
    origin: { kind: 'assistant', planId: asPlanId('plan-1') },
    permission: { mode: 'ask' },
    startedAtMs: opts.index * 100,
    inputRef: { sha256: opts.sha, size: 10, mime: 'text/plain' },
  };
}

function makePlannerNode(status: PlanNode['status'], deliverySummary?: string): PlanNode {
  return {
    id: asPlanNodeId('planner-1'),
    kind: 'planner',
    title: '规划任务',
    goal: '拆解登录重构任务',
    status,
    draft: false,
    ...(deliverySummary ? { deliverySummary } : {}),
  };
}

describe('assistantPlannerViewModel [PLAN-C02]', () => {
  it('[PLAN-P12] retries only the original request from legacy repair notes', () => {
    const suffix = `\n基于失败节点创建串行修复草稿，保留原失败记录，末端接回未执行下游。\n${JSON.stringify({ 失败节点: '任务', 失败原因: '报错', 执行记录: { attemptId: 'a', message: '报错' } })}`;
    const retry = (id: string) =>
      deriveAssistantPlannerViewState({
        scopedTimeline: [
          {
            kind: 'note',
            at: 1,
            by: 'human',
            text: `继续${suffix}${suffix}`,
            planningContext: {
              kind: 'failure_repair',
              failedNodeId: asPlanNodeId('node'),
              failedAttemptId: id as AttemptId,
            },
          },
          { kind: 'note', at: 2, by: 'assistant', text: '失败', validationError: '失败' },
        ],
        turns: [],
        inputTexts: {},
        sending: false,
      }).failure?.retryText;
    expect(retry('a')).toBe('继续');
    expect(retry('b')).toBe(`继续${suffix}${suffix}`);
  });

  it('formats validation issues with step index and field in Simplified Chinese', () => {
    expect(
      formatValidationIssue({
        stepIndex: 0,
        field: 'action',
        reason: '存在冲突的 action 与 kind 字段',
      }),
    ).toBe('第 1 步（action）：存在冲突的 action 与 kind 字段');

    expect(
      formatValidationIssue({
        stepIndex: 1,
        reason: '缺少目标分支',
      }),
    ).toBe('第 2 步：缺少目标分支');

    expect(
      formatValidationIssue({
        field: 'steps',
        reason: '步骤列表不能为空',
      }),
    ).toBe('字段（steps）：步骤列表不能为空');
  });

  it('distinguishes planning vs correcting phases during running turns', () => {
    const t1 = makeTurn({ id: 't1', index: 0, status: 'running', sha: 'sha-1' });
    const planning = deriveAssistantPlannerViewState({
      scopedTimeline: [],
      turns: [t1],
      inputTexts: { 'sha-1': '请拆解后端与前端任务' },
      anchorNode: makePlannerNode('running'),
      sending: false,
    });
    expect(planning.phase).toBe('planning');

    const t1Done = makeTurn({ id: 't1', index: 0, status: 'completed', sha: 'sha-1' });
    const t2Retry = makeTurn({ id: 't2', index: 1, status: 'running', sha: 'sha-2' });
    const correcting = deriveAssistantPlannerViewState({
      scopedTimeline: [],
      turns: [t1Done, t2Retry],
      inputTexts: {
        'sha-1': '请拆解后端与前端任务',
        'sha-2': '正在纠正规划（第1次）',
      },
      anchorNode: makePlannerNode('running'),
      sending: false,
    });
    expect(correcting.phase).toBe('correcting');
    expect(correcting.correctionLabel).toBe('正在纠正规划（第1次）…');
    expect(correcting.orchestratorTurnOutcomes['t1']).toBe('retried');
  });

  it('projects failed state with structured issues, rawResponse, preserved request, and invalidates failed turns', () => {
    const anchorId = asPlanNodeId('planner-1');
    const timeline: TimelineEntry[] = [
      {
        kind: 'note',
        at: 100,
        text: '创建两个并行分支并合回',
        by: 'human',
        anchorNodeId: anchorId,
      },
      {
        kind: 'note',
        at: 200,
        text: '规划生成失败，未创建任何节点。存在未识别字段 sourceNodeId',
        by: 'assistant',
        anchorNodeId: anchorId,
        validationError: '存在未识别字段 sourceNodeId',
        validationIssues: [
          {
            stepIndex: 0,
            field: 'sourceNodeId',
            reason: '节点引用不存在或存在歧义',
          },
        ],
        rawResponse: '{"summary":"无效","steps":[{"action":"propose_join","sourceNodeId":"x"}]}',
      },
    ];
    const t1 = makeTurn({ id: 't1', index: 0, status: 'completed', sha: 'sha-1' });
    const t2 = makeTurn({ id: 't2', index: 1, status: 'completed', sha: 'sha-2' });

    const state = deriveAssistantPlannerViewState({
      scopedTimeline: timeline,
      turns: [t1, t2],
      inputTexts: {
        'sha-1': '创建两个并行分支并合回',
        'sha-2': '正在纠正规划（第1次）',
      },
      anchorNode: makePlannerNode('failed', '存在未识别字段 sourceNodeId'),
      sending: false,
    });

    expect(state.phase).toBe('failed');
    expect(state.failure?.error).toBe('存在未识别字段 sourceNodeId');
    expect(state.failure?.issues).toHaveLength(1);
    expect(state.failure?.rawResponse).toContain('sourceNodeId');
    expect(state.failure?.retryText).toBe('创建两个并行分支并合回');
    expect(state.orchestratorTurnOutcomes['t1']).toBe('retried');
    expect(state.orchestratorTurnOutcomes['t2']).toBe('invalid');
    expect(state.turnErrors).toEqual({ t2: '存在未识别字段 sourceNodeId' });
  });

  it('projects succeeded state when latest decision succeeds after retry', () => {
    const timeline: TimelineEntry[] = [
      { kind: 'note', at: 100, text: '拆解任务', by: 'human' },
      { kind: 'decision', at: 200, summary: '已生成 2 个草稿分支', actions: ['propose_branch'] },
    ];
    const t1 = makeTurn({ id: 't1', index: 0, status: 'completed', sha: 'sha-1' });
    const t2 = makeTurn({ id: 't2', index: 1, status: 'completed', sha: 'sha-2' });

    const state = deriveAssistantPlannerViewState({
      scopedTimeline: timeline,
      turns: [t1, t2],
      inputTexts: {
        'sha-1': '拆解任务',
        'sha-2': '正在纠正规划（第1次）',
      },
      anchorNode: makePlannerNode('completed', '已生成 2 个草稿分支'),
      sending: false,
    });

    expect(state.phase).toBe('succeeded');
    expect(state.failure).toBeUndefined();
    expect(state.orchestratorTurnOutcomes['t1']).toBe('retried');
    expect(state.orchestratorTurnOutcomes['t2']).toBe('valid');
  });

  it('keeps ordinary natural-language replies in idle phase without showing succeeded banner (V-1)', () => {
    const timeline: TimelineEntry[] = [
      { kind: 'note', at: 100, text: '介绍一下当前仓库结构', by: 'human' },
      { kind: 'note', at: 200, text: '当前仓库包含 packages/ 与 apps/ 目录。', by: 'assistant' },
    ];
    const t1 = makeTurn({ id: 't1', index: 0, status: 'completed', sha: 'sha-1' });

    const state = deriveAssistantPlannerViewState({
      scopedTimeline: timeline,
      turns: [t1],
      inputTexts: { 'sha-1': '介绍一下当前仓库结构' },
      anchorNode: null,
      sending: false,
    });

    expect(state.phase).toBe('idle');
    expect(state.failure).toBeUndefined();
    expect(state.orchestratorTurnOutcomes['t1']).toBe('valid');
  });

  it('keeps earlier failed cycle turns invalid after a manual retry succeeds', () => {
    const anchorId = asPlanNodeId('planner-1');
    const timeline: TimelineEntry[] = [
      { kind: 'note', at: 100, text: '第一次需求', by: 'human', anchorNodeId: anchorId },
      {
        kind: 'note',
        at: 200,
        text: '规划生成失败，未创建任何节点。字段冲突',
        by: 'assistant',
        anchorNodeId: anchorId,
        validationError: '字段冲突',
      },
      { kind: 'note', at: 300, text: '第一次需求（手动重试）', by: 'human', anchorNodeId: anchorId },
      { kind: 'decision', at: 400, summary: '已生成分支', actions: ['propose_branch'] },
    ];
    const t1 = makeTurn({ id: 't1', index: 0, status: 'completed', sha: 'sha-1' });
    const t2 = makeTurn({ id: 't2', index: 1, status: 'completed', sha: 'sha-2' });
    const t3 = makeTurn({ id: 't3', index: 2, status: 'completed', sha: 'sha-3' });

    const state = deriveAssistantPlannerViewState({
      scopedTimeline: timeline,
      turns: [t1, t2, t3],
      inputTexts: {
        'sha-1': '第一次需求',
        'sha-2': '正在纠正规划（第1次）',
        'sha-3': '第一次需求（手动重试）',
      },
      anchorNode: makePlannerNode('completed', '已生成分支'),
      sending: false,
    });

    expect(state.phase).toBe('succeeded');
    expect(state.orchestratorTurnOutcomes['t1']).toBe('retried');
    expect(state.orchestratorTurnOutcomes['t2']).toBe('invalid');
    expect(state.turnErrors).toEqual({ t2: '字段冲突' });
    expect(state.orchestratorTurnOutcomes['t3']).toBe('valid');
  });

  it('[PLAN-A08] clears planning/correcting/failure banners when assistant request is stopping or aborted', () => {
    const anchorId = asPlanNodeId('node-a');
    const timeline: TimelineEntry[] = [
      { kind: 'note', at: 100, text: '需求', by: 'human', anchorNodeId: anchorId },
    ];
    const t1 = makeTurn({ id: 't1', index: 0, status: 'aborted', sha: 'sha-1' });

    const stoppingState = deriveAssistantPlannerViewState({
      scopedTimeline: timeline,
      turns: [t1],
      inputTexts: { 'sha-1': '需求' },
      anchorNode: makePlannerNode('running'),
      assistantRequest: { status: 'stopping', requestSeq: 1 },
      sending: true,
    });
    expect(stoppingState.phase).toBe('idle');
    expect(stoppingState.failure).toBeUndefined();

    const abortedState = deriveAssistantPlannerViewState({
      scopedTimeline: timeline,
      turns: [t1],
      inputTexts: { 'sha-1': '需求' },
      anchorNode: makePlannerNode('failed', '不应展示'),
      assistantRequest: { status: 'aborted', requestSeq: 1 },
      sending: false,
    });
    expect(abortedState.phase).toBe('idle');
    expect(abortedState.failure).toBeUndefined();
    expect(abortedState.orchestratorTurnOutcomes['t1']).toBe('invalid');
  });

  it('[PLAN-B06] [PLAN-C02] surfaces clarifying question and correcting attempt from protocol plannerProgress', () => {
    const anchorId = asPlanNodeId('planner-1');
    const timeline: TimelineEntry[] = [
      { kind: 'note', at: 100, text: '基于选中节点继续发布', by: 'human', anchorNodeId: anchorId },
    ];

    const clarifying = deriveAssistantPlannerViewState({
      scopedTimeline: timeline,
      turns: [],
      inputTexts: {},
      anchorNode: makePlannerNode('pending'),
      plannerProgress: {
        kind: 'clarifying',
        question: {
          id: 'q-1',
          title: '请确认选中节点的使用方式',
          options: [
            {
              label: '等待选中节点全部完成后再自动启动（建立汇合依赖）',
              value: 'join',
              recommended: true,
            },
            {
              label: '仅参考当前已有内容立即起草（不等待上游）',
              value: 'reference',
            },
          ],
        },
      },
      sending: false,
    });
    expect(clarifying.phase).toBe('clarifying');
    expect(clarifying.clarification?.id).toBe('q-1');
    expect(clarifying.clarificationRetryText).toBe('基于选中节点继续发布');

    const correcting = deriveAssistantPlannerViewState({
      scopedTimeline: timeline,
      turns: [],
      inputTexts: {},
      anchorNode: makePlannerNode('running'),
      plannerProgress: { kind: 'correcting', attempt: 1 },
      sending: false,
    });
    expect(correcting.phase).toBe('correcting');
    expect(correcting.correctionLabel).toBe('纠错中（第 1/2 次）…');
  });

  it('[PLAN-B06] never guesses clarification intent from Chinese label substrings when value is missing', () => {
    expect(resolveClarificationOptionIntent('join')).toBe('join');
    expect(resolveClarificationOptionIntent('reference')).toBe('reference');
    expect(resolveClarificationOptionIntent(undefined)).toBeNull();
    expect(resolveClarificationOptionIntent('仅参考当前已有内容立即起草（不等待上游）')).toBeNull();
  });
});
