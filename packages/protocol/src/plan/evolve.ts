import { DEFAULT_WORK_EXECUTION_SETTINGS, type WorkExecutionSettings } from '../config/work-types.js';
import { asPlanId } from '../kernel/brand.js';
import type { EventEnvelope } from '../kernel/envelope.js';
import { assertNever } from '../kernel/result.js';
import { initialActiveTiming, syncTimingActivity } from '../kernel/timing.js';
import type { PlanEvent } from './events.js';
import {
  type AssistantRequestState,
  makeAssistantNodeRunId,
  type PlanEdge,
  type PlanNode,
  type PlanState,
  type PlanStatus,
  type TimelineEntry,
  type WaitArm,
} from './state.js';

export const initialPlanState: PlanState = {
  id: asPlanId(''),
  scope: { kind: 'global' },
  brief: { title: '', goal: '', revision: 1 },
  status: 'active',
  nodes: [],
  edges: [],
  workTypeId: 'code-feature',
  settings: DEFAULT_WORK_EXECUTION_SETTINGS,
  canvasIsolation: 'parallel',
  branchAssist: 'propose',
  joinAssist: 'propose',
  timeline: [],
  workIds: [],
  waits: [],
  pendingHandoffs: [],
  lastSeq: 0,
  createdAtMs: 0,
  updatedAtMs: 0,
  timing: initialActiveTiming(),
};

function isPlanActivelyRunning(status: PlanStatus, nodes: readonly PlanNode[]): boolean {
  if (status !== 'active') return false;
  return nodes.some(
    (n) => n.kind !== 'root' && n.status === 'running' && (n.kind !== 'work' || n.workTimingActive !== false),
  );
}

function withPlanTiming(next: PlanState, now: number): PlanState {
  return {
    ...next,
    timing: syncTimingActivity(next.timing, isPlanActivelyRunning(next.status, next.nodes), now),
  };
}

function mapWorkStatusToPlanNodeStatus(ws: string | undefined): PlanNode['status'] {
  if (ws === 'draft') return 'draft';
  if (ws === 'completed') return 'completed';
  if (ws === 'failed') return 'failed';
  if (ws === 'cancelled') return 'cancelled';
  if (ws === 'awaiting_approval') return 'awaiting_approval';
  if (ws === 'running') return 'running';
  return 'pending';
}

function clearActivePlannerProgress(state: PlanState, anchorKey: string): PlanState {
  const isActive = (kind: string | undefined) => kind === 'planning' || kind === 'correcting';
  const progressByAnchor = { ...state.plannerProgressByAnchor };
  if (isActive(progressByAnchor[anchorKey]?.kind)) delete progressByAnchor[anchorKey];
  const nodes = state.nodes.map((node) => {
    if (node.id !== anchorKey || node.kind !== 'planner' || !isActive(node.plannerProgress?.kind)) {
      return node;
    }
    const { plannerProgress: _progress, ...rest } = node;
    return rest;
  });
  const { plannerProgressByAnchor: _progress, ...base } = state;
  return {
    ...base,
    nodes,
    ...(Object.keys(progressByAnchor).length > 0 ? { plannerProgressByAnchor: progressByAnchor } : {}),
  };
}

export function evolvePlan(
  state: PlanState,
  envelope: EventEnvelope<PlanEvent['type'], PlanEvent['payload']>,
): PlanState {
  const ev = { type: envelope.type, payload: envelope.payload } as PlanEvent;
  const now = envelope.occurredAtMs;

  switch (ev.type) {
    case 'plan.subgraph_redrafted': {
      const p = ev.payload;
      return withPlanTiming(
        {
          ...state,
          lastSeq: envelope.seq,
          updatedAtMs: now,
          waits: state.waits.filter(
            (w) =>
              !state.nodes.some(
                (n) => n.kind === 'wait' && p.nodeIds.includes(n.id) && n.waitArm.waitId === w.waitId,
              ),
          ),
          nodes: state.nodes.map((n) => {
            if (!p.nodeIds.includes(n.id)) return n;
            const {
              dispatchKey: _dispatch,
              lockWaitOwnerKey: _lockOwner,
              lockWaitBucket: _lockBucket,
              inputReceipt,
              ...draft
            } = n;
            const base = inputReceipt
              ? { ...draft, inputHistory: [...(draft.inputHistory ?? []), inputReceipt] }
              : draft;
            if (base.kind === 'lock_acquire') {
              const {
                waitingBucket: _bucket,
                waitingOwnerKey: _owner,
                queuePosition: _position,
                holderSummary: _summary,
                ...clean
              } = base;
              return { ...clean, redrafted: true, draft: true, status: 'draft' as const };
            }

            return { ...base, redrafted: true, draft: true, status: 'draft' as const };
          }),
          edges: state.edges.map((edge) =>
            p.nodeIds.includes(edge.to) && edge.kind !== 'input' ? { ...edge, draft: true } : edge,
          ),
        },
        now,
      );
    }
    case 'plan.node_retry_requested': {
      const p = ev.payload;
      return withPlanTiming(
        {
          ...state,
          lastSeq: envelope.seq,
          updatedAtMs: now,
          nodes: state.nodes.map((n): PlanNode => {
            if (n.id !== p.planNodeId) return n;
            const {
              dispatchKey: _key,
              failedLeaseId: _origin,
              mergeStatus: _merge,
              mergeConflictFiles: _files,
              mergeErrorSummary: _message,
              deliverySummary: _summary,
              artifactRefs: _refs,
              ...rest
            } = n;
            const base = {
              ...rest,
              failedAttempts: [...(n.failedAttempts ?? []), p.attempt],

              status: n.kind === 'wait' ? ('waiting' as const) : ('pending' as const),
            };
            if (base.kind === 'work') {
              const { workId: _work, workStatus: _status, ...next } = base;
              return next;
            }
            if (base.kind === 'run') {
              const { runId: _run, ...next } = base;
              return { ...next, turnCount: 0 };
            }
            if (base.kind === 'branch_fork') {
              const { leaseId: _lease, errorMessage: _error, ...next } = base;
              return next;
            }
            if (base.kind === 'branch_merge') {
              const { mergeErrorMessage: _error, ...next } = base;
              return next;
            }
            if (base.kind === 'lock_acquire' || base.kind === 'lock_release') {
              const { errorMessage: _error, ...next } = base;
              return next;
            }
            if (base.kind === 'planner') {
              const { plannerProgress: _progress, pendingClarificationId: _pending, ...next } = base;
              if (p.plannerPrompt)
                return {
                  ...next,
                  goal: p.plannerPrompt,
                  ...(next.relay
                    ? {
                        relay: {
                          ...next.relay,
                          settings: { ...next.relay.settings, prompt: p.plannerPrompt, asset: false },
                        },
                      }
                    : {}),
                };
              return next;
            }
            return base;
          }),
        },
        now,
      );
    }
    case 'plan.recovery_changed':
      return {
        ...state,
        lastSeq: envelope.seq,
        updatedAtMs: now,
        recoveries: [...(state.recoveries ?? []).filter((r) => r.id !== ev.payload.id), ev.payload],
      };
    case 'plan.repair_dismissed': {
      const proposal = state.repairs?.find((r) => r.id === ev.payload.repairId);
      const ids = proposal?.draftNodeIds ?? [];
      return {
        ...state,
        lastSeq: envelope.seq,
        updatedAtMs: now,
        repairs: state.repairs?.filter((r) => r.id !== ev.payload.repairId) ?? [],
        nodes: state.nodes.filter((n) => !ids.includes(n.id)),
        edges: state.edges.filter((e) => !ids.includes(e.from) && !ids.includes(e.to)),
      };
    }
    case 'plan.repair_proposed': {
      const proposal = ev.payload;
      return {
        ...state,
        lastSeq: envelope.seq,
        updatedAtMs: now,
        repairs: [...(state.repairs ?? []), proposal],
        nodes: state.nodes.map((n) =>
          proposal.draftNodeIds.includes(n.id)
            ? {
                ...n,
                repairOf: proposal.sourceByDraft?.[n.id] ?? proposal.failedNodeId,
                repairId: proposal.id,
              }
            : n,
        ),
        edges: state.edges.map((e) =>
          e.from === proposal.failedNodeId && proposal.draftNodeIds.includes(e.to)
            ? { ...e, kind: 'repair' as const }
            : e,
        ),
      };
    }
    case 'plan.repair_confirmed': {
      const p = ev.payload;
      const sources = p.failures?.map((f) => f.nodeId) ?? [p.failedNodeId];
      const repairedAttempts = { ...state.repairedAttempts };
      for (const f of p.failures ?? [{ nodeId: p.failedNodeId, attemptId: p.failedAttemptId }])
        repairedAttempts[f.nodeId] = f.attemptId;
      return {
        ...state,
        lastSeq: envelope.seq,
        updatedAtMs: now,
        repairedAttempts,
        repairs: state.repairs?.filter((r) => r.id !== p.id) ?? [],
        nodes: state.nodes.map((n) => {
          if (sources.includes(n.id) && n.kind === 'wait')
            return {
              ...n,
              blocks: n.blocks.filter((id) => !p.reconnect.some((r) => r.downstreamNodeId === id)),
            };
          const link = p.reconnect.find((r) => r.downstreamNodeId === n.id);
          if (link && n.kind === 'join')
            return {
              ...n,
              dependsOn: [
                ...new Set(n.dependsOn.map((id) => (sources.includes(id) ? link.repairTailNodeId : id))),
              ],
            };
          return n;
        }),
        edges: state.edges
          .filter((e) => {
            const link = p.reconnect.find((r) => r.originalEdgeId === e.id);
            return !link || p.reconnect.find((r) => r.downstreamNodeId === link.downstreamNodeId) === link;
          })
          .map((e) => {
            const link = p.reconnect.find((r) => r.originalEdgeId === e.id);
            return link ? { ...e, from: link.repairTailNodeId } : e;
          }),
      };
    }
    case 'plan.created': {
      const p = ev.payload;
      const nodes: PlanNode[] = [];
      if (p.rootNodeId)
        nodes.push({
          id: p.rootNodeId,
          kind: 'root',
          title: p.brief.title,
          goal: p.brief.goal,
          draft: false,
          status: 'running',
          ...(p.defaultNodeId !== undefined ? { nodeId: p.defaultNodeId } : {}),
          ...(p.defaultWorkspaceId !== undefined ? { workspaceId: p.defaultWorkspaceId } : {}),
        });
      const settings: WorkExecutionSettings = {
        ...DEFAULT_WORK_EXECUTION_SETTINGS,
        ...(p.settings ?? {}),
        isolation: p.canvasIsolation,
        branchAssist: p.branchAssist,
        joinAssist: p.joinAssist,
      };
      return {
        id: p.planId,
        scope: p.scope,
        brief: p.brief,
        status: 'active',
        nodes: p.imported?.nodes ?? nodes,
        edges: p.imported?.edges ?? [],
        ...(p.imported ? { importedMode: p.imported.mode } : {}),
        workTypeId: p.workTypeId ?? 'code-feature',
        settings,
        canvasIsolation: p.canvasIsolation,
        ...(p.defaultNodeId !== undefined ? { defaultNodeId: p.defaultNodeId } : {}),
        ...(p.defaultWorkspaceId !== undefined ? { defaultWorkspaceId: p.defaultWorkspaceId } : {}),
        branchAssist: p.branchAssist,
        joinAssist: p.joinAssist,
        timeline: [{ kind: 'note', at: now, text: `Plan created: ${p.brief.title}`, by: 'human' }],
        workIds: [],
        waits: [],
        pendingHandoffs: [],
        lastSeq: envelope.seq,
        createdAtMs: now,
        updatedAtMs: now,
        timing: initialActiveTiming(),
      };
    }

    case 'plan.wish_tree_changed': {
      const p = ev.payload;
      const removed = new Set(p.removedNodeIds);
      const changed = new Map(p.nodes.map((n) => [n.id, n]));
      const known = new Set(state.nodes.map((n) => n.id));
      const links = new Set(state.edges.map((e) => e.id));
      return withPlanTiming(
        {
          ...state,
          nodes: [
            ...state.nodes.filter((n) => !removed.has(n.id)).map((n) => changed.get(n.id) ?? n),
            ...p.nodes.filter((n) => !known.has(n.id)),
          ],
          edges: [...state.edges, ...(p.edges ?? []).filter((e) => !links.has(e.id))].filter(
            (e) => !removed.has(e.from) && !removed.has(e.to),
          ),
          lastSeq: envelope.seq,
          updatedAtMs: now,
        },
        now,
      );
    }

    case 'plan.branch_added': {
      const p = ev.payload;
      const waits = p.node.kind === 'wait' ? [...state.waits, p.node.waitArm] : state.waits;
      const addedEdges: readonly PlanEdge[] = p.edges ?? (p.edge ? [p.edge] : []);
      const nextProgressByAnchor =
        p.node.kind === 'planner' && p.node.plannerProgress
          ? { ...state.plannerProgressByAnchor, [p.node.id]: p.node.plannerProgress }
          : state.plannerProgressByAnchor;
      return withPlanTiming(
        {
          ...state,
          nodes: [...state.nodes, p.node],
          edges: [...state.edges, ...addedEdges],
          waits,
          ...(nextProgressByAnchor !== undefined ? { plannerProgressByAnchor: nextProgressByAnchor } : {}),
          timeline: [
            ...state.timeline,
            {
              kind: 'note',
              at: now,
              text: `Branch added: ${p.node.title}${p.node.draft ? ' (draft)' : ''}`,
              by: p.by,
            },
          ],
          lastSeq: envelope.seq,
          updatedAtMs: now,
        },
        now,
      );
    }

    case 'plan.edge_added': {
      const p = ev.payload;
      const exists = state.edges.some(
        (e) => e.from === p.edge.from && e.to === p.edge.to && e.kind === p.edge.kind,
      );
      if (exists) {
        return { ...state, lastSeq: envelope.seq, updatedAtMs: now };
      }
      return {
        ...state,
        edges: [...state.edges, p.edge],
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.edge_removed': {
      const p = ev.payload;
      const removed = state.edges.find((e) => e.id === p.edgeId);
      const nextNodes =
        removed?.kind === 'join'
          ? state.nodes.map((n) =>
              n.id === removed.to && n.kind === 'join'
                ? { ...n, dependsOn: n.dependsOn.filter((d) => d !== removed.from) }
                : n,
            )
          : state.nodes;
      return {
        ...state,
        nodes: nextNodes,
        edges: state.edges.filter((e) => e.id !== p.edgeId),
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.branch_patched': {
      const p = ev.payload;
      if (p.relayChange) {
        const { id, edgeId, settings } = p.relayChange;
        const source = p.planNodeId;
        const from = settings ? source : id,
          to = settings ? id : source;
        let nodes = state.nodes
          .filter((n) => n.id !== id)
          .map((n) =>
            n.kind === 'join' && n.dependsOn.includes(from)
              ? { ...n, dependsOn: n.dependsOn.map((x) => (x === from ? to : x)) }
              : n,
          );
        const edges = state.edges
          .filter((e) => e.to !== id)
          .map((e) => (e.from === from ? { ...e, from: to } : e));
        nodes = nodes.map((n) =>
          n.relay?.source === from
            ? {
                ...n,
                relay: { ...n.relay, source: to },
                ...(n.sourceRefs
                  ? {
                      sourceRefs: {
                        ...n.sourceRefs,
                        nodeIds: n.sourceRefs.nodeIds.map((id) => (id === from ? to : id)),
                      },
                    }
                  : {}),
              }
            : n,
        );
        if (settings) {
          const fromNode = state.nodes.find((n) => n.id === source);
          const owner = fromNode?.relayOwner;
          const previous = state.nodes.find((n) => n.id === id);
          const old = previous?.relay?.settings;
          const keepRefs =
            old &&
            (old.includeOutput !== false) === (settings.includeOutput !== false) &&
            !!old.includeMaterials === !!settings.includeMaterials &&
            previous?.sourceRefs;
          const materialRefs = settings.includeMaterials ? fromNode?.sourceRefs : undefined;
          nodes.push({
            id,
            kind: 'planner',
            title: previous?.title ?? '⚡ 接力规划',
            goal: settings.prompt,
            relay: { source, settings },
            ...(keepRefs && previous?.referenceUndo ? { referenceUndo: previous.referenceUndo } : {}),
            sourceRefs: keepRefs || {
              explicit: true,
              nodeIds: settings.includeOutput === false ? [] : [source],
              materialIds: materialRefs?.materialIds ?? [],
              ...(materialRefs?.pins ? { pins: materialRefs.pins } : {}),
            },
            ...(owner ? { relayOwner: owner } : {}),
            draft: false,
            status: 'pending',
          });
          edges.push({ id: edgeId, from: source, to: id, kind: 'branch', draft: false });
        }
        return withPlanTiming({ ...state, nodes, edges, lastSeq: envelope.seq, updatedAtMs: now }, now);
      }
      const target = state.nodes.find((n) => n.id === p.planNodeId);
      let nextEdges = state.edges;
      if (p.parentNodeId !== undefined && p.newParentEdgeId !== undefined && target) {
        const edgeKind: PlanEdge['kind'] =
          target.kind === 'wait'
            ? 'wait'
            : target.kind === 'land'
              ? 'land'
              : target.kind === 'branch_fork' ||
                  target.kind === 'branch_merge' ||
                  target.kind === 'lock_acquire' ||
                  target.kind === 'lock_release'
                ? 'sys'
                : 'branch';
        nextEdges = [
          ...state.edges.filter(
            (e) =>
              !(
                e.to === p.planNodeId &&
                (e.kind === 'branch' || e.kind === 'wait' || e.kind === 'land' || e.kind === 'sys')
              ),
          ),
          {
            id: p.newParentEdgeId,
            from: p.parentNodeId,
            to: p.planNodeId,
            kind: edgeKind,
            draft: target.draft,
          },
        ];
      }
      return {
        ...state,
        nodes: state.nodes.map((n) => {
          if (n.id !== p.planNodeId) {
            if (
              p.sourceRefs &&
              n.relay?.source === p.planNodeId &&
              n.relay.settings.includeMaterials &&
              n.status === 'pending' &&
              !n.inputReceipt
            ) {
              return {
                ...n,
                sourceRefs: {
                  explicit: true,
                  nodeIds:
                    n.sourceRefs?.nodeIds ?? (n.relay.settings.includeOutput === false ? [] : [p.planNodeId]),
                  materialIds: p.sourceRefs.materialIds,
                  ...(p.sourceRefs.pins ? { pins: p.sourceRefs.pins } : {}),
                },
              };
            }
            return n;
          }
          const { referenceUndo, ...unchanged } = n;
          const patched = {
            ...unchanged,
            ...(n.relay && p.sourceRefs
              ? {
                  relay: {
                    ...n.relay,
                    settings: {
                      ...n.relay.settings,
                      includeOutput: p.sourceRefs.nodeIds.includes(n.relay.source),
                      includeMaterials: false,
                    },
                  },
                }
              : {}),
            ...(p.sourceRefs
              ? {
                  sourceRefs: p.sourceRefs,
                  ...(p.referenceEdit && n.sourceRefs?.explicit
                    ? { referenceUndo: { ...p.referenceEdit, before: n.sourceRefs } }
                    : {}),
                }
              : referenceUndo
                ? { referenceUndo }
                : {}),
            ...(p.inputReceipt ? { inputReceipt: p.inputReceipt } : {}),
            ...(p.images !== undefined ? { initialImages: p.images } : {}),
            ...(p.wish ? { wish: p.wish } : {}),
            ...(p.title !== undefined ? { title: p.title } : {}),
            ...(p.goal !== undefined ? { goal: p.goal } : {}),
            ...(p.agentId !== undefined ? { agentId: p.agentId } : {}),
            ...(p.includeGate !== undefined ? { includeGate: p.includeGate } : {}),
            ...(p.nodeId !== undefined ? { nodeId: p.nodeId } : {}),
            ...(p.workspaceId !== undefined ? { workspaceId: p.workspaceId } : {}),
          };
          if (patched.kind === 'work') {
            const nextFlowId =
              p.flowId !== undefined ? (p.flowId.trim() ? p.flowId.trim() : undefined) : patched.flowId;
            const inlineFlow = p.inlineFlow ?? (p.flowId === undefined ? patched.inlineFlow : undefined);
            const {
              inlineFlow: _oldInline,
              flowId: _oldFlow,
              templateSnapshot: _oldTemplate,
              flowInput: _oldInput,
              ...restWork
            } = patched;
            return {
              ...restWork,
              ...(p.templateSnapshot
                ? { templateSnapshot: p.templateSnapshot }
                : p.flowId === undefined && !p.inlineFlow && _oldTemplate
                  ? { templateSnapshot: _oldTemplate }
                  : {}),
              ...(p.flowInput
                ? { flowInput: p.flowInput }
                : p.flowId === undefined && _oldInput
                  ? { flowInput: _oldInput }
                  : {}),
              ...(inlineFlow ? { inlineFlow } : nextFlowId !== undefined ? { flowId: nextFlowId } : {}),
              ...(p.executionMode !== undefined ? { executionMode: p.executionMode } : {}),
              ...(p.folded !== undefined ? { folded: p.folded } : {}),
            };
          }
          if (patched.kind === 'wait' && p.blocks !== undefined) {
            return { ...patched, blocks: p.blocks };
          }
          if (patched.kind === 'land') {
            return {
              ...patched,
              ...(p.targetBranch !== undefined ? { targetBranch: p.targetBranch } : {}),
              ...(p.landingStyle !== undefined ? { landingStyle: p.landingStyle } : {}),
              ...(p.releaseAfter !== undefined ? { releaseAfter: p.releaseAfter } : {}),
            };
          }
          if (patched.kind === 'branch_fork') {
            return {
              ...patched,
              ...(p.branchName !== undefined ? { branchName: p.branchName } : {}),
              ...(p.baseBranch !== undefined ? { baseBranch: p.baseBranch } : {}),
              ...(p.targetBranch !== undefined ? { targetBranch: p.targetBranch } : {}),
            };
          }
          if (patched.kind === 'branch_merge') {
            return {
              ...patched,
              ...(p.targetBranch !== undefined ? { targetBranch: p.targetBranch } : {}),
              ...(p.landingStyle !== undefined ? { landingStyle: p.landingStyle } : {}),
              ...(p.releaseAfter !== undefined ? { releaseAfter: p.releaseAfter } : {}),
            };
          }
          if (patched.kind === 'lock_acquire' && p.lockIds !== undefined) {
            return { ...patched, lockIds: p.lockIds };
          }
          if (patched.kind === 'lock_release' && p.lockIds !== undefined) {
            return { ...patched, lockIds: p.lockIds };
          }
          return patched;
        }),
        edges: nextEdges,
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.branch_confirmed': {
      const p = ev.payload;
      const confirmed = state.nodes.find((n) => n.id === p.planNodeId);
      const newlyArmed =
        confirmed?.kind === 'wait' && !state.waits.some((w) => w.waitId === confirmed.waitArm.waitId)
          ? [confirmed.waitArm]
          : [];
      const nextWorkIds =
        p.workId && !state.workIds.includes(p.workId) ? [...state.workIds, p.workId] : state.workIds;
      const addedTimeline: TimelineEntry[] = p.workId
        ? [{ kind: 'work_linked', at: now, workId: p.workId, role: 'spawned' }]
        : [];
      return withPlanTiming(
        {
          ...state,
          waits: [...state.waits, ...newlyArmed],
          nodes: state.nodes.map((n) => {
            if (n.id !== p.planNodeId) return n;
            const dispatchFields = {
              ...(p.frozenWish ? { frozenWish: p.frozenWish, wish: p.frozenWish.definition } : {}),
              ...(n.redrafted ? { redrafted: false } : {}),
              ...(p.dispatchKey !== undefined ? { dispatchKey: p.dispatchKey } : {}),
            };
            if (n.kind === 'work') {
              return {
                ...n,
                ...dispatchFields,
                draft: false,
                status: p.workId ? 'running' : 'pending',
                ...(p.workId !== undefined ? { workId: p.workId } : {}),
              };
            }
            if (n.kind === 'run') {
              return {
                ...n,
                ...dispatchFields,
                draft: false,
                status: p.runId ? 'running' : 'pending',
                ...(p.runId !== undefined ? { runId: p.runId } : {}),
              };
            }
            if (n.kind === 'branch_fork' && n.status === 'failed') {
              const { leaseId: _failedLease, errorMessage: _oldError, ...fork } = n;
              return { ...fork, ...dispatchFields, draft: false, status: 'pending' };
            }
            if (n.kind === 'land' || n.kind === 'branch_fork' || n.kind === 'branch_merge') {
              return { ...n, ...dispatchFields, draft: false, status: 'pending' };
            }
            if (n.kind === 'lock_acquire' || n.kind === 'lock_release') {
              return { ...n, ...dispatchFields, draft: false, status: 'pending' };
            }
            if (n.kind === 'planner') return { ...n, ...dispatchFields, draft: false, status: 'pending' };
            return { ...n, ...dispatchFields, draft: false, status: 'waiting' };
          }),
          edges: state.edges.map((e) => (e.to === p.planNodeId ? { ...e, draft: false } : e)),
          workIds: nextWorkIds,
          timeline: [...state.timeline, ...addedTimeline],
          lastSeq: envelope.seq,
          updatedAtMs: now,
        },
        now,
      );
    }

    case 'plan.branch_removed': {
      const p = ev.payload;
      if (p.archived) {
        return withPlanTiming(
          {
            ...state,
            nodes: state.nodes.map((n) => {
              if (n.id !== p.planNodeId) return n;
              const { pendingProposal: _drop, ...rest } = n;
              return { ...rest, status: 'archived' };
            }),
            lastSeq: envelope.seq,
            updatedAtMs: now,
          },
          now,
        );
      }
      const removedSet = new Set<string>([p.planNodeId, ...(p.cascadeRemovedIds ?? [])]);
      const removedWaitIds = new Set<string>();
      const requests = { ...state.assistantRequests };
      const progress = { ...state.plannerProgressByAnchor };
      for (const n of state.nodes) {
        if (!removedSet.has(n.id)) continue;
        if (n.kind === 'wait') removedWaitIds.add(n.waitArm.waitId);
        delete requests[makeAssistantNodeRunId(state.id, n.id)];
        delete progress[n.id];
      }
      const { assistantRequests: _requests, plannerProgressByAnchor: _progress, ...remaining } = state;
      return withPlanTiming(
        {
          ...remaining,
          ...(Object.keys(requests).length ? { assistantRequests: requests } : {}),
          ...(Object.keys(progress).length ? { plannerProgressByAnchor: progress } : {}),
          nodes: state.nodes
            .filter((n) => !removedSet.has(n.id))
            .map((n) =>
              n.kind === 'wait' ? { ...n, blocks: n.blocks.filter((bId) => !removedSet.has(bId)) } : n,
            ),
          edges: state.edges.filter((e) => !removedSet.has(e.from) && !removedSet.has(e.to)),
          waits: state.waits.filter((w) => !removedWaitIds.has(w.waitId)),
          lastSeq: envelope.seq,
          updatedAtMs: now,
        },
        now,
      );
    }

    case 'plan.branch_forked': {
      const p = ev.payload;
      const prunedSet = new Set<string>(p.prunedDraftIds ?? []);
      const removedWaitIds = new Set<string>();
      for (const n of state.nodes) {
        if (prunedSet.has(n.id) && n.kind === 'wait') {
          removedWaitIds.add(n.waitArm.waitId);
        }
      }
      const nextNodes = state.nodes
        .filter((n) => !prunedSet.has(n.id))
        .map((n) => {
          let cur = n;
          if (cur.kind === 'wait' && prunedSet.size > 0) {
            cur = { ...cur, blocks: cur.blocks.filter((bId) => !prunedSet.has(bId)) };
          }
          if (cur.id === p.originalNodeId) {
            const { pendingProposal: _drop, ...rest } = cur;
            return {
              ...rest,
              supersededBy: p.newNode.id,
              ...(p.markSuperseded && cur.status !== 'completed' ? { status: 'superseded' as const } : {}),
            };
          }
          return cur;
        });
      const nextWaits = [
        ...state.waits.filter((w) => !removedWaitIds.has(w.waitId)),
        ...(p.newNode.kind === 'wait' ? [p.newNode.waitArm] : []),
      ];
      return withPlanTiming(
        {
          ...state,
          nodes: [...nextNodes, p.newNode],
          edges: [
            ...state.edges.filter((e) => !prunedSet.has(e.from) && !prunedSet.has(e.to)),
            ...(p.newEdge ? [p.newEdge] : []),
          ],
          waits: nextWaits,
          timeline: [
            ...state.timeline,
            {
              kind: 'note',
              at: now,
              text: `Alternative branch forked: ${p.newNode.title} (from ${p.originalNodeId})`,
              by: p.by,
            },
          ],
          lastSeq: envelope.seq,
          updatedAtMs: now,
        },
        now,
      );
    }

    case 'plan.proposal_recorded': {
      const p = ev.payload;
      return {
        ...state,
        nodes: state.nodes.map((n) => (n.id === p.planNodeId ? { ...n, pendingProposal: p.proposal } : n)),
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.proposal_resolved': {
      const p = ev.payload;
      return {
        ...state,
        nodes: state.nodes.map((n) => {
          if (n.id !== p.planNodeId) return n;
          const { pendingProposal: _drop, ...rest } = n;
          return rest;
        }),
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.join_added': {
      const p = ev.payload;
      return {
        ...state,
        nodes: [...state.nodes, p.node],
        edges: [...state.edges, ...p.edges],
        timeline: [
          ...state.timeline,
          { kind: 'note', at: now, text: `Join added: ${p.node.title}`, by: p.by },
        ],
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.join_patched': {
      const p = ev.payload;
      const nextEdges = p.newEdges
        ? [...state.edges.filter((e) => !(e.to === p.planNodeId && e.kind === 'join')), ...p.newEdges]
        : state.edges;
      return {
        ...state,
        nodes: state.nodes.map((n) => {
          if (n.id !== p.planNodeId || n.kind !== 'join') return n;
          return {
            ...n,
            ...(p.title !== undefined ? { title: p.title } : {}),
            ...(p.dependsOn !== undefined ? { dependsOn: p.dependsOn } : {}),
            ...(p.integrateNodeId !== undefined ? { integrateNodeId: p.integrateNodeId } : {}),
            ...(p.integrateWorkspaceId !== undefined ? { integrateWorkspaceId: p.integrateWorkspaceId } : {}),
          };
        }),
        edges: nextEdges,
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.join_removed': {
      const p = ev.payload;
      return withPlanTiming(
        {
          ...state,
          nodes: state.nodes.filter((n) => n.id !== p.planNodeId),
          edges: state.edges.filter((e) => e.from !== p.planNodeId && e.to !== p.planNodeId),
          lastSeq: envelope.seq,
          updatedAtMs: now,
        },
        now,
      );
    }

    case 'plan.join_completed': {
      const p = ev.payload;
      const joinNode = state.nodes.find((n) => n.id === p.planNodeId);
      return withPlanTiming(
        {
          ...state,
          nodes: state.nodes.map((n) => {
            if (n.id !== p.planNodeId) return n;
            return {
              ...n,
              draft: false,
              status: 'completed',
              deliverySummary: p.deliverySummary,
              ...(p.artifactRefs !== undefined ? { artifactRefs: p.artifactRefs } : {}),
            };
          }),
          edges: state.edges.map((e) => (e.to === p.planNodeId ? { ...e, draft: false } : e)),
          timeline: [
            ...state.timeline,
            {
              kind: 'note',
              at: now,
              text: `汇合捆扎完成：${joinNode?.title ?? p.planNodeId}`,
              by: 'assistant',
              anchorNodeId: p.planNodeId,
            },
          ],
          lastSeq: envelope.seq,
          updatedAtMs: now,
        },
        now,
      );
    }

    case 'plan.node_ready': {
      const p = ev.payload;
      return withPlanTiming(
        {
          ...state,
          ...(state.nodes.some((n) => n.id === p.planNodeId && n.relay)
            ? { relayRounds: (state.relayRounds ?? 0) + 1 }
            : {}),
          nodes: state.nodes.map((n) =>
            n.id === p.planNodeId
              ? {
                  ...n,
                  ...(n.kind === 'branch_merge' || n.kind === 'land'
                    ? { mergeStatus: 'queued' as const }
                    : {}),
                  ...(p.dispatchKey !== undefined ? { dispatchKey: p.dispatchKey } : {}),
                  draft: false,
                  status:
                    n.kind === 'work' ||
                    n.kind === 'run' ||
                    n.kind === 'land' ||
                    n.kind === 'branch_fork' ||
                    n.kind === 'branch_merge' ||
                    n.kind === 'lock_acquire' ||
                    n.kind === 'lock_release' ||
                    (n.kind === 'planner' && Boolean(n.goal?.trim() || n.failedAttempts?.length))
                      ? 'running'
                      : n.status,
                }
              : n,
          ),
          edges: state.edges.map((e) => (e.to === p.planNodeId ? { ...e, draft: false } : e)),
          lastSeq: envelope.seq,
          updatedAtMs: now,
        },
        now,
      );
    }

    case 'plan.land_ready': {
      const p = ev.payload;
      return withPlanTiming(
        {
          ...state,
          nodes: state.nodes.map((n) =>
            n.id === p.planNodeId && (n.kind === 'land' || n.kind === 'branch_merge')
              ? { ...n, draft: false, status: 'awaiting_approval' }
              : n,
          ),
          edges: state.edges.map((e) => (e.to === p.planNodeId ? { ...e, draft: false } : e)),
          lastSeq: envelope.seq,
          updatedAtMs: now,
        },
        now,
      );
    }

    case 'plan.land_preflight_requested': {
      const { planNodeId, targetBranch } = ev.payload;
      return {
        ...state,
        nodes: state.nodes.map((n) => {
          if (n.id !== planNodeId || (n.kind !== 'land' && n.kind !== 'branch_merge')) return n;
          const { preflight: _previous, ...rest } = n;
          return targetBranch ? { ...rest, targetBranch } : rest;
        }),
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.land_preflight_updated': {
      const p = ev.payload;
      return {
        ...state,
        nodes: state.nodes.map((n) =>
          n.id === p.planNodeId && (n.kind === 'land' || n.kind === 'branch_merge')
            ? { ...n, preflight: p.report, targetBranch: n.targetBranch ?? p.report.targetBranch }
            : n,
        ),
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.land_approved': {
      const p = ev.payload;
      return withPlanTiming(
        {
          ...state,
          nodes: state.nodes.map((n) =>
            n.id === p.planNodeId && (n.kind === 'land' || n.kind === 'branch_merge')
              ? {
                  ...n,
                  draft: false,
                  status: 'running',
                  ...(n.kind === 'branch_merge' || n.kind === 'land'
                    ? { mergeStatus: 'queued' as const }
                    : {}),
                  landingStyle: p.style,
                  releaseAfter: p.releaseAfter,
                  ...(p.targetBranch !== undefined ? { targetBranch: p.targetBranch } : {}),
                }
              : n,
          ),
          lastSeq: envelope.seq,
          updatedAtMs: now,
        },
        now,
      );
    }

    case 'plan.land_completed': {
      const p = ev.payload;
      return withPlanTiming(
        {
          ...state,
          nodes: state.nodes.map((n) =>
            n.id === p.planNodeId && (n.kind === 'land' || n.kind === 'branch_merge')
              ? {
                  ...n,
                  draft: false,
                  status: 'completed',
                  targetBranch: p.targetBranch,
                  landedAtMs: now,
                  ...(p.landedCommit !== undefined ? { landedCommit: p.landedCommit } : {}),
                  ...(n.kind === 'branch_merge' || n.kind === 'land'
                    ? { mergeStatus: 'merged' as const }
                    : {}),
                  deliverySummary: p.note ?? `已合入 ${p.targetBranch}`,
                }
              : n,
          ),
          timeline: [
            ...state.timeline,
            {
              kind: 'decision',
              at: now,
              summary: `已合入目标分支 ${p.targetBranch}${p.sourceBranch ? `（来源 ${p.sourceBranch}）` : ''}`,
              actions: ['land_to_target'],
            },
          ],
          lastSeq: envelope.seq,
          updatedAtMs: now,
        },
        now,
      );
    }

    case 'plan.land_failed': {
      const p = ev.payload;
      return withPlanTiming(
        {
          ...state,
          nodes: state.nodes.map((n) => {
            if (n.id !== p.planNodeId || (n.kind !== 'land' && n.kind !== 'branch_merge')) return n;
            const nextPreflight =
              p.preflight ??
              (n.preflight
                ? {
                    ...n.preflight,
                    checkedAtMs: now,
                    ready: false,
                    blockerCode: p.errorCode,
                    blockerMessage: p.errorMessage,
                    ...(p.conflictFiles !== undefined ? { conflictFiles: p.conflictFiles } : {}),
                  }
                : {
                    checkedAtMs: now,
                    targetBranch: n.targetBranch ?? 'main',
                    ready: false,
                    ahead: 0,
                    behind: 0,
                    targetDirty: false,
                    blockerCode: p.errorCode,
                    blockerMessage: p.errorMessage,
                    ...(p.conflictFiles !== undefined ? { conflictFiles: p.conflictFiles } : {}),
                  });
            return {
              ...n,
              failedAtMs: now,
              ...(p.failedLeaseId ? { failedLeaseId: p.failedLeaseId } : {}),
              status: 'failed',
              preflight: nextPreflight,
              mergeErrorSummary: p.errorMessage,
              ...(p.conflictFiles?.length ? { mergeConflictFiles: p.conflictFiles } : {}),
              mergeStatus: p.conflictFiles?.length ? ('conflict' as const) : ('idle' as const),
              ...(n.kind === 'branch_merge' ? { mergeErrorMessage: p.errorMessage } : {}),
            };
          }),
          timeline: [
            ...state.timeline,
            {
              kind: 'note',
              at: now,
              text: `合入目标分支受阻：${p.errorMessage}`,
              by: 'assistant',
              anchorNodeId: p.planNodeId,
            },
          ],
          lastSeq: envelope.seq,
          updatedAtMs: now,
        },
        now,
      );
    }

    case 'plan.node_synced': {
      const p = ev.payload;
      const nextWorkIds =
        p.workId && !state.workIds.includes(p.workId) ? [...state.workIds, p.workId] : state.workIds;
      return withPlanTiming(
        {
          ...state,
          workIds: nextWorkIds,
          nodes: state.nodes.map((n) => {
            if (n.id !== p.planNodeId) return n;

            const status =
              p.nodeStatus ?? (p.workStatus ? mapWorkStatusToPlanNodeStatus(p.workStatus) : n.status);
            const nextMergeConflictFiles =
              p.mergeConflictFiles !== undefined
                ? p.mergeConflictFiles
                : p.mergeStatus && p.mergeStatus !== 'conflict' && p.mergeStatus !== 'resolving'
                  ? []
                  : n.mergeConflictFiles;
            const nextMergeResolveRunId =
              p.mergeResolveRunId === null
                ? undefined
                : p.mergeResolveRunId !== undefined
                  ? p.mergeResolveRunId
                  : p.mergeStatus === 'merged' || p.mergeStatus === 'idle'
                    ? undefined
                    : n.mergeResolveRunId;
            const nextMergeErrorSummary =
              p.mergeErrorSummary === null
                ? undefined
                : p.mergeErrorSummary !== undefined
                  ? p.mergeErrorSummary
                  : p.mergeStatus === 'merged' ||
                      p.mergeStatus === 'merging' ||
                      p.mergeStatus === 'resolved' ||
                      p.mergeStatus === 'idle'
                    ? undefined
                    : n.mergeErrorSummary;
            const {
              latestCompletedReply: _dropReply,
              deliverySummary: _dropDeliverySummary,
              mergeResolveRunId: _dropRunId,
              mergeErrorSummary: _dropErr,
              lockWaitBucket: _dropLockWaitB,
              lockWaitOwnerKey: _dropWaitOwner,
              lockQueuePosition: _dropLockQPos,
              lockHolderSummary: _dropLockHolder,
              ...restNode
            } = n;
            const reply =
              p.latestCompletedReply === undefined ? n.latestCompletedReply : p.latestCompletedReply;
            const nextDeliverySummary =
              p.deliverySummary === null ? undefined : (p.deliverySummary ?? n.deliverySummary);
            const nextLockWaitBucket =
              p.lockWaitBucket === null ? undefined : (p.lockWaitBucket ?? n.lockWaitBucket);
            const waitOwner =
              p.lockWaitOwnerKey === null ? undefined : (p.lockWaitOwnerKey ?? n.lockWaitOwnerKey);
            const nextLockQueuePosition =
              p.lockQueuePosition === null ? undefined : (p.lockQueuePosition ?? n.lockQueuePosition);
            const nextLockHolderSummary =
              p.lockHolderSummary === null ? undefined : (p.lockHolderSummary ?? n.lockHolderSummary);
            const base = {
              ...restNode,
              ...(reply ? { latestCompletedReply: reply } : {}),
              draft: false,
              ...(status === 'failed' ? { failedAtMs: now } : {}),
              status,
              ...(nextDeliverySummary !== undefined ? { deliverySummary: nextDeliverySummary } : {}),
              ...(p.artifactRefs !== undefined
                ? { artifactRefs: p.artifactRefs }
                : n.kind === 'run' && p.turnCount !== undefined && p.turnCount > (n.turnCount ?? 0)
                  ? { artifactRefs: [] }
                  : {}),
              ...((n.artifactRefs?.length || n.latestCompletedReply) &&
              n.kind === 'run' &&
              p.turnCount !== undefined &&
              p.turnCount > (n.turnCount ?? 0)
                ? {
                    previousDeliveries: [
                      ...(n.previousDeliveries ?? []),
                      {
                        round: (n.failedAttempts?.length ?? 0) + (n.turnCount ?? 1),
                        files: n.artifactRefs ?? [],
                        ...(n.latestCompletedReply ? { turnId: n.latestCompletedReply.turnId } : {}),
                      },
                    ],
                  }
                : {}),
              ...(p.mergeStatus !== undefined ? { mergeStatus: p.mergeStatus } : {}),
              ...(p.mergedAtMs !== undefined ? { mergedAtMs: p.mergedAtMs } : {}),
              ...(nextMergeConflictFiles !== undefined ? { mergeConflictFiles: nextMergeConflictFiles } : {}),
              ...(nextMergeResolveRunId !== undefined ? { mergeResolveRunId: nextMergeResolveRunId } : {}),
              ...(nextMergeErrorSummary !== undefined ? { mergeErrorSummary: nextMergeErrorSummary } : {}),
              ...(nextLockWaitBucket !== undefined ? { lockWaitBucket: nextLockWaitBucket } : {}),
              ...(nextLockWaitBucket && waitOwner ? { lockWaitOwnerKey: waitOwner } : {}),
              ...(nextLockQueuePosition !== undefined ? { lockQueuePosition: nextLockQueuePosition } : {}),
              ...(nextLockHolderSummary !== undefined ? { lockHolderSummary: nextLockHolderSummary } : {}),
            };
            if (base.kind === 'work') {
              return {
                ...base,
                ...(p.failedLeaseId ? { failedLeaseId: p.failedLeaseId } : {}),
                ...(p.workId !== undefined ? { workId: p.workId } : {}),
                ...(p.workStatus !== undefined ? { workStatus: p.workStatus } : {}),
                ...(p.workTimingActive !== undefined ? { workTimingActive: p.workTimingActive } : {}),
                ...(p.stepProgress !== undefined ? { stepProgress: p.stepProgress } : {}),
              };
            }
            if (base.kind === 'run') {
              return {
                ...base,
                ...(p.runId !== undefined ? { runId: p.runId } : {}),
                ...(p.well ? { well: p.well } : {}),
                ...(p.turnCount !== undefined ? { turnCount: p.turnCount } : {}),
                ...(p.leaseId !== undefined ? { leaseId: p.leaseId } : {}),
              };
            }
            if (base.kind === 'branch_fork') {
              const { errorMessage: _dropForkErr, ...forkRest } = base;
              const nextForkErr = p.errorMessage === null ? undefined : (p.errorMessage ?? base.errorMessage);
              return {
                ...forkRest,
                ...(p.leaseId !== undefined ? { leaseId: p.leaseId } : {}),
                ...(p.branchName !== undefined ? { branchName: p.branchName } : {}),
                ...(p.baseBranch !== undefined ? { baseBranch: p.baseBranch } : {}),
                ...(p.targetBranch !== undefined ? { targetBranch: p.targetBranch } : {}),
                ...(p.effectiveCwd !== undefined ? { effectiveCwd: p.effectiveCwd } : {}),
                ...(nextForkErr !== undefined ? { errorMessage: nextForkErr } : {}),
              };
            }
            if (base.kind === 'branch_merge') {
              const { mergeErrorMessage: _dropMergeErr, ...mergeRest } = base;
              const nextMergeErr =
                p.errorMessage === null ? undefined : (p.errorMessage ?? base.mergeErrorMessage);
              return {
                ...mergeRest,
                ...(p.targetBranch !== undefined ? { targetBranch: p.targetBranch } : {}),
                ...(p.failedLeaseId ? { failedLeaseId: p.failedLeaseId } : {}),
                ...(p.sourceLeaseIds !== undefined ? { sourceLeaseIds: p.sourceLeaseIds } : {}),
                ...(p.mergedLeaseIds ? { mergedLeaseIds: p.mergedLeaseIds } : {}),
                ...(p.preflight !== undefined ? { preflight: p.preflight } : {}),
                ...(p.landedCommit !== undefined ? { landedCommit: p.landedCommit } : {}),
                ...(p.mergeStatus === 'merged' ? { landedAtMs: p.mergedAtMs ?? now } : {}),
                ...(nextMergeErr !== undefined ? { mergeErrorMessage: nextMergeErr } : {}),
              };
            }
            if (base.kind === 'lock_acquire') {
              const {
                waitingBucket: _dropWaitB,
                waitingOwnerKey: _dropExplicitWaitOwner,
                queuePosition: _dropQPos,
                holderSummary: _dropHolder,
                errorMessage: _dropLockErr,
                ...lockRest
              } = base;
              const nextWaitB =
                p.waitingBucket === null ? undefined : (p.waitingBucket ?? base.waitingBucket);
              const explicitWaitOwner =
                p.waitingOwnerKey === null ? undefined : (p.waitingOwnerKey ?? base.waitingOwnerKey);
              const nextQPos = p.queuePosition === null ? undefined : (p.queuePosition ?? base.queuePosition);
              const nextHolder =
                p.holderSummary === null ? undefined : (p.holderSummary ?? base.holderSummary);
              const nextLockErr = p.errorMessage === null ? undefined : (p.errorMessage ?? base.errorMessage);
              return {
                ...lockRest,
                ...(p.acquiredBuckets !== undefined ? { acquiredBuckets: p.acquiredBuckets } : {}),
                ...(p.released !== undefined ? { released: p.released } : {}),
                ...(p.pendingRelease !== undefined ? { pendingRelease: p.pendingRelease } : {}),
                ...(p.activeUserPaths !== undefined ? { activeUserPaths: p.activeUserPaths } : {}),
                ...(p.lockGeneration !== undefined ? { lockGeneration: p.lockGeneration } : {}),
                ...(p.revokedByForceRelease !== undefined
                  ? { revokedByForceRelease: p.revokedByForceRelease }
                  : {}),
                ...(nextWaitB !== undefined ? { waitingBucket: nextWaitB } : {}),
                ...(nextWaitB && explicitWaitOwner ? { waitingOwnerKey: explicitWaitOwner } : {}),
                ...(nextQPos !== undefined ? { queuePosition: nextQPos } : {}),
                ...(nextHolder !== undefined ? { holderSummary: nextHolder } : {}),
                ...(nextLockErr !== undefined ? { errorMessage: nextLockErr } : {}),
              };
            }
            if (base.kind === 'lock_release') {
              const { errorMessage: _dropRelErr, ...relRest } = base;
              const nextRelErr = p.errorMessage === null ? undefined : (p.errorMessage ?? base.errorMessage);
              return {
                ...relRest,
                ...(p.releasedBuckets !== undefined ? { releasedBuckets: p.releasedBuckets } : {}),
                ...(nextRelErr !== undefined ? { errorMessage: nextRelErr } : {}),
              };
            }
            if (base.kind === 'join' && p.workId !== undefined) {
              return { ...base, integrateWorkId: p.workId };
            }
            if (base.kind === 'planner') {
              const { pendingClarificationId: _dropPendingClar, ...plannerRest } = base;
              const nextPendingClar =
                p.pendingClarificationId === null
                  ? undefined
                  : (p.pendingClarificationId ?? base.pendingClarificationId);
              const nextConsumed =
                p.consumedClarificationId !== undefined
                  ? base.consumedClarificationIds?.includes(p.consumedClarificationId)
                    ? base.consumedClarificationIds
                    : [...(base.consumedClarificationIds ?? []), p.consumedClarificationId]
                  : base.consumedClarificationIds;
              return {
                ...plannerRest,
                ...(p.plannerProgress !== undefined ? { plannerProgress: p.plannerProgress } : {}),
                ...(p.resolvedSelectionIntent !== undefined
                  ? { resolvedSelectionIntent: p.resolvedSelectionIntent }
                  : {}),
                ...(nextPendingClar !== undefined ? { pendingClarificationId: nextPendingClar } : {}),
                ...(nextConsumed !== undefined ? { consumedClarificationIds: nextConsumed } : {}),
              };
            }
            return base;
          }),
          ...(p.plannerProgress !== undefined
            ? {
                plannerProgressByAnchor: {
                  ...state.plannerProgressByAnchor,
                  [p.planNodeId]: p.plannerProgress,
                },
              }
            : {}),
          lastSeq: envelope.seq,
          updatedAtMs: now,
        },
        now,
      );
    }

    case 'plan.wait_fed': {
      const p = ev.payload;
      const updateWait = (w: WaitArm): WaitArm =>
        w.waitId === p.waitId
          ? {
              ...w,
              status: 'fed',
              fedNote: p.note,
              ...(p.attachments !== undefined ? { attachments: p.attachments } : {}),
            }
          : w;
      return {
        ...state,
        waits: state.waits.map(updateWait),
        nodes: state.nodes.map((n) => {
          if (n.id === p.planNodeId && n.kind === 'wait') {
            return {
              ...n,
              status: 'completed',
              deliverySummary: p.note,
              waitArm: updateWait(n.waitArm),
            };
          }
          return n;
        }),
        timeline: [...state.timeline, { kind: 'note', at: now, text: `Wait fed: ${p.note}`, by: 'human' }],
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.wake_fired': {
      const p = ev.payload;
      const updateWait = (w: WaitArm): WaitArm =>
        w.waitId === p.waitId && w.status === 'armed' ? { ...w, status: 'fired' } : w;
      return {
        ...state,
        waits: state.waits.map(updateWait),
        nodes: state.nodes.map((n) =>
          n.kind === 'wait' && n.waitArm.waitId === p.waitId ? { ...n, waitArm: updateWait(n.waitArm) } : n,
        ),
        timeline: [
          ...state.timeline,
          { kind: 'wake', at: now, waitId: p.waitId, ...(p.late ? { late: true } : {}) },
        ],
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.isolation_set': {
      const p = ev.payload;
      return {
        ...state,
        canvasIsolation: p.to,
        settings: { ...state.settings, isolation: p.to },
        timeline: [
          ...state.timeline,
          {
            kind: 'isolation_changed',
            at: now,
            from: p.from,
            to: p.to,
            latch: p.latch,
            by: p.by,
            activeNodeIds: state.nodes.filter((n) => n.status === 'running').map((n) => n.id),
          },
        ],
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.assist_set': {
      const p = ev.payload;
      const branchAssist = p.branchAssist ?? state.branchAssist;
      const joinAssist = p.joinAssist ?? state.joinAssist;
      const topologyEditAssist = p.topologyEditAssist ?? state.settings.topologyEditAssist ?? 'off';
      return {
        ...state,
        branchAssist,
        joinAssist,
        settings: {
          ...state.settings,
          branchAssist,
          joinAssist,
          topologyEditAssist,
        },
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.settings_set': {
      const p = ev.payload;
      return {
        ...state,
        ...(p.workTypeId !== undefined ? { workTypeId: p.workTypeId } : {}),
        settings: p.settings,
        canvasIsolation: p.settings.isolation,
        branchAssist: p.settings.branchAssist,
        joinAssist: p.settings.joinAssist,
        timeline: [
          ...state.timeline,
          {
            kind: 'settings_changed',
            at: now,
            ...(p.workTypeId !== undefined ? { workTypeId: p.workTypeId } : {}),
            changedKeys: p.changedKeys,
            by: p.by,
          },
        ],
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.timeline_appended': {
      const entry = ev.payload.entry;
      if (entry.kind === 'note' && entry.by === 'human') {
        const rootNodeId = state.nodes.find((n) => n.kind === 'root')?.id;
        const scopeRunId = makeAssistantNodeRunId(state.id, entry.anchorNodeId, rootNodeId);
        const anchorNode = entry.anchorNodeId
          ? state.nodes.find((n) => n.id === entry.anchorNodeId)
          : undefined;
        const nextReq: AssistantRequestState = {
          status: 'running',
          requestSeq: envelope.seq,
          ...(anchorNode?.kind === 'planner'
            ? {
                previousAnchorStatus: anchorNode.status,
                ...(anchorNode.deliverySummary !== undefined
                  ? { previousDeliverySummary: anchorNode.deliverySummary }
                  : {}),
              }
            : {}),
        };
        return {
          ...state,
          timeline: [...state.timeline, entry],
          assistantRequests: {
            ...(state.assistantRequests ?? {}),
            [scopeRunId]: nextReq,
          },
          lastSeq: envelope.seq,
          updatedAtMs: now,
        };
      }
      return {
        ...state,
        timeline: [...state.timeline, entry],
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.proposal_proposed': {
      return {
        ...state,
        timeline: [
          ...state.timeline,
          {
            kind: 'decision',
            at: now,
            summary: ev.payload.proposal.summary,
            actions: ev.payload.proposal.steps.map((s) => s.kind),
          },
        ],
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.handoff_claimed': {
      const p = ev.payload;
      const nextWorkIds =
        p.draftWorkId && !state.workIds.includes(p.draftWorkId)
          ? [...state.workIds, p.draftWorkId]
          : state.workIds;
      const root = state.nodes.find((n) => n.kind === 'root');
      const node: PlanNode = {
        id: p.planNodeId,
        kind: 'work',
        title: p.title,
        draft: false,
        status: p.draftWorkId ? 'draft' : 'pending',
        folded: true,
        ...(p.draftWorkId !== undefined ? { workId: p.draftWorkId } : {}),
        ...(p.nodeId !== undefined ? { nodeId: p.nodeId } : {}),
        ...(p.workspaceId !== undefined ? { workspaceId: p.workspaceId } : {}),
      };
      const edge: PlanEdge | undefined =
        root && p.edgeId
          ? {
              id: p.edgeId,
              from: root.id,
              to: p.planNodeId,
              kind: 'branch',
              draft: false,
            }
          : undefined;
      return {
        ...state,
        nodes: [...state.nodes, node],
        edges: edge ? [...state.edges, edge] : state.edges,
        workIds: nextWorkIds,
        pendingHandoffs: [
          ...state.pendingHandoffs,
          {
            runId: p.runId,
            ...(p.draftWorkId !== undefined ? { draftWorkId: p.draftWorkId } : {}),
            claimedAtMs: now,
          },
        ],
        timeline: [
          ...state.timeline,
          {
            kind: 'handoff_claimed',
            at: now,
            fromRunId: p.runId,
            ...(p.draftWorkId !== undefined ? { draftWorkId: p.draftWorkId } : {}),
          },
        ],
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.flow_draft_proposed': {
      const existing = state.pendingFlowDrafts ?? [];
      return {
        ...state,
        pendingFlowDrafts: [...existing, ev.payload.draft],
        timeline: [
          ...state.timeline,
          {
            kind: 'note',
            at: now,
            text: `Proposed Sub Plan draft: ${ev.payload.draft.flowId} (${ev.payload.draft.layer})`,
            by: 'assistant',
          },
        ],
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.flow_draft_resolved': {
      const existing = state.pendingFlowDrafts ?? [];
      return {
        ...state,
        pendingFlowDrafts: existing.filter((d) => d.draftId !== ev.payload.draftId),
        timeline: [
          ...state.timeline,
          {
            kind: 'note',
            at: now,
            text: `Sub Plan draft ${ev.payload.draftId} ${ev.payload.action === 'accept' ? 'accepted' : 'dismissed'}`,
            by: 'human',
          },
        ],
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.material_draft_proposed': {
      const existing = state.pendingMaterialDrafts ?? [];
      const nextBatches = [
        ...existing.filter((b) => b.scopeRunId !== ev.payload.batch.scopeRunId),
        ev.payload.batch,
      ];
      return {
        ...state,
        pendingMaterialDrafts: nextBatches,
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.material_draft_resolved': {
      const existing = state.pendingMaterialDrafts ?? [];
      const nextBatches = existing.filter((b) => b.batchId !== ev.payload.batchId);
      return {
        ...state,
        pendingMaterialDrafts: nextBatches,
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.paused': {
      return withPlanTiming(
        {
          ...state,
          status: 'paused',
          lastSeq: envelope.seq,
          updatedAtMs: now,
        },
        now,
      );
    }

    case 'plan.resumed': {
      return withPlanTiming(
        {
          ...state,
          status: 'active',
          lastSeq: envelope.seq,
          updatedAtMs: now,
        },
        now,
      );
    }

    case 'plan.closed': {
      return withPlanTiming(
        {
          ...state,
          status: ev.payload.status,
          lastSeq: envelope.seq,
          updatedAtMs: now,
        },
        now,
      );
    }

    case 'plan.meta_updated': {
      const p = ev.payload;
      const { pinnedAtMs: _dropPinnedAt, ...base } = state;
      const nextPinnedAt = p.pinnedAtMs === null ? undefined : (p.pinnedAtMs ?? state.pinnedAtMs);
      return {
        ...base,
        ...(p.title !== undefined
          ? {
              brief: { ...state.brief, title: p.title },
              nodes: state.nodes.map((n) => (n.kind === 'root' ? { ...n, title: p.title! } : n)),
            }
          : {}),
        ...(p.pinned !== undefined ? { pinned: p.pinned } : {}),
        ...(nextPinnedAt !== undefined ? { pinnedAtMs: nextPinnedAt } : {}),
        ...(p.tags !== undefined ? { tags: p.tags } : {}),
        lastSeq: envelope.seq,
      };
    }

    case 'plan.assistant_abort_requested': {
      const rootNodeId = state.nodes.find((n) => n.kind === 'root')?.id;
      const scopeRunId = makeAssistantNodeRunId(state.id, ev.payload.anchorNodeId, rootNodeId);
      const prev = state.assistantRequests?.[scopeRunId];
      const nextReq: AssistantRequestState = {
        ...(prev && (prev.status === 'running' || prev.status === 'stopping')
          ? {
              ...(prev.previousAnchorStatus !== undefined
                ? { previousAnchorStatus: prev.previousAnchorStatus }
                : {}),
              ...(prev.previousDeliverySummary !== undefined
                ? { previousDeliverySummary: prev.previousDeliverySummary }
                : {}),
            }
          : {}),
        status: 'stopping',
        requestSeq: ev.payload.requestSeq,
      };
      return {
        ...state,
        assistantRequests: {
          ...(state.assistantRequests ?? {}),
          [scopeRunId]: nextReq,
        },
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.assistant_aborted': {
      const rootNodeId = state.nodes.find((n) => n.kind === 'root')?.id;
      const scopeRunId = makeAssistantNodeRunId(state.id, ev.payload.anchorNodeId, rootNodeId);
      return {
        ...clearActivePlannerProgress(state, ev.payload.anchorNodeId ?? rootNodeId ?? 'root'),
        assistantRequests: {
          ...(state.assistantRequests ?? {}),
          [scopeRunId]: {
            status: 'aborted',
            requestSeq: ev.payload.requestSeq,
          },
        },
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.assistant_completed': {
      const rootNodeId = state.nodes.find((n) => n.kind === 'root')?.id;
      const scopeRunId = makeAssistantNodeRunId(state.id, ev.payload.anchorNodeId, rootNodeId);
      const nextRequests = { ...(state.assistantRequests ?? {}) };
      const matchesRequest =
        ev.payload.requestSeq === undefined || nextRequests[scopeRunId]?.requestSeq === ev.payload.requestSeq;
      if (matchesRequest) delete nextRequests[scopeRunId];
      const { assistantRequests: _dropReq, ...baseState } = matchesRequest
        ? clearActivePlannerProgress(state, ev.payload.anchorNodeId ?? rootNodeId ?? 'root')
        : state;
      return {
        ...baseState,
        ...(Object.keys(nextRequests).length > 0 ? { assistantRequests: nextRequests } : {}),
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    case 'plan.planner_progress_changed': {
      const p = ev.payload;
      const rootNodeId = state.nodes.find((n) => n.kind === 'root')?.id;
      const anchorKey = p.anchorNodeId ?? rootNodeId ?? 'root';
      const nextNodes = p.anchorNodeId
        ? state.nodes.map((n) => {
            if (n.id !== p.anchorNodeId || n.kind !== 'planner') return n;
            const nextStatus =
              p.progress.kind === 'clarifying'
                ? ('awaiting_approval' as const)
                : p.progress.kind === 'planning' || p.progress.kind === 'correcting'
                  ? n.status
                  : p.progress.kind === 'succeeded'
                    ? ('completed' as const)
                    : ('failed' as const);
            return {
              ...n,
              status: nextStatus,
              plannerProgress: p.progress,
              ...(p.roundId !== undefined ? { plannerRoundId: p.roundId } : {}),
              ...(p.progress.kind === 'clarifying' ? { pendingClarificationId: p.progress.question.id } : {}),
              ...(p.progress.kind === 'failed' ? { deliverySummary: p.progress.message } : {}),
            };
          })
        : state.nodes;
      return withPlanTiming(
        {
          ...state,
          nodes: nextNodes,
          plannerProgressByAnchor: {
            ...state.plannerProgressByAnchor,
            [anchorKey]: p.progress,
          },
          lastSeq: envelope.seq,
          updatedAtMs: now,
        },
        now,
      );
    }

    case 'plan.assistant_reset': {
      const rootNodeId = state.nodes.find((n) => n.kind === 'root')?.id;
      const targetAnchor = ev.payload.anchorNodeId;
      const targetScopeRunId = makeAssistantNodeRunId(state.id, targetAnchor, rootNodeId);
      const isScopedSubNode = Boolean(targetAnchor && targetAnchor !== rootNodeId);
      const nextTimeline = state.timeline.filter((entry) => {
        if (isScopedSubNode) {
          return !(entry.kind === 'note' && entry.anchorNodeId === targetAnchor);
        }
        if (entry.kind === 'decision') return false;
        if (entry.kind === 'note') {
          return Boolean(entry.anchorNodeId && entry.anchorNodeId !== rootNodeId);
        }
        return true;
      });
      const resetAnchorKey = targetAnchor ?? rootNodeId ?? 'root';
      const nextProgressByAnchor = state.plannerProgressByAnchor
        ? Object.fromEntries(
            Object.entries(state.plannerProgressByAnchor).filter(([k]) => k !== resetAnchorKey),
          )
        : undefined;
      const nextNodes = isScopedSubNode
        ? state.nodes.map((n) => {
            if (n.id !== targetAnchor || n.kind !== 'planner') return n;
            const {
              plannerProgress: _pp,
              pendingClarificationId: _pc,
              resolvedSelectionIntent: _ri,
              ...rest
            } = n;
            return { ...rest, status: 'pending' as const };
          })
        : state.nodes;
      const nextPendingMaterialDrafts = state.pendingMaterialDrafts?.filter(
        (b) => b.scopeRunId !== targetScopeRunId,
      );
      const nextRequests = { ...(state.assistantRequests ?? {}) };
      delete nextRequests[targetScopeRunId];
      const { assistantRequests: _dropReq, ...baseState } = state;
      return {
        ...baseState,
        nodes: nextNodes,
        ...(nextProgressByAnchor !== undefined ? { plannerProgressByAnchor: nextProgressByAnchor } : {}),
        timeline: nextTimeline,
        ...(nextPendingMaterialDrafts !== undefined
          ? { pendingMaterialDrafts: nextPendingMaterialDrafts }
          : {}),
        ...(Object.keys(nextRequests).length > 0 ? { assistantRequests: nextRequests } : {}),
        lastSeq: envelope.seq,
        updatedAtMs: now,
      };
    }

    default:
      return assertNever(ev);
  }
}
