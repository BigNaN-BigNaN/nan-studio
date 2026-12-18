import {
  type AgentCatalogEntry,
  type AgentConfig,
  asAgentId,
  asCaseId,
  asRunId,
  asWorkId,
  asWorkspaceId,
  type FlowCatalogEntry,
  type FlowDocument,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import type { UnifiedTaskItem } from '../studio/taskSidebarModel.js';
import {
  buildFlowOptions,
  filterRecentTasks,
  inferFlowIsolationSummary,
  pickQuickLaunchAgents,
  resolveFlowSourceWithIsolation,
} from './overviewModel.js';

function makeFlowDoc(id: string, name: string, autoMount?: boolean): FlowDocument {
  return {
    schemaVersion: 1,
    id,
    name,
    profile: 'lite',
    nodes: [
      { id: 'start', kind: 'start', name: '开始' },
      {
        id: 'step1',
        kind: 'task',
        name: '执行',
        ...(autoMount !== undefined ? { autoMount } : {}),
        executor: { kind: 'simulated' },
      },
      { id: 'end', kind: 'end', name: '结束' },
    ],
    edges: [
      { from: 'start', to: 'step1' },
      { from: 'step1', to: 'end' },
    ],
  };
}

function makeFlowEntry(
  id: string,
  name: string,
  layer: FlowCatalogEntry['layer'],
  autoMount?: boolean,
): FlowCatalogEntry {
  return {
    id,
    name,
    profile: 'lite',
    layer,
    status: 'valid',
    etag: `etag-${id}`,
    diagnostics: [],
    rawJson: JSON.stringify(makeFlowDoc(id, name, autoMount)),
  };
}

describe('overviewModel', () => {
  it('sorts workspace flows first and prioritizes preferred workflow templates', () => {
    const entries: readonly FlowCatalogEntry[] = [
      makeFlowEntry('z-custom', '自定义流', 'global'),
      makeFlowEntry('nan-release-flow', '发布流程', 'workspace', true),
      makeFlowEntry('ns-feature-auto', '自动特性流', 'workspace', false),
      {
        id: 'broken-flow',
        layer: 'workspace',
        status: 'invalid',
        etag: 'bad',
        diagnostics: [],
        rawJson: '{bad json',
      },
    ];

    const options = buildFlowOptions(entries);
    expect(options.map((o) => o.doc.id)).toEqual(['ns-feature-auto', 'nan-release-flow', 'z-custom']);
    expect(options[0]?.defaultIsolationLabel).toBe('直跑');
    expect(options[1]?.defaultIsolationLabel).toBe('Worktree');
  });

  it('resolves template source when default/matching, document source when overridden or inline', () => {
    const directDoc = makeFlowDoc('ns-feature-auto', '自动特性流', false);
    expect(inferFlowIsolationSummary(directDoc)).toBe('直跑');
    expect(resolveFlowSourceWithIsolation(directDoc, 'default')).toEqual({
      kind: 'template',
      ref: 'ns-feature-auto',
    });
    expect(resolveFlowSourceWithIsolation(directDoc, 'direct')).toEqual({
      kind: 'template',
      ref: 'ns-feature-auto',
    });

    const worktreeSource = resolveFlowSourceWithIsolation(directDoc, 'worktree');
    expect(worktreeSource.kind).toBe('document');
    if (worktreeSource.kind === 'document') {
      const taskNode = worktreeSource.document.nodes.find((n) => n.kind === 'task');
      expect(taskNode?.autoMount).toBe(true);
    }

    const mixedDoc: FlowDocument = {
      ...directDoc,
      id: 'mixed-flow',
      nodes: [
        { id: 'start', kind: 'start', name: '开始' },
        { id: 't1', kind: 'task', name: '步1', autoMount: true, executor: { kind: 'simulated' } },
        { id: 't2', kind: 'task', name: '步2', autoMount: false, executor: { kind: 'simulated' } },
        { id: 'end', kind: 'end', name: '结束' },
      ],
    };
    expect(inferFlowIsolationSummary(mixedDoc)).toBe('混合');
    expect(resolveFlowSourceWithIsolation(mixedDoc, 'default')).toEqual({
      kind: 'template',
      ref: 'mixed-flow',
    });

    const inlineDoc = makeFlowDoc('inline-123', '临时流', false);
    const inlineSource = resolveFlowSourceWithIsolation(inlineDoc, 'direct', { isTemplate: false });
    expect(inlineSource.kind).toBe('document');
  });

  it('filters recent tasks by kind, status including history, and active workspace', () => {
    const ws1 = asWorkspaceId('ws-1');
    const ws2 = asWorkspaceId('ws-2');
    const items: readonly UnifiedTaskItem[] = [
      {
        kind: 'chat',
        id: asRunId('r1'),
        key: 'chat:r1',
        title: '等待中的对话',
        workspaceId: ws1,
        pinned: false,
        tags: [],
        bucket: 'waiting',
        statusLabel: '待确认',
        attentionCount: 1,
        sortTimestamp: 300,
        updatedAtMs: 300,
        summary: {} as never,
      },
      {
        kind: 'work',
        id: asWorkId('w1'),
        key: 'work:w1',
        title: '进行中的轻度流',
        workspaceId: ws2,
        pinned: false,
        tags: [],
        bucket: 'active',
        statusLabel: '运行中',
        attentionCount: 0,
        sortTimestamp: 200,
        updatedAtMs: 200,
        summary: {} as never,
      },
      {
        kind: 'case',
        id: asCaseId('c1'),
        key: 'case:c1',
        title: '已完成的规划图',
        workspaceId: ws1,
        pinned: false,
        tags: [],
        bucket: 'history',
        statusLabel: '已完成',
        attentionCount: 0,
        sortTimestamp: 100,
        updatedAtMs: 100,
        summary: {} as never,
      },
    ];

    const historyRes = filterRecentTasks({
      items,
      kindFilter: 'all',
      statusFilter: 'history',
      onlyActiveWs: false,
      activeWorkspaceId: ws1,
    });
    expect(historyRes.visibleItems.map((i) => i.key)).toEqual(['case:c1']);
    expect(historyRes.kindFilterCounts).toEqual({ all: 1, chat: 0, case: 1, work: 0 });

    const wsRes = filterRecentTasks({
      items,
      kindFilter: 'all',
      statusFilter: 'all',
      onlyActiveWs: true,
      activeWorkspaceId: ws1,
    });
    expect(wsRes.visibleItems.map((i) => i.key)).toEqual(['chat:r1', 'case:c1']);
  });

  it('picks valid quick-launch agents prioritizing workspace layer', () => {
    const baseAgentConfig = (id: string, name: string, layer: AgentConfig['layer']): AgentConfig => ({
      schemaVersion: 1,
      id: asAgentId(id),
      name,
      engine: 'codex',
      permission: { mode: 'auto' },
      timeouts: { idleSec: 60, hardSec: 300 },
      studioAccess: [],
      requiredLocks: [],
      persona: 'test',
      personaRef: { sha256: '0'.repeat(64), size: 4, mime: 'text/plain' },
      layer,
    });
    const agents: readonly AgentCatalogEntry[] = [
      {
        id: asAgentId('g1'),
        layer: 'global',
        status: 'valid',
        etag: '1',
        diagnostics: [],
        config: baseAgentConfig('g1', '全局审阅', 'global'),
      },
      {
        id: asAgentId('w1'),
        layer: 'workspace',
        status: 'valid',
        etag: '2',
        diagnostics: [],
        config: baseAgentConfig('w1', '工作区开发', 'workspace'),
      },
      {
        id: asAgentId('bad'),
        layer: 'workspace',
        status: 'invalid',
        etag: '3',
        diagnostics: [],
      },
    ];
    expect(pickQuickLaunchAgents(agents, 4).map((a) => a.id)).toEqual([asAgentId('w1'), asAgentId('g1')]);
  });
});
