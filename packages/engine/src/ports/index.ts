import type {
  AgentConfig,
  AnyEnvelope,
  ArtifactTransferRef,
  AssistantIntent,
  AssistantInteractionMode,
  AssistantPromptPreview,
  AssistantSourceMaterialItem,
  AssistMode,
  Attachment,
  BlobRef,
  BranchCommit,
  BranchCommitResult,
  CanvasRect,
  CompileEnv,
  DiffFileResult,
  DiffQuery,
  DiffSummaryResult,
  EngineId,
  EngineStatus,
  FederatedCommand,
  FederatedNodeId,
  IdKind,
  IdOf,
  JsonValue,
  LandingStyle,
  LandPreflightReport,
  LeaseId,
  LeaseMount,
  LeaseOwner,
  LockBucketId,
  LockOwner,
  LogRef,
  MaterialBatchId,
  MaterialDraftId,
  NodeId,
  NodeOutput,
  PendingMaterialBatch,
  PermissionPolicy,
  PlanBrief,
  PlanCanvasSidecarState,
  PlanId,
  PlanNodeId,
  PlanNodeMergeStatus,
  PlanNodeSourceRefs,
  PlannerProgress,
  PlanProposal,
  PromptContributionNode,
  RequestId,
  ResourceLockRule,
  Result,
  RunId,
  RunNodeInput,
  SelectionDecision,
  SelectionIntent,
  StreamFrame,
  StreamId,
  StudioError,
  StudioScope,
  TokenUsage,
  ToolCategory,
  Transcript,
  TurnId,
  WorkExecutionSettings,
  WorkId,
  WorkspaceBranchesResult,
  WorkspaceConfig,
  WorkspaceId,
  WorkspaceTopology,
} from '@nan-studio/protocol';

export interface CommandReceipt {
  readonly aliases?: readonly (string | null)[];
  readonly waitsForLanding?: boolean;
  readonly key: string;
  readonly digest: string;
}

export interface DispatchOptions {
  readonly receipt?: CommandReceipt;
  readonly expectedSeq?: number;
  readonly preview?: boolean;
}

export interface EventStore {
  append(
    streamId: StreamId,
    expectedSeq: number,
    events: readonly AnyEnvelope[],
    receipt?: CommandReceipt,
  ): Promise<void>;
  read(streamId: StreamId, afterSeq: number): Promise<readonly AnyEnvelope[]>;
  readGlobal?(
    afterGlobalPos: number,
    limit: number,
  ): Promise<readonly { readonly globalPos: number; readonly envelope: AnyEnvelope }[]>;
  listStreams(prefix: string): Promise<readonly StreamId[]>;
  deleteStream?(streamId: StreamId): Promise<void>;
}

export interface StreamStore {
  append(turnId: TurnId, frames: readonly StreamFrame[]): Promise<void>;
  read(turnId: TurnId, fromOffset: number): Promise<readonly StreamFrame[]>;
  close(turnId: TurnId): Promise<LogRef>;
}

export interface StreamSink {
  write(kind: StreamFrame['kind'], data: string): void;
}

export interface RunNodeRequest {
  readonly frozenAgent?: import('@nan-studio/protocol').FrozenAgent;
  readonly workspaceId?: WorkspaceId;
  readonly workId: WorkId;
  readonly nodeId: NodeId;
  readonly turnId: TurnId;
  readonly attempt: number;
  readonly input: RunNodeInput;
  readonly cwd?: string;
}

export type NodeOutcome =
  | { readonly kind: 'completed'; readonly output?: NodeOutput }
  | { readonly kind: 'failed'; readonly error: StudioError; readonly logRef?: LogRef }
  | { readonly kind: 'aborted' };

export interface NodeRunner {
  execute(req: RunNodeRequest, signal: AbortSignal, sink: StreamSink): Promise<NodeOutcome>;
}

export interface TurnRequest {
  readonly runId: RunId;
  readonly turnId: TurnId;
  readonly workspaceId?: WorkspaceId;
  readonly cwd: string;
  readonly resolvedModelConfig?: import('@nan-studio/protocol').ResolvedModelConfig;
  readonly model: string;
  readonly prompt: string;
  readonly systemPrompt?: string;
  readonly images?: readonly Attachment[];
  readonly session: { readonly mode: 'new' } | { readonly mode: 'resume'; readonly sessionId: string };
  readonly permission: PermissionPolicy;
  readonly timeouts: { readonly idleMs: number; readonly hardMs: number | null };
  readonly injectedEnv?: Readonly<Record<string, string>>;
  readonly agent?: AgentConfig;
}

export interface TurnHooks {
  onSession(sessionId: string): void;
  requestPermission?(req: {
    readonly requestId: RequestId;
    readonly tool: string;
    readonly category: ToolCategory;
    readonly summary: string;
  }): Promise<'allow' | 'deny'>;
}

export type TurnOutcome =
  | {
      readonly kind: 'completed';
      readonly finalText: string;
      readonly sessionId?: string;
      readonly usage?: TokenUsage;
      readonly transcript: Transcript;
    }
  | {
      readonly kind: 'failed';
      readonly error: StudioError;
      readonly sessionId?: string;
      readonly usage?: TokenUsage;
      readonly transcript?: Transcript;
      readonly preserveFailureDuringStop?: boolean;
    }
  | {
      readonly kind: 'aborted';
      readonly sessionId?: string;
      readonly usage?: TokenUsage;
      readonly transcript?: Transcript;
    };

export interface EngineDriver {
  readonly id: EngineId;
  probe(): Promise<EngineStatus>;
  runTurn(req: TurnRequest, signal: AbortSignal, sink: StreamSink, hooks: TurnHooks): Promise<TurnOutcome>;
}

export interface EngineRegistry {
  get(id: EngineId): EngineDriver | undefined;
  list(probe?: boolean): Promise<readonly EngineStatus[]>;
  listCached?(): readonly EngineStatus[];
}

export interface Clock {
  nowMs(): number;
}

export interface IdGenerator {
  next<K extends IdKind>(kind: K): IdOf<K>;
}

export interface Timer {
  schedule(delayMs: number, fn: () => void): () => void;
}

export interface BlobStore {
  deliveryDirectory?(key: string): string;
  collectDelivery?(
    key: string,
    onError?: () => void,
  ): readonly import('@nan-studio/protocol').ArtifactTransferRef[];
  localTextPath?(sha256: string): string;
  verifyInput?(blob: BlobRef): boolean;
  put(data: Uint8Array, mime: string): Promise<BlobRef>;
  get(sha256: string): Promise<Uint8Array | null>;
}

export interface CompileEnvReader {
  getPrompt?(id: string, workspaceId?: WorkspaceId): string | undefined;
  hasAsset?(kind: 'rules' | 'skills' | 'mcp', id: string, workspaceId?: WorkspaceId): boolean;
  getCompileEnv(workspaceId?: WorkspaceId): CompileEnv;
  getAgent(agentId: string, workspaceId?: WorkspaceId): AgentConfig | undefined;
  getWorkspace(workspaceId: WorkspaceId): WorkspaceConfig | undefined;
  getDefaultWorkspaceId(): WorkspaceId | undefined;
  getGlobalResourceLocks?(): readonly ResourceLockRule[];
  getModelSettings?(workspaceId?: WorkspaceId): import('@nan-studio/protocol').SettingsConfig;
  resolveModel?(engine: EngineId, explicitModel?: string): Result<string, StudioError>;
}

export interface PromptAssembleRequest {
  readonly workspaceId?: WorkspaceId;
  /** Directory the turn runs in, which may be a leased worktree rather than the workspace root. */
  readonly cwd?: string;
  readonly input: RunNodeInput;
  readonly session: 'new' | 'resumed';
  readonly systemPromptMode: 'native' | 'fold_into_prompt';
  readonly agent?: AgentConfig;
}

export interface PromptAssembler {
  assemble(req: PromptAssembleRequest): Promise<{
    readonly prompt: string;
    readonly systemPrompt?: string;
    readonly inputRef: BlobRef;
  }>;
  expandPersona?(
    persona: string,
    opts?: { readonly cwd?: string; readonly input?: string; readonly workspaceId?: WorkspaceId },
  ): Result<string, StudioError>;
}

export interface TurnCredentialRequest {
  readonly turnId: TurnId;
  readonly runId: RunId;
  readonly origin: { readonly kind: string };
  readonly scopes: readonly StudioScope[];
}

export interface TurnCredentialIssuer {
  issue(req: TurnCredentialRequest): Readonly<Record<string, string>>;
  revoke(turnId: TurnId): void;
}

export interface LandingCommitContext {
  readonly title?: string;
  readonly items?: readonly string[];
}

export interface WorkspaceOps {
  repositoryKeys?(id: WorkspaceId, paths: readonly string[]): Promise<readonly string[]>;
  probeTopology(workspaceId: WorkspaceId): Promise<Result<WorkspaceTopology, StudioError>>;
  listBranches?(workspaceId: WorkspaceId): Promise<Result<WorkspaceBranchesResult, StudioError>>;
  mount(opts: {
    readonly leaseId: LeaseId;
    readonly owner: LeaseOwner;
    readonly workspaceId: WorkspaceId;
    readonly strategy: 'worktree' | 'shadow';
    readonly branchName?: string;
    readonly targetBranch?: string;
    readonly parentBranch?: string;
  }): Promise<Result<LeaseMount, StudioError>>;
  sync(opts: {
    readonly continueSync?: boolean;
    readonly commit?: BranchCommit;
    readonly leaseId: LeaseId;
    readonly workspaceId: WorkspaceId;
    readonly targetBranch?: string;
    readonly mount?: LeaseMount;
  }): Promise<
    | { readonly ok: true; readonly mount: LeaseMount; readonly commit?: BranchCommitResult }
    | { readonly ok: false; readonly conflictFiles?: readonly string[]; readonly error: StudioError }
  >;
  updateTargetBranch?(opts: {
    readonly leaseId: LeaseId;
    readonly workspaceId: WorkspaceId;
    readonly targetBranch: string;
  }): Promise<void>;
  getBranchMetrics?(opts: {
    readonly leaseId: LeaseId;
    readonly workspaceId: WorkspaceId;
    readonly branchName?: string;
    readonly targetBranch?: string;
    readonly worktreePath?: string;
  }): Promise<{ readonly ahead: number; readonly behind: number; readonly dirty: boolean } | null>;
  land(opts: {
    readonly leaseId: LeaseId;
    readonly workspaceId: WorkspaceId;
    readonly style: LandingStyle;
    readonly targetBranch?: string;
    readonly mount?: LeaseMount;
    readonly commitMessage?: string;
    readonly commitContext?: LandingCommitContext;
    readonly onRepoDone?: (relPath: string) => void;
  }): Promise<
    /** `keepBranch`: the branch is the deliverable and must survive cleanup. */
    | { readonly ok: true; readonly keepBranch?: boolean }
    | {
        readonly ok: false;
        readonly kind: 'conflict';
        readonly conflictFiles: readonly string[];
        readonly error: StudioError;
      }
    | { readonly ok: false; readonly kind: 'blocked'; readonly error: StudioError }
  >;
  abortLanding(opts: { readonly leaseId: LeaseId; readonly workspaceId: WorkspaceId }): Promise<void>;
  release(opts: {
    readonly leaseId: LeaseId;
    readonly workspaceId: WorkspaceId;
    readonly dirty: 'snapshot' | 'discard';
    readonly deleteBranch?: boolean;
    readonly mount?: LeaseMount;
  }): Promise<void>;
  verify(opts: {
    readonly leaseId: LeaseId;
    readonly workspaceId: WorkspaceId;
    readonly mount?: LeaseMount;
  }): Promise<{
    readonly intact: boolean;
    readonly mount?: LeaseMount;
    /** Set when the worktree could not be checked; it must not be treated as gone. */
    readonly unconfirmed?: string;
  }>;
  mergeChildren?(opts: {
    readonly workId: WorkId;
    readonly childLeaseIds: readonly LeaseId[];
  }): Promise<Result<void, StudioError>>;
  diffSummary?(query: DiffQuery, relPath?: string): Promise<Result<DiffSummaryResult, StudioError>>;
  diffFile?(query: DiffQuery, path: string, relPath?: string): Promise<Result<DiffFileResult, StudioError>>;
  preflightLand?(opts: {
    readonly workspaceId: WorkspaceId;
    readonly leaseId?: LeaseId;
    readonly branchName?: string;
    readonly targetBranch?: string;
    readonly worktreePath?: string;
  }): Promise<LandPreflightReport>;
}

export interface AssistantFormalTurnSpec {
  readonly cwd: string;
  readonly engine: EngineId;
  readonly resolvedModelConfig?: import('@nan-studio/protocol').ResolvedModelConfig;
  readonly model: string;
  readonly prompt: string;
  readonly displayPrompt?: string;
  readonly systemPrompt?: string;
  readonly images?: readonly Attachment[];
  readonly permission: PermissionPolicy;
  readonly timeouts: { readonly idleMs: number; readonly hardMs: number | null };
  readonly studioAccess: readonly string[];
}

export interface AssistantNodeSummaryItem {
  readonly sourceRefs?: PlanNodeSourceRefs;
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly status: string;
  readonly draft: boolean;
  readonly goal?: string;
  readonly stepProgress?: string;
  readonly mergeStatus?: PlanNodeMergeStatus;
  readonly mergeConflictFiles?: readonly string[];
}

export interface AssistantSelectedNodeItem {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly status: string;
  readonly draft: boolean;
  readonly mergeStatus?: PlanNodeMergeStatus;
  readonly branchName?: string;
  readonly targetBranch?: string;
  readonly goal?: string;
  readonly deliverySummary?: string;
  readonly artifactRefs?: readonly ArtifactTransferRef[];
  readonly dependencyAllowed: boolean;
  readonly dependencyBlockedReason?: string;
}

export interface AssistantGitContext {
  readonly branchSourceNodeIds?: readonly string[];
  readonly currentBranch?: string;
  readonly planBranch?: string;
  readonly targetBranch?: string;
  readonly executionMode?: 'inherit' | 'target_direct';
  readonly ahead?: number;
  readonly behind?: number;
  readonly mergedNodes?: readonly {
    readonly id: string;
    readonly title: string;
    readonly summary?: string;
  }[];
}

export interface AssistantSourceNodeItem {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly goal?: string;
  readonly deliverySummary?: string;
}

export type { AssistantSourceMaterialItem } from '@nan-studio/protocol';

export interface AssistantContext {
  /** Model-only context. Never concatenate with the human request in storage. */
  readonly repairBrief?: { readonly attemptId: string; readonly text: string };
  readonly repairPolicy?: import('@nan-studio/core').RepairProposalPolicy;
  readonly engineOverride?: EngineId;
  readonly frozenModelConfig?: import('@nan-studio/protocol').ResolvedModelConfig;
  readonly frozenPermission?: PermissionPolicy;
  readonly modelOverride?: string;
  readonly planId: string;
  readonly prompt: string;
  readonly images?: readonly Attachment[];
  readonly scope:
    | { readonly kind: 'workspace'; readonly workspaceId: WorkspaceId }
    | { readonly kind: 'global' };
  readonly interactionMode?: AssistantInteractionMode;
  readonly rootNodeId?: string;
  readonly sessionKey?: string;
  readonly isContinuation?: boolean;
  readonly workTypeId?: string;
  readonly settings?: WorkExecutionSettings;
  readonly leaseMounted?: boolean;
  readonly brief?: PlanBrief;
  readonly hasTimeline?: boolean;
  readonly hasDraftNodes?: boolean;
  readonly hasWaitNodes?: boolean;
  readonly referenceCatalog?: string;
  readonly displayPrompt?: string;
  readonly nodesSummary?: readonly AssistantNodeSummaryItem[];
  readonly summarySnapshot?: JsonValue;
  readonly cwd?: string;
  readonly branchAssist?: AssistMode;
  readonly joinAssist?: AssistMode;
  readonly topologyEditAssist?: AssistMode;
  readonly anchorNode?: AssistantNodeSummaryItem;
  readonly selectedNodes?: readonly AssistantSelectedNodeItem[];
  readonly selectedMaterialCount?: number;
  readonly resolvedSelectionIntent?: SelectionIntent;
  readonly hasPendingClarification?: boolean;
  readonly selectionDecision?: SelectionDecision;
  readonly gitContext?: AssistantGitContext;
  readonly sourceNodes?: readonly AssistantSourceNodeItem[];
  readonly sourceMaterials?: readonly AssistantSourceMaterialItem[];
  readonly pendingMaterialBatch?: PendingMaterialBatch;
  readonly intent?: AssistantIntent;
  readonly entry?: 'conversation' | 'selection';
  readonly treeOverride?: readonly PromptContributionNode[];
  readonly onProgress?: (progress: PlannerProgress) => void | Promise<void>;
  readonly executeFormalTurn?: (spec: AssistantFormalTurnSpec, signal: AbortSignal) => Promise<TurnOutcome>;
}

export interface MaterialBatchReceipt {
  readonly batchId: MaterialBatchId;
  readonly requestDigest: string;
  readonly materialIds: readonly string[];
  readonly createdAtMs: number;
}

export interface CommitMaterialBatchItem {
  readonly draftId: MaterialDraftId;
  readonly materialId: string;
  readonly title: string;
  readonly text: string;
  readonly rect: CanvasRect;
}

export interface CommitMaterialBatchRequest {
  readonly planId: PlanId;
  readonly batchId: MaterialBatchId;
  readonly expectedRevision: number;
  readonly requestDigestInput: string;
  readonly sourceRefs: PlanNodeSourceRefs;
  readonly anchorNodeId?: PlanNodeId;
  readonly createdAtMs: number;
  readonly items: readonly CommitMaterialBatchItem[];
}

export interface CommitMaterialBatchResult {
  readonly materialIds: readonly string[];
  readonly revision: number;
  readonly alreadyCommitted: boolean;
}

export interface PlanCanvasSidecarPort {
  readWithRevision(
    planId: PlanId,
  ): Result<{ readonly state: PlanCanvasSidecarState; readonly revision: number }, StudioError>;
  writeChecked(
    planId: PlanId,
    state: PlanCanvasSidecarState,
    expectedRevision?: number,
  ): Result<{ readonly state: PlanCanvasSidecarState; readonly revision: number }, StudioError>;
  commitMaterialBatch(req: CommitMaterialBatchRequest): Result<CommitMaterialBatchResult, StudioError>;
  isMatchingConfirmReceipt(planId: PlanId, batchId: MaterialBatchId, requestDigestInput: string): boolean;
  listMaterialBatchReceipts(planId: PlanId): readonly MaterialBatchReceipt[];
}

export interface AssistantRuntimeConfig {
  readonly name: string;
  readonly engine: EngineId;
  readonly resolvedModelConfig?: import('@nan-studio/protocol').ResolvedModelConfig;
  readonly model: string;
  readonly permission: PermissionPolicy;
  readonly timeouts: { readonly idleSec: number; readonly hardSec: number | null };
  readonly studioAccess: readonly string[];
}

export interface AssistantPlanner {
  propose(ctx: AssistantContext, signal: AbortSignal): Promise<Result<PlanProposal, StudioError>>;
  previewPrompt?(ctx: Omit<AssistantContext, 'executeFormalTurn'>): AssistantPromptPreview;
  resolveRuntimeConfig?(opts?: {
    readonly workspaceId?: WorkspaceId;
    readonly engineOverride?: EngineId;
    readonly interactionMode?: AssistantInteractionMode;
    readonly modelConfig?: import('@nan-studio/protocol').ModelConfig;
    readonly frozenModelConfig?: import('@nan-studio/protocol').ResolvedModelConfig;
    readonly modelOverride?: string;
    readonly permissionOverride?: PermissionPolicy;
  }): Promise<Result<AssistantRuntimeConfig, StudioError>>;
}

export interface FederationRouter {
  isRemoteNode(nodeId?: FederatedNodeId): boolean;
  dispatchRemote(
    cmd: FederatedCommand,
  ): Promise<
    Result<{ readonly streamId: StreamId; readonly fromSeq: number; readonly toSeq: number }, StudioError>
  >;
  fetchRemoteDeliverables?(
    nodeId: FederatedNodeId,
    workId: WorkId,
  ): Promise<Result<{ readonly summary?: string }, StudioError>>;
}

export interface ExternalLockLeaseRecord {
  readonly bucket: LockBucketId;
  readonly owner: Extract<LockOwner, { kind: 'external' }>;
  readonly expiresAtMs: number;
}

export interface ExternalLockLeaseStore {
  load(): readonly ExternalLockLeaseRecord[];
  save(records: readonly ExternalLockLeaseRecord[]): void;
}

export interface StudioEnginePorts {
  readonly relayPrompt?: (id: string, ws?: WorkspaceId) => string | undefined;
  readonly externalLockLeases?: ExternalLockLeaseStore;
  readonly eventStore: EventStore;
  readonly streamStore: StreamStore;
  readonly blobStore: BlobStore;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly timer: Timer;
  readonly nodeRunner: NodeRunner;
  readonly engines: EngineRegistry;
  readonly compileEnv: CompileEnvReader;
  readonly promptAssembler: PromptAssembler;
  readonly credentials: TurnCredentialIssuer;
  readonly workspaceOps?: WorkspaceOps;

  readonly assistantPlanner?: AssistantPlanner;
  readonly planCanvasSidecar?: PlanCanvasSidecarPort;
  readonly federationRouter?: FederationRouter;
  /** Optional host OS probe to detect dead external lock holder PIDs (never import `node:*` in engine). */
  readonly isPidAlive?: (pid: number) => boolean;
}
