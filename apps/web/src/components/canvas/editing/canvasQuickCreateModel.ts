import {
  type AgentCatalogEntry,
  type CanvasMaterialNode,
  type CompletedReplyRef,
  formatWorkspaceBranchName,
  type LeaseSummary,
  type PlanNodeId,
  type PlannerInput,
  type PlanState,
  STUDIO_GUIDE_AGENT_ID,
  type WorkState,
  type WorkspaceBranchInfo,
  type WorkspaceConfig,
} from '@nan-studio/protocol';
import type { CanvasNode, CanvasPlan } from '../display/canvasDisplayTypes.js';
import { getMaterialKindLabel } from '../display/canvasSidecarStore.js';
import { fullBlob, fullText, INLINE_MATERIAL_CHARS } from '../materials/materialContent.js';

export interface ConversationSource {
  readonly id: PlanNodeId;
  readonly title: string;
  readonly latestCompletedReply?: CompletedReplyRef;
}

export function conversationPlannerInput(source: ConversationSource, prompt: string): PlannerInput {
  const supplement = prompt.trim();
  const extra = supplement ? { supplement } : {};
  return source.latestCompletedReply
    ? { kind: 'conversation', sourceNodeId: source.id, turnId: source.latestCompletedReply.turnId, ...extra }
    : { kind: 'manual', ...extra };
}

export type QuickCreateMenuEntry =
  | {
      readonly kind: 'item';
      readonly id: string;
      readonly itemType:
        | 'wish'
        | 'assistant'
        | 'agent'
        | 'branch_fork'
        | 'branch_merge'
        | 'lock_acquire'
        | 'lock_release';
      readonly label: string;
      readonly subtitle?: string;
      readonly engine?: import('@nan-studio/protocol').EngineId;
      readonly agentId?: string;
      readonly badge?: string;
      readonly disabled?: boolean;
      readonly disabledReason?: string;
    }
  | {
      readonly kind: 'separator';
      readonly id: string;
    };

export type QuickCreateSelectableEntry = Extract<QuickCreateMenuEntry, { readonly kind: 'item' }>;

export interface QuickCreateMenuOptions {
  readonly workspaceAvailable?: boolean;
  readonly worktreeEnabled?: boolean;
  readonly resourceLocksEnabled?: boolean;
  /** A wish starts on its own, so only the blank canvas offers it. */
  readonly wish?: boolean;
}

/**
 * Build the Tab / right-click / multi-select quick-create menu strictly in contract order:
 * 1. Pinned "助理" (creates small `planner` node that emits draft downstream nodes)
 * 2. Valid business agents (creates `run` conversation node)
 * 3. Separator + System instruction nodes (`拉出分支` / `合回分支` / `申请资源锁` / `释放资源锁`)
 */
export function buildQuickCreateMenuEntries(
  agents: readonly AgentCatalogEntry[],
  opts?: QuickCreateMenuOptions,
): readonly QuickCreateMenuEntry[] {
  const worktreeEnabled = opts?.worktreeEnabled ?? true;
  const resourceLocksEnabled = opts?.resourceLocksEnabled ?? true;
  const entries: QuickCreateMenuEntry[] = [
    {
      kind: 'item',
      id: 'qc-assistant',
      itemType: 'assistant',
      label: '助理（规划任务）',
      subtitle: '根据输入规划草稿节点',
      badge: '置顶',
    },
  ];
  if (opts?.wish)
    entries.push({
      kind: 'item',
      id: 'qc-wish',
      itemType: 'wish',
      label: '✦ 许愿',
      subtitle: '说出想要的，按里程碑交付',
    });

  const workerAgents = agents.filter(
    (a) => a.status === 'valid' && a.config && a.id !== STUDIO_GUIDE_AGENT_ID,
  );
  if (!workerAgents.length) {
    entries.push({
      kind: 'item',
      id: 'qc-guide-chat',
      itemType: 'agent',
      agentId: STUDIO_GUIDE_AGENT_ID,
      label: '普通对话',
      subtitle:
        opts?.workspaceAvailable === false ? '先保存对话草稿，配置工作区后可执行' : '使用内置向导对话',
    });
  }
  for (const agent of workerAgents) {
    const cfg = agent.config!;
    entries.push({
      kind: 'item',
      id: `qc-agent-${agent.id}`,
      itemType: 'agent',
      agentId: agent.id,
      label: cfg.name || agent.id,
      subtitle: cfg.description || `${cfg.engine}`,
      engine: cfg.engine,
    });
  }

  entries.push(
    { kind: 'separator', id: 'qc-sep-sys' },
    {
      kind: 'item',
      id: 'qc-sys-fork',
      itemType: 'branch_fork',
      label: '拉出分支',
      subtitle: worktreeEnabled
        ? '创建隔离分支与工作目录'
        : '当前工作区未开启 Git 独立工作树，请前往工作区设置开启',
      badge: '系统',
      ...(worktreeEnabled
        ? {}
        : {
            disabled: true,
            disabledReason: '当前工作区未开启 Git 独立工作树，请前往工作区设置开启',
          }),
    },
    {
      kind: 'item',
      id: 'qc-sys-merge',
      itemType: 'branch_merge',
      label: '合回分支',
      subtitle: '排队合回父分支或主干',
      badge: '系统',
    },
    {
      kind: 'item',
      id: 'qc-sys-lock-acquire',
      itemType: 'lock_acquire',
      label: '申请资源锁',
      subtitle: resourceLocksEnabled
        ? '未获锁前阻塞下游排队等待'
        : '当前工作区未启用资源锁（执行时跳过排队）',
      badge: '系统',
    },
    {
      kind: 'item',
      id: 'qc-sys-lock-release',
      itemType: 'lock_release',
      label: '释放资源锁',
      subtitle: resourceLocksEnabled ? '归还锁并唤醒队列下一位' : '当前工作区未启用资源锁（执行时跳过排队）',
      badge: '系统',
    },
  );

  return entries;
}

/**
 * Step the active selectable index up/down while skipping separators and wrapping cleanly.
 */
export function moveQuickCreateSelection(
  entries: readonly QuickCreateMenuEntry[],
  currentIndex: number,
  delta: 1 | -1,
): number {
  const selectableIndexes: number[] = [];
  entries.forEach((e, idx) => {
    if (e.kind === 'item' && !e.disabled) selectableIndexes.push(idx);
  });
  if (selectableIndexes.length === 0) return -1;

  const curPos = selectableIndexes.indexOf(currentIndex);
  if (curPos < 0) {
    return delta === 1 ? selectableIndexes[0]! : selectableIndexes[selectableIndexes.length - 1]!;
  }
  const nextPos = (curPos + delta + selectableIndexes.length) % selectableIndexes.length;
  return selectableIndexes[nextPos]!;
}

export function getFirstSelectableIndex(entries: readonly QuickCreateMenuEntry[]): number {
  return entries.findIndex((e) => e.kind === 'item' && !e.disabled);
}

function clipBlock(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars)}…`;
}

export interface DerivedContextInput {
  readonly selectedNodes: readonly CanvasNode[];
  readonly selectedMaterials: readonly CanvasMaterialNode[];
  readonly materialRefs?: ReadonlyMap<string, string>;
  readonly workStatesById?: Readonly<Record<string, WorkState | undefined>>;
}

/**
 * Deterministic structured prompt assembly for derived multi-select nodes:
 * - Pinned materials: kind label, title, short snapshot hash, and frozen snapshot summary
 * - Chat (`run`) nodes: title + latest reply (`deliverySummary`)
 * - Lite-flow (`work`) nodes: title + status + stepProgress + completed step summaries
 * - Other nodes: title + status + summary/goal/fedNote
 */
export function buildDerivedNodeContextPrompt(input: DerivedContextInput): string {
  const sections: string[] = [];

  if (input.selectedMaterials.length > 0) {
    let available = INLINE_MATERIAL_CHARS;
    const materialLines = input.selectedMaterials.map((m) => {
      const kindLabel = getMaterialKindLabel(m.source.kind);
      const hashTag = m.source.snapshotHash.slice(0, 8);
      const text = fullText(m);
      const asFile = m.snapshot.kind === 'files' || fullBlob(m) || text.length > available;
      if (!asFile && m.snapshot.kind !== 'image') available -= text.length;
      const summary = input.materialRefs?.get(m.id) ?? (asFile ? '发送时附完整文件引用\n' : '') + text;
      return `- 【${kindLabel} · ${m.title} #${hashTag}】\n  ${summary.replace(/\n/g, '\n  ')}`;
    });
    sections.push(`### 引用固定素材（${input.selectedMaterials.length}）\n${materialLines.join('\n')}`);
  }

  if (input.selectedNodes.length > 0) {
    const nodeBlocks: string[] = [];
    for (const n of input.selectedNodes) {
      if (n.kind === 'work') {
        const ws = n.workId ? input.workStatesById?.[n.workId] : undefined;
        const lines: string[] = [`- 【子规划 · ${n.title}】（状态：${n.status}）`];
        if (n.stepProgress) lines.push(`  进度：${n.stepProgress}`);
        if (ws) {
          const stepSummaries: string[] = [];
          for (const fn of ws.plan.nodes) {
            const ns = ws.nodes[fn.id];
            if (ns?.status === 'completed' && ns.output?.summary?.trim()) {
              stepSummaries.push(`  - 步骤「${fn.name}」：${clipBlock(ns.output.summary, 320)}`);
            }
          }
          if (stepSummaries.length > 0) {
            lines.push(...stepSummaries);
          }
        } else if (n.deliverySummary?.trim()) {
          lines.push(`  摘要：${clipBlock(n.deliverySummary, 600)}`);
        } else if (n.goal?.trim()) {
          lines.push(`  目标：${clipBlock(n.goal, 400)}`);
        }
        nodeBlocks.push(lines.join('\n'));
      } else if (n.kind === 'run') {
        const content = n.deliverySummary?.trim()
          ? `最新输出：\n${clipBlock(n.deliverySummary, 800)}`
          : n.goal?.trim()
            ? `目标：${clipBlock(n.goal, 400)}`
            : '（尚无输出）';
        nodeBlocks.push(`- 【对话节点 · ${n.title}】（状态：${n.status}）\n  ${content}`);
      } else if (n.kind === 'wait') {
        const note = n.waitArm?.fedNote?.trim() || n.waitArm?.reason || '';
        nodeBlocks.push(`- 【等待 · ${n.title}】${note ? `：${clipBlock(note, 400)}` : ''}`);
      } else if (n.kind === 'branch_fork') {
        nodeBlocks.push(
          `- 【拉出分支 · ${n.title}】分支=${n.branchName ?? '-'}（基准=${n.baseBranch ?? '-'}）`,
        );
      } else if (n.kind === 'branch_merge') {
        nodeBlocks.push(
          `- 【合回分支 · ${n.title}】目标=${n.targetBranch ?? '-'}（状态：${n.status}）${n.deliverySummary ? `：${clipBlock(n.deliverySummary, 400)}` : ''}`,
        );
      } else {
        const content = n.deliverySummary?.trim() || n.goal?.trim() || '';
        nodeBlocks.push(
          `- 【${n.title}】（状态：${n.status}）${content ? `：${clipBlock(content, 400)}` : ''}`,
        );
      }
    }
    sections.push(`### 引用节点（${input.selectedNodes.length}）\n${nodeBlocks.join('\n')}`);
  }

  return sections.join('\n\n');
}

export function combineContextAndPrompt(contextText: string, extraPrompt: string): string {
  const ctx = contextText.trim();
  const extra = extraPrompt.trim();
  if (!ctx) return extra;
  if (!extra) return ctx;
  return `${ctx}\n\n---\n${extra}`;
}

export function computePopoverPosition(
  anchor: { readonly x: number; readonly y: number },
  size: { readonly width: number; readonly height: number },
  viewport: { readonly width: number; readonly height: number },
  margin = 12,
): { readonly left: number; readonly top: number } {
  let left = anchor.x;
  let top = anchor.y;
  if (left + size.width > viewport.width - margin) {
    left = viewport.width - size.width - margin;
  }
  if (top + size.height > viewport.height - margin) {
    top = viewport.height - size.height - margin;
  }
  return {
    left: Math.max(margin, left),
    top: Math.max(margin, top),
  };
}

export interface SelectableBranchOption {
  readonly name: string;
  readonly label: string;
}

/**
 * Derive sensible default base/target branches when opening the quick-create popover
 * for `branch_fork` or `branch_merge`.
 *
 * - Walks execution edges upstream starting from `sourceNodeId` (or `selectedNodes`),
 *   including the start node itself when it is a `branch_fork`.
 * - Stops at completed `branch_merge` barriers and stops at the nearest active `branch_fork`.
 * - When a single upstream `branch_fork` is found:
 *   - Forking from it defaults `forkBaseBranch` to that fork's own branch name.
 *   - Merging from it defaults `mergeTargetBranch` to that fork's parent/target branch.
 */
export function resolveQuickCreateBranchDefaults(input: {
  readonly plan: CanvasPlan | null;
  readonly sourceNodeId?: PlanNodeId;
  readonly selectedNodes?: readonly CanvasNode[];
  readonly leases?: readonly LeaseSummary[];
  readonly workspace?: WorkspaceConfig;
  readonly defaultWorkspaceBaseBranch: string;
}): {
  readonly forkBaseBranch: string;
  readonly mergeTargetBranch: string;
  readonly suggestedBranchName: string;
  readonly canvasActiveBranches: readonly string[];
} {
  const defaultBase =
    input.workspace?.worktree?.defaultBaseBranch?.trim() || input.defaultWorkspaceBaseBranch.trim() || 'main';
  const plan = input.plan;
  const suffix = plan ? `${plan.id.slice(-6)}-${(input.sourceNodeId ?? 'fork').slice(-4)}` : 'branch';
  const suggestedBranchName = formatWorkspaceBranchName(input.workspace, suffix);
  if (!plan) {
    return {
      forkBaseBranch: defaultBase,
      mergeTargetBranch: defaultBase,
      suggestedBranchName,
      canvasActiveBranches: [],
    };
  }

  const leaseById = new Map<string, LeaseSummary>((input.leases ?? []).map((l) => [l.id, l]));
  const getForkBranch = (n: Extract<CanvasNode, { kind: 'branch_fork' }>): string | undefined => {
    const lease = n.leaseId ? leaseById.get(n.leaseId) : undefined;
    return n.branchName?.trim() || lease?.branchName?.trim() || undefined;
  };
  const getForkTarget = (n: Extract<CanvasNode, { kind: 'branch_fork' }>): string | undefined => {
    const lease = n.leaseId ? leaseById.get(n.leaseId) : undefined;
    return (
      n.targetBranch?.trim() ||
      n.baseBranch?.trim() ||
      lease?.targetBranch?.trim() ||
      lease?.parentBranch?.trim() ||
      undefined
    );
  };

  const canvasActiveBranches: string[] = [];
  const seenCanvasBranches = new Set<string>();
  for (const n of plan.nodes) {
    if (n.kind !== 'branch_fork' || n.status === 'archived' || n.status === 'failed') continue;
    const b = getForkBranch(n);
    if (b && !seenCanvasBranches.has(b)) {
      seenCanvasBranches.add(b);
      canvasActiveBranches.push(b);
    }
  }

  const startIds: PlanNodeId[] = input.sourceNodeId
    ? [input.sourceNodeId]
    : (input.selectedNodes ?? []).map((n) => n.id);
  if (startIds.length === 0) {
    return {
      forkBaseBranch: defaultBase,
      mergeTargetBranch: defaultBase,
      suggestedBranchName,
      canvasActiveBranches,
    };
  }

  const byId = new Map<PlanNodeId, CanvasNode>(plan.nodes.map((n) => [n.id, n]));
  const visited = new Set<PlanNodeId>();
  const foundForks = new Map<PlanNodeId, Extract<CanvasNode, { kind: 'branch_fork' }>>();

  const walk = (curId: PlanNodeId): void => {
    if (visited.has(curId)) return;
    visited.add(curId);
    const node = byId.get(curId);
    if (!node || node.kind === 'root') return;
    if (node.kind === 'branch_fork') {
      if (node.status !== 'archived' && node.status !== 'failed') {
        foundForks.set(node.id, node);
      }
      return;
    }
    if (node.kind === 'branch_merge' && node.status === 'completed') {
      return;
    }
    for (const edge of plan.edges) {
      if (edge.to === curId) {
        walk(edge.from);
      }
    }
  };

  for (const sid of startIds) {
    walk(sid);
  }

  const upstreamForks = [...foundForks.values()];
  if (upstreamForks.length === 1) {
    const uf = upstreamForks[0]!;
    return {
      forkBaseBranch: getForkBranch(uf) ?? defaultBase,
      mergeTargetBranch: getForkTarget(uf) ?? defaultBase,
      suggestedBranchName,
      canvasActiveBranches,
    };
  }

  if (upstreamForks.length > 1) {
    const targets = new Set(upstreamForks.map((f) => getForkTarget(f) ?? '').filter(Boolean));
    const sharedTarget = targets.size === 1 ? [...targets][0]! : defaultBase;
    return {
      forkBaseBranch: defaultBase,
      mergeTargetBranch: sharedTarget,
      suggestedBranchName,
      canvasActiveBranches,
    };
  }

  return {
    forkBaseBranch: defaultBase,
    mergeTargetBranch: defaultBase,
    suggestedBranchName,
    canvasActiveBranches,
  };
}

export type CanvasForkSource = {
  readonly name: string;
  readonly label: string;
} & (
  | { readonly kind: 'plan'; readonly parentNodeId?: PlanNodeId }
  | { readonly kind: 'branch'; readonly parentNodeId: PlanNodeId }
);

export function forkSourceKey(source: CanvasForkSource): string {
  return source.kind === 'plan' ? 'plan' : `branch:${source.parentNodeId}`;
}

/** Fork sources must identify a parent on this canvas. Repository branches are merge targets only. */
export function canvasBranchLeases(plan: CanvasPlan | null | undefined, leases: readonly LeaseSummary[]) {
  if (!plan) return { planLease: null, planMountedLeases: [] };
  const workIds = new Set(plan.workIds);
  const forkIds = new Set(
    plan.nodes.flatMap((n) => (n.kind === 'branch_fork' && n.leaseId ? [n.leaseId] : [])),
  );
  for (const n of plan.nodes) if (n.kind === 'work' && n.workId) workIds.add(n.workId);
  const active = leases.filter(
    (l) =>
      l.status !== 'released' &&
      (l.owner.kind === 'plan'
        ? l.owner.planId === plan.id
        : l.owner.kind === 'work' && workIds.has(l.owner.workId)),
  );
  const planLease = active.find((l) => l.owner.kind === 'plan' && !forkIds.has(l.id)) ?? null;
  return { planLease, planMountedLeases: active.filter((l) => l !== planLease) };
}

export function canvasForkSources(
  plan: (CanvasPlan & Partial<Pick<PlanState, 'scope' | 'defaultWorkspaceId'>>) | null,
  leases: readonly LeaseSummary[],
  base: string,
  workspaceId?: string,
): CanvasForkSource[] {
  if (!plan) return [];
  const root = plan.nodes.find((n) => n.kind === 'root');
  const currentWorkspaceId =
    workspaceId ?? (plan.scope?.kind === 'workspace' ? plan.scope.workspaceId : plan.defaultWorkspaceId);
  const mounted = leases.filter(
    (l) =>
      l.owner.kind === 'plan' &&
      l.owner.planId === plan.id &&
      l.status === 'mounted' &&
      l.workspaceId === currentWorkspaceId,
  );
  const byId = new Map(mounted.map((l) => [l.id, l]));
  const sources: CanvasForkSource[] = [];
  const forkIds = new Set(
    plan.nodes.flatMap((n) => (n.kind === 'branch_fork' && n.leaseId ? [n.leaseId] : [])),
  );
  const rootName = mounted.find((l) => !forkIds.has(l.id))?.branchName?.trim() || base.trim() || 'main';
  sources.push({
    kind: 'plan',
    name: rootName,
    ...(root ? { parentNodeId: root.id } : {}),
    label: `${rootName} · 当前画布根分支`,
  });
  for (const node of plan.nodes) {
    if (node.kind !== 'branch_fork' || node.draft || node.status !== 'completed') continue;
    const lease = node.leaseId ? byId.get(node.leaseId) : undefined;
    if (!lease) continue;
    const name = lease.branchName?.trim();
    if (!name) continue;
    sources.push({ kind: 'branch', name, parentNodeId: node.id, label: `${name} · ${node.title}` });
  }
  return sources;
}

/**
 * Build deduplicated selectable branch options combining preferred default,
 * active canvas `branch_fork` branches, and workspace Git branches.
 */
export function buildSelectableBranchOptions(input: {
  readonly workspaceBranches: readonly WorkspaceBranchInfo[];
  readonly canvasActiveBranches: readonly string[];
  readonly preferredBranch: string;
  readonly defaultBranch?: string | null;
}): readonly SelectableBranchOption[] {
  const out: SelectableBranchOption[] = [];
  const seen = new Set<string>();
  const wsByName = new Map(input.workspaceBranches.map((b) => [b.name, b]));
  const canvasSet = new Set(input.canvasActiveBranches);
  const defaultName = input.defaultBranch?.trim() || undefined;

  const push = (name: string) => {
    const clean = name.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    const ws = wsByName.get(clean);
    const tags: string[] = [];
    if (canvasSet.has(clean)) tags.push('画布分支');
    if (ws?.current) tags.push('当前');
    if (defaultName && clean === defaultName) tags.push('默认');
    out.push({
      name: clean,
      label: tags.length > 0 ? `${clean}（${tags.join(' · ')}）` : clean,
    });
  };

  if (input.preferredBranch) push(input.preferredBranch);
  for (const cb of input.canvasActiveBranches) push(cb);
  for (const wb of input.workspaceBranches) push(wb.name);
  return out;
}
