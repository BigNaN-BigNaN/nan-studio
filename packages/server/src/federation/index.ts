import type { StudioEngine } from '@nan-studio/engine';
import type {
  BuildInfo,
  FederatedInboxItem,
  FederatedLeaseFlagSummary,
  FederatedNode,
  FederatedNodeId,
  FederatedNodeSummaryDto,
  FederatedPlanSummaryView,
  FederatedRunView,
  FederatedSummaryEnvelope,
  FederatedWorkspace,
  FederatedWorkView,
  FederationConfig,
  FederationStatus,
  HubJoinRequest,
  HubJoinResponse,
  Result,
  StudioError,
  Unsubscribe,
} from '@nan-studio/protocol';
import { asFederatedNodeId, err, makeError, ok } from '@nan-studio/protocol';
import type {
  ConfigManager,
  FsBlobStore,
  JsonlStreamStore,
  ReviewService,
  SqliteEventStore,
} from '@nan-studio/runtime';
import type { AuthManager } from '../auth.js';
import { HubDirectory } from './directory.js';
import { FederatedProxy } from './proxy.js';
import { SummarySyncPoller, sanitizeSummaryEnvelope } from './sync.js';

export { HubDirectory } from './directory.js';
export { FederatedProxy, httpStatusFromResult, readLocalTranscript } from './proxy.js';
export {
  FEDERATED_SUMMARY_ALLOWED_EVENT_TYPES,
  isSummaryEventAllowed,
  SummarySyncPoller,
} from './sync.js';

export class HubFederationService {
  readonly directory: HubDirectory;
  readonly syncer: SummarySyncPoller;
  readonly proxy: FederatedProxy;
  private readonly listeners = new Set<(status: FederationStatus) => void>();

  constructor(
    private readonly opts: {
      readonly homeDir: string;
      readonly config: FederationConfig;
      readonly selfBuild: BuildInfo;
      readonly selfBaseUrl: string;
      readonly auth: AuthManager;
      readonly engine: StudioEngine;
      readonly eventStore: SqliteEventStore;
      readonly blobs: FsBlobStore;
      readonly streamStore: JsonlStreamStore;
      readonly configManager: ConfigManager;
      readonly review: ReviewService;
    },
  ) {
    const localWs = this.mapLocalWorkspaces();
    this.directory = new HubDirectory({
      homeDir: opts.homeDir,
      config: opts.config,
      auth: opts.auth,
      selfBuild: opts.selfBuild,
      selfBaseUrl: opts.selfBaseUrl,
      localWorkspaces: localWs,
    });
    this.syncer = new SummarySyncPoller(
      this.directory,
      () => {
        this.notifyListeners();
      },
      2000,
      (nodeId, works) => {
        this.opts.engine.host.syncRemoteWorkSummaries?.(nodeId, works);
      },
    );
    this.proxy = new FederatedProxy(
      this.directory,
      opts.engine,
      opts.review,
      opts.blobs,
      opts.streamStore,
      opts.config.nodeId,
    );

    opts.configManager.subscribe(() => {
      this.directory.updateLocalWorkspaces(this.mapLocalWorkspaces());
      this.notifyListeners();
    });
  }

  private mapLocalWorkspaces(): readonly Omit<FederatedWorkspace, 'nodeId'>[] {
    return this.opts.configManager.getSnapshot().workspaces.map((ws) => ({
      workspaceId: ws.id,
      title: ws.title,
      isolation: ws.isolation,
    }));
  }

  isEnabled(): boolean {
    return this.directory.isEnabled();
  }

  start(): void {
    if (this.directory.isEnabled()) {
      this.syncer.start();
    }
  }

  stop(): void {
    this.syncer.stop();
  }

  subscribe(listener: (status: FederationStatus) => void): Unsubscribe {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyListeners(): void {
    if (!this.directory.isEnabled()) return;
    const status = this.getStatus();
    for (const fn of this.listeners) fn(status);
  }

  enableAtRuntime(next: FederationConfig): void {
    this.directory.setConfig(next, this.opts.selfBaseUrl, this.mapLocalWorkspaces());
    this.syncer.start();
    this.notifyListeners();
  }

  async joinHub(
    hubUrl: string,
    joinToken: string,
    displayName?: string,
  ): Promise<Result<HubJoinResponse, StudioError>> {
    const cfg = this.directory.getConfig();
    const hubBase = hubUrl.replace(/\/+$/, '');
    const targetUrl = `${hubBase}/api/federation/join`;
    const memberToken = this.directory.getHubToken(hubBase);
    const body: HubJoinRequest = {
      nodeId: cfg.nodeId,
      displayName: displayName ?? cfg.nodeId,
      baseUrl: this.opts.selfBaseUrl,
      joinToken,
      ...(memberToken ? { memberToken } : {}),
      channel: this.opts.selfBuild.channel,
      protocolMajor: this.opts.selfBuild.protocol.major,
      buildId: this.opts.selfBuild.buildId,
      roles: cfg.roles,
      workspaces: this.mapLocalWorkspaces(),
    };
    try {
      const res = await fetch(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      const raw = (await res.json()) as unknown;
      if (!res.ok) {
        const errorObj = (raw as { readonly error?: StudioError })?.error ?? (raw as StudioError);
        return err(errorObj?.code ? errorObj : makeError('FEDERATED_NODE_OFFLINE', `Hub HTTP ${res.status}`));
      }
      const value = (raw as { readonly ok?: boolean; readonly value?: HubJoinResponse }).ok
        ? (raw as { readonly value: HubJoinResponse }).value
        : (raw as HubJoinResponse);
      this.opts.auth.registerMemberToken(asFederatedNodeId('hub'), value.memberToken);
      this.enableAtRuntime({
        ...cfg,
        enabled: true,
        hubUrl: hubBase,
      });
      this.directory.setHubToken(hubBase, value.memberToken);
      return ok(value);
    } catch (cause) {
      return err(
        makeError(
          'FEDERATED_NODE_OFFLINE',
          `Failed to join Hub "${hubUrl}": ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
      );
    }
  }

  acceptJoin(req: HubJoinRequest): Result<HubJoinResponse, StudioError> {
    const res = this.directory.acceptJoin(req);
    if (res.ok) {
      void this.syncer.syncNow();
      this.notifyListeners();
    }
    return res;
  }

  async readLocalSummaryEvents(
    afterGlobalPos: number,
    limit: number,
  ): Promise<readonly FederatedSummaryEnvelope[]> {
    const rows = await this.opts.eventStore.readGlobal(afterGlobalPos, Math.min(limit, 500));
    const nodeId = this.directory.getConfig().nodeId;
    const out: FederatedSummaryEnvelope[] = [];
    for (const r of rows) {
      const sanitized = sanitizeSummaryEnvelope(nodeId, r.globalPos, r.envelope);
      if (sanitized) out.push(sanitized);
    }
    return out;
  }

  private projectLocalLeases(): readonly FederatedLeaseFlagSummary[] {
    return this.opts.engine.host.listLeases().map((l) => {
      const full = this.opts.engine.host.getLease(l.id);
      const ownerId =
        l.owner.kind === 'work' ? l.owner.workId : l.owner.kind === 'run' ? l.owner.runId : l.owner.planId;
      const dirty = Boolean(
        l.dirty || full?.mount?.carried || l.status === 'conflict' || l.status === 'blocked',
      );
      const landing = l.status === 'landing' || l.status === 'conflict' || Boolean(full?.landing);
      return {
        leaseId: l.id,
        workspaceId: l.workspaceId,
        ownerKind: l.owner.kind,
        ownerId,
        status: l.status,
        dirty,
        landing,
      };
    });
  }

  private projectLocalPlans(selfNodeId: FederatedNodeId): readonly FederatedPlanSummaryView[] {
    const out: FederatedPlanSummaryView[] = [];
    for (const c of this.opts.engine.host.listPlans()) {
      const full = this.opts.engine.host.getPlan(c.id);
      if (!full) continue;
      out.push({
        nodeId: selfNodeId,
        id: full.id,
        title: full.brief.title,
        status: full.status,
        canvasIsolation: full.canvasIsolation,
        nodes: full.nodes.map((n) => ({
          id: n.id,
          kind: n.kind,
          title: n.title,
          status: n.status,
          draft: n.draft,
          ...(n.nodeId !== undefined ? { nodeId: n.nodeId } : {}),
          ...(n.kind === 'work' && n.workId !== undefined ? { workId: n.workId } : {}),
        })),
        lastSeq: full.lastSeq,
        updatedAtMs: full.updatedAtMs,
      });
    }
    return out;
  }

  buildLocalSummaryDto(): FederatedNodeSummaryDto {
    const nodeId = this.directory.getConfig().nodeId;
    return {
      nodeId,
      health: 'online',
      globalPos: this.opts.eventStore.getLatestGlobalPos(),
      collectedAtMs: Date.now(),
      works: this.opts.engine.host.listWorks(),
      runs: this.opts.engine.host.listRuns(),
      inbox: this.opts.engine.host
        .getInbox()
        .filter((item) => item.kind === 'gate' || item.kind === 'permission'),
      leases: this.projectLocalLeases(),
      // Plan authority remains on Hub: Nodes do not push authoritative Plan streams
      plans: [],
    };
  }

  getMembers(): readonly FederatedNode[] {
    if (!this.directory.isEnabled()) return [];
    return this.directory.listNodes();
  }

  getWorkspaces(): readonly FederatedWorkspace[] {
    if (!this.directory.isEnabled()) return [];
    return this.directory.listWorkspaces();
  }

  getStatus(): FederationStatus {
    const cfg = this.directory.getConfig();
    if (!cfg.enabled) {
      return {
        enabled: false,
        roles: 'node',
        members: [],
        workspaces: [],
        works: [],
        runs: [],
        inbox: [],
        leases: [],
        plans: [],
      };
    }

    const selfNodeId: FederatedNodeId = cfg.nodeId;
    const localWorks: FederatedWorkView[] = this.opts.engine.host
      .listWorks()
      .map((summary) => ({ nodeId: selfNodeId, summary }));
    const localRuns: FederatedRunView[] = this.opts.engine.host
      .listRuns()
      .map((summary) => ({ nodeId: selfNodeId, summary }));
    const localInbox: FederatedInboxItem[] = this.opts.engine.host
      .getInbox()
      .map((item) => ({ nodeId: selfNodeId, item }));
    const localLeases = this.projectLocalLeases();
    const localPlans = this.projectLocalPlans(selfNodeId);

    return {
      enabled: true,
      roles: cfg.roles,
      selfNodeId,
      members: this.directory.listNodes(),
      workspaces: this.directory.listWorkspaces(),
      works: [...localWorks, ...this.syncer.getRemoteWorks()],
      runs: [...localRuns, ...this.syncer.getRemoteRuns()],
      inbox: [...localInbox, ...this.syncer.getRemoteInbox()],
      leases: [...localLeases, ...this.syncer.getRemoteLeases()],
      plans: localPlans,
    };
  }
}
