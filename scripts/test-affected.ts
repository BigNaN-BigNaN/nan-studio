import { execSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

interface ImpactMap {
  readonly fullTrigger: readonly string[];
  readonly modules: Readonly<
    Record<string, { readonly sources: readonly string[]; readonly tests: readonly string[] }>
  >;
}

const ROOT = resolve(import.meta.dirname, '..');
const map = JSON.parse(readFileSync(join(ROOT, 'tests/impact-map.json'), 'utf8')) as ImpactMap;

function globToRegex(glob: string): RegExp {
  const norm = glob.replace(/\\/g, '/');
  let re = '^';
  let i = 0;
  while (i < norm.length) {
    const ch = norm[i]!;
    if (ch === '*' && norm[i + 1] === '*') {
      re += '.*';
      i += 2;
      if (norm[i] === '/') i++;
    } else if (ch === '*') {
      re += '[^/]*';
      i++;
    } else if (ch === '?') {
      re += '[^/]';
      i++;
    } else if ('\\.^$+()[]{}|'.includes(ch)) {
      re += `\\${ch}`;
      i++;
    } else {
      re += ch;
      i++;
    }
  }
  re += '$';
  return new RegExp(re);
}

function matchesAny(file: string, patterns: readonly string[]): boolean {
  return patterns.some((p) => globToRegex(p).test(file.replace(/\\/g, '/')));
}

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

if (moduleArg) {
  const mod = map.modules[moduleArg];
  if (!mod) {
    console.error(`Unknown module: ${moduleArg}`);
    process.exit(1);
  }
  selectedModules.add(moduleArg);
  for (const t of mod.tests) {
    if (existsSync(join(ROOT, t))) selectedE2e.add(t);
  }
  for (const s of mod.sources) {
    const m = /^(packages|apps)\/([^/]+)\//.exec(s);
    if (m?.[2]) selectedProjects.add(m[2]);
  }
} else {
  const changed = new Set<string>();
  try {
    const out = execSync('git status --porcelain', { cwd: ROOT, encoding: 'utf8' });
    for (const line of out.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const file = line.slice(3).trim().replace(/^"|"$/g, '');
      changed.add(file);
    }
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
      if (matchesAny(file, mod.sources) || matchesAny(file, mod.tests)) {
        selectedModules.add(name);
        for (const t of mod.tests) {
          if (existsSync(join(ROOT, t))) selectedE2e.add(t);
        }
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
