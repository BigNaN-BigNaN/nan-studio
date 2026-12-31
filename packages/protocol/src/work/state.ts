import type { FrozenAgent } from '../config/types.js';
import type { ExecutorSpec, FlowIR } from '../flow/ir.js';
import type { PlanSource } from '../flow/source.js';
import type { Attachment, BlobRef } from '../kernel/blob.js';
import type {
  EdgeId,
  LeaseId,
  LockBucketId,
  NodeId,
  RunId,
  TurnId,
  WorkId,
  WorkspaceId,
} from '../kernel/brand.js';
import type { StudioError } from '../kernel/error.js';
import type { JsonValue } from '../kernel/json.js';
import type { LogRef } from '../kernel/stream.js';
import type { ActiveTimingState } from '../kernel/timing.js';
import type { TokenUsage } from '../run/state.js';

export type WorkStatus = 'draft' | 'running' | 'awaiting_approval' | 'failed' | 'completed' | 'cancelled';

export type StartCause = 'initial' | 'retry' | 'reject' | 'loop' | 'rerun' | 'recovered';

export type WaitReason =
  | { readonly kind: 'lock'; readonly bucket: LockBucketId }
  | { readonly kind: 'lease'; readonly workspaceId: WorkspaceId };

export interface GateContext {
  readonly sourceNodeIds?: readonly NodeId[];
  readonly form: 'report' | 'diff' | 'both' | 'plain';
  readonly summary?: string;
  readonly rejectTargets: readonly NodeId[];
  readonly defaultRejectTarget?: NodeId;
}

export interface NodeOutput {
  readonly deliveries?: readonly import('../federation/types.js').ArtifactTransferRef[];
  readonly summary?: string;
  readonly logRef?: LogRef;
  readonly artifacts?: readonly BlobRef[];
}

export interface AttemptRecord {
  readonly attempt: number;
  readonly turnId: TurnId | null;
  readonly runId: RunId | null;
  readonly startedAtMs: number;
  readonly endedAtMs: number;
  readonly result: 'completed' | 'failed' | 'rejected' | 'aborted' | 'reset' | 'cancelled';
  readonly cause: StartCause;
  readonly output?: NodeOutput;
  readonly error?: StudioError;
  readonly comment?: string;
  readonly images?: readonly Attachment[];
  readonly exit?: string;
  readonly rejection?: {
    readonly reason: string;
    readonly targetNodeId: NodeId;
    readonly targetAttempt?: number;
  };
}

export type PendingWorkRecovery =
  { readonly kind: 'rerun' } | { readonly kind: 'resume'; readonly turnId: TurnId; readonly runId: RunId };

/** Why a queued node will start, when its history alone cannot tell. */
export interface PendingNodeStart {
  readonly cause: StartCause;
  readonly staleNodeIds?: readonly NodeId[];
}

/** Read-side details for the node's current turn. Live output uses the turn stream. */
export interface NodeRuntimeDetails {
  readonly modelProjection?: import('../config/model.js').ModelProjection;
  readonly resolvedModelConfig?: import('../config/model.js').ResolvedModelConfig;
  readonly model?: string;
  readonly usage?: TokenUsage;
  readonly timing?: ActiveTimingState;
}

interface NodeBase {
  readonly id: NodeId;
  readonly attempt: number;
  readonly history: readonly AttemptRecord[];
  readonly stale: boolean;
  readonly runtime?: NodeRuntimeDetails;
}

export type NodeState =
  | (NodeBase & { readonly status: 'pending' })
  | (NodeBase & {
      readonly status: 'queued';
      readonly since: number;
      readonly waitingFor: readonly WaitReason[];
      readonly pendingRecovery?: PendingWorkRecovery;
      readonly pendingStart?: PendingNodeStart;
      readonly pendingContinuation?: {
        readonly turnId: TurnId;
        readonly runId: RunId;
        readonly mode?: 'auto' | 'cowork';
        readonly cause?: StartCause;
        readonly output?: NodeOutput;
      };
    })
  | (NodeBase & {
      readonly status: 'running';
      readonly turnId: TurnId;
      readonly runId: RunId | null;
      readonly startedAtMs: number;
      readonly cause?: StartCause;
      readonly awaitingPermission?: boolean;
    })
  | (NodeBase & {
      readonly status: 'awaiting';
      readonly startedAtMs: number;
      readonly context: GateContext;
      readonly cause?: StartCause;
    })
  | (NodeBase & {
      readonly status: 'coworking';
      readonly turnId: TurnId;
      readonly runId: RunId | null;
      readonly startedAtMs: number;
      readonly cause?: StartCause;
      readonly output?: NodeOutput;
    })
  | (NodeBase & { readonly status: 'completed'; readonly exit?: string; readonly output?: NodeOutput })
  | (NodeBase & {
      readonly status: 'failed';
      readonly turnId: TurnId | null;
      readonly runId: RunId | null;
      readonly error: StudioError;
      readonly cause?: StartCause;
    })
  | (NodeBase & {
      readonly status: 'stopped';
      readonly turnId: TurnId;
      readonly runId: RunId | null;
      readonly mode?: 'auto' | 'cowork';
      readonly cause?: StartCause;
      readonly output?: NodeOutput;
    })
  | (NodeBase & { readonly status: 'cancelled' });

/** A previous attempt cannot supply the current conversation or its delivery. */
export function currentNodeTurn(node: NodeState | undefined) {
  if (!node) return undefined;
  if ('turnId' in node) return node;
  if (node.status === 'queued') return node.pendingContinuation;
  if (node.status !== 'completed' && node.status !== 'cancelled') return undefined;
  const last = node.history.at(-1);
  return last?.attempt === node.attempt ? last : undefined;
}

export interface FileVersionRef {
  readonly path: string;
  readonly sha256: string;
  readonly head?: Readonly<Record<string, JsonValue>>;
}

export interface BlackboardWrite {
  readonly seq: number;
  readonly name: string;
  readonly value: JsonValue | FileVersionRef;
  readonly by: { readonly nodeId: NodeId; readonly attempt: number } | 'human';
  readonly voided: boolean;
}

export interface BlackboardState {
  readonly writes: readonly BlackboardWrite[];
  readonly lockedSeq?: number;
}

export type ResolvedInput =
  | { readonly kind: 'value'; readonly value: JsonValue }
  | {
      readonly kind: 'output';
      readonly nodeId: NodeId;
      readonly summary?: string;
      readonly logRef?: LogRef;
      readonly artifacts?: readonly BlobRef[];
    }
  | { readonly kind: 'file'; readonly ref: FileVersionRef }
  | { readonly kind: 'blob'; readonly attachments: readonly Attachment[] }
  | { readonly kind: 'missing' };

export interface RunNodeInput {
  readonly work: { readonly id: WorkId; readonly title: string; readonly goal: string };
  readonly node: {
    readonly id: NodeId;
    readonly name: string;
    readonly attempt: number;
    readonly cause: StartCause;
    readonly turnId: TurnId;
  };
  readonly executor: ExecutorSpec;
  readonly inputs: Readonly<Record<string, ResolvedInput>>;
  readonly feedback: readonly {
    readonly reason: string;
    readonly atMs: number;
    readonly images?: readonly Attachment[];
  }[];
}

export interface WorkWorkspaceBinding {
  readonly serial?: boolean;
  readonly leaseId: LeaseId | null;
  readonly cwd: string;
}

export interface WorkDefinitions {
  readonly configGeneration: number;
  readonly nodeAgents?: Readonly<Record<string, FrozenAgent>>;
  readonly nodeModelConfigs?: Readonly<Record<string, import('../config/model.js').ResolvedModelConfig>>;
  readonly agents: Readonly<Record<string, FrozenAgent>>;
}

/** Read projection only. Rebuilt from the current snapshot, never persisted in events. */
export interface WorkConversation {
  /** Forward producers for older or settled gates with no recorded source list. */
  readonly gateSources?: Readonly<Record<string, readonly NodeId[]>>;
  readonly preferredStep: NodeId | null;
  readonly lastOutputStep: NodeId | null;
  readonly retry: readonly NodeId[];
  readonly cascade: readonly NodeId[];
  readonly cancel: boolean;
}

export interface WorkState {
  readonly conversation?: WorkConversation;
  readonly id: WorkId;
  readonly title: string;
  readonly goal: string;
  readonly plan: FlowIR;
  readonly planSource: PlanSource;
  readonly definitions: WorkDefinitions;
  readonly status: WorkStatus;
  readonly nodes: Readonly<Record<NodeId, NodeState>>;
  readonly loopCounters: Readonly<Record<EdgeId, number>>;
  readonly haltedForks: readonly NodeId[];
  readonly blackboard: BlackboardState;
  readonly input: Readonly<Record<string, JsonValue>>;
  readonly workspaces: Readonly<Record<WorkspaceId, WorkWorkspaceBinding>>;
  readonly workspaceId?: WorkspaceId;
  readonly dispatchKey?: string;
  readonly pinned?: boolean;
  readonly pinnedAtMs?: number;
  readonly tags?: readonly string[];
  readonly heldLocks: readonly LockBucketId[];
  readonly lastSeq: number;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly endedAtMs?: number;
  readonly timing?: ActiveTimingState;
}
