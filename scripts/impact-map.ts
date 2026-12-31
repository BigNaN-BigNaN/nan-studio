import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

interface ImpactMap {
  readonly fullTrigger: readonly string[];
  readonly modules: Readonly<
    Record<
      string,
      {
        readonly sources: readonly string[];
        readonly tests: readonly string[];
        readonly specs: readonly string[];
      }
    >
  >;
}

export const ROOT = resolve(import.meta.dirname, '..');
export const map = JSON.parse(readFileSync(join(ROOT, 'tests/impact-map.json'), 'utf8')) as ImpactMap;

/** The given packages plus every package that depends on them, directly or not. */
export function withDependents(projects: Iterable<string>): Set<string> {
  const dependsOn = new Map<string, readonly string[]>();
  for (const base of ['packages', 'apps']) {
    for (const name of readdirSync(join(ROOT, base))) {
      const file = join(ROOT, base, name, 'package.json');
      if (!existsSync(file)) continue;
      const pkg = JSON.parse(readFileSync(file, 'utf8')) as {
        readonly dependencies?: Readonly<Record<string, string>>;
      };
      dependsOn.set(
        name,
        Object.keys(pkg.dependencies ?? {})
          .filter((dep) => dep.startsWith('@nan-studio/'))
          .map((dep) => dep.slice('@nan-studio/'.length)),
      );
    }
  }
  const out = new Set(projects);
  // A Set visits items added while iterating, so this walks the whole chain.
  for (const project of out) {
    for (const [name, deps] of dependsOn) if (deps.includes(project)) out.add(name);
  }
  return out;
}

function globToRegex(glob: string): RegExp {
  const norm = glob.replace(/\\/g, '/');
  let re = '^';
  let i = 0;
  while (i < norm.length) {
    const ch = norm[i]!;
    if (ch === '*' && norm[i + 1] === '*') {
      i += 2;
      if (norm[i] === '/') {
        re += '(?:.*/)?';
        i++;
      } else re += '.*';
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

export function matchesAny(file: string, patterns: readonly string[]): boolean {
  return patterns.some((p) => globToRegex(p).test(file.replace(/\\/g, '/')));
}
