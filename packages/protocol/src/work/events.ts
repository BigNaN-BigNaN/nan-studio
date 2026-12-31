import type { FrozenAgent } from '../config/types.js';
import type { FlowIR, FlowNode } from '../flow/ir.js';
import type { PlanSource } from '../flow/source.js';
import type { Attachment } from '../kernel/blob.js';
import type {
  EdgeId,
  LeaseId,
  LockBucketId,
  NodeId,
  RequestId,
  RunId,
  TurnId,
  WorkId,
  WorkspaceId,
} from '../kernel/brand.js';
import type { EventEnvelope } from '../kernel/envelope.js';
import type { StudioError } from '../kernel/error.js';
import type { JsonValue } from '../kernel/json.js';
import type { LogRef } from '../kernel/stream.js';
import type {
  FileVersionRef,
  GateContext,
  NodeOutput,
  PendingNodeStart,
  PendingWorkRecovery,
  StartCause,
  WaitReason,
  WorkDefinitions,
  WorkWorkspaceBinding,
} from './state.js';

export type WorkEvent =
  | {
      readonly type: 'work.created';
      readonly payload: {
        readonly workId: WorkId;
        readonly title: string;
        readonly goal: string;
        readonly plan: FlowIR;
        readonly planSource: PlanSource;
        readonly input: Readonly<Record<string, JsonValue>>;
        readonly definitions: WorkDefinitions;
        readonly workspaces?: Readonly<
          Record<WorkspaceId, { readonly leaseId: LeaseId | null; readonly cwd: string }>
        >;
        readonly workspaceId?: WorkspaceId;
        readonly dispatchKey?: string;
      };
    }
  | {
      readonly type: 'work.started';
      readonly payload: Record<string, never>;
    }
  | {
      readonly type: 'node.queued';
      readonly payload: {
        readonly nodeId: NodeId;
        readonly waitingFor: readonly WaitReason[];
        readonly pendingRecovery?: PendingWorkRecovery;
        readonly pendingStart?: PendingNodeStart;
        readonly pendingContinuation?: {
          readonly turnId: TurnId;
          readonly runId: RunId;
        };
      };
    }
  | {
      readonly type: 'node.started';
      readonly payload: {
        readonly nodeId: NodeId;
        readonly attempt: number;
        readonly cause: StartCause;
        readonly turnId?: TurnId | null;
        readonly runId?: RunId | null;
        readonly session?: { readonly mode: 'new' | 'continue'; readonly reason?: string };
        readonly staleNodeIds?: readonly NodeId[];
      };
    }
  | {
      readonly type: 'node.awaiting';
      readonly payload: {
        readonly nodeId: NodeId;
        readonly attempt: number;
        readonly context: GateContext;
      };
    }
  | {
      readonly type: 'node.coworking';
      readonly payload: {
        readonly nodeId: NodeId;
        readonly attempt: number;
        readonly turnId: TurnId;
        readonly runId: RunId | null;
        readonly output?: NodeOutput;
        readonly writes?: readonly { readonly name: string; readonly value: JsonValue | FileVersionRef }[];
      };
    }
  | {
      readonly type: 'node.cowork_signed_off';
      readonly payload: {
        readonly nodeId: NodeId;
        readonly attempt: number;
        readonly lockedSeq: number;
        readonly comment?: string;
      };
    }
  | {
      readonly type: 'work.stage_appended';
      readonly payload: {
        readonly node: FlowNode;
        readonly plan: FlowIR;
        readonly resetNodeIds?: readonly NodeId[];
        readonly agent?: FrozenAgent;
        readonly workspaceBinding?: {
          readonly workspaceId: WorkspaceId;
          readonly binding: WorkWorkspaceBinding;
        };
      };
    }
  | {
      readonly type: 'node.completed';
      readonly payload: {
        readonly nodeId: NodeId;
        readonly attempt: number;
        readonly by: 'runner' | 'human' | 'engine';
        readonly turnId?: TurnId | null;
        readonly runId?: RunId | null;
        readonly exit?: string;
        readonly output?: NodeOutput;
        readonly writes?: readonly { readonly name: string; readonly value: JsonValue | FileVersionRef }[];
        readonly comment?: string;
        readonly images?: readonly Attachment[];
      };
    }
  | {
      readonly type: 'node.failed';
      readonly payload: {
        readonly nodeId: NodeId;
        readonly turnId: TurnId | null;
        readonly runId: RunId | null;
        readonly attempt: number;
        readonly error: StudioError;
        readonly logRef?: LogRef;
        readonly cancelledLockBuckets?: readonly LockBucketId[];
      };
    }
  | {
      readonly type: 'node.aborted';
      readonly payload: {
        readonly nodeId: NodeId;
        readonly attempt: number;
        readonly reason: 'fail_fast';
      };
    }
  | {
      readonly type: 'node.turn_stopped';
      readonly payload: {
        readonly nodeId: NodeId;
        readonly turnId: TurnId;
        readonly runId: RunId | null;
        readonly attempt: number;
        readonly mode?: 'auto' | 'cowork';
        readonly output?: NodeOutput;
        readonly cancelledLockBuckets?: readonly LockBucketId[];
      };
    }
  | {
      readonly type: 'node.turn_continued';
      readonly payload: {
        readonly nodeId: NodeId;
        readonly turnId: TurnId;
        readonly runId: RunId;
        readonly attempt: number;
      };
    }
  | {
      readonly type: 'node.resumed';
      readonly payload: {
        readonly nodeId: NodeId;
        readonly attempt: number;
        readonly turnId: TurnId;
        readonly runId: RunId;
      };
    }
  | {
      readonly type: 'node.permission_paused';
      readonly payload: {
        readonly nodeId: NodeId;
        readonly requestId: RequestId;
      };
    }
  | {
      readonly type: 'node.permission_resumed';
      readonly payload: {
        readonly nodeId: NodeId;
        readonly requestId: RequestId;
      };
    }
  | {
      readonly type: 'flow.rewound';
      readonly payload: {
        readonly edgeId: EdgeId | null;
        readonly kind: 'reject' | 'loop' | 'rerun';
        readonly count: number;
        readonly sourceNodeId: NodeId;
        readonly targetNodeId: NodeId;
        readonly resetNodeIds: readonly NodeId[];
        readonly reason?: string;
        readonly images?: readonly Attachment[];
        readonly by: 'human' | 'engine';
      };
    }
  | {
      readonly type: 'fork.halted';
      readonly payload: { readonly forkId: NodeId };
    }
  | {
      readonly type: 'fork.resumed';
      readonly payload: { readonly forkId: NodeId };
    }
  | {
      readonly type: 'blackboard.patched';
      readonly payload: {
        readonly name: string;
        readonly value: JsonValue;
        readonly note?: string;
      };
    }
  | {
      readonly type: 'lock.granted';
      readonly payload: { readonly bucket: LockBucketId };
    }
  | {
      readonly type: 'lock.released';
      readonly payload: { readonly bucket: LockBucketId; readonly reason?: string };
    }
  | {
      readonly type: 'workspace.bound';
      readonly payload: {
        readonly workspaceId: WorkspaceId;
        readonly leaseId: LeaseId | null;
        readonly cwd: string;
      };
    }
  | {
      readonly type: 'workspace.unbound';
      readonly payload: { readonly workspaceId: WorkspaceId; readonly cwd: string };
    }
  | {
      readonly type: 'work.completed';
      readonly payload: Record<string, never>;
    }
  | {
      readonly type: 'work.cancelled';
      readonly payload: {
        readonly reason?: string;
        readonly cancelledNodeIds: readonly NodeId[];
        readonly abortedTurnIds: readonly TurnId[];
      };
    }
  | {
      readonly type: 'work.meta_updated';
      readonly payload: {
        readonly title?: string;
        readonly pinned?: boolean;
        readonly pinnedAtMs?: number | null;
        readonly tags?: readonly string[];
      };
    };

export type WorkEventEnvelope = EventEnvelope<WorkEvent['type'], WorkEvent['payload']>;
