import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ResolvedAssetItem } from '@nan-studio/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { applyCliAssetSync, inspectCliAssetSync, previewCliAssetSync, scanCliAssets } from './cli-sync.js';

const tempDirs: string[] = [];
function makeTmpDir(prefix: string): string {
  const dir = join(tmpdir(), `${prefix}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
  }
});

describe('cli-sync 4-CLI asset adapter (T2)', () => {
  it('inspects, previews diffs, applies, and scans back rules, directory skills, and mcp across all 4 external CLIs', () => {
    const wsRoot = makeTmpDir('nan-cli-sync-ws');
    const fakeHome = makeTmpDir('nan-cli-sync-home');

    const assets: ResolvedAssetItem[] = [
      {
        id: 'repo-style',
        kind: 'rules',
        layer: 'workspace',
        content: '# 规则\n\n禁止 any。',
        sha256: 'abc',
        meta: { name: 'TS 规范', description: '严格类型', globs: 'src/**/*.ts', alwaysApply: false },
      },
      {
        id: 'release-check',
        kind: 'skills',
        layer: 'workspace',
        content: '# 发版检查',
        rawContent: '---\nname: release-check\ndescription: 发版前校验\n---\n# 发版检查\n',
        sha256: 'def',
        extraFiles: [{ relPath: 'scripts/check.mjs', content: 'console.log("ok");\n' }],
      },
      {
        id: 'context7',
        kind: 'mcp',
        layer: 'workspace',
        content: '{}',
        sha256: 'ghi',
        meta: { url: 'https://mcp.context7.com/mcp', headers: { Authorization: `Bearer $${'{env:C7}'}` } },
      },
      {
        id: 'ignored-prompt',
        kind: 'prompts',
        layer: 'workspace',
        content: 'should never sync to cli',
        sha256: 'jkl',
      },
    ];

    const initial = inspectCliAssetSync(assets, 'workspace', wsRoot, fakeHome);
    expect(initial).toHaveLength(4);
    expect(initial.every((s) => s.totalCount === 3 && s.state === 'missing')).toBe(true);

    const preview = previewCliAssetSync(
      assets,
      ['agy', 'cursor', 'codebuddy', 'codex'],
      'workspace',
      wsRoot,
      fakeHome,
    );
    expect(preview.files.length).toBeGreaterThanOrEqual(12);
    expect(preview.files.some((f) => f.path.includes('.cursor/rules/repo-style.mdc'))).toBe(true);
    expect(preview.files.some((f) => f.path.includes('.agent/mcp_config.json'))).toBe(true);
    expect(preview.files.some((f) => f.path.includes('.codex/skills/release-check/scripts/check.mjs'))).toBe(
      true,
    );

    const applied = applyCliAssetSync(
      assets,
      ['agy', 'cursor', 'codebuddy', 'codex'],
      'workspace',
      wsRoot,
      fakeHome,
    );
    expect(applied.writtenPaths.length).toBeGreaterThanOrEqual(12);
    expect(applied.statuses.every((s) => s.state === 'synced' && s.syncedCount === 3)).toBe(true);
    expect(existsSync(join(wsRoot, '.cursor', 'rules', 'repo-style.mdc'))).toBe(true);
    expect(
      readFileSync(join(wsRoot, '.agent', 'skills', 'release-check', 'scripts', 'check.mjs'), 'utf8'),
    ).toContain('console.log');

    const scannedCursor = scanCliAssets('cursor', 'workspace', wsRoot, assets, fakeHome);
    expect(scannedCursor.map((d) => d.key).sort()).toEqual([
      'mcp:context7',
      'rules:repo-style',
      'skills:release-check',
    ]);
    expect(scannedCursor.every((d) => d.alreadyInTarget)).toBe(true);
    const skillFound = scannedCursor.find((d) => d.id === 'release-check');
    expect(skillFound?.extraFiles?.[0]?.relPath).toBe('scripts/check.mjs');
  });

  it('[WS-A05] keeps the user MCP file: merges in place, and writes nothing when it cannot be parsed', () => {
    const wsRoot = makeTmpDir('nan-cli-sync-keep');
    const fakeHome = makeTmpDir('nan-cli-sync-keep-home');
    const file = join(wsRoot, '.cursor', 'mcp.json');
    mkdirSync(join(wsRoot, '.cursor'), { recursive: true });
    const item: ResolvedAssetItem = {
      id: 'added',
      kind: 'mcp',
      layer: 'workspace',
      content: '{}',
      sha256: 'x',
      meta: { url: 'https://example.com/mcp' },
    };
    const sync = () => applyCliAssetSync([item], ['codex', 'cursor'], 'workspace', wsRoot, fakeHome);

    const broken = '{ "mcpServers": { "mine": { "command": "x" }, } ';
    writeFileSync(file, broken);
    expect(sync).toThrow('原文件未改动');
    expect(readFileSync(file, 'utf8')).toBe(broken);
    expect(existsSync(join(wsRoot, '.codex', 'mcp.json'))).toBe(false);

    writeFileSync(file, '\uFEFF{\n  // my note\n  "mcpServers": { "mine": { "command": "x" } }\n}\n');
    sync();
    const merged = readFileSync(file, 'utf8');
    expect(merged).toContain('// my note');
    expect(merged).toContain('"mine"');
    expect(merged).toContain('https://example.com/mcp');
    expect(sync().writtenPaths).toEqual([]);
  });
});
