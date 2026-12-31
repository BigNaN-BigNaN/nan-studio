import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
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
  requireString,
  runTimed,
  type SysOpDiagnostics,
  type SysOpResult,
  SysOpUsageError,
  type UntimedSysOpResult,
} from './envelope.js';
import { findExecutableOnPath, killTree } from './proc.js';

const TIMEOUT_READ_MS = 10_000;
const TIMEOUT_DIFF_MS = 15_000;
const TIMEOUT_WRITE_MS = 60_000;
const TIMEOUT_PUSH_MS = 120_000;

const MAX_BUFFER_DEFAULT = 8 * 1024 * 1024;
const MAX_BUFFER_DIFF = 32 * 1024 * 1024;
const DIFF_FILE_MAX_BYTES = 1024 * 1024;

const FALLBACK_USER_NAME = 'NaN Studio';
const FALLBACK_USER_EMAIL = 'nan-studio@localhost';

export interface GitBaseOptions {
  readonly repo: string;
  readonly gitBinary?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface GitStatusData {
  readonly branch: string | null;
  readonly detached: boolean;
  readonly head: string | null;
  readonly dirty: boolean;
  readonly mergeInProgress: boolean;
  readonly staged: readonly string[];
  readonly modified: readonly string[];
  readonly untracked: readonly string[];
  readonly unmerged: readonly string[];
}

export interface GitBranchInfo {
  readonly name: string;
  readonly commit: string;
  readonly current: boolean;
  readonly remote: boolean;
}

export interface GitBranchDeleteOptions extends GitBaseOptions {
  readonly branch: string;
  readonly force?: boolean;
}

export interface GitBranchDeleteData {
  readonly branch: string;
  readonly deleted: boolean;
}

export interface GitRevListCountOptions extends GitBaseOptions {
  readonly leftRef: string;
  readonly rightRef: string;
}

export interface GitRevListCountData {
  readonly ahead: number;
  readonly behind: number;
}

export interface GitMergeBaseOptions extends GitBaseOptions {
  readonly refA: string;
  readonly refB: string;
}

export interface GitMergeBaseData {
  readonly commit: string;
}

export interface GitLogRangeOptions extends GitBaseOptions {
  readonly baseRef: string;
  readonly headRef: string;
  readonly maxCount?: number;
}

export interface GitLogRangeData {
  readonly subjects: readonly string[];
}

export interface GitBranchesOptions extends GitBaseOptions {
  readonly includeRemote?: boolean;
}

export interface GitBranchesData {
  readonly current: string | null;
  readonly branches: readonly GitBranchInfo[];
}

export interface GitHeadCommitData {
  readonly commit: string;
}

export interface GitCurrentBranchData {
  readonly branch: string | null;
  readonly detached: boolean;
}

export interface GitIsRepoData {
  readonly isRepo: boolean;
}

export interface GitDirData {
  readonly gitDir: string;
  readonly commonDir: string;
}

export interface GitUntrackedFilesData {
  readonly files: readonly string[];
}

export interface GitConflictsData {
  readonly unmerged: readonly string[];
  readonly unresolved: readonly string[];
  readonly resolved: readonly string[];
}

export interface GitWorktreeAddOptions extends GitBaseOptions {
  readonly path: string;
  readonly branch: string;
  readonly baseRef?: string;
  readonly detach?: boolean;
}

export interface GitWorktreeAddData {
  readonly path: string;
  readonly branch: string;
  readonly reused: boolean;
  readonly headCommit: string;
}

export interface GitWorktreeRemoveOptions extends GitBaseOptions {
  readonly path: string;
  readonly force?: boolean;
}

export interface GitWorktreeRemoveData {
  readonly path: string;
  readonly removed: true;
}

export interface GitWorktreeInfo {
  readonly path: string;
  readonly head: string | null;
  readonly branch: string | null;
  readonly detached: boolean;
  readonly bare: boolean;
  readonly locked: boolean;
  readonly prunable: boolean;
}

export interface GitWorktreeListData {
  readonly worktrees: readonly GitWorktreeInfo[];
}

export interface GitWorktreePruneOptions extends GitBaseOptions {
  readonly dryRun?: boolean;
  readonly expire?: string;
}

export interface GitWorktreePruneData {
  readonly pruned: true;
}

export interface GitSnapshotCommitOptions extends GitBaseOptions {
  readonly message: string;
  readonly allowEmpty?: boolean;
}

export interface GitSnapshotCommitData {
  readonly committed: boolean;
  readonly commit?: string;
  readonly fallbackIdentity?: boolean;
}

export interface GitMergeOptions extends GitBaseOptions {
  readonly branch: string;
  readonly message?: string;
  readonly noFf?: boolean;
  readonly ffOnly?: boolean;
}

export interface GitMergeData {
  readonly merged: boolean;
  readonly commit: string;
  readonly fallbackIdentity?: boolean;
}

export interface GitMergeAbortData {
  readonly aborted: true;
}

export interface GitSquashIntoOptions extends GitBaseOptions {
  readonly expectedTargetCommit?: string;
  readonly sourceBranch: string;
  readonly targetBranch: string;
  readonly message: string;
  readonly deleteSource?: boolean;
}

export interface GitSquashIntoData {
  readonly committed: boolean;
  readonly commit: string;
  readonly fallbackIdentity?: boolean;
}

export interface GitFfIntoOptions extends GitBaseOptions {
  readonly expectedTargetCommit?: string;
  readonly sourceBranch: string;
  readonly targetBranch: string;
}

export interface GitFfIntoData {
  readonly commit: string;
}

export interface GitNoFfIntoOptions extends GitBaseOptions {
  readonly expectedTargetCommit?: string;
  readonly sourceBranch: string;
  readonly targetBranch: string;
  readonly message: string;
}

export interface GitNoFfIntoData {
  readonly commit: string;
  readonly fallbackIdentity?: boolean;
}

export interface GitCommitTreeUpdateRefOptions extends GitBaseOptions {
  readonly ref: string;
  readonly expectedOldCommit: string;
  readonly message: string;
  readonly sourceRef?: string;
  readonly tree?: string;
  readonly parents?: readonly string[];
  readonly style?: 'squash' | 'no_ff' | 'ff_only';
}

export interface GitCommitTreeUpdateRefData {
  readonly ref: string;
  readonly commit: string;
  readonly previousCommit: string;
  readonly fallbackIdentity?: boolean;
}

export interface GitPushOptions extends GitBaseOptions {
  readonly remote?: string;
  readonly branch?: string;
  readonly setUpstream?: boolean;
  readonly forceWithLease?: boolean;
}

export interface GitPushData {
  readonly remote: string;
  readonly branch?: string;
  readonly pushed: true;
}

export interface GitStashPushOptions extends GitBaseOptions {
  readonly message: string;
  readonly includeUntracked?: boolean;
}

export interface GitStashPushData {
  readonly stashed: boolean;
  readonly message?: string;
}

export interface GitStashPopOptions extends GitBaseOptions {
  readonly index?: number;
}

export interface GitStashPopData {
  readonly popped: true;
}

export interface GitStashDropByMarkerOptions extends GitBaseOptions {
  readonly marker: string;
}

export interface GitStashDropByMarkerData {
  readonly dropped: number;
  readonly matched: readonly string[];
}

export interface GitDiffBinaryOptions extends GitBaseOptions {
  readonly baseRef?: string;
  readonly targetRef?: string;
}

export interface GitDiffBinaryData {
  readonly patch: string;
  readonly byteSize: number;
}

export interface GitApplyPatchOptions extends GitBaseOptions {
  readonly patch: string;
  readonly threeWay?: boolean;
  readonly check?: boolean;
}

export interface GitApplyPatchData {
  readonly applied: true;
}

export type GitDiffSide =
  | string
  | { readonly kind: 'commit'; readonly sha: string }
  | { readonly kind: 'tree'; readonly sha: string }
  | { readonly kind: 'worktree'; readonly cwd: string };

export interface GitDiffSummaryOptions extends GitBaseOptions {
  readonly left?: GitDiffSide;
  readonly right?: GitDiffSide;
  readonly pathspec?: readonly string[];
  readonly includeUntracked?: boolean;
}

export interface GitDiffSummaryFile {
  readonly path: string;
  readonly status: 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'unknown';
  readonly oldPath?: string;
  readonly insertions: number;
  readonly deletions: number;
  readonly binary: boolean;
}

export interface GitDiffSummaryData {
  readonly files: readonly GitDiffSummaryFile[];
}

export interface GitDiffFileOptions extends GitBaseOptions {
  readonly path: string;
  readonly left?: GitDiffSide;
  readonly right?: GitDiffSide;
  readonly maxBytes?: number;
}

export interface GitDiffFileData {
  readonly path: string;
  readonly patch: string;
  readonly byteSize: number;
}

interface RawGitExecResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutBytes: number;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly maxBufferExceeded: boolean;
  readonly customCapExceeded: boolean;
  readonly commandLine: string;
}

function getWindowsGitCandidates(): string[] {
  if (process.platform !== 'win32') {
    return [];
  }
  const candidates = [
    'C:\\Program Files\\Git\\cmd\\git.exe',
    'C:\\Program Files\\Git\\bin\\git.exe',
    'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
    'C:\\Program Files (x86)\\Git\\bin\\git.exe',
  ];
  const localAppData = process.env['LOCALAPPDATA'];
  if (localAppData) {
    candidates.push(join(localAppData, 'Programs', 'Git', 'cmd', 'git.exe'));
    candidates.push(join(localAppData, 'Programs', 'Git', 'bin', 'git.exe'));
  }
  return candidates;
}

async function resolveGitBinary(explicit?: string): Promise<string | undefined> {
  if (explicit !== undefined) {
    return findExecutableOnPath(explicit);
  }
  const envGit = process.env['NAN_GIT'];
  if (envGit !== undefined && envGit.trim().length > 0) {
    return findExecutableOnPath(envGit);
  }
  return findExecutableOnPath('git', getWindowsGitCandidates());
}

async function ensureDirExists(dirPath: string): Promise<boolean> {
  try {
    const st = await stat(dirPath);
    return st.isDirectory();
  } catch {
    return false;
  }
}

function buildFixedGitPrefixArgs(withFallbackIdentity: boolean): string[] {
  const args = ['-c', 'core.quotepath=false'];
  if (process.platform === 'win32') {
    args.push('-c', 'core.longpaths=true');
  }
  if (withFallbackIdentity) {
    args.push('-c', `user.name=${FALLBACK_USER_NAME}`, '-c', `user.email=${FALLBACK_USER_EMAIL}`);
  }
  return args;
}

async function spawnGitRaw(opts: {
  readonly gitBin: string;
  readonly cwd: string;
  readonly args: readonly string[];
  readonly timeoutMs: number;
  readonly maxBufferBytes: number;
  readonly hardStdoutByteCap?: number;
  readonly stdinText?: string;
  readonly withFallbackIdentity?: boolean;
  readonly env?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
}): Promise<RawGitExecResult> {
  const prefixArgs = buildFixedGitPrefixArgs(opts.withFallbackIdentity ?? false);
  const fullArgs = [...prefixArgs, ...opts.args];
  const commandLine = `git ${fullArgs.join(' ')}`;

  if (opts.signal?.aborted) {
    return {
      code: null,
      stdout: '',
      stderr: '',
      stdoutBytes: 0,
      timedOut: false,
      aborted: true,
      maxBufferExceeded: false,
      customCapExceeded: false,
      commandLine,
    };
  }

  return new Promise((resolvePromise) => {
    const child = spawn(opts.gitBin, fullArgs, {
      cwd: opts.cwd,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: [opts.stdinText !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        LC_ALL: 'C',
        GIT_TERMINAL_PROMPT: '0',
        ...(opts.env ?? {}),
      },
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let totalBytes = 0;
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let maxBufferExceeded = false;
    let customCapExceeded = false;

    const killChild = (): void => {
      if (child.pid !== undefined) {
        void killTree({ pid: child.pid, graceMs: 1000 });
      } else {
        child.kill('SIGKILL');
      }
    };

    const timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      killChild();
    }, opts.timeoutMs);

    const onAbort = (): void => {
      if (settled) return;
      aborted = true;
      killChild();
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    const cleanup = (): void => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.byteLength;
      if (opts.hardStdoutByteCap !== undefined && stdoutBytes > opts.hardStdoutByteCap) {
        customCapExceeded = true;
        killChild();
        return;
      }
      if (totalBytes + chunk.byteLength > opts.maxBufferBytes) {
        maxBufferExceeded = true;
        killChild();
        return;
      }
      totalBytes += chunk.byteLength;
      stdoutChunks.push(chunk);
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (totalBytes + chunk.byteLength > opts.maxBufferBytes) {
        maxBufferExceeded = true;
        killChild();
        return;
      }
      totalBytes += chunk.byteLength;
      stderrChunks.push(chunk);
    });

    child.on('error', (err: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise({
        code: null,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: err.message,
        stdoutBytes,
        timedOut,
        aborted,
        maxBufferExceeded,
        customCapExceeded,
        commandLine,
      });
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolvePromise({
        code,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        stdoutBytes,
        timedOut,
        aborted,
        maxBufferExceeded,
        customCapExceeded,
        commandLine,
      });
    });

    if (opts.stdinText !== undefined && child.stdin) {
      child.stdin.on('error', () => undefined);
      child.stdin.end(opts.stdinText, 'utf8');
    }
  });
}

function detectLockPath(stderr: string, repoPath: string): string | undefined {
  const lower = stderr.toLowerCase();
  if (!lower.includes('.lock') && !lower.includes('another git process seems to be running')) {
    return undefined;
  }
  const singleQuoted = /'([^']*\.lock)'/i.exec(stderr);
  if (singleQuoted?.[1]) {
    const candidate = singleQuoted[1];
    return isAbsolute(candidate) ? candidate : resolve(repoPath, candidate);
  }
  const doubleQuoted = /"([^"]*\.lock)"/i.exec(stderr);
  if (doubleQuoted?.[1]) {
    const candidate = doubleQuoted[1];
    return isAbsolute(candidate) ? candidate : resolve(repoPath, candidate);
  }
  const unquoted = /(\S+\.lock)/i.exec(stderr);
  if (unquoted?.[1]) {
    const candidate = unquoted[1];
    return isAbsolute(candidate) ? candidate : resolve(repoPath, candidate);
  }
  const defaultLock = join(repoPath, '.git', 'index.lock');
  if (existsSync(defaultLock)) {
    return defaultLock;
  }
  return defaultLock;
}

function isNotGitRepoError(stderr: string): boolean {
  const lower = stderr.toLowerCase();
  return (
    lower.includes('not a git repository') ||
    lower.includes('not in a git directory') ||
    lower.includes('must be run in a work tree')
  );
}

function isMissingIdentityError(stderr: string): boolean {
  const lower = stderr.toLowerCase();
  return (
    lower.includes('author identity unknown') ||
    lower.includes('committer identity unknown') ||
    lower.includes('unable to auto-detect email address') ||
    lower.includes('please tell me who you are') ||
    lower.includes('empty ident name')
  );
}

function makeGitDiagnostics(res: RawGitExecResult): SysOpDiagnostics | undefined {
  return makeDiagnostics({
    command: res.commandLine,
    ...(res.code !== null ? { exitCode: res.code } : {}),
    stderr: res.stderr,
  });
}

function mapCommonGitFailure<T>(res: RawGitExecResult, repoPath: string): UntimedSysOpResult<T> | undefined {
  const diagnostics = makeGitDiagnostics(res);
  if (res.aborted) {
    return failResult('aborted', 'Git command aborted', { diagnostics });
  }
  if (res.timedOut) {
    return failResult('timeout', 'Git command timed out', { diagnostics });
  }
  if (res.maxBufferExceeded) {
    return failResult('error', 'Git output exceeded maxBuffer limit and was truncated', {
      diagnostics,
    });
  }
  if (res.code === 0) {
    return undefined;
  }
  const lockPath = detectLockPath(res.stderr, repoPath);
  if (lockPath !== undefined) {
    return failResult('locked', `Git repository is locked (${lockPath})`, {
      data: { lockPath } as unknown as T,
      diagnostics,
    });
  }
  if (isNotGitRepoError(res.stderr)) {
    return failResult('not_found', `Not a git repository: ${repoPath}`, { diagnostics });
  }
  return undefined;
}

interface PreparedGitContext {
  readonly gitBin: string;
  readonly repo: string;
}

async function prepareGitContext(
  repo: string,
  gitBinary?: string,
): Promise<
  | { readonly ok: true; readonly ctx: PreparedGitContext }
  | { readonly ok: false; readonly err: UntimedSysOpResult<never> }
> {
  if (!(await ensureDirExists(repo))) {
    return { ok: false, err: failResult('not_found', `Directory does not exist: ${repo}`) };
  }
  const gitBin = await resolveGitBinary(gitBinary);
  if (!gitBin) {
    return { ok: false, err: failResult('not_found', 'Git executable not found') };
  }
  return { ok: true, ctx: { gitBin, repo } };
}

async function runGitWithIdentityFallback(opts: {
  readonly gitBin: string;
  readonly cwd: string;
  readonly args: readonly string[];
  readonly timeoutMs: number;
  readonly maxBufferBytes?: number;
  readonly env?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
}): Promise<{ readonly res: RawGitExecResult; readonly fallbackIdentity: boolean }> {
  const first = await spawnGitRaw({
    gitBin: opts.gitBin,
    cwd: opts.cwd,
    args: opts.args,
    timeoutMs: opts.timeoutMs,
    maxBufferBytes: opts.maxBufferBytes ?? MAX_BUFFER_DEFAULT,
    ...(opts.env ? { env: opts.env } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  if (first.code !== 0 && !first.aborted && !first.timedOut && isMissingIdentityError(first.stderr)) {
    const second = await spawnGitRaw({
      gitBin: opts.gitBin,
      cwd: opts.cwd,
      args: opts.args,
      timeoutMs: opts.timeoutMs,
      maxBufferBytes: opts.maxBufferBytes ?? MAX_BUFFER_DEFAULT,
      withFallbackIdentity: true,
      ...(opts.env ? { env: opts.env } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    return { res: second, fallbackIdentity: true };
  }
  return { res: first, fallbackIdentity: false };
}

const GIT_REF_OPTIONS = [
  'branch',
  'leftRef',
  'rightRef',
  'refA',
  'refB',
  'baseRef',
  'headRef',
  'targetRef',
  'sourceBranch',
  'targetBranch',
  'expectedTargetCommit',
  'ref',
  'sourceRef',
  'expectedOldCommit',
  'tree',
  'remote',
] as const;

/** Git reads a leading "-" as an option, e.g. `--output=<path>` overwrites that file. */
function assertNotOption(value: unknown, label: string): void {
  if (typeof value === 'string' && value.trimStart().startsWith('-'))
    throw new SysOpUsageError(`"${label}" must not start with "-"`);
}

function parseBaseOptions(
  options: GitBaseOptions,
  label: string,
): {
  readonly obj: Record<string, unknown>;
  readonly repo: string;
  readonly gitBinary?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
} {
  const obj = assertPlainObject(options, label);
  for (const key of GIT_REF_OPTIONS) assertNotOption(obj[key], key);
  const repo = requireNonEmptyString(obj, 'repo');
  const gitBinary = optionalString(obj, 'gitBinary');
  const timeoutMs = optionalPositiveInt(obj, 'timeoutMs');
  const signal = optionalAbortSignal(obj);
  return {
    obj,
    repo,
    ...(gitBinary !== undefined ? { gitBinary } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(signal !== undefined ? { signal } : {}),
  };
}

function hasConflictMarkers(content: string): boolean {
  return /^<{7}(?:\s|$)/m.test(content) && /^={7}(?:\s|$)/m.test(content) && /^>{7}(?:\s|$)/m.test(content);
}

async function scanConflictsInternal(
  gitBin: string,
  repo: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<UntimedSysOpResult<GitConflictsData>> {
  const res = await spawnGitRaw({
    gitBin,
    cwd: repo,
    args: ['ls-files', '--unmerged', '--full-name', '-z'],
    timeoutMs,
    maxBufferBytes: MAX_BUFFER_DEFAULT,
    ...(signal ? { signal } : {}),
  });
  const commonFail = mapCommonGitFailure<GitConflictsData>(res, repo);
  if (commonFail) return commonFail;
  if (res.code !== 0) {
    return failResult('error', res.stderr.trim() || 'Failed to list unmerged files', {
      diagnostics: makeGitDiagnostics(res),
    });
  }

  const stages = new Map<string, Set<string>>();
  for (const entry of res.stdout.split('\0')) {
    const tab = entry.indexOf('\t');
    if (tab < 0) continue;
    const stage = entry.slice(0, tab).split(' ')[2] ?? '';
    const relPath = entry.slice(tab + 1);
    const seen = stages.get(relPath) ?? new Set<string>();
    seen.add(stage);
    stages.set(relPath, seen);
  }
  const unmerged = [...stages.keys()];
  const unresolved: string[] = [];
  const resolved: string[] = [];

  for (const [relPath, present] of stages) {
    // Delete/modify and binary conflicts carry no text markers. Only an explicit
    // `git add` or `git rm` can settle them, so they stay unresolved until then.
    if (!present.has('2') || !present.has('3')) {
      unresolved.push(relPath);
      continue;
    }
    try {
      const content = await readFile(resolve(repo, relPath));
      if (content.includes(0) || hasConflictMarkers(content.toString('utf8'))) unresolved.push(relPath);
      else resolved.push(relPath);
    } catch {
      unresolved.push(relPath);
    }
  }

  return okResult({ unmerged, unresolved, resolved });
}

export async function status(
  options: GitBaseOptions & { includeUntracked?: boolean },
): Promise<SysOpResult<GitStatusData>> {
  const base = parseBaseOptions(options, 'git.status options');
  const timeoutMs = base.timeoutMs ?? TIMEOUT_READ_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const [statusRes, mergeHeadRes] = await Promise.all([
      spawnGitRaw({
        gitBin,
        cwd: repo,
        args: [
          'status',
          '--porcelain=v2',
          '-z',
          '--branch',
          ...(options.includeUntracked ? ['--untracked-files=normal'] : []),
        ],
        timeoutMs,
        maxBufferBytes: MAX_BUFFER_DEFAULT,
        ...(base.signal ? { signal: base.signal } : {}),
      }),
      spawnGitRaw({
        gitBin,
        cwd: repo,
        args: ['rev-parse', '--verify', '-q', 'MERGE_HEAD'],
        timeoutMs,
        maxBufferBytes: MAX_BUFFER_DEFAULT,
        ...(base.signal ? { signal: base.signal } : {}),
      }),
    ]);

    const commonFail = mapCommonGitFailure<GitStatusData>(statusRes, repo);
    if (commonFail) return commonFail;
    if (statusRes.code !== 0) {
      return failResult('error', statusRes.stderr.trim() || 'git status failed', {
        diagnostics: makeGitDiagnostics(statusRes),
      });
    }

    let branch: string | null = null;
    let detached = false;
    let head: string | null = null;
    const staged: string[] = [];
    const modified: string[] = [];
    const untracked: string[] = [];
    const unmerged: string[] = [];

    const tokens = statusRes.stdout.split('\0');
    for (let i = 0; i < tokens.length; i++) {
      const entry = tokens[i];
      if (!entry) continue;

      if (entry.startsWith('# ')) {
        if (entry.startsWith('# branch.oid ')) {
          const val = entry.slice('# branch.oid '.length).trim();
          head = val === '(initial)' ? null : val;
        } else if (entry.startsWith('# branch.head ')) {
          const val = entry.slice('# branch.head '.length).trim();
          if (val === '(detached)') {
            detached = true;
            branch = null;
          } else {
            detached = false;
            branch = val;
          }
        }
        continue;
      }

      if (entry.startsWith('1 ')) {
        // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
        const match = /^1 (.)(.) \S+ \S+ \S+ \S+ \S+ \S+ (.+)$/.exec(entry);
        if (match) {
          const x = match[1]!;
          const y = match[2]!;
          const filePath = match[3]!;
          if (x !== '.') staged.push(filePath);
          if (y !== '.') modified.push(filePath);
        }
        continue;
      }

      if (entry.startsWith('2 ')) {
        // 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>\0<origPath>
        const match = /^2 (.)(.) \S+ \S+ \S+ \S+ \S+ \S+ \S+ (.+)$/.exec(entry);
        if (match) {
          const x = match[1]!;
          const y = match[2]!;
          const filePath = match[3]!;
          if (x !== '.') staged.push(filePath);
          if (y !== '.') modified.push(filePath);
        }
        // Skip origPath token
        i++;
        continue;
      }

      if (entry.startsWith('u ')) {
        // u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
        const match = /^u \S+ \S+ \S+ \S+ \S+ \S+ \S+ \S+ \S+ (.+)$/.exec(entry);
        if (match?.[1]) {
          unmerged.push(match[1]);
        }
        continue;
      }

      if (entry.startsWith('? ')) {
        untracked.push(entry.slice(2));
      }
    }

    const mergeInProgress = mergeHeadRes.code === 0 && mergeHeadRes.stdout.trim().length > 0;
    const dirty = staged.length > 0 || modified.length > 0 || untracked.length > 0 || unmerged.length > 0;

    return okResult({
      branch,
      detached,
      head,
      dirty,
      mergeInProgress,
      staged,
      modified,
      untracked,
      unmerged,
    });
  });
}

export async function branches(options: GitBranchesOptions): Promise<SysOpResult<GitBranchesData>> {
  const base = parseBaseOptions(options, 'git.branches options');
  const includeRemote = optionalBoolean(base.obj, 'includeRemote') ?? false;
  const timeoutMs = base.timeoutMs ?? TIMEOUT_READ_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const refs = includeRemote ? ['refs/heads', 'refs/remotes'] : ['refs/heads'];
    const res = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['for-each-ref', '--format=%(HEAD)%00%(refname:short)%00%(objectname)%00%(refname)', ...refs],
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    const commonFail = mapCommonGitFailure<GitBranchesData>(res, repo);
    if (commonFail) return commonFail;
    if (res.code !== 0) {
      return failResult('error', res.stderr.trim() || 'git for-each-ref failed', {
        diagnostics: makeGitDiagnostics(res),
      });
    }

    let current: string | null = null;
    const list: GitBranchInfo[] = [];
    for (const line of res.stdout.split(/\r?\n/)) {
      if (line.length === 0) continue;
      const parts = line.split('\0');
      const headFlag = parts[0] ?? '';
      const name = parts[1] ?? '';
      const commit = parts[2] ?? '';
      const fullRef = parts[3] ?? '';
      if (!name) continue;
      const isCurrent = headFlag.trim() === '*';
      if (isCurrent) {
        current = name;
      }
      list.push({
        name,
        commit,
        current: isCurrent,
        remote: fullRef.startsWith('refs/remotes/'),
      });
    }

    return okResult({ current, branches: list });
  });
}

export async function branchDelete(
  options: GitBranchDeleteOptions,
): Promise<SysOpResult<GitBranchDeleteData>> {
  const base = parseBaseOptions(options, 'git.branchDelete options');
  const branch = requireNonEmptyString(base.obj, 'branch');
  const force = optionalBoolean(base.obj, 'force') ?? true;
  const timeoutMs = base.timeoutMs ?? TIMEOUT_WRITE_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const res = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['branch', force ? '-D' : '-d', branch],
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    const commonFail = mapCommonGitFailure<GitBranchDeleteData>(res, repo);
    if (commonFail) return commonFail;
    if (res.code !== 0) {
      const lower = res.stderr.toLowerCase();
      if (/branch\s+['"]?.*['"]?\s+not found/i.test(res.stderr) || lower.includes('not found')) {
        return okResult({ branch, deleted: false });
      }
      if (lower.includes('used by worktree') || lower.includes('checked out at')) {
        return failResult('blocked', res.stderr.trim(), { diagnostics: makeGitDiagnostics(res) });
      }
      return failResult('error', res.stderr.trim() || `git branch delete failed for "${branch}"`, {
        diagnostics: makeGitDiagnostics(res),
      });
    }

    return okResult({ branch, deleted: true });
  });
}

export async function revListCount(
  options: GitRevListCountOptions,
): Promise<SysOpResult<GitRevListCountData>> {
  const base = parseBaseOptions(options, 'git.revListCount options');
  const leftRef = requireNonEmptyString(base.obj, 'leftRef');
  const rightRef = requireNonEmptyString(base.obj, 'rightRef');
  const timeoutMs = base.timeoutMs ?? TIMEOUT_READ_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const res = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['rev-list', '--left-right', '--count', `${leftRef}...${rightRef}`],
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    const commonFail = mapCommonGitFailure<GitRevListCountData>(res, repo);
    if (commonFail) return commonFail;
    if (res.code !== 0) {
      const lower = res.stderr.toLowerCase();
      if (
        lower.includes('unknown revision') ||
        lower.includes('ambiguous argument') ||
        lower.includes('bad revision') ||
        lower.includes('not a valid object name')
      ) {
        return failResult('not_found', res.stderr.trim() || 'Ref not found for rev-list', {
          diagnostics: makeGitDiagnostics(res),
        });
      }
      return failResult('error', res.stderr.trim() || 'git rev-list --count failed', {
        diagnostics: makeGitDiagnostics(res),
      });
    }

    const parts = res.stdout.trim().split(/\s+/);
    const behind = Number.parseInt(parts[0] ?? '0', 10);
    const ahead = Number.parseInt(parts[1] ?? '0', 10);
    return okResult({
      behind: Number.isFinite(behind) ? behind : 0,
      ahead: Number.isFinite(ahead) ? ahead : 0,
    });
  });
}

export async function mergeBase(options: GitMergeBaseOptions): Promise<SysOpResult<GitMergeBaseData>> {
  const base = parseBaseOptions(options, 'git.mergeBase options');
  const refA = requireNonEmptyString(base.obj, 'refA');
  const refB = requireNonEmptyString(base.obj, 'refB');
  const timeoutMs = base.timeoutMs ?? TIMEOUT_READ_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const res = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['merge-base', refA, refB],
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    const commonFail = mapCommonGitFailure<GitMergeBaseData>(res, repo);
    if (commonFail) return commonFail;
    if (res.code !== 0) {
      const lower = res.stderr.toLowerCase();
      if (
        lower.includes('not a valid object name') ||
        lower.includes('not a valid commit') ||
        lower.includes('no merge base')
      ) {
        return failResult('not_found', res.stderr.trim() || 'No merge base found', {
          diagnostics: makeGitDiagnostics(res),
        });
      }
      return failResult('error', res.stderr.trim() || 'git merge-base failed', {
        diagnostics: makeGitDiagnostics(res),
      });
    }

    return okResult({ commit: res.stdout.trim() });
  });
}

export async function logRange(options: GitLogRangeOptions): Promise<SysOpResult<GitLogRangeData>> {
  const base = parseBaseOptions(options, 'git.logRange options');
  const baseRef = requireNonEmptyString(base.obj, 'baseRef');
  const headRef = requireNonEmptyString(base.obj, 'headRef');
  const maxCount = optionalPositiveInt(base.obj, 'maxCount');
  const timeoutMs = base.timeoutMs ?? TIMEOUT_READ_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const args = [
      'log',
      '--no-merges',
      '--format=%s',
      ...(maxCount !== undefined ? [`-n${maxCount}`] : []),
      `${baseRef}..${headRef}`,
    ];
    const res = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args,
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    const commonFail = mapCommonGitFailure<GitLogRangeData>(res, repo);
    if (commonFail) return commonFail;
    if (res.code !== 0) {
      const lower = res.stderr.toLowerCase();
      if (
        lower.includes('unknown revision') ||
        lower.includes('ambiguous argument') ||
        lower.includes('bad revision') ||
        lower.includes('not a valid object name')
      ) {
        return failResult('not_found', res.stderr.trim() || 'Ref not found for git log', {
          diagnostics: makeGitDiagnostics(res),
        });
      }
      return failResult('error', res.stderr.trim() || 'git log failed', {
        diagnostics: makeGitDiagnostics(res),
      });
    }

    const subjects = res.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    return okResult({ subjects });
  });
}

export async function headCommit(options: GitBaseOptions): Promise<SysOpResult<GitHeadCommitData>> {
  const base = parseBaseOptions(options, 'git.headCommit options');
  const timeoutMs = base.timeoutMs ?? TIMEOUT_READ_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const res = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['rev-parse', '--verify', 'HEAD'],
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    const commonFail = mapCommonGitFailure<GitHeadCommitData>(res, repo);
    if (commonFail) return commonFail;
    if (res.code !== 0) {
      const lower = res.stderr.toLowerCase();
      if (lower.includes('needed a single revision') || lower.includes('ambiguous argument')) {
        return failResult('not_found', 'HEAD commit does not exist (unborn branch)', {
          diagnostics: makeGitDiagnostics(res),
        });
      }
      return failResult('error', res.stderr.trim() || 'git rev-parse HEAD failed', {
        diagnostics: makeGitDiagnostics(res),
      });
    }

    return okResult({ commit: res.stdout.trim() });
  });
}

export async function currentBranch(options: GitBaseOptions): Promise<SysOpResult<GitCurrentBranchData>> {
  const base = parseBaseOptions(options, 'git.currentBranch options');
  const timeoutMs = base.timeoutMs ?? TIMEOUT_READ_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const res = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['symbolic-ref', '--short', 'HEAD'],
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    if (res.code === 0) {
      return okResult({ branch: res.stdout.trim(), detached: false });
    }

    const commonFail = mapCommonGitFailure<GitCurrentBranchData>(res, repo);
    if (commonFail) return commonFail;

    if (res.stderr.toLowerCase().includes('not a symbolic ref')) {
      return okResult({ branch: null, detached: true });
    }

    return failResult('error', res.stderr.trim() || 'git symbolic-ref failed', {
      diagnostics: makeGitDiagnostics(res),
    });
  });
}

export async function isRepo(options: GitBaseOptions): Promise<SysOpResult<GitIsRepoData>> {
  const base = parseBaseOptions(options, 'git.isRepo options');
  const timeoutMs = base.timeoutMs ?? TIMEOUT_READ_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const res = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['rev-parse', '--is-inside-work-tree'],
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    if (res.aborted)
      return failResult('aborted', 'Git command aborted', { diagnostics: makeGitDiagnostics(res) });
    if (res.timedOut)
      return failResult('timeout', 'Git command timed out', { diagnostics: makeGitDiagnostics(res) });
    if (res.code === 0 && res.stdout.trim() === 'true') {
      return okResult({ isRepo: true });
    }
    if (isNotGitRepoError(res.stderr) || res.code === 0) {
      return okResult({ isRepo: false });
    }
    const lockPath = detectLockPath(res.stderr, repo);
    if (lockPath !== undefined) {
      return failResult('locked', `Git repository is locked (${lockPath})`, {
        data: { lockPath } as unknown as GitIsRepoData,
        diagnostics: makeGitDiagnostics(res),
      });
    }
    return failResult('error', res.stderr.trim() || 'Failed to check git repository', {
      diagnostics: makeGitDiagnostics(res),
    });
  });
}

export async function gitDir(options: GitBaseOptions): Promise<SysOpResult<GitDirData>> {
  const base = parseBaseOptions(options, 'git.gitDir options');
  const timeoutMs = base.timeoutMs ?? TIMEOUT_READ_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const res = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'],
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    const commonFail = mapCommonGitFailure<GitDirData>(res, repo);
    if (commonFail) return commonFail;
    if (res.code !== 0) {
      return failResult('error', res.stderr.trim() || 'git rev-parse --git-dir failed', {
        diagnostics: makeGitDiagnostics(res),
      });
    }

    const lines = res.stdout.trim().split(/\r?\n/);
    const gDir = lines[0]?.trim();
    const commonDir = lines[1]?.trim() ?? gDir;
    if (!gDir || !commonDir) {
      return failResult('error', 'Empty git-dir output', { diagnostics: makeGitDiagnostics(res) });
    }
    return okResult({ gitDir: gDir, commonDir });
  });
}

export async function untrackedFiles(options: GitBaseOptions): Promise<SysOpResult<GitUntrackedFilesData>> {
  const base = parseBaseOptions(options, 'git.untrackedFiles options');
  const timeoutMs = base.timeoutMs ?? TIMEOUT_READ_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const res = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['ls-files', '--others', '--exclude-standard', '-z'],
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    const commonFail = mapCommonGitFailure<GitUntrackedFilesData>(res, repo);
    if (commonFail) return commonFail;
    if (res.code !== 0) {
      return failResult('error', res.stderr.trim() || 'git ls-files failed', {
        diagnostics: makeGitDiagnostics(res),
      });
    }

    const files = res.stdout.split('\0').filter((p) => p.length > 0);
    return okResult({ files });
  });
}

export async function conflicts(options: GitBaseOptions): Promise<SysOpResult<GitConflictsData>> {
  const base = parseBaseOptions(options, 'git.conflicts options');
  const timeoutMs = base.timeoutMs ?? TIMEOUT_READ_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    return scanConflictsInternal(prep.ctx.gitBin, prep.ctx.repo, timeoutMs, base.signal);
  });
}

export async function worktreeAdd(options: GitWorktreeAddOptions): Promise<SysOpResult<GitWorktreeAddData>> {
  const base = parseBaseOptions(options, 'git.worktreeAdd options');
  const wtPath = requireNonEmptyString(base.obj, 'path');
  const branch = requireNonEmptyString(base.obj, 'branch');
  const baseRef = optionalString(base.obj, 'baseRef');
  const detach = optionalBoolean(base.obj, 'detach') ?? false;
  const timeoutMs = base.timeoutMs ?? TIMEOUT_WRITE_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    if (detach) {
      const args = ['worktree', 'add', '--detach', wtPath, ...(baseRef ? [baseRef] : [])];
      const res = await spawnGitRaw({
        gitBin,
        cwd: repo,
        args,
        timeoutMs,
        maxBufferBytes: MAX_BUFFER_DEFAULT,
        ...(base.signal ? { signal: base.signal } : {}),
      });
      const commonFail = mapCommonGitFailure<GitWorktreeAddData>(res, repo);
      if (commonFail) return commonFail;
      if (res.code !== 0) {
        return failResult('error', res.stderr.trim() || 'git worktree add --detach failed', {
          diagnostics: makeGitDiagnostics(res),
        });
      }
      const headRes = await spawnGitRaw({
        gitBin,
        cwd: wtPath,
        args: ['rev-parse', 'HEAD'],
        timeoutMs: TIMEOUT_READ_MS,
        maxBufferBytes: MAX_BUFFER_DEFAULT,
        ...(base.signal ? { signal: base.signal } : {}),
      });
      return okResult({
        path: wtPath,
        branch,
        reused: false,
        headCommit: headRes.stdout.trim(),
      });
    }

    const refCheck = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`],
      timeoutMs: TIMEOUT_READ_MS,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    const refCheckFail = mapCommonGitFailure<GitWorktreeAddData>(refCheck, repo);
    if (refCheckFail) return refCheckFail;

    const reused = refCheck.code === 0;
    const args = reused
      ? ['worktree', 'add', wtPath, branch]
      : ['worktree', 'add', '-b', branch, wtPath, ...(baseRef ? [baseRef] : [])];

    const addRes = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args,
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    const commonFail = mapCommonGitFailure<GitWorktreeAddData>(addRes, repo);
    if (commonFail) return commonFail;
    if (addRes.code !== 0) {
      const lower = addRes.stderr.toLowerCase();
      if (lower.includes('already checked out') || lower.includes('already exists')) {
        return failResult('blocked', addRes.stderr.trim(), {
          diagnostics: makeGitDiagnostics(addRes),
        });
      }
      return failResult('error', addRes.stderr.trim() || 'git worktree add failed', {
        diagnostics: makeGitDiagnostics(addRes),
      });
    }

    const headRes = await spawnGitRaw({
      gitBin,
      cwd: wtPath,
      args: ['rev-parse', 'HEAD'],
      timeoutMs: TIMEOUT_READ_MS,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    return okResult({
      path: wtPath,
      branch,
      reused,
      headCommit: headRes.stdout.trim(),
    });
  });
}

export async function worktreeRemove(
  options: GitWorktreeRemoveOptions,
): Promise<SysOpResult<GitWorktreeRemoveData>> {
  const base = parseBaseOptions(options, 'git.worktreeRemove options');
  const wtPath = requireNonEmptyString(base.obj, 'path');
  const force = optionalBoolean(base.obj, 'force') ?? false;
  const timeoutMs = base.timeoutMs ?? TIMEOUT_WRITE_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const args = ['worktree', 'remove', ...(force ? ['--force'] : []), wtPath];
    const res = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args,
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    const commonFail = mapCommonGitFailure<GitWorktreeRemoveData>(res, repo);
    if (commonFail) return commonFail;
    if (res.code !== 0) {
      const lower = res.stderr.toLowerCase();
      if (lower.includes('contains modified or untracked files')) {
        return failResult('dirty', res.stderr.trim(), { diagnostics: makeGitDiagnostics(res) });
      }
      if (lower.includes('is not a working tree')) {
        return failResult('not_found', res.stderr.trim(), { diagnostics: makeGitDiagnostics(res) });
      }
      return failResult('error', res.stderr.trim() || 'git worktree remove failed', {
        diagnostics: makeGitDiagnostics(res),
      });
    }

    return okResult({ path: wtPath, removed: true });
  });
}

export async function worktreeList(options: GitBaseOptions): Promise<SysOpResult<GitWorktreeListData>> {
  const base = parseBaseOptions(options, 'git.worktreeList options');
  const timeoutMs = base.timeoutMs ?? TIMEOUT_READ_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const res = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['worktree', 'list', '--porcelain', '-z'],
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    const commonFail = mapCommonGitFailure<GitWorktreeListData>(res, repo);
    if (commonFail) return commonFail;
    if (res.code !== 0) {
      return failResult('error', res.stderr.trim() || 'git worktree list failed', {
        diagnostics: makeGitDiagnostics(res),
      });
    }

    const worktrees: GitWorktreeInfo[] = [];
    const tokens = res.stdout.split('\0');
    let current: {
      path: string;
      head: string | null;
      branch: string | null;
      detached: boolean;
      bare: boolean;
      locked: boolean;
      prunable: boolean;
    } | null = null;

    for (const token of tokens) {
      if (token.length === 0) {
        if (current) {
          worktrees.push(current);
          current = null;
        }
        continue;
      }
      if (token.startsWith('worktree ')) {
        if (current) worktrees.push(current);
        current = {
          path: token.slice('worktree '.length),
          head: null,
          branch: null,
          detached: false,
          bare: false,
          locked: false,
          prunable: false,
        };
      } else if (current) {
        if (token.startsWith('HEAD ')) {
          current.head = token.slice('HEAD '.length);
        } else if (token.startsWith('branch ')) {
          const rawBranch = token.slice('branch '.length);
          current.branch = rawBranch.startsWith('refs/heads/')
            ? rawBranch.slice('refs/heads/'.length)
            : rawBranch;
        } else if (token === 'detached') {
          current.detached = true;
        } else if (token === 'bare') {
          current.bare = true;
        } else if (token === 'locked' || token.startsWith('locked ')) {
          current.locked = true;
        } else if (token === 'prunable' || token.startsWith('prunable ')) {
          current.prunable = true;
        }
      }
    }
    if (current) {
      worktrees.push(current);
    }

    return okResult({ worktrees });
  });
}

export async function worktreePrune(
  options: GitWorktreePruneOptions,
): Promise<SysOpResult<GitWorktreePruneData>> {
  const base = parseBaseOptions(options, 'git.worktreePrune options');
  const dryRun = optionalBoolean(base.obj, 'dryRun') ?? false;
  const expire = optionalString(base.obj, 'expire');
  const timeoutMs = base.timeoutMs ?? TIMEOUT_WRITE_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const args = [
      'worktree',
      'prune',
      ...(dryRun ? ['--dry-run'] : []),
      ...(expire ? ['--expire', expire] : []),
    ];
    const res = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args,
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    const commonFail = mapCommonGitFailure<GitWorktreePruneData>(res, repo);
    if (commonFail) return commonFail;
    if (res.code !== 0) {
      return failResult('error', res.stderr.trim() || 'git worktree prune failed', {
        diagnostics: makeGitDiagnostics(res),
      });
    }

    return okResult({ pruned: true });
  });
}

export async function snapshotCommit(
  options: GitSnapshotCommitOptions,
): Promise<SysOpResult<GitSnapshotCommitData>> {
  const base = parseBaseOptions(options, 'git.snapshotCommit options');
  const message = requireNonEmptyString(base.obj, 'message');
  const allowEmpty = optionalBoolean(base.obj, 'allowEmpty') ?? false;
  const timeoutMs = base.timeoutMs ?? TIMEOUT_WRITE_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const addRes = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['add', '-A'],
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });
    const addFail = mapCommonGitFailure<GitSnapshotCommitData>(addRes, repo);
    if (addFail) return addFail;
    if (addRes.code !== 0) {
      return failResult('error', addRes.stderr.trim() || 'git add -A failed', {
        diagnostics: makeGitDiagnostics(addRes),
      });
    }

    const stRes = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['status', '--porcelain=v2', '-z'],
      timeoutMs: TIMEOUT_READ_MS,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });
    const stFail = mapCommonGitFailure<GitSnapshotCommitData>(stRes, repo);
    if (stFail) return stFail;

    const hasStagedOrUnmerged = stRes.stdout
      .split('\0')
      .some((entry) => entry.startsWith('1 ') || entry.startsWith('2 ') || entry.startsWith('u '));

    if (!hasStagedOrUnmerged && !allowEmpty) {
      return okResult({ committed: false });
    }

    const commitArgs = ['commit', '-m', message, ...(allowEmpty ? ['--allow-empty'] : [])];
    const { res: commitRes, fallbackIdentity } = await runGitWithIdentityFallback({
      gitBin,
      cwd: repo,
      args: commitArgs,
      timeoutMs,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    const commitFail = mapCommonGitFailure<GitSnapshotCommitData>(commitRes, repo);
    if (commitFail) return commitFail;
    if (commitRes.code !== 0) {
      const lower = commitRes.stderr.toLowerCase();
      if (lower.includes('unmerged') || lower.includes('unresolved conflict')) {
        const conflictScan = await scanConflictsInternal(gitBin, repo, TIMEOUT_READ_MS, base.signal);
        return failResult('conflict', commitRes.stderr.trim(), {
          data: { conflictFiles: conflictScan.data?.unresolved ?? [] } as unknown as GitSnapshotCommitData,
          diagnostics: makeGitDiagnostics(commitRes),
        });
      }
      return failResult('error', commitRes.stderr.trim() || 'git commit failed', {
        diagnostics: makeGitDiagnostics(commitRes),
      });
    }

    const headRes = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['rev-parse', 'HEAD'],
      timeoutMs: TIMEOUT_READ_MS,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    return okResult({
      committed: true,
      commit: headRes.stdout.trim(),
      ...(fallbackIdentity ? { fallbackIdentity: true } : {}),
    });
  });
}

async function handleMergeFailure<T>(
  res: RawGitExecResult,
  gitBin: string,
  repo: string,
  signal?: AbortSignal,
): Promise<UntimedSysOpResult<T>> {
  const commonFail = mapCommonGitFailure<T>(res, repo);
  if (commonFail) return commonFail;

  const combinedLower = `${res.stdout}\n${res.stderr}`.toLowerCase();
  if (
    combinedLower.includes('conflict') ||
    combinedLower.includes('fix conflicts and then commit') ||
    combinedLower.includes('unmerged files')
  ) {
    const scan = await scanConflictsInternal(gitBin, repo, TIMEOUT_READ_MS, signal);
    const conflictFiles = scan.data?.unmerged ?? [];
    return failResult('conflict', res.stderr.trim() || res.stdout.trim() || 'Merge conflict', {
      data: { conflictFiles } as unknown as T,
      diagnostics: makeGitDiagnostics(res),
    });
  }

  if (
    combinedLower.includes('would be overwritten by merge') ||
    combinedLower.includes('please commit your changes or stash them')
  ) {
    return failResult('dirty', res.stderr.trim(), { diagnostics: makeGitDiagnostics(res) });
  }

  if (combinedLower.includes('not possible to fast-forward')) {
    return failResult('blocked', res.stderr.trim(), { diagnostics: makeGitDiagnostics(res) });
  }

  return failResult('error', res.stderr.trim() || res.stdout.trim() || 'Git merge failed', {
    diagnostics: makeGitDiagnostics(res),
  });
}

export async function merge(options: GitMergeOptions): Promise<SysOpResult<GitMergeData>> {
  const base = parseBaseOptions(options, 'git.merge options');
  const branch = requireNonEmptyString(base.obj, 'branch');
  const message = optionalString(base.obj, 'message');
  const noFf = optionalBoolean(base.obj, 'noFf') ?? false;
  const ffOnly = optionalBoolean(base.obj, 'ffOnly') ?? false;
  const timeoutMs = base.timeoutMs ?? TIMEOUT_WRITE_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const args = [
      'merge',
      '--no-edit',
      ...(noFf ? ['--no-ff'] : []),
      ...(ffOnly ? ['--ff-only'] : []),
      ...(message !== undefined ? ['-m', message] : []),
      branch,
    ];

    const { res, fallbackIdentity } = await runGitWithIdentityFallback({
      gitBin,
      cwd: repo,
      args,
      timeoutMs,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    if (res.code !== 0) {
      return handleMergeFailure<GitMergeData>(res, gitBin, repo, base.signal);
    }

    const headRes = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['rev-parse', 'HEAD'],
      timeoutMs: TIMEOUT_READ_MS,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    return okResult({
      merged: true,
      commit: headRes.stdout.trim(),
      ...(fallbackIdentity ? { fallbackIdentity: true } : {}),
    });
  });
}

export async function mergeContinue(options: GitBaseOptions): Promise<SysOpResult<GitMergeData>> {
  const base = parseBaseOptions(options, 'git.mergeContinue options');
  const timeoutMs = base.timeoutMs ?? TIMEOUT_WRITE_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const { res, fallbackIdentity } = await runGitWithIdentityFallback({
      gitBin,
      cwd: repo,
      args: ['-c', 'core.editor=true', 'merge', '--continue'],
      timeoutMs,
      env: { GIT_EDITOR: 'true' },
      ...(base.signal ? { signal: base.signal } : {}),
    });

    if (res.code !== 0) {
      const lower = res.stderr.toLowerCase();
      if (lower.includes('there is no merge in progress')) {
        return failResult('blocked', res.stderr.trim(), { diagnostics: makeGitDiagnostics(res) });
      }
      return handleMergeFailure<GitMergeData>(res, gitBin, repo, base.signal);
    }

    const headRes = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['rev-parse', 'HEAD'],
      timeoutMs: TIMEOUT_READ_MS,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    return okResult({
      merged: true,
      commit: headRes.stdout.trim(),
      ...(fallbackIdentity ? { fallbackIdentity: true } : {}),
    });
  });
}

export async function mergeAbort(options: GitBaseOptions): Promise<SysOpResult<GitMergeAbortData>> {
  const base = parseBaseOptions(options, 'git.mergeAbort options');
  const timeoutMs = base.timeoutMs ?? TIMEOUT_WRITE_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const res = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['merge', '--abort'],
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    const commonFail = mapCommonGitFailure<GitMergeAbortData>(res, repo);
    if (commonFail) return commonFail;
    if (res.code !== 0) {
      const lower = res.stderr.toLowerCase();
      if (lower.includes('no merge to abort')) {
        return failResult('blocked', res.stderr.trim(), { diagnostics: makeGitDiagnostics(res) });
      }
      return failResult('error', res.stderr.trim() || 'git merge --abort failed', {
        diagnostics: makeGitDiagnostics(res),
      });
    }

    return okResult({ aborted: true });
  });
}

async function verifyCheckedOutCleanTarget(
  gitBin: string,
  repo: string,
  targetBranch: string,
  expectedTargetCommit?: string,
  signal?: AbortSignal,
): Promise<UntimedSysOpResult<never> | undefined> {
  const branchRes = await spawnGitRaw({
    gitBin,
    cwd: repo,
    args: ['symbolic-ref', '--short', 'HEAD'],
    timeoutMs: TIMEOUT_READ_MS,
    maxBufferBytes: MAX_BUFFER_DEFAULT,
    ...(signal ? { signal } : {}),
  });
  const branchFail = mapCommonGitFailure<never>(branchRes, repo);
  if (branchFail) return branchFail;

  if (branchRes.code !== 0 || branchRes.stdout.trim() !== targetBranch) {
    return failResult('blocked', `Repository is not checked out on target branch "${targetBranch}"`, {
      diagnostics: makeGitDiagnostics(branchRes),
    });
  }

  const stRes = await spawnGitRaw({
    gitBin,
    cwd: repo,
    args: ['status', '--porcelain=v2', '--branch', '-z'],
    timeoutMs: TIMEOUT_READ_MS,
    maxBufferBytes: MAX_BUFFER_DEFAULT,
    ...(signal ? { signal } : {}),
  });
  const stFail = mapCommonGitFailure<never>(stRes, repo);
  if (stFail) return stFail;
  if (stRes.code !== 0) return failResult('error', 'Cannot inspect target repository');
  const records = stRes.stdout.split('\0');
  if (
    expectedTargetCommit &&
    (!records.includes('# branch.oid ' + expectedTargetCommit) ||
      !records.includes('# branch.head ' + targetBranch))
  ) {
    return failResult('blocked', 'Target moved after verification');
  }

  const isDirty = records.some((t) => t.length > 0 && !t.startsWith('# '));
  if (isDirty) {
    return failResult('dirty', 'Target repository working tree is dirty');
  }
  return undefined;
}

export async function squashInto(options: GitSquashIntoOptions): Promise<SysOpResult<GitSquashIntoData>> {
  const base = parseBaseOptions(options, 'git.squashInto options');
  const sourceBranch = requireNonEmptyString(base.obj, 'sourceBranch');
  const targetBranch = requireNonEmptyString(base.obj, 'targetBranch');
  const message = requireNonEmptyString(base.obj, 'message');
  const deleteSource = optionalBoolean(base.obj, 'deleteSource') ?? false;
  const timeoutMs = base.timeoutMs ?? TIMEOUT_WRITE_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const preErr = await verifyCheckedOutCleanTarget(
      gitBin,
      repo,
      targetBranch,
      optionalString(base.obj, 'expectedTargetCommit'),
      base.signal,
    );
    if (preErr) return preErr;

    const mergeRes = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['merge', '--squash', sourceBranch],
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    if (mergeRes.code !== 0) {
      return handleMergeFailure<GitSquashIntoData>(mergeRes, gitBin, repo, base.signal);
    }

    const diffCheck = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['diff', '--cached', '--quiet'],
      timeoutMs: TIMEOUT_READ_MS,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    let committed = false;
    let fallbackIdentity = false;

    if (diffCheck.code === 1) {
      const commitAttempt = await runGitWithIdentityFallback({
        gitBin,
        cwd: repo,
        args: ['commit', '-m', message],
        timeoutMs,
        ...(base.signal ? { signal: base.signal } : {}),
      });
      const commitFail = mapCommonGitFailure<GitSquashIntoData>(commitAttempt.res, repo);
      if (commitFail) return commitFail;
      if (commitAttempt.res.code !== 0) {
        return failResult('error', commitAttempt.res.stderr.trim() || 'git commit failed after squash', {
          diagnostics: makeGitDiagnostics(commitAttempt.res),
        });
      }
      committed = true;
      fallbackIdentity = commitAttempt.fallbackIdentity;
    }

    if (deleteSource) {
      await spawnGitRaw({
        gitBin,
        cwd: repo,
        args: ['branch', '-D', sourceBranch],
        timeoutMs: TIMEOUT_READ_MS,
        maxBufferBytes: MAX_BUFFER_DEFAULT,
        ...(base.signal ? { signal: base.signal } : {}),
      });
    }

    const headRes = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['rev-parse', 'HEAD'],
      timeoutMs: TIMEOUT_READ_MS,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    return okResult({
      committed,
      commit: headRes.stdout.trim(),
      ...(fallbackIdentity ? { fallbackIdentity: true } : {}),
    });
  });
}

export async function ffInto(options: GitFfIntoOptions): Promise<SysOpResult<GitFfIntoData>> {
  const base = parseBaseOptions(options, 'git.ffInto options');
  const sourceBranch = requireNonEmptyString(base.obj, 'sourceBranch');
  const targetBranch = requireNonEmptyString(base.obj, 'targetBranch');
  const timeoutMs = base.timeoutMs ?? TIMEOUT_WRITE_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const preErr = await verifyCheckedOutCleanTarget(
      gitBin,
      repo,
      targetBranch,
      optionalString(base.obj, 'expectedTargetCommit'),
      base.signal,
    );
    if (preErr) return preErr;

    const mergeRes = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['merge', '--ff-only', sourceBranch],
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    if (mergeRes.code !== 0) {
      return handleMergeFailure<GitFfIntoData>(mergeRes, gitBin, repo, base.signal);
    }

    const headRes = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['rev-parse', 'HEAD'],
      timeoutMs: TIMEOUT_READ_MS,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    return okResult({ commit: headRes.stdout.trim() });
  });
}

export async function noFfInto(options: GitNoFfIntoOptions): Promise<SysOpResult<GitNoFfIntoData>> {
  const base = parseBaseOptions(options, 'git.noFfInto options');
  const sourceBranch = requireNonEmptyString(base.obj, 'sourceBranch');
  const targetBranch = requireNonEmptyString(base.obj, 'targetBranch');
  const message = requireNonEmptyString(base.obj, 'message');
  const timeoutMs = base.timeoutMs ?? TIMEOUT_WRITE_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const preErr = await verifyCheckedOutCleanTarget(
      gitBin,
      repo,
      targetBranch,
      optionalString(base.obj, 'expectedTargetCommit'),
      base.signal,
    );
    if (preErr) return preErr;

    const { res: mergeRes, fallbackIdentity } = await runGitWithIdentityFallback({
      gitBin,
      cwd: repo,
      args: ['merge', '--no-ff', '--no-edit', '-m', message, sourceBranch],
      timeoutMs,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    if (mergeRes.code !== 0) {
      return handleMergeFailure<GitNoFfIntoData>(mergeRes, gitBin, repo, base.signal);
    }

    const headRes = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['rev-parse', 'HEAD'],
      timeoutMs: TIMEOUT_READ_MS,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    return okResult({
      commit: headRes.stdout.trim(),
      ...(fallbackIdentity ? { fallbackIdentity: true } : {}),
    });
  });
}

export async function commitTreeUpdateRef(
  options: GitCommitTreeUpdateRefOptions,
): Promise<SysOpResult<GitCommitTreeUpdateRefData>> {
  const base = parseBaseOptions(options, 'git.commitTreeUpdateRef options');
  const rawRef = requireNonEmptyString(base.obj, 'ref');
  const expectedOldCommit = requireNonEmptyString(base.obj, 'expectedOldCommit');
  const message = requireNonEmptyString(base.obj, 'message');
  const sourceRef = optionalString(base.obj, 'sourceRef');
  const tree = optionalString(base.obj, 'tree');
  const parents = optionalStringArray(base.obj, 'parents');
  const style = optionalString(base.obj, 'style') ?? 'squash';
  if (style !== 'squash' && style !== 'no_ff' && style !== 'ff_only') {
    throw new SysOpUsageError('"style" must be "squash", "no_ff", or "ff_only"');
  }
  if (tree === undefined && sourceRef === undefined) {
    throw new SysOpUsageError('Either "tree" or "sourceRef" must be provided');
  }
  const timeoutMs = base.timeoutMs ?? TIMEOUT_WRITE_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const fullRef = rawRef === 'HEAD' || rawRef.startsWith('refs/') ? rawRef : `refs/heads/${rawRef}`;
    let newCommit = '';
    let fallbackIdentity = false;

    if (tree !== undefined) {
      const parentList = parents ?? [expectedOldCommit];
      const commitTreeArgs = ['commit-tree', tree];
      for (const p of parentList) {
        commitTreeArgs.push('-p', p);
      }
      commitTreeArgs.push('-m', message);

      const attempt = await runGitWithIdentityFallback({
        gitBin,
        cwd: repo,
        args: commitTreeArgs,
        timeoutMs,
        ...(base.signal ? { signal: base.signal } : {}),
      });
      const ctFail = mapCommonGitFailure<GitCommitTreeUpdateRefData>(attempt.res, repo);
      if (ctFail) return ctFail;
      if (attempt.res.code !== 0) {
        return failResult('error', attempt.res.stderr.trim() || 'git commit-tree failed', {
          diagnostics: makeGitDiagnostics(attempt.res),
        });
      }
      newCommit = attempt.res.stdout.trim();
      fallbackIdentity = attempt.fallbackIdentity;
    } else if (sourceRef !== undefined) {
      const srcCommitRes = await spawnGitRaw({
        gitBin,
        cwd: repo,
        args: ['rev-parse', '--verify', sourceRef],
        timeoutMs: TIMEOUT_READ_MS,
        maxBufferBytes: MAX_BUFFER_DEFAULT,
        ...(base.signal ? { signal: base.signal } : {}),
      });
      const srcFail = mapCommonGitFailure<GitCommitTreeUpdateRefData>(srcCommitRes, repo);
      if (srcFail) return srcFail;
      if (srcCommitRes.code !== 0) {
        return failResult('not_found', srcCommitRes.stderr.trim() || `Source ref not found: ${sourceRef}`, {
          diagnostics: makeGitDiagnostics(srcCommitRes),
        });
      }
      const sourceCommit = srcCommitRes.stdout.trim();
      if (sourceCommit === expectedOldCommit) {
        return okResult({
          ref: fullRef,
          commit: expectedOldCommit,
          previousCommit: expectedOldCommit,
        });
      }

      if (style === 'ff_only') {
        const ancRes = await spawnGitRaw({
          gitBin,
          cwd: repo,
          args: ['merge-base', '--is-ancestor', expectedOldCommit, sourceCommit],
          timeoutMs: TIMEOUT_READ_MS,
          maxBufferBytes: MAX_BUFFER_DEFAULT,
          ...(base.signal ? { signal: base.signal } : {}),
        });
        const ancFail = mapCommonGitFailure<GitCommitTreeUpdateRefData>(ancRes, repo);
        if (ancFail) return ancFail;
        if (ancRes.code !== 0) {
          return failResult('blocked', 'Target cannot fast-forward to sourceRef', {
            diagnostics: makeGitDiagnostics(ancRes),
          });
        }
        newCommit = sourceCommit;
      } else {
        const treeRes = await spawnGitRaw({
          gitBin,
          cwd: repo,
          args: ['rev-parse', '--verify', `${sourceCommit}^{tree}`],
          timeoutMs: TIMEOUT_READ_MS,
          maxBufferBytes: MAX_BUFFER_DEFAULT,
          ...(base.signal ? { signal: base.signal } : {}),
        });
        const treeFail = mapCommonGitFailure<GitCommitTreeUpdateRefData>(treeRes, repo);
        if (treeFail) return treeFail;
        if (treeRes.code !== 0) {
          return failResult('error', treeRes.stderr.trim() || 'Failed to resolve source tree', {
            diagnostics: makeGitDiagnostics(treeRes),
          });
        }
        const sourceTree = treeRes.stdout.trim();
        const commitTreeArgs = ['commit-tree', sourceTree, '-p', expectedOldCommit];
        if (style === 'no_ff') {
          commitTreeArgs.push('-p', sourceCommit);
        }
        commitTreeArgs.push('-m', message);

        const attempt = await runGitWithIdentityFallback({
          gitBin,
          cwd: repo,
          args: commitTreeArgs,
          timeoutMs,
          ...(base.signal ? { signal: base.signal } : {}),
        });
        const ctFail = mapCommonGitFailure<GitCommitTreeUpdateRefData>(attempt.res, repo);
        if (ctFail) return ctFail;
        if (attempt.res.code !== 0) {
          return failResult('error', attempt.res.stderr.trim() || 'git commit-tree failed', {
            diagnostics: makeGitDiagnostics(attempt.res),
          });
        }
        newCommit = attempt.res.stdout.trim();
        fallbackIdentity = attempt.fallbackIdentity;
      }
    }

    const updateRes = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['update-ref', fullRef, newCommit, expectedOldCommit],
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    const updateFail = mapCommonGitFailure<GitCommitTreeUpdateRefData>(updateRes, repo);
    if (updateFail) return updateFail;
    if (updateRes.code !== 0) {
      const lower = updateRes.stderr.toLowerCase();
      if (
        lower.includes('expected') ||
        lower.includes('cannot lock ref') ||
        lower.includes('reference already exists') ||
        lower.includes('failed to update ref')
      ) {
        return failResult('blocked', updateRes.stderr.trim() || 'CAS update-ref mismatch', {
          diagnostics: makeGitDiagnostics(updateRes),
        });
      }
      return failResult('error', updateRes.stderr.trim() || 'git update-ref failed', {
        diagnostics: makeGitDiagnostics(updateRes),
      });
    }

    return okResult({
      ref: fullRef,
      commit: newCommit,
      previousCommit: expectedOldCommit,
      ...(fallbackIdentity ? { fallbackIdentity: true } : {}),
    });
  });
}

export async function push(options: GitPushOptions): Promise<SysOpResult<GitPushData>> {
  const base = parseBaseOptions(options, 'git.push options');
  const remote = optionalString(base.obj, 'remote') ?? 'origin';
  const branch = optionalString(base.obj, 'branch');
  const setUpstream = optionalBoolean(base.obj, 'setUpstream') ?? false;
  const forceWithLease = optionalBoolean(base.obj, 'forceWithLease') ?? false;
  const timeoutMs = base.timeoutMs ?? TIMEOUT_PUSH_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const args = [
      'push',
      ...(setUpstream ? ['-u'] : []),
      ...(forceWithLease ? ['--force-with-lease'] : []),
      remote,
      ...(branch !== undefined ? [branch] : []),
    ];

    const res = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args,
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    const commonFail = mapCommonGitFailure<GitPushData>(res, repo);
    if (commonFail) return commonFail;
    if (res.code !== 0) {
      const lower = res.stderr.toLowerCase();
      if (lower.includes('rejected') || lower.includes('non-fast-forward') || lower.includes('stale info')) {
        return failResult('blocked', res.stderr.trim(), { diagnostics: makeGitDiagnostics(res) });
      }
      if (lower.includes('could not read from remote') || lower.includes('permission denied')) {
        return failResult('permission_denied', res.stderr.trim(), {
          diagnostics: makeGitDiagnostics(res),
        });
      }
      return failResult('error', res.stderr.trim() || 'git push failed', {
        diagnostics: makeGitDiagnostics(res),
      });
    }

    return okResult({
      remote,
      ...(branch !== undefined ? { branch } : {}),
      pushed: true,
    });
  });
}

export async function stashPush(options: GitStashPushOptions): Promise<SysOpResult<GitStashPushData>> {
  const base = parseBaseOptions(options, 'git.stashPush options');
  const message = requireNonEmptyString(base.obj, 'message');
  const includeUntracked = optionalBoolean(base.obj, 'includeUntracked') ?? true;
  const timeoutMs = base.timeoutMs ?? TIMEOUT_WRITE_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const args = ['stash', 'push', ...(includeUntracked ? ['-u'] : []), '-m', message];
    const res = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args,
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    const commonFail = mapCommonGitFailure<GitStashPushData>(res, repo);
    if (commonFail) return commonFail;
    if (res.code !== 0) {
      return failResult('error', res.stderr.trim() || 'git stash push failed', {
        diagnostics: makeGitDiagnostics(res),
      });
    }

    if (res.stdout.toLowerCase().includes('no local changes to save')) {
      return okResult({ stashed: false });
    }

    return okResult({ stashed: true, message });
  });
}

export async function stashPop(options: GitStashPopOptions): Promise<SysOpResult<GitStashPopData>> {
  const base = parseBaseOptions(options, 'git.stashPop options');
  const index = optionalNumber(base.obj, 'index');
  if (index !== undefined && (!Number.isInteger(index) || index < 0)) {
    throw new SysOpUsageError('"index" must be a non-negative integer if provided');
  }
  const timeoutMs = base.timeoutMs ?? TIMEOUT_WRITE_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const args = ['stash', 'pop', ...(index !== undefined ? [`stash@{${index}}`] : [])];
    const res = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args,
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    const commonFail = mapCommonGitFailure<GitStashPopData>(res, repo);
    if (commonFail) return commonFail;
    if (res.code !== 0) {
      const combined = `${res.stdout}\n${res.stderr}`.toLowerCase();
      if (combined.includes('no stash entries found') || combined.includes('is not a valid reference')) {
        return failResult('not_found', res.stderr.trim() || 'No stash entry found', {
          diagnostics: makeGitDiagnostics(res),
        });
      }
      if (combined.includes('conflict')) {
        const scan = await scanConflictsInternal(gitBin, repo, TIMEOUT_READ_MS, base.signal);
        return failResult('conflict', res.stderr.trim() || 'Stash pop conflict', {
          data: { conflictFiles: scan.data?.unmerged ?? [] } as unknown as GitStashPopData,
          diagnostics: makeGitDiagnostics(res),
        });
      }
      return failResult('error', res.stderr.trim() || 'git stash pop failed', {
        diagnostics: makeGitDiagnostics(res),
      });
    }

    return okResult({ popped: true });
  });
}

export async function stashDropByMarker(
  options: GitStashDropByMarkerOptions,
): Promise<SysOpResult<GitStashDropByMarkerData>> {
  const base = parseBaseOptions(options, 'git.stashDropByMarker options');
  const marker = requireNonEmptyString(base.obj, 'marker');
  const timeoutMs = base.timeoutMs ?? TIMEOUT_WRITE_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const listRes = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['stash', 'list', '--format=%gd%x00%s'],
      timeoutMs: TIMEOUT_READ_MS,
      maxBufferBytes: MAX_BUFFER_DEFAULT,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    const commonFail = mapCommonGitFailure<GitStashDropByMarkerData>(listRes, repo);
    if (commonFail) return commonFail;
    if (listRes.code !== 0) {
      return failResult('error', listRes.stderr.trim() || 'git stash list failed', {
        diagnostics: makeGitDiagnostics(listRes),
      });
    }

    const matchingRefs: string[] = [];
    for (const line of listRes.stdout.split(/\r?\n/)) {
      if (line.length === 0) continue;
      const sepIdx = line.indexOf('\0');
      if (sepIdx === -1) continue;
      const ref = line.slice(0, sepIdx);
      const subject = line.slice(sepIdx + 1);
      if (subject.includes(marker)) {
        matchingRefs.push(ref);
      }
    }

    // Drop in reverse order (highest stash@{N} index first) so indices do not shift
    const matched: string[] = [];
    for (let i = matchingRefs.length - 1; i >= 0; i--) {
      const stashRef = matchingRefs[i]!;
      const dropRes = await spawnGitRaw({
        gitBin,
        cwd: repo,
        args: ['stash', 'drop', stashRef],
        timeoutMs,
        maxBufferBytes: MAX_BUFFER_DEFAULT,
        ...(base.signal ? { signal: base.signal } : {}),
      });
      const dropFail = mapCommonGitFailure<GitStashDropByMarkerData>(dropRes, repo);
      if (dropFail) return dropFail;
      if (dropRes.code !== 0) {
        return failResult('error', dropRes.stderr.trim() || `git stash drop ${stashRef} failed`, {
          diagnostics: makeGitDiagnostics(dropRes),
        });
      }
      matched.push(stashRef);
    }

    return okResult({ dropped: matched.length, matched });
  });
}

export async function diffBinary(options: GitDiffBinaryOptions): Promise<SysOpResult<GitDiffBinaryData>> {
  const base = parseBaseOptions(options, 'git.diffBinary options');
  const baseRef = optionalString(base.obj, 'baseRef') ?? 'HEAD';
  const targetRef = optionalString(base.obj, 'targetRef');
  const timeoutMs = base.timeoutMs ?? TIMEOUT_DIFF_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const args = ['diff', '--binary', baseRef, ...(targetRef ? [targetRef] : [])];
    const res = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args,
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DIFF,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    const commonFail = mapCommonGitFailure<GitDiffBinaryData>(res, repo);
    if (commonFail) return commonFail;
    if (res.code !== 0) {
      return failResult('error', res.stderr.trim() || 'git diff --binary failed', {
        diagnostics: makeGitDiagnostics(res),
      });
    }

    return okResult({
      patch: res.stdout,
      byteSize: Buffer.byteLength(res.stdout, 'utf8'),
    });
  });
}

export async function applyPatch(options: GitApplyPatchOptions): Promise<SysOpResult<GitApplyPatchData>> {
  const base = parseBaseOptions(options, 'git.applyPatch options');
  const patch = requireString(base.obj, 'patch');
  const threeWay = optionalBoolean(base.obj, 'threeWay') ?? false;
  const check = optionalBoolean(base.obj, 'check') ?? false;
  const timeoutMs = base.timeoutMs ?? TIMEOUT_WRITE_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(base.repo, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    if (patch.length === 0) {
      return okResult({ applied: true });
    }

    const args = ['apply', ...(threeWay ? ['--3way'] : []), ...(check ? ['--check'] : []), '-'];
    const res = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args,
      stdinText: patch,
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DIFF,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    const commonFail = mapCommonGitFailure<GitApplyPatchData>(res, repo);
    if (commonFail) return commonFail;
    if (res.code !== 0) {
      const combined = `${res.stdout}\n${res.stderr}`.toLowerCase();
      if (
        combined.includes('patch does not apply') ||
        combined.includes('patch failed') ||
        combined.includes('conflict') ||
        combined.includes('with conflicts')
      ) {
        const scan = await scanConflictsInternal(gitBin, repo, TIMEOUT_READ_MS, base.signal);
        return failResult('conflict', res.stderr.trim() || 'Patch conflict', {
          data: { conflictFiles: scan.data?.unmerged ?? [] } as unknown as GitApplyPatchData,
          diagnostics: makeGitDiagnostics(res),
        });
      }
      return failResult('error', res.stderr.trim() || 'git apply failed', {
        diagnostics: makeGitDiagnostics(res),
      });
    }

    return okResult({ applied: true });
  });
}

function resolveDiffSides(
  defaultRepo: string,
  leftRaw: unknown,
  rightRaw: unknown,
): {
  readonly cwd: string;
  readonly leftRef: string;
  readonly rightRef?: string;
} {
  let cwd = defaultRepo;
  let leftRef = 'HEAD';
  let rightRef: string | undefined;

  const parseSide = (side: unknown, label: string): { readonly ref?: string; readonly cwd?: string } => {
    if (side === undefined) return {};
    if (typeof side === 'string') {
      if (side.trim().length === 0) {
        throw new SysOpUsageError(`"${label}" must not be empty`);
      }
      return { ref: side };
    }
    if (typeof side === 'object' && side !== null && !Array.isArray(side)) {
      const rec = side as Record<string, unknown>;
      const kind = rec['kind'];
      if (kind === 'commit' || kind === 'tree') {
        const sha = requireNonEmptyString(rec, 'sha');
        return { ref: sha };
      }
      if (kind === 'worktree') {
        const wtCwd = requireNonEmptyString(rec, 'cwd');
        return { cwd: wtCwd };
      }
    }
    throw new SysOpUsageError(`"${label}" must be a ref string or DiffSide object`);
  };

  const parsedLeft = parseSide(leftRaw, 'left');
  if (parsedLeft.ref !== undefined) leftRef = parsedLeft.ref;
  if (parsedLeft.cwd !== undefined) cwd = parsedLeft.cwd;

  const parsedRight = parseSide(rightRaw, 'right');
  if (parsedRight.ref !== undefined) rightRef = parsedRight.ref;
  if (parsedRight.cwd !== undefined) cwd = parsedRight.cwd;
  assertNotOption(leftRef, 'left');
  assertNotOption(rightRef, 'right');

  return {
    cwd,
    leftRef,
    ...(rightRef !== undefined ? { rightRef } : {}),
  };
}

function mapNameStatusCode(code: string): GitDiffSummaryFile['status'] {
  const ch = code[0];
  switch (ch) {
    case 'A':
      return 'added';
    case 'M':
      return 'modified';
    case 'D':
      return 'deleted';
    case 'R':
      return 'renamed';
    case 'C':
      return 'copied';
    default:
      return 'unknown';
  }
}

export async function diffSummary(options: GitDiffSummaryOptions): Promise<SysOpResult<GitDiffSummaryData>> {
  const base = parseBaseOptions(options, 'git.diffSummary options');
  const pathspec = optionalStringArray(base.obj, 'pathspec');
  const includeUntracked = optionalBoolean(base.obj, 'includeUntracked') ?? false;
  const sides = resolveDiffSides(base.repo, base.obj['left'], base.obj['right']);
  const timeoutMs = base.timeoutMs ?? TIMEOUT_DIFF_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(sides.cwd, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const refArgs = sides.rightRef ? [sides.leftRef, sides.rightRef] : [sides.leftRef];
    const pathArgs = pathspec && pathspec.length > 0 ? ['--', ...pathspec] : [];

    const [nameStatusRes, numstatRes] = await Promise.all([
      spawnGitRaw({
        gitBin,
        cwd: repo,
        args: ['diff', '--name-status', '-z', ...refArgs, ...pathArgs],
        timeoutMs,
        maxBufferBytes: MAX_BUFFER_DIFF,
        ...(base.signal ? { signal: base.signal } : {}),
      }),
      spawnGitRaw({
        gitBin,
        cwd: repo,
        args: ['diff', '--numstat', '-z', ...refArgs, ...pathArgs],
        timeoutMs,
        maxBufferBytes: MAX_BUFFER_DIFF,
        ...(base.signal ? { signal: base.signal } : {}),
      }),
    ]);

    const nsFail = mapCommonGitFailure<GitDiffSummaryData>(nameStatusRes, repo);
    if (nsFail) return nsFail;
    const numFail = mapCommonGitFailure<GitDiffSummaryData>(numstatRes, repo);
    if (numFail) return numFail;

    if (nameStatusRes.code !== 0) {
      return failResult('error', nameStatusRes.stderr.trim() || 'git diff --name-status failed', {
        diagnostics: makeGitDiagnostics(nameStatusRes),
      });
    }
    if (numstatRes.code !== 0) {
      return failResult('error', numstatRes.stderr.trim() || 'git diff --numstat failed', {
        diagnostics: makeGitDiagnostics(numstatRes),
      });
    }

    const statusByPath = new Map<
      string,
      { readonly status: GitDiffSummaryFile['status']; readonly oldPath?: string }
    >();

    const nsTokens = nameStatusRes.stdout.split('\0');
    for (let i = 0; i < nsTokens.length; i++) {
      const code = nsTokens[i];
      if (!code) continue;
      const mapped = mapNameStatusCode(code);
      if (mapped === 'renamed' || mapped === 'copied') {
        const oldPath = nsTokens[i + 1];
        const newPath = nsTokens[i + 2];
        i += 2;
        if (newPath !== undefined) {
          statusByPath.set(newPath, {
            status: mapped,
            ...(oldPath !== undefined ? { oldPath } : {}),
          });
        }
      } else {
        const filePath = nsTokens[i + 1];
        i += 1;
        if (filePath !== undefined) {
          statusByPath.set(filePath, { status: mapped });
        }
      }
    }

    const statsByPath = new Map<
      string,
      { readonly insertions: number; readonly deletions: number; readonly binary: boolean }
    >();
    const numTokens = numstatRes.stdout.split('\0');
    for (let i = 0; i < numTokens.length; i++) {
      const token = numTokens[i];
      if (!token) continue;
      const tab1 = token.indexOf('\t');
      const tab2 = tab1 === -1 ? -1 : token.indexOf('\t', tab1 + 1);
      if (tab1 === -1 || tab2 === -1) continue;
      const insStr = token.slice(0, tab1);
      const delStr = token.slice(tab1 + 1, tab2);
      const inlinePath = token.slice(tab2 + 1);
      let targetPath = inlinePath;
      if (inlinePath.length === 0) {
        // Rename/copy entry in --numstat -z: "<ins>\t<del>\t\0<oldPath>\0<newPath>"
        const newPath = numTokens[i + 2];
        i += 2;
        targetPath = newPath ?? '';
      }
      if (targetPath.length === 0) continue;
      const binary = insStr === '-' || delStr === '-';
      statsByPath.set(targetPath, {
        insertions: binary ? 0 : Number.parseInt(insStr, 10) || 0,
        deletions: binary ? 0 : Number.parseInt(delStr, 10) || 0,
        binary,
      });
    }

    const files: GitDiffSummaryFile[] = [];
    for (const [filePath, meta] of statusByPath.entries()) {
      const statInfo = statsByPath.get(filePath);
      files.push({
        path: filePath,
        status: meta.status,
        ...(meta.oldPath !== undefined ? { oldPath: meta.oldPath } : {}),
        insertions: statInfo?.insertions ?? 0,
        deletions: statInfo?.deletions ?? 0,
        binary: statInfo?.binary ?? false,
      });
    }

    if (includeUntracked && sides.rightRef === undefined) {
      const untrackedRes = await spawnGitRaw({
        gitBin,
        cwd: repo,
        args: ['ls-files', '--others', '--exclude-standard', '-z', ...pathArgs],
        timeoutMs: TIMEOUT_READ_MS,
        maxBufferBytes: MAX_BUFFER_DEFAULT,
        ...(base.signal ? { signal: base.signal } : {}),
      });
      if (untrackedRes.code === 0) {
        for (const uPath of untrackedRes.stdout.split('\0')) {
          if (uPath.length > 0 && !statusByPath.has(uPath)) {
            let insertions = 0;
            let binary = false;
            try {
              const absPath = join(repo, uPath);
              const st = await stat(absPath);
              if (st.isFile() && st.size <= 512 * 1024) {
                const rawBuf = await readFile(absPath);
                if (rawBuf.includes(0)) {
                  binary = true;
                } else if (rawBuf.length > 0) {
                  const lines = rawBuf.toString('utf8').split(/\r?\n/);
                  insertions = lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
                }
              }
            } catch {
              // ignore unreadable untracked entry
            }
            files.push({
              path: uPath,
              status: 'added',
              insertions,
              deletions: 0,
              binary,
            });
          }
        }
      }
    }

    return okResult({ files });
  });
}

export async function diffFile(options: GitDiffFileOptions): Promise<SysOpResult<GitDiffFileData>> {
  const base = parseBaseOptions(options, 'git.diffFile options');
  const filePath = requireNonEmptyString(base.obj, 'path');
  const maxBytes = optionalPositiveInt(base.obj, 'maxBytes') ?? DIFF_FILE_MAX_BYTES;
  const sides = resolveDiffSides(base.repo, base.obj['left'], base.obj['right']);
  const timeoutMs = base.timeoutMs ?? TIMEOUT_DIFF_MS;

  return runTimed(async () => {
    const prep = await prepareGitContext(sides.cwd, base.gitBinary);
    if (!prep.ok) return prep.err;
    const { gitBin, repo } = prep.ctx;

    const refArgs = sides.rightRef ? [sides.leftRef, sides.rightRef] : [sides.leftRef];
    const res = await spawnGitRaw({
      gitBin,
      cwd: repo,
      args: ['diff', ...refArgs, '--', filePath],
      timeoutMs,
      maxBufferBytes: MAX_BUFFER_DIFF,
      hardStdoutByteCap: maxBytes,
      ...(base.signal ? { signal: base.signal } : {}),
    });

    if (res.customCapExceeded) {
      return failResult('blocked', `Diff patch for "${filePath}" exceeds hard cap of ${maxBytes} bytes`, {
        diagnostics: makeGitDiagnostics(res),
      });
    }

    const commonFail = mapCommonGitFailure<GitDiffFileData>(res, repo);
    if (commonFail) return commonFail;
    if (res.code !== 0) {
      return failResult('error', res.stderr.trim() || 'git diff failed', {
        diagnostics: makeGitDiagnostics(res),
      });
    }

    let patch = res.stdout;
    if (sides.rightRef === undefined && patch.length === 0) {
      const untrackedCheck = await spawnGitRaw({
        gitBin,
        cwd: repo,
        args: ['ls-files', '--others', '--exclude-standard', '-z', '--', filePath],
        timeoutMs: TIMEOUT_READ_MS,
        maxBufferBytes: MAX_BUFFER_DEFAULT,
        ...(base.signal ? { signal: base.signal } : {}),
      });
      const untrackedList =
        untrackedCheck.code === 0 ? untrackedCheck.stdout.split('\0').filter((p) => p.length > 0) : [];
      if (untrackedList.length > 0) {
        const absFile = resolve(repo, filePath);
        try {
          const st = await stat(absFile);
          if (st.isFile()) {
            if (st.size > maxBytes) {
              return failResult(
                'blocked',
                `Diff patch for "${filePath}" exceeds hard cap of ${maxBytes} bytes`,
              );
            }
            const rawBuf = await readFile(absFile);
            if (rawBuf.includes(0)) {
              patch = `diff --git a/${filePath} b/${filePath}\nnew file mode 100644\nBinary files /dev/null and b/${filePath} differ\n`;
            } else {
              const text = rawBuf.toString('utf8');
              if (text.length === 0) {
                patch = `diff --git a/${filePath} b/${filePath}\nnew file mode 100644\n--- /dev/null\n+++ b/${filePath}\n`;
              } else {
                const normalized = text.replace(/\r\n/g, '\n');
                const hasTrailingNewline = normalized.endsWith('\n');
                const rawLines = hasTrailingNewline
                  ? normalized.slice(0, -1).split('\n')
                  : normalized.split('\n');
                const body =
                  rawLines.map((l) => `+${l}`).join('\n') +
                  (hasTrailingNewline ? '' : '\n\\ No newline at end of file');
                patch = `diff --git a/${filePath} b/${filePath}\nnew file mode 100644\n--- /dev/null\n+++ b/${filePath}\n@@ -0,0 +1,${rawLines.length} @@\n${body}\n`;
              }
            }
          }
        } catch {
          // ignore unreadable untracked file
        }
      }
    }

    const byteSize = Buffer.byteLength(patch, 'utf8');
    if (byteSize > maxBytes) {
      return failResult('blocked', `Diff patch for "${filePath}" exceeds hard cap of ${maxBytes} bytes`, {
        diagnostics: makeGitDiagnostics(res),
      });
    }

    return okResult({
      path: filePath,
      patch,
      byteSize,
    });
  });
}
