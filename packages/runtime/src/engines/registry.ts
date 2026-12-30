import {
  activeModelProfile,
  buildModelCatalog,
  isModelConfig,
  modelIdOf,
  resolveModelConfig,
  validateModelProfiles,
} from '@nan-studio/core';
import type { BlobStore, EngineDriver, EngineRegistry } from '@nan-studio/engine';
import type { ProviderClient } from '@nan-studio/native-loop';
import type {
  AgentConfig,
  EngineId,
  EngineModelsResult,
  EngineStatus,
  ModelPreviewRequest,
  ResolvedModelConfig,
  Result,
  SettingsConfig,
  StudioError,
  WorkspaceId,
} from '@nan-studio/protocol';
import { ASSISTANT_AGENT_ID, err, makeError, ok } from '@nan-studio/protocol';
import { parseMarkdownFrontmatter } from '../config/frontmatter.js';
import type { ConfigSnapshot } from '../config/loader.js';
import type { ProcessRegistry } from '../store/process-registry.js';
import { agyAdapter, codebuddyAdapter, codexAdapter, cursorAdapter } from './external/adapters.js';
import { ExternalCliDriver } from './external/driver.js';
import { NativeDriverAdapter } from './native-adapter.js';

export class DefaultEngineRegistry implements EngineRegistry {
  private readonly drivers = new Map<EngineId, EngineDriver>();

  private readonly getSnapshot: (workspaceId?: WorkspaceId) => ConfigSnapshot;
  constructor(opts: {
    readonly runtimeDir: string;
    readonly blobs: BlobStore;
    readonly getSnapshot: (workspaceId?: WorkspaceId) => ConfigSnapshot;
    readonly processes?: ProcessRegistry;
    readonly fakeNativeProvider?: ProviderClient;
  }) {
    this.getSnapshot = opts.getSnapshot;
    const extOpts = {
      runtimeDir: opts.runtimeDir,
      blobs: opts.blobs,
      getSnapshot: opts.getSnapshot,
      ...(opts.processes ? { processes: opts.processes } : {}),
    };
    this.drivers.set('agy', new ExternalCliDriver(agyAdapter, extOpts));
    this.drivers.set('cursor', new ExternalCliDriver(cursorAdapter, extOpts));
    this.drivers.set('codebuddy', new ExternalCliDriver(codebuddyAdapter, extOpts));
    this.drivers.set('codex', new ExternalCliDriver(codexAdapter, extOpts));
    this.drivers.set('native', new NativeDriverAdapter(opts.getSnapshot, opts.fakeNativeProvider));
  }

  register(driver: EngineDriver): void {
    this.drivers.set(driver.id, driver);
  }

  get(id: EngineId): EngineDriver | undefined {
    return this.drivers.get(id);
  }

  invalidate(id?: EngineId): void {
    if (id) {
      const driver = this.drivers.get(id);
      if (driver instanceof ExternalCliDriver) {
        driver.invalidateProbeCache();
      }
      return;
    }
    for (const driver of this.drivers.values()) {
      if (driver instanceof ExternalCliDriver) {
        driver.invalidateProbeCache();
      }
    }
  }

  async prepareModelCatalogs(input: {
    settings: SettingsConfig;
    agents?: readonly import('@nan-studio/protocol').AgentCatalogEntry[];
    content?: string;
    kind?: string;
  }) {
    const { settings, content, kind } = input;
    const needed = new Set<EngineId>();
    const include = (engine: EngineId, config: import('@nan-studio/protocol').ModelConfig | undefined) => {
      if (!this.drivers.has(engine)) return;
      if (
        config &&
        (config.reasoningEffort ||
          (config.fast && config.fast !== 'inherit') ||
          config.contextWindow ||
          config.autoCompact)
      )
        needed.add(engine);
    };
    const fallback = settings.defaultEngine ?? settings.assistant?.engine ?? 'codex';
    for (const entry of input.agents ?? []) {
      const config = entry.config;
      if (!config || config.resolvedModelConfig) continue;
      include(config.engine, config.modelConfig);
      include(config.engine, settings.engines[config.engine]?.defaultModelConfig);
      include(config.engine, settings.defaultModelConfig);
    }
    if (content && kind === 'agents') {
      const fm = parseMarkdownFrontmatter(content);
      if (fm.ok) {
        const raw = fm.value.data;
        const profiles = validateModelProfiles(raw['modelProfiles']);
        if (profiles.ok)
          for (const profile of profiles.value.profiles) {
            include(profile.engine, profile.modelConfig);
            include(profile.engine, settings.engines[profile.engine]?.defaultModelConfig);
            include(profile.engine, settings.defaultModelConfig);
          }
        else if (isModelConfig(raw['modelConfig']) && typeof raw['engine'] === 'string')
          include(raw['engine'] as EngineId, raw['modelConfig']);
      }
    }
    if (content && kind === 'settings') {
      let next: SettingsConfig;
      try {
        next = JSON.parse(content);
      } catch {
        return;
      }
      if (!next || typeof next !== 'object') return;
      include(next.defaultEngine ?? fallback, next.defaultModelConfig);
      include(next.assistant?.engine ?? next.defaultEngine ?? fallback, next.assistant?.modelConfig);
      for (const [id, item] of Object.entries(next.engines ?? {}))
        include(id as EngineId, item?.defaultModelConfig);
    }
    await Promise.all([...needed].map((id) => this.getModels(id)));
  }

  projectAgentModel(agent: AgentConfig, settings: SettingsConfig): AgentConfig {
    const profile = agent.modelProfiles && activeModelProfile(agent.modelProfiles);
    if (!profile) return agent;
    const catalog = this.listCached().find((st) => st.id === agent.engine)?.catalog;
    if (!catalog) return agent;
    const result = resolveModelConfig({ engine: agent.engine, settings, profile, catalog });
    if (!result.ok) return agent;
    return { ...agent, model: modelIdOf(result.value), resolvedModelConfig: result.value };
  }
  async previewModelConfig(opts: {
    request: ModelPreviewRequest;
    settings: SettingsConfig;
    agent?: AgentConfig;
  }): Promise<Result<ResolvedModelConfig, StudioError>> {
    const { request, agent, settings } = opts;
    const profile = agent?.modelProfiles && activeModelProfile(agent.modelProfiles);
    const result = await this.getModels(request.engine);
    if (!result.ok) return result;
    return resolveModelConfig({
      engine: request.engine,
      settings,
      ...(result.value.catalog ? { catalog: result.value.catalog } : {}),
      ...(profile
        ? { profile }
        : agent
          ? {
              profile: {
                engine: agent.engine,
                modelConfig: agent.modelConfig ?? (agent.rawModel ? { model: agent.rawModel } : {}),
              },
            }
          : {}),
      ...(request.agentRef === ASSISTANT_AGENT_ID &&
      settings.assistant &&
      (!settings.assistant.engine || settings.assistant.engine === request.engine)
        ? {
            assistant: {
              ...(settings.assistant.model ? { model: settings.assistant.model } : {}),
              ...settings.assistant.modelConfig,
            },
          }
        : {}),
      ...(request.modelConfig ? { explicit: request.modelConfig } : {}),
      ...(request.previewLayer ? { previewLayer: request.previewLayer } : {}),
      ...(request.nodeOverride ? { nodeOverride: request.nodeOverride } : {}),
    });
  }
  async getModels(id: EngineId, refresh = false): Promise<Result<EngineModelsResult, StudioError>> {
    const driver = this.drivers.get(id);
    if (!driver) {
      return err(makeError('ENGINE_NOT_FOUND', `未注册执行引擎 "${id}"`));
    }
    if (driver instanceof ExternalCliDriver) {
      return ok(await driver.getModels(refresh));
    }
    const st = await driver.probe();
    const modelOptions = st.modelOptions ?? st.models.map((m) => ({ id: m, label: m }));
    return ok({
      engine: st.id,
      catalog: buildModelCatalog({
        engine: id,
        options: modelOptions,
        source: { kind: 'live', origin: 'builtin' },
        settings: this.getSnapshot().settings,
      }),
      models: st.models,
      modelOptions,
      ...(st.defaultModel !== undefined ? { defaultModel: st.defaultModel } : {}),
    });
  }

  async list(probe = false): Promise<readonly EngineStatus[]> {
    const entries = [...this.drivers.values()];
    return Promise.all(entries.map((d) => (d instanceof ExternalCliDriver ? d.probe(probe) : d.probe())));
  }

  assistantStatuses(): readonly EngineStatus[] | undefined {
    const statuses = this.listCached();
    return statuses.length === this.drivers.size ? statuses : undefined;
  }

  listCached(): readonly EngineStatus[] {
    const out: EngineStatus[] = [];
    for (const d of this.drivers.values()) {
      if (d instanceof ExternalCliDriver) {
        const st = d.getCachedStatus();
        if (st) out.push(st);
      } else if (d instanceof NativeDriverAdapter) {
        out.push(d.probeSync());
      }
    }
    return out;
  }
}
