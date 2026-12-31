import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  buildModelCatalog,
  evolveRun,
  initialRunState,
  makeStreamId,
  resolveModelConfig,
  runDecider,
} from '@nan-studio/core';
import type { EngineDriver, EngineRegistry, TurnRequest } from '@nan-studio/engine';
import {
  asAgentId,
  asAgentRef,
  asEventId,
  asNodeId,
  asRunId,
  asTurnId,
  asWorkId,
  asWorkspaceId,
  BUILTIN_THEMES,
  CONFIG_IF_MATCH_ABSENT,
  type IdKind,
  type IdOf,
  PROTOCOL_VERSION,
  STUDIO_GUIDE_AGENT_ID,
} from '@nan-studio/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { expandAgentPersona, prepareAssetsForExternalCli } from '../assets/prompts/prompt-assembler.js';
import {
  EMBEDDED_BUILTIN_AGENTS,
  EMBEDDED_BUILTIN_ASSETS,
  upgradeAssistantTree,
} from '../config/builtin-defaults.js';
import {
  computeEngineDefaultsMap,
  DEFAULT_ENGINE_CAPABILITIES,
  loadConfigSnapshot,
  parseAgentMarkdown,
  resolveAssetsForAgent,
  resolveModelForEngine,
  SnapshotCompileEnvReader,
  snapshotToCompileEnv,
} from '../config/loader.js';
import { ConfigManager } from '../config/watcher.js';
import { DefaultNodeRunner } from '../engines/node-runner.js';
import { CURRENT_CONFIG_SCHEMA, migrateConfigInMemory } from './migrate/index.js';

const tempDirs: string[] = [];
function makeHome(): string {
  const dir = join(tmpdir(), `nan-rt-cfg-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(join(dir, 'config', 'agents'), { recursive: true });
  mkdirSync(join(dir, 'runtime'), { recursive: true });
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
  }
});

describe('config, builtin parity & assets (T2)', () => {
  it('[PLAN-C01] resolves same-id agents by workspace and invalidates scoped snapshots on reload', () => {
    const home = makeHome();
    const nan = asWorkspaceId('nan');
    const farm = asWorkspaceId('farm');
    const workspaces = [nan, farm].map((id) => ({
      id,
      title: id,
      rootPath: join(home, id),
      configMode: 'repo',
      isolation: 'serial',
    }));
    writeFileSync(
      join(home, 'config', 'workspaces.json'),
      JSON.stringify({ schemaVersion: 1, activeWorkspaceId: farm, workspaces }),
    );
    const writeAgent = (id: string, name: string) => {
      const dir = join(home, id, '.ns', 'agents');
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'reviewer.md'),
        `---\nschemaVersion: 1\nname: ${name}\nengine: agy\n---\n${name}\n`,
      );
    };
    writeAgent(nan, 'NaN Reviewer');
    writeAgent(farm, 'Farm Reviewer');
    const mgr = new ConfigManager({ homeDir: home, runtimeDir: join(home, 'runtime'), channel: 'test' });
    const reader = new SnapshotCompileEnvReader((id) => mgr.getSnapshot(id));
    const before = mgr.getSnapshot();
    expect(reader.getAgent('reviewer', nan)?.name).toBe('NaN Reviewer');
    expect(reader.getAgent('reviewer')?.name).toBe('Farm Reviewer');
    expect(mgr.getSnapshot()).toBe(before);
    const scoped = mgr.getSnapshot(nan);
    expect(mgr.getSnapshot(nan)).toBe(scoped);
    writeAgent(nan, 'NaN Updated');
    mgr.reload();
    expect(reader.getAgent('reviewer', nan)?.name).toBe('NaN Updated');
    expect(reader.getAgent('reviewer', farm)?.name).toBe('Farm Reviewer');
    expect(mgr.getSnapshot().activeWorkspaceId).toBe(farm);
  });
  it('[WS-A01] upgrades only newly introduced prompt blocks and keeps intentional removals', () => {
    const base = {
      id: 'assistant',
      schemaVersion: 1 as const,
      baseBuiltinVersion: 5,
      baseBuiltinIds: ['plan.example', 'plan.flow-policy'],
      nodes: [{ kind: 'inline' as const, id: 'plan.branch', title: '自定义', text: '自定义分支规则' }],
    };
    const upgraded = upgradeAssistantTree(base, new Map());
    expect(upgraded.nodes[0]).toEqual(base.nodes[0]);
    const ids = upgraded.nodes.map((n) => n.id);
    expect(ids).not.toContain('plan.example');
    expect(ids).not.toContain('plan.flow-policy');
    expect(ids).not.toContain('plan.repair');
    expect(ids).toContain('plan.materials');
    expect(upgradeAssistantTree(upgraded, new Map())).toEqual(upgraded);
  });
  it('keeps embedded builtin studio-guide agent and assets byte-for-byte identical to resources/builtin', () => {
    expect(Object.keys(EMBEDDED_BUILTIN_AGENTS)).toEqual([STUDIO_GUIDE_AGENT_ID]);
    const builtinDir = resolve(import.meta.dirname, '../../resources/builtin');
    for (const [id, content] of Object.entries(EMBEDDED_BUILTIN_AGENTS)) {
      const disk = readFileSync(join(builtinDir, 'agents', `${id}.md`), 'utf8').replace(/\r\n/g, '\n');
      expect(disk).toBe(content);
    }
    for (const [id, content] of Object.entries(EMBEDDED_BUILTIN_ASSETS.prompts)) {
      const disk = readFileSync(join(builtinDir, 'assets', 'prompts', `${id}.md`), 'utf8').replace(
        /\r\n/g,
        '\n',
      );
      expect(disk).toBe(content);
    }
  });

  it('preserves --- in Markdown body (AC-C1), resolves 3-tier override (AC-C2, C10), shadow-on-existence (AC-C4), and @alias (AC-C8)', () => {
    const home = makeHome();
    const wsRoot = join(home, 'repo');
    mkdirSync(join(wsRoot, '.ns', 'agents'), { recursive: true });
    mkdirSync(join(wsRoot, '.ns', 'prompt-trees'), { recursive: true });

    writeFileSync(
      join(home, 'config', 'settings.json'),
      JSON.stringify({
        schemaVersion: 1,
        engines: { codex: { aliases: { fast: 'gpt-5-codex-mini' } } },
        channels: [],
      }),
    );
    writeFileSync(
      join(home, 'config', 'workspaces.json'),
      JSON.stringify({
        schemaVersion: 1,
        workspaces: [{ id: 'ws1', title: 'Repo', rootPath: wsRoot, configMode: 'repo', isolation: 'serial' }],
      }),
    );

    // Fresh builtin snapshot ships studio-guide builtin agent (following defaultEngine) and builtin assistant prompt tree
    const snap0 = loadConfigSnapshot({
      homeDir: home,
      channel: 'dev',
      generation: 0,
      nowMs: 500,
      activeWorkspaceId: asWorkspaceId('ws1'),
    });
    expect(snap0.agents.map((a) => a.id)).toEqual([STUDIO_GUIDE_AGENT_ID]);
    const guide0 = snap0.agentsById.get(STUDIO_GUIDE_AGENT_ID);
    expect(guide0?.layer).toBe('builtin');
    expect(guide0?.status).toBe('valid');
    expect(guide0?.config?.studioAccess).toEqual([
      'config.write:agents',
      'config.write:flows',
      'config.write:assets',
    ]);
    const expandedGuide = expandAgentPersona(guide0!.config!.persona, snap0, {
      workspaceId: asWorkspaceId('ws1'),
    });
    expect(expandedGuide.ok).toBe(true);
    if (expandedGuide.ok) {
      expect(expandedGuide.value).toContain('严禁直接修改业务功能代码');
      expect(expandedGuide.value).toContain('子规划（Sub Plan）');
      expect(expandedGuide.value).toContain('Repo');
    }
    expect(snap0.promptTreesById.get('assistant')?.layer).toBe('builtin');

    // Global custom agent coder preserving --- inside body
    writeFileSync(
      join(home, 'config', 'agents', 'coder.md'),
      `---\nschemaVersion: 1\nname: GlobalCoder\nengine: codex\nmodel: "@fast"\npermission: auto\n---\nLine 1\n---\nLine 2\n`,
    );

    const snap1 = loadConfigSnapshot({
      homeDir: home,
      channel: 'dev',
      generation: 1,
      nowMs: 1000,
      activeWorkspaceId: asWorkspaceId('ws1'),
    });
    const coder1 = snap1.agentsById.get(asAgentId('coder'));
    expect(coder1?.status).toBe('valid');
    expect(coder1?.config?.layer).toBe('global');
    expect(coder1?.config?.model).toBe('gpt-5-codex-mini');
    expect(coder1?.config?.persona).toContain('Line 1\n---\nLine 2');

    // Workspace broken file shadows global (never falls back to global!)
    writeFileSync(
      join(wsRoot, '.ns', 'agents', 'coder.md'),
      `---\nschemaVersion: 1\nname: WsCoder\nengine: codex\nmodel: "@nope"\n---\nWorkspace body\n`,
    );
    const snap2 = loadConfigSnapshot({
      homeDir: home,
      channel: 'dev',
      generation: 2,
      nowMs: 2000,
      activeWorkspaceId: asWorkspaceId('ws1'),
    });
    const coder2 = snap2.agentsById.get(asAgentId('coder'));
    expect(coder2?.status).toBe('invalid');
    expect(coder2?.layer).toBe('workspace');
    const cEnv = snapshotToCompileEnv(snap2);
    expect(cEnv.agents['coder']?.status).toBe('invalid');
    expect(cEnv.agents['coder']?.errorCode).toBe('MODEL_ALIAS_NOT_FOUND');

    // Deleting workspace + global removes custom agent (leaving only builtin studio-guide, which follows defaultEngine)
    rmSync(join(wsRoot, '.ns', 'agents', 'coder.md'));
    rmSync(join(home, 'config', 'agents', 'coder.md'));
    writeFileSync(
      join(home, 'config', 'settings.json'),
      JSON.stringify({
        schemaVersion: 1,
        defaultEngine: 'agy',
        engines: {},
        channels: [],
      }),
    );
    const snap3 = loadConfigSnapshot({ homeDir: home, channel: 'dev', generation: 3, nowMs: 3000 });
    expect(snap3.agents.map((a) => a.id)).toEqual([STUDIO_GUIDE_AGENT_ID]);
    expect(snap3.agentsById.get(STUDIO_GUIDE_AGENT_ID)?.config?.engine).toBe('agy');
    expect(snap3.agentsById.get(asAgentId('coder'))).toBeUndefined();
  });

  it('degrades broken settings.json cleanly (AC-C6), rejects non-empty channels (AC-X1), and enforces If-Match', () => {
    const home = makeHome();
    writeFileSync(join(home, 'config', 'settings.json'), '{ invalid json');
    const mgr = new ConfigManager({ homeDir: home, runtimeDir: join(home, 'runtime'), channel: 'dev' });
    const snap = mgr.getSnapshot();
    expect(snap.settings.server?.port).toBe(47220);
    expect(snap.diagnostics.some((d) => d.code === 'CONFIG_PARSE_ERROR')).toBe(true);

    // An unreadable file may still hold recoverable settings, so saving over it is refused.
    const overBroken = mgr.putConfig({
      kind: 'settings',
      id: 'settings',
      content: JSON.stringify({ schemaVersion: 1 }),
      ifMatch: snap.settingsEtag,
    });
    expect(overBroken.ok).toBe(false);
    expect(readFileSync(join(home, 'config', 'settings.json'), 'utf8')).toBe('{ invalid json');
    writeFileSync(join(home, 'config', 'settings.json'), '{ "schemaVersion": 1 }');
    mgr.reload();

    // Non-empty channels diagnostic (AC-X1)
    const badPut = mgr.putConfig({
      kind: 'settings',
      id: 'settings',
      content: JSON.stringify({ schemaVersion: 1, channels: [{ id: 'feishu' }] }),
      ifMatch: mgr.getSnapshot().settingsEtag,
    });
    expect(badPut.ok).toBe(true);
    expect(mgr.getSnapshot().diagnostics.some((d) => d.code === 'CONFIG_FEATURE_UNAVAILABLE')).toBe(true);

    // Stale If-Match rejected
    const stale = mgr.putConfig({
      kind: 'settings',
      id: 'settings',
      content: JSON.stringify({ schemaVersion: 1, channels: [] }),
      ifMatch: 'wrong-etag',
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error.code).toBe('CONFIG_CONFLICT');
  });

  it('never saves over an unreadable registry, reads files with a BOM, and rejects ids that leave the config directory', () => {
    const home = makeHome();
    const file = join(home, 'config', 'workspaces.json');
    const valid = JSON.stringify({
      schemaVersion: 1,
      workspaces: [{ id: 'ws1', title: 'Repo', rootPath: home, isolation: 'none' }],
    });
    writeFileSync(file, `\uFEFF${valid}`);
    const mgr = new ConfigManager({ homeDir: home, runtimeDir: join(home, 'runtime'), channel: 'test' });
    expect(mgr.getSnapshot().workspaces.map((w) => w.id)).toEqual(['ws1']);

    const broken = valid.replace(/\]\}$/, ',]}');
    writeFileSync(file, broken);
    mgr.reload();
    const empty = JSON.stringify({ schemaVersion: 1, workspaces: [] });
    for (const ifMatch of ['*', mgr.getSnapshot().workspacesEtag]) {
      const res = mgr.putConfig({ kind: 'workspaces', id: 'workspaces', content: empty, ifMatch });
      expect(res.ok).toBe(false);
    }
    expect(readFileSync(file, 'utf8')).toBe(broken);

    const skill = join(home, 'config', 'assets', 'skills', 'keep', 'SKILL.md');
    mkdirSync(join(home, 'config', 'assets', 'skills', 'keep'), { recursive: true });
    writeFileSync(skill, '# keep\n');
    for (const target of [
      { kind: 'flows', id: '../workspaces' },
      { kind: 'agents', id: '../../server' },
      { kind: 'work-types', id: '..\\workspaces' },
      { kind: 'assets', id: 'skills/.' },
      { kind: 'assets', id: 'skills/.md' },
    ] as const) {
      expect(mgr.deleteConfig({ ...target, ifMatch: '*', layer: 'global' }).ok).toBe(false);
      expect(mgr.putConfig({ ...target, content: '{}', ifMatch: '*', layer: 'global' }).ok).toBe(false);
    }
    expect(existsSync(file)).toBe(true);
    expect(existsSync(skill)).toBe(true);
  });

  it('[WS-C02] [WS-A01] distinguishes absent target precondition from unconditional writes across concurrent create and delete', () => {
    const home = makeHome();
    const wsRoot = join(home, 'repo');
    mkdirSync(join(wsRoot, '.ns', 'prompt-trees'), { recursive: true });
    writeFileSync(
      join(home, 'config', 'workspaces.json'),
      JSON.stringify({
        schemaVersion: 1,
        activeWorkspaceId: 'ws1',
        workspaces: [{ id: 'ws1', title: 'Repo', rootPath: wsRoot, configMode: 'repo', isolation: 'serial' }],
      }),
    );
    const mgr = new ConfigManager({ homeDir: home, runtimeDir: join(home, 'runtime'), channel: 'dev' });

    const treeDoc = (title: string) =>
      JSON.stringify({
        schemaVersion: 1,
        id: 'assistant',
        baseBuiltinVersion: 5,
        baseBuiltinIds: ['plan.branch'],
        nodes: [{ kind: 'inline', id: 'plan.branch', title, text: title }],
      });

    // Global override does not exist yet (only builtin exists).
    const firstGlobal = mgr.putConfig({
      kind: 'prompt-trees',
      id: 'assistant',
      content: treeDoc('全局首建'),
      ifMatch: CONFIG_IF_MATCH_ABSENT,
    });
    expect(firstGlobal.ok).toBe(true);
    const globalEtag = firstGlobal.ok ? firstGlobal.value.etag : '';

    // Workspace override is still absent; omitting layer defaults to global and must see globalEtag (not workspace/builtin).
    const concurrentGlobal = mgr.putConfig({
      kind: 'prompt-trees',
      id: 'assistant',
      content: treeDoc('并发覆盖'),
      ifMatch: CONFIG_IF_MATCH_ABSENT,
    });
    expect(concurrentGlobal.ok).toBe(false);
    if (!concurrentGlobal.ok) {
      expect(concurrentGlobal.error.code).toBe('CONFIG_CONFLICT');
      expect(concurrentGlobal.error.details).toMatchObject({ expectedEtag: globalEtag });
    }

    // Creating workspace override with CONFIG_IF_MATCH_ABSENT succeeds because workspace layer is absent.
    const firstWs = mgr.putConfig({
      kind: 'prompt-trees',
      id: 'assistant',
      layer: 'workspace',
      content: treeDoc('工作区首建'),
      ifMatch: CONFIG_IF_MATCH_ABSENT,
    });
    expect(firstWs.ok).toBe(true);
    const wsEtag = firstWs.ok ? firstWs.value.etag : '';

    // Concurrent create on workspace fails with CONFIG_CONFLICT and reports actual etag.
    const concurrentWs = mgr.putConfig({
      kind: 'prompt-trees',
      id: 'assistant',
      layer: 'workspace',
      content: treeDoc('工作区并发'),
      ifMatch: CONFIG_IF_MATCH_ABSENT,
    });
    expect(concurrentWs.ok).toBe(false);
    if (!concurrentWs.ok) {
      expect(concurrentWs.error.code).toBe('CONFIG_CONFLICT');
      expect(concurrentWs.error.details).toMatchObject({ expectedEtag: wsEtag });
    }

    // Delete workspace override with matching etag succeeds.
    const delWs = mgr.deleteConfig({
      kind: 'prompt-trees',
      id: 'assistant',
      layer: 'workspace',
      ifMatch: wsEtag,
    });
    expect(delWs.ok).toBe(true);

    // Subsequent stale save after concurrent delete must fail with CONFIG_CONFLICT.
    const stalePutAfterDel = mgr.putConfig({
      kind: 'prompt-trees',
      id: 'assistant',
      layer: 'workspace',
      content: treeDoc('删除后旧写入'),
      ifMatch: wsEtag,
    });
    expect(stalePutAfterDel.ok).toBe(false);
    if (!stalePutAfterDel.ok) {
      expect(stalePutAfterDel.error.code).toBe('CONFIG_CONFLICT');
      expect(stalePutAfterDel.error.details).toMatchObject({ expectedEtag: CONFIG_IF_MATCH_ABSENT });
    }

    // Subsequent stale delete after concurrent delete must also fail with CONFIG_CONFLICT.
    const staleDelAfterDel = mgr.deleteConfig({
      kind: 'prompt-trees',
      id: 'assistant',
      layer: 'workspace',
      ifMatch: wsEtag,
    });
    expect(staleDelAfterDel.ok).toBe(false);
    if (!staleDelAfterDel.ok) {
      expect(staleDelAfterDel.error.code).toBe('CONFIG_CONFLICT');
      expect(staleDelAfterDel.error.details).toMatchObject({ expectedEtag: CONFIG_IF_MATCH_ABSENT });
    }

    // Deleting an already-absent target with CONFIG_IF_MATCH_ABSENT is a no-op ok.
    const absentDel = mgr.deleteConfig({
      kind: 'prompt-trees',
      id: 'assistant',
      layer: 'workspace',
      ifMatch: CONFIG_IF_MATCH_ABSENT,
    });
    expect(absentDel.ok).toBe(true);

    // Explicit '*' remains unconditional for CLI / internal compatibility.
    const unconditional = mgr.putConfig({
      kind: 'prompt-trees',
      id: 'assistant',
      layer: 'global',
      content: treeDoc('无条件覆盖'),
      ifMatch: '*',
    });
    expect(unconditional.ok).toBe(true);
  });

  it('returns ASSETS_SYNC_FAILED on malformed MCP (AC-A3) and keeps MCP credentials out of the worktree', () => {
    const home = makeHome();
    const leftover = join(home, '.ns', 'synced-assets', 'mcp.json');
    mkdirSync(join(home, '.ns', 'synced-assets'), { recursive: true });
    writeFileSync(leftover, '{"mcpServers":{"old":{"env":{"KEY":"secret"}}}}');
    const mcp = {
      id: 'ok',
      kind: 'mcp',
      layer: 'global',
      content: '',
      sha256: '',
      meta: { command: 'x', env: { KEY: 'secret' } },
    } as const;
    const good = { digest: '', prompts: [], rules: [], skills: [], mcp: [mcp] };
    expect(prepareAssetsForExternalCli(good, home).ok).toBe(true);
    expect(existsSync(leftover)).toBe(false);

    mkdirSync(join(home, 'config', 'assets', 'mcp'), { recursive: true });
    writeFileSync(join(home, 'config', 'assets', 'mcp', 'bad.json'), JSON.stringify({ env: {} }));
    writeFileSync(
      join(home, 'config', 'agents', 'mydev.md'),
      `---\nschemaVersion: 1\nname: MyDev\nengine: codex\nassets:\n  mcp:\n    - bad\n---\nHello\n`,
    );
    const snap = loadConfigSnapshot({ homeDir: home, channel: 'dev', generation: 1, nowMs: 1000 });
    const ag = snap.agentsById.get(asAgentId('mydev'))?.config;
    const resolved = resolveAssetsForAgent(snap, ag);
    const res = prepareAssetsForExternalCli(resolved, home);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('ASSETS_SYNC_FAILED');
    expect(existsSync(join(home, 'config', 'assets', 'mcp', 'bad.json'))).toBe(true);
  });

  it('enforces 3-level model resolution order, single-hop aliases, and fallback to literal "default"', () => {
    const home = makeHome();
    writeFileSync(
      join(home, 'config', 'agents', 'coder.md'),
      `---\nschemaVersion: 1\nname: Coder\nengine: codex\npermission: auto\n---\nWrite clean TypeScript.\n`,
    );
    // Empty settings -> omitted model falls back to literal "default"
    const emptySnap = loadConfigSnapshot({ homeDir: home, channel: 'dev', generation: 1, nowMs: 1000 });
    const emptyCoder = emptySnap.agentsById.get(asAgentId('coder'));
    expect(emptyCoder?.status).toBe('valid');
    expect(emptyCoder?.config?.model).toBe('default');
    expect(emptyCoder?.config?.modelSource).toBe('fallback_default');
    expect(emptySnap.engineDefaults?.codex.resolvedDefaultModel).toBe('default');
    expect(emptySnap.engineDefaults?.codex.source).toBe('fallback_default');

    // Global defaultModel acts as fallback only when engine default and explicit model are absent
    const globalFallbackSettings = {
      schemaVersion: 1,
      defaultModel: 'global-fallback-model',
      engines: {
        codex: {
          defaultModel: '@fast',
          aliases: {
            fast: 'gpt-5-codex-mini',
            chain: '@fast',
          },
        },
      },
      channels: [],
    };
    writeFileSync(join(home, 'config', 'settings.json'), JSON.stringify(globalFallbackSettings));

    const snap = loadConfigSnapshot({ homeDir: home, channel: 'dev', generation: 2, nowMs: 2000 });
    const coder = snap.agentsById.get(asAgentId('coder'));
    expect(coder?.status).toBe('valid');
    expect(coder?.config?.model).toBe('gpt-5-codex-mini');
    expect(coder?.config?.modelSource).toBe('engine_default');
    expect(coder?.config?.modelAlias).toBe('fast');

    // Engine with no defaultModel uses global fallback, while codex uses its own defaultModel
    const defaultsMap = computeEngineDefaultsMap(snap.settings);
    expect(defaultsMap.codex.resolvedDefaultModel).toBe('gpt-5-codex-mini');
    expect(defaultsMap.codex.aliasName).toBe('fast');
    expect(defaultsMap.agy.resolvedDefaultModel).toBe('global-fallback-model');
    expect(defaultsMap.agy.source).toBe('global_default');

    // Explicit overrides engine default and global default
    const explicitRes = resolveModelForEngine({
      engine: 'codex',
      explicitModel: 'o4-high',
      settings: snap.settings,
    });
    expect(explicitRes.ok).toBe(true);
    if (explicitRes.ok) {
      expect(explicitRes.resolved).toBe('o4-high');
      expect(explicitRes.source).toBe('explicit');
    }

    // Single-hop rejection (@chain -> @fast)
    const chainRes = resolveModelForEngine({
      engine: 'codex',
      explicitModel: '@chain',
      settings: snap.settings,
    });
    expect(chainRes.ok).toBe(false);
    if (!chainRes.ok) expect(chainRes.error.code).toBe('MODEL_ALIAS_INVALID');

    // Missing alias fails explicitly (never falls back to default)
    const missingRes = resolveModelForEngine({
      engine: 'codex',
      explicitModel: '@missing',
      settings: snap.settings,
    });
    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) expect(missingRes.error.code).toBe('MODEL_ALIAS_NOT_FOUND');

    // Legacy alias: prefix rejected
    const legacyRes = resolveModelForEngine({
      engine: 'codex',
      explicitModel: 'alias:fast',
      settings: snap.settings,
    });
    expect(legacyRes.ok).toBe(false);
    if (!legacyRes.ok) expect(legacyRes.error.code).toBe('CONFIG_LEGACY_FORMAT');
  });

  it('loads builtin work-types and supports 3-layer workspace overrides in .ns/work-types', () => {
    const home = makeHome();
    const wsRoot = join(tmpdir(), `nan-wt-ws-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
    tempDirs.push(wsRoot);
    mkdirSync(join(wsRoot, '.ns', 'work-types'), { recursive: true });
    writeFileSync(
      join(wsRoot, '.ns', 'work-types', 'code-feature.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'code-feature',
        name: '工作区定制研发流',
        description: 'Workspace override',
        defaultSettings: {
          isolation: 'shared',
          lockPolicy: 'strict',
          requiredLocks: ['custom-lock'],
        },
      }),
    );
    writeFileSync(
      join(home, 'config', 'workspaces.json'),
      JSON.stringify({
        schemaVersion: 1,
        activeWorkspaceId: 'ws-wt',
        workspaces: [
          {
            id: asWorkspaceId('ws-wt'),
            title: 'WT WS',
            rootPath: wsRoot,
            configMode: 'repo',
            isolation: 'worktree',
          },
        ],
      }),
    );

    const snap = loadConfigSnapshot({ homeDir: home, channel: 'dev', generation: 1, nowMs: 1000 });
    expect(snap.workTypes.length).toBeGreaterThanOrEqual(4);
    const overridden = snap.workTypesById.get('code-feature');
    expect(overridden?.status).toBe('valid');
    expect(overridden?.layer).toBe('workspace');
    expect(overridden?.config?.name).toBe('工作区定制研发流');
    expect(overridden?.config?.defaultSettings.isolation).toBe('shared');
    expect(overridden?.config?.defaultSettings.requiredLocks).toEqual(['custom-lock']);
    expect(snap.workTypesById.get('research')?.layer).toBe('builtin');
  });

  it('loads builtin/global/external themes, validates writes, and watches external theme file', async () => {
    const home = makeHome();
    const extDir = join(tmpdir(), `nan-ext-theme-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
    mkdirSync(extDir, { recursive: true });
    tempDirs.push(extDir);

    // 1. Builtins loaded by default
    const snap1 = loadConfigSnapshot({ homeDir: home, channel: 'dev', generation: 1, nowMs: 1000 });
    expect(snap1.themes?.length).toBeGreaterThanOrEqual(3);
    expect(snap1.themesById.get('graphite-amber')?.layer).toBe('builtin');

    // 2. Global theme file overrides & adds
    const customTheme = structuredClone(BUILTIN_THEMES[0]!);
    const customJson = JSON.stringify({
      ...customTheme,
      id: 'my-custom',
      name: 'My Custom',
    });
    const mgr = new ConfigManager({ homeDir: home, runtimeDir: join(home, 'runtime'), channel: 'dev' });
    const putOk = mgr.putConfig({ kind: 'themes', id: 'my-custom', content: customJson });
    expect(putOk.ok).toBe(true);
    expect(mgr.getSnapshot().themesById.get('my-custom')?.layer).toBe('global');

    // Reject path traversal & invalid theme payload
    const badId = mgr.putConfig({ kind: 'themes', id: '../evil', content: customJson });
    expect(badId.ok).toBe(false);
    const badPayload = mgr.putConfig({
      kind: 'themes',
      id: 'bad-theme',
      content: JSON.stringify({
        ...customTheme,
        id: 'bad-theme',
        colors: { ...customTheme.colors, accent: 'url(x)' },
      }),
    });
    expect(badPayload.ok).toBe(false);

    // ETag conflict & delete
    if (putOk.ok) {
      const conflictDel = mgr.deleteConfig({ kind: 'themes', id: 'my-custom', ifMatch: 'wrong-etag' });
      expect(conflictDel.ok).toBe(false);
      const okDel = mgr.deleteConfig({ kind: 'themes', id: 'my-custom', ifMatch: putOk.value.etag });
      expect(okDel.ok).toBe(true);
      expect(mgr.getSnapshot().themesById.get('my-custom')).toBeUndefined();
    }

    // 3. External theme path binding + hot watch + diagnostic on missing file
    const extPath = join(extDir, 'ext-theme.json');
    writeFileSync(extPath, JSON.stringify({ ...customTheme, id: 'ext-one', name: 'External One' }));
    const settingsEtag = mgr.getSnapshot().settingsEtag;
    const setRes = mgr.putConfig({
      kind: 'settings',
      id: 'settings',
      ifMatch: settingsEtag,
      content: JSON.stringify({
        schemaVersion: 1,
        engines: {},
        channels: [],
        theme: { mode: 'external', externalPath: extPath },
      }),
    });
    expect(setRes.ok).toBe(true);
    expect(mgr.getSnapshot().externalTheme?.status).toBe('valid');
    expect(mgr.getSnapshot().externalTheme?.config?.name).toBe('External One');

    // Watch external theme file changes
    let themeReloaded = false;
    const unsub = mgr.subscribe((n) => {
      if (n.kind === 'themes') themeReloaded = true;
    });
    mgr.startWatching();
    try {
      writeFileSync(extPath, JSON.stringify({ ...customTheme, id: 'ext-one', name: 'External Two' }));
      await new Promise((r) => setTimeout(r, 600));
      expect(themeReloaded).toBe(true);
      expect(mgr.getSnapshot().externalTheme?.config?.name).toBe('External Two');
    } finally {
      unsub();
      mgr.stopWatching();
    }

    // 4. Env override + missing file produces diagnostic without crashing
    const prevEnv = process.env['NAN_STUDIO_THEME_FILE'];
    process.env['NAN_STUDIO_THEME_FILE'] = join(extDir, 'does-not-exist.json');
    try {
      const envSnap = loadConfigSnapshot({ homeDir: home, channel: 'dev', generation: 5, nowMs: 5000 });
      expect(envSnap.themeEnvOverridePath).toBe(process.env['NAN_STUDIO_THEME_FILE']);
      expect(envSnap.externalTheme?.status).toBe('invalid');
      expect(envSnap.diagnostics.some((d) => d.kind === 'themes' && d.code === 'CONFIG_UNREADABLE')).toBe(
        true,
      );
    } finally {
      if (prevEnv === undefined) {
        delete process.env['NAN_STUDIO_THEME_FILE'];
      } else {
        process.env['NAN_STUDIO_THEME_FILE'] = prevEnv;
      }
    }
  });

  it('tracks agentLayers/assetLayers/overridesLayers, directory skills, layer-scoped put/delete, and expands persona capsules', () => {
    const home = makeHome();
    const wsRoot = join(home, 'ws-assets');
    mkdirSync(join(wsRoot, '.ns', 'agents'), { recursive: true });
    writeFileSync(
      join(home, 'config', 'workspaces.json'),
      JSON.stringify({
        schemaVersion: 1,
        activeWorkspaceId: 'ws1',
        workspaces: [{ id: 'ws1', title: 'WS', rootPath: wsRoot, configMode: 'repo', isolation: 'serial' }],
      }),
    );

    const mgr = new ConfigManager({
      homeDir: home,
      runtimeDir: join(home, 'runtime'),
      channel: 'dev',
      activeWorkspaceId: asWorkspaceId('ws1'),
    });

    // Global overrides builtin rule, workspace overrides global rule
    const gRule = mgr.putConfig({
      kind: 'assets',
      id: 'rules/engineering-safety',
      layer: 'global',
      ifMatch: '*',
      content: '---\nschemaVersion: 1\nname: GlobalSafety\n---\nGlobal rule body\n',
    });
    expect(gRule.ok).toBe(true);

    const wRule = mgr.putConfig({
      kind: 'assets',
      id: 'rules/engineering-safety',
      layer: 'workspace',
      ifMatch: '*',
      content: '---\nschemaVersion: 1\nname: WsSafety\n---\nWorkspace rule body\n',
    });
    expect(wRule.ok).toBe(true);

    // Directory-based skill + extra file
    const skMain = mgr.putConfig({
      kind: 'assets',
      id: 'skills/release-check',
      layer: 'workspace',
      ifMatch: '*',
      content: '---\nname: release-check\ndescription: 校验技能\n---\n# 步骤\n1. 跑脚本\n',
    });
    expect(skMain.ok).toBe(true);
    const skScript = mgr.putConfig({
      kind: 'assets',
      id: 'skills/release-check/scripts/run.mjs',
      layer: 'workspace',
      ifMatch: '*',
      content: 'console.log("run");\n',
    });
    expect(skScript.ok).toBe(true);

    // Prompt with slots + Agent referencing it via capsule
    const prPut = mgr.putConfig({
      kind: 'assets',
      id: 'prompts/review-tpl',
      layer: 'workspace',
      ifMatch: '*',
      content: '---\nname: 审查模板\n---\n请作为 {{:角色}} 审查 {{:模块}}。\n',
    });
    expect(prPut.ok).toBe(true);

    const snap = mgr.getSnapshot();
    const mergedSafety = snap.assets.find((a) => a.kind === 'rules' && a.id === 'engineering-safety');
    expect(mergedSafety?.layer).toBe('workspace');
    expect(mergedSafety?.overridesLayers).toEqual(['global', 'builtin']);
    expect(snap.assetLayers?.global.some((a) => a.id === 'engineering-safety')).toBe(true);
    expect(snap.assetLayers?.builtin.some((a) => a.id === 'engineering-safety')).toBe(true);

    const mergedSkill = snap.assets.find((a) => a.kind === 'skills' && a.id === 'release-check');
    expect(mergedSkill?.extraFiles).toEqual([
      { relPath: 'scripts/run.mjs', content: 'console.log("run");\n', etag: expect.any(String) },
    ]);

    // Binary attachments survive a round trip, and files that are too large are reported, not dropped.
    const skillFile = (rel: string) =>
      ({ kind: 'assets', id: `skills/release-check/${rel}`, layer: 'workspace' }) as const;
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe]);
    const savedPng = mgr.putConfig({
      ...skillFile('logo.png'),
      content: png.toString('base64'),
      encoding: 'base64',
    });
    expect(savedPng.ok).toBe(true);
    const skillDir = join(wsRoot, '.ns', 'assets', 'skills', 'release-check');
    expect(readFileSync(join(skillDir, 'logo.png')).equals(png)).toBe(true);
    writeFileSync(join(skillDir, 'big.bin'), Buffer.alloc(129 * 1024));
    mgr.reload();
    const extras = mgr.getSnapshot().assets.find((a) => a.id === 'release-check')?.extraFiles;
    expect(extras?.find((f) => f.relPath === 'logo.png')).toMatchObject({
      encoding: 'base64',
      content: png.toString('base64'),
    });
    expect(extras?.find((f) => f.relPath === 'big.bin')).toMatchObject({ skipped: 'too_large', content: '' });
    // Each attachment has its own version check.
    const stale = { ...skillFile('logo.png'), content: 'x', ifMatch: 'stale' };
    expect(mgr.putConfig(stale).ok).toBe(false);
    expect(
      mgr.putConfig({ ...skillFile('run2.mjs'), content: 'x', ifMatch: CONFIG_IF_MATCH_ABSENT }).ok,
    ).toBe(true);
    expect(
      mgr.putConfig({ ...skillFile('run2.mjs'), content: 'y', ifMatch: CONFIG_IF_MATCH_ABSENT }).ok,
    ).toBe(false);

    const expanded = expandAgentPersona(
      '工作区：{{workspace.path}}\n{{prompt:review-tpl | ["架构师", "config"]}}',
      snap,
      { cwd: wsRoot },
    );
    expect(expanded).toEqual({
      ok: true,
      value: `工作区：${wsRoot}\n请作为 架构师 审查 config。\n`,
    });

    // Layer-scoped delete removes workspace override and falls back to global
    if (wRule.ok) {
      const delWs = mgr.deleteConfig({
        kind: 'assets',
        id: 'rules/engineering-safety',
        layer: 'workspace',
        ifMatch: wRule.value.etag,
      });
      expect(delWs.ok).toBe(true);
      const afterDel = mgr
        .getSnapshot()
        .assets.find((a) => a.kind === 'rules' && a.id === 'engineering-safety');
      expect(afterDel?.layer).toBe('global');
      expect(afterDel?.overridesLayers).toEqual(['builtin']);
    }

    // Delete directory skill removes whole folder
    const delSkill = mgr.deleteConfig({
      kind: 'assets',
      id: 'skills/release-check',
      layer: 'workspace',
      ifMatch: '*',
    });
    expect(delSkill.ok).toBe(true);
    expect(existsSync(join(wsRoot, '.ns', 'assets', 'skills', 'release-check'))).toBe(false);
  });

  it('supports 3-layer assistant prompt-trees override (builtin -> global -> workspace) and layer delete fallback', () => {
    const home = makeHome();
    const wsRoot = join(home, 'repo-pt');
    mkdirSync(join(wsRoot, '.ns'), { recursive: true });
    writeFileSync(
      join(home, 'config', 'workspaces.json'),
      JSON.stringify({
        schemaVersion: 1,
        activeWorkspaceId: 'ws-pt',
        workspaces: [
          { id: 'ws-pt', title: 'PT Repo', rootPath: wsRoot, configMode: 'repo', isolation: 'serial' },
        ],
      }),
    );

    const mgr = new ConfigManager({ homeDir: home, runtimeDir: join(home, 'runtime'), channel: 'dev' });
    expect(mgr.getSnapshot().promptTreesById.get('assistant')?.layer).toBe('builtin');

    const globalTree = {
      schemaVersion: 1,
      id: 'assistant',
      baseBuiltinVersion: 2,
      nodes: [{ id: 'g.inline', kind: 'inline', title: 'Global Note', text: 'GLOBAL_TREE_RULE' }],
    };
    const putGlobal = mgr.putConfig({
      kind: 'prompt-trees',
      id: 'assistant',
      layer: 'global',
      ifMatch: '*',
      content: JSON.stringify(globalTree),
    });
    expect(putGlobal.ok).toBe(true);
    expect(mgr.getSnapshot().promptTreesById.get('assistant')?.layer).toBe('global');

    const wsTree = {
      schemaVersion: 1,
      id: 'assistant',
      baseBuiltinVersion: 2,
      nodes: [
        { id: 'w.inline', kind: 'inline', title: 'WS Note', text: 'WS_TREE_RULE' },
        {
          id: 'base.case-topology',
          title: '旧拓扑',
          kind: 'asset',
          assetKey: 'orchestrator-case-topology',
          enabled: false,
        },
      ],
    };
    const putWs = mgr.putConfig({
      kind: 'prompt-trees',
      id: 'assistant',
      layer: 'workspace',
      ifMatch: '*',
      content: JSON.stringify(wsTree),
    });
    expect(putWs.ok).toBe(true);
    const snapWs = mgr.getSnapshot();
    expect(snapWs.promptTreesById.get('assistant')?.layer).toBe('workspace');
    const upgraded = snapWs.promptTreesById.get('assistant')!;
    expect(upgraded.config?.nodes.map((n) => n.id)).toEqual(
      expect.arrayContaining([
        'w.inline',
        'plan.branch',
        'plan.materials',
        'plan.selection',
        'plan.root-protocol',
        'slot.plan-context',
      ]),
    );
    expect(upgraded.rawJson).not.toContain('plan.branch');
    expect(upgraded.config?.nodes.filter((n) => n.id === 'plan.branch')).toMatchObject([{ enabled: false }]);
    expect(upgraded.config?.nodes.some((n) => n.id === 'base.case-topology')).toBe(false);
    expect(snapWs.promptTreesById.get('assistant')?.overridesLayers).toEqual(['global', 'builtin']);

    // Delete workspace falls back to global; delete global falls back to builtin
    const delWs = mgr.deleteConfig({
      kind: 'prompt-trees',
      id: 'assistant',
      layer: 'workspace',
      ifMatch: '*',
    });
    expect(delWs.ok).toBe(true);
    expect(mgr.getSnapshot().promptTreesById.get('assistant')?.layer).toBe('global');

    const delGlobal = mgr.deleteConfig({
      kind: 'prompt-trees',
      id: 'assistant',
      layer: 'global',
      ifMatch: '*',
    });
    expect(delGlobal.ok).toBe(true);
    expect(mgr.getSnapshot().promptTreesById.get('assistant')?.layer).toBe('builtin');
  });

  it('enforces Sub Plan compile save gate (AC-F1, AC-F2, AC-F7) and live validateConfigContent', () => {
    const home = makeHome();
    const wsRoot = join(home, 'repo-flow');
    mkdirSync(join(wsRoot, '.ns'), { recursive: true });
    writeFileSync(
      join(home, 'config', 'workspaces.json'),
      JSON.stringify({
        schemaVersion: 1,
        activeWorkspaceId: 'ws-flow',
        workspaces: [
          { id: 'ws-flow', title: 'Flow Repo', rootPath: wsRoot, configMode: 'repo', isolation: 'serial' },
        ],
      }),
    );

    const mgr = new ConfigManager({ homeDir: home, runtimeDir: join(home, 'runtime'), channel: 'dev' });
    // No builtin flow templates seeded
    expect(mgr.getSnapshot().flows.length).toBe(0);

    // 1. Forbidden branch node in lite profile -> CONFIG_INVALID, NOT written to disk (AC-F2)
    const badLite = JSON.stringify({
      schemaVersion: 1,
      id: 'bad-lite',
      name: 'Bad Lite',
      profile: 'lite',
      nodes: [
        { id: 's', kind: 'start', name: 'Start' },
        { id: 'b', kind: 'branch', name: 'Branch', condition: 'true' },
        { id: 'e', kind: 'end', name: 'End' },
      ],
      edges: [
        { from: 's', to: 'b' },
        { from: 'b', to: 'e', exit: 'true' },
      ],
    });
    const badRes = mgr.putConfig({
      kind: 'flows',
      id: 'bad-lite',
      layer: 'workspace',
      ifMatch: '*',
      content: badLite,
    });
    expect(badRes.ok).toBe(false);
    if (!badRes.ok) {
      expect(badRes.error.code).toBe('CONFIG_INVALID');
    }
    expect(existsSync(join(wsRoot, '.ns', 'flows', 'bad-lite.json'))).toBe(false);

    // Live validateConfigContent returns PROFILE_FEATURE_FORBIDDEN
    const liveDiags = mgr.validateConfigContent('flows', badLite);
    expect(liveDiags.some((d) => d.code === 'PROFILE_FEATURE_FORBIDDEN')).toBe(true);

    // 2. Valid Sub Plan succeeds without sidecar (AC-F1)
    const goodLite = JSON.stringify({
      schemaVersion: 1,
      id: 'bugfix-lite',
      name: 'Bugfix Lite',
      profile: 'lite',
      description: 'Investigate and fix',
      nodes: [
        { id: 'start', kind: 'start', name: 'Start' },
        { id: 't1', kind: 'task', name: 'Fix', executor: { kind: 'simulated' }, delivery: true },
        { id: 'g1', kind: 'gate', name: 'Review', gate: { form: 'both' } },
        { id: 'end', kind: 'end', name: 'End' },
      ],
      edges: [
        { id: 'e1', from: 'start', to: 't1' },
        { id: 'e2', from: 't1', to: 'g1' },
        { id: 'e3', from: 'g1', to: 'end', exit: 'approve' },
        { id: 'e4', from: 'g1', to: 't1', back: { kind: 'reject' } },
      ],
    });
    const goodRes = mgr.putConfig({
      kind: 'flows',
      id: 'bugfix-lite',
      layer: 'workspace',
      ifMatch: '*',
      content: goodLite,
    });
    expect(goodRes.ok).toBe(true);
    expect(mgr.getSnapshot().flowsById.get('bugfix-lite')?.status).toBe('valid');
    expect(mgr.getSnapshot().flowsById.get('bugfix-lite')?.name).toBe('Bugfix Lite');
    expect(mgr.getSnapshot().flowsById.get('bugfix-lite')?.nodeCount).toBe(2);

    // 3. Canvas sidecar with dangling ref produces warning only; flow stays valid (AC-F7)
    const sidecarRes = mgr.putConfig({
      kind: 'flows',
      id: 'bugfix-lite.canvas',
      layer: 'workspace',
      ifMatch: '*',
      content: JSON.stringify({
        schemaVersion: 1,
        flowId: 'bugfix-lite',
        nodes: { t1: { x: 100, y: 80 }, deleted_node: { x: 200, y: 80 } },
      }),
    });
    expect(sidecarRes.ok).toBe(true);
    const entry = mgr.getSnapshot().flowsById.get('bugfix-lite');
    expect(entry?.status).toBe('valid');
    expect(entry?.diagnostics.some((d) => d.code === 'CANVAS_DANGLING_REF' && d.severity === 'warning')).toBe(
      true,
    );
  });
});

it('[WS-C04] [CHAT-A08] loads workspace agents, persists manual profile switches and rejects broken aliases', () => {
  const home = makeHome();
  const manager = new ConfigManager({ homeDir: home, runtimeDir: join(home, 'runtime'), channel: 'test' });
  const agents = resolve(import.meta.dirname, '../../../../.ns/agents');
  const files = readdirSync(agents).filter((f) => f.endsWith('.md'));
  expect(files.sort()).toEqual(
    [
      'ns-code-reviewer',
      'ns-dev',
      'ns-product-chat',
      'ns-regression',
      'release-preparer',
      'studio-guide',
    ].map((id) => id + '.md'),
  );
  for (const file of files) {
    const entry = parseAgentMarkdown(
      file.slice(0, -3),
      readFileSync(join(agents, file), 'utf8'),
      'workspace',
      manager.getSnapshot().settings,
      { homeDir: home, channel: 'test', generation: 1, nowMs: 1 },
    );
    const modelProfiles = entry.config?.modelProfiles;
    const active = modelProfiles?.profiles.find((p) => p.id === modelProfiles.activeProfileId);
    expect(active, JSON.stringify(entry.diagnostics)).toBeDefined();
    expect(active?.modelConfig.model).toBe(entry.config?.rawModel);
  }
  expect(
    manager.putConfig({
      kind: 'settings',
      id: 'settings',
      content: JSON.stringify({ defaultModel: 'a', defaultModelConfig: { model: 'b' } }),
    }),
  ).toMatchObject({ ok: false, error: { code: 'CONFIG_CONFLICT' } });
  const first = { id: 'first', name: '主用', engine: 'codex', modelConfig: { model: 'gpt-6.3-astra' } };
  const second = {
    id: 'second',
    name: '验证',
    engine: 'agy',
    modelConfig: { model: 'gemini-4-neon-medium' },
  };
  const save = (activeProfileId: string, model: string) =>
    manager.putConfig({
      kind: 'agents',
      id: 'sample',
      content:
        '---\nschemaVersion: 1\nname: sample\nengine: codex\nmodel: old\nmodelProfiles: ' +
        JSON.stringify({ activeProfileId, profiles: [first, { ...second, modelConfig: { model } }] }) +
        '\n---\nPersona\n',
    });
  expect(
    manager.putConfig({
      kind: 'agents',
      id: 'sample',
      content:
        '---\nschemaVersion: 1\nname: sample\nengine: codex\nmodel: old\ntimeouts: {idleSec: 123, hardSec: 456}\n---\nPersona\n',
    }).ok,
  ).toBe(true);
  expect(save('first', second.modelConfig.model).ok).toBe(true);
  expect(save('second', second.modelConfig.model).ok).toBe(true);
  const current = () => manager.getSnapshot().agentsById.get(asAgentId('sample'))?.config;
  expect(current()).toMatchObject({
    engine: 'agy',
    timeouts: { idleSec: 123, hardSec: 456 },
    rawModel: second.modelConfig.model,
    modelProfiles: { activeProfileId: 'second' },
  });
  expect(readFileSync(join(home, 'config', 'agents', 'sample.md'), 'utf8')).toContain('engine: agy');
  expect(save('first', '@missing')).toMatchObject({ ok: false, error: { code: 'MODEL_ALIAS_NOT_FOUND' } });
  expect(save('missing', second.modelConfig.model).ok).toBe(false);
  expect(current()?.modelProfiles?.activeProfileId).toBe('second');
});

it('[CHAT-E07] rejects unsupported parameters before writing settings or an inactive profile', () => {
  const home = makeHome();
  const manager = new ConfigManager({ homeDir: home, runtimeDir: join(home, 'runtime'), channel: 'test' });
  const catalog = buildModelCatalog({
    engine: 'codex',
    source: { kind: 'live', origin: 'dynamic' },
    options: [{ id: 'known', label: 'known', capabilities: { reasoningEfforts: ['low'] } }],
  });
  manager.setModelCatalogProvider((engine) => (engine === 'codex' ? catalog : undefined));
  const modelConfig = { model: 'known', reasoningEffort: 'high' };
  for (const data of [
    { defaultEngine: 'codex', defaultModelConfig: modelConfig },
    { engines: { codex: { defaultModelConfig: modelConfig } } },
    { assistant: { engine: 'codex', modelConfig } },
  ]) {
    expect(
      manager.putConfig({ kind: 'settings', id: 'settings', content: JSON.stringify(data) }),
    ).toMatchObject({ ok: false, error: { code: 'MODEL_PARAMETER_UNSUPPORTED' } });
    expect(existsSync(join(home, 'config', 'settings.json'))).toBe(false);
  }
  const profiles = {
    activeProfileId: 'one',
    profiles: [
      { id: 'one', name: 'one', engine: 'codex', modelConfig: { model: 'legacy' } },
      { id: 'two', name: 'two', engine: 'codex', modelConfig },
    ],
  };
  const save = () =>
    manager.putConfig({
      kind: 'agents',
      id: 'user',
      content: `---\nschemaVersion: 1\nname: user\nmodelProfiles: ${JSON.stringify(profiles)}\n---\nPersona\n`,
    });
  modelConfig.reasoningEffort = 'low';
  expect(save().ok).toBe(true);
  const file = join(home, 'config', 'agents', 'user.md');
  const before = readFileSync(file, 'utf8');
  modelConfig.reasoningEffort = 'high';
  expect(save()).toMatchObject({ ok: false, error: { code: 'MODEL_PARAMETER_UNSUPPORTED' } });
  expect(readFileSync(file, 'utf8')).toBe(before);
});

it('[CHAT-A08] [CHAT-E06] does not materialize inherited timeouts and rejects invalid Cursor variants or external ask permission', () => {
  const home = makeHome();
  const manager = new ConfigManager({ homeDir: home, runtimeDir: join(home, 'runtime'), channel: 'test' });
  const cursorCatalog = buildModelCatalog({
    engine: 'cursor',
    source: { kind: 'live', origin: 'dynamic' },
    options: [
      { id: 'gpt-5.4-high', label: 'GPT-5.4 High' },
      { id: 'gpt-5.4-high-fast', label: 'GPT-5.4 High Fast' },
      { id: 'gpt-5.4-low', label: 'GPT-5.4 Low' },
    ],
  });
  manager.setModelCatalogProvider((engine) => (engine === 'cursor' ? cursorCatalog : undefined));

  const validProfiles = {
    activeProfileId: 'p1',
    profiles: [
      {
        id: 'p1',
        name: '主用',
        engine: 'cursor',
        modelConfig: { model: 'gpt-5.4', reasoningEffort: 'high', fast: 'on' },
      },
    ],
  };
  expect(
    manager.putConfig({
      kind: 'agents',
      id: 'cursor-agent',
      content: `---\nschemaVersion: 1\nname: Cursor 代理\npermission: auto\nmodelProfiles: ${JSON.stringify(validProfiles)}\n---\nPersona\n`,
    }).ok,
  ).toBe(true);
  const file = join(home, 'config', 'agents', 'cursor-agent.md');
  const saved = readFileSync(file, 'utf8');
  expect(saved).not.toContain('timeouts:');

  const badVariantProfiles = {
    activeProfileId: 'p1',
    profiles: [
      {
        id: 'p1',
        name: '主用',
        engine: 'cursor',
        modelConfig: { model: 'gpt-5.4', reasoningEffort: 'low', fast: 'on' },
      },
    ],
  };
  expect(
    manager.putConfig({
      kind: 'agents',
      id: 'cursor-agent',
      content: `---\nschemaVersion: 1\nname: Cursor 代理\npermission: auto\nmodelProfiles: ${JSON.stringify(badVariantProfiles)}\n---\nPersona\n`,
    }),
  ).toMatchObject({ ok: false, error: { code: 'MODEL_VARIANT_NOT_FOUND' } });
  expect(readFileSync(file, 'utf8')).toBe(saved);

  expect(
    manager.putConfig({
      kind: 'agents',
      id: 'cursor-agent',
      content: `---\nschemaVersion: 1\nname: Cursor 代理\npermission: ask\nmodelProfiles: ${JSON.stringify(validProfiles)}\n---\nPersona\n`,
    }),
  ).toMatchObject({ ok: false, error: { code: 'PERMISSION_UNSUPPORTED' } });
  expect(readFileSync(file, 'utf8')).toBe(saved);
});

it('[CHAT-A08] preserves existing session and running work snapshots after profile save/switch while new sessions adopt the new profile', async () => {
  const home = makeHome();
  const manager = new ConfigManager({ homeDir: home, runtimeDir: join(home, 'runtime'), channel: 'test' });
  const agyCatalog = buildModelCatalog({
    engine: 'agy',
    source: { kind: 'live', origin: 'dynamic' },
    options: [
      { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
      { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
    ],
  });
  manager.setModelCatalogProvider((engine) => (engine === 'agy' ? agyCatalog : undefined));

  const first = { id: 'first', name: '主用', engine: 'codex', modelConfig: { model: 'gpt-6.3-astra' } };
  const second = {
    id: 'second',
    name: '切换',
    engine: 'agy',
    modelConfig: { model: 'gemini-4-neon', reasoningEffort: 'medium' },
  };
  const writeProfiles = (activeProfileId: string, secondEffort = 'medium') =>
    manager.putConfig({
      kind: 'agents',
      id: 'sample',
      content:
        '---\nschemaVersion: 1\nname: sample\nengine: codex\ntimeouts: {idleSec: 123, hardSec: 456}\nmodelProfiles: ' +
        JSON.stringify({
          activeProfileId,
          profiles: [
            first,
            { ...second, modelConfig: { model: 'gemini-4-neon', reasoningEffort: secondEffort } },
          ],
        }) +
        '\n---\nPersona\n',
    });
  const resolveActive = () => {
    const snap = manager.getSnapshot();
    const cfg = snap.agentsById.get(asAgentId('sample'))?.config;
    if (!cfg) throw new Error('missing sample agent config');
    const resolved = resolveModelConfig({
      engine: cfg.engine,
      settings: snap.settings,
      ...(cfg.engine === 'agy' ? { catalog: agyCatalog } : {}),
      profile: {
        engine: cfg.engine,
        modelConfig: cfg.modelConfig ?? (cfg.rawModel ? { model: cfg.rawModel } : {}),
      },
    });
    if (!resolved.ok) throw new Error(resolved.error.message);
    return { cfg, resolved: resolved.value };
  };
  const toFrozen = (
    cfg: NonNullable<ReturnType<typeof resolveActive>['cfg']>,
    resolved: ReturnType<typeof resolveActive>['resolved'],
  ) => ({
    id: asAgentId('sample'),
    name: cfg.name,
    layer: cfg.layer,
    engine: cfg.engine,
    model: resolved.target.kind === 'model' ? resolved.target.id : 'default',
    resolvedModelConfig: resolved,
    permission: cfg.permission,
    timeouts: cfg.timeouts,
    personaRef: cfg.personaRef,
    studioAccess: cfg.studioAccess,
  });
  const makeDecideCtx = (nowMs: number, prefix: string) => ({
    nowMs,
    newId: <K extends IdKind>(kind: K): IdOf<K> => `${kind}_${prefix}` as IdOf<K>,
    configGeneration: 1,
  });

  expect(writeProfiles('first').ok).toBe(true);
  const { cfg: beforeConfig, resolved: beforeResolved } = resolveActive();
  expect(beforeResolved).toMatchObject({
    engine: 'codex',
    target: { kind: 'model', id: 'gpt-6.3-astra' },
  });
  const frozenBefore = toFrozen(beforeConfig, beforeResolved);

  // Build existing open session state bound to the initial profile.
  const runId = asRunId('run_existing');
  const existingSession = evolveRun(
    evolveRun(initialRunState, {
      eventId: asEventId('ev_1'),
      seq: 1,
      streamId: makeStreamId('run', runId),
      type: 'run.opened',
      occurredAtMs: 1000,
      payload: {
        runId,
        title: 'Existing session',
        origin: { kind: 'chat', agentId: asAgentId('sample'), workspaceId: asWorkspaceId('ws1') },
        config: {
          engine: 'codex',
          cwd: home,
          model: 'gpt-6.3-astra',
          resolvedModelConfig: beforeResolved,
          capabilities: DEFAULT_ENGINE_CAPABILITIES.codex,
        },
      },
    }),
    {
      eventId: asEventId('ev_2'),
      seq: 2,
      streamId: makeStreamId('run', runId),
      type: 'run.session_bound',
      occurredAtMs: 1001,
      payload: { turnId: asTurnId('t1'), sessionId: 'sess-codex-1' },
    },
  );

  // Switch active profile from codex (first) to agy (second).
  expect(writeProfiles('second', 'medium').ok).toBe(true);
  const { cfg: switchedConfig, resolved: switchedResolved } = resolveActive();
  expect(switchedConfig).toMatchObject({
    engine: 'agy',
    timeouts: { idleSec: 123, hardSec: 456 },
    modelProfiles: { activeProfileId: 'second' },
  });
  expect(switchedResolved).toMatchObject({
    engine: 'agy',
    target: { kind: 'model', id: 'gemini-4-neon-medium' },
    reasoningEffort: 'medium',
  });

  // Existing session keeps original config snapshot and redirects instead of reusing old session.
  expect(existingSession.config.engine).toBe('codex');
  expect(existingSession.config.model).toBe('gpt-6.3-astra');
  expect(existingSession.config.resolvedModelConfig).toEqual(beforeResolved);
  const switchContinue = runDecider.decide(
    existingSession,
    {
      source: 'signal',
      signal: {
        type: 'turn.requested',
        turnId: asTurnId('t2'),
        title: 'Continue',
        origin: { kind: 'chat' },
        runOrigin: existingSession.origin,
        open: {
          engine: 'agy',
          cwd: home,
          model: 'gemini-4-neon-medium',
          resolvedModelConfig: switchedResolved,
          capabilities: DEFAULT_ENGINE_CAPABILITIES.agy,
        },
        model: 'gemini-4-neon-medium',
        permission: { mode: 'auto' },
        inputRef: { sha256: 'in2', size: 4, mime: 'text/plain' },
        mode: 'continue',
        drive: {
          engine: 'agy',
          cwd: home,
          model: 'gemini-4-neon-medium',
          resolvedModelConfig: switchedResolved,
          prompt: 'hello',
          permission: { mode: 'auto' },
          timeouts: { idleMs: 123000, hardMs: 456000 },
          origin: existingSession.origin,
          studioAccess: [],
        },
      },
    },
    makeDecideCtx(2000, '2'),
  );
  expect(switchContinue).toMatchObject({
    ok: true,
    value: [{ type: 'turn.redirected', payload: { reason: 'engine_mismatch' } }],
  });

  // Running work with pre-switch frozenAgent still executes on codex with original model & timeouts.
  const captured: TurnRequest[] = [];
  const makeDriver = (id: 'codex' | 'agy'): EngineDriver => ({
    id,
    probe: async () => ({
      id,
      available: true,
      auth: { status: 'authenticated', detail: 'ok' },
      capabilities: DEFAULT_ENGINE_CAPABILITIES[id],
      models: [],
    }),
    runTurn: async (req) => {
      captured.push(req);
      return {
        kind: 'completed',
        finalText: 'ok',
        transcript: { turnId: req.turnId, parts: [] },
      };
    },
  });
  const drivers = { codex: makeDriver('codex'), agy: makeDriver('agy') };
  const engines: EngineRegistry = {
    get: (id) => (id === 'codex' || id === 'agy' ? drivers[id] : undefined),
    list: async () => [],
  };
  const runner = new DefaultNodeRunner({
    engines,
    compileEnv: new SnapshotCompileEnvReader((id) => manager.getSnapshot(id)),
    promptAssembler: {
      assemble: async () => ({
        prompt: 'run',
        inputRef: { sha256: 'p1', size: 3, mime: 'text/plain' },
      }),
    },
    credentials: { issue: () => ({}), revoke: () => {} },
  });

  const makeNodeInput = (workId: string, turnId: string) => ({
    work: { id: asWorkId(workId), title: 'T', goal: 'G' },
    node: {
      id: asNodeId('n1'),
      name: 'Step',
      attempt: 1,
      cause: 'initial' as const,
      turnId: asTurnId(turnId),
    },
    executor: { kind: 'agent' as const, agentRef: asAgentRef('sample'), prompt: { template: 'run' } },
    inputs: {},
    feedback: [],
  });
  const oldWorkRes = await runner.execute(
    {
      frozenAgent: frozenBefore,
      workId: asWorkId('work_old'),
      nodeId: asNodeId('n1'),
      turnId: asTurnId('t_old'),
      attempt: 1,
      input: makeNodeInput('work_old', 't_old'),
      cwd: home,
    },
    new AbortController().signal,
    { write: () => {} },
  );
  expect(oldWorkRes.kind).toBe('completed');
  expect(captured[0]).toMatchObject({
    model: 'gpt-6.3-astra',
    resolvedModelConfig: { engine: 'codex', target: { kind: 'model', id: 'gpt-6.3-astra' } },
    timeouts: { idleMs: 123000, hardMs: 456000 },
  });

  // New session/work created after switching adopts the new active profile.
  const frozenAfterSwitch = toFrozen(switchedConfig, switchedResolved);
  const newWorkRes = await runner.execute(
    {
      frozenAgent: frozenAfterSwitch,
      workId: asWorkId('work_new'),
      nodeId: asNodeId('n1'),
      turnId: asTurnId('t_new'),
      attempt: 1,
      input: makeNodeInput('work_new', 't_new'),
      cwd: home,
    },
    new AbortController().signal,
    { write: () => {} },
  );
  expect(newWorkRes.kind).toBe('completed');
  expect(captured[1]).toMatchObject({
    model: 'gemini-4-neon-medium',
    resolvedModelConfig: {
      engine: 'agy',
      target: { kind: 'model', id: 'gemini-4-neon-medium' },
      reasoningEffort: 'medium',
    },
    timeouts: { idleMs: 123000, hardMs: 456000 },
  });

  // Saving an edited effort inside the active agy profile redirects an existing agy session with model_mismatch.
  const agyRunId = asRunId('run_agy');
  const agySession = evolveRun(
    evolveRun(initialRunState, {
      eventId: asEventId('ev_a1'),
      seq: 1,
      streamId: makeStreamId('run', agyRunId),
      type: 'run.opened',
      occurredAtMs: 3000,
      payload: {
        runId: agyRunId,
        title: 'AGY session',
        origin: { kind: 'chat', agentId: asAgentId('sample'), workspaceId: asWorkspaceId('ws1') },
        config: {
          engine: 'agy',
          cwd: home,
          model: 'gemini-4-neon-medium',
          resolvedModelConfig: switchedResolved,
          capabilities: DEFAULT_ENGINE_CAPABILITIES.agy,
        },
      },
    }),
    {
      eventId: asEventId('ev_a2'),
      seq: 2,
      streamId: makeStreamId('run', agyRunId),
      type: 'run.session_bound',
      occurredAtMs: 3001,
      payload: { turnId: asTurnId('ta1'), sessionId: 'sess-agy-1' },
    },
  );
  expect(writeProfiles('second', 'high').ok).toBe(true);
  const { resolved: editedResolved } = resolveActive();
  expect(editedResolved).toMatchObject({
    engine: 'agy',
    target: { kind: 'model', id: 'gemini-4-neon-high' },
    reasoningEffort: 'high',
  });
  expect(agySession.config.resolvedModelConfig).toMatchObject({
    target: { kind: 'model', id: 'gemini-4-neon-medium' },
    reasoningEffort: 'medium',
  });
  const saveContinue = runDecider.decide(
    agySession,
    {
      source: 'signal',
      signal: {
        type: 'turn.requested',
        turnId: asTurnId('ta2'),
        title: 'Continue edited',
        origin: { kind: 'chat' },
        runOrigin: agySession.origin,
        open: {
          engine: 'agy',
          cwd: home,
          model: 'gemini-4-neon-high',
          resolvedModelConfig: editedResolved,
          capabilities: DEFAULT_ENGINE_CAPABILITIES.agy,
        },
        model: 'gemini-4-neon-high',
        permission: { mode: 'auto' },
        inputRef: { sha256: 'in3', size: 4, mime: 'text/plain' },
        mode: 'continue',
        drive: {
          engine: 'agy',
          cwd: home,
          model: 'gemini-4-neon-high',
          resolvedModelConfig: editedResolved,
          prompt: 'hello2',
          permission: { mode: 'auto' },
          timeouts: { idleMs: 123000, hardMs: 456000 },
          origin: agySession.origin,
          studioAccess: [],
        },
      },
    },
    makeDecideCtx(4000, '3'),
  );
  expect(saveContinue).toMatchObject({
    ok: true,
    value: [{ type: 'turn.redirected', payload: { reason: 'model_mismatch' } }],
  });
});

it('[WS-C06] keeps release metadata and the runtime in sync, migrating version one only on explicit save', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../../../package.json', import.meta.url), 'utf8'));
  expect(pkg.nanStudio.protocol).toEqual(PROTOCOL_VERSION);
  expect(pkg.nanStudio.configSchema).toEqual(CURRENT_CONFIG_SCHEMA);
  for (const kind of ['settings', 'workspaces', 'work-types', 'flows'] as const) {
    const before = { schemaVersion: 1, custom: 'kept' };
    expect(migrateConfigInMemory(kind, before)).toEqual({
      ok: true,
      data: { ...before, schemaVersion: 2 },
      migratedFrom: 1,
    });
    expect(before.schemaVersion).toBe(1);
  }
  const home = makeHome();
  const path = join(home, 'config', 'settings.json');
  const content = JSON.stringify({ schemaVersion: 1, channels: [] });
  writeFileSync(path, content);
  const manager = new ConfigManager({ homeDir: home, runtimeDir: join(home, 'runtime'), channel: 'test' });
  expect(manager.getSnapshot().settings.schemaVersion).toBe(2);
  expect(readFileSync(path, 'utf8')).toBe(content);
  const save = (text: string) =>
    manager.putConfig({
      kind: 'settings',
      id: 'settings',
      content: text,
      ifMatch: manager.getSnapshot().settingsEtag,
    });
  expect(save(content).ok).toBe(true);
  const saved = readFileSync(path, 'utf8');
  expect(JSON.parse(saved)).toMatchObject({ schemaVersion: 2, channels: [] });
  expect(save('{"schemaVersion":99}').ok).toBe(false);
  expect(readFileSync(path, 'utf8')).toBe(saved);
});
