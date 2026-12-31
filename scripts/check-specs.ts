import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { map as impactMap, ROOT } from './impact-map.js';

const DOCS_README = join(ROOT, 'docs/README.md');
const SPECS_DIR = join(ROOT, 'docs/specs');
const COVERAGE_BASELINE = 'tests/spec-coverage-baseline.json';

const CASE_ID_CELL_RE = /^\*\*([A-Z]{2,6}-[A-Z]{1,4}\d{2,3})\*\*$/;
const CASE_ID_REF_RE = /\[([A-Z]{2,6}-[A-Z]{1,4}\d{2,3})\]/g;
const VALID_STATUSES = ['✅ 已对齐', '⚠️ 现状偏差', '📋 规划待建'] as const;

const FORBIDDEN_CODE_FENCE_RE =
  /^```\s*(ts|tsx|js|jsx|typescript|javascript|json|sql|bash|sh|powershell|ps1|yaml|yml)\b/i;
const FORBIDDEN_PROSE_PATTERNS: readonly { readonly re: RegExp; readonly reason: string }[] = [
  {
    re: /\b(packages|apps|scripts|tests)\/[A-Za-z0-9_./-]+/,
    reason: '包含仓库源码路径（packages/apps/scripts/tests/...）',
  },
  {
    re: /\b[A-Za-z0-9_-]+\.(ts|tsx|mjs|cjs|sql)\b/,
    reason: '包含源码文件名（*.ts/*.tsx/*.mjs/*.cjs/*.sql）',
  },
  {
    re: /file:\/\/\//,
    reason: '包含本地源码 file:/// 链接',
  },
  {
    re: /\bnode:[a-z_]+\b/,
    reason: '包含 Node 内置模块标识符（node:*）',
  },
  {
    re: /\b(interface\s+[A-Z]\w*|Promise<|Readonly<|Record<)/,
    reason: '包含 TypeScript 类型实现语法',
  },
];

function walkFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (
        entry === 'node_modules' ||
        entry === 'dist' ||
        entry === 'dist-release' ||
        entry === 'dist-types' ||
        entry === '.git'
      ) {
        continue;
      }
      walkFiles(full, out);
    } else {
      out.push(relative(ROOT, full).replace(/\\/g, '/'));
    }
  }
  return out;
}

function splitMarkdownRow(line: string): string[] {
  const trimmed = line.trim();
  const inner = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (ch === '\\' && inner[i + 1] === '|') {
      current += '|';
      i++;
    } else if (ch === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

const errors: string[] = [];

if (!existsSync(DOCS_README)) {
  errors.push('缺少 docs/README.md 索引文件');
}

const mappedSpecs = new Set<string>();
for (const [modName, mod] of Object.entries(impactMap.modules)) {
  if (!mod.specs || mod.specs.length === 0) {
    errors.push(`tests/impact-map.json 模块 "${modName}" 未配置 specs[] 需求文档映射`);
    continue;
  }
  for (const s of mod.specs) {
    if (!/^docs\/specs\/\d{2}-[a-z0-9-]+\.md$/.test(s)) {
      errors.push(`tests/impact-map.json 模块 "${modName}" 的 spec 路径格式非法: ${s}`);
    }
    mappedSpecs.add(s);
  }
}

const readmeContent = existsSync(DOCS_README) ? readFileSync(DOCS_README, 'utf8') : '';
const readmeLinkRe = /\]\(\.\/specs\/([^)#]+)\)/g;
for (let m = readmeLinkRe.exec(readmeContent); m !== null; m = readmeLinkRe.exec(readmeContent)) {
  const targetRel = `docs/specs/${m[1]}`;
  if (!existsSync(join(ROOT, targetRel))) {
    errors.push(`docs/README.md 存在指向不存在文件的死链: ${targetRel}`);
  }
}

const specFiles = walkFiles(SPECS_DIR).filter((f) => f.endsWith('.md'));
if (specFiles.length === 0) {
  errors.push('docs/specs/ 下没有任何生效的需求规格文档');
}

const globalCases = new Map<
  string,
  { readonly file: string; readonly line: number; readonly status: string }
>();
const activePrefixes = new Set<string>();

for (const specRel of specFiles) {
  const baseName = specRel.split('/').pop()!;
  if (!/^\d{2}-[a-z0-9-]+\.md$/.test(baseName)) {
    errors.push(`${specRel}: 文件名必须遵循 NN-kebab-case.md 规范`);
  }
  if (!mappedSpecs.has(specRel)) {
    errors.push(`${specRel}: 未在 tests/impact-map.json 任何模块的 specs[] 中登记`);
  }
  if (!readmeContent.includes(`(./specs/${baseName})`)) {
    errors.push(`${specRel}: 未在 docs/README.md 中建立生效链接 (./specs/${baseName})`);
  }

  const raw = readFileSync(join(ROOT, specRel), 'utf8');
  const lines = raw.split(/\r?\n/);

  let inFence = false;
  let fenceIsMermaid = false;
  let hasMermaid = false;
  let inLedgerSection = false;
  let fileCaseCount = 0;

  const nonAlignedInFile = new Map<string, string>();
  const ledgerIdsInFile = new Set<string>();

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]!;
    const lineNo = idx + 1;
    const trimmed = line.trim();

    if (trimmed.startsWith('```')) {
      if (!inFence) {
        if (FORBIDDEN_CODE_FENCE_RE.test(trimmed)) {
          errors.push(`${specRel}:${lineNo}: 需求文档严禁包含代码块 (${trimmed})`);
        }
        inFence = true;
        fenceIsMermaid = /^```\s*mermaid\b/i.test(trimmed);
        if (fenceIsMermaid) hasMermaid = true;
      } else {
        inFence = false;
        fenceIsMermaid = false;
      }
      continue;
    }

    if (!inFence) {
      if (/^##\s+/.test(trimmed)) {
        inLedgerSection = trimmed.includes('现状偏差') || trimmed.includes('待建账本');
      }

      for (const pat of FORBIDDEN_PROSE_PATTERNS) {
        if (pat.re.test(line)) {
          errors.push(`${specRel}:${lineNo}: 违反纯需求零代码铁律 —— ${pat.reason}`);
        }
      }

      if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
        const cells = splitMarkdownRow(trimmed);
        const firstCell = cells[0] ?? '';
        const idMatch = CASE_ID_CELL_RE.exec(firstCell);
        if (idMatch) {
          const caseId = idMatch[1]!;
          const prefix = caseId.split('-')[0]!;
          activePrefixes.add(prefix);

          if (inLedgerSection) {
            ledgerIdsInFile.add(caseId);
          } else {
            fileCaseCount++;
            const prev = globalCases.get(caseId);
            if (prev) {
              errors.push(
                `${specRel}:${lineNo}: Case ID "${caseId}" 与 ${prev.file}:${prev.line} 重复（必须全局唯一）`,
              );
            }
            const lastCell = cells[cells.length - 1] ?? '';
            const matchedStatus = VALID_STATUSES.find((st) => lastCell.startsWith(st));
            if (!matchedStatus) {
              errors.push(
                `${specRel}:${lineNo}: Case "${caseId}" 末列必须以 ${VALID_STATUSES.join(' / ')} 之一开头，当前为: "${lastCell}"`,
              );
            } else {
              globalCases.set(caseId, { file: specRel, line: lineNo, status: matchedStatus });
              if (matchedStatus !== '✅ 已对齐') {
                nonAlignedInFile.set(caseId, matchedStatus);
              }
            }
          }
        }
      }
    }
  }

  if (!hasMermaid) {
    errors.push(`${specRel}: 必须包含至少 1 张 Mermaid 业务状态机或流转图`);
  }
  if (fileCaseCount < 5) {
    errors.push(`${specRel}: 有效 Case 数量过少 (${fileCaseCount})，必须穷举完整场景矩阵`);
  }

  for (const [caseId, st] of nonAlignedInFile) {
    if (!ledgerIdsInFile.has(caseId)) {
      errors.push(`${specRel}: Case "${caseId}" 标记为 "${st}"，但未在文末《现状偏差与待建账本》中登记说明`);
    }
  }
  for (const ledgerId of ledgerIdsInFile) {
    if (!nonAlignedInFile.has(ledgerId)) {
      const info = globalCases.get(ledgerId);
      if (!info || info.file !== specRel) {
        errors.push(`${specRel}: 账本引用了正文中不存在的 Case ID "${ledgerId}"`);
      } else {
        errors.push(
          `${specRel}: Case "${ledgerId}" 在正文中已标为 "✅ 已对齐"，请从文末《现状偏差与待建账本》移除`,
        );
      }
    }
  }
}

const taggedCases = new Set<string>();
for (const rootDir of ['packages', 'apps', 'tests']) {
  for (const fileRel of walkFiles(join(ROOT, rootDir))) {
    if (!/\.(spec\.|prop\.|int\.|e2e\.)?test\.tsx?$/.test(fileRel)) continue;
    const content = readFileSync(join(ROOT, fileRel), 'utf8');
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      CASE_ID_REF_RE.lastIndex = 0;
      for (let m = CASE_ID_REF_RE.exec(line); m !== null; m = CASE_ID_REF_RE.exec(line)) {
        const refId = m[1]!;
        const prefix = refId.split('-')[0]!;
        if (!activePrefixes.has(prefix)) continue;
        taggedCases.add(refId);
        const found = globalCases.get(refId);
        if (!found) {
          errors.push(`${fileRel}:${i + 1}: 测试引用的需求 Case "[${refId}]" 在 docs/specs/ 中不存在`);
        } else if (found.status === '📋 规划待建') {
          errors.push(
            `${fileRel}:${i + 1}: 测试已关联 "[${refId}]"，但 ${found.file}:${found.line} 状态仍为 "📋 规划待建"，请同步更新需求文档状态`,
          );
        }
      }
    }
  }
}

// Cases marked as aligned before this check existed. The list may only shrink.
const baseline = JSON.parse(readFileSync(join(ROOT, COVERAGE_BASELINE), 'utf8')) as {
  readonly untested: readonly string[];
};
const knownUntested = new Set(baseline.untested);
for (const [caseId, info] of globalCases) {
  if (info.status !== '✅ 已对齐' || taggedCases.has(caseId) || knownUntested.has(caseId)) continue;
  errors.push(
    `${info.file}:${info.line}: Case "${caseId}" 标为 "✅ 已对齐"，但没有测试带 [${caseId}] 标签。请补测试，或改为 "⚠️ 现状偏差"`,
  );
}
for (const caseId of knownUntested) {
  if (globalCases.get(caseId)?.status === '✅ 已对齐' && !taggedCases.has(caseId)) continue;
  errors.push(`${COVERAGE_BASELINE}: "${caseId}" 已有测试或不再是已对齐状态，请从名单移除`);
}

if (errors.length > 0) {
  for (const err of errors) {
    console.error(`check-specs: ${err}`);
  }
  process.exit(1);
}

console.log(
  `check-specs: OK (${specFiles.length} spec files, ${globalCases.size} cases verified, ${knownUntested.size} aligned cases still untested)`,
);
