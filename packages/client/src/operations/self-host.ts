import {
  type AgentId,
  asNodeId,
  type CommandResult,
  type ConfigSnapshotPublic,
  err,
  makeError,
  ok,
  type PlanId,
  type PlanNodeId,
  type WorkId,
  type WorkspaceId,
} from '@nan-studio/protocol';
import type { RemoteStudioClient } from '../remote-client.js';
export interface DogfoodBranchTemplateSpec {
  readonly key: string;
  readonly kind: 'work' | 'wait';
  readonly title: string;
  readonly goal?: string;
  readonly agentId?: string;
  readonly otherAgents?: readonly string[];
  readonly includeGate?: boolean;
  readonly draft: boolean;
  readonly waitReason?: string;
  readonly blocksKey?: string;
}

export interface DogfoodTemplateSpec {
  readonly id: 'self/fix-bug' | 'self/feat-slice' | 'self/review-batch';
  readonly title: string;
  readonly description: string;
  readonly branches: readonly DogfoodBranchTemplateSpec[];
  readonly join: {
    readonly title: string;
    readonly goal: string;
    readonly dependsOnKeys: readonly string[];
    readonly draft: boolean;
  };
}

export function selfHostTemplates(labels: {
  readonly fixDescription: string;
  readonly reproGoal: string;
  readonly fixJoinTitle: string;
  readonly fixJoinGoal: string;
  readonly featureDescription: string;
  readonly featureJoinTitle: string;
  readonly featureJoinGoal: string;
  readonly reviewDescription: string;
}): readonly DogfoodTemplateSpec[] {
  return [
    {
      id: 'self/fix-bug',
      title: 'Single Bug Fix Slice',
      description: labels.fixDescription,
      branches: [
        {
          key: 'reproduce',
          kind: 'work',
          title: 'Reproduce & Isolate',
          goal: labels.reproGoal,
          agentId: 'researcher',
          includeGate: false,
          draft: true,
        },
        {
          key: 'fix',
          kind: 'work',
          title: 'Implement Fix & Tests',
          goal: 'Implement clean fix within 7+3 boundaries and run pnpm test:affected',
          agentId: 'developer',
          includeGate: true,
          draft: true,
        },
      ],
      join: {
        title: labels.fixJoinTitle,
        goal: labels.fixJoinGoal,
        dependsOnKeys: ['reproduce', 'fix'],
        draft: true,
      },
    },
    {
      id: 'self/feat-slice',
      title: 'Feature Vertical Slice',
      description: labels.featureDescription,
      branches: [
        {
          key: 'design',
          kind: 'work',
          title: 'Design Slice & Contract Audit',
          goal: '编码前查阅 docs/specs/ 对应契约与 docs/engineering/ 工程手册，核对 protocol、core、runtime 依赖边界',
          agentId: 'researcher',
          includeGate: false,
          draft: true,
        },
        {
          key: 'impl',
          kind: 'work',
          title: 'Implement Feature Slice',
          goal: 'Build end-to-end slice with unit + E2E tests and run pnpm test:affected',
          agentId: 'developer',
          includeGate: true,
          draft: true,
        },
        {
          key: 'spec-wait',
          kind: 'wait',
          title: 'Confirm Spec & API Surface',
          waitReason: 'Confirm design scope or contract fields before landing implementation',
          blocksKey: 'impl',
          draft: false,
        },
      ],
      join: {
        title: labels.featureJoinTitle,
        goal: labels.featureJoinGoal,
        dependsOnKeys: ['design', 'impl'],
        draft: true,
      },
    },
    {
      id: 'self/review-batch',
      title: 'REVIEW Remediation Batch',
      description: labels.reviewDescription,
      branches: [
        {
          key: 'batch-a',
          kind: 'work',
          title: 'REVIEW Batch A (Core / Protocol)',
          goal: 'Address core/protocol/runtime review items with T0-T3 coverage',
          agentId: 'developer',
          includeGate: true,
          draft: true,
        },
        {
          key: 'batch-b',
          kind: 'work',
          title: 'REVIEW Batch B (Web / UX)',
          goal: 'Address Web UI / Playwright review items and keep Graphite Instrument consistency',
          agentId: 'developer',
          includeGate: true,
          draft: true,
        },
      ],
      join: {
        title: 'Batch Integration & Honest Acceptance',
        goal: 'Run pnpm check + pnpm test:all and update acceptance record honestly',
        dependsOnKeys: ['batch-a', 'batch-b'],
        draft: true,
      },
    },
  ];
}

function resolveDogfoodAgentId(
  snap: ConfigSnapshotPublic | null | undefined,
  preferred: readonly string[],
): AgentId | undefined {
  const valid = (snap?.agents ?? []).filter((a) => a.status === 'valid');
  for (const id of preferred) {
    const found = valid.find((a) => a.id === id);
    if (found) return found.id;
  }
  return valid[0]?.id;
}

export async function applySelfHostTemplate(
  client: Pick<RemoteStudioClient, 'dispatch' | 'getStreamEvents'>,
  planId: PlanId,
  wsId: WorkspaceId | undefined,
  tpl: Pick<DogfoodTemplateSpec, 'branches' | 'join'>,
  tplSnap: ConfigSnapshotPublic | null | undefined,
): Promise<CommandResult<PlanId>> {
  const createdIds = new Map<string, PlanNodeId>();
  for (const b of tpl.branches) {
    const blockedId = b.blocksKey ? createdIds.get(b.blocksKey) : undefined;
    const resolvedAgentId = b.agentId
      ? resolveDogfoodAgentId(tplSnap, [b.agentId, ...(b.otherAgents ?? [])])
      : undefined;
    const bRes = await client.dispatch(
      b.kind === 'wait'
        ? {
            type: 'plan.branch_add',
            planId,
            kind: 'wait',
            title: b.title,
            draft: b.draft,
            ...(b.waitReason ? { waitReason: b.waitReason } : {}),
            ...(blockedId ? { blocks: [blockedId] } : {}),
          }
        : {
            type: 'plan.branch_add',
            planId,
            kind: 'work',
            title: b.title,
            draft: b.draft,
            ...(b.goal ? { goal: b.goal } : {}),
            ...(resolvedAgentId ? { agentId: resolvedAgentId } : {}),
            ...(b.includeGate !== undefined ? { includeGate: b.includeGate } : {}),
            ...(wsId ? { workspaceId: wsId } : {}),
          },
    );
    if (!bRes.ok) return bRes;
    // Only accept a node from this append. Other editors can add nodes concurrently.
    const { streamId, fromSeq, toSeq } = bRes.value;
    const events = await client.getStreamEvents(streamId, fromSeq - 1);
    if (!events.ok) return events;
    const event = events.value.find(
      (e) => e.seq >= fromSeq && e.seq <= toSeq && e.type === 'plan.branch_added',
    );
    const nodeId = (event?.payload as { node?: { id?: PlanNodeId } } | undefined)?.node?.id;
    if (!nodeId) return err(makeError('STALE_VIEW', '未能核对本次添加的节点，请刷新规划后检查。'));
    createdIds.set(b.key, nodeId);
  }

  const dependsOn = tpl.join.dependsOnKeys
    .map((k) => createdIds.get(k))
    .filter((id): id is PlanNodeId => Boolean(id));

  if (dependsOn.length > 0) {
    const jRes = await client.dispatch({
      type: 'plan.join_add',
      planId,
      title: tpl.join.title,
      goal: tpl.join.goal,
      dependsOn,
      draft: tpl.join.draft,
      ...(wsId ? { integrateWorkspaceId: wsId } : {}),
    });
    if (!jRes.ok) return jRes;
  }

  return ok(planId);
}

export async function createSelfHostPlan(
  client: Pick<RemoteStudioClient, 'dispatch' | 'getStreamEvents' | 'getConfigSnapshot'>,
  planId: PlanId,
  wsId: WorkspaceId | undefined,
  plan: { readonly title: string; readonly goal: string },
  template: Pick<DogfoodTemplateSpec, 'branches' | 'join'>,
): Promise<CommandResult<PlanId>> {
  const snap = await client.getConfigSnapshot(wsId);
  if (!snap.ok) return snap;
  const createRes = await client.dispatch({
    type: 'plan.create',
    planId,
    scope: wsId ? { kind: 'workspace', workspaceId: wsId } : { kind: 'global' },
    ...(wsId ? { defaultWorkspaceId: wsId } : {}),
    title: plan.title,
    goal: plan.goal,
    canvasIsolation: 'parallel',
    branchAssist: 'propose',
    joinAssist: 'propose',
  });
  if (!createRes.ok) return createRes;

  return applySelfHostTemplate(client, planId, wsId, template, snap.value);
}

export async function createSelfHostSeed(
  client: RemoteStudioClient,
  planId: PlanId,
  wsId: WorkspaceId | undefined,
  join: { title: string; goal: string },
): Promise<CommandResult<PlanId>> {
  return createSelfHostPlan(
    client,
    planId,
    wsId,
    {
      title: 'Self-host NaN-Studio',
      goal: 'Use NaN-Studio dev channel to iteratively build, review, and explicitly land changes to this repository',
    },
    {
      branches: [
        {
          key: 'dev',
          kind: 'work',
          draft: true,
          agentId: 'developer',
          otherAgents: ['coder', 'engineer'],
          includeGate: true,
          title: '核验 Web Latch 语义与视觉 (REVIEW B1 / P0.5)',
          goal: 'Confirm isolation-mode vs switchLatch separation and Graphite Instrument UI consistency',
        },
        {
          key: 'review',
          kind: 'work',
          draft: true,
          agentId: 'reviewer',
          otherAgents: ['researcher'],
          includeGate: true,
          title: '复核助理删分支闸与联邦白名单 (REVIEW B2/B3)',
          goal: 'Verify assistant branch_remove FORBIDDEN guard and strict federation summary DTO',
        },
        {
          key: 'wait',
          kind: 'wait',
          draft: false,
          blocksKey: 'review',
          title: '确认本机引擎 CLI / API Key 就绪',
          waitReason: '核实本机 agy/codex/cursor 登录态，或投喂「继续用 simulated/人工改码」推进集成',
        },
      ],
      join: { ...join, dependsOnKeys: ['dev', 'review'], draft: true },
    },
  );
}

export async function ensureSelfHostGate(
  client: RemoteStudioClient,
  workId: WorkId,
  wsId: WorkspaceId | undefined,
): Promise<CommandResult<WorkId>> {
  const existingWork = await client.getWork(workId);
  if (!existingWork.ok) {
    if (existingWork.error.code !== 'WORK_NOT_FOUND') return existingWork;
    const wCreate = await client.dispatch({
      type: 'work.create',
      workId,
      title: 'Self-Host Gate & Diff Walkthrough',
      goal: 'Ready-to-review simulated gate for immediate Inbox approval and Decision Chain inspection',
      source: {
        kind: 'linear',
        steps: [
          {
            kind: 'task',
            id: asNodeId('prep'),
            name: 'Prepare Self-Host Diff',
            executor: { kind: 'simulated' },
            ...(wsId ? { workspace: wsId } : {}),
          },
          {
            kind: 'gate',
            id: asNodeId('gate-review'),
            name: 'Human Gate Review',
            form: 'both',
          },
        ],
      },
    });
    if (!wCreate.ok) return wCreate;
    const wStart = await client.dispatch({ type: 'work.start', workId });
    if (!wStart.ok) return wStart;
  }

  return ok(workId);
}
