import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { type AddressInfo, createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type {
  CliJob,
  CliToolAction,
  CodebuddyApiKeyEnv,
  CodebuddyLoginMethod,
  EngineAuthStatus,
  ExternalCliEngineId,
  Result,
  StudioError,
  SubscriptionQuota,
} from '@nan-studio/protocol';
import { EXTERNAL_CLI_ENGINES, err, makeError, ok } from '@nan-studio/protocol';
import { decode, dict, get, patchJson } from '../../assets/mcp/mcp-files.js';
import {
  type CliExecResult,
  clearNpmDiscoveryCache,
  EXTERNAL_CLI_ADAPTERS,
  execCliCommand,
  type LaunchSpec,
} from './adapters.js';
import { type CliJobCommand, CliJobManager, makeNpmCommand, makeShellCommand } from './cli-jobs.js';

import { queryCodex } from './codex-models.js';
import { parseAgyQuota, parseCodexQuota } from './quota.js';

const AUTH_CACHE_TTL_MS = 5 * 60 * 1000;
const CODEBUDDY_LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const CODEBUDDY_SERVE_WAIT_MS = 60 * 1000;

export const CODEBUDDY_LOGIN_METHODS: readonly CodebuddyLoginMethod[] = ['iOA', 'internal', 'external'];
const ALLOWED_CODEBUDDY_ENVS = new Set<string>(['', 'ioa', 'internal', 'cloudhosted', 'selfhosted']);

export function isExternalCliEngine(value: string): value is ExternalCliEngineId {
  return (EXTERNAL_CLI_ENGINES as readonly string[]).includes(value);
}

export function isValidToolAction(value: unknown): value is CliToolAction {
  return value === 'install' || value === 'update';
}

export function parseCursorAuthOutput(out: string): {
  readonly loggedIn: boolean;
  readonly account: string;
  readonly detail: string;
} {
  const m = /Logged in as\s+(\S+)/i.exec(out);
  const loggedIn = Boolean(m?.[1]);
  const account = m?.[1] ?? '';
  const detail = loggedIn
    ? out
        .split('\n')
        .filter((l) => /team/i.test(l))
        .map((l) => l.trim())
        .join(' ')
        .trim()
    : out
        .split('\n')
        .map((l) => l.trim())
        .find(Boolean)
        ?.slice(0, 200) || '未登录';
  return { loggedIn, account, detail };
}

export function parseAgyAuthOutput(
  code: number | null,
  out: string,
  env: NodeJS.ProcessEnv = process.env,
): { readonly loggedIn: boolean; readonly account: string; readonly detail: string } {
  const unauth =
    /auth(?:entication)?\s+required|not\s+logged\s+in|unauthenticated|please\s+sign\s+in|sign\s+in|login/i.test(
      out,
    );
  const loggedIn = code === 0 && Boolean(out.trim()) && !unauth;
  if (loggedIn) {
    return {
      loggedIn: true,
      account: '',
      detail: env['GEMINI_API_KEY'] ? '使用环境变量 GEMINI_API_KEY' : '已通过系统凭据登录',
    };
  }
  const lines = out
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const errLine = lines.find((l) => /^error:/i.test(l)) ?? lines[lines.length - 1] ?? '';
  return {
    loggedIn: false,
    account: '',
    detail: errLine.slice(0, 200) || '未登录，请点击登录或在终端运行 agy 完成认证',
  };
}

export function parseCodebuddyAuthOutput(
  code: number | null,
  out: string,
  apiKeyConfigured: boolean,
  cachedAccount?: { readonly account: string; readonly detail: string },
): { readonly loggedIn: boolean; readonly account: string; readonly detail: string } {
  const loggedIn = code === 0 && Boolean(out.trim()) && !/login|auth|unauthori|401|登录|认证/i.test(out);
  if (loggedIn && apiKeyConfigured) {
    return { loggedIn: true, account: '', detail: '使用 settings.json 里的 API Key' };
  }
  if (loggedIn) {
    return {
      loggedIn: true,
      account: cachedAccount?.account ?? '',
      detail: cachedAccount?.detail || '已通过账号凭据登录',
    };
  }
  return {
    loggedIn: false,
    account: '',
    detail:
      out
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(0, 2)
        .join(' ')
        .slice(0, 240) || '未登录或凭据已失效',
  };
}

export function parseCodexAuthOutput(
  code: number | null,
  out: string,
  env: NodeJS.ProcessEnv = process.env,
): { readonly loggedIn: boolean; readonly account: string; readonly detail: string } {
  const trimmed = out.trim();
  const notLoggedIn = /not\s+logged\s+in|unauthenticated|login\s+required/i.test(trimmed);
  if (code === 0 && trimmed && !notLoggedIn) {
    const emailMatch = /([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/.exec(trimmed);
    const firstLine =
      trimmed
        .split('\n')
        .map((l) => l.trim())
        .find(Boolean) || '已登录';
    return {
      loggedIn: true,
      account: emailMatch?.[1] ?? '',
      detail: firstLine.slice(0, 200),
    };
  }
  if (env['OPENAI_API_KEY']?.trim()) {
    return {
      loggedIn: true,
      account: '',
      detail: '使用环境变量 OPENAI_API_KEY',
    };
  }
  return {
    loggedIn: false,
    account: '',
    detail:
      trimmed
        .split('\n')
        .map((l) => l.trim())
        .find(Boolean)
        ?.slice(0, 200) || '未登录',
  };
}

export interface CodebuddyApiKeyState {
  readonly configured: boolean;
  readonly env: string;
}

function defaultCodebuddySettingsPath(): string {
  return join(homedir(), '.codebuddy', 'settings.json');
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function readJsonObject(filePath: string): Record<string, unknown> {
  try {
    if (!existsSync(filePath)) return {};
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    return isPlainRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Edits only the named env keys. Refuses to touch a file it cannot parse. */
function patchCodebuddyEnv(
  settingsPath: string,
  changes: Readonly<Record<string, string | undefined>>,
): Result<void, StudioError> {
  try {
    const source = existsSync(settingsPath) ? readFileSync(settingsPath, 'utf8').replace(/^\uFEFF/, '') : '';
    const env = get(decode(source), 'env');
    if (env !== undefined) dict(env);
    let next = source;
    for (const [key, value] of Object.entries(changes)) {
      if (value === undefined && !(env && Object.hasOwn(dict(env), key))) continue;
      next = patchJson(next, ['env', key], value);
    }
    if (next !== source) writeTextAtomic(settingsPath, next.endsWith('\n') ? next : `${next}\n`);
    return ok(undefined);
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    return err(makeError('CONFIG_INVALID', `CodeBuddy 设置未保存（${settingsPath}）：${reason}`));
  }
}

function writeTextAtomic(path: string, content: string): void {
  const filePath = existsSync(path) ? realpathSync(path) : path;
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmp = join(
    dir,
    `.settings.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`,
  );
  try {
    writeFileSync(tmp, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    renameSync(tmp, filePath);
  } finally {
    rmSync(tmp, { force: true });
  }
  try {
    chmodSync(filePath, 0o600);
  } catch {
    // Windows does not enforce POSIX chmod modes
  }
}

export function readCodebuddyApiKeyState(
  settingsPath = defaultCodebuddySettingsPath(),
  env: NodeJS.ProcessEnv = process.env,
): CodebuddyApiKeyState {
  const doc = readJsonObject(settingsPath);
  const docEnv = isPlainRecord(doc['env']) ? doc['env'] : {};
  const configured = Boolean(
    docEnv['CODEBUDDY_API_KEY'] ||
      docEnv['CODEBUDDY_AUTH_TOKEN'] ||
      env['CODEBUDDY_API_KEY'] ||
      env['CODEBUDDY_AUTH_TOKEN'],
  );
  const configuredEnv = String(docEnv['CODEBUDDY_INTERNET_ENVIRONMENT'] ?? '').trim();
  return { configured, env: configuredEnv };
}

export function writeCodebuddyApiKey(
  apiKey: string,
  environment: CodebuddyApiKeyEnv | string,
  settingsPath = defaultCodebuddySettingsPath(),
): Result<void, StudioError> {
  const trimmedKey = String(apiKey || '').trim();
  if (!trimmedKey) {
    return err(makeError('INVALID_COMMAND_PAYLOAD', '请填写 API Key'));
  }
  const envVal = String(environment ?? '').trim();
  if (!ALLOWED_CODEBUDDY_ENVS.has(envVal)) {
    return err(makeError('INVALID_COMMAND_PAYLOAD', '环境选项不正确'));
  }
  return patchCodebuddyEnv(settingsPath, {
    CODEBUDDY_API_KEY: trimmedKey,
    CODEBUDDY_INTERNET_ENVIRONMENT: envVal || undefined,
  });
}

export function removeCodebuddyApiKey(
  settingsPath = defaultCodebuddySettingsPath(),
): Result<void, StudioError> {
  return patchCodebuddyEnv(settingsPath, {
    CODEBUDDY_API_KEY: undefined,
    CODEBUDDY_INTERNET_ENVIRONMENT: undefined,
  });
}

export function buildWhitelistedToolCommand(
  engine: ExternalCliEngineId,
  action: CliToolAction,
  opts?: {
    readonly platform?: NodeJS.Platform;
    readonly resolveLaunch?: (eng: ExternalCliEngineId) => LaunchSpec | null;
  },
): CliJobCommand | null {
  const platform = opts?.platform ?? process.platform;
  const isWin = platform === 'win32';
  const resolveFn = opts?.resolveLaunch ?? ((eng) => EXTERNAL_CLI_ADAPTERS[eng].resolveLaunch());

  if (engine === 'codebuddy') {
    const pkg = '@tencent-ai/codebuddy-code';
    return makeNpmCommand(['install', '-g', action === 'update' ? `${pkg}@latest` : pkg], platform);
  }

  if (engine === 'codex') {
    const pkg = '@openai/codex';
    return makeNpmCommand(['install', '-g', action === 'update' ? `${pkg}@latest` : pkg], platform);
  }

  if (engine === 'cursor') {
    if (action === 'update') {
      const launch = resolveFn('cursor');
      if (!launch) return null;
      return {
        file: launch.command,
        args: [...launch.baseArgs, 'update'],
        display: 'cursor-agent update',
        ...(launch.env ? { env: launch.env } : {}),
      };
    }
    return makeShellCommand(
      isWin
        ? "irm 'https://cursor.com/install?win32=true' | iex"
        : 'curl https://cursor.com/install -fsS | bash',
      platform,
    );
  }

  if (engine === 'agy') {
    if (action === 'update') {
      const launch = resolveFn('agy');
      if (!launch) return null;
      return {
        file: launch.command,
        args: [...launch.baseArgs, 'update'],
        display: 'agy update',
        ...(launch.env ? { env: launch.env } : {}),
      };
    }
    return makeShellCommand(
      isWin
        ? 'irm https://antigravity.google/cli/install.ps1 | iex'
        : 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
      platform,
    );
  }

  return null;
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address() as AddressInfo;
      srv.close(() => resolve(addr.port));
    });
  });
}

async function codebuddyServeApi(
  base: string,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  timeoutMs = 15_000,
): Promise<Record<string, unknown>> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-codebuddy-request': '1' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const parsed: unknown = await res.json().catch(() => ({}));
  const json = isPlainRecord(parsed) ? parsed : {};
  if (!res.ok) {
    const msg =
      typeof json['error'] === 'string'
        ? json['error']
        : typeof json['message'] === 'string'
          ? json['message']
          : `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return isPlainRecord(json['data']) ? json['data'] : json;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface CliManagerOptions {
  readonly jobs?: CliJobManager;
  readonly onEngineChange?: (engine: ExternalCliEngineId) => void;
  readonly codebuddySettingsPath?: string;
  readonly execCli?: (
    engine: ExternalCliEngineId,
    args: readonly string[],
    opts?: { readonly timeoutMs?: number; readonly env?: Readonly<Record<string, string>> },
  ) => Promise<CliExecResult>;
  readonly resolveLaunch?: (engine: ExternalCliEngineId) => LaunchSpec | null;
}

export class CliManager {
  private readonly jobs: CliJobManager;
  private readonly onEngineChange?: (engine: ExternalCliEngineId) => void;
  private readonly codebuddySettingsPath: string;
  private readonly execCli: (
    engine: ExternalCliEngineId,
    args: readonly string[],
    opts?: { readonly timeoutMs?: number; readonly env?: Readonly<Record<string, string>> },
  ) => Promise<CliExecResult>;
  private readonly resolveLaunchFn: (engine: ExternalCliEngineId) => LaunchSpec | null;
  private readonly authCache = new Map<ExternalCliEngineId, EngineAuthStatus>();
  private codebuddyAccount: { account: string; detail: string } = { account: '', detail: '' };

  constructor(opts?: CliManagerOptions) {
    this.jobs = opts?.jobs ?? new CliJobManager();
    if (opts?.onEngineChange) this.onEngineChange = opts.onEngineChange;
    this.codebuddySettingsPath = opts?.codebuddySettingsPath ?? defaultCodebuddySettingsPath();
    this.execCli = opts?.execCli ?? ((eng, args, o) => execCliCommand(eng, args, o));
    this.resolveLaunchFn = opts?.resolveLaunch ?? ((eng) => EXTERNAL_CLI_ADAPTERS[eng].resolveLaunch());
  }

  private toolKey(engine: ExternalCliEngineId): string {
    return `tool:${engine}`;
  }

  private loginKey(engine: ExternalCliEngineId): string {
    return `login:${engine}`;
  }

  getToolCommands(
    engine: ExternalCliEngineId,
    installed: boolean,
  ): { readonly installCommand?: string; readonly updateCommand?: string } {
    const installCmd = buildWhitelistedToolCommand(engine, 'install', {
      resolveLaunch: this.resolveLaunchFn,
    });
    const updateCmd = installed
      ? buildWhitelistedToolCommand(engine, 'update', { resolveLaunch: this.resolveLaunchFn })
      : null;
    return {
      ...(installCmd?.display ? { installCommand: installCmd.display } : {}),
      ...(updateCmd?.display ? { updateCommand: updateCmd.display } : {}),
    };
  }

  getActiveToolJobId(engine: ExternalCliEngineId): string | undefined {
    return this.jobs.runningJob(this.toolKey(engine))?.id;
  }

  getActiveLoginJobId(engine: ExternalCliEngineId): string | undefined {
    return this.jobs.runningJob(this.loginKey(engine))?.id;
  }

  getJob(id: string): Result<CliJob, StudioError> {
    return this.jobs.getJob(id);
  }

  writeJobInput(id: string, text: string): Result<CliJob, StudioError> {
    return this.jobs.writeJobInput(id, text);
  }

  cancelJob(id: string): Result<CliJob, StudioError> {
    return this.jobs.cancelJob(id);
  }

  invalidateAuth(engine?: ExternalCliEngineId): void {
    if (engine) {
      this.authCache.delete(engine);
    } else {
      this.authCache.clear();
    }
  }

  startToolJob(engineRaw: string, actionRaw: unknown): Result<CliJob, StudioError> {
    if (!isExternalCliEngine(engineRaw)) {
      return err(makeError('INVALID_COMMAND_PAYLOAD', `不支持的 CLI 引擎: ${engineRaw}`));
    }
    if (!isValidToolAction(actionRaw)) {
      return err(makeError('INVALID_COMMAND_PAYLOAD', `不支持的操作类型: ${String(actionRaw ?? '')}`));
    }
    const engine = engineRaw;
    const action = actionRaw;
    const label = `${EXTERNAL_CLI_ADAPTERS[engine].label} ${action === 'update' ? '更新' : '安装'}`;
    const cmd = buildWhitelistedToolCommand(engine, action, { resolveLaunch: this.resolveLaunchFn });
    if (!cmd) {
      return err(
        makeError(
          'INVALID_COMMAND_PAYLOAD',
          `${EXTERNAL_CLI_ADAPTERS[engine].label} 暂不支持${action === 'update' ? '更新' : '安装'}（请先安装）`,
        ),
      );
    }
    return this.jobs.startJob({
      key: this.toolKey(engine),
      engine,
      kind: action,
      label,
      cmd,
      onEnd: () => {
        clearNpmDiscoveryCache();
        this.authCache.delete(engine);
        this.onEngineChange?.(engine);
      },
    });
  }

  private readonly pendingQuota = new Map<string, Promise<SubscriptionQuota[]>>();

  getSubscriptionQuota(engine: 'agy' | 'codex'): Promise<SubscriptionQuota[]> {
    const pending = this.pendingQuota.get(engine);
    if (pending) return pending;
    const request = this.readQuota(engine)
      .catch(() => [])
      .finally(() => this.pendingQuota.delete(engine));
    this.pendingQuota.set(engine, request);
    return request;
  }

  private async readQuota(engine: 'agy' | 'codex'): Promise<SubscriptionQuota[]> {
    if (engine === 'agy') {
      const { code, out } = await this.execCli(engine, ['usage', '--json'], { timeoutMs: 15000 });
      return code === 0 ? parseAgyQuota(JSON.parse(out)) : [];
    }
    const launch = this.resolveLaunchFn(engine);
    if (!launch) return [];
    return (
      (await queryCodex<unknown, SubscriptionQuota[]>(
        launch,
        'account/rateLimits/read',
        {},
        (result, finish) => finish(parseCodexQuota(result)),
      )) ?? []
    );
  }

  async getAuthStatus(engineRaw: string, refresh = false): Promise<Result<EngineAuthStatus, StudioError>> {
    if (!isExternalCliEngine(engineRaw)) {
      return err(makeError('INVALID_COMMAND_PAYLOAD', `不支持的 CLI 引擎: ${engineRaw}`));
    }
    const engine = engineRaw;
    const cached = this.authCache.get(engine);
    if (!refresh && cached && Date.now() - cached.checkedAt < AUTH_CACHE_TTL_MS) {
      const loginJobId = this.getActiveLoginJobId(engine);
      return ok({
        ...cached,
        ...(loginJobId ? { loginJobId } : {}),
      });
    }

    const launch = this.resolveLaunchFn(engine);
    const cbKeyState =
      engine === 'codebuddy'
        ? readCodebuddyApiKeyState(this.codebuddySettingsPath)
        : { configured: false, env: '' };
    const loginJobId = this.getActiveLoginJobId(engine);

    if (!launch) {
      const status: EngineAuthStatus = {
        engine,
        installed: false,
        loggedIn: false,
        account: '',
        detail: '未安装',
        apiKeyConfigured: cbKeyState.configured,
        ...(cbKeyState.env ? { apiKeyEnv: cbKeyState.env } : {}),
        ...(loginJobId ? { loginJobId } : {}),
        checkedAt: Date.now(),
      };
      this.authCache.set(engine, status);
      return ok(status);
    }

    let parsed: { readonly loggedIn: boolean; readonly account: string; readonly detail: string };
    if (engine === 'cursor') {
      if (process.env['CURSOR_API_KEY']?.trim() || process.env['GROK_BUILD_API_KEY']?.trim()) {
        parsed = { loggedIn: true, account: '', detail: '使用环境变量 CURSOR_API_KEY' };
      } else {
        const r = await this.execCli('cursor', ['status'], { timeoutMs: 30_000 });
        parsed = parseCursorAuthOutput(r.out);
      }
    } else if (engine === 'agy') {
      if (process.env['GEMINI_API_KEY']?.trim()) {
        parsed = { loggedIn: true, account: '', detail: '使用环境变量 GEMINI_API_KEY' };
      } else {
        const r = await this.execCli('agy', ['models'], { timeoutMs: 30_000 });
        parsed = parseAgyAuthOutput(r.code, r.out);
      }
    } else if (engine === 'codex') {
      if (process.env['OPENAI_API_KEY']?.trim()) {
        parsed = { loggedIn: true, account: '', detail: '使用环境变量 OPENAI_API_KEY' };
      } else {
        const r = await this.execCli('codex', ['login', 'status'], { timeoutMs: 30_000 });
        parsed = parseCodexAuthOutput(r.code, r.out);
      }
    } else {
      const r = await this.execCli('codebuddy', ['-p', '--model', 'echo', 'ping'], { timeoutMs: 60_000 });
      parsed = parseCodebuddyAuthOutput(r.code, r.out, cbKeyState.configured, this.codebuddyAccount);
    }

    const activeLogin = this.getActiveLoginJobId(engine);
    const status: EngineAuthStatus = {
      engine,
      installed: true,
      loggedIn: parsed.loggedIn,
      account: parsed.account,
      detail: parsed.detail,
      apiKeyConfigured: cbKeyState.configured,
      ...(cbKeyState.env ? { apiKeyEnv: cbKeyState.env } : {}),
      ...(activeLogin ? { loginJobId: activeLogin } : {}),
      checkedAt: Date.now(),
    };

    this.authCache.set(engine, status);
    return ok(status);
  }

  private async startCodebuddyServe(
    key: string,
    label: string,
    onEnd?: (job: CliJob) => void,
  ): Promise<Result<{ readonly job: CliJob; readonly base: string }, StudioError>> {
    const launch = this.resolveLaunchFn('codebuddy');
    if (!launch) {
      return err(makeError('ENGINE_NOT_FOUND', '未检测到 CodeBuddy CLI，请先安装'));
    }
    const port = await getFreePort();
    const serveArgs = ['--serve', '--auth', 'none', '--host', '127.0.0.1', '--port', String(port)];
    const started = this.jobs.startJob({
      key,
      engine: 'codebuddy',
      kind: 'login',
      label,
      cmd: {
        file: launch.command,
        args: [...launch.baseArgs, ...serveArgs],
        display: `codebuddy ${serveArgs.join(' ')}`,
        // Point BROWSER to node so CLI cannot open a local browser window directly; web UI opens authUrl instead
        env: { ...(launch.env ?? {}), BROWSER: process.execPath },
        cwd: tmpdir(),
      },
      ...(onEnd ? { onEnd } : {}),
    });
    if (!started.ok) return started;
    return ok({ job: started.value, base: `http://127.0.0.1:${port}` });
  }

  private async waitCodebuddyServeStatus(jobId: string, base: string): Promise<Record<string, unknown>> {
    const deadline = Date.now() + CODEBUDDY_SERVE_WAIT_MS;
    while (true) {
      const cur = this.jobs.getJob(jobId);
      if (!cur.ok || cur.value.status !== 'running') {
        throw new Error('codebuddy --serve 意外退出');
      }
      try {
        return await codebuddyServeApi(base, 'GET', '/api/v1/auth/account/status');
      } catch (cause) {
        if (Date.now() > deadline) {
          throw new Error(
            `codebuddy --serve 启动超时：${cause instanceof Error ? cause.message : String(cause)}`,
          );
        }
        await sleep(500);
      }
    }
  }

  private rememberCodebuddyAccount(payload: Record<string, unknown>): string {
    const a = isPlainRecord(payload['account']) ? payload['account'] : {};
    this.codebuddyAccount = {
      account: String(a['userName'] ?? a['userId'] ?? '').trim(),
      detail: String(a['enterpriseName'] ?? '').trim(),
    };
    return [this.codebuddyAccount.account, this.codebuddyAccount.detail].filter(Boolean).join(' · ');
  }

  private async driveCodebuddyLogin(
    jobId: string,
    base: string,
    method: CodebuddyLoginMethod,
  ): Promise<void> {
    const initial = await this.waitCodebuddyServeStatus(jobId, base);
    if (initial['authenticated'] === true) {
      const label = this.rememberCodebuddyAccount(initial);
      this.jobs.finishJob(jobId, true, label ? `已经登录：${label}` : '已经登录');
      return;
    }
    const res = await codebuddyServeApi(base, 'POST', '/api/v1/auth/account/login', { method });
    const authUrl = typeof res['authUrl'] === 'string' ? res['authUrl'] : '';
    if (!authUrl) {
      const loginErr = typeof res['loginError'] === 'string' ? res['loginError'] : '';
      throw new Error(loginErr || '没有拿到授权链接');
    }
    this.jobs.appendJob(jobId, `\n请在浏览器中打开授权链接：\n${authUrl}\n\n等待授权完成…\n`);
    const deadline = Date.now() + CODEBUDDY_LOGIN_TIMEOUT_MS;
    while (true) {
      const cur = this.jobs.getJob(jobId);
      if (!cur.ok || cur.value.status !== 'running') return;
      await sleep(2000);
      const polled = await codebuddyServeApi(base, 'GET', '/api/v1/auth/account/status').catch(() => null);
      if (polled && polled['authenticated'] === true) {
        const label = this.rememberCodebuddyAccount(polled);
        this.jobs.finishJob(jobId, true, label ? `登录成功：${label}` : '登录成功');
        return;
      }
      if (polled && typeof polled['loginError'] === 'string' && polled['loginError']) {
        throw new Error(polled['loginError']);
      }
      if (Date.now() > deadline) {
        throw new Error('5 分钟内未完成授权，已自动取消');
      }
    }
  }

  async startLogin(engineRaw: string, methodRaw?: unknown): Promise<Result<CliJob, StudioError>> {
    if (!isExternalCliEngine(engineRaw)) {
      return err(makeError('INVALID_COMMAND_PAYLOAD', `不支持的 CLI 引擎: ${engineRaw}`));
    }
    const engine = engineRaw;

    if (engine === 'codebuddy') {
      const method = (
        typeof methodRaw === 'string' && methodRaw.trim() ? methodRaw.trim() : 'iOA'
      ) as CodebuddyLoginMethod;
      if (!CODEBUDDY_LOGIN_METHODS.includes(method)) {
        return err(makeError('INVALID_COMMAND_PAYLOAD', `不支持的 CodeBuddy 登录站点: ${method}`));
      }
      if (this.jobs.runningJob(this.loginKey('codebuddy'))) {
        return err(makeError('CLI_JOB_CONFLICT', 'CodeBuddy 登录正在进行中'));
      }
      const served = await this.startCodebuddyServe(this.loginKey('codebuddy'), 'CodeBuddy 登录', () => {
        this.authCache.delete('codebuddy');
        clearNpmDiscoveryCache();
        this.onEngineChange?.('codebuddy');
      });
      if (!served.ok) return served;
      const { job, base } = served.value;
      void this.driveCodebuddyLogin(job.id, base, method).catch((cause) => {
        this.jobs.finishJob(
          job.id,
          false,
          `登录失败：${cause instanceof Error ? cause.message : String(cause)}`,
        );
      });
      return ok(job);
    }

    const launch = this.resolveLaunchFn(engine);
    if (!launch) {
      return err(makeError('ENGINE_NOT_FOUND', `未检测到 ${EXTERNAL_CLI_ADAPTERS[engine].label}，请先安装`));
    }

    if (engine === 'cursor') {
      return this.jobs.startJob({
        key: this.loginKey('cursor'),
        engine: 'cursor',
        kind: 'login',
        label: 'Cursor 登录',
        cmd: {
          file: launch.command,
          args: [...launch.baseArgs, 'login'],
          display: 'cursor-agent login',
          env: { ...(launch.env ?? {}), NO_OPEN_BROWSER: '1' },
        },
        onEnd: () => {
          this.authCache.delete('cursor');
          clearNpmDiscoveryCache();
          this.onEngineChange?.('cursor');
        },
      });
    }

    if (engine === 'codex') {
      return this.jobs.startJob({
        key: this.loginKey('codex'),
        engine: 'codex',
        kind: 'login',
        label: 'Codex 登录',
        cmd: {
          file: launch.command,
          args: [...launch.baseArgs, 'login', '--device-auth'],
          display: 'codex login --device-auth',
          env: { ...(launch.env ?? {}), NO_OPEN_BROWSER: '1' },
        },
        onEnd: () => {
          this.authCache.delete('codex');
          clearNpmDiscoveryCache();
          this.onEngineChange?.('codex');
        },
      });
    }

    // AGY: pipe-based spawn with acceptsInput=true
    return this.jobs.startJob({
      key: this.loginKey('agy'),
      engine: 'agy',
      kind: 'login',
      label: 'AGY 登录',
      cmd: {
        file: launch.command,
        args: [...launch.baseArgs, 'acp', '--login'],
        display: 'agy acp --login',
        env: {
          ...(launch.env ?? {}),
          NO_OPEN_BROWSER: '1',
          SSH_CONNECTION: process.env['SSH_CONNECTION'] || '1',
        },
        acceptsInput: true,
      },
      onEnd: (finishedJob) => {
        if (finishedJob.status === 'error' && finishedJob.urls.length === 0) {
          this.jobs.appendJob(
            finishedJob.id,
            '\n提示：若当前系统终端要求交互式 TTY，可直接在系统终端执行 `agy acp --login` 完成认证，再点「重新检测」。\n',
          );
        }
        this.authCache.delete('agy');
        clearNpmDiscoveryCache();
        this.onEngineChange?.('agy');
      },
    });
  }

  async logout(engineRaw: string): Promise<Result<EngineAuthStatus, StudioError>> {
    if (!isExternalCliEngine(engineRaw)) {
      return err(makeError('INVALID_COMMAND_PAYLOAD', `不支持的 CLI 引擎: ${engineRaw}`));
    }
    const engine = engineRaw;

    if (engine === 'codebuddy') {
      const served = await this.startCodebuddyServe('logout:codebuddy', 'CodeBuddy 退出登录');
      if (!served.ok) return served;
      const { job, base } = served.value;
      try {
        await this.waitCodebuddyServeStatus(job.id, base);
        await codebuddyServeApi(base, 'POST', '/api/v1/auth/account/logout');
        this.codebuddyAccount = { account: '', detail: '' };
        this.jobs.finishJob(job.id, true, '已退出登录');
      } catch (cause) {
        const msg = cause instanceof Error ? cause.message : String(cause);
        this.jobs.finishJob(job.id, false, msg);
        return err(makeError('INTERNAL_ERROR', `退出登录失败：${msg}`));
      } finally {
        this.authCache.delete('codebuddy');
        clearNpmDiscoveryCache();
        this.onEngineChange?.('codebuddy');
      }
      return this.getAuthStatus('codebuddy', true);
    }

    if (engine === 'cursor') {
      const r = await this.execCli('cursor', ['logout'], { timeoutMs: 30_000 });
      this.authCache.delete('cursor');
      clearNpmDiscoveryCache();
      this.onEngineChange?.('cursor');
      if (r.code !== 0) {
        return err(makeError('INTERNAL_ERROR', r.out || 'cursor-agent logout 失败'));
      }
      return this.getAuthStatus('cursor', true);
    }

    if (engine === 'codex') {
      const r = await this.execCli('codex', ['logout'], { timeoutMs: 30_000 });
      this.authCache.delete('codex');
      clearNpmDiscoveryCache();
      this.onEngineChange?.('codex');
      if (r.code !== 0) {
        return err(makeError('INTERNAL_ERROR', r.out || 'codex logout 失败'));
      }
      return this.getAuthStatus('codex', true);
    }

    // AGY
    const r = await this.execCli('agy', ['-p', '/logout'], { timeoutMs: 30_000 });
    this.authCache.delete('agy');
    clearNpmDiscoveryCache();
    this.onEngineChange?.('agy');
    if (r.code !== 0) {
      return err(makeError('INTERNAL_ERROR', r.out || 'agy 退出登录失败，请在终端运行 agy 后执行 /logout'));
    }
    return this.getAuthStatus('agy', true);
  }

  async setCodebuddyApiKey(
    apiKey: string,
    environment: CodebuddyApiKeyEnv | string,
  ): Promise<Result<EngineAuthStatus, StudioError>> {
    const written = writeCodebuddyApiKey(apiKey, environment, this.codebuddySettingsPath);
    if (!written.ok) return written;
    this.authCache.delete('codebuddy');
    this.onEngineChange?.('codebuddy');
    return this.getAuthStatus('codebuddy', true);
  }

  async clearCodebuddyApiKey(): Promise<Result<EngineAuthStatus, StudioError>> {
    const removed = removeCodebuddyApiKey(this.codebuddySettingsPath);
    if (!removed.ok) return removed;
    this.authCache.delete('codebuddy');
    this.onEngineChange?.('codebuddy');
    return this.getAuthStatus('codebuddy', true);
  }

  disposeAll(): void {
    this.jobs.disposeAll();
  }
}
