import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import type {
  AssetExtraFile,
  CliAssetEngineStatus,
  CliAssetFileDiff,
  CliAssetSyncApplyResult,
  CliAssetSyncPreviewResult,
  CliAssetSyncScope,
  CliDiscoveredAsset,
  ExternalCliEngineId,
  ResolvedAssetItem,
} from '@nan-studio/protocol';
import { parseMarkdownFrontmatter } from '../config/frontmatter.js';

export const EXTERNAL_CLI_ENGINES: readonly ExternalCliEngineId[] = ['agy', 'cursor', 'codebuddy', 'codex'];

export interface CliAdapterPaths {
  readonly rulesDirs: readonly string[];
  readonly ruleWriteDir: string;
  readonly ruleExt: '.md' | '.mdc';
  readonly skillsDirs: readonly string[];
  readonly skillWriteDir: string;
  readonly mcpFile: string;
}

export function resolveCliAdapterPaths(
  engine: ExternalCliEngineId,
  scope: CliAssetSyncScope,
  workspacePath?: string,
  homeOverride?: string,
): CliAdapterPaths {
  const home = homeOverride || homedir();
  const ws = (workspacePath || '').trim();
  if (scope === 'workspace' && !ws) {
    throw new Error('工作区范围同步必须指定目标工作区路径');
  }

  if (engine === 'cursor') {
    const base = scope === 'global' ? join(home, '.cursor') : join(ws, '.cursor');
    return {
      rulesDirs: [join(base, 'rules')],
      ruleWriteDir: join(base, 'rules'),
      ruleExt: '.mdc',
      skillsDirs: [join(base, 'skills')],
      skillWriteDir: join(base, 'skills'),
      mcpFile: join(base, 'mcp.json'),
    };
  }

  if (engine === 'codebuddy') {
    const base = scope === 'global' ? join(home, '.codebuddy') : join(ws, '.codebuddy');
    return {
      rulesDirs: [join(base, 'rules')],
      ruleWriteDir: join(base, 'rules'),
      ruleExt: scope === 'workspace' ? '.mdc' : '.md',
      skillsDirs: [join(base, 'skills')],
      skillWriteDir: join(base, 'skills'),
      mcpFile: join(base, 'mcp.json'),
    };
  }

  if (engine === 'agy') {
    if (scope === 'global') {
      const base = join(home, '.gemini', 'config');
      return {
        rulesDirs: [join(base, 'rules')],
        ruleWriteDir: join(base, 'rules'),
        ruleExt: '.md',
        skillsDirs: [join(base, 'skills')],
        skillWriteDir: join(base, 'skills'),
        mcpFile: join(base, 'mcp_config.json'),
      };
    }
    return {
      rulesDirs: [join(ws, '.agent', 'rules'), join(ws, '.agents', 'rules')],
      ruleWriteDir: join(ws, '.agent', 'rules'),
      ruleExt: '.md',
      skillsDirs: [join(ws, '.agent', 'skills'), join(ws, '.agents', 'skills')],
      skillWriteDir: join(ws, '.agent', 'skills'),
      mcpFile: join(ws, '.agent', 'mcp_config.json'),
    };
  }

  // codex
  const base = scope === 'global' ? join(home, '.codex') : join(ws, '.codex');
  return {
    rulesDirs: [join(base, 'rules')],
    ruleWriteDir: join(base, 'rules'),
    ruleExt: '.md',
    skillsDirs: [join(base, 'skills')],
    skillWriteDir: join(base, 'skills'),
    mcpFile: join(base, 'mcp.json'),
  };
}

function formatRuleForEngine(asset: ResolvedAssetItem, engine: ExternalCliEngineId): string {
  const body = asset.content.trim();
  const title = typeof asset.meta?.['name'] === 'string' ? asset.meta['name'] : asset.id;
  const description = typeof asset.meta?.['description'] === 'string' ? asset.meta['description'] : '';
  const globs = typeof asset.meta?.['globs'] === 'string' ? asset.meta['globs'] : '';
  const alwaysApply = Boolean(asset.meta?.['alwaysApply']);

  if (engine === 'cursor' || engine === 'codebuddy') {
    const lines = ['---'];
    lines.push(`description: ${JSON.stringify(description || title)}`);
    if (globs) lines.push(`globs: ${globs}`);
    lines.push(`alwaysApply: ${alwaysApply ? 'true' : 'false'}`);
    lines.push('---', '');
    return `${lines.join('\n')}${body}\n`;
  }

  const lines = ['---', `title: ${JSON.stringify(title)}`];
  if (description) lines.push(`description: ${JSON.stringify(description)}`);
  if (globs) lines.push(`globs: ${globs}`);
  if (alwaysApply) lines.push('alwaysApply: true');
  lines.push('---', '');
  return `${lines.join('\n')}${body}\n`;
}

function formatSkillMainForEngine(asset: ResolvedAssetItem): string {
  const raw = (asset.rawContent ?? asset.content).trim();
  if (/^---\r?\n[\s\S]*?\r?\n---/.test(raw)) return `${raw}\n`;
  const desc = typeof asset.meta?.['description'] === 'string' ? asset.meta['description'] : asset.id;
  return ['---', `name: ${asset.id}`, `description: ${JSON.stringify(desc)}`, '---', '', raw, ''].join('\n');
}

function buildMcpEntry(meta?: Readonly<Record<string, unknown>>): Record<string, unknown> {
  if (!meta) return {};
  if (typeof meta['url'] === 'string' && !meta['command']) {
    const headers = meta['headers'] && typeof meta['headers'] === 'object' ? meta['headers'] : undefined;
    return {
      url: meta['url'],
      ...(headers ? { headers } : {}),
    };
  }
  return {
    command: typeof meta['command'] === 'string' ? meta['command'] : '',
    args: Array.isArray(meta['args']) ? meta['args'].map(String) : [],
    ...(meta['env'] && typeof meta['env'] === 'object' ? { env: meta['env'] } : {}),
  };
}

function buildMergedMcpJson(existingRaw: string | null, mcpItems: readonly ResolvedAssetItem[]): string {
  let root: Record<string, unknown> = {};
  if (existingRaw?.trim()) {
    try {
      const parsed: unknown = JSON.parse(existingRaw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        root = parsed as Record<string, unknown>;
      }
    } catch {
      // start fresh on invalid JSON
    }
  }
  const existingServers =
    root['mcpServers'] && typeof root['mcpServers'] === 'object' && !Array.isArray(root['mcpServers'])
      ? { ...(root['mcpServers'] as Record<string, unknown>) }
      : {};
  for (const item of mcpItems) {
    if (!item.meta || item.meta['__invalid']) continue;
    existingServers[item.id] = buildMcpEntry(item.meta);
  }
  return `${JSON.stringify({ ...root, mcpServers: existingServers }, null, 2)}\n`;
}

interface PlannedWrite {
  readonly engine: ExternalCliEngineId;
  readonly absPath: string;
  readonly displayPath: string;
  readonly nextContent: string;
}

function planAssetWritesForEngine(
  asset: ResolvedAssetItem,
  engine: ExternalCliEngineId,
  scope: CliAssetSyncScope,
  workspacePath?: string,
  homeOverride?: string,
): PlannedWrite[] {
  if (asset.kind === 'prompts') return [];
  const paths = resolveCliAdapterPaths(engine, scope, workspacePath, homeOverride);

  if (asset.kind === 'rules') {
    const absPath = join(paths.ruleWriteDir, `${asset.id}${paths.ruleExt}`);
    const rel = scope === 'workspace' && workspacePath ? relative(workspacePath, absPath) : absPath;
    return [
      {
        engine,
        absPath,
        displayPath: `[${engine}] ${rel.replace(/\\/g, '/')}`,
        nextContent: formatRuleForEngine(asset, engine),
      },
    ];
  }

  if (asset.kind === 'skills') {
    const skillDir = join(paths.skillWriteDir, asset.id);
    const mainAbs = join(skillDir, 'SKILL.md');
    const mainRel = scope === 'workspace' && workspacePath ? relative(workspacePath, mainAbs) : mainAbs;
    const writes: PlannedWrite[] = [
      {
        engine,
        absPath: mainAbs,
        displayPath: `[${engine}] ${mainRel.replace(/\\/g, '/')}`,
        nextContent: formatSkillMainForEngine(asset),
      },
    ];
    for (const extra of asset.extraFiles ?? []) {
      const exAbs = join(skillDir, extra.relPath);
      const exRel = scope === 'workspace' && workspacePath ? relative(workspacePath, exAbs) : exAbs;
      writes.push({
        engine,
        absPath: exAbs,
        displayPath: `[${engine}] ${exRel.replace(/\\/g, '/')}`,
        nextContent: extra.content,
      });
    }
    return writes;
  }

  // mcp
  const existingRaw = existsSync(paths.mcpFile) ? readFileSync(paths.mcpFile, 'utf8') : null;
  const rel = scope === 'workspace' && workspacePath ? relative(workspacePath, paths.mcpFile) : paths.mcpFile;
  return [
    {
      engine,
      absPath: paths.mcpFile,
      displayPath: `[${engine}] ${rel.replace(/\\/g, '/')}`,
      nextContent: buildMergedMcpJson(existingRaw, [asset]),
    },
  ];
}

function planBatchWritesForEngine(
  items: readonly ResolvedAssetItem[],
  engine: ExternalCliEngineId,
  scope: CliAssetSyncScope,
  workspacePath?: string,
  homeOverride?: string,
): PlannedWrite[] {
  const writes: PlannedWrite[] = [];
  const mcpItems: ResolvedAssetItem[] = [];
  for (const item of items) {
    if (item.kind === 'prompts') continue;
    if (item.kind === 'mcp') {
      mcpItems.push(item);
    } else {
      writes.push(...planAssetWritesForEngine(item, engine, scope, workspacePath, homeOverride));
    }
  }
  if (mcpItems.length > 0) {
    const paths = resolveCliAdapterPaths(engine, scope, workspacePath, homeOverride);
    const existingRaw = existsSync(paths.mcpFile) ? readFileSync(paths.mcpFile, 'utf8') : null;
    const rel =
      scope === 'workspace' && workspacePath ? relative(workspacePath, paths.mcpFile) : paths.mcpFile;
    writes.push({
      engine,
      absPath: paths.mcpFile,
      displayPath: `[${engine}] ${rel.replace(/\\/g, '/')}`,
      nextContent: buildMergedMcpJson(existingRaw, mcpItems),
    });
  }
  return writes;
}

function buildLineDiff(
  engine: ExternalCliEngineId,
  oldText: string | null,
  newText: string,
  displayPath: string,
): CliAssetFileDiff | null {
  const norm = (s: string) => s.replace(/\r\n/g, '\n');
  const nextLines = norm(newText).split('\n');
  if (oldText === null) {
    const body = nextLines.map((l) => `+${l}`).join('\n');
    return {
      engine,
      path: displayPath,
      status: 'A',
      additions: nextLines.length,
      deletions: 0,
      patch: `--- /dev/null\n+++ b/${displayPath}\n@@ -0,0 +1,${nextLines.length} @@\n${body}`,
    };
  }

  const prevLines = norm(oldText).split('\n');
  let start = 0;
  while (start < prevLines.length && start < nextLines.length && prevLines[start] === nextLines[start]) {
    start++;
  }
  let endOld = prevLines.length - 1;
  let endNew = nextLines.length - 1;
  while (endOld >= start && endNew >= start && prevLines[endOld] === nextLines[endNew]) {
    endOld--;
    endNew--;
  }
  if (start > endOld && start > endNew) return null;

  const ctxStart = Math.max(0, start - 2);
  const ctxEndOld = Math.min(prevLines.length - 1, endOld + 2);
  const ctxEndNew = Math.min(nextLines.length - 1, endNew + 2);
  const hunks: string[] = [];

  for (let i = ctxStart; i < start; i++) hunks.push(` ${prevLines[i]}`);
  let deletions = 0;
  for (let i = start; i <= endOld; i++) {
    hunks.push(`-${prevLines[i]}`);
    deletions++;
  }
  let additions = 0;
  for (let i = start; i <= endNew; i++) {
    hunks.push(`+${nextLines[i]}`);
    additions++;
  }
  for (let i = endOld + 1; i <= ctxEndOld; i++) hunks.push(` ${prevLines[i]}`);

  const oldCount = ctxEndOld - ctxStart + 1;
  const newCount = ctxEndNew - ctxStart + 1;
  return {
    engine,
    path: displayPath,
    status: 'M',
    additions,
    deletions,
    patch: `--- a/${displayPath}\n+++ b/${displayPath}\n@@ -${ctxStart + 1},${oldCount} +${ctxStart + 1},${newCount} @@\n${hunks.join('\n')}`,
  };
}

export function inspectCliAssetSync(
  items: readonly ResolvedAssetItem[],
  scope: CliAssetSyncScope,
  workspacePath?: string,
  homeOverride?: string,
): readonly CliAssetEngineStatus[] {
  const syncable = items.filter((i) => i.kind !== 'prompts');
  return EXTERNAL_CLI_ENGINES.map((engine) => {
    const paths = resolveCliAdapterPaths(engine, scope, workspacePath, homeOverride);
    let mcpServers: Record<string, unknown> | null = null;
    if (existsSync(paths.mcpFile)) {
      try {
        const parsed = JSON.parse(readFileSync(paths.mcpFile, 'utf8')) as {
          mcpServers?: Record<string, unknown>;
        };
        if (parsed?.mcpServers && typeof parsed.mcpServers === 'object') {
          mcpServers = parsed.mcpServers;
        }
      } catch {
        // ignore invalid JSON
      }
    }

    let syncedCount = 0;
    let diffCount = 0;
    let missingCount = 0;

    for (const item of syncable) {
      if (item.kind === 'mcp') {
        if (!item.meta || !mcpServers || !(item.id in mcpServers)) {
          missingCount++;
        } else {
          const curStr = JSON.stringify(mcpServers[item.id]);
          const expectedStr = JSON.stringify(buildMcpEntry(item.meta));
          if (curStr === expectedStr) syncedCount++;
          else diffCount++;
        }
        continue;
      }

      const writes = planAssetWritesForEngine(item, engine, scope, workspacePath, homeOverride);
      let anyMissing = false;
      let anyDiff = false;
      for (const w of writes) {
        if (!existsSync(w.absPath)) {
          anyMissing = true;
        } else {
          const cur = readFileSync(w.absPath, 'utf8').replace(/\r\n/g, '\n');
          const next = w.nextContent.replace(/\r\n/g, '\n');
          if (cur !== next) anyDiff = true;
        }
      }
      if (anyDiff) diffCount++;
      else if (anyMissing) missingCount++;
      else syncedCount++;
    }

    const totalCount = syncable.length;
    const state: CliAssetEngineStatus['state'] =
      totalCount === 0 || (diffCount === 0 && missingCount === 0)
        ? 'synced'
        : diffCount > 0 || syncedCount > 0
          ? 'diff'
          : 'missing';

    return { engine, state, syncedCount, diffCount, missingCount, totalCount };
  });
}

export function previewCliAssetSync(
  items: readonly ResolvedAssetItem[],
  targetEngines: readonly ExternalCliEngineId[],
  scope: CliAssetSyncScope,
  workspacePath?: string,
  homeOverride?: string,
): CliAssetSyncPreviewResult {
  const files: CliAssetFileDiff[] = [];
  for (const engine of targetEngines) {
    const writes = planBatchWritesForEngine(items, engine, scope, workspacePath, homeOverride);
    for (const w of writes) {
      const existing = existsSync(w.absPath) ? readFileSync(w.absPath, 'utf8') : null;
      const diff = buildLineDiff(engine, existing, w.nextContent, w.displayPath);
      if (diff && (diff.additions > 0 || diff.deletions > 0)) {
        files.push(diff);
      }
    }
  }
  return {
    scope,
    statText: files.length > 0 ? `${files.length} 个目标文件待写入` : '所有目标端均已完全同步，无需写入',
    files,
  };
}

export function applyCliAssetSync(
  items: readonly ResolvedAssetItem[],
  targetEngines: readonly ExternalCliEngineId[],
  scope: CliAssetSyncScope,
  workspacePath?: string,
  homeOverride?: string,
): CliAssetSyncApplyResult {
  const writtenPaths: string[] = [];
  for (const engine of targetEngines) {
    const writes = planBatchWritesForEngine(items, engine, scope, workspacePath, homeOverride);
    for (const w of writes) {
      const existing = existsSync(w.absPath) ? readFileSync(w.absPath, 'utf8').replace(/\r\n/g, '\n') : null;
      const nextNorm = w.nextContent.replace(/\r\n/g, '\n');
      if (existing === nextNorm) continue;
      mkdirSync(dirname(w.absPath), { recursive: true });
      writeFileSync(w.absPath, w.nextContent, 'utf8');
      writtenPaths.push(w.absPath);
    }
  }
  return {
    writtenPaths,
    statuses: inspectCliAssetSync(items, scope, workspacePath, homeOverride),
  };
}

function collectExtraFiles(skillDir: string, baseDir = skillDir): AssetExtraFile[] {
  const out: AssetExtraFile[] = [];
  try {
    for (const entry of readdirSync(skillDir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const full = join(skillDir, entry.name);
      if (entry.isDirectory()) {
        out.push(...collectExtraFiles(full, baseDir));
      } else {
        const relPath = relative(baseDir, full).replace(/\\/g, '/');
        if (relPath.toLowerCase() === 'skill.md') continue;
        try {
          const content = readFileSync(full, 'utf8');
          if (Buffer.byteLength(content, 'utf8') <= 128 * 1024) {
            out.push({ relPath, content });
          }
        } catch {
          // ignore unreadable/binary file
        }
      }
    }
  } catch {
    // ignore
  }
  return out;
}

export function scanCliAssets(
  engine: ExternalCliEngineId,
  scope: CliAssetSyncScope,
  workspacePath?: string,
  existingItems: readonly ResolvedAssetItem[] = [],
  homeOverride?: string,
): readonly CliDiscoveredAsset[] {
  const paths = resolveCliAdapterPaths(engine, scope, workspacePath, homeOverride);
  const results: CliDiscoveredAsset[] = [];
  const seen = new Set<string>();
  const hasExisting = (kind: 'rules' | 'skills' | 'mcp', id: string) =>
    existingItems.some((a) => a.kind === kind && a.id.toLowerCase() === id.toLowerCase());

  // 1. Rules
  for (const dir of paths.rulesDirs) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.md') && !name.endsWith('.mdc')) continue;
      const full = join(dir, name);
      const id = basename(name)
        .replace(/\.(mdc|md)$/i, '')
        .toLowerCase();
      const key = `rules:${id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const raw = readFileSync(full, 'utf8');
      const fm = parseMarkdownFrontmatter(raw);
      const meta = fm.ok ? fm.value.data : {};
      const body = fm.ok ? fm.value.body : raw;
      const title =
        typeof meta['title'] === 'string'
          ? meta['title']
          : typeof meta['name'] === 'string'
            ? meta['name']
            : typeof meta['description'] === 'string'
              ? meta['description']
              : id;
      const normalizedLines = [
        '---',
        'schemaVersion: 1',
        `name: ${JSON.stringify(title)}`,
        ...(typeof meta['description'] === 'string'
          ? [`description: ${JSON.stringify(meta['description'])}`]
          : []),
        ...(typeof meta['globs'] === 'string' ? [`globs: ${JSON.stringify(meta['globs'])}`] : []),
        ...(meta['alwaysApply'] !== undefined ? [`alwaysApply: ${Boolean(meta['alwaysApply'])}`] : []),
        '---',
        body.trimEnd(),
        '',
      ];
      results.push({
        key,
        kind: 'rules',
        id,
        title,
        sourcePath: full,
        alreadyInTarget: hasExisting('rules', id),
        rawContent: normalizedLines.join('\n'),
      });
    }
  }

  // 2. Skills
  for (const dir of paths.skillsDirs) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const skillDir = join(dir, entry.name);
      const skillFile = join(skillDir, 'SKILL.md');
      if (!existsSync(skillFile)) continue;
      const id = entry.name.toLowerCase();
      const key = `skills:${id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const raw = readFileSync(skillFile, 'utf8');
      const fm = parseMarkdownFrontmatter(raw);
      const title = fm.ok && typeof fm.value.data['name'] === 'string' ? fm.value.data['name'] : id;
      const extraFiles = collectExtraFiles(skillDir);
      results.push({
        key,
        kind: 'skills',
        id,
        title,
        sourcePath: skillFile,
        alreadyInTarget: hasExisting('skills', id),
        rawContent: raw,
        ...(extraFiles.length > 0 ? { extraFiles } : {}),
      });
    }
  }

  // 3. MCP
  if (existsSync(paths.mcpFile)) {
    try {
      const parsed = JSON.parse(readFileSync(paths.mcpFile, 'utf8')) as {
        mcpServers?: Record<string, unknown>;
      };
      const servers = parsed?.mcpServers && typeof parsed.mcpServers === 'object' ? parsed.mcpServers : {};
      for (const [rawId, cfg] of Object.entries(servers)) {
        if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) continue;
        const id = rawId.toLowerCase();
        const key = `mcp:${id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        results.push({
          key,
          kind: 'mcp',
          id,
          title: rawId,
          sourcePath: paths.mcpFile,
          alreadyInTarget: hasExisting('mcp', id),
          rawContent: `${JSON.stringify(cfg, null, 2)}\n`,
        });
      }
    } catch {
      // ignore invalid JSON
    }
  }

  return results;
}
