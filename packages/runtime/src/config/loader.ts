import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  activeModelProfile,
  compile,
  defaultModelProfiles,
  isModelConfig,
  isRecoveryPolicy,
  resolveModelConfig,
  validateCanvasSidecar,
  validateModelProfiles,
  wishError,
} from '@nan-studio/core';
import type { CompileEnvReader } from '@nan-studio/engine';
import type {
  AgentCatalogEntry,
  AgentConfig,
  AgentId,
  AssetExtraFile,
  AssetKindKey,
  AssetsRef,
  AssistantPromptTreeConfig,
  AssistantSettings,
  AssistMode,
  CanvasDocument,
  CanvasIsolation,
  CompileAgentInfo,
  CompileEnv,
  CompileWorkspaceInfo,
  ConfigDiagnostic,
  ConfigLayer,
  ConfigSnapshotPublic,
  EngineCapabilities,
  EngineId,
  FacetValue,
  FlowCatalogEntry,
  FlowDocument,
  GatePolicy,
  LandingMode,
  LockPolicy,
  ModelResolutionSource,
  PermissionMode,
  PermissionPolicy,
  PromptTreeCatalogEntry,
  ResolvedAssetItem,
  ResolvedAssets,
  ResolvedEngineDefaults,
  ResourceLockRule,
  Result,
  RuntimeChannel,
  SettingsConfig,
  StudioError,
  ThemeCatalogEntry,
  ThemeLayer,
  ThemeMode,
  ThemeSettings,
  WorkExecutionSettings,
  WorkspaceConfig,
  WorkspaceId,
  WorkTypeCatalogEntry,
  WorkTypeConfig,
} from '@nan-studio/protocol';
import {
  asAgentId,
  asAgentRef,
  asWorkspaceId,
  BUILTIN_THEMES,
  DEFAULT_WORK_EXECUTION_SETTINGS,
  err,
  getEffectiveWorkspaceResourceLocks,
  isWorkspaceResourceLocksEnabled,
  makeError,
  normalizeAssistantPromptTreeConfig,
  ok,
  researchWish,
  validateThemeConfig,
  validateWorkspaceLocksConfig,
  validRelay,
  validSubPlan,
  type WishTemplate,
} from '@nan-studio/protocol';
import { defaultPortFor } from '../channels/home.js';
import {
  getDefaultAssistantPromptTreeConfig,
  loadBuiltinFiles,
  upgradeAssistantTree,
} from './builtin-defaults.js';
import { parseMarkdownFrontmatter } from './frontmatter.js';
import { CURRENT_CONFIG_SCHEMA, migrateConfigInMemory } from './migrate/index.js';

export const VALID_ENGINE_IDS: readonly EngineId[] = ['agy', 'cursor', 'codebuddy', 'codex', 'native'];
export const VALID_ALIAS_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const VALID_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const KNOWN_AGENT_KEYS = new Set([
  'schemaVersion',
  'id',
  'name',
  'engine',
  'model',
  'modelProfiles',
  'modelConfig',
  'permission',
  'timeouts',
  'studioAccess',
  'requiredLocks',
  'assets',
  'description',
  'tags',
]);
const KNOWN_SETTINGS_KEYS = new Set([
  'schemaVersion',
  'defaultEngine',
  'defaultModel',
  'defaultModelConfig',
  'server',
  'timeouts',
  'engines',
  'providers',
  'assistant',
  'logging',
  'channels',
  'theme',
  'recoveryLockInitialized',
  'globalResourceLocks',
]);

export const DEFAULT_ENGINE_CAPABILITIES: Readonly<Record<EngineId, EngineCapabilities>> = {
  agy: {
    resume: true,
    permissionModes: ['read_only', 'auto'],
    toolFilter: 'coarse',
    systemPrompt: 'fold_into_prompt',
    images: 'via_file',
    mcp: 'via_assets_sync',
  },
  cursor: {
    resume: true,
    permissionModes: ['read_only', 'auto'],
    toolFilter: 'none',
    systemPrompt: 'fold_into_prompt',
    images: 'via_file',
    mcp: 'via_assets_sync',
  },
  codebuddy: {
    resume: true,
    permissionModes: ['read_only', 'auto'],
    toolFilter: 'fine',
    systemPrompt: 'fold_into_prompt',
    images: 'via_file',
    mcp: 'via_assets_sync',
  },
  codex: {
    resume: true,
    permissionModes: ['read_only', 'auto'],
    toolFilter: 'none',
    systemPrompt: 'fold_into_prompt',
    images: 'via_file',
    mcp: 'via_assets_sync',
  },
  native: {
    resume: true,
    permissionModes: ['read_only', 'auto', 'ask'],
    toolFilter: 'fine',
    systemPrompt: 'native',
    images: 'native',
    mcp: 'native',
  },
};

export function sha256Hex(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

export function stripBom(text: string): string {
  return text.replace(/^\uFEFF/, '');
}

export function resolveWorkspaceConfigDir(homeDir: string, ws: WorkspaceConfig): string {
  if (ws.configMode === 'repo') {
    return join(ws.rootPath, '.ns');
  }
  const slug =
    ws.title
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .slice(0, 24) || 'ws';
  const hash8 = sha256Hex(ws.id).slice(0, 8);
  return join(homeDir, 'config', 'workspaces', `${slug}_${hash8}`);
}

export function validateEngineAliasName(name: string): Result<string, StudioError> {
  const trimmed = name.trim();
  if (!trimmed) {
    return err(makeError('MODEL_ALIAS_INVALID', '假名名称不能为空'));
  }
  if (trimmed.startsWith('alias:')) {
    return err(makeError('CONFIG_LEGACY_FORMAT', '不支持旧版 "alias:" 语法，请直接填写假名名称（如 fast）'));
  }
  if (trimmed.startsWith('@')) {
    return err(makeError('MODEL_ALIAS_INVALID', `假名名称 "${trimmed}" 不应包含前缀 "@"`));
  }
  if (!VALID_ALIAS_NAME_RE.test(trimmed)) {
    return err(
      makeError('MODEL_ALIAS_INVALID', `假名名称 "${trimmed}" 非法，仅允许字母、数字、点、下划线与连字符`),
    );
  }
  return ok(trimmed);
}

export function validateEngineAliasTarget(target: string): Result<string, StudioError> {
  const trimmed = target.trim();
  if (!trimmed) {
    return err(makeError('MODEL_ALIAS_INVALID', '假名映射的目标模型 ID 不能为空'));
  }
  if (trimmed.startsWith('alias:')) {
    return err(makeError('CONFIG_LEGACY_FORMAT', '假名目标不能使用旧版 "alias:" 语法'));
  }
  if (trimmed.startsWith('@')) {
    return err(
      makeError('MODEL_ALIAS_INVALID', `假名目标 "${trimmed}" 不能指向另一个 @假名（仅支持一跳解析）`),
    );
  }
  return ok(trimmed);
}

export type ModelResolutionResult =
  | {
      readonly ok: true;
      readonly raw?: string;
      readonly resolved: string;
      readonly source: ModelResolutionSource;
      readonly aliasName?: string;
      readonly warning?: { readonly code: 'MODEL_NOT_LISTED'; readonly message: string };
    }
  | {
      readonly ok: false;
      readonly raw: string;
      readonly source: Exclude<ModelResolutionSource, 'fallback_default'>;
      readonly aliasName?: string;
      readonly error: {
        readonly code: 'CONFIG_LEGACY_FORMAT' | 'MODEL_ALIAS_NOT_FOUND' | 'MODEL_ALIAS_INVALID';
        readonly message: string;
      };
    };

export function resolveModelForEngine(opts: {
  readonly engine: EngineId;
  readonly explicitModel?: string;
  readonly settings: SettingsConfig;
  readonly listedModels?: readonly string[];
}): ModelResolutionResult {
  const explicitTrimmed = opts.explicitModel?.trim() || undefined;
  const engineDefaultTrimmed =
    (
      opts.settings.engines[opts.engine]?.defaultModelConfig?.model ??
      opts.settings.engines[opts.engine]?.defaultModel
    )?.trim() || undefined;
  const globalDefaultTrimmed =
    (opts.settings.defaultModelConfig?.model ?? opts.settings.defaultModel)?.trim() || undefined;

  let raw: string | undefined;
  let source: ModelResolutionSource;
  if (explicitTrimmed) {
    raw = explicitTrimmed;
    source = 'explicit';
  } else if (engineDefaultTrimmed) {
    raw = engineDefaultTrimmed;
    source = 'engine_default';
  } else if (globalDefaultTrimmed) {
    raw = globalDefaultTrimmed;
    source = 'global_default';
  } else {
    return {
      ok: true,
      resolved: 'default',
      source: 'fallback_default',
    };
  }

  let resolved = raw;
  let aliasName: string | undefined;

  if (raw.startsWith('alias:')) {
    return {
      ok: false,
      raw,
      source,
      error: {
        code: 'CONFIG_LEGACY_FORMAT',
        message: 'Legacy "alias:" syntax is not supported; use "@name"',
      },
    };
  }

  if (raw.startsWith('@')) {
    aliasName = raw.slice(1).trim();
    if (!aliasName) {
      return {
        ok: false,
        raw,
        source,
        error: {
          code: 'MODEL_ALIAS_INVALID',
          message: `Invalid empty model alias "${raw}"`,
        },
      };
    }
    const target = opts.settings.engines[opts.engine]?.aliases?.[aliasName]?.trim();
    if (!target) {
      return {
        ok: false,
        raw,
        source,
        aliasName,
        error: {
          code: 'MODEL_ALIAS_NOT_FOUND',
          message: `Model alias "${raw}" not found in settings.engines.${opts.engine}.aliases`,
        },
      };
    }
    if (target.startsWith('alias:')) {
      return {
        ok: false,
        raw,
        source,
        aliasName,
        error: {
          code: 'CONFIG_LEGACY_FORMAT',
          message: `Model alias "${raw}" target "${target}" uses legacy "alias:" syntax`,
        },
      };
    }
    if (target.startsWith('@')) {
      return {
        ok: false,
        raw,
        source,
        aliasName,
        error: {
          code: 'MODEL_ALIAS_INVALID',
          message: `Model alias "${raw}" target "${target}" cannot be another @alias`,
        },
      };
    }
    resolved = target;
  }

  const warning =
    opts.listedModels && resolved !== 'default' && !opts.listedModels.includes(resolved)
      ? {
          code: 'MODEL_NOT_LISTED' as const,
          message: `Model "${resolved}" not in engine "${opts.engine}" probed model list`,
        }
      : undefined;

  return {
    ok: true,
    raw,
    resolved,
    source,
    ...(aliasName !== undefined ? { aliasName } : {}),
    ...(warning ? { warning } : {}),
  };
}

export function computeEngineDefaultsMap(
  settings: SettingsConfig,
): Readonly<Record<EngineId, ResolvedEngineDefaults>> {
  const out = {} as Record<EngineId, ResolvedEngineDefaults>;
  for (const engine of VALID_ENGINE_IDS) {
    const entry = settings.engines[engine];
    const aliases = entry?.aliases ?? {};
    const res = resolveModelForEngine({ engine, settings });
    if (res.ok) {
      out[engine] = {
        ...(res.raw !== undefined ? { rawDefaultModel: res.raw } : {}),
        resolvedDefaultModel: res.resolved,
        source: res.source === 'explicit' ? 'engine_default' : res.source,
        ...(res.aliasName !== undefined ? { aliasName: res.aliasName } : {}),
        aliases,
      };
    } else {
      out[engine] = {
        rawDefaultModel: res.raw,
        resolvedDefaultModel: 'default',
        source: res.source === 'global_default' ? 'global_default' : 'engine_default',
        ...(res.aliasName !== undefined ? { aliasName: res.aliasName } : {}),
        aliases,
        error: res.error,
      };
    }
  }
  return out;
}

export function defaultSettingsFor(channel: RuntimeChannel): SettingsConfig {
  return {
    recoveryLockInitialized: true,
    globalResourceLocks: [
      { id: 'auto-recovery', scope: 'global', label: '全局修复锁', capacity: 1, enabled: true },
    ],
    schemaVersion: CURRENT_CONFIG_SCHEMA.settings,
    server: { port: defaultPortFor(channel) },
    timeouts: { idleSec: 1800, hardSec: null },
    engines: {},
    assistant: { branchAssist: 'propose', joinAssist: 'propose' },
    logging: { streamRetentionDays: 90, serverRetentionDays: 14 },
    channels: [],
  };
}

export interface ConfigSnapshot extends ConfigSnapshotPublic {
  readonly agentsById: ReadonlyMap<AgentId, AgentCatalogEntry>;
  readonly workspacesById: ReadonlyMap<WorkspaceId, WorkspaceConfig>;
  readonly flowsById: ReadonlyMap<string, FlowCatalogEntry>;
  readonly workTypes: readonly WorkTypeCatalogEntry[];
  readonly workTypesById: ReadonlyMap<string, WorkTypeCatalogEntry>;
  readonly promptTrees: readonly PromptTreeCatalogEntry[];
  readonly promptTreesById: ReadonlyMap<string, PromptTreeCatalogEntry>;
  readonly themesById: ReadonlyMap<string, ThemeCatalogEntry>;
  readonly assetsByKind: Readonly<
    Record<'prompts' | 'rules' | 'skills' | 'mcp', ReadonlyMap<string, ResolvedAssetItem>>
  >;
}

export interface LoadConfigOptions {
  readonly modelCatalogFor?: (engine: EngineId) => import('@nan-studio/protocol').ModelCatalog | undefined;

  readonly homeDir: string;
  readonly channel: RuntimeChannel;
  readonly generation: number;
  readonly nowMs: number;
  readonly activeWorkspaceId?: WorkspaceId;
  readonly builtinDir?: string;
  readonly engineCapabilities?: Readonly<Record<string, EngineCapabilities>>;
  readonly listedModels?: Readonly<Record<string, readonly string[]>>;
}

function parseSettingsFile(
  path: string,
  channel: RuntimeChannel,
  diags: ConfigDiagnostic[],
): { readonly settings: SettingsConfig; readonly etag: string } {
  const defaults = defaultSettingsFor(channel);
  if (!existsSync(path)) {
    return { settings: defaults, etag: sha256Hex(JSON.stringify(defaults)) };
  }
  let rawText: string;
  try {
    rawText = readFileSync(path, 'utf8');
  } catch (cause) {
    diags.push({
      severity: 'error',
      code: 'CONFIG_UNREADABLE',
      kind: 'settings',
      path,
      message: cause instanceof Error ? cause.message : 'Cannot read settings.json',
    });
    return { settings: defaults, etag: sha256Hex(JSON.stringify(defaults)) };
  }
  const etag = sha256Hex(rawText);
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(rawText));
  } catch (cause) {
    diags.push({
      severity: 'error',
      code: 'CONFIG_PARSE_ERROR',
      kind: 'settings',
      path,
      message: cause instanceof Error ? cause.message : 'Invalid JSON in settings.json',
    });
    return { settings: defaults, etag };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    diags.push({
      severity: 'error',
      code: 'CONFIG_SCHEMA_INVALID',
      kind: 'settings',
      path,
      message: 'settings.json root must be an object',
    });
    return { settings: defaults, etag };
  }

  const mig = migrateConfigInMemory('settings', parsed as Record<string, unknown>);
  if (!mig.ok) {
    diags.push({
      severity: 'error',
      code: mig.code,
      kind: 'settings',
      path,
      message: mig.message,
    });
    return { settings: defaults, etag };
  }

  const data = mig.data;
  for (const key of Object.keys(data)) {
    if (!KNOWN_SETTINGS_KEYS.has(key)) {
      diags.push({
        severity: 'warning',
        code: 'CONFIG_UNKNOWN_KEY',
        kind: 'settings',
        path,
        message: `Unknown settings key "${key}" ignored`,
      });
    }
  }

  // IM non-empty channels diagnostic (Doc 21 / AC-X1)
  const channels = Array.isArray(data['channels']) ? data['channels'] : [];
  if (channels.length > 0) {
    diags.push({
      severity: 'error',
      code: 'CONFIG_FEATURE_UNAVAILABLE',
      kind: 'settings',
      path,
      message: 'IM channels are not supported in this phase (channels must be [])',
    });
  }

  const rawServer = data['server'] as Record<string, unknown> | undefined;
  let port = defaults.server?.port ?? defaultPortFor(channel);
  if (rawServer?.['port'] !== undefined) {
    if (
      typeof rawServer['port'] === 'number' &&
      Number.isInteger(rawServer['port']) &&
      rawServer['port'] >= 0
    ) {
      port = rawServer['port'];
    } else {
      diags.push({
        severity: 'error',
        code: 'CONFIG_SCHEMA_INVALID',
        kind: 'settings',
        path,
        message: 'Invalid server.port; falling back to channel default',
      });
    }
  }

  const rawTimeouts = data['timeouts'] as Record<string, unknown> | undefined;
  const idleSec =
    typeof rawTimeouts?.['idleSec'] === 'number' && rawTimeouts['idleSec'] > 0
      ? rawTimeouts['idleSec']
      : defaults.timeouts.idleSec;
  const hardSec =
    rawTimeouts?.['hardSec'] === null ||
    (typeof rawTimeouts?.['hardSec'] === 'number' && rawTimeouts['hardSec'] > 0)
      ? (rawTimeouts['hardSec'] as number | null)
      : defaults.timeouts.hardSec;

  const rawEngines =
    data['engines'] && typeof data['engines'] === 'object' && !Array.isArray(data['engines'])
      ? (data['engines'] as Record<string, unknown>)
      : {};
  const engines = rawEngines as SettingsConfig['engines'];
  for (const entry of [data, ...Object.values(rawEngines)]) {
    if (
      entry &&
      typeof entry === 'object' &&
      'defaultModelConfig' in entry &&
      !isModelConfig(entry.defaultModelConfig)
    )
      diags.push({
        severity: 'error',
        code: 'CONFIG_SCHEMA_INVALID',
        kind: 'settings',
        path,
        message: '默认模型配置格式错误',
      });
  }

  let defaultEngine: EngineId | undefined;
  if (data['defaultEngine'] !== undefined) {
    if (
      typeof data['defaultEngine'] === 'string' &&
      VALID_ENGINE_IDS.includes(data['defaultEngine'] as EngineId)
    ) {
      defaultEngine = data['defaultEngine'] as EngineId;
    } else {
      diags.push({
        severity: 'error',
        code: 'CONFIG_SCHEMA_INVALID',
        kind: 'settings',
        path,
        message: `Invalid defaultEngine "${String(data['defaultEngine'])}"`,
      });
    }
  }

  let defaultModel: string | undefined;
  if (data['defaultModel'] !== undefined) {
    if (typeof data['defaultModel'] === 'string') {
      const trimmed = data['defaultModel'].trim();
      if (trimmed.startsWith('alias:')) {
        diags.push({
          severity: 'error',
          code: 'CONFIG_LEGACY_FORMAT',
          kind: 'settings',
          path,
          message: 'Global defaultModel cannot use legacy "alias:" syntax; use "@name"',
        });
      } else if (trimmed) {
        defaultModel = trimmed;
      }
    } else {
      diags.push({
        severity: 'error',
        code: 'CONFIG_SCHEMA_INVALID',
        kind: 'settings',
        path,
        message: 'Invalid settings.defaultModel; must be a string',
      });
    }
  }

  let themeSettings: ThemeSettings | undefined;
  if (data['theme'] !== undefined) {
    if (!data['theme'] || typeof data['theme'] !== 'object' || Array.isArray(data['theme'])) {
      diags.push({
        severity: 'error',
        code: 'CONFIG_SCHEMA_INVALID',
        kind: 'settings',
        path,
        message: 'Invalid settings.theme; must be an object',
      });
    } else {
      const rawTheme = data['theme'] as Record<string, unknown>;
      const rawMode = rawTheme['mode'];
      let mode: ThemeMode = 'preset';
      if (rawMode === 'preset' || rawMode === 'system' || rawMode === 'external') {
        mode = rawMode;
      } else if (rawMode !== undefined) {
        diags.push({
          severity: 'error',
          code: 'CONFIG_SCHEMA_INVALID',
          kind: 'settings',
          path,
          message: `Invalid settings.theme.mode "${String(rawMode)}"; falling back to "preset"`,
        });
      }
      const activeId =
        typeof rawTheme['activeId'] === 'string' && rawTheme['activeId'].trim()
          ? rawTheme['activeId'].trim()
          : undefined;
      const lightId =
        typeof rawTheme['lightId'] === 'string' && rawTheme['lightId'].trim()
          ? rawTheme['lightId'].trim()
          : undefined;
      const darkId =
        typeof rawTheme['darkId'] === 'string' && rawTheme['darkId'].trim()
          ? rawTheme['darkId'].trim()
          : undefined;
      const externalPath =
        typeof rawTheme['externalPath'] === 'string' && rawTheme['externalPath'].trim()
          ? rawTheme['externalPath'].trim()
          : undefined;
      themeSettings = {
        mode,
        ...(typeof rawTheme['simplifyCanvasOnZoomOut'] === 'boolean'
          ? { simplifyCanvasOnZoomOut: rawTheme['simplifyCanvasOnZoomOut'] }
          : {}),
        ...(activeId !== undefined ? { activeId } : {}),
        ...(lightId !== undefined ? { lightId } : {}),
        ...(darkId !== undefined ? { darkId } : {}),
        ...(externalPath !== undefined ? { externalPath } : {}),
      };
    }
  }

  let assistantSettings: AssistantSettings = defaults.assistant!;
  if (data['assistant'] !== undefined) {
    if (!data['assistant'] || typeof data['assistant'] !== 'object' || Array.isArray(data['assistant'])) {
      diags.push({
        severity: 'error',
        code: 'CONFIG_SCHEMA_INVALID',
        kind: 'settings',
        path,
        message: 'Invalid settings.assistant; must be an object',
      });
    } else {
      const rawAsst = data['assistant'] as Record<string, unknown>;
      const branchAssist: AssistMode =
        rawAsst['branchAssist'] === 'off' ||
        rawAsst['branchAssist'] === 'propose' ||
        rawAsst['branchAssist'] === 'auto'
          ? rawAsst['branchAssist']
          : 'propose';
      const joinAssist: AssistMode =
        rawAsst['joinAssist'] === 'off' ||
        rawAsst['joinAssist'] === 'propose' ||
        rawAsst['joinAssist'] === 'auto'
          ? rawAsst['joinAssist']
          : 'propose';
      const asstName =
        typeof rawAsst['name'] === 'string' && rawAsst['name'].trim() ? rawAsst['name'].trim() : undefined;
      let asstEngine: EngineId | undefined;
      if (rawAsst['engine'] !== undefined && rawAsst['engine'] !== '') {
        if (
          typeof rawAsst['engine'] === 'string' &&
          VALID_ENGINE_IDS.includes(rawAsst['engine'] as EngineId)
        ) {
          asstEngine = rawAsst['engine'] as EngineId;
        } else {
          diags.push({
            severity: 'error',
            code: 'CONFIG_SCHEMA_INVALID',
            kind: 'settings',
            path,
            message: `Invalid settings.assistant.engine "${String(rawAsst['engine'])}"`,
          });
        }
      }
      let asstModel: string | undefined;
      if (rawAsst['model'] !== undefined) {
        if (typeof rawAsst['model'] === 'string') {
          const trimmed = rawAsst['model'].trim();
          if (trimmed.startsWith('alias:')) {
            diags.push({
              severity: 'error',
              code: 'CONFIG_LEGACY_FORMAT',
              kind: 'settings',
              path,
              message: 'settings.assistant.model cannot use legacy "alias:" syntax; use "@name"',
            });
          } else if (trimmed) {
            asstModel = trimmed;
          }
        } else {
          diags.push({
            severity: 'error',
            code: 'CONFIG_SCHEMA_INVALID',
            kind: 'settings',
            path,
            message: 'settings.assistant.model must be a string',
          });
        }
      }
      let asstPermission: PermissionMode | undefined;
      if (rawAsst['permission'] !== undefined && rawAsst['permission'] !== '') {
        if (
          rawAsst['permission'] === 'read_only' ||
          rawAsst['permission'] === 'auto' ||
          rawAsst['permission'] === 'ask'
        ) {
          asstPermission = rawAsst['permission'];
        } else {
          diags.push({
            severity: 'error',
            code: 'CONFIG_SCHEMA_INVALID',
            kind: 'settings',
            path,
            message: `Invalid settings.assistant.permission "${String(rawAsst['permission'])}"`,
          });
        }
      }
      const asstPersona =
        typeof rawAsst['persona'] === 'string' && rawAsst['persona'].trim() ? rawAsst['persona'] : undefined;
      const asstStudioAccess = Array.isArray(rawAsst['studioAccess'])
        ? rawAsst['studioAccess'].filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        : undefined;
      if (rawAsst['modelConfig'] !== undefined && !isModelConfig(rawAsst['modelConfig']))
        diags.push({
          severity: 'error',
          code: 'CONFIG_SCHEMA_INVALID',
          kind: 'settings',
          path,
          message: '助理模型配置格式错误',
        });
      assistantSettings = {
        ...(isModelConfig(rawAsst['modelConfig']) ? { modelConfig: rawAsst['modelConfig'] } : {}),
        ...(asstName !== undefined ? { name: asstName } : {}),
        ...(asstEngine !== undefined ? { engine: asstEngine } : {}),
        ...(asstModel !== undefined ? { model: asstModel } : {}),
        ...(asstPermission !== undefined ? { permission: asstPermission } : {}),
        ...(asstPersona !== undefined ? { persona: asstPersona } : {}),
        ...(asstStudioAccess !== undefined ? { studioAccess: asstStudioAccess } : {}),
        branchAssist,
        joinAssist,
      };
    }
  }

  let globalResourceLocks: ResourceLockRule[] | undefined;
  if (data['globalResourceLocks'] !== undefined) {
    if (!Array.isArray(data['globalResourceLocks'])) {
      diags.push({
        severity: 'error',
        code: 'CONFIG_SCHEMA_INVALID',
        kind: 'settings',
        path,
        message: 'settings.globalResourceLocks must be an array',
      });
    } else {
      const seen = new Set<string>();
      globalResourceLocks = [];
      for (const item of data['globalResourceLocks']) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const r = item as Record<string, unknown>;
        const id = typeof r['id'] === 'string' ? r['id'].trim() : '';
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const cap =
          typeof r['capacity'] === 'number' && Number.isFinite(r['capacity'])
            ? Math.max(1, Math.floor(r['capacity']))
            : 1;
        globalResourceLocks.push({
          id,
          ...(typeof r['label'] === 'string' && r['label'].trim() ? { label: r['label'].trim() } : {}),
          scope: 'global',
          capacity: cap,
          enabled: r['enabled'] !== false,
          ...(typeof r['description'] === 'string' && r['description'].trim()
            ? { description: r['description'].trim() }
            : {}),
        });
      }
    }
  }

  const settings: SettingsConfig = {
    ...(isModelConfig(data['defaultModelConfig']) ? { defaultModelConfig: data['defaultModelConfig'] } : {}),
    schemaVersion: (data['schemaVersion'] as number) ?? 1,
    ...(defaultEngine !== undefined ? { defaultEngine } : {}),
    ...(defaultModel !== undefined ? { defaultModel } : {}),
    server: {
      port,
      ...(typeof rawServer?.['federatedBind'] === 'string'
        ? { federatedBind: rawServer['federatedBind'] }
        : {}),
      ...(typeof rawServer?.['nodeName'] === 'string' ? { nodeName: rawServer['nodeName'] } : {}),
    },
    timeouts: { idleSec, hardSec },
    engines,
    ...(data['providers'] && typeof data['providers'] === 'object'
      ? { providers: data['providers'] as NonNullable<SettingsConfig['providers']> }
      : {}),
    assistant: assistantSettings,
    recoveryLockInitialized: true,
    globalResourceLocks: [
      ...(globalResourceLocks ?? []),
      ...(data['recoveryLockInitialized'] !== true &&
      !globalResourceLocks?.some((lock) => lock.id === 'auto-recovery')
        ? (defaults.globalResourceLocks ?? [])
        : []),
    ],
    logging:
      data['logging'] && typeof data['logging'] === 'object'
        ? {
            streamRetentionDays: Number(
              (data['logging'] as Record<string, unknown>)['streamRetentionDays'] ?? 90,
            ),
            serverRetentionDays: Number(
              (data['logging'] as Record<string, unknown>)['serverRetentionDays'] ?? 14,
            ),
          }
        : defaults.logging,
    channels,
    ...(themeSettings !== undefined ? { theme: themeSettings } : {}),
  };

  for (const [engKey, engVal] of Object.entries(rawEngines)) {
    if (!VALID_ENGINE_IDS.includes(engKey as EngineId)) {
      diags.push({
        severity: 'error',
        code: 'CONFIG_SCHEMA_INVALID',
        kind: 'settings',
        path,
        message: `Unknown engine key "${engKey}" in settings.engines`,
      });
      continue;
    }
    if (!engVal || typeof engVal !== 'object' || Array.isArray(engVal)) {
      diags.push({
        severity: 'error',
        code: 'CONFIG_SCHEMA_INVALID',
        kind: 'settings',
        path,
        message: `settings.engines.${engKey} must be an object`,
      });
      continue;
    }
    const engRecord = engVal as Record<string, unknown>;
    const rawAliases = engRecord['aliases'];
    if (rawAliases !== undefined) {
      if (!rawAliases || typeof rawAliases !== 'object' || Array.isArray(rawAliases)) {
        diags.push({
          severity: 'error',
          code: 'CONFIG_SCHEMA_INVALID',
          kind: 'settings',
          path,
          message: `settings.engines.${engKey}.aliases must be an object`,
        });
      } else {
        for (const [aliasName, aliasTarget] of Object.entries(rawAliases as Record<string, unknown>)) {
          const nameCheck = validateEngineAliasName(aliasName);
          if (!nameCheck.ok) {
            diags.push({
              severity: 'error',
              code: nameCheck.error.code,
              kind: 'settings',
              id: engKey,
              path,
              message: nameCheck.error.message,
            });
          }
          if (typeof aliasTarget !== 'string') {
            diags.push({
              severity: 'error',
              code: 'MODEL_ALIAS_INVALID',
              kind: 'settings',
              id: engKey,
              path,
              message: `Alias "${aliasName}" target in settings.engines.${engKey} must be a string`,
            });
          } else {
            const targetCheck = validateEngineAliasTarget(aliasTarget);
            if (!targetCheck.ok) {
              diags.push({
                severity: 'error',
                code: targetCheck.error.code,
                kind: 'settings',
                id: engKey,
                path,
                message: targetCheck.error.message,
              });
            }
          }
        }
      }
    }
    if (engRecord['defaultModel'] !== undefined) {
      if (typeof engRecord['defaultModel'] !== 'string') {
        diags.push({
          severity: 'error',
          code: 'CONFIG_SCHEMA_INVALID',
          kind: 'settings',
          id: engKey,
          path,
          message: `settings.engines.${engKey}.defaultModel must be a string`,
        });
      } else if (engRecord['defaultModel'].trim()) {
        const defRes = resolveModelForEngine({
          engine: engKey as EngineId,
          explicitModel: engRecord['defaultModel'],
          settings,
        });
        if (!defRes.ok) {
          diags.push({
            severity: 'error',
            code: defRes.error.code,
            kind: 'settings',
            id: engKey,
            path,
            message: defRes.error.message,
          });
        }
      }
    }
  }

  return { settings, etag };
}

function parseWorkspacesFile(
  path: string,
  diags: ConfigDiagnostic[],
): {
  readonly workspaces: readonly WorkspaceConfig[];
  readonly activeWorkspaceId?: WorkspaceId;
  readonly etag: string;
} {
  if (!existsSync(path)) {
    return { workspaces: [], etag: sha256Hex('{"schemaVersion":1,"workspaces":[]}') };
  }
  let rawText: string;
  try {
    rawText = readFileSync(path, 'utf8');
  } catch (cause) {
    diags.push({
      severity: 'error',
      code: 'CONFIG_UNREADABLE',
      kind: 'workspaces',
      path,
      message: cause instanceof Error ? cause.message : 'Cannot read workspaces.json',
    });
    return { workspaces: [], etag: '' };
  }
  const etag = sha256Hex(rawText);
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(rawText));
  } catch (cause) {
    diags.push({
      severity: 'error',
      code: 'CONFIG_PARSE_ERROR',
      kind: 'workspaces',
      path,
      message: cause instanceof Error ? cause.message : 'Invalid JSON in workspaces.json',
    });
    return { workspaces: [], etag };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    diags.push({
      severity: 'error',
      code: 'CONFIG_SCHEMA_INVALID',
      kind: 'workspaces',
      path,
      message: 'workspaces.json root must be an object',
    });
    return { workspaces: [], etag };
  }
  const mig = migrateConfigInMemory('workspaces', parsed as Record<string, unknown>);
  if (!mig.ok) {
    diags.push({ severity: 'error', code: mig.code, kind: 'workspaces', path, message: mig.message });
    return { workspaces: [], etag };
  }
  const rawList = Array.isArray(mig.data['workspaces']) ? mig.data['workspaces'] : [];
  const valid: WorkspaceConfig[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') {
      diags.push({
        severity: 'error',
        code: 'WORKSPACE_INVALID',
        kind: 'workspaces',
        path,
        message: 'Workspace entry must be an object',
      });
      continue;
    }
    const w = item as Record<string, unknown>;
    if (typeof w['id'] !== 'string' || typeof w['rootPath'] !== 'string' || typeof w['title'] !== 'string') {
      diags.push({
        severity: 'error',
        code: 'WORKSPACE_INVALID',
        kind: 'workspaces',
        ...(typeof w['id'] === 'string' ? { id: w['id'] } : {}),
        path,
        message: 'Workspace entry requires id, title, and rootPath',
      });
      continue;
    }
    const iso = (w['isolation'] as WorkspaceConfig['isolation']) ?? 'serial';
    valid.push({
      ...(w as unknown as WorkspaceConfig),
      id: asWorkspaceId(w['id']),
      isolation: iso,
    });
  }
  const rawActive =
    typeof mig.data['activeWorkspaceId'] === 'string' && mig.data['activeWorkspaceId'].trim()
      ? asWorkspaceId(mig.data['activeWorkspaceId'].trim())
      : undefined;
  const activeWorkspaceId = rawActive && valid.some((w) => w.id === rawActive) ? rawActive : undefined;
  return { workspaces: valid, ...(activeWorkspaceId ? { activeWorkspaceId } : {}), etag };
}

export function parseAgentMarkdown(
  id: string,
  rawText: string,
  layer: ConfigLayer,
  settings: SettingsConfig,
  opts: LoadConfigOptions,
  path?: string,
): AgentCatalogEntry {
  const diags: ConfigDiagnostic[] = [];
  const etag = sha256Hex(rawText);

  if (!VALID_ID_RE.test(id)) {
    diags.push({
      severity: 'error',
      code: 'CONFIG_SCHEMA_INVALID',
      kind: 'agents',
      id,
      ...(path ? { path } : {}),
      message: `Invalid agent id "${id}"`,
    });
    return { id: asAgentId(id), status: 'invalid', layer, etag, rawMarkdown: rawText, diagnostics: diags };
  }

  const fm = parseMarkdownFrontmatter(rawText);
  if (!fm.ok) {
    diags.push({
      severity: 'error',
      code: fm.code,
      kind: 'agents',
      id,
      ...(path ? { path } : {}),
      message: fm.message,
    });
    return { id: asAgentId(id), status: 'invalid', layer, etag, rawMarkdown: rawText, diagnostics: diags };
  }

  const mig = migrateConfigInMemory('agents', fm.value.data);
  if (!mig.ok) {
    diags.push({
      severity: 'error',
      code: mig.code,
      kind: 'agents',
      id,
      ...(path ? { path } : {}),
      message: mig.message,
    });
    return { id: asAgentId(id), status: 'invalid', layer, etag, rawMarkdown: rawText, diagnostics: diags };
  }

  const data = { ...mig.data };
  if (data['modelConfig'] !== undefined && data['modelProfiles'] === undefined) {
    const cfg = data['modelConfig'];
    if (!isModelConfig(cfg))
      diags.push({
        severity: 'error',
        code: 'CONFIG_SCHEMA_INVALID',
        kind: 'agents',
        id,
        message: '模型配置格式错误',
      });
    else if (cfg.model && data['model'] && cfg.model !== data['model'])
      diags.push({
        severity: 'error',
        code: 'CONFIG_CONFLICT',
        kind: 'agents',
        id,
        message: '新旧模型配置冲突',
      });
    else if (cfg.model) data['model'] = cfg.model;
  }
  let profiles: import('@nan-studio/protocol').AgentModelProfiles | undefined;
  if (data['modelProfiles'] !== undefined) {
    const res = validateModelProfiles(data['modelProfiles']);
    if (!res.ok) {
      diags.push({ severity: 'error', code: res.error.code, kind: 'agents', id, message: res.error.message });
    } else {
      profiles = res.value;
      const active = activeModelProfile(profiles);
      data['engine'] = active?.engine;
      data['model'] = active?.modelConfig.model;
      for (const profile of profiles.profiles) {
        const alias = resolveModelForEngine({
          engine: profile.engine,
          settings,
          ...(profile.modelConfig.model ? { explicitModel: profile.modelConfig.model } : {}),
        });
        if (!alias.ok)
          diags.push({
            severity: 'error',
            code: alias.error.code,
            kind: 'agents',
            id,
            message: `${profile.name}: ${alias.error.message}`,
          });
        // Offline scans may lack a capability catalog. Saving and launching require authoritative validation.
        const catalog = opts.modelCatalogFor?.(profile.engine);
        const validation = resolveModelConfig({
          engine: profile.engine,
          settings,
          profile,
          ...(catalog ? { catalog } : {}),
        });
        if (
          !validation.ok &&
          (opts.modelCatalogFor || validation.error.code !== 'MODEL_CATALOG_UNAVAILABLE') &&
          alias.ok
        )
          diags.push({
            severity: 'error',
            code: validation.error.code,
            kind: 'agents',
            id,
            message: validation.error.message,
          });
      }
    }
  }
  if (data['id'] !== undefined && data['id'] !== id) {
    diags.push({
      severity: 'error',
      code: 'CONFIG_ID_MISMATCH',
      kind: 'agents',
      id,
      ...(path ? { path } : {}),
      message: `Frontmatter id "${String(data['id'])}" does not match filename "${id}"`,
    });
  }

  for (const key of Object.keys(data)) {
    if (!KNOWN_AGENT_KEYS.has(key)) {
      diags.push({
        severity: 'error',
        code: 'CONFIG_SCHEMA_INVALID',
        kind: 'agents',
        id,
        ...(path ? { path } : {}),
        message: `Unknown agent frontmatter field "${key}"`,
      });
    }
  }

  if (typeof data['name'] !== 'string' || data['name'].trim() === '') {
    diags.push({
      severity: 'error',
      code: 'CONFIG_SCHEMA_INVALID',
      kind: 'agents',
      id,
      ...(path ? { path } : {}),
      message: 'Agent requires non-empty "name"',
    });
  }
  const rawEngine = typeof data['engine'] === 'string' ? data['engine'].trim() : undefined;
  const engine: EngineId | undefined =
    layer === 'builtin' && (!rawEngine || rawEngine === 'default')
      ? (settings.defaultEngine ?? settings.assistant?.engine ?? 'codex')
      : (rawEngine as EngineId | undefined);
  if (!engine || !['agy', 'cursor', 'codebuddy', 'codex', 'native'].includes(engine)) {
    diags.push({
      severity: 'error',
      code: 'CONFIG_SCHEMA_INVALID',
      kind: 'agents',
      id,
      ...(path ? { path } : {}),
      message: `Invalid or missing engine "${String(rawEngine)}"`,
    });
  }

  if (fm.value.body.trim().length === 0) {
    diags.push({
      severity: 'error',
      code: 'CONFIG_SCHEMA_INVALID',
      kind: 'agents',
      id,
      ...(path ? { path } : {}),
      message: 'Agent persona Markdown body must be non-empty',
    });
  }

  // Permission validation (D64)
  let permission: PermissionPolicy = { mode: 'read_only' };
  const rawPerm = data['permission'];
  if (rawPerm !== undefined) {
    if (typeof rawPerm === 'string') {
      if (rawPerm === 'read_only' || rawPerm === 'auto' || rawPerm === 'ask') {
        permission = { mode: rawPerm };
      } else {
        diags.push({
          severity: 'error',
          code: 'CONFIG_SCHEMA_INVALID',
          kind: 'agents',
          id,
          message: `Invalid permission "${rawPerm}"`,
        });
      }
    } else if (typeof rawPerm === 'object' && rawPerm !== null && !Array.isArray(rawPerm)) {
      permission = rawPerm as PermissionPolicy;
    } else {
      diags.push({
        severity: 'error',
        code: 'CONFIG_SCHEMA_INVALID',
        kind: 'agents',
        id,
        message: 'Invalid permission policy',
      });
    }
  }

  const caps = engine
    ? (opts.engineCapabilities?.[engine] ?? DEFAULT_ENGINE_CAPABILITIES[engine])
    : undefined;
  if (caps && !caps.permissionModes.includes(permission.mode)) {
    diags.push({
      severity: 'error',
      code: 'PERMISSION_UNSUPPORTED',
      kind: 'agents',
      id,
      message: `Engine "${engine}" does not support permission mode "${permission.mode}"`,
    });
  }

  // Model alias & 3-level default resolution (10 §6 + research/agent-center-engine-defaults)
  let rawFrontmatterModel: string | undefined;
  if (data['model'] !== undefined) {
    if (typeof data['model'] === 'string') {
      rawFrontmatterModel = data['model'].trim() || undefined;
    } else {
      diags.push({
        severity: 'error',
        code: 'CONFIG_SCHEMA_INVALID',
        kind: 'agents',
        id,
        ...(path ? { path } : {}),
        message: 'Agent "model" frontmatter field must be a string',
      });
    }
  }

  let resolvedModel: string | undefined;
  let modelSource: ModelResolutionSource | undefined;
  let modelAlias: string | undefined;

  if (engine && VALID_ENGINE_IDS.includes(engine)) {
    const modelRes = resolveModelForEngine({
      engine,
      ...(rawFrontmatterModel !== undefined ? { explicitModel: rawFrontmatterModel } : {}),
      settings,
      ...(opts.listedModels?.[engine] ? { listedModels: opts.listedModels[engine] } : {}),
    });
    if (!modelRes.ok) {
      diags.push({
        severity: 'error',
        code: modelRes.error.code,
        kind: 'agents',
        id,
        ...(path ? { path } : {}),
        message: modelRes.error.message,
      });
    } else {
      resolvedModel = modelRes.resolved;
      modelSource = modelRes.source;
      modelAlias = modelRes.aliasName;
      if (modelRes.warning) {
        diags.push({
          severity: 'warning',
          code: modelRes.warning.code,
          kind: 'agents',
          id,
          ...(path ? { path } : {}),
          message: modelRes.warning.message,
        });
      }
    }
  }

  if (diags.some((d) => d.severity === 'error')) {
    return { id: asAgentId(id), status: 'invalid', layer, etag, rawMarkdown: rawText, diagnostics: diags };
  }

  const rawTimeouts = (data['timeouts'] as Record<string, unknown> | undefined) ?? {};
  const timeouts = {
    idleSec: typeof rawTimeouts['idleSec'] === 'number' ? rawTimeouts['idleSec'] : settings.timeouts.idleSec,
    hardSec:
      rawTimeouts['hardSec'] === null || typeof rawTimeouts['hardSec'] === 'number'
        ? (rawTimeouts['hardSec'] as number | null)
        : settings.timeouts.hardSec,
  };

  const personaBytes = new TextEncoder().encode(fm.value.body);
  if (!engine)
    return { id: asAgentId(id), status: 'invalid', layer, etag, rawMarkdown: rawText, diagnostics: diags };
  const current = profiles && activeModelProfile(profiles);
  const modelConfig =
    current?.modelConfig ?? (isModelConfig(data['modelConfig']) ? data['modelConfig'] : undefined);
  const profileConfig = { ...(rawFrontmatterModel ? { model: rawFrontmatterModel } : {}), ...modelConfig };
  const catalog = opts.modelCatalogFor?.(engine);
  const selection = resolveModelConfig({
    engine,
    ...(catalog ? { catalog } : {}),
    settings,
    profile: current ?? { engine, modelConfig: profileConfig },
  });
  if (!selection.ok && (opts.modelCatalogFor || selection.error.code !== 'MODEL_CATALOG_UNAVAILABLE')) {
    diags.push({
      severity: 'error',
      code: selection.error.code,
      kind: 'agents',
      id,
      message: selection.error.message,
    });
    return { id: asAgentId(id), status: 'invalid', layer, etag, rawMarkdown: rawText, diagnostics: diags };
  }
  const config: AgentConfig = {
    ...(selection.ok ? { resolvedModelConfig: selection.value } : {}),
    modelProfiles: profiles ?? defaultModelProfiles(engine, profileConfig),
    ...(modelConfig ? { modelConfig } : {}),
    schemaVersion: (data['schemaVersion'] as number) ?? 1,
    id: asAgentId(id),
    name: data['name'] as string,
    engine: engine!,
    ...(resolvedModel !== undefined ? { model: resolvedModel } : {}),
    ...(rawFrontmatterModel !== undefined ? { rawModel: rawFrontmatterModel } : {}),
    ...(modelSource !== undefined ? { modelSource } : {}),
    ...(modelAlias !== undefined ? { modelAlias } : {}),
    permission,
    timeouts,
    studioAccess: Array.isArray(data['studioAccess']) ? (data['studioAccess'] as string[]) : [],
    requiredLocks: Array.isArray(data['requiredLocks']) ? (data['requiredLocks'] as string[]) : [],
    ...(data['assets'] && typeof data['assets'] === 'object' ? { assets: data['assets'] as AssetsRef } : {}),
    ...(typeof data['description'] === 'string' ? { description: data['description'] } : {}),
    ...(Array.isArray(data['tags']) ? { tags: data['tags'] as string[] } : {}),
    persona: fm.value.body,
    personaRef: {
      sha256: sha256Hex(personaBytes),
      size: personaBytes.byteLength,
      mime: 'text/markdown',
    },
    layer,
  };

  return {
    id: asAgentId(id),
    status: 'valid',
    layer,
    etag,
    config,
    rawMarkdown: rawText,
    diagnostics: diags,
  };
}

function scanAgentsLayer(
  dir: string,
  layer: ConfigLayer,
  settings: SettingsConfig,
  opts: LoadConfigOptions,
  out: Map<AgentId, AgentCatalogEntry>,
  diags: ConfigDiagnostic[],
): void {
  if (!existsSync(dir)) return;
  const seenLower = new Map<string, string>();
  for (const file of readdirSync(dir)) {
    const full = join(dir, file);
    if (file.endsWith('.json')) {
      diags.push({
        severity: 'error',
        code: 'CONFIG_LEGACY_FORMAT',
        kind: 'agents',
        id: file.slice(0, -5),
        path: full,
        message: `Legacy JSON agent file "${file}" ignored; migrate to Markdown`,
      });
      continue;
    }
    if (!file.endsWith('.md')) continue;
    const id = file.slice(0, -3);
    const lower = id.toLowerCase();
    if (seenLower.has(lower)) {
      diags.push({
        severity: 'error',
        code: 'CONFIG_DUPLICATE_ID',
        kind: 'agents',
        id,
        path: full,
        message: `Duplicate agent id "${id}" (collides with "${seenLower.get(lower)}")`,
      });
      continue;
    }
    seenLower.set(lower, id);
    const rawText = readFileSync(full, 'utf8');
    const entry = parseAgentMarkdown(id, rawText, layer, settings, opts, full);
    diags.push(...entry.diagnostics);
    out.set(entry.id, entry);
  }
}

const VALID_CANVAS_ISOLATIONS = new Set<CanvasIsolation>(['shared', 'parallel', 'direct']);
const VALID_LOCK_POLICIES = new Set<LockPolicy>(['none', 'advisory', 'strict']);
const VALID_LANDING_MODES = new Set<LandingMode>(['merge_local', 'push_branch', 'keep_branch']);
const VALID_GATE_POLICIES = new Set<GatePolicy>(['required', 'optional', 'none']);
const VALID_ASSIST_MODES = new Set<AssistMode>(['off', 'propose', 'auto']);

export function parseWorkTypeJson(
  id: string,
  rawJson: string,
  layer: ConfigLayer,
  path?: string,
): WorkTypeCatalogEntry {
  const etag = sha256Hex(rawJson);
  const diags: ConfigDiagnostic[] = [];
  if (!VALID_ID_RE.test(id)) {
    diags.push({
      severity: 'error',
      code: 'CONFIG_SCHEMA_INVALID',
      kind: 'work-types',
      id,
      ...(path ? { path } : {}),
      message: `Invalid work-type id "${id}"`,
    });
  }

  let parsed: Record<string, unknown>;
  try {
    const raw = JSON.parse(rawJson) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      diags.push({
        severity: 'error',
        code: 'CONFIG_SCHEMA_INVALID',
        kind: 'work-types',
        id,
        ...(path ? { path } : {}),
        message: 'Work type JSON must be an object',
      });
      return { id, status: 'invalid', layer, etag, rawJson, diagnostics: diags };
    }
    parsed = raw as Record<string, unknown>;
  } catch (cause) {
    diags.push({
      severity: 'error',
      code: 'CONFIG_PARSE_ERROR',
      kind: 'work-types',
      id,
      ...(path ? { path } : {}),
      message: cause instanceof Error ? cause.message : 'Invalid JSON in work-type',
    });
    return { id, status: 'invalid', layer, etag, rawJson, diagnostics: diags };
  }

  const mig = migrateConfigInMemory('work-types', parsed);
  if (!mig.ok) {
    diags.push({
      severity: 'error',
      code: mig.code,
      kind: 'work-types',
      id,
      ...(path ? { path } : {}),
      message: mig.message,
    });
    return { id, status: 'invalid', layer, etag, rawJson, diagnostics: diags };
  }
  const data = mig.data;
  if (data['id'] !== undefined && data['id'] !== id) {
    diags.push({
      severity: 'error',
      code: 'CONFIG_ID_MISMATCH',
      kind: 'work-types',
      id,
      ...(path ? { path } : {}),
      message: `WorkType id "${String(data['id'])}" does not match filename "${id}"`,
    });
  }
  if (typeof data['name'] !== 'string' || data['name'].trim() === '') {
    diags.push({
      severity: 'error',
      code: 'CONFIG_SCHEMA_INVALID',
      kind: 'work-types',
      id,
      ...(path ? { path } : {}),
      message: 'WorkType requires non-empty "name"',
    });
  }

  const rawSettings =
    data['defaultSettings'] &&
    typeof data['defaultSettings'] === 'object' &&
    !Array.isArray(data['defaultSettings'])
      ? (data['defaultSettings'] as Record<string, unknown>)
      : {};

  const isolation =
    typeof rawSettings['isolation'] === 'string' &&
    VALID_CANVAS_ISOLATIONS.has(rawSettings['isolation'] as CanvasIsolation)
      ? (rawSettings['isolation'] as CanvasIsolation)
      : DEFAULT_WORK_EXECUTION_SETTINGS.isolation;
  const lockPolicy =
    typeof rawSettings['lockPolicy'] === 'string' &&
    VALID_LOCK_POLICIES.has(rawSettings['lockPolicy'] as LockPolicy)
      ? (rawSettings['lockPolicy'] as LockPolicy)
      : DEFAULT_WORK_EXECUTION_SETTINGS.lockPolicy;
  const landingMode =
    typeof rawSettings['landingMode'] === 'string' &&
    VALID_LANDING_MODES.has(rawSettings['landingMode'] as LandingMode)
      ? (rawSettings['landingMode'] as LandingMode)
      : DEFAULT_WORK_EXECUTION_SETTINGS.landingMode;
  const gatePolicy =
    typeof rawSettings['gatePolicy'] === 'string' &&
    VALID_GATE_POLICIES.has(rawSettings['gatePolicy'] as GatePolicy)
      ? (rawSettings['gatePolicy'] as GatePolicy)
      : DEFAULT_WORK_EXECUTION_SETTINGS.gatePolicy;
  const branchAssist =
    typeof rawSettings['branchAssist'] === 'string' &&
    VALID_ASSIST_MODES.has(rawSettings['branchAssist'] as AssistMode)
      ? (rawSettings['branchAssist'] as AssistMode)
      : DEFAULT_WORK_EXECUTION_SETTINGS.branchAssist;
  const joinAssist =
    typeof rawSettings['joinAssist'] === 'string' &&
    VALID_ASSIST_MODES.has(rawSettings['joinAssist'] as AssistMode)
      ? (rawSettings['joinAssist'] as AssistMode)
      : DEFAULT_WORK_EXECUTION_SETTINGS.joinAssist;
  const requiredLocks = Array.isArray(rawSettings['requiredLocks'])
    ? rawSettings['requiredLocks'].filter((x): x is string => typeof x === 'string' && x.trim() !== '')
    : DEFAULT_WORK_EXECUTION_SETTINGS.requiredLocks;
  const autoConfirmDrafts =
    typeof rawSettings['autoConfirmDrafts'] === 'boolean'
      ? rawSettings['autoConfirmDrafts']
      : DEFAULT_WORK_EXECUTION_SETTINGS.autoConfirmDrafts;

  let extraFacets: Record<string, FacetValue> | undefined;
  if (
    rawSettings['extraFacets'] &&
    typeof rawSettings['extraFacets'] === 'object' &&
    !Array.isArray(rawSettings['extraFacets'])
  ) {
    extraFacets = {};
    for (const [k, v] of Object.entries(rawSettings['extraFacets'] as Record<string, unknown>)) {
      if (v === null || typeof v === 'string' || typeof v === 'boolean' || typeof v === 'number') {
        extraFacets[k] = v;
      }
    }
  }

  if (diags.some((d) => d.severity === 'error')) {
    return { id, status: 'invalid', layer, etag, rawJson, diagnostics: diags };
  }

  const defaultSettings: WorkExecutionSettings = {
    ...(isRecoveryPolicy(rawSettings['recovery']) ? { recovery: rawSettings['recovery'] } : {}),
    isolation,
    lockPolicy,
    requiredLocks,
    landingMode,
    gatePolicy,
    ...(Number.isSafeInteger(rawSettings['maxConcurrentWorks']) &&
    Number(rawSettings['maxConcurrentWorks']) > 0
      ? { maxConcurrentWorks: Number(rawSettings['maxConcurrentWorks']) }
      : {}),
    ...(Number.isSafeInteger(rawSettings['maxRelayRounds']) && Number(rawSettings['maxRelayRounds']) > 0
      ? { maxRelayRounds: Number(rawSettings['maxRelayRounds']) }
      : {}),
    branchAssist,
    joinAssist,
    autoConfirmDrafts,
    ...(extraFacets && Object.keys(extraFacets).length > 0 ? { extraFacets } : {}),
  };

  const config: WorkTypeConfig = {
    schemaVersion: (data['schemaVersion'] as number) ?? 1,
    id,
    name: (data['name'] as string).trim(),
    description: typeof data['description'] === 'string' ? data['description'] : '',
    layer,
    defaultSettings,
    ...(typeof data['defaultAgentId'] === 'string' && data['defaultAgentId'].trim()
      ? { defaultAgentId: asAgentId(data['defaultAgentId'].trim()) }
      : {}),
    ...(Array.isArray(data['promptAssets'])
      ? { promptAssets: data['promptAssets'].filter((x): x is string => typeof x === 'string') }
      : {}),
    ...(Array.isArray(data['tags'])
      ? { tags: data['tags'].filter((x): x is string => typeof x === 'string') }
      : {}),
  };

  return {
    id,
    status: 'valid',
    layer,
    etag,
    config,
    rawJson,
    diagnostics: diags,
  };
}

function parseThemeJson(
  id: string,
  rawJson: string,
  layer: ThemeLayer,
  sourcePath?: string,
): ThemeCatalogEntry {
  const etag = sha256Hex(rawJson);
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (cause) {
    return {
      id,
      status: 'invalid',
      layer,
      etag,
      ...(sourcePath ? { sourcePath } : {}),
      rawJson,
      diagnostics: [
        {
          severity: 'error',
          code: 'CONFIG_PARSE_ERROR',
          kind: 'themes',
          id,
          ...(sourcePath ? { path: sourcePath } : {}),
          message: cause instanceof Error ? cause.message : 'Invalid JSON in theme',
        },
      ],
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      id,
      status: 'invalid',
      layer,
      etag,
      ...(sourcePath ? { sourcePath } : {}),
      rawJson,
      diagnostics: [
        {
          severity: 'error',
          code: 'CONFIG_SCHEMA_INVALID',
          kind: 'themes',
          id,
          ...(sourcePath ? { path: sourcePath } : {}),
          message: 'Theme JSON root must be an object',
        },
      ],
    };
  }

  const mig = migrateConfigInMemory('themes', parsed as Record<string, unknown>);
  if (!mig.ok) {
    return {
      id,
      status: 'invalid',
      layer,
      etag,
      ...(sourcePath ? { sourcePath } : {}),
      rawJson,
      diagnostics: [
        {
          severity: 'error',
          code: mig.code,
          kind: 'themes',
          id,
          ...(sourcePath ? { path: sourcePath } : {}),
          message: mig.message,
        },
      ],
    };
  }

  const res = validateThemeConfig(mig.data, {
    ...(layer === 'external' ? {} : { expectedId: id }),
    ...(sourcePath ? { path: sourcePath } : {}),
  });
  if (!res.ok) {
    return {
      id,
      status: 'invalid',
      layer,
      etag,
      ...(sourcePath ? { sourcePath } : {}),
      rawJson,
      diagnostics: res.diagnostics,
    };
  }

  return {
    id: layer === 'external' ? res.config.id : id,
    status: 'valid',
    layer,
    etag,
    ...(sourcePath ? { sourcePath } : {}),
    config: res.config,
    rawJson,
    diagnostics: res.warnings,
  };
}

function scanThemesLayer(dir: string, out: Map<string, ThemeCatalogEntry>, diags: ConfigDiagnostic[]): void {
  if (!existsSync(dir)) return;
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json')) continue;
    const id = file.slice(0, -5);
    const full = join(dir, file);
    let rawJson: string;
    try {
      rawJson = readFileSync(full, 'utf8');
    } catch (cause) {
      const diag: ConfigDiagnostic = {
        severity: 'error',
        code: 'CONFIG_UNREADABLE',
        kind: 'themes',
        id,
        path: full,
        message: cause instanceof Error ? cause.message : 'Cannot read theme file',
      };
      diags.push(diag);
      out.set(id, {
        id,
        status: 'invalid',
        layer: 'global',
        etag: '',
        sourcePath: full,
        diagnostics: [diag],
      });
      continue;
    }
    const entry = parseThemeJson(id, rawJson, 'global', full);
    diags.push(...entry.diagnostics);
    out.set(id, entry);
  }
}

function scanWorkTypesLayer(
  dir: string,
  layer: ConfigLayer,
  out: Map<string, WorkTypeCatalogEntry>,
  diags: ConfigDiagnostic[],
): void {
  if (!existsSync(dir)) return;
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json')) continue;
    const id = file.slice(0, -5);
    const full = join(dir, file);
    const rawJson = readFileSync(full, 'utf8');
    const entry = parseWorkTypeJson(id, rawJson, layer, full);
    diags.push(...entry.diagnostics);
    out.set(id, entry);
  }
}

function scanPromptTreesLayer(
  dir: string,
  layer: ConfigLayer,
  out: Map<string, PromptTreeCatalogEntry>,
  diags: ConfigDiagnostic[],
): void {
  if (!existsSync(dir)) return;
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json')) continue;
    const id = file.slice(0, -5);
    const full = join(dir, file);
    const rawJson = readFileSync(full, 'utf8');
    const entry = parsePromptTreeJson(id, rawJson, layer, full);
    diags.push(...entry.diagnostics);
    out.set(id, entry);
  }
}

export function parsePromptTreeJson(
  id: string,
  rawJson: string,
  layer: ConfigLayer,
  path?: string,
): PromptTreeCatalogEntry {
  const etag = sha256Hex(rawJson);
  const itemDiags: ConfigDiagnostic[] = [];
  if (!VALID_ID_RE.test(id)) {
    itemDiags.push({
      severity: 'error',
      code: 'CONFIG_SCHEMA_INVALID',
      kind: 'prompt-trees',
      id,
      ...(path ? { path } : {}),
      message: `Invalid prompt-tree id "${id}"`,
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (cause) {
    itemDiags.push({
      severity: 'error',
      code: 'CONFIG_PARSE_ERROR',
      kind: 'prompt-trees',
      id,
      ...(path ? { path } : {}),
      message: cause instanceof Error ? cause.message : 'Invalid JSON in prompt-tree',
    });
    return { id, status: 'invalid', layer, etag, rawJson, diagnostics: itemDiags };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    itemDiags.push({
      severity: 'error',
      code: 'CONFIG_SCHEMA_INVALID',
      kind: 'prompt-trees',
      id,
      ...(path ? { path } : {}),
      message: 'PromptTree JSON must be an object',
    });
    return { id, status: 'invalid', layer, etag, rawJson, diagnostics: itemDiags };
  }
  const mig = migrateConfigInMemory('prompt-trees', parsed as Record<string, unknown>);
  if (!mig.ok) {
    itemDiags.push({
      severity: 'error',
      code: mig.code,
      kind: 'prompt-trees',
      id,
      ...(path ? { path } : {}),
      message: mig.message,
    });
    return { id, status: 'invalid', layer, etag, rawJson, diagnostics: itemDiags };
  }
  const config: AssistantPromptTreeConfig | null = normalizeAssistantPromptTreeConfig(mig.data, id);
  if (!config) {
    itemDiags.push({
      severity: 'error',
      code: 'CONFIG_SCHEMA_INVALID',
      kind: 'prompt-trees',
      id,
      ...(path ? { path } : {}),
      message: 'PromptTree JSON requires a "nodes" array',
    });
    return { id, status: 'invalid', layer, etag, rawJson, diagnostics: itemDiags };
  }
  if (itemDiags.some((d) => d.severity === 'error')) {
    return { id, status: 'invalid', layer, etag, rawJson, diagnostics: itemDiags };
  }
  return {
    id,
    status: 'valid',
    layer,
    etag,
    config,
    rawJson,
    diagnostics: itemDiags,
  };
}

export function validateFlowJsonContent(opts: {
  readonly content: string;
  readonly expectedId?: string;
  readonly compileEnv: CompileEnv;
  readonly canvasJson?: string;
  readonly fullPath?: string;
}): {
  readonly doc?: FlowDocument;
  readonly diagnostics: readonly ConfigDiagnostic[];
} {
  const itemDiags: ConfigDiagnostic[] = [];
  const diagId = opts.expectedId;
  let parsed: unknown;
  try {
    parsed = JSON.parse(opts.content);
  } catch (cause) {
    itemDiags.push({
      severity: 'error',
      code: 'CONFIG_PARSE_ERROR',
      kind: 'flows',
      ...(diagId ? { id: diagId } : {}),
      ...(opts.fullPath ? { path: opts.fullPath } : {}),
      message: cause instanceof Error ? cause.message : 'Invalid JSON in flow',
    });
    return { diagnostics: itemDiags };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    itemDiags.push({
      severity: 'error',
      code: 'CONFIG_SCHEMA_INVALID',
      kind: 'flows',
      ...(diagId ? { id: diagId } : {}),
      ...(opts.fullPath ? { path: opts.fullPath } : {}),
      message: 'Flow document must be a JSON object',
    });
    return { diagnostics: itemDiags };
  }
  const mig = migrateConfigInMemory('flows', parsed as Record<string, unknown>);
  if (!mig.ok) {
    itemDiags.push({
      severity: 'error',
      code: mig.code,
      kind: 'flows',
      ...(diagId ? { id: diagId } : {}),
      ...(opts.fullPath ? { path: opts.fullPath } : {}),
      message: mig.message,
    });
    return { diagnostics: itemDiags };
  }
  const doc = mig.data as unknown as FlowDocument;
  const effectiveId = diagId ?? (typeof doc.id === 'string' ? doc.id : undefined);
  if (typeof doc.id !== 'string' || !VALID_ID_RE.test(doc.id)) {
    itemDiags.push({
      severity: 'error',
      code: 'CONFIG_SCHEMA_INVALID',
      kind: 'flows',
      ...(effectiveId ? { id: effectiveId } : {}),
      ...(opts.fullPath ? { path: opts.fullPath } : {}),
      message: `Invalid flow id "${String(doc.id ?? '')}"`,
    });
  } else if (opts.expectedId && doc.id !== opts.expectedId) {
    itemDiags.push({
      severity: 'error',
      code: 'CONFIG_ID_MISMATCH',
      kind: 'flows',
      id: opts.expectedId,
      ...(opts.fullPath ? { path: opts.fullPath } : {}),
      message: `Flow id "${doc.id}" does not match filename "${opts.expectedId}"`,
    });
  }
  if (doc.profile !== 'canvas' && doc.profile !== 'lite' && doc.profile !== 'blueprint') {
    itemDiags.push({
      severity: 'error',
      code: 'CONFIG_SCHEMA_INVALID',
      kind: 'flows',
      ...(effectiveId ? { id: effectiveId } : {}),
      ...(opts.fullPath ? { path: opts.fullPath } : {}),
      message: `不支持的子规划格式 "${String(doc.profile ?? '')}"`,
    });
    return { diagnostics: itemDiags };
  }
  if (
    doc.executionMode !== undefined &&
    doc.executionMode !== 'inherit' &&
    doc.executionMode !== 'target_direct'
  ) {
    itemDiags.push({
      severity: 'error',
      code: 'CONFIG_SCHEMA_INVALID',
      kind: 'flows',
      ...(effectiveId ? { id: effectiveId } : {}),
      ...(opts.fullPath ? { path: opts.fullPath } : {}),
      message: `Flow executionMode must be "inherit" or "target_direct", got "${String(doc.executionMode)}"`,
    });
  }
  if (!Array.isArray(doc.nodes) || !Array.isArray(doc.edges)) {
    itemDiags.push({
      severity: 'error',
      code: 'CONFIG_SCHEMA_INVALID',
      kind: 'flows',
      ...(effectiveId ? { id: effectiveId } : {}),
      ...(opts.fullPath ? { path: opts.fullPath } : {}),
      message: 'Flow document must contain "nodes" and "edges" arrays',
    });
    return { diagnostics: itemDiags };
  }

  if (
    (doc.relay !== undefined && !validRelay(doc.relay)) ||
    (doc.relays !== undefined &&
      (doc.relay !== undefined || !Array.isArray(doc.relays) || !doc.relays.every(validRelay)))
  ) {
    itemDiags.push({
      severity: 'error',
      kind: 'flows',
      code: 'CONFIG_SCHEMA_INVALID',
      message: '请使用一种接力配置，并为每一棒填写有效的指令或提示词资产',
    });
  }
  if (doc.subPlan !== undefined) {
    if (!validSubPlan(doc.subPlan) || doc.nodes.length || doc.edges.length)
      itemDiags.push({
        severity: 'error',
        kind: 'flows',
        code: 'CONFIG_SCHEMA_INVALID',
        message: '子规划节点或依赖无效，请检查引用、顺序和循环依赖',
      });
    return { doc, diagnostics: itemDiags };
  }
  const compiled = compile({ kind: 'document', document: doc }, doc.profile, opts.compileEnv);
  if (!compiled.ok) {
    for (const d of compiled.error) {
      const atSuffix = d.at
        ? ` [${[d.at.nodeId ? `node:${d.at.nodeId}` : '', d.at.edgeId ? `edge:${d.at.edgeId}` : '', d.at.pin ? `pin:${d.at.pin}` : ''].filter(Boolean).join(', ')}]`
        : '';
      itemDiags.push({
        severity: d.severity,
        code: d.code,
        kind: 'flows',
        ...(effectiveId ? { id: effectiveId } : {}),
        ...(opts.fullPath ? { path: opts.fullPath } : {}),
        message: `${d.message}${atSuffix}`,
      });
    }
  }

  if (opts.canvasJson !== undefined) {
    try {
      const canvasParsed = JSON.parse(opts.canvasJson) as Partial<CanvasDocument>;
      if (
        canvasParsed &&
        typeof canvasParsed === 'object' &&
        canvasParsed.nodes &&
        typeof canvasParsed.nodes === 'object'
      ) {
        const sidecarDiags = validateCanvasSidecar(doc, {
          schemaVersion: typeof canvasParsed.schemaVersion === 'number' ? canvasParsed.schemaVersion : 1,
          flowId: typeof canvasParsed.flowId === 'string' ? canvasParsed.flowId : doc.id,
          nodes: canvasParsed.nodes,
          ...(canvasParsed.edges ? { edges: canvasParsed.edges } : {}),
          ...(canvasParsed.stages ? { stages: canvasParsed.stages } : {}),
          ...(canvasParsed.viewport ? { viewport: canvasParsed.viewport } : {}),
        });
        for (const sd of sidecarDiags) {
          itemDiags.push({
            severity: sd.severity,
            code: sd.code,
            kind: 'flows',
            ...(effectiveId ? { id: effectiveId } : {}),
            ...(opts.fullPath ? { path: opts.fullPath } : {}),
            message: sd.message,
          });
        }
      }
    } catch {
      itemDiags.push({
        severity: 'warning',
        code: 'FLOW_CANVAS_INVALID',
        kind: 'flows',
        ...(effectiveId ? { id: effectiveId } : {}),
        ...(opts.fullPath ? { path: opts.fullPath } : {}),
        message: 'Canvas sidecar JSON is invalid and will be ignored',
      });
    }
  }

  return { doc, diagnostics: itemDiags };
}

function scanFlowsLayer(
  dir: string,
  layer: ConfigLayer,
  compileEnv: CompileEnv,
  out: Map<string, FlowCatalogEntry>,
  diags: ConfigDiagnostic[],
): void {
  if (!existsSync(dir)) return;
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json') || file.endsWith('.canvas.json')) continue;
    const id = file.slice(0, -5);
    const full = join(dir, file);
    const rawJson = readFileSync(full, 'utf8');
    const etag = sha256Hex(rawJson);
    const canvasPath = join(dir, `${id}.canvas.json`);
    const canvasJson = existsSync(canvasPath) ? readFileSync(canvasPath, 'utf8') : undefined;
    const canvasEtag = canvasJson !== undefined ? sha256Hex(canvasJson) : undefined;
    const validated = validateFlowJsonContent({
      content: rawJson,
      expectedId: id,
      compileEnv,
      ...(canvasJson !== undefined ? { canvasJson } : {}),
      fullPath: full,
    });
    const itemDiags = validated.diagnostics;
    const doc = validated.doc;
    const profile = doc?.profile;
    const name = typeof doc?.name === 'string' && doc.name.trim() ? doc.name.trim() : undefined;
    const description =
      typeof doc?.description === 'string' && doc.description.trim() ? doc.description.trim() : undefined;
    const nodeCount = Array.isArray(doc?.nodes)
      ? doc.nodes.filter((n) => n.kind !== 'start' && n.kind !== 'end').length
      : undefined;
    diags.push(...itemDiags);
    out.set(id, {
      id,
      ...(name ? { name } : {}),
      ...(description ? { description } : {}),
      ...(nodeCount !== undefined ? { nodeCount } : {}),
      status: itemDiags.some((d) => d.severity === 'error') ? 'invalid' : 'valid',
      layer,
      ...(profile ? { profile } : {}),
      ...(doc?.executionMode ? { executionMode: doc.executionMode } : {}),
      etag,
      rawJson,
      ...(canvasJson !== undefined ? { canvasJson } : {}),
      ...(canvasEtag !== undefined ? { canvasEtag } : {}),
      diagnostics: itemDiags,
    });
  }
}

const MAX_SKILL_EXTRA_BYTES = 128 * 1024;

function readSkillExtraFile(fullPath: string, relPath: string): AssetExtraFile {
  try {
    const { size, mtimeMs } = statSync(fullPath);
    if (size > MAX_SKILL_EXTRA_BYTES)
      return { relPath, content: '', skipped: 'too_large', etag: sha256Hex(`${size}:${mtimeMs}`) };
    const bytes = readFileSync(fullPath);
    const etag = sha256Hex(bytes);
    return isUtf8(bytes) && !bytes.includes(0)
      ? { relPath, content: bytes.toString('utf8'), etag }
      : { relPath, content: bytes.toString('base64'), encoding: 'base64', etag };
  } catch {
    return { relPath, content: '', skipped: 'unreadable' };
  }
}

export function collectSkillExtraFiles(skillDir: string, baseDir = skillDir): AssetExtraFile[] {
  const out: AssetExtraFile[] = [];
  try {
    for (const entry of readdirSync(skillDir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const full = join(skillDir, entry.name);
      if (entry.isDirectory()) {
        out.push(...collectSkillExtraFiles(full, baseDir));
      } else {
        const relPath = relative(baseDir, full).replace(/\\/g, '/');
        if (relPath.toLowerCase() === 'skill.md') continue;
        out.push(readSkillExtraFile(full, relPath));
      }
    }
  } catch {
    // ignore unreadable directory
  }
  return out.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

function parseSingleAssetItem(opts: {
  readonly id: string;
  readonly kind: AssetKindKey;
  readonly layer: ConfigLayer;
  readonly raw: string;
  readonly fullPath?: string;
  readonly extraFiles?: readonly AssetExtraFile[];
}): { readonly item: ResolvedAssetItem; readonly diagnostics: readonly ConfigDiagnostic[] } {
  const { id, kind, layer, raw, fullPath, extraFiles } = opts;
  const itemDiags: ConfigDiagnostic[] = [];
  if (!VALID_ID_RE.test(id)) {
    itemDiags.push({
      severity: 'error',
      code: 'CONFIG_SCHEMA_INVALID',
      kind: 'assets',
      id: `${kind}/${id}`,
      ...(fullPath ? { path: fullPath } : {}),
      message: `Invalid asset id "${id}" in ${kind}`,
    });
  }
  let meta: Record<string, unknown> | undefined;
  let content = raw;
  if (kind === 'mcp') {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        meta = { __invalid: true };
        itemDiags.push({
          severity: 'error',
          code: 'CONFIG_SCHEMA_INVALID',
          kind: 'assets',
          id: `${kind}/${id}`,
          ...(fullPath ? { path: fullPath } : {}),
          message: 'MCP manifest JSON must be an object',
        });
      } else {
        meta = parsed as Record<string, unknown>;
      }
    } catch (cause) {
      meta = { __invalid: true };
      itemDiags.push({
        severity: 'error',
        code: 'CONFIG_PARSE_ERROR',
        kind: 'assets',
        id: `${kind}/${id}`,
        ...(fullPath ? { path: fullPath } : {}),
        message: cause instanceof Error ? cause.message : 'Invalid JSON in MCP manifest',
      });
    }
  } else {
    const fm = parseMarkdownFrontmatter(raw);
    if (fm.ok) {
      meta = fm.value.data;
      content = fm.value.body;
    } else if (raw.trimStart().startsWith('---')) {
      itemDiags.push({
        severity: 'error',
        code: fm.code,
        kind: 'assets',
        id: `${kind}/${id}`,
        ...(fullPath ? { path: fullPath } : {}),
        message: fm.message,
      });
    }
  }
  const sha = sha256Hex(raw);
  const item: ResolvedAssetItem = {
    id,
    kind,
    layer,
    content,
    rawContent: raw,
    sha256: sha,
    etag: sha,
    status: itemDiags.some((d) => d.severity === 'error') ? 'invalid' : 'valid',
    ...(itemDiags.length > 0 ? { diagnostics: itemDiags } : {}),
    ...(extraFiles && extraFiles.length > 0 ? { extraFiles } : {}),
    ...(meta ? { meta } : {}),
  };
  return { item, diagnostics: itemDiags };
}

function scanAssetsLayer(
  dir: string,
  layer: ConfigLayer,
  out: Record<AssetKindKey, Map<string, ResolvedAssetItem>>,
  diags: ConfigDiagnostic[],
): void {
  for (const kind of ['prompts', 'rules', 'skills', 'mcp'] as const) {
    const sub = join(dir, kind);
    if (!existsSync(sub)) continue;
    if (kind === 'skills') {
      const seen = new Set<string>();
      for (const entry of readdirSync(sub, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const skillDir = join(sub, entry.name);
        const skillFile = join(skillDir, 'SKILL.md');
        if (!existsSync(skillFile)) continue;
        const id = entry.name;
        seen.add(id);
        const raw = readFileSync(skillFile, 'utf8');
        const extraFiles = collectSkillExtraFiles(skillDir);
        const parsed = parseSingleAssetItem({ id, kind, layer, raw, fullPath: skillFile, extraFiles });
        diags.push(...parsed.diagnostics);
        out.skills.set(id, parsed.item);
      }
      for (const entry of readdirSync(sub, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
        const id = entry.name.slice(0, -3);
        if (seen.has(id)) continue;
        const full = join(sub, entry.name);
        const raw = readFileSync(full, 'utf8');
        const parsed = parseSingleAssetItem({ id, kind, layer, raw, fullPath: full });
        diags.push(...parsed.diagnostics);
        out.skills.set(id, parsed.item);
      }
      continue;
    }

    const ext = kind === 'mcp' ? '.json' : '.md';
    for (const file of readdirSync(sub)) {
      if (!file.endsWith(ext)) continue;
      const id = file.slice(0, -ext.length);
      const full = join(sub, file);
      const raw = readFileSync(full, 'utf8');
      const parsed = parseSingleAssetItem({ id, kind, layer, raw, fullPath: full });
      diags.push(...parsed.diagnostics);
      out[kind].set(id, parsed.item);
    }
  }
}

function emptyAssetKindMap(): Record<AssetKindKey, Map<string, ResolvedAssetItem>> {
  return {
    prompts: new Map(),
    rules: new Map(),
    skills: new Map(),
    mcp: new Map(),
  };
}

function flattenAssetKindMap(
  byKind: Record<AssetKindKey, Map<string, ResolvedAssetItem>>,
): ResolvedAssetItem[] {
  return [
    ...[...byKind.prompts.values()].sort((a, b) => a.id.localeCompare(b.id)),
    ...[...byKind.rules.values()].sort((a, b) => a.id.localeCompare(b.id)),
    ...[...byKind.skills.values()].sort((a, b) => a.id.localeCompare(b.id)),
    ...[...byKind.mcp.values()].sort((a, b) => a.id.localeCompare(b.id)),
  ];
}

export function loadConfigSnapshot(opts: LoadConfigOptions): ConfigSnapshot {
  const diags: ConfigDiagnostic[] = [];
  const globalConfigDir = join(opts.homeDir, 'config');
  const { settings, etag: settingsEtag } = parseSettingsFile(
    join(globalConfigDir, 'settings.json'),
    opts.channel,
    diags,
  );
  const {
    workspaces,
    activeWorkspaceId: fileActiveWsId,
    etag: workspacesEtag,
  } = parseWorkspacesFile(join(globalConfigDir, 'workspaces.json'), diags);

  const globalLocks = settings.globalResourceLocks ?? [];
  for (const ws of workspaces) {
    for (const msg of validateWorkspaceLocksConfig(ws, globalLocks)) {
      diags.push({
        severity: 'error',
        code: 'CONFIG_SCHEMA_INVALID',
        kind: 'workspaces',
        id: ws.id,
        message: msg,
      });
    }
  }
  const workspacesById = new Map<WorkspaceId, WorkspaceConfig>(workspaces.map((w) => [w.id, w]));
  const activeWs = opts.activeWorkspaceId
    ? workspacesById.get(opts.activeWorkspaceId)
    : fileActiveWsId
      ? workspacesById.get(fileActiveWsId)
      : workspaces.length === 1
        ? workspaces[0]
        : undefined;

  const builtins = loadBuiltinFiles(opts.builtinDir);
  const builtinAgentsMap = new Map<AgentId, AgentCatalogEntry>();
  for (const [id, raw] of Object.entries(builtins.agents)) {
    const entry = parseAgentMarkdown(id, raw, 'builtin', settings, opts);
    diags.push(...entry.diagnostics);
    builtinAgentsMap.set(entry.id, entry);
  }
  const globalAgentsMap = new Map<AgentId, AgentCatalogEntry>();
  scanAgentsLayer(join(globalConfigDir, 'agents'), 'global', settings, opts, globalAgentsMap, diags);
  const workspaceAgentsMap = new Map<AgentId, AgentCatalogEntry>();
  if (activeWs) {
    const wsConfigDir = resolveWorkspaceConfigDir(opts.homeDir, activeWs);
    scanAgentsLayer(join(wsConfigDir, 'agents'), 'workspace', settings, opts, workspaceAgentsMap, diags);
  }

  const agentsMap = new Map(builtinAgentsMap);
  for (const layer of [globalAgentsMap, workspaceAgentsMap]) {
    for (const [id, entry] of layer) {
      const lower = agentsMap.get(id);
      // The source filter and the effective list need the same lineage, even for invalid overrides.
      const item = lower
        ? { ...entry, overridesLayers: [lower.layer, ...(lower.overridesLayers ?? [])] }
        : entry;
      layer.set(id, item);
      agentsMap.set(id, item);
    }
  }

  const prelimCompileAgents: Record<string, CompileAgentInfo> = {};
  for (const entry of agentsMap.values()) {
    if (entry.status === 'valid' && entry.config) {
      const caps = DEFAULT_ENGINE_CAPABILITIES[entry.config.engine];
      prelimCompileAgents[entry.id] = {
        id: asAgentRef(entry.id),
        status: 'valid',
        engine: entry.config.engine,
        ...(entry.config.model ? { model: entry.config.model } : {}),
        permission: entry.config.permission,
        capabilities: caps,
        requiredLocks: entry.config.requiredLocks,
      };
    } else {
      const errDiag = entry.diagnostics.find((d) => d.severity === 'error');
      prelimCompileAgents[entry.id] = {
        id: asAgentRef(entry.id),
        status: 'invalid',
        errorCode: errDiag?.code ?? 'AGENT_UNAVAILABLE',
        errorMessage: errDiag?.message ?? `Agent "${entry.id}" is unavailable`,
      };
    }
  }
  const prelimCompileWorkspaces: Record<string, CompileWorkspaceInfo> = {};
  for (const ws of workspaces) {
    const locksEnabled = isWorkspaceResourceLocksEnabled(ws);
    const effectiveLocks = locksEnabled
      ? getEffectiveWorkspaceResourceLocks(ws, { globalLocks: settings.globalResourceLocks ?? [] })
      : [];
    prelimCompileWorkspaces[ws.id] = {
      id: ws.id,
      ...(effectiveLocks.length > 0
        ? {
            resourceLockPatterns: effectiveLocks.map((r) => ({
              id: r.id,
              patterns: r.patterns ?? [r.id],
            })),
          }
        : {}),
    };
  }
  const prelimAliases: Record<string, Readonly<Record<string, string>>> = {};
  for (const [engId, cfg] of Object.entries(settings.engines)) {
    if (cfg.aliases) prelimAliases[engId] = cfg.aliases;
  }
  const flowCompileEnv: CompileEnv = {
    configGeneration: opts.generation,
    ...(activeWs ? { defaultWorkspaceId: activeWs.id } : {}),
    agents: prelimCompileAgents,
    workspaces: prelimCompileWorkspaces,
    modelAliases: prelimAliases,
    allowedSysOps: ['git.status', 'git.diffSummary', 'proc.shellExec'],
  };

  const globalFlowsMap = new Map<string, FlowCatalogEntry>();
  scanFlowsLayer(join(globalConfigDir, 'flows'), 'global', flowCompileEnv, globalFlowsMap, diags);
  const workspaceFlowsMap = new Map<string, FlowCatalogEntry>();
  if (activeWs) {
    const wsConfigDir = resolveWorkspaceConfigDir(opts.homeDir, activeWs);
    scanFlowsLayer(join(wsConfigDir, 'flows'), 'workspace', flowCompileEnv, workspaceFlowsMap, diags);
  }
  const flowsMap = new Map<string, FlowCatalogEntry>();
  for (const entry of globalFlowsMap.values()) {
    flowsMap.set(entry.id, entry);
  }
  for (const entry of workspaceFlowsMap.values()) {
    const overridesLayers: ConfigLayer[] = globalFlowsMap.has(entry.id) ? ['global'] : [];
    flowsMap.set(entry.id, {
      ...entry,
      ...(overridesLayers.length > 0 ? { overridesLayers } : {}),
    });
  }

  const workTypesMap = new Map<string, WorkTypeCatalogEntry>();
  for (const [id, raw] of Object.entries(builtins.workTypes)) {
    const entry = parseWorkTypeJson(id, raw, 'builtin');
    diags.push(...entry.diagnostics);
    workTypesMap.set(id, entry);
  }
  scanWorkTypesLayer(join(globalConfigDir, 'work-types'), 'global', workTypesMap, diags);
  if (activeWs) {
    const wsConfigDir = resolveWorkspaceConfigDir(opts.homeDir, activeWs);
    scanWorkTypesLayer(join(wsConfigDir, 'work-types'), 'workspace', workTypesMap, diags);
  }

  const builtinAssets = emptyAssetKindMap();
  for (const kind of ['prompts', 'rules', 'skills', 'mcp'] as const) {
    for (const [id, raw] of Object.entries(builtins.assets[kind])) {
      const parsed = parseSingleAssetItem({ id, kind, layer: 'builtin', raw });
      diags.push(...parsed.diagnostics);
      builtinAssets[kind].set(id, parsed.item);
    }
  }
  const globalAssets = emptyAssetKindMap();
  scanAssetsLayer(join(globalConfigDir, 'assets'), 'global', globalAssets, diags);
  const workspaceAssets = emptyAssetKindMap();
  if (activeWs) {
    const wsConfigDir = resolveWorkspaceConfigDir(opts.homeDir, activeWs);
    scanAssetsLayer(join(wsConfigDir, 'assets'), 'workspace', workspaceAssets, diags);
  }

  const assetsByKind = emptyAssetKindMap();
  for (const kind of ['prompts', 'rules', 'skills', 'mcp'] as const) {
    for (const item of builtinAssets[kind].values()) {
      assetsByKind[kind].set(item.id, item);
    }
    for (const item of globalAssets[kind].values()) {
      const overridesLayers: ConfigLayer[] = builtinAssets[kind].has(item.id) ? ['builtin'] : [];
      assetsByKind[kind].set(item.id, {
        ...item,
        ...(overridesLayers.length > 0 ? { overridesLayers } : {}),
      });
    }
    for (const item of workspaceAssets[kind].values()) {
      const overridesLayers: ConfigLayer[] = [];
      if (globalAssets[kind].has(item.id)) overridesLayers.push('global');
      if (builtinAssets[kind].has(item.id)) overridesLayers.push('builtin');
      assetsByKind[kind].set(item.id, {
        ...item,
        ...(overridesLayers.length > 0 ? { overridesLayers } : {}),
      });
    }
  }

  const builtinPromptTreesMap = new Map<string, PromptTreeCatalogEntry>();
  const defaultTree = getDefaultAssistantPromptTreeConfig();
  const defaultTreeJson = JSON.stringify(defaultTree, null, 2);
  builtinPromptTreesMap.set('assistant', {
    id: 'assistant',
    status: 'valid',
    layer: 'builtin',
    etag: sha256Hex(defaultTreeJson),
    config: defaultTree,
    rawJson: defaultTreeJson,
    diagnostics: [],
  });
  const globalPromptTreesMap = new Map<string, PromptTreeCatalogEntry>();
  scanPromptTreesLayer(join(globalConfigDir, 'prompt-trees'), 'global', globalPromptTreesMap, diags);
  const workspacePromptTreesMap = new Map<string, PromptTreeCatalogEntry>();
  if (activeWs) {
    const wsConfigDir = resolveWorkspaceConfigDir(opts.homeDir, activeWs);
    scanPromptTreesLayer(join(wsConfigDir, 'prompt-trees'), 'workspace', workspacePromptTreesMap, diags);
  }
  for (const layer of [globalPromptTreesMap, workspacePromptTreesMap]) {
    const entry = layer.get('assistant');
    if (entry?.config)
      layer.set('assistant', { ...entry, config: upgradeAssistantTree(entry.config, assetsByKind.prompts) });
  }
  const promptTreesMap = new Map<string, PromptTreeCatalogEntry>();
  for (const entry of builtinPromptTreesMap.values()) {
    promptTreesMap.set(entry.id, entry);
  }
  for (const entry of globalPromptTreesMap.values()) {
    const overridesLayers: ConfigLayer[] = builtinPromptTreesMap.has(entry.id) ? ['builtin'] : [];
    promptTreesMap.set(entry.id, {
      ...entry,
      ...(overridesLayers.length > 0 ? { overridesLayers } : {}),
    });
  }
  for (const entry of workspacePromptTreesMap.values()) {
    const overridesLayers: ConfigLayer[] = [];
    if (globalPromptTreesMap.has(entry.id)) overridesLayers.push('global');
    if (builtinPromptTreesMap.has(entry.id)) overridesLayers.push('builtin');
    promptTreesMap.set(entry.id, {
      ...entry,
      ...(overridesLayers.length > 0 ? { overridesLayers } : {}),
    });
  }

  const allAssets = flattenAssetKindMap(assetsByKind);

  const themesMap = new Map<string, ThemeCatalogEntry>();
  for (const builtinTheme of BUILTIN_THEMES) {
    const rawJson = JSON.stringify(builtinTheme, null, 2);
    themesMap.set(builtinTheme.id, {
      id: builtinTheme.id,
      status: 'valid',
      layer: 'builtin',
      etag: sha256Hex(rawJson),
      config: builtinTheme,
      rawJson,
      diagnostics: [],
    });
  }
  scanThemesLayer(join(globalConfigDir, 'themes'), themesMap, diags);

  const envThemePath = process.env['NAN_STUDIO_THEME_FILE']?.trim() || undefined;
  const effectiveExternalPath =
    envThemePath ?? (settings.theme?.mode === 'external' ? settings.theme.externalPath?.trim() : undefined);

  let externalTheme: ThemeCatalogEntry | undefined;
  if (effectiveExternalPath) {
    if (!existsSync(effectiveExternalPath)) {
      const diag: ConfigDiagnostic = {
        severity: 'error',
        code: 'CONFIG_UNREADABLE',
        kind: 'themes',
        id: 'external',
        path: effectiveExternalPath,
        message: `External theme file not found: ${effectiveExternalPath}`,
      };
      diags.push(diag);
      externalTheme = {
        id: 'external',
        status: 'invalid',
        layer: 'external',
        etag: '',
        sourcePath: effectiveExternalPath,
        diagnostics: [diag],
      };
    } else {
      try {
        const rawExternal = readFileSync(effectiveExternalPath, 'utf8');
        externalTheme = parseThemeJson('external', rawExternal, 'external', effectiveExternalPath);
        diags.push(...externalTheme.diagnostics);
      } catch (cause) {
        const diag: ConfigDiagnostic = {
          severity: 'error',
          code: 'CONFIG_UNREADABLE',
          kind: 'themes',
          id: 'external',
          path: effectiveExternalPath,
          message: cause instanceof Error ? cause.message : 'Cannot read external theme file',
        };
        diags.push(diag);
        externalTheme = {
          id: 'external',
          status: 'invalid',
          layer: 'external',
          etag: '',
          sourcePath: effectiveExternalPath,
          diagnostics: [diag],
        };
      }
    }
  }

  const workspaceNsReady: Record<string, boolean> = {};
  for (const w of workspaces) {
    workspaceNsReady[w.id] = existsSync(join(w.rootPath, '.ns'));
  }

  const wishes: WishTemplate[] = [
    {
      id: 'research',
      layer: 'builtin',
      definition: researchWish('', settings.defaultEngine === 'native' ? undefined : settings.defaultEngine),
    },
  ];
  function scanWishes(root: string, layer: 'global' | 'workspace') {
    const dir = join(root, 'assets', 'wishes');
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !/^([a-z0-9][a-z0-9_-]{0,63})\.json$/.test(entry.name)) continue;
      const id = entry.name.slice(0, -5);
      try {
        const raw = readFileSync(join(dir, entry.name), 'utf8');
        const definition = JSON.parse(raw);
        const problem = wishError(definition);
        if (problem || definition.schemaVersion > 1) throw Error(problem || '模板版本过高');
        wishes.push({ layer, id, definition, etag: sha256Hex(raw) });
      } catch (e) {
        diags.push({
          kind: 'wishes',
          code: 'CONFIG_INVALID',
          severity: 'error',
          message: '许愿模板 ' + id + ' 无效：' + String(e),
          id,
        });
      }
    }
  }
  scanWishes(globalConfigDir, 'global');
  if (activeWs) scanWishes(resolveWorkspaceConfigDir(opts.homeDir, activeWs), 'workspace');
  const engineDefaults = computeEngineDefaultsMap(settings);

  return {
    generation: opts.generation,
    loadedAtMs: opts.nowMs,
    settings,
    settingsEtag,
    engineDefaults,
    ...(activeWs ? { activeWorkspaceId: activeWs.id } : {}),
    workspaces,
    workspacesEtag,
    workspaceNsReady,
    agents: [...agentsMap.values()],
    agentLayers: {
      builtin: [...builtinAgentsMap.values()],
      global: [...globalAgentsMap.values()],
      workspace: [...workspaceAgentsMap.values()],
    },
    flows: [...flowsMap.values()],
    flowLayers: {
      builtin: [],
      global: [...globalFlowsMap.values()],
      workspace: [...workspaceFlowsMap.values()],
    },
    workTypes: [...workTypesMap.values()],
    promptTrees: [...promptTreesMap.values()],
    promptTreeLayers: {
      builtin: [...builtinPromptTreesMap.values()],
      global: [...globalPromptTreesMap.values()],
      workspace: [...workspacePromptTreesMap.values()],
    },
    wishes,
    assets: allAssets,
    assetLayers: {
      builtin: flattenAssetKindMap(builtinAssets),
      global: flattenAssetKindMap(globalAssets),
      workspace: flattenAssetKindMap(workspaceAssets),
    },
    themes: [...themesMap.values()],
    ...(externalTheme ? { externalTheme } : {}),
    ...(envThemePath ? { themeEnvOverridePath: envThemePath } : {}),
    paths: {
      homeDir: opts.homeDir,
      globalConfigDir,
      ...(activeWs ? { activeWorkspaceConfigDir: resolveWorkspaceConfigDir(opts.homeDir, activeWs) } : {}),
    },
    diagnostics: diags,
    agentsById: agentsMap,
    workspacesById,
    flowsById: flowsMap,
    workTypesById: workTypesMap,
    promptTreesById: promptTreesMap,
    themesById: themesMap,
    assetsByKind,
  };
}

export function resolveAssetsForAgent(snapshot: ConfigSnapshot, agent?: AgentConfig): ResolvedAssets {
  const ref: AssetsRef = agent?.assets ?? {};
  const prompts: ResolvedAssetItem[] = [];
  const rules: ResolvedAssetItem[] = [];
  const skills: ResolvedAssetItem[] = [];
  const mcp: ResolvedAssetItem[] = [];
  for (const id of ref.prompts ?? []) {
    const item = snapshot.assetsByKind.prompts.get(id);
    if (item) prompts.push(item);
  }
  for (const id of ref.rules ?? []) {
    const item = snapshot.assetsByKind.rules.get(id);
    if (item) rules.push(item);
  }
  for (const id of ref.skills ?? []) {
    const item = snapshot.assetsByKind.skills.get(id);
    if (item) skills.push(item);
  }
  for (const id of ref.mcp ?? []) {
    const item = snapshot.assetsByKind.mcp.get(id);
    if (item) mcp.push(item);
  }
  const digest = sha256Hex(
    JSON.stringify({
      prompts: prompts.map((r) => [r.id, r.layer, r.sha256]),
      rules: rules.map((r) => [r.id, r.layer, r.sha256]),
      skills: skills.map((r) => [r.id, r.layer, r.sha256]),
      mcp: mcp.map((r) => [r.id, r.layer, r.sha256]),
    }),
  );
  return { digest, prompts, rules, skills, mcp };
}

export function snapshotToCompileEnv(snapshot: ConfigSnapshot, workspaceId?: WorkspaceId): CompileEnv {
  const agents: Record<string, CompileAgentInfo> = {};
  for (const entry of snapshot.agents) {
    if (entry.status === 'valid' && entry.config) {
      const caps = DEFAULT_ENGINE_CAPABILITIES[entry.config.engine];
      agents[entry.id] = {
        id: asAgentRef(entry.id),
        status: 'valid',
        engine: entry.config.engine,
        ...(entry.config.model ? { model: entry.config.model } : {}),
        permission: entry.config.permission,
        capabilities: caps,
        requiredLocks: entry.config.requiredLocks,
      };
    } else {
      const errDiag = entry.diagnostics.find((d) => d.severity === 'error');
      agents[entry.id] = {
        id: asAgentRef(entry.id),
        status: 'invalid',
        errorCode: errDiag?.code ?? 'AGENT_UNAVAILABLE',
        errorMessage: errDiag?.message ?? `Agent "${entry.id}" is unavailable`,
      };
    }
  }

  const workspaces: Record<string, CompileWorkspaceInfo> = {};
  for (const ws of snapshot.workspaces) {
    const locksEnabled = isWorkspaceResourceLocksEnabled(ws);
    const effectiveLocks = locksEnabled
      ? getEffectiveWorkspaceResourceLocks(ws, { globalLocks: snapshot.settings.globalResourceLocks ?? [] })
      : [];
    workspaces[ws.id] = {
      id: ws.id,
      ...(effectiveLocks.length > 0
        ? {
            resourceLockPatterns: effectiveLocks.map((r) => ({
              id: r.id,
              patterns: r.patterns ?? [r.id],
            })),
          }
        : {}),
    };
  }

  const modelAliases: Record<string, Readonly<Record<string, string>>> = {};
  for (const [engId, cfg] of Object.entries(snapshot.settings.engines)) {
    if (cfg.aliases) modelAliases[engId] = cfg.aliases;
  }

  const templates: Record<string, unknown> = {};
  for (const flow of snapshot.flows) {
    if (flow.status === 'valid' && flow.rawJson) {
      templates[flow.id] = JSON.parse(flow.rawJson);
    }
  }

  const defaultWorkspaceId =
    workspaceId ??
    snapshot.activeWorkspaceId ??
    (snapshot.workspaces.length === 1 ? snapshot.workspaces[0]?.id : undefined);

  return {
    configGeneration: snapshot.generation,
    ...(defaultWorkspaceId ? { defaultWorkspaceId } : {}),
    agents,
    workspaces,
    modelAliases,
    allowedSysOps: ['git.status', 'git.diffSummary', 'proc.shellExec'],
    templates,
  };
}

export class SnapshotCompileEnvReader implements CompileEnvReader {
  constructor(private readonly getSnapshot: (workspaceId?: WorkspaceId) => ConfigSnapshot) {}

  hasAsset(kind: 'rules' | 'skills' | 'mcp', id: string, workspaceId?: WorkspaceId) {
    const asset = this.getSnapshot(workspaceId).assetsByKind[kind].get(id);
    return !!asset && asset.status !== 'invalid';
  }
  getPrompt(id: string, workspaceId?: WorkspaceId) {
    return this.getSnapshot(workspaceId).assetsByKind.prompts.get(id)?.content;
  }
  getCompileEnv(workspaceId?: WorkspaceId): CompileEnv {
    return snapshotToCompileEnv(this.getSnapshot(workspaceId), workspaceId);
  }

  getAgent(agentId: string, workspaceId?: WorkspaceId): AgentConfig | undefined {
    const entry = this.getSnapshot(workspaceId).agentsById.get(asAgentId(agentId));
    return entry?.status === 'valid' ? entry.config : undefined;
  }

  getWorkspace(workspaceId: WorkspaceId): WorkspaceConfig | undefined {
    return this.getSnapshot().workspacesById.get(workspaceId);
  }

  getDefaultWorkspaceId(): WorkspaceId | undefined {
    const snap = this.getSnapshot();
    if (snap.activeWorkspaceId) return snap.activeWorkspaceId;
    return snap.workspaces.length === 1 ? snap.workspaces[0]?.id : undefined;
  }

  getGlobalResourceLocks(): readonly ResourceLockRule[] {
    return this.getSnapshot().settings.globalResourceLocks ?? [];
  }

  getModelSettings(workspaceId?: WorkspaceId) {
    return this.getSnapshot(workspaceId).settings;
  }
  resolveModel(engine: EngineId, explicitModel?: string): Result<string, StudioError> {
    const snap = this.getSnapshot();
    const res = resolveModelForEngine({
      engine,
      ...(explicitModel !== undefined ? { explicitModel } : {}),
      settings: snap.settings,
    });
    if (!res.ok) {
      return err(makeError(res.error.code, res.error.message));
    }
    return ok(res.resolved);
  }
}
