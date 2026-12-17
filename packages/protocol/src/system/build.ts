import type { FederatedNodeId, RunId, WorkId } from '../kernel/brand.js';

export type RuntimeChannel = 'prod' | 'dev' | 'test';

export interface BuildInfo {
  readonly channel: RuntimeChannel;
  readonly version: string;
  readonly buildId: string;
  readonly protocol: { readonly major: number; readonly minor: number };
}

export interface ServerInfo {
  readonly instanceId: string;
  readonly pid: number;
  readonly host: string;
  readonly port: number;
  readonly token: string;
  readonly build: BuildInfo;
  readonly startedAt: number;
  readonly federatedBind?: boolean;
  readonly nodeId?: FederatedNodeId;
}

export interface BusyReport {
  readonly runningNodes: readonly {
    readonly workId: WorkId;
    readonly title: string;
    readonly nodeName: string;
  }[];
  readonly runningRuns: readonly { readonly runId: RunId; readonly title: string }[];
}

export interface HelloResponse {
  readonly instanceId: string;
  readonly build: BuildInfo;
  readonly busy: BusyReport;
  readonly federationEnabled: boolean;
  readonly nodeId?: FederatedNodeId;
}

export interface NanStudioPackageMeta {
  readonly dbSchema: number;
  readonly configSchema: {
    readonly settings: number;
    readonly workspaces: number;
    readonly agents: number;
    readonly flows: number;
    readonly assets: number;
    readonly 'work-types'?: number;
    readonly themes?: number;
  };
  readonly protocol: { readonly major: number; readonly minor: number };
}
