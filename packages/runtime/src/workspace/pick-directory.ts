import { type Dirent, existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type {
  Result,
  StudioError,
  WorkspaceBrowseEntry,
  WorkspaceBrowseQuickLink,
  WorkspaceBrowseResult,
} from '@nan-studio/protocol';
import { err, makeError, ok } from '@nan-studio/protocol';

const SKIP_DIR_NAMES = new Set(['$RECYCLE.BIN', 'System Volume Information', '.git']);
const MAX_BROWSE_ENTRIES = 500;

function isExistingDirectory(dirPath: string): boolean {
  try {
    return existsSync(dirPath) && statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function collectQuickLinks(): readonly WorkspaceBrowseQuickLink[] {
  const links: WorkspaceBrowseQuickLink[] = [];
  const seen = new Set<string>();
  const addLink = (label: string, rawPath: string, kind: 'shortcut' | 'drive') => {
    const normalized = resolve(rawPath);
    const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
    if (seen.has(key) || !isExistingDirectory(normalized)) return;
    seen.add(key);
    links.push({ label, path: normalized, kind });
  };

  const home = homedir();
  addLink('用户目录', home, 'shortcut');
  addLink('桌面', join(home, 'Desktop'), 'shortcut');
  addLink('文档', join(home, 'Documents'), 'shortcut');
  addLink('下载', join(home, 'Downloads'), 'shortcut');
  addLink('当前工作目录', process.cwd(), 'shortcut');

  if (process.platform === 'win32') {
    for (let code = 67; code <= 90; code++) {
      const letter = String.fromCharCode(code);
      addLink(`${letter}:`, `${letter}:\\`, 'drive');
    }
  } else {
    addLink('/', '/', 'drive');
  }

  return links;
}

export function browseLocalDirectories(dirPath?: string): Result<WorkspaceBrowseResult, StudioError> {
  const candidate = dirPath?.trim() ? dirPath.trim() : homedir();
  const target = resolve(candidate);

  if (!existsSync(target)) {
    return err(makeError('WORKSPACE_INVALID', `目录不存在：${target}`));
  }
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(target);
  } catch (cause) {
    return err(
      makeError(
        'WORKSPACE_INVALID',
        `无法访问目录 ${target}：${cause instanceof Error ? cause.message : String(cause)}`,
      ),
    );
  }
  if (!st.isDirectory()) {
    return err(makeError('WORKSPACE_INVALID', `所选路径不是目录：${target}`));
  }

  let rawDirents: Dirent[];
  try {
    rawDirents = readdirSync(target, { encoding: 'utf8', withFileTypes: true });
  } catch (cause) {
    return err(
      makeError(
        'WORKSPACE_INVALID',
        `无法读取目录 ${target}：${cause instanceof Error ? cause.message : String(cause)}`,
      ),
    );
  }

  const dirs: WorkspaceBrowseEntry[] = [];
  for (const dirent of rawDirents) {
    if (SKIP_DIR_NAMES.has(dirent.name)) continue;
    const full = join(target, dirent.name);
    let isDir = dirent.isDirectory();
    if (!isDir && dirent.isSymbolicLink()) {
      isDir = isExistingDirectory(full);
    }
    if (!isDir) continue;

    dirs.push({
      name: dirent.name,
      path: full,
      isGit: existsSync(join(full, '.git')),
      hasNsDir: existsSync(join(full, '.ns')),
    });
  }

  dirs.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  const entries = dirs.length > MAX_BROWSE_ENTRIES ? dirs.slice(0, MAX_BROWSE_ENTRIES) : dirs;
  const rawParent = dirname(target);

  return ok({
    currentPath: target,
    ...(rawParent !== target ? { parentPath: rawParent } : {}),
    quickLinks: collectQuickLinks(),
    entries,
  });
}
