import type { BlobRef } from '../kernel/blob.js';
import type {
  EventId,
  FederatedNodeId,
  LeaseId,
  PlanId,
  PlanNodeId,
  RunId,
  StreamId,
  WorkId,
  WorkspaceId,
} from '../kernel/brand.js';
import type { JsonValue } from '../kernel/json.js';
import type { PlanNodeKind, PlanNodeStatus, PlanStatus } from '../plan/state.js';
import type { InboxItem, RunSummary } from '../run/state.js';
import type { RuntimeChannel } from '../system/build.js';
import type { WorkSummary } from '../work/summary.js';
import type { CanvasIsolation, IsolationStrategy } from '../workspace/config.js';
import type { LeaseStatus } from '../workspace/lease.js';

export type FederatedNodeStatus = 'online' | 'degraded' | 'offline';
export type FederatedRole = 'hub' | 'node' | 'both';

export interface FederatedNode {
  readonly nodeId: FederatedNodeId;
  readonly displayName: string;
  readonly baseUrl: string;
  readonly channel: RuntimeChannel;
  readonly protocolMajor: number;
  readonly buildId: string;
  readonly status: FederatedNodeStatus;
  readonly lastGlobalPos: number;
  readonly lastHelloAtMs: number;
  readonly roles: FederatedRole;
}

export interface FederatedWorkspace {
  readonly nodeId: FederatedNodeId;
  readonly workspaceId: WorkspaceId;
  readonly title: string;
  readonly isolation: IsolationStrategy;
  readonly topologyKind?: string;
}

export interface ArtifactTransferRef {
  readonly deliverySlot?: string;
  readonly deliverySource?: import('../kernel/brand.js').PlanNodeId;
  readonly deliveryRound?: number;
  readonly nodeId: FederatedNodeId;
  readonly workId?: WorkId;
  readonly blob?: BlobRef;
  readonly path?: string;
  readonly branch?: string;
  readonly summary?: string;
}

export interface FederatedLeaseFlagSummary {
  readonly leaseId: LeaseId;
  readonly workspaceId: WorkspaceId;
  readonly ownerKind: 'work' | 'run' | 'plan';
  readonly ownerId: string;
  readonly status: LeaseStatus;
  readonly dirty: boolean;
  readonly landing: boolean;
}

export interface FederatedPlanTopologyNodeSummary {
  readonly id: PlanNodeId;
  readonly kind: PlanNodeKind;
  readonly title: string;
  readonly status: PlanNodeStatus;
  readonly draft: boolean;
  readonly nodeId?: FederatedNodeId;
  readonly workId?: WorkId;
}

export interface FederatedPlanSummaryView {
  readonly nodeId: FederatedNodeId;
  readonly id: PlanId;
  readonly title: string;
  readonly status: PlanStatus;
  readonly canvasIsolation: CanvasIsolation;
  readonly nodes: readonly FederatedPlanTopologyNodeSummary[];
  readonly lastSeq: number;
  readonly updatedAtMs: number;
}

export interface FederatedNodeSummaryDto {
  readonly nodeId: FederatedNodeId;
  readonly health: FederatedNodeStatus;
  readonly globalPos: number;
  readonly collectedAtMs: number;
  readonly works: readonly WorkSummary[];
  readonly runs: readonly RunSummary[];
  readonly inbox: readonly InboxItem[];
  readonly leases: readonly FederatedLeaseFlagSummary[];
  readonly plans: readonly FederatedPlanSummaryView[];
}

export interface FederatedSummaryEvent {
  readonly streamId: StreamId;
  readonly seq: number;
  readonly eventId: EventId;
  readonly occurredAtMs: number;
  readonly type: string;
  readonly summary: Readonly<Record<string, JsonValue>>;
}

export interface FederatedSummaryEnvelope {
  readonly globalPos: number;
  readonly nodeId: FederatedNodeId;
  readonly event: FederatedSummaryEvent;
}

export interface FederatedWorkView {
  readonly nodeId: FederatedNodeId;
  readonly summary: WorkSummary;
}

export interface FederatedRunView {
  readonly nodeId: FederatedNodeId;
  readonly summary: RunSummary;
}

export interface FederatedInboxItem {
  readonly nodeId: FederatedNodeId;
  readonly item: InboxItem;
}

export interface HubJoinRequest {
  readonly nodeId?: FederatedNodeId;
  readonly displayName: string;
  readonly baseUrl: string;
  readonly joinToken: string;
  /** Credential from the first join. Required to rejoin under the same nodeId. */
  readonly memberToken?: string;
  readonly channel: RuntimeChannel;
  readonly protocolMajor: number;
  readonly buildId: string;
  readonly roles: FederatedRole;
  readonly workspaces: readonly Omit<FederatedWorkspace, 'nodeId'>[];
}

export interface HubJoinResponse {
  readonly accepted: boolean;
  readonly nodeId: FederatedNodeId;
  readonly memberToken: string;
  readonly hubBuildId: string;
  readonly reason?: string;
}

export interface FederationConfig {
  readonly enabled: boolean;
  readonly roles: FederatedRole;
  readonly nodeId: FederatedNodeId;
  readonly bindHost: string;
  readonly joinToken?: string;
  readonly hubUrl?: string;
}

export interface FederationStatus {
  readonly enabled: boolean;
  readonly roles: FederatedRole;
  readonly selfNodeId?: FederatedNodeId;
  readonly joinToken?: string;
  readonly members: readonly FederatedNode[];
  readonly workspaces: readonly FederatedWorkspace[];
  readonly works: readonly FederatedWorkView[];
  readonly runs: readonly FederatedRunView[];
  readonly inbox: readonly FederatedInboxItem[];
  readonly leases: readonly FederatedLeaseFlagSummary[];
  readonly plans: readonly FederatedPlanSummaryView[];
}

export interface FederatedCommand {
  readonly targetNodeId: FederatedNodeId;
  readonly command: unknown;
  readonly idempotencyKey: string;
}

export interface FederatedPlanBinding {
  readonly planId: PlanId;
  readonly hubNodeId: FederatedNodeId;
  readonly workNodeId: FederatedNodeId;
  readonly leaseId?: LeaseId;
  readonly runId?: RunId;
}
