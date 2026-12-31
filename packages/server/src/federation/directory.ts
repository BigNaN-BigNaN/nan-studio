import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type {
  BuildInfo,
  FederatedNode,
  FederatedRole,
  FederatedWorkspace,
  FederationConfig,
  HubJoinRequest,
  HubJoinResponse,
  Result,
  StudioError,
} from '@nan-studio/protocol';
import { asFederatedNodeId, err, makeError, ok } from '@nan-studio/protocol';
import type { AuthManager } from '../auth.js';

export interface MemberRecord {
  node: FederatedNode;
  readonly token: string;
  failCount: number;
  workspaces: readonly FederatedWorkspace[];
  readonly isSelf?: boolean;
}

interface PersistedDirectory {
  readonly version: 1;
  readonly config: FederationConfig;
  readonly members: readonly {
    readonly node: FederatedNode;
    readonly token: string;
    readonly workspaces: readonly FederatedWorkspace[];
    readonly isSelf?: boolean;
  }[];
  /** Credential this node received from the Hub it joined. */
  readonly hub?: { readonly url: string; readonly memberToken: string };
}

export class HubDirectory {
  private readonly members = new Map<string, MemberRecord>();
  private config: FederationConfig;
  private hub: PersistedDirectory['hub'];
  private readonly persistPath: string;

  constructor(
    private readonly opts: {
      readonly homeDir: string;
      readonly config: FederationConfig;
      readonly auth: AuthManager;
      readonly selfBuild: BuildInfo;
      readonly selfBaseUrl: string;
      readonly localWorkspaces: readonly Omit<FederatedWorkspace, 'nodeId'>[];
    },
  ) {
    this.config = opts.config;
    this.persistPath = join(opts.homeDir, 'federation.json');
    if (this.config.enabled) {
      this.loadPersisted();
      this.ensureSelfRegistered(opts.selfBaseUrl, opts.localWorkspaces);
    }
  }

  getConfig(): FederationConfig {
    return this.config;
  }

  isEnabled(): boolean {
    return this.config.enabled;
  }

  setConfig(
    next: FederationConfig,
    selfBaseUrl?: string,
    localWorkspaces?: readonly Omit<FederatedWorkspace, 'nodeId'>[],
  ): void {
    this.config = next;
    if (this.config.enabled) {
      if (selfBaseUrl && localWorkspaces) {
        this.ensureSelfRegistered(selfBaseUrl, localWorkspaces);
      }
      this.savePersisted();
    }
  }

  private ensureSelfRegistered(
    selfBaseUrl: string,
    localWorkspaces: readonly Omit<FederatedWorkspace, 'nodeId'>[],
  ): void {
    const existing = this.members.get(this.config.nodeId);
    const token = existing?.token ?? randomBytes(24).toString('base64url');
    this.opts.auth.registerMemberToken(this.config.nodeId, token);
    const now = Date.now();
    const mappedWorkspaces: FederatedWorkspace[] = localWorkspaces.map((w) => ({
      ...w,
      nodeId: this.config.nodeId,
    }));
    this.members.set(this.config.nodeId, {
      node: {
        nodeId: this.config.nodeId,
        displayName: this.config.nodeId,
        baseUrl: selfBaseUrl,
        channel: this.opts.selfBuild.channel,
        protocolMajor: this.opts.selfBuild.protocol.major,
        buildId: this.opts.selfBuild.buildId,
        status: 'online',
        lastGlobalPos: existing?.node.lastGlobalPos ?? 0,
        lastHelloAtMs: now,
        roles: this.config.roles,
      },
      token,
      failCount: 0,
      workspaces: mappedWorkspaces,
      isSelf: true,
    });
  }

  updateLocalWorkspaces(localWorkspaces: readonly Omit<FederatedWorkspace, 'nodeId'>[]): void {
    if (!this.config.enabled) return;
    const rec = this.members.get(this.config.nodeId);
    if (!rec) return;
    rec.workspaces = localWorkspaces.map((w) => ({ ...w, nodeId: this.config.nodeId }));
    this.savePersisted();
  }

  getHubToken(url: string): string | undefined {
    return this.hub?.url === url ? this.hub.memberToken : undefined;
  }

  setHubToken(url: string, memberToken: string): void {
    this.hub = { url, memberToken };
    this.savePersisted();
  }

  acceptJoin(req: HubJoinRequest): Result<HubJoinResponse, StudioError> {
    if (!this.config.enabled) {
      return err(makeError('FEDERATION_DISABLED', 'Federation is disabled in single-machine mode'));
    }
    if (!this.config.joinToken || req.joinToken !== this.config.joinToken) {
      return err(makeError('FEDERATED_AUTH_FAILED', 'Invalid federation join token'));
    }
    if (req.channel !== this.opts.selfBuild.channel) {
      return err(
        makeError(
          'CHANNEL_MISMATCH',
          `Node channel "${req.channel}" does not match Hub channel "${this.opts.selfBuild.channel}"`,
        ),
      );
    }
    if (req.protocolMajor !== this.opts.selfBuild.protocol.major) {
      return err(
        makeError(
          'PROTOCOL_INCOMPATIBLE',
          `Node protocol.major ${req.protocolMajor} does not match Hub ${this.opts.selfBuild.protocol.major}`,
        ),
      );
    }

    const nodeId = req.nodeId ?? asFederatedNodeId(`node-${randomBytes(6).toString('hex')}`);
    const existing = this.members.get(nodeId);
    // The join token is shared, so it cannot prove which existing node is asking.
    if (existing && (existing.isSelf || req.memberToken !== existing.token)) {
      return err(
        makeError('FEDERATED_AUTH_FAILED', `节点标识「${nodeId}」已被占用，重新加入须提供该节点原有的凭证`),
      );
    }
    const memberToken = existing?.token ?? randomBytes(24).toString('base64url');
    this.opts.auth.registerMemberToken(nodeId, memberToken);

    const now = Date.now();
    const workspaces: FederatedWorkspace[] = req.workspaces.map((w) => ({
      ...w,
      nodeId,
    }));

    const node: FederatedNode = {
      nodeId,
      displayName: req.displayName,
      baseUrl: req.baseUrl.replace(/\/+$/, ''),
      channel: req.channel,
      protocolMajor: req.protocolMajor,
      buildId: req.buildId,
      status: 'online',
      lastGlobalPos: existing?.node.lastGlobalPos ?? 0,
      lastHelloAtMs: now,
      roles: req.roles,
    };

    this.members.set(nodeId, {
      node,
      token: memberToken,
      failCount: 0,
      workspaces,
      isSelf: nodeId === this.config.nodeId,
    });
    this.savePersisted();

    return ok({
      accepted: true,
      nodeId,
      memberToken,
      hubBuildId: this.opts.selfBuild.buildId,
    });
  }

  getMember(nodeId: string): MemberRecord | undefined {
    return this.members.get(nodeId);
  }

  listNodes(): readonly FederatedNode[] {
    return [...this.members.values()].map((m) => m.node);
  }

  listWorkspaces(): readonly FederatedWorkspace[] {
    const out: FederatedWorkspace[] = [];
    for (const m of this.members.values()) {
      out.push(...m.workspaces);
    }
    return out;
  }

  listRemoteMembers(): readonly MemberRecord[] {
    return [...this.members.values()].filter((m) => !m.isSelf);
  }

  updateMemberProgress(nodeId: string, lastGlobalPos: number, nowMs: number): void {
    const rec = this.members.get(nodeId);
    if (!rec) return;
    rec.failCount = 0;
    rec.node = {
      ...rec.node,
      status: 'online',
      lastGlobalPos,
      lastHelloAtMs: nowMs,
    };
    this.savePersisted();
  }

  recordMemberFailure(nodeId: string): void {
    const rec = this.members.get(nodeId);
    if (!rec) return;
    rec.failCount += 1;
    const status = rec.failCount >= 2 ? 'offline' : 'degraded';
    rec.node = {
      ...rec.node,
      status,
    };
    this.savePersisted();
  }

  private loadPersisted(): void {
    if (!existsSync(this.persistPath)) return;
    try {
      const raw = readFileSync(this.persistPath, 'utf8');
      const data = JSON.parse(raw) as PersistedDirectory;
      if (data.version !== 1 || !Array.isArray(data.members)) return;
      for (const m of data.members) {
        this.opts.auth.registerMemberToken(m.node.nodeId, m.token);
        this.members.set(m.node.nodeId, {
          node: m.node,
          token: m.token,
          failCount: m.node.status === 'offline' ? 2 : m.node.status === 'degraded' ? 1 : 0,
          workspaces: m.workspaces,
          ...(m.isSelf !== undefined ? { isSelf: m.isSelf } : {}),
        });
      }
      if (typeof data.hub?.url === 'string' && typeof data.hub.memberToken === 'string') {
        this.hub = data.hub;
        this.opts.auth.registerMemberToken('hub', data.hub.memberToken);
      }
      if (!this.config.joinToken && data.config.joinToken) {
        this.config = { ...this.config, joinToken: data.config.joinToken };
      }
    } catch {
      // Ignore corrupt federation cache on recovery
    }
  }

  private savePersisted(): void {
    try {
      mkdirSync(dirname(this.persistPath), { recursive: true });
      const payload: PersistedDirectory = {
        version: 1,
        config: this.config,
        members: [...this.members.values()].map((m) => ({
          node: m.node,
          token: m.token,
          workspaces: m.workspaces,
          ...(m.isSelf !== undefined ? { isSelf: m.isSelf } : {}),
        })),
        ...(this.hub ? { hub: this.hub } : {}),
      };
      const tmp = `${this.persistPath}.tmp-${process.pid}`;
      writeFileSync(tmp, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
      renameSync(tmp, this.persistPath);
    } catch {
      // Best-effort persistence
    }
  }
}

export function normalizeRole(input?: string): FederatedRole {
  if (input === 'hub' || input === 'node' || input === 'both') return input;
  return 'both';
}
