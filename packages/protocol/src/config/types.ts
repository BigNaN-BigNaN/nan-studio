import type { BlobRef } from '../kernel/blob.js';
import type { AgentId, WorkspaceId } from '../kernel/brand.js';
import { asAgentId } from '../kernel/brand.js';
import type { PlanNodeExecutionMode } from '../plan/state.js';
import type { EngineId, ExternalCliEngineId, PermissionMode, PermissionPolicy } from '../run/state.js';
import type { ResourceLockRule, WorkspaceConfig } from '../workspace/config.js';
import type { ThemeCatalogEntry, ThemeSettings } from './theme.js';
import type { PromptTreeCatalogEntry, WorkTypeCatalogEntry } from './work-types.js';

export const ASSISTANT_AGENT_ID: AgentId = asAgentId('__assistant__');
export const STUDIO_GUIDE_AGENT_ID: AgentId = asAgentId('studio-guide');
/** Precondition sentinel asserting the target config layer does not yet exist. */
export const CONFIG_IF_MATCH_ABSENT = '__absent__';

export type ConfigKind =
  | 'settings'
  | 'workspaces'
  | 'agents'
  | 'flows'
  | 'assets'
  | 'work-types'
  | 'themes'
  | 'wishes'
  | 'prompt-trees';
export type ConfigLayer = 'workspace' | 'global' | 'builtin';
export type AssetKindKey = 'prompts' | 'rules' | 'skills' | 'mcp';

export interface AssetExtraFile {
  readonly relPath: string;
  readonly content: string;
  /** Present when the file is not valid UTF-8 text. `content` is then Base64. */
  readonly encoding?: 'base64';
  /** Present when the file exists but was not loaded. `content` is then empty and must not be saved. */
  readonly skipped?: 'too_large' | 'unreadable';
  readonly etag?: string;
}

export type ProviderProtocol = 'openai_compatible' | 'anthropic_compatible';

export interface ProviderProfile {
  readonly id: string;
  readonly protocol: ProviderProtocol;
  readonly baseUrl: string;
  readonly apiKeyEnv?: string;
  readonly models: readonly string[];
}

export interface EngineSettingsEntry {
  readonly defaultModelConfig?: import('./model.js').ModelConfig;
  readonly defaultModel?: string;
  readonly aliases?: Readonly<Record<string, string>>;
  readonly provider?: string;
}

export type AssistMode = 'off' | 'propose' | 'auto';

export interface AssistantSettings {
  readonly name?: string;
  readonly engine?: EngineId;
  readonly modelConfig?: import('./model.js').ModelConfig;
  readonly model?: string;
  readonly permission?: PermissionMode;
  readonly persona?: string;
  readonly studioAccess?: readonly string[];
  readonly branchAssist: AssistMode;
  readonly joinAssist: AssistMode;
}

export type ModelResolutionSource = 'explicit' | 'engine_default' | 'global_default' | 'fallback_default';

export interface ResolvedEngineDefaults {
  readonly rawDefaultModel?: string;
  readonly resolvedDefaultModel: string;
  readonly source: 'engine_default' | 'global_default' | 'fallback_default';
  readonly aliasName?: string;
  readonly aliases: Readonly<Record<string, string>>;
  readonly error?: {
    readonly code: 'CONFIG_LEGACY_FORMAT' | 'MODEL_ALIAS_NOT_FOUND' | 'MODEL_ALIAS_INVALID';
    readonly message: string;
  };
}

export interface SettingsConfig {
  readonly schemaVersion: number;
  readonly defaultEngine?: EngineId;
  readonly defaultModelConfig?: import('./model.js').ModelConfig;
  readonly defaultModel?: string;
  readonly server?: {
    readonly port?: number;
    readonly federatedBind?: string;
    readonly nodeName?: string;
  };
  readonly timeouts: {
    readonly idleSec: number;
    readonly hardSec: number | null;
  };
  readonly engines: Readonly<Record<string, EngineSettingsEntry>>;
  readonly providers?: Readonly<Record<string, ProviderProfile>>;
  readonly assistant?: AssistantSettings;
  readonly logging: {
    readonly streamRetentionDays: number;
    readonly serverRetentionDays: number;
  };
  readonly channels: readonly unknown[];
  readonly theme?: ThemeSettings;
  readonly recoveryLockInitialized?: boolean;
  readonly globalResourceLocks?: readonly ResourceLockRule[];
}

export interface AssetsRef {
  readonly prompts?: readonly string[];
  readonly rules?: readonly string[];
  readonly skills?: readonly string[];
  readonly mcp?: readonly string[];
}

export interface ResolvedAssetItem {
  readonly id: string;
  readonly kind: AssetKindKey;
  readonly layer: ConfigLayer;
  readonly content: string;
  readonly rawContent?: string;
  readonly sha256: string;
  readonly etag?: string;
  readonly overridesLayers?: readonly ConfigLayer[];
  readonly extraFiles?: readonly AssetExtraFile[];
  readonly status?: 'valid' | 'invalid';
  readonly diagnostics?: readonly ConfigDiagnostic[];
  readonly meta?: Readonly<Record<string, unknown>>;
}

export type CliAssetSyncScope = 'workspace' | 'global';

export interface CliAssetEngineStatus {
  readonly engine: ExternalCliEngineId;
  readonly state: 'synced' | 'diff' | 'missing';
  readonly syncedCount: number;
  readonly diffCount: number;
  readonly missingCount: number;
  readonly totalCount: number;
}

export interface CliAssetFileDiff {
  readonly engine: ExternalCliEngineId;
  readonly path: string;
  readonly status: 'A' | 'M';
  readonly additions: number;
  readonly deletions: number;
  readonly patch: string;
}

export interface CliAssetSyncPreviewResult {
  readonly scope: CliAssetSyncScope;
  readonly statText: string;
  readonly files: readonly CliAssetFileDiff[];
}

export interface CliAssetSyncApplyResult {
  readonly writtenPaths: readonly string[];
  readonly statuses: readonly CliAssetEngineStatus[];
}

export interface CliDiscoveredAsset {
  readonly key: string;
  readonly kind: 'rules' | 'skills' | 'mcp';
  readonly id: string;
  readonly title: string;
  readonly sourcePath: string;
  readonly alreadyInTarget: boolean;
  readonly rawContent: string;
  readonly extraFiles?: readonly AssetExtraFile[];
}

export interface ResolvedAssets {
  readonly digest: string;
  readonly prompts: readonly ResolvedAssetItem[];
  readonly rules: readonly ResolvedAssetItem[];
  readonly skills: readonly ResolvedAssetItem[];
  readonly mcp: readonly ResolvedAssetItem[];
}

export type PromptTreeNode =
  | {
      readonly kind: 'group';
      readonly label: string;
      readonly children: readonly PromptTreeNode[];
    }
  | {
      readonly kind: 'persona' | 'rules' | 'skill' | 'task_template' | 'turn_input' | 'feedback';
      readonly id?: string;
      readonly title: string;
      readonly text: string;
      readonly priority: number;
    };

export interface AgentConfig {
  readonly schemaVersion: number;
  readonly id: AgentId;
  readonly name: string;
  readonly engine: EngineId;
  readonly modelConfig?: import('./model.js').ModelConfig;
  readonly model?: string;
  readonly resolvedModelConfig?: import('./model.js').ResolvedModelConfig;
  readonly modelProfiles?: import('./model.js').AgentModelProfiles;
  readonly rawModel?: string;
  readonly modelSource?: ModelResolutionSource;
  readonly modelAlias?: string;
  readonly permission: PermissionPolicy;
  readonly timeouts: {
    readonly idleSec: number;
    readonly hardSec: number | null;
  };
  readonly studioAccess: readonly string[];
  readonly requiredLocks: readonly string[];
  readonly assets?: AssetsRef;
  readonly description?: string;
  readonly tags?: readonly string[];
  readonly persona: string;
  readonly personaRef: BlobRef;
  readonly layer: ConfigLayer;
}

export interface FrozenAgent {
  readonly id: AgentId;
  readonly name?: string;
  readonly layer: ConfigLayer;
  readonly engine: EngineId;
  readonly resolvedModelConfig?: import('./model.js').ResolvedModelConfig;
  readonly model: string;
  readonly permission: PermissionPolicy;
  readonly timeouts: {
    readonly idleSec: number;
    readonly hardSec: number | null;
  };
  readonly personaRef: BlobRef;
  readonly studioAccess: readonly string[];
  readonly assetsDigest?: string;
}

export interface ConfigDiagnostic {
  readonly severity: 'error' | 'warning';
  readonly code: string;
  readonly kind: ConfigKind;
  readonly id?: string;
  readonly path?: string;
  readonly message: string;
}

export interface AgentCatalogEntry {
  readonly id: AgentId;
  readonly status: 'valid' | 'invalid';
  readonly layer: ConfigLayer;
  readonly overridesLayers?: readonly ConfigLayer[];
  readonly etag: string;
  readonly config?: AgentConfig;
  readonly rawMarkdown?: string;
  readonly diagnostics: readonly ConfigDiagnostic[];
}

export interface FlowCatalogEntry {
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
  readonly nodeCount?: number;
  readonly status: 'valid' | 'invalid';
  readonly layer: ConfigLayer;
  readonly overridesLayers?: readonly ConfigLayer[];
  readonly profile?: 'canvas' | 'lite' | 'blueprint';
  readonly executionMode?: PlanNodeExecutionMode;
  readonly etag: string;
  readonly rawJson?: string;
  readonly canvasJson?: string;
  readonly canvasEtag?: string;
  readonly diagnostics: readonly ConfigDiagnostic[];
}

export interface WorkspacesConfigFile {
  readonly schemaVersion: number;
  readonly activeWorkspaceId?: WorkspaceId;
  readonly workspaces: readonly WorkspaceConfig[];
}

export interface ConfigPathsInfo {
  readonly homeDir: string;
  readonly globalConfigDir: string;
  readonly activeWorkspaceConfigDir?: string;
}

export type AssistantEngineResolution =
  | {
      readonly kind: 'ready';
      readonly engine: EngineId;
      readonly source: 'explicit' | 'orchestrator' | 'default' | 'available';
    }
  | { readonly kind: 'unavailable'; readonly engine?: EngineId; readonly reason: string }
  | { readonly kind: 'pending' };

export interface ConfigSnapshotPublic {
  readonly wishes?: readonly import('../plan/wish.js').WishTemplate[];
  readonly assistantEngineResolution?: AssistantEngineResolution;
  readonly generation: number;
  readonly loadedAtMs: number;
  readonly settings: SettingsConfig;
  readonly settingsEtag: string;
  readonly engineDefaults?: Readonly<Record<EngineId, ResolvedEngineDefaults>>;
  readonly activeWorkspaceId?: WorkspaceId;
  readonly workspaces: readonly WorkspaceConfig[];
  readonly workspacesEtag: string;
  readonly workspaceNsReady?: Readonly<Record<string, boolean>>;
  readonly agents: readonly AgentCatalogEntry[];
  readonly agentLayers?: Readonly<Record<ConfigLayer, readonly AgentCatalogEntry[]>>;
  readonly flows: readonly FlowCatalogEntry[];
  readonly flowLayers?: Readonly<Record<ConfigLayer, readonly FlowCatalogEntry[]>>;
  readonly workTypes?: readonly WorkTypeCatalogEntry[];
  readonly promptTrees?: readonly PromptTreeCatalogEntry[];
  readonly promptTreeLayers?: Readonly<Record<ConfigLayer, readonly PromptTreeCatalogEntry[]>>;
  readonly assets: readonly ResolvedAssetItem[];
  readonly assetLayers?: Readonly<Record<ConfigLayer, readonly ResolvedAssetItem[]>>;
  readonly themes?: readonly ThemeCatalogEntry[];
  readonly externalTheme?: ThemeCatalogEntry;
  readonly themeEnvOverridePath?: string;
  readonly paths?: ConfigPathsInfo;
  readonly diagnostics: readonly ConfigDiagnostic[];
}

export interface WorkspaceMcpRequest {
  workspaceId: string;
  engine: ExternalCliEngineId;
  action: 'read' | 'check' | 'save' | 'remove' | 'toggle' | 'tools' | 'login';
  scope: 'user' | 'workspace';
  name: string;
  revision?: string | undefined;
  enabled?: boolean | undefined;
  endpoint?: string | undefined;
}
export interface McpLayer {
  enabled: boolean;
  target: string;
}
export interface WorkspaceMcpRow {
  local: boolean;
  blocked: boolean;
  name: string;
  user: McpLayer | null;
  workspace: McpLayer | null;
  effective: McpLayer;
  connection: string;
  auth: string;
  tools: string[];
}
export interface WorkspaceMcpResult {
  rows: WorkspaceMcpRow[];
  revision: string;
  installed: boolean;
  userPath: string;
  workspacePath: string | null;
  warning: string;
}
