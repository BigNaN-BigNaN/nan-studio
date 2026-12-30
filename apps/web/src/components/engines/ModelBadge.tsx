import type { EngineId, ModelConfig, ResolvedModelConfig } from '@nan-studio/protocol';
import type { ReactElement, ReactNode } from 'react';
import { formatEngineLabel } from '../../studio/usageFormatters.js';
import { describeModel, effortName } from './modelText.js';
import './modelBadge.css';
// Local artwork from @lobehub/icons-static-svg 1.107.0 (MIT, see public/lobe-icons-license.txt).
import antigravity from './brands/antigravity-color.svg';
import codebuddy from './brands/codebuddy-color.svg';
import cursor from './brands/cursor.svg';
import openai from './brands/openai.svg';

const logos = { agy: antigravity, codex: openai, cursor, codebuddy, native: undefined } satisfies Record<
  EngineId,
  string | undefined
>;
const providers: readonly [RegExp, string][] = [
  [/(?:^|[^a-z0-9])(?:gpt|chatgpt|openai|codex|o[134])(?:[^a-z]|$)/i, 'OpenAI'],
  [/claude|anthropic|sonnet|opus|haiku/i, 'Anthropic'],
  [/gemini|gemma|google/i, 'Google'],
  [/deepseek/i, 'DeepSeek'],
  [/qwen|qwq|通义/i, '通义千问'],
  [/kimi|moonshot/i, '月之暗面'],
  [/grok|xai/i, 'xAI'],
  [/glm|zhipu/i, '智谱'],
  [/minimax/i, 'MiniMax'],
  [/hunyuan|混元/i, '腾讯混元'],
  [/doubao|豆包/i, '豆包'],
  [/ernie|wenxin/i, '百度文心'],
  [/llama/i, 'Meta'],
  [/mistral|mixtral|codestral/i, 'Mistral'],
];
function Icon({ src, name }: { src?: string | undefined; name: string }) {
  if (!src)
    return (
      <svg
        className="mb-icon"
        viewBox="0 0 16 16"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      >
        <rect x="1" y="2" width="14" height="12" rx="3" />
        <path d="m4 5 3 3-3 3m4-1h4" />
      </svg>
    );
  if (src === openai || src === cursor)
    return (
      <span
        className="mb-icon"
        title={name}
        style={{ maskImage: 'url("' + src + '")', background: 'currentColor' }}
      />
    );
  return <img className="mb-icon" title={name} draggable={false} width="14" height="14" src={src} alt="" />;
}

export function EngineIcon({ engine }: { engine: EngineId }) {
  return <Icon name={formatEngineLabel(engine)} src={logos[engine]} />;
}

// Keep platform keyboard, wheel and accessibility behavior for native filters.
export function EngineSelect({
  engine,
  children,
}: {
  children: ReactElement;
  engine?: EngineId | '' | undefined;
}) {
  return (
    <span className="mb-select" data-branded={!!engine}>
      {engine && <EngineIcon engine={engine} />}
      {children}
    </span>
  );
}

export interface ModelIdentity {
  engine?: EngineId | undefined;
  config?: ResolvedModelConfig | ModelConfig | undefined;
  model?: string | undefined;
  source?: 'recorded' | 'expected' | 'unknown' | undefined;
}
interface Props extends ModelIdentity {
  label?: string | undefined;
  alias?: string | undefined;
  aliases?: Readonly<Record<string, string>> | undefined;
  compact?: boolean;
  editable?: boolean;
  controls?: {
    engine?: ReactElement | undefined;
    model: (content: ReactNode) => ReactNode;
    fast?: ReactElement | undefined;
    effort?: ReactElement | undefined;
    capacity?: ((content: ReactNode) => ReactNode) | undefined;
  };
  hint?: string | undefined;
}
function contextSize(n: number) {
  if (n >= 1000000 && n % 100000 === 0) return n / 1000000 + 'M';
  if (n >= 1000 && n % 1000 === 0) return n / 1000 + 'K';
  if (n >= 1048576 && n % 1048576 === 0) return n / 1048576 + 'M';
  if (n >= 1024 && n % 1024 === 0) return n / 1024 + 'K';
  return n.toLocaleString('en-US');
}
const levels: Record<string, number> = {
  none: 0,
  minimal: 1,
  low: 1,
  medium: 2,
  high: 3,
  xhigh: 4,
  max: 4,
  ultra: 4,
  persistent: 4,
};
export function ModelBadge({
  engine,
  model,
  config,
  source,
  label,
  compact,
  editable,
  controls,
  alias,
  aliases,
  hint,
}: Props) {
  const resolved = config && 'target' in config ? config : undefined;
  const cli = resolved?.engine ?? engine;
  const cliName = cli ? formatEngineLabel(cli) : '';
  const id = resolved
    ? resolved.target.kind === 'model'
      ? resolved.target.id
      : '引擎自选'
    : model || (config && 'model' in config ? config.model : undefined);
  const display = label || id || (config ? '继承默认' : cliName);
  if (!display) return null;
  const aliasTarget = id?.startsWith('@') ? aliases?.[id.slice(1)] : undefined;
  const vendorId = aliasTarget ?? id;
  const vendor =
    vendorId && !vendorId.startsWith('@') ? providers.find(([pattern]) => pattern.test(vendorId)) : undefined;
  const effort = config?.reasoningEffort;
  const fast = config?.fast;
  const limit = config?.contextWindow;
  const origin =
    source === 'recorded'
      ? '已记录'
      : source === 'expected'
        ? '预计使用'
        : source === 'unknown'
          ? '历史记录'
          : undefined;
  const detail = [
    origin,
    cliName,
    vendor?.[1],
    alias,
    aliasTarget,
    config ? describeModel(resolved ?? { ...config, ...(id ? { model: id } : {}) }) : id,
    hint,
  ]
    .filter(Boolean)
    .join(' · ');
  const bars = effort ? levels[effort] : controls?.effort ? 0 : undefined;
  const caret = (
    <svg className="mb-caret" viewBox="0 0 12 12" aria-hidden="true">
      <path d="m2 4 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
  const name = (
    <>
      <span className="mb-name">{display}</span>
      {(editable || controls) && caret}
    </>
  );
  const accessibility = { role: controls ? 'group' : 'img', 'aria-label': detail || display };
  const capacity = <span className="mb-limit">{limit ? contextSize(limit) : '容量'}</span>;
  return (
    <span
      className="model-badge"
      {...accessibility}
      data-editable={controls ? true : undefined}
      data-compact={compact || undefined}
      data-engine={cli}
      data-source={source}
      data-model={id}
      title={detail || display}
    >
      {controls?.engine ? (
        <span className="mb-part mb-picker" title={cliName || '执行引擎'}>
          {cli ? <EngineIcon engine={cli} /> : <Icon name="执行引擎" />}
          {caret}
          {controls.engine}
        </span>
      ) : (
        cli && <EngineIcon engine={cli} />
      )}
      {controls ? controls.model(name) : name}
      {(fast === 'on' || fast === 'off' || controls?.fast) && (
        <span
          title={fast === 'on' ? '高速已开启' : '高速未开启'}
          className={controls?.fast ? 'mb-part mb-picker' : 'mb-lightning'}
        >
          <svg
            className="mb-bolt"
            data-fast={fast ?? 'off'}
            viewBox="0 0 16 16"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M9 1 2.7 9h4.5L6 15l7.3-9H9.1L10 1Z" />
          </svg>
          {controls?.fast && <span className="mb-fast-caption">高速</span>}
          {controls?.fast}
        </span>
      )}
      {(effort || controls?.effort) && (
        <span className={controls?.effort ? 'mb-effort mb-part mb-picker' : 'mb-effort'}>
          {bars !== undefined && (
            <svg viewBox="0 0 16 14" fill="currentColor" aria-hidden="true">
              {[1, 2, 3, 4].map((n) => (
                <rect
                  key={n}
                  x={4 * n - 4}
                  width="2.7"
                  rx="1"
                  y={13 - n * 3}
                  height={n * 3}
                  opacity={n <= bars ? 1 : 0.2}
                />
              ))}
            </svg>
          )}
          {(!compact || bars === undefined) && (effort ? effortName(effort) : '推理')}
          {controls?.effort}
        </span>
      )}
      {controls?.capacity ? controls.capacity(capacity) : !!limit && capacity}
    </span>
  );
}
