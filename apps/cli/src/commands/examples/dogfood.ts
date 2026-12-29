import { resolve } from 'node:path';
import type { RemoteStudioClient } from '@nan-studio/client';
import {
  createSelfHostPlan,
  createSelfHostSeed,
  ensureSelfHostGate,
  selfHostTemplates,
} from '@nan-studio/client';
import type { PlanId, Result, StudioError, WorkId, WorkspaceId } from '@nan-studio/protocol';
import { asLeaseId, asPlanId, asWorkId, asWorkspaceId, err, makeError, ok } from '@nan-studio/protocol';
import { boolFlag, type ParsedArgs, strFlag } from '../../args.js';
import { connectClient, type ResolvedTarget } from '../../connect.js';
import { emitResult } from '../../output.js';
import { registerWorkspaceEntry } from '../workspace/workspace.js';

export const DEFAULT_SELF_HOST_WORKSPACE_ID = 'nan-studio-self';
export const DEFAULT_SELF_HOST_PLAN_ID = 'self-host-boot';
export const DEFAULT_SELF_HOST_WORK_ID = 'work-self-host-gate';

export const DOGFOOD_TEMPLATES = selfHostTemplates({
  fixDescription: 'Reproduce & isolate -> Implement fix + tests (Gate) -> Verify pnpm test:affected & Land',
  reproGoal: 'Locate root cause and write failing unit or E2E reproduction',
  fixJoinTitle: 'Verify pnpm test:affected & Explicit Land',
  fixJoinGoal: 'Run pnpm check, inspect two-stage diff, and explicitly land worktree',
  featureDescription: 'Design contract audit -> Wait spec confirm -> Implement slice (Gate) -> Check & Land',
  featureJoinTitle: 'Run pnpm check & Explicit Land',
  featureJoinGoal: 'Verify pnpm check + pnpm build:release + explicit lease.land confirmation',
  reviewDescription:
    'Parallel REVIEW batch A (Core/Protocol) + B (Web/UX) -> Integration & Honest Acceptance',
});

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
  if (!existingPlan.ok && existingPlan.error.code !== 'PLAN_NOT_FOUND') return existingPlan;
  let skipped = false;

  if (existingPlan.ok && !opts.force) {
    skipped = true;
  } else {
    if (existingPlan.ok && opts.force) {
      targetPlanId = asPlanId(`${DEFAULT_SELF_HOST_PLAN_ID}-${Date.now().toString(36)}`);
    }

    const seed = await createSelfHostSeed(client, targetPlanId, wsId, {
      title: '集成验证 pnpm check + 显式 Land',
      goal: 'Run pnpm test:affected & pnpm check, then explicitly land verified worktrees',
    });
    if (!seed.ok) return seed;
  }
  const workId = asWorkId(DEFAULT_SELF_HOST_WORK_ID);
  const gate = await ensureSelfHostGate(client, workId, wsId);
  if (!gate.ok) return gate;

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
  const applied = await createSelfHostPlan(
    client,
    planId,
    wsId,
    { title: opts.title, goal: opts.goal ?? `${tpl.title}: ${opts.title}` },
    tpl,
  );
  if (!applied.ok) return applied;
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
