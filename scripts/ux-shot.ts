import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { type Browser, chromium } from 'playwright';
import { BUILTIN_THEMES, resolveThemeCssVars } from '../packages/protocol/src/config/theme.ts';
import type { ServerInfo } from '../packages/protocol/src/system/build.ts';

type ViewportName = 'mobile' | 'square' | 'wide';
type ColorScheme = 'dark' | 'light';

interface UxShotOptions {
  readonly name: string;
  readonly next: string;
  readonly url?: string;
  readonly home?: string;
  readonly clicks: readonly string[];
  readonly viewports: readonly ViewportName[];
  readonly schemes: readonly ColorScheme[];
  readonly waitMs: number;
  readonly fullPage: boolean;
  readonly outDir?: string;
  readonly strict: boolean;
}

interface ShotRecord {
  readonly viewport: ViewportName;
  readonly scheme: ColorScheme;
  readonly width: number;
  readonly height: number;
  readonly file: string;
  readonly horizontalOverflowPx: number;
  readonly consoleErrors: readonly string[];
  readonly pageErrors: readonly string[];
}

const ROOT = resolve(import.meta.dirname, '..');
const PROD_HOME = resolve(homedir(), '.ns');
const DEFAULT_DEV_HOME = resolve(homedir(), '.ns-dev');
const PROD_PORT = 47120;

const VIEWPORTS: Readonly<Record<ViewportName, { readonly width: number; readonly height: number }>> = {
  mobile: { width: 390, height: 844 },
  square: { width: 1080, height: 1080 },
  wide: { width: 1440, height: 900 },
};

function parseArgs(argv: readonly string[]): UxShotOptions {
  let name = 'screen';
  let next = '/';
  let url: string | undefined;
  let home: string | undefined;
  const clicks: string[] = [];
  let viewports: ViewportName[] = ['mobile', 'square', 'wide'];
  let schemes: ColorScheme[] = ['dark', 'light'];
  let waitMs = 800;
  let fullPage = false;
  let outDir: string | undefined;
  let strict = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--help' || arg === '-h') {
      console.log(
        [
          '用法: pnpm ux:shot [选项]',
          '  --name <名称>                输出目录后缀（默认 screen）',
          '  --next <路径>                登录后跳转路径（默认 /）',
          '  --url <URL>                  直接访问指定本地 URL（禁止 47120 prod 端口）',
          '  --home <目录>                指定 server.json 所在目录（默认 ~/.ns-dev，禁止 ~/.ns）',
          '  --click <文本或选择器>       依次点击可见文本或 CSS 选择器（可多次传入）',
          '  --viewport <csv>             mobile,square,wide（默认全三画布）',
          '  --scheme <csv>               dark,light（默认深浅双色）',
          '  --wait <ms>                  页面稳定等待毫秒数（默认 800）',
          '  --full                       截取整页长图',
          '  --out <目录>                 自定义输出目录（默认 .ns/ux-shots/<timestamp>-<name>）',
          '  --strict                     发现 console error / pageerror / 横向溢出时退出码非 0',
        ].join('\n'),
      );
      process.exit(0);
    }
    if (arg === '--name' && argv[i + 1]) {
      name = argv[++i]!.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 48) || 'screen';
    } else if (arg === '--next' && argv[i + 1]) {
      next = argv[++i]!;
    } else if (arg === '--url' && argv[i + 1]) {
      url = argv[++i]!;
    } else if (arg === '--home' && argv[i + 1]) {
      home = argv[++i]!;
    } else if (arg === '--click' && argv[i + 1]) {
      clicks.push(argv[++i]!);
    } else if (arg === '--viewport' && argv[i + 1]) {
      const parsed = argv[++i]!.split(',')
        .map((v) => v.trim())
        .filter((v): v is ViewportName => v === 'mobile' || v === 'square' || v === 'wide');
      if (parsed.length > 0) viewports = parsed;
    } else if (arg === '--scheme' && argv[i + 1]) {
      const parsed = argv[++i]!.split(',')
        .map((s) => s.trim())
        .filter((s): s is ColorScheme => s === 'dark' || s === 'light');
      if (parsed.length > 0) schemes = parsed;
    } else if (arg === '--wait' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n >= 0) waitMs = n;
    } else if (arg === '--full') {
      fullPage = true;
    } else if (arg === '--out' && argv[i + 1]) {
      outDir = argv[++i]!;
    } else if (arg === '--strict') {
      strict = true;
    }
  }

  return {
    name,
    next,
    ...(url ? { url } : {}),
    ...(home ? { home } : {}),
    clicks,
    viewports,
    schemes,
    waitMs,
    fullPage,
    ...(outDir ? { outDir } : {}),
    strict,
  };
}

function assertNotProd(targetHome?: string, targetUrl?: string): void {
  if (targetHome && resolve(targetHome).toLowerCase() === PROD_HOME.toLowerCase()) {
    throw new Error(`禁止对 prod 环境（${PROD_HOME}）执行 ux:shot，请改用 dev 通道（~/.ns-dev）。`);
  }
  if (targetUrl) {
    const u = new URL(targetUrl);
    if (Number(u.port) === PROD_PORT) {
      throw new Error(`禁止对 prod 端口 ${PROD_PORT} 执行 ux:shot，请使用 dev 通道（47220）或 dev:web。`);
    }
  }
}

async function resolveTargetUrl(opts: UxShotOptions): Promise<string> {
  if (opts.url) {
    assertNotProd(undefined, opts.url);
    return opts.url;
  }
  const homeDir = resolve(opts.home ?? DEFAULT_DEV_HOME);
  assertNotProd(homeDir, undefined);
  const serverJsonPath = join(homeDir, 'server.json');
  if (!existsSync(serverJsonPath)) {
    throw new Error(
      `未找到 dev 通道服务信息（${serverJsonPath}）。请先运行 "pnpm nan server start"（或 cmd\\start.bat），或通过 --url 指定本地预览地址。`,
    );
  }
  const info = JSON.parse(readFileSync(serverJsonPath, 'utf8')) as ServerInfo;
  if (info.port === PROD_PORT) {
    throw new Error(`检测到目标端口为 prod（${PROD_PORT}），已拒绝执行。`);
  }
  const baseUrl = `http://${info.host}:${info.port}`;
  const ticketRes = await fetch(`${baseUrl}/api/auth/ticket`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${info.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  if (!ticketRes.ok) {
    throw new Error(
      `向 ${baseUrl} 申请一次性登录 ticket 失败（HTTP ${ticketRes.status}）。请确认 dev 服务已正常运行。`,
    );
  }
  const body = (await ticketRes.json()) as { ticket?: string };
  if (!body.ticket) {
    throw new Error(`服务器未返回有效 ticket：${JSON.stringify(body)}`);
  }
  const nextParam = opts.next ? `&next=${encodeURIComponent(opts.next)}` : '';
  return `${baseUrl}/auth/redeem?ticket=${encodeURIComponent(body.ticket)}${nextParam}`;
}

async function launchBrowser(): Promise<Browser> {
  for (const channel of ['msedge', 'chrome'] as const) {
    try {
      return await chromium.launch({ channel, headless: true });
    } catch {
      // try next installed browser channel
    }
  }
  return chromium.launch({ headless: true });
}

function resolveSchemeTheme(scheme: ColorScheme) {
  const preferredId = scheme === 'dark' ? 'slate-blue' : 'paper-amber';
  const found =
    BUILTIN_THEMES.find((t) => t.id === preferredId) ??
    BUILTIN_THEMES.find((t) => t.colorScheme === scheme) ??
    BUILTIN_THEMES[0]!;
  return {
    id: found.id,
    colorScheme: found.colorScheme,
    vars: resolveThemeCssVars(found),
  };
}

async function performClicks(
  page: import('playwright').Page,
  clicks: readonly string[],
  waitMs: number,
): Promise<void> {
  for (const target of clicks) {
    const trimmed = target.trim();
    if (!trimmed) continue;
    const isSelector = /^[.#[\]]|^(button|a|div|span|input|nav|aside|main|section)\b/.test(trimmed);
    const loc = isSelector
      ? page.locator(trimmed).first()
      : page.getByText(trimmed, { exact: false }).first();
    await loc.waitFor({ state: 'visible', timeout: 8000 });
    await loc.click();
    if (waitMs > 0) await page.waitForTimeout(Math.min(waitMs, 600));
  }
}

function makeTimestamp(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const outDir = resolve(opts.outDir ?? join(ROOT, '.ns', 'ux-shots', `${makeTimestamp()}-${opts.name}`));
  mkdirSync(outDir, { recursive: true });

  const browser = await launchBrowser();
  const records: ShotRecord[] = [];

  try {
    for (const viewport of opts.viewports) {
      const size = VIEWPORTS[viewport];
      for (const scheme of opts.schemes) {
        const entryUrl = await resolveTargetUrl(opts);
        const context = await browser.newContext({
          viewport: { width: size.width, height: size.height },
          colorScheme: scheme,
        });
        const page = await context.newPage();
        const consoleErrors: string[] = [];
        const pageErrors: string[] = [];

        page.on('console', (msg) => {
          if (msg.type() === 'error') consoleErrors.push(msg.text());
        });
        page.on('pageerror', (err) => {
          pageErrors.push(err.message);
        });

        try {
          await page.goto(entryUrl, { waitUntil: 'networkidle', timeout: 20_000 });
          if (opts.waitMs > 0) await page.waitForTimeout(opts.waitMs);
          if (opts.clicks.length > 0) {
            await performClicks(page, opts.clicks, opts.waitMs);
          }

          const themePayload = resolveSchemeTheme(scheme);
          await page.evaluate((payload) => {
            const root = document.documentElement;
            for (const [k, v] of Object.entries(payload.vars)) {
              root.style.setProperty(k, v);
            }
            root.dataset['themeId'] = payload.id;
            root.dataset['colorScheme'] = payload.colorScheme;
            root.style.colorScheme = payload.colorScheme;
          }, themePayload);
          await page.waitForTimeout(150);

          const horizontalOverflowPx = await page.evaluate(() => {
            const diff = document.documentElement.scrollWidth - window.innerWidth;
            return diff > 1 ? Math.ceil(diff) : 0;
          });

          const fileName = `${viewport}-${scheme}.png`;
          const filePath = join(outDir, fileName);
          await page.screenshot({ path: filePath, fullPage: opts.fullPage });

          records.push({
            viewport,
            scheme,
            width: size.width,
            height: size.height,
            file: relative(ROOT, filePath).replace(/\\/g, '/'),
            horizontalOverflowPx,
            consoleErrors,
            pageErrors,
          });
        } finally {
          await context.close();
        }
      }
    }
  } finally {
    await browser.close();
  }

  const totalConsoleErrors = records.reduce((acc, r) => acc + r.consoleErrors.length, 0);
  const totalPageErrors = records.reduce((acc, r) => acc + r.pageErrors.length, 0);
  const overflowCount = records.filter((r) => r.horizontalOverflowPx > 0).length;

  const manifest = {
    createdAt: new Date().toISOString(),
    name: opts.name,
    next: opts.next,
    outDir: relative(ROOT, outDir).replace(/\\/g, '/'),
    summary: {
      shots: records.length,
      totalConsoleErrors,
      totalPageErrors,
      overflowCount,
    },
    records,
  };
  writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  console.log(`ux:shot 输出目录: ${manifest.outDir}`);
  for (const r of records) {
    const flags: string[] = [];
    if (r.horizontalOverflowPx > 0) flags.push(`横向溢出 +${r.horizontalOverflowPx}px`);
    if (r.consoleErrors.length > 0) flags.push(`console.error=${r.consoleErrors.length}`);
    if (r.pageErrors.length > 0) flags.push(`pageerror=${r.pageErrors.length}`);
    const status = flags.length === 0 ? 'OK' : `WARN(${flags.join(', ')})`;
    console.log(`  - ${r.file} [${r.width}x${r.height} ${r.scheme}] ${status}`);
  }

  if (opts.strict && (totalConsoleErrors > 0 || totalPageErrors > 0 || overflowCount > 0)) {
    console.error('ux:shot: strict 模式检测到页面异常或横向溢出。');
    process.exit(1);
  }
}

main().catch((err: unknown) => {
  console.error(`ux:shot 失败: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
