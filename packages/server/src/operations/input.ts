import {
  graphOperations,
  type Operation,
  operationCatalog,
  operationFields,
  toolPacks,
} from '@nan-studio/protocol';
import { z } from 'zod';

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
const types: Record<string, z.ZodTypeAny> = {
  text,
  title: text,
  goal: text,
  reason: text,
  note: text,
  expectedSeq: z.number().int().nonnegative().safe(),
  revision: z.number().int().nonnegative().safe(),
  ttlMs: z.number().int().min(1000).max(300000),
  action: z.enum(['accept', 'dismiss']),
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
function schema(fields: readonly string[], op?: string) {
  const shape: z.ZodRawShape = {};
  if (op) shape['operation'] = z.literal(op);
  for (const field of fields) {
    const key = field.replace(/\?$/, '');
    const value = Object.hasOwn(types, key) ? types[key]! : id;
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
export const inputSchema = (op: Operation) => schema(operationFields(op));
