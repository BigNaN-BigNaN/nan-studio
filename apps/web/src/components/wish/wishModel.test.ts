import type { ArtifactTransferRef, WishPhase, WishState, WishTask } from '@nan-studio/protocol';
import {
  type ConfigSnapshotPublic,
  newWish,
  type PlanNode,
  type PlanState,
  wishPhaseText,
} from '@nan-studio/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { BudgetTracks } from './BudgetTracks.js';
import { chooseImage, fileLabel, fitStyle, markdownFile, resolveFile, swapPair } from './reviewModel.js';
import { Rich, richText } from './WishContent.js';
import { Preview } from './WishGallery.js';
import { WishPanel } from './WishPanel.js';
import {
  alarmVisible,
  budgetReady,
  budgetValues,
  buildIndex,
  captainReply,
  intent,
  lanes,
  phaseMode,
  phaseTone,
  previewText,
} from './wishModel.js';

it('[WISH-A06] separates both budgets and reconciles whole seconds', () => {
  expect(budgetValues(11, 20, 3309426, 3600000)).toMatchObject([
    { percent: '55.0%', left: '9 轮' },
    { percent: '91.9%', left: '04:51', value: '55:09 / 60:00' },
  ]);
  expect(budgetValues(20, 20, 0, 60000).map((b) => b.ratio)).toEqual([1, 0]);
  expect(budgetValues(20, 23, 61000, 60000).map((b) => b.left)).toEqual(['3 轮', '00:00']);
});
it('[WISH-A09] parses captain responses and rejects incomplete frames', () => {
  expect(captainReply('{"summary":"核对","actions":[{"type":"wait"}],"waitFor":"all"}')).toEqual({
    summary: '核对',
    wait: '全部完成',
  });
  expect(captainReply('{"summary":')).toBeUndefined();
  expect(captainReply('{"summary":"a","actions":[null]}')).toBeUndefined();
  expect(intent({ instruction: '本轮任务：重新验证验收截图。提交报告', label: '首次任务' } as WishTask)).toBe(
    '重新验证验收截图',
  );
});
it.each(
  Object.entries({
    thinking: 'live',
    waiting: 'live',
    pausing: 'live',
    paused: 'resume',
    exhausted: 'resume',
    unachieved: 'resume',
    achieved: 'done',
    failed: 'ended',
    stopped: 'ended',
  }),
)('[WISH-A06] [WISH-A09] %s budget and mode', (key, mode) => {
  const phase = key as WishPhase;
  expect(phaseMode(phase)).toBe(mode);
  const render = () =>
    renderToStaticMarkup(
      createElement(BudgetTracks, {
        phase,
        rounds: 11,
        limit: 20,
        usedMs: 3309426,
        since: null,
        budgetMs: 3600000,
      }),
    );
  expect(render()).toContain('决策轮数预算');
  expect(render()).toContain('运行时间预算');
  expect(render()).toContain('04:51');
  expect(render()).toContain(phase === 'achieved' ? 'review' : 'warn');
});

it('[WISH-A09] keeps local paths out of prose and renders nested list items', () => {
  expect(richText('[报告](https://example.org/file.md)')).toBe('[报告](https://example.org/file.md)');
  expect(richText('[报告](file:///C:/reports/path.md) C:/reports/note.md')).not.toContain('C:/');
  expect(renderToStaticMarkup(createElement(Rich, { text: '1. 总结\n   - 复核' }))).toContain('<ul');
});

vi.mock('../../studio/StudioContext.js', () => ({
  useStudio: () => ({ client: { getBlobUrl: () => '/file' } }),
}));
vi.mock('./WishTeam.js', () => ({ WishEditor: () => null }));
it.each(Object.keys(wishPhaseText))(
  '[WISH-A07] [WISH-A09] renders the %s controls and persistent navigation',
  (name) => {
    const phase = name as WishPhase;
    const running = phase === 'thinking' || phase === 'waiting';
    const draining = phase === 'pausing';
    const recoverable = ['paused', 'exhausted', 'unachieved'].includes(phase);
    const node = {
      id: 'wish-demo',
      title: '任务',
      wish: newWish(''),
      well: {
        phase,
        rev: 1,
        turn: 1,
        rounds: 11,
        limit: 20,
        budgetMs: 3600000,
        usedMs: 3309426,
        since: running || draining ? Date.now() : null,
        captain: 'captain',
        tasks: [],
        files: [],
        timeline: [],
        notes: [],
        summary: '执行记录',
      },
    } as unknown as PlanNode;
    const html = renderToStaticMarkup(
      createElement(WishPanel, {
        node,
        plan: {} as PlanState,
        config: {} as ConfigSnapshotPublic,
        execute: async () => false,
        files: () => {},
      }),
    );
    expect(html).toContain('aria-label="更多操作" aria-expanded="false"');
    if (phase === 'thinking') {
      expect(html).toContain('正在分析与决策');
      expect(html).not.toContain('等待反馈');
    }
    expect(html).toContain(wishPhaseText[phase]);
    expect(html).toContain('data-tone="' + phaseTone[phase] + '"');
    expect(alarmVisible(phase, 20, 10)).toBe(phase === 'waiting');
    expect(alarmVisible(phase, 10, 10)).toBe(false);
    for (const label of ['总览', '协作脉络', '团队与对话', '交付成果']) expect(html).toContain(label);
    expect(html.includes('>暂停</button>')).toBe(running);
    expect(html.includes('>停止许愿</button>')).toBe(running || draining || recoverable);
    expect(html.includes('>再许一愿</button>')).toBe(!running && !draining);
    expect(html.includes('>追加预算并继续</button>')).toBe(phase === 'unachieved' || phase === 'exhausted');
    expect(html.includes('>继续执行</button>')).toBe(phase === 'paused');
  },
);

it('[WISH-A09] connects concurrent dispatches, explicit feedback and continued turns', () => {
  const tasks = [
    { key: 'qa', turn: 1, resource: 'a' },
    { key: 'dev', turn: 1, resource: 'b' },
    { key: 'dev', turn: 2, resource: 'b' },
  ];
  const send = (key: string) => ({ type: 'dispatch_chat', key });
  const w = {
    tasks,
    files: [],
    timeline: [
      { actions: [send('qa'), send('dev')], reason: '' },
      { actions: [{ type: 'wait' }], reason: '超时提醒：dev#1 仍在运行\nqa#1 核对 · 已完成 参见 dev#1:2' },
      { actions: [send('dev')], reason: 'dev#1 开发 · 已完成 ' },
    ],
  } as unknown as WishState;
  const result = lanes(w, buildIndex(w));
  expect(result[0]?.nodes.map((n) => n.task.resource)).toEqual(['a', 'b']);
  expect(result[1]?.returns.map((r) => r.task.resource)).toEqual(['a']);
  expect(result[1]?.waiting).toEqual(['b']);
  expect(result[2]?.returns[0]?.from).toBe(0);
  expect(result[2]?.nodes[0]?.task.turn).toBe(2);
});
it('[WISH-A08] keeps comparison slots independent, fits and resolves relative links locally', () => {
  expect(fitStyle(0)).toMatchObject({ objectFit: 'contain', height: '100%' });
  expect(fitStyle(1)).toMatchObject({ zoom: 1 });
  expect(chooseImage([0, 1], 0, 2)).toEqual([2, 1]);
  expect(chooseImage([0, 1], 1, 0)).toEqual([1, 0]);
  const files = [{ path: 'img/a b.png' }, { path: 'docs/qa.json' }] as ArtifactTransferRef[];
  expect(resolveFile('../img/a%20b.png', 'docs/report.md', files)).toBe(files[0]);
  expect(resolveFile('qa.json', 'docs/report.md', files)).toBe(files[1]);
  expect(resolveFile('https://example.org/qa.json', 'docs/report.md', files)).toBeUndefined();
});
it('[WISH-A06] requires both exhausted budgets to be replenished', () => {
  const w = { phase: 'exhausted', rounds: 10, limit: 10, usedMs: 60000, budgetMs: 60000 } as WishState;
  expect(budgetReady(w, 0, 0)).toBe(false);
  expect(budgetReady(w, 5, 0)).toBe(false);
  expect(budgetReady(w, 5, 15)).toBe(true);
  expect(budgetReady({ ...w, phase: 'paused', rounds: 1, usedMs: 20 }, 0, 0)).toBe(true);
});
it('[WISH-A09] names folds according to their contents and cleans greetings', () => {
  for (const noun of ['指令', '汇报', '结论'])
    expect(
      renderToStaticMarkup(createElement(Rich, { text: '内容'.repeat(130), clip: true, noun })),
    ).toContain('展开完整' + noun);
  expect(
    intent({
      instruction: '你的 V2 已经通过复验（结果很多）。请执行 V3 收尾打磨（重点审图）',
      label: '旧标题',
    } as WishTask),
  ).toBe('执行 V3 收尾打磨');
});

it('[WISH-A09] preserves task keys, meaningful stages and version suffixes', () => {
  expect(previewText('### s1#2:2 与自测截图', 10)).toBe('s1#2:2 与自…');
  expect(
    intent({ instruction: '不通过（需打磨 V2）。请按以下 V2 极致打磨清单修复所有 P0' } as WishTask),
  ).toContain('V2 极致打磨');
  expect(intent({ instruction: '请做一次高度精准、小改动面、快速完成的 V3 收尾打磨' } as WishTask)).toBe(
    'V3 收尾打磨',
  );
  expect(fileLabel('canvas-menu-acceptance-v3.md')).toEqual(['canvas-menu-acceptance', '-v3.md']);
  expect(intent({ instruction: '请对程序员 V1 改动进行真实浏览器全场景实测。' } as WishTask)).toBe(
    'V1 · 全场景实测与验收',
  );
  expect(intent({ instruction: '请执行独立无头浏览器 V2 复验。' } as WishTask)).toBe('V2 · 独立复验');
  expect(fileLabel('结果.md')).toEqual(['', '结果.md']);
  expect(swapPair([4, 2])).toEqual([2, 4]);
});
it.each(['a.md', 'a.json', 'a.png'])(
  '[WISH-A09] nested preview %s uses modal semantics, history and contextual actions',
  (path) => {
    const html = renderToStaticMarkup(
      createElement(Preview, {
        start: 0,
        items: [{ path, blob: { sha256: 'test', mime: 'text/plain' } } as ArtifactTransferRef],
        desk: {
          index: { sources: new Map() },
          w: { tasks: [], files: [] },
        } as unknown as import('./WishContent.js').Desk,
        close: () => {},
        show: () => {},
        back: () => {},
      }),
    );
    expect(html).toContain('role="dialog" aria-modal="true"');
    expect(html).toContain('返回上一份');
    expect(html.includes('源码')).toBe(path === 'a.md');
    expect(markdownFile(path)).toBe(path === 'a.md');
  },
);

it('[WISH-A09] folds the conclusion before the next heading', () => {
  const lead = '关键结论。'.repeat(18);
  const html = renderToStaticMarkup(
    createElement(Rich, { text: lead + '\n\n### 下节标题\n' + '说明'.repeat(90), clip: true }),
  );
  expect(html).toContain(lead);
  expect(html).not.toContain('下节标题');
  expect(html).toContain('展开完整结论');
});
