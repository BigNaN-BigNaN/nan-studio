import { findDynamicPromptRefs } from './prompt-format.js';
import type {
  AssistantPromptTreeConfig,
  BuiltinPromptNodeDiffItem,
  FacetValue,
  PromptContributionNode,
  PromptHealthWarning,
  PromptWhen,
} from './work-types.js';

export function findContributionNode(
  nodes: readonly PromptContributionNode[],
  id: string,
): PromptContributionNode | undefined {
  for (const n of nodes) {
    if (n.id === id) return n;
    if (n.kind === 'group') {
      const hit = findContributionNode(n.children, id);
      if (hit) return hit;
    }
  }
  return undefined;
}

export function updateContributionNode(
  nodes: readonly PromptContributionNode[],
  id: string,
  updater: (node: PromptContributionNode) => PromptContributionNode,
): readonly PromptContributionNode[] {
  return nodes.map((n) => {
    if (n.id === id) {
      return updater(n);
    }
    if (n.kind === 'group') {
      return {
        ...n,
        children: updateContributionNode(n.children, id, updater),
      };
    }
    return n;
  });
}

export function appendContributionNode(
  nodes: readonly PromptContributionNode[],
  parentId: string | null,
  newNode: PromptContributionNode,
): readonly PromptContributionNode[] {
  if (parentId === null) {
    return [...nodes, newNode];
  }
  return nodes.map((n) => {
    if (n.kind === 'group') {
      if (n.id === parentId) {
        return {
          ...n,
          children: [...n.children, newNode],
        };
      }
      return {
        ...n,
        children: appendContributionNode(n.children, parentId, newNode),
      };
    }
    return n;
  });
}

export function removeContributionNode(
  nodes: readonly PromptContributionNode[],
  id: string,
): readonly PromptContributionNode[] {
  const out: PromptContributionNode[] = [];
  for (const n of nodes) {
    if (n.id === id) continue;
    if (n.kind === 'group') {
      out.push({
        ...n,
        children: removeContributionNode(n.children, id),
      });
    } else {
      out.push(n);
    }
  }
  return out;
}

export function moveContributionNodeSibling(
  nodes: readonly PromptContributionNode[],
  id: string,
  direction: 'up' | 'down',
): readonly PromptContributionNode[] {
  const idx = nodes.findIndex((n) => n.id === id);
  if (idx >= 0) {
    const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= nodes.length) return nodes;
    const copy = [...nodes];
    const [item] = copy.splice(idx, 1);
    if (!item) return nodes;
    copy.splice(targetIdx, 0, item);
    return copy;
  }
  return nodes.map((n) =>
    n.kind === 'group'
      ? {
          ...n,
          children: moveContributionNodeSibling(n.children, id, direction),
        }
      : n,
  );
}

interface LocatedContributionNode {
  readonly node: PromptContributionNode;
  readonly parentId: string | null;
  readonly index: number;
}

function hasDescendantId(node: PromptContributionNode, targetId: string): boolean {
  if (node.kind !== 'group') return false;
  for (const child of node.children) {
    if (child.id === targetId || hasDescendantId(child, targetId)) {
      return true;
    }
  }
  return false;
}

function scanTreeForMove(
  nodes: readonly PromptContributionNode[],
  nodeId: string,
  targetParentId: string | null,
): {
  readonly hasDuplicateId: boolean;
  readonly source: LocatedContributionNode | undefined;
  readonly targetParent: LocatedContributionNode | undefined;
} {
  const seenIds = new Set<string>();
  let hasDuplicateId = false;
  let source: LocatedContributionNode | undefined;
  let targetParent: LocatedContributionNode | undefined;

  const walk = (list: readonly PromptContributionNode[], parentId: string | null) => {
    for (let i = 0; i < list.length; i += 1) {
      const n = list[i];
      if (!n) continue;
      if (seenIds.has(n.id)) {
        hasDuplicateId = true;
        return;
      }
      seenIds.add(n.id);
      if (n.id === nodeId) {
        source = { node: n, parentId, index: i };
      }
      if (targetParentId !== null && n.id === targetParentId) {
        targetParent = { node: n, parentId, index: i };
      }
      if (n.kind === 'group') {
        walk(n.children, n.id);
        if (hasDuplicateId) return;
      }
    }
  };

  walk(nodes, null);
  return { hasDuplicateId, source, targetParent };
}

function reorderContributionArray(
  list: readonly PromptContributionNode[],
  fromIndex: number,
  toIndex: number,
): readonly PromptContributionNode[] {
  const next = [...list];
  const [item] = next.splice(fromIndex, 1);
  if (!item) return list;
  next.splice(toIndex, 0, item);
  return next;
}

function updateGroupChildrenById(
  nodes: readonly PromptContributionNode[],
  groupId: string,
  transform: (children: readonly PromptContributionNode[]) => readonly PromptContributionNode[],
): readonly PromptContributionNode[] {
  let changed = false;
  const next = nodes.map((n) => {
    if (n.kind !== 'group') return n;
    if (n.id === groupId) {
      const updatedChildren = transform(n.children);
      if (updatedChildren === n.children) return n;
      changed = true;
      return { ...n, children: updatedChildren };
    }
    const updatedChildren = updateGroupChildrenById(n.children, groupId, transform);
    if (updatedChildren === n.children) return n;
    changed = true;
    return { ...n, children: updatedChildren };
  });
  return changed ? next : nodes;
}

export function moveContributionNode(
  nodes: readonly PromptContributionNode[],
  opts: {
    readonly nodeId: string;
    readonly targetParentId: string | null;
    readonly targetIndex: number;
  },
): readonly PromptContributionNode[] {
  const { nodeId, targetParentId, targetIndex } = opts;
  if (!Number.isInteger(targetIndex) || targetIndex < 0) return nodes;
  if (targetParentId === nodeId) return nodes;

  const { hasDuplicateId, source, targetParent } = scanTreeForMove(nodes, nodeId, targetParentId);
  if (hasDuplicateId || !source) return nodes;

  let targetLength = nodes.length;
  if (targetParentId !== null) {
    if (targetParent?.node.kind !== 'group') return nodes;
    if (hasDescendantId(source.node, targetParentId)) return nodes;
    targetLength = targetParent.node.children.length;
  }

  if (source.parentId === targetParentId) {
    if (targetIndex > targetLength - 1 || targetIndex === source.index) return nodes;
    const reorder = (list: readonly PromptContributionNode[]) =>
      reorderContributionArray(list, source.index, targetIndex);
    return targetParentId === null ? reorder(nodes) : updateGroupChildrenById(nodes, targetParentId, reorder);
  }

  if (targetIndex > targetLength) return nodes;

  const remove = (list: readonly PromptContributionNode[]) => {
    const next = [...list];
    next.splice(source.index, 1);
    return next;
  };
  const insert = (list: readonly PromptContributionNode[]) => {
    const next = [...list];
    next.splice(targetIndex, 0, source.node);
    return next;
  };

  const withoutSource =
    source.parentId === null ? remove(nodes) : updateGroupChildrenById(nodes, source.parentId, remove);
  return targetParentId === null
    ? insert(withoutSource)
    : updateGroupChildrenById(withoutSource, targetParentId, insert);
}

function collectContributionIds(nodes: readonly PromptContributionNode[], out: Set<string>): void {
  for (const n of nodes) {
    out.add(n.id);
    if (n.kind === 'group') {
      collectContributionIds(n.children, out);
    }
  }
}

export function contributionIds(nodes: readonly PromptContributionNode[]): readonly string[] {
  const ids = new Set<string>();
  collectContributionIds(nodes, ids);
  return [...ids];
}

export function diffMissingBuiltinNodes(
  currentNodes: readonly PromptContributionNode[],
  builtinNodes: readonly PromptContributionNode[],
): readonly BuiltinPromptNodeDiffItem[] {
  const presentIds = new Set<string>();
  collectContributionIds(currentNodes, presentIds);

  const missing: BuiltinPromptNodeDiffItem[] = [];
  const walk = (nodes: readonly PromptContributionNode[], parentId: string | null, parentTitle: string) => {
    for (const n of nodes) {
      if (!presentIds.has(n.id)) {
        missing.push({ node: n, parentId, parentTitle });
      } else if (n.kind === 'group') {
        walk(n.children, n.id, n.title);
      }
    }
  };
  walk(builtinNodes, null, '根节点');
  return missing;
}

export function validateContributionTree(
  nodes: readonly PromptContributionNode[],
  availablePromptAssetIds: ReadonlySet<string>,
): readonly PromptHealthWarning[] {
  const warnings: PromptHealthWarning[] = [];
  let hasEnabledPersona = false;
  let hasEnabledRoster = false;
  let hasEnabledPlanningPrompt = false;

  const walk = (list: readonly PromptContributionNode[]) => {
    for (const n of list) {
      const enabled = n.enabled !== false;
      if (!enabled) continue;
      if (n.kind === 'group') {
        walk(n.children);
        continue;
      }
      if (n.kind === 'persona') {
        hasEnabledPersona = true;
      } else if (n.kind === 'slot') {
        if (n.slotKey === 'roster') hasEnabledRoster = true;
      } else {
        if (n.kind === 'inline' && n.text.includes('{{context.roster}}')) hasEnabledRoster = true;
        const keys = n.kind === 'asset' ? [n.assetKey] : findDynamicPromptRefs(n.text).map((r) => r.ref);
        for (const assetKey of keys) {
          if (!availablePromptAssetIds.has(assetKey)) {
            warnings.push({
              code: 'missing_asset',
              nodeId: n.id,
              message: `积木「${n.title}」引用的提示词资产 "${assetKey}" 不存在`,
            });
          }
          if (
            assetKey === 'orchestrator-chat-spec' ||
            assetKey === 'orchestrator-plan-root' ||
            assetKey === 'orchestrator-agent-planning' ||
            assetKey === 'orchestrator-liteflow-planning' ||
            assetKey === 'orchestrator-planning'
          ) {
            hasEnabledPlanningPrompt = true;
          }
        }
      }
    }
  };
  walk(nodes);

  if (!hasEnabledPersona) {
    warnings.push({
      code: 'missing_persona',
      message: '当前积木树未启用「助理人设」节点，助理将缺少基础角色定位。',
    });
  }
  if (!hasEnabledRoster) {
    warnings.push({
      code: 'missing_roster',
      message: '当前积木树未启用「环境名册 (roster)」槽位，助理可能无法感知已有智能体与子规划。',
    });
  }
  if (!hasEnabledPlanningPrompt) {
    warnings.push({
      code: 'missing_planning_prompt',
      message:
        '当前未启用规划图拆分支规范资产（如 orchestrator-plan-root），助理可能无法按标准契约拆解规划节点。',
    });
  }
  return warnings;
}

function normalizePromptWhen(raw: unknown): PromptWhen | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  let facets: Record<string, readonly FacetValue[]> | undefined;
  if (obj['facets'] && typeof obj['facets'] === 'object' && !Array.isArray(obj['facets'])) {
    const out: Record<string, readonly FacetValue[]> = {};
    for (const [k, vals] of Object.entries(obj['facets'] as Record<string, unknown>)) {
      if (!Array.isArray(vals)) continue;
      const clean = vals.filter(
        (v): v is FacetValue =>
          v === null || typeof v === 'string' || typeof v === 'boolean' || typeof v === 'number',
      );
      if (clean.length > 0) out[k] = clean;
    }
    if (Object.keys(out).length > 0) facets = out;
  }
  const hasSlots = Array.isArray(obj['hasSlots'])
    ? obj['hasSlots'].filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    : undefined;
  if (!facets && (!hasSlots || hasSlots.length === 0)) return undefined;
  return {
    ...(facets ? { facets } : {}),
    ...(hasSlots && hasSlots.length > 0 ? { hasSlots } : {}),
  };
}

export function normalizeContributionNode(raw: unknown, fallbackId: string): PromptContributionNode | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj['id'] === 'string' && obj['id'].trim() ? obj['id'].trim() : fallbackId;
  const title = typeof obj['title'] === 'string' && obj['title'].trim() ? obj['title'].trim() : id;
  const enabled = obj['enabled'] === false ? false : undefined;
  const autoHeading = typeof obj['autoHeading'] === 'boolean' ? obj['autoHeading'] : undefined;
  const rawLevel = obj['headingLevel'];
  const headingLevel: 1 | 2 | 3 | 4 | undefined =
    rawLevel === 1 || rawLevel === 2 || rawLevel === 3 || rawLevel === 4 ? rawLevel : undefined;
  const when = normalizePromptWhen(obj['when']);
  const common = {
    id,
    title,
    ...(enabled !== undefined ? { enabled } : {}),
    ...(autoHeading !== undefined ? { autoHeading } : {}),
    ...(headingLevel !== undefined ? { headingLevel } : {}),
    ...(when ? { when } : {}),
  };

  switch (obj['kind']) {
    case 'group': {
      const rawChildren = Array.isArray(obj['children']) ? obj['children'] : [];
      const children = rawChildren
        .map((c, idx) => normalizeContributionNode(c, `${id}_c${idx + 1}`))
        .filter((c): c is PromptContributionNode => c !== null);
      return { ...common, kind: 'group', children };
    }
    case 'persona':
      return { ...common, kind: 'persona' };
    case 'asset': {
      const assetKey = typeof obj['assetKey'] === 'string' ? obj['assetKey'].trim() : '';
      return { ...common, kind: 'asset', assetKey };
    }
    case 'slot': {
      const slotKey = typeof obj['slotKey'] === 'string' ? obj['slotKey'].trim() : 'roster';
      const prefix = typeof obj['prefix'] === 'string' && obj['prefix'].trim() ? obj['prefix'] : undefined;
      return {
        ...common,
        kind: 'slot',
        slotKey,
        ...(prefix !== undefined ? { prefix } : {}),
      };
    }
    case 'inline': {
      const text = typeof obj['text'] === 'string' ? obj['text'] : '';
      return { ...common, kind: 'inline', text };
    }
    default:
      return null;
  }
}

export function normalizeAssistantPromptTreeConfig(
  raw: unknown,
  fallbackId = 'assistant',
): AssistantPromptTreeConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj['nodes'])) return null;
  const id = typeof obj['id'] === 'string' && obj['id'].trim() ? obj['id'].trim() : fallbackId;
  const rawVer = obj['baseBuiltinVersion'];
  const baseBuiltinVersion =
    typeof rawVer === 'number' && Number.isFinite(rawVer) && rawVer >= 1 ? Math.floor(rawVer) : 1;
  const nodes = obj['nodes']
    .map((n, idx) => normalizeContributionNode(n, `node_${idx + 1}`))
    .filter((n): n is PromptContributionNode => n !== null);
  const rawUpdated = obj['updatedAtMs'];
  const updatedAtMs = typeof rawUpdated === 'number' && Number.isFinite(rawUpdated) ? rawUpdated : undefined;
  return {
    schemaVersion: 1,
    id,
    baseBuiltinVersion,
    ...(Array.isArray(obj['baseBuiltinIds'])
      ? { baseBuiltinIds: obj['baseBuiltinIds'].filter((id): id is string => typeof id === 'string') }
      : {}),
    nodes,
    ...(updatedAtMs !== undefined ? { updatedAtMs } : {}),
  };
}
