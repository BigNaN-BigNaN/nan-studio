import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';

interface Violation {
  readonly file: string;
  readonly line: number;
  readonly rule: string;
  readonly message: string;
}

const ROOT = resolve(import.meta.dirname, '..');

function walkTsFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist') continue;
      walkTsFiles(full, out);
    } else if (entry.endsWith('.ts') || entry.endsWith('.tsx')) {
      out.push(full);
    }
  }
  return out;
}

function isTestFile(file: string): boolean {
  return /\.(spec\.|prop\.|int\.|e2e\.)?test\.tsx?$/.test(file);
}

function checkAst(
  file: string,
  rules: {
    forbidAsync?: boolean;
    forbidPromise?: boolean;
    forbidDate?: boolean;
    forbidDateNow?: boolean;
    forbidMathRandom?: boolean;
    forbidTimers?: boolean;
    forbidNodeImports?: boolean;
    forbiddenImports?: readonly string[];
  },
  violations: Violation[],
): void {
  const text = readFileSync(file, 'utf8');
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.ES2024, true);
  const rel = relative(ROOT, file).replace(/\\/g, '/');

  function add(node: ts.Node, rule: string, message: string): void {
    const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    violations.push({ file: rel, line: pos.line + 1, rule, message });
  }

  function visit(node: ts.Node): void {
    if (rules.forbidAsync) {
      if (ts.isAwaitExpression(node)) {
        add(node, 'CORE_NO_ASYNC', 'await is forbidden in core');
      }
      if (ts.canHaveModifiers(node)) {
        const mods = ts.getModifiers(node);
        if (mods?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) {
          add(node, 'CORE_NO_ASYNC', 'async is forbidden in core');
        }
      }
    }

    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const spec = node.moduleSpecifier.text;
      if (rules.forbidNodeImports && spec.startsWith('node:')) {
        add(node, 'NO_NODE_IMPORT', `node:* import "${spec}" is forbidden here`);
      }
      if (rules.forbiddenImports) {
        for (const bad of rules.forbiddenImports) {
          if (spec === bad || spec.startsWith(`${bad}/`)) {
            add(node, 'FORBIDDEN_IMPORT', `Import "${spec}" violates package boundary`);
          }
        }
      }
    }

    if (rules.forbidPromise && ts.isIdentifier(node) && node.text === 'Promise') {
      const parent = node.parent;
      if (!ts.isImportSpecifier(parent)) {
        add(node, 'CORE_NO_PROMISE', 'Promise is forbidden in core');
      }
    }

    if (rules.forbidDate && ts.isIdentifier(node) && node.text === 'Date') {
      const parent = node.parent;
      if (!ts.isPropertyAccessExpression(parent) || parent.expression === node) {
        add(node, 'CORE_NO_DATE', 'Date is forbidden in core');
      }
    }

    if (
      rules.forbidDateNow &&
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'Date' &&
      node.name.text === 'now'
    ) {
      add(node, 'ENGINE_NO_DATE_NOW', 'Date.now is forbidden in engine; use Clock port');
    }

    if (
      rules.forbidMathRandom &&
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'Math' &&
      node.name.text === 'random'
    ) {
      add(node, 'CORE_NO_RANDOM', 'Math.random is forbidden in core');
    }

    if (
      rules.forbidTimers &&
      ts.isIdentifier(node) &&
      (node.text === 'setTimeout' || node.text === 'setInterval')
    ) {
      const parent = node.parent;
      if (ts.isCallExpression(parent) && parent.expression === node) {
        add(node, 'NO_GLOBAL_TIMER', `${node.text} is forbidden; use Timer port`);
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sf);
}

const violations: Violation[] = [];

// 1. packages/core/src/** (excluding test files)
for (const file of walkTsFiles(join(ROOT, 'packages/core/src'))) {
  if (isTestFile(file)) continue;
  checkAst(
    file,
    {
      forbidAsync: true,
      forbidPromise: true,
      forbidDate: true,
      forbidMathRandom: true,
      forbidTimers: true,
      forbidNodeImports: true,
      forbiddenImports: [
        '@nan-studio/engine',
        '@nan-studio/runtime',
        '@nan-studio/server',
        '@nan-studio/sys-ops',
        '@nan-studio/client',
        '@nan-studio/native-loop',
        'react',
      ],
    },
    violations,
  );
}

// 2. packages/engine/src/** (excluding test files; testing/** still checked)
for (const file of walkTsFiles(join(ROOT, 'packages/engine/src'))) {
  if (isTestFile(file)) continue;
  checkAst(
    file,
    {
      forbidDateNow: true,
      forbidTimers: true,
      forbidNodeImports: true,
      forbiddenImports: [
        '@nan-studio/runtime',
        '@nan-studio/server',
        '@nan-studio/sys-ops',
        '@nan-studio/client',
      ],
    },
    violations,
  );
}

// 3. packages/native-loop hard decoupling (Doc 17 / AC-A1)
const nativeLoopPkgPath = join(ROOT, 'packages/native-loop/package.json');
if (existsSync(nativeLoopPkgPath)) {
  const pkg = JSON.parse(readFileSync(nativeLoopPkgPath, 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
    if (dep.startsWith('@nan-studio/')) {
      violations.push({
        file: 'packages/native-loop/package.json',
        line: 1,
        rule: 'NATIVE_LOOP_DECOUPLED',
        message: `native-loop must not depend on ${dep}`,
      });
    }
  }
}
for (const file of walkTsFiles(join(ROOT, 'packages/native-loop/src'))) {
  checkAst(
    file,
    {
      forbiddenImports: [
        '@nan-studio/core',
        '@nan-studio/engine',
        '@nan-studio/runtime',
        '@nan-studio/server',
        '@nan-studio/sys-ops',
        '@nan-studio/client',
        '@nan-studio/protocol',
        '@nan-studio/cli',
        '@nan-studio/web',
      ],
    },
    violations,
  );
}

// 4. apps/web must never import core/engine/runtime/server/node:*
for (const file of walkTsFiles(join(ROOT, 'apps/web/src'))) {
  checkAst(
    file,
    {
      forbidNodeImports: true,
      forbiddenImports: [
        '@nan-studio/core',
        '@nan-studio/engine',
        '@nan-studio/runtime',
        '@nan-studio/server',
        '@nan-studio/sys-ops',
      ],
    },
    violations,
  );
}

// 5. apps/cli & packages/server must never import @nan-studio/core directly
for (const dir of ['apps/cli/src', 'packages/server/src']) {
  for (const file of walkTsFiles(join(ROOT, dir))) {
    if (isTestFile(file)) continue;
    checkAst(file, { forbiddenImports: ['@nan-studio/core'] }, violations);
  }
}

// 6. tests/e2e/** must never import internals or child_process
for (const file of walkTsFiles(join(ROOT, 'tests/e2e'))) {
  checkAst(
    file,
    {
      forbiddenImports: [
        '@nan-studio/core',
        '@nan-studio/engine',
        '@nan-studio/runtime',
        '@nan-studio/server',
        'node:child_process',
        'child_process',
      ],
    },
    violations,
  );
}

if (violations.length > 0) {
  for (const v of violations) {
    console.error(`${v.file}:${v.line} [${v.rule}] ${v.message}`);
  }
  process.exit(1);
}
console.log('check-core-purity: OK');
