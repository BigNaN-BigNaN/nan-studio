import { type Operation, operationCatalog, type ToolPack, toolName, visibleOperations } from './index.js';

const string = { type: 'string', minLength: 1 };
const integer = { type: 'integer', minimum: 0 };
const ids = { type: 'array', items: string, minItems: 1, maxItems: 100, uniqueItems: true };
const object = { type: 'object' };
const source = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'nodeId'],
      properties: {
        kind: { const: 'node' },
        nodeId: string,
        slot: string,
        round: { type: 'integer', minimum: 1 },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'materialId'],
      properties: { kind: { const: 'material' }, materialId: string },
    },
  ],
};
const types: Record<string, unknown> = {
  source,
  nodeIds: ids,
  dependsOn: ids,
  offset: integer,
  limit: { type: 'integer', minimum: 1, maximum: 200 },
  action: { enum: ['accept', 'dismiss'] },
  revision: integer,
  ttlMs: { type: 'integer', minimum: 1000, maximum: 300000 },
  requestSeq: { type: 'integer', minimum: 1 },
  expectedSeq: integer,
  flowInput: object,
  document: object,
  display: object,
};
export const graphOperations = [
  'plan.template.add',
  'plan.wait.add',
  'plan.node.add',
  'plan.node.remove',
  'plan.node.update',
  'plan.node.bind_flow',
  'plan.edge.add',
  'plan.edge.remove',
  'plan.join.add',
  'plan.reference.add',
  'plan.reference.remove',
] as const satisfies readonly Operation[];
export function isGraphOperation(op: Operation) {
  return (
    graphOperations.some((name) => name === op) || op === 'plan.graph.apply' || op === 'plan.graph.preview'
  );
}
export function streamOperation(op: Operation) {
  const [pack] = operationCatalog[op];
  return (
    ['draft', 'execute', 'assistant', 'session', 'recovery'].includes(pack) &&
    !['assistant.status', 'plan.recovery.list'].includes(op)
  );
}
export function operationFields(op: Operation) {
  const fields: string[] = operationCatalog[op].slice(2);
  if (streamOperation(op)) {
    if (op !== 'plan.graph.preview') fields.push('operationId');
    if (!op.endsWith('.create')) {
      fields.push('expectedSeq');
      if (!op.startsWith('run.') && !op.startsWith('work.')) fields.push('planId');
    }
  }
  return fields;
}
function objectSchema(fields: readonly string[], operation?: string) {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  if (operation) {
    properties['operation'] = { const: operation };
    required.push('operation');
  }
  for (const field of fields) {
    const key = field.replace(/\?$/, '');
    properties[key] =
      key === 'changes'
        ? {
            type: 'array',
            minItems: 1,
            maxItems: 100,
            items: { oneOf: graphOperations.map((op) => objectSchema(operationCatalog[op].slice(2), op)) },
          }
        : (types[key] ?? string);
    if (key === field) required.push(key);
  }
  return { type: 'object', properties, required, additionalProperties: false };
}

export function operationTools(packs: readonly ToolPack[]) {
  return visibleOperations(packs).map((operation) => ({
    name: toolName(operation),
    description: operationCatalog[operation][1],
    inputSchema: objectSchema(operationFields(operation)),
  }));
}
