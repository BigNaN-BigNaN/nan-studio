import type {
  AssistantIntent,
  AssistantStep,
  CanvasRect,
  MaterialBatchId,
  MaterialDraft,
  MaterialDraftId,
  PendingMaterialBatch,
  PlanId,
  PlanNode,
  PlanNodeId,
  PlanNodeSourceRefs,
  PlanState,
  ProposalValidationIssue,
  ResolveMaterialDraftCommand,
  Result,
  RunId,
  StudioError,
} from '@nan-studio/protocol';
import { err, makeAssistantNodeRunId, makeError, ok } from '@nan-studio/protocol';

export function buildDeterministicMaterialId(batchId: MaterialBatchId, draftId: MaterialDraftId): string {
  return `mat_${batchId}_${draftId}`;
}

export function canonicalMaterialConfirmDigestInput(
  planId: PlanId,
  cmd: Extract<ResolveMaterialDraftCommand, { readonly action: 'confirm' }>,
): string {
  return JSON.stringify({
    planId,
    batchId: cmd.batchId,
    anchorNodeId: cmd.anchorNodeId ?? null,
    items: cmd.items.map((item) => ({
      draftId: item.draftId,
      title: item.title.trim(),
      rect: {
        x: item.rect.x,
        y: item.rect.y,
        width: item.rect.width,
        height: item.rect.height,
      },
    })),
  });
}

/**
 * Validate material draft proposal steps atomically before any step executes.
 * Enforces whole-batch mutual exclusion between `draft_materials` and execution/topology/question steps,
 * and ensures explicit `material` / `task` intent boundaries cannot be violated.
 */
export function validateMaterialDraftProposalSteps(
  steps: readonly AssistantStep[],
  intent?: AssistantIntent,
): readonly ProposalValidationIssue[] {
  const issues: ProposalValidationIssue[] = [];
  const materialStepIndices: number[] = [];

  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i]!;
    if (step.kind === 'draft_materials') {
      materialStepIndices.push(i);
    }
    if (
      intent === 'material' &&
      step.kind !== 'draft_materials' &&
      step.kind !== 'reply' &&
      step.kind !== 'request_human'
    ) {
      issues.push({
        stepIndex: i,
        field: 'kind',
        reason: '已明确「生成素材」意图，禁止包含规划任务或执行步骤',
      });
    }
    if (intent === 'task' && step.kind === 'draft_materials') {
      issues.push({
        stepIndex: i,
        field: 'kind',
        reason: '已明确「规划任务」意图，禁止包含素材草稿步骤 draft_materials',
      });
    }
  }

  if (materialStepIndices.length > 1) {
    for (let k = 1; k < materialStepIndices.length; k += 1) {
      issues.push({
        stepIndex: materialStepIndices[k]!,
        field: 'kind',
        reason: '单次提案最多只能包含 1 个 draft_materials 步骤',
      });
    }
  }

  if (materialStepIndices.length > 0) {
    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i]!;
      if (step.kind !== 'draft_materials' && step.kind !== 'reply') {
        issues.push({
          stepIndex: i,
          field: 'kind',
          reason: 'draft_materials 仅可单独出现或与 reply 组合，禁止与执行、拓扑或追问步骤混合',
        });
      }
    }

    for (const idx of materialStepIndices) {
      const step = steps[idx] as Extract<AssistantStep, { readonly kind: 'draft_materials' }>;
      if (!Array.isArray(step.items) || step.items.length === 0) {
        issues.push({
          stepIndex: idx,
          field: 'items',
          reason: 'draft_materials.items 必须为非空数组',
        });
        continue;
      }
      for (let j = 0; j < step.items.length; j += 1) {
        const item = step.items[j];
        if (!item || typeof item.title !== 'string' || !item.title.trim()) {
          issues.push({
            stepIndex: idx,
            field: `items[${j}].title`,
            reason: '素材草稿标题不能为空',
          });
        }
        if (!item || typeof item.text !== 'string' || !item.text.trim()) {
          issues.push({
            stepIndex: idx,
            field: `items[${j}].text`,
            reason: '素材草稿正文不能为空',
          });
        }
      }
    }
  }

  return issues;
}

export function resolveMaterialBatchSourceRefs(opts: {
  readonly state: PlanState;
  readonly scopeRunId: RunId;
  readonly anchorNode?: PlanNode;
  readonly explicitSourceRefs?: PlanNodeSourceRefs;
}): PlanNodeSourceRefs {
  if (opts.explicitSourceRefs !== undefined) {
    const validNodeSet = new Set(opts.state.nodes.map((n) => n.id));
    const nodeIds: PlanNodeId[] = [];
    const seenNodes = new Set<string>();
    for (const nid of opts.explicitSourceRefs.nodeIds) {
      if (validNodeSet.has(nid) && !seenNodes.has(nid)) {
        seenNodes.add(nid);
        nodeIds.push(nid);
      }
    }
    const materialIds: string[] = [];
    const seenMaterials = new Set<string>();
    for (const mid of opts.explicitSourceRefs.materialIds) {
      const trimmed = mid.trim();
      if (trimmed && !seenMaterials.has(trimmed)) {
        seenMaterials.add(trimmed);
        materialIds.push(trimmed);
      }
    }
    return { nodeIds, materialIds };
  }

  const existingBatch = opts.state.pendingMaterialDrafts?.find((b) => b.scopeRunId === opts.scopeRunId);
  if (existingBatch) {
    return existingBatch.sourceRefs;
  }

  if (opts.anchorNode && opts.anchorNode.kind !== 'root') {
    return { nodeIds: [opts.anchorNode.id], materialIds: [] };
  }

  return { nodeIds: [], materialIds: [] };
}

export interface ValidatedMaterialConfirmItem {
  readonly draft: MaterialDraft;
  readonly materialId: string;
  readonly title: string;
  readonly rect: CanvasRect;
}

export function validateResolveMaterialDraftCommand(
  state: PlanState,
  cmd: ResolveMaterialDraftCommand,
): Result<
  {
    readonly batch: PendingMaterialBatch;
    readonly resolvedItems: readonly ValidatedMaterialConfirmItem[];
  },
  StudioError
> {
  const root = state.nodes.find((n) => n.kind === 'root');
  if (cmd.anchorNodeId !== undefined && !state.nodes.some((n) => n.id === cmd.anchorNodeId)) {
    return err(makeError('PLAN_NODE_NOT_FOUND', `Anchor plan node "${cmd.anchorNodeId}" not found`));
  }

  const batch = (state.pendingMaterialDrafts ?? []).find((b) => b.batchId === cmd.batchId);
  if (!batch) {
    return err(
      makeError('INVALID_STATE_TRANSITION', `素材草稿批次 "${cmd.batchId}" 不存在或已过期`, {
        reason: 'batch_not_found',
      }),
    );
  }

  const cmdScopeRunId = makeAssistantNodeRunId(state.id, cmd.anchorNodeId, root?.id);
  if (batch.scopeRunId !== cmdScopeRunId) {
    return err(
      makeError('INVALID_STATE_TRANSITION', '素材草稿批次与当前会话不匹配', {
        reason: 'scope_mismatch',
      }),
    );
  }

  if (cmd.action === 'dismiss') {
    return ok({ batch, resolvedItems: [] });
  }

  if (!Number.isInteger(cmd.expectedSidecarRevision) || cmd.expectedSidecarRevision < 0) {
    return err(
      makeError('INVALID_COMMAND_PAYLOAD', '侧车版本号必须为非负整数', {
        reason: 'invalid_revision',
      }),
    );
  }

  if (!Array.isArray(cmd.items) || cmd.items.length === 0) {
    return err(
      makeError('INVALID_COMMAND_PAYLOAD', '至少选择 1 份素材草稿才能创建到画布', {
        reason: 'empty_selection',
      }),
    );
  }

  const draftById = new Map(batch.drafts.map((d) => [d.draftId, d]));
  const seenDraftIds = new Set<string>();
  const resolvedItems: ValidatedMaterialConfirmItem[] = [];

  for (const item of cmd.items) {
    if (!item || typeof item.draftId !== 'string' || !item.draftId.trim()) {
      return err(
        makeError('INVALID_COMMAND_PAYLOAD', '素材草稿条目缺少有效 draftId', {
          reason: 'invalid_draft_id',
        }),
      );
    }
    if (seenDraftIds.has(item.draftId)) {
      return err(
        makeError('INVALID_COMMAND_PAYLOAD', `存在重复的素材草稿条目 "${item.draftId}"`, {
          reason: 'duplicate_draft',
        }),
      );
    }
    seenDraftIds.add(item.draftId);

    const draft = draftById.get(item.draftId);
    if (!draft) {
      return err(
        makeError('INVALID_COMMAND_PAYLOAD', `素材草稿 "${item.draftId}" 不属于当前批次`, {
          reason: 'invalid_draft_id',
        }),
      );
    }

    if (typeof item.title !== 'string' || !item.title.trim()) {
      return err(
        makeError('INVALID_COMMAND_PAYLOAD', '素材标题不能为空', {
          reason: 'empty_title',
          draftId: item.draftId,
        }),
      );
    }

    const r = item.rect;
    if (
      !r ||
      !Number.isFinite(r.x) ||
      !Number.isFinite(r.y) ||
      !Number.isFinite(r.width) ||
      r.width <= 0 ||
      !Number.isFinite(r.height) ||
      r.height <= 0
    ) {
      return err(
        makeError('INVALID_COMMAND_PAYLOAD', `素材 "${item.title.trim()}" 位置或尺寸无效`, {
          reason: 'invalid_rect',
          draftId: item.draftId,
        }),
      );
    }

    resolvedItems.push({
      draft,
      materialId: buildDeterministicMaterialId(batch.batchId, draft.draftId),
      title: item.title.trim(),
      rect: { x: r.x, y: r.y, width: r.width, height: r.height },
    });
  }

  return ok({ batch, resolvedItems });
}
