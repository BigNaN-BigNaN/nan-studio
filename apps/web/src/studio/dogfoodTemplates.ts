import type { RemoteStudioClient } from '@nan-studio/client';
import {
  createSelfHostPlan,
  createSelfHostSeed,
  ensureSelfHostGate,
  selfHostTemplates,
} from '@nan-studio/client';
import type { ConfigSnapshotPublic, WorkspaceId } from '@nan-studio/protocol';
import { asPlanId, asWorkId } from '@nan-studio/protocol';

export const WEB_DOGFOOD_TEMPLATES = selfHostTemplates({
  fixDescription: 'Reproduce -> Fix + Gate -> pnpm test:affected & Merge',
  reproGoal: 'Locate root cause and write failing reproduction test',
  fixJoinTitle: 'Verify pnpm test:affected & Explicit Merge',
  fixJoinGoal: 'Run pnpm check, inspect branch diff, and explicitly merge worktree branch',
  featureDescription: 'Design -> Wait Spec -> Implement + Gate -> Check & Merge',
  featureJoinTitle: 'Run pnpm check & Explicit Merge',
  featureJoinGoal: 'Verify pnpm check + pnpm build:release + explicit branch merge confirmation',
  reviewDescription: 'Parallel Batch A + Batch B -> Integration & Acceptance',
});
export type WebDogfoodTemplateId = (typeof WEB_DOGFOOD_TEMPLATES)[number]['id'];

function resolveDefaultWorkspaceId(config: ConfigSnapshotPublic | null): WorkspaceId | undefined {
  if (!config) return undefined;
  return config.workspaces.find((w) => w.id === 'nan-studio-self')?.id ?? config.workspaces[0]?.id;
}

export async function seedSelfHostInWeb(client: RemoteStudioClient, config: ConfigSnapshotPublic | null) {
  const wsId = resolveDefaultWorkspaceId(config);
  const planId = asPlanId('self-host-boot');
  const existing = await client.getPlan(planId);
  if (!existing.ok) {
    if (existing.error.code !== 'PLAN_NOT_FOUND') return existing;
    const seed = await createSelfHostSeed(client, planId, wsId, {
      title: '集成验证 pnpm check + 显式合并分支',
      goal: 'Run pnpm test:affected & pnpm check, then explicitly merge verified worktree branches',
    });
    if (!seed.ok) return seed;
  }
  const gate = await ensureSelfHostGate(client, asWorkId('work-self-host-gate'), wsId);
  if (!gate.ok) return gate;
  return { ok: true as const, value: { planId, workId: gate.value } };
}
export async function createPlanFromTemplateInWeb(
  client: RemoteStudioClient,
  wsId: WorkspaceId | undefined,
  templateId: WebDogfoodTemplateId,
  customTitle?: string,
) {
  const tpl = WEB_DOGFOOD_TEMPLATES.find((t) => t.id === templateId) ?? WEB_DOGFOOD_TEMPLATES[0]!;
  const planId = asPlanId(`plan-${Date.now().toString(36)}`);
  const title = customTitle?.trim() || `${tpl.title} (${new Date().toISOString().slice(5, 10)})`;

  return createSelfHostPlan(client, planId, wsId, { title, goal: `${tpl.title}: ${tpl.description}` }, tpl);
}
