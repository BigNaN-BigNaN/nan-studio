import { type Dirent, existsSync, realpathSync } from 'node:fs';
import {
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  realpath,
  rmdir,
  stat,
  symlink,
  unlink,
} from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  assertPlainObject,
  failResult,
  okResult,
  optionalAbortSignal,
  optionalPositiveInt,
  optionalString,
  optionalStringArray,
  requireNonEmptyString,
  requireString,
  runTimed,
  type SysOpResult,
  SysOpUsageError,
} from './envelope.js';

export interface ResolveSafePathOptions {
  readonly root: string;
  readonly rel: string;
}

export interface ResolveSafePathData {
  readonly path: string;
  readonly root: string;
  readonly rel: string;
}

export interface SamePathOptions {
  readonly a: string;
  readonly b: string;
}

export interface SamePathData {
  readonly same: boolean;
  readonly a: string;
  readonly b: string;
}

export interface DirSizeOptions {
  readonly path: string;
  readonly signal?: AbortSignal;
}

export interface DirSizeData {
  readonly path: string;
  readonly bytes: number;
  readonly files: number;
  readonly dirs: number;
}

export interface ScanReposOptions {
  readonly root: string;
  readonly maxDepth?: number;
  readonly signal?: AbortSignal;
}

export interface ScannedRepoInfo {
  readonly relPath: string;
  readonly kind: 'git' | 'submodule';
  readonly branch?: string;
  readonly parent?: string;
}

export interface ScanReposData {
  readonly root: string;
  readonly repos: readonly ScannedRepoInfo[];
}

export interface ShadowWorktreeSubRepo {
  readonly relPath: string;
  readonly worktreePath: string;
}

export interface ShadowExplicitMount {
  readonly relPath: string;
  readonly targetPath: string;
  readonly kind?: 'dir' | 'file';
}

export type SymlinkImpl = (target: string, path: string, type?: 'dir' | 'file' | 'junction') => Promise<void>;

export interface ShadowCreateOptions {
  readonly shadowRoot: string;
  readonly sourceRoot: string;
  readonly worktreeSubRepos?: readonly ShadowWorktreeSubRepo[];
  readonly explicitMounts?: readonly ShadowExplicitMount[];
  readonly worktreeRoot?: string;
  readonly symlinkImpl?: SymlinkImpl;
  readonly signal?: AbortSignal;
}

export interface ShadowCreateData {
  readonly shadowRoot: string;
  readonly sourceRoot: string;
  readonly mountsApplied: number;
}

export interface ShadowRemoveOptions {
  readonly shadowPath: string;
  readonly worktreeRoot: string;
  readonly signal?: AbortSignal;
}

export interface ShadowRemoveData {
  readonly removed: true;
  readonly shadowPath: string;
}

export interface CopyPathsOptions {
  readonly src: string;
  readonly dst: string;
  readonly relPaths: readonly string[];
  readonly signal?: AbortSignal;
}

export interface CopyPathsData {
  readonly copied: readonly string[];
  readonly skipped: readonly string[];
}

export interface ListWorktreeDirsOptions {
  readonly baseDir: string;
  readonly signal?: AbortSignal;
}

export interface WorktreeDirEntry {
  readonly path: string;
  readonly relPath: string;
  readonly isWorktree: boolean;
  readonly gitDir?: string;
  readonly repoPath?: string;
  readonly branch?: string;
}

export interface ListWorktreeDirsData {
  readonly baseDir: string;
  readonly dirs: readonly WorktreeDirEntry[];
}

const SCAN_SKIP_DIRS = new Set([
  'node_modules',
  'Library',
  'Temp',
  'Obj',
  'Logs',
  'Build',
  'Builds',
  'dist',
  'out',
  'target',
  '__pycache__',
  'venv',
  '.git',
  '.vscode',
  '.idea',
  '.nan-worktrees',
]);

function normalizeForCompare(p: string): string {
  const resolved = resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function toPosixPath(p: string): string {
  return p.split(sep).join('/');
}

function isExplicitlyAbsoluteOrDrive(rel: string): boolean {
  if (isAbsolute(rel)) return true;
  if (rel.startsWith('/') || rel.startsWith('\\')) return true;
  if (process.platform === 'win32' && /^[a-zA-Z]:/.test(rel)) return true;
  return false;
}

function checkSafePathSync(
  root: string,
  rel: string,
):
  | { readonly ok: true; readonly path: string; readonly root: string; readonly rel: string }
  | { readonly ok: false; readonly message: string } {
  if (isExplicitlyAbsoluteOrDrive(rel)) {
    return { ok: false, message: `Path must be relative: ${rel}` };
  }
  const rootAbs = resolve(root);
  const targetAbs = resolve(rootAbs, rel);
  const relCheck = relative(normalizeForCompare(rootAbs), normalizeForCompare(targetAbs));
  if (relCheck === '..' || relCheck.startsWith(`..${sep}`) || isAbsolute(relCheck)) {
    return { ok: false, message: `Path "${rel}" escapes root "${rootAbs}"` };
  }
  const cleanRel = toPosixPath(relative(rootAbs, targetAbs));
  return { ok: true, path: targetAbs, root: rootAbs, rel: cleanRel === '' ? '.' : cleanRel };
}

async function resolveCanonicalPath(p: string): Promise<string> {
  const abs = resolve(p);
  const realFn =
    process.platform === 'win32'
      ? async (target: string): Promise<string> => realpathSync.native(target)
      : realpath;
  try {
    const real = await realFn(abs);
    return process.platform === 'win32' ? real.toLowerCase() : real;
  } catch {
    // Walk up until an existing ancestor is found, canonicalize it, and re-attach remaining segments
    const tail: string[] = [];
    let current = abs;
    while (true) {
      const parent = dirname(current);
      if (parent === current) {
        return process.platform === 'win32' ? abs.toLowerCase() : abs;
      }
      tail.unshift(current.slice(parent.length).replace(/^[/\\]+/, ''));
      current = parent;
      try {
        const realParent = await realFn(current);
        const joined = join(realParent, ...tail);
        return process.platform === 'win32' ? joined.toLowerCase() : joined;
      } catch {
        // Keep walking up
      }
    }
  }
}

export async function resolveSafePath(
  options: ResolveSafePathOptions,
): Promise<SysOpResult<ResolveSafePathData>> {
  const obj = assertPlainObject(options, 'fs.resolveSafePath options');
  const root = requireNonEmptyString(obj, 'root');
  const rel = requireString(obj, 'rel');

  return runTimed(async () => {
    const check = checkSafePathSync(root, rel);
    if (!check.ok) {
      return failResult('permission_denied', check.message);
    }
    return okResult({
      path: check.path,
      root: check.root,
      rel: check.rel,
    });
  });
}

export async function samePath(options: SamePathOptions): Promise<SysOpResult<SamePathData>> {
  const obj = assertPlainObject(options, 'fs.samePath options');
  const a = requireNonEmptyString(obj, 'a');
  const b = requireNonEmptyString(obj, 'b');

  return runTimed(async () => {
    const [normA, normB] = await Promise.all([resolveCanonicalPath(a), resolveCanonicalPath(b)]);
    return okResult({
      same: normA === normB,
      a: normA,
      b: normB,
    });
  });
}

export async function dirSize(options: DirSizeOptions): Promise<SysOpResult<DirSizeData>> {
  const obj = assertPlainObject(options, 'fs.dirSize options');
  const targetPath = requireNonEmptyString(obj, 'path');
  const signal = optionalAbortSignal(obj);

  return runTimed(async () => {
    if (signal?.aborted) {
      return failResult('aborted', 'Operation aborted');
    }

    let rootStat: Awaited<ReturnType<typeof lstat>>;
    try {
      rootStat = await lstat(targetPath);
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        return failResult('not_found', `Path does not exist: ${targetPath}`);
      }
      if (code === 'EACCES' || code === 'EPERM') {
        return failResult('permission_denied', `Permission denied: ${targetPath}`);
      }
      throw err;
    }

    if (rootStat.isSymbolicLink()) {
      return okResult({ path: targetPath, bytes: 0, files: 0, dirs: 0 });
    }
    if (rootStat.isFile()) {
      return okResult({ path: targetPath, bytes: rootStat.size, files: 1, dirs: 0 });
    }

    let bytes = 0;
    let files = 0;
    let dirs = 0;

    const stack: string[] = [targetPath];
    while (stack.length > 0) {
      if (signal?.aborted) {
        return failResult('aborted', 'Operation aborted');
      }
      const current = stack.pop()!;
      dirs++;
      const entries = await readdir(current, { withFileTypes: true });
      for (const entry of entries) {
        const full = join(current, entry.name);
        const st = await lstat(full);
        if (st.isSymbolicLink()) {
          // Do not follow symlinks or junctions
          continue;
        }
        if (st.isFile()) {
          bytes += st.size;
          files++;
        } else if (st.isDirectory()) {
          stack.push(full);
        }
      }
    }

    return okResult({ path: targetPath, bytes, files, dirs });
  });
}

async function readBranchFromGitMarker(repoDir: string): Promise<string | undefined> {
  const dotGit = join(repoDir, '.git');
  try {
    const st = await lstat(dotGit);
    let actualGitDir = dotGit;
    if (st.isFile()) {
      const content = await readFile(dotGit, 'utf8');
      const match = /^gitdir:\s*(.+)$/im.exec(content);
      if (!match?.[1]) return undefined;
      actualGitDir = resolve(repoDir, match[1].trim());
    }
    const headRaw = await readFile(join(actualGitDir, 'HEAD'), 'utf8');
    const trimmed = headRaw.trim();
    if (trimmed.startsWith('ref: refs/heads/')) {
      return trimmed.slice('ref: refs/heads/'.length);
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function parseGitmodules(repoDir: string): Promise<string[]> {
  const gmPath = join(repoDir, '.gitmodules');
  try {
    const content = await readFile(gmPath, 'utf8');
    const paths: string[] = [];
    for (const line of content.split(/\r?\n/)) {
      const match = /^\s*path\s*=\s*(.+?)\s*$/.exec(line);
      if (match?.[1]) {
        paths.push(match[1].replace(/\\/g, '/'));
      }
    }
    return paths;
  } catch {
    return [];
  }
}

function findNearestParentRepo(relPath: string, repoSet: ReadonlySet<string>): string | undefined {
  if (relPath === '.') {
    return undefined;
  }
  const parts = relPath.split('/');
  for (let i = parts.length - 1; i >= 1; i--) {
    const candidate = parts.slice(0, i).join('/');
    if (repoSet.has(candidate)) {
      return candidate;
    }
  }
  if (repoSet.has('.')) {
    return '.';
  }
  return undefined;
}

export async function scanRepos(options: ScanReposOptions): Promise<SysOpResult<ScanReposData>> {
  const obj = assertPlainObject(options, 'fs.scanRepos options');
  const root = requireNonEmptyString(obj, 'root');
  const maxDepth = optionalPositiveInt(obj, 'maxDepth') ?? 8;
  const signal = optionalAbortSignal(obj);

  return runTimed(async () => {
    if (signal?.aborted) {
      return failResult('aborted', 'Operation aborted');
    }

    const rootAbs = resolve(root);
    try {
      const st = await stat(rootAbs);
      if (!st.isDirectory()) {
        return failResult('not_found', `Root path is not a directory: ${rootAbs}`);
      }
    } catch {
      return failResult('not_found', `Root directory does not exist: ${rootAbs}`);
    }

    const discovered = new Map<string, { kind: 'git' | 'submodule'; branch?: string }>();
    const declaredSubmodules = new Set<string>();

    const visit = async (dir: string, depth: number): Promise<void> => {
      if (signal?.aborted) return;

      const relPathRaw = toPosixPath(relative(rootAbs, dir));
      const relPath = relPathRaw === '' ? '.' : relPathRaw;

      if (existsSync(join(dir, '.git'))) {
        const branch = await readBranchFromGitMarker(dir);
        discovered.set(relPath, {
          kind: 'git',
          ...(branch !== undefined ? { branch } : {}),
        });

        const subPaths = await parseGitmodules(dir);
        for (const sub of subPaths) {
          const fullSubRel = relPath === '.' ? sub : `${relPath}/${sub}`;
          declaredSubmodules.add(fullSubRel);
        }
      }

      if (depth >= maxDepth) {
        return;
      }

      let entries: Dirent[];
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        if (signal?.aborted) return;
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        if (SCAN_SKIP_DIRS.has(entry.name)) continue;

        const childDir = join(dir, entry.name);
        if (entry.name.startsWith('.')) {
          // Probe level-1 hidden dirs (like .ai) only if they directly contain .git
          if (depth === 0 && existsSync(join(childDir, '.git'))) {
            await visit(childDir, depth + 1);
          }
          continue;
        }

        await visit(childDir, depth + 1);
      }
    };

    await visit(rootAbs, 0);
    if (signal?.aborted) {
      return failResult('aborted', 'Operation aborted');
    }

    for (const subRel of declaredSubmodules) {
      const existing = discovered.get(subRel);
      if (existing) {
        existing.kind = 'submodule';
      } else {
        discovered.set(subRel, { kind: 'submodule' });
      }
    }

    const allKeys = new Set(discovered.keys());
    const repos: ScannedRepoInfo[] = [];
    for (const relPath of [...allKeys].sort()) {
      const meta = discovered.get(relPath)!;
      const parent = findNearestParentRepo(relPath, allKeys);
      repos.push({
        relPath,
        kind: meta.kind,
        ...(meta.branch !== undefined ? { branch: meta.branch } : {}),
        ...(parent !== undefined ? { parent } : {}),
      });
    }

    return okResult({ root: rootAbs, repos });
  });
}

async function unlinkLinkOrJunction(linkPath: string): Promise<void> {
  try {
    await unlink(linkPath);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (process.platform === 'win32' && (code === 'EPERM' || code === 'EISDIR')) {
      await rmdir(linkPath);
      return;
    }
    throw err;
  }
}

async function shadowRemoveInternal(
  shadowPath: string,
  worktreeRoot: string,
  signal?: AbortSignal,
): Promise<SysOpResult<ShadowRemoveData>> {
  return runTimed(async () => {
    if (signal?.aborted) {
      return failResult('aborted', 'Operation aborted');
    }

    const [canonShadow, canonRoot] = await Promise.all([
      resolveCanonicalPath(shadowPath),
      resolveCanonicalPath(worktreeRoot),
    ]);

    const rel = relative(canonRoot, canonShadow);
    if (rel === '' || rel === '.' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      return failResult(
        'permission_denied',
        `Shadow path "${shadowPath}" must be strictly inside worktreeRoot "${worktreeRoot}"`,
      );
    }

    try {
      await lstat(shadowPath);
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        return failResult('not_found', `Shadow directory does not exist: ${shadowPath}`);
      }
      throw err;
    }

    const unexpectedFiles: string[] = [];

    const removeBottomUp = async (nodePath: string): Promise<boolean> => {
      if (signal?.aborted) {
        return false;
      }
      const st = await lstat(nodePath);
      if (st.isSymbolicLink()) {
        await unlinkLinkOrJunction(nodePath);
        return true;
      }
      if (st.isDirectory()) {
        const entries = await readdir(nodePath);
        for (const name of entries) {
          const ok = await removeBottomUp(join(nodePath, name));
          if (!ok) {
            return false;
          }
        }
        await rmdir(nodePath);
        return true;
      }
      // Real file (or unexpected non-link entry): stop immediately without deleting it
      unexpectedFiles.push(nodePath);
      return false;
    };

    const completed = await removeBottomUp(shadowPath);
    if (signal?.aborted) {
      return failResult('aborted', 'Operation aborted');
    }
    if (!completed) {
      return failResult(
        'blocked',
        `Shadow removal stopped: unexpected real file found (${unexpectedFiles[0] ?? 'unknown'})`,
        { data: { unexpectedFiles } as unknown as ShadowRemoveData },
      );
    }

    return okResult({ removed: true, shadowPath });
  });
}

export async function shadowRemove(options: ShadowRemoveOptions): Promise<SysOpResult<ShadowRemoveData>> {
  const obj = assertPlainObject(options, 'fs.shadowRemove options');
  const shadowPath = requireNonEmptyString(obj, 'shadowPath');
  const worktreeRoot = requireNonEmptyString(obj, 'worktreeRoot');
  const signal = optionalAbortSignal(obj);

  return shadowRemoveInternal(shadowPath, worktreeRoot, signal);
}

export async function shadowCreate(options: ShadowCreateOptions): Promise<SysOpResult<ShadowCreateData>> {
  const obj = assertPlainObject(options, 'fs.shadowCreate options');
  const shadowRoot = requireNonEmptyString(obj, 'shadowRoot');
  const sourceRoot = requireNonEmptyString(obj, 'sourceRoot');
  const worktreeRoot = optionalString(obj, 'worktreeRoot') ?? dirname(resolve(shadowRoot));
  const signal = optionalAbortSignal(obj);

  const rawSubRepos = obj['worktreeSubRepos'];
  const worktreeSubRepos: ShadowWorktreeSubRepo[] = [];
  if (rawSubRepos !== undefined) {
    if (!Array.isArray(rawSubRepos)) {
      throw new SysOpUsageError('"worktreeSubRepos" must be an array');
    }
    for (const item of rawSubRepos) {
      const rec = assertPlainObject(item, 'worktreeSubRepos item');
      worktreeSubRepos.push({
        relPath: requireNonEmptyString(rec, 'relPath'),
        worktreePath: requireNonEmptyString(rec, 'worktreePath'),
      });
    }
  }

  const rawExplicit = obj['explicitMounts'];
  const explicitMounts: ShadowExplicitMount[] = [];
  if (rawExplicit !== undefined) {
    if (!Array.isArray(rawExplicit)) {
      throw new SysOpUsageError('"explicitMounts" must be an array');
    }
    for (const item of rawExplicit) {
      const rec = assertPlainObject(item, 'explicitMounts item');
      const kind = optionalString(rec, 'kind');
      if (kind !== undefined && kind !== 'dir' && kind !== 'file') {
        throw new SysOpUsageError('"explicitMounts[].kind" must be "dir" or "file"');
      }
      explicitMounts.push({
        relPath: requireNonEmptyString(rec, 'relPath'),
        targetPath: requireNonEmptyString(rec, 'targetPath'),
        ...(kind !== undefined ? { kind } : {}),
      });
    }
  }

  const symlinkImplRaw = obj['symlinkImpl'];
  if (symlinkImplRaw !== undefined && typeof symlinkImplRaw !== 'function') {
    throw new SysOpUsageError('"symlinkImpl" must be a function if provided');
  }
  const doSymlink: SymlinkImpl =
    (symlinkImplRaw as SymlinkImpl | undefined) ??
    ((target, linkPath, type) => symlink(target, linkPath, type));

  return runTimed(async () => {
    if (signal?.aborted) {
      return failResult('aborted', 'Operation aborted');
    }

    const absShadow = resolve(shadowRoot);
    const absSource = resolve(sourceRoot);

    try {
      const srcSt = await stat(absSource);
      if (!srcSt.isDirectory()) {
        return failResult('not_found', `Source root is not a directory: ${absSource}`);
      }
    } catch {
      return failResult('not_found', `Source root does not exist: ${absSource}`);
    }

    // Validate all mount paths remain inside shadowRoot
    const mountTargets = new Map<string, { readonly targetPath: string; readonly kind: 'dir' | 'file' }>();
    const ancestorDirs = new Set<string>(['']);

    const registerMount = (rawRel: string, targetPath: string, kind: 'dir' | 'file'): string | undefined => {
      const safe = checkSafePathSync(absShadow, rawRel);
      if (!safe.ok) {
        return safe.message;
      }
      if (safe.rel === '.') {
        return 'Mount relPath cannot be "."';
      }
      const normRel = safe.rel;
      mountTargets.set(normRel, { targetPath: resolve(targetPath), kind });
      const parts = normRel.split('/');
      for (let i = 1; i < parts.length; i++) {
        ancestorDirs.add(parts.slice(0, i).join('/'));
      }
      return undefined;
    };

    for (const sub of worktreeSubRepos) {
      const err = registerMount(sub.relPath, sub.worktreePath, 'dir');
      if (err) return failResult('permission_denied', err);
    }
    for (const exp of explicitMounts) {
      let kind = exp.kind;
      if (!kind) {
        try {
          const st = await stat(exp.targetPath);
          kind = st.isDirectory() ? 'dir' : 'file';
        } catch {
          kind = 'dir';
        }
      }
      const err = registerMount(exp.relPath, exp.targetPath, kind);
      if (err) return failResult('permission_denied', err);
    }

    if (existsSync(absShadow)) {
      return failResult('blocked', `Shadow root already exists: ${absShadow}`);
    }

    let createdRoot = false;
    const dirLinkType: 'junction' | 'dir' = process.platform === 'win32' ? 'junction' : 'dir';

    const linkDirectory = async (target: string, linkPath: string): Promise<void> => {
      await doSymlink(target, linkPath, dirLinkType);
    };

    const linkFile = async (target: string, linkPath: string): Promise<void> => {
      // Strictly symlink only; never fall back to copying
      await doSymlink(target, linkPath, 'file');
    };

    try {
      await mkdir(absShadow, { recursive: true });
      createdRoot = true;

      const populateDir = async (relDir: string): Promise<void> => {
        const srcDir = relDir === '' ? absSource : join(absSource, relDir);
        const dstDir = relDir === '' ? absShadow : join(absShadow, relDir);
        const entries = await readdir(srcDir, { withFileTypes: true });

        for (const entry of entries) {
          if (signal?.aborted) {
            throw Object.assign(new Error('Operation aborted'), { code: 'ABORT_ERR' });
          }
          const relEntry = relDir === '' ? entry.name : `${relDir}/${entry.name}`;
          if (mountTargets.has(relEntry)) {
            continue;
          }

          const srcEntry = join(srcDir, entry.name);
          const dstEntry = join(dstDir, entry.name);

          if (entry.isSymbolicLink()) {
            const target = await readlink(srcEntry);
            const resolvedTarget = resolve(dirname(srcEntry), target);
            const targetIsDir = await stat(srcEntry)
              .then((s) => s.isDirectory())
              .catch(() => false);
            if (targetIsDir) {
              await linkDirectory(resolvedTarget, dstEntry);
            } else {
              await linkFile(resolvedTarget, dstEntry);
            }
            continue;
          }

          if (entry.isDirectory()) {
            if (ancestorDirs.has(relEntry)) {
              await mkdir(dstEntry, { recursive: true });
              await populateDir(relEntry);
            } else {
              await linkDirectory(srcEntry, dstEntry);
            }
            continue;
          }

          if (entry.isFile()) {
            await linkFile(srcEntry, dstEntry);
          }
        }
      };

      await populateDir('');

      // Apply worktreeSubRepos mounts, then explicitMounts
      let mountsApplied = 0;
      const applyMount = async (relPath: string, targetPath: string, kind: 'dir' | 'file'): Promise<void> => {
        const safe = checkSafePathSync(absShadow, relPath);
        if (!safe.ok) {
          throw Object.assign(new Error(safe.message), { code: 'EACCES' });
        }
        const dstPath = safe.path;
        await mkdir(dirname(dstPath), { recursive: true });
        try {
          const existing = await lstat(dstPath);
          if (existing.isSymbolicLink()) {
            await unlinkLinkOrJunction(dstPath);
          }
        } catch {
          // Destination does not exist yet
        }
        if (kind === 'dir') {
          await linkDirectory(resolve(targetPath), dstPath);
        } else {
          await linkFile(resolve(targetPath), dstPath);
        }
        mountsApplied++;
      };

      for (const sub of worktreeSubRepos) {
        await applyMount(sub.relPath, sub.worktreePath, 'dir');
      }
      for (const exp of explicitMounts) {
        const meta = mountTargets.get(
          checkSafePathSync(absShadow, exp.relPath).ok
            ? (checkSafePathSync(absShadow, exp.relPath) as { rel: string }).rel
            : exp.relPath,
        );
        await applyMount(exp.relPath, exp.targetPath, meta?.kind ?? exp.kind ?? 'dir');
      }

      return okResult({
        shadowRoot: absShadow,
        sourceRoot: absSource,
        mountsApplied,
      });
    } catch (err: unknown) {
      if (createdRoot) {
        await shadowRemoveInternal(absShadow, worktreeRoot).catch(() => undefined);
      }
      const errCode = (err as NodeJS.ErrnoException).code;
      if (errCode === 'ABORT_ERR') {
        return failResult('aborted', 'Operation aborted');
      }
      if (errCode === 'EPERM' || errCode === 'EACCES') {
        return failResult(
          'permission_denied',
          'Failed to create file symlink (permission denied). On Windows, enable Developer Mode or run as Administrator.',
        );
      }
      const message = err instanceof Error ? err.message : String(err);
      return failResult('error', message);
    }
  });
}

export async function copyPaths(options: CopyPathsOptions): Promise<SysOpResult<CopyPathsData>> {
  const obj = assertPlainObject(options, 'fs.copyPaths options');
  const src = requireNonEmptyString(obj, 'src');
  const dst = requireNonEmptyString(obj, 'dst');
  const relPaths = optionalStringArray(obj, 'relPaths');
  if (relPaths === undefined) {
    throw new SysOpUsageError('"relPaths" must be an array of strings');
  }
  const signal = optionalAbortSignal(obj);

  return runTimed(async () => {
    if (signal?.aborted) {
      return failResult('aborted', 'Operation aborted');
    }

    const srcAbs = resolve(src);
    const dstAbs = resolve(dst);
    try {
      const st = await stat(srcAbs);
      if (!st.isDirectory()) {
        return failResult('not_found', `Source is not a directory: ${srcAbs}`);
      }
    } catch {
      return failResult('not_found', `Source directory does not exist: ${srcAbs}`);
    }

    const validated: Array<{ readonly rel: string; readonly srcPath: string; readonly dstPath: string }> = [];
    for (const rel of relPaths) {
      const srcCheck = checkSafePathSync(srcAbs, rel);
      if (!srcCheck.ok) return failResult('permission_denied', srcCheck.message);
      const dstCheck = checkSafePathSync(dstAbs, rel);
      if (!dstCheck.ok) return failResult('permission_denied', dstCheck.message);
      validated.push({ rel, srcPath: srcCheck.path, dstPath: dstCheck.path });
    }

    const copied: string[] = [];
    const skipped: string[] = [];

    for (const item of validated) {
      if (signal?.aborted) {
        return failResult('aborted', 'Operation aborted');
      }
      if (!existsSync(item.srcPath) || existsSync(item.dstPath)) {
        skipped.push(item.rel);
        continue;
      }
      await mkdir(dirname(item.dstPath), { recursive: true });
      await cp(item.srcPath, item.dstPath, { recursive: true, force: false });
      copied.push(item.rel);
    }

    return okResult({ copied, skipped });
  });
}

async function inspectWorktreeDir(dirPath: string, baseAbs: string): Promise<WorktreeDirEntry> {
  const relPath = toPosixPath(relative(baseAbs, dirPath));
  const dotGitPath = join(dirPath, '.git');
  try {
    const st = await lstat(dotGitPath);
    if (st.isFile()) {
      const content = await readFile(dotGitPath, 'utf8');
      const match = /^gitdir:\s*(.+)$/im.exec(content);
      if (match?.[1]) {
        const gitDir = resolve(dirPath, match[1].trim());
        let repoPath: string | undefined;
        let branch: string | undefined;

        try {
          const commonRaw = await readFile(join(gitDir, 'commondir'), 'utf8');
          const commonDir = resolve(gitDir, commonRaw.trim());
          repoPath = dirname(commonDir);
        } catch {
          // Ignore missing commondir
        }

        try {
          const headRaw = (await readFile(join(gitDir, 'HEAD'), 'utf8')).trim();
          if (headRaw.startsWith('ref: refs/heads/')) {
            branch = headRaw.slice('ref: refs/heads/'.length);
          }
        } catch {
          // Ignore missing HEAD
        }

        return {
          path: dirPath,
          relPath,
          isWorktree: true,
          gitDir,
          ...(repoPath !== undefined ? { repoPath } : {}),
          ...(branch !== undefined ? { branch } : {}),
        };
      }
    }
  } catch {
    // No .git marker
  }

  return {
    path: dirPath,
    relPath,
    isWorktree: false,
  };
}

export async function listWorktreeDirs(
  options: ListWorktreeDirsOptions,
): Promise<SysOpResult<ListWorktreeDirsData>> {
  const obj = assertPlainObject(options, 'fs.listWorktreeDirs options');
  const baseDir = requireNonEmptyString(obj, 'baseDir');
  const signal = optionalAbortSignal(obj);

  return runTimed(async () => {
    if (signal?.aborted) {
      return failResult('aborted', 'Operation aborted');
    }

    const baseAbs = resolve(baseDir);
    try {
      const st = await stat(baseAbs);
      if (!st.isDirectory()) {
        return failResult('not_found', `Base directory is not a directory: ${baseAbs}`);
      }
    } catch {
      return failResult('not_found', `Base directory does not exist: ${baseAbs}`);
    }

    const dirs: WorktreeDirEntry[] = [];
    const topEntries = await readdir(baseAbs, { withFileTypes: true });
    for (const entry of topEntries) {
      if (signal?.aborted) return failResult('aborted', 'Operation aborted');
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;

      const full = join(baseAbs, entry.name);
      const inspected = await inspectWorktreeDir(full, baseAbs);
      if (inspected.isWorktree || existsSync(join(full, '.git'))) {
        dirs.push(inspected);
        continue;
      }

      // Check one level deeper (e.g. <baseDir>/<wsSlug>/<ownerId>)
      const subEntries = await readdir(full, { withFileTypes: true }).catch(() => []);
      const childDirs = subEntries.filter((e) => e.isDirectory() && !e.isSymbolicLink());
      if (childDirs.length === 0) {
        dirs.push(inspected);
      } else {
        for (const sub of childDirs) {
          dirs.push(await inspectWorktreeDir(join(full, sub.name), baseAbs));
        }
      }
    }

    return okResult({ baseDir: baseAbs, dirs });
  });
}
