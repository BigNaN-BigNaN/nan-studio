import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import type { ServerInfo } from '../packages/protocol/src/system/build.ts';
import {
  acquireDevChannelFileLock,
  heartbeatDevChannelFileLock,
  releaseDevChannelFileLock,
} from '../packages/runtime/src/channels/dev-lock.ts';

const ROOT = resolve(import.meta.dirname, '..');
const SESSIONS_DIR = join(ROOT, '.ns', 'ux-browser');
const PROD_HOME = resolve(homedir(), '.ns');
const DEFAULT_DEV_HOME = resolve(homedir(), '.ns-dev');
export const PROD_PORT = 47120;
const DEV_PORT = 47220;

export interface SessionRecord {
  readonly session: string;
  readonly mode: 'sandbox' | 'dev' | 'url';
  readonly pid: number;
  readonly controlPort: number;
  readonly controlToken: string;
  readonly targetUrl: string;
  readonly sandboxHome?: string;
  readonly sandboxServerPid?: number;
  readonly devLockToken?: string;
  readonly createdAt: string;
}

export function assertNotProdTarget(opts: { readonly home?: string; readonly url?: string }): void {
  if (opts.home && resolve(opts.home).toLowerCase() === PROD_HOME.toLowerCase()) {
    throw new Error(`禁止对 prod 环境（${PROD_HOME}）执行 ux:browser，请使用 --sandbox（默认）或 --dev。`);
  }
  if (opts.url) {
    const parsed = new URL(opts.url);
    if (Number(parsed.port) === PROD_PORT) {
      throw new Error(`禁止对 prod 端口 ${PROD_PORT} 执行 ux:browser，请使用 --sandbox 或 --dev。`);
    }
  }
}

export function sanitizeSessionName(raw?: string): string {
  const clean = (raw ?? 'default')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .slice(0, 40);
  return clean || 'default';
}

export function getSessionFilePath(session: string): string {
  return join(SESSIONS_DIR, `${sanitizeSessionName(session)}.json`);
}

export function parseFlagValue(argv: readonly string[], name: string): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === name && argv[i + 1] !== undefined) {
      return argv[i + 1];
    }
  }
  return undefined;
}

export function hasFlag(argv: readonly string[], name: string): boolean {
  return argv.includes(name);
}

const HELP_TEXT = `用法: pnpm ux:browser <子命令> [参数] [--session <名称>]

子命令:
  start [--sandbox|--dev|--url <URL>] [--home <dir>] [--next <path>] [--viewport <WxH>] [--wait]
      启动持久化交互浏览器会话（默认 --sandbox，基于当前工作树在随机端口隔离预览，不占用 47220）
      --dev 模式会先申请全局唯一 dev-47220 独占锁（严格禁止访问 prod 47120 / ~/.ns）
  goto <URL或路径>             跳转页面
  snapshot                      返回当前页可交互元素编号清单 ([e1], [e2]...)
  click <ref|selector|text>     点击元素
  fill <ref|selector> <文本>    填写输入框
  press <按键>                  按键（如 Enter / Escape / Tab / ArrowDown）
  hover <ref|selector|text>     悬停元素
  screenshot [--out <路径>] [--full]  截取当前视口或整页 PNG
  console                       查看 console.error / warn / pageerror 日志
  network                       查看失败网络请求（HTTP >= 400 或请求异常）
  eval <JS表达式>               在页面上下文执行只读表达式
  viewport <宽>x<高>            调整视口尺寸（如 390x844 / 1440x900）
  status                        查看当前会话状态
  stop                          关闭浏览器、停止沙箱服务并释放资源锁`;

function readSession(session: string): SessionRecord | null {
  const file = getSessionFilePath(session);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as SessionRecord;
  } catch {
    return null;
  }
}

function writeSession(rec: SessionRecord): void {
  mkdirSync(SESSIONS_DIR, { recursive: true });
  writeFileSync(getSessionFilePath(rec.session), `${JSON.stringify(rec, null, 2)}\n`, 'utf8');
}

function removeSession(session: string): void {
  const file = getSessionFilePath(session);
  try {
    if (existsSync(file)) rmSync(file, { force: true });
  } catch {
    // ignore
  }
}

async function launchBrowser(): Promise<Browser> {
  for (const channel of ['msedge', 'chrome'] as const) {
    try {
      return await chromium.launch({ channel, headless: true });
    } catch {
      // try next
    }
  }
  return chromium.launch({ headless: true });
}

async function mintTicketUrl(
  homeDir: string,
  nextPath = '/',
): Promise<{ baseUrl: string; entryUrl: string; info: ServerInfo }> {
  const serverJsonPath = join(homeDir, 'server.json');
  if (!existsSync(serverJsonPath)) {
    throw new Error(`未找到服务信息（${serverJsonPath}）。`);
  }
  const info = JSON.parse(readFileSync(serverJsonPath, 'utf8')) as ServerInfo;
  if (info.port === PROD_PORT) {
    throw new Error(`检测到目标端口为 prod（${PROD_PORT}），已拒绝执行。`);
  }
  const baseUrl = `http://${info.host}:${info.port}`;
  const res = await fetch(`${baseUrl}/api/auth/ticket`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  if (!res.ok) {
    throw new Error(`向 ${baseUrl} 申请登录 ticket 失败（HTTP ${res.status}）`);
  }
  const body = (await res.json()) as { ticket?: string };
  if (!body.ticket) {
    throw new Error('服务端未返回有效 ticket');
  }
  const nextParam = nextPath ? `&next=${encodeURIComponent(nextPath)}` : '';
  return {
    baseUrl,
    entryUrl: `${baseUrl}/auth/redeem?ticket=${encodeURIComponent(body.ticket)}${nextParam}`,
    info,
  };
}

async function waitForServerJson(homeDir: string, timeoutMs = 25_000): Promise<ServerInfo> {
  const path = join(homeDir, 'server.json');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) {
      try {
        const info = JSON.parse(readFileSync(path, 'utf8')) as ServerInfo;
        if (info.port > 0 && info.token) return info;
      } catch {
        // wait until complete
      }
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`等待沙箱服务启动超时（${path}）`);
}

async function stopSandboxChild(child: ChildProcess): Promise<void> {
  if (!child.pid) return;
  // killed only means a signal was sent. Windows can still hold SQLite handles until exit.
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill(signal);
    try {
      await once(child, 'exit', { signal: AbortSignal.timeout(2_000) });
      return;
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError')) throw error;
    }
  }
  throw new Error(`沙箱进程 PID ${child.pid} 强制终止后仍未退出，已跳过目录删除`);
}

async function cleanupSandbox(home: string, child?: ChildProcess): Promise<string | undefined> {
  try {
    if (child) await stopSandboxChild(child);
    await rm(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    return undefined;
  } catch (error) {
    return `沙箱清理失败（${home}）：${error instanceof Error ? error.message : String(error)}`;
  }
}

export async function startSandboxServer(
  sandboxHome: string,
  onSpawn?: (child: ChildProcess) => void,
): Promise<{ child: ChildProcess; info: ServerInfo }> {
  const cliEntry = join(ROOT, 'apps', 'cli', 'src', 'main.ts');
  // The isolated server owns its channel, home and credentials even when an agent launches it.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('NAN_STUDIO_')),
  );
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', cliEntry, 'server', 'run', '--channel', 'test', '--home', sandboxHome, '--port', '0'],
    {
      cwd: ROOT,
      env,
      stdio: 'ignore',
      windowsHide: true,
    },
  );
  onSpawn?.(child);
  try {
    await once(child, 'spawn');
    const info = await waitForServerJson(sandboxHome);
    return { child, info };
  } catch (error) {
    await stopSandboxChild(child);
    throw error;
  }
}

async function runDaemon(args: readonly string[]): Promise<void> {
  const session = sanitizeSessionName(parseFlagValue(args, '--session'));
  const mode = (parseFlagValue(args, '--mode') ?? 'sandbox') as 'sandbox' | 'dev' | 'url';
  const rawUrl = parseFlagValue(args, '--url');
  const rawHome = parseFlagValue(args, '--home');
  const nextPath = parseFlagValue(args, '--next') ?? '/';
  const vpRaw = parseFlagValue(args, '--viewport') ?? '1440x900';
  const waitForLock = hasFlag(args, '--wait');

  assertNotProdTarget({
    ...(rawHome ? { home: rawHome } : {}),
    ...(rawUrl ? { url: rawUrl } : {}),
  });

  const vpMatch = /^(\d{2,5})x(\d{2,5})$/i.exec(vpRaw.trim());
  const vpWidth = vpMatch ? Number(vpMatch[1]) : 1440;
  const vpHeight = vpMatch ? Number(vpMatch[2]) : 900;

  let sandboxHome: string | undefined;
  let sandboxChild: ChildProcess | undefined;
  let devLockToken: string | undefined;
  let devLockHeartbeat: ReturnType<typeof setInterval> | undefined;
  let browser: Browser | undefined;
  let cleanupTask: Promise<string | undefined> | undefined;
  const devHome = resolve(rawHome ?? DEFAULT_DEV_HOME);

  const releaseResources = async () => {
    if (devLockHeartbeat) clearInterval(devLockHeartbeat);
    const browserClosed = browser?.close().catch(() => {});
    const warning = sandboxHome ? await cleanupSandbox(sandboxHome, sandboxChild) : undefined;
    if (devLockToken) {
      releaseDevChannelFileLock(devHome, devLockToken);
    }
    if (readSession(session)?.pid === process.pid) removeSession(session);
    await browserClosed;
    return warning;
  };
  const cleanup = () => (cleanupTask ??= releaseResources());

  const stopOnSignal = () => {
    if (!cleanupTask) void cleanup().then(() => process.exit(0));
  };
  process.on('SIGTERM', stopOnSignal);
  process.on('SIGINT', stopOnSignal);

  const start = async () => {
    let targetBaseUrl = rawUrl ?? '';
    let entryUrl = rawUrl ?? '';
    if (mode === 'dev') {
      assertNotProdTarget({ home: devHome });
      const lockRes = await acquireDevChannelFileLock({
        homeDir: devHome,
        label: `ux:browser (${session})`,
        wait: waitForLock,
        waitTimeoutMs: 60_000,
      });
      if (!lockRes.ok) {
        throw new Error(
          `dev-47220 独占锁已被占用（持有方：${lockRes.holder?.label ?? `PID ${lockRes.holder?.pid ?? '?'}`}），请先等待释放或改用 --sandbox。`,
        );
      }
      devLockToken = lockRes.record.token;
      devLockHeartbeat = setInterval(() => {
        heartbeatDevChannelFileLock(devHome, devLockToken!);
      }, 60_000);
      const minted = await mintTicketUrl(devHome, nextPath);
      if (minted.info.port !== DEV_PORT && minted.info.port === PROD_PORT) {
        throw new Error('拒绝连接 prod 端口 47120');
      }
      targetBaseUrl = minted.baseUrl;
      entryUrl = minted.entryUrl;
    } else if (mode === 'sandbox') {
      sandboxHome = mkdtempSync(join(tmpdir(), `nan-ux-sandbox-${session}-`));
      process.send?.({ sandboxHome });
      await startSandboxServer(sandboxHome, (child) => {
        sandboxChild = child;
      });
      const minted = await mintTicketUrl(sandboxHome, nextPath);
      targetBaseUrl = minted.baseUrl;
      entryUrl = minted.entryUrl;
    }

    browser = await launchBrowser();
    const context = await browser.newContext({ viewport: { width: vpWidth, height: vpHeight } });
    const page: Page = await context.newPage();

    const record = {
      session,
      mode,
      pid: process.pid,
      controlToken: randomBytes(16).toString('hex'),
      targetUrl: targetBaseUrl,
      ...(sandboxHome ? { sandboxHome } : {}),
      ...(sandboxChild?.pid ? { sandboxServerPid: sandboxChild.pid } : {}),
      ...(devLockToken ? { devLockToken } : {}),
    };
    const controlPort = await servePage(page, entryUrl, record, cleanup);
    // Closing the browser during a timeout can also settle the pending navigation.
    if (cleanupTask) throw new Error('会话启动已取消');
    writeSession({ ...record, controlPort, createdAt: new Date().toISOString() });
    return sendToSession(session, { cmd: 'status' });
  };

  // A detached Windows process cannot rely on SIGTERM for graceful cancellation.
  const timeout = new Promise<never>((_, reject) => {
    process.once('message', (message) => {
      if (message === 'timeout') reject(new Error(`启动 ux:browser 会话 "${session}" 超时`));
    });
  });
  process.once('disconnect', stopOnSignal);
  try {
    const status = await Promise.race([start(), timeout]);
    process.off('disconnect', stopOnSignal);
    process.send?.({ status });
  } catch (error) {
    const warning = await cleanup();
    if (warning) {
      if (process.send) process.send({ warning });
      else console.warn(`警告：${warning}`);
    }
    throw error;
  }
}

async function servePage(
  page: Page,
  entryUrl: string,
  record: Pick<SessionRecord, 'session' | 'mode' | 'controlToken' | 'targetUrl'>,
  cleanup: () => Promise<string | undefined>,
): Promise<number> {
  const { session, mode, controlToken, targetUrl: targetBaseUrl } = record;
  const consoleLogs: string[] = [];
  const networkFailures: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error' || msg.type() === 'warning') {
      consoleLogs.push(`[${msg.type()}] ${msg.text()}`);
      if (consoleLogs.length > 200) consoleLogs.shift();
    }
  });
  page.on('pageerror', (err) => {
    consoleLogs.push(`[pageerror] ${err.message}`);
    if (consoleLogs.length > 200) consoleLogs.shift();
  });
  page.on('response', (res) => {
    if (res.status() >= 400) {
      networkFailures.push(`[${res.status()}] ${res.request().method()} ${res.url()}`);
      if (networkFailures.length > 200) networkFailures.shift();
    }
  });
  page.on('requestfailed', (req) => {
    networkFailures.push(`[FAILED] ${req.method()} ${req.url()} (${req.failure()?.errorText ?? 'unknown'})`);
    if (networkFailures.length > 200) networkFailures.shift();
  });

  if (entryUrl) {
    await page.goto(entryUrl, { waitUntil: 'networkidle', timeout: 25_000 }).catch(() => {});
  }

  const resolveLocator = async (refOrSelector: string) => {
    const trimmed = refOrSelector.trim();
    if (/^e\d+$/.test(trimmed)) {
      return page.locator(`[data-ux-ref="${trimmed}"]`).first();
    }
    const isCss = /^[.#[\]]|^(button|a|div|span|input|textarea|select|nav|aside|main|section)\b/.test(
      trimmed,
    );
    if (isCss) return page.locator(trimmed).first();
    return page.getByText(trimmed, { exact: false }).first();
  };

  const handleRequest = async (req: IncomingMessage, res: ServerResponse) => {
    const auth = req.headers.authorization;
    if (auth !== `Bearer ${controlToken}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body =
      chunks.length > 0
        ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>)
        : {};
    const cmd = String(body['cmd'] ?? '');

    const reply = (status: number, payload: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };

    try {
      switch (cmd) {
        case 'status': {
          reply(200, {
            ok: true,
            session,
            mode,
            url: page.url(),
            title: await page.title().catch(() => ''),
            viewport: page.viewportSize(),
            consoleErrors: consoleLogs.length,
            networkFailures: networkFailures.length,
          });
          return;
        }
        case 'goto': {
          const rawTarget = String(body['target'] ?? '/');
          const fullUrl = /^https?:\/\//i.test(rawTarget)
            ? rawTarget
            : new URL(rawTarget, targetBaseUrl || page.url()).toString();
          assertNotProdTarget({ url: fullUrl });
          await page.goto(fullUrl, { waitUntil: 'networkidle', timeout: 25_000 });
          reply(200, { ok: true, url: page.url(), title: await page.title() });
          return;
        }
        case 'snapshot': {
          const snap = await page.evaluate(() => {
            // A previous target may now be hidden, non-interactive or past the snapshot limit.
            for (const el of document.querySelectorAll('[data-ux-ref]')) {
              el.removeAttribute('data-ux-ref');
            }
            const items: string[] = [];
            const els = document.querySelectorAll<HTMLElement>(
              'button, a[href], input, textarea, select, [role="button"], [role="option"], [role="tab"]',
            );
            let idx = 1;
            for (const htmlEl of els) {
              const rect = htmlEl.getBoundingClientRect();
              if (rect.width === 0 || rect.height === 0) continue;
              if (
                !htmlEl.checkVisibility({ visibilityProperty: true, opacityProperty: true }) ||
                getComputedStyle(htmlEl).pointerEvents === 'none' ||
                htmlEl.matches(':disabled') ||
                htmlEl.closest('[inert], [aria-disabled="true"]')
              )
                continue;
              const tag = htmlEl.tagName.toLowerCase();
              const ref = `e${idx++}`;
              htmlEl.setAttribute('data-ux-ref', ref);
              const label = (
                htmlEl.getAttribute('aria-label') ||
                (htmlEl as HTMLInputElement).placeholder ||
                htmlEl.textContent ||
                htmlEl.getAttribute('data-testid') ||
                ''
              )
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, 60);
              const testId = htmlEl.getAttribute('data-testid');
              items.push(`[${ref}] <${tag}> ${label}${testId ? ` (testid=${testId})` : ''}`);
              if (idx > 150) break;
            }
            return {
              url: location.href,
              title: document.title,
              overflowPx: Math.max(0, Math.ceil(document.documentElement.scrollWidth - window.innerWidth)),
              elements: items,
            };
          });
          reply(200, { ok: true, ...snap });
          return;
        }
        case 'click': {
          const target = String(body['target'] ?? '');
          const loc = await resolveLocator(target);
          await loc.click({ timeout: 10_000 });
          await page.waitForTimeout(250);
          reply(200, { ok: true, url: page.url() });
          return;
        }
        case 'fill': {
          const target = String(body['target'] ?? '');
          const value = String(body['value'] ?? '');
          const loc = await resolveLocator(target);
          await loc.fill(value, { timeout: 10_000 });
          reply(200, { ok: true });
          return;
        }
        case 'press': {
          const key = String(body['key'] ?? 'Enter');
          await page.keyboard.press(key);
          await page.waitForTimeout(200);
          reply(200, { ok: true });
          return;
        }
        case 'hover': {
          const target = String(body['target'] ?? '');
          const loc = await resolveLocator(target);
          await loc.hover({ timeout: 10_000 });
          reply(200, { ok: true });
          return;
        }
        case 'screenshot': {
          const outDir = join(ROOT, '.ns', 'ux-shots');
          mkdirSync(outDir, { recursive: true });
          const outPath = resolve(
            String(body['out'] ?? join(outDir, `browser-${session}-${Date.now()}.png`)),
          );
          mkdirSync(resolve(outPath, '..'), { recursive: true });
          await page.screenshot({ path: outPath, fullPage: Boolean(body['full']) });
          reply(200, { ok: true, path: outPath });
          return;
        }
        case 'console': {
          reply(200, { ok: true, logs: consoleLogs });
          return;
        }
        case 'network': {
          reply(200, { ok: true, failures: networkFailures });
          return;
        }
        case 'eval': {
          const expr = String(body['expr'] ?? 'null');
          const value = await page.evaluate((code) => {
            // eslint-disable-next-line no-new-func
            return Function(`"use strict"; return (${code});`)();
          }, expr);
          reply(200, { ok: true, value });
          return;
        }
        case 'viewport': {
          const width = Number(body['width']);
          const height = Number(body['height']);
          if (!Number.isFinite(width) || !Number.isFinite(height) || width < 200 || height < 200) {
            reply(400, { ok: false, error: 'Invalid viewport dimensions' });
            return;
          }
          await page.setViewportSize({ width: Math.round(width), height: Math.round(height) });
          reply(200, { ok: true, viewport: page.viewportSize() });
          return;
        }
        case 'stop': {
          const warning = await cleanup();
          reply(200, { ok: true, warning });
          server.close(() => process.exit(0));
          return;
        }
        default:
          reply(400, { ok: false, error: `Unknown command "${cmd}"` });
      }
    } catch (err) {
      reply(500, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  };

  const server = createServer((req, res) => {
    void handleRequest(req, res);
  });
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => resolveListen());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ux-browser control port');
  }
  return addr.port;
}

async function sendToSession(
  session: string,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const rec = readSession(session);
  if (!rec) {
    throw new Error(`未找到会话 "${session}"。请先运行 "pnpm ux:browser start --session ${session}"。`);
  }
  const res = await fetch(`http://127.0.0.1:${rec.controlPort}/cmd`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${rec.controlToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as Record<string, unknown>;
  if (!res.ok || data['ok'] === false) {
    throw new Error(String(data['error'] ?? `HTTP ${res.status}`));
  }
  return data;
}

async function stopSession(session: string, record: SessionRecord): Promise<boolean> {
  try {
    const result = await sendToSession(session, { cmd: 'stop' });
    if (!result['warning']) return true;
    console.warn(`警告：${result['warning']}`);
  } catch (error) {
    removeSession(session);
    const home = record.sandboxHome ? `（${record.sandboxHome}）` : '';
    console.warn(
      `警告：无法确认会话 "${session}"${home} 已清理：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return false;
}

type StartupMessage =
  { sandboxHome: string } | { status: Record<string, unknown> } | { warning: string } | { error: string };

async function stopUnresponsiveDaemon(child: ChildProcess): Promise<boolean> {
  // Native Node callers need the TS loader for sys-ops' internal .js imports.
  const { tsImport } = await import('tsx/esm/api');
  const { killTree }: typeof import('../packages/sys-ops/src/proc.ts') = await tsImport(
    '../packages/sys-ops/src/proc.ts',
    import.meta.url,
  );
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return false;
  const result = await killTree({ pid: child.pid, graceMs: 1_000 });
  return result.data?.killed === true;
}

async function startDaemon(session: string, args: string[]): Promise<Record<string, unknown>> {
  const child = spawn(process.execPath, args, {
    cwd: ROOT,
    detached: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    windowsHide: true,
  });
  let sandboxHome: string | undefined;
  let failure: string | undefined;
  let warning: string | undefined;
  let forceStop: ReturnType<typeof setTimeout> | undefined;
  let treeStopped: Promise<boolean> | undefined;
  const timeout = setTimeout(() => {
    failure = `启动 ux:browser 会话 "${session}" 超时`;
    if (child.connected) child.send('timeout', () => {});
    // Allow both child exit waits and the directory removal retries to finish.
    forceStop = setTimeout(() => {
      treeStopped = stopUnresponsiveDaemon(child).catch(() => false);
      void treeStopped.then((stopped) => {
        if (!stopped) child.kill('SIGKILL');
      });
    }, 8_000);
  }, 35_000);
  try {
    return await new Promise<Record<string, unknown>>((resolveStart, rejectStart) => {
      child.once('error', rejectStart);
      child.on('message', (message: StartupMessage) => {
        if (
          'sandboxHome' in message &&
          dirname(message.sandboxHome) === tmpdir() &&
          message.sandboxHome.startsWith(join(tmpdir(), `nan-ux-sandbox-${session}-`))
        ) {
          sandboxHome = message.sandboxHome;
        }
        if ('error' in message) failure = message.error;
        if ('warning' in message) warning = message.warning;
        if ('status' in message && !treeStopped) resolveStart(message.status);
      });
      child.once('close', () => {
        rejectStart(new Error(failure ?? `启动 ux:browser 会话 "${session}" 时后台进程意外退出`));
      });
    });
  } catch (error) {
    if (await treeStopped) {
      if (readSession(session)?.pid === child.pid) removeSession(session);
      if (sandboxHome) warning = await cleanupSandbox(sandboxHome);
    }
    if (warning) console.warn(`警告：${warning}`);
    else if (sandboxHome && existsSync(sandboxHome))
      console.warn(`警告：无法确认沙箱已清理（${sandboxHome}）`);
    throw error;
  } finally {
    clearTimeout(timeout);
    clearTimeout(forceStop);
    if (child.connected) child.disconnect();
    child.unref();
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const sub = argv[0];

  if (!sub || sub === '--help' || sub === '-h' || sub === 'help') {
    console.log(HELP_TEXT);
    return;
  }

  if (sub === '__daemon') {
    await runDaemon(argv.slice(1));
    return;
  }

  const session = sanitizeSessionName(parseFlagValue(argv, '--session'));

  if (sub === 'start') {
    const mode: 'sandbox' | 'dev' | 'url' = hasFlag(argv, '--dev')
      ? 'dev'
      : parseFlagValue(argv, '--url')
        ? 'url'
        : 'sandbox';
    const url = parseFlagValue(argv, '--url');
    const home = parseFlagValue(argv, '--home');
    const nextPath = parseFlagValue(argv, '--next');
    const viewport = parseFlagValue(argv, '--viewport');
    assertNotProdTarget({ ...(home ? { home } : {}), ...(url ? { url } : {}) });

    const existing = readSession(session);
    if (existing) await stopSession(session, existing);

    const daemonArgs = [
      '--import',
      'tsx',
      import.meta.filename,
      '__daemon',
      '--session',
      session,
      '--mode',
      mode,
      ...(url ? ['--url', url] : []),
      ...(home ? ['--home', home] : []),
      ...(nextPath ? ['--next', nextPath] : []),
      ...(viewport ? ['--viewport', viewport] : []),
      ...(hasFlag(argv, '--wait') ? ['--wait'] : []),
    ];
    const status = await startDaemon(session, daemonArgs);
    console.log(JSON.stringify(status, null, 2));
    return;
  }

  switch (sub) {
    case 'status':
      console.log(JSON.stringify(await sendToSession(session, { cmd: 'status' }), null, 2));
      return;
    case 'goto':
      console.log(
        JSON.stringify(await sendToSession(session, { cmd: 'goto', target: argv[1] ?? '/' }), null, 2),
      );
      return;
    case 'snapshot': {
      const data = await sendToSession(session, { cmd: 'snapshot' });
      console.log(
        `URL: ${String(data['url'])}  Title: ${String(data['title'])}  横向溢出: ${String(data['overflowPx'])}px`,
      );
      const elements = (data['elements'] as string[]) ?? [];
      for (const line of elements) console.log(line);
      return;
    }
    case 'click':
      console.log(
        JSON.stringify(await sendToSession(session, { cmd: 'click', target: argv[1] ?? '' }), null, 2),
      );
      return;
    case 'fill':
      console.log(
        JSON.stringify(
          await sendToSession(session, { cmd: 'fill', target: argv[1] ?? '', value: argv[2] ?? '' }),
          null,
          2,
        ),
      );
      return;
    case 'press':
      console.log(
        JSON.stringify(await sendToSession(session, { cmd: 'press', key: argv[1] ?? 'Enter' }), null, 2),
      );
      return;
    case 'hover':
      console.log(
        JSON.stringify(await sendToSession(session, { cmd: 'hover', target: argv[1] ?? '' }), null, 2),
      );
      return;
    case 'screenshot': {
      const out = parseFlagValue(argv, '--out');
      const full = hasFlag(argv, '--full');
      console.log(
        JSON.stringify(
          await sendToSession(session, { cmd: 'screenshot', ...(out ? { out } : {}), full }),
          null,
          2,
        ),
      );
      return;
    }
    case 'console':
      console.log(JSON.stringify(await sendToSession(session, { cmd: 'console' }), null, 2));
      return;
    case 'network':
      console.log(JSON.stringify(await sendToSession(session, { cmd: 'network' }), null, 2));
      return;
    case 'eval':
      console.log(
        JSON.stringify(await sendToSession(session, { cmd: 'eval', expr: argv[1] ?? 'null' }), null, 2),
      );
      return;
    case 'viewport': {
      const match = /^(\d{2,5})x(\d{2,5})$/i.exec(argv[1] ?? '');
      if (!match) throw new Error('用法: pnpm ux:browser viewport <宽>x<高>（如 390x844）');
      console.log(
        JSON.stringify(
          await sendToSession(session, {
            cmd: 'viewport',
            width: Number(match[1]),
            height: Number(match[2]),
          }),
          null,
          2,
        ),
      );
      return;
    }
    case 'stop': {
      const record = readSession(session);
      if (!record) {
        console.log(`会话 "${session}" 未运行。`);
        return;
      }
      if (await stopSession(session, record)) console.log(`已停止会话 "${session}" 并释放全部资源锁。`);
      return;
    }
    case 'list': {
      if (!existsSync(SESSIONS_DIR)) {
        console.log('(no active sessions)');
        return;
      }
      const files = readdirSync(SESSIONS_DIR).filter((f) => f.endsWith('.json'));
      console.log(
        files.length === 0 ? '(no active sessions)' : files.map((f) => f.replace(/\.json$/, '')).join('\n'),
      );
      return;
    }
    default:
      throw new Error(`未知子命令 "${sub}"。运行 "pnpm ux:browser --help" 查看用法。`);
  }
}

const isDirectExec =
  process.argv[1] && resolve(process.argv[1]).toLowerCase() === resolve(import.meta.filename).toLowerCase();
if (isDirectExec) {
  main().catch((err: unknown) => {
    const error = err instanceof Error ? err.message : String(err);
    if (process.argv[2] === '__daemon' && process.send) {
      process.send({ error }, () => process.exit(1));
      return;
    }
    console.error(`ux:browser 失败: ${error}`);
    process.exit(1);
  });
}
