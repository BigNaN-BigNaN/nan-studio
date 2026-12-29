import { execFileSync, spawnSync } from 'node:child_process';
import { map, matchesAny, ROOT } from './impact-map.js';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const jsonFlag = args.includes('--json');
const skipBuild = args.includes('--skip-build');
const modIdx = args.indexOf('--module');
const moduleArg = modIdx >= 0 ? args[modIdx + 1] : undefined;

let full = false;
const selectedModules = new Set<string>();
const selectedE2e = new Set<string>();
const selectedProjects = new Set<string>();

function selectModule(name: string) {
  const mod = map.modules[name]!;
  selectedModules.add(name);
  for (const t of mod.tests) if (t.startsWith('tests/e2e/')) selectedE2e.add(t);
  for (const file of [...mod.sources, ...mod.tests]) {
    const project = /^(packages|apps)\/([^/]+)\//.exec(file)?.[2];
    if (project) selectedProjects.add(project);
  }
}

if (moduleArg) {
  const mod = map.modules[moduleArg];
  if (!mod) {
    console.error(`Unknown module: ${moduleArg}`);
    process.exit(1);
  }
  selectModule(moduleArg);
} else {
  const changed = new Set<string>();
  try {
    const out = execFileSync(
      'git',
      ['status', '--porcelain=v1', '--no-renames', '--untracked-files=all', '-z'],
      { cwd: ROOT, encoding: 'utf8' },
    );
    for (const line of out.split('\0')) if (line) changed.add(line.slice(3));
  } catch {
    full = true;
  }

  for (const file of changed) {
    if (matchesAny(file, map.fullTrigger)) {
      full = true;
      break;
    }
    const pkgMatch = /^(packages|apps)\/([^/]+)\//.exec(file);
    if (pkgMatch?.[2]) selectedProjects.add(pkgMatch[2]);
    for (const [name, mod] of Object.entries(map.modules)) {
      if (matchesAny(file, mod.sources) || matchesAny(file, mod.tests) || mod.specs.includes(file)) {
        selectModule(name);
      }
    }
  }
}

const summary = {
  full,
  modules: [...selectedModules],
  projects: [...selectedProjects],
  e2e: [...selectedE2e],
};

if (dryRun) {
  if (jsonFlag) {
    console.log(JSON.stringify(summary));
  } else {
    console.log('test-affected dry-run:', summary);
  }
  process.exit(0);
}

if (full) {
  if (!skipBuild) {
    const b = spawnSync('pnpm', ['build:release'], { cwd: ROOT, stdio: 'inherit', shell: true });
    if (b.status !== 0) process.exit(b.status ?? 1);
  }
  const r = spawnSync('pnpm', ['vitest', 'run'], { cwd: ROOT, stdio: 'inherit', shell: true });
  process.exit(r.status ?? 1);
}

if (selectedProjects.size === 0 && selectedE2e.size === 0) {
  if (jsonFlag) console.log(JSON.stringify({ ...summary, ran: false }));
  else console.log('test-affected: no affected tests');
  process.exit(0);
}

if (selectedE2e.size > 0 && !skipBuild) {
  const b = spawnSync('pnpm', ['build:release'], { cwd: ROOT, stdio: 'inherit', shell: true });
  if (b.status !== 0) process.exit(b.status ?? 1);
}

for (const proj of selectedProjects) {
  const r = spawnSync('pnpm', ['vitest', 'run', '--project', proj], {
    cwd: ROOT,
    stdio: 'inherit',
    shell: true,
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

if (selectedE2e.size > 0) {
  const r = spawnSync('pnpm', ['vitest', 'run', '--project', 'e2e', ...selectedE2e], {
    cwd: ROOT,
    stdio: 'inherit',
    shell: true,
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

if (jsonFlag) console.log(JSON.stringify({ ...summary, ran: true }));
