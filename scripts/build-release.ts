import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const DIST = join(ROOT, 'dist');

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
console.log('build-release: OK');
