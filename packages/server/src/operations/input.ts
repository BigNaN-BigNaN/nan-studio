import {
  graphOperations,
  isPlanNodeSourceRefsValid,
  type Operation,
  operationCatalog,
  operationChoice,
  operationFields,
  type PlanNodeSourceRefs,
  permissionChoices,
  toolPacks,
} from '@nan-studio/protocol';
import { z } from 'zod';
import { attachmentSchema, extractMaterialRequestSchema } from '../schema/index.js';

const text = z.string().trim().min(1).max(100000);
const id = z.string().trim().min(1).max(256);
const flowId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const ids = z
  .array(id)
  .min(1)
  .max(100)
  .refine((items) => new Set(items).size === items.length);
const source = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('node'),
      nodeId: id,
      round: z.number().int().positive().safe().optional(),
      slot: text.optional(),
    })
    .strict(),
  z.object({ kind: z.literal('material'), materialId: id }).strict(),
]);
const attachments = z.array(attachmentSchema.refine((a) => /^[0-9a-f]{64}$/.test(a.blob.sha256))).min(1);
const types: Record<string, z.ZodTypeAny> = {
  permission: z
    .object({
      mode: z.enum(permissionChoices.mode),
      rules: z
        .array(
          z
            .object({
              match: z
                .object({ category: z.enum(permissionChoices.category).optional(), tool: id.optional() })
                .strict(),
              action: z.enum(permissionChoices.action),
            })
            .strict(),
        )
        .optional(),
    })
    .strict(),
  attachments,
  text,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  data: z.string().min(1).max(1000000),
  content: z.string().min(1).max(1000000),
  assetId: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  path: text,
  relPath: text,
  attempt: z.number().int().nonnegative().safe(),
  expectedSidecarRevision: z.number().int().nonnegative().safe(),
  wakeAtMs: z.number().int().nonnegative().safe(),
  extraction: extractMaterialRequestSchema,
  draftFlowOnly: z.literal(true),
  owner: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('run'), runId: id }).strict(),
    z.object({ kind: z.literal('work'), workId: id }).strict(),
    z.object({ kind: z.literal('plan'), planId: id }).strict(),
  ]),
  ...Object.fromEntries(
    [
      'pull',
      'detached',
      'autoMount',
      'cancelOriginal',
      'archiveOnly',
      'detachFromJoins',
      'previewSubPlan',
      'continueConflict',
      'confirmDiscard',
      'pinned',
      'folded',
      'includeGate',
      'releaseAfter',
      'deleteBranch',
    ].map((key) => [key, z.boolean()]),
  ),
  ...Object.fromEntries(
    [
      'lead',
      'act',
      'wish',
      'settings',
      'flowRelay',
      'relay',
      'inlineFlow',
      'plannerInput',
      'modelConfig',
      'input',
      'executor',
      'session',
      'selectionDecision',
      'planningContext',
    ].map((key) => [key, z.record(z.unknown())]),
  ),
  sourceRefs: z
    .object({
      explicit: z.boolean().optional(),
      nodeIds: z.array(id),
      materialIds: z.array(id),
      rounds: z.record(z.number().int().positive()).optional(),
      slots: z.record(ids).optional(),
      review: z.boolean().optional(),
      reviewSources: z.record(id).optional(),
    })
    .strict()
    .refine((v) => isPlanNodeSourceRefsValid(v as unknown as PlanNodeSourceRefs)),
  tags: z.array(id).max(100),
  lockIds: ids,
  planNodeIds: ids,
  confirmedNodeIds: ids,
  parentNodeIds: ids,
  blocks: z.array(id),
  locks: ids,
  repos: ids,
  images: attachments,
  relayChain: z.array(z.record(z.unknown())),
  writes: z.array(z.record(z.unknown())),
  items: z.array(z.record(z.unknown())),
  value: z.unknown().refine((v) => v !== undefined),
  summary: text,
  comment: text,
  commitMessage: text,
  prompt: text,
  title: text,
  goal: text,
  reason: text,
  note: text,
  expectedSeq: z.number().int().nonnegative().safe(),
  revision: z.number().int().nonnegative().safe(),
  rev: z.number().int().positive().safe(),
  ttlMs: z.number().int().min(1000).max(300000),
  offset: z.number().int().nonnegative().safe(),
  limit: z.number().int().positive().max(200),
  requestSeq: z.number().int().positive().safe(),
  source,
  nodeIds: ids,
  dependsOn: ids,
  flowId,
  flowInput: z.record(z.unknown()),
  document: z.record(z.unknown()),
  display: z.record(z.unknown()),
  etag: id.refine((v) => v !== '*'),
};
function schema(fields: readonly string[], op?: Operation, root?: Operation) {
  const shape: z.ZodRawShape = {};
  if (op) shape['operation'] = z.literal(op);
  for (const field of fields) {
    const key = field.replace(/\?$/, '');
    const choices = operationChoice(root, key);
    const value = choices ? z.enum(choices) : Object.hasOwn(types, key) ? types[key]! : id;
    shape[key] = key === field ? value : value.optional();
  }
  return z.object(shape).strict();
}
const [first, second, ...rest] = graphOperations.map((op) => schema(operationCatalog[op].slice(2), op));
types['changes'] = z
  .array(z.union([first!, second!, ...rest]))
  .min(1)
  .max(100);
export const sessionSchema = z
  .object({ workspaceId: id, packs: z.array(z.enum(toolPacks)).default(['view']) })
  .strict();
export const requestSchema = z
  .object({
    operation: z.string().refine((v): v is Operation => Object.hasOwn(operationCatalog, v)),
    input: z.record(z.unknown()).default({}),
  })
  .strict();
export function inputSchema(op: Operation) {
  const base = schema(operationFields(op), undefined, op);
  if (op === 'work.advanced.create.request')
    return base.extend({
      source: z.union([
        z.object({ kind: z.literal('template'), ref: id, version: id.optional() }).strict(),
        z.object({ kind: z.literal('linear'), steps: z.array(z.record(z.unknown())).min(1) }).strict(),
        z.object({ kind: z.literal('document'), document: z.record(z.unknown()) }).strict(),
      ]),
    });
  if (op === 'plan.node.advanced.update.request')
    return base.extend({ relay: z.record(z.unknown()).nullish() });
  return base;
}
