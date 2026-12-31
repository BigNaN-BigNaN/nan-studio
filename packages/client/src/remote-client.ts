import type {
  AnyCommand,
  AnyEnvelope,
  AssistantPromptPreview,
  AssistantPromptPreviewRequest,
  BlobRef,
  BrowserSessionResult,
  CanvasDetailQuery,
  CanvasDetailResult,
  CanvasDisplaySnapshot,
  CanvasDisplayWrite,
  CanvasViewScope,
  CliAssetEngineStatus,
  CliAssetSyncApplyResult,
  CliAssetSyncPreviewResult,
  CliAssetSyncScope,
  CliDiscoveredAsset,
  CliJob,
  CliToolAction,
  CodebuddyApiKeyEnv,
  CodebuddyLoginMethod,
  CommandResult,
  ConfigChangeNotification,
  ConfigDiagnostic,
  ConfigKind,
  ConfigSnapshotPublic,
  DecisionChainItem,
  DiffFileResult,
  DiffQuery,
  DiffSummaryResult,
  DispatchAck,
  EngineAuthStatus,
  EngineId,
  EngineModelsResult,
  EngineStatus,
  EventEnvelope,
  ExtendedStudioClient,
  ExternalCliEngineId,
  ExternalLockAcquireRequest,
  ExternalLockAcquireResult,
  ExternalLockHeartbeatRequest,
  ExternalLockReleaseRequest,
  ExtractedMaterialDraft,
  ExtractMaterialRequest,
  FederatedCommand,
  FederatedNode,
  FederatedNodeId,
  FederatedWorkspace,
  FederationStatus,
  ForceReleaseLockRequest,
  HelloResponse,
  InboxItem,
  JsonValue,
  LeaseId,
  LeaseState,
  LeaseSummary,
  LockSnapshot,
  OrphanWorktree,
  PlanCanvasSidecarSnapshot,
  PlanCanvasSidecarState,
  PlanCanvasSummary,
  PlanDeleteReview,
  PlanId,
  PlanState,
  PlanSummary,
  RegisterWorkspaceInput,
  RegisterWorkspaceResult,
  RunId,
  RunState,
  RunSummary,
  StreamFrame,
  StreamId,
  StudioError,
  StudioErrorCode,
  SubscriptionQuota,
  SystemPushKind,
  Transcript,
  TurnId,
  Unsubscribe,
  UsageStatsQuery,
  UsageStatsResult,
  WorkId,
  WorkState,
  WorkSummary,
  WorkSummaryChange,
  WorkspaceBranchesResult,
  WorkspaceBrowseResult,
  WorkspaceId,
  WorkspaceInspectResult,
  WorkspaceMcpRequest,
  WorkspaceMcpResult,
  WorkspaceTopology,
  WsClientFrame,
  WsServerFrame,
} from '@nan-studio/protocol';
import { CONFIG_IF_MATCH_ABSENT, err, makeError, ok } from '@nan-studio/protocol';

export interface RemoteStudioClientOptions {
  readonly baseUrl: string;
  readonly token?: string;
  readonly wsFactory?: (url: string, protocols?: string | string[]) => WebSocket;
  readonly fetchFn?: typeof fetch;
  readonly onConnectionChange?: (connected: boolean) => void;
  readonly onBuildIdChanged?: (newBuildId: string, oldBuildId: string) => void;
}

const DISPATCH_MAX_NETWORK_RETRIES = 2;
const WS_RECONNECT_BASE_MS = 500;
const WS_RECONNECT_MAX_MS = 10_000;
const WS_SUBPROTOCOL = 'nan.v1';
const VALID_SUBPROTOCOL_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

type StreamListener = {
  readonly fn: (event: AnyEnvelope) => void;
  lastSeq: number;
};

type TurnListener = {
  readonly fn: (frames: readonly StreamFrame[]) => void;
  readonly minOffset: number;
  lastOffset: number | null;
};

type SummaryListener = {
  readonly fn: (change: { readonly kind: string; readonly items: readonly unknown[] }) => void;
};

type SnapshotListener = {
  readonly fn: (data: unknown) => void;
};

type TopicKind = 'stream' | 'turn' | 'list' | 'snapshot';

interface TopicEntry {
  subId: string;
  readonly key: string;
  readonly topic: string;
  readonly kind: TopicKind;
  cursor: number | undefined;
  hasSnapshot: boolean;
  lastSnapshot: unknown;
  readonly streamListeners: Set<StreamListener>;
  readonly turnListeners: Set<TurnListener>;
  readonly summaryListeners: Set<SummaryListener>;
  readonly snapshotListeners: Set<SnapshotListener>;
}

function generateIdempotencyKey(): string {
  const gCrypto = globalThis.crypto;
  if (gCrypto && typeof gCrypto.randomUUID === 'function') {
    return gCrypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (gCrypto && typeof gCrypto.getRandomValues === 'function') {
    gCrypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function buildQuery(params: Record<string, string | number | boolean | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) {
      qs.set(k, String(v));
    }
  }
  const encoded = qs.toString();
  return encoded ? `?${encoded}` : '';
}

function statusToErrorCode(status: number): StudioErrorCode {
  switch (status) {
    case 400:
      return 'INVALID_COMMAND_PAYLOAD';
    case 401:
      return 'UNAUTHENTICATED';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'CLI_JOB_NOT_FOUND';
    case 409:
      return 'INVALID_STATE_TRANSITION';
    case 412:
      return 'CONFIG_CONFLICT';
    case 422:
      return 'IDEMPOTENCY_MISMATCH';
    case 503:
      return 'STORE_UNAVAILABLE';
    default:
      return 'INTERNAL_ERROR';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unwrapField<T>(data: unknown, key: string): T {
  if (isRecord(data) && key in data) {
    return data[key] as T;
  }
  return data as T;
}

function unwrapItems<T>(data: unknown, ...keys: readonly string[]): readonly T[] {
  if (Array.isArray(data)) {
    return data as readonly T[];
  }
  if (isRecord(data)) {
    for (const k of keys) {
      if (k in data && Array.isArray(data[k])) {
        return data[k] as readonly T[];
      }
    }
  }
  return [];
}

function parseErrorBody(status: number, statusText: string, rawText: string): StudioError {
  if (rawText) {
    try {
      const parsed: unknown = JSON.parse(rawText);
      if (isRecord(parsed)) {
        const inner = isRecord(parsed['error']) ? parsed['error'] : parsed;
        if (typeof inner['code'] === 'string' && typeof inner['message'] === 'string') {
          return makeError(
            inner['code'] as StudioErrorCode,
            inner['message'],
            inner['details'] as JsonValue | undefined,
          );
        }
      }
    } catch {
      // fall through to status fallback
    }
  }
  return makeError(statusToErrorCode(status), `HTTP ${status}${statusText ? ` ${statusText}` : ''}`);
}

export class RemoteStudioClient implements ExtendedStudioClient {
  private readonly baseUrl: string;
  private readonly token: string | undefined;
  private readonly fetchFn: typeof fetch;
  private readonly wsFactory: (url: string, protocols?: string | string[]) => WebSocket;
  private readonly onConnectionChange: RemoteStudioClientOptions['onConnectionChange'];
  private readonly onBuildIdChanged: ((newBuildId: string, oldBuildId: string) => void) | undefined;

  private ws: WebSocket | null = null;
  private disposed = false;
  private hasConnectedOnce = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private nextSubCounter = 1;
  private lastBuildId: string | null = null;

  private readonly topics = new Map<string, TopicEntry>();
  private readonly subIdToTopic = new Map<string, TopicEntry>();
  private readonly systemListeners = new Set<(kind: SystemPushKind, data?: JsonValue) => void>();

  constructor(options: RemoteStudioClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.token = options.token;
    this.fetchFn = options.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.wsFactory =
      options.wsFactory ??
      ((url, protocols) =>
        protocols !== undefined ? new globalThis.WebSocket(url, protocols) : new globalThis.WebSocket(url));
    this.onConnectionChange = options.onConnectionChange;
    this.onBuildIdChanged = options.onBuildIdChanged;
  }

  reviewOperation<T = unknown>(decision: import('@nan-studio/protocol').ReviewDecision) {
    return this.requestJson<T>('POST', '/api/operations/review', { json: decision });
  }

  portablePlan<T = unknown>(input: Record<string, unknown>) {
    return this.requestJson<T>('POST', '/api/portable', { json: input });
  }

  openOperations(workspaceId: string, packs: readonly import('@nan-studio/protocol').ToolPack[] = ['view']) {
    return this.requestJson<{
      token: string;
      workspaceId: string;
      packs: readonly import('@nan-studio/protocol').ToolPack[];
      expires: number;
      operations: readonly import('@nan-studio/protocol').Operation[];
    }>('POST', '/api/operations/session', { json: { workspaceId, packs } });
  }

  operate<T = unknown>(
    token: string,
    operation: import('@nan-studio/protocol').Operation,
    input: Record<string, unknown> = {},
  ) {
    return this.requestJson<T>('POST', '/api/operations', {
      headers: { Authorization: 'Bearer ' + token },
      json: { operation, input },
    });
  }

  // --- HTTP transport ---

  private buildHeaders(extra?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = {};
    if (this.token !== undefined) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }
    if (extra) {
      for (const [k, v] of Object.entries(extra)) {
        headers[k] = v;
      }
    }
    return headers;
  }

  private async requestRawWithResponse(
    method: string,
    path: string,
    opts?: {
      readonly headers?: Record<string, string>;
      readonly signal?: AbortSignal | undefined;
      readonly body?: BodyInit;
    },
  ): Promise<CommandResult<{ readonly value: unknown; readonly response: Response }>> {
    const url = `${this.baseUrl}${path}`;
    const init: RequestInit = {
      method,
      headers: this.buildHeaders(opts?.headers),
      ...(opts?.signal ? { signal: opts.signal } : {}),
      ...(opts?.body !== undefined ? { body: opts.body } : {}),
    };

    let res: Response;
    try {
      res = await this.fetchFn(url, init);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(makeError('STORE_UNAVAILABLE', `Network error: ${msg}`));
    }

    const text = await res.text();
    if (!res.ok) {
      return err(parseErrorBody(res.status, res.statusText, text));
    }

    if (!text) {
      return ok({ value: undefined, response: res });
    }

    try {
      return ok({ value: JSON.parse(text) as unknown, response: res });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(makeError('INTERNAL_ERROR', `Invalid JSON response: ${msg}`));
    }
  }

  private async requestRaw(
    method: string,
    path: string,
    opts?: {
      readonly headers?: Record<string, string>;
      readonly signal?: AbortSignal | undefined;
      readonly body?: BodyInit;
    },
  ): Promise<CommandResult<unknown>> {
    const r = await this.requestRawWithResponse(method, path, opts);
    if (!r.ok) return r;
    return ok(r.value.value);
  }

  private async requestJson<T>(
    method: string,
    path: string,
    opts?: {
      readonly headers?: Record<string, string>;
      readonly signal?: AbortSignal | undefined;
      readonly json?: unknown;
      readonly map?: (raw: unknown) => T;
    },
  ): Promise<CommandResult<T>> {
    const headers: Record<string, string> = { ...(opts?.headers ?? {}) };
    let body: string | undefined;
    if (opts?.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.json);
    }
    const res = await this.requestRaw(method, path, {
      headers,
      ...(opts?.signal ? { signal: opts.signal } : {}),
      ...(body !== undefined ? { body } : {}),
    });
    if (!res.ok) return res;
    return ok(opts?.map ? opts.map(res.value) : (res.value as T));
  }

  // --- Core & Lifecycle ---

  async hello(): Promise<CommandResult<HelloResponse>> {
    const res = await this.requestJson<HelloResponse>('GET', '/api/hello');
    if (res.ok) {
      this.lastBuildId = res.value.build.buildId;
    }
    return res;
  }

  async createBrowserSession(token?: string): Promise<CommandResult<BrowserSessionResult>> {
    if (token !== undefined) {
      const trimmed = token.trim();
      if (!trimmed) {
        return err(makeError('UNAUTHENTICATED', 'Access token is required'));
      }
      return this.requestJson<BrowserSessionResult>('POST', '/api/auth/session', {
        headers: { Authorization: `Bearer ${trimmed}` },
      });
    }
    return this.requestJson<BrowserSessionResult>('POST', '/api/auth/session');
  }

  async establishBrowserSession(): Promise<CommandResult<void>> {
    const res = await this.createBrowserSession();
    if (!res.ok) return res;
    return ok(undefined);
  }

  logoutBrowserSession(): Promise<CommandResult<{ readonly ok: true }>> {
    return this.requestJson<{ readonly ok: true }>('POST', '/api/auth/logout');
  }

  async dispatch(
    command: AnyCommand,
    opts?: { readonly idempotencyKey?: string },
  ): Promise<CommandResult<DispatchAck>> {
    const idempotencyKey = opts?.idempotencyKey ?? generateIdempotencyKey();
    const url = `${this.baseUrl}/api/commands`;
    const body = JSON.stringify({ command });

    for (let attempt = 0; attempt <= DISPATCH_MAX_NETWORK_RETRIES; attempt++) {
      let res: Response;
      try {
        res = await this.fetchFn(url, {
          method: 'POST',
          headers: this.buildHeaders({
            'Content-Type': 'application/json',
            'Idempotency-Key': idempotencyKey,
          }),
          body,
        });
      } catch (e: unknown) {
        if (attempt < DISPATCH_MAX_NETWORK_RETRIES) {
          continue;
        }
        const msg = e instanceof Error ? e.message : String(e);
        return err(makeError('STORE_UNAVAILABLE', `Network error: ${msg}`));
      }

      const text = await res.text();
      if (!res.ok) {
        return err(parseErrorBody(res.status, res.statusText, text));
      }

      try {
        const parsed: unknown = text ? JSON.parse(text) : undefined;
        return ok(unwrapField<DispatchAck>(parsed, 'ack'));
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        return err(makeError('INTERNAL_ERROR', `Invalid JSON response: ${msg}`));
      }
    }

    return err(makeError('STORE_UNAVAILABLE', 'Dispatch failed after retries'));
  }

  // --- Aggregate & Stream Queries ---

  getWork(workId: WorkId): Promise<CommandResult<WorkState>> {
    return this.requestJson('GET', `/api/works/${encodeURIComponent(workId)}`, {
      map: (raw) => unwrapField<WorkState>(raw, 'state'),
    });
  }

  listWorks(opts?: {
    readonly status?: string;
    readonly limit?: number;
    readonly cursor?: string;
  }): Promise<CommandResult<readonly WorkSummary[]>> {
    const q = buildQuery({
      status: opts?.status,
      limit: opts?.limit,
      cursor: opts?.cursor,
    });
    return this.requestJson('GET', `/api/works${q}`, {
      map: (raw) => unwrapItems<WorkSummary>(raw, 'items', 'works'),
    });
  }

  async deleteWork(workId: WorkId): Promise<CommandResult<void>> {
    const res = await this.requestRaw('DELETE', `/api/works/${encodeURIComponent(workId)}`);
    if (!res.ok) return res;
    return ok(undefined);
  }

  getRun(runId: RunId): Promise<CommandResult<RunState>> {
    return this.requestJson('GET', `/api/runs/${encodeURIComponent(runId)}`, {
      map: (raw) => unwrapField<RunState>(raw, 'state'),
    });
  }

  listRuns(): Promise<CommandResult<readonly RunSummary[]>> {
    return this.requestJson('GET', '/api/runs', {
      map: (raw) => unwrapItems<RunSummary>(raw, 'items', 'runs'),
    });
  }

  async deleteRun(runId: RunId): Promise<CommandResult<void>> {
    const res = await this.requestRaw('DELETE', `/api/runs/${encodeURIComponent(runId)}`);
    if (!res.ok) return res;
    return ok(undefined);
  }

  getLease(leaseId: LeaseId): Promise<CommandResult<LeaseState>> {
    return this.requestJson('GET', `/api/leases/${encodeURIComponent(leaseId)}`, {
      map: (raw) => unwrapField<LeaseState>(raw, 'state'),
    });
  }

  listLeases(): Promise<CommandResult<readonly LeaseSummary[]>> {
    return this.requestJson('GET', '/api/leases', {
      map: (raw) => unwrapItems<LeaseSummary>(raw, 'items', 'leases'),
    });
  }

  previewCompletedNodeDelete(
    planId: PlanId,
    planNodeId: import('@nan-studio/protocol').PlanNodeId,
  ): Promise<CommandResult<import('@nan-studio/protocol').CompletedNodeDeletePreview>> {
    return this.requestJson(
      'GET',
      `/api/plans/${encodeURIComponent(planId)}/completed-delete-preview/${encodeURIComponent(planNodeId)}`,
    );
  }
  previewPlanRedraft(
    planId: PlanId,
    planNodeId: import('@nan-studio/protocol').PlanNodeId,
  ): Promise<CommandResult<import('@nan-studio/protocol').RedraftPreview>> {
    return this.requestJson(
      'GET',
      `/api/plans/${encodeURIComponent(planId)}/redraft-preview/${encodeURIComponent(planNodeId)}`,
    );
  }
  getPlan(planId: PlanId): Promise<CommandResult<PlanState>> {
    return this.requestJson('GET', `/api/plans/${encodeURIComponent(planId)}`, {
      map: (raw) => unwrapField<PlanState>(raw, 'state'),
    });
  }

  listPlans(): Promise<CommandResult<readonly PlanSummary[]>> {
    return this.requestJson('GET', '/api/plans', {
      map: (raw) => unwrapItems<PlanSummary>(raw, 'items', 'plans'),
    });
  }

  async deletePlan(planId: PlanId, release?: PlanDeleteReview): Promise<CommandResult<void>> {
    const res = await this.requestJson(
      'DELETE',
      `/api/plans/${encodeURIComponent(planId)}`,
      release ? { json: { release } } : undefined,
    );
    if (!res.ok) return res;
    return ok(undefined);
  }

  getPlanCanvasDisplaySnapshot(
    planId: PlanId,
    signal?: AbortSignal,
  ): Promise<CommandResult<CanvasDisplaySnapshot>> {
    return this.requestJson('GET', `/api/plans/${encodeURIComponent(planId)}/canvas-display`, { signal });
  }
  savePlanCanvasDisplaySnapshot(
    planId: PlanId,
    write: CanvasDisplayWrite,
  ): Promise<CommandResult<CanvasDisplaySnapshot>> {
    return this.requestJson('PUT', `/api/plans/${encodeURIComponent(planId)}/canvas-display`, {
      json: write,
    });
  }
  queryPlanCanvasSummary(
    planId: PlanId,
    scope: CanvasViewScope,
    signal?: AbortSignal,
  ): Promise<CommandResult<PlanCanvasSummary>> {
    return this.requestJson('POST', `/api/plans/${encodeURIComponent(planId)}/canvas-summary`, {
      json: scope,
      signal,
    });
  }
  queryPlanCanvasDetails(
    planId: PlanId,
    query: CanvasDetailQuery,
    signal?: AbortSignal,
  ): Promise<CommandResult<readonly CanvasDetailResult[]>> {
    return this.requestJson('POST', `/api/plans/${encodeURIComponent(planId)}/canvas-details`, {
      json: query,
      signal,
    });
  }
  getPlanCanvasSidecar(planId: PlanId): Promise<CommandResult<PlanCanvasSidecarState>> {
    return this.requestJson('GET', `/api/plans/${encodeURIComponent(planId)}/canvas-sidecar`);
  }

  savePlanCanvasSidecar(
    planId: PlanId,
    state: PlanCanvasSidecarState,
    opts?: { readonly expectedRevision?: number },
  ): Promise<CommandResult<PlanCanvasSidecarState>> {
    const headers: Record<string, string> = {};
    if (opts?.expectedRevision !== undefined) {
      headers['X-Expected-Sidecar-Revision'] = String(opts.expectedRevision);
    }
    return this.requestJson('PUT', `/api/plans/${encodeURIComponent(planId)}/canvas-sidecar`, {
      headers,
      json: state,
    });
  }

  async getPlanCanvasSidecarSnapshot(planId: PlanId): Promise<CommandResult<PlanCanvasSidecarSnapshot>> {
    const r = await this.requestRawWithResponse(
      'GET',
      `/api/plans/${encodeURIComponent(planId)}/canvas-sidecar`,
    );
    if (!r.ok) return r;
    const rawRev = r.value.response.headers.get('x-sidecar-revision');
    const parsedRev = rawRev !== null && /^\d+$/.test(rawRev.trim()) ? Number(rawRev.trim()) : 0;
    return ok({
      state: r.value.value as PlanCanvasSidecarState,
      revision: parsedRev,
    });
  }

  async savePlanCanvasSidecarSnapshot(
    planId: PlanId,
    state: PlanCanvasSidecarState,
    opts?: { readonly expectedRevision?: number },
  ): Promise<CommandResult<PlanCanvasSidecarSnapshot>> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (opts?.expectedRevision !== undefined) {
      headers['X-Expected-Sidecar-Revision'] = String(opts.expectedRevision);
    }
    const r = await this.requestRawWithResponse(
      'PUT',
      `/api/plans/${encodeURIComponent(planId)}/canvas-sidecar`,
      {
        headers,
        body: JSON.stringify(state),
      },
    );
    if (!r.ok) return r;
    const rawRev = r.value.response.headers.get('x-sidecar-revision');
    const parsedRev = rawRev !== null && /^\d+$/.test(rawRev.trim()) ? Number(rawRev.trim()) : 0;
    return ok({
      state: r.value.value as PlanCanvasSidecarState,
      revision: parsedRev,
    });
  }

  materialReference(planId: PlanId, hash: string): Promise<CommandResult<{ path: string }>> {
    return this.requestJson(
      'POST',
      `/api/plans/${encodeURIComponent(planId)}/materials/reference/${encodeURIComponent(hash)}`,
      { json: {} },
    );
  }
  extractPlanMaterial(
    planId: PlanId,
    req: ExtractMaterialRequest,
  ): Promise<CommandResult<ExtractedMaterialDraft>> {
    return this.requestJson('POST', `/api/plans/${encodeURIComponent(planId)}/materials/extract`, {
      json: req,
    });
  }

  getTranscript(turnId: TurnId): Promise<CommandResult<Transcript>> {
    return this.requestJson('GET', `/api/turns/${encodeURIComponent(turnId)}/transcript`);
  }

  getInbox(): Promise<CommandResult<readonly InboxItem[]>> {
    return this.requestJson('GET', '/api/inbox', {
      map: (raw) => unwrapItems<InboxItem>(raw, 'items', 'inbox'),
    });
  }

  getSubscriptionQuota(engine: 'agy' | 'codex'): Promise<CommandResult<readonly SubscriptionQuota[]>> {
    return this.requestJson('GET', `/api/usage/quota/${engine}`);
  }

  getUsageStats(query?: UsageStatsQuery): Promise<CommandResult<UsageStatsResult>> {
    const q = buildQuery({
      ...(query?.workspaceId !== undefined ? { workspaceId: query.workspaceId } : {}),
      ...(query?.engine !== undefined ? { engine: query.engine } : {}),
      ...(query?.originKind !== undefined ? { originKind: query.originKind } : {}),
      ...(query?.sinceMs !== undefined ? { sinceMs: query.sinceMs } : {}),
      ...(query?.untilMs !== undefined ? { untilMs: query.untilMs } : {}),
    });
    return this.requestJson('GET', `/api/usage/stats${q}`);
  }

  getStreamEvents(streamId: StreamId, afterSeq: number): Promise<CommandResult<readonly EventEnvelope[]>> {
    const q = buildQuery({ afterSeq });
    return this.requestJson('GET', `/api/streams/${encodeURIComponent(streamId)}/events${q}`, {
      map: (raw) => unwrapItems<EventEnvelope>(raw, 'events', 'items'),
    });
  }

  // --- Blobs ---

  async uploadBlob(data: Uint8Array, mime: string): Promise<CommandResult<BlobRef>> {
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    const res = await this.requestRaw('POST', '/api/blobs', {
      headers: { 'Content-Type': mime },
      body: new Blob([copy], { type: mime }),
    });
    if (!res.ok) return res;
    return ok(res.value as BlobRef);
  }

  async createWebPreview(
    entry: string,
    files: readonly { path: string; sha256: string }[],
    signal?: AbortSignal,
  ): Promise<CommandResult<string>> {
    const res = await this.requestJson<{ path: string }>('POST', '/api/web-previews', {
      json: { entry, files },
      signal,
    });
    return res.ok ? ok(this.baseUrl + res.value.path) : res;
  }

  getBlobUrl(sha256: string): string {
    return `${this.baseUrl}/api/blobs/${encodeURIComponent(sha256)}`;
  }

  blobAvailable(sha256: string): Promise<CommandResult<boolean>> {
    return this.requestJson('GET', `/api/blobs/${encodeURIComponent(sha256)}?availability=1`);
  }

  async fetchBlob(
    sha256: string,
  ): Promise<CommandResult<{ readonly bytes: Uint8Array; readonly mime: string }>> {
    const url = this.getBlobUrl(sha256);
    try {
      const res = await this.fetchFn(url, {
        method: 'GET',
        headers: this.buildHeaders(),
      });
      if (!res.ok) {
        const text = await res.text();
        return err(parseErrorBody(res.status, res.statusText, text));
      }
      const buf = await res.arrayBuffer();
      const mime = res.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream';
      return ok({ bytes: new Uint8Array(buf), mime });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(makeError('STORE_UNAVAILABLE', `Network error: ${msg}`));
    }
  }

  // --- Two-Stage Diff & Decision Chain ---

  getWorkDiffSummary(
    workId: WorkId,
    opts?: {
      readonly nodeId?: string;
      readonly attempt?: number;
      readonly leaseId?: string;
      readonly relPath?: string;
      readonly vs?: 'worktree' | 'targetBranch';
    },
  ): Promise<CommandResult<DiffSummaryResult>> {
    const q = buildQuery({
      nodeId: opts?.nodeId,
      attempt: opts?.attempt,
      leaseId: opts?.leaseId,
      relPath: opts?.relPath,
      vs: opts?.vs,
    });
    return this.requestJson('GET', `/api/works/${encodeURIComponent(workId)}/diff/summary${q}`);
  }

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
  ): Promise<CommandResult<DiffFileResult>> {
    const q = buildQuery({
      path,
      nodeId: opts?.nodeId,
      attempt: opts?.attempt,
      leaseId: opts?.leaseId,
      relPath: opts?.relPath,
      vs: opts?.vs,
    });
    return this.requestJson('GET', `/api/works/${encodeURIComponent(workId)}/diff/file${q}`);
  }

  getLeaseDiffSummary(
    leaseId: LeaseId,
    opts?: { readonly relPath?: string; readonly vs?: 'worktree' | 'targetBranch' },
  ): Promise<CommandResult<DiffSummaryResult>> {
    const q = buildQuery({
      relPath: opts?.relPath,
      vs: opts?.vs,
    });
    return this.requestJson('GET', `/api/leases/${encodeURIComponent(leaseId)}/diff/summary${q}`);
  }

  getLeaseDiffFile(
    leaseId: LeaseId,
    path: string,
    opts?: { readonly relPath?: string; readonly vs?: 'worktree' | 'targetBranch' },
  ): Promise<CommandResult<DiffFileResult>> {
    const q = buildQuery({
      path,
      relPath: opts?.relPath,
      vs: opts?.vs,
    });
    return this.requestJson('GET', `/api/leases/${encodeURIComponent(leaseId)}/diff/file${q}`);
  }

  queryDiffSummary(query: DiffQuery): Promise<CommandResult<DiffSummaryResult>> {
    return this.requestJson('POST', '/api/diff/summary', { json: query });
  }

  getDecisionChain(workId: WorkId): Promise<CommandResult<readonly DecisionChainItem[]>> {
    return this.requestJson('GET', `/api/works/${encodeURIComponent(workId)}/decision-chain`, {
      map: (raw) => unwrapItems<DecisionChainItem>(raw, 'items'),
    });
  }

  // --- Config ---

  getConfigSnapshot(workspaceId?: WorkspaceId): Promise<CommandResult<ConfigSnapshotPublic>> {
    return this.requestJson(
      'GET',
      workspaceId
        ? `/api/config/snapshot?workspaceId=${encodeURIComponent(workspaceId)}`
        : '/api/config/snapshot',
    );
  }

  putConfig(
    kind: ConfigKind,
    id: string,
    content: string,
    ifMatch: string,
    layer?: 'global' | 'workspace',
    workspaceId?: WorkspaceId,
    encoding?: 'base64',
  ): Promise<CommandResult<{ readonly etag: string }>> {
    const headers: Record<string, string> =
      ifMatch === CONFIG_IF_MATCH_ABSENT ? { 'If-None-Match': '*' } : { 'If-Match': ifMatch };
    const q = buildQuery({ workspaceId });
    return this.requestJson('PUT', `/api/config/${encodeURIComponent(kind)}/${encodeURIComponent(id)}${q}`, {
      headers,
      json: { content, ...(layer ? { layer } : {}), ...(encoding ? { encoding } : {}) },
    });
  }

  async deleteConfig(
    kind: ConfigKind,
    id: string,
    ifMatch: string,
    layer?: 'global' | 'workspace',
    workspaceId?: WorkspaceId,
  ): Promise<CommandResult<void>> {
    const q = buildQuery({ layer, workspaceId });
    const headers: Record<string, string> =
      ifMatch === CONFIG_IF_MATCH_ABSENT ? { 'If-None-Match': '*' } : { 'If-Match': ifMatch };
    const res = await this.requestRaw(
      'DELETE',
      `/api/config/${encodeURIComponent(kind)}/${encodeURIComponent(id)}${q}`,
      {
        headers,
      },
    );
    if (!res.ok) return res;
    return ok(undefined);
  }

  validateConfig(kind: ConfigKind, content?: string): Promise<CommandResult<readonly ConfigDiagnostic[]>> {
    return this.requestJson('POST', `/api/config/${encodeURIComponent(kind)}/validate`, {
      json: content !== undefined ? { content } : {},
      map: (raw) => unwrapItems<ConfigDiagnostic>(raw, 'diagnostics', 'items'),
    });
  }

  reloadConfig(): Promise<CommandResult<ConfigSnapshotPublic>> {
    return this.requestJson('POST', '/api/admin/config-reload');
  }

  workspaceMcp(opts: WorkspaceMcpRequest): Promise<CommandResult<WorkspaceMcpResult>> {
    return this.requestJson('POST', '/api/workspaces/mcp', {
      json: opts,
      map: (raw) => raw as WorkspaceMcpResult,
    });
  }
  inspectCliAssetSync(opts: {
    readonly scope: CliAssetSyncScope;
    readonly workspaceId?: WorkspaceId;
    readonly keys?: readonly string[];
  }): Promise<CommandResult<readonly CliAssetEngineStatus[]>> {
    return this.requestJson('POST', '/api/assets/cli/inspect', {
      json: opts,
      map: (raw) => unwrapItems<CliAssetEngineStatus>(raw, 'statuses', 'items'),
    });
  }

  previewCliAssetSync(opts: {
    readonly scope: CliAssetSyncScope;
    readonly workspaceId?: WorkspaceId;
    readonly engines: readonly ExternalCliEngineId[];
    readonly keys: readonly string[];
  }): Promise<CommandResult<CliAssetSyncPreviewResult>> {
    return this.requestJson('POST', '/api/assets/cli/preview', { json: opts });
  }

  applyCliAssetSync(opts: {
    readonly scope: CliAssetSyncScope;
    readonly workspaceId?: WorkspaceId;
    readonly engines: readonly ExternalCliEngineId[];
    readonly keys: readonly string[];
  }): Promise<CommandResult<CliAssetSyncApplyResult>> {
    return this.requestJson('POST', '/api/assets/cli/apply', { json: opts });
  }

  scanCliAssets(opts: {
    readonly engine: ExternalCliEngineId;
    readonly scope: CliAssetSyncScope;
    readonly workspaceId?: WorkspaceId;
    readonly targetLayer?: 'global' | 'workspace';
  }): Promise<CommandResult<readonly CliDiscoveredAsset[]>> {
    return this.requestJson('POST', '/api/assets/cli/scan', {
      json: opts,
      map: (raw) => unwrapItems<CliDiscoveredAsset>(raw, 'items'),
    });
  }

  importCliAssets(opts: {
    readonly engine: ExternalCliEngineId;
    readonly scope: CliAssetSyncScope;
    readonly workspaceId?: WorkspaceId;
    readonly targetLayer: 'global' | 'workspace';
    readonly keys: readonly string[];
  }): Promise<CommandResult<{ readonly importedCount: number; readonly skippedFiles?: readonly string[] }>> {
    return this.requestJson('POST', '/api/assets/cli/import', { json: opts });
  }

  previewAssistantPrompt(req: AssistantPromptPreviewRequest): Promise<CommandResult<AssistantPromptPreview>> {
    return this.requestJson('POST', '/api/assistant/prompt-preview', { json: req });
  }

  // --- Engines & Workspaces ---

  listEngines(probe?: boolean): Promise<CommandResult<readonly EngineStatus[]>> {
    const q = buildQuery({ probe });
    return this.requestJson('GET', `/api/engines${q}`, {
      map: (raw) => unwrapItems<EngineStatus>(raw, 'engines', 'items'),
    });
  }

  previewModelConfig(
    request: import('@nan-studio/protocol').ModelPreviewRequest,
  ): Promise<CommandResult<import('@nan-studio/protocol').ResolvedModelConfig>> {
    return this.requestJson('POST', '/api/engines/model-preview', { json: request });
  }

  getEngineModels(engine: EngineId, refresh?: boolean): Promise<CommandResult<EngineModelsResult>> {
    const q = buildQuery({ refresh });
    return this.requestJson('GET', `/api/engines/${encodeURIComponent(engine)}/models${q}`);
  }

  getEngineAuth(engine: ExternalCliEngineId, refresh?: boolean): Promise<CommandResult<EngineAuthStatus>> {
    const q = buildQuery({ refresh });
    return this.requestJson('GET', `/api/engines/${encodeURIComponent(engine)}/auth${q}`, {
      map: (raw) => unwrapField<EngineAuthStatus>(raw, 'auth'),
    });
  }

  startEngineToolJob(engine: ExternalCliEngineId, action: CliToolAction): Promise<CommandResult<CliJob>> {
    return this.requestJson('POST', `/api/engines/${encodeURIComponent(engine)}/tool`, {
      json: { action },
      map: (raw) => unwrapField<CliJob>(raw, 'job'),
    });
  }

  startEngineLogin(
    engine: ExternalCliEngineId,
    method?: CodebuddyLoginMethod,
  ): Promise<CommandResult<CliJob>> {
    return this.requestJson('POST', `/api/engines/${encodeURIComponent(engine)}/auth/login`, {
      json: method !== undefined ? { method } : {},
      map: (raw) => unwrapField<CliJob>(raw, 'job'),
    });
  }

  logoutEngine(engine: ExternalCliEngineId): Promise<CommandResult<EngineAuthStatus>> {
    return this.requestJson('POST', `/api/engines/${encodeURIComponent(engine)}/auth/logout`, {
      json: {},
      map: (raw) => unwrapField<EngineAuthStatus>(raw, 'auth'),
    });
  }

  setCodebuddyApiKey(
    apiKey: string,
    environment?: CodebuddyApiKeyEnv | string,
  ): Promise<CommandResult<EngineAuthStatus>> {
    return this.requestJson('PUT', '/api/engines/codebuddy/api-key', {
      json: { apiKey, ...(environment !== undefined ? { environment } : {}) },
      map: (raw) => unwrapField<EngineAuthStatus>(raw, 'auth'),
    });
  }

  clearCodebuddyApiKey(): Promise<CommandResult<EngineAuthStatus>> {
    return this.requestJson('DELETE', '/api/engines/codebuddy/api-key', {
      map: (raw) => unwrapField<EngineAuthStatus>(raw, 'auth'),
    });
  }

  getCliJob(jobId: string): Promise<CommandResult<CliJob>> {
    return this.requestJson('GET', `/api/cli-jobs/${encodeURIComponent(jobId)}`, {
      map: (raw) => unwrapField<CliJob>(raw, 'job'),
    });
  }

  sendCliJobInput(jobId: string, text: string): Promise<CommandResult<CliJob>> {
    return this.requestJson('POST', `/api/cli-jobs/${encodeURIComponent(jobId)}/input`, {
      json: { text },
      map: (raw) => unwrapField<CliJob>(raw, 'job'),
    });
  }

  cancelCliJob(jobId: string): Promise<CommandResult<CliJob>> {
    return this.requestJson('POST', `/api/cli-jobs/${encodeURIComponent(jobId)}/cancel`, {
      json: {},
      map: (raw) => unwrapField<CliJob>(raw, 'job'),
    });
  }

  browseWorkspaceDirectories(dirPath?: string): Promise<CommandResult<WorkspaceBrowseResult>> {
    const q = buildQuery({ path: dirPath });
    return this.requestJson('GET', `/api/workspaces/browse${q}`);
  }

  inspectWorkspacePath(rootPath: string): Promise<CommandResult<WorkspaceInspectResult>> {
    return this.requestJson('POST', '/api/workspaces/inspect', {
      json: { rootPath },
    });
  }

  registerWorkspace(input: RegisterWorkspaceInput): Promise<CommandResult<RegisterWorkspaceResult>> {
    return this.requestJson('POST', '/api/workspaces', {
      json: input,
    });
  }

  removeWorkspace(
    workspaceId: WorkspaceId,
  ): Promise<CommandResult<{ readonly etag: string; readonly activeWorkspaceId?: WorkspaceId }>> {
    return this.requestJson('DELETE', `/api/workspaces/${encodeURIComponent(workspaceId)}`);
  }

  setActiveWorkspace(
    workspaceId: WorkspaceId | null,
  ): Promise<CommandResult<{ readonly activeWorkspaceId?: WorkspaceId }>> {
    return this.requestJson('POST', '/api/workspaces/active', {
      json: { workspaceId },
    });
  }

  async getBlobText(sha256: string): Promise<CommandResult<string>> {
    const url = this.getBlobUrl(sha256);
    try {
      const res = await this.fetchFn(url, {
        method: 'GET',
        headers: this.buildHeaders(),
      });
      const text = await res.text();
      if (!res.ok) {
        return err(parseErrorBody(res.status, res.statusText, text));
      }
      return ok(text);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(makeError('STORE_UNAVAILABLE', `Network error: ${msg}`));
    }
  }

  getWorkspaceTopology(workspaceId: WorkspaceId): Promise<CommandResult<WorkspaceTopology>> {
    return this.requestJson('GET', `/api/workspaces/${encodeURIComponent(workspaceId)}/topology`);
  }

  getWorkspaceBranches(workspaceId: WorkspaceId): Promise<CommandResult<WorkspaceBranchesResult>> {
    return this.requestJson('GET', `/api/workspaces/${encodeURIComponent(workspaceId)}/branches`);
  }

  getWorkspaceOrphans(workspaceId?: WorkspaceId): Promise<CommandResult<readonly OrphanWorktree[]>> {
    const path =
      workspaceId !== undefined
        ? `/api/workspaces/${encodeURIComponent(workspaceId)}/orphans`
        : '/api/workspaces/orphans';
    return this.requestJson('GET', path, {
      map: (raw) => unwrapItems<OrphanWorktree>(raw, 'orphans', 'items'),
    });
  }

  async gcWorkspaceOrphan(path: string, mode: 'snapshot' | 'force'): Promise<CommandResult<void>> {
    const res = await this.requestRaw('POST', '/api/workspaces/orphans/gc', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, mode }),
    });
    if (!res.ok) return res;
    return ok(undefined);
  }

  // --- Federation ---

  getFederationStatus(): Promise<CommandResult<FederationStatus>> {
    return this.requestJson('GET', '/api/federation/status');
  }

  listFederatedMembers(): Promise<CommandResult<readonly FederatedNode[]>> {
    return this.requestJson('GET', '/api/federation/members', {
      map: (raw) => unwrapItems<FederatedNode>(raw, 'members', 'items'),
    });
  }

  listFederatedWorkspaces(): Promise<CommandResult<readonly FederatedWorkspace[]>> {
    return this.requestJson('GET', '/api/federation/workspaces', {
      map: (raw) => unwrapItems<FederatedWorkspace>(raw, 'workspaces', 'items'),
    });
  }

  dispatchFederated(cmd: FederatedCommand): Promise<CommandResult<DispatchAck>> {
    return this.requestJson('POST', '/api/federation/commands', {
      headers: { 'Idempotency-Key': cmd.idempotencyKey },
      json: cmd,
      map: (raw) => unwrapField<DispatchAck>(raw, 'ack'),
    });
  }

  getFederatedWork(nodeId: FederatedNodeId, workId: WorkId): Promise<CommandResult<WorkState>> {
    return this.requestJson(
      'GET',
      `/api/federation/nodes/${encodeURIComponent(nodeId)}/works/${encodeURIComponent(workId)}`,
      {
        map: (raw) => unwrapField<WorkState>(raw, 'state'),
      },
    );
  }

  getFederatedDiffSummary(
    nodeId: FederatedNodeId,
    workId: WorkId,
    opts?: {
      readonly nodeId?: string;
      readonly attempt?: number;
      readonly leaseId?: string;
      readonly relPath?: string;
    },
  ): Promise<CommandResult<DiffSummaryResult>> {
    const q = buildQuery({
      nodeId: opts?.nodeId,
      attempt: opts?.attempt,
      leaseId: opts?.leaseId,
      relPath: opts?.relPath,
    });
    return this.requestJson(
      'GET',
      `/api/federation/nodes/${encodeURIComponent(nodeId)}/works/${encodeURIComponent(workId)}/diff/summary${q}`,
    );
  }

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
  ): Promise<CommandResult<DiffFileResult>> {
    const q = buildQuery({
      path,
      nodeId: opts?.nodeId,
      attempt: opts?.attempt,
      leaseId: opts?.leaseId,
      relPath: opts?.relPath,
    });
    return this.requestJson(
      'GET',
      `/api/federation/nodes/${encodeURIComponent(nodeId)}/works/${encodeURIComponent(workId)}/diff/file${q}`,
    );
  }

  // --- Multiplexed WebSocket Subscriptions ---

  subscribe(
    streamId: StreamId,
    opts: { readonly afterSeq: number },
    listener: (event: AnyEnvelope) => void,
  ): Unsubscribe {
    const topic = `stream:${streamId}`;
    const entry = this.getOrCreateTopic(topic, 'stream', opts.afterSeq);
    const rec: StreamListener = { fn: listener, lastSeq: opts.afterSeq };
    entry.streamListeners.add(rec);
    return () => {
      if (!entry.streamListeners.delete(rec)) return;
      this.cleanupTopicIfEmpty(entry);
    };
  }

  subscribeWorks(listener: (change: WorkSummaryChange) => void): Unsubscribe {
    return this.subscribeList(
      'works',
      listener as (change: { readonly kind: string; readonly items: readonly unknown[] }) => void,
    );
  }

  subscribeStream(
    turnId: TurnId,
    opts: { readonly fromOffset: number },
    listener: (frames: readonly StreamFrame[]) => void,
  ): Unsubscribe {
    const topic = `turn:${turnId}`;
    const entry = this.getOrCreateTopic(topic, 'turn', opts.fromOffset);
    const rec: TurnListener = { fn: listener, minOffset: opts.fromOffset, lastOffset: null };
    entry.turnListeners.add(rec);
    return () => {
      if (!entry.turnListeners.delete(rec)) return;
      this.cleanupTopicIfEmpty(entry);
    };
  }

  subscribeList(
    kind: 'works' | 'runs' | 'leases' | 'plans',
    listener: (change: { readonly kind: string; readonly items: readonly unknown[] }) => void,
  ): Unsubscribe {
    const topic = `list:${kind}`;
    const entry = this.getOrCreateTopic(topic, 'list', undefined);
    const rec: SummaryListener = { fn: listener };
    entry.summaryListeners.add(rec);
    return () => {
      if (!entry.summaryListeners.delete(rec)) return;
      this.cleanupTopicIfEmpty(entry);
    };
  }

  subscribeInbox(listener: (items: readonly InboxItem[]) => void): Unsubscribe {
    return this.subscribeSnapshot('inbox', listener as (data: unknown) => void);
  }

  subscribeLocks(listener: (snapshot: LockSnapshot) => void): Unsubscribe {
    return this.subscribeSnapshot('locks', listener as (data: unknown) => void);
  }

  async getLocks(): Promise<CommandResult<LockSnapshot>> {
    return this.requestJson<LockSnapshot>('GET', '/api/locks');
  }

  async acquireExternalLock(
    req: ExternalLockAcquireRequest,
  ): Promise<CommandResult<ExternalLockAcquireResult>> {
    return this.requestJson<ExternalLockAcquireResult>('POST', '/api/locks/acquire', { json: req });
  }

  async heartbeatExternalLock(
    req: ExternalLockHeartbeatRequest,
  ): Promise<CommandResult<{ readonly ok: true; readonly expiresAtMs: number }>> {
    return this.requestJson<{ readonly ok: true; readonly expiresAtMs: number }>(
      'POST',
      '/api/locks/heartbeat',
      { json: req },
    );
  }

  async releaseExternalLock(req: ExternalLockReleaseRequest): Promise<CommandResult<{ readonly ok: true }>> {
    return this.requestJson<{ readonly ok: true }>('POST', '/api/locks/release', { json: req });
  }

  async forceReleaseLock(req: ForceReleaseLockRequest): Promise<CommandResult<{ readonly ok: true }>> {
    return this.requestJson<{ readonly ok: true }>('POST', '/api/locks/force-release', { json: req });
  }

  subscribeConfig(listener: (change: ConfigChangeNotification) => void): Unsubscribe {
    return this.subscribeSnapshot('config', listener as (data: unknown) => void);
  }

  subscribeFederation(listener: (status: FederationStatus) => void): Unsubscribe {
    return this.subscribeSnapshot('federation', listener as (data: unknown) => void);
  }

  onSystem(listener: (kind: SystemPushKind, data?: JsonValue) => void): Unsubscribe {
    this.systemListeners.add(listener);
    if (!this.disposed) {
      this.ensureWs();
    }
    return () => {
      this.systemListeners.delete(listener);
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.topics.clear();
    this.subIdToTopic.clear();
    this.systemListeners.clear();
    if (this.ws) {
      const sock = this.ws;
      this.ws = null;
      try {
        sock.close(1000, 'Client disposed');
      } catch {
        // ignore close errors on dispose
      }
    }
  }

  // --- Internal WS helpers ---

  private subscribeSnapshot(topic: string, fn: (data: unknown) => void): Unsubscribe {
    const entry = this.getOrCreateTopic(topic, 'snapshot', undefined);
    const rec: SnapshotListener = { fn };
    entry.snapshotListeners.add(rec);
    if (topic !== 'config' && entry.hasSnapshot) {
      const snap = entry.lastSnapshot;
      queueMicrotask(() => {
        if (!this.disposed && entry.snapshotListeners.has(rec)) {
          rec.fn(snap);
        }
      });
    }
    return () => {
      if (!entry.snapshotListeners.delete(rec)) return;
      this.cleanupTopicIfEmpty(entry);
    };
  }

  private allocateSubId(): string {
    return `sub_${this.nextSubCounter++}`;
  }

  private getOrCreateTopic(topic: string, kind: TopicKind, initialCursor: number | undefined): TopicEntry {
    // Each turn listener needs its own replay cursor, including listeners joining an active turn.
    const existing = kind === 'turn' ? undefined : this.topics.get(topic);
    if (existing) {
      return existing;
    }
    const subId = this.allocateSubId();
    const entry: TopicEntry = {
      subId,
      key: kind === 'turn' ? subId : topic,
      topic,
      kind,
      cursor: initialCursor,
      hasSnapshot: false,
      lastSnapshot: undefined,
      streamListeners: new Set(),
      turnListeners: new Set(),
      summaryListeners: new Set(),
      snapshotListeners: new Set(),
    };
    this.topics.set(entry.key, entry);
    this.subIdToTopic.set(subId, entry);

    if (!this.disposed) {
      const sock = this.ensureWs();
      if (sock.readyState === 1 /* OPEN */) {
        this.sendSub(sock, entry);
      }
    }
    return entry;
  }

  private cleanupTopicIfEmpty(entry: TopicEntry): void {
    const total =
      entry.streamListeners.size +
      entry.turnListeners.size +
      entry.summaryListeners.size +
      entry.snapshotListeners.size;
    if (total > 0) return;
    this.topics.delete(entry.key);
    this.subIdToTopic.delete(entry.subId);
    if (this.ws && this.ws.readyState === 1 /* OPEN */) {
      this.sendWsFrame(this.ws, { t: 'unsub', id: entry.subId });
    }
  }

  private buildWsUrlAndProtocols(): { readonly url: string; readonly protocols: string | string[] } {
    const wsBase = this.baseUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
    if (this.token !== undefined) {
      const url = `${wsBase}/api/ws?token=${encodeURIComponent(this.token)}`;
      const protocols = VALID_SUBPROTOCOL_TOKEN_RE.test(this.token)
        ? [WS_SUBPROTOCOL, `bearer.${this.token}`]
        : [WS_SUBPROTOCOL];
      return { url, protocols };
    }
    return { url: `${wsBase}/api/ws`, protocols: WS_SUBPROTOCOL };
  }

  private ensureWs(): WebSocket {
    if (this.ws) {
      return this.ws;
    }
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const { url, protocols } = this.buildWsUrlAndProtocols();
    const sock = this.wsFactory(url, protocols);
    this.ws = sock;

    sock.addEventListener('open', () => {
      if (this.disposed || this.ws !== sock) return;
      this.onConnectionChange?.(true);
      const isReconnect = this.hasConnectedOnce;
      this.hasConnectedOnce = true;
      this.reconnectAttempt = 0;

      if (isReconnect) {
        void this.handleReconnectOpen(sock);
      } else {
        for (const entry of this.topics.values()) {
          this.sendSub(sock, entry);
        }
      }
    });

    sock.addEventListener('message', (event: MessageEvent) => {
      if (this.disposed || this.ws !== sock) return;
      const raw =
        typeof event.data === 'string'
          ? event.data
          : event.data instanceof ArrayBuffer
            ? new TextDecoder().decode(event.data)
            : String(event.data);
      this.handleWsMessage(sock, raw);
    });

    sock.addEventListener('close', () => {
      if (this.ws !== sock) return;
      this.ws = null;
      if (this.disposed) return;
      this.onConnectionChange?.(false);
      this.scheduleReconnect();
    });

    sock.addEventListener('error', () => {
      // Close event handles reconnect scheduling.
    });

    return sock;
  }

  private async handleReconnectOpen(sock: WebSocket): Promise<void> {
    const prevBuildId = this.lastBuildId;
    try {
      const res = await this.hello();
      if (this.disposed || this.ws !== sock) return;
      if (res.ok) {
        const nextBuildId = res.value.build.buildId;
        this.lastBuildId = nextBuildId;
        if (prevBuildId !== null && prevBuildId !== nextBuildId) {
          this.onBuildIdChanged?.(nextBuildId, prevBuildId);
        }
      }
    } catch {
      // Proceed to resubscribe even if hello fails unexpectedly.
    }
    if (this.disposed || this.ws !== sock || sock.readyState !== 1 /* OPEN */) return;
    for (const entry of this.topics.values()) {
      this.sendSub(sock, entry);
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    const delay = Math.min(WS_RECONNECT_BASE_MS * 2 ** this.reconnectAttempt, WS_RECONNECT_MAX_MS);
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.disposed) return;
      if (this.topics.size === 0 && this.systemListeners.size === 0) return;
      this.ensureWs();
    }, delay);
  }

  private sendSub(sock: WebSocket, entry: TopicEntry): void {
    const frame: WsClientFrame =
      entry.cursor !== undefined
        ? { t: 'sub', id: entry.subId, topic: entry.topic, from: entry.cursor }
        : { t: 'sub', id: entry.subId, topic: entry.topic };
    this.sendWsFrame(sock, frame);
  }

  private sendWsFrame(sock: WebSocket, frame: WsClientFrame): void {
    if (sock.readyState !== 1 /* OPEN */) return;
    sock.send(JSON.stringify(frame));
  }

  private handleWsMessage(sock: WebSocket, raw: string): void {
    let frame: WsServerFrame;
    try {
      frame = JSON.parse(raw) as WsServerFrame;
    } catch {
      return;
    }

    switch (frame.t) {
      case 'events': {
        const entry = this.subIdToTopic.get(frame.sub);
        if (!entry) return;
        for (const env of frame.envelopes) {
          if (entry.cursor === undefined || env.seq > entry.cursor) {
            entry.cursor = env.seq;
          }
          for (const listener of entry.streamListeners) {
            if (env.seq > listener.lastSeq) {
              listener.lastSeq = env.seq;
              listener.fn(env);
            }
          }
        }
        break;
      }
      case 'frames': {
        const entry = this.subIdToTopic.get(frame.sub);
        if (!entry) return;
        for (const f of frame.frames) {
          const nextOffset = f.offset + 1;
          if (entry.cursor === undefined || nextOffset > entry.cursor) {
            entry.cursor = nextOffset;
          }
        }
        for (const listener of entry.turnListeners) {
          const accepted: StreamFrame[] = [];
          for (const f of frame.frames) {
            const pass =
              listener.lastOffset === null ? f.offset >= listener.minOffset : f.offset > listener.lastOffset;
            if (pass) {
              listener.lastOffset = f.offset;
              accepted.push(f);
            }
          }
          if (accepted.length > 0) {
            listener.fn(accepted);
          }
        }
        break;
      }
      case 'summary': {
        const entry = this.subIdToTopic.get(frame.sub);
        if (!entry) return;
        for (const listener of entry.summaryListeners) {
          listener.fn(frame.change);
        }
        break;
      }
      case 'snapshot': {
        const entry = this.subIdToTopic.get(frame.sub);
        if (!entry) return;
        if (entry.topic !== 'config') {
          entry.hasSnapshot = true;
          entry.lastSnapshot = frame.data;
        }
        for (const listener of entry.snapshotListeners) {
          listener.fn(frame.data);
        }
        break;
      }
      case 'resync': {
        const entry = this.subIdToTopic.get(frame.sub);
        if (!entry) return;
        if (frame.reason === 'invalid_from' && entry.cursor !== undefined) {
          entry.cursor = 0;
          for (const l of entry.streamListeners) {
            l.lastSeq = 0;
          }
        }
        this.subIdToTopic.delete(entry.subId);
        entry.subId = this.allocateSubId();
        this.subIdToTopic.set(entry.subId, entry);
        this.sendSub(sock, entry);
        break;
      }
      case 'system': {
        for (const listener of this.systemListeners) {
          listener(frame.kind, frame.data);
        }
        break;
      }
      case 'error':
      case 'pong':
        break;
    }
  }
}
