import type { RemoteStudioClient } from '@nan-studio/client';
import type {
  AgentId,
  ConfigSnapshotPublic,
  PlanId,
  PlanNodeId,
  WorkId,
  WorkspaceId,
} from '@nan-studio/protocol';
import { asNodeId, asPlanId, asWorkId } from '@nan-studio/protocol';

function pickAvailableAgentId(
  config: ConfigSnapshotPublic | null,
  preferred: readonly string[],
): AgentId | undefined {
  const valid = (config?.agents ?? []).filter((a) => a.status === 'valid');
  for (const id of preferred) {
    const found = valid.find((a) => a.id === id);
    if (found) return found.id;
  }
  return valid[0]?.id;
}

export type WebDogfoodTemplateId = 'self/fix-bug' | 'self/feat-slice' | 'self/review-batch';

export interface WebDogfoodTemplate {
  readonly id: WebDogfoodTemplateId;
  readonly title: string;
  readonly summary: string;
  readonly branches: readonly {
    readonly key: string;
    readonly kind: 'work' | 'wait';
    readonly title: string;
    readonly goal?: string;
    readonly agentId?: string;
    readonly includeGate?: boolean;
    readonly draft: boolean;
    readonly waitReason?: string;
    readonly blocksKey?: string;
  }[];
  readonly join: {
    readonly title: string;
    readonly goal: string;
    readonly dependsOnKeys: readonly string[];
    readonly draft: boolean;
  };
}

export const WEB_DOGFOOD_TEMPLATES: readonly WebDogfoodTemplate[] = [
  {
    id: 'self/fix-bug',
    title: 'Single Bug Fix Slice',
    summary: 'Reproduce -> Fix + Gate -> pnpm test:affected & Merge',
    branches: [
      {
        key: 'reproduce',
        kind: 'work',
        title: 'Reproduce & Isolate',
        goal: 'Locate root cause and write failing reproduction test',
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
      title: 'Verify pnpm test:affected & Explicit Merge',
      goal: 'Run pnpm check, inspect branch diff, and explicitly merge worktree branch',
      dependsOnKeys: ['reproduce', 'fix'],
      draft: true,
    },
  },
  {
    id: 'self/feat-slice',
    title: 'Feature Vertical Slice',
    summary: 'Design -> Wait Spec -> Implement + Gate -> Check & Merge',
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
      title: 'Run pnpm check & Explicit Merge',
      goal: 'Verify pnpm check + pnpm build:release + explicit branch merge confirmation',
      dependsOnKeys: ['design', 'impl'],
      draft: true,
    },
  },
  {
    id: 'self/review-batch',
    title: 'REVIEW Remediation Batch',
    summary: 'Parallel Batch A + Batch B -> Integration & Acceptance',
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

function resolveDefaultWorkspaceId(config: ConfigSnapshotPublic | null): WorkspaceId | undefined {
  if (!config) return undefined;
  return config.workspaces.find((w) => w.id === 'nan-studio-self')?.id ?? config.workspaces[0]?.id;
}

async function fetchLatestNodeId(
  client: RemoteStudioClient,
  planId: PlanId,
): Promise<PlanNodeId | undefined> {
  const cRes = await client.getPlan(planId);
  return cRes.ok ? cRes.value.nodes.at(-1)?.id : undefined;
}

export async function seedSelfHostInWeb(
  client: RemoteStudioClient,
  config: ConfigSnapshotPublic | null,
): Promise<{ readonly planId: PlanId; readonly workId: WorkId }> {
  const wsId = resolveDefaultWorkspaceId(config);
  const planId = asPlanId('self-host-boot');

  const existing = await client.getPlan(planId);
  if (!existing.ok) {
    await client.dispatch({
      type: 'plan.create',
      planId,
      scope: wsId ? { kind: 'workspace', workspaceId: wsId } : { kind: 'global' },
      ...(wsId ? { defaultWorkspaceId: wsId } : {}),
      title: 'Self-host NaN-Studio',
      goal: 'Use NaN-Studio dev channel to iteratively build, review, and explicitly land changes to this repository',
      canvasIsolation: 'parallel',
      branchAssist: 'propose',
      joinAssist: 'propose',
    });

    const devAgentId = pickAvailableAgentId(config, ['developer', 'coder', 'engineer']);
    const revAgentId = pickAvailableAgentId(config, ['reviewer', 'researcher']);
    await client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'work',
      draft: true,
      title: '核验 Web Latch 语义与视觉 (REVIEW B1 / P0.5)',
      goal: 'Confirm isolation-mode vs switchLatch separation and Graphite Instrument UI consistency',
      ...(wsId ? { workspaceId: wsId } : {}),
      ...(devAgentId ? { agentId: devAgentId } : {}),
      includeGate: true,
    });
    const n1Id = await fetchLatestNodeId(client, planId);

    await client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'work',
      draft: true,
      title: '复核助理删分支闸与联邦白名单 (REVIEW B2/B3)',
      goal: 'Verify assistant branch_remove FORBIDDEN guard and strict federation summary DTO',
      ...(wsId ? { workspaceId: wsId } : {}),
      ...(revAgentId ? { agentId: revAgentId } : {}),
      includeGate: true,
    });
    const n2Id = await fetchLatestNodeId(client, planId);

    if (n2Id) {
      await client.dispatch({
        type: 'plan.branch_add',
        planId,
        kind: 'wait',
        draft: false,
        title: '确认本机引擎 CLI / API Key 就绪',
        waitReason: '核实本机 agy/codex/cursor 登录态，或投喂「继续用 simulated/人工改码」推进集成',
        blocks: [n2Id],
      });
    }

    if (n1Id && n2Id) {
      await client.dispatch({
        type: 'plan.join_add',
        planId,
        draft: true,
        title: '集成验证 pnpm check + 显式合并分支',
        goal: 'Run pnpm test:affected & pnpm check, then explicitly merge verified worktree branches',
        dependsOn: [n1Id, n2Id],
        ...(wsId ? { integrateWorkspaceId: wsId } : {}),
      });
    }
  }

  const workId = asWorkId('work-self-host-gate');
  const existingWork = await client.getWork(workId);
  if (!existingWork.ok) {
    await client.dispatch({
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
    await client.dispatch({ type: 'work.start', workId });
  }

  return { planId, workId };
}

export async function createPlanFromTemplateInWeb(
  client: RemoteStudioClient,
  config: ConfigSnapshotPublic | null,
  templateId: WebDogfoodTemplateId,
  customTitle?: string,
): Promise<PlanId> {
  const tpl = WEB_DOGFOOD_TEMPLATES.find((t) => t.id === templateId) ?? WEB_DOGFOOD_TEMPLATES[0]!;
  const wsId = resolveDefaultWorkspaceId(config);
  const planId = asPlanId(`plan-${Date.now().toString(36)}`);
  const title = customTitle?.trim() || `${tpl.title} (${new Date().toISOString().slice(5, 10)})`;

  await client.dispatch({
    type: 'plan.create',
    planId,
    scope: wsId ? { kind: 'workspace', workspaceId: wsId } : { kind: 'global' },
    ...(wsId ? { defaultWorkspaceId: wsId } : {}),
    title,
    goal: `${tpl.title}: ${tpl.summary}`,
    canvasIsolation: 'parallel',
    branchAssist: 'propose',
    joinAssist: 'propose',
  });

  const createdIds = new Map<string, PlanNodeId>();
  for (const b of tpl.branches) {
    if (b.kind === 'wait') {
      const blockedId = b.blocksKey ? createdIds.get(b.blocksKey) : undefined;
      await client.dispatch({
        type: 'plan.branch_add',
        planId,
        kind: 'wait',
        title: b.title,
        draft: b.draft,
        ...(b.waitReason ? { waitReason: b.waitReason } : {}),
        ...(blockedId ? { blocks: [blockedId] } : {}),
      });
      const nid = await fetchLatestNodeId(client, planId);
      if (nid) createdIds.set(b.key, nid);
      continue;
    }

    const resolvedAgent = b.agentId ? pickAvailableAgentId(config, [b.agentId]) : undefined;
    await client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'work',
      title: b.title,
      draft: b.draft,
      ...(b.goal ? { goal: b.goal } : {}),
      ...(resolvedAgent ? { agentId: resolvedAgent } : {}),
      ...(b.includeGate !== undefined ? { includeGate: b.includeGate } : {}),
      ...(wsId ? { workspaceId: wsId } : {}),
    });
    const nid = await fetchLatestNodeId(client, planId);
    if (nid) createdIds.set(b.key, nid);
  }

  const dependsOn = tpl.join.dependsOnKeys
    .map((k) => createdIds.get(k))
    .filter((id): id is PlanNodeId => Boolean(id));
  if (dependsOn.length > 0) {
    await client.dispatch({
      type: 'plan.join_add',
      planId,
      title: tpl.join.title,
      goal: tpl.join.goal,
      dependsOn,
      draft: tpl.join.draft,
      ...(wsId ? { integrateWorkspaceId: wsId } : {}),
    });
  }

  return planId;
}
