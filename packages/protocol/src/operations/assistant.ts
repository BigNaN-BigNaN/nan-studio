import type { AssistantStep } from '../plan/state.js';
import { type Operation, operationCatalog } from './index.js';

// Planning output has a different authority from an operator tool. Some actions only
// propose changes. The value is the event-compatible representation used on replay.
export const assistantStepKinds = {
  'assistant.reply': 'reply',
  'assistant.clarify': 'request_human',
  'asset.flow.propose': 'draft_lite_flow',
  'material.draft.propose': 'draft_materials',
  'work.propose': 'spawn_work',
  'plan.wait.add': 'arm_wait',
  'plan.node.add': 'propose_branch',
  'plan.wish.add': 'propose_branch',
  'plan.run.add': 'propose_branch',
  'plan.template.add': 'propose_branch',
  'plan.branch.fork.add': 'propose_branch_fork',
  'plan.branch.merge.add': 'propose_branch_merge',
  'plan.lock.acquire.add': 'propose_lock_acquire',
  'plan.lock.release.add': 'propose_lock_release',
  'plan.join.add': 'propose_join',
  'plan.node.update': 'propose_patch_node',
  'plan.node.remove': 'propose_remove_node',
  'plan.node.alternative': 'propose_fork_alternative',
  'git.lease.suggest': 'suggest_land',
} as const satisfies Partial<
  Record<
    | Operation
    | 'assistant.reply'
    | 'assistant.clarify'
    | 'asset.flow.propose'
    | 'material.draft.propose'
    | 'work.propose'
    | 'plan.node.alternative'
    | 'git.lease.suggest',
    AssistantStep['kind']
  >
>;

export const proposalFields = {
  'assistant.reply': ['markdown'],
  'assistant.clarify': ['prompt', 'options?', 'questions?'],
  'asset.flow.propose': ['id', 'layer', 'flowJson'],
  'material.draft.propose': ['items'],
  'work.propose': ['title', 'goal', 'workspaceId', 'source', 'agentId?'],
  'plan.node.alternative': ['nodeId', 'title', 'goal?', 'reason?'],
  'git.lease.suggest': ['leaseId?', 'planNodeId?', 'reason?'],
} as const satisfies Record<Exclude<keyof typeof assistantStepKinds, Operation>, readonly string[]>;

type Named = keyof typeof assistantStepKinds;
const edits = [
  'plan.reference.add',
  'plan.reference.remove',
  'plan.edge.add',
  'plan.node.bind_flow',
] as const satisfies readonly Operation[];
const supported = [...(Object.keys(assistantStepKinds) as Named[]), ...edits];
const extra: Partial<Record<Named, readonly string[]>> = {
  'plan.node.add': [
    'parentNodeId?',
    'agentId?',
    'sourceRefs?',
    'inlineFlow?',
    'deriveFlow?',
    'relayPrompt?',
    'includeGate?',
  ],
  'plan.node.update': ['agentId?', 'sourceRefs?', 'reason?', 'includeGate?'],
  'plan.node.remove': ['reason?'],
  'plan.wish.add': ['parentNodeId?'],
  'plan.run.add': ['parentNodeId?'],
  'plan.wait.add': ['parentNodeId?', 'wakeAtMs?'],
  'plan.template.add': ['parentNodeId?'],
  'plan.branch.merge.add': ['landingStyle?', 'releaseAfter?'],
  'plan.lock.release.add': ['dependsOn?'],
};
function fields(op: (typeof supported)[number]): readonly string[] {
  if (Object.hasOwn(proposalFields, op)) return proposalFields[op as keyof typeof proposalFields];
  return [
    ...operationCatalog[op as Operation]
      .slice(2)
      .filter((k) => k !== 'etag')
      .map((k) =>
        k === 'tempId?' &&
        ['plan.node.add', 'plan.template.add', 'plan.wish.add', 'plan.run.add'].includes(op)
          ? 'tempId'
          : k,
      ),
    ...(extra[op as Named] ?? []),
  ];
}

export const assistantProposals = supported.map((operation) => ({ operation, fields: fields(operation) }));
