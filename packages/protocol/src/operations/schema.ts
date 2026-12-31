import { EXTERNAL_CLI_ENGINES } from '../run/state.js';
import { graphOperations } from './graph.js';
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
const assist = ['off', 'auto', 'propose'] as const;
// The advertised choices and the server's accepted values use the same contract.
export const operationChoices = {
  category: ['agents', 'prompts', 'rules', 'skills', 'work-types', 'wishes', 'prompt-trees'],
  decision: ['allow', 'deny'],
  intent: ['task', 'material'],
  entry: ['conversation', 'selection'],
  remember: ['turn', 'run'],
  status: ['done', 'cancelled'],
  style: ['merge', 'squash', 'no_ff', 'ff_only'],
  landingStyle: ['merge', 'squash', 'ff_only'],
  dirty: ['discard', 'snapshot'],
  strategy: ['worktree', 'shadow'],
  isolation: ['shared', 'parallel', 'direct'],
  executionMode: ['inherit', 'target_direct'],
  engine: ['agy', 'cursor', 'codebuddy', 'codex', 'native'],
  branchAssist: assist,
  joinAssist: assist,
  topologyEditAssist: assist,
} as const;
export const permissionChoices = {
  mode: ['read_only', 'auto', 'ask'],
  category: ['look', 'edit', 'shell', 'todo', 'other'],
  action: ['allow', 'deny', 'ask'],
} as const;
export function operationChoice(
  op: Operation | undefined,
  key: string,
): readonly [string, ...string[]] | undefined {
  if (key === 'action')
    return op === 'material.draft.decide.request' ? ['confirm', 'dismiss'] : ['accept', 'dismiss'];
  if (key === 'mode')
    return op === 'work.step.rerun.request' ? ['cascade', 'single_step'] : ['cowork', 'auto'];
  if (key === 'kind') {
    if (op === 'plan.edge.advanced.add.request') return ['input', 'branch', 'sys'];
    if (op === 'plan.node.fork.request') return ['work', 'run', 'wait'];
    return [
      'work',
      'run',
      'planner',
      'branch_fork',
      'branch_merge',
      'lock_acquire',
      'lock_release',
      'wait',
      'land',
    ];
  }
  return Object.hasOwn(operationChoices, key)
    ? operationChoices[key as keyof typeof operationChoices]
    : undefined;
}
const attachment = {
  type: 'object',
  required: ['blob'],
  additionalProperties: false,
  properties: {
    name: string,
    blob: {
      type: 'object',
      additionalProperties: false,
      required: ['sha256', 'size', 'mime'],
      properties: { sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' }, size: integer, mime: string },
    },
  },
};
const permission = {
  type: 'object',
  required: ['mode'],
  additionalProperties: false,
  properties: {
    mode: { enum: permissionChoices.mode },
    rules: {
      type: 'array',
      items: {
        type: 'object',
        required: ['action', 'match'],
        additionalProperties: false,
        properties: {
          match: {
            type: 'object',
            additionalProperties: false,
            properties: { tool: string, category: { enum: permissionChoices.category } },
          },
          action: { enum: permissionChoices.action },
        },
      },
    },
  },
};
const positive = { type: 'integer', minimum: 1, maximum: 1000000 };
const wishRole = {
  ref: { type: 'string', description: '已有智能体或子规划的标识。临时角色填空字符串并指定 engine' },
  engine: { enum: EXTERNAL_CLI_ENGINES },
  assets: { type: 'object', properties: { rules: ids, skills: ids, mcp: ids }, additionalProperties: false },
  permission: { enum: permissionChoices.mode },
  model: { type: 'string' },
  modelConfig: object,
};
const wish = {
  type: 'object',
  required: [
    'name',
    'captain',
    'resources',
    'playbook',
    'requirements',
    'maxRounds',
    'maxMinutes',
    'watchdogMinutes',
  ],
  properties: {
    name: string,
    description: { type: 'string' },
    version: positive,
    research: { type: 'boolean' },
    captain: { type: 'object', required: ['ref'], properties: wishRole },
    resources: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: ['id', 'name', 'kind', 'ref', 'usage'],
        properties: {
          ...wishRole,
          id: string,
          name: string,
          kind: { enum: ['chat', 'flow'] },
          usage: { type: 'string' },
        },
      },
    },
    playbook: { type: 'string' },
    playbookRef: { type: 'string' },
    requirements: { type: 'string' },
    requirementsRef: { type: 'string' },
    maxRounds: positive,
    maxMinutes: positive,
    watchdogMinutes: positive,
  },
};
const types: Record<string, unknown> = {
  permission,
  attachments: { type: 'array', items: attachment, minItems: 1 },
  images: { type: 'array', items: attachment, minItems: 1 },
  source,
  owner: object,
  extraction: object,
  lead: {
    type: 'object',
    additionalProperties: false,
    required: ['engine', 'model'],
    properties: { engine: { type: 'string' }, model: { type: 'string' }, modelConfig: object },
  },
  act: { type: 'object', required: ['kind'], properties: { kind: { type: 'string' } } },
  rev: integer,
  wish,
  settings: object,
  flowRelay: object,
  relay: object,
  inlineFlow: object,
  sourceRefs: object,
  plannerInput: object,
  modelConfig: object,
  input: object,
  executor: object,
  session: object,
  selectionDecision: object,
  planningContext: object,
  expectedSidecarRevision: integer,
  wakeAtMs: integer,
  attempt: integer,
  tags: { type: 'array', items: string },
  lockIds: ids,
  planNodeIds: ids,
  confirmedNodeIds: ids,
  parentNodeIds: ids,
  blocks: { type: 'array', items: string },
  locks: ids,
  repos: ids,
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
      'draftFlowOnly',
    ].map((key) => [key, { type: 'boolean' }]),
  ),
  ...Object.fromEntries(
    ['relayChain', 'writes', 'items'].map((key) => [key, { type: 'array', items: object }]),
  ),
  value: {},
  nodeIds: ids,
  dependsOn: ids,
  offset: integer,
  limit: { type: 'integer', minimum: 1, maximum: 200 },
  revision: integer,
  ttlMs: { type: 'integer', minimum: 1000, maximum: 300000 },
  requestSeq: { type: 'integer', minimum: 1 },
  expectedSeq: integer,
  flowInput: object,
  document: object,
  display: object,
};
export function isGraphOperation(op: Operation) {
  return (
    graphOperations.some((name) => name === op) || op === 'plan.graph.apply' || op === 'plan.graph.preview'
  );
}

const streamPacks = [
  'draft',
  'execute',
  'assistant',
  'session',
  'recovery',
] as const satisfies readonly ToolPack[];
const queries = [
  'assistant.status',
  'plan.recovery.list',
  'plan.redraft.preview',
  'plan.node.completed.preview',
] as const satisfies readonly Operation[];
export type StreamOperation = Exclude<
  {
    [K in Operation]: (typeof operationCatalog)[K][0] extends (typeof streamPacks)[number] ? K : never;
  }[Operation],
  (typeof queries)[number]
>;
export function streamOperation(op: Operation): op is StreamOperation {
  return (
    streamPacks.some((pack) => pack === operationCatalog[op][0]) && !queries.some((query) => query === op)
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
function objectSchema(fields: readonly string[], operation?: string, root?: Operation) {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  if (operation) {
    properties['operation'] = { const: operation };
    required.push('operation');
  }
  for (const field of fields) {
    const key = field.replace(/\?$/, '');
    const choices = operationChoice(root, key);
    properties[key] =
      key === 'changes'
        ? {
            type: 'array',
            minItems: 1,
            maxItems: 100,
            items: { oneOf: graphOperations.map((op) => objectSchema(operationCatalog[op].slice(2), op)) },
          }
        : choices
          ? { enum: choices }
          : key === 'relay' && root === 'plan.node.advanced.update.request'
            ? { type: ['object', 'null'] }
            : key === 'source' && root === 'work.advanced.create.request'
              ? object
              : (types[key] ?? string);
    if (key === field) required.push(key);
  }
  return { type: 'object', properties, required, additionalProperties: false };
}

export function operationTools(packs: readonly ToolPack[]) {
  return visibleOperations(packs).map((operation) => ({
    name: toolName(operation),
    description: operationCatalog[operation][1],
    inputSchema: objectSchema(operationFields(operation), undefined, operation),
  }));
}
