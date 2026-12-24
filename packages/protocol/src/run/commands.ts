import type { Attachment } from '../kernel/blob.js';
import type {
  AgentId,
  LeaseId,
  PlanId,
  PlanNodeId,
  RequestId,
  RunId,
  TurnId,
  WorkspaceId,
} from '../kernel/brand.js';
import type { EngineId, PermissionPolicy } from './state.js';

export type RunCommand =
  | {
      readonly type: 'run.create';
      readonly runId?: RunId;
      readonly agentId: AgentId;
      readonly workspaceId: WorkspaceId;
      readonly title?: string;
      readonly engine?: EngineId;
      readonly modelConfig?: import('../config/model.js').ModelConfig;
      readonly model?: string;
      readonly permission?: PermissionPolicy;
      readonly cwd?: string;
      readonly leaseId?: LeaseId;
      readonly planId?: PlanId;
      readonly planNodeId?: PlanNodeId;
      readonly dispatchKey?: string;
    }
  | {
      readonly type: 'run.send';
      readonly runId: RunId;
      readonly text: string;
      readonly images?: readonly Attachment[];
    }
  | {
      readonly type: 'run.abort';
      readonly runId: RunId;
      readonly turnId?: TurnId;
      readonly reason?: string;
    }
  | {
      readonly type: 'run.close';
      readonly runId: RunId;
      readonly reason?: string;
    }
  | {
      readonly type: 'run.handoff';
      readonly runId: RunId;
      readonly note?: string;
    }
  | {
      readonly type: 'run.update_meta';
      readonly runId: RunId;
      readonly title?: string;
      readonly pinned?: boolean;
      readonly tags?: readonly string[];
    }
  | {
      readonly type: 'permission.decide';
      readonly runId: RunId;
      readonly requestId: RequestId;
      readonly decision: 'allow' | 'deny';
      readonly remember?: 'turn' | 'run';
    };
