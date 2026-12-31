import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, resolve } from 'node:path';
import type { AssistantPlanner, StudioEngine } from '@nan-studio/engine';
import { canvasDetails, canvasSummary } from '@nan-studio/engine';
import type {
  AnyCommand,
  BuildInfo,
  CliAssetEngineStatus,
  CliAssetSyncApplyResult,
  CliAssetSyncPreviewResult,
  CliDiscoveredAsset,
  ConfigKind,
  ConfigSnapshotPublic,
  DiffQuery,
  DispatchAck,
  EngineId,
  PlanId,
  PlanState,
  Result,
  RunId,
  RunOrigin,
  StreamId,
  StudioError,
  TurnId,
  UsageStatsQuery,
  WorkExecutionSettings,
  WorkId,
  WorkspaceConfig,
  WorkspaceId,
} from '@nan-studio/protocol';
import {
  ASSISTANT_AGENT_ID,
  asAgentId,
  asLeaseId,
  asLockBucketId,
  asPlanId,
  asPlanNodeId,
  asRunId,
  asStreamId,
  asTurnId,
  asWorkId,
  asWorkspaceId,
  CONFIG_IF_MATCH_ABSENT,
  canBeSelectedJoinDependency,
  DEFAULT_WORK_EXECUTION_SETTINGS,
  IMAGE_LIMITS,
  isPlanDeleteReview,
  makeAssistantNodeRunId,
  makeError,
  normalizeContributionNode,
  type PromptContributionNode,
  validateWorkspaceLocksConfig,
  workflowNodeId,
} from '@nan-studio/protocol';
import {
  applyCliAssetSync,
  assistantEngineResolution,
  browseLocalDirectories,
  type CliManager,
  type ConfigManager,
  canvasDisplay,
  type DefaultEngineRegistry,
  type DefaultWorkspaceOps,
  ensureWorkspaceNsDir,
  type FsBlobStore,
  type FsPlanCanvasSidecarStore,
  inspectCliAssetSync,
  isExternalCliEngine,
  type JsonlStreamStore,
  MaterialExtractionService,
  mergeCanvasDisplay,
  normalizeWorkExecutionSettings,
  type ProcessRegistry,
  previewCliAssetSync,
  type ReviewService,
  type SqliteEventStore,
  scanCliAssets,
  workspaceMcp,
} from '@nan-studio/runtime';
import type { AuthManager, AuthSubject } from './auth.js';
import { type HubFederationService, httpStatusFromResult, readLocalTranscript } from './federation/index.js';
import { modelPreviewSchema } from './schema/index.js';
import { checkSelfUpdate, compareSemverVersions, triggerSelfUpdate } from './self-update.js';

export { compareSemverVersions };

import { Receipts } from './operations/receipts.js';
import { OperationService } from './operations/service.js';
import {
  adminBackupBodySchema,
  adminRestartBodySchema,
  assistantPromptPreviewBodySchema,
  canvasDetailQuerySchema,
  canvasDisplayWriteSchema,
  canvasScopeSchema,
  cliAssetImportBodySchema,
  cliAssetInspectBodySchema,
  cliAssetPreviewBodySchema,
  cliAssetScanBodySchema,
  cliJobInputBodySchema,
  cliLoginBodySchema,
  cliToolBodySchema,
  codebuddyApiKeyBodySchema,
  commandEnvelopeSchema,
  configKindSchema,
  diffQuerySchema,
  dispatchCommandSchema,
  externalLockAcquireBodySchema,
  externalLockHeartbeatBodySchema,
  externalLockReleaseBodySchema,
  extractMaterialRequestSchema,
  federatedCommandSchema,
  forceReleaseLockBodySchema,
  hubJoinSchema,
  orphanGcBodySchema,
  planCanvasSidecarStateSchema,
  putConfigBodySchema,
  validateConfigBodySchema,
  workspaceActiveBodySchema,
  workspaceInspectBodySchema,
  workspaceMcpSchema,
  workspaceRegisterBodySchema,
} from './schema/index.js';
import { previewPrefix, WebPreviews } from './web-preview.js';

const MIME_MAP: Record<string, string> = {
  '.htm': 'text/html; charset=utf-8',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.avif': 'image/avif',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.ogg': 'audio/ogg',
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function loadWebBundleIntoMemory(
  dir?: string,
): Map<string, { readonly body: Buffer; readonly mime: string }> {
  const assets = new Map<string, { readonly body: Buffer; readonly mime: string }>();
  const candidates = [
    dir,
    join(import.meta.dirname, 'web'),
    resolve(import.meta.dirname, '../../../dist/web'),
  ].filter((x): x is string => Boolean(x));

  for (const root of candidates) {
    if (!existsSync(join(root, 'index.html'))) continue;
    const walk = (cur: string, relPrefix: string) => {
      for (const entry of readdirSync(cur)) {
        const full = join(cur, entry);
        const rel = `${relPrefix}/${entry}`;
        const st = statSync(full);
        if (st.isDirectory()) {
          walk(full, rel);
        } else {
          const ext = extname(entry).toLowerCase();
          assets.set(rel, {
            body: readFileSync(full),
            mime: MIME_MAP[ext] ?? 'application/octet-stream',
          });
        }
      }
    };
    walk(root, '');
    break;
  }
  return assets;
}

async function readBodyBuffer(req: IncomingMessage, maxBytes = 16 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
    total += buf.length;
    if (total > maxBytes) {
      throw Object.assign(new Error('Payload too large'), { code: 'PAYLOAD_TOO_LARGE' });
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

function sniffBlobMime(bytes: Uint8Array): string {
  if (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return 'image/gif';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  const head = Buffer.from(bytes.subarray(0, Math.min(256, bytes.length)))
    .toString('utf8')
    .trimStart();
  if (head.startsWith('{') || head.startsWith('[')) return 'application/json; charset=utf-8';
  if (head.startsWith('<svg')) return 'image/svg+xml';
  if (!bytes.some((b) => b === 0)) return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
}

// MCP manifests hold credentials in env, headers, args and urls. Only operators edit them.
function hideMcpSecrets(snap: ConfigSnapshotPublic): ConfigSnapshotPublic {
  const hide = (list: ConfigSnapshotPublic['assets']): ConfigSnapshotPublic['assets'] =>
    list.map((a) => {
      if (a.kind !== 'mcp') return a;
      const { rawContent: _raw, extraFiles: _files, meta, ...rest } = a;
      const shown = Object.entries(meta ?? {}).filter(([k]) => ['name', 'title', 'description'].includes(k));
      return { ...rest, content: '', ...(meta ? { meta: Object.fromEntries(shown) } : {}) };
    });
  return {
    ...snap,
    assets: hide(snap.assets),
    ...(snap.assetLayers
      ? {
          assetLayers: {
            builtin: hide(snap.assetLayers.builtin),
            global: hide(snap.assetLayers.global),
            workspace: hide(snap.assetLayers.workspace),
          },
        }
      : {}),
  };
}

// Blobs come from imports and uploads, so they must never run as pages of this origin.
function blobHeaders(mime: string): Record<string, string> {
  const type = /^[\w.+-]+\/[\w.+-]+(?:;\s*charset=[\w-]+)?$/.test(mime) ? mime : 'application/octet-stream';
  const inline =
    /^(?:image\/(?!svg)|audio\/|video\/|text\/(?:plain|markdown|csv)\b|application\/(?:json|pdf)\b)/i.test(
      type,
    );
  return {
    'Content-Type': type,
    'X-Content-Type-Options': 'nosniff',
    // Browsers refuse to open PDFs inside a sandbox, and a PDF cannot script this origin.
    ...(type.startsWith('application/pdf')
      ? {}
      : { 'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'" }),
    ...(inline ? {} : { 'Content-Disposition': 'attachment' }),
  };
}

// Only the steps in the frozen instance are valid group members.
function canvasMemberIds(plan: PlanState) {
  const ids = new Set(plan.nodes.filter((n) => n.kind !== 'root').map((n) => n.id));
  for (const node of plan.nodes) {
    if (node.kind !== 'work') continue;
    for (const step of (node.inlineFlow ?? node.templateSnapshot)?.nodes ?? [])
      ids.add(workflowNodeId(node.id, step.id));
  }
  return ids;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

function sendError(res: ServerResponse, status: number, error: StudioError): void {
  sendJson(res, status, { error });
}

function sendResult<T>(res: ServerResponse, r: Result<T, StudioError>, okStatus = 200): void {
  if (r.ok) {
    if (r.value === undefined) {
      res.writeHead(okStatus === 200 ? 204 : okStatus, { 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    sendJson(res, okStatus, r.value);
  } else {
    sendError(res, httpStatusFromResult(r), r.error);
  }
}

import { dropPortable, portable } from './portable.js';
export interface StudioHttpDeps {
  readonly snapshot?: {
    name: string;
    withRepo: boolean;
    position: number;
    events: readonly unknown[];
    seek(position: number): void;
  };
  readonly instanceId: string;
  readonly build: BuildInfo;
  readonly auth: AuthManager;
  readonly engine: StudioEngine;
  readonly engines: DefaultEngineRegistry;
  readonly cliManager: CliManager;
  readonly configManager: ConfigManager;
  readonly eventStore: SqliteEventStore;
  readonly blobs: FsBlobStore;
  readonly planCanvasSidecars: FsPlanCanvasSidecarStore;
  readonly streamStore: JsonlStreamStore;
  readonly processes: ProcessRegistry;
  readonly workspaceOps: DefaultWorkspaceOps;
  readonly review: ReviewService;
  readonly assistantPlanner?: AssistantPlanner;
  readonly federation: HubFederationService;
  readonly runtimeDir: string;
  readonly webDistDir?: string;
  readonly onRequestRestart: (when: 'now' | 'idle') => { readonly pending: boolean };
  readonly onCancelRestart: () => { readonly cancelled: boolean };
  readonly onRequestShutdown: () => void;
  readonly onAuditLog: (event: Record<string, unknown>) => void;
  readonly getSelfServerTarget?: () => {
    readonly baseUrl: string;
    readonly host: string;
    readonly port: number;
    readonly token: string;
  };
}

export class StudioHttpServer {
  readonly server: Server;
  private readonly webAssets: Map<string, { readonly body: Buffer; readonly mime: string }>;
  private readonly previews = new WebPreviews();
  private readonly receipts: Receipts;
  private readonly operations: OperationService;
  private readonly cleanupTimer: ReturnType<typeof setInterval>;
  private readonly materialExtractor: MaterialExtractionService;

  constructor(private readonly deps: StudioHttpDeps) {
    this.receipts = new Receipts(deps.eventStore);
    this.webAssets = loadWebBundleIntoMemory(deps.webDistDir);
    const index = this.webAssets.get('/index.html');
    if (deps.snapshot && index)
      this.webAssets.set('/index.html', {
        ...index,
        body: Buffer.from(index.body.toString().replace('<html', '<html data-snapshot="true"')),
      });
    this.materialExtractor = new MaterialExtractionService({
      engine: deps.engine,
      blobs: deps.blobs,
      streamStore: deps.streamStore,
      review: deps.review,
      workspaceOps: deps.workspaceOps,
      getWorkspaceRoot: (wsId) =>
        deps.configManager.getSnapshot().workspaces.find((w) => w.id === wsId)?.rootPath,
    });
    this.operations = new OperationService(deps, this.receipts, this.materialExtractor);
    this.server = createServer((req, res) => {
      void this.handleRequest(req, res).catch((cause) => {
        if (!res.headersSent) {
          sendError(
            res,
            500,
            makeError('INTERNAL_ERROR', cause instanceof Error ? cause.message : String(cause)),
          );
        } else {
          res.end();
        }
      });
    });

    this.cleanupTimer = setInterval(() => {
      this.previews.expire(Date.now());
    }, 60_000);
  }

  close(): Promise<void> {
    clearInterval(this.cleanupTimer);
    return new Promise((resolveClose) => {
      this.server.close(() => resolveClose());
    });
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;

    // Host / Origin CSRF guard on all requests
    const hostErr = this.deps.auth.checkHostAndOrigin(req);
    // Sandboxed module and data requests send an opaque Origin. Only a scoped
    // GET can use this path, never an API, session or static bundle fallback.
    if (
      method === 'GET' &&
      path.startsWith(previewPrefix) &&
      (!hostErr || (hostErr.code === 'ORIGIN_REJECTED' && req.headers.origin === 'null'))
    ) {
      return this.previews.serve(path, res, this.deps.blobs, MIME_MAP);
    }
    if (hostErr) {
      sendError(res, 403, hostErr);
      return;
    }

    // Each redemption gets its own session, even when a link is shared.
    if (method === 'GET' && path === '/auth/redeem') {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      const ticket = url.searchParams.get('ticket') ?? '';
      const sid = this.deps.auth.redeemBrowserTicket(ticket);
      if (!sid) {
        res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('登录链接无效或已过期，请重新获取登录链接。');
        return;
      }
      const nextTarget = url.searchParams.get('next') ?? '/';
      const safeLocation = nextTarget.startsWith('/') && !nextTarget.startsWith('//') ? nextTarget : '/';
      res.writeHead(302, {
        'Set-Cookie': this.browserCookie(sid),
        Location: safeLocation,
      });
      res.end();
      return;
    }

    // Static web assets (served from memory, loaded once at startup - D79)
    if (method === 'GET' && !path.startsWith('/api/') && path !== '/ws') {
      this.serveStatic(path, res);
      return;
    }

    const snapshot = this.deps.snapshot;
    if (
      snapshot &&
      method !== 'GET' &&
      !(
        method === 'POST' &&
        ([
          '/api/snapshot',
          '/api/web-previews',
          '/api/auth/ticket',
          '/api/auth/session',
          '/api/auth/logout',
          '/api/admin/shutdown',
        ].includes(path) ||
          /^\/api\/plans\/[^/]+\/canvas-(summary|details)$/.test(path))
      )
    ) {
      sendError(res, 403, makeError('FORBIDDEN', '当前为冻结的复现副本，禁止执行和写入'));
      return;
    }
    // Federation join authenticates via H7 joinToken inside body
    if (method === 'POST' && path === '/api/federation/join') {
      await this.handleFederationJoin(req, res);
      return;
    }

    if (method === 'POST' && path === '/api/operations') {
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const bearer = req.headers.authorization;
      sendResult(res, await this.operations.call(bearer?.startsWith('Bearer ') ? bearer.slice(7) : '', body));
      return;
    }
    const subject = this.deps.auth.authenticate(req);
    if (method === 'POST' && path === '/api/operations/review') {
      if (subject?.kind !== 'admin') {
        sendError(res, 403, makeError('FORBIDDEN', '只有本机操作员可处理请求'));
        return;
      }
      const body = await this.parseJsonBody(req, res);
      res.setHeader('Cache-Control', 'no-store');
      if (body !== undefined) sendResult(res, await this.operations.reviews.decide(subject.subjectId, body));
      return;
    }
    if (method === 'POST' && path === '/api/operations/session') {
      if (subject?.kind !== 'admin') {
        sendError(res, 403, makeError('FORBIDDEN', '仅本机操作员可签发外部工具会话'));
        return;
      }
      const body = await this.parseJsonBody(req, res);
      if (body !== undefined) sendResult(res, this.operations.open(subject.subjectId, body));
      return;
    }
    if (
      method === 'GET' &&
      path === '/api/hello' &&
      (subject || this.deps.auth.canStartLocalBrowserSession(req))
    ) {
      if (!subject) {
        const { sid } = this.deps.auth.createBrowserSession();
        res.setHeader('Set-Cookie', this.browserCookie(sid));
      }
      const busy = this.deps.engine.host.getBusyReport();
      const fedEnabled = this.deps.federation.isEnabled();
      const nodeId = fedEnabled ? this.deps.federation.directory.getConfig().nodeId : undefined;
      sendJson(res, 200, {
        instanceId: this.deps.instanceId,
        build: this.deps.build,
        busy,
        federationEnabled: fedEnabled,
        ...(nodeId ? { nodeId } : {}),
      });
      return;
    }
    if (!subject) {
      const hasBearer = Boolean(req.headers.authorization?.startsWith('Bearer '));
      const error = makeError('UNAUTHENTICATED', '请登录后访问工作台');
      if (!hasBearer && this.deps.auth.hasCookieSessionToken(req)) {
        res.setHeader('Set-Cookie', this.browserCookie(''));
      }
      sendError(res, 401, error);
      return;
    }

    if (snapshot && path === '/api/snapshot') {
      if (method === 'POST') {
        const position = Number(url.searchParams.get('position'));
        if (!Number.isSafeInteger(position) || position < 1 || position > snapshot.events.length) {
          sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', '无效的回放位置'));
          return;
        }
        snapshot.seek(position);
      }
      const nodes = snapshot.withRepo
        ? this.deps.engine.host.listPlans().flatMap(
            (p) =>
              this.deps.engine.host
                .getPlan(p.id)
                ?.nodes.filter((n) => n.kind === 'work' || n.kind === 'run')
                .map((n) => ({ id: n.id, title: n.title })) ?? [],
          )
        : [];
      sendJson(res, 200, {
        name: snapshot.name,
        nodes,
        position: snapshot.position,
        events: snapshot.events,
      });
      return;
    }
    await this.routeAuthenticatedApi(method, url, path, req, res, subject);
  }

  /** Agents may only touch the workspace their own turn runs in. */
  private isInAgentWorkspace(subject: AuthSubject, cmd: AnyCommand): boolean {
    if (subject.kind !== 'agent') return true;
    const host = this.deps.engine.host;
    const ofPlan = (id: PlanId) => {
      const scope = host.getPlan(id)?.scope;
      return scope?.kind === 'workspace' ? scope.workspaceId : undefined;
    };
    const ofRun = (id: RunId): WorkspaceId | undefined => {
      const run = host.getRun(id);
      if (!run) return undefined;
      const { origin, config } = run;
      if (config.workspaceId) return config.workspaceId;
      if (origin.kind === 'chat') return origin.workspaceId;
      if (origin.kind === 'assistant') return ofPlan(origin.planId);
      if (origin.kind === 'work') return host.getWork(origin.workId)?.workspaceId;
      return undefined;
    };
    const own = subject.runId ? ofRun(asRunId(subject.runId)) : undefined;
    if (!own) return false;
    switch (cmd.type) {
      case 'plan.create':
        return cmd.scope.kind === 'workspace' && cmd.scope.workspaceId === own;
      case 'plan.branch_add':
        return ofPlan(cmd.planId) === own && (cmd.workspaceId === undefined || cmd.workspaceId === own);
      case 'plan.update_meta':
        return ofPlan(cmd.planId) === own;
      case 'work.update_meta':
        return host.getWork(cmd.workId)?.workspaceId === own;
      case 'run.update_meta':
        return ofRun(cmd.runId) === own;
      default:
        return false;
    }
  }

  private browserCookie(sid: string): string {
    const maxAge = sid ? this.deps.auth.getSessionMaxAgeSeconds() : 0;
    return `${this.deps.auth.getCookieName()}=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
  }

  private serveStatic(path: string, res: ServerResponse): void {
    const cleanPath = path === '/' ? '/index.html' : path;
    const hit = this.webAssets.get(cleanPath) ?? this.webAssets.get('/index.html');
    if (hit) {
      const isHashed = cleanPath.startsWith('/assets/');
      res.writeHead(200, {
        'Content-Type': hit.mime,
        'Content-Length': hit.body.byteLength,
        'Cache-Control': isHashed ? 'public, max-age=31536000, immutable' : 'no-store',
      });
      res.end(hit.body);
      return;
    }

    const fallback = Buffer.from(
      '<!doctype html><html><head><title>NaN-Studio</title></head><body><div id="root" data-nan-studio-placeholder="1">NaN-Studio Server Running (dist/web not built)</div></body></html>',
      'utf8',
    );
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': fallback.byteLength,
      'Cache-Control': 'no-store',
    });
    res.end(fallback);
  }

  private async handleFederationJoin(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.deps.federation.isEnabled()) {
      sendError(res, 403, makeError('FEDERATION_DISABLED', 'Federation is disabled'));
      return;
    }
    const body = await this.parseJsonBody(req, res);
    if (body === undefined) return;
    const parsed = hubJoinSchema.safeParse(body);
    if (!parsed.success) {
      sendError(
        res,
        400,
        makeError('INVALID_COMMAND_PAYLOAD', 'Invalid join request', parsed.error.issues as never),
      );
      return;
    }
    const r = this.deps.federation.acceptJoin({
      ...(parsed.data.nodeId ? { nodeId: parsed.data.nodeId as never } : {}),
      displayName: parsed.data.displayName,
      baseUrl: parsed.data.baseUrl,
      joinToken: parsed.data.joinToken,
      ...(parsed.data.memberToken ? { memberToken: parsed.data.memberToken } : {}),
      channel: parsed.data.channel,
      protocolMajor: parsed.data.protocolMajor,
      buildId: parsed.data.buildId,
      roles: parsed.data.roles,
      workspaces: parsed.data.workspaces.map((w) => ({
        workspaceId: asWorkspaceId(w.workspaceId),
        title: w.title,
        isolation: w.isolation,
        ...(w.topologyKind ? { topologyKind: w.topologyKind } : {}),
      })),
    });
    sendResult(res, r);
  }

  private async parseJsonBody(req: IncomingMessage, res: ServerResponse): Promise<unknown | undefined> {
    try {
      const buf = await readBodyBuffer(req);
      if (buf.length === 0) return {};
      return JSON.parse(buf.toString('utf8'));
    } catch (cause) {
      const status = (cause as { code?: string }).code === 'PAYLOAD_TOO_LARGE' ? 413 : 400;
      sendError(
        res,
        status,
        makeError('INVALID_COMMAND_PAYLOAD', cause instanceof Error ? cause.message : 'Invalid JSON body'),
      );
      return undefined;
    }
  }

  private async routeAuthenticatedApi(
    method: string,
    url: URL,
    path: string,
    req: IncomingMessage,
    res: ServerResponse,
    subject: AuthSubject,
  ): Promise<void> {
    if (!this.deps.auth.canAccessRoute(subject, method, path)) {
      sendError(res, 403, makeError('FORBIDDEN', '当前身份无权使用此接口'));
      return;
    }
    if (path === '/api/web-previews' && method === 'POST') {
      if (subject.kind !== 'admin' && subject.kind !== 'browser') {
        sendError(res, 403, makeError('FORBIDDEN', '无权预览网页'));
        return;
      }
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const origin = req.headers.origin ?? 'http://' + req.headers.host;
      const location =
        URL.canParse(origin) && /^https?:\/\//.test(origin)
          ? this.previews.register(body, new URL(origin).origin)
          : undefined;
      if (!location) {
        sendError(
          res,
          400,
          makeError('INVALID_COMMAND_PAYLOAD', '网页入口或文件路径无效，请检查重名文件和相对路径。'),
        );
        return;
      }
      sendJson(res, 200, { path: location });
      return;
    }
    if (path === '/api/portable' && method === 'POST') {
      if (subject.kind !== 'admin' && subject.kind !== 'browser') {
        sendError(res, 403, makeError('FORBIDDEN', '无权操作'));
        return;
      }
      try {
        const body = JSON.parse((await readBodyBuffer(req, 128 * 1024 * 1024)).toString('utf8'));
        sendJson(res, 200, await portable(this.deps, body));
      } catch (e) {
        sendError(
          res,
          400,
          makeError(
            'INVALID_COMMAND_PAYLOAD',
            e instanceof Error && e.name === 'Error' && !('code' in e)
              ? e.message
              : '规划文件无效或版本不兼容',
          ),
        );
      }
      return;
    }
    if (
      method !== 'GET' &&
      method !== 'DELETE' &&
      !path.endsWith('/canvas-summary') &&
      !path.endsWith('/canvas-details')
    ) {
      const target = /^\/api\/plans\/([^/]+)/.exec(path);
      if (
        target &&
        this.deps.engine.host.getPlan(asPlanId(decodeURIComponent(target[1]!)))?.importedMode === 'feedback'
      ) {
        sendError(res, 403, makeError('FORBIDDEN', '现场快照只读'));
        return;
      }
    }
    // 1. Auth
    if (method === 'POST' && path === '/api/auth/ticket') {
      if (subject.kind !== 'admin') {
        sendError(res, 403, makeError('FORBIDDEN', 'Only admin token may issue browser tickets'));
        return;
      }
      const ticket = this.deps.auth.issueBrowserTicket();
      sendJson(res, 200, { ticket });
      return;
    }

    if (method === 'POST' && path === '/api/auth/session') {
      if (subject.kind !== 'admin' && subject.kind !== 'browser') {
        sendError(
          res,
          403,
          makeError('FORBIDDEN', 'Only admin or browser session may establish a browser session'),
        );
        return;
      }
      const prevSid = this.deps.auth.extractCookieSessionId(req);
      if (prevSid) {
        this.deps.auth.revokeBrowserSession(prevSid);
      }
      const session = this.deps.auth.createBrowserSession();
      const payload = JSON.stringify({ ok: true, expiresAtMs: session.expiresAtMs });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(payload),
        'Cache-Control': 'no-store',
        'Set-Cookie': this.browserCookie(session.sid),
      });
      res.end(payload);
      return;
    }

    if (method === 'POST' && path === '/api/auth/logout') {
      const sid = this.deps.auth.extractCookieSessionId(req);
      if (sid) {
        this.deps.auth.revokeBrowserSession(sid);
      }
      const payload = JSON.stringify({ ok: true });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(payload),
        'Cache-Control': 'no-store',
        'Set-Cookie': this.browserCookie(''),
      });
      res.end(payload);
      return;
    }

    // 2. Command Dispatch (with 10-minute Idempotency-Key deduplication)
    if (method === 'POST' && path === '/api/commands') {
      const rawBuf = await readBodyBuffer(req).catch(() => null);
      if (!rawBuf) {
        sendError(res, 413, makeError('INVALID_COMMAND_PAYLOAD', 'Command payload exceeds limit'));
        return;
      }
      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(rawBuf.toString('utf8'));
      } catch {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', 'Invalid JSON body'));
        return;
      }
      const envCheck = commandEnvelopeSchema.safeParse(parsedBody);
      if (!envCheck.success) {
        sendError(
          res,
          400,
          makeError('INVALID_COMMAND_PAYLOAD', 'Expected { command }', envCheck.error.issues as never),
        );
        return;
      }
      const cmdCheck = dispatchCommandSchema.safeParse(envCheck.data.command);
      if (!cmdCheck.success) {
        sendError(
          res,
          400,
          makeError('INVALID_COMMAND_PAYLOAD', 'Unsupported command payload', cmdCheck.error.issues as never),
        );
        return;
      }
      const cmd = envCheck.data.command as AnyCommand;
      if (!this.deps.auth.canDispatchCommand(subject, cmd) || !this.isInAgentWorkspace(subject, cmd)) {
        sendError(res, 403, makeError('FORBIDDEN', `智能体无权执行「${cmd.type}」，或目标不在它的工作区内`));
        return;
      }
      if (
        cmd.type === 'plan.material_draft_resolve' &&
        subject.kind !== 'admin' &&
        subject.kind !== 'browser'
      ) {
        sendError(res, 403, makeError('FORBIDDEN', '非用户身份无权确认或忽略素材草稿'));
        return;
      }

      const idemKey = req.headers['idempotency-key'];
      const idemHeader = typeof idemKey === 'string' && idemKey.trim() ? idemKey.trim() : undefined;
      const result = idemHeader
        ? await this.receipts.run(
            subject.subjectId,
            idemHeader,
            cmd,
            (receipt) => this.deps.engine.host.dispatch(cmd, { receipt }),
            cmd.type === 'lease.land' || cmd.type === 'lease.continue_landing',
          )
        : await this.deps.engine.client.dispatch(cmd);
      const status = httpStatusFromResult(result);
      const respBody = result.ok
        ? ({ ack: result.value } satisfies { ack: DispatchAck })
        : { error: result.error };
      this.deps.onAuditLog({ kind: 'command', type: cmd.type, ok: result.ok, by: subject.subjectId });
      sendJson(res, status, respBody);
      return;
    }

    // 3. Domain Read APIs
    if (method === 'GET' && path === '/api/works') {
      const r = await this.deps.engine.client.listWorks();
      sendResult(res, r);
      return;
    }
    const workMatch = /^\/api\/works\/([^/]+)$/.exec(path);
    if (method === 'GET' && workMatch) {
      const r = await this.deps.engine.client.getWork(asWorkId(decodeURIComponent(workMatch[1]!)));
      sendResult(res, r);
      return;
    }
    if (method === 'DELETE' && workMatch) {
      if (subject.kind !== 'admin' && subject.kind !== 'browser') {
        sendError(res, 403, makeError('FORBIDDEN', '无权删除子规划任务'));
        return;
      }
      const wid = asWorkId(decodeURIComponent(workMatch[1]!));
      if (!this.deps.engine.client.deleteWork) {
        sendError(res, 501, makeError('INTERNAL_ERROR', 'deleteWork is not supported'));
        return;
      }
      const r = await this.deps.engine.client.deleteWork(wid);
      this.deps.onAuditLog({ kind: 'work.delete', workId: wid, ok: r.ok, by: subject.subjectId });
      sendResult(res, r);
      return;
    }

    if (method === 'GET' && path === '/api/runs') {
      sendResult(res, await this.deps.engine.client.listRuns());
      return;
    }
    const runMatch = /^\/api\/runs\/([^/]+)$/.exec(path);
    if (method === 'GET' && runMatch) {
      sendResult(res, await this.deps.engine.client.getRun(asRunId(decodeURIComponent(runMatch[1]!))));
      return;
    }
    if (method === 'DELETE' && runMatch) {
      if (subject.kind !== 'admin' && subject.kind !== 'browser') {
        sendError(res, 403, makeError('FORBIDDEN', '无权删除单聊会话'));
        return;
      }
      const rid = asRunId(decodeURIComponent(runMatch[1]!));
      if (!this.deps.engine.client.deleteRun) {
        sendError(res, 501, makeError('INTERNAL_ERROR', 'deleteRun is not supported'));
        return;
      }
      const r = await this.deps.engine.client.deleteRun(rid);
      this.deps.onAuditLog({ kind: 'run.delete', runId: rid, ok: r.ok, by: subject.subjectId });
      sendResult(res, r);
      return;
    }

    if (method === 'GET' && path === '/api/leases') {
      const r = await this.deps.engine.client.listLeases();
      if (!r.ok) {
        sendResult(res, r);
        return;
      }
      const enriched = await Promise.all(
        r.value.map(async (item) => {
          if (item.status !== 'mounted' && item.status !== 'blocked' && item.status !== 'conflict') {
            return item;
          }
          const metrics = await this.deps.workspaceOps.getBranchMetrics({
            leaseId: item.id,
            workspaceId: item.workspaceId,
            ...(item.branchName ? { branchName: item.branchName } : {}),
            ...(item.targetBranch ? { targetBranch: item.targetBranch } : {}),
            ...(item.effectiveCwd ? { worktreePath: item.effectiveCwd } : {}),
          });
          return metrics ? { ...item, ...metrics } : item;
        }),
      );
      sendJson(res, 200, enriched);
      return;
    }
    const leaseMatch = /^\/api\/leases\/([^/]+)$/.exec(path);
    if (method === 'GET' && leaseMatch) {
      const lRes = await this.deps.engine.client.getLease(asLeaseId(decodeURIComponent(leaseMatch[1]!)));
      if (!lRes.ok) {
        sendResult(res, lRes);
        return;
      }
      const lState = lRes.value;
      if (lState.status === 'mounted' || lState.status === 'blocked' || lState.status === 'conflict') {
        const metrics = await this.deps.workspaceOps.getBranchMetrics({
          leaseId: lState.id,
          workspaceId: lState.workspaceId,
          ...(lState.branchName ? { branchName: lState.branchName } : {}),
          ...(lState.targetBranch ? { targetBranch: lState.targetBranch } : {}),
          ...(lState.mount?.effectiveCwd ? { worktreePath: lState.mount.effectiveCwd } : {}),
        });
        if (metrics) {
          sendJson(res, 200, { ...lState, ...metrics });
          return;
        }
      }
      sendJson(res, 200, lState);
      return;
    }

    if (method === 'GET' && path === '/api/plans') {
      sendResult(res, await this.deps.engine.client.listPlans());
      return;
    }
    const deletion = /^\/api\/plans\/([^/]+)\/completed-delete-preview\/([^/]+)$/.exec(path);
    if (method === 'GET' && deletion) {
      sendResult(
        res,
        await this.deps.engine.client.previewCompletedNodeDelete(
          asPlanId(decodeURIComponent(deletion[1]!)),
          asPlanNodeId(decodeURIComponent(deletion[2]!)),
        ),
      );
      return;
    }
    const redraft = /^\/api\/plans\/([^/]+)\/redraft-preview\/([^/]+)$/.exec(path);
    if (method === 'GET' && redraft) {
      sendResult(
        res,
        await this.deps.engine.client.previewPlanRedraft(
          asPlanId(decodeURIComponent(redraft[1]!)),
          asPlanNodeId(decodeURIComponent(redraft[2]!)),
        ),
      );
      return;
    }
    const planMatch = /^\/api\/plans\/([^/]+)$/.exec(path);
    if (method === 'GET' && planMatch) {
      sendResult(res, await this.deps.engine.client.getPlan(decodeURIComponent(planMatch[1]!) as never));
      return;
    }
    if (method === 'DELETE' && planMatch) {
      if (subject.kind !== 'admin' && subject.kind !== 'browser') {
        sendError(res, 403, makeError('FORBIDDEN', '无权删除工作规划图'));
        return;
      }
      const pid = asPlanId(decodeURIComponent(planMatch[1]!));
      if (!this.deps.engine.client.deletePlan) {
        sendError(res, 501, makeError('INTERNAL_ERROR', 'deletePlan is not supported'));
        return;
      }
      let release: import('@nan-studio/protocol').PlanDeleteReview | undefined;
      try {
        const body = await readBodyBuffer(req, 1024 * 1024);
        if (body.length) {
          const parsed: unknown = JSON.parse(body.toString('utf8'));
          if (
            !parsed ||
            typeof parsed !== 'object' ||
            !('release' in parsed) ||
            !isPlanDeleteReview(parsed.release) ||
            parsed.release.planId !== pid
          )
            throw new Error();
          release = parsed.release;
        }
      } catch {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', '分支释放确认无效，请重新核对'));
        return;
      }
      const r = await this.deps.engine.client.deletePlan(pid, release);
      if (r.ok) {
        this.deps.planCanvasSidecars.delete(pid);
        dropPortable(this.deps, pid);
      }
      this.deps.onAuditLog({ kind: 'plan.delete', planId: pid, ok: r.ok, by: subject.subjectId });
      sendResult(res, r);
      return;
    }

    const canvasQuery = /^\/api\/plans\/([^/]+)\/canvas-(display|summary|details)$/.exec(path);
    if (
      canvasQuery &&
      (canvasQuery[2] === 'display' ? method === 'GET' || method === 'PUT' : method === 'POST')
    ) {
      if (subject.kind !== 'admin' && subject.kind !== 'browser') {
        sendError(res, 403, makeError('FORBIDDEN', '无权读取规划画布'));
        return;
      }
      let id: string;
      try {
        id = decodeURIComponent(canvasQuery[1]!);
      } catch {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', '规划标识无效'));
        return;
      }
      const pid = asPlanId(id);
      const body = method === 'GET' ? null : await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const host = this.deps.engine.host;
      const plan = host.getPlan(pid);
      if (!plan) {
        sendError(res, 404, makeError('PLAN_NOT_FOUND', '规划不存在'));
        return;
      }
      const read = this.deps.planCanvasSidecars.readWithRevision(pid);
      if (!read.ok) {
        sendResult(res, read);
        return;
      }
      const snapshot = read.value;
      if (method === 'GET') {
        const display = canvasDisplay(snapshot);
        if ((this.deps.snapshot || plan.importedMode === 'feedback') && display.state.groups) {
          const ids = canvasMemberIds(plan);
          const groups = display.state.groups.filter((g) => g.members.every((m) => ids.has(m.nodeId)));
          sendJson(res, 200, { ...display, state: { ...display.state, groups } });
          return;
        }
        sendJson(res, 200, display);
        return;
      }
      const invalid = () => sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', '画布请求参数无效'));
      if (method === 'PUT') {
        const parsed = canvasDisplayWriteSchema.safeParse(body);
        if (!parsed.success) return invalid();
        const merged = mergeCanvasDisplay(snapshot, parsed.data);
        if (!merged.ok) {
          sendResult(res, merged);
          return;
        }
        const eligible = canvasMemberIds(plan);
        if (merged.value.groups?.some((g) => g.members.some((m) => !eligible.has(m.nodeId))))
          return invalid();
        const saved = this.deps.planCanvasSidecars.writeChecked(pid, merged.value, parsed.data.revision);
        this.deps.onAuditLog({
          kind: 'plan.canvas_sidecar.save',
          planId: pid,
          ok: saved.ok,
          by: subject.subjectId,
        });
        if (!saved.ok) {
          sendResult(res, saved);
          return;
        }
        sendJson(res, 200, canvasDisplay(saved.value));
        return;
      }
      if (canvasQuery[2] === 'summary') {
        const parsed = canvasScopeSchema.safeParse(body);
        if (!parsed.success) return invalid();
        sendResult(
          res,
          canvasSummary(plan, snapshot, parsed.data, (w) => host.getWork(w)),
        );
        return;
      }
      const parsed = canvasDetailQuerySchema.safeParse(body);
      if (!parsed.success) return invalid();
      sendResult(
        res,
        canvasDetails(plan, snapshot, parsed.data, (w) => host.getWork(w)),
      );
      return;
    }

    const planCanvasSidecarMatch = /^\/api\/plans\/([^/]+)\/canvas-sidecar$/.exec(path);
    if (planCanvasSidecarMatch && (method === 'GET' || method === 'PUT')) {
      let rawPlanId: string;
      try {
        rawPlanId = decodeURIComponent(planCanvasSidecarMatch[1]!);
      } catch {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', 'Invalid planId encoding'));
        return;
      }
      if (!rawPlanId) {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', 'Missing planId'));
        return;
      }
      const pid = asPlanId(rawPlanId);
      if (method === 'GET') {
        const planRes = await this.deps.engine.client.getPlan(pid);
        if (!planRes.ok) {
          sendResult(res, planRes);
          return;
        }
        const readRes = this.deps.planCanvasSidecars.readWithRevision(pid);
        if (!readRes.ok) {
          sendResult(res, readRes);
          return;
        }
        const state = readRes.value.state;
        const ids = canvasMemberIds(planRes.value);
        const payload = JSON.stringify(
          this.deps.snapshot && state.groups
            ? { ...state, groups: state.groups.filter((g) => g.members.every((m) => ids.has(m.nodeId))) }
            : state,
        );
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(payload),
          'Cache-Control': 'no-store',
          'X-Sidecar-Revision': String(readRes.value.revision),
        });
        res.end(payload);
        return;
      }
      if (subject.kind !== 'admin' && subject.kind !== 'browser') {
        sendError(res, 403, makeError('FORBIDDEN', '无权保存规划画布侧车状态'));
        return;
      }
      const rawExpectedRev = req.headers['x-expected-sidecar-revision'];
      let expectedRevision: number | undefined;
      if (rawExpectedRev !== undefined) {
        const revStr = Array.isArray(rawExpectedRev) ? rawExpectedRev[0] : rawExpectedRev;
        if (!revStr || !/^\d+$/.test(revStr.trim())) {
          sendError(
            res,
            400,
            makeError('INVALID_COMMAND_PAYLOAD', 'Invalid X-Expected-Sidecar-Revision header'),
          );
          return;
        }
        expectedRevision = Number(revStr.trim());
      }
      const planRes = await this.deps.engine.client.getPlan(pid);
      if (!planRes.ok) {
        sendResult(res, planRes);
        return;
      }
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = planCanvasSidecarStateSchema.safeParse(body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          makeError(
            'INVALID_COMMAND_PAYLOAD',
            'Invalid plan canvas sidecar payload',
            parsed.error.issues as never,
          ),
        );
        return;
      }
      if (parsed.data.groups?.length) {
        const eligible = canvasMemberIds(planRes.value);
        if (
          parsed.data.groups.some((group) => group.members.some((member) => !eligible.has(member.nodeId)))
        ) {
          sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', '分组成员必须是当前规划的非根节点'));
          return;
        }
      }
      const writeRes = this.deps.planCanvasSidecars.writeChecked(pid, parsed.data, expectedRevision);
      this.deps.onAuditLog({
        kind: 'plan.canvas_sidecar.save',
        planId: pid,
        ok: writeRes.ok,
        by: subject.subjectId,
      });
      if (writeRes.ok) {
        const payload = JSON.stringify(writeRes.value.state);
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(payload),
          'Cache-Control': 'no-store',
          'X-Sidecar-Revision': String(writeRes.value.revision),
        });
        res.end(payload);
        return;
      }
      sendResult(res, writeRes);
      return;
    }

    const materialRef = /^\/api\/plans\/([^/]+)\/materials\/reference\/([a-f0-9]{64})$/.exec(path);
    if (materialRef && method === 'POST') {
      if (subject.kind !== 'admin' && subject.kind !== 'browser') {
        sendError(res, 403, makeError('FORBIDDEN', '无权读取素材'));
        return;
      }
      let planId: string;
      try {
        planId = decodeURIComponent(materialRef[1]!);
      } catch {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', '规划标识编码无效'));
        return;
      }
      const plan = await this.deps.engine.client.getPlan(asPlanId(planId));
      if (!plan.ok) {
        sendResult(res, plan);
        return;
      }
      const hash = materialRef[2]!;
      if (!(await this.deps.blobs.get(hash))) {
        sendError(res, 404, makeError('BLOB_NOT_FOUND', '找不到素材原文'));
        return;
      }
      sendJson(res, 200, { path: join(this.deps.runtimeDir, 'blobs', hash.slice(0, 2), hash) });
      return;
    }
    const extractMaterialMatch = /^\/api\/plans\/([^/]+)\/materials\/extract$/.exec(path);
    if (extractMaterialMatch && method === 'POST') {
      let rawPlanId: string;
      try {
        rawPlanId = decodeURIComponent(extractMaterialMatch[1]!);
      } catch {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', 'Invalid planId encoding'));
        return;
      }
      if (!rawPlanId) {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', 'Missing planId'));
        return;
      }
      if (subject.kind !== 'admin' && subject.kind !== 'browser') {
        sendError(res, 403, makeError('FORBIDDEN', '无权摘取画布素材'));
        return;
      }
      const pid = asPlanId(rawPlanId);
      const planRes = await this.deps.engine.client.getPlan(pid);
      if (!planRes.ok) {
        sendResult(res, planRes);
        return;
      }
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = extractMaterialRequestSchema.safeParse(body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          makeError(
            'INVALID_COMMAND_PAYLOAD',
            'Invalid material extraction payload',
            parsed.error.issues as never,
          ),
        );
        return;
      }
      const extractRes = await this.materialExtractor.extract(parsed.data);
      this.deps.onAuditLog({
        kind: 'plan.material.extract',
        planId: pid,
        sourceKind: parsed.data.kind,
        ok: extractRes.ok,
        by: subject.subjectId,
      });
      sendResult(res, extractRes);
      return;
    }

    if (method === 'GET' && path === '/api/inbox') {
      sendResult(res, await this.deps.engine.client.getInbox());
      return;
    }

    if (method === 'GET' && path === '/api/locks') {
      sendJson(res, 200, this.deps.engine.host.getLocks());
      return;
    }

    if (method === 'POST' && path === '/api/locks/acquire') {
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = externalLockAcquireBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          makeError('INVALID_COMMAND_PAYLOAD', parsed.error.issues[0]?.message ?? 'Invalid payload'),
        );
        return;
      }
      const result = await this.deps.engine.host.acquireExternalLock({
        lockId: parsed.data.lockId,
        ...(parsed.data.workspaceId ? { workspaceId: asWorkspaceId(parsed.data.workspaceId) } : {}),
        ...(parsed.data.label !== undefined ? { label: parsed.data.label } : {}),
        ...(parsed.data.pid !== undefined ? { pid: parsed.data.pid } : {}),
        ...(parsed.data.ttlMs !== undefined ? { ttlMs: parsed.data.ttlMs } : {}),
        ...(parsed.data.wait !== undefined ? { wait: parsed.data.wait } : {}),
        ...(parsed.data.waitTimeoutMs !== undefined ? { waitTimeoutMs: parsed.data.waitTimeoutMs } : {}),
        ...(parsed.data.leaseToken !== undefined ? { leaseToken: parsed.data.leaseToken } : {}),
      });
      sendJson(res, 200, result);
      return;
    }

    if (method === 'POST' && path === '/api/locks/heartbeat') {
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = externalLockHeartbeatBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          makeError('INVALID_COMMAND_PAYLOAD', parsed.error.issues[0]?.message ?? 'Invalid payload'),
        );
        return;
      }
      const hb = this.deps.engine.host.heartbeatExternalLock({
        bucket: asLockBucketId(parsed.data.bucket),
        leaseToken: parsed.data.leaseToken,
        ...(parsed.data.ttlMs !== undefined ? { ttlMs: parsed.data.ttlMs } : {}),
      });
      if (!hb.ok) {
        sendError(res, 404, makeError('INVALID_STATE_TRANSITION', 'Lock lease not found or expired'));
        return;
      }
      sendJson(res, 200, hb);
      return;
    }

    if (method === 'POST' && path === '/api/locks/release') {
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = externalLockReleaseBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          makeError('INVALID_COMMAND_PAYLOAD', parsed.error.issues[0]?.message ?? 'Invalid payload'),
        );
        return;
      }
      const rel = this.deps.engine.host.releaseExternalLock({
        ...(parsed.data.bucket ? { bucket: asLockBucketId(parsed.data.bucket) } : {}),
        leaseToken: parsed.data.leaseToken,
      });
      sendJson(res, 200, rel);
      return;
    }

    if (method === 'POST' && path === '/api/locks/force-release') {
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = forceReleaseLockBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          makeError('INVALID_COMMAND_PAYLOAD', parsed.error.issues[0]?.message ?? 'Invalid payload'),
        );
        return;
      }
      const rel = this.deps.engine.host.forceReleaseLock({
        bucket: asLockBucketId(parsed.data.bucket),
        ownerKey: parsed.data.ownerKey,
        ...(parsed.data.expectedGeneration !== undefined
          ? { expectedGeneration: parsed.data.expectedGeneration }
          : {}),
      });
      if (!rel.ok) {
        sendError(res, 409, rel.error);
        return;
      }
      this.deps.onAuditLog({
        kind: 'locks.force_release',
        bucket: parsed.data.bucket,
        ownerKey: parsed.data.ownerKey,
        by: subject.subjectId,
      });
      sendJson(res, 200, rel.value);
      return;
    }

    if (method === 'GET' && (path === '/api/usage/quota/agy' || path === '/api/usage/quota/codex')) {
      res.setHeader('Cache-Control', 'no-store');
      sendJson(
        res,
        200,
        await this.deps.cliManager.getSubscriptionQuota(path.endsWith('/agy') ? 'agy' : 'codex'),
      );
      return;
    }

    if (method === 'GET' && path === '/api/usage/stats') {
      const VALID_ENGINES = new Set<EngineId>(['agy', 'cursor', 'codebuddy', 'codex', 'native']);
      const VALID_ORIGINS = new Set<RunOrigin['kind']>(['chat', 'work', 'lease', 'assistant']);
      const workspaceIdRaw = url.searchParams.get('workspaceId')?.trim();
      const engineRaw = url.searchParams.get('engine')?.trim();
      const originRaw = url.searchParams.get('originKind')?.trim();
      const sinceRaw = url.searchParams.get('sinceMs')?.trim();
      const untilRaw = url.searchParams.get('untilMs')?.trim();

      if (engineRaw && !VALID_ENGINES.has(engineRaw as EngineId)) {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', `Invalid engine filter "${engineRaw}"`));
        return;
      }
      if (originRaw && !VALID_ORIGINS.has(originRaw as RunOrigin['kind'])) {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', `Invalid originKind filter "${originRaw}"`));
        return;
      }
      let sinceMs: number | undefined;
      if (sinceRaw) {
        sinceMs = Number(sinceRaw);
        if (!Number.isFinite(sinceMs)) {
          sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', `Invalid sinceMs "${sinceRaw}"`));
          return;
        }
      }
      let untilMs: number | undefined;
      if (untilRaw) {
        untilMs = Number(untilRaw);
        if (!Number.isFinite(untilMs)) {
          sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', `Invalid untilMs "${untilRaw}"`));
          return;
        }
      }

      const query: UsageStatsQuery = {
        ...(workspaceIdRaw ? { workspaceId: asWorkspaceId(workspaceIdRaw) } : {}),
        ...(engineRaw ? { engine: engineRaw as EngineId } : {}),
        ...(originRaw ? { originKind: originRaw as RunOrigin['kind'] } : {}),
        ...(sinceMs !== undefined ? { sinceMs } : {}),
        ...(untilMs !== undefined ? { untilMs } : {}),
      };
      sendResult(res, await this.deps.engine.client.getUsageStats(query));
      return;
    }

    const streamEventsMatch = /^\/api\/streams\/([^/]+)\/events$/.exec(path);
    if (method === 'GET' && streamEventsMatch) {
      const sid = asStreamId(decodeURIComponent(streamEventsMatch[1]!));
      const afterSeq = Number(url.searchParams.get('afterSeq') ?? '0');
      sendResult(res, await this.deps.engine.client.getStreamEvents(sid as StreamId, afterSeq));
      return;
    }

    const transcriptMatch = /^\/api\/turns\/([^/]+)\/transcript$/.exec(path);
    if (method === 'GET' && transcriptMatch) {
      const tid = asTurnId(decodeURIComponent(transcriptMatch[1]!));
      sendResult(
        res,
        await readLocalTranscript(this.deps.engine, this.deps.blobs, this.deps.streamStore, tid as TurnId),
      );
      return;
    }

    // 4. Blobs
    if (method === 'POST' && path === '/api/blobs') {
      const bytes = await readBodyBuffer(req, IMAGE_LIMITS.MAX_BYTES_PER_IMAGE).catch(() => null);
      if (!bytes) {
        sendError(res, 413, makeError('INVALID_COMMAND_PAYLOAD', 'Blob exceeds 20MB limit'));
        return;
      }
      const mimeHeader = req.headers['content-type'];
      const mime =
        typeof mimeHeader === 'string' && mimeHeader.trim()
          ? mimeHeader.split(';')[0]!.trim()
          : 'application/octet-stream';
      const ref = await this.deps.blobs.put(new Uint8Array(bytes), mime);
      sendJson(res, 201, ref);
      return;
    }

    const blobMatch = /^\/api\/blobs\/([a-f0-9]{16,128})$/i.exec(path);
    if (method === 'GET' && blobMatch) {
      const sha = blobMatch[1]!.toLowerCase();
      if (url.searchParams.get('availability') === '1') {
        sendJson(res, 200, this.deps.blobs.has(sha));
        return;
      }
      const bytes = await this.deps.blobs.get(sha);
      if (!bytes) {
        sendError(res, 404, makeError('BLOB_NOT_FOUND', `Blob ${sha} not found`));
        return;
      }
      const queryMime = url.searchParams.get('mime');
      const mime = queryMime || sniffBlobMime(bytes);
      res.writeHead(200, {
        ...blobHeaders(mime),
        'Content-Length': bytes.byteLength,
        'Cache-Control': 'private, max-age=31536000, immutable',
      });
      res.end(bytes);
      return;
    }

    // 5. Two-Stage Review & Diff
    const workDiffMatch = /^\/api\/works\/([^/]+)\/diff(?:\/summary)?$/.exec(path);
    if (method === 'GET' && workDiffMatch) {
      const wid = asWorkId(decodeURIComponent(workDiffMatch[1]!));
      const wRes = await this.deps.engine.client.getWork(wid as WorkId);
      if (!wRes.ok) {
        sendResult(res, wRes);
        return;
      }
      const leaseId = url.searchParams.get('leaseId') ?? undefined;
      const leaseRes = leaseId ? await this.deps.engine.client.getLease(asLeaseId(leaseId)) : undefined;
      const relPath = url.searchParams.get('relPath') ?? undefined;
      const r = await this.deps.review.getWorkDiffSummary({
        work: wRes.value,
        ...(leaseRes?.ok ? { lease: leaseRes.value } : {}),
        ...(relPath ? { relPath } : {}),
      });
      sendResult(res, r);
      return;
    }

    const workDiffFileMatch = /^\/api\/works\/([^/]+)\/diff\/file$/.exec(path);
    if (method === 'GET' && workDiffFileMatch) {
      const wid = asWorkId(decodeURIComponent(workDiffFileMatch[1]!));
      const filePath = url.searchParams.get('path');
      if (!filePath) {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', 'Missing ?path query parameter'));
        return;
      }
      const wRes = await this.deps.engine.client.getWork(wid as WorkId);
      if (!wRes.ok) {
        sendResult(res, wRes);
        return;
      }
      const leaseId = url.searchParams.get('leaseId') ?? undefined;
      const leaseRes = leaseId ? await this.deps.engine.client.getLease(asLeaseId(leaseId)) : undefined;
      const relPath = url.searchParams.get('relPath') ?? undefined;
      const r = await this.deps.review.getWorkDiffFile({
        work: wRes.value,
        path: filePath,
        ...(leaseRes?.ok ? { lease: leaseRes.value } : {}),
        ...(relPath ? { relPath } : {}),
      });
      sendResult(res, r);
      return;
    }

    const leaseDiffMatch = /^\/api\/leases\/([^/]+)\/diff(?:\/summary)?$/.exec(path);
    if (method === 'GET' && leaseDiffMatch) {
      const lid = asLeaseId(decodeURIComponent(leaseDiffMatch[1]!));
      const lRes = await this.deps.engine.client.getLease(lid);
      if (!lRes.ok) {
        sendResult(res, lRes);
        return;
      }
      const relPath = url.searchParams.get('relPath') ?? undefined;
      sendResult(res, await this.deps.review.getLeaseDiffSummary(lRes.value, relPath));
      return;
    }

    const leaseDiffFileMatch = /^\/api\/leases\/([^/]+)\/diff\/file$/.exec(path);
    if (method === 'GET' && leaseDiffFileMatch) {
      const lid = asLeaseId(decodeURIComponent(leaseDiffFileMatch[1]!));
      const filePath = url.searchParams.get('path');
      if (!filePath) {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', 'Missing ?path query parameter'));
        return;
      }
      const lRes = await this.deps.engine.client.getLease(lid);
      if (!lRes.ok) {
        sendResult(res, lRes);
        return;
      }
      const relPath = url.searchParams.get('relPath') ?? undefined;
      sendResult(res, await this.deps.review.getLeaseDiffFile(lRes.value, filePath, relPath));
      return;
    }

    if (method === 'POST' && path === '/api/diff/summary') {
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = diffQuerySchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', '差异查询参数无效'));
        return;
      }
      const { pathspec, workspaceId, ...sides } = parsed.data;
      const q: DiffQuery = {
        ...sides,
        workspaceId: asWorkspaceId(workspaceId),
        ...(pathspec ? { pathspec } : {}),
      };
      const root = this.deps.configManager.getSnapshot().workspacesById.get(q.workspaceId)?.rootPath;
      const known = new Set(
        [
          root,
          ...this.deps.engine.host.listLeases().map((l) => l.workspaceId === q.workspaceId && l.effectiveCwd),
        ]
          .filter((p): p is string => Boolean(p))
          .map((p) => resolve(p)),
      );
      if ([q.left, q.right].some((s) => s.kind === 'worktree' && !known.has(resolve(s.cwd)))) {
        sendError(res, 403, makeError('FORBIDDEN', '只能比较该工作区或其工作树内的内容'));
        return;
      }
      sendResult(res, await this.deps.workspaceOps.diffSummary(q));
      return;
    }

    const decisionChainMatch = /^\/api\/works\/([^/]+)\/decision-chain$/.exec(path);
    if (method === 'GET' && decisionChainMatch) {
      const wid = asWorkId(decodeURIComponent(decisionChainMatch[1]!));
      const events = await this.deps.eventStore.read(asStreamId(`work:${wid}`), 0);
      sendJson(res, 200, this.deps.review.getDecisionChain(events));
      return;
    }

    // 6. Config APIs
    if (method === 'GET' && (path === '/api/config' || path === '/api/config/snapshot')) {
      const id = url.searchParams.get('workspaceId')?.trim();
      const workspaceId = id ? asWorkspaceId(id) : undefined;
      if (workspaceId && !this.deps.configManager.getSnapshot().workspacesById.has(workspaceId)) {
        sendError(res, 404, makeError('WORKSPACE_NOT_FOUND', '找不到画布所属工作区'));
        return;
      }
      const scope = this.deps.configManager.getSnapshot(workspaceId);
      await this.deps.engines.prepareModelCatalogs({ settings: scope.settings, agents: scope.agents });
      const snapshot = this.toPublicConfigSnapshot(workspaceId);
      const operator = subject.kind === 'admin' || subject.kind === 'browser';
      sendJson(res, 200, operator ? snapshot : hideMcpSecrets(snapshot));
      return;
    }

    const configValidateMatch = /^\/api\/config(?:\/([^/]+))?\/validate$/.exec(path);
    if (method === 'POST' && configValidateMatch) {
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = validateConfigBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, makeError('CONFIG_INVALID', 'Invalid validate body'));
        return;
      }
      const rawKind = configValidateMatch[1];
      let validKind: ConfigKind | undefined;
      if (rawKind !== undefined) {
        const kp = configKindSchema.safeParse(rawKind);
        if (!kp.success) {
          sendError(res, 400, makeError('CONFIG_INVALID', 'Invalid config kind'));
          return;
        }
        validKind = kp.data;
      }
      sendJson(res, 200, this.deps.configManager.validateConfigContent(validKind, parsed.data.content));
      return;
    }

    const configItemMatch = /^\/api\/config\/([^/]+)\/(.+)$/.exec(path);
    if (configItemMatch && (method === 'PUT' || method === 'DELETE')) {
      const kindParse = configKindSchema.safeParse(configItemMatch[1]);
      if (!kindParse.success) {
        sendError(res, 400, makeError('CONFIG_INVALID', 'Invalid config kind'));
        return;
      }
      const kind = kindParse.data;
      const id = decodeURIComponent(configItemMatch[2]!);
      const workspace = url.searchParams.get('workspaceId');
      const scope = workspace === null ? {} : { workspaceId: asWorkspaceId(workspace.trim()) };
      if (!this.deps.auth.canWriteConfig(subject, kind)) {
        sendError(res, 403, makeError('FORBIDDEN', `No write scope for config kind "${kind}"`));
        return;
      }
      const rawIfMatch =
        typeof req.headers['if-match'] === 'string' ? req.headers['if-match'].trim() : undefined;
      const ifNoneMatch =
        typeof req.headers['if-none-match'] === 'string' ? req.headers['if-none-match'].trim() : undefined;
      if (ifNoneMatch === '*' && rawIfMatch !== undefined && rawIfMatch !== CONFIG_IF_MATCH_ABSENT) {
        sendError(res, 400, makeError('CONFIG_INVALID', 'Conflicting If-Match and If-None-Match headers'));
        return;
      }
      const ifMatch = ifNoneMatch === '*' ? CONFIG_IF_MATCH_ABSENT : rawIfMatch;
      if (method === 'PUT') {
        const body = await this.parseJsonBody(req, res);
        if (body === undefined) return;
        const parsed = putConfigBodySchema.safeParse(body);
        if (!parsed.success) {
          sendError(res, 400, makeError('CONFIG_INVALID', 'Invalid config body'));
          return;
        }
        if (kind === 'workspaces') {
          let nextDoc: { workspaces?: readonly WorkspaceConfig[] } | undefined;
          try {
            nextDoc = JSON.parse(parsed.data.content) as { workspaces?: readonly WorkspaceConfig[] };
          } catch {
            sendError(res, 400, makeError('CONFIG_INVALID', '工作区配置 JSON 格式无效'));
            return;
          }
          const snap = this.deps.configManager.getSnapshot();
          const globalLocks = snap.settings.globalResourceLocks ?? [];
          const prevById = new Map(snap.workspaces.map((w) => [w.id, w]));
          const allLeases = this.deps.engine.host.listLeases();
          for (const ws of nextDoc.workspaces ?? []) {
            if (!ws || typeof ws !== 'object' || !ws.id) continue;
            const lockErrors = validateWorkspaceLocksConfig(ws, globalLocks);
            if (lockErrors.length > 0) {
              sendError(res, 400, makeError('CONFIG_INVALID', lockErrors.join('；')));
              return;
            }
            const prevWs = prevById.get(ws.id);
            if (prevWs?.isolation === 'worktree' && ws.isolation !== 'worktree') {
              const activeForWs = allLeases.filter((l) => l.workspaceId === ws.id && l.status !== 'released');
              if (activeForWs.length > 0) {
                const detail = activeForWs.map((l) => `${l.branchName ?? l.id} (${l.status})`).join('、');
                sendError(
                  res,
                  409,
                  makeError(
                    'ISOLATION_SWITCH_BLOCKED',
                    `工作区「${ws.id}」仍有 ${activeForWs.length} 个未释放的工作树租约，请先合回或放弃后再关闭 Git 独立工作树：${detail}`,
                    {
                      blockingLeases: activeForWs.map((l) => ({
                        leaseId: l.id,
                        branchName: l.branchName ?? null,
                        status: l.status,
                        ownerKind: l.owner.kind,
                      })),
                    },
                  ),
                );
                return;
              }
            }
            if (prevWs?.isolation !== 'worktree' && ws.isolation === 'worktree') {
              const topoRes = await this.deps.workspaceOps.probeTopology(ws.id);
              if (topoRes.ok && topoRes.value.kind === 'non_git') {
                sendError(
                  res,
                  400,
                  makeError(
                    'ISOLATION_SWITCH_BLOCKED',
                    `工作区「${ws.id}」不是有效 Git 仓库，无法开启 Git 独立工作树`,
                  ),
                );
                return;
              }
            }
          }
        }
        if (kind === 'agents' || kind === 'settings')
          await this.deps.engines.prepareModelCatalogs({
            settings: this.deps.configManager.getSnapshot().settings,
            kind,
            content: parsed.data.content,
          });
        const putRes = this.deps.configManager.putConfig({
          kind,
          id,
          ...scope,
          content: parsed.data.content,
          ...(parsed.data.encoding ? { encoding: parsed.data.encoding } : {}),
          ...(ifMatch !== undefined ? { ifMatch } : {}),
          ...(parsed.data.layer ? { layer: parsed.data.layer } : {}),
          by: subject.subjectId,
        });
        sendResult(res, putRes);
        return;
      }
      const rawLayer = url.searchParams.get('layer');
      const delLayer = rawLayer === 'global' || rawLayer === 'workspace' ? rawLayer : undefined;
      const delRes = this.deps.configManager.deleteConfig({
        ...scope,
        kind,
        id,
        ...(ifMatch !== undefined ? { ifMatch } : {}),
        ...(delLayer ? { layer: delLayer } : {}),
        by: subject.subjectId,
      });
      sendResult(res, delRes);
      return;
    }

    if (method === 'POST' && path === '/api/workspaces/mcp') {
      if (
        !this.deps.auth.canWriteConfig(subject, 'workspaces') ||
        !this.deps.auth.canWriteConfig(subject, 'assets')
      ) {
        sendError(res, 403, makeError('FORBIDDEN', '无权管理工作区 MCP'));
        return;
      }
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = workspaceMcpSchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', '无效的 MCP 请求'));
        return;
      }
      const ws = this.resolveCliSyncWorkspacePath(
        this.deps.configManager.getSnapshot(),
        'workspace',
        parsed.data.workspaceId,
      );
      if (!ws.ok || !ws.value) {
        sendError(res, 400, makeError('WORKSPACE_NOT_FOUND', '工作区不存在'));
        return;
      }
      try {
        res.setHeader('Cache-Control', 'no-store');
        sendJson(res, 200, await workspaceMcp(ws.value, parsed.data));
      } catch (e) {
        sendError(
          res,
          400,
          makeError(
            'INVALID_COMMAND_PAYLOAD',
            e instanceof Error && e.name === 'McpError' ? e.message : '无法处理配置，请检查文件格式及权限',
          ),
        );
      }
      return;
    }
    if (method === 'POST' && path === '/api/assets/cli/inspect') {
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = cliAssetInspectBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', 'Invalid CLI inspect body'));
        return;
      }
      const snap = this.deps.configManager.getSnapshot();
      const wsPath = this.resolveCliSyncWorkspacePath(snap, parsed.data.scope, parsed.data.workspaceId);
      if (!wsPath.ok) {
        sendError(res, 400, wsPath.error);
        return;
      }
      const items = this.filterAssetsByKeys(snap.assets, parsed.data.keys);
      const statuses: readonly CliAssetEngineStatus[] = inspectCliAssetSync(
        items,
        parsed.data.scope,
        wsPath.value,
      );
      sendJson(res, 200, { statuses });
      return;
    }

    if (method === 'POST' && path === '/api/assets/cli/preview') {
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = cliAssetPreviewBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', 'Invalid CLI preview body'));
        return;
      }
      const snap = this.deps.configManager.getSnapshot();
      const wsPath = this.resolveCliSyncWorkspacePath(snap, parsed.data.scope, parsed.data.workspaceId);
      if (!wsPath.ok) {
        sendError(res, 400, wsPath.error);
        return;
      }
      const items = this.filterAssetsByKeys(snap.assets, parsed.data.keys);
      const preview: CliAssetSyncPreviewResult = previewCliAssetSync(
        items,
        parsed.data.engines,
        parsed.data.scope,
        wsPath.value,
      );
      sendJson(res, 200, preview);
      return;
    }

    if (method === 'POST' && path === '/api/assets/cli/apply') {
      if (!this.deps.auth.canWriteConfig(subject, 'assets')) {
        sendError(res, 403, makeError('FORBIDDEN', 'No write scope for config kind "assets"'));
        return;
      }
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = cliAssetPreviewBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', 'Invalid CLI apply body'));
        return;
      }
      const snap = this.deps.configManager.getSnapshot();
      const wsPath = this.resolveCliSyncWorkspacePath(snap, parsed.data.scope, parsed.data.workspaceId);
      if (!wsPath.ok) {
        sendError(res, 400, wsPath.error);
        return;
      }
      const items = this.filterAssetsByKeys(snap.assets, parsed.data.keys);
      const applied: CliAssetSyncApplyResult = applyCliAssetSync(
        items,
        parsed.data.engines,
        parsed.data.scope,
        wsPath.value,
      );
      sendJson(res, 200, applied);
      return;
    }

    if (method === 'POST' && path === '/api/assets/cli/scan') {
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = cliAssetScanBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', 'Invalid CLI scan body'));
        return;
      }
      const snap = this.deps.configManager.getSnapshot();
      const wsPath = this.resolveCliSyncWorkspacePath(snap, parsed.data.scope, parsed.data.workspaceId);
      if (!wsPath.ok) {
        sendError(res, 400, wsPath.error);
        return;
      }
      const existing = parsed.data.targetLayer
        ? (snap.assetLayers?.[parsed.data.targetLayer] ?? [])
        : snap.assets;
      const discovered: readonly CliDiscoveredAsset[] = scanCliAssets(
        parsed.data.engine,
        parsed.data.scope,
        wsPath.value,
        existing,
      );
      sendJson(res, 200, { items: discovered });
      return;
    }

    if (method === 'POST' && path === '/api/assets/cli/import') {
      if (!this.deps.auth.canWriteConfig(subject, 'assets')) {
        sendError(res, 403, makeError('FORBIDDEN', 'No write scope for config kind "assets"'));
        return;
      }
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = cliAssetImportBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', 'Invalid CLI import body'));
        return;
      }
      const snap = this.deps.configManager.getSnapshot();
      const wsPath = this.resolveCliSyncWorkspacePath(snap, parsed.data.scope, parsed.data.workspaceId);
      if (!wsPath.ok) {
        sendError(res, 400, wsPath.error);
        return;
      }
      const discovered = scanCliAssets(parsed.data.engine, parsed.data.scope, wsPath.value, []);
      const wanted = new Set(parsed.data.keys);
      let importedCount = 0;
      const skippedFiles: string[] = [];
      for (const item of discovered) {
        if (!wanted.has(item.key)) continue;
        const putRes = this.deps.configManager.putConfig({
          kind: 'assets',
          id: `${item.kind}/${item.id}`,
          content: item.rawContent,
          ifMatch: '*',
          layer: parsed.data.targetLayer,
          by: subject.subjectId,
        });
        if (!putRes.ok) {
          sendResult(res, putRes);
          return;
        }
        if (item.kind === 'skills' && item.extraFiles) {
          for (const extra of item.extraFiles) {
            if (extra.skipped) {
              skippedFiles.push(`${item.id}/${extra.relPath}`);
              continue;
            }
            const extraRes = this.deps.configManager.putConfig({
              kind: 'assets',
              id: `skills/${item.id}/${extra.relPath}`,
              content: extra.content,
              ...(extra.encoding ? { encoding: extra.encoding } : {}),
              ifMatch: '*',
              layer: parsed.data.targetLayer,
              by: subject.subjectId,
            });
            if (!extraRes.ok) {
              sendResult(res, extraRes);
              return;
            }
          }
        }
        importedCount++;
      }
      sendJson(res, 200, { importedCount, ...(skippedFiles.length ? { skippedFiles } : {}) });
      return;
    }

    if (method === 'POST' && (path === '/api/config/reload' || path === '/api/admin/config-reload')) {
      this.deps.configManager.reload();
      sendJson(res, 200, this.toPublicConfigSnapshot());
      return;
    }

    if (method === 'POST' && path === '/api/assistant/prompt-preview') {
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = assistantPromptPreviewBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          makeError(
            'INVALID_COMMAND_PAYLOAD',
            'Invalid prompt preview request',
            parsed.error.issues as never,
          ),
        );
        return;
      }
      if (!this.deps.assistantPlanner?.previewPrompt) {
        sendError(res, 503, makeError('INTERNAL_ERROR', 'Assistant prompt preview is unavailable'));
        return;
      }

      let planState: PlanState | undefined;
      if (parsed.data.planId) {
        const cr = await this.deps.engine.client.getPlan(asPlanId(parsed.data.planId));
        if (!cr.ok) {
          sendResult(res, cr);
          return;
        }
        planState = cr.value;
      }

      const reqWsId = parsed.data.workspaceId ? asWorkspaceId(parsed.data.workspaceId) : undefined;
      const snap = this.deps.configManager.getSnapshot(
        planState?.scope.kind === 'workspace' ? planState.scope.workspaceId : reqWsId,
      );
      let leaseMounted = parsed.data.simulateLeaseMounted ?? false;
      if (planState && parsed.data.simulateLeaseMounted === undefined) {
        const leasesRes = await this.deps.engine.client.listLeases();
        if (leasesRes.ok) {
          leaseMounted = leasesRes.value.some(
            (l) =>
              l.status === 'mounted' &&
              ((l.owner.kind === 'work' && planState.workIds.includes(l.owner.workId)) ||
                (l.owner.kind === 'plan' && l.owner.planId === planState.id)),
          );
        }
      }

      await this.deps.engines.list(false).catch(() => []);

      const workTypeId = parsed.data.workTypeId ?? planState?.workTypeId ?? 'code-feature';
      const wtEntry = snap.workTypesById.get(workTypeId);
      const wtDefault = wtEntry?.status === 'valid' ? wtEntry.config?.defaultSettings : undefined;
      const baseSettings: WorkExecutionSettings =
        planState?.settings ?? wtDefault ?? DEFAULT_WORK_EXECUTION_SETTINGS;
      const mergedSettings: WorkExecutionSettings = normalizeWorkExecutionSettings(
        baseSettings,
        parsed.data.settings,
      );

      const scope =
        planState?.scope ??
        (reqWsId
          ? { kind: 'workspace' as const, workspaceId: reqWsId }
          : snap.activeWorkspaceId
            ? { kind: 'workspace' as const, workspaceId: snap.activeWorkspaceId }
            : { kind: 'global' as const });

      const treeOverride = parsed.data.treeOverride
        ? parsed.data.treeOverride
            .map((rawNode, idx) => normalizeContributionNode(rawNode, `node_${idx + 1}`))
            .filter((n): n is PromptContributionNode => n !== null)
        : undefined;

      const rootNodeId = planState?.nodes.find((n) => n.kind === 'root')?.id;
      const foundAnchor = parsed.data.anchorNodeId
        ? planState?.nodes.find((n) => n.id === parsed.data.anchorNodeId)
        : undefined;
      const previewAnchorNode = foundAnchor
        ? {
            id: foundAnchor.id,
            kind: foundAnchor.kind,
            title: foundAnchor.title,
            status: foundAnchor.status,
            draft: foundAnchor.draft,
            ...(foundAnchor.goal !== undefined ? { goal: foundAnchor.goal } : {}),
            ...(foundAnchor.kind === 'work' && foundAnchor.stepProgress !== undefined
              ? { stepProgress: foundAnchor.stepProgress }
              : {}),
            ...(foundAnchor.mergeStatus !== undefined ? { mergeStatus: foundAnchor.mergeStatus } : {}),
            ...(foundAnchor.mergeConflictFiles !== undefined
              ? { mergeConflictFiles: foundAnchor.mergeConflictFiles }
              : {}),
          }
        : undefined;
      const previewBrief = planState?.brief;
      const selectedNodesForPreview =
        planState &&
        foundAnchor?.kind === 'planner' &&
        foundAnchor.sourceRefs &&
        foundAnchor.sourceRefs.nodeIds.length > 0
          ? [...new Set(foundAnchor.sourceRefs.nodeIds)].map((selId) => {
              const sn = planState.nodes.find((n) => n.id === selId);
              if (!sn) {
                return {
                  id: selId,
                  kind: 'missing',
                  title: selId,
                  status: 'missing',
                  draft: false,
                  dependencyAllowed: false,
                  dependencyBlockedReason: '节点不存在或已删除',
                };
              }
              const dependencyAllowed = canBeSelectedJoinDependency(sn);
              return {
                id: sn.id,
                kind: sn.kind,
                title: sn.title,
                status: sn.status,
                draft: sn.draft,
                ...(sn.mergeStatus !== undefined ? { mergeStatus: sn.mergeStatus } : {}),
                ...(sn.goal !== undefined ? { goal: sn.goal } : {}),
                ...(sn.deliverySummary ? { deliverySummary: sn.deliverySummary.slice(0, 400) } : {}),
                dependencyAllowed,
                ...(!dependencyAllowed ? { dependencyBlockedReason: '不可作为汇合执行依赖' } : {}),
              };
            })
          : undefined;

      const session = planState
        ? this.deps.engine.host.getRun(makeAssistantNodeRunId(planState.id, foundAnchor?.id, rootNodeId))
        : undefined;
      const preview = this.deps.assistantPlanner.previewPrompt({
        ...(session ? { engineOverride: session.config.engine } : {}),
        planId: parsed.data.planId ?? 'preview',
        prompt: parsed.data.prompt ?? '',
        scope,
        ...(parsed.data.interactionMode !== undefined
          ? { interactionMode: parsed.data.interactionMode }
          : {}),
        ...(rootNodeId ? { rootNodeId } : {}),
        workTypeId,
        settings: mergedSettings,
        leaseMounted,
        ...(previewBrief ? { brief: previewBrief } : {}),
        hasTimeline: Boolean(planState && planState.timeline.length > 0),
        hasDraftNodes: Boolean(planState?.nodes.some((n) => n.draft)),
        hasWaitNodes: Boolean(planState?.nodes.some((n) => n.kind === 'wait' && n.waitArm.status !== 'fed')),
        ...(selectedNodesForPreview ? { selectedNodes: selectedNodesForPreview } : {}),
        ...(foundAnchor?.kind === 'planner' && foundAnchor.sourceRefs
          ? { selectedMaterialCount: foundAnchor.sourceRefs.materialIds.length }
          : {}),
        ...(foundAnchor?.kind === 'planner' && foundAnchor.resolvedSelectionIntent
          ? { resolvedSelectionIntent: foundAnchor.resolvedSelectionIntent }
          : {}),
        ...(planState
          ? {
              nodesSummary: planState.nodes.map((n) => ({
                id: n.id,
                kind: n.kind,
                title: n.title,
                status: n.status,
                draft: n.draft,
                ...(n.goal !== undefined ? { goal: n.goal } : {}),
                ...(n.kind === 'work' && n.stepProgress !== undefined
                  ? { stepProgress: n.stepProgress }
                  : {}),
                ...(n.mergeStatus !== undefined ? { mergeStatus: n.mergeStatus } : {}),
                ...(n.mergeConflictFiles !== undefined ? { mergeConflictFiles: n.mergeConflictFiles } : {}),
              })),
            }
          : {}),
        ...(previewAnchorNode ? { anchorNode: previewAnchorNode } : {}),
        branchAssist: mergedSettings.branchAssist,
        joinAssist: mergedSettings.joinAssist,
        topologyEditAssist: mergedSettings.topologyEditAssist ?? 'off',
        ...(treeOverride !== undefined ? { treeOverride } : {}),
      });

      sendJson(res, 200, preview);
      return;
    }

    // 7. Engines & Workspace Ops
    if (method === 'GET' && path === '/api/engines') {
      const probe = url.searchParams.get('probe') === '1' || url.searchParams.get('probe') === 'true';
      const list = await this.deps.engines.list(probe);
      const runsRes = await this.deps.engine.client.listRuns();
      const runningCounts = new Map<string, number>();
      if (runsRes.ok) {
        for (const r of runsRes.value) {
          if (r.status === 'running' || r.status === 'awaiting_permission' || r.status === 'stopping') {
            runningCounts.set(r.engine, (runningCounts.get(r.engine) ?? 0) + 1);
          }
        }
      }
      const snap = this.deps.configManager.getSnapshot();
      const enriched = list.map((st) => {
        const runningRunCount = runningCounts.get(st.id) ?? 0;
        const defaults = snap.engineDefaults?.[st.id];
        const base = {
          ...st,
          runningRunCount,
          ...(defaults?.rawDefaultModel !== undefined
            ? { configuredDefaultModel: defaults.rawDefaultModel }
            : {}),
          ...(defaults
            ? { resolvedDefaultModel: defaults.resolvedDefaultModel, aliases: defaults.aliases }
            : {}),
        };
        if (!isExternalCliEngine(st.id)) {
          return base;
        }
        const cmds = this.deps.cliManager.getToolCommands(st.id, st.available);
        const activeJobId = this.deps.cliManager.getActiveToolJobId(st.id);
        return {
          ...base,
          ...(cmds.installCommand ? { installCommand: cmds.installCommand } : {}),
          ...(cmds.updateCommand ? { updateCommand: cmds.updateCommand } : {}),
          ...(activeJobId ? { activeJobId } : {}),
        };
      });
      sendJson(res, 200, enriched);
      return;
    }

    if (method === 'POST' && path === '/api/engines/model-preview') {
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = modelPreviewSchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', '模型预览请求格式错误'));
        return;
      }
      const { workspaceId, agentRef } = parsed.data;
      const ws = workspaceId ? asWorkspaceId(workspaceId) : undefined;
      const snap = this.deps.configManager.getSnapshot(ws);
      if (ws && !snap.workspacesById.has(ws)) {
        sendError(res, 400, makeError('WORKSPACE_NOT_FOUND', '工作区不存在'));
        return;
      }
      const agent = agentRef ? snap.agentsById.get(asAgentId(agentRef))?.config : undefined;
      if (agentRef && agentRef !== ASSISTANT_AGENT_ID && !agent) {
        sendError(res, 400, makeError('AGENT_UNAVAILABLE', '智能体配置不可用'));
        return;
      }
      sendResult(
        res,
        await this.deps.engines.previewModelConfig({
          request: parsed.data as import('@nan-studio/protocol').ModelPreviewRequest,
          settings: snap.settings,
          ...(agent ? { agent } : {}),
        }),
      );
      return;
    }
    const engModelsMatch = /^\/api\/engines\/([^/]+)\/models$/.exec(path);
    if (method === 'GET' && engModelsMatch) {
      const eng = decodeURIComponent(engModelsMatch[1]!) as EngineId;
      const refresh = url.searchParams.get('refresh') === '1' || url.searchParams.get('refresh') === 'true';
      const r = await this.deps.engines.getModels(eng, refresh);
      sendResult(res, r);
      return;
    }

    const requireCliManageAccess = (): boolean => {
      if (subject.kind === 'admin' || subject.kind === 'browser') return true;
      sendError(res, 403, makeError('FORBIDDEN', '无权执行 CLI 引擎管理操作'));
      return false;
    };

    if (path === '/api/engines/codebuddy/api-key') {
      if (!requireCliManageAccess()) return;
      if (method === 'PUT') {
        const body = await this.parseJsonBody(req, res);
        if (body === undefined) return;
        const parsed = codebuddyApiKeyBodySchema.safeParse(body);
        if (!parsed.success) {
          sendError(
            res,
            400,
            makeError('INVALID_COMMAND_PAYLOAD', '请填写有效的 API Key', parsed.error.issues as never),
          );
          return;
        }
        const r = await this.deps.cliManager.setCodebuddyApiKey(
          parsed.data.apiKey,
          parsed.data.environment ?? '',
        );
        if (!r.ok) {
          sendResult(res, r);
          return;
        }
        this.deps.onAuditLog({
          kind: 'cli.codebuddy_api_key.set',
          by: subject.subjectId,
          environment: parsed.data.environment ?? '',
        });
        sendJson(res, 200, { ok: true, auth: r.value });
        return;
      }
      if (method === 'DELETE') {
        const r = await this.deps.cliManager.clearCodebuddyApiKey();
        if (!r.ok) {
          sendResult(res, r);
          return;
        }
        this.deps.onAuditLog({
          kind: 'cli.codebuddy_api_key.clear',
          by: subject.subjectId,
        });
        sendJson(res, 200, { ok: true, auth: r.value });
        return;
      }
    }

    const engToolMatch = /^\/api\/engines\/([^/]+)\/tool$/.exec(path);
    if (method === 'POST' && engToolMatch) {
      if (!requireCliManageAccess()) return;
      const eng = decodeURIComponent(engToolMatch[1]!);
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = cliToolBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          makeError('INVALID_COMMAND_PAYLOAD', '无效的工具操作类型', parsed.error.issues as never),
        );
        return;
      }
      const r = this.deps.cliManager.startToolJob(eng, parsed.data.action);
      if (!r.ok) {
        sendResult(res, r);
        return;
      }
      this.deps.onAuditLog({
        kind: 'cli.tool',
        engine: eng,
        action: parsed.data.action,
        jobId: r.value.id,
        by: subject.subjectId,
      });
      sendJson(res, 202, { job: r.value });
      return;
    }

    const engAuthMatch = /^\/api\/engines\/([^/]+)\/auth$/.exec(path);
    if (method === 'GET' && engAuthMatch) {
      const eng = decodeURIComponent(engAuthMatch[1]!);
      const refresh = url.searchParams.get('refresh') === '1' || url.searchParams.get('refresh') === 'true';
      const r = await this.deps.cliManager.getAuthStatus(eng, refresh);
      if (!r.ok) {
        sendResult(res, r);
        return;
      }
      sendJson(res, 200, { auth: r.value });
      return;
    }

    const engLoginMatch = /^\/api\/engines\/([^/]+)\/auth\/login$/.exec(path);
    if (method === 'POST' && engLoginMatch) {
      if (!requireCliManageAccess()) return;
      const eng = decodeURIComponent(engLoginMatch[1]!);
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = cliLoginBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          makeError('INVALID_COMMAND_PAYLOAD', '无效的登录参数', parsed.error.issues as never),
        );
        return;
      }
      const r = await this.deps.cliManager.startLogin(eng, parsed.data.method);
      if (!r.ok) {
        sendResult(res, r);
        return;
      }
      this.deps.onAuditLog({
        kind: 'cli.login',
        engine: eng,
        ...(parsed.data.method ? { method: parsed.data.method } : {}),
        jobId: r.value.id,
        by: subject.subjectId,
      });
      sendJson(res, 202, { job: r.value });
      return;
    }

    const engLogoutMatch = /^\/api\/engines\/([^/]+)\/auth\/logout$/.exec(path);
    if (method === 'POST' && engLogoutMatch) {
      if (!requireCliManageAccess()) return;
      const eng = decodeURIComponent(engLogoutMatch[1]!);
      const r = await this.deps.cliManager.logout(eng);
      if (!r.ok) {
        sendResult(res, r);
        return;
      }
      this.deps.onAuditLog({
        kind: 'cli.logout',
        engine: eng,
        by: subject.subjectId,
      });
      sendJson(res, 200, { ok: true, auth: r.value });
      return;
    }

    const cliJobInputMatch = /^\/api\/cli-jobs\/([^/]+)\/input$/.exec(path);
    if (method === 'POST' && cliJobInputMatch) {
      if (!requireCliManageAccess()) return;
      const id = decodeURIComponent(cliJobInputMatch[1]!);
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = cliJobInputBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          makeError('INVALID_COMMAND_PAYLOAD', '输入内容不能为空', parsed.error.issues as never),
        );
        return;
      }
      const r = this.deps.cliManager.writeJobInput(id, parsed.data.text);
      if (!r.ok) {
        sendResult(res, r);
        return;
      }
      sendJson(res, 200, { job: r.value });
      return;
    }

    const cliJobCancelMatch = /^\/api\/cli-jobs\/([^/]+)\/cancel$/.exec(path);
    if (method === 'POST' && cliJobCancelMatch) {
      if (!requireCliManageAccess()) return;
      const id = decodeURIComponent(cliJobCancelMatch[1]!);
      const r = this.deps.cliManager.cancelJob(id);
      if (!r.ok) {
        sendResult(res, r);
        return;
      }
      sendJson(res, 200, { job: r.value });
      return;
    }

    const cliJobMatch = /^\/api\/cli-jobs\/([^/]+)$/.exec(path);
    if (method === 'GET' && cliJobMatch) {
      const id = decodeURIComponent(cliJobMatch[1]!);
      const r = this.deps.cliManager.getJob(id);
      if (!r.ok) {
        sendResult(res, r);
        return;
      }
      sendJson(res, 200, { job: r.value });
      return;
    }

    if (method === 'GET' && path === '/api/workspaces/browse') {
      if (!this.deps.auth.canWriteConfig(subject, 'workspaces')) {
        sendError(res, 403, makeError('FORBIDDEN', '无权浏览工作区目录'));
        return;
      }
      const targetPath = url.searchParams.get('path') ?? undefined;
      sendResult(res, browseLocalDirectories(targetPath));
      return;
    }

    if (method === 'POST' && path === '/api/workspaces/inspect') {
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = workspaceInspectBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, makeError('WORKSPACE_INVALID', '请输入有效的目录路径'));
        return;
      }
      const result = await this.deps.workspaceOps.inspectDirectory(parsed.data.rootPath);
      sendJson(res, 200, result);
      return;
    }

    if (method === 'POST' && path === '/api/workspaces/active') {
      if (!this.deps.auth.canWriteConfig(subject, 'workspaces')) {
        sendError(res, 403, makeError('FORBIDDEN', '无权修改工作区配置'));
        return;
      }
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = workspaceActiveBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, makeError('WORKSPACE_INVALID', '无效的 workspaceId'));
        return;
      }
      const snap = this.deps.configManager.getSnapshot();
      const targetId = parsed.data.workspaceId ? asWorkspaceId(parsed.data.workspaceId) : undefined;
      if (targetId && !snap.workspacesById.has(targetId)) {
        sendError(res, 404, makeError('WORKSPACE_NOT_FOUND', `未找到工作区 "${targetId}"`));
        return;
      }
      const nextDoc = {
        schemaVersion: 1,
        ...(targetId ? { activeWorkspaceId: targetId } : {}),
        workspaces: snap.workspaces,
      };
      const putRes = this.deps.configManager.putConfig({
        kind: 'workspaces',
        id: 'workspaces',
        content: JSON.stringify(nextDoc, null, 2),
        ifMatch: snap.workspacesEtag,
        by: subject.subjectId,
      });
      if (!putRes.ok) {
        sendResult(res, putRes);
        return;
      }
      const nextSnap = this.deps.configManager.setActiveWorkspaceId(targetId ?? null);
      sendJson(res, 200, {
        ...(nextSnap.activeWorkspaceId ? { activeWorkspaceId: nextSnap.activeWorkspaceId } : {}),
      });
      return;
    }

    if (method === 'POST' && path === '/api/workspaces') {
      if (!this.deps.auth.canWriteConfig(subject, 'workspaces')) {
        sendError(res, 403, makeError('FORBIDDEN', '无权修改工作区配置'));
        return;
      }
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = workspaceRegisterBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, makeError('WORKSPACE_INVALID', '工作区参数无效'));
        return;
      }
      const inspected = await this.deps.workspaceOps.inspectDirectory(parsed.data.rootPath);
      if (!inspected.exists || !inspected.isDirectory) {
        sendError(
          res,
          400,
          makeError(
            'WORKSPACE_INVALID',
            inspected.isolationWarning ?? `目录不存在或不可访问：${parsed.data.rootPath}`,
          ),
        );
        return;
      }

      const snap = this.deps.configManager.getSnapshot();
      const rawId =
        (parsed.data.id?.trim() || inspected.suggestedId)
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'workspace';
      const wsId = asWorkspaceId(rawId);
      const existing = snap.workspacesById.get(wsId);
      const requestedIso = parsed.data.isolation ?? inspected.recommendedIsolation;
      let finalIso = requestedIso;
      let warning: string | undefined;
      if (
        (requestedIso === 'worktree' || requestedIso === 'shadow') &&
        inspected.topology.kind === 'non_git'
      ) {
        finalIso = 'serial';
        warning = `所选目录为普通目录（non_git），不支持 ${requestedIso} 隔离，已自动降级为 serial 串行模式。`;
      }

      const nsInit = ensureWorkspaceNsDir(inspected.resolvedPath);
      const nextCanvas =
        parsed.data.canvas !== undefined
          ? {
              ...(existing?.canvas ?? {}),
              ...parsed.data.canvas,
              ...(parsed.data.canvas.manualDrag !== undefined
                ? { manualDrag: parsed.data.canvas.manualDrag }
                : {}),
              ...(parsed.data.canvas.topologyEditAssist !== undefined
                ? { topologyEditAssist: parsed.data.canvas.topologyEditAssist }
                : {}),
            }
          : existing?.canvas;
      const rawAlias = parsed.data.alias !== undefined ? parsed.data.alias.trim() : existing?.alias?.trim();
      const { alias: _dropAlias, ...existingRest } = existing ?? {};
      const nextWs = {
        ...existingRest,
        id: wsId,
        title: parsed.data.title?.trim() || existing?.title || inspected.suggestedTitle,
        ...(rawAlias ? { alias: rawAlias } : {}),
        rootPath: inspected.resolvedPath,
        configMode: parsed.data.configMode ?? existing?.configMode ?? 'repo',
        isolation: finalIso,
        ...(parsed.data.landing ? { landing: { ...existing?.landing, ...parsed.data.landing } } : {}),
        ...(nextCanvas ? { canvas: nextCanvas } : {}),
        ...(finalIso === 'worktree' && !existing?.worktree ? { worktree: { branchPrefix: 'nan/' } } : {}),
      };

      const nextList = existing
        ? snap.workspaces.map((w) => (w.id === wsId ? nextWs : w))
        : [...snap.workspaces, nextWs];
      const nextActiveId =
        parsed.data.setCurrent === true || !snap.activeWorkspaceId ? wsId : snap.activeWorkspaceId;

      const putRes = this.deps.configManager.putConfig({
        kind: 'workspaces',
        id: 'workspaces',
        content: JSON.stringify(
          {
            schemaVersion: 1,
            activeWorkspaceId: nextActiveId,
            workspaces: nextList,
          },
          null,
          2,
        ),
        ifMatch: snap.workspacesEtag,
        by: subject.subjectId,
      });
      if (!putRes.ok) {
        sendResult(res, putRes);
        return;
      }
      if (parsed.data.setCurrent === true || !snap.activeWorkspaceId) {
        this.deps.configManager.setActiveWorkspaceId(nextActiveId);
      }
      const topoRes = await this.deps.workspaceOps.probeTopology(wsId);
      const topology = topoRes.ok ? topoRes.value : { ...inspected.topology, workspaceId: wsId };
      sendJson(res, 200, {
        workspace: nextWs,
        topology,
        created: !existing,
        ...(warning ? { warning } : {}),
        etag: putRes.value.etag,
        activeWorkspaceId: nextActiveId,
        nsDirPath: nsInit.nsDirPath,
        nsInitialized: nsInit.initialized,
      });
      return;
    }

    const wsDeleteMatch = /^\/api\/workspaces\/([^/]+)$/.exec(path);
    if (method === 'DELETE' && wsDeleteMatch) {
      if (!this.deps.auth.canWriteConfig(subject, 'workspaces')) {
        sendError(res, 403, makeError('FORBIDDEN', '无权修改工作区配置'));
        return;
      }
      const wsId = asWorkspaceId(decodeURIComponent(wsDeleteMatch[1]!));
      const snap = this.deps.configManager.getSnapshot();
      if (!snap.workspacesById.has(wsId)) {
        sendError(res, 404, makeError('WORKSPACE_NOT_FOUND', `未找到工作区 "${wsId}"`));
        return;
      }
      const nextList = snap.workspaces.filter((w) => w.id !== wsId);
      const nextActiveId = snap.activeWorkspaceId === wsId ? nextList[0]?.id : snap.activeWorkspaceId;
      const putRes = this.deps.configManager.putConfig({
        kind: 'workspaces',
        id: 'workspaces',
        content: JSON.stringify(
          {
            schemaVersion: 1,
            ...(nextActiveId ? { activeWorkspaceId: nextActiveId } : {}),
            workspaces: nextList,
          },
          null,
          2,
        ),
        ifMatch: snap.workspacesEtag,
        by: subject.subjectId,
      });
      if (!putRes.ok) {
        sendResult(res, putRes);
        return;
      }
      this.deps.configManager.setActiveWorkspaceId(nextActiveId ?? null);
      sendJson(res, 200, {
        etag: putRes.value.etag,
        ...(nextActiveId ? { activeWorkspaceId: nextActiveId } : {}),
      });
      return;
    }

    const wsTopoMatch = /^\/api\/workspaces\/([^/]+)\/topology$/.exec(path);
    if (method === 'GET' && wsTopoMatch) {
      const wsId = asWorkspaceId(decodeURIComponent(wsTopoMatch[1]!));
      sendResult(res, await this.deps.workspaceOps.probeTopology(wsId as WorkspaceId));
      return;
    }

    const wsBranchesMatch = /^\/api\/workspaces\/([^/]+)\/branches$/.exec(path);
    if (method === 'GET' && wsBranchesMatch) {
      const wsId = asWorkspaceId(decodeURIComponent(wsBranchesMatch[1]!));
      sendResult(res, await this.deps.workspaceOps.listBranches(wsId as WorkspaceId));
      return;
    }

    const wsOrphansScopedMatch = /^\/api\/workspaces\/([^/]+)\/orphans$/.exec(path);
    if (method === 'GET' && (path === '/api/workspaces/orphans' || wsOrphansScopedMatch)) {
      const wsIdParam = wsOrphansScopedMatch
        ? decodeURIComponent(wsOrphansScopedMatch[1]!)
        : url.searchParams.get('workspaceId');
      const list = await this.deps.workspaceOps.scanOrphans(wsIdParam ? asWorkspaceId(wsIdParam) : undefined);
      sendJson(res, 200, list);
      return;
    }

    if (method === 'POST' && path === '/api/workspaces/orphans/gc') {
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = orphanGcBodySchema.safeParse(body);
      if (!parsed.success) {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', 'Invalid GC payload'));
        return;
      }
      sendResult(res, await this.deps.workspaceOps.gcOrphan(parsed.data.path, parsed.data.mode));
      return;
    }

    // 8. Hub Federation endpoints
    if (path.startsWith('/api/federation/')) {
      await this.routeFederation(method, url, path, req, res);
      return;
    }

    // 9. Admin / Lifecycle
    if (method === 'POST' && path === '/api/admin/restart') {
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = adminRestartBodySchema.safeParse(body);
      const when = parsed.success ? parsed.data.when : 'now';
      sendJson(res, 200, this.deps.onRequestRestart(when));
      return;
    }

    if (method === 'POST' && path === '/api/admin/restart/cancel') {
      sendJson(res, 200, this.deps.onCancelRestart());
      return;
    }

    if (method === 'POST' && path === '/api/admin/shutdown') {
      sendJson(res, 200, { shuttingDown: true });
      this.deps.onRequestShutdown();
      return;
    }

    if (method === 'POST' && path === '/api/admin/backup') {
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = adminBackupBodySchema.safeParse(body);
      const backupPath = this.deps.eventStore.createBackup(parsed.success ? parsed.data.path : undefined);
      sendJson(res, 200, { path: backupPath });
      return;
    }

    if (method === 'POST' && path === '/api/admin/rebuild-projections') {
      this.deps.eventStore.rebuildAllProjections();
      sendJson(res, 200, { rebuilt: true });
      return;
    }

    if (method === 'GET' && path === '/api/admin/diagnostics') {
      sendJson(res, 200, {
        instanceId: this.deps.instanceId,
        build: this.deps.build,
        busy: this.deps.engine.host.getBusyReport(),
        locks: this.deps.engine.host.getLocks(),
        processes: this.deps.processes.listAll(),
        configGeneration: this.deps.configManager.getSnapshot().generation,
        federationEnabled: this.deps.federation.isEnabled(),
      });
      return;
    }

    if (method === 'GET' && path === '/api/admin/update-check') {
      const homeDir = resolve(this.deps.runtimeDir, '..');
      const force = url.searchParams.get('force') === '1' || url.searchParams.get('force') === 'true';
      const busy = this.deps.engine.host.getBusyReport();
      const runningTaskCount = busy.runningNodes.length + busy.runningRuns.length;
      const result = await checkSelfUpdate({
        homeDir,
        build: this.deps.build,
        force,
        runningTaskCount,
      });
      sendJson(res, 200, result);
      return;
    }

    if (method === 'POST' && path === '/api/admin/update') {
      const homeDir = resolve(this.deps.runtimeDir, '..');
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      if (body !== null && (typeof body !== 'object' || Array.isArray(body))) {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', '更新请求体必须为 JSON 对象'));
        return;
      }
      const payload = (body ?? {}) as Record<string, unknown>;
      const hasVersion = Object.hasOwn(payload, 'version') && payload['version'] !== undefined;
      if (hasVersion && typeof payload['version'] !== 'string') {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', '目标版本号格式无效'));
        return;
      }
      const requestedVersion = hasVersion ? (payload['version'] as string) : undefined;
      const busy = this.deps.engine.host.getBusyReport();
      const runningTaskCount = busy.runningNodes.length + busy.runningRuns.length;
      let target = this.deps.getSelfServerTarget?.();
      if (!target) {
        const addr = this.server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        const host = '127.0.0.1';
        let token = '';
        try {
          const sjPath = join(homeDir, 'server.json');
          if (existsSync(sjPath)) {
            const sj = JSON.parse(readFileSync(sjPath, 'utf8')) as { token?: string };
            if (typeof sj.token === 'string') token = sj.token;
          }
        } catch {
          // ignore
        }
        target = { baseUrl: `http://${host}:${port}`, host, port, token };
      }
      const resUpdate = await triggerSelfUpdate({
        homeDir,
        build: this.deps.build,
        runningTaskCount,
        serverUrl: target.baseUrl,
        host: target.host,
        port: target.port,
        token: target.token,
        ...(typeof payload['force'] === 'boolean' ? { force: payload['force'] } : {}),
        ...(requestedVersion !== undefined ? { requestedVersion } : {}),
      });
      sendResult(res, resUpdate);
      return;
    }

    const exportWorkMatch = /^\/api\/admin\/export-work\/([^/]+)$/.exec(path);
    if (method === 'POST' && exportWorkMatch) {
      const wid = decodeURIComponent(exportWorkMatch[1]!);
      const outDir = join(this.deps.runtimeDir, 'exports');
      const resExport = this.deps.eventStore.exportWorkBundle(wid, outDir);
      sendJson(res, 200, resExport);
      return;
    }

    sendError(res, 404, makeError('WORK_NOT_FOUND', `Route not found: ${method} ${path}`));
  }

  private async routeFederation(
    method: string,
    url: URL,
    path: string,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    if (method === 'GET' && path === '/api/federation/status') {
      sendJson(res, 200, this.deps.federation.getStatus());
      return;
    }

    if (!this.deps.federation.isEnabled()) {
      sendError(res, 403, makeError('FEDERATION_DISABLED', 'Federation is disabled in single-machine mode'));
      return;
    }

    if (method === 'GET' && path === '/api/federation/members') {
      sendJson(res, 200, this.deps.federation.getMembers());
      return;
    }

    if (method === 'GET' && path === '/api/federation/workspaces') {
      sendJson(res, 200, this.deps.federation.getWorkspaces());
      return;
    }

    if (method === 'GET' && path === '/api/federation/summary') {
      sendJson(res, 200, this.deps.federation.buildLocalSummaryDto());
      return;
    }

    if (method === 'GET' && path === '/api/federation/summary-events') {
      const afterPos = Number(url.searchParams.get('afterGlobalPos') ?? '0');
      const limit = Number(url.searchParams.get('limit') ?? '200');
      const rows = await this.deps.federation.readLocalSummaryEvents(afterPos, limit);
      sendJson(res, 200, rows);
      return;
    }

    if (method === 'POST' && path === '/api/federation/sync') {
      const stats = await this.deps.federation.syncer.syncNow();
      sendJson(res, 200, stats);
      return;
    }

    if (method === 'POST' && path === '/api/federation/commands') {
      const body = await this.parseJsonBody(req, res);
      if (body === undefined) return;
      const parsed = federatedCommandSchema.safeParse(body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          makeError('INVALID_COMMAND_PAYLOAD', 'Invalid FederatedCommand', parsed.error.issues as never),
        );
        return;
      }
      // Remote nodes validate on arrival. A command for this node never goes through that route.
      const isSelf = parsed.data.targetNodeId === this.deps.federation.directory.getConfig().nodeId;
      if (isSelf && !dispatchCommandSchema.safeParse(parsed.data.command).success) {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', 'Unsupported command payload'));
        return;
      }
      const r = await this.deps.federation.proxy.dispatchFederated(parsed.data);
      if (r.ok) {
        sendJson(res, 200, { ack: r.value });
      } else {
        sendError(res, httpStatusFromResult(r), r.error);
      }
      return;
    }

    const fedWorkMatch = /^\/api\/federation\/nodes\/([^/]+)\/works\/([^/]+)$/.exec(path);
    if (method === 'GET' && fedWorkMatch) {
      const nodeId = decodeURIComponent(fedWorkMatch[1]!) as never;
      const workId = asWorkId(decodeURIComponent(fedWorkMatch[2]!));
      sendResult(res, await this.deps.federation.proxy.getWork(nodeId, workId));
      return;
    }

    const fedDiffMatch = /^\/api\/federation\/nodes\/([^/]+)\/works\/([^/]+)\/diff(?:\/summary)?$/.exec(path);
    if (method === 'GET' && fedDiffMatch) {
      const nodeId = decodeURIComponent(fedDiffMatch[1]!) as never;
      const workId = asWorkId(decodeURIComponent(fedDiffMatch[2]!));
      sendResult(res, await this.deps.federation.proxy.getDiffSummary(nodeId, workId, url.searchParams));
      return;
    }

    const fedDiffFileMatch = /^\/api\/federation\/nodes\/([^/]+)\/works\/([^/]+)\/diff\/file$/.exec(path);
    if (method === 'GET' && fedDiffFileMatch) {
      const nodeId = decodeURIComponent(fedDiffFileMatch[1]!) as never;
      const workId = asWorkId(decodeURIComponent(fedDiffFileMatch[2]!));
      const filePath = url.searchParams.get('path');
      if (!filePath) {
        sendError(res, 400, makeError('INVALID_COMMAND_PAYLOAD', 'Missing ?path parameter'));
        return;
      }
      sendResult(
        res,
        await this.deps.federation.proxy.getDiffFile(nodeId, workId, filePath, url.searchParams),
      );
      return;
    }

    const fedTranscriptMatch = /^\/api\/federation\/nodes\/([^/]+)\/turns\/([^/]+)\/transcript$/.exec(path);
    if (method === 'GET' && fedTranscriptMatch) {
      const nodeId = decodeURIComponent(fedTranscriptMatch[1]!) as never;
      const turnId = asTurnId(decodeURIComponent(fedTranscriptMatch[2]!));
      sendResult(res, await this.deps.federation.proxy.getTranscript(nodeId, turnId as TurnId));
      return;
    }

    const fedBlobMatch = /^\/api\/federation\/nodes\/([^/]+)\/blobs\/([a-f0-9]{16,128})$/i.exec(path);
    if (method === 'GET' && fedBlobMatch) {
      const nodeId = decodeURIComponent(fedBlobMatch[1]!) as never;
      const sha = fedBlobMatch[2]!.toLowerCase();
      const got = await this.deps.federation.proxy.fetchBlob(nodeId, sha);
      if (!got.ok || !got.bytes) {
        sendError(res, got.status, got.error ?? makeError('BLOB_NOT_FOUND', 'Blob unavailable'));
        return;
      }
      res.writeHead(200, {
        ...blobHeaders(got.mime ?? 'application/octet-stream'),
        'Content-Length': got.bytes.byteLength,
        'Cache-Control': 'public, max-age=31536000, immutable',
      });
      res.end(got.bytes);
      return;
    }

    sendError(res, 404, makeError('FEDERATED_NODE_NOT_FOUND', `Unknown federation route: ${method} ${path}`));
  }

  private resolveCliSyncWorkspacePath(
    snap: ConfigSnapshotPublic,
    scope: 'workspace' | 'global',
    workspaceId?: string,
  ): Result<string | undefined, StudioError> {
    if (scope === 'global') {
      return { ok: true, value: undefined };
    }
    const targetId = workspaceId ?? snap.activeWorkspaceId ?? snap.workspaces[0]?.id;
    const ws = targetId ? snap.workspaces.find((w) => w.id === targetId) : undefined;
    if (!ws) {
      return {
        ok: false,
        error: makeError('WORKSPACE_NOT_FOUND', '尚未配置或未选中工作区，无法执行工作区级 CLI 同步'),
      };
    }
    return { ok: true, value: ws.rootPath };
  }

  private filterAssetsByKeys(
    assets: ConfigSnapshotPublic['assets'],
    keys?: readonly string[],
  ): ConfigSnapshotPublic['assets'] {
    if (!keys || keys.length === 0) return assets;
    const set = new Set(keys);
    return assets.filter((a) => set.has(`${a.kind}:${a.id}`));
  }

  private toPublicConfigSnapshot(workspaceId?: WorkspaceId): ConfigSnapshotPublic {
    const snap = this.deps.configManager.getSnapshot(workspaceId);
    const mapAgent = (a: ConfigSnapshotPublic['agents'][number]) => ({
      id: a.id,
      layer: a.layer,
      ...(a.overridesLayers ? { overridesLayers: a.overridesLayers } : {}),
      status: a.status,
      etag: a.etag,
      ...(a.config ? { config: this.deps.engines.projectAgentModel(a.config, snap.settings) } : {}),
      ...(a.rawMarkdown ? { rawMarkdown: a.rawMarkdown } : {}),
      diagnostics: a.diagnostics,
    });
    return {
      assistantEngineResolution: assistantEngineResolution(
        snap,
        this.deps.engines,
        this.deps.engines.assistantStatuses(),
      ),
      generation: snap.generation,
      loadedAtMs: snap.loadedAtMs,
      settings: snap.settings,
      settingsEtag: snap.settingsEtag,
      ...(snap.engineDefaults ? { engineDefaults: snap.engineDefaults } : {}),
      ...(snap.activeWorkspaceId ? { activeWorkspaceId: snap.activeWorkspaceId } : {}),
      workspaces: snap.workspaces,
      workspacesEtag: snap.workspacesEtag,
      ...(snap.workspaceNsReady ? { workspaceNsReady: snap.workspaceNsReady } : {}),
      agents: snap.agents.map(mapAgent),
      ...(snap.agentLayers
        ? {
            agentLayers: {
              builtin: snap.agentLayers.builtin.map(mapAgent),
              global: snap.agentLayers.global.map(mapAgent),
              workspace: snap.agentLayers.workspace.map(mapAgent),
            },
          }
        : {}),
      flows: snap.flows.map((f) => ({
        id: f.id,
        ...(f.name ? { name: f.name } : {}),
        ...(f.description ? { description: f.description } : {}),
        ...(f.nodeCount !== undefined ? { nodeCount: f.nodeCount } : {}),
        layer: f.layer,
        ...(f.overridesLayers ? { overridesLayers: f.overridesLayers } : {}),
        status: f.status,
        etag: f.etag,
        ...(f.profile ? { profile: f.profile } : {}),
        ...(f.canvasEtag ? { canvasEtag: f.canvasEtag } : {}),
        ...(f.rawJson ? { rawJson: f.rawJson } : {}),
        ...(f.canvasJson ? { canvasJson: f.canvasJson } : {}),
        diagnostics: f.diagnostics,
      })),
      ...(snap.flowLayers
        ? {
            flowLayers: {
              builtin: snap.flowLayers.builtin,
              global: snap.flowLayers.global,
              workspace: snap.flowLayers.workspace,
            },
          }
        : {}),
      workTypes: snap.workTypes,
      promptTrees: snap.promptTrees,
      ...(snap.wishes ? { wishes: snap.wishes } : {}),
      ...(snap.promptTreeLayers ? { promptTreeLayers: snap.promptTreeLayers } : {}),
      assets: snap.assets,
      ...(snap.assetLayers ? { assetLayers: snap.assetLayers } : {}),
      ...(snap.themes ? { themes: snap.themes } : {}),
      ...(snap.externalTheme ? { externalTheme: snap.externalTheme } : {}),
      ...(snap.themeEnvOverridePath ? { themeEnvOverridePath: snap.themeEnvOverridePath } : {}),
      ...(snap.paths ? { paths: snap.paths } : {}),
      diagnostics: snap.diagnostics,
    };
  }
}
