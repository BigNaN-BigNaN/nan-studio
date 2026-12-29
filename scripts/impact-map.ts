import { readFileSync } from 'node:fs';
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
