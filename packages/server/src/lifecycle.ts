import { randomBytes, randomUUID } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { createStudioEngine, type StudioEngine } from '@nan-studio/engine';
import type {
  BuildInfo,
  FederatedNodeId,
  FederatedRole,
  FederationConfig,
  Result,
  RuntimeChannel,
  ServerInfo,
  StudioError,
  Unsubscribe,
} from '@nan-studio/protocol';
import { asFederatedNodeId, err, makeError, ok, PROTOCOL_VERSION } from '@nan-studio/protocol';
import {
  CliManager,
  ConfigManager,
  DefaultAssistantPlanner,
  DefaultEngineRegistry,
  DefaultNodeRunner,
  DefaultPromptAssembler,
  DefaultWorkspaceOps,
  defaultIsPidAlive,
  ExclusiveFileLock,
  FsBlobStore,
  FsPlanCanvasSidecarStore,
  JsonlStreamStore,
  NodeSqliteDriver,
  NodeTimer,
  ProcessRegistry,
  RandomIds,
  ReviewService,
  resolvePort,
  resolveRuntimeChannel,
  resolveStudioHome,
  SnapshotCompileEnvReader,
  SqliteEventStore,
  SqliteExternalLockLeaseStore,
  SystemClock,
} from '@nan-studio/runtime';
import { AuthManager, InMemoryTurnCredentialIssuer } from './auth.js';
import { HubFederationService } from './federation/index.js';
import { StudioHttpServer } from './http.js';
import { restoreShareOutcomes } from './portable.js';
import { WsGateway } from './ws.js';

declare const __NAN_BUILD_VERSION__: string | undefined;
declare const __NAN_BUILD_ID__: string | undefined;

export function resolveBuildInfo(channel: RuntimeChannel): BuildInfo {
  const version = typeof __NAN_BUILD_VERSION__ === 'string' ? __NAN_BUILD_VERSION__ : '0.1.0';
  const buildId = typeof __NAN_BUILD_ID__ === 'string' ? __NAN_BUILD_ID__ : `0.1.0-${channel}`;
  return {
    channel,
    version,
    buildId,
    protocol: PROTOCOL_VERSION,
  };
}

export interface StartServerOptions {
  readonly homeDir?: string;
  readonly channel?: RuntimeChannel;
  readonly port?: number;
  readonly host?: string;
  readonly federatedBind?: boolean | string;
  readonly federationEnabled?: boolean;
  readonly federationRoles?: FederatedRole;
  readonly nodeId?: FederatedNodeId;
  readonly joinToken?: string;
  readonly hubUrl?: string;
  readonly successorOfPid?: number;
  readonly webDistDir?: string;
  readonly fakeNativeProvider?: ConstructorParameters<typeof DefaultEngineRegistry>[0]['fakeNativeProvider'];
  readonly registerSignalHandlers?: boolean;
  readonly onExitProcess?: (code: number) => void;
}

export interface StudioServerHandle {
  readonly info: ServerInfo;
  readonly baseUrl: string;
  readonly homeDir: string;
  readonly engine: StudioEngine;
  readonly configManager: ConfigManager;
  readonly federation: HubFederationService;
  readonly auth: AuthManager;
  stop(): Promise<void>;
}

function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

function resolveFederationConfig(opts: {
  readonly homeDir: string;
  readonly settingsBind?: string;
  readonly settingsNodeName?: string;
  readonly cliFederatedBind?: boolean | string;
  readonly cliHost?: string;
  readonly explicitEnabled?: boolean;
  readonly explicitRoles?: FederatedRole;
  readonly explicitNodeId?: FederatedNodeId;
  readonly explicitJoinToken?: string;
  readonly explicitHubUrl?: string;
}): { readonly bindHost: string; readonly federatedBind: boolean; readonly config: FederationConfig } {
  const persistedPath = join(opts.homeDir, 'federation.json');
  const hasPersisted = existsSync(persistedPath);
  const federatedOptIn =
    Boolean(opts.cliFederatedBind) ||
    Boolean(opts.settingsBind) ||
    Boolean(opts.explicitEnabled) ||
    hasPersisted;

  const bindHost =
    typeof opts.cliFederatedBind === 'string' && opts.cliFederatedBind.trim()
      ? opts.cliFederatedBind.trim()
      : opts.cliHost?.trim() || opts.settingsBind?.trim() || '127.0.0.1';

  let persistedCfg: Partial<FederationConfig> | undefined;
  if (hasPersisted) {
    try {
      const raw = JSON.parse(readFileSync(persistedPath, 'utf8')) as { config?: Partial<FederationConfig> };
      persistedCfg = raw.config;
    } catch {
      persistedCfg = undefined;
    }
  }

  const nodeId =
    opts.explicitNodeId ??
    persistedCfg?.nodeId ??
    asFederatedNodeId(opts.settingsNodeName ?? `node-${randomBytes(4).toString('hex')}`);

  const roles: FederatedRole = opts.explicitRoles ?? persistedCfg?.roles ?? 'both';
  const joinToken =
    opts.explicitJoinToken ??
    persistedCfg?.joinToken ??
    (federatedOptIn && roles !== 'node' ? randomBytes(18).toString('base64url') : undefined);
  const hubUrl = opts.explicitHubUrl ?? persistedCfg?.hubUrl;

  return {
    bindHost,
    federatedBind: federatedOptIn,
    config: {
      enabled: federatedOptIn,
      roles,
      nodeId,
      bindHost,
      ...(joinToken ? { joinToken } : {}),
      ...(hubUrl ? { hubUrl } : {}),
    },
  };
}

function writeServerLog(homeDir: string, entry: Record<string, unknown>): void {
  try {
    const logsDir = join(homeDir, 'logs');
    mkdirSync(logsDir, { recursive: true });
    const day = new Date().toISOString().slice(0, 10);
    const line = JSON.stringify({ ts: new Date().toISOString(), ...entry });
    appendFileSync(join(logsDir, `server-${day}.jsonl`), `${line}\n`, 'utf8');
  } catch {
    // Best-effort JSONL logging
  }
}

async function acquireLockWithSuccessorWait(
  lockPath: string,
  successorOfPid?: number,
): Promise<Result<ExclusiveFileLock, StudioError>> {
  const maxAttempts = successorOfPid ? 50 : 1;
  for (let i = 0; i < maxAttempts; i++) {
    const res = ExclusiveFileLock.acquire(lockPath);
    if (res.ok) return res;
    if (i < maxAttempts - 1) {
      await new Promise((r) => setTimeout(r, 100));
    } else {
      return res;
    }
  }
  return err(makeError('LOCKED', 'Failed to acquire studio.lock'));
}

export async function startStudioServer(
  options: StartServerOptions = {},
): Promise<Result<StudioServerHandle, StudioError>> {
  // 1. Resolve runtime channel & home directory
  const chRes = options.channel ? ok(options.channel) : resolveRuntimeChannel(process.env);
  if (!chRes.ok) return chRes;
  const channel = chRes.value;

  const homeRes = resolveStudioHome(process.env, channel, options.homeDir);
  if (!homeRes.ok) return homeRes;
  const homeDir = homeRes.value;
  const runtimeDir = join(homeDir, 'runtime');
  mkdirSync(runtimeDir, { recursive: true });
  mkdirSync(join(homeDir, 'logs'), { recursive: true });

  // 2. Acquire exclusive studio.lock (retry if --successor-of)
  const lockPath = join(homeDir, 'studio.lock');
  const lockRes = await acquireLockWithSuccessorWait(lockPath, options.successorOfPid);
  if (!lockRes.ok) {
    return err(makeError('LOCKED', lockRes.error.message));
  }
  const lock = lockRes.value;

  const sqlite = new NodeSqliteDriver();
  const db = sqlite.open(join(runtimeDir, 'studio.db'));
  let wsGateway: WsGateway | null = null;
  let httpServer: StudioHttpServer | null = null;
  let federation: HubFederationService | null = null;
  let configManager: ConfigManager | null = null;
  let cliManager: CliManager | null = null;
  const unsubs: Unsubscribe[] = [];

  const serverJsonPath = join(homeDir, 'server.json');

  const cleanupOnFail = async () => {
    for (const u of unsubs) u();
    cliManager?.disposeAll();
    federation?.stop();
    wsGateway?.close();
    if (httpServer) await httpServer.close();
    configManager?.stopWatching();
    try {
      db.close();
    } catch {
      // ignore
    }
    lock.release();
  };

  try {
    // 3. Open SQLite & run migrations + projections
    const eventStore = new SqliteEventStore(db, runtimeDir);
    eventStore.initAndMigrate();
    const frozen = !!db.prepare("SELECT value FROM meta WHERE key='frozen_plan'").get();
    if (frozen && channel === 'prod') throw Error('不能在正式环境启动规划快照');

    // 4. Process registry + repair unclosed stream logs
    const processes = new ProcessRegistry(db);
    await processes.cleanupOrphans();
    const blobs = new FsBlobStore(runtimeDir);
    const planCanvasSidecars = new FsPlanCanvasSidecarStore(runtimeDir, blobs);
    const streamStore = new JsonlStreamStore(runtimeDir, db);
    if (!frozen) streamStore.repairUnclosedLogs();

    // 5. Load config snapshot & watch config dirs
    configManager = new ConfigManager({ homeDir, runtimeDir, channel });
    configManager.startWatching();
    const snap = configManager.getSnapshot();

    // Validate host/federation binding before opening socket (H8)
    const fedResolved = resolveFederationConfig({
      homeDir,
      ...(snap.settings.server?.federatedBind ? { settingsBind: snap.settings.server.federatedBind } : {}),
      ...(snap.settings.server?.nodeName ? { settingsNodeName: snap.settings.server.nodeName } : {}),
      ...(options.federatedBind !== undefined ? { cliFederatedBind: options.federatedBind } : {}),
      ...(options.host ? { cliHost: options.host } : {}),
      ...(options.federationEnabled !== undefined ? { explicitEnabled: options.federationEnabled } : {}),
      ...(options.federationRoles ? { explicitRoles: options.federationRoles } : {}),
      ...(options.nodeId ? { explicitNodeId: options.nodeId } : {}),
      ...(options.joinToken ? { explicitJoinToken: options.joinToken } : {}),
      ...(options.hubUrl ? { explicitHubUrl: options.hubUrl } : {}),
    });

    if (!isLoopbackHost(fedResolved.bindHost) && !fedResolved.federatedBind) {
      await cleanupOnFail();
      return err(
        makeError(
          'FORBIDDEN',
          `Refusing non-loopback bind "${fedResolved.bindHost}" without explicit --federated-bind opt-in (H8)`,
        ),
      );
    }

    // 6. Compose ports & engine via createStudioEngine (never import @nan-studio/core in server)
    const clock = new SystemClock();
    const timer = new NodeTimer();
    const ids = new RandomIds();
    const compileEnv = new SnapshotCompileEnvReader((workspaceId) => configManager!.getSnapshot(workspaceId));
    const turnCredentials = new InMemoryTurnCredentialIssuer();
    const workspaceOps = new DefaultWorkspaceOps(() => configManager!.getSnapshot());
    const review = new ReviewService(workspaceOps);
    const engines = new DefaultEngineRegistry({
      runtimeDir,
      blobs,
      getSnapshot: (workspaceId) => configManager!.getSnapshot(workspaceId),
      processes,
      ...(options.fakeNativeProvider ? { fakeNativeProvider: options.fakeNativeProvider } : {}),
    });
    configManager.setModelCatalogProvider(
      (id) => engines.listCached().find((item) => item.id === id)?.catalog,
    );
    cliManager = new CliManager({
      onEngineChange: (eng) => engines.invalidate(eng),
    });
    const promptAssembler = new DefaultPromptAssembler(
      blobs,
      (workspaceId) => configManager!.getSnapshot(workspaceId),
      () => engines.listCached(),
    );
    const assistantPlanner = new DefaultAssistantPlanner(
      (workspaceId) => configManager!.getSnapshot(workspaceId),
      engines,
      {
        clock,
        ids,
        defaultCwd: homeDir,
      },
    );

    const nodeRunner = new DefaultNodeRunner({
      engines,
      compileEnv,
      promptAssembler,
      credentials: turnCredentials,
    });

    let fedRef: HubFederationService | null = null;

    const engine = createStudioEngine({
      eventStore,
      streamStore,
      blobStore: blobs,
      clock,
      ids,
      timer,
      nodeRunner,
      engines,
      compileEnv,
      promptAssembler,
      credentials: turnCredentials,
      workspaceOps,

      assistantPlanner,
      planCanvasSidecar: planCanvasSidecars,
      relayPrompt: (id, ws) => {
        const asset = configManager!.getSnapshot(ws).assetsByKind.prompts.get(id);
        return asset?.status === 'invalid' ? undefined : asset?.content;
      },
      isPidAlive: defaultIsPidAlive,
      externalLockLeases: new SqliteExternalLockLeaseStore(db),
      federationRouter: {
        isRemoteNode: (nodeId) =>
          Boolean(nodeId && fedRef?.isEnabled() && nodeId !== fedRef.directory.getConfig().nodeId),
        dispatchRemote: (cmd) =>
          fedRef
            ? fedRef.proxy.dispatchFederated(cmd)
            : Promise.resolve(err(makeError('FEDERATION_DISABLED', 'Federation not ready'))),
        fetchRemoteDeliverables: async (nodeId, workId) => {
          if (!fedRef) return err(makeError('FEDERATION_DISABLED', 'Federation not ready'));
          const wRes = await fedRef.proxy.getWork(nodeId, workId);
          if (!wRes.ok) return wRes;
          const outputs = Object.values(wRes.value.nodes)
            .map((ns) => (ns.status === 'completed' ? ns.output?.summary : undefined))
            .filter((s): s is string => Boolean(s));
          return ok(outputs.length > 0 ? { summary: outputs.join('\n') } : {});
        },
      },
    });

    // 7. Recover aggregates
    const snapshotEvents = frozen ? (await eventStore.readGlobal(0, -1)).map((r) => r.envelope) : [];
    const snapshot = frozen
      ? {
          name: basename(homeDir),
          withRepo: existsSync(join(homeDir, 'workspace', '.git')),
          position: snapshotEvents.length,
          events: snapshotEvents.map((e) => ({
            type: e.type,
            stream: e.streamId,
            seq: e.seq,
            at: e.occurredAtMs,
          })),
          seek(position: number) {
            engine.host.replaySnapshot(snapshotEvents.slice(0, position));
            this.position = position;
          },
        }
      : undefined;
    if (snapshot) snapshot.seek(snapshot.position);
    else await engine.host.recoverAll((initial) => restoreShareOutcomes(runtimeDir, initial));
    unsubs.push(
      configManager.subscribe((change) => {
        if (change.kind === 'settings' || change.kind === 'workspaces') engine.host.syncLockCapacities();
      }),
    );
    const externalLockSweep = setInterval(() => {
      try {
        engine.host.sweepStaleExternalLocks();
      } catch (cause) {
        writeServerLog(homeDir, { kind: 'locks.sweep_failed', message: String(cause) });
      }
    }, 1000);
    externalLockSweep.unref();
    unsubs.push(() => clearInterval(externalLockSweep));

    // 8. Bind HTTP & WS server
    const requestedPort =
      options.port !== undefined
        ? options.port
        : resolvePort(channel, snap.settings.server?.port, process.env);
    const adminToken = randomBytes(24).toString('base64url');
    const instanceId = randomUUID();
    const build = resolveBuildInfo(channel);

    let pendingRestart = false;
    let stopped = false;

    const triggerStop = async (exitCode?: number) => {
      if (stopped) return;
      stopped = true;
      for (const u of unsubs) u();
      unsubs.length = 0;
      cliManager?.disposeAll();
      federation?.stop();
      wsGateway?.close();
      if (httpServer) await httpServer.close();
      configManager?.stopWatching();
      try {
        await engine.host.streamHub.shutdown();
      } catch (cause) {
        writeServerLog(homeDir, { kind: 'server.stream_flush_failed', message: String(cause) });
      }
      try {
        if (existsSync(serverJsonPath)) {
          const cur = JSON.parse(readFileSync(serverJsonPath, 'utf8')) as { pid?: number };
          if (cur.pid === process.pid) rmSync(serverJsonPath, { force: true });
        }
      } catch {
        // ignore
      }
      try {
        db.close();
      } catch {
        // ignore
      }
      lock.release();
      writeServerLog(homeDir, { kind: 'server.stopped', instanceId });
      if (exitCode !== undefined && options.onExitProcess) {
        options.onExitProcess(exitCode);
      }
    };

    const initiateRestart = () => {
      pendingRestart = false;
      wsGateway?.broadcastSystem('server.restarting', { reason: 'admin_restart' });
      setTimeout(() => {
        void triggerStop(75);
      }, 30);
    };

    const checkIdleRestart = () => {
      if (!pendingRestart) return;
      const busy = engine.host.getBusyReport();
      if (busy.runningNodes.length === 0 && busy.runningRuns.length === 0) {
        initiateRestart();
      }
    };

    unsubs.push(engine.host.subscribeList('works', checkIdleRestart));
    unsubs.push(engine.host.subscribeList('runs', checkIdleRestart));

    const tempAuthPortBox = { port: requestedPort };
    const auth = new AuthManager({
      channel,
      get port() {
        return tempAuthPortBox.port;
      },
      adminToken,
      sessionFilePath: join(runtimeDir, 'browser-sessions.json'),
      ...(fedResolved.federatedBind ? { federatedBind: fedResolved.bindHost } : {}),
      turnCredentials,
    });

    const lateFedProxy = new Proxy({} as HubFederationService, {
      get(_t, prop) {
        return Reflect.get(fedRef!, prop);
      },
    });

    wsGateway = new WsGateway(
      engine,
      configManager,
      auth,
      () => fedRef!.getStatus(),
      (fn) => fedRef!.subscribe(fn),
    );

    httpServer = new StudioHttpServer({
      ...(snapshot ? { snapshot } : {}),
      instanceId,
      build,
      auth,
      engine,
      engines,
      cliManager,
      configManager,
      eventStore,
      blobs,
      planCanvasSidecars,
      streamStore,
      processes,
      workspaceOps,
      review,
      assistantPlanner,
      federation: lateFedProxy,
      runtimeDir,
      ...(options.webDistDir ? { webDistDir: options.webDistDir } : {}),
      onRequestRestart: (when) => {
        if (when === 'now') {
          initiateRestart();
          return { pending: false };
        }
        const busy = engine.host.getBusyReport();
        if (busy.runningNodes.length === 0 && busy.runningRuns.length === 0) {
          initiateRestart();
          return { pending: false };
        }
        pendingRestart = true;
        wsGateway?.broadcastSystem('server.pending_restart', {
          runningNodes: busy.runningNodes.length,
          runningRuns: busy.runningRuns.length,
        });
        return { pending: true };
      },
      onCancelRestart: () => {
        const wasPending = pendingRestart;
        pendingRestart = false;
        if (wasPending) {
          wsGateway?.broadcastSystem('server.restart_cancelled');
        }
        return { cancelled: wasPending };
      },
      onRequestShutdown: () => {
        setTimeout(() => {
          void triggerStop(0);
        }, 20);
      },
      onAuditLog: (ev) => writeServerLog(homeDir, ev),
      getSelfServerTarget: () => {
        const host = fedResolved.bindHost === '0.0.0.0' ? '127.0.0.1' : fedResolved.bindHost;
        const port = tempAuthPortBox.port;
        return {
          baseUrl: `http://${host}:${port}`,
          host,
          port,
          token: adminToken,
        };
      },
    });

    httpServer.server.on('upgrade', (req, socket, head) => {
      // This runs before any auth check, so a throw here would let anyone stop the server.
      socket.on('error', () => socket.destroy());
      try {
        const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
        if (reqUrl.pathname === '/api/ws' || reqUrl.pathname === '/ws') {
          wsGateway!.handleUpgrade(req, socket, head);
        } else {
          socket.destroy();
        }
      } catch {
        socket.destroy();
      }
    });

    await new Promise<void>((resolveListen, rejectListen) => {
      const srv = httpServer!.server;
      const onErr = (e: Error) => rejectListen(e);
      srv.once('error', onErr);
      srv.listen(requestedPort, fedResolved.bindHost, () => {
        srv.off('error', onErr);
        resolveListen();
      });
    });

    const addr = httpServer.server.address();
    if (!addr || typeof addr === 'string') {
      await cleanupOnFail();
      return err(makeError('LOCKED', 'Failed to bind TCP port'));
    }
    const boundPort = addr.port;
    tempAuthPortBox.port = boundPort;

    const advertiseHost = fedResolved.bindHost === '0.0.0.0' ? '127.0.0.1' : fedResolved.bindHost;
    const actualBaseUrl = `http://${advertiseHost}:${boundPort}`;
    turnCredentials.configure(actualBaseUrl, channel);

    federation = new HubFederationService({
      homeDir,
      config: fedResolved.config,
      selfBuild: build,
      selfBaseUrl: actualBaseUrl,
      auth,
      engine,
      eventStore,
      blobs,
      streamStore,
      configManager,
      review,
    });
    fedRef = federation;
    federation.start();

    if (options.hubUrl && options.joinToken && fedResolved.config.roles !== 'hub') {
      const joinRes = await federation.joinHub(options.hubUrl, options.joinToken, options.nodeId);
      if (!joinRes.ok) {
        await cleanupOnFail();
        return joinRes;
      }
    }

    // 9. Write atomic server.json (chmod 0o600 best-effort)
    const info: ServerInfo = {
      instanceId,
      pid: process.pid,
      host: advertiseHost,
      port: boundPort,
      token: adminToken,
      build,
      startedAt: Date.now(),
      federatedBind: fedResolved.federatedBind,
      ...(fedResolved.federatedBind ? { nodeId: fedResolved.config.nodeId } : {}),
    };
    const tmpServerJson = `${serverJsonPath}.tmp-${process.pid}`;
    writeFileSync(tmpServerJson, JSON.stringify(info, null, 2), 'utf8');
    renameSync(tmpServerJson, serverJsonPath);
    try {
      chmodSync(serverJsonPath, 0o600);
    } catch {
      // Windows best-effort
    }

    // 10. Startup log
    writeServerLog(homeDir, {
      kind: 'server.started',
      instanceId,
      pid: process.pid,
      channel,
      port: boundPort,
      federationEnabled: fedResolved.federatedBind,
      ...(fedResolved.federatedBind ? { nodeId: fedResolved.config.nodeId } : {}),
    });

    if (options.registerSignalHandlers) {
      const onSig = () => {
        void triggerStop(0);
      };
      process.once('SIGTERM', onSig);
      process.once('SIGINT', onSig);
    }

    return ok({
      info,
      baseUrl: actualBaseUrl,
      homeDir,
      engine,
      configManager,
      federation,
      auth,
      stop: () => triggerStop(),
    });
  } catch (cause) {
    await cleanupOnFail();
    return err(
      makeError(
        'INTERNAL_ERROR',
        `Server startup failed: ${cause instanceof Error ? cause.message : String(cause)}`,
      ),
    );
  }
}
