import type { AnyCommand } from '../client.js';
import type { JsonValue } from '../kernel/json.js';
import { canvasOperations, materialOperations } from './canvas.js';
import { observeOperations, runOperations, workOperations } from './execution.js';
import { assistantOperations, planOperations } from './planning.js';
import { assetOperations, gitOperations, lockOperations, workspaceOperations } from './workspace.js';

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
export const commandOwners = {
  'work.create': 'work',
  'work.start': 'work',
  'node.approve': 'work',
  'node.reject': 'work',
  'node.retry': 'work',
  'node.rerun': 'work',
  'node.cowork_signoff': 'work',
  'work.stage_append': 'work',
  'blackboard.patch': 'work',
  'work.cancel': 'work',
  'work.update_meta': 'work',
  'run.create': 'run',
  'run.send': 'run',
  'run.abort': 'run',
  'run.close': 'run',
  'run.handoff': 'run',
  'run.update_meta': 'run',
  'permission.decide': 'run',
  'lease.mount': 'git',
  'lease.sync': 'git',
  'lease.commit': 'git',
  'lease.set_target_branch': 'git',
  'lease.land': 'git',
  'lease.continue_landing': 'git',
  'lease.abort_landing': 'git',
  'lease.release': 'git',
  'plan.create': 'plan',
  'plan.branch_add': 'plan',
  'plan.branch_patch': 'plan',
  'plan.edge_add': 'plan',
  'plan.edge_remove': 'plan',
  'plan.completed_node_delete': 'plan',
  'plan.subgraph_redraft': 'plan',
  'plan.node_retry': 'plan',
  'plan.recovery_reset': 'plan',
  'plan.recovery_cancel': 'plan',
  'plan.recovery_dismiss': 'plan',
  'plan.repair_confirm': 'plan',
  'plan.branch_confirm': 'plan',
  'plan.branch_remove': 'plan',
  'plan.branch_fork_alternative': 'plan',
  'plan.proposal_resolve': 'assistant',
  'plan.flow_draft_resolve': 'assistant',
  'plan.material_draft_resolve': 'material',
  'plan.join_add': 'plan',
  'plan.join_patch': 'plan',
  'plan.join_remove': 'plan',
  'plan.wait_feed': 'plan',
  'plan.set_isolation': 'plan',
  'plan.set_assist': 'plan',
  'plan.set_settings': 'plan',
  'plan.ask_next': 'assistant',
  'plan.claim_handoff': 'plan',
  'plan.pause': 'plan',
  'plan.resume': 'plan',
  'plan.close': 'plan',
  'plan.update_meta': 'plan',
  'plan.lock_release_manual': 'plan',
  'assistant.chat': 'assistant',
  'assistant.abort': 'assistant',
  'assistant.reset': 'assistant',
} as const satisfies Record<AnyCommand['type'], OperationModule>;
export const commandTypes = Object.keys(commandOwners) as [AnyCommand['type'], ...AnyCommand['type'][]];

export type GraphChange =
  | { operation: 'plan.wait.add'; title: string; reason: string; tempId?: string }
  | {
      operation: 'plan.template.add';
      title: string;
      goal: string;
      flowId: string;
      etag: string;
      flowInput?: Record<string, JsonValue>;
      tempId?: string;
    }
  | { operation: 'plan.node.add'; title: string; goal?: string; tempId?: string }
  | { operation: 'plan.node.update'; nodeId: string; title?: string; goal?: string }
  | { operation: 'plan.node.remove'; nodeId: string }
  | {
      operation: 'plan.node.bind_flow';
      nodeId: string;
      flowId: string;
      etag: string;
      flowInput?: Record<string, JsonValue>;
    }
  | { operation: 'plan.edge.add'; fromNodeId: string; toNodeId: string }
  | { operation: 'plan.edge.remove'; edgeId: string }
  | { operation: 'plan.join.add'; title: string; dependsOn: string[]; tempId?: string }
  | {
      operation: 'plan.reference.add' | 'plan.reference.remove';
      targetNodeId: string;
      source:
        | { kind: 'node'; nodeId: string; slot?: string; round?: number }
        | { kind: 'material'; materialId: string };
    };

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
  'human',
  'admin',
] as const;
export type ToolPack = (typeof toolPacks)[number];
export type OperationDefinitions<M extends OperationModule> = Partial<
  Record<`${M}.${string}`, readonly [ToolPack, string, ...string[]]>
>;

export const operationCatalog = {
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
export function visibleOperations(packs: readonly ToolPack[]) {
  return (Object.keys(operationCatalog) as Operation[]).filter((name) => {
    const pack = operationCatalog[name][0];
    if (pack !== 'view' && !packs.includes(pack)) return false;
    if (name === 'assistant.chat') return packs.includes('draft') && packs.includes('execute');
    if (name === 'assistant.proposal.resolve') return packs.includes('draft');
    if (name === 'plan.node.retry' || name === 'plan.recovery.reset') return packs.includes('execute');
    return true;
  });
}
