import type {
  AgentCatalogEntry,
  AgentId,
  ConfigLayer,
  EngineId,
  PermissionMode,
  WorkspaceId,
} from '@nan-studio/protocol';

export type AgentSourceFilter = 'effective' | ConfigLayer;
export type DetailTab = 'basic' | 'persona' | 'assets';
export type MobilePane = 'list' | 'detail';

export interface AgentSelectionKey {
  readonly id: string;
  readonly layer: ConfigLayer;
}

export interface AgentMountedAssets {
  readonly rules: readonly string[];
  readonly skills: readonly string[];
  readonly mcp: readonly string[];
  readonly prompts: readonly string[];
}

export interface AgentDraft {
  readonly name: string;
  readonly description: string;
  readonly layer: 'global' | 'workspace';
  readonly engine: EngineId;
  readonly model: string;
  readonly permission: PermissionMode;
  readonly persona: string;
  readonly requiredLocks: readonly string[];
  readonly assets: AgentMountedAssets;
}

export type DetailMode =
  | { readonly kind: 'empty' }
  | { readonly kind: 'view'; readonly tab: DetailTab }
  | {
      readonly kind: 'edit';
      readonly tab: DetailTab;
      readonly baseline: AgentDraft;
      readonly draft: AgentDraft;
      readonly sourceAgent: AgentCatalogEntry;
      readonly sourceWorkspaceId: string;
      readonly sourceEtag: string;
      readonly sourceLayer: ConfigLayer;
      readonly agentId: string;
    };

export interface ChatLaunchDraft {
  readonly modelConfig?: import('@nan-studio/protocol').ModelConfig;
  readonly open: boolean;
  readonly workspaceId: string;
  readonly engine: EngineId | '';
  readonly model: string;
}

export type ChatLaunchIntent =
  | {
      readonly kind: 'default';
      readonly workspaceId: WorkspaceId;
      readonly agentId: AgentId;
    }
  | {
      readonly kind: 'temporary';
      readonly workspaceId: WorkspaceId;
      readonly agentId: AgentId;
      readonly engine?: EngineId;
      readonly modelConfig?: import('@nan-studio/protocol').ModelConfig;
      readonly model?: string;
    };

export interface AgentWorkbenchState {
  readonly sourceFilter: AgentSourceFilter;
  readonly query: string;
  readonly selected: AgentSelectionKey | null;
  readonly detailMode: DetailMode;
  readonly lineageOpen: boolean;
  readonly tempLaunch: ChatLaunchDraft;
  readonly selectedAssetKey: string | null;
  readonly mobilePane: MobilePane;
}

export const INITIAL_TEMP_LAUNCH: ChatLaunchDraft = {
  open: false,
  workspaceId: '',
  engine: '',
  model: '',
};

export function selectionKeyString(sel: AgentSelectionKey | null): string | null {
  return sel ? `${sel.layer}:${sel.id}` : null;
}

export function createBlankAgentDraft(hasActiveWorkspace: boolean): AgentDraft {
  return {
    name: '',
    description: '',
    layer: hasActiveWorkspace ? 'workspace' : 'global',
    engine: 'codex',
    model: '',
    permission: 'read_only',
    persona: '请基于工作区 {{workspace.path}} 协助我完成以下任务：\n\n{{input}}',
    requiredLocks: [],
    assets: { rules: [], skills: [], mcp: [], prompts: [] },
  };
}

export function createDraftFromAgent(agent: AgentCatalogEntry, hasActiveWorkspace: boolean): AgentDraft {
  const targetLayer: 'global' | 'workspace' =
    agent.layer === 'workspace' && hasActiveWorkspace
      ? 'workspace'
      : hasActiveWorkspace
        ? 'workspace'
        : 'global';
  return {
    name: agent.config?.name ?? agent.id,
    description: agent.config?.description ?? '',
    layer: targetLayer,
    engine: agent.config?.engine ?? 'codex',
    model: agent.config?.rawModel ?? '',
    permission: agent.config?.permission.mode ?? 'read_only',
    persona: agent.config?.persona ?? '',
    requiredLocks: [...(agent.config?.requiredLocks ?? [])],
    assets: {
      rules: [...(agent.config?.assets?.rules ?? [])],
      skills: [...(agent.config?.assets?.skills ?? [])],
      mcp: [...(agent.config?.assets?.mcp ?? [])],
      prompts: [...(agent.config?.assets?.prompts ?? [])],
    },
  };
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function isAgentDraftDirty(baseline: AgentDraft, draft: AgentDraft): boolean {
  return (
    baseline.name !== draft.name ||
    baseline.description !== draft.description ||
    baseline.layer !== draft.layer ||
    baseline.engine !== draft.engine ||
    baseline.model !== draft.model ||
    baseline.permission !== draft.permission ||
    baseline.persona !== draft.persona ||
    !sameStringArray(baseline.requiredLocks, draft.requiredLocks) ||
    !sameStringArray(baseline.assets.rules, draft.assets.rules) ||
    !sameStringArray(baseline.assets.skills, draft.assets.skills) ||
    !sameStringArray(baseline.assets.mcp, draft.assets.mcp) ||
    !sameStringArray(baseline.assets.prompts, draft.assets.prompts)
  );
}

export function isDetailModeDirty(mode: DetailMode): boolean {
  return mode.kind === 'edit' && isAgentDraftDirty(mode.baseline, mode.draft);
}

export function filterWorkbenchAgents(
  agents: readonly AgentCatalogEntry[],
  query: string,
): readonly AgentCatalogEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return agents;
  return agents.filter((a) =>
    [
      a.id,
      a.config?.name ?? '',
      a.config?.engine ?? '',
      a.config?.description ?? '',
      a.config?.model,
      ...(a.config?.modelProfiles?.profiles.map((p) => [p.name, p.engine, p.modelConfig.model].join(' ')) ??
        []),
    ]
      .join(' ')
      .toLowerCase()
      .includes(q),
  );
}

export function resolveSelectedAgent(
  filteredAgents: readonly AgentCatalogEntry[],
  selected: AgentSelectionKey | null,
): AgentCatalogEntry | null {
  if (filteredAgents.length === 0) return null;
  if (selected) {
    const exact = filteredAgents.find((a) => a.id === selected.id && a.layer === selected.layer);
    if (exact) return exact;
    const byId = filteredAgents.find((a) => a.id === selected.id);
    if (byId) return byId;
  }
  return filteredAgents[0] ?? null;
}

export function buildChatLaunchIntent(opts: {
  readonly mode: 'default' | 'temporary';
  readonly workspaceId: WorkspaceId;
  readonly agentId: AgentId;
  readonly tempLaunch: ChatLaunchDraft;
}): ChatLaunchIntent {
  if (opts.mode === 'default') {
    return {
      kind: 'default',
      workspaceId: opts.workspaceId,
      agentId: opts.agentId,
    };
  }
  return {
    kind: 'temporary',
    workspaceId: opts.workspaceId,
    agentId: opts.agentId,
    ...(opts.tempLaunch.engine ? { engine: opts.tempLaunch.engine } : {}),
    ...(opts.tempLaunch.modelConfig ? { modelConfig: opts.tempLaunch.modelConfig } : {}),
    ...(opts.tempLaunch.model.trim() ? { model: opts.tempLaunch.model.trim() } : {}),
  };
}

export function createInitialWorkbenchState(initialAgent: AgentCatalogEntry | null): AgentWorkbenchState {
  return {
    sourceFilter: 'effective',
    query: '',
    selected: initialAgent ? { id: initialAgent.id, layer: initialAgent.layer } : null,
    detailMode: initialAgent ? { kind: 'view', tab: 'basic' } : { kind: 'empty' },
    lineageOpen: false,
    tempLaunch: INITIAL_TEMP_LAUNCH,
    selectedAssetKey: null,
    mobilePane: 'list',
  };
}

export type AgentWorkbenchAction =
  | { readonly type: 'set_source_filter'; readonly sourceFilter: AgentSourceFilter }
  | { readonly type: 'set_query'; readonly query: string }
  | {
      readonly type: 'sync_selection';
      readonly resolved: AgentCatalogEntry | null;
    }
  | {
      readonly type: 'select_agent';
      readonly agent: AgentCatalogEntry;
      readonly mobilePane?: MobilePane;
    }
  | { readonly type: 'set_detail_tab'; readonly tab: DetailTab }
  | {
      readonly type: 'enter_edit';
      readonly agent: AgentCatalogEntry;
      readonly hasActiveWorkspace: boolean;
      readonly sourceWorkspaceId: string;
    }
  | { readonly type: 'update_draft'; readonly patch: Partial<AgentDraft> }
  | { readonly type: 'cancel_edit' }
  | {
      readonly type: 'saved_edit';
      readonly savedId: string;
      readonly savedLayer: ConfigLayer;
    }
  | { readonly type: 'toggle_lineage'; readonly open?: boolean }
  | { readonly type: 'toggle_temp_launch'; readonly open?: boolean }
  | { readonly type: 'set_temp_workspace'; readonly workspaceId: string }
  | { readonly type: 'set_temp_engine'; readonly engine: EngineId | '' }
  | { readonly type: 'set_temp_config'; readonly value: import('@nan-studio/protocol').ModelConfig }
  | { readonly type: 'set_temp_model'; readonly model: string }
  | { readonly type: 'select_asset_key'; readonly key: string | null }
  | { readonly type: 'set_mobile_pane'; readonly pane: MobilePane };

export function agentWorkbenchReducer(
  state: AgentWorkbenchState,
  action: AgentWorkbenchAction,
): AgentWorkbenchState {
  switch (action.type) {
    case 'set_source_filter':
      return { ...state, sourceFilter: action.sourceFilter };
    case 'set_query':
      return { ...state, query: action.query };
    case 'sync_selection': {
      // Never clobber an active edit draft on background config snapshot reloads.
      if (state.detailMode.kind === 'edit') {
        return state;
      }
      const nextKey: AgentSelectionKey | null = action.resolved
        ? { id: action.resolved.id, layer: action.resolved.layer }
        : null;
      const changed = selectionKeyString(nextKey) !== selectionKeyString(state.selected);
      const nextMode: DetailMode = nextKey
        ? state.detailMode.kind === 'view'
          ? state.detailMode
          : { kind: 'view', tab: 'basic' }
        : { kind: 'empty' };
      if (!changed && nextMode.kind === state.detailMode.kind) {
        return state;
      }
      return {
        ...state,
        selected: nextKey,
        detailMode: nextMode,
        ...(changed
          ? {
              lineageOpen: false,
              tempLaunch: INITIAL_TEMP_LAUNCH,
              selectedAssetKey: null,
            }
          : {}),
      };
    }
    case 'select_agent': {
      const nextKey: AgentSelectionKey = { id: action.agent.id, layer: action.agent.layer };
      const changed = selectionKeyString(nextKey) !== selectionKeyString(state.selected);
      const currentTab: DetailTab =
        state.detailMode.kind === 'view' || state.detailMode.kind === 'edit' ? state.detailMode.tab : 'basic';
      return {
        ...state,
        selected: nextKey,
        detailMode: { kind: 'view', tab: currentTab },
        ...(changed
          ? {
              lineageOpen: false,
              tempLaunch: INITIAL_TEMP_LAUNCH,
              selectedAssetKey: null,
            }
          : {}),
        ...(action.mobilePane ? { mobilePane: action.mobilePane } : {}),
      };
    }
    case 'set_detail_tab': {
      if (state.detailMode.kind === 'view') {
        return { ...state, detailMode: { kind: 'view', tab: action.tab } };
      }
      if (state.detailMode.kind === 'edit') {
        return { ...state, detailMode: { ...state.detailMode, tab: action.tab } };
      }
      return state;
    }
    case 'enter_edit': {
      const draft = createDraftFromAgent(action.agent, action.hasActiveWorkspace);
      const tab: DetailTab =
        state.detailMode.kind === 'view' || state.detailMode.kind === 'edit' ? state.detailMode.tab : 'basic';
      return {
        ...state,
        selected: { id: action.agent.id, layer: action.agent.layer },
        detailMode: {
          kind: 'edit',
          tab,
          baseline: draft,
          draft,
          sourceAgent: action.agent,
          sourceWorkspaceId: action.sourceWorkspaceId,
          sourceEtag: action.agent.etag,
          sourceLayer: action.agent.layer,
          agentId: action.agent.id,
        },
        tempLaunch: INITIAL_TEMP_LAUNCH,
      };
    }
    case 'update_draft': {
      if (state.detailMode.kind !== 'edit') return state;
      const prevDraft = state.detailMode.draft;
      const engineChanged = action.patch.engine !== undefined && action.patch.engine !== prevDraft.engine;
      const nextDraft: AgentDraft = {
        ...prevDraft,
        ...action.patch,
        ...(engineChanged && action.patch.model === undefined ? { model: '' } : {}),
      };
      return {
        ...state,
        detailMode: {
          ...state.detailMode,
          draft: nextDraft,
        },
      };
    }
    case 'cancel_edit': {
      if (state.detailMode.kind !== 'edit') return state;
      return {
        ...state,
        detailMode: { kind: 'view', tab: state.detailMode.tab },
      };
    }
    case 'saved_edit': {
      const tab: DetailTab =
        state.detailMode.kind === 'edit' || state.detailMode.kind === 'view' ? state.detailMode.tab : 'basic';
      const switchToEffective =
        state.sourceFilter !== 'effective' && state.sourceFilter !== action.savedLayer;
      return {
        ...state,
        ...(switchToEffective ? { sourceFilter: 'effective', query: '' } : {}),
        selected: { id: action.savedId, layer: action.savedLayer },
        detailMode: { kind: 'view', tab },
        lineageOpen: false,
      };
    }
    case 'toggle_lineage':
      return {
        ...state,
        lineageOpen: action.open !== undefined ? action.open : !state.lineageOpen,
      };
    case 'toggle_temp_launch': {
      const open = action.open !== undefined ? action.open : !state.tempLaunch.open;
      return {
        ...state,
        tempLaunch: { ...state.tempLaunch, open },
      };
    }
    case 'set_temp_workspace':
      return {
        ...state,
        tempLaunch: {
          ...state.tempLaunch,
          workspaceId: action.workspaceId,
          ...(action.workspaceId !== state.tempLaunch.workspaceId ? { model: '', modelConfig: {} } : {}),
        },
      };
    case 'set_temp_engine':
      return {
        ...state,
        tempLaunch: {
          ...state.tempLaunch,
          engine: action.engine,
          model: '',
          modelConfig: {},
        },
      };
    case 'set_temp_config':
      return {
        ...state,
        tempLaunch: { ...state.tempLaunch, model: action.value.model ?? '', modelConfig: action.value },
      };
    case 'set_temp_model':
      return {
        ...state,
        tempLaunch: {
          ...state.tempLaunch,
          model: action.model,
          modelConfig: action.model ? { model: action.model } : {},
        },
      };
    case 'select_asset_key':
      return { ...state, selectedAssetKey: action.key };
    case 'set_mobile_pane':
      return { ...state, mobilePane: action.pane };
  }
}
