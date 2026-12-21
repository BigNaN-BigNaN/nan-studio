import type { StudioEngine } from '@nan-studio/engine';
import type {
  AnyCommand,
  CommandResult,
  DiffFileResult,
  DiffSummaryResult,
  DispatchAck,
  FederatedCommand,
  FederatedNodeId,
  Part,
  StudioError,
  Transcript,
  TurnId,
  WorkId,
  WorkState,
} from '@nan-studio/protocol';
import { err, makeError, ok } from '@nan-studio/protocol';
import type { FsBlobStore, JsonlStreamStore, ReviewService } from '@nan-studio/runtime';
import type { HubDirectory } from './directory.js';

export interface BlobProxyResult {
  readonly ok: boolean;
  readonly status: number;
  readonly mime?: string;
  readonly bytes?: Uint8Array;
  readonly error?: StudioError;
}

export async function readLocalTranscript(
  engine: StudioEngine,
  blobs: FsBlobStore,
  streamStore: JsonlStreamStore,
  turnId: TurnId,
): Promise<CommandResult<Transcript>> {
  for (const r of engine.host.listRuns()) {
    const run = engine.host.getRun(r.id);
    const turn = run?.turns.find((t) => t.turnId === turnId);
    if (turn?.transcriptRef) {
      const bytes = await blobs.get(turn.transcriptRef.sha256);
      if (bytes) {
        return ok(JSON.parse(Buffer.from(bytes).toString('utf8')) as Transcript);
      }
    }
  }
  const frames = await streamStore.read(turnId, 0);
  const parts: Part[] = frames.map((f) => {
    if (f.kind === 'log') return { kind: 'log', stream: 'stderr', text: f.data };
    return { kind: 'text', text: f.data };
  });
  return ok({ turnId, parts });
}

export class FederatedProxy {
  constructor(
    private readonly directory: HubDirectory,
    private readonly engine: StudioEngine,
    private readonly review: ReviewService,
    private readonly blobs: FsBlobStore,
    private readonly streamStore: JsonlStreamStore,
    private readonly selfNodeId: FederatedNodeId,
  ) {}

  async dispatchFederated(cmd: FederatedCommand): Promise<CommandResult<DispatchAck>> {
    if (!this.directory.isEnabled()) {
      return err(makeError('FEDERATION_DISABLED', 'Federation is disabled in single-machine mode'));
    }

    if (cmd.targetNodeId === this.selfNodeId) {
      return this.engine.client.dispatch(cmd.command as AnyCommand);
    }

    const member = this.directory.getMember(cmd.targetNodeId);
    if (!member) {
      return err(makeError('FEDERATED_NODE_NOT_FOUND', `Federated node "${cmd.targetNodeId}" not found`));
    }
    if (member.node.status === 'offline') {
      return err(makeError('FEDERATED_NODE_OFFLINE', `Federated node "${cmd.targetNodeId}" is offline`));
    }

    try {
      const res = await fetch(`${member.node.baseUrl}/api/commands`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${member.token}`,
          'Idempotency-Key': cmd.idempotencyKey,
        },
        body: JSON.stringify({ command: cmd.command }),
        signal: AbortSignal.timeout(10_000),
      });
      const raw = (await res.json()) as unknown;
      if (!res.ok) {
        const errorObj = (raw as { readonly error?: StudioError })?.error ?? (raw as StudioError);
        return err(
          errorObj?.code ? errorObj : makeError('FEDERATED_NODE_OFFLINE', `Remote HTTP ${res.status}`),
        );
      }
      const ack = (raw as { readonly ack?: DispatchAck }).ack ?? (raw as DispatchAck);
      return ok(ack);
    } catch (cause) {
      this.directory.recordMemberFailure(cmd.targetNodeId);
      return err(
        makeError(
          'FEDERATED_NODE_OFFLINE',
          `Failed to forward command to "${cmd.targetNodeId}": ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
      );
    }
  }

  async getWork(nodeId: FederatedNodeId, workId: WorkId): Promise<CommandResult<WorkState>> {
    if (nodeId === this.selfNodeId) {
      return this.engine.client.getWork(workId);
    }
    return this.proxyJson<WorkState>(nodeId, `/api/works/${encodeURIComponent(workId)}`);
  }

  async getDiffSummary(
    nodeId: FederatedNodeId,
    workId: WorkId,
    query: URLSearchParams,
  ): Promise<CommandResult<DiffSummaryResult>> {
    if (nodeId === this.selfNodeId) {
      const wRes = await this.engine.client.getWork(workId);
      if (!wRes.ok) return wRes;
      const leaseId = query.get('leaseId') ?? undefined;
      const leaseRes = leaseId ? await this.engine.client.getLease(leaseId as never) : undefined;
      const relPath = query.get('relPath') ?? undefined;
      return this.review.getWorkDiffSummary({
        work: wRes.value,
        ...(leaseRes?.ok ? { lease: leaseRes.value } : {}),
        ...(relPath ? { relPath } : {}),
      });
    }
    const qs = query.toString();
    return this.proxyJson<DiffSummaryResult>(
      nodeId,
      `/api/works/${encodeURIComponent(workId)}/diff/summary${qs ? `?${qs}` : ''}`,
    );
  }

  async getDiffFile(
    nodeId: FederatedNodeId,
    workId: WorkId,
    filePath: string,
    query: URLSearchParams,
  ): Promise<CommandResult<DiffFileResult>> {
    if (nodeId === this.selfNodeId) {
      const wRes = await this.engine.client.getWork(workId);
      if (!wRes.ok) return wRes;
      const leaseId = query.get('leaseId') ?? undefined;
      const leaseRes = leaseId ? await this.engine.client.getLease(leaseId as never) : undefined;
      const relPath = query.get('relPath') ?? undefined;
      return this.review.getWorkDiffFile({
        work: wRes.value,
        path: filePath,
        ...(leaseRes?.ok ? { lease: leaseRes.value } : {}),
        ...(relPath ? { relPath } : {}),
      });
    }
    const qs = new URLSearchParams(query);
    qs.set('path', filePath);
    return this.proxyJson<DiffFileResult>(
      nodeId,
      `/api/works/${encodeURIComponent(workId)}/diff/file?${qs.toString()}`,
    );
  }

  async getTranscript(nodeId: FederatedNodeId, turnId: TurnId): Promise<CommandResult<Transcript>> {
    if (nodeId === this.selfNodeId) {
      return readLocalTranscript(this.engine, this.blobs, this.streamStore, turnId);
    }
    return this.proxyJson<Transcript>(nodeId, `/api/turns/${encodeURIComponent(turnId)}/transcript`);
  }

  async fetchBlob(nodeId: FederatedNodeId, sha256: string): Promise<BlobProxyResult> {
    const member = this.directory.getMember(nodeId);
    if (!member) {
      return {
        ok: false,
        status: 404,
        error: makeError('FEDERATED_NODE_NOT_FOUND', `Federated node "${nodeId}" not found`),
      };
    }
    if (member.node.status === 'offline') {
      return {
        ok: false,
        status: 503,
        error: makeError('FEDERATED_NODE_OFFLINE', `Federated node "${nodeId}" is offline`),
      };
    }
    try {
      const res = await fetch(`${member.node.baseUrl}/api/blobs/${encodeURIComponent(sha256)}`, {
        headers: { Authorization: `Bearer ${member.token}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          error: makeError('BLOB_NOT_FOUND', `Remote blob ${sha256} returned ${res.status}`),
        };
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      const mime = res.headers.get('content-type') ?? 'application/octet-stream';
      return { ok: true, status: 200, mime, bytes };
    } catch (cause) {
      return {
        ok: false,
        status: 502,
        error: makeError('FEDERATED_NODE_OFFLINE', cause instanceof Error ? cause.message : String(cause)),
      };
    }
  }

  private async proxyJson<T>(nodeId: FederatedNodeId, pathAndQuery: string): Promise<CommandResult<T>> {
    if (!this.directory.isEnabled()) {
      return err(makeError('FEDERATION_DISABLED', 'Federation is disabled'));
    }
    const member = this.directory.getMember(nodeId);
    if (!member) {
      return err(makeError('FEDERATED_NODE_NOT_FOUND', `Federated node "${nodeId}" not found`));
    }
    if (member.node.status === 'offline') {
      return err(makeError('FEDERATED_NODE_OFFLINE', `Federated node "${nodeId}" is offline`));
    }
    try {
      const res = await fetch(`${member.node.baseUrl}${pathAndQuery}`, {
        headers: { Authorization: `Bearer ${member.token}` },
        signal: AbortSignal.timeout(10_000),
      });
      const raw = (await res.json()) as unknown;
      if (!res.ok) {
        const errorObj = (raw as { readonly error?: StudioError })?.error ?? (raw as StudioError);
        return err(
          errorObj?.code ? errorObj : makeError('FEDERATED_NODE_OFFLINE', `Remote HTTP ${res.status}`),
        );
      }
      return ok(raw as T);
    } catch (cause) {
      this.directory.recordMemberFailure(nodeId);
      return err(
        makeError(
          'FEDERATED_NODE_OFFLINE',
          `Proxy request to "${nodeId}" failed: ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
      );
    }
  }
}

export function httpStatusFromResult<T>(res: CommandResult<T>): number {
  if (res.ok) return 200;
  switch (res.error.code) {
    case 'UNAUTHENTICATED':
      return 401;
    case 'STALE_VIEW':
    case 'WORK_ALREADY_EXISTS':
    case 'LEASE_ALREADY_EXISTS':
    case 'TARGET_BRANCH_LOCKED':
    case 'INVALID_STATE_TRANSITION':
    case 'CLI_JOB_CONFLICT':
      return 409;
    case 'IDEMPOTENCY_MISMATCH':
      return 422;
    case 'CONFIG_CONFLICT':
      return 412;
    case 'FEDERATION_DISABLED':
    case 'FORBIDDEN':
    case 'ORIGIN_REJECTED':
    case 'FEDERATED_AUTH_FAILED':
    case 'CHANNEL_MISMATCH':
    case 'PROTOCOL_INCOMPATIBLE':
      return 403;
    case 'FEDERATED_NODE_OFFLINE':
    case 'STORE_UNAVAILABLE':
      return 503;
    case 'WORK_NOT_FOUND':
    case 'NODE_NOT_FOUND':
    case 'RUN_NOT_FOUND':
    case 'LEASE_NOT_FOUND':
    case 'PLAN_NOT_FOUND':
    case 'BLOB_NOT_FOUND':
    case 'FEDERATED_NODE_NOT_FOUND':
    case 'AGENT_NOT_FOUND':
    case 'WORKSPACE_NOT_FOUND':
    case 'CLI_JOB_NOT_FOUND':
      return 404;
    default:
      return 400;
  }
}
