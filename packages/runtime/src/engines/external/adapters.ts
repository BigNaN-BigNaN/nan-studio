import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve, sep } from 'node:path';
import type { TurnRequest } from '@nan-studio/engine';
import type {
  EngineAuthInfo,
  EngineCapabilities,
  EngineModelOption,
  ExternalCliEngineId,
} from '@nan-studio/protocol';

export interface LaunchSpec {
  readonly command: string;
  readonly baseArgs: readonly string[];
  readonly displayPath: string;
  readonly env?: Readonly<Record<string, string>>;
}

export interface InvocationSpec {
  readonly args: readonly string[];
  readonly stdin?: string;
  readonly env?: Readonly<Record<string, string>>;
}

export interface ProbeExecResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export type ProbeExecFn = (
  launch: LaunchSpec,
  args: readonly string[],
  timeoutMs?: number,
) => Promise<ProbeExecResult>;

export interface ExternalCliAdapter {
  readonly id: ExternalCliEngineId;
  readonly label: string;
  readonly loginHint: string;
  readonly capabilities: EngineCapabilities;
  readonly fallbackModels: readonly string[];
  readonly fallbackModelOptions: readonly EngineModelOption[];
  resolveLaunch(): LaunchSpec | null;
  buildInvocation(
    req: TurnRequest,
    prompt: string,
    imagePaths: readonly string[],
    runtimeDir: string,
  ): InvocationSpec;
  parseModels?(stdout: string): readonly string[];
  parseModelOptions?(stdout: string): readonly EngineModelOption[];
  probeArgs(): readonly string[];
  modelListArgs?(): readonly string[] | null;
  probeAuth?(
    launch: LaunchSpec,
    execProbe: ProbeExecFn,
    modelListRes?: ProbeExecResult,
  ): Promise<EngineAuthInfo>;
}

const WIN_BATCH_RE = /\.(cmd|bat)$/i;
const WIN_DIRECT_EXE_SHIM_RE = /^@?["']?((?:[A-Za-z]:[\\/]|%~dp0[\\/]?)[^"'\r\n]+?\.exe)["']?\s+%\*\s*$/i;
const CURSOR_GUI_SHIM_RE = /[\\/]resources[\\/]app[\\/]bin[\\/]/i;

export const AGY_LAUNCH_ENV: Readonly<Record<string, string>> = {
  AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
};

const IS_WIN = process.platform === 'win32';
const LATEST_VERSION_TTL_MS = 10 * 60 * 1000;

export const NPM_CLI_PACKAGES: Partial<Record<ExternalCliEngineId, string>> = {
  codebuddy: '@tencent-ai/codebuddy-code',
  codex: '@openai/codex',
};

export function isWindowsBatchFile(command: string, platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32' && WIN_BATCH_RE.test(command.trim());
}
function isFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export interface WorktreeGitDirs {
  readonly gitDir: string;
  readonly commonDir: string;
}

/**
 * Resolve the underlying `.git` worktree directory and common git directory when `cwd`
 * is a git worktree whose `.git` entry is a `gitdir: ...` pointer file.
 * Allowing external CLIs read/dir access to `commonDir` prevents sandbox denials on git commands.
 */
export function resolveWorktreeGitDirs(cwd: string): WorktreeGitDirs | null {
  try {
    const dotGitPath = join(cwd, '.git');
    if (!existsSync(dotGitPath) || !statSync(dotGitPath).isFile()) return null;
    const raw = readFileSync(dotGitPath, 'utf8');
    const m = /^gitdir:\s*(.+)$/im.exec(raw);
    if (!m?.[1]) return null;
    const gitDir = resolve(cwd, m[1].trim());
    let commonDir = gitDir;
    const commonDirFile = join(gitDir, 'commondir');
    if (existsSync(commonDirFile) && statSync(commonDirFile).isFile()) {
      const relCommon = readFileSync(commonDirFile, 'utf8').trim();
      if (relCommon) {
        commonDir = resolve(gitDir, relCommon);
      }
    }
    if (!existsSync(commonDir)) return null;
    return { gitDir, commonDir };
  } catch {
    return null;
  }
}

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const ANSI_CSI_RE = new RegExp(`${ESC}\\[[0-9;?]*[A-Za-z]`, 'g');
const ANSI_OSC_RE = new RegExp(`${ESC}\\][^${BEL}]*${BEL}`, 'g');

export function stripAnsi(s: string): string {
  return String(s || '')
    .replace(ANSI_CSI_RE, '')
    .replace(ANSI_OSC_RE, '')
    .replace(/\r/g, '');
}

export const READ_ONLY_HEADLESS_COMMAND_DISABLED_HINT = '当前为只读模式，平台已禁用命令执行（无审批弹窗）';

const HEADLESS_PERMISSION_DENIED_RE =
  /no\s+output\s+produced|auto-denied|cannot\s+prompt\s+for|permission\s+check\s+failed|disallowed\s+tool|tool\s+is\s+not\s+allowed|not\s+allowed\s+in\s+(?:plan|read[-_\s]?only)\s+mode/i;

export function isHeadlessPermissionDeniedText(text: string): boolean {
  return HEADLESS_PERMISSION_DENIED_RE.test(stripAnsi(text));
}

export function formatReadOnlyHeadlessDeniedLog(adapterLabel: string): string {
  return `[${adapterLabel}] ${READ_ONLY_HEADLESS_COMMAND_DISABLED_HINT}；headless 拦截日志属预期行为，请改用只读文件工具或在可控工作分支执行。`;
}

export function formatHeadlessPermissionDeniedMessage(opts: {
  readonly adapterLabel: string;
  readonly permissionMode: TurnRequest['permission']['mode'];
  readonly detailLine?: string;
  readonly emptyOutput?: boolean;
}): string {
  const modeNote =
    opts.permissionMode === 'read_only' ? `（${READ_ONLY_HEADLESS_COMMAND_DISABLED_HINT}）` : '';
  const emptyNote = opts.emptyOutput ? '，未产生回复' : '';
  const detail = opts.detailLine?.trim() ? `：${opts.detailLine.trim()}` : '';
  return `${opts.adapterLabel} 无头模式因权限被自动拦截而提前终止${modeNote}${emptyNote}${detail}`;
}

export function extractCliVersion(raw: string): string {
  const firstLine =
    stripAnsi(raw)
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean) ?? '';
  if (!firstLine) return '';
  const cursorMatch = /\b(\d{4}\.\d{1,2}\.\d{1,2}(?:-\d{2}-\d{2}-\d{2})?-[a-f0-9]+)\b/i.exec(firstLine);
  if (cursorMatch?.[1]) return cursorMatch[1];
  const semverMatch = /\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/.exec(firstLine);
  if (semverMatch?.[1]) return semverMatch[1];
  return firstLine.slice(0, 64);
}

function windowsPathExts(): string[] {
  const raw = (process.env['PATHEXT'] ?? process.env['PathExt'] ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.startsWith('.'));
  const ordered: string[] = [];
  for (const pref of ['.exe', '.com']) {
    if (raw.includes(pref) || raw.length === 0) ordered.push(pref);
  }
  for (const ext of raw) {
    if (!ordered.includes(ext)) ordered.push(ext);
  }
  return ordered.length > 0 ? ordered : ['.exe', '.com', '.cmd', '.bat'];
}

function unwrapWindowsBatchToExe(filePath: string): string | null {
  if (!WIN_BATCH_RE.test(filePath) || !isFile(filePath)) return null;
  const siblingExe = filePath.replace(WIN_BATCH_RE, '.exe');
  if (isFile(siblingExe)) return siblingExe;
  try {
    const st = statSync(filePath);
    if (st.size > 0 && st.size <= 8192) {
      const lines = readFileSync(filePath, 'utf8')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !/^(@?echo\s+off|rem\b|::|setlocal\b|endlocal\b)/i.test(l));
      if (lines.length === 1 && lines[0]) {
        const m = WIN_DIRECT_EXE_SHIM_RE.exec(lines[0]);
        if (m?.[1]) {
          const rawTarget = m[1];
          const resolved = /^%~dp0/i.test(rawTarget)
            ? join(dirname(filePath), rawTarget.replace(/^%~dp0[\\/]?/i, ''))
            : rawTarget;
          if (isFile(resolved)) return resolved;
        }
      }
    }
  } catch {
    // ignore
  }
  return null;
}

function findOnPath(names: readonly string[], accept?: (candidate: string) => boolean): string | null {
  const pathEnv = process.env['PATH'] ?? process.env['Path'] ?? process.env['path'] ?? '';
  if (!pathEnv) return null;
  const dirs = pathEnv
    .split(delimiter)
    .map((d) => d.trim().replace(/^"+|"+$/g, ''))
    .filter(Boolean);

  if (process.platform !== 'win32') {
    for (const dir of dirs) {
      for (const name of names) {
        const candidate = join(dir, name);
        if (isFile(candidate) && (!accept || accept(candidate))) return candidate;
      }
    }
    return null;
  }

  const exts = windowsPathExts();
  for (const dir of dirs) {
    let dirBatchFallback: string | null = null;
    for (const name of names) {
      const hasExt = /\.[a-z0-9]+$/i.test(name);
      const candidates = hasExt ? [join(dir, name)] : exts.map((ext) => join(dir, `${name}${ext}`));
      for (const candidate of candidates) {
        if (!isFile(candidate)) continue;
        if (accept && !accept(candidate)) continue;
        if (WIN_BATCH_RE.test(candidate)) {
          const exe = unwrapWindowsBatchToExe(candidate);
          if (exe) return exe;
          if (!dirBatchFallback) dirBatchFallback = candidate;
          continue;
        }
        return candidate;
      }
    }
    if (dirBatchFallback) return dirBatchFallback;
  }
  return null;
}

function unwrapNpmGlobalScript(binPath: string): LaunchSpec {
  if (process.platform === 'win32' && WIN_BATCH_RE.test(binPath)) {
    const exe = unwrapWindowsBatchToExe(binPath);
    if (exe) {
      return { command: exe, baseArgs: [], displayPath: exe };
    }
    try {
      const text = readFileSync(binPath, 'utf8');
      const m = /node_modules[\\/]([^\s"']+)/i.exec(text);
      if (m?.[1]) {
        const rel = m[1].replace(/[\\/"']+$/g, '');
        const resolved = join(dirname(binPath), 'node_modules', rel);
        if (isFile(resolved) && !resolved.endsWith('.exe')) {
          return { command: process.execPath, baseArgs: [resolved], displayPath: resolved };
        }
      }
    } catch {
      // fallback to cmd.exe
    }
    return { command: 'cmd.exe', baseArgs: ['/d', '/c', binPath], displayPath: binPath };
  }
  return { command: binPath, baseArgs: [], displayPath: binPath };
}

function cursorVersionKey(name: string): number {
  const head = name.split('-')[0] ?? '';
  const [y = '0', m = '0', d = '0'] = head.split('.');
  return Number(y + m.padStart(2, '0') + d.padStart(2, '0'));
}

function resolveCursorVersionsDir(baseDir: string): LaunchSpec | null {
  const versionsDir = join(baseDir, 'versions');
  if (existsSync(versionsDir)) {
    try {
      const dirs = readdirSync(versionsDir)
        .filter((n) => /^\d{4}\.\d{1,2}\.\d{1,2}/.test(n))
        .sort((a, b) => cursorVersionKey(b) - cursorVersionKey(a) || b.localeCompare(a));
      for (const latest of dirs) {
        const dir = join(versionsDir, latest);
        const nodeExe = join(dir, 'node.exe');
        const indexJs = join(dir, 'index.js');
        if (isFile(nodeExe) && isFile(indexJs)) {
          return {
            command: nodeExe,
            baseArgs: [indexJs],
            displayPath: indexJs,
            env: { CURSOR_INVOKED_AS: 'cursor-agent.cmd' },
          };
        }
      }
    } catch {
      // ignore
    }
  }
  const directNode = join(baseDir, 'node.exe');
  const directIndex = join(baseDir, 'index.js');
  if (isFile(directNode) && isFile(directIndex)) {
    return {
      command: directNode,
      baseArgs: [directIndex],
      displayPath: directIndex,
      env: { CURSOR_INVOKED_AS: 'cursor-agent.cmd' },
    };
  }
  return null;
}

let cachedNpmRoots: string[] | null = null;

export function clearNpmDiscoveryCache(): void {
  cachedNpmRoots = null;
}

function globalNpmRoots(): string[] {
  if (cachedNpmRoots) return cachedNpmRoots;
  const roots: string[] = [];
  const appData = process.env['APPDATA'] ?? process.env['AppData'];
  if (appData) roots.push(join(appData, 'npm', 'node_modules'));
  const hasKnownPkg = roots.some(
    (r) =>
      isFile(join(r, '@tencent-ai', 'codebuddy-code', 'bin', 'codebuddy')) ||
      isFile(join(r, '@openai', 'codex', 'bin', 'codex.js')),
  );
  if (!hasKnownPkg && process.env['VITEST'] !== 'true' && process.env['NAN_DISABLE_NPM_CHECK'] !== '1') {
    try {
      const out = execFileSync(IS_WIN ? 'npm.cmd' : 'npm', ['root', '-g'], {
        encoding: 'utf8',
        shell: IS_WIN,
        timeout: 8000,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      }).trim();
      if (out && !roots.includes(out)) roots.push(out);
    } catch {
      // ignore
    }
  }
  cachedNpmRoots = roots;
  return roots;
}

function resolveGlobalNpmEntry(pkgParts: readonly string[], binParts: readonly string[]): string | null {
  for (const root of globalNpmRoots()) {
    const candidate = join(root, ...pkgParts, ...binParts);
    if (isFile(candidate)) return candidate;
  }
  return null;
}

function parseSemverTuple(s: string): [number, number, number] | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(s);
  return m?.[1] && m[2] && m[3] ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function isVersionOlder(installed: string, latest: string): boolean {
  const a = parseSemverTuple(installed);
  const b = parseSemverTuple(latest);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) {
    if (a[i]! !== b[i]!) return a[i]! < b[i]!;
  }
  return false;
}

const latestVersionCache = new Map<string, { readonly at: number; readonly version: string }>();
const latestVersionPending = new Set<string>();

export function getCachedNpmLatestVersion(pkg: string, force = false): string {
  const hit = latestVersionCache.get(pkg);
  if (process.env['VITEST'] === 'true' || process.env['NAN_DISABLE_NPM_CHECK'] === '1') {
    return hit?.version ?? '';
  }
  if (force || !hit || Date.now() - hit.at >= LATEST_VERSION_TTL_MS) {
    if (!latestVersionPending.has(pkg)) {
      latestVersionPending.add(pkg);
      execFile(
        IS_WIN ? 'npm.cmd' : 'npm',
        ['view', pkg, 'version'],
        { timeout: 15_000, windowsHide: true, shell: IS_WIN },
        (err, stdout) => {
          const v =
            String(stdout ?? '')
              .trim()
              .split(/\r?\n/)
              .pop() ?? '';
          latestVersionCache.set(pkg, {
            at: Date.now(),
            version: err || !/^\d+\.\d+\.\d+/.test(v) ? '' : v,
          });
          latestVersionPending.delete(pkg);
        },
      );
    }
  }
  return hit?.version ?? '';
}

const BARE_MODEL_ID_RE = /^[A-Za-z0-9._:/-]+$/;

export function parseAgyModelOptions(raw: string): readonly EngineModelOption[] {
  const seen = new Set<string>();
  const out: EngineModelOption[] = [];
  const lines = stripAnsi(raw)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (const line of lines) {
    if (!line.includes('\t')) continue;
    const [id, label] = line.split('\t');
    const cleanId = id?.trim();
    if (!cleanId || !BARE_MODEL_ID_RE.test(cleanId) || seen.has(cleanId)) continue;
    seen.add(cleanId);
    out.push({ id: cleanId, label: label?.trim() || cleanId });
  }
  if (out.length > 0) return out;

  for (const line of lines) {
    if (/^(Available|Fetching|Error\b|Please\b|Usage:)/i.test(line)) continue;
    if (!BARE_MODEL_ID_RE.test(line) || seen.has(line)) continue;
    seen.add(line);
    out.push({ id: line, label: line });
  }
  return out;
}

export function parseCursorModelOptions(raw: string): readonly EngineModelOption[] {
  const seen = new Set<string>();
  const out: EngineModelOption[] = [];
  const lines = stripAnsi(raw)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (const line of lines) {
    const m = /^([\w.\-:[\]=,/]+)\s+-\s+(.+)$/.exec(line);
    if (!m?.[1] || !m[2]) continue;
    const id = m[1].trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const cleanLabel =
      m[2].replace(/\s*\((?:current|default)(?:\s*,\s*(?:current|default))*\)\s*$/i, '').trim() || id;
    out.push({ id, label: cleanLabel });
  }
  if (out.length > 0) return out;

  for (const line of lines) {
    if (/^(Available|No|Tip:|Error\b|Usage:)/i.test(line)) continue;
    if (!BARE_MODEL_ID_RE.test(line) || seen.has(line)) continue;
    seen.add(line);
    out.push({ id: line, label: line });
  }
  return out;
}

export function parseCodebuddyModelOptions(raw: string): readonly EngineModelOption[] {
  const flat = stripAnsi(raw).replace(/\r?\n\s*/g, ' ');
  const curMatch = /Currently supported:\s*\(([^)]+)\)/i.exec(flat);
  const fallbackMatch = /--model\s+<model>\s+\((?:default:\s*)?([^)]+)\)/i.exec(flat);
  const matched = curMatch?.[1] ?? fallbackMatch?.[1];
  if (!matched) return [];
  const seen = new Set<string>();
  const out: EngineModelOption[] = [];
  for (const part of matched.split(',')) {
    const id = part.trim();
    if (!BARE_MODEL_ID_RE.test(id)) return [];
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, label: id });
  }
  return out;
}

function readCodebuddyKeyConfigured(): { readonly configured: boolean; readonly detail: string } {
  if (process.env['CODEBUDDY_API_KEY']?.trim()) {
    return { configured: true, detail: '使用环境变量 CODEBUDDY_API_KEY' };
  }
  if (process.env['CODEBUDDY_AUTH_TOKEN']?.trim()) {
    return { configured: true, detail: '使用环境变量 CODEBUDDY_AUTH_TOKEN' };
  }
  try {
    const settingsPath = join(homedir(), '.codebuddy', 'settings.json');
    if (existsSync(settingsPath)) {
      const parsed = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
        env?: Record<string, unknown>;
      };
      const envObj = parsed?.env;
      if (envObj && typeof envObj === 'object') {
        if (typeof envObj['CODEBUDDY_API_KEY'] === 'string' && envObj['CODEBUDDY_API_KEY'].trim()) {
          return { configured: true, detail: '使用 ~/.codebuddy/settings.json 中的 CODEBUDDY_API_KEY' };
        }
        if (typeof envObj['CODEBUDDY_AUTH_TOKEN'] === 'string' && envObj['CODEBUDDY_AUTH_TOKEN'].trim()) {
          return { configured: true, detail: '使用 ~/.codebuddy/settings.json 中的 CODEBUDDY_AUTH_TOKEN' };
        }
      }
    }
  } catch {
    // ignore
  }
  return { configured: false, detail: '' };
}

export const AGY_READONLY_SETTINGS_JSON = JSON.stringify({
  permissions: {
    allow: [
      'command(git status*)',
      'command(git log*)',
      'command(git diff*)',
      'command(git show*)',
      'command(git branch*)',
      'command(git rev-parse*)',
      'command(git rev-list*)',
      'command(git tag*)',
      'command(git describe*)',
      'command(git remote*)',
      'command(git ls-files*)',
      'command(git stash list*)',
      'command(git config --get*)',
      'command(git config --list*)',
      'command(rg *)',
      'command(Get-ChildItem*)',
      'command(Select-Object*)',
      'command(Select-String*)',
      'command(Get-Content*)',
      'command(ls*)',
      'command(dir*)',
      'command(cat*)',
      'command(find *)',
      'command(grep *)',
      'command(head *)',
      'command(tail *)',
      'command(pwd*)',
    ],
  },
});

const AGY_FALLBACK_MODEL_OPTIONS: readonly EngineModelOption[] = [
  { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
  { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
  { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
  { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)' },
  { id: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)' },
];

export const agyAdapter: ExternalCliAdapter = {
  id: 'agy',
  label: 'AGY CLI',
  loginHint: '请在终端执行 agy login 登录，或配置环境变量 GEMINI_API_KEY。',
  fallbackModelOptions: AGY_FALLBACK_MODEL_OPTIONS,
  fallbackModels: AGY_FALLBACK_MODEL_OPTIONS.map((m) => m.id),
  capabilities: {
    resume: true,
    permissionModes: ['read_only', 'auto'],
    toolFilter: 'coarse',
    systemPrompt: 'fold_into_prompt',
    images: 'via_file',
    mcp: 'via_assets_sync',
  },
  resolveLaunch() {
    const withAgyEnv = (spec: LaunchSpec): LaunchSpec => ({
      ...spec,
      env: { ...(spec.env ?? {}), ...AGY_LAUNCH_ENV },
    });
    const override = process.env['NAN_AGY_BIN']?.trim();
    if (override && isFile(override)) {
      return withAgyEnv(unwrapNpmGlobalScript(override));
    }
    const localExe =
      process.platform === 'win32'
        ? join(process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local'), 'agy', 'bin', 'agy.exe')
        : join(homedir(), '.local', 'bin', 'agy');
    const found = findOnPath(['agy']);
    if (found) {
      return withAgyEnv(unwrapNpmGlobalScript(found));
    }
    if (isFile(localExe)) {
      return withAgyEnv({ command: localExe, baseArgs: [], displayPath: localExe });
    }
    return null;
  },
  probeArgs: () => ['--version'],
  modelListArgs: () => ['models'],
  parseModelOptions: parseAgyModelOptions,
  parseModels: (out) => parseAgyModelOptions(out).map((m) => m.id),
  async probeAuth(_launch, _execProbe, modelListRes) {
    if (process.env['GEMINI_API_KEY']?.trim()) {
      return {
        status: 'authenticated',
        detail: '已配置环境变量 GEMINI_API_KEY',
      };
    }
    if (modelListRes) {
      const combined = stripAnsi(`${modelListRes.stdout}\n${modelListRes.stderr}`).trim();
      const unauth =
        /auth(?:entication)?\s+required|not\s+logged\s+in|unauthenticated|please\s+sign\s+in|sign\s+in|login/i.test(
          combined,
        );
      if (modelListRes.code === 0 && modelListRes.stdout.trim() && !unauth) {
        return {
          status: 'authenticated',
          detail: '已通过 AGY 系统凭据登录',
        };
      }
      return {
        status: 'unauthenticated',
        detail: combined.slice(0, 180) || 'AGY 尚未登录或凭据无效',
        loginHint: agyAdapter.loginHint,
      };
    }
    return {
      status: 'unknown',
      detail: '尚未验证登录态（点击「探测全部引擎」检查）',
      loginHint: agyAdapter.loginHint,
    };
  },
  buildInvocation(req, prompt) {
    const args: string[] = ['--output-format', 'stream-json', '--disable-slash-commands'];
    const wtGit = resolveWorktreeGitDirs(req.cwd);
    if (wtGit) {
      args.push('--add-dir', wtGit.commonDir);
      if (wtGit.gitDir !== wtGit.commonDir && !wtGit.gitDir.startsWith(`${wtGit.commonDir}${sep}`)) {
        args.push('--add-dir', wtGit.gitDir);
      }
    }
    if (req.permission.mode === 'auto') {
      args.push('--dangerously-skip-permissions');
    } else {
      // Headless AGY without `--dangerously-skip-permissions` stays in `request-review` (blocking writes);
      // omit `--mode plan` (matches legacy plugin) so `--settings` read-only allow-rules take effect cleanly.
      args.push('--settings', AGY_READONLY_SETTINGS_JSON);
    }
    if (req.model && req.model !== 'default') {
      args.push('--model', req.model);
    }
    if (req.session.mode === 'resume') {
      args.push('--resume', req.session.sessionId);
    }

    let stdin: string | undefined;
    if (prompt.length <= 6000) {
      args.push(`-p=${prompt}`);
    } else {
      args.push('--input-format', 'stream-json', '-p=');
      stdin = `${JSON.stringify({ event: 'user', message: { role: 'user', content: prompt } })}\n`;
    }

    return {
      args,
      ...(stdin !== undefined ? { stdin } : {}),
      env: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
    };
  },
};

const CURSOR_FALLBACK_MODEL_OPTIONS: readonly EngineModelOption[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'composer-2.5', label: 'Composer 2.5' },
  { id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex' },
  { id: 'claude-sonnet-5-thinking-high', label: 'Claude Sonnet 5 Thinking' },
];

export const cursorAdapter: ExternalCliAdapter = {
  id: 'cursor',
  label: 'Cursor CLI',
  loginHint: '请在终端执行 cursor-agent login 登录，或配置环境变量 CURSOR_API_KEY。',
  fallbackModelOptions: CURSOR_FALLBACK_MODEL_OPTIONS,
  fallbackModels: CURSOR_FALLBACK_MODEL_OPTIONS.map((m) => m.id),
  capabilities: {
    resume: true,
    permissionModes: ['read_only', 'auto'],
    toolFilter: 'none',
    systemPrompt: 'fold_into_prompt',
    images: 'via_file',
    mcp: 'via_assets_sync',
  },
  resolveLaunch() {
    const override = process.env['NAN_CURSOR_BIN']?.trim();
    if (override && isFile(override)) {
      return unwrapNpmGlobalScript(override);
    }
    const localCursorDir =
      process.platform === 'win32'
        ? join(process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local'), 'cursor-agent')
        : null;

    // 1. Prefer PATH `cursor-agent` or `cursor` in PATH order, excluding Electron IDE GUI wrapper
    const found = findOnPath(['cursor-agent', 'cursor'], (candidate) => !CURSOR_GUI_SHIM_RE.test(candidate));
    if (found) {
      if (
        process.platform === 'win32' &&
        localCursorDir &&
        found.toLowerCase().startsWith(localCursorDir.toLowerCase())
      ) {
        const direct = resolveCursorVersionsDir(localCursorDir);
        if (direct) return direct;
      }
      return unwrapNpmGlobalScript(found);
    }

    // 2. Fallback to %LOCALAPPDATA%\cursor-agent\versions\<latest> on Windows
    if (localCursorDir) {
      const direct = resolveCursorVersionsDir(localCursorDir);
      if (direct) return direct;
    }
    return null;
  },
  probeArgs: () => ['--version'],
  modelListArgs: () => ['--list-models'],
  parseModelOptions: parseCursorModelOptions,
  parseModels: (out) => parseCursorModelOptions(out).map((m) => m.id),
  async probeAuth(launch, execProbe) {
    if (process.env['CURSOR_API_KEY']?.trim() || process.env['GROK_BUILD_API_KEY']?.trim()) {
      return {
        status: 'authenticated',
        detail: '已配置环境变量 CURSOR_API_KEY',
      };
    }
    const r = await execProbe(launch, ['status'], 4000);
    const out = stripAnsi(`${r.stdout}\n${r.stderr}`).trim();
    const m = /Logged in as\s+(\S+)/i.exec(out);
    if (m?.[1]) {
      return {
        status: 'authenticated',
        account: m[1],
        detail: `已登录（${m[1]}）`,
      };
    }
    return {
      status: 'unauthenticated',
      detail: out.split('\n').find(Boolean)?.slice(0, 180) || 'Cursor CLI 未登录',
      loginHint: cursorAdapter.loginHint,
    };
  },
  buildInvocation(req, prompt) {
    const args: string[] = ['-p', '--trust'];
    if (req.permission.mode === 'auto') {
      args.push('--force', '--approve-mcps');
    } else {
      args.push('--mode', 'plan', '--approve-mcps');
    }
    args.push('--output-format', 'stream-json', '--stream-partial-output');
    if (req.model && req.model !== 'default') args.push('--model', req.model);
    if (req.session.mode === 'resume') args.push('--resume', req.session.sessionId);
    return { args, stdin: prompt };
  },
};

const CODEBUDDY_FALLBACK_MODEL_OPTIONS: readonly EngineModelOption[] = [
  { id: 'claude-sonnet-5', label: 'claude-sonnet-5' },
  { id: 'claude-opus-5', label: 'claude-opus-5' },
  { id: 'gemini-3.1-pro', label: 'gemini-3.1-pro' },
  { id: 'gpt-5.4', label: 'gpt-5.4' },
  { id: 'deepseek-v4-pro-ioa', label: 'deepseek-v4-pro-ioa' },
];

export const codebuddyAdapter: ExternalCliAdapter = {
  id: 'codebuddy',
  label: 'CodeBuddy CLI',
  loginHint:
    '请在终端运行 codebuddy 完成登录，或在 ~/.codebuddy/settings.json / 环境变量配置 CODEBUDDY_API_KEY。',
  fallbackModelOptions: CODEBUDDY_FALLBACK_MODEL_OPTIONS,
  fallbackModels: CODEBUDDY_FALLBACK_MODEL_OPTIONS.map((m) => m.id),
  capabilities: {
    resume: true,
    permissionModes: ['read_only', 'auto'],
    toolFilter: 'fine',
    systemPrompt: 'fold_into_prompt',
    images: 'via_file',
    mcp: 'via_assets_sync',
  },
  resolveLaunch() {
    const override = process.env['NAN_CODEBUDDY_BIN']?.trim();
    if (override && isFile(override)) {
      return unwrapNpmGlobalScript(override);
    }
    const found = findOnPath(['codebuddy']);
    if (found) return unwrapNpmGlobalScript(found);
    const npmEntry = resolveGlobalNpmEntry(['@tencent-ai', 'codebuddy-code'], ['bin', 'codebuddy']);
    if (npmEntry) {
      return { command: process.execPath, baseArgs: [npmEntry], displayPath: npmEntry };
    }
    return null;
  },
  probeArgs: () => ['--version'],
  modelListArgs: () => ['--help'],
  parseModelOptions: parseCodebuddyModelOptions,
  parseModels: (out) => parseCodebuddyModelOptions(out).map((m) => m.id),
  async probeAuth() {
    const keyState = readCodebuddyKeyConfigured();
    if (keyState.configured) {
      return {
        status: 'authenticated',
        detail: keyState.detail,
      };
    }
    const localStorageDir = join(homedir(), '.codebuddy', 'local_storage');
    if (existsSync(localStorageDir)) {
      return {
        status: 'unknown',
        detail: '已检测到本地 ~/.codebuddy 配置（未配置 API Key，请确认终端已登录）',
        loginHint: codebuddyAdapter.loginHint,
      };
    }
    return {
      status: 'unauthenticated',
      detail: '未检测到 CODEBUDDY_API_KEY 或登录配置',
      loginHint: codebuddyAdapter.loginHint,
    };
  },
  buildInvocation(req, prompt) {
    const args: string[] = ['-p'];
    const wtGit = resolveWorktreeGitDirs(req.cwd);
    if (wtGit) {
      args.push('--add-dir', wtGit.commonDir);
    }
    if (req.permission.mode === 'auto') {
      args.push('-y');
    } else {
      args.push('--permission-mode', 'plan', '--disallowedTools', 'Write,Edit,Bash,NotebookEdit');
    }
    args.push('--output-format', 'stream-json', '--include-partial-messages');
    if (req.model && req.model !== 'default') args.push('--model', req.model);
    const config = req.resolvedModelConfig;
    if (config?.reasoningEffort) args.push('--effort', config.reasoningEffort);
    if (config?.autoCompact)
      args.push(
        '--autocompact',
        config.autoCompact.kind === 'auto' ? 'auto' : String(config.autoCompact.tokens),
      );
    if (req.session.mode === 'resume') args.push('--resume', req.session.sessionId);
    return {
      args,
      stdin: prompt,
      env: {
        CODEBUDDY_DISABLE_AUTO_MEMORY: '1',
        CODEBUDDY_SKIP_BUILTIN_MARKETPLACE: '1',
        CODEBUDDY_SKIP_GIT_BASH_CHECK: '1',
        ...(req.permission.mode === 'auto' ? { CODEBUDDY_IS_SANDBOX: '1' } : {}),
      },
    };
  },
};

const CODEX_FALLBACK_MODEL_OPTIONS: readonly EngineModelOption[] = [
  { id: 'gpt-5.4', label: 'GPT-5.4' },
  { id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex' },
  { id: 'gpt-5.2-codex', label: 'GPT-5.2 Codex' },
  { id: 'o3', label: 'o3' },
  { id: 'o4-mini', label: 'o4-mini' },
];

export const codexAdapter: ExternalCliAdapter = {
  id: 'codex',
  label: 'Codex CLI',
  loginHint: '请在终端执行 codex login 登录，或配置环境变量 OPENAI_API_KEY。',
  fallbackModelOptions: CODEX_FALLBACK_MODEL_OPTIONS,
  fallbackModels: CODEX_FALLBACK_MODEL_OPTIONS.map((m) => m.id),
  capabilities: {
    resume: true,
    permissionModes: ['read_only', 'auto'],
    toolFilter: 'none',
    systemPrompt: 'fold_into_prompt',
    images: 'via_file',
    mcp: 'via_assets_sync',
  },
  resolveLaunch() {
    const override = process.env['NAN_CODEX_BIN']?.trim();
    if (override && isFile(override)) {
      return unwrapNpmGlobalScript(override);
    }
    const found = findOnPath(['codex']);
    if (found) return unwrapNpmGlobalScript(found);
    const npmEntry = resolveGlobalNpmEntry(['@openai', 'codex'], ['bin', 'codex.js']);
    if (npmEntry) {
      return { command: process.execPath, baseArgs: [npmEntry], displayPath: npmEntry };
    }
    return null;
  },
  probeArgs: () => ['--version'],
  async probeAuth(launch, execProbe) {
    if (process.env['OPENAI_API_KEY']?.trim()) {
      return {
        status: 'authenticated',
        detail: '已配置环境变量 OPENAI_API_KEY',
      };
    }
    const r = await execProbe(launch, ['login', 'status'], 4000);
    const out = stripAnsi(`${r.stdout}\n${r.stderr}`).trim();
    const notLoggedIn = /not\s+logged\s+in|unauthenticated|login\s+required/i.test(out);
    if (r.code === 0 && out && !notLoggedIn) {
      const email = /([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/.exec(out)?.[1];
      return {
        status: 'authenticated',
        ...(email ? { account: email } : {}),
        detail: out.split('\n').find(Boolean)?.slice(0, 180) || '已登录',
      };
    }
    return {
      status: 'unauthenticated',
      detail: out.split('\n').find(Boolean)?.slice(0, 180) || 'Codex CLI 未登录且未配置 OPENAI_API_KEY',
      loginHint: codexAdapter.loginHint,
    };
  },
  buildInvocation(req, prompt, imagePaths) {
    const args: string[] = ['exec'];
    const config = req.resolvedModelConfig;
    if (config?.reasoningEffort)
      args.push('-c', `model_reasoning_effort=${JSON.stringify(config.reasoningEffort)}`);
    if (config?.contextWindow) args.push('-c', `model_context_window=${config.contextWindow}`);
    if (config?.autoCompact?.kind === 'tokens')
      args.push('-c', `model_auto_compact_token_limit=${config.autoCompact.tokens}`);
    // Offline exec + resume capture against a priority-configured local mock: default omits
    // the field on the wire. Resume reuses the session tier, so the engine freezes it at creation.
    if (config?.fast)
      args.push('-c', `service_tier=${JSON.stringify(config.fast === 'on' ? 'priority' : 'default')}`);
    const wtGit = resolveWorktreeGitDirs(req.cwd);
    if (req.session.mode === 'resume') {
      args.push('resume', '--json', '--skip-git-repo-check');
      if (req.permission.mode === 'auto') {
        args.push('--dangerously-bypass-approvals-and-sandbox');
      } else if (wtGit) {
        args.push('-c', 'sandbox_permissions=["disk-full-read-access"]');
      }
      if (req.model && req.model !== 'default') args.push('-m', req.model);
      for (const img of imagePaths) {
        args.push('-i', img);
      }
      args.push(req.session.sessionId, '-');
    } else {
      args.push('--json', '--skip-git-repo-check');
      if (req.permission.mode === 'auto') {
        args.push('--dangerously-bypass-approvals-and-sandbox');
      } else {
        args.push('-s', 'read-only');
        if (wtGit) {
          args.push('-c', 'sandbox_permissions=["disk-full-read-access"]');
        }
      }
      if (wtGit) {
        args.push('--add-dir', wtGit.commonDir);
      }
      if (req.model && req.model !== 'default') args.push('-m', req.model);
      for (const img of imagePaths) {
        args.push('-i', img);
      }
      args.push('-');
    }
    return { args, stdin: prompt };
  },
};

export const EXTERNAL_CLI_ADAPTERS: Readonly<Record<ExternalCliEngineId, ExternalCliAdapter>> = {
  agy: agyAdapter,
  cursor: cursorAdapter,
  codebuddy: codebuddyAdapter,
  codex: codexAdapter,
};

export interface CliExecResult {
  readonly code: number | null;
  readonly out: string;
}

export function execCliCommand(
  engine: ExternalCliEngineId,
  args: readonly string[],
  opts?: {
    readonly cwd?: string;
    readonly timeoutMs?: number;
    readonly env?: Readonly<Record<string, string>>;
    readonly launchOverride?: LaunchSpec;
  },
): Promise<CliExecResult> {
  const adapter = EXTERNAL_CLI_ADAPTERS[engine];
  const launch = opts?.launchOverride ?? adapter.resolveLaunch();
  if (!launch) {
    return Promise.resolve({ code: null, out: `未检测到 ${adapter.label}` });
  }
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timeoutMs = opts?.timeoutMs ?? 30_000;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(launch.command, [...launch.baseArgs, ...args], {
        cwd: opts?.cwd ?? homedir(),
        env: { ...process.env, ...(launch.env ?? {}), NO_COLOR: '1', ...(opts?.env ?? {}) },
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: isWindowsBatchFile(launch.command),
        windowsHide: true,
      });
    } catch (cause) {
      resolve({
        code: null,
        out: `执行失败：${cause instanceof Error ? cause.message : String(cause)}`,
      });
      return;
    }

    const done = (code: number | null, errMsg?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const out = stripAnsi(`${stdout}\n${stderr}`).trim();
      resolve({
        code,
        out: out || (errMsg ? `执行失败：${errMsg}` : ''),
      });
    };

    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      done(null, `执行超时 (${timeoutMs}ms)`);
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (cause) => done(null, cause.message));
    child.on('close', (code) => done(code));
  });
}
