import type { StageExecutionMode } from '../config/stage-contract.js';
import type { ExecutorSpec, SessionSpec } from '../flow/ir.js';
import type { FlowSource } from '../flow/source.js';
import type { Attachment } from '../kernel/blob.js';
import type { AgentRef, NodeId, WorkId, WorkspaceId } from '../kernel/brand.js';
import type { JsonValue } from '../kernel/json.js';
import type { FileVersionRef } from './state.js';

export type WorkCommand =
  | {
      readonly type: 'work.create';
      readonly workId?: WorkId;
      readonly title: string;
      readonly goal: string;
      readonly source: FlowSource;
      readonly workspaceId?: WorkspaceId;
      readonly input?: Readonly<Record<string, JsonValue>>;
      readonly dispatchKey?: string;
    }
  | {
      readonly type: 'work.start';
      readonly workId: WorkId;
    }
  | {
      readonly type: 'node.approve';
      readonly decision?: boolean;
      readonly workId: WorkId;
      readonly nodeId: NodeId;
      readonly attempt: number;
      readonly comment?: string;
      readonly images?: readonly Attachment[];
    }
  | {
      readonly type: 'node.reject';
      readonly workId: WorkId;
      readonly nodeId: NodeId;
      readonly attempt: number;
      readonly reason: string;
      readonly images?: readonly Attachment[];
      readonly targetNodeId?: NodeId;
    }
  | {
      readonly type: 'node.retry';
      readonly workId: WorkId;
      readonly nodeId: NodeId;
      readonly attempt: number;
    }
  | {
      readonly type: 'node.rerun';
      readonly workId: WorkId;
      readonly nodeId: NodeId;
      readonly attempt: number;
      readonly mode: 'cascade' | 'single_step';
    }
  | {
      readonly type: 'node.cowork_signoff';
      readonly workId: WorkId;
      readonly nodeId: NodeId;
      readonly attempt: number;
      readonly seenSeq?: number;
      readonly comment?: string;
      readonly summary?: string;
      readonly writes?: readonly { readonly name: string; readonly value: JsonValue | FileVersionRef }[];
    }
  | {
      readonly type: 'work.stage_append';
      readonly workId: WorkId;
      readonly nodeId?: NodeId;
      readonly name: string;
      readonly stageId?: string;
      readonly mode?: StageExecutionMode;
      readonly agentRef?: AgentRef;
      readonly prompt?: string;
      readonly executor?: ExecutorSpec;
      readonly afterNodeId?: NodeId;
      readonly beforeNodeId?: NodeId;
      readonly session?: SessionSpec;
      readonly workspace?: WorkspaceId;
      readonly autoMount?: boolean;
      readonly locks?: readonly string[];
      readonly seenSeq?: number;
    }
  | {
      readonly type: 'blackboard.patch';
      readonly workId: WorkId;
      readonly name: string;
      readonly value: JsonValue;
      readonly seenSeq: number;
      readonly note?: string;
    }
  | {
      readonly type: 'work.cancel';
      readonly workId: WorkId;
      readonly reason?: string;
    }
  | {
      readonly type: 'work.update_meta';
      readonly workId: WorkId;
      readonly title?: string;
      readonly pinned?: boolean;
      readonly tags?: readonly string[];
    };
