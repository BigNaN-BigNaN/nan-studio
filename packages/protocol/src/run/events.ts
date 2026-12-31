import type { Attachment, BlobRef } from '../kernel/blob.js';
import type { RequestId, RunId, TurnId, WorkId } from '../kernel/brand.js';
import type { EventEnvelope } from '../kernel/envelope.js';
import type { StudioError } from '../kernel/error.js';
import type { LogRef } from '../kernel/stream.js';
import type {
  PermissionPolicy,
  RunConfig,
  RunLockWaitInfo,
  RunOrigin,
  TokenUsage,
  ToolCategory,
  TurnOrigin,
} from './state.js';

export type RunRedirectReason =
  | 'engine_no_resume'
  | 'engine_mismatch'
  | 'model_mismatch'
  | 'cwd_changed'
  | 'no_session'
  | 'run_busy'
  | 'run_closed';

export type RunEvent =
  | {
      readonly type: 'run.opened';
      readonly payload: {
        readonly runId: RunId;
        readonly title: string;
        readonly origin: RunOrigin;
        readonly config: RunConfig;
        readonly dispatchKey?: string;
      };
    }
  | {
      readonly type: 'run.session_bound';
      readonly payload: {
        readonly turnId: TurnId;
        readonly sessionId: string;
      };
    }
  | {
      readonly type: 'turn.started';
      readonly payload: {
        readonly turnId: TurnId;
        readonly index: number;
        readonly origin: TurnOrigin;
        readonly session: 'new' | 'resumed';
        readonly resolvedModelConfig?: import('../config/model.js').ResolvedModelConfig;
        readonly model: string;
        readonly permission: PermissionPolicy;
        readonly inputRef: BlobRef;
        readonly images?: readonly Attachment[];
      };
    }
  | {
      readonly type: 'turn.redirected';
      readonly payload: {
        readonly turnId: TurnId;
        readonly reason: RunRedirectReason;
        readonly toRunId: RunId;
      };
    }
  | {
      readonly type: 'turn.completed';
      readonly payload: {
        readonly turnId: TurnId;
        readonly summary: string;
        /** Long work results only. Older events contain just the preview. */
        readonly finalText?: string;
        readonly usage?: TokenUsage;
        readonly logRef: LogRef;
        readonly transcriptRef: BlobRef;
      };
    }
  | {
      readonly type: 'turn.failed';
      readonly payload: {
        readonly turnId: TurnId;
        readonly error: StudioError;
        readonly usage?: TokenUsage;
        readonly logRef?: LogRef;
        readonly transcriptRef?: BlobRef;
      };
    }
  | {
      readonly type: 'turn.abort_requested';
      readonly payload: {
        readonly turnId: TurnId;
        readonly reason: string;
      };
    }
  | {
      readonly type: 'turn.aborted';
      readonly payload: {
        readonly turnId: TurnId;
        readonly reason: string;
        readonly usage?: TokenUsage;
        readonly logRef?: LogRef;
        readonly transcriptRef?: BlobRef;
        readonly cause?: 'user_stop' | 'execution_abort';
      };
    }
  | {
      readonly type: 'turn.interrupted';
      readonly payload: {
        readonly turnId: TurnId;
      };
    }
  | {
      readonly type: 'turn.resumed';
      readonly payload: {
        readonly turnId: TurnId;
      };
    }
  | {
      readonly type: 'permission.requested';
      readonly payload: {
        readonly turnId: TurnId;
        readonly requestId: RequestId;
        readonly tool: string;
        readonly category: ToolCategory;
        readonly summary: string;
      };
    }
  | {
      readonly type: 'permission.decided';
      readonly payload: {
        readonly requestId: RequestId;
        readonly decision: 'allow' | 'deny';
        readonly remember?: 'turn' | 'run';
        /** `grant`: answered by an earlier human decision that covers this tool. */
        readonly by: 'human' | 'grant';
      };
    }
  | {
      readonly type: 'run.handoff_requested';
      readonly payload: {
        readonly draftWorkId: WorkId;
        readonly note?: string;
      };
    }
  | {
      readonly type: 'run.meta_updated';
      readonly payload: {
        readonly title?: string;
        readonly pinned?: boolean;
        readonly pinnedAtMs?: number | null;
        readonly tags?: readonly string[];
      };
    }
  | {
      readonly type: 'run.lock_wait_updated';
      readonly payload: {
        readonly lockWait: RunLockWaitInfo | null;
      };
    }
  | {
      readonly type: 'run.closed';
      readonly payload: {
        readonly reason: string;
      };
    };

export type RunEventEnvelope = EventEnvelope<RunEvent['type'], RunEvent['payload']>;
