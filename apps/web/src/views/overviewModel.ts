import type {
  AgentCatalogEntry,
  FlowCatalogEntry,
  FlowDocument,
  FlowSource,
  WorkspaceId,
} from '@nan-studio/protocol';
import { parseFlowDocumentSafe } from '../components/flows/flowGraphLayout.js';
import type { UnifiedTaskItem } from '../studio/taskSidebarModel.js';

export type HomeLaunchMode = 'chat' | 'case' | 'work';
export type WorkIsolationChoice = 'default' | 'worktree' | 'direct';
export type RecentKindFilter = 'all' | UnifiedTaskItem['kind'];
export type RecentStatusFilter = 'all' | 'waiting' | 'active' | 'history';

export interface ParsedFlowOption {
  readonly entry: FlowCatalogEntry;
  readonly doc: FlowDocument;
  readonly defaultIsolationLabel: 'Worktree' | '直跑' | '混合';
}

const PREFERRED_FLOW_IDS: readonly string[] = ['ns-feature-auto', 'ns-refactor-auto', 'nan-release-flow'];

export function inferFlowIsolationSummary(doc: FlowDocument): 'Worktree' | '直跑' | '混合' {
  const taskNodes = doc.nodes.filter((node) => node.kind === 'task');
  if (taskNodes.length === 0) return '直跑';
  const mountCount = taskNodes.filter((node) => node.autoMount === true).length;
  if (mountCount === 0) return '直跑';
  if (mountCount === taskNodes.length) return 'Worktree';
  return '混合';
}

export function buildFlowOptions(flows: readonly FlowCatalogEntry[]): readonly ParsedFlowOption[] {
  const parsed: ParsedFlowOption[] = [];
  for (const entry of flows) {
    if (entry.status !== 'valid') continue;
    const doc = parseFlowDocumentSafe(entry.rawJson);
    if (!doc) continue;
    parsed.push({
      entry,
      doc,
      defaultIsolationLabel: inferFlowIsolationSummary(doc),
    });
  }

  return [...parsed].sort((a, b) => {
    const aLayerScore = a.entry.layer === 'workspace' ? 0 : a.entry.layer === 'global' ? 1 : 2;
    const bLayerScore = b.entry.layer === 'workspace' ? 0 : b.entry.layer === 'global' ? 1 : 2;
    if (aLayerScore !== bLayerScore) return aLayerScore - bLayerScore;

    const aPref = PREFERRED_FLOW_IDS.indexOf(a.doc.id);
    const bPref = PREFERRED_FLOW_IDS.indexOf(b.doc.id);
    if (aPref !== -1 || bPref !== -1) {
      if (aPref === -1) return 1;
      if (bPref === -1) return -1;
      return aPref - bPref;
    }
    return a.doc.name.localeCompare(b.doc.name, 'zh-CN');
  });
}

export function resolveFlowSourceWithIsolation(
  doc: FlowDocument,
  isolation: WorkIsolationChoice,
  opts?: { readonly isTemplate?: boolean },
): FlowSource {
  const isTemplate = opts?.isTemplate ?? true;
  if (isTemplate && isolation === 'default') {
    return { kind: 'template', ref: doc.id };
  }

  const wantAutoMount =
    isolation === 'default' ? inferFlowIsolationSummary(doc) === 'Worktree' : isolation === 'worktree';

  if (isTemplate) {
    const taskNodes = doc.nodes.filter((node) => node.kind === 'task');
    const alreadyMatches =
      taskNodes.length > 0 && taskNodes.every((node) => Boolean(node.autoMount) === wantAutoMount);
    if (alreadyMatches) {
      return { kind: 'template', ref: doc.id };
    }
  }

  return {
    kind: 'document',
    document: {
      ...doc,
      nodes: doc.nodes.map((node) => (node.kind === 'task' ? { ...node, autoMount: wantAutoMount } : node)),
    },
  };
}

export function pickQuickLaunchFlows(
  flowOptions: readonly ParsedFlowOption[],
  limit = 4,
): readonly ParsedFlowOption[] {
  return flowOptions.slice(0, limit);
}

export function pickQuickLaunchAgents(
  agents: readonly AgentCatalogEntry[],
  limit = 4,
): readonly AgentCatalogEntry[] {
  const valid = agents.filter((a) => a.status === 'valid');
  const sorted = [...valid].sort((a, b) => {
    const aLayer = a.layer === 'workspace' ? 0 : a.layer === 'global' ? 1 : 2;
    const bLayer = b.layer === 'workspace' ? 0 : b.layer === 'global' ? 1 : 2;
    if (aLayer !== bLayer) return aLayer - bLayer;
    return (a.config?.name ?? a.id).localeCompare(b.config?.name ?? b.id, 'zh-CN');
  });
  return sorted.slice(0, limit);
}

export function filterRecentTasks(opts: {
  readonly items: readonly UnifiedTaskItem[];
  readonly kindFilter: RecentKindFilter;
  readonly statusFilter: RecentStatusFilter;
  readonly onlyActiveWs: boolean;
  readonly activeWorkspaceId: WorkspaceId | '';
  readonly limit?: number;
}): {
  readonly scopedItems: readonly UnifiedTaskItem[];
  readonly statusFilteredItems: readonly UnifiedTaskItem[];
  readonly kindFilterCounts: Readonly<Record<RecentKindFilter, number>>;
  readonly visibleItems: readonly UnifiedTaskItem[];
} {
  const { items, kindFilter, statusFilter, onlyActiveWs, activeWorkspaceId, limit = 8 } = opts;

  const scopedItems =
    onlyActiveWs && activeWorkspaceId
      ? items.filter((item) => item.workspaceId === activeWorkspaceId)
      : items;

  const statusFilteredItems =
    statusFilter === 'all' ? scopedItems : scopedItems.filter((item) => item.bucket === statusFilter);

  let chat = 0;
  let caseCount = 0;
  let work = 0;
  for (const item of statusFilteredItems) {
    if (item.kind === 'chat') chat += 1;
    else if (item.kind === 'case') caseCount += 1;
    else work += 1;
  }

  const kindFilterCounts: Readonly<Record<RecentKindFilter, number>> = {
    all: statusFilteredItems.length,
    chat,
    case: caseCount,
    work,
  };

  const byKind =
    kindFilter === 'all'
      ? statusFilteredItems
      : statusFilteredItems.filter((item) => item.kind === kindFilter);

  return {
    scopedItems,
    statusFilteredItems,
    kindFilterCounts,
    visibleItems: byKind.slice(0, limit),
  };
}
