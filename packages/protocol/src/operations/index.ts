import { canvasOperations, materialOperations } from './canvas.js';
import { observeOperations, runOperations, workOperations } from './execution.js';
import { graphDefinitions } from './graph.js';
import { assistantOperations, planOperations } from './planning.js';
import { reviewOperations } from './review.js';
import { assetOperations, gitOperations, lockOperations, workspaceOperations } from './workspace.js';

export * from './commands.js';
export { type GraphChange, graphOperations } from './graph.js';
export * from './review.js';

export type OperationModule =
  | 'workspace'
  | 'asset'
  | 'plan'
  | 'assistant'
  | 'material'
  | 'canvas'
  | 'work'
  | 'run'
  | 'git'
  | 'lock'
  | 'observe'
  | 'engine'
  | 'admin';
export const toolPacks = [
  'view',
  'draft',
  'execute',
  'assistant',
  'canvas',
  'asset',
  'session',
  'recovery',
  'results',
  'engineering',
  'exchange',
  'files',
  'definitions',
  'review',
  'human',
  'admin',
] as const;
export type ToolPack = (typeof toolPacks)[number];
export type OperationDefinitions<M extends OperationModule> = Partial<
  Record<`${M}.${string}`, readonly [ToolPack, string, ...string[]]>
>;

export const operationCatalog = {
  ...graphDefinitions,
  ...reviewOperations,
  ...planOperations,
  ...assistantOperations,
  ...workOperations,
  ...runOperations,
  ...observeOperations,
  ...assetOperations,
  ...workspaceOperations,
  ...lockOperations,
  ...gitOperations,
  ...materialOperations,
  ...canvasOperations,
} as const;

export type Operation = keyof typeof operationCatalog;
export type OperationRequest = {
  operation: Operation;
  input?: Record<string, unknown>;
};
export function toolName(operation: Operation) {
  return 'nan_' + operation.replaceAll('.', '_');
}
const extraPacks: Partial<Record<Operation, readonly ToolPack[]>> = {
  'material.extract': ['canvas'],
  'assistant.chat': ['draft', 'execute'],
  'assistant.proposal.resolve': ['draft'],
  'plan.node.retry': ['execute'],
  'plan.recovery.reset': ['execute'],
};
export function requiredPacks(name: Operation): readonly ToolPack[] {
  return [operationCatalog[name][0], ...(extraPacks[name] ?? [])];
}
export function visibleOperations(packs: readonly ToolPack[]) {
  return (Object.keys(operationCatalog) as Operation[]).filter((name) =>
    requiredPacks(name).every((pack) => pack === 'view' || packs.includes(pack)),
  );
}
