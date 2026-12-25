import type { AgentCatalogEntry, AgentId, EngineStatus, WorkspaceId } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import {
  getAvailablePermissionModes,
  initialProfiles,
  normalizePermissionForEngine,
  resolvePermissionAfterProfileEngineChange,
} from './AgentEditModal.js';
import {
  agentWorkbenchReducer,
  buildChatLaunchIntent,
  createInitialWorkbenchState,
  filterWorkbenchAgents,
  isDetailModeDirty,
  resolveSelectedAgent,
} from './agentWorkbenchState.js';
import { serializeAgentMarkdown } from './assetFormatters.js';

function makeAgent(
  id: string,
  layer: 'builtin' | 'global' | 'workspace',
  overrides?: Partial<AgentCatalogEntry>,
): AgentCatalogEntry {
  return {
    id,
    layer,
    etag: `etag-${layer}-${id}`,
    status: 'valid',
    diagnostics: [],
    config: {
      schemaVersion: 1,
      name: `Name ${id}`,
      description: `Desc ${id}`,
      engine: 'codex',
      model: 'gpt-5',
      rawModel: 'gpt-5',
      modelSource: 'agent_config',
      permission: { mode: 'read_only' },
      persona: 'Hello {{input}}',
      assets: { rules: ['r1'], skills: [], mcp: [], prompts: [] },
    },
    ...overrides,
  } as AgentCatalogEntry;
}

describe('agentWorkbenchState', () => {
  it('[CHAT-E01] clears temporary engine/model overrides when switching agents or changing search hit', () => {
    const dev = makeAgent('developer', 'workspace');
    const guide = makeAgent('studio-guide', 'builtin');

    let state = createInitialWorkbenchState(dev);
    state = agentWorkbenchReducer(state, { type: 'toggle_temp_launch', open: true });
    state = agentWorkbenchReducer(state, { type: 'set_temp_engine', engine: 'agy' });
    state = agentWorkbenchReducer(state, { type: 'set_temp_model', model: 'gemini-2.5-pro' });
    expect(state.tempLaunch.engine).toBe('agy');
    expect(state.tempLaunch.model).toBe('gemini-2.5-pro');

    // Switching engine clears old model immediately
    state = agentWorkbenchReducer(state, { type: 'set_temp_engine', engine: 'cursor' });
    expect(state.tempLaunch.engine).toBe('cursor');
    expect(state.tempLaunch.model).toBe('');

    // Re-set model, then switch agent via sync_selection (e.g. search hit change)
    state = agentWorkbenchReducer(state, { type: 'set_temp_model', model: 'sonnet-4' });
    state = agentWorkbenchReducer(state, { type: 'sync_selection', resolved: guide });
    expect(state.selected).toEqual({ id: 'studio-guide', layer: 'builtin' });
    expect(state.tempLaunch).toEqual({ open: false, workspaceId: '', engine: '', model: '' });
  });

  it('[CHAT-A05] preserves draft across detail tabs and protects active edit from background reloads', () => {
    const guide = makeAgent('studio-guide', 'builtin');
    const dev = makeAgent('developer', 'workspace');

    let state = createInitialWorkbenchState(guide);
    state = agentWorkbenchReducer(state, {
      type: 'enter_edit',
      agent: guide,
      hasActiveWorkspace: true,
      sourceWorkspaceId: 'ws-1',
    });
    expect(state.detailMode.kind).toBe('edit');
    if (state.detailMode.kind === 'edit') {
      expect(state.detailMode.sourceWorkspaceId).toBe('ws-1');
      expect(state.detailMode.sourceAgent.id).toBe('studio-guide');
    }
    expect(isDetailModeDirty(state.detailMode)).toBe(false);

    // Edit name on basic tab, switch to persona tab, edit persona, switch to assets tab
    state = agentWorkbenchReducer(state, { type: 'update_draft', patch: { name: '自定义向导' } });
    state = agentWorkbenchReducer(state, { type: 'set_detail_tab', tab: 'persona' });
    state = agentWorkbenchReducer(state, {
      type: 'update_draft',
      patch: { persona: 'New persona {{input}}' },
    });
    state = agentWorkbenchReducer(state, { type: 'set_detail_tab', tab: 'assets' });
    expect(isDetailModeDirty(state.detailMode)).toBe(true);

    // Background config sync must not clobber edit draft
    state = agentWorkbenchReducer(state, { type: 'sync_selection', resolved: dev });
    expect(state.detailMode.kind).toBe('edit');
    if (state.detailMode.kind === 'edit') {
      expect(state.detailMode.draft.name).toBe('自定义向导');
      expect(state.detailMode.draft.persona).toBe('New persona {{input}}');
    }

    // Cancel discards draft and returns to view mode on current tab
    state = agentWorkbenchReducer(state, { type: 'cancel_edit' });
    expect(state.detailMode).toEqual({ kind: 'view', tab: 'assets' });
  });

  it('builds default launch intent without engine/model and temporary intent with overrides', () => {
    const wsId = 'ws-1' as WorkspaceId;
    const agentId = 'developer' as AgentId;

    const defaultIntent = buildChatLaunchIntent({
      mode: 'default',
      workspaceId: wsId,
      agentId,
      tempLaunch: { open: false, workspaceId: 'ws-2', engine: 'agy', model: 'gemini' },
    });
    expect(defaultIntent).toEqual({
      kind: 'default',
      workspaceId: wsId,
      agentId,
    });
    expect('engine' in defaultIntent).toBe(false);
    expect('model' in defaultIntent).toBe(false);

    const tempIntent = buildChatLaunchIntent({
      mode: 'temporary',
      workspaceId: 'ws-2' as WorkspaceId,
      agentId,
      tempLaunch: { open: true, workspaceId: 'ws-2', engine: 'agy', model: ' gemini ' },
    });
    expect(tempIntent).toEqual({
      kind: 'temporary',
      workspaceId: 'ws-2',
      agentId,
      engine: 'agy',
      model: 'gemini',
    });
  });

  it('filters agents by query and resolves exact layer+id selection', () => {
    const wsDev = makeAgent('developer', 'workspace');
    const globalDev = makeAgent('developer', 'global');
    const guide = makeAgent('studio-guide', 'builtin');

    expect(filterWorkbenchAgents([wsDev, guide], 'guide').map((a) => a.id)).toEqual(['studio-guide']);
    expect(resolveSelectedAgent([wsDev, globalDev], { id: 'developer', layer: 'global' })?.layer).toBe(
      'global',
    );
    expect(resolveSelectedAgent([], { id: 'developer', layer: 'workspace' })).toBeNull();
  });

  it('clears temporary model when changing target workspace and resets filter after cross-layer save', () => {
    const guide = makeAgent('studio-guide', 'builtin');
    let state = createInitialWorkbenchState(guide);
    state = agentWorkbenchReducer(state, { type: 'set_source_filter', sourceFilter: 'builtin' });
    state = agentWorkbenchReducer(state, { type: 'set_temp_workspace', workspaceId: 'ws-1' });
    state = agentWorkbenchReducer(state, { type: 'set_temp_model', model: 'gpt-5' });
    expect(state.tempLaunch.model).toBe('gpt-5');

    state = agentWorkbenchReducer(state, { type: 'set_temp_workspace', workspaceId: 'ws-2' });
    expect(state.tempLaunch.model).toBe('');

    state = agentWorkbenchReducer(state, {
      type: 'enter_edit',
      agent: guide,
      hasActiveWorkspace: true,
      sourceWorkspaceId: 'ws-1',
    });
    state = agentWorkbenchReducer(state, {
      type: 'saved_edit',
      savedId: 'studio-guide',
      savedLayer: 'workspace',
    });
    expect(state.sourceFilter).toBe('effective');
    expect(state.selected).toEqual({ id: 'studio-guide', layer: 'workspace' });
  });
});

it('temporary structured settings only travel in the temporary intent', () => {
  const agent = makeAgent('developer', 'workspace');
  const config = {
    model: '@fast',
    reasoningEffort: 'high',
    fast: 'off',
    autoCompact: { kind: 'tokens', tokens: 100000 },
  } as const;
  const state = agentWorkbenchReducer(createInitialWorkbenchState(agent), {
    type: 'set_temp_config',
    value: config,
  });
  const opts = {
    agentId: 'developer' as AgentId,
    workspaceId: 'demo' as WorkspaceId,
    tempLaunch: state.tempLaunch,
  };
  expect(buildChatLaunchIntent({ ...opts, mode: 'temporary' })).toMatchObject({
    modelConfig: config,
    model: '@fast',
  });
  expect(buildChatLaunchIntent({ ...opts, mode: 'default' })).not.toHaveProperty('modelConfig');
  expect(
    agentWorkbenchReducer(state, { type: 'set_temp_engine', engine: 'agy' }).tempLaunch.modelConfig,
  ).toEqual({});
  expect(
    agentWorkbenchReducer(state, { type: 'set_temp_workspace', workspaceId: 'another' }).tempLaunch
      .modelConfig,
  ).toEqual({});
});

it('[CHAT-A05] [CHAT-A08] [WS-C04] preserves opaque profile ids, explicit off, and the raw alias in overrides', () => {
  const agent = makeAgent('agent', 'builtin');
  if (!agent.config) throw Error('missing fixture');
  const original = initialProfiles({ ...agent, config: { ...agent.config, rawModel: '@fast' } });
  const plan = original.profiles[0];
  expect(plan.modelConfig.model).toBe('@fast');
  const second = {
    ...plan,
    id: 'second' as typeof plan.id,
    name: '快速',
    engine: 'agy' as const,
    modelConfig: { model: 'neon' },
  };
  const profiles = {
    activeProfileId: second.id,
    profiles: [{ ...plan, modelConfig: { model: '@fast', fast: 'off' } }, second],
  } as const;
  const md = serializeAgentMarkdown({
    schemaVersion: 1,
    name: '测试',
    engine: second.engine,
    model: second.modelConfig.model,
    permission: 'read_only',
    persona: '正文',
    modelProfiles: profiles,
  });
  expect(md).toContain('engine: agy');
  expect(md).toContain('model: "neon"');
  expect(md).toContain(`modelProfiles: ${JSON.stringify(profiles)}`);
  expect(initialProfiles({ ...agent, config: { ...agent.config, modelProfiles: profiles } })).toEqual(
    profiles,
  );
  expect(agent.config.modelProfiles).toBeUndefined();
});

it('[CHAT-A05] [CHAT-A08] filters all profile names and overrides without mutating the original definition', () => {
  const item = makeAgent('developer', 'workspace');
  if (!item.config) throw Error('missing fixture');
  const start = initialProfiles(item);
  const first = start.profiles[0];
  const more = {
    ...first,
    id: 'extra' as typeof first.id,
    name: '性能对比',
    engine: 'cursor' as const,
    modelConfig: { model: '@swift' },
  };
  const candidate = {
    ...item,
    config: {
      ...item.config,
      modelProfiles: { activeProfileId: first.id, profiles: [first, more] as const },
    },
  };
  for (const term of ['性能对比', 'CURSOR', '@swift'])
    expect(filterWorkbenchAgents([candidate], term)).toEqual([candidate]);
  expect(initialProfiles(item).profiles).toHaveLength(1);
});

it('[CHAT-A05] filters permission modes by engine capability and normalizes unsupported mode on switch', () => {
  const externalMeta = {
    id: 'codex',
    capabilities: { permissionModes: ['read_only', 'auto'] },
  } as unknown as EngineStatus;
  const nativeMeta = {
    id: 'native',
    capabilities: { permissionModes: ['read_only', 'ask', 'auto'] },
  } as unknown as EngineStatus;

  expect(getAvailablePermissionModes('codex', externalMeta)).toEqual(['read_only', 'auto']);
  expect(getAvailablePermissionModes('agy')).toEqual(['read_only', 'auto']);
  expect(getAvailablePermissionModes('native', nativeMeta)).toEqual(['read_only', 'ask', 'auto']);
  expect(normalizePermissionForEngine('ask', 'codex', externalMeta)).toBe('read_only');
  expect(normalizePermissionForEngine('auto', 'codex', externalMeta)).toBe('auto');
  expect(normalizePermissionForEngine('ask', 'native', nativeMeta)).toBe('ask');

  // Cross-engine multi-profile: editing non-active profile engine preserves shared permission
  expect(
    resolvePermissionAfterProfileEngineChange({
      perm: 'ask',
      isActiveProfile: false,
      nextEngine: 'codex',
      nextEngineMeta: externalMeta,
    }),
  ).toBe('ask');
  // Switching active profile engine normalizes unsupported shared permission
  expect(
    resolvePermissionAfterProfileEngineChange({
      perm: 'ask',
      isActiveProfile: true,
      nextEngine: 'codex',
      nextEngineMeta: externalMeta,
    }),
  ).toBe('read_only');
});

it('[CHAT-A08] serializeAgentMarkdown does not solidify inherited timeouts into frontmatter', () => {
  const md = serializeAgentMarkdown({
    schemaVersion: 1,
    name: '测试',
    engine: 'codex',
    permission: 'read_only',
    persona: '正文',
  });
  expect(md).not.toContain('timeouts:');
});
