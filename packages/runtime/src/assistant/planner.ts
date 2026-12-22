import { validateTaskFlow } from '@nan-studio/core';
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
  AssistantDecisionOption,
  AssistantDecisionQuestion,
  AssistantInteractionMode,
  AssistantPromptPreview,
  AssistantStep,
  AssistMode,
  CompileEnv,
  EngineId,
  EngineStatus,
  FlowDocument,
  PermissionPolicy,
  PlanProposal,
  Result,
  StudioError,
  WorkExecutionSettings,
  WorkspaceId,
} from '@nan-studio/protocol';
import {
  ASSISTANT_AGENT_ID,
  asAgentId,
  DEFAULT_WORK_EXECUTION_SETTINGS,
  err,
  makeError,
  ok,
  STUDIO_GUIDE_AGENT_ID,
} from '@nan-studio/protocol';
import {
  assembleAssistantPrompt,
  buildAssistantFacetSnapshot,
  buildAssistantRuntimeSlots,
  normalizeWorkExecutionSettings,
} from '../assets/assistant-prompt-assembler.js';
import type { ConfigSnapshot } from '../config/loader.js';
import { resolveModelForEngine, snapshotToCompileEnv, VALID_ENGINE_IDS } from '../config/loader.js';

export interface AssistantPlannerPorts {
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly defaultCwd: string;
}

const ALLOWED_STEP_KINDS = new Set<AssistantStep['kind']>([
  'reply',
  'draft_lite_flow',
  'spawn_work',
  'arm_wait',
  'propose_branch',
  'propose_branch_fork',
  'propose_branch_merge',
  'propose_lock_acquire',
  'propose_lock_release',
  'propose_join',
  'propose_patch_node',
  'propose_remove_node',
  'propose_fork_alternative',
  'suggest_land',
  'request_human',
]);

const PLAN_NODE_ALLOWED_STEP_KINDS = new Set<AssistantStep['kind']>([
  'propose_branch',
  'propose_branch_fork',
  'propose_branch_merge',
  'propose_lock_acquire',
  'propose_lock_release',
  'propose_join',
  'arm_wait',
  'reply',
  'request_human',
]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isValidDecisionOption(v: unknown): v is AssistantDecisionOption {
  if (!isRecord(v)) return false;
  if (typeof v['label'] !== 'string' || v['label'].trim().length === 0) return false;
  if (v['description'] !== undefined && typeof v['description'] !== 'string') return false;
  if (v['value'] !== undefined && typeof v['value'] !== 'string') return false;
  if (v['recommended'] !== undefined && typeof v['recommended'] !== 'boolean') return false;
  return true;
}

function isValidDecisionQuestion(v: unknown): v is AssistantDecisionQuestion {
  if (!isRecord(v)) return false;
  if (typeof v['id'] !== 'string' || v['id'].trim().length === 0) return false;
  if (typeof v['title'] !== 'string' || v['title'].trim().length === 0) return false;
  if (v['detail'] !== undefined && typeof v['detail'] !== 'string') return false;
  if (!Array.isArray(v['options']) || v['options'].length === 0) return false;
  return v['options'].every(isValidDecisionOption);
}

function isValidAssistantStep(step: unknown): step is AssistantStep {
  if (!isRecord(step) || typeof step['kind'] !== 'string') return false;
  if (!ALLOWED_STEP_KINDS.has(step['kind'] as AssistantStep['kind'])) return false;
  switch (step['kind']) {
    case 'reply':
      return typeof step['markdown'] === 'string';
    case 'propose_branch':
      return (
        typeof step['title'] === 'string' &&
        typeof step['goal'] === 'string' &&
        (step['nodeKind'] === undefined || step['nodeKind'] === 'work' || step['nodeKind'] === 'run') &&
        (step['tempId'] === undefined || typeof step['tempId'] === 'string') &&
        (step['parentNodeId'] === undefined || typeof step['parentNodeId'] === 'string')
      );
    case 'propose_branch_fork':
      return (
        (step['tempId'] === undefined || typeof step['tempId'] === 'string') &&
        (step['title'] === undefined || typeof step['title'] === 'string') &&
        (step['branchName'] === undefined || typeof step['branchName'] === 'string') &&
        (step['parentNodeId'] === undefined || typeof step['parentNodeId'] === 'string')
      );
    case 'propose_branch_merge':
      return (
        Array.isArray(step['dependsOn']) &&
        step['dependsOn'].every((d) => typeof d === 'string' && d.trim()) &&
        (step['tempId'] === undefined || typeof step['tempId'] === 'string') &&
        (step['title'] === undefined || typeof step['title'] === 'string') &&
        (step['targetBranch'] === undefined || typeof step['targetBranch'] === 'string')
      );
    case 'propose_lock_acquire':
      return (
        typeof step['title'] === 'string' &&
        Array.isArray(step['lockIds']) &&
        step['lockIds'].every((id) => typeof id === 'string') &&
        (step['tempId'] === undefined || typeof step['tempId'] === 'string') &&
        (step['parentNodeId'] === undefined || typeof step['parentNodeId'] === 'string')
      );
    case 'propose_lock_release':
      return (
        typeof step['title'] === 'string' &&
        (step['lockIds'] === undefined ||
          (Array.isArray(step['lockIds']) && step['lockIds'].every((id) => typeof id === 'string'))) &&
        (step['dependsOn'] === undefined ||
          (Array.isArray(step['dependsOn']) &&
            step['dependsOn'].every((d) => typeof d === 'string' && d.trim()) &&
            step['dependsOn'].every((id) => typeof id === 'string'))) &&
        (step['tempId'] === undefined || typeof step['tempId'] === 'string') &&
        (step['parentNodeId'] === undefined || typeof step['parentNodeId'] === 'string')
      );
    case 'propose_join':
      return typeof step['title'] === 'string' && Array.isArray(step['dependsOn']);
    case 'propose_patch_node':
      return typeof step['planNodeId'] === 'string';
    case 'propose_remove_node':
      return typeof step['planNodeId'] === 'string';
    case 'propose_fork_alternative':
      return typeof step['planNodeId'] === 'string' && typeof step['title'] === 'string';
    case 'spawn_work':
      return (
        typeof step['title'] === 'string' &&
        typeof step['goal'] === 'string' &&
        typeof step['workspaceId'] === 'string' &&
        isRecord(step['source'])
      );
    case 'arm_wait':
      return (
        isRecord(step['wait']) &&
        typeof step['wait']['label'] === 'string' &&
        (step['parentNodeId'] === undefined || typeof step['parentNodeId'] === 'string')
      );
    case 'request_human': {
      if (typeof step['prompt'] !== 'string') return false;
      if (step['options'] !== undefined) {
        if (!Array.isArray(step['options']) || !step['options'].every(isValidDecisionOption)) {
          return false;
        }
      }
      if (step['questions'] !== undefined) {
        if (!Array.isArray(step['questions']) || !step['questions'].every(isValidDecisionQuestion)) {
          return false;
        }
      }
      return true;
    }
    case 'suggest_land':
      return (
        (typeof step['leaseId'] === 'string' && step['leaseId'].trim().length > 0) ||
        (typeof step['planNodeId'] === 'string' && step['planNodeId'].trim().length > 0)
      );
    case 'draft_lite_flow':
      return (
        (step['layer'] === 'workspace' || step['layer'] === 'global') &&
        step['flowJson'] !== undefined &&
        typeof step['id'] === 'string'
      );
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

// Only repair unambiguous legacy aliases. Never infer a merge from a parent alone.
function normalizeStep(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  const { action, ...step } = raw;
  if (action !== undefined && step['kind'] !== undefined && action !== step['kind']) return null;
  step['kind'] ??= action;
  if (step['kind'] === 'propose_branch_merge' && step['sourceNodeId'] !== undefined) {
    if (
      typeof step['sourceNodeId'] !== 'string' ||
      !step['sourceNodeId'].trim() ||
      step['dependsOn'] !== undefined ||
      (step['parentNodeId'] !== undefined && step['parentNodeId'] !== step['sourceNodeId'])
    )
      return null;
    step['dependsOn'] = [step['sourceNodeId']];
    const { sourceNodeId: _s, parentNodeId: _p, ...merge } = step;
    return merge;
  }
  return step;
}

export function parsePlanProposal(
  rawText: string,
  opts?: {
    readonly branchAssist?: AssistMode;
    readonly joinAssist?: AssistMode;
    readonly topologyEditAssist?: AssistMode;
    readonly interactionMode?: AssistantInteractionMode;
    readonly anchorNodeId?: string;
    readonly templates?: CompileEnv['templates'];
  },
): PlanProposal {
  const anchorId = opts?.anchorNodeId?.trim() || undefined;
  const isPlanNode = opts?.interactionMode === 'plan_node' || Boolean(anchorId);
  const effectiveTopologyEditAssist: AssistMode = isPlanNode ? 'off' : (opts?.topologyEditAssist ?? 'off');

  for (const candidate of extractJsonCandidates(rawText)) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (!isRecord(parsed) || typeof parsed['summary'] !== 'string' || !Array.isArray(parsed['steps'])) {
        continue;
      }
      const downstreamTempIds = new Set<string>();
      const filteredSteps: AssistantStep[] = [];
      for (const item of parsed['steps']) {
        let rawStep = normalizeStep(item);
        if (
          isRecord(rawStep) &&
          rawStep['kind'] === 'propose_branch' &&
          rawStep['deriveFlow'] !== undefined
        ) {
          const { deriveFlow, ...rest } = rawStep;
          if (
            rest['inlineFlow'] !== undefined ||
            !isRecord(deriveFlow) ||
            typeof deriveFlow['base'] !== 'string'
          )
            continue;
          const base = opts?.templates?.[deriveFlow['base']] as FlowDocument | undefined;
          if (!base) continue;
          const nodes = deriveFlow['nodes'] ?? base.nodes;
          const edges = deriveFlow['edges'] ?? base.edges;
          if (!Array.isArray(nodes) || !Array.isArray(edges)) continue;
          const flow = {
            ...base,
            id: `${base.id}-local`,
            name: rest['title'],
            nodes: [...nodes],
            edges: [...edges],
          };
          if (deriveFlow['append'] !== undefined) {
            if (!Array.isArray(deriveFlow['append'])) continue;
            const end = flow.nodes.filter((n) => n.kind === 'end');
            const incoming = flow.edges.filter((e) => e.to === end[0]?.id);
            if (end.length !== 1 || incoming.length !== 1) continue;
            for (const task of deriveFlow['append']) {
              if (!isRecord(task) || task['kind'] !== 'task') throw new Error('仅支持追加任务');
              const edge = flow.edges.find((e) => e.to === end[0].id);
              flow.nodes.splice(flow.nodes.indexOf(end[0]), 0, task);
              flow.edges[flow.edges.indexOf(edge)] = { ...edge, to: task['id'] };
              flow.edges.push({ from: task['id'], to: end[0].id });
            }
          }
          rawStep = { ...rest, inlineFlow: flow };
        }
        if (!isValidAssistantStep(rawStep)) continue;
        let step: AssistantStep = rawStep;

        if (isPlanNode && !PLAN_NODE_ALLOWED_STEP_KINDS.has(step.kind)) {
          continue;
        }
        if (
          opts?.branchAssist === 'off' &&
          (step.kind === 'propose_branch' ||
            step.kind === 'propose_branch_fork' ||
            step.kind === 'spawn_work')
        ) {
          continue;
        }
        if (
          opts?.joinAssist === 'off' &&
          (step.kind === 'propose_join' || step.kind === 'propose_branch_merge')
        ) {
          continue;
        }
        if (
          effectiveTopologyEditAssist === 'off' &&
          (step.kind === 'propose_patch_node' ||
            step.kind === 'propose_remove_node' ||
            step.kind === 'propose_fork_alternative')
        ) {
          continue;
        }

        if (isPlanNode) {
          if (
            !anchorId &&
            (step.kind === 'propose_branch' ||
              step.kind === 'propose_branch_fork' ||
              step.kind === 'propose_branch_merge' ||
              step.kind === 'propose_join' ||
              step.kind === 'arm_wait')
          ) {
            continue;
          }
          if (anchorId) {
            if (step.kind === 'propose_branch' || step.kind === 'propose_branch_fork') {
              const rawParent = step.parentNodeId?.trim();
              if (rawParent && rawParent !== anchorId && !downstreamTempIds.has(rawParent)) {
                continue;
              }
              if (step.parentNodeId !== undefined && !rawParent) {
                const { parentNodeId: _drop, ...rest } = step;
                step = rest;
              }
              const trimmedTemp = step.tempId?.trim();
              if (trimmedTemp && trimmedTemp !== anchorId) {
                downstreamTempIds.add(trimmedTemp);
              }
            } else if (step.kind === 'arm_wait') {
              const rawParent = step.parentNodeId?.trim();
              if (rawParent && rawParent !== anchorId && !downstreamTempIds.has(rawParent)) {
                continue;
              }
              if (step.parentNodeId !== undefined && !rawParent) {
                const { parentNodeId: _drop, ...rest } = step;
                step = rest;
              }
            } else if (step.kind === 'propose_join' || step.kind === 'propose_branch_merge') {
              const deps = step.dependsOn.map((d) => d.trim()).filter(Boolean);
              if (deps.length === 0 || deps.some((d) => d !== anchorId && !downstreamTempIds.has(d))) {
                continue;
              }
              if (step.kind === 'propose_branch_merge') {
                const trimmedTemp = step.tempId?.trim();
                if (trimmedTemp && trimmedTemp !== anchorId) {
                  downstreamTempIds.add(trimmedTemp);
                }
              }
            }
          }
        }

        filteredSteps.push(step);
      }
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

interface SessionContextDigest {
  readonly policySummary: string;
  readonly nodesSummaryText: string;
}

export class DefaultAssistantPlanner implements AssistantPlanner {
  private cachedEngines: readonly EngineStatus[] | undefined;
  private readonly lastSessionDigestByKey = new Map<string, SessionContextDigest>();

  constructor(
    private readonly getSnapshot: (workspaceId?: WorkspaceId) => ConfigSnapshot,
    private readonly engines: EngineRegistry,
    private readonly ports: AssistantPlannerPorts,
  ) {}

  private resolveInteractionMode(ctx: Omit<AssistantContext, 'executeFormalTurn'>): AssistantInteractionMode {
    if (ctx.interactionMode) return ctx.interactionMode;
    const isSubNode = Boolean(
      ctx.anchorNode &&
        ctx.anchorNode.kind !== 'root' &&
        (!ctx.rootNodeId || ctx.anchorNode.id !== ctx.rootNodeId),
    );
    return isSubNode ? 'plan_node' : 'plan_root';
  }

  private resolveMergedSettings(
    ctx: Omit<AssistantContext, 'executeFormalTurn'>,
    snap: ConfigSnapshot,
  ): { readonly workTypeId: string; readonly mergedSettings: WorkExecutionSettings } {
    const asst = snap.settings.assistant;
    const workTypeId = ctx.workTypeId ?? 'code-feature';
    const workTypeEntry = snap.workTypesById.get(workTypeId);
    const workType = workTypeEntry?.status === 'valid' ? workTypeEntry.config : undefined;
    const baseDefaults: WorkExecutionSettings = workType?.defaultSettings ?? {
      ...DEFAULT_WORK_EXECUTION_SETTINGS,
      branchAssist: asst?.branchAssist ?? DEFAULT_WORK_EXECUTION_SETTINGS.branchAssist,
      joinAssist: asst?.joinAssist ?? DEFAULT_WORK_EXECUTION_SETTINGS.joinAssist,
    };
    const applyGlobalAssistFallback =
      !workType || (ctx.workTypeId === undefined && workTypeId === 'code-feature');
    const mergedSettings = normalizeWorkExecutionSettings(baseDefaults, {
      ...(applyGlobalAssistFallback && asst?.branchAssist !== undefined
        ? { branchAssist: asst.branchAssist }
        : {}),
      ...(applyGlobalAssistFallback && asst?.joinAssist !== undefined ? { joinAssist: asst.joinAssist } : {}),
      ...(ctx.settings ?? {}),
      ...(ctx.branchAssist !== undefined ? { branchAssist: ctx.branchAssist } : {}),
      ...(ctx.joinAssist !== undefined ? { joinAssist: ctx.joinAssist } : {}),
      ...(ctx.topologyEditAssist !== undefined ? { topologyEditAssist: ctx.topologyEditAssist } : {}),
    });
    return { workTypeId, mergedSettings };
  }

  private buildSessionDigest(
    ctx: AssistantContext,
    interactionMode: AssistantInteractionMode,
    workTypeId: string,
    settings: WorkExecutionSettings,
  ): SessionContextDigest {
    if (interactionMode === 'plan_node' && ctx.anchorNode) {
      const n = ctx.anchorNode;
      const policySummary =
        `status=${n.draft ? 'draft' : n.status}${n.stepProgress ? ` (${n.stepProgress})` : ''}` +
        ` | branchAssist=${settings.branchAssist} | joinAssist=${settings.joinAssist}`;
      const nodeDetails: string[] = [];
      if (n.goal?.trim()) nodeDetails.push(`本节点目标：${n.goal.trim()}`);
      if (n.mergeStatus && n.mergeStatus !== 'idle') {
        nodeDetails.push(`自动合入规划分支状态：${n.mergeStatus}`);
      }
      if (n.mergeConflictFiles && n.mergeConflictFiles.length > 0) {
        nodeDetails.push(`冲突文件：${n.mergeConflictFiles.join(', ')}`);
      }
      if (ctx.gitContext) {
        const gc = ctx.gitContext;
        nodeDetails.push(
          `分支上下文：current=${gc.currentBranch ?? '-'} | plan=${gc.planBranch ?? '-'} | target=${gc.targetBranch ?? '-'} | mode=${gc.executionMode ?? 'inherit'}`,
        );
      }
      return {
        policySummary,
        nodesSummaryText: nodeDetails.join('\n'),
      };
    }

    const autoMerge = settings.autoMergeToParentBranch ?? true;
    const policySummary =
      `workType=${workTypeId} | isolation=${settings.isolation}` +
      (settings.isolation === 'parallel' ? `(autoMerge=${autoMerge})` : '') +
      ` | lock=${settings.lockPolicy}${settings.requiredLocks.length > 0 ? `(${settings.requiredLocks.join(',')})` : ''}` +
      ` | gate=${settings.gatePolicy} | branchAssist=${settings.branchAssist}`;
    const nonRoot = (ctx.nodesSummary ?? []).filter((n) => n.kind !== 'root');
    const nodesSummaryText =
      nonRoot.length === 0
        ? '（尚无子工作节点）'
        : nonRoot
            .map((n) => {
              const mergePart =
                n.mergeStatus && n.mergeStatus !== 'idle' ? ` (合入状态:${n.mergeStatus})` : '';
              return `- id=${n.id} | [${n.kind}] ${n.title} | ${n.draft ? 'draft' : n.status}${mergePart}`;
            })
            .join('\n');
    return { policySummary, nodesSummaryText };
  }

  private buildDrivePromptForTurn(
    ctx: AssistantContext,
    interactionMode: AssistantInteractionMode,
    workTypeId: string,
    settings: WorkExecutionSettings,
  ): string {
    const isSubNode = interactionMode === 'plan_node' && ctx.anchorNode;
    const sessionKey =
      ctx.sessionKey ??
      (isSubNode ? `assistant_${ctx.planId}_${ctx.anchorNode!.id}` : `assistant_${ctx.planId}`);
    const currentDigest = this.buildSessionDigest(ctx, interactionMode, workTypeId, settings);
    const prevDigest = this.lastSessionDigestByKey.get(sessionKey);
    this.lastSessionDigestByKey.set(sessionKey, currentDigest);

    // First turn of a session: initial context is already in systemPrompt — send pure user prompt
    if (!ctx.isContinuation) {
      return ctx.prompt;
    }

    // Continuation turn: if nothing changed since last turn in this session, inject 0 extra chars
    if (
      prevDigest &&
      prevDigest.policySummary === currentDigest.policySummary &&
      prevDigest.nodesSummaryText === currentDigest.nodesSummaryText
    ) {
      return ctx.prompt;
    }

    const deltaLines: string[] = [
      interactionMode === 'plan_node' ? '[当前节点最新状态更新]' : '[画布最新状态更新]',
    ];
    if (!prevDigest || prevDigest.policySummary !== currentDigest.policySummary) {
      deltaLines.push(`最新策略/状态：${currentDigest.policySummary}（若与前序轮次不同，以本轮为准）`);
    }
    if (
      currentDigest.nodesSummaryText &&
      (!prevDigest || prevDigest.nodesSummaryText !== currentDigest.nodesSummaryText)
    ) {
      deltaLines.push(currentDigest.nodesSummaryText);
    }
    return `${deltaLines.join('\n')}\n---\n${ctx.prompt}`;
  }

  async resolveRuntimeConfig(opts?: {
    readonly workspaceId?: WorkspaceId;
    readonly engineOverride?: EngineId;
    readonly modelOverride?: string;
    readonly permissionOverride?: PermissionPolicy;
  }): Promise<Result<AssistantRuntimeConfig, StudioError>> {
    const snap = this.getSnapshot(opts?.workspaceId);
    const customOrchEntry = snap.agentsById.get(asAgentId('orchestrator'));
    const customOrch = customOrchEntry?.status === 'valid' ? customOrchEntry.config : undefined;
    const asst = snap.settings.assistant;

    let engine: EngineId | undefined =
      opts?.engineOverride ?? asst?.engine ?? customOrch?.engine ?? snap.settings.defaultEngine;
    const listed = await this.engines.list(false).catch(() => []);
    if (listed.length > 0) {
      this.cachedEngines = listed;
    }
    if (!engine) {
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

    // Assistant (__assistant__) is strictly a read-only coordinator/dispatcher across all entrypoints:
    // it never modifies workspace files or .ns configs directly.
    const permission: PermissionPolicy = { mode: 'read_only' };

    return ok({
      name: asst?.name?.trim() || customOrch?.name || '统筹助理',
      engine,
      model: modelRes.resolved,
      permission,
      timeouts: customOrch?.timeouts ?? snap.settings.timeouts,
      studioAccess: [],
    });
  }

  previewPrompt(ctx: Omit<AssistantContext, 'executeFormalTurn'>): AssistantPromptPreview {
    const snap = this.getSnapshot(ctx.scope.kind === 'workspace' ? ctx.scope.workspaceId : undefined);
    const orchestratorEntry = snap.agentsById.get(asAgentId('orchestrator'));
    const orchestrator = orchestratorEntry?.status === 'valid' ? orchestratorEntry.config : undefined;
    const asst = snap.settings.assistant;
    const effectiveEngine = asst?.engine ?? orchestrator?.engine ?? snap.settings.defaultEngine;
    const interactionMode = this.resolveInteractionMode(ctx);
    const { workTypeId, mergedSettings } = this.resolveMergedSettings(ctx, snap);
    const workTypeEntry = snap.workTypesById.get(workTypeId);
    const workType =
      interactionMode === 'plan_root' && workTypeEntry?.status === 'valid' ? workTypeEntry.config : undefined;

    const knownEngines = this.engines.listCached?.() ?? this.cachedEngines;
    const runtimeSlots = buildAssistantRuntimeSlots(
      snap,
      ctx.scope,
      knownEngines && knownEngines.length > 0 ? knownEngines : this.cachedEngines,
      {
        interactionMode,
        branchAssist: mergedSettings.branchAssist,
        ...(ctx.cwd ? { cwd: ctx.cwd } : {}),
      },
    );
    const facetSnapshot = buildAssistantFacetSnapshot({
      scope: ctx.scope,
      interactionMode,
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
      ...(ctx.gitContext ? { gitContext: ctx.gitContext } : {}),
      extraSlots: {
        workspaceContext: runtimeSlots.workspaceContext,
        roster: runtimeSlots.roster,
      },
    });

    return assembleAssistantPrompt({
      planId: ctx.planId,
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

  async propose(ctx: AssistantContext, signal: AbortSignal): Promise<Result<PlanProposal, StudioError>> {
    const snap = this.getSnapshot(ctx.scope.kind === 'workspace' ? ctx.scope.workspaceId : undefined);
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

    const interactionMode = this.resolveInteractionMode(ctx);
    const { workTypeId, mergedSettings } = this.resolveMergedSettings(ctx, snap);
    const preview = this.previewPrompt({ ...ctx, interactionMode });
    const systemPrompt = preview.systemPrompt;

    const cwd = ctx.cwd ?? this.ports.defaultCwd;
    const originalPrompt = this.buildDrivePromptForTurn(ctx, interactionMode, workTypeId, mergedSettings);
    const timeouts = {
      idleMs: cfg.timeouts.idleSec * 1000,
      hardMs: cfg.timeouts.hardSec !== null ? cfg.timeouts.hardSec * 1000 : null,
    };

    // Plan canvas assistant conversations (plan_root & plan_node) are strictly read-only advisors/planners:
    // code modifications must ONLY execute inside confirmed Work branches, never directly from the chat bubble.
    const planReadOnlyPermission: PermissionPolicy = { mode: 'read_only' };

    let prompt = originalPrompt;
    for (let attempt = 0; ; attempt++) {
      let outcome: TurnOutcome;
      if (ctx.executeFormalTurn) {
        outcome = await ctx.executeFormalTurn(
          {
            cwd,
            engine: cfg.engine,
            model: cfg.model,
            prompt,
            displayPrompt: attempt ? `正在纠正规划（第${attempt}次）` : ctx.prompt,
            systemPrompt,
            ...(ctx.images && ctx.images.length > 0 ? { images: ctx.images } : {}),
            permission: planReadOnlyPermission,
            timeouts,
            studioAccess: [],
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
            permission: planReadOnlyPermission,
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

      const isPlanNode = interactionMode === 'plan_node';
      const env = snapshotToCompileEnv(
        snap,
        ctx.scope.kind === 'workspace' ? ctx.scope.workspaceId : undefined,
      );
      const parsed = parsePlanProposal(outcome.finalText, {
        templates: env.templates,
        branchAssist: mergedSettings.branchAssist,
        joinAssist: mergedSettings.joinAssist,
        topologyEditAssist: isPlanNode ? 'off' : (mergedSettings.topologyEditAssist ?? 'off'),
        interactionMode,
        ...(isPlanNode && ctx.anchorNode ? { anchorNodeId: ctx.anchorNode.id } : {}),
      });

      if (interactionMode !== 'chat') {
        const issue =
          checkProposal(outcome.finalText, parsed, () => env, ctx) ??
          (attempt > 0 && !/"steps"\s*:/.test(outcome.finalText) ? '纠正回复缺少完整提案' : undefined);
        if (issue) {
          if (attempt >= 2 || signal.aborted)
            return ok({
              summary: '规划生成失败',
              validationError: issue,
              steps: [
                {
                  kind: 'reply',
                  markdown:
                    '规划生成失败，未创建任何节点。' +
                    issue +
                    '。请在本会话重新生成。\n\n原始回复\n\n' +
                    outcome.finalText,
                },
              ],
            });
          prompt =
            originalPrompt +
            '\n上次规划校验失败：' +
            issue +
            '。请重新生成完整的单个 JSON 提案，步骤用 kind，合回用 dependsOn。上次输出：' +
            outcome.finalText.slice(0, 12000);
          continue;
        }
      }
      if (parsed.steps.some((s) => s.kind === 'propose_branch')) {
        const hasWorkerAgent = snap.agents.some(
          (a) => a.status === 'valid' && a.id !== STUDIO_GUIDE_AGENT_ID,
        );
        const hasValidFlow = snap.flows.some((f) => f.status === 'valid');
        if (!hasWorkerAgent && !hasValidFlow) {
          const keptReplies = parsed.steps
            .filter((s): s is Extract<AssistantStep, { readonly kind: 'reply' }> => s.kind === 'reply')
            .map((s) => s.markdown.trim())
            .filter(Boolean);
          const guideNotice =
            '⚠️ 当前工作区尚未配置业务执行智能体或轻度流（统筹助理仅负责只读规划，内置 `studio-guide` 仅负责配置与答疑，均不直接下场修改业务代码）。\n\n请先从「新建任务」进入「单聊」，选择内置智能体 **Studio 配置与答疑（`studio-guide`）** 为当前工作区创建开发智能体，再来规划图拆分支派活。';
          return ok({
            summary: '需先创建工作区执行智能体后再拆分支派活',
            steps: [
              {
                kind: 'reply',
                markdown:
                  keptReplies.length > 0 ? `${guideNotice}\n\n---\n${keptReplies.join('\n\n')}` : guideNotice,
              },
            ],
          });
        }

        const sanitizedSteps = parsed.steps.map((s) => {
          if (
            s.kind === 'propose_branch' &&
            (s.agentId === ASSISTANT_AGENT_ID || s.agentId === STUDIO_GUIDE_AGENT_ID)
          ) {
            const { agentId: _dropped, ...rest } = s;
            return rest;
          }
          return s;
        });
        return ok({ ...parsed, steps: sanitizedSteps });
      }

      return ok(parsed);
    }
  }
}

export function checkProposal(
  text: string,
  proposal: PlanProposal,
  env: () => CompileEnv,
  ctx?: AssistantContext,
): string | undefined {
  if (
    !/"steps"\s*:/.test(text) ||
    (!/"summary"\s*:/.test(text) && !/"(?:kind|action)"\s*:\s*"propose_/.test(text))
  )
    return;
  for (const candidate of extractJsonCandidates(text)) {
    let data: unknown;
    try {
      data = JSON.parse(candidate);
    } catch {
      continue;
    }
    if (!isRecord(data) || !Array.isArray(data['steps']) || typeof data['summary'] !== 'string') continue;
    if (!data['steps'].length) return '步骤为空';
    const ids = new Set<string>();
    const known = new Set(ctx?.nodesSummary?.map((n) => n.id) ?? []);
    if (ctx?.rootNodeId) known.add(ctx.rootNodeId);
    if (ctx?.anchorNode) known.add(ctx.anchorNode.id);
    for (const [i, item] of data['steps'].entries()) {
      const s = normalizeStep(item);
      const prefix = `第${i + 1}步：`;
      if (isRecord(s) && s['deriveFlow'] !== undefined && proposal.steps[i]?.kind === 'reply')
        return `${prefix}无法派生临时流程`;
      if (!isValidAssistantStep(s)) return `${prefix}请检查 kind、必填字段和合回依赖`;
      if (
        s.kind === 'propose_branch' &&
        s.workspaceId &&
        ctx?.scope.kind === 'workspace' &&
        s.workspaceId !== ctx.scope.workspaceId
      )
        return `${prefix}工作区超出当前范围`;
      if (
        s.kind === 'propose_branch' &&
        s.flowId &&
        (!Object.hasOwn(env().templates ?? {}, s.flowId) || s.nodeKind === 'run')
      )
        return `${prefix}轻度流不可用，请核对名册`;
      const deps =
        s.kind === 'propose_branch_merge' || s.kind === 'propose_join'
          ? s.dependsOn
          : 'parentNodeId' in s && s.parentNodeId
            ? [s.parentNodeId]
            : [];
      if ((s.kind === 'propose_branch_merge' || s.kind === 'propose_join') && !deps.length)
        return `${prefix}缺少依赖`;
      if (ctx?.nodesSummary && deps.some((id) => typeof id !== 'string' || (!known.has(id) && !ids.has(id))))
        return `${prefix}依赖不存在或尚未创建`;
      if ('tempId' in s && s.tempId !== undefined) {
        if (!s.tempId.trim() || s.tempId !== s.tempId.trim() || known.has(s.tempId))
          return `${prefix}无效的临时编号`;
        if (ids.has(s.tempId.trim())) return `${prefix}临时编号重复`;
        ids.add(s.tempId.trim());
      }
      const applied = proposal.steps[i];
      if (applied?.kind === 'propose_branch' && applied.inlineFlow !== undefined) {
        const s = applied;
        if (s.nodeKind === 'run' || s.agentId || s.flowId || s.workspaceId || s.nodeId)
          return `${prefix}临时流程只能单独绑定本地工作节点`;
        const reason = validateTaskFlow(applied.inlineFlow, env());
        if (reason) return prefix + reason;
      }
    }
    if (proposal.steps.length !== data['steps'].length) return '包含越界依赖、被禁用或无法识别的步骤';
    return;
  }
  return '提案 JSON 格式不完整';
}
