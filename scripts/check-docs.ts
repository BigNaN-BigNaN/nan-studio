import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { generatedPages } from './docs/catalog.js';
import { ROOT } from './impact-map.js';

function read(file: string) {
  return readFileSync(join(ROOT, file), 'utf8').replaceAll('\r', '');
}
const write = process.argv.includes('--write');
const errors: string[] = [];
for (const [path, content] of generatedPages()) {
  if (write) {
    mkdirSync(join(ROOT, dirname(path)), { recursive: true });
    writeFileSync(join(ROOT, path), content, 'utf8');
  } else if (!existsSync(join(ROOT, path)) || read(path) !== content) {
    errors.push(path + ' 与指令定义不一致，请运行 pnpm docs:generate');
  }
}
if (write) {
  console.log('Updated docs/commands');
  process.exit(0);
}

function files(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const path = dir + '/' + e.name;
    if (e.isDirectory()) return e.name === 'generated' ? [] : files(path);
    return e.isFile() && e.name.endsWith('.md') ? [path] : [];
  });
}
const docs = files('docs');
const entries = [
  'AGENTS.md',
  'README.md',
  'README.en.md',
  '.ns/README.md',
  '.github/PULL_REQUEST_TEMPLATE.md',
  'tests/fixtures/compat/README.md',
  'scripts/canvas-baseline.md',
  'apps/web/benchmarks/canvas-500.md',
];
for (const base of ['apps', 'packages', 'tests']) {
  for (const name of readdirSync(join(ROOT, base))) {
    const path = base + '/' + name + '/README.md';
    if (existsSync(join(ROOT, path))) entries.push(path);
  }
}
function slug(heading: string) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}\p{Mark}_ -]/gu, '')
    .replaceAll(' ', '-');
}
const links = new Map<string, Set<string>>();
for (const file of [...entries, ...docs]) {
  const destinations = new Set<string>();
  links.set(file, destinations);
  let fence = false;
  for (const [i, line] of read(file).split('\n').entries()) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    for (const match of line.replace(/`[^`]*`/g, '').matchAll(/\]\(([^)\s]+)\)/g)) {
      const url = match[1]!;
      if (/^(?:\w+:|\/\/)/.test(url)) continue;
      const [raw, anchor] = decodeURIComponent(url).split('#');
      const dest = raw ? posix.normalize(posix.join(posix.dirname(file), raw)) : file;
      if (dest.startsWith('../') || !existsSync(join(ROOT, dest))) {
        errors.push(file + ':' + (i + 1) + ' 找不到 ' + url);
        continue;
      }
      destinations.add(dest);
      if (
        anchor &&
        dest.endsWith('.md') &&
        !read(dest)
          .split('\n')
          .some(
            (l) =>
              /^#+\s/.test(l) &&
              slug(l.replace(/^#+\s+/, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')) === anchor,
          )
      ) {
        errors.push(file + ':' + (i + 1) + ' 找不到小节 ' + url);
      }
    }
  }
  if (fence) errors.push(file + ' 存在未闭合的代码围栏');
}
const reachable = new Set(['docs/README.md']);
for (const f of reachable)
  for (const dest of links.get(f) ?? []) if (dest.startsWith('docs/')) reachable.add(dest);
for (const file of docs) if (!reachable.has(file)) errors.push(file + ' 无法从文档索引到达');
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(
  'check-docs: OK (' + docs.length + ' pages, ' + entries.length + ' entry files, catalog synchronized)',
);
