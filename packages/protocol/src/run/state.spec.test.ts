import { describe, expect, it } from 'vitest';
import {
  asAgentId,
  asLeaseId,
  asNodeId,
  asPlanId,
  asPlanNodeId,
  asRunId,
  asWorkId,
  asWorkspaceId,
} from '../kernel/brand.js';
import { getRunPlanId, isStandaloneChatRun, type RunSummary } from './state.js';

describe('Run plan ownership helpers', () => {
  const wsId = asWorkspaceId('ws_1');
  const agentId = asAgentId('dev');
  const planId = asPlanId('plan_1');
  const planNodeId = asPlanNodeId('node_run_1');

  const baseSummary: Omit<RunSummary, 'id' | 'origin'> = {
    title: 'Test Run',
    status: 'idle',
    engine: 'codex',
    turnCount: 0,
    lastSeq: 1,
    updatedAtMs: 1000,
  };

  it('[WEB-N02] [PLAN-C01] treats only unlinked chat runs as standalone chats', () => {
    const standalone: RunSummary = {
      ...baseSummary,
      id: asRunId('run_standalone'),
      origin: { kind: 'chat', agentId, workspaceId: wsId },
    };
    const planChatWithOrigin: RunSummary = {
      ...baseSummary,
      id: asRunId('run_plan_origin'),
      origin: { kind: 'chat', agentId, workspaceId: wsId, planId, planNodeId },
    };
    const planChatLegacySummary: RunSummary = {
      ...baseSummary,
      id: asRunId('run_plan_legacy'),
      origin: { kind: 'chat', agentId, workspaceId: wsId },
      planId,
      planNodeId,
    };
    const assistantRun: RunSummary = {
      ...baseSummary,
      id: asRunId('run_assistant'),
      origin: { kind: 'assistant', planId, agentId },
    };
    const workRunInPlan: RunSummary = {
      ...baseSummary,
      id: asRunId('run_work_in_plan'),
      origin: { kind: 'work', workId: asWorkId('work_1'), nodeId: asNodeId('t1') },
      planId,
    };
    const standaloneWorkRun: RunSummary = {
      ...baseSummary,
      id: asRunId('run_work_standalone'),
      origin: { kind: 'work', workId: asWorkId('work_2'), nodeId: asNodeId('t1') },
    };
    const leaseRunInPlan: RunSummary = {
      ...baseSummary,
      id: asRunId('run_lease_in_plan'),
      origin: { kind: 'lease', leaseId: asLeaseId('lease_1'), agentId },
      planId,
    };

    expect(getRunPlanId(standalone)).toBeUndefined();
    expect(isStandaloneChatRun(standalone)).toBe(true);

    expect(getRunPlanId(planChatWithOrigin)).toBe(planId);
    expect(isStandaloneChatRun(planChatWithOrigin)).toBe(false);

    expect(getRunPlanId(planChatLegacySummary)).toBe(planId);
    expect(isStandaloneChatRun(planChatLegacySummary)).toBe(false);

    expect(getRunPlanId(assistantRun)).toBe(planId);
    expect(isStandaloneChatRun(assistantRun)).toBe(false);

    expect(getRunPlanId(workRunInPlan)).toBe(planId);
    expect(isStandaloneChatRun(workRunInPlan)).toBe(false);

    expect(getRunPlanId(standaloneWorkRun)).toBeUndefined();
    expect(isStandaloneChatRun(standaloneWorkRun)).toBe(false);

    expect(getRunPlanId(leaseRunInPlan)).toBe(planId);
    expect(isStandaloneChatRun(leaseRunInPlan)).toBe(false);
  });
});
