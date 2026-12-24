import type {
  AssetKindKey,
  ConfigLayer,
  EngineId,
  PermissionMode,
  PromptAssetLike,
  ResolvedAssetItem,
} from '@nan-studio/protocol';
import { extractPromptPlaceholders } from '@nan-studio/protocol';

export const LAYER_LABELS: Readonly<Record<ConfigLayer, string>> = {
  builtin: '内置',
  global: '全局用户层',
  workspace: '当前工作区 .ns',
};

export const LAYER_SHORT: Readonly<Record<ConfigLayer, string>> = {
  builtin: '内置',
  global: '全局',
  workspace: '工作区',
};

export const ASSET_KIND_LABELS: Readonly<Record<AssetKindKey, string>> = {
  rules: '规则 Rules',
  skills: '技能 Skills',
  mcp: 'MCP',
  prompts: '提示词 Prompts',
};

export const ASSET_KIND_SINGULAR: Readonly<Record<AssetKindKey, string>> = {
  rules: 'Rule',
  skills: 'Skill',
  mcp: 'MCP',
  prompts: 'Prompt',
};

export function isSystemStrategyPrompt(item: ResolvedAssetItem): boolean {
  return item.kind === 'prompts' && (item.id.startsWith('orchestrator-') || item.id.startsWith('worktype-'));
}

export function getAssetTitle(item: ResolvedAssetItem): string {
  const name = item.meta?.['name'] ?? item.meta?.['title'];
  return typeof name === 'string' && name.trim() ? name.trim() : item.id;
}

export function getAssetDescription(item: ResolvedAssetItem): string {
  const desc = item.meta?.['description'];
  return typeof desc === 'string' ? desc.trim() : '';
}

export function toPromptAssetLikes(items: readonly ResolvedAssetItem[]): readonly PromptAssetLike[] {
  return items
    .filter((i) => i.kind === 'prompts')
    .map((i) => ({
      id: i.id,
      title: getAssetTitle(i),
      content: i.content,
      layer: i.layer,
    }));
}

export function summarizeAssetItem(item: ResolvedAssetItem): string {
  if (item.kind === 'prompts') {
    const slots = extractPromptPlaceholders(item.content);
    const slotText =
      slots.length > 0
        ? `${slots.length} 个占位符 (${slots
            .map((s) => s.displayLabel)
            .slice(0, 3)
            .join(' / ')}${slots.length > 3 ? ' …' : ''})`
        : '无占位符';
    const desc = getAssetDescription(item);
    return `${isSystemStrategyPrompt(item) ? '系统策略 · ' : ''}${slotText}${desc ? ` — ${desc}` : ''}`;
  }
  if (item.kind === 'rules') {
    const parts: string[] = [];
    if (item.meta?.['alwaysApply']) parts.push('全局生效');
    if (typeof item.meta?.['globs'] === 'string' && item.meta['globs'].trim()) {
      parts.push(`globs: ${item.meta['globs'].trim()}`);
    }
    const desc = getAssetDescription(item);
    if (desc) parts.push(desc);
    return parts.join(' · ') || 'Markdown 规则';
  }
  if (item.kind === 'skills') {
    const desc = getAssetDescription(item);
    const extraCount = item.extraFiles?.length ?? 0;
    return `${desc || 'SKILL.md'}${extraCount > 0 ? ` · +${extraCount} 附属文件` : ''}`;
  }
  const meta = item.meta;
  if (!meta || meta['__invalid']) return 'MCP 清单解析异常';
  if (typeof meta['url'] === 'string' && !meta['command']) {
    return `HTTP · ${meta['url']}`;
  }
  const cmd = typeof meta['command'] === 'string' ? meta['command'] : '';
  const args = Array.isArray(meta['args']) ? meta['args'].map(String).join(' ') : '';
  return `Stdio · ${[cmd, args].filter(Boolean).join(' ') || 'command'}`;
}

export function serializeAgentMarkdown(opts: {
  readonly schemaVersion: number;
  readonly name: string;
  readonly engine: EngineId;
  readonly modelProfiles?: import('@nan-studio/protocol').AgentModelProfiles;
  readonly model?: string;
  readonly permission: PermissionMode;
  readonly description?: string;
  readonly studioAccess?: readonly string[];
  readonly requiredLocks?: readonly string[];
  readonly assets?: {
    readonly prompts?: readonly string[];
    readonly rules?: readonly string[];
    readonly skills?: readonly string[];
    readonly mcp?: readonly string[];
  };
  readonly tags?: readonly string[];
  readonly persona: string;
}): string {
  const lines: string[] = [
    '---',
    `schemaVersion: ${opts.schemaVersion}`,
    `name: ${JSON.stringify(opts.name)}`,
    `engine: ${opts.engine}`,
  ];
  if (opts.model?.trim()) {
    lines.push(`model: ${JSON.stringify(opts.model.trim())}`);
  }
  if (opts.modelProfiles) lines.push(`modelProfiles: ${JSON.stringify(opts.modelProfiles)}`);
  lines.push(`permission: ${opts.permission}`);
  if (opts.description?.trim()) {
    lines.push(`description: ${JSON.stringify(opts.description.trim())}`);
  }
  const pushStringList = (key: string, list?: readonly string[], indent = '') => {
    if (!list || list.length === 0) return;
    lines.push(`${indent}${key}:`);
    for (const item of list) {
      lines.push(`${indent}  - ${JSON.stringify(item)}`);
    }
  };
  pushStringList('studioAccess', opts.studioAccess);
  pushStringList('requiredLocks', opts.requiredLocks);
  if (
    opts.assets &&
    ((opts.assets.prompts?.length ?? 0) > 0 ||
      (opts.assets.rules?.length ?? 0) > 0 ||
      (opts.assets.skills?.length ?? 0) > 0 ||
      (opts.assets.mcp?.length ?? 0) > 0)
  ) {
    lines.push('assets:');
    pushStringList('prompts', opts.assets.prompts, '  ');
    pushStringList('rules', opts.assets.rules, '  ');
    pushStringList('skills', opts.assets.skills, '  ');
    pushStringList('mcp', opts.assets.mcp, '  ');
  }
  pushStringList('tags', opts.tags);
  lines.push('---', opts.persona.trimEnd(), '');
  return lines.join('\n');
}

export function serializeRuleMarkdown(opts: {
  readonly name: string;
  readonly description?: string;
  readonly alwaysApply: boolean;
  readonly globs?: string;
  readonly content: string;
}): string {
  const lines = [
    '---',
    'schemaVersion: 1',
    `name: ${JSON.stringify(opts.name.trim())}`,
    'kind: rule',
    `alwaysApply: ${opts.alwaysApply ? 'true' : 'false'}`,
  ];
  if (opts.description?.trim()) lines.push(`description: ${JSON.stringify(opts.description.trim())}`);
  if (opts.globs?.trim()) lines.push(`globs: ${JSON.stringify(opts.globs.trim())}`);
  lines.push('---', opts.content.trimEnd(), '');
  return lines.join('\n');
}

export function serializePromptMarkdown(opts: {
  readonly name: string;
  readonly description?: string;
  readonly content: string;
}): string {
  const lines = ['---', 'schemaVersion: 1', `name: ${JSON.stringify(opts.name.trim())}`, 'kind: prompt'];
  if (opts.description?.trim()) lines.push(`description: ${JSON.stringify(opts.description.trim())}`);
  lines.push('---', opts.content.trimEnd(), '');
  return lines.join('\n');
}

export function serializeSkillMarkdown(opts: {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly content: string;
}): string {
  const lines = [
    '---',
    'schemaVersion: 1',
    `name: ${JSON.stringify(opts.name.trim() || opts.id)}`,
    'kind: skill',
  ];
  if (opts.description?.trim()) lines.push(`description: ${JSON.stringify(opts.description.trim())}`);
  lines.push('---', opts.content.trimEnd(), '');
  return lines.join('\n');
}

export interface LineDiffRow {
  readonly key: string;
  readonly kind: 'ctx' | 'add' | 'del';
  readonly text: string;
}

export function buildLineDiffRows(oldText: string, newText: string): readonly LineDiffRow[] {
  const a = oldText.replace(/\r\n/g, '\n').split('\n');
  const b = newText.replace(/\r\n/g, '\n').split('\n');
  const max = Math.max(a.length, b.length);
  const rows: LineDiffRow[] = [];
  for (let i = 0; i < max; i++) {
    const prev = a[i];
    const next = b[i];
    if (prev === next) {
      rows.push({ key: `ctx-${i}`, kind: 'ctx', text: prev ?? '' });
    } else {
      if (prev !== undefined) rows.push({ key: `del-${i}`, kind: 'del', text: prev });
      if (next !== undefined) rows.push({ key: `add-${i}`, kind: 'add', text: next });
    }
  }
  return rows;
}
