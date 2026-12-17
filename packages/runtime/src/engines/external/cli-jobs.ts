import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import type { CliJob, CliJobKind, ExternalCliEngineId, Result, StudioError } from '@nan-studio/protocol';
import { err, makeError, ok } from '@nan-studio/protocol';

const MAX_LOG_BYTES = 64 * 1024;
const KEEP_ENDED_MS = 30 * 60 * 1000;
const IS_WIN = process.platform === 'win32';

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const ANSI_CURSOR_RE = new RegExp(`${ESC}\\[[0-9;]*[Hf]`, 'g');
const ANSI_CSI_RE = new RegExp(`${ESC}\\[[0-9;?]*[A-Za-z]`, 'g');
const ANSI_OSC_RE = new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, 'g');

export interface CliJobCommand {
  readonly file: string;
  readonly args: readonly string[];
  readonly shell?: boolean;
  readonly display: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly cwd?: string;
  readonly acceptsInput?: boolean;
  readonly onUrl?: (url: string) => void;
}

export function stripJobAnsi(input: string): string {
  return String(input || '')
    .replace(ANSI_CURSOR_RE, '\n')
    .replace(ANSI_CSI_RE, '')
    .replace(ANSI_OSC_RE, '')
    .replace(/\r(?!\n)/g, '\n');
}

export function extractAuthUrls(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/https?:\/\/[^\s"'<>）)]+/g)) {
    const url = m[0].replace(/[.,;:'"`）)】」，。；]+$/, '');
    if (!url) continue;
    // Skip loopback addresses (e.g. codebuddy --serve listen address)
    if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])([:/]|$)/i.test(url)) continue;
    if (!out.includes(url)) out.push(url);
  }
  return out;
}

/**
 * Extract the first http(s) URL from pasted callback text (e.g. `curl 'http://...'`),
 * or return the trimmed input verbatim when the CLI expects a plain authorization code.
 */
export function pickUrl(text: string): string {
  const normalized = String(text || '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
  const m = /https?:\/\/[^\s'"`<>]+/.exec(normalized);
  if (!m?.[0]) return normalized;
  return m[0].replace(/['"`）)】」，。；;]+$/, '');
}

function killTreeAsync(pid: number): void {
  try {
    const p = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    p.on('error', () => {});
    p.unref();
  } catch {
    // Process already exited
  }
}

export function makeShellCommand(
  script: string,
  platform: NodeJS.Platform = process.platform,
): CliJobCommand {
  if (platform === 'win32') {
    return {
      file: 'powershell.exe',
      args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script],
      display: `powershell -NoProfile -ExecutionPolicy Bypass -Command "${script}"`,
    };
  }
  return {
    file: 'bash',
    args: ['-lc', script],
    display: script,
  };
}

export function makeNpmCommand(
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
): CliJobCommand {
  const isWin = platform === 'win32';
  return {
    file: isWin ? 'npm.cmd' : 'npm',
    args,
    shell: isWin,
    display: `npm ${args.join(' ')}`,
  };
}

interface MutableCliJob {
  id: string;
  key: string;
  engine: ExternalCliEngineId;
  kind: CliJobKind;
  label: string;
  command: string;
  status: CliJob['status'];
  exitCode: number | null;
  log: string;
  urls: string[];
  acceptsInput?: boolean;
  startedAt: number;
  endedAt?: number;
}

function snapshotJob(job: MutableCliJob): CliJob {
  return {
    id: job.id,
    key: job.key,
    engine: job.engine,
    kind: job.kind,
    label: job.label,
    command: job.command,
    status: job.status,
    exitCode: job.exitCode,
    log: job.log,
    urls: [...job.urls],
    ...(job.acceptsInput !== undefined ? { acceptsInput: job.acceptsInput } : {}),
    startedAt: job.startedAt,
    ...(job.endedAt !== undefined ? { endedAt: job.endedAt } : {}),
  };
}

interface ManagedProcess {
  readonly pid?: number;
  write(data: string): void;
  kill(): void;
}

export class CliJobManager {
  private readonly jobs = new Map<string, MutableCliJob>();
  private readonly procs = new Map<string, ManagedProcess>();
  private readonly appenders = new Map<string, (chunk: string) => void>();
  private readonly forcedOutcome = new Map<string, boolean>();

  runningJob(key: string): CliJob | undefined {
    for (const job of this.jobs.values()) {
      if (job.key === key && job.status === 'running') return snapshotJob(job);
    }
    return undefined;
  }

  getJob(id: string): Result<CliJob, StudioError> {
    const job = this.jobs.get(id);
    if (!job) return err(makeError('CLI_JOB_NOT_FOUND', '任务不存在'));
    return ok(snapshotJob(job));
  }

  appendJob(id: string, text: string): void {
    this.appenders.get(id)?.(text);
  }

  finishJob(id: string, okOutcome: boolean, note?: string): void {
    const job = this.jobs.get(id);
    if (job?.status !== 'running') return;
    if (note) this.appendJob(id, `\n${note}\n`);
    this.forcedOutcome.set(id, okOutcome);
    this.cancelJob(id);
  }

  writeJobInput(id: string, text: string): Result<CliJob, StudioError> {
    const job = this.jobs.get(id);
    if (!job) return err(makeError('CLI_JOB_NOT_FOUND', '任务不存在'));
    const proc = this.procs.get(id);
    if (!job.acceptsInput || job.status !== 'running' || !proc) {
      return err(makeError('INVALID_COMMAND_PAYLOAD', '当前任务不接受输入'));
    }
    const cleaned = pickUrl(text);
    if (!cleaned) {
      return err(makeError('INVALID_COMMAND_PAYLOAD', '输入内容不能为空'));
    }
    proc.write(`${cleaned}\n`);
    return ok(snapshotJob(job));
  }

  cancelJob(id: string): Result<CliJob, StudioError> {
    const job = this.jobs.get(id);
    if (!job) return err(makeError('CLI_JOB_NOT_FOUND', '任务不存在'));
    const proc = this.procs.get(id);
    if (proc && job.status === 'running') {
      if (IS_WIN && proc.pid) {
        killTreeAsync(proc.pid);
      } else {
        proc.kill();
      }
    }
    return ok(snapshotJob(job));
  }

  startJob(opts: {
    readonly key: string;
    readonly engine: ExternalCliEngineId;
    readonly kind: CliJobKind;
    readonly label: string;
    readonly cmd: CliJobCommand;
    readonly onEnd?: (job: CliJob) => void;
  }): Result<CliJob, StudioError> {
    if (this.runningJob(opts.key)) {
      return err(makeError('CLI_JOB_CONFLICT', `${opts.label}正在进行中`));
    }
    const now = Date.now();
    for (const [id, existing] of this.jobs) {
      if (existing.endedAt && now - existing.endedAt > KEEP_ENDED_MS) {
        this.jobs.delete(id);
      }
    }

    const job: MutableCliJob = {
      id: randomUUID(),
      key: opts.key,
      engine: opts.engine,
      kind: opts.kind,
      label: opts.label,
      command: opts.cmd.display,
      status: 'running',
      exitCode: null,
      log: '',
      urls: [],
      ...(opts.cmd.acceptsInput ? { acceptsInput: true } : {}),
      startedAt: now,
    };
    this.jobs.set(job.id, job);

    const append = (raw: string) => {
      const clean = stripJobAnsi(raw);
      if (!clean) return;
      job.log = (job.log + clean).slice(-MAX_LOG_BYTES);
      for (const url of extractAuthUrls(clean)) {
        if (!job.urls.includes(url)) {
          job.urls.push(url);
          opts.cmd.onUrl?.(url);
        }
      }
    };

    append(`$ ${opts.cmd.display}\n`);
    this.appenders.set(job.id, append);

    const end = (code: number | null, cause?: Error) => {
      if (job.status !== 'running') return;
      this.procs.delete(job.id);
      const forced = this.forcedOutcome.get(job.id);
      this.forcedOutcome.delete(job.id);
      if (cause && forced === undefined) {
        append(`\n${cause.message}\n`);
      }
      job.exitCode = code;
      job.status = (forced ?? (code === 0 && !cause)) ? 'done' : 'error';
      job.endedAt = Date.now();
      append(forced === undefined ? `\n[结束] 退出码 ${code ?? '-'}\n` : '\n[结束]\n');
      this.appenders.delete(job.id);
      opts.onEnd?.(snapshotJob(job));
    };

    const env = { ...process.env, NO_COLOR: '1', ...(opts.cmd.env ?? {}) };
    const cwd = opts.cmd.cwd || homedir();

    try {
      const child: ChildProcess = spawn(opts.cmd.file, [...opts.cmd.args], {
        cwd,
        env,
        shell: opts.cmd.shell ?? false,
        windowsHide: true,
        stdio: [opts.cmd.acceptsInput ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      });
      this.procs.set(job.id, {
        ...(child.pid !== undefined ? { pid: child.pid } : {}),
        write: (data: string) => {
          try {
            child.stdin?.write(data);
          } catch {
            // ignore broken pipe
          }
        },
        kill: () => {
          try {
            child.kill('SIGTERM');
          } catch {
            // ignore
          }
        },
      });
      child.stdout?.on('data', (chunk: Buffer) => append(chunk.toString('utf8')));
      child.stderr?.on('data', (chunk: Buffer) => append(chunk.toString('utf8')));
      child.on('error', (cause) => end(null, cause));
      child.on('close', (code) => end(code));
    } catch (cause) {
      end(null, cause instanceof Error ? cause : new Error(String(cause)));
    }

    return ok(snapshotJob(job));
  }

  disposeAll(): void {
    for (const [id, job] of this.jobs) {
      if (job.status === 'running') {
        this.cancelJob(id);
      }
    }
    this.procs.clear();
    this.appenders.clear();
    this.forcedOutcome.clear();
  }
}
