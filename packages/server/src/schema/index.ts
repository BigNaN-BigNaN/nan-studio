import type {
  AnyCommand,
  CanvasInkStroke,
  CanvasWorkBoxOverride,
  ConfigKind,
  FederatedCommand,
  PlanCanvasSidecarState,
  WsClientFrame,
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
      'lease.set_target_branch',
      'lease.land',
      'lease.continue_landing',
      'lease.abort_landing',
      'lease.resolve_conflict',
      'lease.release',
      'plan.create',
      'plan.branch_add',
      'plan.branch_patch',
      'plan.edge_add',
      'plan.edge_remove',
      'plan.branch_confirm',
      'plan.branch_remove',
      'plan.branch_fork_alternative',
      'plan.proposal_resolve',
      'plan.flow_draft_resolve',
      'plan.join_add',
      'plan.join_patch',
      'plan.join_remove',
      'plan.wait_feed',
      'plan.land_preflight',
      'plan.land_approve',
      'plan.land_confirm_manual',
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
      'assistant.reset',
    ]),
  })
  .passthrough()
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

export const resolveLeaseConflictBodySchema = z
  .object({
    agentId: z.string().min(1).optional(),
    engine: z.enum(['agy', 'cursor', 'codebuddy', 'codex', 'native']).optional(),
    model: z.string().min(1).optional(),
    prompt: z.string().optional(),
    autoContinue: z.boolean().optional(),
    seenSeq: z.number().int().nonnegative().optional(),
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
    interactionMode: z.enum(['chat', 'plan_root', 'plan_node']).optional(),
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

export const canvasStickyNoteSchema = z
  .object({
    id: z.string().min(1),
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().nonnegative(),
    height: z.number().finite().nonnegative(),
    color: z.enum(['yellow', 'mint', 'coral']),
    tag: z.string(),
    text: z.string(),
  })
  .readonly();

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

export const canvasWorkBoxOverrideSchema = z
  .object({
    width: z.number().finite().nonnegative().optional(),
    height: z.number().finite().nonnegative().optional(),
    collapsed: z.boolean().optional(),
  })
  .readonly()
  .transform(
    (v): CanvasWorkBoxOverride => ({
      ...(v.width !== undefined ? { width: v.width } : {}),
      ...(v.height !== undefined ? { height: v.height } : {}),
      ...(v.collapsed !== undefined ? { collapsed: v.collapsed } : {}),
    }),
  );

export const planCanvasSidecarStateSchema = z
  .object({
    schemaVersion: z.literal(1),
    stickies: z.array(canvasStickyNoteSchema).readonly(),
    strokes: z.array(canvasInkStrokeSchema).readonly(),
    workOverrides: z.record(z.string().min(1), canvasWorkBoxOverrideSchema).readonly(),
  })
  .readonly();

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
  })
  .readonly();

// Compile-time assertions
assertTypeEqual<Equal<z.infer<typeof configKindSchema>, ConfigKind>>();
assertTypeEqual<Equal<z.infer<typeof blobRefSchema>, import('@nan-studio/protocol').BlobRef>>();
assertTypeEqual<Equal<z.infer<typeof jsonValueSchema>, import('@nan-studio/protocol').JsonValue>>();
assertTypeEqual<Equal<z.infer<typeof planCanvasSidecarStateSchema>, PlanCanvasSidecarState>>();
