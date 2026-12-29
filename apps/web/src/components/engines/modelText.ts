import type { ModelConfig, ResolvedModelConfig } from '@nan-studio/protocol';
export function effortName(id: string) {
  const labels: Readonly<Record<string, string>> = {
    minimal: '极低',
    low: '低',
    medium: '中',
    high: '高',
    xhigh: '极高',
    max: '最高',
    ultra: '超高',
    persistent: '持续',
    none: '关闭',
  };
  return labels[id] ?? id;
}
export function describeModel(config: ModelConfig | ResolvedModelConfig) {
  const compact = config.autoCompact;
  return [
    'target' in config ? (config.target.kind === 'model' ? config.target.id : '引擎自选') : config.model,
    config.reasoningEffort && `推理 ${effortName(config.reasoningEffort)}`,
    config.fast === 'on' ? '高速开启' : config.fast === 'off' ? '高速关闭' : '',
    config.contextWindow && `上下文 ${config.contextWindow}`,
    compact && `压缩 ${compact.kind === 'auto' ? '自动' : compact.tokens}`,
  ]
    .filter(Boolean)
    .join(' · ');
}
