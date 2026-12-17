import type { FlowSource } from '../flow/source.js';
import type { NodeId, WorkId, WorkspaceId } from '../kernel/brand.js';
import type { JsonValue } from '../kernel/json.js';

export type WorkCommand =
  | {
      readonly type: 'work.create';
      readonly workId?: WorkId;
      readonly title: string;
      readonly goal: string;
      readonly source: FlowSource;
      readonly workspaceId?: WorkspaceId;
      readonly input?: Readonly<Record<string, JsonValue>>;
    }
  | {
      readonly type: 'work.start';
      readonly workId: WorkId;
    }
  | {
      readonly type: 'node.approve';
      readonly workId: WorkId;
      readonly nodeId: NodeId;
      readonly attempt: number;
      readonly comment?: string;
    }
  | {
      readonly type: 'node.reject';
      readonly workId: WorkId;
      readonly nodeId: NodeId;
      readonly attempt: number;
      readonly reason: string;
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
