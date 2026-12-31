import {
  asAgentId,
  asLeaseId,
  asNodeId,
  asPlanId,
  asPlanNodeId,
  asRequestId,
  asRunId,
  asTurnId,
  asWorkId,
  asWorkspaceId,
  type ConfigSnapshotPublic,
  type EngineStatus,
  type InboxItem,
  makeAssistantNodeRunId,
  type PlanState,
  type PlanSummary,
  type RunSummary,
  STUDIO_GUIDE_AGENT_ID,
  type WorkSummary,
} from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import { homeMode, resolveFocusNode, startupChecks, workbench } from './overviewModel.js';

const workspace = asWorkspaceId('demo');
const cli = { id: 'agy', available: true } as EngineStatus;
const snapshot = {
  activeWorkspaceId: workspace,
  workspaceNsReady: { [workspace]: true },
  agents: [{ id: asAgentId('build'), status: 'valid' }],
  assistantEngineResolution: { kind: 'ready', engine: cli.id, source: 'available' },
} as unknown as ConfigSnapshotPublic;
const planId = asPlanId('project');
const nodeId = asPlanNodeId('check');
const workId = asWorkId('flow');
const plan = {
  id: planId,
  title: '工程',
  status: 'active',
  canvasIsolation: 'parallel',
  nodeCount: 1,
  draftCount: 0,
  lastSeq: 2,
  updatedAtMs: 5,
} satisfies PlanSummary;
const work = {
  id: workId,
  title: '检查',
  planId,
  planNodeId: nodeId,
  status: 'running',
  lastSeq: 1,
  updatedAtMs: 0,
  activeNodeNames: ['编译', '打包'],
  timing: { accumulatedActiveMs: 2000, activeSegmentStartedAtMs: 4000 },
} satisfies WorkSummary;
const run = {
  id: asRunId('chat'),
  title: '核对',
  status: 'running',
  engine: 'codex',
  origin: { kind: 'chat', agentId: asAgentId('test'), workspaceId: workspace },
  lastSeq: 2,
  updatedAtMs: 5,
  turnCount: 1,
} satisfies RunSummary;
const base = { plans: [plan], works: [work], runs: [run], inbox: [], leases: [] };

describe('主页', () => {
  it('[WEB-N01] 同一已初始化工作区的有效智能体与助理继承结果决定就绪', () => {
    expect(startupChecks([cli], [snapshot]).map((c) => c.ready)).toEqual([true, true, true, true]);
    expect(startupChecks([cli], [snapshot])[3].detail).toContain(cli.id);
    expect(
      startupChecks(
        [],
        [
          {
            ...snapshot,
            workspaceNsReady: {},
            assistantEngineResolution: { kind: 'unavailable', reason: '指定引擎不可用' },
          },
        ],
      ).map((c) => c.ready),
    ).toEqual([false, false, false, false]);
    expect(
      startupChecks(
        [cli],
        [
          { ...snapshot, agents: [{ ...snapshot.agents[0]!, id: STUDIO_GUIDE_AGENT_ID }] },
          { ...snapshot, workspaceNsReady: {} },
        ],
      )[2].ready,
    ).toBe(false);
    expect(
      startupChecks([{ ...cli, auth: { status: 'unauthenticated', detail: '需要登录' } }], [snapshot])[0]
        .ready,
    ).toBe(false);
    expect(homeMode(false, false, false)).toBe('onboarding');
    expect(homeMode(false, false, true)).toBe('workbench');
    expect(homeMode(true, false, false)).toBe('workbench');
    expect(homeMode(false, true, false)).toBe('workbench');
  });
  it('[WEB-N05] 仅有历史规划时进入工作台并得到两组空列表', () => {
    const empty = workbench({ ...base, plans: [{ ...plan, status: 'done' }], works: [], runs: [] }, 1000);
    expect(empty).toEqual({ attention: [], running: [] });
    expect(homeMode(true, false, false)).toBe('workbench');
  });
  it('[WEB-N07] 规划和子工作解冲突按租约及授权请求直达', () => {
    const leaseId = asLeaseId('resolve');
    const conflict = {
      ...run,
      origin: { kind: 'lease', leaseId },
      planId,
      title: 'Conflict resolver',
    } as const;
    const action = {
      kind: 'permission',
      id: 'ask',
      runId: run.id,
      turnId: asTurnId('t'),
      requestId: asRequestId('auth'),
      tool: '合入',
      category: 'shell',
      summary: '请核对分支',
      createdAtMs: 1,
      leaseId,
      planId,
      planNodeId: nodeId,
    } as const;
    const input = { ...base, runs: [conflict], works: [] };
    expect(workbench(input, 100).running[0]?.target).toMatchObject({
      kind: 'plan',
      planId,
      leaseId,
      runId: run.id,
      branch: true,
    });
    const missingSummary = workbench({ ...input, runs: [], inbox: [action] }, 100);
    expect(missingSummary.attention[0]?.target).toMatchObject({
      kind: 'plan',
      nodeId,
      planId,
      leaseId,
      runId: run.id,
    });
    const result = workbench({ ...input, inbox: [action] }, 100);
    expect(result.attention[0]?.target).toMatchObject({
      kind: 'plan',
      nodeId,
      item: action,
      leaseId,
      runId: run.id,
    });
    expect(result.running).toHaveLength(0);
    const workLease = {
      id: leaseId,
      owner: { kind: 'work', workId },
      status: 'mounted',
      workspaceId: workspace,
      strategy: 'worktree',
      lastSeq: 2,
      updatedAtMs: 0,
    } as const;
    const solo = { ...input, plans: [], leases: [workLease], runs: [{ ...run, origin: conflict.origin }] };
    expect(workbench(solo, 100).running[0]?.target).toMatchObject({
      kind: 'work',
      workId,
      leaseId,
      runId: run.id,
    });
    const child = { ...conflict, planNodeId: nodeId };
    expect(workbench({ ...input, runs: [child] }, 100).running[0]?.target).toMatchObject({
      kind: 'plan',
      planId,
      nodeId,
      leaseId,
    });
  });
  it('[WEB-N07] 规划助理展示实际节点，旧摘要隐藏内部会话名', () => {
    const assistant = {
      ...run,
      planId,
      planNodeId: nodeId,
      origin: { kind: 'assistant', planId, agentId: asAgentId('planner') },
      title: 'Orchestrator (project · check)',
    } as const;
    const rows = workbench(
      {
        ...base,
        works: [],
        runs: [assistant, { ...assistant, id: asRunId('second'), planNodeTitle: '验收入口核对' }],
      },
      1000,
    );
    expect(rows.running.map((r) => r.title)).toEqual(['规划助理', '验收入口核对']);
  });
  it('[WEB-N07] 同一工作有执行和排队时优先显示执行，全部等待才排队', () => {
    const origin = { kind: 'work', workId, nodeId: asNodeId('build') } as const;
    const waiting = { ...run, origin, lockWait: { bucket: 'global', lockId: 'build' } } as RunSummary;
    const active = { ...run, id: asRunId('lint'), origin: { ...origin, nodeId: asNodeId('lint') } };
    const mixed = workbench({ ...base, runs: [waiting, active] }, 3000);
    expect(mixed.running).toHaveLength(1);
    expect(mixed.running[0]?.label).toBe('运行');
    expect(mixed.running[0]?.detail).not.toContain('等待资源');
    expect(workbench({ ...base, runs: [waiting] }, 3000).running[0]?.label).toBe('排队');
  });
  it('[WEB-N07] 合入冲突按租约去重，清理后不再重复显示过期问题', () => {
    const leaseId = asLeaseId('blocked');
    const branch = { kind: 'merge-blocked', nodeId, title: '核对分支', reason: '存在冲突', leaseId } as const;
    const lease = {
      id: leaseId,
      owner: { kind: 'work', workId },
      status: 'conflict',
      workspaceId: workspace,
      strategy: 'worktree',
      branchName: 'feature',
      conflictFiles: ['a', 'b'],
      lastSeq: 1,
      updatedAtMs: 1,
    } as const;
    const state = { ...base, plans: [{ ...plan, attentionNodes: [branch] }], leases: [lease] };
    const result = workbench(state, 5000);
    expect(result.attention).toHaveLength(1);
    expect(result.attention[0]?.detail).toContain('2');
    expect(result.attention[0]?.target).toMatchObject({ kind: 'plan', leaseId, planId, nodeId });
    expect(
      workbench({ ...state, plans: [plan], leases: [{ ...lease, status: 'released' }] }, 5000).attention,
    ).toEqual([]);
  });
  it('[WEB-N07] 授权保留请求编号，锁等待与规划助理直达互不混淆', () => {
    const permission = {
      kind: 'permission',
      id: 'p',
      runId: run.id,
      turnId: asTurnId('1'),
      requestId: asRequestId('auth'),
      tool: '读取',
      category: 'shell',
      summary: '核对材料目录',
      createdAtMs: 1,
    } as const;
    const result = workbench(
      {
        ...base,
        inbox: [permission],
        runs: [
          run,
          {
            ...run,
            id: makeAssistantNodeRunId(planId),
            origin: { kind: 'assistant', planId, agentId: asAgentId('planner') },
          },
        ],
      },
      5000,
    );
    expect(result.attention[0]?.target).toMatchObject({ kind: 'chat', item: permission });
    expect(result.running.map((r) => r.target)).toEqual([
      { kind: 'plan', planId, nodeId, workId },
      { kind: 'plan', planId, runId: makeAssistantNodeRunId(planId), globalAssistant: true },
    ]);
  });
  it('[WEB-N07] 已被替代的子工作不再告警，异常摘要不显示密钥与堆栈', () => {
    const works = [{ ...work, status: 'failed', failureReason: 'Authorization: Bearer internal' }] as const;
    const replaced = workbench({ ...base, plans: [{ ...plan, attentionNodes: [] }], works }, 1000);
    expect(replaced.attention).toEqual([]);
    const single = workbench(
      {
        ...base,
        works: [
          {
            id: workId,
            status: 'failed',
            title: work.title,
            lastSeq: 1,
            updatedAtMs: 1,
            activeNodeNames: [],
            failureReason: works[0].failureReason,
          },
        ],
      },
      1000,
    );
    expect(single.attention).toHaveLength(1);
    expect(single.attention[0]?.detail).not.toContain('Bearer');
  });
  it('[WEB-N07] 合并节点异常并排除已结束规划和工作', () => {
    const failure = { kind: 'failed', nodeId, title: '检查', reason: '缺少构建依赖', workId } as const;
    const works = [{ ...work, status: 'failed', failureReason: failure.reason }] as const;
    const result = workbench({ ...base, plans: [{ ...plan, attentionNodes: [failure] }], works }, 5000);
    expect(result.attention).toHaveLength(1);
    expect(result.attention[0]).toMatchObject({
      detail: failure.reason,
      target: { kind: 'plan', planId, nodeId },
    });
    expect(workbench({ ...base, plans: [{ ...plan, status: 'done' }], works }, 5000).attention).toHaveLength(
      0,
    );
    expect(
      workbench(
        { ...base, works: [{ ...work, status: 'completed' }], runs: [{ ...run, status: 'closed' }] },
        5000,
      ).running,
    ).toEqual([]);
  });
  it('[WEB-N07] 审批、等待和草稿各自定位，审批中的父工作不会重复计时', () => {
    const gate = {
      kind: 'gate',
      id: 'g',
      workId,
      workTitle: '部署',
      nodeId: asNodeId('approve'),
      nodeName: '验收',
      attempt: 2,
      createdAtMs: 2,
    } as const;
    const inbox: InboxItem[] = [
      gate,
      gate,
      {
        kind: 'wait',
        id: 'w',
        planId,
        planNodeId: nodeId,
        label: '确认',
        reason: '检查交付物',
        createdAtMs: 3,
      },
      { kind: 'draft', id: 'd', planId, planNodeId: nodeId, title: '草稿', createdAtMs: 3 },
    ];
    const rows = workbench({ ...base, inbox }, 5000);
    expect(rows.attention.map((r) => r.title)).toEqual(['部署', '确认', '草稿']);
    expect(rows.attention[0]?.target).toMatchObject({ kind: 'plan', nodeId, item: gate });
    expect(rows.running.map((r) => r.title)).toEqual(['核对']);
  });
  it('[WEB-N07] 多阶段工作仅出现一次，按活动时间和锁排队展示', () => {
    const result = workbench(
      {
        ...base,
        runs: [
          { ...run, lockWait: { bucket: 'global', lockId: 'build' } } as RunSummary,
          { ...run, id: asRunId('child'), origin: { kind: 'work', workId, nodeId: asNodeId('compile') } },
        ],
      },
      6000,
    );
    expect(result.running).toHaveLength(2);
    expect(result.running[0]).toMatchObject({
      context: '工程',
      duration: '4s',
      target: { kind: 'plan', planId, nodeId },
    });
    expect(result.running[0]?.detail).toContain('+1');
    expect(result.running[1]?.detail).toContain('等待');
  });
  it('[WEB-N07] 对应节点优先，已删除目标不回退到其他节点', () => {
    const state = { nodes: [{ kind: 'work', id: nodeId, workId }] } as unknown as PlanState;
    expect(resolveFocusNode(state, { planId, workId })?.id).toBe(nodeId);
    expect(resolveFocusNode(state, { planId, nodeId: asPlanNodeId('gone'), workId })).toBeUndefined();
  });
});

it('[WISH-B11] counts a wish in progress although its sessions stay hidden', () => {
  const plan = {
    id: 'p',
    title: '文本查看',
    status: 'active',
    activeWishes: [{ nodeId: 'n', title: '打开文本', state: '制作中' }],
  };
  const sources = { plans: [plan], works: [], runs: [], leases: [], inbox: [] };
  const { running, attention } = workbench(sources as never, 1);
  expect(running).toMatchObject([{ title: '打开文本', label: '运行', detail: '许愿 · 制作中' }]);
  expect(attention).toEqual([]);
});
