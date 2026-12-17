import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import {
  assertPlainObject,
  failResult,
  makeDiagnostics,
  okResult,
  optionalAbortSignal,
  optionalPositiveInt,
  optionalString,
  optionalStringArray,
  requireNonEmptyString,
  runTimed,
  type SysOpResult,
  SysOpUsageError,
} from './envelope.js';
import { decodeShellBuffer, findExecutableOnPath } from './proc.js';

export interface ProbeBinaryOptions {
  readonly name: string;
  readonly candidates?: readonly string[];
  readonly versionArgs?: readonly string[];
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface ProbeBinaryData {
  readonly name: string;
  readonly path: string;
  readonly version: string | null;
}

export interface ProbeSymlinkOptions {
  readonly dir: string;
  readonly signal?: AbortSignal;
}

export interface ProbeSymlinkData {
  readonly dir: string;
  readonly supported: boolean;
  readonly fileSymlink: boolean;
  readonly dirLink: boolean;
  readonly reason?: string;
}

export interface OpenInEditorOptions {
  readonly path: string;
  readonly line?: number;
  readonly col?: number;
  readonly editorCommand?: string;
  readonly signal?: AbortSignal;
}

export interface OpenInEditorData {
  readonly launched: true;
  readonly command: string;
  readonly args: readonly string[];
}

export interface RevealInExplorerOptions {
  readonly path: string;
  readonly signal?: AbortSignal;
}

export interface RevealInExplorerData {
  readonly launched: true;
  readonly path: string;
}

function getDefaultCandidatesForName(name: string): string[] {
  if (process.platform === 'win32' && name.toLowerCase() === 'git') {
    const list = [
      'C:\\Program Files\\Git\\cmd\\git.exe',
      'C:\\Program Files\\Git\\bin\\git.exe',
      'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
      'C:\\Program Files (x86)\\Git\\bin\\git.exe',
    ];
    if (process.env['LOCALAPPDATA']) {
      list.push(join(process.env['LOCALAPPDATA'], 'Programs', 'Git', 'cmd', 'git.exe'));
    }
    return list;
  }
  return [];
}

function splitCommandString(command: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        parts.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) {
    parts.push(current);
  }
  return parts;
}

export async function probeBinary(options: ProbeBinaryOptions): Promise<SysOpResult<ProbeBinaryData>> {
  const obj = assertPlainObject(options, 'env.probeBinary options');
  const name = requireNonEmptyString(obj, 'name');
  const candidates = optionalStringArray(obj, 'candidates') ?? [];
  const versionArgs = optionalStringArray(obj, 'versionArgs') ?? ['--version'];
  const timeoutMs = optionalPositiveInt(obj, 'timeoutMs') ?? 10_000;
  const signal = optionalAbortSignal(obj);

  return runTimed(async () => {
    if (signal?.aborted) {
      return failResult('aborted', 'Operation aborted');
    }

    const allCandidates = [...candidates, ...getDefaultCandidatesForName(name)];
    const resolvedPath = await findExecutableOnPath(name, allCandidates);
    if (!resolvedPath) {
      return failResult('not_found', `Binary not found: ${name}`);
    }

    const isWinBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(resolvedPath);
    const spawnCmd = isWinBatch ? (process.env['ComSpec'] ?? 'cmd.exe') : resolvedPath;
    const spawnArgs = isWinBatch ? ['/d', '/c', resolvedPath, ...versionArgs] : [...versionArgs];

    const execRes = await new Promise<{
      readonly code: number | null;
      readonly stdout: string;
      readonly stderr: string;
      readonly timedOut: boolean;
      readonly aborted: boolean;
      readonly err?: NodeJS.ErrnoException;
    }>((resolvePromise) => {
      const child = spawn(spawnCmd, spawnArgs, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, LC_ALL: 'C' },
      });

      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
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

      child.stdout?.on('data', (c: Buffer) => outChunks.push(c));
      child.stderr?.on('data', (c: Buffer) => errChunks.push(c));

      child.on('error', (err: NodeJS.ErrnoException) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolvePromise({
          code: null,
          stdout: decodeShellBuffer(Buffer.concat(outChunks)),
          stderr: decodeShellBuffer(Buffer.concat(errChunks)),
          timedOut,
          aborted,
          err,
        });
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolvePromise({
          code,
          stdout: decodeShellBuffer(Buffer.concat(outChunks)),
          stderr: decodeShellBuffer(Buffer.concat(errChunks)),
          timedOut,
          aborted,
        });
      });
    });

    const diagnostics = makeDiagnostics({
      command: `${resolvedPath} ${versionArgs.join(' ')}`,
      ...(execRes.code !== null ? { exitCode: execRes.code } : {}),
      stderr: execRes.stderr,
    });

    if (execRes.aborted) {
      return failResult('aborted', 'Operation aborted', { diagnostics });
    }
    if (execRes.timedOut) {
      return failResult('timeout', `Timed out probing ${name}`, { diagnostics });
    }
    if (execRes.err) {
      if (execRes.err.code === 'EACCES' || execRes.err.code === 'EPERM') {
        return failResult('permission_denied', execRes.err.message, { diagnostics });
      }
      return failResult('error', execRes.err.message, { diagnostics });
    }

    const rawText = execRes.stdout.trim() || execRes.stderr.trim();
    const firstLine =
      rawText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.length > 0) ?? null;

    return okResult({
      name,
      path: resolvedPath,
      version: firstLine,
    });
  });
}

export async function probeSymlink(options: ProbeSymlinkOptions): Promise<SysOpResult<ProbeSymlinkData>> {
  const obj = assertPlainObject(options, 'env.probeSymlink options');
  const dir = requireNonEmptyString(obj, 'dir');
  const signal = optionalAbortSignal(obj);

  return runTimed(async () => {
    if (signal?.aborted) {
      return failResult('aborted', 'Operation aborted');
    }

    try {
      const st = await stat(dir);
      if (!st.isDirectory()) {
        return failResult('not_found', `Path is not a directory: ${dir}`);
      }
    } catch {
      return failResult('not_found', `Directory does not exist: ${dir}`);
    }

    let probeDir: string;
    try {
      probeDir = await mkdtemp(join(dir, '.nan-symlink-probe-'));
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EACCES' || code === 'EPERM') {
        return failResult('permission_denied', `Cannot create probe directory in ${dir}`);
      }
      throw err;
    }

    const targetDir = join(probeDir, 'target-dir');
    const targetFile = join(probeDir, 'target-file.txt');
    const dirLinkPath = join(probeDir, 'dir-link');
    const fileLinkPath = join(probeDir, 'file-link.txt');

    let dirLink = false;
    let fileSymlink = false;
    let reason: string | undefined;

    try {
      await mkdir(targetDir);
      await writeFile(targetFile, 'probe', 'utf8');

      try {
        await symlink(targetDir, dirLinkPath, process.platform === 'win32' ? 'junction' : 'dir');
        dirLink = true;
      } catch (err: unknown) {
        reason = err instanceof Error ? err.message : String(err);
      }

      try {
        await symlink(targetFile, fileLinkPath, 'file');
        fileSymlink = true;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        reason = reason ? `${reason}; ${msg}` : msg;
      }

      return okResult({
        dir,
        supported: fileSymlink && dirLink,
        fileSymlink,
        dirLink,
        ...(reason !== undefined ? { reason } : {}),
      });
    } finally {
      await unlink(fileLinkPath).catch(() => undefined);
      await unlink(dirLinkPath).catch(() => undefined);
      await rm(probeDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });
}

async function launchDetached(
  cmd: string,
  args: readonly string[],
): Promise<{ readonly ok: true } | { readonly ok: false; readonly err: NodeJS.ErrnoException }> {
  const isWinBatch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd);
  const spawnCmd = isWinBatch ? (process.env['ComSpec'] ?? 'cmd.exe') : cmd;
  const spawnArgs = isWinBatch ? ['/d', '/c', cmd, ...args] : [...args];

  const child = spawn(spawnCmd, spawnArgs, {
    windowsHide: true,
    detached: true,
    stdio: 'ignore',
  });

  return new Promise((resolvePromise) => {
    child.once('spawn', () => {
      child.unref();
      resolvePromise({ ok: true });
    });
    child.once('error', (err: NodeJS.ErrnoException) => {
      resolvePromise({ ok: false, err });
    });
  });
}

export async function openInEditor(options: OpenInEditorOptions): Promise<SysOpResult<OpenInEditorData>> {
  const obj = assertPlainObject(options, 'env.openInEditor options');
  const targetPath = requireNonEmptyString(obj, 'path');
  const line = optionalPositiveInt(obj, 'line');
  const col = optionalPositiveInt(obj, 'col');
  const editorCommand = optionalString(obj, 'editorCommand');
  const signal = optionalAbortSignal(obj);

  if (col !== undefined && line === undefined) {
    throw new SysOpUsageError('"col" requires "line" to be specified');
  }

  return runTimed(async () => {
    if (signal?.aborted) {
      return failResult('aborted', 'Operation aborted');
    }

    const absPath = resolve(targetPath);
    try {
      await stat(absPath);
    } catch {
      return failResult('not_found', `Path does not exist: ${absPath}`);
    }

    const rawTemplate =
      editorCommand ?? process.env['NAN_EDITOR'] ?? process.env['VISUAL'] ?? process.env['EDITOR'] ?? 'code';

    const hasPlaceholders =
      rawTemplate.includes('{path}') || rawTemplate.includes('{line}') || rawTemplate.includes('{col}');

    let tokens: string[];
    if (hasPlaceholders) {
      const replaced = rawTemplate
        .replaceAll('{path}', absPath)
        .replaceAll('{line}', line !== undefined ? String(line) : '1')
        .replaceAll('{col}', col !== undefined ? String(col) : '1');
      tokens = splitCommandString(replaced);
    } else {
      tokens = splitCommandString(rawTemplate);
      const binBase = (tokens[0] ?? '').toLowerCase();
      const isVscodeLike =
        binBase.endsWith('code') ||
        binBase.endsWith('code.cmd') ||
        binBase.endsWith('code.exe') ||
        binBase.endsWith('cursor') ||
        binBase.endsWith('cursor.cmd') ||
        binBase.endsWith('cursor.exe') ||
        binBase.endsWith('windsurf');
      if (isVscodeLike && line !== undefined) {
        const loc = col !== undefined ? `${absPath}:${line}:${col}` : `${absPath}:${line}`;
        tokens.push('--goto', loc);
      } else {
        tokens.push(absPath);
      }
    }

    const bin = tokens[0];
    if (!bin) {
      return failResult('error', 'Editor command is empty');
    }
    const args = tokens.slice(1);
    const resolvedBin = (await findExecutableOnPath(bin)) ?? bin;
    const launched = await launchDetached(resolvedBin, args);

    if (!launched.ok) {
      const code = launched.err.code;
      if (code === 'ENOENT') {
        return failResult('not_found', `Editor executable not found: ${bin}`);
      }
      if (code === 'EACCES' || code === 'EPERM') {
        return failResult('permission_denied', launched.err.message);
      }
      return failResult('error', launched.err.message);
    }

    return okResult({ launched: true, command: resolvedBin, args });
  });
}

export async function revealInExplorer(
  options: RevealInExplorerOptions,
): Promise<SysOpResult<RevealInExplorerData>> {
  const obj = assertPlainObject(options, 'env.revealInExplorer options');
  const targetPath = requireNonEmptyString(obj, 'path');
  const signal = optionalAbortSignal(obj);

  return runTimed(async () => {
    if (signal?.aborted) {
      return failResult('aborted', 'Operation aborted');
    }

    const absPath = resolve(targetPath);
    try {
      await stat(absPath);
    } catch {
      return failResult('not_found', `Path does not exist: ${absPath}`);
    }

    let cmd: string;
    let args: string[];

    if (process.platform === 'win32') {
      cmd = 'explorer.exe';
      args = [`/select,${absPath}`];
    } else if (process.platform === 'darwin') {
      cmd = 'open';
      args = ['-R', absPath];
    } else {
      cmd = 'xdg-open';
      args = [dirname(absPath)];
    }

    const launched = await launchDetached(cmd, args);
    if (!launched.ok) {
      const code = launched.err.code;
      if (code === 'ENOENT') {
        return failResult('not_found', `File manager executable not found: ${cmd}`);
      }
      if (code === 'EACCES' || code === 'EPERM') {
        return failResult('permission_denied', launched.err.message);
      }
      return failResult('error', launched.err.message);
    }

    return okResult({ launched: true, path: absPath });
  });
}
