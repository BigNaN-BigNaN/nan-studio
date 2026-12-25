import { spawn } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access, open, readFile, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import {
  assertPlainObject,
  failResult,
  makeDiagnostics,
  okResult,
  optionalAbortSignal,
  optionalBoolean,
  optionalNumber,
  optionalPositiveInt,
  optionalString,
  optionalStringArray,
  requireNonEmptyString,
  runTimed,
  type SysOpResult,
  SysOpUsageError,
} from './envelope.js';

export interface SpawnManagedOptions {
  readonly command: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly shell?: boolean;
  readonly stdoutPath?: string;
  readonly stderrPath?: string;
  readonly signal?: AbortSignal;
}

export interface SpawnManagedData {
  readonly pid: number;
  readonly pgid?: number;
  readonly startedAt: number;
}

export interface KillTreeOptions {
  readonly pid: number;
  readonly graceMs?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface KillTreeData {
  readonly pid: number;
  readonly killed: boolean;
  readonly forced: boolean;
  readonly alreadyExited: boolean;
}

export interface ProcessStartTimeOptions {
  readonly pid: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface ProcessStartTimeData {
  readonly pid: number;
  readonly startedAt: number;
}

export interface IsAliveOptions {
  readonly pid: number;
  readonly startedAt?: number;
  readonly toleranceMs?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface IsAliveData {
  readonly alive: boolean;
  readonly reason?: 'not_running' | 'pid_reused' | 'unverifiable';
  readonly actualStartedAt?: number;
}

export interface ShellOutputChunk {
  readonly stream: 'stdout' | 'stderr';
  readonly data: string;
}

export interface ShellExecOptions {
  readonly command: string;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly idleTimeoutMs?: number;
  readonly timeoutMs?: number;
  readonly maxBufferBytes?: number;
  readonly shell?: 'auto' | 'pwsh' | 'powershell';
  readonly onOutput?: (chunk: ShellOutputChunk) => void;
  readonly signal?: AbortSignal;
}

export interface ShellExecData {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly shell: string;
  readonly timeoutKind?: 'idle' | 'hard';
}

const DEFAULT_HARD_TIMEOUT_MS = 300_000;
const DEFAULT_MAX_BUFFER_BYTES = 8 * 1024 * 1024;
const OUTPUT_THROTTLE_MS = 250;
const WINDOWS_FILETIME_EPOCH_DIFF = 116444736000000000n;
const UTF8_PREAMBLE =
  '[Console]::InputEncoding = [System.Text.Encoding]::UTF8; [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8;';

function isRecordOfOptionalStrings(value: unknown): value is Readonly<Record<string, string | undefined>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  for (const v of Object.values(value)) {
    if (v !== undefined && typeof v !== 'string') {
      return false;
    }
  }
  return true;
}

function buildSpawnEnv(
  extra?: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  if (!extra) {
    return { ...process.env };
  }
  return { ...process.env, ...extra };
}

async function fileExistsExecutable(filePath: string): Promise<boolean> {
  try {
    if (process.platform === 'win32') {
      await access(filePath, fsConstants.F_OK);
    } else {
      await access(filePath, fsConstants.X_OK);
    }
    const st = await stat(filePath);
    return st.isFile();
  } catch {
    return false;
  }
}

export async function findExecutableOnPath(
  name: string,
  extraCandidates: readonly string[] = [],
): Promise<string | undefined> {
  if (isAbsolute(name) || name.includes('/') || name.includes('\\')) {
    return (await fileExistsExecutable(name)) ? name : undefined;
  }

  const pathEnv = process.env['PATH'] ?? process.env['Path'] ?? '';
  const pathDirs = pathEnv.split(delimiter).filter((d) => d.length > 0);

  const extensions =
    process.platform === 'win32'
      ? (process.env['PATHEXT'] ?? '.EXE;.CMD;.BAT;.COM')
          .split(';')
          .map((e) => e.trim())
          .filter((e) => e.length > 0)
      : [''];

  const hasExt = process.platform === 'win32' && /\.[a-z0-9]+$/i.test(name);

  for (const dir of pathDirs) {
    if (hasExt || process.platform !== 'win32') {
      const candidate = join(dir, name);
      if (await fileExistsExecutable(candidate)) {
        return candidate;
      }
    } else {
      for (const ext of extensions) {
        const candidate = join(dir, `${name}${ext.toLowerCase()}`);
        if (await fileExistsExecutable(candidate)) {
          return candidate;
        }
        const upperCandidate = join(dir, `${name}${ext.toUpperCase()}`);
        if (upperCandidate !== candidate && (await fileExistsExecutable(upperCandidate))) {
          return upperCandidate;
        }
      }
    }
  }

  for (const candidate of extraCandidates) {
    if (await fileExistsExecutable(candidate)) {
      return candidate;
    }
  }

  return undefined;
}

export function decodeShellBuffer(buf: Buffer): string {
  if (buf.byteLength === 0) {
    return '';
  }
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(buf);
  if (process.platform === 'win32' && utf8.includes('\uFFFD')) {
    try {
      const gb = new TextDecoder('gb18030', { fatal: false }).decode(buf);
      const utf8Replacements = (utf8.match(/\uFFFD/g) ?? []).length;
      const gbReplacements = (gb.match(/\uFFFD/g) ?? []).length;
      if (gbReplacements < utf8Replacements) {
        return gb;
      }
    } catch {
      // Fall back to UTF-8 if gb18030 decoder is unavailable
    }
  }
  return utf8;
}

interface PsSegment {
  readonly op: '&&' | '||' | ';' | null;
  readonly text: string;
}

/**
 * Rewrites top-level `&&` and `||` operators into PowerShell 5.1 compatible
 * short-circuit statements while skipping quoted strings and parenthesized/braced blocks.
 */
export function rewritePs51Command(command: string): string {
  const segments: PsSegment[] = [];
  let hasChainOp = false;
  let current = '';
  let nextOp: '&&' | '||' | ';' | null = null;

  let inSingleQuote = false;
  let inDoubleQuote = false;
  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    const next = i + 1 < command.length ? command[i + 1] : '';

    if (inSingleQuote) {
      current += ch;
      if (ch === "'") {
        if (next === "'") {
          current += next;
          i++;
        } else {
          inSingleQuote = false;
        }
      }
      continue;
    }

    if (inDoubleQuote) {
      current += ch;
      if (ch === '`') {
        if (i + 1 < command.length) {
          current += command[i + 1]!;
          i++;
        }
      } else if (ch === '"') {
        if (next === '"') {
          current += next;
          i++;
        } else {
          inDoubleQuote = false;
        }
      }
      continue;
    }

    // Outside quotes: backtick escapes next char
    if (ch === '`') {
      current += ch;
      if (i + 1 < command.length) {
        current += command[i + 1]!;
        i++;
      }
      continue;
    }

    if (ch === "'") {
      inSingleQuote = true;
      current += ch;
      continue;
    }

    if (ch === '"') {
      inDoubleQuote = true;
      current += ch;
      continue;
    }

    if (ch === '(') {
      parenDepth++;
      current += ch;
      continue;
    }
    if (ch === ')') {
      if (parenDepth > 0) parenDepth--;
      current += ch;
      continue;
    }
    if (ch === '{') {
      braceDepth++;
      current += ch;
      continue;
    }
    if (ch === '}') {
      if (braceDepth > 0) braceDepth--;
      current += ch;
      continue;
    }
    if (ch === '[') {
      bracketDepth++;
      current += ch;
      continue;
    }
    if (ch === ']') {
      if (bracketDepth > 0) bracketDepth--;
      current += ch;
      continue;
    }

    const atTopLevel = parenDepth === 0 && braceDepth === 0 && bracketDepth === 0;
    if (atTopLevel) {
      if (ch === '&' && next === '&') {
        hasChainOp = true;
        segments.push({ op: nextOp, text: current.trim() });
        current = '';
        nextOp = '&&';
        i++;
        continue;
      }
      if (ch === '|' && next === '|') {
        hasChainOp = true;
        segments.push({ op: nextOp, text: current.trim() });
        current = '';
        nextOp = '||';
        i++;
        continue;
      }
      if (ch === ';') {
        segments.push({ op: nextOp, text: current.trim() });
        current = '';
        nextOp = ';';
        continue;
      }
    }

    current += ch;
  }

  segments.push({ op: nextOp, text: current.trim() });

  if (!hasChainOp) {
    return command;
  }

  const lines: string[] = ['$_nan_ok = $true'];
  for (const seg of segments) {
    if (seg.text.length === 0) {
      continue;
    }
    const evalBlock = [
      '$global:LASTEXITCODE = 0',
      seg.text,
      '$_nan_ok = ($? -and ($null -eq $global:LASTEXITCODE -or $global:LASTEXITCODE -eq 0))',
    ].join('\n');

    if (seg.op === '&&') {
      lines.push(`if ($_nan_ok) {\n${evalBlock}\n}`);
    } else if (seg.op === '||') {
      lines.push(`if (-not $_nan_ok) {\n${evalBlock}\n}`);
    } else {
      lines.push(evalBlock);
    }
  }

  lines.push(
    'if (-not $_nan_ok) { if ($null -ne $global:LASTEXITCODE -and $global:LASTEXITCODE -ne 0) { exit $global:LASTEXITCODE } else { exit 1 } } else { exit 0 }',
  );

  return lines.join('\n');
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPidAliveRaw(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === 'EPERM';
  }
}

function isGroupAliveRaw(pgid: number): boolean {
  if (process.platform === 'win32') {
    return isPidAliveRaw(pgid);
  }
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EPERM') {
      return true;
    }
    return isPidAliveRaw(pgid);
  }
}

async function runSimpleCommand(
  cmd: string,
  args: readonly string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly spawnError?: NodeJS.ErrnoException;
}> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ code: null, stdout: '', stderr: '', timedOut: false, aborted: true });
      return;
    }

    const child = spawn(cmd, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, LC_ALL: 'C' },
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;
    let timedOut = false;
    let aborted = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    const onAbort = (): void => {
      aborted = true;
      child.kill('SIGKILL');
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const cleanup = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        code: null,
        stdout: decodeShellBuffer(Buffer.concat(stdoutChunks)),
        stderr: decodeShellBuffer(Buffer.concat(stderrChunks)),
        timedOut,
        aborted,
        spawnError: err,
      });
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        code,
        stdout: decodeShellBuffer(Buffer.concat(stdoutChunks)),
        stderr: decodeShellBuffer(Buffer.concat(stderrChunks)),
        timedOut,
        aborted,
      });
    });
  });
}

export async function processStartTime(
  options: ProcessStartTimeOptions,
): Promise<SysOpResult<ProcessStartTimeData>> {
  const obj = assertPlainObject(options, 'processStartTime options');
  const pid = optionalPositiveInt(obj, 'pid');
  if (pid === undefined) {
    throw new SysOpUsageError('"pid" must be a positive integer');
  }
  const timeoutMs = optionalPositiveInt(obj, 'timeoutMs') ?? 10_000;
  const signal = optionalAbortSignal(obj);

  return runTimed(async () => {
    if (signal?.aborted) {
      return failResult('aborted', 'Operation aborted');
    }

    if (process.platform === 'linux') {
      try {
        const [statRaw, procStatRaw] = await Promise.all([
          readFile(`/proc/${pid}/stat`, 'utf8'),
          readFile('/proc/stat', 'utf8'),
        ]);
        const rparen = statRaw.lastIndexOf(')');
        if (rparen === -1) {
          return failResult('error', `Malformed /proc/${pid}/stat`);
        }
        const rest = statRaw
          .slice(rparen + 1)
          .trim()
          .split(/\s+/);
        // Field 3 ('state') is rest[0]; field 22 ('starttime') is rest[19].
        const startTicksStr = rest[19];
        const btimeMatch = /^btime\s+(\d+)/m.exec(procStatRaw);
        if (!startTicksStr || !btimeMatch?.[1]) {
          return failResult('error', 'Unable to parse Linux process start time');
        }
        const startTicks = Number(startTicksStr);
        const btimeSec = Number(btimeMatch[1]);
        const ticksPerSec = 100;
        const startedAt = Math.round((btimeSec + startTicks / ticksPerSec) * 1000);
        return okResult({ pid, startedAt });
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ESRCH') {
          return failResult('not_found', `Process ${pid} not found`);
        }
        if (code === 'EACCES' || code === 'EPERM') {
          return failResult('permission_denied', `Permission denied reading process ${pid}`);
        }
        throw err;
      }
    }

    if (process.platform === 'darwin') {
      const res = await runSimpleCommand('ps', ['-o', 'lstart=', '-p', String(pid)], timeoutMs, signal);
      if (res.aborted) return failResult('aborted', 'Operation aborted');
      if (res.timedOut) return failResult('timeout', 'Timed out querying process start time');
      if (res.code !== 0 || res.stdout.trim().length === 0) {
        return failResult('not_found', `Process ${pid} not found`);
      }
      const parsed = Date.parse(res.stdout.trim());
      if (!Number.isFinite(parsed)) {
        return failResult('error', `Unable to parse ps start time: ${res.stdout.trim()}`);
      }
      return okResult({ pid, startedAt: parsed });
    }

    if (process.platform === 'win32') {
      const psScript = `(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToFileTimeUtc()`;
      const res = await runSimpleCommand(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        timeoutMs,
        signal,
      );
      const diagnostics = makeDiagnostics({
        command: `powershell.exe -NoProfile -NonInteractive -Command ${psScript}`,
        ...(res.code !== null ? { exitCode: res.code } : {}),
        stderr: res.stderr,
      });
      if (res.aborted) return failResult('aborted', 'Operation aborted', { diagnostics });
      if (res.timedOut) {
        return failResult('timeout', 'Timed out querying process start time', { diagnostics });
      }
      if (res.spawnError) {
        return failResult('error', res.spawnError.message, { diagnostics });
      }
      if (res.code !== 0) {
        const lower = res.stderr.toLowerCase();
        if (lower.includes('access is denied') || lower.includes('permission')) {
          return failResult('permission_denied', `Permission denied querying process ${pid}`, {
            diagnostics,
          });
        }
        return failResult('not_found', `Process ${pid} not found`, { diagnostics });
      }
      const trimmed = res.stdout.trim();
      if (!/^\d+$/.test(trimmed)) {
        return failResult('error', `Unexpected StartTime output: ${trimmed}`, { diagnostics });
      }
      const fileTime = BigInt(trimmed);
      const startedAt = Number((fileTime - WINDOWS_FILETIME_EPOCH_DIFF) / 10000n);
      return okResult({ pid, startedAt });
    }

    return failResult('error', `Unsupported platform: ${process.platform}`);
  });
}

export async function spawnManaged(options: SpawnManagedOptions): Promise<SysOpResult<SpawnManagedData>> {
  const obj = assertPlainObject(options, 'spawnManaged options');
  const command = requireNonEmptyString(obj, 'command');
  const args = optionalStringArray(obj, 'args') ?? [];
  const cwd = optionalString(obj, 'cwd');
  const shell = optionalBoolean(obj, 'shell') ?? false;
  const stdoutPath = optionalString(obj, 'stdoutPath');
  const stderrPath = optionalString(obj, 'stderrPath');
  const signal = optionalAbortSignal(obj);
  const rawEnv = obj['env'];
  if (rawEnv !== undefined && !isRecordOfOptionalStrings(rawEnv)) {
    throw new SysOpUsageError('"env" must be an object mapping strings to string | undefined');
  }

  return runTimed(async () => {
    if (signal?.aborted) {
      return failResult('aborted', 'Operation aborted');
    }

    if (cwd !== undefined) {
      try {
        const st = await stat(cwd);
        if (!st.isDirectory()) {
          return failResult('not_found', `Working directory is not a directory: ${cwd}`);
        }
      } catch {
        return failResult('not_found', `Working directory does not exist: ${cwd}`);
      }
    }

    let outFd: Awaited<ReturnType<typeof open>> | undefined;
    let errFd: Awaited<ReturnType<typeof open>> | undefined;

    try {
      if (stdoutPath !== undefined) {
        outFd = await open(stdoutPath, 'a');
      }
      if (stderrPath !== undefined) {
        errFd = await open(stderrPath, 'a');
      }

      const isPosix = process.platform !== 'win32';
      const child = spawn(command, args, {
        ...(cwd !== undefined ? { cwd } : {}),
        env: buildSpawnEnv(rawEnv),
        shell,
        detached: isPosix,
        windowsHide: true,
        stdio: ['ignore', outFd ? outFd.fd : 'ignore', errFd ? errFd.fd : 'ignore'],
      });

      const spawnOutcome = await new Promise<
        | { readonly ok: true; readonly pid: number }
        | { readonly ok: false; readonly err: NodeJS.ErrnoException }
      >((resolve) => {
        child.once('spawn', () => {
          if (child.pid !== undefined) {
            resolve({ ok: true, pid: child.pid });
          } else {
            resolve({ ok: false, err: new Error('Spawned child has no PID') as NodeJS.ErrnoException });
          }
        });
        child.once('error', (err: NodeJS.ErrnoException) => {
          resolve({ ok: false, err });
        });
      });

      if (!spawnOutcome.ok) {
        const code = spawnOutcome.err.code;
        if (code === 'ENOENT') {
          return failResult('not_found', `Command not found: ${command}`);
        }
        if (code === 'EACCES' || code === 'EPERM') {
          return failResult('permission_denied', `Permission denied spawning: ${command}`);
        }
        return failResult('error', spawnOutcome.err.message);
      }

      const pid = spawnOutcome.pid;
      const startRes = await processStartTime({ pid });
      const startedAt = startRes.ok && startRes.data ? startRes.data.startedAt : Date.now();

      child.unref();

      return okResult({
        pid,
        ...(isPosix ? { pgid: pid } : {}),
        startedAt,
      });
    } finally {
      await outFd?.close().catch(() => undefined);
      await errFd?.close().catch(() => undefined);
    }
  });
}

export async function killTree(options: KillTreeOptions): Promise<SysOpResult<KillTreeData>> {
  const obj = assertPlainObject(options, 'killTree options');
  const pid = optionalPositiveInt(obj, 'pid');
  if (pid === undefined) {
    throw new SysOpUsageError('"pid" must be a positive integer');
  }
  const graceMs = optionalPositiveInt(obj, 'graceMs') ?? 5000;
  const timeoutMs = optionalPositiveInt(obj, 'timeoutMs') ?? 15_000;
  const signal = optionalAbortSignal(obj);

  return runTimed(async () => {
    if (signal?.aborted) {
      return failResult('aborted', 'Operation aborted');
    }

    if (process.platform === 'win32') {
      const res = await runSimpleCommand('taskkill', ['/pid', String(pid), '/t', '/f'], timeoutMs, signal);
      const diagnostics = makeDiagnostics({
        command: `taskkill /pid ${pid} /t /f`,
        ...(res.code !== null ? { exitCode: res.code } : {}),
        stderr: res.stderr,
      });
      if (res.aborted) return failResult('aborted', 'Operation aborted', { diagnostics });
      if (res.timedOut) return failResult('timeout', 'Timed out killing process tree', { diagnostics });
      if (res.spawnError) return failResult('error', res.spawnError.message, { diagnostics });
      if (res.code === 0) {
        return okResult({ pid, killed: true, forced: true, alreadyExited: false });
      }
      const combined = `${res.stdout}\n${res.stderr}`.toLowerCase();
      if (res.code === 128 || combined.includes('not found') || combined.includes('no running instance')) {
        return okResult({ pid, killed: false, forced: false, alreadyExited: true });
      }
      if (combined.includes('access is denied')) {
        return failResult('permission_denied', `Permission denied killing process ${pid}`, {
          diagnostics,
        });
      }
      return failResult('error', `taskkill failed with exit code ${res.code ?? 'null'}`, {
        diagnostics,
      });
    }

    // POSIX: send SIGTERM to process group (-pid), then wait up to graceMs, then SIGKILL.
    if (!isGroupAliveRaw(pid)) {
      return okResult({ pid, killed: false, forced: false, alreadyExited: true });
    }

    let sentGroup = false;
    try {
      process.kill(-pid, 'SIGTERM');
      sentGroup = true;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EPERM') {
        return failResult('permission_denied', `Permission denied signaling process group ${pid}`);
      }
      try {
        process.kill(pid, 'SIGTERM');
      } catch (innerErr: unknown) {
        const innerCode = (innerErr as NodeJS.ErrnoException).code;
        if (innerCode === 'ESRCH') {
          return okResult({ pid, killed: false, forced: false, alreadyExited: true });
        }
        if (innerCode === 'EPERM') {
          return failResult('permission_denied', `Permission denied signaling process ${pid}`);
        }
      }
    }

    const deadline = Date.now() + graceMs;
    while (Date.now() < deadline) {
      if (signal?.aborted) {
        return failResult('aborted', 'Operation aborted');
      }
      if (!(sentGroup ? isGroupAliveRaw(pid) : isPidAliveRaw(pid))) {
        return okResult({ pid, killed: true, forced: false, alreadyExited: false });
      }
      await sleepMs(50);
    }

    // Escalate to SIGKILL
    try {
      if (sentGroup) {
        process.kill(-pid, 'SIGKILL');
      } else {
        process.kill(pid, 'SIGKILL');
      }
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ESRCH') {
        return okResult({ pid, killed: true, forced: false, alreadyExited: false });
      }
      if (code === 'EPERM') {
        return failResult('permission_denied', `Permission denied sending SIGKILL to ${pid}`);
      }
    }

    const killDeadline = Date.now() + 1000;
    while (Date.now() < killDeadline) {
      if (!(sentGroup ? isGroupAliveRaw(pid) : isPidAliveRaw(pid))) {
        break;
      }
      await sleepMs(25);
    }

    return okResult({ pid, killed: true, forced: true, alreadyExited: false });
  });
}

export async function isAlive(options: IsAliveOptions): Promise<SysOpResult<IsAliveData>> {
  const obj = assertPlainObject(options, 'isAlive options');
  const pid = optionalPositiveInt(obj, 'pid');
  if (pid === undefined) {
    throw new SysOpUsageError('"pid" must be a positive integer');
  }
  const startedAt = optionalNumber(obj, 'startedAt');
  const toleranceMs = optionalNumber(obj, 'toleranceMs') ?? 2000;
  const timeoutMs = optionalPositiveInt(obj, 'timeoutMs');
  const signal = optionalAbortSignal(obj);

  return runTimed(async () => {
    if (signal?.aborted) {
      return failResult('aborted', 'Operation aborted');
    }

    let pidExists = false;
    let eperm = false;
    try {
      process.kill(pid, 0);
      pidExists = true;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ESRCH') {
        return okResult({ alive: false, reason: 'not_running' });
      }
      if (code === 'EPERM') {
        pidExists = true;
        eperm = true;
      }
    }

    if (!pidExists) {
      return okResult({ alive: false, reason: 'not_running' });
    }

    if (startedAt !== undefined) {
      const stRes = await processStartTime({
        pid,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(signal !== undefined ? { signal } : {}),
      });
      if (stRes.status === 'not_found') {
        return okResult({ alive: false, reason: 'not_running' });
      }
      if (stRes.status === 'aborted') {
        return failResult('aborted', 'Operation aborted');
      }
      if (!stRes.ok || !stRes.data) {
        if (eperm) {
          return okResult({ alive: false, reason: 'unverifiable' });
        }
        return failResult(
          stRes.status === 'ok' ? 'error' : stRes.status,
          stRes.message ?? 'Failed to verify process start time',
        );
      }

      const diff = Math.abs(stRes.data.startedAt - startedAt);
      if (diff > toleranceMs) {
        return okResult({
          alive: false,
          reason: 'pid_reused',
          actualStartedAt: stRes.data.startedAt,
        });
      }
      return okResult({
        alive: true,
        actualStartedAt: stRes.data.startedAt,
      });
    }

    return okResult({ alive: true });
  });
}

async function resolveWindowsShell(
  preference: 'auto' | 'pwsh' | 'powershell',
): Promise<{ readonly binary: string; readonly isPwsh: boolean } | undefined> {
  if (preference === 'powershell') {
    const ps = await findExecutableOnPath('powershell.exe', [
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    ]);
    return ps ? { binary: ps, isPwsh: false } : undefined;
  }

  const pwsh = await findExecutableOnPath('pwsh.exe', [
    'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    'C:\\Program Files\\PowerShell\\7-preview\\pwsh.exe',
  ]);
  if (pwsh) {
    return { binary: pwsh, isPwsh: true };
  }
  if (preference === 'pwsh') {
    return undefined;
  }

  const ps = await findExecutableOnPath('powershell.exe', [
    'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  ]);
  return ps ? { binary: ps, isPwsh: false } : undefined;
}

export async function shellExec(options: ShellExecOptions): Promise<SysOpResult<ShellExecData>> {
  const obj = assertPlainObject(options, 'shellExec options');
  const command = requireNonEmptyString(obj, 'command');
  const cwd = optionalString(obj, 'cwd');
  const idleTimeoutMs = optionalPositiveInt(obj, 'idleTimeoutMs');
  const timeoutMs = optionalPositiveInt(obj, 'timeoutMs') ?? DEFAULT_HARD_TIMEOUT_MS;
  const maxBufferBytes = optionalPositiveInt(obj, 'maxBufferBytes') ?? DEFAULT_MAX_BUFFER_BYTES;
  const shellPrefRaw = optionalString(obj, 'shell') ?? 'auto';
  if (shellPrefRaw !== 'auto' && shellPrefRaw !== 'pwsh' && shellPrefRaw !== 'powershell') {
    throw new SysOpUsageError('"shell" must be "auto", "pwsh", or "powershell"');
  }
  const onOutputRaw = obj['onOutput'];
  if (onOutputRaw !== undefined && typeof onOutputRaw !== 'function') {
    throw new SysOpUsageError('"onOutput" must be a function if provided');
  }
  const onOutput = onOutputRaw as ((chunk: ShellOutputChunk) => void) | undefined;
  const signal = optionalAbortSignal(obj);
  const rawEnv = obj['env'];
  if (rawEnv !== undefined && !isRecordOfOptionalStrings(rawEnv)) {
    throw new SysOpUsageError('"env" must be an object mapping strings to string | undefined');
  }

  return runTimed(async () => {
    if (signal?.aborted) {
      return failResult('aborted', 'Command aborted');
    }

    if (cwd !== undefined) {
      try {
        const st = await stat(cwd);
        if (!st.isDirectory()) {
          return failResult('not_found', `Working directory is not a directory: ${cwd}`);
        }
      } catch {
        return failResult('not_found', `Working directory does not exist: ${cwd}`);
      }
    }

    let spawnBin: string;
    let spawnArgs: string[];
    let shellLabel: string;

    if (process.platform === 'win32') {
      const resolved = await resolveWindowsShell(shellPrefRaw);
      if (!resolved) {
        return failResult('not_found', `Requested shell (${shellPrefRaw}) not found`);
      }
      spawnBin = resolved.binary;
      shellLabel = resolved.isPwsh ? 'pwsh' : 'powershell';
      const body = resolved.isPwsh ? command : rewritePs51Command(command);
      const fullScript = `${UTF8_PREAMBLE}\n${body}`;
      const encoded = Buffer.from(fullScript, 'utf16le').toString('base64');
      spawnArgs = ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded];
    } else {
      spawnBin = 'sh';
      shellLabel = 'sh';
      spawnArgs = ['-lc', command];
    }

    const isPosix = process.platform !== 'win32';
    // Cancellation may arrive while checking cwd or resolving the Windows shell.
    if (signal?.aborted) return failResult('aborted', 'Command aborted');
    const child = spawn(spawnBin, spawnArgs, {
      ...(cwd !== undefined ? { cwd } : {}),
      env: buildSpawnEnv(rawEnv),
      detached: isPosix,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let totalBytes = 0;
    let overflowed = false;

    let pendingStdout: Buffer[] = [];
    let pendingStderr: Buffer[] = [];
    let throttleTimer: ReturnType<typeof setTimeout> | undefined;

    const flushOutput = (): void => {
      if (throttleTimer !== undefined) {
        clearTimeout(throttleTimer);
        throttleTimer = undefined;
      }
      if (!onOutput) {
        pendingStdout = [];
        pendingStderr = [];
        return;
      }
      if (pendingStdout.length > 0) {
        const buf = Buffer.concat(pendingStdout);
        pendingStdout = [];
        onOutput({ stream: 'stdout', data: decodeShellBuffer(buf) });
      }
      if (pendingStderr.length > 0) {
        const buf = Buffer.concat(pendingStderr);
        pendingStderr = [];
        onOutput({ stream: 'stderr', data: decodeShellBuffer(buf) });
      }
    };

    const scheduleFlush = (): void => {
      if (!onOutput || throttleTimer !== undefined) {
        return;
      }
      throttleTimer = setTimeout(() => {
        throttleTimer = undefined;
        flushOutput();
      }, OUTPUT_THROTTLE_MS);
    };

    return new Promise((resolve) => {
      let settled = false;
      let timeoutKind: 'idle' | 'hard' | undefined;
      let aborted = false;

      let hardTimer: ReturnType<typeof setTimeout> | undefined;
      let idleTimer: ReturnType<typeof setTimeout> | undefined;

      const clearAllTimers = (): void => {
        if (hardTimer !== undefined) clearTimeout(hardTimer);
        if (idleTimer !== undefined) clearTimeout(idleTimer);
        if (throttleTimer !== undefined) clearTimeout(throttleTimer);
        hardTimer = undefined;
        idleTimer = undefined;
        throttleTimer = undefined;
      };

      const terminateChild = (): void => {
        if (child.pid !== undefined) {
          void killTree({ pid: child.pid, graceMs: 1000 });
        } else {
          child.kill('SIGKILL');
        }
      };

      const resetIdleTimer = (): void => {
        if (idleTimeoutMs === undefined) return;
        if (idleTimer !== undefined) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          if (settled || timeoutKind !== undefined || aborted) return;
          timeoutKind = 'idle';
          terminateChild();
        }, idleTimeoutMs);
      };

      hardTimer = setTimeout(() => {
        if (settled || timeoutKind !== undefined || aborted) return;
        timeoutKind = 'hard';
        terminateChild();
      }, timeoutMs);

      resetIdleTimer();

      const onAbort = (): void => {
        if (settled || aborted) return;
        aborted = true;
        terminateChild();
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      const finish = (code: number | null, spawnErr?: NodeJS.ErrnoException): void => {
        if (settled) return;
        settled = true;
        clearAllTimers();
        signal?.removeEventListener('abort', onAbort);
        flushOutput();

        const stdout = decodeShellBuffer(Buffer.concat(stdoutChunks));
        const stderr = decodeShellBuffer(Buffer.concat(stderrChunks));
        const diagnostics = makeDiagnostics({
          command,
          ...(code !== null ? { exitCode: code } : {}),
          stderr,
        });

        if (spawnErr) {
          if (spawnErr.code === 'ENOENT') {
            resolve(failResult('not_found', `Shell not found: ${spawnBin}`, { diagnostics }));
            return;
          }
          resolve(failResult('error', spawnErr.message, { diagnostics }));
          return;
        }

        if (aborted) {
          resolve(
            failResult('aborted', 'Command aborted', {
              data: { exitCode: code, stdout, stderr, shell: shellLabel },
              diagnostics,
            }),
          );
          return;
        }

        if (timeoutKind !== undefined) {
          resolve(
            failResult('timeout', `Command ${timeoutKind === 'idle' ? 'idle ' : ''}timed out`, {
              data: { exitCode: code, stdout, stderr, shell: shellLabel, timeoutKind },
              diagnostics,
            }),
          );
          return;
        }

        if (overflowed) {
          resolve(
            failResult('error', `Command output exceeded maxBufferBytes (${maxBufferBytes})`, {
              data: { exitCode: code, stdout, stderr, shell: shellLabel },
              diagnostics,
            }),
          );
          return;
        }

        if (code === 0) {
          resolve(okResult({ exitCode: 0, stdout, stderr, shell: shellLabel }));
          return;
        }

        resolve(
          failResult('error', `Command exited with code ${code ?? 'null'}`, {
            data: { exitCode: code, stdout, stderr, shell: shellLabel },
            diagnostics,
          }),
        );
      };

      child.stdout?.on('data', (chunk: Buffer) => {
        resetIdleTimer();
        if (totalBytes + chunk.byteLength > maxBufferBytes) {
          overflowed = true;
          terminateChild();
          return;
        }
        totalBytes += chunk.byteLength;
        stdoutChunks.push(chunk);
        pendingStdout.push(chunk);
        scheduleFlush();
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        resetIdleTimer();
        if (totalBytes + chunk.byteLength > maxBufferBytes) {
          overflowed = true;
          terminateChild();
          return;
        }
        totalBytes += chunk.byteLength;
        stderrChunks.push(chunk);
        pendingStderr.push(chunk);
        scheduleFlush();
      });

      child.on('error', (err: NodeJS.ErrnoException) => {
        finish(null, err);
      });

      child.on('close', (code) => {
        finish(code);
      });
    });
  });
}
