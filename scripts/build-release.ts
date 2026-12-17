import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const DIST = join(ROOT, 'dist');
const DIST_RELEASE = join(ROOT, 'dist-release');
const PUBLISH_PKG_NAME = 'nan-studio';
const REPO_URL = 'https://github.com/BigNaN-BigNaN/nan-studio';

function assertNoNativeBinaries(dir: string): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) assertNoNativeBinaries(full);
    else if (entry.endsWith('.node')) {
      throw new Error(`Native binary forbidden in release dist: ${full}`);
    }
  }
}

function assertSingleFileEntries(dir: string): void {
  const allowedFiles = new Set(['cli.js', 'sys.js', 'server.js']);
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (entry !== 'web') {
        throw new Error(`Unexpected directory in dist/: ${entry}`);
      }
      continue;
    }
    if (!allowedFiles.has(entry)) {
      throw new Error(`Unexpected extra chunk in dist/: ${entry} (hot update requires single-file entries)`);
    }
  }
  for (const name of ['cli.js', 'sys.js']) {
    const p = join(dir, name);
    const firstLine = readFileSync(p, 'utf8').split(/\r?\n/, 1)[0] ?? '';
    if (!firstLine.startsWith('#!/usr/bin/env node')) {
      throw new Error(`Missing node shebang in dist/${name}`);
    }
    if (process.platform !== 'win32') {
      chmodSync(p, 0o755);
    }
  }
}

function buildReleasePackage(): void {
  const rootPkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
    version: string;
    engines?: Record<string, string>;
    nanStudio?: Record<string, unknown>;
  };

  rmSync(DIST_RELEASE, { recursive: true, force: true });
  mkdirSync(DIST_RELEASE, { recursive: true });
  cpSync(DIST, join(DIST_RELEASE, 'dist'), { recursive: true });

  const releasePkg = {
    name: PUBLISH_PKG_NAME,
    version: rootPkg.version,
    description: 'NaN-Studio — 本地工作区驾驶舱与多引擎智能体编排工具',
    license: 'MIT',
    type: 'module',
    repository: {
      type: 'git',
      url: `git+${REPO_URL}.git`,
    },
    homepage: REPO_URL,
    bugs: {
      url: `${REPO_URL}/issues`,
    },
    keywords: ['nan-studio', 'ai', 'agent', 'cli', 'workspace', 'coding-agent'],
    engines: rootPkg.engines ?? { node: '>=24.15.0' },
    bin: {
      nan: './dist/cli.js',
      'nan-sys': './dist/sys.js',
    },
    files: ['dist', 'README.md'],
    publishConfig: {
      access: 'public',
    },
    ...(rootPkg.nanStudio ? { nanStudio: rootPkg.nanStudio } : {}),
  };

  writeFileSync(join(DIST_RELEASE, 'package.json'), `${JSON.stringify(releasePkg, null, 2)}\n`, 'utf8');

  const rootReadme = join(ROOT, 'README.md');
  if (existsSync(rootReadme)) {
    cpSync(rootReadme, join(DIST_RELEASE, 'README.md'));
  } else {
    const fallbackReadme = [
      '# NaN-Studio (`nan-studio`)',
      '',
      '本地工作区驾驶舱与多引擎智能体编排工具。',
      '',
      '## 一行安装并启动',
      '',
      '### macOS / Linux',
      '```bash',
      'curl -fsSL https://raw.githubusercontent.com/BigNaN-BigNaN/nan-studio/main/scripts/install.sh | sh',
      '```',
      '',
      '### Windows (PowerShell)',
      '```powershell',
      'irm https://raw.githubusercontent.com/BigNaN-BigNaN/nan-studio/main/scripts/install.ps1 | iex',
      '```',
      '',
      '### 已有 Node.js >= 24.15.0',
      '```bash',
      'npm install -g nan-studio',
      'nan start',
      '```',
      '',
      '## 日常更新',
      '```bash',
      'nan update',
      '```',
      '',
    ].join('\n');
    writeFileSync(join(DIST_RELEASE, 'README.md'), fallbackReadme, 'utf8');
  }
}

rmSync(DIST, { recursive: true, force: true });

const webRes = spawnSync('pnpm', ['--filter', '@nan-studio/web', 'build'], {
  cwd: ROOT,
  stdio: 'inherit',
  shell: true,
});
if (webRes.status !== 0) process.exit(webRes.status ?? 1);

const bundleRes = spawnSync('pnpm', ['exec', 'tsdown'], {
  cwd: ROOT,
  stdio: 'inherit',
  shell: true,
});
if (bundleRes.status !== 0) process.exit(bundleRes.status ?? 1);

assertNoNativeBinaries(DIST);
assertSingleFileEntries(DIST);
buildReleasePackage();
console.log(`build-release: OK (${PUBLISH_PKG_NAME} staged in dist-release/)`);
