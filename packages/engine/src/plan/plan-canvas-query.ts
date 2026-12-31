import { failedAttempt, getActiveBlackboardValue } from '@nan-studio/core';
import {
  type CanvasAttentionKind,
  type CanvasDetailQuery,
  type CanvasDetailResult,
  type CanvasDetailValue,
  type CanvasEndpoint,
  type CanvasNodeIndexEntry,
  type CanvasProjectedEdge,
  type CanvasViewScope,
  type CommandResult,
  canvasEdgePattern,
  collectMaterialSourceRefs,
  computeJoinDependencyDetails,
  computeJoinProgress,
  err,
  liveWishNodes,
  makeError,
  ok,
  type PlanCanvasSidecarSnapshot,
  type PlanCanvasSummary,
  type PlanNode,
  type PlanNodeId,
  type PlanState,
  planWorkflowGraph,
  proposalSlots,
  publicSlots,
  type WorkId,
  type WorkState,
  wishCardOf,
} from '@nan-studio/protocol';

type ReadWork = (id: WorkId) => WorkState | undefined;
type Snapshot = PlanCanvasSidecarSnapshot;

function attention(node: PlanNode, work: WorkState | undefined): CanvasAttentionKind | undefined {
  const stages = work ? Object.values(work.nodes) : [];
  if (
    node.status === 'awaiting_approval' ||
    work?.status === 'awaiting_approval' ||
    stages.some((s) => s.status === 'awaiting')
  )
    return 'approval';
  if (node.mergeStatus === 'conflict') return 'conflict';
  if (node.status === 'failed' || work?.status === 'failed') return 'failed';
  if (
    node.lockWaitBucket ||
    (node.kind === 'lock_acquire' && node.waitingBucket) ||
    stages.some((s) => s.status === 'queued' && s.waitingFor.some((w) => w.kind === 'lock'))
  )
    return 'resource-lock';
  if (node.status === 'waiting') return 'input';
  return undefined;
}
function indexNode(
  node: PlanNode,
  work: WorkState | undefined,
  live: ReadonlySet<PlanNodeId>,
): CanvasNodeIndexEntry {
  const issue = attention(node, work);
  const flow = node.kind === 'work' ? (node.inlineFlow ?? node.templateSnapshot) : undefined;
  const topology = work?.plan ?? flow;
  const executors =
    work && flow ? new Map(work.plan.nodes.map((n) => [String(n.id), n.executor])) : undefined;
  return {
    id: node.id,
    title: node.title,
    ...(node.wishTree ? { wishCard: wishCardOf(node.wishTree, live, node.id) } : {}),
    ...(node.wish
      ? {
          wishPreview: {
            name: node.wish.name,
            captain: node.wish.captain.ref || node.wish.captain.engine || '队长',
            resources: node.wish.resources.length,
            progress: node.well?.rounds ?? 0,
            limit: node.well?.limit ?? node.wish.maxRounds,
            elapsedMs: node.well?.usedMs ?? 0,
            since: node.well?.since ?? null,
            deliveries: node.well?.files.length ?? 0,
            minutes: node.well ? node.well.budgetMs / 60000 : node.wish.maxMinutes,
            ...(node.well ? { phase: node.well.phase } : {}),
            latest: (
              node.well?.summary ||
              node.well?.tasks
                .filter((t) => t.status === 'running')
                .map((t) => t.label)
                .join('、') ||
              node.well?.timeline.at(-1)?.summary ||
              node.wish.name
            ).slice(0, 90),
          },
        }
      : {}),
    ...(topology && flow
      ? {
          templateGraph: planWorkflowGraph(
            { id: flow.id, nodes: topology.nodes, edges: topology.edges },
            {
              id: node.id,
              draft: node.draft,
              status: node.status,
              ...(work ? { workId: work.id } : {}),
              state(id) {
                const stage = work?.nodes[id as import('@nan-studio/protocol').NodeId];
                if (!stage) return {};
                const executor = executors?.get(id);
                const alias =
                  executor?.kind === 'agent' ? work?.definitions.agents[executor.agentRef]?.name : undefined;

                const last = stage.history.filter((h) => h.exit !== undefined).at(-1);
                const original = flow.nodes.find((n) => n.id === id);
                const loops = work?.plan.edges
                  .filter((e) => e.from === id && e.back)
                  .reduce((total, e) => total + (work.loopCounters[e.id] ?? 0), 0);
                const rule = original?.condition
                  ?.replace(/nodes\.([\w-]+)\.attempt/g, (_, key: string) => {
                    const count = work?.nodes[key as import('@nan-studio/protocol').NodeId]?.attempt;
                    return (
                      (flow.nodes.find((n) => n.id === key)?.name ?? key) + '执行 ' + (count ?? 0) + ' 次'
                    );
                  })
                  .replace(/vars\.([\w-]+)/g, (_, key: string) =>
                    String(
                      work
                        ? (getActiveBlackboardValue(
                            'vars.' + key,
                            work.blackboard.writes,
                            work.plan.blackboard,
                          ) ?? key)
                        : key,
                    ),
                  )
                  .replaceAll('input.', '')
                  .replaceAll('&&', '且')
                  .replaceAll('||', '或')
                  .replace(/!(?!=)/g, '未开启')
                  .replaceAll('>=', '≥');
                const basis = original?.kind === 'branch' ? last?.comment || rule : undefined;
                return {
                  ...(last?.exit ? { previousExit: last.exit } : {}),
                  ...(basis ? { basis: basis.slice(0, 300) } : {}),
                  ...(loops ? { loops } : {}),
                  status: stage.status,
                  attempt: stage.attempt,
                  ...(alias ? { alias } : {}),
                  ...(stage.runtime ? { runtime: stage.runtime } : {}),
                  ...(stage.status === 'running' && !stage.awaitingPermission
                    ? { liveTurn: stage.turnId }
                    : {}),
                  ...(stage.status === 'completed' && stage.exit ? { exit: stage.exit } : {}),
                };
              },
            },
          ),
        }
      : {}),
    ...(node.relay ? { relay: node.relay } : {}),
    ...(node.kind === 'work' && node.status === 'failed' && node.deliverySummary
      ? { deliverySummary: node.deliverySummary.slice(0, 500) }
      : node.kind === 'planner' && (node.relay || node.subPlan) && node.deliverySummary
        ? { deliverySummary: node.deliverySummary.slice(-500) }
        : {}),
    ...(node.relayOwner ? { relayOwner: node.relayOwner } : {}),
    ...(node.kind === 'planner' && node.subPlan ? { outputSlots: proposalSlots(node.subPlan) } : {}),
    ...(node.kind === 'work' ? { outputSlots: publicSlots(node.inlineFlow ?? node.templateSnapshot) } : {}),
    ...(node.initialImages?.length ? { initialImages: node.initialImages } : {}),
    ...(node.kind === 'wait' && node.waitArm.attachments?.length
      ? { waitAttachments: node.waitArm.attachments }
      : {}),
    ...(node.artifactRefs?.length ? { artifactRefs: node.artifactRefs } : {}),
    ...(node.previousDeliveries?.length || node.failedAttempts?.some((a) => a.artifactRefs?.length)
      ? {
          previousDeliveries: [
            ...(node.previousDeliveries ?? []),
            ...(node.failedAttempts ?? []).flatMap((a, i) =>
              a.artifactRefs?.length ? [{ round: i + 1, files: a.artifactRefs }] : [],
            ),
          ],
        }
      : {}),
    kind: node.kind,
    status: node.status,
    draft: node.draft,
    ...(node.latestCompletedReply ? { latestCompletedReply: node.latestCompletedReply } : {}),
    ...(node.kind === 'branch_fork' && node.leaseId ? { leaseId: node.leaseId } : {}),
    ...(node.kind === 'run' && node.runId ? { runId: node.runId } : {}),
    ...(node.kind === 'work' && node.workId ? { workId: node.workId } : {}),
    ...(work?.timing && { workTiming: work.timing }),
    ...(issue ? { attention: issue } : {}),
    detailVersion: work ? String(work.lastSeq) : '-',
  };
}
const priority: readonly CanvasAttentionKind[] = ['approval', 'conflict', 'failed', 'input', 'resource-lock'];
function resolveScope(plan: PlanState, scope: CanvasViewScope) {
  const nodes = new Map(plan.nodes.map((n) => [n.id, n]));
  if (scope.collapsedGroups.length > nodes.size / 2) return undefined;
  const hidden = new Map<PlanNodeId, CanvasEndpoint>();
  const seen = new Set<PlanNodeId>();
  const groupIds = new Set<string>();

  const visible = new Set<PlanNodeId>();
  for (const n of plan.nodes) {
    if (!scope.showArchived && n.status === 'archived') continue;
    visible.add(n.id);
  }
  for (const { groupId, memberIds } of scope.collapsedGroups) {
    if (groupIds.has(groupId) || memberIds.length < 2) return undefined;
    groupIds.add(groupId);
    for (const id of memberIds) {
      const member = nodes.get(id);
      if (!member || member.kind === 'root' || seen.has(id)) return undefined;
      seen.add(id);
    }
    const members = memberIds.filter((id) => visible.has(id));
    if (!members.length) continue;
    for (const id of members) {
      hidden.set(id, { kind: 'group', id: groupId });
      visible.delete(id);
    }
  }
  return { nodes, hidden, visible };
}
function projectEdges(
  plan: PlanState,
  snapshot: Snapshot,
  scope: NonNullable<ReturnType<typeof resolveScope>>,
) {
  const edges = new Map<string, CanvasProjectedEdge>();
  const materials = new Set(snapshot.state.materials.map((m) => m.id));
  const endpoint = (id: PlanNodeId): CanvasEndpoint | undefined =>
    scope.hidden.get(id) ?? (scope.visible.has(id) ? { kind: 'node', id } : undefined);
  const ranks = { flowing: 3, dashed: 2, solid: 1, reference: 0 };
  function add(
    from: CanvasEndpoint | undefined,
    to: CanvasEndpoint | undefined,
    edge?: PlanState['edges'][number] | { kind: 'wait_blocks' | 'join'; to: PlanNodeId },
    count = 1,
  ) {
    if (!from || !to || (from.kind === to.kind && from.id === to.id)) return;
    const authored = edge && 'id' in edge ? edge : undefined;
    const target = edge && scope.nodes.get(edge.to);
    const pattern = canvasEdgePattern(edge?.kind, target);
    const family = edge ? 'topology' : 'reference';
    const bundled = from.kind === 'group' || to.kind === 'group';
    const key =
      !bundled && authored
        ? `edge:${authored.id}`
        : JSON.stringify([from, to, bundled ? family : (edge?.kind ?? family)]);
    const old = edges.get(key);
    edges.set(key, {
      from,
      to,
      family,
      count: (old?.count ?? 0) + count,
      pattern: old && ranks[old.pattern] > ranks[pattern] ? old.pattern : pattern,
      ...(!bundled && authored
        ? { edgeId: authored.id, edgeKind: authored.kind }
        : edge && !('id' in edge)
          ? { edgeKind: edge.kind }
          : {}),
    });
  }
  const authoredJoins = new Map<PlanNodeId, Set<PlanNodeId>>();
  for (const edge of plan.edges) {
    add(endpoint(edge.from), endpoint(edge.to), edge);
    if (edge.kind === 'join') {
      const upstream = authoredJoins.get(edge.to) ?? new Set<PlanNodeId>();
      upstream.add(edge.from);
      authoredJoins.set(edge.to, upstream);
    }
  }
  for (const node of plan.nodes) {
    if (node.kind === 'join') {
      for (const dep of new Set(node.dependsOn)) {
        if (!authoredJoins.get(node.id)?.has(dep))
          add(endpoint(dep), endpoint(node.id), { kind: 'join', to: node.id });
      }
    }
    if (node.kind !== 'wait') continue;
    for (const blocked of new Set(node.blocks))
      add(endpoint(node.id), endpoint(blocked), { kind: 'wait_blocks', to: blocked });
  }
  const refs = (to: CanvasEndpoint | undefined, sources: PlanNode['sourceRefs']) => {
    if (!sources || !to) return;
    for (const id of sources.nodeIds ?? [])
      add(endpoint(id), to, undefined, Math.max(1, new Set(sources.slots?.[id]).size));
    for (const id of sources.materialIds ?? []) if (materials.has(id)) add({ kind: 'material', id }, to);
  };
  for (const node of plan.nodes) refs(endpoint(node.id), node.sourceRefs);
  for (const m of snapshot.state.materials)
    refs({ kind: 'material', id: m.id }, collectMaterialSourceRefs(m.source));
  return Array.from(edges.values());
}

function joinSummary(plan: PlanState, node: Extract<PlanNode, { kind: 'join' }>) {
  const progress = computeJoinProgress(plan, node);
  if (progress.kind !== 'blocked' && progress.kind !== 'invalid') return { progress };
  const firstBlocker = computeJoinDependencyDetails(plan, node).find((d) =>
    progress.kind === 'invalid' ? !!d.invalidReason : d.blockReason === progress.reason,
  );
  return { progress, ...(firstBlocker ? { firstBlocker } : {}) };
}

function failureSummary(plan: PlanState, node: PlanNode) {
  const files = node.mergeConflictFiles?.length
    ? node.mergeConflictFiles
    : 'preflight' in node
      ? node.preflight?.conflictFiles
      : undefined;
  const reason = files?.length
    ? `冲突 ${files.length} 个文件 · ${files[0]}`
    : failedAttempt(plan, node).message;
  // Only visible cards get a preview. Full diagnostics and paths stay in the detail view.
  return reason.length > 240 ? `${reason.slice(0, 240)}…` : reason;
}

// Unchanged nodes are shared between immutable plan snapshots. Record the first
// sequence at which we saw each object, without pinning old plans or reading
// potentially large bodies to calculate a digest on every list notification.
const nodeRevisions = new WeakMap<PlanNode, number>();
function nodeRevision(node: PlanNode, seq: number) {
  const known = nodeRevisions.get(node);
  if (known !== undefined) return known;
  nodeRevisions.set(node, seq);
  return seq;
}

export function canvasSummary(
  plan: PlanState,
  snapshot: Snapshot,
  view: CanvasViewScope,
  read: ReadWork,
): CommandResult<PlanCanvasSummary> {
  const scope = resolveScope(plan, view);
  if (!scope) return err(makeError('INVALID_COMMAND_PAYLOAD', '分组范围无效'));
  const groups: PlanCanvasSummary['groups'][number][] = [];
  const index = new Map<PlanNodeId, CanvasNodeIndexEntry>();
  const cards: PlanCanvasSummary['cards'][number][] = [];
  const materials = new Set(snapshot.state.materials.map((m) => m.id));
  const live = liveWishNodes(plan.nodes);
  for (const n of plan.nodes) {
    const work = n.kind === 'work' && n.workId ? read(n.workId) : undefined;
    const brokenReferences =
      (n.sourceRefs?.nodeIds?.filter(
        (id) => !scope.nodes.has(id) || scope.nodes.get(id)?.status === 'superseded',
      ).length ?? 0) + (n.sourceRefs?.materialIds?.filter((id) => !materials.has(id)).length ?? 0);
    const entry = { ...indexNode(n, work, live), ...(brokenReferences ? { brokenReferences } : {}) };
    index.set(n.id, entry);
    if (scope.visible.has(n.id))
      cards.push({
        ...entry,
        nodeRevision: nodeRevision(n, plan.lastSeq),
        pendingProposal: !!n.pendingProposal,
        ...(entry.attention === 'failed' || entry.attention === 'conflict'
          ? { failureSummary: failureSummary(plan, n) }
          : {}),
        ...(n.kind === 'join' ? { join: joinSummary(plan, n) } : {}),
        ...(n.mergeStatus ? { mergeStatus: n.mergeStatus } : {}),
        ...(n.kind === 'work'
          ? {
              ...(work?.status || n.workStatus ? { workStatus: work?.status ?? n.workStatus } : {}),
              ...(n.stepProgress ? { stepProgress: n.stepProgress } : {}),
            }
          : {}),
      });
  }
  for (const { groupId, memberIds } of view.collapsedGroups) {
    const members = memberIds.filter((id) => scope.hidden.has(id)).map((id) => index.get(id)!);
    if (!members.length) continue;
    const issues = members.filter((m) => m.attention);
    const first = priority
      .map((kind) => issues.find((m) => m.attention === kind))
      .find((m) => m !== undefined);
    groups.push({
      groupId,
      total: members.length,
      completed: members.filter((m) => m.status === 'completed').length,
      ...(first?.attention
        ? {
            attention: {
              kind: first.attention,
              count: issues.length,
              firstNodeId: first.id,
            },
          }
        : {}),
    });
  }
  const {
    id,
    status,
    scope: owner,
    canvasIsolation,
    workTypeId,
    defaultWorkspaceId,
    defaultNodeId,
    createdAtMs,
    updatedAtMs,
  } = plan;
  return ok({
    plan: {
      id,
      status,
      recoveries: plan.recoveries ?? [],
      repairs: plan.repairs ?? [],
      title: plan.brief.title,
      scope: owner,
      canvasIsolation,
      workTypeId,
      createdAtMs,
      updatedAtMs,
      ...(defaultWorkspaceId ? { defaultWorkspaceId } : {}),
      ...(defaultNodeId ? { defaultNodeId } : {}),
    },
    nodeIndex: Array.from(index.values()),
    cards,
    groups,
    edges: projectEdges(plan, snapshot, scope),
    version: { planId: id, planSeq: plan.lastSeq, displayRevision: snapshot.revision },
  });
}
export function canvasDetails(
  plan: PlanState,
  snapshot: Snapshot,
  query: CanvasDetailQuery,
  read: ReadWork,
): CommandResult<readonly CanvasDetailResult[]> {
  const scope = resolveScope(plan, query.scope);
  if (!scope || query.targets.length < 1 || query.targets.length > 64)
    return err(makeError('INVALID_COMMAND_PAYLOAD', '查询范围无效'));
  const { planId, planSeq, displayRevision } = query.version;
  if (planId !== plan.id || planSeq !== plan.lastSeq || displayRevision !== snapshot.revision)
    return err(makeError('STALE_VIEW', '画布已更新，请刷新摘要'));
  const materials = new Map(snapshot.state.materials.map((m) => [m.id, m]));
  return ok(
    query.targets.map((target): CanvasDetailResult => {
      const missing: CanvasDetailResult = {
        kind: 'failed',
        target,
        error: makeError('INVALID_COMMAND_PAYLOAD', '目标不存在或不可见'),
      };
      if (target.kind === 'material-body') {
        const material = materials.get(target.materialId);
        return material
          ? {
              kind: 'loaded',
              target,
              value: { kind: 'material-body', material },
              version: String(displayRevision),
            }
          : missing;
      }
      const n = scope.nodes.get(target.nodeId);
      if (!n || !scope.visible.has(target.nodeId)) return missing;
      const work = n.kind === 'work' && n.workId ? read(n.workId) : undefined;
      const version = work ? String(work.lastSeq) : '-';
      if (target.detailVersion !== version)
        return { kind: 'failed', target, error: makeError('STALE_VIEW', '工作已更新，请刷新摘要') };
      const loaded = (value: CanvasDetailValue): CanvasDetailResult => ({
        kind: 'loaded',
        target,
        version,
        value,
      });
      switch (target.kind) {
        case 'card':
          return loaded({
            kind: 'card',
            ...(n.kind === 'work'
              ? {
                  agentRefs: n.agentId
                    ? [n.agentId]
                    : [
                        ...new Set(
                          work?.plan.nodes.flatMap((s) =>
                            s.kind === 'task' && s.executor?.kind === 'agent' ? [s.executor.agentRef] : [],
                          ) ?? [],
                        ),
                      ],
                }
              : {}),
            currentStages: work
              ? work.plan.nodes
                  .filter((s) =>
                    ['running', 'awaiting', 'queued', 'coworking'].includes(work.nodes[s.id]?.status ?? ''),
                  )
                  .map((s) => s.name)
              : [],
            ...(n.kind === 'work' && n.executionMode ? { executionMode: n.executionMode } : {}),
            ...(n.kind === 'branch_fork' && n.branchName ? { branchName: n.branchName } : {}),
            ...(n.kind === 'branch_fork' && n.baseBranch ? { baseBranch: n.baseBranch } : {}),
            ...('targetBranch' in n && n.targetBranch ? { targetBranch: n.targetBranch } : {}),
          });
        case 'body':
          return loaded({
            kind: 'body',
            ...(n.goal !== undefined ? { goal: n.goal } : {}),
            ...(n.deliverySummary !== undefined ? { deliverySummary: n.deliverySummary } : {}),
            ...(n.mergeErrorSummary !== undefined ? { mergeErrorSummary: n.mergeErrorSummary } : {}),
          });
        case 'stages':
          return work
            ? loaded({
                kind: 'stages',
                stages: work.plan.nodes.flatMap(({ id, name }) => {
                  const stage = work.nodes[id];
                  return stage
                    ? [
                        {
                          id,
                          name,
                          status: stage.status,
                          attempt: stage.attempt,
                          historyCount: stage.history.length,
                        },
                      ]
                    : [];
                }),
              })
            : missing;
        case 'history': {
          const stage =
            work && Object.hasOwn(work.nodes, target.stageId) ? work.nodes[target.stageId] : undefined;
          return stage
            ? loaded({ kind: 'history', stageId: target.stageId, history: stage.history })
            : missing;
        }
        default:
          return missing;
      }
    }),
  );
}
