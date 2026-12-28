import type { Brand } from '../kernel/brand.js';
import type { EngineId } from '../run/state.js';
export type ModelProfileId = Brand<string, 'ModelProfileId'>;
export type ModelFastMode = 'inherit' | 'on' | 'off';
export type AutoCompact = { readonly kind: 'auto' } | { readonly kind: 'tokens'; readonly tokens: number };
export interface ModelConfig {
  readonly model?: string;
  readonly reasoningEffort?: string;
  readonly fast?: ModelFastMode;
  readonly contextWindow?: number;
  readonly autoCompact?: AutoCompact;
}
export interface EngineModelConfig {
  readonly engine: EngineId;
  readonly modelConfig: ModelConfig;
}
export interface AgentModelProfile extends EngineModelConfig {
  readonly id: ModelProfileId;
  readonly name: string;
}
export interface AgentModelProfiles {
  readonly activeProfileId: ModelProfileId;
  readonly profiles: readonly [AgentModelProfile, ...AgentModelProfile[]];
}
export type ModelValueSource =
  | 'explicit'
  | 'node_override'
  | 'agent_profile'
  | 'assistant'
  | 'engine_default'
  | 'global_default'
  | 'cli_default';
export type ModelTarget = { readonly kind: 'cli_default' } | { readonly kind: 'model'; readonly id: string };
export interface ResolvedModelConfig extends Omit<ModelConfig, 'model' | 'fast'> {
  readonly engine: EngineId;
  readonly target: ModelTarget;
  readonly fast?: 'on' | 'off';
  readonly sources: Readonly<Partial<Record<keyof ModelConfig, ModelValueSource>>>;
  readonly rawModel?: string;
  readonly profileId?: ModelProfileId;
}
export type CatalogOrigin = 'dynamic' | 'help' | 'builtin';
export type CatalogSource = { readonly kind: 'live' | 'cache'; readonly origin: CatalogOrigin };
export interface ModelVariant extends Omit<ModelConfig, 'model' | 'fast' | 'autoCompact'> {
  readonly id: string;
  readonly fast?: 'on' | 'off';
}
export type NumericCapability =
  | { readonly kind: 'readonly'; readonly value: number }
  | {
      readonly kind: 'configurable';
      readonly min?: number;
      readonly max?: number;
      readonly defaultValue?: number;
    };
export interface ModelCapabilities {
  readonly reasoningEfforts?: readonly string[];
  readonly fast?: { readonly modes: readonly ('on' | 'off')[] };
  readonly contextWindow?: NumericCapability;
  readonly autoCompact?: {
    readonly min?: number;
    readonly max?: number;
    readonly supportsAuto: boolean;
    readonly defaultValue?: number;
  };
}
export interface ModelGroup {
  readonly id: string;
  readonly label: string;
  readonly variants: readonly ModelVariant[];
  readonly capabilities: ModelCapabilities;
  readonly purpose: 'general' | 'diagnostic';
}
export interface ModelCatalog {
  readonly engine: EngineId;
  readonly source: CatalogSource;
  readonly groups: readonly ModelGroup[];
  readonly recommendedModel?: string;
  readonly configuredDefault?: ModelConfig;
  readonly defaultError?: import('../kernel/error.js').StudioError;
  readonly effectiveDefault: ResolvedModelConfig;
}
export interface ModelPreviewRequest {
  readonly previewLayer?: 'engine' | 'global' | 'reference';
  readonly engine: EngineId;
  readonly workspaceId?: import('../kernel/brand.js').WorkspaceId;
  readonly agentRef?: string;
  readonly nodeOverride?: ModelConfig;
  readonly modelConfig?: ModelConfig;
}
export type ModelProjection =
  | { readonly kind: 'expected' | 'recorded'; readonly config: ResolvedModelConfig }
  | { readonly kind: 'unknown'; readonly legacyModel?: string };
