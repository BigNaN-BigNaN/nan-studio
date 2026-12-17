declare const brand: unique symbol;

export type Brand<T, Name extends string> = T & { readonly [brand]: Name };

export type WorkId = Brand<string, 'WorkId'>;
export type NodeId = Brand<string, 'NodeId'>;
export type EdgeId = Brand<string, 'EdgeId'>;
export type TurnId = Brand<string, 'TurnId'>;
export type RunId = Brand<string, 'RunId'>;
export type WorkspaceId = Brand<string, 'WorkspaceId'>;
export type LeaseId = Brand<string, 'LeaseId'>;
export type CaseId = Brand<string, 'CaseId'>;
export type CaseNodeId = Brand<string, 'CaseNodeId'>;
export type CaseEdgeId = Brand<string, 'CaseEdgeId'>;
export type LockBucketId = Brand<string, 'LockBucketId'>;
export type AgentId = Brand<string, 'AgentId'>;
export type AgentRef = Brand<string, 'AgentRef'>;
export type EventId = Brand<string, 'EventId'>;
export type StreamId = Brand<string, 'StreamId'>;
export type FederatedNodeId = Brand<string, 'FederatedNodeId'>;
export type RequestId = Brand<string, 'RequestId'>;

export type IdKind =
  | 'work'
  | 'node'
  | 'edge'
  | 'turn'
  | 'run'
  | 'lease'
  | 'case'
  | 'case_node'
  | 'case_edge'
  | 'event'
  | 'request';

export interface IdKindMap {
  readonly work: WorkId;
  readonly node: NodeId;
  readonly edge: EdgeId;
  readonly turn: TurnId;
  readonly run: RunId;
  readonly lease: LeaseId;
  readonly case: CaseId;
  readonly case_node: CaseNodeId;
  readonly case_edge: CaseEdgeId;
  readonly event: EventId;
  readonly request: RequestId;
}

export type IdOf<K extends IdKind> = IdKindMap[K];

export const asWorkId = (v: string): WorkId => v as WorkId;
export const asNodeId = (v: string): NodeId => v as NodeId;
export const asEdgeId = (v: string): EdgeId => v as EdgeId;
export const asTurnId = (v: string): TurnId => v as TurnId;
export const asRunId = (v: string): RunId => v as RunId;
export const asWorkspaceId = (v: string): WorkspaceId => v as WorkspaceId;
export const asLeaseId = (v: string): LeaseId => v as LeaseId;
export const asCaseId = (v: string): CaseId => v as CaseId;
export const asCaseNodeId = (v: string): CaseNodeId => v as CaseNodeId;
export const asCaseEdgeId = (v: string): CaseEdgeId => v as CaseEdgeId;
export const asLockBucketId = (v: string): LockBucketId => v as LockBucketId;
export const asAgentId = (v: string): AgentId => v as AgentId;
export const asAgentRef = (v: string): AgentRef => v as AgentRef;
export const asEventId = (v: string): EventId => v as EventId;
export const asStreamId = (v: string): StreamId => v as StreamId;
export const asFederatedNodeId = (v: string): FederatedNodeId => v as FederatedNodeId;
export const asRequestId = (v: string): RequestId => v as RequestId;
