import { resolve } from 'node:path';
import type { RemoteStudioClient } from '@nan-studio/client';
import type {
  AgentId,
  ConfigSnapshotPublic,
  PlanId,
  PlanNodeId,
  Result,
  StudioError,
  WorkId,
  WorkspaceId,
} from '@nan-studio/protocol';
import {
  asLeaseId,
  asNodeId,
  asPlanId,
  asWorkId,
  asWorkspaceId,
  err,
  makeError,
  ok,
} from '@nan-studio/protocol';
import { boolFlag, type ParsedArgs, strFlag } from '../args.js';
import { connectClient, type ResolvedTarget } from '../connect.js';
import { emitResult } from '../output.js';
import { registerWorkspaceEntry } from './workspace.js';

export const DEFAULT_SELF_HOST_WORKSPACE_ID = 'nan-studio-self';
export const DEFAULT_SELF_HOST_PLAN_ID = 'self-host-boot';
export const DEFAULT_SELF_HOST_WORK_ID = 'work-self-host-gate';

export interface DogfoodBranchTemplateSpec {
  readonly key: string;
  readonly kind: 'work' | 'wait';
  readonly title: string;
  readonly goal?: string;
  readonly agentId?: string;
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

export const DOGFOOD_TEMPLATES: readonly DogfoodTemplateSpec[] = [
  {
    id: 'self/fix-bug',
    title: 'Single Bug Fix Slice',
    description: 'Reproduce & isolate -> Implement fix + tests (Gate) -> Verify pnpm test:affected & Land',
    branches: [
      {
        key: 'reproduce',
        kind: 'work',
        title: 'Reproduce & Isolate',
        goal: 'Locate root cause and write failing unit or E2E reproduction',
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
      title: 'Verify pnpm test:affected & Explicit Land',
      goal: 'Run pnpm check, inspect two-stage diff, and explicitly land worktree',
      dependsOnKeys: ['reproduce', 'fix'],
      draft: true,
    },
  },
  {
    id: 'self/feat-slice',
    title: 'Feature Vertical Slice',
    description: 'Design contract audit -> Wait spec confirm -> Implement slice (Gate) -> Check & Land',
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
      title: 'Run pnpm check & Explicit Land',
      goal: 'Verify pnpm check + pnpm build:release + explicit lease.land confirmation',
      dependsOnKeys: ['design', 'impl'],
      draft: true,
    },
  },
  {
    id: 'self/review-batch',
    title: 'REVIEW Remediation Batch',
    description: 'Parallel REVIEW batch A (Core/Protocol) + B (Web/UX) -> Integration & Honest Acceptance',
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

async function latestPlanNodeId(client: RemoteStudioClient, planId: PlanId): Promise<PlanNodeId | undefined> {
  const cRes = await client.getPlan(planId);
  if (!cRes.ok) return undefined;
  return cRes.value.nodes.at(-1)?.id;
}

function resolveDogfoodAgentId(
  snap: ConfigSnapshotPublic | undefined,
  preferred: readonly string[],
): AgentId | undefined {
  const valid = (snap?.agents ?? []).filter((a) => a.status === 'valid');
  for (const id of preferred) {
    const found = valid.find((a) => a.id === id);
    if (found) return found.id;
  }
  return valid[0]?.id;
}

async function seedSelfHost(
  client: RemoteStudioClient,
  opts: {
    readonly repoDir: string;
    readonly workspaceId: string;
    readonly force: boolean;
    readonly withLease: boolean;
  },
): Promise<
  Result<
    {
      readonly workspaceId: WorkspaceId;
      readonly planId: PlanId;
      readonly workId: WorkId;
      readonly skipped: boolean;
      readonly gitReady: boolean;
      readonly topologyKind: string;
      readonly warning?: string;
    },
    StudioError
  >
> {
  const regRes = await registerWorkspaceEntry(client, {
    workspaceId: opts.workspaceId,
    path: opts.repoDir,
    title: 'NaN-Studio (self-host)',
  });
  if (!regRes.ok) return regRes;

  const wsId = regRes.value.workspace.id;
  const gitReady = regRes.value.topology.kind !== 'non_git';

  let targetPlanId = asPlanId(DEFAULT_SELF_HOST_PLAN_ID);
  const existingPlan = await client.getPlan(targetPlanId);
  let skipped = false;

  if (existingPlan.ok && !opts.force) {
    skipped = true;
  } else {
    if (existingPlan.ok && opts.force) {
      targetPlanId = asPlanId(`${DEFAULT_SELF_HOST_PLAN_ID}-${Date.now().toString(36)}`);
    }

    const createRes = await client.dispatch({
      type: 'plan.create',
      planId: targetPlanId,
      scope: { kind: 'workspace', workspaceId: wsId },
      defaultWorkspaceId: wsId,
      title: 'Self-host NaN-Studio',
      goal: 'Use NaN-Studio dev channel to iteratively build, review, and explicitly land changes to this repository',
      canvasIsolation: 'parallel',
      branchAssist: 'propose',
      joinAssist: 'propose',
    });
    if (!createRes.ok) return createRes;

    const snapRes = await client.getConfigSnapshot();
    const snap = snapRes.ok ? snapRes.value : undefined;
    const devAgentId = resolveDogfoodAgentId(snap, ['developer', 'coder', 'engineer']);
    const revAgentId = resolveDogfoodAgentId(snap, ['reviewer', 'researcher']);

    const b1Res = await client.dispatch({
      type: 'plan.branch_add',
      planId: targetPlanId,
      kind: 'work',
      draft: true,
      title: '核验 Web Latch 语义与视觉 (REVIEW B1 / P0.5)',
      goal: 'Confirm isolation-mode vs switchLatch separation and Graphite Instrument UI consistency',
      workspaceId: wsId,
      ...(devAgentId ? { agentId: devAgentId } : {}),
      includeGate: true,
    });
    if (!b1Res.ok) return b1Res;
    const n1Id = await latestPlanNodeId(client, targetPlanId);

    const b2Res = await client.dispatch({
      type: 'plan.branch_add',
      planId: targetPlanId,
      kind: 'work',
      draft: true,
      title: '复核助理删分支闸与联邦白名单 (REVIEW B2/B3)',
      goal: 'Verify assistant branch_remove FORBIDDEN guard and strict federation summary DTO',
      workspaceId: wsId,
      ...(revAgentId ? { agentId: revAgentId } : {}),
      includeGate: true,
    });
    if (!b2Res.ok) return b2Res;
    const n2Id = await latestPlanNodeId(client, targetPlanId);

    if (n2Id) {
      const waitRes = await client.dispatch({
        type: 'plan.branch_add',
        planId: targetPlanId,
        kind: 'wait',
        draft: false,
        title: '确认本机引擎 CLI / API Key 就绪',
        waitReason: '核实本机 agy/codex/cursor 登录态，或投喂「继续用 simulated/人工改码」推进集成',
        blocks: [n2Id],
      });
      if (!waitRes.ok) return waitRes;
    }

    if (n1Id && n2Id) {
      const joinRes = await client.dispatch({
        type: 'plan.join_add',
        planId: targetPlanId,
        draft: true,
        title: '集成验证 pnpm check + 显式 Land',
        goal: 'Run pnpm test:affected & pnpm check, then explicitly land verified worktrees',
        dependsOn: [n1Id, n2Id],
        integrateWorkspaceId: wsId,
      });
      if (!joinRes.ok) return joinRes;
    }
  }

  const workId = asWorkId(DEFAULT_SELF_HOST_WORK_ID);
  const existingWork = await client.getWork(workId);
  if (!existingWork.ok) {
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
            workspace: wsId,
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

  if (opts.withLease && gitReady) {
    const leaseId = asLeaseId('lease-self-host-walkthrough');
    const existingLease = await client.getLease(leaseId);
    if (!existingLease.ok) {
      await client.dispatch({
        type: 'lease.mount',
        leaseId,
        owner: { kind: 'work', workId },
        workspaceId: wsId,
        strategy: 'worktree',
      });
    }
  }

  return ok({
    workspaceId: wsId,
    planId: targetPlanId,
    workId,
    skipped,
    gitReady,
    topologyKind: regRes.value.topology.kind,
    ...(regRes.value.warning ? { warning: regRes.value.warning } : {}),
  });
}

async function createPlanFromTemplate(
  client: RemoteStudioClient,
  opts: {
    readonly templateId: string;
    readonly title: string;
    readonly goal?: string;
    readonly workspaceId?: string;
    readonly confirm: boolean;
  },
): Promise<
  Result<{ readonly planId: PlanId; readonly templateId: string; readonly confirmed: boolean }, StudioError>
> {
  const tpl = DOGFOOD_TEMPLATES.find((t) => t.id === opts.templateId);
  if (!tpl) {
    return err(
      makeError(
        'INVALID_COMMAND_PAYLOAD',
        `Unknown template "${opts.templateId}". Available: ${DOGFOOD_TEMPLATES.map((t) => t.id).join(', ')}`,
      ),
    );
  }

  let wsId: WorkspaceId | undefined = opts.workspaceId ? asWorkspaceId(opts.workspaceId) : undefined;
  if (!wsId) {
    const snap = await client.getConfigSnapshot();
    if (snap.ok) {
      const selfWs = snap.value.workspaces.find((w) => w.id === DEFAULT_SELF_HOST_WORKSPACE_ID);
      wsId = selfWs?.id ?? snap.value.workspaces[0]?.id;
    }
  }

  const planId = asPlanId(`plan-${Date.now().toString(36)}`);
  const cRes = await client.dispatch({
    type: 'plan.create',
    planId,
    scope: wsId ? { kind: 'workspace', workspaceId: wsId } : { kind: 'global' },
    ...(wsId ? { defaultWorkspaceId: wsId } : {}),
    title: opts.title,
    goal: opts.goal ?? `${tpl.title}: ${opts.title}`,
    canvasIsolation: 'parallel',
    branchAssist: 'propose',
    joinAssist: 'propose',
  });
  if (!cRes.ok) return cRes;

  const tplSnapRes = await client.getConfigSnapshot();
  const tplSnap = tplSnapRes.ok ? tplSnapRes.value : undefined;
  const createdIds = new Map<string, PlanNodeId>();
  for (const b of tpl.branches) {
    if (b.kind === 'wait') {
      const blockedId = b.blocksKey ? createdIds.get(b.blocksKey) : undefined;
      const wRes = await client.dispatch({
        type: 'plan.branch_add',
        planId,
        kind: 'wait',
        title: b.title,
        draft: b.draft,
        ...(b.waitReason ? { waitReason: b.waitReason } : {}),
        ...(blockedId ? { blocks: [blockedId] } : {}),
      });
      if (!wRes.ok) return wRes;
      const nodeId = await latestPlanNodeId(client, planId);
      if (nodeId) createdIds.set(b.key, nodeId);
      continue;
    }

    const resolvedAgentId = b.agentId ? resolveDogfoodAgentId(tplSnap, [b.agentId]) : undefined;
    const bRes = await client.dispatch({
      type: 'plan.branch_add',
      planId,
      kind: 'work',
      title: b.title,
      draft: b.draft,
      ...(b.goal ? { goal: b.goal } : {}),
      ...(resolvedAgentId ? { agentId: resolvedAgentId } : {}),
      ...(b.includeGate !== undefined ? { includeGate: b.includeGate } : {}),
      ...(wsId ? { workspaceId: wsId } : {}),
    });
    if (!bRes.ok) return bRes;
    const nodeId = await latestPlanNodeId(client, planId);
    if (nodeId) createdIds.set(b.key, nodeId);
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

  if (opts.confirm) {
    const confirmRes = await client.dispatch({
      type: 'plan.branch_confirm',
      planId,
    });
    if (!confirmRes.ok) return confirmRes;
  }

  return ok({ planId, templateId: tpl.id, confirmed: opts.confirm });
}

export async function runDogfoodCommand(
  args: ParsedArgs,
  action: string | undefined,
  target: ResolvedTarget,
  json: boolean,
): Promise<number> {
  if (action === 'templates') {
    const list = DOGFOOD_TEMPLATES.map((t) => ({
      id: t.id,
      title: t.title,
      description: t.description,
      nodeCount: t.branches.length + 2,
    }));
    return emitResult('dogfood.templates', ok(list), json, (items) =>
      items.map((t) => `${t.id}\t${t.title}\t(${t.nodeCount} nodes)\n  ${t.description}`).join('\n'),
    );
  }

  const conn = await connectClient(target);
  if (!conn.ok) return emitResult('dogfood', conn, json);
  const client = conn.value;

  try {
    if (action === 'seed' || action === undefined) {
      const repoDir = resolve(strFlag(args, 'repo') ?? process.cwd());
      const workspaceId = strFlag(args, 'workspace') ?? DEFAULT_SELF_HOST_WORKSPACE_ID;
      const force = boolFlag(args, 'force');
      const withLease = boolFlag(args, 'with-lease');

      const res = await seedSelfHost(client, { repoDir, workspaceId, force, withLease });
      return emitResult('dogfood.seed', res, json, (v) => {
        const lines = [
          v.skipped
            ? `Dogfood seed already exists: plan=${v.planId} workspace=${v.workspaceId} work=${v.workId}`
            : `Seeded dogfood workspace=${v.workspaceId} plan=${v.planId} work=${v.workId}`,
          `Git topology: ${v.topologyKind} (worktreeReady=${v.gitReady})`,
        ];
        if (v.warning) lines.push(`Warning: ${v.warning}`);
        return lines.join('\n');
      });
    }

    if (action === 'new') {
      const templateId = strFlag(args, 'template') ?? args.positionals[2];
      const title = strFlag(args, 'title') ?? args.positionals[3];
      if (!templateId || !title) {
        return emitResult(
          'dogfood.new',
          err(
            makeError(
              'INVALID_COMMAND_PAYLOAD',
              'Usage: nan dogfood new --template <self/fix-bug|self/feat-slice|self/review-batch> --title "<title>" [--goal "<goal>"] [--workspace <id>] [--confirm]',
            ),
          ),
          json,
        );
      }
      const goal = strFlag(args, 'goal');
      const workspaceId = strFlag(args, 'workspace');
      const confirm = boolFlag(args, 'confirm');
      const res = await createPlanFromTemplate(client, {
        templateId,
        title,
        ...(goal ? { goal } : {}),
        ...(workspaceId ? { workspaceId } : {}),
        confirm,
      });
      return emitResult(
        'dogfood.new',
        res,
        json,
        (v) => `Created Plan ${v.planId} from template=${v.templateId} (confirmed=${v.confirmed})`,
      );
    }

    return emitResult(
      'dogfood',
      err(
        makeError('INVALID_COMMAND_PAYLOAD', `Unknown dogfood action "${action}". Use seed|new|templates.`),
      ),
      json,
    );
  } finally {
    client.dispose();
  }
}
