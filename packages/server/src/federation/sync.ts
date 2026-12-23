import type {
  AnyEnvelope,
  FederatedInboxItem,
  FederatedLeaseFlagSummary,
  FederatedNodeId,
  FederatedNodeSummaryDto,
  FederatedRunView,
  FederatedSummaryEnvelope,
  FederatedWorkView,
  JsonValue,
  WorkSummary,
} from '@nan-studio/protocol';
import type { HubDirectory, MemberRecord } from './directory.js';

/**
 * A2 strict allowlist: Hub pulls lifecycle summary events only.
 * Plan events remain authoritative on Hub; raw turn frames, transcripts, diffs, and file blobs
 * never cross summary sync.
 */
export const FEDERATED_SUMMARY_ALLOWED_EVENT_TYPES: ReadonlySet<string> = new Set([
  'work.created',
  'work.started',
  'work.completed',
  'work.cancelled',
  'node.queued',
  'node.started',
  'node.awaiting',
  'node.approved',
  'node.rejected',
  'node.completed',
  'node.failed',
  'node.aborted',
  'node.turn_stopped',
  'node.turn_continued',
  'run.opened',
  'run.closed',
  'turn.started',
  'turn.completed',
  'turn.failed',
  'turn.abort_requested',
  'turn.aborted',
  'permission.requested',
  'permission.decided',
  'lease.mounted',
  'lease.synced',
  'lease.landing_started',
  'lease.landed',
  'lease.landing_conflict',
  'lease.conflict_resolve_started',
  'lease.released',
]);

export function isSummaryEventAllowed(eventType: string): boolean {
  return FEDERATED_SUMMARY_ALLOWED_EVENT_TYPES.has(eventType);
}

const SUMMARY_SCALAR_FIELDS = [
  'title',
  'status',
  'nodeId',
  'attempt',
  'tool',
  'category',
  'workspaceId',
  'decision',
  'reason',
  'dirty',
  'landing',
  'strategy',
  'leaseId',
  'workId',
  'runId',
] as const;

function extractSummaryFields(payload: unknown): Readonly<Record<string, JsonValue>> {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return {};
  }
  const src = payload as Record<string, unknown>;
  const out: Record<string, JsonValue> = {};
  for (const key of SUMMARY_SCALAR_FIELDS) {
    const val = src[key];
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      out[key] = val;
    }
  }
  const rawSummary = src['summary'];
  if (typeof rawSummary === 'string') {
    out['summary'] = rawSummary.slice(0, 240);
  }
  return out;
}

export function sanitizeSummaryEnvelope(
  nodeId: FederatedNodeId,
  globalPos: number,
  env: AnyEnvelope,
): FederatedSummaryEnvelope | null {
  if (!isSummaryEventAllowed(env.type)) return null;
  return {
    globalPos,
    nodeId,
    event: {
      streamId: env.streamId,
      seq: env.seq,
      eventId: env.eventId,
      occurredAtMs: env.occurredAtMs,
      type: env.type,
      summary: extractSummaryFields(env.payload),
    },
  };
}

export class SummarySyncPoller {
  private timer: ReturnType<typeof setInterval> | null = null;
  private syncing = false;
  private readonly summariesByNode = new Map<string, FederatedNodeSummaryDto>();

  constructor(
    private readonly directory: HubDirectory,
    private readonly onChanged: () => void,
    private readonly pollIntervalMs = 2000,
    private readonly onRemoteWorksUpdated?: (nodeId: FederatedNodeId, works: readonly WorkSummary[]) => void,
  ) {}

  start(): void {
    if (this.timer || !this.directory.isEnabled()) return;
    this.timer = setInterval(() => {
      void this.syncNow();
    }, this.pollIntervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async syncNow(): Promise<{ readonly syncedNodes: number; readonly appliedEvents: number }> {
    if (!this.directory.isEnabled()) {
      return { syncedNodes: 0, appliedEvents: 0 };
    }
    if (this.syncing) {
      await new Promise((r) => setTimeout(r, 30));
      if (this.syncing) return { syncedNodes: 0, appliedEvents: 0 };
    }
    this.syncing = true;
    let syncedNodes = 0;
    let appliedEvents = 0;
    try {
      const remotes = this.directory.listRemoteMembers();
      for (const member of remotes) {
        const count = await this.pullMember(member);
        if (count >= 0) {
          syncedNodes += 1;
          appliedEvents += count;
        }
      }
      this.onChanged();
      return { syncedNodes, appliedEvents };
    } finally {
      this.syncing = false;
    }
  }

  private async pullMember(member: MemberRecord): Promise<number> {
    const nodeId = member.node.nodeId;
    let afterPos = member.node.lastGlobalPos;
    let totalApplied = 0;

    try {
      for (;;) {
        const url = `${member.node.baseUrl}/api/federation/summary-events?afterGlobalPos=${afterPos}&limit=200`;
        const res = await fetch(url, {
          headers: { Authorization: `Bearer ${member.token}` },
          signal: AbortSignal.timeout(3000),
        });
        if (!res.ok) {
          this.directory.recordMemberFailure(nodeId);
          return -1;
        }
        const json = (await res.json()) as
          | readonly FederatedSummaryEnvelope[]
          | { readonly ok?: boolean; readonly value?: readonly FederatedSummaryEnvelope[] };
        const batch = Array.isArray(json)
          ? json
          : json && 'ok' in json && json.ok && Array.isArray(json.value)
            ? json.value
            : null;
        if (!batch) {
          this.directory.recordMemberFailure(nodeId);
          return -1;
        }
        if (batch.length === 0) break;
        for (const item of batch) {
          if (item.globalPos > afterPos) afterPos = item.globalPos;
          if (isSummaryEventAllowed(item.event.type)) {
            totalApplied += 1;
          }
        }
        if (batch.length < 200) break;
      }

      const summaryUrl = `${member.node.baseUrl}/api/federation/summary`;
      const sumRes = await fetch(summaryUrl, {
        headers: { Authorization: `Bearer ${member.token}` },
        signal: AbortSignal.timeout(3000),
      });
      if (!sumRes.ok) {
        this.directory.recordMemberFailure(nodeId);
        return -1;
      }
      const dto = (await sumRes.json()) as FederatedNodeSummaryDto;
      if (!dto || !Array.isArray(dto.works) || !Array.isArray(dto.runs)) {
        this.directory.recordMemberFailure(nodeId);
        return -1;
      }

      // Plan authority remains on Hub: ignore any remote Plan list
      this.summariesByNode.set(nodeId, { ...dto, nodeId, plans: [] });
      if (dto.globalPos > afterPos) afterPos = dto.globalPos;
      this.directory.updateMemberProgress(nodeId, afterPos, Date.now());
      this.onRemoteWorksUpdated?.(nodeId, dto.works);
      return totalApplied;
    } catch {
      this.directory.recordMemberFailure(nodeId);
      return -1;
    }
  }

  getRemoteWorks(): readonly FederatedWorkView[] {
    const out: FederatedWorkView[] = [];
    for (const [nodeId, dto] of this.summariesByNode) {
      for (const summary of dto.works) {
        out.push({
          nodeId: nodeId as FederatedNodeId,
          summary,
        });
      }
    }
    return out;
  }

  getRemoteRuns(): readonly FederatedRunView[] {
    const out: FederatedRunView[] = [];
    for (const [nodeId, dto] of this.summariesByNode) {
      for (const summary of dto.runs) {
        out.push({
          nodeId: nodeId as FederatedNodeId,
          summary,
        });
      }
    }
    return out;
  }

  getRemoteLeases(): readonly FederatedLeaseFlagSummary[] {
    const out: FederatedLeaseFlagSummary[] = [];
    for (const dto of this.summariesByNode.values()) {
      out.push(...dto.leases);
    }
    return out;
  }

  getRemoteInbox(): readonly FederatedInboxItem[] {
    const out: FederatedInboxItem[] = [];
    for (const [nodeId, dto] of this.summariesByNode) {
      for (const item of dto.inbox) {
        if (item.kind === 'gate') {
          out.push({
            nodeId: nodeId as FederatedNodeId,
            item: {
              ...item,
              id: `gate:${nodeId}:${item.workId}:${item.nodeId}:${item.attempt}`,
              workTitle: `${item.workTitle} (${nodeId})`,
            },
          });
        } else if (item.kind === 'permission') {
          out.push({
            nodeId: nodeId as FederatedNodeId,
            item: {
              ...item,
              id: `perm:${nodeId}:${item.runId}:${item.requestId}`,
              summary: `${item.summary} (${nodeId})`,
            },
          });
        }
      }
    }
    return out;
  }
}
