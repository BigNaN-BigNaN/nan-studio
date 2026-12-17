import type {
  AssistantContext,
  AssistantPlanner,
  AssistantRuntimeConfig,
  Clock,
  EngineRegistry,
  IdGenerator,
  TurnOutcome,
} from '@nan-studio/engine';
import type {
  AssistantPlan,
  AssistantPromptPreview,
  AssistantStep,
  AssistMode,
  EngineId,
  PermissionPolicy,
  Result,
  StudioError,
  WorkspaceId,
} from '@nan-studio/protocol';
import { asAgentId, err, makeError, ok } from '@nan-studio/protocol';
import {
  assembleAssistantPrompt,
  buildAssistantFacetSnapshot,
  buildAssistantRuntimeSlots,
  normalizeWorkExecutionSettings,
} from '../assets/assistant-prompt-assembler.js';
import type { ConfigSnapshot } from '../config/loader.js';
import { resolveModelForEngine, VALID_ENGINE_IDS } from '../config/loader.js';

export interface AssistantPlannerPorts {
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly defaultCwd: string;
}

const ALLOWED_STEP_KINDS = new Set<AssistantStep['kind']>([
  'reply',
  'draft_agent',
  'draft_lite_flow',
  'draft_assets_ref',
  'propose_config_write',
  'spawn_work',
  'start_work',
  'adopt_draft',
  'arm_wait',
  'propose_branch',
  'propose_join',
  'propose_patch_node',
  'propose_remove_node',
  'propose_fork_alternative',
  'suggest_land',
  'request_human',
  'close_case',
]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isValidAssistantStep(step: unknown): step is AssistantStep {
  if (!isRecord(step) || typeof step['kind'] !== 'string') return false;
  if (!ALLOWED_STEP_KINDS.has(step['kind'] as AssistantStep['kind'])) return false;
  switch (step['kind']) {
    case 'reply':
      return typeof step['markdown'] === 'string';
    case 'propose_branch':
      return typeof step['title'] === 'string' && typeof step['goal'] === 'string';
    case 'propose_join':
      return typeof step['title'] === 'string' && Array.isArray(step['dependsOn']);
    case 'propose_patch_node':
      return typeof step['caseNodeId'] === 'string';
    case 'propose_remove_node':
      return typeof step['caseNodeId'] === 'string';
    case 'propose_fork_alternative':
      return typeof step['caseNodeId'] === 'string' && typeof step['title'] === 'string';
    case 'spawn_work':
      return (
        typeof step['title'] === 'string' &&
        typeof step['goal'] === 'string' &&
        typeof step['workspaceId'] === 'string' &&
        isRecord(step['source'])
      );
    case 'arm_wait':
      return isRecord(step['wait']) && typeof step['wait']['label'] === 'string';
    case 'request_human':
      return typeof step['prompt'] === 'string';
    case 'suggest_land':
      return typeof step['leaseId'] === 'string';
    case 'close_case':
      return typeof step['reason'] === 'string';
    case 'draft_agent':
      return (
        (step['layer'] === 'workspace' || step['layer'] === 'global') &&
        typeof step['agentMarkdown'] === 'string' &&
        typeof step['id'] === 'string'
      );
    case 'draft_lite_flow':
      return (
        (step['layer'] === 'workspace' || step['layer'] === 'global') &&
        step['flowJson'] !== undefined &&
        typeof step['id'] === 'string'
      );
    case 'draft_assets_ref':
      return typeof step['agentId'] === 'string' && isRecord(step['assets']);
    case 'propose_config_write':
      return Array.isArray(step['paths']);
    case 'start_work':
    case 'adopt_draft':
      return typeof step['workId'] === 'string';
    default:
      return false;
  }
}

function extractJsonCandidates(rawText: string): readonly string[] {
  const trimmed = rawText.trim();
  const candidates: string[] = [];
  if (trimmed) candidates.push(trimmed);

  const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
  for (const match of rawText.matchAll(fenceRe)) {
    const inner = match[1]?.trim();
    if (inner) candidates.push(inner);
  }

  const firstBrace = rawText.indexOf('{');
  const lastBrace = rawText.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(rawText.slice(firstBrace, lastBrace + 1).trim());
  }
  return candidates;
}

export function parseAssistantPlan(
  rawText: string,
  opts?: {
    readonly branchAssist?: AssistMode;
    readonly joinAssist?: AssistMode;
    readonly topologyEditAssist?: AssistMode;
  },
): AssistantPlan {
  for (const candidate of extractJsonCandidates(rawText)) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (!isRecord(parsed) || typeof parsed['summary'] !== 'string' || !Array.isArray(parsed['steps'])) {
        continue;
      }
      const filteredSteps = parsed['steps'].filter(isValidAssistantStep).filter((step) => {
        if (opts?.branchAssist === 'off' && (step.kind === 'propose_branch' || step.kind === 'spawn_work')) {
          return false;
        }
        if (opts?.joinAssist === 'off' && step.kind === 'propose_join') {
          return false;
        }
        if (
          (opts?.topologyEditAssist ?? 'off') === 'off' &&
          (step.kind === 'propose_patch_node' ||
            step.kind === 'propose_remove_node' ||
            step.kind === 'propose_fork_alternative')
        ) {
          return false;
        }
        return true;
      });
      return {
        summary: parsed['summary'],
        steps: filteredSteps,
      };
    } catch {
      // Try next JSON candidate
    }
  }

  return {
    summary: rawText.trim().slice(0, 200) || 'Assistant response',
    steps: [{ kind: 'reply', markdown: rawText }],
  };
}

export class DefaultAssistantPlanner implements AssistantPlanner {
  constructor(
    private readonly getSnapshot: () => ConfigSnapshot,
    private readonly engines: EngineRegistry,
    private readonly ports: AssistantPlannerPorts,
  ) {}

  async resolveRuntimeConfig(opts?: {
    readonly workspaceId?: WorkspaceId;
    readonly engineOverride?: EngineId;
    readonly modelOverride?: string;
    readonly permissionOverride?: PermissionPolicy;
  }): Promise<Result<AssistantRuntimeConfig, StudioError>> {
    const snap = this.getSnapshot();
    const customOrchEntry = snap.agentsById.get(asAgentId('orchestrator'));
    const customOrch = customOrchEntry?.status === 'valid' ? customOrchEntry.config : undefined;
    const asst = snap.settings.assistant;

    let engine: EngineId | undefined =
      opts?.engineOverride ?? asst?.engine ?? customOrch?.engine ?? snap.settings.defaultEngine;
    if (!engine) {
      const listed = await this.engines.list(false).catch(() => []);
      const firstAvail = listed.find((e) => e.available && this.engines.get(e.id));
      engine = firstAvail?.id ?? VALID_ENGINE_IDS.find((id) => Boolean(this.engines.get(id))) ?? 'codex';
    }

    const driver = this.engines.get(engine);
    if (!driver) {
      return err(makeError('ENGINE_NOT_FOUND', `未注册执行引擎 "${engine}"`));
    }

    const explicitModel =
      opts?.modelOverride?.trim() ||
      (!opts?.engineOverride || opts.engineOverride === asst?.engine ? asst?.model?.trim() : undefined) ||
      (!opts?.engineOverride || opts.engineOverride === customOrch?.engine
        ? customOrch?.rawModel
        : undefined);

    const modelRes = resolveModelForEngine({
      engine,
      ...(explicitModel ? { explicitModel } : {}),
      settings: snap.settings,
    });
    if (!modelRes.ok) {
      return err(makeError(modelRes.error.code, modelRes.error.message));
    }

    const permission: PermissionPolicy = opts?.permissionOverride ??
      (asst?.permission ? { mode: asst.permission } : undefined) ??
      customOrch?.permission ?? { mode: 'auto' };

    return ok({
      name: asst?.name?.trim() || customOrch?.name || 'NaN 助理',
      engine,
      model: modelRes.resolved,
      permission,
      timeouts: customOrch?.timeouts ?? snap.settings.timeouts,
      studioAccess: asst?.studioAccess ??
        customOrch?.studioAccess ?? [
          'config.write:agents',
          'config.write:flows',
          'config.write:assets',
          'config.write:work-types',
        ],
    });
  }

  previewPrompt(ctx: Omit<AssistantContext, 'executeFormalTurn'>): AssistantPromptPreview {
    const snap = this.getSnapshot();
    const orchestratorEntry = snap.agentsById.get(asAgentId('orchestrator'));
    const orchestrator = orchestratorEntry?.status === 'valid' ? orchestratorEntry.config : undefined;
    const asst = snap.settings.assistant;
    const effectiveEngine = asst?.engine ?? orchestrator?.engine ?? snap.settings.defaultEngine;
    const workTypeId = ctx.workTypeId ?? 'code-feature';
    const workTypeEntry = snap.workTypesById.get(workTypeId);
    const workType = workTypeEntry?.status === 'valid' ? workTypeEntry.config : undefined;
    const mergedSettings = normalizeWorkExecutionSettings(
      workType?.defaultSettings ?? {
        isolation: 'parallel',
        lockPolicy: 'advisory',
        requiredLocks: [],
        landingMode: 'merge_local',
        gatePolicy: 'required',
        branchAssist: asst?.branchAssist ?? 'propose',
        joinAssist: asst?.joinAssist ?? 'propose',
        autoConfirmDrafts: false,
      },
      {
        ...(ctx.settings ?? {}),
        ...(ctx.branchAssist !== undefined ? { branchAssist: ctx.branchAssist } : {}),
        ...(ctx.joinAssist !== undefined ? { joinAssist: ctx.joinAssist } : {}),
      },
    );

    const runtimeSlots = buildAssistantRuntimeSlots(snap, ctx.scope);
    const facetSnapshot = buildAssistantFacetSnapshot({
      scope: ctx.scope,
      workTypeId,
      settings: mergedSettings,
      ...(workType?.defaultSettings ? { workTypeDefaultSettings: workType.defaultSettings } : {}),
      ...(ctx.leaseMounted !== undefined ? { leaseMounted: ctx.leaseMounted } : {}),
      ...(effectiveEngine !== undefined ? { engineId: effectiveEngine } : {}),
      ...(ctx.brief ? { brief: ctx.brief } : {}),
      ...(ctx.hasTimeline !== undefined ? { hasTimeline: ctx.hasTimeline } : {}),
      ...(ctx.hasDraftNodes !== undefined ? { hasDraftNodes: ctx.hasDraftNodes } : {}),
      ...(ctx.hasWaitNodes !== undefined ? { hasWaitNodes: ctx.hasWaitNodes } : {}),
      ...(ctx.nodesSummary ? { nodesSummary: ctx.nodesSummary } : {}),
      ...(ctx.anchorNode ? { anchorNode: ctx.anchorNode } : {}),
      extraSlots: {
        workspaceContext: runtimeSlots.workspaceContext,
        roster: runtimeSlots.roster,
      },
    });

    return assembleAssistantPrompt({
      caseId: ctx.caseId,
      workTypeId,
      ...(workType ? { workType } : {}),
      snapshot: facetSnapshot,
      configSnapshot: snap,
      ...(orchestrator ? { orchestrator } : {}),
      ...(ctx.treeOverride ? { treeOverride: ctx.treeOverride } : {}),
      ...(asst?.name ? { assistantName: asst.name } : {}),
      ...(asst?.persona ? { assistantPersona: asst.persona } : {}),
      ...((ctx.cwd ?? runtimeSlots.workspacePath)
        ? { workspacePath: ctx.cwd ?? runtimeSlots.workspacePath }
        : {}),
    });
  }

  async propose(ctx: AssistantContext, signal: AbortSignal): Promise<Result<AssistantPlan, StudioError>> {
    const snap = this.getSnapshot();
    const orchestratorEntry = snap.agentsById.get(asAgentId('orchestrator'));
    const customOrch = orchestratorEntry?.status === 'valid' ? orchestratorEntry.config : undefined;
    const cfgRes = await this.resolveRuntimeConfig({
      ...(ctx.scope.kind === 'workspace' ? { workspaceId: ctx.scope.workspaceId } : {}),
    });

    const qaAsset = snap.assetsByKind.prompts.get('orchestrator-qa');
    if (!cfgRes.ok) {
      return ok({
        summary: cfgRes.error.message,
        steps: [{ kind: 'reply', markdown: qaAsset?.content ?? cfgRes.error.message }],
      });
    }
    const cfg = cfgRes.value;
    const driver = this.engines.get(cfg.engine);
    if (!driver) {
      return ok({
        summary: `No driver for ${cfg.engine}`,
        steps: [{ kind: 'reply', markdown: qaAsset?.content ?? 'Platform Q&A asset missing.' }],
      });
    }

    const preview = this.previewPrompt(ctx);
    const systemPrompt = preview.systemPrompt;

    const cwd = ctx.cwd ?? this.ports.defaultCwd;
    const prompt = `Case ${ctx.caseId} prompt:\n${ctx.prompt}\nContext:\n${JSON.stringify(ctx.summarySnapshot ?? {})}`;
    const timeouts = {
      idleMs: cfg.timeouts.idleSec * 1000,
      hardMs: cfg.timeouts.hardSec !== null ? cfg.timeouts.hardSec * 1000 : null,
    };

    let outcome: TurnOutcome;
    if (ctx.executeFormalTurn) {
      outcome = await ctx.executeFormalTurn(
        {
          cwd,
          engine: cfg.engine,
          model: cfg.model,
          prompt,
          systemPrompt,
          ...(ctx.images && ctx.images.length > 0 ? { images: ctx.images } : {}),
          permission: cfg.permission,
          timeouts,
          studioAccess: cfg.studioAccess,
        },
        signal,
      );
    } else {
      outcome = await driver.runTurn(
        {
          runId: this.ports.ids.next('run'),
          turnId: this.ports.ids.next('turn'),
          cwd,
          model: cfg.model,
          prompt,
          systemPrompt,
          ...(ctx.images && ctx.images.length > 0 ? { images: ctx.images } : {}),
          session: { mode: 'new' },
          permission: cfg.permission,
          timeouts,
          ...(customOrch ? { agent: customOrch } : {}),
        },
        signal,
        { write: () => {} },
        { onSession: () => {} },
      );
    }

    if (outcome.kind === 'failed') {
      return ok({
        summary: outcome.error.message,
        steps: [{ kind: 'request_human', prompt: outcome.error.message }],
      });
    }
    if (outcome.kind === 'aborted') {
      return ok({ summary: 'Aborted', steps: [] });
    }

    return ok(
      parseAssistantPlan(outcome.finalText, {
        ...(ctx.branchAssist !== undefined ? { branchAssist: ctx.branchAssist } : {}),
        ...(ctx.joinAssist !== undefined ? { joinAssist: ctx.joinAssist } : {}),
        ...(ctx.topologyEditAssist !== undefined ? { topologyEditAssist: ctx.topologyEditAssist } : {}),
      }),
    );
  }
}
