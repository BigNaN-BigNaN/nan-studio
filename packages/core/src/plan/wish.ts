import { isWishCount as count, EXTERNAL_CLI_ENGINES, type WishDefinition } from '@nan-studio/protocol';

import { isModelConfig } from '../kernel/model.js';

function validText(t: unknown): t is string {
  return typeof t === 'string' && !!t.trim();
}
function validRole(r: WishDefinition['captain']) {
  return (
    r &&
    (validText(r.ref) || (r.ref === '' && !!r.engine)) &&
    (r.engine === undefined || EXTERNAL_CLI_ENGINES.includes(r.engine)) &&
    (r.assets === undefined ||
      (r.ref === '' &&
        !!r.assets &&
        typeof r.assets === 'object' &&
        !Array.isArray(r.assets) &&
        Object.entries(r.assets).every(
          ([key, values]) =>
            ['rules', 'skills', 'mcp'].includes(key) && Array.isArray(values) && values.every(validText),
        ))) &&
    (r.permission === undefined || ['read_only', 'ask', 'auto'].includes(r.permission)) &&
    (r.model === undefined || typeof r.model === 'string') &&
    (r.modelConfig === undefined || isModelConfig(r.modelConfig))
  );
}
export function wishError(d: WishDefinition) {
  if (
    !d ||
    !validText(d.name) ||
    [d.description, d.playbookRef, d.requirementsRef].some((x) => x !== undefined && typeof x !== 'string') ||
    (d.version !== undefined && !count(d.version)) ||
    (d.research !== undefined && typeof d.research !== 'boolean') ||
    !validRole(d.captain) ||
    typeof d.playbook !== 'string' ||
    typeof d.requirements !== 'string'
  )
    return '请检查团队名称、队长的执行引擎或智能体，以及任务要求';
  if (
    !Array.isArray(d.resources) ||
    !d.resources.length ||
    d.resources.some(
      (r) =>
        !validRole(r) ||
        (r.kind === 'flow' && (!validText(r.ref) || !!r.engine || !!r.assets)) ||
        !validText(r.id) ||
        !validText(r.name) ||
        typeof r.usage !== 'string' ||
        !['flow', 'chat'].includes(r.kind),
    ) ||
    new Set(d.resources.map((r) => r.id)).size !== d.resources.length
  )
    return '请配置合法且编号唯一的单聊或子规划资源';
  if (
    d.research &&
    !['r1', 'r2', 'r3'].every((id) => d.resources.some((r) => r.id === id && r.kind === 'chat'))
  )
    return '联网调研须保留资料调研、方案分析和反方审查三个角色，可更换智能体';
  if (![d.maxRounds, d.maxMinutes, d.watchdogMinutes].every(count)) return '轮次、时长和提醒间隔必须为正整数';
  return '';
}
