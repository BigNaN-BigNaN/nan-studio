import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { map, matchesAny, ROOT } from './impact-map.js';

function walkFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist' || entry === 'dist-types') continue;
      walkFiles(full, out);
    } else {
      out.push(relative(ROOT, full).replace(/\\/g, '/'));
    }
  }
  return out;
}

const errors: string[] = [];
const allPatterns: string[] = [...map.fullTrigger];
for (const [name, mod] of Object.entries(map.modules)) {
  allPatterns.push(...mod.sources);
  for (const target of [...mod.tests, ...mod.specs]) {
    if (!existsSync(join(ROOT, target))) errors.push('Missing target in ' + name + ': ' + target);
  }
  if (mod.tests.length === 0) {
    console.warn(`check-impact-map: warning - module "${name}" has empty tests[] (placeholder allowed)`);
  }
}

for (const base of ['packages', 'apps']) {
  const baseDir = join(ROOT, base);
  if (!existsSync(baseDir)) continue;
  for (const pkg of readdirSync(baseDir)) {
    const srcDir = join(baseDir, pkg, 'src');
    for (const file of walkFiles(srcDir)) {
      if (/\.(spec\.|prop\.|int\.|e2e\.)?test\.tsx?$/.test(file)) continue;
      if (!file.endsWith('.ts') && !file.endsWith('.tsx')) continue;
      if (!matchesAny(file, allPatterns)) {
        errors.push(`Uncovered source file: ${file}`);
      }
    }
  }
}

const referencedE2e = new Set(Object.values(map.modules).flatMap((m) => m.tests));
for (const e2eFile of walkFiles(join(ROOT, 'tests/e2e'))) {
  if (!e2eFile.endsWith('.e2e.test.ts')) continue;
  if (!referencedE2e.has(e2eFile)) {
    errors.push(`Unreferenced e2e test file: ${e2eFile}`);
  }
}

if (errors.length > 0) {
  for (const err of errors) console.error(`check-impact-map: ${err}`);
  process.exit(1);
}
console.log('check-impact-map: OK');
