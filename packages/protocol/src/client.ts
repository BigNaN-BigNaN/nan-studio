import type {
  CliAssetEngineStatus,
  CliAssetSyncApplyResult,
  CliAssetSyncPreviewResult,
  CliAssetSyncScope,
  CliDiscoveredAsset,
  ConfigDiagnostic,
  ConfigKind,
  ConfigSnapshotPublic,
} from './config/types.js';
import type { AssistantPromptPreview, AssistantPromptPreviewRequest } from './config/work-types.js';
import type {
  FederatedCommand,
  FederatedNode,
  FederatedWorkspace,
  FederationStatus,
} from './federation/types.js';
import type { BlobRef } from './kernel/blob.js';
import type {
  AgentId,
  FederatedNodeId,
  LeaseId,
  PlanId,
  RunId,
  StreamId,
  TurnId,
  WorkId,
  WorkspaceId,
} from './kernel/brand.js';
import type { Unsubscribe } from './kernel/disposable.js';
import type { AnyEnvelope, EventEnvelope } from './kernel/envelope.js';
import { makeStreamId } from './kernel/envelope.js';
import type { StudioError } from './kernel/error.js';
import type { JsonValue } from './kernel/json.js';
import type { Result } from './kernel/result.js';
import { assertNever } from './kernel/result.js';
import type { StreamFrame } from './kernel/stream.js';
import type {
  CanvasDetailQuery,
  CanvasDetailResult,
  CanvasDisplaySnapshot,
  CanvasDisplayWrite,
  CanvasViewScope,
  PlanCanvasSummary,
} from './plan/canvas-query.js';
import type {
  ExtractedMaterialDraft,
  ExtractMaterialRequest,
  PlanCanvasSidecarState,
} from './plan/canvas-sidecar.js';
import type { PlanCommand } from './plan/commands.js';
import type { PlanEvent } from './plan/events.js';
import type { PlanState, PlanSummary } from './plan/state.js';
import type { DiffFileResult, DiffSummaryResult } from './review/diff.js';
import type { DecisionChainItem } from './review/review.js';
import type { RunCommand } from './run/commands.js';
import type { RunEvent } from './run/events.js';
import type {
  CliJob,
  CliToolAction,
  CodebuddyApiKeyEnv,
  CodebuddyLoginMethod,
  EngineAuthStatus,
  EngineId,
  EngineModelsResult,
  EngineStatus,
  ExternalCliEngineId,
  InboxItem,
  RunState,
  RunSummary,
  Transcript,
} from './run/state.js';
import type { SubscriptionQuota, UsageStatsQuery, UsageStatsResult } from './run/usage.js';
import type { HelloResponse } from './system/build.js';
import type { WorkCommand } from './work/commands.js';
import type { WorkEvent } from './work/events.js';
import type { WorkState } from './work/state.js';
import type { WorkSummary, WorkSummaryChange } from './work/summary.js';
import type {
  OrphanWorktree,
  RegisterWorkspaceInput,
  RegisterWorkspaceResult,
  WorkspaceBranchesResult,
  WorkspaceBrowseResult,
  WorkspaceInspectResult,
  WorkspaceTopology,
} from './workspace/config.js';
import type { LeaseState, PlanDeleteReview } from './workspace/lease.js';
import type { LeaseCommand, LeaseEvent } from './workspace/lease-protocol.js';
import type {
  ExternalLockAcquireRequest,
  ExternalLockAcquireResult,
  ExternalLockHeartbeatRequest,
  ExternalLockReleaseRequest,
  ForceReleaseLockRequest,
  LockSnapshot,
} from './workspace/locks.js';

export type AnyCommand = WorkCommand | RunCommand | LeaseCommand | PlanCommand;
export type AnyEvent = WorkEvent | RunEvent | LeaseEvent | PlanEvent;

export interface DispatchAck {
  readonly streamId: StreamId;
  readonly fromSeq: number;
  readonly toSeq: number;
}

export interface ResolveLeaseConflictInput {
  readonly agentId?: AgentId;
  readonly engine?: EngineId;
  readonly modelConfig?: import('./config/model.js').ModelConfig;
  readonly model?: string;
  readonly prompt?: string;
  readonly autoContinue?: boolean;
  readonly seenSeq?: number;
}

export interface ResolveLeaseConflictResult {
  readonly leaseId: LeaseId;
  readonly runId: RunId;
  readonly agentId: AgentId;
  readonly effectiveCwd: string;
  readonly conflictFiles: readonly string[];
  readonly ack: DispatchAck;
}

export type CommandResult<T> = Result<T, StudioError>;

export type StudioScope = 'read' | 'config.validate' | `config.write:${ConfigKind}`;

export type WsTopic =
  | `stream:${string}`
  | `turn:${string}`
  | 'list:works'
  | 'list:runs'
  | 'list:leases'
  | 'list:plans'
  | 'inbox'
  | 'locks'
  | 'config'
  | 'federation';

export type WsClientFrame =
  | { readonly t: 'sub'; readonly id: string; readonly topic: string; readonly from?: number }
  | { readonly t: 'unsub'; readonly id: string }
  | { readonly t: 'ping' };

export type SystemPushKind = 'server.restarting' | 'server.pending_restart' | 'server.restart_cancelled';

export type WsServerFrame =
  | { readonly t: 'events'; readonly sub: string; readonly envelopes: readonly AnyEnvelope[] }
  | { readonly t: 'frames'; readonly sub: string; readonly frames: readonly StreamFrame[] }
  | {
      readonly t: 'summary';
      readonly sub: string;
      readonly change: { readonly kind: string; readonly items: readonly unknown[] };
    }
  | { readonly t: 'snapshot'; readonly sub: string; readonly data: unknown }
  | { readonly t: 'resync'; readonly sub: string; readonly reason: 'slow' | 'gap' | 'invalid_from' }
  | { readonly t: 'system'; readonly kind: SystemPushKind; readonly data?: JsonValue }
  | { readonly t: 'error'; readonly sub?: string; readonly error: StudioError }
  | { readonly t: 'pong' };

export interface ConfigChangeNotification {
  readonly kind: ConfigKind;
  readonly id: string;
  readonly etag: string;
  readonly change: 'put' | 'delete' | 'reload';
  readonly restartRequired?: boolean;
}

export function routeCommand(
  cmd: AnyCommand,
  allocateId: (kind: 'work' | 'run' | 'lease' | 'plan') => string,
): { readonly streamId: StreamId; readonly command: AnyCommand } {
  switch (cmd.type) {
    case 'work.create': {
      const workId = (cmd.workId ?? allocateId('work')) as WorkId;
      return { streamId: makeStreamId('work', workId), command: { ...cmd, workId } };
    }
    case 'work.start':
    case 'node.approve':
    case 'node.reject':
    case 'node.retry':
    case 'node.rerun':
    case 'node.cowork_signoff':
    case 'work.stage_append':
    case 'blackboard.patch':
    case 'work.cancel':
    case 'work.update_meta':
      return { streamId: makeStreamId('work', cmd.workId), command: cmd };

    case 'run.create': {
      const runId = (cmd.runId ?? allocateId('run')) as RunId;
      return { streamId: makeStreamId('run', runId), command: { ...cmd, runId } };
    }
    case 'run.send':
    case 'run.abort':
    case 'run.close':
    case 'run.handoff':
    case 'run.update_meta':
    case 'permission.decide':
      return { streamId: makeStreamId('run', cmd.runId), command: cmd };

    case 'lease.mount': {
      const leaseId = (cmd.leaseId ?? allocateId('lease')) as LeaseId;
      return { streamId: makeStreamId('lease', leaseId), command: { ...cmd, leaseId } };
    }
    case 'lease.commit':
    case 'lease.sync':
    case 'lease.set_target_branch':
    case 'lease.land':
    case 'lease.continue_landing':
    case 'lease.abort_landing':

    case 'lease.release':
      return { streamId: makeStreamId('lease', cmd.leaseId), command: cmd };

    case 'plan.create': {
      const planId = (cmd.planId ?? allocateId('plan')) as PlanId;
      return { streamId: makeStreamId('plan', planId), command: { ...cmd, planId } };
    }
    case 'plan.claim_handoff': {
      const planId = (cmd.planId ?? allocateId('plan')) as PlanId;
      return { streamId: makeStreamId('plan', planId), command: { ...cmd, planId } };
    }
    case 'plan.wish_start':
    case 'plan.wish_act':
    case 'plan.branch_add':
    case 'plan.branch_patch':
    case 'plan.edge_add':
    case 'plan.edge_remove':
    case 'plan.completed_node_delete':
    case 'plan.subgraph_redraft':
    case 'plan.node_retry':
    case 'plan.recovery_cancel':
    case 'plan.recovery_reset':
    case 'plan.recovery_dismiss':
    case 'plan.repair_confirm':
    case 'plan.branch_confirm':
    case 'plan.branch_remove':
    case 'plan.branch_fork_alternative':
    case 'plan.proposal_resolve':
    case 'plan.flow_draft_resolve':
    case 'plan.material_draft_resolve':
    case 'plan.join_add':
    case 'plan.join_patch':
    case 'plan.join_remove':
    case 'plan.wait_feed':

    case 'plan.set_isolation':
    case 'plan.set_assist':
    case 'plan.set_settings':
    case 'plan.ask_next':
    case 'plan.pause':
    case 'plan.resume':
    case 'plan.close':
    case 'plan.update_meta':
    case 'plan.lock_release_manual':
    case 'assistant.chat':
    case 'assistant.abort':
    case 'assistant.reset':
      return { streamId: makeStreamId('plan', cmd.planId), command: cmd };

    default:
      return assertNever(cmd);
  }
}

export interface PlanCanvasSidecarSnapshot {
  readonly state: PlanCanvasSidecarState;
  readonly revision: number;
}

export interface StudioClient {
  hello?(): Promise<CommandResult<HelloResponse>>;
  dispatch(
    command: AnyCommand,
    opts?: { readonly idempotencyKey?: string },
  ): Promise<CommandResult<DispatchAck>>;
  getWork(workId: WorkId): Promise<CommandResult<WorkState>>;
  listWorks(opts?: {
    readonly status?: string;
    readonly limit?: number;
    readonly cursor?: string;
  }): Promise<CommandResult<readonly WorkSummary[]>>;
  deleteWork?(workId: WorkId): Promise<CommandResult<void>>;
  getRun?(runId: RunId): Promise<CommandResult<RunState>>;
  listRuns?(): Promise<CommandResult<readonly RunSummary[]>>;
  deleteRun?(runId: RunId): Promise<CommandResult<void>>;
  getLease?(leaseId: LeaseId): Promise<CommandResult<LeaseState>>;
  previewCompletedNodeDelete?(
    planId: PlanId,
    planNodeId: import('./plan/state.js').PlanNode['id'],
  ): Promise<CommandResult<import('./plan/state.js').CompletedNodeDeletePreview>>;
  previewPlanRedraft?(
    planId: PlanId,
    planNodeId: import('./plan/state.js').RedraftPreview['planNodeId'],
  ): Promise<CommandResult<import('./plan/state.js').RedraftPreview>>;
  getPlan?(planId: PlanId): Promise<CommandResult<PlanState>>;

  listPlans?(): Promise<CommandResult<readonly PlanSummary[]>>;
  deletePlan?(planId: PlanId, release?: PlanDeleteReview): Promise<CommandResult<void>>;
  getPlanCanvasDisplaySnapshot?(planId: PlanId): Promise<CommandResult<CanvasDisplaySnapshot>>;
  savePlanCanvasDisplaySnapshot?(
    planId: PlanId,
    write: CanvasDisplayWrite,
  ): Promise<CommandResult<CanvasDisplaySnapshot>>;
  queryPlanCanvasSummary?(planId: PlanId, scope: CanvasViewScope): Promise<CommandResult<PlanCanvasSummary>>;
  queryPlanCanvasDetails?(
    planId: PlanId,
    query: CanvasDetailQuery,
  ): Promise<CommandResult<readonly CanvasDetailResult[]>>;
  getPlanCanvasSidecar?(planId: PlanId): Promise<CommandResult<PlanCanvasSidecarState>>;
  savePlanCanvasSidecar?(
    planId: PlanId,
    state: PlanCanvasSidecarState,
    opts?: { readonly expectedRevision?: number },
  ): Promise<CommandResult<PlanCanvasSidecarState>>;
  getPlanCanvasSidecarSnapshot?(planId: PlanId): Promise<CommandResult<PlanCanvasSidecarSnapshot>>;
  savePlanCanvasSidecarSnapshot?(
    planId: PlanId,
    state: PlanCanvasSidecarState,
    opts?: { readonly expectedRevision?: number },
  ): Promise<CommandResult<PlanCanvasSidecarSnapshot>>;
  extractPlanMaterial?(
    planId: PlanId,
    req: ExtractMaterialRequest,
  ): Promise<CommandResult<ExtractedMaterialDraft>>;
  getTranscript?(turnId: TurnId): Promise<CommandResult<Transcript>>;
  getInbox?(): Promise<CommandResult<readonly InboxItem[]>>;
  getSubscriptionQuota?(engine: 'agy' | 'codex'): Promise<CommandResult<readonly SubscriptionQuota[]>>;
  getUsageStats?(query?: UsageStatsQuery): Promise<CommandResult<UsageStatsResult>>;
  getStreamEvents?(streamId: StreamId, afterSeq: number): Promise<CommandResult<readonly EventEnvelope[]>>;

  subscribe(
    streamId: StreamId,
    opts: { readonly afterSeq: number },
    listener: (event: AnyEnvelope) => void,
  ): Unsubscribe;
  subscribeWorks(listener: (change: WorkSummaryChange) => void): Unsubscribe;
  /** Subscribe starting at the given frame offset, inclusive. Start at zero to replay the whole turn. */
  subscribeStream(
    turnId: TurnId,
    opts: { readonly fromOffset: number },
    listener: (frames: readonly StreamFrame[]) => void,
  ): Unsubscribe;
  subscribeList?(
    kind: 'works' | 'runs' | 'leases' | 'plans',
    listener: (change: { readonly kind: string; readonly items: readonly unknown[] }) => void,
  ): Unsubscribe;
  subscribeInbox?(listener: (items: readonly InboxItem[]) => void): Unsubscribe;
  subscribeLocks?(listener: (snapshot: LockSnapshot) => void): Unsubscribe;
  getLocks?(): Promise<CommandResult<LockSnapshot>>;
  acquireExternalLock?(req: ExternalLockAcquireRequest): Promise<CommandResult<ExternalLockAcquireResult>>;
  heartbeatExternalLock?(
    req: ExternalLockHeartbeatRequest,
  ): Promise<CommandResult<{ readonly ok: true; readonly expiresAtMs: number }>>;
  releaseExternalLock?(req: ExternalLockReleaseRequest): Promise<CommandResult<{ readonly ok: true }>>;
  forceReleaseLock?(req: ForceReleaseLockRequest): Promise<CommandResult<{ readonly ok: true }>>;
  subscribeConfig?(listener: (change: ConfigChangeNotification) => void): Unsubscribe;
  subscribeFederation?(listener: (status: FederationStatus) => void): Unsubscribe;
  onSystem?(listener: (kind: SystemPushKind, data?: JsonValue) => void): Unsubscribe;
}

export interface BrowserSessionResult {
  readonly ok: true;
  readonly expiresAtMs: number;
}

export interface ExtendedStudioClient extends StudioClient {
  createBrowserSession?(token?: string): Promise<CommandResult<BrowserSessionResult>>;
  logoutBrowserSession?(): Promise<CommandResult<{ readonly ok: true }>>;
  uploadBlob(data: Uint8Array, mime: string): Promise<CommandResult<BlobRef>>;
  getBlobUrl(sha256: string): string;
  blobAvailable?(sha256: string): Promise<CommandResult<boolean>>;
  fetchBlob?(sha256: string): Promise<CommandResult<{ readonly bytes: Uint8Array; readonly mime: string }>>;
  establishBrowserSession?(): Promise<CommandResult<void>>;
  getWorkDiffSummary(
    workId: WorkId,
    opts?: {
      readonly nodeId?: string;
      readonly attempt?: number;
      readonly leaseId?: string;
      readonly relPath?: string;
      readonly vs?: 'worktree' | 'targetBranch';
    },
  ): Promise<CommandResult<DiffSummaryResult>>;
  getWorkDiffFile(
    workId: WorkId,
    path: string,
    opts?: {
      readonly nodeId?: string;
      readonly attempt?: number;
      readonly leaseId?: string;
      readonly relPath?: string;
      readonly vs?: 'worktree' | 'targetBranch';
    },
  ): Promise<CommandResult<DiffFileResult>>;
  getLeaseDiffSummary(
    leaseId: LeaseId,
    opts?: { readonly relPath?: string; readonly vs?: 'worktree' | 'targetBranch' },
  ): Promise<CommandResult<DiffSummaryResult>>;
  getLeaseDiffFile(
    leaseId: LeaseId,
    path: string,
    opts?: { readonly relPath?: string; readonly vs?: 'worktree' | 'targetBranch' },
  ): Promise<CommandResult<DiffFileResult>>;

  getDecisionChain(workId: WorkId): Promise<CommandResult<readonly DecisionChainItem[]>>;
  getConfigSnapshot(workspaceId?: WorkspaceId): Promise<CommandResult<ConfigSnapshotPublic>>;
  putConfig(
    kind: ConfigKind,
    id: string,
    content: string,
    ifMatch: string,
    layer?: 'global' | 'workspace',
    workspaceId?: WorkspaceId,
    encoding?: 'base64',
  ): Promise<CommandResult<{ readonly etag: string }>>;
  deleteConfig(
    kind: ConfigKind,
    id: string,
    ifMatch: string,
    layer?: 'global' | 'workspace',
    workspaceId?: WorkspaceId,
  ): Promise<CommandResult<void>>;
  validateConfig(kind: ConfigKind, content?: string): Promise<CommandResult<readonly ConfigDiagnostic[]>>;
  reloadConfig(): Promise<CommandResult<ConfigSnapshotPublic>>;
  inspectCliAssetSync?(opts: {
    readonly scope: CliAssetSyncScope;
    readonly workspaceId?: WorkspaceId;
    readonly keys?: readonly string[];
  }): Promise<CommandResult<readonly CliAssetEngineStatus[]>>;
  previewCliAssetSync?(opts: {
    readonly scope: CliAssetSyncScope;
    readonly workspaceId?: WorkspaceId;
    readonly engines: readonly ExternalCliEngineId[];
    readonly keys: readonly string[];
  }): Promise<CommandResult<CliAssetSyncPreviewResult>>;
  applyCliAssetSync?(opts: {
    readonly scope: CliAssetSyncScope;
    readonly workspaceId?: WorkspaceId;
    readonly engines: readonly ExternalCliEngineId[];
    readonly keys: readonly string[];
  }): Promise<CommandResult<CliAssetSyncApplyResult>>;
  scanCliAssets?(opts: {
    readonly engine: ExternalCliEngineId;
    readonly scope: CliAssetSyncScope;
    readonly workspaceId?: WorkspaceId;
    readonly targetLayer?: 'global' | 'workspace';
  }): Promise<CommandResult<readonly CliDiscoveredAsset[]>>;
  importCliAssets?(opts: {
    readonly engine: ExternalCliEngineId;
    readonly scope: CliAssetSyncScope;
    readonly workspaceId?: WorkspaceId;
    readonly targetLayer: 'global' | 'workspace';
    readonly keys: readonly string[];
  }): Promise<CommandResult<{ readonly importedCount: number; readonly skippedFiles?: readonly string[] }>>;
  previewAssistantPrompt?(req: AssistantPromptPreviewRequest): Promise<CommandResult<AssistantPromptPreview>>;
  listEngines(probe?: boolean): Promise<CommandResult<readonly EngineStatus[]>>;
  previewModelConfig?(
    request: import('./config/model.js').ModelPreviewRequest,
  ): Promise<CommandResult<import('./config/model.js').ResolvedModelConfig>>;
  getEngineModels?(engine: EngineId, refresh?: boolean): Promise<CommandResult<EngineModelsResult>>;
  getEngineAuth?(engine: ExternalCliEngineId, refresh?: boolean): Promise<CommandResult<EngineAuthStatus>>;
  startEngineToolJob?(engine: ExternalCliEngineId, action: CliToolAction): Promise<CommandResult<CliJob>>;
  startEngineLogin?(
    engine: ExternalCliEngineId,
    method?: CodebuddyLoginMethod,
  ): Promise<CommandResult<CliJob>>;
  logoutEngine?(engine: ExternalCliEngineId): Promise<CommandResult<EngineAuthStatus>>;
  setCodebuddyApiKey?(
    apiKey: string,
    environment?: CodebuddyApiKeyEnv | string,
  ): Promise<CommandResult<EngineAuthStatus>>;
  clearCodebuddyApiKey?(): Promise<CommandResult<EngineAuthStatus>>;
  getCliJob?(jobId: string): Promise<CommandResult<CliJob>>;
  sendCliJobInput?(jobId: string, text: string): Promise<CommandResult<CliJob>>;
  cancelCliJob?(jobId: string): Promise<CommandResult<CliJob>>;
  browseWorkspaceDirectories?(dirPath?: string): Promise<CommandResult<WorkspaceBrowseResult>>;
  inspectWorkspacePath?(rootPath: string): Promise<CommandResult<WorkspaceInspectResult>>;
  registerWorkspace?(input: RegisterWorkspaceInput): Promise<CommandResult<RegisterWorkspaceResult>>;
  removeWorkspace?(
    workspaceId: WorkspaceId,
  ): Promise<CommandResult<{ readonly etag: string; readonly activeWorkspaceId?: WorkspaceId }>>;
  setActiveWorkspace?(
    workspaceId: WorkspaceId | null,
  ): Promise<CommandResult<{ readonly activeWorkspaceId?: WorkspaceId }>>;
  getBlobText?(sha256: string): Promise<CommandResult<string>>;
  getWorkspaceTopology(workspaceId: WorkspaceId): Promise<CommandResult<WorkspaceTopology>>;
  getWorkspaceBranches?(workspaceId: WorkspaceId): Promise<CommandResult<WorkspaceBranchesResult>>;
  getWorkspaceOrphans(workspaceId?: WorkspaceId): Promise<CommandResult<readonly OrphanWorktree[]>>;
  gcWorkspaceOrphan(path: string, mode: 'snapshot' | 'force'): Promise<CommandResult<void>>;
  getFederationStatus(): Promise<CommandResult<FederationStatus>>;
  listFederatedMembers(): Promise<CommandResult<readonly FederatedNode[]>>;
  listFederatedWorkspaces(): Promise<CommandResult<readonly FederatedWorkspace[]>>;
  dispatchFederated(cmd: FederatedCommand): Promise<CommandResult<DispatchAck>>;
  getFederatedWork(nodeId: FederatedNodeId, workId: WorkId): Promise<CommandResult<WorkState>>;
  getFederatedDiffSummary(
    nodeId: FederatedNodeId,
    workId: WorkId,
    opts?: {
      readonly nodeId?: string;
      readonly attempt?: number;
      readonly leaseId?: string;
      readonly relPath?: string;
    },
  ): Promise<CommandResult<DiffSummaryResult>>;
  getFederatedDiffFile(
    nodeId: FederatedNodeId,
    workId: WorkId,
    path: string,
    opts?: {
      readonly nodeId?: string;
      readonly attempt?: number;
      readonly leaseId?: string;
      readonly relPath?: string;
    },
  ): Promise<CommandResult<DiffFileResult>>;
}
