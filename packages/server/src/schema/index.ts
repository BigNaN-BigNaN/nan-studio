import {
  type AnyCommand,
  asCanvasGroupId,
  asLeaseId,
  asNodeId,
  asPlanId,
  asPlanNodeId,
  asRunId,
  asTurnId,
  asWorkId,
  asWorkspaceId,
  CANVAS_MAX_ZOOM,
  CANVAS_MIN_ZOOM,
  type CanvasAnnotationRegion,
  type CanvasCardDisplayState,
  type CanvasGroupDisplayState,
  type CanvasInkStroke,
  type CanvasMaterialSnapshot,
  type CanvasMaterialSource,
  type CanvasWorkBoxOverride,
  type ConfigKind,
  type DiffSide,
  type DiffSummaryFile,
  type ExtractMaterialRequest,
  type FederatedCommand,
  isCanvasDisplayKeyValid,
  isCanvasTurnEditedBodyValid,
  isPlanNodeSourceRefsValid,
  isRecoveryPolicy,
  type PlanCanvasSidecarState,
  type PlanNodeSourceRefs,
  type WsClientFrame,
} from '@nan-studio/protocol';
import { z } from 'zod';

/**
 * Compile-time type parity check (Doc 09 / AC-G8).
 * Fails `tsc -b` if a Zod schema drifts from its `@nan-studio/protocol` contract.
 */
export type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
export function assertTypeEqual<T extends true>(): void {
  void (undefined as unknown as T);
}

const jsonValueSchema: z.ZodType<import('@nan-studio/protocol').JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema).readonly(),
    z.record(z.string(), jsonValueSchema).readonly(),
  ]),
);

export const blobRefSchema = z
  .object({
    sha256: z.string().min(1),
    size: z.number().int().nonnegative(),
    mime: z.string().min(1),
  })
  .readonly();

export const attachmentSchema = z
  .object({
    blob: blobRefSchema,
    name: z.string().optional(),
  })
  .readonly();

const plannerInputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('manual'), supplement: z.string().optional() }).strict(),
  z
    .object({
      kind: z.literal('conversation'),
      sourceNodeId: z.string().trim().min(1),
      turnId: z.string().trim().min(1),
      supplement: z.string().optional(),
    })
    .strict(),
]);

export const wsClientFrameSchema = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('sub'),
    id: z.string().min(1),
    topic: z.string().min(1),
    from: z.number().int().nonnegative().optional(),
  }),
  z.object({ t: z.literal('unsub'), id: z.string().min(1) }),
  z.object({ t: z.literal('ping') }),
]) as unknown as z.ZodType<WsClientFrame>;

export const commandEnvelopeSchema = z
  .object({
    command: z.custom<AnyCommand>(
      (val) =>
        typeof val === 'object' && val !== null && typeof (val as { type?: unknown }).type === 'string',
      'Command must have a string type',
    ),
  })
  .readonly();

export const selectionDecisionSchema = z
  .object({
    questionId: z.string().trim().min(1),
    intent: z.enum(['reference', 'join']),
  })
  .readonly();

export const modelConfigSchema = z
  .object({
    model: z.string().trim().min(1).optional(),
    reasoningEffort: z.string().trim().min(1).optional(),
    fast: z.enum(['inherit', 'on', 'off']).optional(),
    contextWindow: z.number().int().positive().safe().optional(),
    autoCompact: z
      .discriminatedUnion('kind', [
        z.object({ kind: z.literal('auto') }).strict(),
        z.object({ kind: z.literal('tokens'), tokens: z.number().int().positive().safe() }).strict(),
      ])
      .optional(),
  })
  .strict();
export const modelPreviewSchema = z
  .object({
    previewLayer: z.enum(['engine', 'global', 'reference']).optional(),
    engine: z.enum(['agy', 'cursor', 'codebuddy', 'codex', 'native']),
    workspaceId: z.string().min(1).optional(),
    agentRef: z.string().min(1).optional(),
    nodeOverride: modelConfigSchema.optional(),
    modelConfig: modelConfigSchema.optional(),
  })
  .strict();
export const dispatchCommandSchema = z
  .object({
    type: z.enum([
      'work.create',
      'work.start',
      'node.approve',
      'node.reject',
      'node.retry',
      'node.rerun',
      'node.cowork_signoff',
      'work.stage_append',
      'blackboard.patch',
      'work.cancel',
      'work.update_meta',
      'run.create',
      'run.send',
      'run.abort',
      'run.close',
      'run.handoff',
      'run.update_meta',
      'permission.decide',
      'lease.mount',
      'lease.sync',
      'lease.commit',
      'lease.set_target_branch',
      'lease.land',
      'lease.continue_landing',
      'lease.abort_landing',

      'lease.release',
      'plan.create',
      'plan.branch_add',
      'plan.branch_patch',
      'plan.edge_add',
      'plan.edge_remove',
      'plan.completed_node_delete',
      'plan.subgraph_redraft',
      'plan.node_retry',
      'plan.recovery_reset',
      'plan.recovery_cancel',
      'plan.recovery_dismiss',
      'plan.repair_confirm',
      'plan.branch_confirm',
      'plan.branch_remove',
      'plan.branch_fork_alternative',
      'plan.proposal_resolve',
      'plan.flow_draft_resolve',
      'plan.material_draft_resolve',
      'plan.join_add',
      'plan.join_patch',
      'plan.join_remove',
      'plan.wait_feed',

      'plan.set_isolation',
      'plan.set_assist',
      'plan.set_settings',
      'plan.ask_next',
      'plan.claim_handoff',
      'plan.pause',
      'plan.resume',
      'plan.close',
      'plan.update_meta',
      'plan.lock_release_manual',
      'assistant.chat',
      'assistant.abort',
      'assistant.reset',
    ]),
  })
  .passthrough()
  .superRefine((cmd, ctx) => {
    const rec = cmd as Record<string, unknown>;
    if (cmd.type === 'lease.commit') {
      const result = z
        .object({
          leaseId: z.string().trim().min(1),
          seenSeq: z.number().int().positive().safe(),
          pull: z.boolean(),
          commitMessage: z.string().max(500).optional(),
        })
        .safeParse(rec);
      if (!result.success)
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: '请检查工作分支、版本、拉取选项和提交说明' });
    }
    if (cmd.type === 'plan.completed_node_delete') {
      const result = z
        .object({
          planId: z.string().trim().min(1),
          planNodeId: z.string().trim().min(1),
          expectedSeq: z.number().int().positive().safe(),
          by: z.literal('human'),
        })
        .safeParse(rec);
      if (!result.success)
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: '请由用户重新确认删除节点和规划版本' });
    }
    if (cmd.type === 'plan.create' || cmd.type === 'plan.set_settings') {
      const settings = rec['settings'];
      if (
        settings !== undefined &&
        (!settings ||
          typeof settings !== 'object' ||
          Array.isArray(settings) ||
          ('recovery' in settings && !isRecoveryPolicy(settings.recovery)))
      )
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: '恢复策略、范围或次数无效' });
    }
    if (
      rec['modelConfig'] !== undefined &&
      (cmd.type !== 'run.create' || !modelConfigSchema.safeParse(rec['modelConfig']).success)
    )
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '模型配置无效或当前会话已冻结' });
    if (
      rec['plannerInput'] !== undefined &&
      (cmd.type !== 'plan.branch_add' ||
        rec['kind'] !== 'planner' ||
        !plannerInputSchema.safeParse(rec['plannerInput']).success ||
        (rec['images'] !== undefined && !z.array(attachmentSchema).safeParse(rec['images']).success))
    ) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: '规划输入格式无效' });
    }
    if (
      cmd.type === 'plan.recovery_reset' ||
      cmd.type === 'plan.recovery_cancel' ||
      cmd.type === 'plan.recovery_dismiss' ||
      cmd.type === 'plan.subgraph_redraft' ||
      cmd.type === 'plan.node_retry' ||
      cmd.type === 'plan.repair_confirm'
    ) {
      const id = cmd.type.startsWith('plan.recovery_')
        ? cmd['recoveryId']
        : cmd.type === 'plan.repair_confirm'
          ? cmd['repairId']
          : cmd['planNodeId'];
      if (
        typeof cmd['seenSeq'] !== 'number' ||
        typeof id !== 'string' ||
        !id.trim() ||
        typeof cmd['planId'] !== 'string' ||
        !cmd['planId'].trim() ||
        !Number.isSafeInteger(cmd['seenSeq']) ||
        cmd['seenSeq'] < 1 ||
        (cmd['type'] === 'plan.subgraph_redraft' &&
          (!Array.isArray(cmd['confirmedNodeIds']) ||
            !cmd['confirmedNodeIds'].every((x) => typeof x === 'string' && x.trim())))
      )
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: '请刷新规划后重新确认节点范围' });
    }
    if (cmd.type === 'assistant.chat' && rec['planningContext'] !== undefined) {
      const context = z
        .discriminatedUnion('kind', [
          z.object({ kind: z.literal('normal') }).strict(),
          z
            .object({
              kind: z.literal('failure_repair'),
              failedNodeId: z.string().trim().min(1),
              failedAttemptId: z.string().trim().min(1),
            })
            .strict(),
        ])
        .safeParse(rec['planningContext']);
      if (!context.success) ctx.addIssue({ code: z.ZodIssueCode.custom, message: '失败节点或尝试编号无效' });
    }
    if (cmd.type === 'assistant.abort') {
      if (typeof rec['planId'] !== 'string' || !rec['planId'].trim()) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'assistant.abort requires planId' });
      }
      const seq = rec['requestSeq'];
      if (typeof seq !== 'number' || !Number.isInteger(seq) || seq <= 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'assistant.abort requires positive integer requestSeq',
        });
      }
      if (
        rec['anchorNodeId'] !== undefined &&
        (typeof rec['anchorNodeId'] !== 'string' || !rec['anchorNodeId'].trim())
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'assistant.abort anchorNodeId must be a non-empty string',
        });
      }
    } else if (cmd.type === 'run.abort') {
      if (typeof rec['runId'] !== 'string' || !rec['runId'].trim()) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'run.abort requires runId' });
      }
      if (rec['turnId'] !== undefined && (typeof rec['turnId'] !== 'string' || !rec['turnId'].trim())) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'run.abort turnId must be a non-empty string',
        });
      }
    }
    if (
      cmd.type === 'assistant.chat' &&
      'selectionDecision' in cmd &&
      cmd['selectionDecision'] !== undefined
    ) {
      const parsed = selectionDecisionSchema.safeParse(cmd['selectionDecision']);
      if (!parsed.success) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['selectionDecision'],
          message: 'Invalid selectionDecision payload',
        });
      }
    }
  })
  .readonly();

export const configKindSchema: z.ZodType<ConfigKind> = z.enum([
  'settings',
  'workspaces',
  'agents',
  'flows',
  'assets',
  'work-types',
  'themes',
  'prompt-trees',
]);

export const putConfigBodySchema = z
  .object({
    content: z.string(),
    layer: z.enum(['global', 'workspace']).optional(),
  })
  .readonly();

export const federatedCommandSchema = z
  .object({
    targetNodeId: z.string().min(1),
    command: z.unknown(),
    idempotencyKey: z.string().min(1),
  })
  .readonly() as unknown as z.ZodType<FederatedCommand>;

export const hubJoinSchema = z
  .object({
    nodeId: z.string().optional(),
    displayName: z.string().min(1),
    baseUrl: z.string().url(),
    joinToken: z.string().min(1),
    channel: z.enum(['prod', 'dev', 'test']),
    protocolMajor: z.number().int().positive(),
    buildId: z.string().min(1),
    roles: z.enum(['hub', 'node', 'both']),
    workspaces: z
      .array(
        z
          .object({
            workspaceId: z.string().min(1),
            title: z.string().min(1),
            isolation: z.enum(['direct', 'serial', 'worktree', 'shadow']),
            topologyKind: z.string().optional(),
          })
          .readonly(),
      )
      .readonly(),
  })
  .readonly();

export const validateConfigBodySchema = z
  .object({
    content: z.string().optional(),
  })
  .readonly();

export const adminRestartBodySchema = z
  .object({
    when: z.enum(['now', 'idle']).default('now'),
  })
  .readonly();

export const adminBackupBodySchema = z
  .object({
    path: z.string().optional(),
  })
  .readonly();

export const orphanGcBodySchema = z
  .object({
    path: z.string().min(1),
    mode: z.enum(['snapshot', 'force']),
  })
  .readonly();

export const workspaceInspectBodySchema = z
  .object({
    rootPath: z.string().min(1),
  })
  .readonly();

export const workspaceRegisterBodySchema = z
  .object({
    id: z.string().optional(),
    title: z.string().optional(),
    alias: z.string().optional(),
    rootPath: z.string().min(1),
    isolation: z.enum(['direct', 'serial', 'worktree', 'shadow']).optional(),
    configMode: z.enum(['external', 'repo']).optional(),
    setCurrent: z.boolean().optional(),
    canvas: z
      .object({
        maxConcurrentWorks: z.number().int().positive().optional(),
        maxRelayRounds: z.number().int().positive().optional(),
        manualDrag: z.boolean().optional(),
        topologyEditAssist: z.enum(['off', 'propose', 'auto']).optional(),
      })
      .readonly()
      .optional(),
  })
  .readonly();

export const workspaceActiveBodySchema = z
  .object({
    workspaceId: z.string().nullable(),
  })
  .readonly();

export const cliToolBodySchema = z
  .object({
    action: z.enum(['install', 'update']),
  })
  .readonly();

export const cliLoginBodySchema = z
  .object({
    method: z.enum(['iOA', 'internal', 'external']).optional(),
  })
  .readonly();

export const codebuddyApiKeyBodySchema = z
  .object({
    apiKey: z.string().min(1),
    environment: z.string().optional(),
  })
  .readonly();

export const cliJobInputBodySchema = z
  .object({
    text: z.string().min(1),
  })
  .readonly();

export const assistantPromptPreviewBodySchema = z
  .object({
    interactionMode: z
      .enum(['chat', 'plan', 'plan_root', 'plan_node'])
      .transform((mode) => (mode === 'chat' ? ('chat' as const) : ('plan' as const)))
      .optional(),
    planId: z.string().min(1).optional(),
    anchorNodeId: z.string().min(1).optional(),
    workspaceId: z.string().min(1).optional(),
    workTypeId: z.string().min(1).optional(),
    prompt: z.string().optional(),
    simulateLeaseMounted: z.boolean().optional(),
    treeOverride: z.array(z.unknown()).readonly().optional(),
    settings: z
      .object({
        isolation: z.enum(['shared', 'parallel', 'direct']).optional(),
        lockPolicy: z.enum(['none', 'advisory', 'strict']).optional(),
        requiredLocks: z.array(z.string()).readonly().optional(),
        landingMode: z.enum(['merge_local', 'push_branch', 'keep_branch']).optional(),
        gatePolicy: z.enum(['required', 'optional', 'none']).optional(),
        branchAssist: z.enum(['off', 'propose', 'auto']).optional(),
        joinAssist: z.enum(['off', 'propose', 'auto']).optional(),
        topologyEditAssist: z.enum(['off', 'propose', 'auto']).optional(),
        manualDrag: z.boolean().optional(),
        maxConcurrentWorks: z.number().int().positive().optional(),
        maxRelayRounds: z.number().int().positive().optional(),
        autoConfirmDrafts: z.boolean().optional(),
        autoMergeToParentBranch: z.boolean().optional(),
        extraFacets: z
          .record(z.string(), z.union([z.string(), z.boolean(), z.number(), z.null()]))
          .readonly()
          .optional(),
      })
      .readonly()
      .optional(),
  })
  .readonly();

export const cliAssetInspectBodySchema = z
  .object({
    scope: z.enum(['workspace', 'global']),
    workspaceId: z.string().min(1).optional(),
    keys: z.array(z.string().min(1)).readonly().optional(),
  })
  .readonly();

export const cliAssetPreviewBodySchema = z
  .object({
    scope: z.enum(['workspace', 'global']),
    workspaceId: z.string().min(1).optional(),
    engines: z
      .array(z.enum(['agy', 'cursor', 'codebuddy', 'codex']))
      .min(1)
      .readonly(),
    keys: z.array(z.string().min(1)).min(1).readonly(),
  })
  .readonly();

export const cliAssetScanBodySchema = z
  .object({
    engine: z.enum(['agy', 'cursor', 'codebuddy', 'codex']),
    scope: z.enum(['workspace', 'global']),
    workspaceId: z.string().min(1).optional(),
    targetLayer: z.enum(['global', 'workspace']).optional(),
  })
  .readonly();

export const cliAssetImportBodySchema = z
  .object({
    engine: z.enum(['agy', 'cursor', 'codebuddy', 'codex']),
    scope: z.enum(['workspace', 'global']),
    workspaceId: z.string().min(1).optional(),
    targetLayer: z.enum(['global', 'workspace']),
    keys: z.array(z.string().min(1)).min(1).readonly(),
  })
  .readonly();

const diffSideSchema: z.ZodType<DiffSide> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('commit'), sha: z.string().min(1) }),
  z.object({ kind: z.literal('tree'), sha: z.string().min(1) }),
  z.object({ kind: z.literal('worktree'), cwd: z.string().min(1) }),
]);

const diffSummaryFileSchema = z
  .object({
    path: z.string().min(1),
    status: z.enum(['added', 'modified', 'deleted', 'renamed', 'copied', 'unknown']),
    oldPath: z.string().min(1).optional(),
    insertions: z.number().int().nonnegative(),
    deletions: z.number().int().nonnegative(),
    binary: z.boolean(),
  })
  .readonly()
  .transform(
    (v): DiffSummaryFile => ({
      path: v.path,
      status: v.status,
      ...(v.oldPath !== undefined ? { oldPath: v.oldPath } : {}),
      insertions: v.insertions,
      deletions: v.deletions,
      binary: v.binary,
    }),
  );

const snapshotHashSchema = z.string().regex(/^[a-f0-9]{16,128}$/i, 'Invalid snapshotHash');

const planNodeSourceRefsSchema = z
  .object({
    nodeIds: z.array(z.string().trim().min(1)).readonly(),
    materialIds: z.array(z.string().trim().min(1)).readonly(),
  })
  .readonly()
  .transform(
    (v): PlanNodeSourceRefs => ({
      nodeIds: v.nodeIds.map((id) => asPlanNodeId(id)),
      materialIds: v.materialIds,
    }),
  )
  .refine((v) => isPlanNodeSourceRefsValid(v), 'Duplicate or invalid sourceRefs');

const customSource = {
  snapshotHash: snapshotHashSchema,
  planNodeId: z.string().min(1).optional(),
  sourceRefs: planNodeSourceRefsSchema.optional(),
};
export const canvasMaterialSourceSchema = z
  .discriminatedUnion('kind', [
    z.object({ ...customSource, kind: z.literal('text') }),
    z.object({ ...customSource, kind: z.literal('files') }),
    z.object({ ...customSource, kind: z.literal('image') }),
    z.object({
      kind: z.literal('turn'),
      runId: z.string().min(1),
      turnId: z.string().min(1),
      turnIndex: z.number().int().nonnegative(),
      planNodeId: z.string().min(1).optional(),
      model: z.string().min(1).optional(),
      snapshotHash: snapshotHashSchema,
    }),
    z.object({
      kind: z.literal('artifact'),
      sha256: z.string().min(1),
      size: z.number().int().nonnegative(),
      mime: z.string().min(1),
      path: z.string().min(1).optional(),
      workspaceId: z.string().min(1).optional(),
      workId: z.string().min(1).optional(),
      leaseId: z.string().min(1).optional(),
      planNodeId: z.string().min(1).optional(),
      blobRef: blobRefSchema.optional(),
      snapshotHash: snapshotHashSchema,
    }),
    z.object({
      kind: z.literal('diff'),
      relPath: z.string().min(1),
      leftLabel: z.string().min(1),
      rightLabel: z.string().min(1),
      filePath: z.string().min(1).optional(),
      workspaceId: z.string().min(1).optional(),
      workId: z.string().min(1).optional(),
      leaseId: z.string().min(1).optional(),
      planNodeId: z.string().min(1).optional(),
      snapshotHash: snapshotHashSchema,
    }),
  ])
  .transform((v): CanvasMaterialSource => {
    switch (v.kind) {
      case 'files':
      case 'image':
      case 'text':
        return {
          kind: v.kind,
          snapshotHash: v.snapshotHash,
          ...(v.planNodeId ? { planNodeId: asPlanNodeId(v.planNodeId) } : {}),
          ...(v.sourceRefs !== undefined ? { sourceRefs: v.sourceRefs } : {}),
        };
      case 'turn':
        return {
          kind: 'turn',
          runId: asRunId(v.runId),
          turnId: asTurnId(v.turnId),
          turnIndex: v.turnIndex,
          ...(v.planNodeId !== undefined ? { planNodeId: asPlanNodeId(v.planNodeId) } : {}),
          ...(v.model !== undefined ? { model: v.model } : {}),
          snapshotHash: v.snapshotHash,
        };
      case 'artifact':
        return {
          kind: 'artifact',
          sha256: v.sha256,
          size: v.size,
          mime: v.mime,
          ...(v.path !== undefined ? { path: v.path } : {}),
          ...(v.workspaceId !== undefined ? { workspaceId: asWorkspaceId(v.workspaceId) } : {}),
          ...(v.workId !== undefined ? { workId: asWorkId(v.workId) } : {}),
          ...(v.leaseId !== undefined ? { leaseId: asLeaseId(v.leaseId) } : {}),
          ...(v.planNodeId !== undefined ? { planNodeId: asPlanNodeId(v.planNodeId) } : {}),
          ...(v.blobRef !== undefined ? { blobRef: v.blobRef } : {}),
          snapshotHash: v.snapshotHash,
        };
      case 'diff':
        return {
          kind: 'diff',
          relPath: v.relPath,
          leftLabel: v.leftLabel,
          rightLabel: v.rightLabel,
          ...(v.filePath !== undefined ? { filePath: v.filePath } : {}),
          ...(v.workspaceId !== undefined ? { workspaceId: asWorkspaceId(v.workspaceId) } : {}),
          ...(v.workId !== undefined ? { workId: asWorkId(v.workId) } : {}),
          ...(v.leaseId !== undefined ? { leaseId: asLeaseId(v.leaseId) } : {}),
          ...(v.planNodeId !== undefined ? { planNodeId: asPlanNodeId(v.planNodeId) } : {}),
          snapshotHash: v.snapshotHash,
        };
    }
  });

export const canvasMaterialSnapshotSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('text'), text: z.string().min(1) }),
    z.object({ kind: z.literal('files'), items: z.array(attachmentSchema).min(1) }),
    z.object({ kind: z.literal('image'), items: z.array(attachmentSchema).min(1).max(8) }),
    z.object({
      kind: z.literal('turn'),
      userPrompt: z.string(),
      assistantText: z.string(),
      fullContent: blobRefSchema.optional(),
      partCount: z.number().int().nonnegative(),
      truncated: z.boolean(),
      editedBody: z
        .discriminatedUnion('kind', [
          z.object({ kind: z.literal('inline'), text: z.string() }).strict(),
          z.object({ kind: z.literal('blob'), ref: blobRefSchema }).strict(),
        ])
        .refine(isCanvasTurnEditedBodyValid)
        .optional(),
    }),
    z.object({
      kind: z.literal('artifact'),
      text: z.string().optional(),
      binary: z.boolean(),
      truncated: z.boolean(),
    }),
    z.object({
      kind: z.literal('diff'),
      files: z.array(diffSummaryFileSchema).readonly(),
      patch: z.string().optional(),
      fullContent: blobRefSchema.optional(),
      totalInsertions: z.number().int().nonnegative(),
      totalDeletions: z.number().int().nonnegative(),
      truncated: z.boolean(),
    }),
  ])
  .transform((v): CanvasMaterialSnapshot => {
    switch (v.kind) {
      case 'image':
      case 'files':
        return {
          kind: v.kind,
          items: v.items.map(({ blob, name }) => ({ blob, ...(name ? { name } : {}) })),
        };
      case 'text':
        return v;
      case 'turn':
        return {
          kind: v.kind,
          userPrompt: v.userPrompt,
          assistantText: v.assistantText,
          partCount: v.partCount,
          truncated: v.truncated,
          ...(v.fullContent ? { fullContent: v.fullContent } : {}),
          ...(v.editedBody !== undefined ? { editedBody: v.editedBody } : {}),
        };
      case 'artifact':
        return {
          kind: 'artifact',
          ...(v.text !== undefined ? { text: v.text } : {}),
          binary: v.binary,
          truncated: v.truncated,
        };
      case 'diff':
        return {
          kind: 'diff',
          files: v.files,
          ...(v.fullContent ? { fullContent: v.fullContent } : {}),
          ...(v.patch !== undefined ? { patch: v.patch } : {}),
          totalInsertions: v.totalInsertions,
          totalDeletions: v.totalDeletions,
          truncated: v.truncated,
        };
    }
  });

const materialShape = z.object({
  id: z.string().trim().min(1),
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().nonnegative(),
  height: z.number().finite().nonnegative(),
  title: z.string().trim().min(1),
  createdAtMs: z.number().finite().nonnegative(),
});
export const canvasMaterialNodeSchema = materialShape
  .extend({ source: canvasMaterialSourceSchema, snapshot: canvasMaterialSnapshotSchema })
  .readonly()
  .superRefine((node, ctx) => {
    if (node.source.kind !== node.snapshot.kind) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Material source.kind "${node.source.kind}" must match snapshot.kind "${node.snapshot.kind}"`,
        path: ['snapshot', 'kind'],
      });
    }
    if (
      'sourceRefs' in node.source &&
      node.source.sourceRefs !== undefined &&
      !isPlanNodeSourceRefsValid(node.source.sourceRefs, node.id)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Material "${node.id}" cannot reference itself or duplicate sourceRefs`,
        path: ['source', 'sourceRefs'],
      });
    }
  });

export const extractMaterialRequestSchema = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('turn'),
      runId: z.string().min(1),
      turnId: z.string().min(1),
      planNodeId: z.string().min(1).optional(),
      title: z.string().optional(),
      maxChars: z.number().int().positive().optional(),
    }),
    z.object({
      kind: z.literal('artifact'),
      sha256: z.string().min(1).optional(),
      workspaceId: z.string().min(1).optional(),
      workId: z.string().min(1).optional(),
      leaseId: z.string().min(1).optional(),
      path: z.string().min(1).optional(),
      planNodeId: z.string().min(1).optional(),
      title: z.string().optional(),
      maxBytes: z.number().int().positive().optional(),
    }),
    z.object({
      kind: z.literal('diff'),
      workId: z.string().min(1).optional(),
      leaseId: z.string().min(1).optional(),
      workspaceId: z.string().min(1).optional(),
      path: z.string().min(1).optional(),
      relPath: z.string().min(1).optional(),
      left: diffSideSchema.optional(),
      right: diffSideSchema.optional(),
      planNodeId: z.string().min(1).optional(),
      title: z.string().optional(),
      maxBytes: z.number().int().positive().optional(),
    }),
  ])
  .superRefine((req, ctx) => {
    if (req.kind === 'artifact') {
      const hasSha = req.sha256 !== undefined;
      const hasFile =
        req.path !== undefined &&
        (req.leaseId !== undefined || req.workId !== undefined || req.workspaceId !== undefined);
      if (!hasSha && !hasFile) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Artifact extraction requires sha256 or (path with leaseId/workId/workspaceId)',
        });
      }
    } else if (req.kind === 'diff') {
      const hasTarget =
        req.leaseId !== undefined ||
        req.workId !== undefined ||
        (req.workspaceId !== undefined && req.left !== undefined && req.right !== undefined);
      if (!hasTarget) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Diff extraction requires leaseId, workId, or (workspaceId + left + right)',
        });
      }
    }
  })
  .transform((v): ExtractMaterialRequest => {
    switch (v.kind) {
      case 'turn':
        return {
          kind: 'turn',
          runId: asRunId(v.runId),
          turnId: asTurnId(v.turnId),
          ...(v.planNodeId !== undefined ? { planNodeId: asPlanNodeId(v.planNodeId) } : {}),
          ...(v.title !== undefined ? { title: v.title } : {}),
          ...(v.maxChars !== undefined ? { maxChars: v.maxChars } : {}),
        };
      case 'artifact':
        return {
          kind: 'artifact',
          ...(v.sha256 !== undefined ? { sha256: v.sha256 } : {}),
          ...(v.workspaceId !== undefined ? { workspaceId: asWorkspaceId(v.workspaceId) } : {}),
          ...(v.workId !== undefined ? { workId: asWorkId(v.workId) } : {}),
          ...(v.leaseId !== undefined ? { leaseId: asLeaseId(v.leaseId) } : {}),
          ...(v.path !== undefined ? { path: v.path } : {}),
          ...(v.planNodeId !== undefined ? { planNodeId: asPlanNodeId(v.planNodeId) } : {}),
          ...(v.title !== undefined ? { title: v.title } : {}),
          ...(v.maxBytes !== undefined ? { maxBytes: v.maxBytes } : {}),
        };
      case 'diff':
        return {
          kind: 'diff',
          ...(v.workId !== undefined ? { workId: asWorkId(v.workId) } : {}),
          ...(v.leaseId !== undefined ? { leaseId: asLeaseId(v.leaseId) } : {}),
          ...(v.workspaceId !== undefined ? { workspaceId: asWorkspaceId(v.workspaceId) } : {}),
          ...(v.path !== undefined ? { path: v.path } : {}),
          ...(v.relPath !== undefined ? { relPath: v.relPath } : {}),
          ...(v.left !== undefined ? { left: v.left } : {}),
          ...(v.right !== undefined ? { right: v.right } : {}),
          ...(v.planNodeId !== undefined ? { planNodeId: asPlanNodeId(v.planNodeId) } : {}),
          ...(v.title !== undefined ? { title: v.title } : {}),
          ...(v.maxBytes !== undefined ? { maxBytes: v.maxBytes } : {}),
        };
    }
  });

export const canvasInkStrokeSchema = z
  .discriminatedUnion('ownerType', [
    z.object({
      id: z.string().min(1),
      ownerType: z.literal('global'),
      ownerId: z.null(),
      color: z.string().min(1),
      points: z.array(z.tuple([z.number().finite(), z.number().finite()]).readonly()).readonly(),
    }),
    z.object({
      id: z.string().min(1),
      ownerType: z.literal('work'),
      ownerId: z.string().min(1),
      color: z.string().min(1),
      points: z.array(z.tuple([z.number().finite(), z.number().finite()]).readonly()).readonly(),
    }),
    z.object({
      id: z.string().min(1),
      ownerType: z.literal('area'),
      ownerId: z.string().min(1).nullable(),
      color: z.string().min(1),
      points: z.array(z.tuple([z.number().finite(), z.number().finite()]).readonly()).readonly(),
    }),
  ])
  .transform((v): CanvasInkStroke => {
    if (v.ownerType === 'area') {
      return {
        id: v.id,
        ownerType: 'global',
        ownerId: null,
        color: v.color,
        points: v.points,
      };
    }
    return v;
  });

const canvasPointSchema = z.object({ x: z.number().finite(), y: z.number().finite() });
const canvasIdSchema = z.string().refine(isCanvasDisplayKeyValid);
const canvasGroupsSchema = z
  .array(
    z.object({
      id: canvasIdSchema,
      name: z.string().trim().min(1),
      anchor: canvasPointSchema,
      members: z
        .array(
          z.object({
            nodeId: canvasIdSchema,
            offset: canvasPointSchema,
          }),
        )
        .min(2),
    }),
  )
  .refine((groups) => {
    const ids = new Set<string>();
    const owners = new Set<string>();
    for (const group of groups) {
      if (ids.has(group.id)) return false;
      ids.add(group.id);
      for (const member of group.members) {
        if (owners.has(member.nodeId)) return false;
        owners.add(member.nodeId);
      }
    }
    return true;
  }, '分组标识和成员归属必须唯一');

const viewportSchema = canvasPointSchema.extend({
  zoom: z.number().finite().min(CANVAS_MIN_ZOOM).max(CANVAS_MAX_ZOOM),
});
const boxSizeSchema = z.object({
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
});
const groupDisplaySchema = z.object({
  collapsed: z.boolean().optional(),
  compactSize: boxSizeSchema.optional(),
  expandedSize: boxSizeSchema.optional(),
});
const cardDisplaySchema = groupDisplaySchema.extend({ bodyExpanded: z.boolean().optional() });

function groupDisplay(v: z.infer<typeof groupDisplaySchema>): CanvasGroupDisplayState {
  return {
    ...(v.collapsed === undefined ? {} : { collapsed: v.collapsed }),
    ...(v.compactSize ? { compactSize: v.compactSize } : {}),
    ...(v.expandedSize ? { expandedSize: v.expandedSize } : {}),
  };
}

function cardDisplay(v: z.infer<typeof cardDisplaySchema>): CanvasCardDisplayState {
  return { ...groupDisplay(v), ...(v.bodyExpanded !== undefined ? { bodyExpanded: v.bodyExpanded } : {}) };
}

export const canvasWorkBoxOverrideSchema = cardDisplaySchema
  .extend({
    displayTitle: z.string().trim().min(1).optional(),
    width: z.number().finite().positive().optional(),
    height: z.number().finite().positive().optional(),
    position: canvasPointSchema.extend({ automatic: z.literal(true).optional() }).optional(),
    flatPosition: z.literal(true).optional(),
    flatSize: z.literal(true).optional(),
    groupOwner: z.string().min(1).nullable().optional(),
    stagesOpen: z.boolean().optional(),
    stageHistoryOpen: z.boolean().optional(),
  })
  .transform(
    (v): CanvasWorkBoxOverride => ({
      ...cardDisplay(v),
      ...(v.displayTitle ? { displayTitle: v.displayTitle } : {}),
      ...(v.width !== undefined ? { width: v.width } : {}),
      ...(v.height !== undefined ? { height: v.height } : {}),
      ...(v.position !== undefined ? { position: v.position } : {}),
      ...(v.flatPosition ? { flatPosition: true } : {}),
      ...(v.flatSize ? { flatSize: true } : {}),
      ...(v.groupOwner !== undefined ? { groupOwner: v.groupOwner } : {}),
      ...(v.stagesOpen !== undefined ? { stagesOpen: v.stagesOpen } : {}),
      ...(v.stageHistoryOpen !== undefined ? { stageHistoryOpen: v.stageHistoryOpen } : {}),
    }),
  );

// Check keys before record parsing can silently discard prototype keys.
function displayMap<T extends z.ZodTypeAny>(entry: T) {
  return z
    .custom<Record<string, unknown>>(
      (value) =>
        !!value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.keys(value).every(isCanvasDisplayKeyValid),
    )
    .pipe(z.record(z.string(), entry))
    .readonly();
}

export const canvasAnnotationRegionSchema = z
  .object({
    id: z.string().trim().min(1),
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().positive(),
    height: z.number().finite().positive(),
    color: z.string().trim().min(1),
    label: z.string().optional(),
  })
  .readonly()
  .transform(
    (v): CanvasAnnotationRegion => ({
      id: v.id,
      x: v.x,
      y: v.y,
      width: v.width,
      height: v.height,
      color: v.color,
      ...(v.label !== undefined ? { label: v.label } : {}),
    }),
  );

const sidecarShape = z.object({
  schemaVersion: z.literal(1),

  strokes: z.array(canvasInkStrokeSchema).readonly(),
  workOverrides: displayMap(canvasWorkBoxOverrideSchema),
  materialOverrides: displayMap(cardDisplaySchema.transform(cardDisplay)).optional(),
  groups: canvasGroupsSchema.optional(),
  groupOverrides: displayMap(groupDisplaySchema.transform(groupDisplay)).optional(),
  viewport: viewportSchema.optional(),
  annotations: z.array(canvasAnnotationRegionSchema).readonly().optional(),
});
const normalizeSidecar = sidecarShape
  .extend({ materials: z.array(canvasMaterialNodeSchema).readonly() })
  .readonly()
  .transform(
    (v): PlanCanvasSidecarState => ({
      schemaVersion: v.schemaVersion,
      materials: v.materials,
      strokes: v.strokes,
      workOverrides: v.workOverrides,
      ...(v.materialOverrides !== undefined ? { materialOverrides: v.materialOverrides } : {}),
      ...(v.groups !== undefined
        ? {
            groups: v.groups.map((group) => ({
              ...group,
              id: asCanvasGroupId(group.id),
              members: group.members.map((member) => ({ ...member, nodeId: asPlanNodeId(member.nodeId) })),
            })),
          }
        : {}),
      ...(v.groupOverrides !== undefined ? { groupOverrides: v.groupOverrides } : {}),
      ...(v.viewport !== undefined ? { viewport: v.viewport } : {}),
      ...(v.annotations !== undefined ? { annotations: v.annotations } : {}),
    }),
  );

export const planCanvasSidecarStateSchema = normalizeSidecar;
const queryId = z.string().min(1).max(512).refine(isCanvasDisplayKeyValid);
const queryNode = queryId.transform(asPlanNodeId);
export const canvasScopeSchema: z.ZodType<
  import('@nan-studio/protocol').CanvasViewScope,
  z.ZodTypeDef,
  unknown
> = z
  .object({
    showArchived: z.boolean(),
    collapsedGroups: z.array(
      z
        .object({ groupId: queryId.transform(asCanvasGroupId), memberIds: z.array(queryNode).min(2) })
        .strict(),
    ),
  })
  .strict();
const nodeTarget = { nodeId: queryNode, detailVersion: z.string().min(1).max(32) };
export const canvasDetailQuerySchema: z.ZodType<
  import('@nan-studio/protocol').CanvasDetailQuery,
  z.ZodTypeDef,
  unknown
> = z
  .object({
    scope: canvasScopeSchema,
    version: z
      .object({
        planId: queryId.transform(asPlanId),
        planSeq: z.number().int().nonnegative(),
        displayRevision: z.number().int().nonnegative(),
      })
      .strict(),
    targets: z
      .array(
        z.union([
          z.object({ kind: z.enum(['card', 'body', 'stages']), ...nodeTarget }).strict(),
          z
            .object({ kind: z.literal('history'), ...nodeTarget, stageId: queryId.transform(asNodeId) })
            .strict(),
          z.object({ kind: z.literal('material-body'), materialId: queryId }).strict(),
        ]),
      )
      .min(1)
      .max(64),
  })
  .strict();
export const canvasDisplayWriteSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    removeMaterialIds: z.array(queryId),
    upsertMaterials: z.array(canvasMaterialNodeSchema),
    state: sidecarShape
      .extend({
        materials: z.array(
          materialShape
            .extend({
              kind: z.enum(['text', 'files', 'image', 'turn', 'artifact', 'diff']),
              hasWebPage: z.literal(true).optional(),
            })
            .strict(),
        ),
      })
      .strict()
      .transform(({ materials, ...display }, ctx) => {
        const parsed = normalizeSidecar.safeParse({ ...display, materials: [] });
        if (!parsed.success) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: '展示态无效' });
          return z.NEVER;
        }
        return { ...parsed.data, materials };
      }),
  })
  .strict();
export const externalLockAcquireBodySchema = z
  .object({
    lockId: z.string().min(1),
    workspaceId: z.string().min(1).optional(),
    label: z.string().optional(),
    pid: z.number().int().positive().optional(),
    ttlMs: z.number().int().positive().optional(),
    wait: z.boolean().optional(),
    waitTimeoutMs: z.number().int().nonnegative().optional(),
    leaseToken: z.string().min(1).optional(),
  })
  .readonly();

export const externalLockHeartbeatBodySchema = z
  .object({
    bucket: z.string().min(1),
    leaseToken: z.string().min(1),
    ttlMs: z.number().int().positive().optional(),
  })
  .readonly();

export const externalLockReleaseBodySchema = z
  .object({
    bucket: z.string().min(1).optional(),
    leaseToken: z.string().min(1),
  })
  .readonly();

export const forceReleaseLockBodySchema = z
  .object({
    bucket: z.string().min(1),
    ownerKey: z.string().min(1),
    expectedGeneration: z.number().int().positive().optional(),
  })
  .readonly();

// Compile-time assertions
assertTypeEqual<Equal<z.infer<typeof configKindSchema>, ConfigKind>>();
assertTypeEqual<Equal<z.infer<typeof blobRefSchema>, import('@nan-studio/protocol').BlobRef>>();
assertTypeEqual<Equal<z.infer<typeof jsonValueSchema>, import('@nan-studio/protocol').JsonValue>>();
assertTypeEqual<Equal<z.infer<typeof planCanvasSidecarStateSchema>, PlanCanvasSidecarState>>();
assertTypeEqual<Equal<z.infer<typeof extractMaterialRequestSchema>, ExtractMaterialRequest>>();

export const workspaceMcpSchema = z.object({
  workspaceId: z.string().min(1),
  engine: z.enum(['codex', 'cursor', 'agy', 'codebuddy']),
  action: z.enum(['read', 'check', 'toggle', 'save', 'remove', 'tools', 'login']),
  scope: z.enum(['workspace', 'user']),
  name: z.string().max(256),
  revision: z.string().optional(),
  endpoint: z.string().max(2048).optional(),
  enabled: z.boolean().optional(),
});
