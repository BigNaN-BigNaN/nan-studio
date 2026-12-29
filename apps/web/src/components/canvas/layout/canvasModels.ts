import type {
  EngineId,
  ModelConfig,
  NodeRuntimeDetails,
  ResolvedModelConfig,
  RunSummary,
} from '@nan-studio/protocol';
import type { ModelIdentity } from '../../engines/ModelBadge.js';
import { describeModel } from '../../engines/modelText.js';

export type PreviewMap = ReadonlyMap<string, ResolvedModelConfig | null>;

export function expectedIdentity(
  previews: PreviewMap,
  key: string,
  engine: EngineId,
  snapshot?: ResolvedModelConfig,
  override?: ModelConfig,
): ModelIdentity {
  const preview = previews.get(key);
  if (preview === null) return { engine, source: 'expected', model: '无法解析' };
  return { engine, source: 'expected', config: preview ?? override ?? snapshot ?? {} };
}

export function runtimeIdentity(runtime?: NodeRuntimeDetails | RunSummary): ModelIdentity | undefined {
  if (!runtime) return;
  const engine = 'engine' in runtime ? runtime.engine : undefined;
  const projection = 'modelProjection' in runtime ? runtime.modelProjection : undefined;
  if (projection?.kind === 'unknown')
    return { engine, model: projection.legacyModel ?? runtime.model, source: 'unknown' };
  if (projection) return { source: projection.kind, config: projection.config };
  if (runtime.resolvedModelConfig || runtime.model || engine)
    return { engine, source: 'recorded', config: runtime.resolvedModelConfig, model: runtime.model };
  return;
}

export function identityLabel(item: ModelIdentity) {
  return (
    (item.source === 'expected' ? '预计使用' : '已记录') +
    ' · ' +
    (item.config ? describeModel(item.config) || '继承默认' : item.model || item.engine || '—')
  );
}
export function canvasIdentities(items: readonly (ModelIdentity | undefined)[]) {
  const unique = new Map<string, ModelIdentity>();
  for (const item of items) {
    if (!item) continue;
    const engine = item.config && 'engine' in item.config ? item.config.engine : item.engine;
    unique.set([engine, identityLabel(item)].join('/'), item);
  }
  return [...unique.values()];
}
