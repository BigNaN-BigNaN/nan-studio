import type { Attachment, BlobRef } from '../kernel/blob.js';
import type {
  AgentId,
  LeaseId,
  LockBucketId,
  NodeId,
  PlanId,
  PlanNodeId,
  RequestId,
  RunId,
  TurnId,
  WorkId,
  WorkspaceId,
} from '../kernel/brand.js';
import type { StudioError } from '../kernel/error.js';
import type { LogRef } from '../kernel/stream.js';
import type { ActiveTimingState } from '../kernel/timing.js';

export type EngineId = 'agy' | 'cursor' | 'codebuddy' | 'codex' | 'native';

export type ExternalCliEngineId = 'agy' | 'cursor' | 'codebuddy' | 'codex';

export const EXTERNAL_CLI_ENGINES: readonly ExternalCliEngineId[] = ['agy', 'cursor', 'codebuddy', 'codex'];

export interface EngineModelOption {
  readonly id: string;
  readonly capabilities?: import('../config/model.js').ModelCapabilities;
  readonly label: string;
}

export type CliToolAction = 'install' | 'update';
export type CodebuddyLoginMethod = 'iOA' | 'internal' | 'external';
export type CodebuddyApiKeyEnv = 'ioa' | 'internal' | 'cloudhosted' | 'selfhosted' | '';

export interface EngineAuthStatus {
  readonly engine: ExternalCliEngineId;
  readonly installed: boolean;
  readonly loggedIn: boolean;
  readonly account: string;
  readonly detail: string;
  readonly apiKeyConfigured: boolean;
  readonly apiKeyEnv?: string;
  readonly loginJobId?: string;
  readonly checkedAt: number;
}

export type CliJobKind = 'install' | 'update' | 'login';
export type CliJobStatus = 'running' | 'done' | 'error';

export interface CliJob {
  readonly id: string;
  readonly key: string;
  readonly engine: ExternalCliEngineId;
  readonly kind: CliJobKind;
  readonly label: string;
  readonly command: string;
  readonly status: CliJobStatus;
  readonly exitCode: number | null;
  readonly log: string;
  readonly urls: readonly string[];
  readonly acceptsInput?: boolean;
  readonly startedAt: number;
  readonly endedAt?: number;
}

export interface EngineModelsResult {
  readonly engine: EngineId;
  readonly models: readonly string[];
  readonly modelOptions: readonly EngineModelOption[];
  readonly catalog?: import('../config/model.js').ModelCatalog;
  readonly defaultModel?: string;
}

export type PermissionMode = 'read_only' | 'auto' | 'ask';

export type ToolCategory = 'look' | 'edit' | 'shell' | 'todo' | 'other';

export interface PermissionRule {
  readonly match: {
    readonly category?: ToolCategory;
    readonly tool?: string;
  };
  readonly action: 'allow' | 'deny' | 'ask';
}

export interface PermissionPolicy {
  readonly mode: PermissionMode;
  readonly rules?: readonly PermissionRule[];
}

export interface EngineCapabilities {
  readonly resume: boolean;
  readonly permissionModes: readonly PermissionMode[];
  readonly toolFilter: 'fine' | 'coarse' | 'none';
  readonly systemPrompt: 'native' | 'fold_into_prompt';
  readonly images: 'native' | 'via_file' | 'none';
  readonly mcp: 'native' | 'via_assets_sync';
}

export interface EngineAuthInfo {
  readonly status: 'authenticated' | 'unauthenticated' | 'unknown';
  readonly account?: string;
  readonly detail: string;
  readonly loginHint?: string;
}

export interface EngineStatus {
  readonly id: EngineId;
  readonly available: boolean;
  readonly version?: string;
  readonly path?: string;
  readonly models: readonly string[];
  readonly modelOptions?: readonly EngineModelOption[];
  readonly catalog?: import('../config/model.js').ModelCatalog;
  readonly defaultModel?: string;
  readonly configuredDefaultModel?: string;
  readonly resolvedDefaultModel?: string;
  readonly aliases?: Readonly<Record<string, string>>;
  readonly capabilities: EngineCapabilities;
  readonly reason?: string;
  readonly auth?: EngineAuthInfo;
  readonly latestVersion?: string;
  readonly hasUpdate?: boolean;
  readonly installCommand?: string;
  readonly updateCommand?: string;
  readonly activeJobId?: string;
  readonly runningRunCount?: number;
}

export type RunOrigin =
  | { readonly kind: 'work'; readonly workId: WorkId; readonly nodeId: NodeId }
  | { readonly kind: 'lease'; readonly leaseId: LeaseId; readonly agentId?: AgentId }
  | {
      readonly kind: 'chat';
      readonly agentId: AgentId;
      readonly workspaceId: WorkspaceId;
      readonly planId?: PlanId;
      readonly planNodeId?: PlanNodeId;
    }
  | {
      readonly kind: 'assistant';
      readonly planId: PlanId;
      readonly agentId: AgentId;
      readonly planNodeId?: PlanNodeId;
    };

export interface RunConfig {
  readonly engine: EngineId;
  readonly cwd: string;
  readonly capabilities: EngineCapabilities;
  readonly systemPrompt?: BlobRef;
  readonly workspaceId?: WorkspaceId;
  readonly leaseId?: LeaseId | null;
  readonly resolvedModelConfig?: import('../config/model.js').ResolvedModelConfig;
  readonly model?: string;
  readonly permission?: PermissionPolicy;
}

export type TurnStatus = 'running' | 'stopping' | 'completed' | 'failed' | 'aborted' | 'interrupted';

export type Part =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'reasoning'; readonly text: string }
  | {
      readonly kind: 'tool';
      readonly id: string;
      readonly name: string;
      readonly category: ToolCategory;
      readonly input?: string;
      readonly output?: string;
      readonly status: 'ok' | 'error' | 'unknown';
    }
  | { readonly kind: 'log'; readonly stream: 'stderr'; readonly text: string };

export interface Transcript {
  readonly finalText?: string;
  readonly turnId: TurnId;
  readonly parts: readonly Part[];
}

/** Match the exact preview before trusting older records with text parts only. */
export function recoverTurnText(preview: string, transcript?: Transcript): string | undefined {
  if (!transcript || !preview) return undefined;
  if (transcript.finalText !== undefined)
    return transcript.finalText.startsWith(preview) ? transcript.finalText : undefined;
  const texts = transcript.parts.flatMap((p) => (p.kind === 'text' ? [p.text] : []));
  return [texts.join('\n'), texts.at(-1)].find((text) => text?.startsWith(preview));
}

export type TokenUsageSource = 'reported' | 'unreported';

export interface TokenUsage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly totalTokens?: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly source?: TokenUsageSource;
}

export type UsageCompleteness = 'complete' | 'partial' | 'unreported';

export interface AggregatedTokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly turnCount: number;
  readonly reportedTurnCount: number;
  readonly unreportedTurnCount: number;
  readonly status: UsageCompleteness;
}

export type TurnOrigin =
  | { readonly kind: 'work'; readonly workId: WorkId; readonly nodeId: NodeId; readonly attempt: number }
  | { readonly kind: 'lease'; readonly leaseId: LeaseId; readonly agentId?: AgentId }
  | { readonly kind: 'chat'; readonly planId?: PlanId; readonly planNodeId?: PlanNodeId }
  | { readonly kind: 'assistant'; readonly planId: PlanId };

export interface TurnRecord {
  readonly turnId: TurnId;
  readonly index: number;
  readonly origin: TurnOrigin;
  readonly status: TurnStatus;
  readonly session: 'new' | 'resumed';
  readonly resolvedModelConfig?: import('../config/model.js').ResolvedModelConfig;
  readonly model: string;
  readonly permission: PermissionPolicy;
  readonly inputRef: BlobRef & {
    readonly deliveries?: readonly {
      readonly name: string;
      readonly chars: number;
      readonly original: BlobRef;
      readonly excerpt: boolean;
    }[];
    readonly systemChars?: number;
  };
  readonly images?: readonly Attachment[];
  readonly startedAtMs: number;
  readonly endedAtMs?: number;
  readonly timing?: ActiveTimingState;
  readonly summary?: string;
  readonly usage?: TokenUsage;
  readonly logRef?: LogRef;
  readonly transcriptRef?: BlobRef;
  readonly error?: StudioError;
  readonly abortReason?: string;
  readonly abortCause?: 'user_stop' | 'execution_abort';
}

export interface PermissionRequest {
  readonly requestId: RequestId;
  readonly turnId: TurnId;
  readonly tool: string;
  readonly category: ToolCategory;
  readonly summary: string;
}

export interface RunLockWaitInfo {
  readonly ownerKey?: string;
  readonly bucket: LockBucketId;
  readonly lockId: string;
  readonly queuePosition?: number;
  readonly holderSummary?: string;
}

export type RunStatus = 'idle' | 'running' | 'awaiting_permission' | 'stopping' | 'closed';

export interface RunState {
  readonly id: RunId;
  readonly title: string;
  readonly pinned?: boolean;
  readonly pinnedAtMs?: number;
  readonly tags?: readonly string[];
  readonly origin: RunOrigin;
  readonly config: RunConfig;
  readonly dispatchKey?: string;
  readonly sessionId: string | null;
  readonly status: RunStatus;
  readonly turns: readonly TurnRecord[];
  readonly activeTurnId: TurnId | null;
  readonly redirects: Readonly<Record<TurnId, RunId>>;
  readonly pendingPermission: PermissionRequest | null;
  /** Tools the user allowed for one turn, or for the whole conversation when `turnId` is null. */
  readonly permissionGrants?: readonly { readonly tool: string; readonly turnId: TurnId | null }[];
  readonly lockWait?: RunLockWaitInfo | null;
  readonly lastSeq: number;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly timing?: ActiveTimingState;
}

export interface RunSummary {
  readonly planNodeTitle?: string;
  readonly leaseId?: LeaseId;
  readonly lockWait?: RunLockWaitInfo | null;
  readonly id: RunId;
  readonly title: string;
  readonly pinned?: boolean;
  readonly pinnedAtMs?: number;
  readonly tags?: readonly string[];
  readonly origin: RunOrigin;
  readonly planId?: PlanId;
  readonly planNodeId?: PlanNodeId;
  readonly status: RunStatus;
  readonly engine: EngineId;
  readonly resolvedModelConfig?: import('../config/model.js').ResolvedModelConfig;
  readonly model?: string;
  readonly turnCount: number;
  readonly lastSeq: number;
  readonly lastReplyAtMs?: number;
  readonly updatedAtMs: number;
  readonly activeDurationMs?: number;
  readonly timing?: ActiveTimingState;
  readonly usage?: AggregatedTokenUsage;
}

/** Resolve the owning PlanId of a Run from summary projection or embedded origin metadata. */
export function getRunPlanId(run: {
  readonly origin: RunOrigin;
  readonly planId?: PlanId;
}): PlanId | undefined {
  if (run.planId !== undefined) return run.planId;
  if (run.origin.kind === 'assistant') return run.origin.planId;
  if (run.origin.kind === 'chat') return run.origin.planId;
  return undefined;
}

/** True only for standalone user chats not owned by any Plan. */
export function isStandaloneChatRun(run: { readonly origin: RunOrigin; readonly planId?: PlanId }): boolean {
  return run.origin.kind === 'chat' && getRunPlanId(run) === undefined;
}

export type InboxItem =
  | {
      readonly kind: 'gate';
      readonly id: string;
      readonly workId: WorkId;
      readonly workTitle: string;
      readonly nodeId: NodeId;
      readonly nodeName: string;
      readonly attempt: number;
      readonly summary?: string;
      readonly createdAtMs: number;
    }
  | {
      readonly kind: 'permission';
      readonly leaseId?: LeaseId;
      readonly planId?: PlanId;
      readonly planNodeId?: PlanNodeId;
      readonly id: string;
      readonly runId: RunId;
      readonly turnId: TurnId;
      readonly requestId: RequestId;
      readonly tool: string;
      readonly category: ToolCategory;
      readonly summary: string;
      readonly createdAtMs: number;
    }
  | {
      readonly kind: 'wait';
      readonly id: string;
      readonly planId: string;
      readonly planNodeId: string;
      readonly label: string;
      readonly reason: string;
      readonly createdAtMs: number;
    }
  | {
      readonly kind: 'draft';
      readonly id: string;
      readonly planId: string;
      readonly planNodeId: string;
      readonly title: string;
      readonly createdAtMs: number;
    };
