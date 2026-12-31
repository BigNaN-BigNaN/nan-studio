import type {
  LeaseCommandInput,
  LeaseEffect,
  LeaseSignal,
  LockEffect,
  LockSignal,
  PlanCommandInput,
  PlanEffect,
  PlanSignal,
  PreprocessedRunCreate,
  PreprocessedRunSend,
  PreprocessedWorkCreate,
  PreprocessedWorkStageAppend,
  RunCommandInput,
  RunEffect,
  RunSignal,
  TurnDriveSpec,
  WorkCommandInput,
  WorkEffect,
  WorkSignal,
} from '@nan-studio/core';
import {
  activeModelProfile,
  canonicalMaterialConfirmDigestInput,
  compile,
  completedNodeDeleteScope,
  detectLockWaitCycle,
  failedAttempt,
  initialLockSnapshot,
  leaseDecider,
  lockSchedulerDecider,
  modelIdOf,
  ownerKeyOf,
  planAttentionNodes,
  planCompletion,
  planDecider,
  redraftScope,
  resolveAssistantChatSelection,
  resolvedPlannerReply,
  resolveModelConfig,
  resolvePermission,
  runDecider,
  selectLatestCompletedReply,
  sortLockSpecsDeterministically,
  validateResolveMaterialDraftCommand,
  validateTaskFlow,
  workDecider,
  workFailureReason,
} from '@nan-studio/core';
import type {
  AgentConfig,
  AnyCommand,
  AnyEnvelope,
  BlobRef,
  BusyReport,
  CanvasMaterialNode,
  CommandResult,
  CompileEnv,
  DispatchAck,
  EngineCapabilities,
  EventEnvelope,
  ExecutorSpec,
  ExternalLockAcquireRequest,
  ExternalLockAcquireResult,
  ExternalLockHeartbeatRequest,
  ExternalLockReleaseRequest,
  FederatedNodeId,
  FlowDocument,
  FlowNode,
  ForceReleaseLockRequest,
  FrozenAgent,
  InboxItem,
  LandingQueueMember,
  LandPreflightReport,
  LeaseCommand,
  LeaseId,
  LeaseOwner,
  LeaseState,
  LeaseSummary,
  LinearSource,
  LockBucketId,
  LockOwner,
  LockParticipantView,
  LockSnapshot,
  LogRef,
  ModelConfig,
  NodeId,
  PermissionPolicy,
  PlanCommand,
  PlanDeleteReview,
  PlanId,
  PlanNode,
  PlanNodeId,
  PlanNodeStatus,
  PlanProposal,
  PlanRecovery,
  PlanSource,
  PlanState,
  PlanSummary,
  ProposalValidationIssue,
  RequestId,
  ResolvedModelConfig,
  ResolvedResourceLockSpec,
  Result,
  RunId,
  RunState,
  RunSummary,
  SelectionDecision,
  StreamFrame,
  StreamId,
  StudioClient,
  StudioError,
  StudioErrorCode,
  TurnId,
  TurnOrigin,
  Unsubscribe,
  UsageStatsQuery,
  UsageStatsResult,
  WorkDefinitions,
  WorkId,
  WorkState,
  WorkSummary,
  WorkSummaryChange,
  WorkspaceId,
  WorkWorkspaceBinding,
} from '@nan-studio/protocol';
import {
  ASSISTANT_AGENT_ID,
  aggregateTurnsTokenUsage,
  aggregateUsageStats,
  asAgentId,
  asEventId,
  asLockBucketId,
  asNodeId,
  asPlanNodeId,
  asRequestId,
  asRunId,
  canBeSelectedJoinDependency,
  computeWorkStepProgress,
  DEFAULT_RECOVERY_POLICY,
  err,
  expandDynamicPromptRefs,
  fileOutputs,
  findDynamicPromptRefs,
  flowRelays,
  formatWorkspaceBranchName,
  INLINE_MATERIAL_CHARS,
  initialActiveTiming,
  isDirtySyncBlock,
  isPlanNodeSourceRefsValid,
  isSyncBlock,
  isWorkspaceResourceLocksEnabled,
  makeAssistantNodeRunId,
  makeError,
  makeStreamId,
  ok,
  parseStreamId,
  proposalSlots,
  publicSlots,
  recoverTurnText,
  resolveActiveTimingMs,
  resolveCanvasMaterialBody,
  resolveResourceLockSpec,
  resolveResourceLockSpecStrict,
  routeCommand,
  STUDIO_GUIDE_AGENT_ID,
  serializeDynamicPromptRef,
  templateSlots,
  wishActivity,
  wishNeedsUser,
} from '@nan-studio/protocol';
import { projectResourceLocks } from './locks/lock-projection.js';
import { GraphBatch } from './operations/graph.js';
import {
  branchSourceNodeIds,
  collectUpstreamActiveLockAcquireNodes,
  collectUpstreamBranchLeasesForMerge,
  collectUpstreamHeldLockBuckets,
  findUpstreamActiveLockAcquireIds,
  getActiveBranchFromLease,
  hasOtherActiveDownstreamPaths,
  indirectUpstreamIds,
  mountedPlanLeases,
  resolveInheritedBranchLease,
  resolveInheritedBranchLeaseDetailed,
  resolvePlanSerialGroupKey,
} from './plan/plan-branch-scope.js';
import { checkReferenceScope } from './plan/reference-scope.js';
import { bindSubPlans, snapshotSubPlan } from './plan/sub-plan.js';
import { WishTreeDriver, wishRuns } from './plan/wish-tree.js';
import type {
  AssistantFormalTurnSpec,
  AssistantSelectedNodeItem,
  AssistantSourceMaterialItem,
  AssistantSourceNodeItem,
  ExternalLockLeaseRecord,
  LandingCommitContext,
  StudioEnginePorts,
  TurnOutcome,
} from './ports/index.js';
import { Mailbox } from './streams/mailbox.js';
import { StreamHub } from './streams/stream-hub.js';
import { deliveryBudget } from './work/delivery.js';
import { bindDeliveries, cleanRegression, deliveryInputs, slotDirectory } from './work/delivery-slots.js';
import { projectHandoffLabels, projectWorkRuntime } from './work/work-runtime.js';

const DEFAULT_EXT_CAPS: EngineCapabilities = {
  resume: true,
  permissionModes: ['read_only', 'auto'],
  toolFilter: 'none',
  systemPrompt: 'fold_into_prompt',
  images: 'via_file',
  mcp: 'via_assets_sync',
};

import { freezeSources, inputImages, recoverInput, renderInputs, resolveInputs } from './plan/node-inputs.js';
import { validateFlowInput } from './plan/sub-plan.js';
export class AggregateHost {
  private readonly wishes = new Map<string, WishTreeDriver>();
  private readonly wishAgents = new Map<string, import('@nan-studio/protocol').AgentConfig>();
  private wishKey(planId: PlanId, nodeId: PlanNodeId) {
    return JSON.stringify([planId, nodeId]);
  }
  private readonly wishOwners = new Map<string, { planId: PlanId; planNodeId: PlanNodeId }>();
  private indexWish(planId: PlanId, n: PlanNode) {
    for (const id of wishRuns(n)) this.wishOwners.set(id, { planId, planNodeId: n.id });
    // Wishes from before trees keep their sessions hidden, although they no longer run.
    if (!n.well) return;
    const owner = { planId, planNodeId: n.id };
    this.wishOwners.set(n.well.captain, owner);
    for (const t of n.well.tasks) {
      if (t.workId) {
        this.wishOwners.set(t.workId, owner);
        this.planWorkLinks.set(t.workId, owner);
      }
      if (t.runId) this.wishOwners.set(t.runId, owner);
    }
  }
  private wishOwner(id: string | undefined) {
    if (!id) return;
    const rs = this.runMailboxes.get(id as RunId)?.getState();
    return this.wishOwners.get(rs?.origin?.kind === 'work' ? rs.origin.workId : id);
  }
  private wishNode(id: string | undefined) {
    const owner = this.wishOwner(id);
    return owner && this.getPlan(owner.planId)?.nodes.find((n) => n.id === owner.planNodeId);
  }
  private startWish(plan: PlanState, n: PlanNode) {
    if (n.wishTree?.role !== 'wish' || plan.status !== 'active' || plan.importedMode === 'feedback') return;
    const key = this.wishKey(plan.id, n.id);
    const existing = this.wishes.get(key);
    if (existing) return existing.wake();
    const mb = this.getOrCreatePlanMailbox(plan.id);
    const ws = n.workspaceId ?? plan.defaultWorkspaceId ?? this.ports.compileEnv.getDefaultWorkspaceId();
    if (!ws) return;
    const driver = new WishTreeDriver({
      ports: this.ports,
      planId: plan.id,
      rootId: n.id,
      workspaceId: ws,
      projectRoot: this.ports.compileEnv.getWorkspace(ws)?.rootPath ?? '.',
      state: () => mb.getState(),
      change: async (id, rev, change) => {
        const r = await mb.enqueueSignalWithResult({ type: 'wish.tree', planNodeId: id, rev, change });
        // A stale write means the user acted meanwhile. That event wakes the driver again.
        if (!r.ok && r.error.code !== 'STALE_VIEW') throw Error(r.error.message);
      },
      dispatch: async (cmd) => {
        const r = await this.dispatchDirect(cmd);
        if (!r.ok) throw Error(r.error.message);
      },
      register: (id, agent) => {
        this.wishAgents.set(id, agent);
        this.wishOwners.set(id, this.wishOwners.get(id) ?? { planId: plan.id, planNodeId: n.id });
      },
      run: (id) => this.getRun(id),
      text: (r, i) => {
        const t = r.turns[i - 1]!;
        return this.recoverDelivery(t.summary ?? '', r.id, t.turnId);
      },
      materials: async () => {
        const root = mb.getState().nodes.find((x) => x.id === n.id) ?? n;
        const input = await this.prepareNodeInputs(mb.getState(), n.id);
        return { text: input.text, images: inputImages(input.receipt.files, root.initialImages) };
      },
    });
    this.wishes.set(key, driver);
    driver.wake();
  }
  private wakeWish(planId: PlanId, nodeId: PlanNodeId) {
    const treeId = this.getPlan(planId)?.nodes.find((n) => n.id === nodeId)?.wishTree?.treeId ?? nodeId;
    this.wishes.get(this.wishKey(planId, treeId))?.wake();
  }
  /** Old wishes are kept for viewing. One that was still going when Studio was upgraded ends here. */
  private retireWish(planId: PlanId, n: PlanNode) {
    if (
      !n.well ||
      !['thinking', 'waiting', 'pausing', 'paused', 'exhausted', 'unachieved'].includes(n.well.phase)
    )
      return;
    void this.getOrCreatePlanMailbox(planId).enqueueSignal({
      type: 'wish.sync',
      planNodeId: n.id,
      well: {
        ...n.well,
        rev: n.well.rev + 1,
        phase: 'stopped',
        since: null,
        summary: n.well.summary || '旧版许愿已停止，内容仍可查看',
      },
    });
  }
  private async referenceTurn(n: PlanNode, round?: number) {
    if (n.well?.phase === 'achieved' && (round === undefined || round === 1))
      return { source: n.id, title: n.title, round: 1, message: n.goal ?? n.title, reply: n.well.summary };
    if (n.kind !== 'run' || !n.runId) return;
    const turns = this.getRun(n.runId)?.turns ?? [];
    const count = n.failedAttempts?.length ?? 0;
    const index =
      round === undefined ? turns.map((t) => t.status).lastIndexOf('completed') : round - count - 1;
    const t = turns[index];
    if (t?.status !== 'completed') return;
    const raw = index === 0 ? undefined : await this.ports.blobStore.get(t.inputRef.sha256);
    if (index !== 0 && !raw) throw Error('本轮用户消息不可读：' + n.title);
    const message = raw ? new TextDecoder().decode(raw) : n.goal;
    const reply = await this.recoverDelivery(t.summary ?? '', n.runId, t.turnId, true);
    if (reply === undefined) throw Error('最终答复不完整，请恢复来源：' + n.title);
    return {
      source: n.id,
      title: n.title,
      round: index + 1 + count,
      turnId: t.turnId,
      ...(message ? { message } : {}),
      reply,
    };
  }
  private async prepareNodeInputs(plan: PlanState, id: PlanNodeId) {
    const receipt = await resolveInputs(plan, id, this.ports, (n, round) => this.referenceTurn(n, round));
    const render = (value: typeof receipt) =>
      renderInputs(value, this.ports.blobStore, (file) => recoverInput(file, plan, this.ports));
    const text = await render(receipt);
    if (!plan.nodes.find((n) => n.id === id)?.inputReceipt) {
      const mailbox = this.getOrCreatePlanMailbox(plan.id);
      const saved = await mailbox.enqueueSignalWithResult({
        type: 'node.inputs_ready',
        planNodeId: id,
        receipt,
      });
      if (!saved.ok) throw Error(saved.error.message);
      // Another scheduler may have published a different round while we read the blobs.
      const locked = mailbox.getState().nodes.find((n) => n.id === id)?.inputReceipt;
      if (!locked) throw Error('引用目标已失效，请刷新后重试');
      if (locked !== receipt) return { receipt: locked, text: await render(locked) };
    }
    return { text, receipt };
  }
  private recoverDelivery(summary: string, runId?: RunId | null, turnId?: TurnId | null): Promise<string>;
  private recoverDelivery(
    summary: string,
    runId: RunId,
    turnId: TurnId,
    strict: true,
  ): Promise<string | undefined>;
  private async recoverDelivery(
    summary: string,
    runId?: RunId | null,
    turnId?: TurnId | null,
    strict = false,
  ) {
    if (summary.length !== 2000) return summary;
    const run = runId && this.getRun(runId);
    const turn = run?.turns.find((t) => t.turnId === turnId);
    if (turn?.transcriptRef) {
      const bytes = await this.ports.blobStore.get(turn.transcriptRef.sha256);
      if (bytes) {
        try {
          const transcript = JSON.parse(new TextDecoder().decode(bytes));
          const full = transcript.turnId === turnId && recoverTurnText(summary, transcript);
          if (full) return full;
        } catch {
          // Older transcript formats may not contain a recoverable final response.
        }
      }
    }
    if (strict) return undefined;
    return `${summary}\n[历史记录仅有摘要，正文可能不完整]`;
  }

  private deliveryKey(plan: PlanState, id: PlanNodeId, turn = 1) {
    const n = plan.nodes.find((n) => n.id === id);
    return JSON.stringify([plan.id, id, n?.failedAttempts?.length ?? 0, turn]);
  }
  private workFiles(plan: PlanState, id: PlanNodeId, ws: WorkState) {
    if (!ws.plan.nodes.some((n) => n.deliverySlots?.length)) return this.deliveryFiles(plan, id);
    const round = (plan.nodes.find((n) => n.id === id)?.failedAttempts?.length ?? 0) + 1;
    return {
      failed: false,
      refs: ws.plan.nodes.flatMap((step) => {
        const current = ws.nodes[step.id];
        return current?.status === 'completed'
          ? (current.output?.deliveries
              ?.filter((file) =>
                step.deliverySlots?.some((slot) => slot.exposed && slot.id === file.deliverySlot),
              )
              .map((f) => ({ ...f, deliveryRound: round, deliverySource: id })) ?? [])
          : [];
      }),
    };
  }
  private deliveryFiles(plan: PlanState, id: PlanNodeId, turn = 1) {
    let failed = false;
    const source = plan.nodes.find((n) => n.id === id);
    try {
      const files =
        this.ports.blobStore.collectDelivery?.(this.deliveryKey(plan, id, turn), () => {
          failed = true;
        }) ?? [];
      return {
        failed,
        refs: files.map((f) => ({
          deliverySource: id,
          deliveryRound: (source?.failedAttempts?.length ?? 0) + turn,
          ...f,
          summary:
            (source?.title ?? String(id)) + ' · 第' + ((source?.failedAttempts?.length ?? 0) + turn) + '轮',
        })),
      };
    } catch {
      return { failed: true, refs: [] };
    }
  }
  private async planContext(plan: PlanState, target: PlanNodeId, _goal: string) {
    const node = plan.nodes.find((n) => n.id === target);
    const flow = node?.kind === 'work' ? (node.inlineFlow ?? node.templateSnapshot) : undefined;
    const dir = flow?.nodes.some((n) => n.deliverySlots?.length)
      ? undefined
      : this.ports.blobStore.deliveryDirectory?.(this.deliveryKey(plan, target));
    const { text: files, receipt } = await this.prepareNodeInputs(plan, target);
    const directory = dir ? '如有成果文件，请放入本轮独立交付目录：' + dir : '';
    return { receipt, directory, text: [files, directory].filter(Boolean).join('\n\n') };
  }

  readonly streamHub: StreamHub;

  private readonly workMailboxes = new Map<
    WorkId,
    Mailbox<WorkState, WorkCommandInput, WorkSignal, AnyEnvelope, WorkEffect>
  >();
  private readonly runMailboxes = new Map<
    RunId,
    Mailbox<RunState, RunCommandInput, RunSignal, AnyEnvelope, RunEffect>
  >();
  private readonly leaseMailboxes = new Map<
    LeaseId,
    Mailbox<LeaseState, LeaseCommandInput, LeaseSignal, AnyEnvelope, LeaseEffect>
  >();
  private readonly planMailboxes = new Map<
    PlanId,
    Mailbox<PlanState, PlanCommandInput, PlanSignal, AnyEnvelope, PlanEffect>
  >();

  private lockState: LockSnapshot = initialLockSnapshot;
  private lockRevision = 0;

  private readonly abortControllers = new Map<TurnId, AbortController>();
  private readonly pendingTurnSpecs = new Map<TurnId, Omit<TurnDriveSpec, 'runId' | 'turnId' | 'session'>>();
  private readonly pendingTurnSignals = new Map<TurnId, Extract<RunSignal, { type: 'turn.requested' }>>();
  private readonly pendingRunSendSpecs = new Map<
    RunId,
    Omit<TurnDriveSpec, 'runId' | 'turnId' | 'session'>
  >();
  private readonly pendingPermissions = new Map<RequestId, (decision: 'allow' | 'deny') => void>();
  private readonly planWorkLinks = new Map<
    WorkId,
    { readonly planId: PlanId; readonly planNodeId: PlanNodeId }
  >();
  private readonly planRunLinks = new Map<
    RunId,
    { readonly planId: PlanId; readonly planNodeId: PlanNodeId }
  >();
  private readonly planNodeLeaseLinks = new Map<
    LeaseId,
    { readonly planId: PlanId; readonly planNodeId: PlanNodeId }
  >();
  private readonly wakeCancels = new Map<string, () => void>();
  private readonly assistantTurnWaiters = new Map<TurnId, (outcome: TurnOutcome) => void>();
  private readonly turnParentAbortSignals = new Map<TurnId, AbortSignal>();
  private readonly assistantPlannerAbortControllers = new Map<
    RunId,
    { readonly requestSeq?: number; readonly controller: AbortController }
  >();
  private readonly assistantResetPromises = new Map<PlanId, Promise<void>>();
  private readonly dispatchedPlanEffects = new Set<string>();
  private readonly targetBranchMergeQueues = new Map<string, Promise<void>>();
  private readonly landingMembers = new Map<
    string,
    Set<Omit<LandingQueueMember, 'position' | 'status'> & { status: LandingQueueMember['status'] }>
  >();
  private readonly planLeaseMountPromises = new Map<string, Promise<LeaseState | undefined>>();
  private readonly queuedAutoMergeLeaseIds = new Set<LeaseId>();
  private readonly leaseLandWaiters = new Map<LeaseId, (state: LeaseState) => void>();
  private readonly workContinuationWaiters = new Map<
    TurnId,
    {
      readonly workId: WorkId;
      readonly nodeId: NodeId;
      readonly resolve: (result: 'ready' | 'aborted' | 'failed') => void;
    }
  >();

  private readonly planLockAcquireAborts = new Map<string, AbortController>();
  private readonly planLockUsage = new Map<
    string,
    {
      readonly planId: PlanId;
      readonly acquireNodeId: PlanNodeId;
      readonly buckets: LockBucketId[];
      readonly generationByBucket: Map<LockBucketId, number>;
      readonly activeUsers: Set<PlanNodeId>;
      pendingRelease: boolean;
      revoked: boolean;
    }
  >();
  private readonly serialGroups = new Map<
    string,
    { readonly bucket: LockBucketId; readonly owner: LockOwner; readonly users: Set<string> }
  >();
  /** Fixed when requested: the plan graph may change before the permit is returned. */
  private readonly serialClaims = new Map<string, { readonly group: string }>();
  private readonly lockGrantWaiters = new Map<string, Set<() => void>>();
  private readonly externalLockMeta = new Map<string, ExternalLockLeaseRecord>();

  private readonly streamListeners = new Map<StreamId, Set<(env: AnyEnvelope) => void>>();
  private readonly listListeners = new Map<
    'works' | 'runs' | 'leases' | 'plans',
    Set<(change: { readonly kind: string; readonly items: readonly unknown[] }) => void>
  >();
  private readonly inboxListeners = new Set<(items: readonly InboxItem[]) => void>();
  private readonly lockListeners = new Set<(snapshot: LockSnapshot) => void>();

  constructor(readonly ports: StudioEnginePorts) {
    this.streamHub = new StreamHub(ports.streamStore, ports.clock, ports.timer);
  }

  private getOrCreateWorkMailbox(workId: WorkId) {
    let mb = this.workMailboxes.get(workId);
    if (!mb) {
      const sid = makeStreamId('work', workId);
      mb = new Mailbox(sid, workDecider as never, {
        eventStore: this.ports.eventStore,
        clock: this.ports.clock,
        ids: this.ports.ids,
        timer: this.ports.timer,
        hooks: {
          onEventsPersisted: (streamId, envs, stateAfter) => {
            this.notifyStream(streamId, envs);
            const ws = stateAfter as WorkState;
            const owner = this.wishOwner(ws.id);
            if (owner) this.wakeWish(owner.planId, owner.planNodeId);
            else this.notifyList('works', 'upsert', [this.toWorkSummary(ws)]);
            this.notifyInbox();
            // Unbinding alone does not change work progress. Replaying completion during
            // cleanup would advance the reviewed plan version and can restart a cascade.
            if (
              !envs.every(
                (e) =>
                  e.type === 'workspace.bound' && (e.payload as { leaseId: LeaseId | null }).leaseId === null,
              )
            )
              if (!owner) this.syncLinkedPlanFromWork(ws);
            if (ws.status === 'cancelled') {
              const owner: LockOwner = { kind: 'work', workId: ws.id };
              this.dispatchLockSignal({ type: 'lock.cancel', owner });
              for (const user of [...this.serialClaims.keys()])
                if (user.startsWith(`${ownerKeyOf(owner)}|`)) this.releaseSerialPermit(user);
            }
            for (const [turnId, waiter] of [...this.workContinuationWaiters.entries()]) {
              if (waiter.workId !== ws.id) continue;
              const ns = ws.nodes[waiter.nodeId];
              if (ns?.status === 'running' && ns.turnId === turnId) {
                waiter.resolve('ready');
              } else if (!ns || (ns.status !== 'queued' && ns.status !== 'stopped')) {
                waiter.resolve('failed');
              } else if (ws.status === 'cancelled' || ws.status === 'failed' || ws.status === 'completed') {
                waiter.resolve('failed');
              }
            }
          },
          onEffects: (effs) => {
            for (const eff of effs) this.startWorkEffect(eff);
          },
        },
      });
      this.workMailboxes.set(workId, mb);
    }
    return mb;
  }

  private getOrCreateRunMailbox(runId: RunId) {
    let mb = this.runMailboxes.get(runId);
    if (!mb) {
      const sid = makeStreamId('run', runId);
      mb = new Mailbox(sid, runDecider as never, {
        eventStore: this.ports.eventStore,
        clock: this.ports.clock,
        ids: this.ports.ids,
        timer: this.ports.timer,
        hooks: {
          onEventsPersisted: (streamId, envs, stateAfter) => {
            this.notifyStream(streamId, envs);
            const rs = stateAfter as RunState;
            const owner = this.wishOwner(rs.id);
            if (owner) {
              this.wakeWish(owner.planId, owner.planNodeId);
              return;
            }
            this.notifyList('runs', 'upsert', [this.toRunSummary(rs)]);
            if (rs.origin.kind === 'work') {
              const ws = this.getWork(rs.origin.workId);
              if (ws) {
                this.notifyList('works', 'upsert', [this.toWorkSummary(ws)]);
              }
              const link = this.planWorkLinks.get(rs.origin.workId);
              if (link) {
                const ps = this.getPlan(link.planId);
                if (ps) {
                  this.notifyList('plans', 'upsert', [this.toPlanSummary(ps)]);
                }
              }
            } else if (rs.origin.kind === 'assistant') {
              const ps = this.getPlan(rs.origin.planId);
              if (ps) {
                this.notifyList('plans', 'upsert', [this.toPlanSummary(ps)]);
              }
            } else if (rs.origin.kind === 'chat') {
              const planId = rs.origin.planId ?? this.planRunLinks.get(rs.id)?.planId;
              if (planId) {
                const ps = this.getPlan(planId);
                if (ps) {
                  this.notifyList('plans', 'upsert', [this.toPlanSummary(ps)]);
                }
              }
            }
            this.syncLinkedPlanFromRun(rs);
            this.notifyInbox();
            for (const env of envs) {
              if (env.type === 'run.handoff_requested') {
                const p = env.payload as { readonly draftWorkId: WorkId; readonly note?: string };
                void this.guardEffect(`run:${rs.id} handoff`, () =>
                  this.createHandoffDraftWork(rs, p.draftWorkId, p.note),
                );
              }
            }
          },
          onEffects: (effs) => {
            for (const eff of effs) this.startRunEffect(eff);
          },
        },
      });
      this.runMailboxes.set(runId, mb);
    }
    return mb;
  }

  private getOrCreateLeaseMailbox(leaseId: LeaseId) {
    let mb = this.leaseMailboxes.get(leaseId);
    if (!mb) {
      const sid = makeStreamId('lease', leaseId);
      mb = new Mailbox(sid, leaseDecider as never, {
        eventStore: this.ports.eventStore,
        clock: this.ports.clock,
        ids: this.ports.ids,
        timer: this.ports.timer,
        hooks: {
          onEventsPersisted: (streamId, envs, stateAfter) => {
            const leaseAfter = stateAfter as LeaseState;
            this.notifyStream(streamId, envs);
            this.notifyList('leases', 'upsert', [this.toLeaseSummary(leaseAfter)]);
            const waiter = this.leaseLandWaiters.get(leaseId);
            if (
              waiter &&
              leaseAfter.status !== 'waiting_slot' &&
              leaseAfter.status !== 'mounting' &&
              leaseAfter.status !== 'landing' &&
              leaseAfter.status !== 'releasing' &&
              leaseAfter.status !== 'syncing'
            ) {
              this.leaseLandWaiters.delete(leaseId);
              waiter(leaseAfter);
            }
            this.syncLinkedPlanFromLease(leaseAfter, envs);
          },
          onEffects: (effs) => {
            for (const eff of effs) this.startLeaseEffect(leaseId, eff);
          },
        },
      });
      this.leaseMailboxes.set(leaseId, mb);
    }
    return mb;
  }

  private getOrCreatePlanMailbox(planId: PlanId) {
    let mb = this.planMailboxes.get(planId);
    if (!mb) {
      const sid = makeStreamId('plan', planId);
      mb = new Mailbox(sid, planDecider as never, {
        eventStore: this.ports.eventStore,
        clock: this.ports.clock,
        ids: this.ports.ids,
        timer: this.ports.timer,
        hooks: {
          onEventsPersisted: (streamId, envs, stateAfter) => {
            this.notifyStream(streamId, envs);
            this.notifyList('plans', 'upsert', [this.toPlanSummary(stateAfter as PlanState)]);
            const plan = stateAfter as PlanState;
            for (const e of envs) {
              if (e.type === 'plan.wish_tree_changed') {
                const p = e.payload as { nodes: readonly PlanNode[]; removedNodeIds?: readonly PlanNodeId[] };
                for (const n of p.nodes) this.indexWish(planId, n);
                for (const id of new Set(p.nodes.map((n) => n.wishTree?.treeId))) {
                  const root = plan.nodes.find((n) => n.id === id);
                  if (root) this.startWish(plan, root);
                }
                for (const id of p.removedNodeIds ?? []) {
                  this.wishes.get(this.wishKey(planId, id))?.dispose();
                  this.wishes.delete(this.wishKey(planId, id));
                }
              } else if (e.type === 'plan.resumed') {
                for (const n of plan.nodes) this.startWish(plan, n);
              } else if (e.type === 'plan.branch_removed') {
                const p = e.payload as { planNodeId: PlanNodeId; cascadeRemovedIds?: PlanNodeId[] };
                const removed = new Set<PlanNodeId>([p.planNodeId, ...(p.cascadeRemovedIds ?? [])]);
                for (const id of removed) {
                  const key = this.wishKey(planId, id);
                  this.wishes.get(key)?.dispose();
                  this.wishes.delete(key);
                }
                for (const [ownerId, owner] of this.wishOwners) {
                  if (owner.planId !== planId || !removed.has(owner.planNodeId)) continue;
                  const ws = this.getWork(ownerId as WorkId);
                  if (ws && ['running', 'draft', 'awaiting_approval'].includes(ws.status)) {
                    void this.dispatchDirect({
                      type: 'work.cancel',
                      workId: ws.id,
                      reason: '许愿节点已删除',
                    });
                  }
                }
              }
            }
            if (
              (plan.settings.recovery && plan.settings.recovery.mode !== 'manual') ||
              plan.recoveries?.length
            ) {
              const mailbox = this.getOrCreatePlanMailbox(planId);
              for (const env of envs) {
                const ev = {
                  type: env.type,
                  payload: env.payload,
                } as import('@nan-studio/protocol').PlanEvent;
                if (ev.type === 'plan.recovery_changed')
                  void this.applyRecovery(plan, ev.payload).catch((cause) =>
                    mailbox.enqueueSignal({
                      type: 'recovery.result',
                      id: ev.payload.id,
                      result: 'failed',
                      message: String(cause),
                    }),
                  );
                if (ev.type === 'plan.assistant_completed' || ev.type === 'plan.assistant_aborted') {
                  const rec = plan.recoveries?.find(
                    (r) => r.phase.status === 'planning' && r.failures[0]?.nodeId === ev.payload.anchorNodeId,
                  );
                  const progress =
                    ev.payload.anchorNodeId && plan.plannerProgressByAnchor?.[ev.payload.anchorNodeId];
                  if (rec)
                    void mailbox.enqueueSignal({
                      type: 'recovery.result',
                      id: rec.id,
                      result: 'failed',
                      message:
                        progress && progress.kind === 'failed'
                          ? progress.message
                          : '未生成有效修复草稿，请查看助理诊断',
                    });
                }
                if (ev.type === 'plan.repair_dismissed') {
                  const rec = plan.recoveries?.find(
                    (r) => 'repairId' in r.phase && r.phase.repairId === ev.payload.repairId,
                  );
                  if (rec)
                    void mailbox.enqueueSignal({
                      type: 'recovery.result',
                      id: rec.id,
                      result: 'interrupted',
                    });
                }
              }
              if (
                envs.some(
                  (e) =>
                    e.type !== 'plan.recovery_changed' ||
                    (e.payload as PlanRecovery).phase.status === 'waiting_upstreams' ||
                    (e.payload as PlanRecovery).phase.status === 'cancelled' ||
                    (e.payload as PlanRecovery).phase.status === 'paused',
                )
              )
                void mailbox.enqueueSignal({ type: 'recovery.check' });
            }
            this.notifyInbox();
          },
          onEffects: (effs) => {
            for (const eff of effs) {
              const p = this.startPlanEffect(eff);
              if (eff.kind === 'reset_assistant_session') {
                const tracked = p.finally(() => {
                  if (this.assistantResetPromises.get(eff.planId) === tracked) {
                    this.assistantResetPromises.delete(eff.planId);
                  }
                });
                this.assistantResetPromises.set(eff.planId, tracked);
              }
              void p;
            }
          },
        },
      });
      this.planMailboxes.set(planId, mb);
    }
    return mb;
  }

  async dispatch(
    command: AnyCommand,
    options?: import('./ports/index.js').DispatchOptions,
  ): Promise<CommandResult<DispatchAck>> {
    if (
      ('runId' in command && this.wishOwner(command.runId)) ||
      ('workId' in command && this.wishOwner(command.workId))
    )
      return err(makeError('FORBIDDEN', '许愿里的会话由负责人调度，请在许愿节点里留言'));
    if (command.type !== 'lease.land' && command.type !== 'lease.continue_landing')
      return this.dispatchDirect(command, options);
    const lease = this.leaseMailboxes.get(command.leaseId)?.getState();
    if (!lease?.lastSeq) return this.dispatchDirect(command, options);
    const target =
      (command.type === 'lease.land' ? command.targetBranch : lease.landing?.targetBranch) ??
      lease.targetBranch ??
      lease.mount?.repos[0]?.targetBranch ??
      this.ports.compileEnv.getWorkspace(lease.workspaceId)?.worktree?.defaultBaseBranch ??
      'main';
    let result: CommandResult<DispatchAck> = err(makeError('INVALID_STATE_TRANSITION', '合入请求未执行'));
    await this.enqueueOnTargetBranchQueue(
      await this.landingKeys(lease, target),
      { leaseId: lease.id, targetBranch: target },
      async () => {
        if (this.leaseLandWaiters.has(lease.id)) return;
        const settled = new Promise<LeaseState>((resolve) => {
          this.leaseLandWaiters.set(lease.id, resolve);
        });
        try {
          result = await this.dispatchDirect(command, options);
          if (result.ok && result.value.toSeq > command.seenSeq) {
            const landed = await settled;
            if (landed.status !== 'mounted' && landed.status !== 'released')
              result = err(
                landed.landing?.blockedError ??
                  landed.error ??
                  makeError('LANDING_BLOCKED_DIRTY', '合入未完成，请核对工作区'),
              );
          }
        } finally {
          this.leaseLandWaiters.delete(lease.id);
        }
      },
    );
    return result;
  }
  private async dispatchDirect(
    command: AnyCommand,
    options?: import('./ports/index.js').DispatchOptions,
  ): Promise<CommandResult<DispatchAck>> {
    const routed = routeCommand(command, (kind) => this.ports.ids.next(kind));
    const parsed = parseStreamId(routed.streamId);
    if (!parsed) {
      return err(makeError('INVALID_COMMAND_PAYLOAD', 'Cannot route command'));
    }

    switch (parsed.kind) {
      case 'work': {
        const mb = this.getOrCreateWorkMailbox(parsed.id as WorkId);
        return mb.enqueueCommand(
          routed.command as never,
          async (cmd) => {
            const c = cmd as { readonly type: string };
            if (c.type === 'work.create') {
              return this.preprocessWorkCreate(cmd as Extract<AnyCommand, { type: 'work.create' }>);
            }
            if (c.type === 'work.stage_append') {
              return this.preprocessWorkStageAppend(
                mb.getState(),
                cmd as Extract<AnyCommand, { type: 'work.stage_append' }>,
              );
            }
            if (c.type === 'node.cowork_signoff') {
              return this.preprocessCoworkSignoff(
                mb.getState(),
                cmd as Extract<AnyCommand, { type: 'node.cowork_signoff' }>,
              );
            }
            return ok(cmd);
          },
          options,
        );
      }
      case 'run': {
        const mb = this.getOrCreateRunMailbox(parsed.id as RunId);
        return mb.enqueueCommand(
          routed.command as never,
          async (cmd) => {
            const c = cmd as { readonly type: string };
            if (c.type === 'run.create') {
              return this.preprocessRunCreate(cmd as Extract<AnyCommand, { type: 'run.create' }>);
            }
            if (c.type === 'run.send') {
              return this.preprocessRunSend(mb.getState(), cmd as Extract<AnyCommand, { type: 'run.send' }>);
            }
            return ok(cmd);
          },
          options,
        );
      }
      case 'lease': {
        const mb = this.getOrCreateLeaseMailbox(parsed.id as LeaseId);
        return mb.enqueueCommand(
          routed.command as never,
          async (cmd) => this.preprocessLeaseCommand(mb.getState(), cmd as LeaseCommand),
          options,
        );
      }
      case 'plan': {
        const mb = this.getOrCreatePlanMailbox(parsed.id as PlanId);
        const command = routed.command;
        const imported = mb.getState();
        if (imported.importedMode === 'share' && command.type === 'plan.branch_confirm') {
          for (const n of imported.nodes) {
            if (!n.draft || (command.planNodeIds && !command.planNodeIds.includes(n.id))) continue;
            const env = this.ports.compileEnv.getCompileEnv(
              n.workspaceId ?? this.ports.compileEnv.getDefaultWorkspaceId(),
            );
            if (n.agentId && n.agentId !== ASSISTANT_AGENT_ID && env.agents[n.agentId]?.status !== 'valid')
              return err(makeError('INVALID_COMMAND_PAYLOAD', '请先为「' + n.title + '」选择可用的智能体'));
            if (n.kind === 'work' && n.flowId && !n.inlineFlow && !env.templates?.[n.flowId])
              return err(
                makeError(
                  'INVALID_COMMAND_PAYLOAD',
                  '请先为「' + n.title + '」选择可用流程，或从分享记录应用配置',
                ),
              );
          }
        }
        if (mb.getState().importedMode === 'feedback')
          return err(makeError('FORBIDDEN', '现场快照只读，请先派生独立规划'));
        if (
          (command.type === 'plan.branch_patch' || command.type === 'plan.branch_add') &&
          command.inlineFlow !== undefined
        ) {
          const scope = mb.getState()?.scope;
          const env = this.ports.compileEnv.getCompileEnv(
            scope?.kind === 'workspace' ? scope.workspaceId : this.ports.compileEnv.getDefaultWorkspaceId(),
          );
          const problem = validateTaskFlow(command.inlineFlow, env);
          if (problem || command.flowId)
            return err(makeError('INVALID_COMMAND_PAYLOAD', problem ?? '请只选择一种流程来源'));
        }
        const ackRes = await mb.enqueueCommand(
          routed.command as never,
          async (cmd) => this.preprocessPlanCommand(mb.getState(), cmd as PlanCommand),
          options,
        );
        if (
          !ackRes.ok &&
          ackRes.error.code === 'INVALID_STATE_TRANSITION' &&
          command.type === 'plan.material_draft_resolve' &&
          command.action === 'confirm' &&
          this.ports.planCanvasSidecar
        ) {
          const digestInput = canonicalMaterialConfirmDigestInput(command.planId, command);
          if (
            this.ports.planCanvasSidecar.isMatchingConfirmReceipt(
              command.planId,
              command.batchId,
              digestInput,
            )
          ) {
            const events = await this.ports.eventStore.read(routed.streamId, 0);
            const resolvedEv = events.find(
              (ev) =>
                ev.type === 'plan.material_draft_resolved' &&
                (ev.payload as { readonly batchId?: string; readonly result?: { readonly kind?: string } })
                  ?.batchId === command.batchId &&
                (ev.payload as { readonly result?: { readonly kind?: string } })?.result?.kind ===
                  'confirmed',
            );
            if (resolvedEv) {
              return ok({
                streamId: routed.streamId,
                fromSeq: resolvedEv.seq,
                toSeq: resolvedEv.seq,
              });
            }
          }
        }
        if (ackRes.ok && routed.command.type === 'assistant.reset') {
          const pendingReset = this.assistantResetPromises.get(routed.command.planId);
          if (pendingReset) {
            await pendingReset;
          }
        }
        return ackRes;
      }
      case 'locks':
        return err(makeError('INVALID_COMMAND_PAYLOAD', 'locks stream does not accept client commands'));
    }
  }

  busyPlanNodes(plan: PlanState) {
    const busy = new Set(this.heldPlanLockNodes(plan));
    for (const node of plan.nodes) {
      const workId =
        node.kind === 'work' ? node.workId : node.kind === 'join' ? node.integrateWorkId : undefined;
      const work = workId && this.getWork(workId);
      if (work && (work.status === 'running' || work.status === 'awaiting_approval')) busy.add(node.id);
      const runId = node.kind === 'run' ? node.runId : node.mergeResolveRunId;
      const run = runId && this.getRun(runId);
      if (run && run.status !== 'idle' && run.status !== 'closed') busy.add(node.id);
      if (node.well) {
        const cap = this.getRun(node.well.captain);
        if (cap && cap.status !== 'idle' && cap.status !== 'closed') busy.add(node.id);
        for (const t of node.well.tasks) {
          const tw = t.workId && this.getWork(t.workId);
          if (
            tw &&
            (tw.status === 'running' || (tw.status === 'awaiting_approval' && node.well.phase !== 'paused'))
          )
            busy.add(node.id);
          const tr = t.runId && this.getRun(t.runId);
          if (tr && tr.status !== 'idle' && tr.status !== 'closed') busy.add(node.id);
        }
      }
    }
    return [...busy];
  }

  heldPlanLockNodes(plan: PlanState) {
    const holders = new Set(
      Object.values(this.lockState.buckets).flatMap((bucket) =>
        bucket.holders.map((holder) => holder.ownerKey),
      ),
    );
    return plan.nodes
      .filter(
        (n) =>
          n.kind === 'lock_acquire' &&
          holders.has(ownerKeyOf({ kind: 'plan_node', planId: plan.id, planNodeId: n.id })),
      )
      .map((n) => n.id);
  }
  private readonly repairLocks = new Map<
    PlanRecovery['id'],
    {
      owner: LockOwner;
      abort: AbortController;
      users: Set<Promise<void>>;
      nodeIds: readonly PlanNodeId[];
      generation?: number;
    }
  >();
  private trackRepairUser(
    link: { readonly planId?: PlanId; readonly planNodeId?: PlanNodeId },
    execute: () => Promise<void>,
    isTurn = false,
  ): Promise<void> {
    const { planId, planNodeId } = link;
    if (!planId || !planNodeId) return execute();
    const state = this.getPlan(planId);
    const draft = state?.nodes.find((n) => n.id === planNodeId);
    if (!draft?.repairId) return execute();
    const recovery =
      state?.recoveries?.find((r) => r.phase.status === 'running' && r.phase.nodeIds.includes(planNodeId)) ??
      state?.recoveries?.find((r) => r.confirmedRepairId === draft.repairId);
    if (!recovery) return execute();
    const handle = this.repairLocks.get(recovery.id);
    if (!handle || handle.abort.signal.aborted || recovery.phase.status !== 'running') {
      if (!isTurn) return Promise.resolve();
      // Once the repair is over its node is an ordinary conversation again. While it is still
      // stopping, a turn must end visibly instead of showing as running forever.
      if (!handle && !['waiting_lock', 'running'].includes(recovery.phase.status)) return execute();
      return Promise.reject(new Error('自动修复正在停止或等待资源锁，请稍后重试'));
    }
    const user = execute().finally(() => handle.users.delete(user));
    handle.users.add(user);
    return user;
  }
  private releaseRepairLock(id: PlanRecovery['id'], abort: AbortController) {
    const handle = this.repairLocks.get(id);
    if (!handle || handle.abort !== abort) return;
    this.repairLocks.delete(id);
    const bucket = asLockBucketId('res:global:auto-recovery');
    const holder = this.lockState.buckets[bucket]?.holders.find(
      (h) => h.ownerKey === ownerKeyOf(handle.owner),
    );
    if (handle.generation !== undefined)
      this.dispatchLockSignal({
        type: 'lock.release',
        owner: handle.owner,
        bucket,
        expectedGeneration: handle.generation,
      });
    else if (!holder) this.dispatchLockSignal({ type: 'lock.cancel', owner: handle.owner });
    else if (holder.generation !== undefined) {
      // A queue grant may have raced cancellation before the acquisition continuation captured its token.
      this.dispatchLockSignal({
        type: 'lock.release',
        owner: handle.owner,
        bucket,
        expectedGeneration: holder.generation,
      });
    }
  }
  private async applyRecovery(plan: PlanState, r: PlanRecovery) {
    const mb = this.getOrCreatePlanMailbox(plan.id);
    const phase = r.phase;
    if (phase.status !== 'waiting_lock' && phase.status !== 'running') {
      const lock = this.repairLocks.get(r.id);
      if (lock) {
        lock.abort.abort();
        if (phase.status === 'cancelled' || phase.status === 'paused')
          this.stopRecoveryUsers(plan, lock.nodeIds);
        // Terminal status may be persisted before the driver or landing operation exits.
        if (lock.users.size) await Promise.allSettled([...lock.users]);
        this.releaseRepairLock(r.id, lock.abort);
      }
    }
    if (phase.status === 'planning') {
      const source = r.failures[0]!;
      if (plan.branchAssist === 'off') throw new Error('请先启用分支协助，或手动处理此次失败');
      if (this.repairLocks.has(r.id)) throw new Error('本次修复正在执行');
      const failures = await Promise.all(
        r.failures.map(async (f) => {
          const node = plan.nodes.find((n) => n.id === f.nodeId)!;
          const lease = await this.verifiedFailureSource(plan, node);
          return {
            节点: node.id,
            标题: node.title,
            失败: failedAttempt(plan, node),
            目录: lease?.mount?.effectiveCwd,
            来源: lease?.branchName,
            目标: lease?.targetBranch,
            产物: node.artifactRefs,
          };
        }),
      );
      const successful = plan.nodes
        .filter((n) => r.successfulNodeIds.includes(n.id))
        .map((n) => ({ 节点: n.id, 标题: n.title, 摘要: n.deliverySummary, 产物: n.artifactRefs }));
      const text =
        '请使用原失败节点作为首个任务的父节点，后续任务引用前一项。请按清单顺序为每个不同工作目录生成一个串行任务草稿，复用成功成果。独立工作树按原来源绑定，统一验证采用首个集成现场，缺少现场请请求人工确认。' +
        JSON.stringify({
          失败清单: failures,
          成功成果: successful,
          可用修复锁: this.recoveryLock()?.id ?? null,
        });
      const result = await mb.enqueueCommand(
        {
          type: 'assistant.chat',
          planId: plan.id,
          anchorNodeId: source.nodeId,
          text,
          planningContext: {
            kind: 'failure_repair',
            failedNodeId: source.nodeId,
            failedAttemptId: source.attemptId,
            recoveryId: r.id,
          },
        },
        async (cmd) => {
          const current = mb.getState();
          if (!current.recoveries?.some((x) => x.id === r.id && x.phase.status === 'planning'))
            return err(makeError('INVALID_STATE_TRANSITION', '本次恢复已停止'));
          return this.preprocessPlanCommand(current, cmd);
        },
      );
      if (!result.ok) throw new Error(result.error.message);
    }
    if (phase.status !== 'waiting_lock') return;
    if (!phase.nodeIds.length) throw new Error('修复草稿为空');
    const rule = this.recoveryLock();
    const owner: LockOwner = { kind: 'plan_node', planId: plan.id, planNodeId: phase.nodeIds[0]! };
    const abort = new AbortController();
    this.repairLocks.set(r.id, { owner, abort, users: new Set(), nodeIds: phase.nodeIds });
    try {
      if (rule) {
        const result = await this.acquireLocksSequentially(
          owner,
          [
            {
              id: rule.id,
              bucket: asLockBucketId(`res:global:${rule.id}`),
              scope: 'global',
              capacity: rule.capacity ?? 1,
            },
          ],
          { signal: abort.signal },
        );
        if (!result.ok) throw new Error(`全局修复锁申请失败：${result.reason}`);
      }
      if (abort.signal.aborted) return;
      if (rule) {
        const token = this.lockState.buckets[asLockBucketId('res:global:auto-recovery')]?.holders.find(
          (h) => h.ownerKey === ownerKeyOf(owner),
        )?.generation;
        const handle = this.repairLocks.get(r.id);
        if (token === undefined || handle?.abort !== abort) throw new Error('修复锁持有方已变化');
        handle.generation = token;
      }
      const current = mb.getState();
      for (const source of r.failures) {
        const node = current.nodes.find((n) => n.id === source.nodeId);
        if (!node) throw new Error('原失败节点已移除');
        await this.verifiedFailureSource(current, node);
      }
      if (!abort.signal.aborted)
        await mb.enqueueSignal({ type: 'recovery.result', id: r.id, result: 'granted' });
    } finally {
      if (
        this.repairLocks.get(r.id)?.abort === abort &&
        !mb.getState().recoveries?.some((x) => x.id === r.id && x.phase.status === 'running')
      ) {
        if (!abort.signal.aborted) this.releaseRepairLock(r.id, abort);
      }
    }
  }
  private stopRecoveryUsers(plan: PlanState, nodeIds: readonly PlanNodeId[]) {
    for (const node of plan.nodes) {
      if (!nodeIds.includes(node.id) || node.draft || node.status !== 'running') continue;
      if (node.kind === 'work' && node.workId) this.stopRevokedWork(node.workId);
      if (node.kind === 'run' && node.runId) {
        const turnId = this.getRun(node.runId)?.activeTurnId;
        if (turnId) this.abortControllers.get(turnId)?.abort();
      }
    }
  }
  private inheritedPlanBuckets(plan: PlanState, nodeId: PlanNodeId): readonly LockBucketId[] {
    const upstream = collectUpstreamHeldLockBuckets(plan, nodeId);
    const running = plan.recoveries?.find(
      (r) => r.phase.status === 'running' && r.phase.nodeIds.includes(nodeId),
    );
    const owner = running && this.repairLocks.get(running.id)?.owner;
    const bucket = asLockBucketId('res:global:auto-recovery');
    if (!owner || !this.isLockHeldBy(bucket, ownerKeyOf(owner))) return [...upstream];
    return [...upstream, bucket];
  }
  private recoveryStopped(planId: PlanId, nodeId: PlanNodeId) {
    return [...this.repairLocks.values()].some(
      (h) =>
        h.owner.kind === 'plan_node' &&
        h.owner.planId === planId &&
        h.nodeIds.includes(nodeId) &&
        h.abort.signal.aborted,
    );
  }
  private recoveryLock() {
    return this.ports.compileEnv
      .getGlobalResourceLocks?.()
      .find((rule) => rule.id === 'auto-recovery' && rule.enabled !== false);
  }
  private async verifiedFailureSource(plan: PlanState, node: PlanState['nodes'][number]) {
    const lease = this.failureLease(plan, node.id);
    if (
      (node.failedLeaseId || node.kind === 'branch_merge' || ('leaseId' in node && node.leaseId)) &&
      (!lease?.mount?.effectiveCwd || !['conflict', 'mounted', 'blocked'].includes(lease.status))
    )
      throw new Error('原失败来源已失效');
    return this.verifyFailureMount(lease);
  }
  async editGraph(
    planId: PlanId,
    workspaceId: import('@nan-studio/protocol').WorkspaceId,
    changes: readonly import('@nan-studio/protocol').GraphChange[],
    options: import('./ports/index.js').DispatchOptions & { expectedSeq: number },
    resolveFlow: (id: string, etag: string) => FlowDocument | undefined,
    inspect: (plan: PlanState, events: readonly AnyEnvelope[]) => void,
  ) {
    const mailbox = this.getOrCreatePlanMailbox(planId);
    const batch = new GraphBatch(changes, workspaceId, resolveFlow);
    return mailbox.enqueueBatch(
      changes.length,
      async (index, state, events) => {
        const cmd = batch.prepare(index, state, events);
        if (!cmd.ok) return cmd;
        return this.preprocessPlanCommand(state, cmd.value);
      },
      options,
      inspect,
    );
  }

  private async preprocessPlanCommand(
    state: PlanState,
    cmd: PlanCommand,
  ): Promise<Result<PlanCommandInput, StudioError>> {
    if (cmd.type === 'plan.close' && cmd.status !== 'cancelled') {
      if (cmd.status !== undefined && cmd.status !== 'done')
        return err(makeError('INVALID_COMMAND_PAYLOAD', '无效的规划状态'));
      return ok({ ...cmd, leases: this.listLeases(), runs: this.collectRunsForPlan(state) });
    }
    if (cmd.type === 'plan.branch_confirm' && this.ports.planCanvasSidecar) {
      const ids = cmd.planNodeIds;
      const targets = state.nodes.filter(
        (n) => n.draft && (!ids || ids.includes(n.id)) && n.sourceRefs?.materialIds.length && !n.inputReceipt,
      );
      if (targets.length) {
        const side = this.ports.planCanvasSidecar.readWithRevision(state.id);
        if (!side.ok) return side;
        const existing = new Set(side.value.state.materials.map((m) => m.id));
        for (const target of targets) {
          if (target.sourceRefs?.materialIds.some((id) => !existing.has(id)))
            return err(
              makeError(
                'INVALID_STATE_TRANSITION',
                '「' + target.title + '」的引用素材已移除，请恢复素材或重新选择',
              ),
            );
        }
      }
    }
    if (cmd.type === 'plan.branch_add' || cmd.type === 'plan.branch_patch') {
      if (cmd.type === 'plan.branch_add' && cmd.subPlan !== undefined)
        return err(makeError('INVALID_COMMAND_PAYLOAD', '请指定流程标识，由服务端解析固定子规划'));
      const { templateSnapshot: _untrusted, ...clean } = cmd;
      cmd =
        clean.sourceRefs &&
        (clean.sourceRefs.nodeIds === undefined || clean.sourceRefs.materialIds === undefined)
          ? {
              ...clean,
              sourceRefs: {
                ...clean.sourceRefs,
                nodeIds: clean.sourceRefs.nodeIds ?? [],
                materialIds: clean.sourceRefs.materialIds ?? [],
              },
            }
          : clean;
    }
    if (
      (cmd.type === 'plan.branch_add' || cmd.type === 'plan.branch_patch' || cmd.type === 'assistant.chat') &&
      cmd.sourceRefs !== undefined
    ) {
      const patchId =
        cmd.type === 'plan.branch_patch'
          ? cmd.planNodeId
          : cmd.type === 'plan.branch_add'
            ? cmd.repeatOf
            : undefined;
      const previous = state.nodes.find((n) => n.id === patchId);
      if (
        !isPlanNodeSourceRefsValid(cmd.sourceRefs) ||
        (previous && cmd.sourceRefs.nodeIds.includes(previous.id))
      )
        return err(makeError('INVALID_COMMAND_PAYLOAD', '引用必须指向其他有效节点和素材'));
      try {
        const sourceRefs = await freezeSources(state, cmd.sourceRefs, this.ports, previous?.sourceRefs);
        cmd = { ...cmd, sourceRefs };
      } catch (cause) {
        return err(
          makeError('INVALID_COMMAND_PAYLOAD', cause instanceof Error ? cause.message : '素材未就绪'),
        );
      }
    }
    if (cmd.type === 'plan.branch_add' && cmd.plannerInput?.kind === 'conversation') {
      const ref = cmd.plannerInput;
      const node = state.nodes.find((n) => n.id === ref.sourceNodeId);
      if (!node) return err(makeError('PLAN_NODE_NOT_FOUND', '来源对话已不存在，请重新选择'));
      const run = node.kind === 'run' && node.runId ? this.getRun(node.runId) : undefined;
      const reply = run && selectLatestCompletedReply(run.turns);
      if (!run || !reply || reply.turnId !== ref.turnId)
        return err(makeError('INVALID_STATE_TRANSITION', '对话结论已变化，请重新确认引用'));
      const body = await this.recoverDelivery(reply.preview, run.id, reply.turnId, true);
      if (!body?.trim())
        return err(makeError('INVALID_STATE_TRANSITION', '无法恢复完整回复，请重新确认引用'));
      return ok({ ...cmd, [resolvedPlannerReply]: body });
    }
    if (cmd.type === 'plan.repair_confirm') {
      const draft = state.repairs?.find((p) => p.id === cmd.repairId);
      if (draft?.recoveryId) {
        for (const f of draft.failures ?? []) {
          const node = state.nodes.find((n) => n.id === f.nodeId);
          if (!node) return err(makeError('RECOVERY_SOURCE_STALE', '原失败节点已删除'));
          try {
            await this.verifiedFailureSource(state, node);
          } catch (cause) {
            return err(makeError('INVALID_STATE_TRANSITION', String(cause)));
          }
        }
      }
    }
    if (cmd.type === 'assistant.chat') {
      const active = state.recoveries?.find(
        (r) =>
          r.failures.some((f) => f.nodeId === cmd.anchorNodeId) &&
          ['planning', 'waiting_lock', 'running', 'awaiting_confirmation'].includes(r.phase.status),
      );
      if (
        active &&
        (cmd.planningContext?.kind !== 'failure_repair' || cmd.planningContext.recoveryId !== active.id)
      )
        return err(makeError('RECOVERY_ALREADY_ACTIVE', '该节点正在修复，请先取消或放弃本轮修复'));
    }
    if (cmd.type === 'plan.completed_node_delete')
      return ok({ ...cmd, busyNodeIds: this.busyPlanNodes(state) });
    if (cmd.type === 'plan.subgraph_redraft')
      return ok({ ...cmd, heldLockNodeIds: this.heldPlanLockNodes(state) });
    if (
      cmd.type === 'plan.branch_add' &&
      cmd.workspaceId &&
      cmd.kind === 'branch_merge' &&
      state.scope.kind === 'workspace' &&
      cmd.workspaceId !== state.scope.workspaceId
    )
      return err(makeError('FORBIDDEN', '请在当前规划的工作区合回'));
    if (cmd.type === 'plan.set_settings' || cmd.type === 'plan.set_isolation') {
      const wsId =
        state.scope.kind === 'workspace'
          ? state.scope.workspaceId
          : (state.defaultWorkspaceId ?? this.ports.compileEnv.getDefaultWorkspaceId());
      const ws = wsId ? this.ports.compileEnv.getWorkspace(wsId) : undefined;
      const direct = ws?.isolation === 'serial' || ws?.isolation === 'direct';
      if (cmd.type === 'plan.set_isolation')
        return ok(direct ? { ...cmd, isolation: 'direct', workspaceSupportsWorktree: false } : cmd);
      const switched = cmd.workTypeId !== undefined && cmd.workTypeId !== state.workTypeId;
      if (direct || switched)
        return ok({
          ...cmd,
          settings: {
            ...cmd.settings,
            isolation: direct ? 'direct' : (cmd.settings.isolation ?? state.canvasIsolation),
            ...(switched ? { recovery: state.settings.recovery ?? DEFAULT_RECOVERY_POLICY } : {}),
          },
        });
    }
    if (cmd.type === 'plan.create' || cmd.type === 'plan.claim_handoff') {
      const wsId =
        cmd.type === 'plan.claim_handoff'
          ? (cmd.workspaceId ?? this.ports.compileEnv.getDefaultWorkspaceId())
          : cmd.scope.kind === 'workspace'
            ? cmd.scope.workspaceId
            : (cmd.defaultWorkspaceId ?? this.ports.compileEnv.getDefaultWorkspaceId());
      const ws = wsId ? this.ports.compileEnv.getWorkspace(wsId) : undefined;
      const direct = ws?.isolation === 'serial' || ws?.isolation === 'direct';
      const defaults = {
        ...(ws?.canvas?.maxConcurrentWorks ? { maxConcurrentWorks: ws.canvas.maxConcurrentWorks } : {}),
        ...(ws?.canvas?.maxRelayRounds ? { maxRelayRounds: ws.canvas.maxRelayRounds } : {}),
        ...(direct ? { isolation: 'direct' as const } : {}),
      };
      if (cmd.type === 'plan.claim_handoff') return ok({ ...cmd, workspaceDefaults: defaults });
      return ok({
        ...cmd,
        ...(direct ? { canvasIsolation: 'direct' as const } : {}),
        settings: { ...defaults, ...cmd.settings, ...(direct ? { isolation: 'direct' as const } : {}) },
      });
    }
    if (cmd.type === 'assistant.chat') {
      const anchor = state.nodes.find((n) => n.id === cmd.anchorNodeId);
      const planning = cmd.planningContext;
      if (
        planning?.kind === 'failure_repair' &&
        (!anchor ||
          anchor.id !== planning.failedNodeId ||
          (anchor.status !== 'failed' && anchor.mergeStatus !== 'conflict') ||
          failedAttempt(state, anchor).attemptId !== planning.failedAttemptId)
      )
        return err(makeError('INVALID_STATE_TRANSITION', '失败记录已发生变化，请重新规划'));
      if (cmd.sourceRefs !== undefined && !isPlanNodeSourceRefsValid(cmd.sourceRefs)) {
        return err(makeError('INVALID_COMMAND_PAYLOAD', '来源引用格式无效'));
      }
      for (const nid of cmd.sourceRefs?.nodeIds ?? []) {
        if (!state.nodes.some((n) => n.id === nid)) {
          return err(makeError('PLAN_NODE_NOT_FOUND', `来源节点 "${nid}" 不存在`));
        }
      }
      const { sourceRefs, scopeRunId } = resolveAssistantChatSelection(state, cmd);
      const pending = state.pendingMaterialDrafts?.find((batch) => batch.scopeRunId === scopeRunId);
      const materialIds = (sourceRefs ?? pending?.sourceRefs)?.materialIds ?? [];
      const sourceMaterials: AssistantSourceMaterialItem[] = [];
      if (this.ports.planCanvasSidecar && materialIds.length > 0) {
        const sidecarRes = this.ports.planCanvasSidecar.readWithRevision(state.id);
        if (!sidecarRes.ok) return sidecarRes;
        const materials = new Map(
          sidecarRes.value.state.materials.map((material) => [material.id, material]),
        );
        const fitBudget = deliveryBudget(this.ports.blobStore, 0, INLINE_MATERIAL_CHARS);
        for (const id of materialIds) {
          const material = materials.get(id);
          if (!material) {
            if (!cmd.sourceRefs) continue;
            return err(makeError('INVALID_COMMAND_PAYLOAD', `来源素材 "${id}" 不属于当前规划或已被移除`));
          }
          try {
            const body = await this.extractMaterialTextForAssistant(material);
            if (!body.ok) return body;
            sourceMaterials.push({
              id,
              title: material.title,
              kind: material.snapshot.kind,
              text: await fitBudget(body.value),
            });
          } catch {
            return err(makeError('STORE_UNAVAILABLE', `无法读取或保存素材「${material.title}」的正文快照`));
          }
        }
      }
      if (
        anchor &&
        (anchor.status === 'failed' || anchor.mergeStatus === 'conflict') &&
        (planning?.kind === 'failure_repair' || (!planning && anchor.kind !== 'planner'))
      ) {
        const info = failedAttempt(state, anchor);
        const lease = this.failureLease(state, anchor.id);
        if (
          (anchor.failedLeaseId ||
            anchor.kind === 'branch_merge' ||
            ('leaseId' in anchor && anchor.leaseId)) &&
          (!lease?.mount?.effectiveCwd || !['conflict', 'mounted', 'blocked'].includes(lease.status))
        )
          return err(makeError('INVALID_STATE_TRANSITION', '本次失败的来源分支已失效，无法继续规划'));
        if (lease) {
          try {
            await this.verifyFailureMount(lease);
          } catch (cause) {
            return err(makeError('INVALID_STATE_TRANSITION', String(cause)));
          }
        }
        return ok({
          ...cmd,
          planningContext: {
            kind: 'failure_repair',
            failedNodeId: anchor.id,
            failedAttemptId: info.attemptId,
            ...(planning?.kind === 'failure_repair' && planning.recoveryId
              ? { recoveryId: planning.recoveryId }
              : {}),
          },
          sourceMaterials,
        });
      }
      return ok({ ...cmd, sourceMaterials });
    }

    if (cmd.type === 'plan.material_draft_resolve' && cmd.action === 'confirm') {
      const valRes = validateResolveMaterialDraftCommand(state, cmd);
      if (!valRes.ok) return valRes;
      if (this.ports.planCanvasSidecar) {
        const { batch, resolvedItems } = valRes.value;
        const commitRes = this.ports.planCanvasSidecar.commitMaterialBatch({
          planId: state.id,
          batchId: batch.batchId,
          expectedRevision: cmd.expectedSidecarRevision,
          requestDigestInput: canonicalMaterialConfirmDigestInput(state.id, cmd),
          sourceRefs: batch.sourceRefs,
          ...(batch.anchorNodeId !== undefined ? { anchorNodeId: batch.anchorNodeId } : {}),
          createdAtMs: this.ports.clock.nowMs(),
          items: resolvedItems.map((it) => ({
            draftId: it.draft.draftId,
            materialId: it.materialId,
            title: it.title,
            text: it.draft.text,
            rect: it.rect,
          })),
        });
        if (!commitRes.ok) return commitRes;
      }
    }
    if (
      (cmd.type === 'plan.branch_patch' && !!(cmd.flowId || cmd.inlineFlow)) ||
      (cmd.type === 'plan.branch_add' && cmd.kind === 'work')
    ) {
      const env = this.ports.compileEnv.getCompileEnv(
        cmd.workspaceId ??
          (state.scope.kind === 'workspace' ? state.scope.workspaceId : state.defaultWorkspaceId),
      );
      const flow =
        cmd.inlineFlow ??
        (cmd.flowId ? (env.templates?.[cmd.flowId] as FlowDocument | undefined) : undefined);
      let resolved = cmd;
      if (flow && !cmd.inlineFlow) {
        if (
          ![1, 2].includes(flow.schemaVersion ?? 1) ||
          !['canvas', 'lite', 'blueprint'].includes(flow.profile ?? 'lite')
        )
          return err(makeError('INVALID_COMMAND_PAYLOAD', '子规划版本不支持，请先升级'));
        const problem = validateFlowInput(flow, cmd.flowInput);
        if (problem && (cmd.flowInput || (cmd.type === 'plan.branch_add' && cmd.draft === false)))
          return err(makeError('INVALID_COMMAND_PAYLOAD', problem));
        if (!flow.subPlan) resolved = { ...cmd, templateSnapshot: flow };
      }
      const relayChain = cmd.relay === undefined ? flowRelays(flow) : [];
      if (flow?.subPlan) {
        if (cmd.type !== 'plan.branch_add')
          return err(makeError('INVALID_COMMAND_PAYLOAD', '请从画布新增子规划节点'));
        const goal = cmd.goal?.trim() || cmd.title;
        try {
          return ok({
            ...cmd,
            kind: 'planner' as const,
            goal,
            subPlan: snapshotSubPlan(flow, goal, env.templates ?? {}, [], cmd.flowInput),
            ...(relayChain.length ? { relayChain } : {}),
          });
        } catch (e) {
          return err(makeError('INVALID_COMMAND_PAYLOAD', String(e)));
        }
      }
      if (relayChain.length) return ok({ ...resolved, relayChain });
      return ok(resolved);
    }
    return ok(cmd);
  }

  private async extractMaterialTextForAssistant(
    mat: CanvasMaterialNode,
  ): Promise<Result<string, StudioError>> {
    const snap = mat.snapshot;
    const body = resolveCanvasMaterialBody(snap);
    if (body?.kind === 'inline') return ok(body.text);
    if (body?.kind === 'blob') {
      const bytes = await this.ports.blobStore.get(body.ref.sha256);
      if (!bytes) return err(makeError('BLOB_NOT_FOUND', `找不到素材「${mat.title}」的完整正文`));
      if (bytes.byteLength !== body.ref.size) {
        return err(makeError('STORE_UNAVAILABLE', `素材「${mat.title}」的完整正文大小不符`));
      }
      return ok(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
    }
    switch (snap.kind) {
      case 'text':
      case 'turn':
        return err(makeError('INVALID_COMMAND_PAYLOAD', '素材正文不可用'));
      case 'artifact':
        return ok(
          snap.text ??
            `[产物] ${mat.source.kind === 'artifact' ? (mat.source.path ?? mat.source.sha256) : mat.title}`,
        );
      case 'diff':
        return ok(
          snap.patch ??
            snap.files.map((f) => `${f.status}: ${f.path} (+${f.insertions}/-${f.deletions})`).join('\n'),
        );
      case 'files':
      case 'image':
        return ok(snap.items.map((item) => item.name ?? item.blob.sha256).join(', '));
    }
  }

  private findPlanIdForWork(workId: WorkId): PlanId | undefined {
    const linked = this.planWorkLinks.get(workId)?.planId;
    if (linked) return linked;
    for (const [cid, mb] of this.planMailboxes.entries()) {
      const st = mb.getState();
      if (st.lastSeq === 0) continue;
      if (
        st.workIds.includes(workId) ||
        st.nodes.some(
          (n) =>
            (n.kind === 'work' && n.workId === workId) || (n.kind === 'join' && n.integrateWorkId === workId),
        )
      ) {
        return cid;
      }
    }
    return undefined;
  }

  private findActivePlanLease(planId: PlanId, workspaceId?: WorkspaceId): LeaseState | undefined {
    for (const mb of this.leaseMailboxes.values()) {
      const st = mb.getState();
      if (st.lastSeq === 0 || st.status === 'released') continue;
      if (st.owner.kind === 'plan' && st.owner.planId === planId && !this.planNodeLeaseLinks.has(st.id)) {
        if (!workspaceId || st.workspaceId === workspaceId) {
          return st;
        }
      }
    }
    return undefined;
  }

  private async ensureParentPlanLeaseMounted(
    planId: PlanId,
    workspaceId: WorkspaceId,
  ): Promise<LeaseState | undefined> {
    const existing = this.findActivePlanLease(planId, workspaceId);
    if (existing?.status === 'mounted') return existing;
    if (!this.ports.workspaceOps) return existing;

    const wsCfg = this.ports.compileEnv.getWorkspace(workspaceId);
    const rawIso = (wsCfg as { readonly isolation?: unknown } | undefined)?.isolation;
    const supportsWorktree =
      rawIso === 'worktree' ||
      (typeof rawIso === 'object' &&
        rawIso !== null &&
        (rawIso as { readonly mode?: unknown }).mode === 'worktree');
    if (!supportsWorktree) return existing;

    const lockKey = `${planId}:${workspaceId}`;
    const inflight = this.planLeaseMountPromises.get(lockKey);
    if (inflight) return inflight;

    const promise = (async (): Promise<LeaseState | undefined> => {
      const curExisting = this.findActivePlanLease(planId, workspaceId);
      if (curExisting?.status === 'mounted') return curExisting;
      if (curExisting && (curExisting.status === 'waiting_slot' || curExisting.status === 'mounting')) {
        const waited = await new Promise<LeaseState>((resolve) => {
          this.leaseLandWaiters.set(curExisting.id, resolve);
        });
        return waited.status === 'mounted' ? waited : undefined;
      }

      const leaseId = this.ports.ids.next('lease');
      const settled = new Promise<LeaseState>((resolve) => {
        this.leaseLandWaiters.set(leaseId, resolve);
      });
      const mountRes = await this.dispatch({
        type: 'lease.mount',
        leaseId,
        owner: { kind: 'plan', planId },
        workspaceId,
        strategy: 'worktree',
      });
      if (!mountRes.ok) {
        this.leaseLandWaiters.delete(leaseId);
        return this.findActivePlanLease(planId, workspaceId);
      }
      const afterDispatch = this.leaseMailboxes.get(leaseId)?.getState();
      if (afterDispatch && afterDispatch.status !== 'waiting_slot' && afterDispatch.status !== 'mounting') {
        this.leaseLandWaiters.delete(leaseId);
        return afterDispatch.status === 'mounted' ? afterDispatch : undefined;
      }
      const finalLease = await settled;
      return finalLease.status === 'mounted' ? finalLease : undefined;
    })().finally(() => {
      this.planLeaseMountPromises.delete(lockKey);
    });

    this.planLeaseMountPromises.set(lockKey, promise);
    return promise;
  }

  private async validateTargetBranchExists(
    workspaceId: WorkspaceId,
    branchName: string,
  ): Promise<Result<void, StudioError>> {
    const ops = this.ports.workspaceOps;
    if (!ops?.listBranches) return ok(undefined);
    const res = await ops.listBranches(workspaceId);
    if (!res.ok) return ok(undefined);
    if (res.value.branches.length === 0) return ok(undefined);
    const exists = res.value.branches.some((b) => b.name === branchName);
    if (!exists) {
      return err(makeError('INVALID_COMMAND_PAYLOAD', `目标分支 "${branchName}" 在当前仓库中不存在`));
    }
    return ok(undefined);
  }

  private async preprocessLeaseCommand(
    state: LeaseState,
    cmd: LeaseCommand,
  ): Promise<Result<LeaseCommand, StudioError>> {
    if (cmd.type === 'lease.mount') {
      const requestedTarget = cmd.targetBranch?.trim() || undefined;
      if (cmd.owner.kind === 'plan') {
        const isExplicitForkLease = Boolean(cmd.leaseId && this.planNodeLeaseLinks.has(cmd.leaseId));
        if (cmd.parent) {
          const parentLease = this.leaseMailboxes.get(cmd.parent.leaseId)?.getState();
          if (parentLease?.status !== 'mounted') {
            return err(makeError('INVALID_STATE_TRANSITION', '父分支尚未准备就绪，请稍后再试'));
          }
          const parentBranch =
            parentLease.branchName ?? parentLease.mount?.repos[0]?.branch ?? cmd.parent.branch;
          return ok({
            ...cmd,
            parentBranch,
            targetBranch: parentBranch,
            targetBranchLocked: true,
          });
        }
        if (!isExplicitForkLease) {
          const existing = this.findActivePlanLease(cmd.owner.planId, cmd.workspaceId);
          if (existing) {
            return err(makeError('LEASE_ALREADY_EXISTS', '该规划图已拉取工作分支，请勿重复拉取'));
          }
        }
        if (requestedTarget) {
          const v = await this.validateTargetBranchExists(cmd.workspaceId, requestedTarget);
          if (!v.ok) return v;
        }
        return ok({
          ...cmd,
          ...(requestedTarget ? { targetBranch: requestedTarget } : {}),
          targetBranchLocked: false,
        });
      }

      if (cmd.owner.kind === 'work') {
        const parentPlanId = this.findPlanIdForWork(cmd.owner.workId);
        const parentPlanLease = parentPlanId
          ? this.findActivePlanLease(parentPlanId, cmd.workspaceId)
          : undefined;

        if (parentPlanLease) {
          if (parentPlanLease.status !== 'mounted') {
            return err(makeError('INVALID_STATE_TRANSITION', '父规划图工作分支尚未准备就绪，请稍后再试'));
          }
          const parentBranch = parentPlanLease.branchName ?? parentPlanLease.mount?.repos[0]?.branch;
          if (!parentBranch) {
            return err(makeError('INVALID_STATE_TRANSITION', '父规划图工作分支信息不完整'));
          }
          if (requestedTarget && requestedTarget !== parentBranch) {
            return err(
              makeError(
                'TARGET_BRANCH_LOCKED',
                `该子规划隶属于已拉取分支的规划图，目标分支锁定为父规划图分支 "${parentBranch}"，禁止越级修改目标分支`,
              ),
            );
          }
          return ok({
            ...cmd,
            parent: cmd.parent ?? {
              leaseId: parentPlanLease.id,
              forkId: asNodeId('plan'),
              branch: parentBranch,
            },
            parentBranch,
            targetBranch: parentBranch,
            targetBranchLocked: true,
          });
        }
      }

      if (requestedTarget) {
        const v = await this.validateTargetBranchExists(cmd.workspaceId, requestedTarget);
        if (!v.ok) return v;
      }
      return ok({
        ...cmd,
        ...(requestedTarget ? { targetBranch: requestedTarget } : {}),
        targetBranchLocked: cmd.targetBranchLocked ?? Boolean(cmd.parent),
      });
    }

    if (cmd.type === 'lease.set_target_branch') {
      if (state.lastSeq === 0) return ok(cmd);
      if (state.targetBranchLocked) {
        const lockedTo = state.parentBranch ?? state.targetBranch ?? '';
        return err(
          makeError(
            'TARGET_BRANCH_LOCKED',
            `目标分支已锁定为父规划图分支 "${lockedTo}"，子子规划禁止修改目标分支`,
          ),
        );
      }
      if (state.owner.kind === 'work') {
        const parentPlanId = this.findPlanIdForWork(state.owner.workId);
        const parentPlanLease = parentPlanId
          ? this.findActivePlanLease(parentPlanId, state.workspaceId)
          : undefined;
        if (parentPlanLease) {
          const parentBranch =
            parentPlanLease.branchName ?? parentPlanLease.mount?.repos[0]?.branch ?? state.targetBranch ?? '';
          return err(
            makeError(
              'TARGET_BRANCH_LOCKED',
              `目标分支已锁定为父规划图分支 "${parentBranch}"，子子规划禁止修改目标分支`,
            ),
          );
        }
      }
      const nextTarget = cmd.targetBranch.trim();
      if (!nextTarget) {
        return err(makeError('INVALID_COMMAND_PAYLOAD', '目标分支名称不能为空'));
      }
      if (nextTarget === state.branchName) {
        return err(makeError('INVALID_COMMAND_PAYLOAD', '目标分支不能与当前工作分支相同'));
      }
      const v = await this.validateTargetBranchExists(state.workspaceId, nextTarget);
      if (!v.ok) return v;
      return ok({ ...cmd, targetBranch: nextTarget });
    }

    if (cmd.type === 'lease.land' || cmd.type === 'lease.continue_landing') {
      if (state.lastSeq > 0 && state.owner.kind === 'plan') {
        const planId = state.owner.planId;
        for (const lmb of this.leaseMailboxes.values()) {
          const lst = lmb.getState();
          if (lst.lastSeq === 0 || lst.status === 'released') continue;
          if (lst.parent?.leaseId === state.id) {
            return err(
              makeError(
                'ISOLATION_SWITCH_BLOCKED',
                '当前分支下仍有未合回或未释放的子分支，请先处理子分支后再合回',
              ),
            );
          }
          if (
            !this.planNodeLeaseLinks.has(state.id) &&
            lst.owner.kind === 'work' &&
            this.findPlanIdForWork(lst.owner.workId) === planId
          ) {
            return err(
              makeError(
                'ISOLATION_SWITCH_BLOCKED',
                '规划图下仍有未合并或未丢弃的子子规划分支，请先处理子分支后再合并规划图分支',
              ),
            );
          }
        }
      }
      const target =
        cmd.type === 'lease.continue_landing'
          ? (state.landing?.targetBranch ?? state.targetBranch)
          : cmd.targetBranch;
      if (target !== undefined) {
        const requested = target.trim();
        if (state.targetBranchLocked && state.targetBranch && requested !== state.targetBranch) {
          const lockedTo = state.parentBranch ?? state.targetBranch;
          return err(
            makeError(
              'TARGET_BRANCH_LOCKED',
              `目标分支已锁定为父规划图分支 "${lockedTo}"，禁止越级合并到 "${requested}"`,
            ),
          );
        }
        if (!state.targetBranchLocked && requested) {
          const v = await this.validateTargetBranchExists(state.workspaceId, requested);
          if (!v.ok) return v;
        }
      }
      return ok(cmd);
    }

    return ok(cmd);
  }

  private async resolveAgentModel(opts: {
    agent: Pick<AgentConfig, 'engine' | 'modelProfiles' | 'modelConfig' | 'rawModel' | 'model'>;
    engine: AgentConfig['engine'];
    workspaceId?: WorkspaceId;
    explicit?: ModelConfig;
    legacyModel?: string;
    nodeOverride?: ModelConfig;
    catalog?: import('@nan-studio/protocol').ModelCatalog;
  }) {
    const { agent, engine, workspaceId, catalog, ...overrides } = opts;
    const settings = this.ports.compileEnv.getModelSettings?.(workspaceId);
    const profile = agent.modelProfiles && activeModelProfile(agent.modelProfiles);
    const model = agent.rawModel ?? (!settings ? agent.model : undefined);
    const input = {
      engine,
      ...overrides,
      ...(settings ? { settings } : {}),
      profile: profile ?? {
        engine: agent.engine,
        modelConfig: agent.modelConfig ?? (model ? { model } : {}),
      },
    };
    const result = resolveModelConfig({ ...input, ...(catalog ? { catalog } : {}) });
    if (!result.ok && !catalog && result.error.code === 'MODEL_CATALOG_UNAVAILABLE') {
      const status = await this.ports.engines.get(engine)?.probe();
      if (status?.catalog) return resolveModelConfig({ ...input, catalog: status.catalog });
    }
    return result;
  }

  private async freezeAgentConfig(
    ag: AgentConfig,
    workspaceId: WorkspaceId | undefined,
    overrides?: {
      readonly modelConfig?: ModelConfig;
      readonly model?: string;
      readonly permission?: PermissionPolicy;
      readonly timeouts?: { readonly idleSec?: number; readonly hardSec?: number | null };
    },
  ): Promise<Result<FrozenAgent, StudioError>> {
    if (overrides?.model && overrides.modelConfig?.model && overrides.model !== overrides.modelConfig.model)
      return err(makeError('CONFIG_CONFLICT', '节点模型配置不一致'));
    const result = await this.resolveAgentModel({
      agent: ag,
      engine: ag.engine,
      ...(workspaceId ? { workspaceId } : {}),
      nodeOverride: { ...overrides?.modelConfig, ...(overrides?.model ? { model: overrides.model } : {}) },
    });
    if (!result.ok) return result;
    return ok({
      id: ag.id,
      name: ag.name,
      layer: ag.layer,
      engine: ag.engine,
      model: modelIdOf(result.value),
      resolvedModelConfig: result.value,
      permission: overrides?.permission ?? ag.permission,
      timeouts: {
        idleSec: overrides?.timeouts?.idleSec ?? ag.timeouts.idleSec,
        hardSec:
          overrides?.timeouts?.hardSec !== undefined ? overrides.timeouts.hardSec : ag.timeouts.hardSec,
      },
      personaRef: ag.personaRef,
      studioAccess: ag.studioAccess,
    });
  }

  private async preprocessWorkStageAppend(
    state: WorkState,
    cmd: Extract<AnyCommand, { type: 'work.stage_append' }>,
  ): Promise<Result<PreprocessedWorkStageAppend, StudioError>> {
    if (state.lastSeq === 0) {
      return ok(cmd);
    }
    const executor: ExecutorSpec | undefined =
      cmd.executor ??
      (cmd.agentRef
        ? {
            kind: 'agent',
            agentRef: cmd.agentRef,
            prompt: { template: cmd.prompt?.trim() || '{{work.goal}}' },
          }
        : undefined);
    if (!executor) {
      return ok(cmd);
    }

    const wsId =
      cmd.workspace ?? state.workspaceId ?? (Object.keys(state.workspaces)[0] as WorkspaceId | undefined);
    const env = this.ports.compileEnv.getCompileEnv(wsId);

    let frozenAgent: FrozenAgent | undefined;
    if (executor.kind === 'agent') {
      if ((executor.agentRef as string) === (ASSISTANT_AGENT_ID as string)) {
        return err(
          makeError(
            'INVALID_COMMAND_PAYLOAD',
            '统筹助理负责规划与拆解指派，不能作为工作流或分支节点的执行人',
          ),
        );
      }
      const envAgent = env.agents[executor.agentRef];
      if (envAgent?.status === 'invalid') {
        return err(
          makeError(
            (envAgent.errorCode as StudioErrorCode | undefined) ?? 'AGENT_UNAVAILABLE',
            envAgent.errorMessage ?? `Agent "${executor.agentRef}" is unavailable`,
          ),
        );
      }
      const ag = this.ports.compileEnv.getAgent(executor.agentRef, wsId);
      if (ag) {
        const frozenRes = await this.freezeAgentConfig(ag, wsId, executor.overrides);
        if (!frozenRes.ok) return frozenRes;
        frozenAgent = frozenRes.value;
      } else if (state.definitions.agents[executor.agentRef]) {
        return err(
          makeError('AGENT_UNAVAILABLE', '追加阶段需要可用的智能体定义', { agentRef: executor.agentRef }),
        );
      } else {
        return err(makeError('AGENT_NOT_FOUND', `未找到智能体 "${executor.agentRef}"`));
      }
    }

    let workspaceBinding: PreprocessedWorkStageAppend['workspaceBinding'];
    if (cmd.workspace && !state.workspaces[cmd.workspace]) {
      const wsCfg = this.ports.compileEnv.getWorkspace(cmd.workspace);
      if (!wsCfg && !env.workspaces[cmd.workspace]) {
        return err(makeError('WORKSPACE_NOT_FOUND', `Workspace "${cmd.workspace}" not found`));
      }
      workspaceBinding = {
        workspaceId: cmd.workspace,
        binding: { leaseId: null, cwd: wsCfg?.rootPath ?? '.', serial: wsCfg?.isolation === 'serial' },
      };
    }

    return ok({
      ...cmd,
      executor,
      ...(frozenAgent ? { frozenAgent } : {}),
      ...(workspaceBinding ? { workspaceBinding } : {}),
    });
  }

  private preprocessCoworkSignoff(
    state: WorkState,
    cmd: Extract<AnyCommand, { type: 'node.cowork_signoff' }>,
  ): Result<Extract<AnyCommand, { type: 'node.cowork_signoff' }>, StudioError> {
    if (state.lastSeq === 0) return ok(cmd);
    const ns = state.nodes[cmd.nodeId];
    if (ns?.status === 'coworking' && ns.runId) {
      const runState = this.runMailboxes.get(ns.runId)?.getState();
      if (runState && runState.activeTurnId !== null) {
        return err(makeError('RUN_BUSY', '当前协作对话回合尚未结束，请等待回复完成后再定稿'));
      }
    }
    return ok(cmd);
  }

  private async preprocessWorkCreate(
    cmd: Extract<AnyCommand, { type: 'work.create' }>,
  ): Promise<Result<PreprocessedWorkCreate, StudioError>> {
    const defaultWs = this.ports.compileEnv.getDefaultWorkspaceId();
    const resolvedWsId = cmd.workspaceId ?? defaultWs;
    const live = this.ports.compileEnv.getCompileEnv(resolvedWsId);
    const env: CompileEnv = live;
    const usesBuiltinAssistantExecutor =
      ('kind' in cmd.source &&
        cmd.source.kind === 'linear' &&
        cmd.source.steps.some(
          (s) =>
            s.kind === 'task' &&
            s.executor.kind === 'agent' &&
            (s.executor.agentRef as string) === (ASSISTANT_AGENT_ID as string),
        )) ||
      ('kind' in cmd.source &&
        cmd.source.kind === 'document' &&
        cmd.source.document.nodes.some(
          (n) =>
            n.kind === 'task' &&
            n.executor?.kind === 'agent' &&
            (n.executor.agentRef as string) === (ASSISTANT_AGENT_ID as string),
        ));
    if (usesBuiltinAssistantExecutor) {
      return err(
        makeError('INVALID_COMMAND_PAYLOAD', '统筹助理负责规划与拆解指派，不能作为工作流或分支节点的执行人'),
      );
    }
    const profile =
      'kind' in cmd.source && cmd.source.kind === 'document'
        ? cmd.source.document.profile
        : 'kind' in cmd.source && cmd.source.kind === 'template'
          ? ((
              env.templates?.[cmd.source.ref] as
                | { readonly profile?: 'canvas' | 'lite' | 'blueprint' }
                | undefined
            )?.profile ?? 'lite')
          : 'linear';

    const compiled = compile(cmd.source, profile, env);
    if (!compiled.ok) {
      return err(
        makeError('INVALID_COMMAND_PAYLOAD', compiled.error[0]?.message ?? 'Flow compilation failed', {
          diagnostics: compiled.error as unknown as never,
        }),
      );
    }

    const agents: Record<string, FrozenAgent> = {};
    const workspaces: Record<WorkspaceId, WorkWorkspaceBinding> = {};
    if (resolvedWsId) {
      const wsCfg = this.ports.compileEnv.getWorkspace(resolvedWsId);
      workspaces[resolvedWsId] = {
        leaseId: null,
        cwd: wsCfg?.rootPath ?? '.',
        serial: wsCfg?.isolation === 'serial',
      };
    }
    const nodeAgents: Record<string, FrozenAgent> = {};
    const nodeModelConfigs: Record<string, ResolvedModelConfig> = {};
    for (const n of compiled.value.nodes) {
      if (n.workspace && !workspaces[n.workspace]) {
        const wsCfg = this.ports.compileEnv.getWorkspace(n.workspace);
        workspaces[n.workspace] = {
          leaseId: null,
          cwd: wsCfg?.rootPath ?? '.',
          serial: wsCfg?.isolation === 'serial',
        };
      }
      if (n.executor?.kind === 'agent') {
        const ag = this.ports.compileEnv.getAgent(n.executor.agentRef, n.workspace ?? resolvedWsId);
        if (ag) {
          const frozenRes = await this.freezeAgentConfig(
            ag,
            n.workspace ?? resolvedWsId,
            n.executor.overrides,
          );
          if (!frozenRes.ok) return frozenRes;
          // The agent index is only a legacy fallback. Keep node overrides out of it.
          if (!Object.hasOwn(agents, ag.id)) {
            const { resolvedModelConfig: ignored, ...base } = frozenRes.value;
            agents[ag.id] = {
              ...base,
              model: ag.model ?? 'default',
              permission: ag.permission,
              timeouts: ag.timeouts,
              ...(ag.resolvedModelConfig ? { resolvedModelConfig: ag.resolvedModelConfig } : {}),
            };
          }
          nodeAgents[n.id] = frozenRes.value;
          if (frozenRes.value.resolvedModelConfig)
            nodeModelConfigs[n.id] = frozenRes.value.resolvedModelConfig;
        }
      }
    }

    const planSource: PlanSource =
      'kind' in cmd.source && cmd.source.kind === 'template'
        ? {
            kind: 'template',
            flowId: cmd.source.ref,
            version: cmd.source.version ?? `g${env.configGeneration}`,
            profile: profile === 'linear' ? 'lite' : profile,
          }
        : { kind: 'inline', profile };

    const definitions: WorkDefinitions = {
      configGeneration: env.configGeneration,
      agents,
      nodeAgents,
      nodeModelConfigs,
    };

    const parentPlanId = cmd.workId ? this.findPlanIdForWork(cmd.workId) : undefined;
    const parentPlanState = parentPlanId ? this.planMailboxes.get(parentPlanId)?.getState() : undefined;
    const parentPlanIsolation = parentPlanState?.canvasIsolation;
    const linkedPlanNodeId = cmd.workId ? this.planWorkLinks.get(cmd.workId)?.planNodeId : undefined;
    const linkedPlanNode =
      linkedPlanNodeId && parentPlanState
        ? parentPlanState.nodes.find((n) => n.id === linkedPlanNodeId)
        : undefined;
    const templateDoc =
      'kind' in cmd.source && cmd.source.kind === 'template'
        ? (env.templates?.[cmd.source.ref] as FlowDocument | undefined)
        : undefined;
    const nodeExecMode = linkedPlanNode?.kind === 'work' ? linkedPlanNode.executionMode : undefined;
    const effectiveExecMode =
      nodeExecMode === 'target_direct'
        ? 'target_direct'
        : (templateDoc?.executionMode ?? nodeExecMode ?? 'inherit');
    // Linked flows share the upstream worktree. Explicit target-direct flows stay at the root.
    if (
      parentPlanState &&
      linkedPlanNodeId &&
      (linkedPlanNode?.repairOf || effectiveExecMode !== 'target_direct')
    ) {
      const scope = resolveInheritedBranchLeaseDetailed(
        parentPlanState,
        linkedPlanNodeId,
        this.getActiveLeasesMap(),
      );
      const repair = this.repairLease(parentPlanState, linkedPlanNodeId);
      const lease =
        repair ??
        (scope.kind === 'single'
          ? scope.info.lease
          : scope.kind === 'none' && parentPlanIsolation === 'parallel' && resolvedWsId
            ? this.findActivePlanLease(parentPlanState.id, resolvedWsId)
            : undefined);
      if (lease && workspaces[lease.workspaceId]) {
        // A refused pull left the original checkout untouched. Recheck its identity
        // before letting a task use it. True conflicts still require a repair draft.
        if (
          !repair &&
          scope.kind === 'single' &&
          lease.status === 'blocked' &&
          isDirtySyncBlock(lease.error) &&
          lease.workspaceId === resolvedWsId &&
          lease.owner.kind === 'plan' &&
          lease.owner.planId === parentPlanState.id
        ) {
          try {
            await this.verifyFailureMount(lease);
          } catch (cause) {
            return err(makeError('INVALID_STATE_TRANSITION', String(cause)));
          }
          if (this.leaseMailboxes.get(lease.id)?.getState().lastSeq !== lease.lastSeq)
            return err(makeError('STALE_VIEW', '上游分支状态已变化，请刷新后重试'));
        } else if (!repair && lease.status === 'conflict') {
          return err(
            makeError(
              'INVALID_STATE_TRANSITION',
              '上游分支有未完成的合并。请点「继续规划」创建修复草稿，在原工作树解决冲突。',
            ),
          );
        } else if (!repair && lease.status !== 'mounted') {
          return err(
            makeError(
              'INVALID_STATE_TRANSITION',
              lease.error?.message ?? '上游分支工作目录不可用，请先检查分支状态',
            ),
          );
        }
        if (!lease.mount?.effectiveCwd) {
          return err(makeError('INVALID_STATE_TRANSITION', '上游分支工作目录不可用，请先检查分支状态'));
        }
        workspaces[lease.workspaceId] = { leaseId: lease.id, cwd: lease.mount.effectiveCwd };
      }
    }
    const nextNodes: FlowNode[] = [];
    for (const n of compiled.value.nodes) {
      if (n.kind !== 'task') {
        nextNodes.push(n);
        continue;
      }
      let updated = n;
      if (parentPlanId !== undefined) {
        // GIT-M07: Child works no longer auto-mount their own worktree; they inherit the parent branch
        // until an explicit `branch_fork` node creates an isolated worktree.
        if (updated.autoMount) {
          updated = { ...updated, autoMount: false };
        }
        if (effectiveExecMode === 'target_direct' || parentPlanIsolation === 'direct') {
          updated = updated.autoMount ? { ...updated, autoMount: false } : updated;
        }
      }
      const nodeWsId = updated.workspace ?? resolvedWsId;
      const wsCfg = nodeWsId ? this.ports.compileEnv.getWorkspace(nodeWsId) : undefined;
      if (wsCfg && isWorkspaceResourceLocksEnabled(wsCfg)) {
        const globalLocks = this.ports.compileEnv.getGlobalResourceLocks?.() ?? [];
        const upstreamHeld = new Set<string>(
          parentPlanState && linkedPlanNodeId
            ? this.inheritedPlanBuckets(parentPlanState, linkedPlanNodeId)
            : [],
        );
        const rawIds = new Set<string>(updated.locks ?? []);
        for (const id of parentPlanState?.settings.requiredLocks ?? []) rawIds.add(id);
        const resolvedBuckets: string[] = [];
        for (const rawId of rawIds) {
          const specRes = resolveResourceLockSpecStrict(rawId, wsCfg, globalLocks);
          if (!specRes.ok) {
            return err(specRes.error);
          }
          if (specRes.value.enabled !== false && !upstreamHeld.has(specRes.value.bucket)) {
            resolvedBuckets.push(specRes.value.bucket);
          }
        }
        updated = { ...updated, locks: [...new Set(resolvedBuckets)].sort() };
      } else if (wsCfg) {
        updated = { ...updated, locks: [] };
      }
      nextNodes.push(updated);
    }
    const finalPlan = {
      ...compiled.value,
      nodes: nextNodes,
    };

    return ok({
      ...cmd,
      ...(resolvedWsId !== undefined ? { workspaceId: resolvedWsId } : {}),
      plan: finalPlan,
      planSource,
      definitions,
      workspaces,
    });
  }

  private async preprocessRunCreate(
    cmd: Extract<AnyCommand, { type: 'run.create' }>,
  ): Promise<Result<PreprocessedRunCreate, StudioError>> {
    const ws = this.ports.compileEnv.getWorkspace(cmd.workspaceId);

    if (cmd.agentId === ASSISTANT_AGENT_ID) {
      if (!this.ports.assistantPlanner?.resolveRuntimeConfig) {
        return err(makeError('AGENT_NOT_FOUND', '助理规划器尚未就绪'));
      }
      const cfgRes = await this.ports.assistantPlanner.resolveRuntimeConfig({
        workspaceId: cmd.workspaceId,
        interactionMode: 'chat',
        ...(cmd.permission ? { permissionOverride: cmd.permission } : {}),
        ...(cmd.engine ? { engineOverride: cmd.engine } : {}),
        ...(cmd.modelConfig ? { modelConfig: cmd.modelConfig } : {}),
        ...(cmd.model?.trim() ? { modelOverride: cmd.model.trim() } : {}),
      });
      if (!cfgRes.ok) return cfgRes;
      const cfg = cfgRes.value;
      const driver = this.ports.engines.get(cfg.engine);
      if (!driver) {
        return err(makeError('ENGINE_NOT_FOUND', `未注册执行引擎 "${cfg.engine}"`));
      }
      const status = await driver.probe();
      if (!status.available)
        return err(makeError('ENGINE_UNAVAILABLE', '助理主用引擎不可用', { engine: cfg.engine }));
      const caps = status?.capabilities ?? DEFAULT_EXT_CAPS;
      const permission = resolvePermission(cfg.engine, caps, cfg.permission, cmd.permission);
      if (!permission.ok) return permission;
      return ok({
        ...cmd,
        openConfig: {
          engine: cfg.engine,
          cwd: cmd.cwd?.trim() || ws?.rootPath || '.',
          capabilities: caps,
          systemPrompt: { sha256: 'assistant-tree', size: 0, mime: 'text/markdown' },
          workspaceId: cmd.workspaceId,
          ...(cmd.leaseId !== undefined ? { leaseId: cmd.leaseId } : {}),
          ...(cfg.resolvedModelConfig ? { resolvedModelConfig: cfg.resolvedModelConfig } : {}),
          model: cfg.model,
          permission: permission.value,
        },
      });
    }

    const ag =
      (cmd.runId ? this.wishAgents.get(cmd.runId) : undefined) ??
      this.ports.compileEnv.getAgent(cmd.agentId, cmd.workspaceId);
    if (!ag) {
      const envAgent = this.ports.compileEnv.getCompileEnv(cmd.workspaceId).agents[cmd.agentId];
      if (envAgent && envAgent.status === 'invalid') {
        return err(
          makeError(
            (envAgent.errorCode as StudioErrorCode | undefined) ?? 'AGENT_UNAVAILABLE',
            envAgent.errorMessage ?? `智能体 "${cmd.agentId}" 不可用`,
          ),
        );
      }
      return err(makeError('AGENT_NOT_FOUND', `未找到智能体 "${cmd.agentId}"`));
    }
    const engine = cmd.engine ?? ag.engine;
    const driver = this.ports.engines.get(engine);
    if (!driver) {
      return err(makeError('ENGINE_NOT_FOUND', `未注册执行引擎 "${engine}"`));
    }
    const status = await driver.probe();
    if (status && !status.available)
      return err(makeError('ENGINE_UNAVAILABLE', '所选引擎不可用', { engine }));
    const caps = status?.capabilities ?? DEFAULT_EXT_CAPS;
    const permission = resolvePermission(engine, caps, ag.permission, cmd.permission);
    if (!permission.ok) return permission;
    const resolution = await this.resolveAgentModel({
      agent: ag,
      engine,
      workspaceId: cmd.workspaceId,
      ...(status?.catalog ? { catalog: status.catalog } : {}),
      ...(cmd.model?.trim() ? { legacyModel: cmd.model.trim() } : {}),
      ...(cmd.modelConfig !== undefined ? { explicit: cmd.modelConfig } : {}),
    });
    if (!resolution.ok) return resolution;
    const resolvedModel = modelIdOf(resolution.value);
    return ok({
      ...cmd,
      openConfig: {
        engine,
        cwd: cmd.cwd?.trim() || ws?.rootPath || '.',
        capabilities: caps,
        systemPrompt: ag.personaRef,
        workspaceId: cmd.workspaceId,
        ...(cmd.leaseId !== undefined ? { leaseId: cmd.leaseId } : {}),
        model: resolvedModel,
        resolvedModelConfig: resolution.value,
        permission: permission.value,
      },
    });
  }

  private async preprocessRunSend(
    state: RunState,
    cmd: Extract<AnyCommand, { type: 'run.send' }>,
  ): Promise<Result<PreprocessedRunSend, StudioError>> {
    const link = this.planRunLinks.get(state.id);
    const plan = link && this.planMailboxes.get(link.planId)?.getState();
    const turnDir =
      link && plan && state.turns.length > 0
        ? this.ports.blobStore.deliveryDirectory?.(
            this.deliveryKey(plan, link.planNodeId, state.turns.length + 1),
          )
        : undefined;
    const turnPrompt = turnDir ? cmd.text + '\n本轮交付目录：' + turnDir : cmd.text;
    const bytes = new TextEncoder().encode(cmd.text);
    const inputRef = await this.ports.blobStore.put(bytes, 'text/plain');

    if (state.origin.kind === 'chat' && state.origin.agentId === ASSISTANT_AGENT_ID) {
      if (!this.ports.assistantPlanner?.resolveRuntimeConfig || !this.ports.assistantPlanner.previewPrompt) {
        return err(makeError('AGENT_NOT_FOUND', '助理规划器尚未就绪'));
      }
      const wsId = state.config.workspaceId ?? state.origin.workspaceId;
      const cfgRes = await this.ports.assistantPlanner.resolveRuntimeConfig({
        ...(wsId ? { workspaceId: wsId } : {}),
        interactionMode: 'chat',
        ...(state.config.permission ? { permissionOverride: state.config.permission } : {}),
        engineOverride: state.config.engine,
        ...(state.config.resolvedModelConfig
          ? { frozenModelConfig: state.config.resolvedModelConfig }
          : state.config.model
            ? { modelOverride: state.config.model }
            : {}),
      });
      if (!cfgRes.ok) return cfgRes;
      const cfg = cfgRes.value;
      const preview = this.ports.assistantPlanner.previewPrompt({
        planId: state.id,
        prompt: cmd.text,
        engineOverride: cfg.engine,
        scope: wsId ? { kind: 'workspace', workspaceId: wsId } : { kind: 'global' },
        interactionMode: 'chat',
        cwd: state.config.cwd,
      });
      const driveSpec: Omit<TurnDriveSpec, 'runId' | 'turnId' | 'session'> = {
        agentId: ASSISTANT_AGENT_ID,
        cwd: state.config.cwd,
        engine: state.config.engine,
        ...(state.config.resolvedModelConfig
          ? { resolvedModelConfig: state.config.resolvedModelConfig }
          : {}),
        model: state.config.model ?? cfg.model,
        prompt: cmd.text,
        ...(preview.systemPrompt ? { systemPrompt: preview.systemPrompt } : {}),
        ...(cmd.images ? { images: cmd.images } : {}),
        permission: state.config.permission ?? cfg.permission,
        timeouts: {
          idleMs: cfg.timeouts.idleSec * 1000,
          hardMs: cfg.timeouts.hardSec !== null ? cfg.timeouts.hardSec * 1000 : null,
        },
        origin: state.origin,
        studioAccess: [],
      };
      this.pendingRunSendSpecs.set(state.id, driveSpec);
      return ok({
        ...cmd,
        inputRef,
        ...(driveSpec.resolvedModelConfig ? { resolvedModelConfig: driveSpec.resolvedModelConfig } : {}),
        model: driveSpec.model,
        permission: driveSpec.permission,
        drive: driveSpec,
      });
    }

    let agentId =
      state.origin.kind === 'chat' || state.origin.kind === 'lease' ? (state.origin.agentId ?? '') : '';
    let workFrozenAgent: FrozenAgent | undefined;
    let workWorkspaceId: WorkspaceId | undefined;
    let workTurnOrigin: Extract<TurnOrigin, { kind: 'work' }> | undefined;
    if (state.origin.kind === 'work') {
      const workState = this.getWork(state.origin.workId);
      if (workState) {
        const activeWorkNodeState = Object.values(workState.nodes).find(
          (n) => (n.status === 'coworking' || n.status === 'stopped') && n.runId === state.id,
        );
        const targetNodeId = activeWorkNodeState?.id ?? state.origin.nodeId;
        const targetNodeDef = workState.plan.nodes.find((n) => n.id === targetNodeId);
        workWorkspaceId = targetNodeDef?.workspace ?? workState.workspaceId;
        if (targetNodeDef?.executor?.kind === 'agent') {
          agentId = targetNodeDef.executor.agentRef;
          workFrozenAgent =
            workState.definitions.nodeAgents?.[targetNodeId] ?? workState.definitions.agents[agentId];
        }
        if (activeWorkNodeState) {
          workTurnOrigin = {
            kind: 'work',
            workId: state.origin.workId,
            nodeId: activeWorkNodeState.id,
            attempt: activeWorkNodeState.attempt,
          };
        }
      }
    }

    const wsId =
      workWorkspaceId ??
      state.config.workspaceId ??
      (state.origin.kind === 'chat' ? state.origin.workspaceId : undefined);
    const wishAgent = this.wishAgents.get(state.id);
    const ag = agentId ? (wishAgent ?? this.ports.compileEnv.getAgent(agentId, wsId)) : undefined;
    const resolvedModel = state.config.model ?? workFrozenAgent?.model ?? ag?.model ?? 'default';
    const permission = resolvePermission(
      state.config.engine,
      state.config.capabilities,
      workFrozenAgent?.permission ?? ag?.permission,
      state.config.permission,
    );
    if (!permission.ok) return permission;
    let resolvedPersona = ag?.persona;
    if (resolvedPersona && this.ports.promptAssembler.expandPersona) {
      const expanded = this.ports.promptAssembler.expandPersona(resolvedPersona, {
        cwd: state.config.cwd,
        input: cmd.text,
        ...(wsId ? { workspaceId: wsId } : {}),
      });
      if (!expanded.ok) {
        return expanded;
      }
      resolvedPersona = expanded.value;
    }
    const effectiveTimeouts = workFrozenAgent?.timeouts ?? ag?.timeouts;
    const driveSpec: Omit<TurnDriveSpec, 'runId' | 'turnId' | 'session'> = {
      ...(agentId ? { agentId: asAgentId(agentId) } : {}),
      cwd: state.config.cwd,
      ...(state.config.resolvedModelConfig ? { resolvedModelConfig: state.config.resolvedModelConfig } : {}),
      engine: state.config.engine,
      model: resolvedModel,
      prompt: turnPrompt,
      ...(resolvedPersona ? { systemPrompt: resolvedPersona } : {}),
      ...(cmd.images ? { images: cmd.images } : {}),
      permission: permission.value,
      timeouts: {
        idleMs: (effectiveTimeouts?.idleSec ?? 1800) * 1000,
        hardMs:
          effectiveTimeouts?.hardSec !== null && effectiveTimeouts?.hardSec !== undefined
            ? effectiveTimeouts.hardSec * 1000
            : null,
      },
      origin: workTurnOrigin ?? state.origin,
      studioAccess: wishAgent ? [] : (workFrozenAgent?.studioAccess ?? ag?.studioAccess ?? []),
    };
    this.pendingRunSendSpecs.set(state.id, driveSpec);
    return ok({
      ...cmd,
      inputRef,
      ...(driveSpec.resolvedModelConfig ? { resolvedModelConfig: driveSpec.resolvedModelConfig } : {}),
      model: driveSpec.model,
      permission: driveSpec.permission,
      ...(workTurnOrigin ? { turnOrigin: workTurnOrigin } : {}),
      drive: driveSpec,
    });
  }

  /** Effects run detached: a rejection that escapes from one would end the whole process. */
  private async guardEffect(
    label: string,
    run: () => Promise<void>,
    onFail?: (error: StudioError) => unknown,
  ): Promise<void> {
    try {
      await run();
    } catch (cause) {
      console.error(`[${label}] failed:`, cause);
      const message = cause instanceof Error ? cause.message : String(cause);
      try {
        await onFail?.(makeError('INTERNAL_ERROR', message));
      } catch (reportCause) {
        console.error(`[${label}] failure could not be reported:`, reportCause);
      }
    }
  }

  private startWorkEffect(eff: WorkEffect): void {
    void this.guardEffect(
      `work effect ${eff.kind}`,
      () => this.executeWorkEffect(eff),
      (error) => {
        if (eff.kind !== 'run_node' && eff.kind !== 'request_turn' && eff.kind !== 'merge_children') return;
        return this.getOrCreateWorkMailbox(eff.workId).enqueueSignal({
          type: 'node.outcome_reported',
          nodeId: eff.kind === 'merge_children' ? eff.forkId : eff.nodeId,
          turnId: eff.turnId,
          runId: null,
          outcome: { kind: 'failed', error },
        });
      },
    );
  }

  private startRunEffect(eff: RunEffect): void {
    void this.guardEffect(
      `run effect ${eff.kind}`,
      () => this.executeRunEffect(eff),
      async (error) => {
        if (eff.kind === 'report_outcome' && eff.origin.kind === 'work')
          return this.getOrCreateWorkMailbox(eff.origin.workId).enqueueSignal({
            type: 'node.outcome_reported',
            nodeId: eff.origin.nodeId,
            turnId: eff.turnId,
            runId: eff.runId,
            outcome: { kind: 'failed', error },
          });
        if (eff.kind !== 'drive_turn') return;
        this.abortControllers.delete(eff.turnId);
        this.assistantTurnWaiters.get(eff.turnId)?.({ kind: 'failed', error });
        this.assistantTurnWaiters.delete(eff.turnId);
        await this.getOrCreateRunMailbox(eff.runId).enqueueSignal({
          type: 'turn.outcome',
          turnId: eff.turnId,
          outcome: { kind: 'failed', error },
        });
      },
    );
  }

  private startLeaseEffect(leaseId: LeaseId, eff: LeaseEffect): void {
    void this.guardEffect(
      `lease:${leaseId} ${eff.kind}`,
      () => this.executeLeaseEffect(eff),
      async (error) => {
        const mailbox = this.leaseMailboxes.get(leaseId);
        if (!mailbox) return;
        if (mailbox.getState().status === 'landing') {
          await mailbox.enqueueSignal({
            type: 'ws_op.landed',
            result: {
              ok: false,
              kind: 'blocked',
              error: makeError('LANDING_BLOCKED_DIRTY', `合入执行异常：${error.message}`),
            },
          });
          return;
        }
        this.leaseLandWaiters.get(leaseId)?.(mailbox.getState());
      },
    );
  }

  private startPlanEffect(eff: PlanEffect): Promise<void> {
    return this.guardEffect(
      `plan effect ${eff.kind}`,
      () => this.executePlanEffect(eff),
      (error) => {
        if (eff.kind === 'run_planner')
          return this.getOrCreatePlanMailbox(eff.planId).enqueueSignal({
            type: 'planner.progress',
            ...(eff.anchorNodeId ? { anchorNodeId: eff.anchorNodeId } : {}),
            ...(eff.requestSeq !== undefined ? { requestSeq: eff.requestSeq } : {}),
            progress: { kind: 'failed', message: error.message },
          });
        if (
          eff.kind === 'execute_branch_fork' ||
          eff.kind === 'execute_lock_acquire' ||
          eff.kind === 'execute_lock_release'
        )
          return this.getOrCreatePlanMailbox(eff.planId).enqueueSignal({
            type: 'node.execution_failed',
            planNodeId: eff.planNodeId,
            message: error.message,
          });
        return undefined;
      },
    );
  }

  private executeWorkEffect(eff: WorkEffect): Promise<void> {
    return 'workId' in eff && (eff.kind === 'run_node' || eff.kind === 'request_turn')
      ? this.trackRepairUser(this.resolveWorkPlanLink(eff.workId), () => this.runWorkEffect(eff), true)
      : this.runWorkEffect(eff);
  }
  private async runWorkEffect(eff: WorkEffect): Promise<void> {
    switch (eff.kind) {
      case 'run_node': {
        const ac = new AbortController();
        this.abortControllers.set(eff.turnId, ac);
        const sink = this.streamHub.createSink(eff.turnId);
        const workState = this.workMailboxes.get(eff.workId)?.getState();
        const wsId =
          workState?.plan.nodes.find((n) => n.id === eff.nodeId)?.workspace ?? workState?.workspaceId;
        const cwd =
          (wsId ? workState?.workspaces[wsId]?.cwd : undefined) ??
          (workState ? Object.values(workState.workspaces)[0]?.cwd : undefined);
        try {
          const frozenAgent = workState?.definitions.nodeAgents?.[eff.nodeId];
          const outcome = await this.ports.nodeRunner.execute(
            {
              workId: eff.workId,
              nodeId: eff.nodeId,
              turnId: eff.turnId,
              attempt: eff.attempt,
              input: eff.input,
              ...(frozenAgent ? { frozenAgent } : {}),
              ...(cwd ? { cwd } : {}),
              ...(wsId ? { workspaceId: wsId } : {}),
            },
            ac.signal,
            sink,
          );
          const logRef = await this.streamHub.close(eff.turnId);
          const mb = this.getOrCreateWorkMailbox(eff.workId);
          if (outcome.kind === 'completed') {
            await mb.enqueueSignal({
              type: 'node.outcome_reported',
              nodeId: eff.nodeId,
              turnId: eff.turnId,
              runId: null,
              outcome: {
                kind: 'completed',
                output: { ...outcome.output, logRef },
              },
            });
          } else if (outcome.kind === 'failed') {
            await mb.enqueueSignal({
              type: 'node.outcome_reported',
              nodeId: eff.nodeId,
              turnId: eff.turnId,
              runId: null,
              outcome: { kind: 'failed', error: outcome.error, logRef },
            });
          } else {
            await mb.enqueueSignal({
              type: 'node.outcome_reported',
              nodeId: eff.nodeId,
              turnId: eff.turnId,
              runId: null,
              outcome: { kind: 'aborted' },
            });
          }
        } catch (cause) {
          await this.streamHub.close(eff.turnId).catch(() => {});
          const mb = this.getOrCreateWorkMailbox(eff.workId);
          await mb.enqueueSignal({
            type: 'node.outcome_reported',
            nodeId: eff.nodeId,
            turnId: eff.turnId,
            runId: null,
            outcome: {
              kind: 'failed',
              error: makeError('RUNNER_CRASHED', cause instanceof Error ? cause.message : 'Runner crashed'),
            },
          });
        } finally {
          this.abortControllers.delete(eff.turnId);
        }
        return;
      }

      case 'request_turn': {
        const workState = this.workMailboxes.get(eff.workId)?.getState();
        const wsId =
          workState?.plan.nodes.find((n) => n.id === eff.nodeId)?.workspace ?? workState?.workspaceId;
        const wish = this.wishNode(eff.workId);
        const ag =
          wish?.frozenWish?.agents[eff.agentRef] ?? this.ports.compileEnv.getAgent(eff.agentRef, wsId);
        const frozen =
          workState?.definitions.nodeAgents?.[eff.nodeId] ?? workState?.definitions.agents[eff.agentRef];
        const targetEngine = frozen?.engine ?? ag?.engine;
        const driver = targetEngine ? this.ports.engines.get(targetEngine) : undefined;
        const status = driver ? await driver.probe() : undefined;
        const cwd =
          (wsId ? workState?.workspaces[wsId]?.cwd : undefined) ??
          (workState ? Object.values(workState.workspaces)[0]?.cwd : undefined) ??
          '.';
        const caps = status?.capabilities ?? DEFAULT_EXT_CAPS;
        const inputs = { ...eff.input.inputs };
        for (const [key, value] of Object.entries(inputs)) {
          if (value.kind !== 'output' || value.summary?.length !== 2000) continue;
          const last = workState?.nodes[value.nodeId]?.history
            .slice()
            .reverse()
            .find((h) => h.output?.summary === value.summary);
          inputs[key] = {
            ...value,
            summary: await this.recoverDelivery(value.summary, last?.runId, last?.turnId),
          };
        }
        const assembled = await this.ports.promptAssembler.assemble({
          ...(wsId ? { workspaceId: wsId } : {}),
          cwd,
          input: { ...eff.input, inputs },
          session: eff.target.mode === 'continue' ? 'resumed' : 'new',
          systemPromptMode: caps.systemPrompt,
          ...(ag ? { agent: ag } : {}),
        });
        const model = frozen?.model ?? ag?.model ?? 'default';
        const policy = resolvePermission(targetEngine ?? 'codex', caps, ag?.permission, frozen?.permission);
        if (!policy.ok) {
          await this.getOrCreateWorkMailbox(eff.workId).enqueueSignal({
            type: 'node.outcome_reported',
            nodeId: eff.nodeId,
            turnId: eff.turnId,
            runId: null,
            outcome: { kind: 'failed', error: policy.error },
          });
          return;
        }
        const permission = policy.value;
        const timeouts = frozen?.timeouts ?? ag?.timeouts ?? { idleSec: 1800, hardSec: null };
        const binding = this.planWorkLinks.get(eff.workId);
        const bound = binding
          ? this.planMailboxes
              .get(binding.planId)
              ?.getState()
              .nodes.find((n) => n.id === binding.planNodeId)?.inputReceipt
          : undefined;
        const step = workState?.plan.nodes.find((n) => n.id === eff.nodeId);
        const dir = step?.deliverySlots?.length
          ? this.ports.blobStore.deliveryDirectory?.(slotDirectory(eff.turnId))
          : undefined;
        let boundSlots = '';
        let extra = '';
        try {
          if (bound && step?.takeInputs !== false) {
            const rendered = await renderInputs(bound, this.ports.blobStore);
            if (!assembled.prompt.includes(rendered)) extra = rendered;
          }
          if (workState && step) boundSlots = deliveryInputs(workState, step, this.ports.blobStore);
        } catch (cause) {
          await this.getOrCreateWorkMailbox(eff.workId).enqueueSignal({
            type: 'node.outcome_reported',
            nodeId: eff.nodeId,
            turnId: eff.turnId,
            runId: null,
            outcome: { kind: 'failed', error: makeError('INVALID_STATE_TRANSITION', String(cause)) },
          });
          return;
        }
        const slotText = [
          boundSlots,
          dir ? '本轮独立交付目录：' + dir + '\n交付要求：' + JSON.stringify(step?.deliverySlots) : '',
        ]
          .filter(Boolean)
          .join('\n');
        const feedbackImages = eff.input.feedback
          .slice()
          .reverse()
          .flatMap((item) => item.images ?? []);
        const attached = inputImages(bound && step?.takeInputs !== false ? bound.files : [], feedbackImages);
        const drive: Omit<TurnDriveSpec, 'runId' | 'turnId' | 'session'> = {
          agentId: asAgentId(eff.agentRef),
          cwd,
          engine: frozen?.engine ?? ag?.engine ?? 'codex',
          ...(frozen?.resolvedModelConfig ? { resolvedModelConfig: frozen.resolvedModelConfig } : {}),
          model,
          prompt: [assembled.prompt, extra, slotText].filter(Boolean).join('\n\n'),
          ...(attached.length ? { images: attached } : {}),
          ...(assembled.systemPrompt ? { systemPrompt: assembled.systemPrompt } : {}),
          permission,
          timeouts: {
            idleMs: timeouts.idleSec * 1000,
            hardMs: timeouts.hardSec !== null ? timeouts.hardSec * 1000 : null,
          },
          origin: { kind: 'work', workId: eff.workId, nodeId: eff.nodeId },
          studioAccess: wish ? [] : (frozen?.studioAccess ?? ag?.studioAccess ?? []),
        };
        this.pendingTurnSpecs.set(eff.turnId, drive);
        const sig: Extract<RunSignal, { type: 'turn.requested' }> = {
          type: 'turn.requested',
          targetRunId: eff.target.runId,
          turnId: eff.turnId,
          title: `${eff.input.work.title} / ${eff.input.node.name}`,
          origin: {
            kind: 'work',
            workId: eff.workId,
            nodeId: eff.nodeId,
            attempt: eff.attempt,
          },
          runOrigin: { kind: 'work', workId: eff.workId, nodeId: eff.nodeId },
          open: {
            engine: drive.engine,
            model,
            ...(frozen?.resolvedModelConfig ? { resolvedModelConfig: frozen.resolvedModelConfig } : {}),
            cwd,
            capabilities: caps,
            ...(frozen?.personaRef ? { systemPrompt: frozen.personaRef } : {}),
            ...(wsId ? { workspaceId: wsId } : {}),
          },
          model,
          permission,
          inputRef: assembled.inputRef,
          ...(attached.length ? { images: attached } : {}),
          mode: eff.target.mode,
          drive,
        };
        this.pendingTurnSignals.set(eff.turnId, sig);
        await this.getOrCreateRunMailbox(eff.target.runId).enqueueSignal(sig);
        return;
      }

      case 'abort_turn': {
        this.abortControllers.get(eff.turnId)?.abort();
        if (eff.runId) {
          await this.getOrCreateRunMailbox(eff.runId).enqueueSignal({
            type: 'turn.abort',
            turnId: eff.turnId,
            reason: eff.reason,
          });
        }
        return;
      }

      case 'turn_continuation_ready': {
        this.workContinuationWaiters.get(eff.turnId)?.resolve('ready');
        return;
      }

      case 'resume_run': {
        await this.getOrCreateRunMailbox(eff.runId).enqueueSignal({
          type: 'turn.resume',
          turnId: eff.turnId,
        });
        return;
      }

      case 'close_run': {
        await this.getOrCreateRunMailbox(eff.runId).enqueueSignal({
          type: 'run.close',
          reason: eff.reason,
        });
        return;
      }

      case 'lock_request': {
        this.sweepStaleExternalLocks();
        // WS-E03: Parallel lite-flow siblings forked from the same parent node share one serial permit
        if (eff.bucket.startsWith('serial:') && eff.owner.kind === 'work') {
          const link = this.planWorkLinks.get(eff.owner.workId);
          const planState = link ? this.planMailboxes.get(link.planId)?.getState() : undefined;
          if (link && planState && !this.isLockHeldBy(eff.bucket, ownerKeyOf(eff.owner))) {
            const groupKey = resolvePlanSerialGroupKey(planState, link.planNodeId);
            if (groupKey.startsWith('plan_fork:')) {
              const user = `${ownerKeyOf(eff.owner)}|${eff.bucket}`;
              const okPermit = await this.acquireSerialPermit(user, groupKey, eff.bucket);
              if (okPermit) {
                void this.getOrCreateWorkMailbox(eff.owner.workId).enqueueSignal({
                  type: 'lock.granted',
                  bucket: eff.bucket,
                });
              }
              return;
            }
          }
        }
        // PLAN-C08 / PLAN-C09: Register active usage on upstream explicit lock_acquire nodes for linked works
        if (eff.owner.kind === 'work') {
          const link = this.planWorkLinks.get(eff.owner.workId);
          const planState = link ? this.planMailboxes.get(link.planId)?.getState() : undefined;
          if (link && planState) {
            for (const acqId of findUpstreamActiveLockAcquireIds(planState, link.planNodeId)) {
              const usage = this.planLockUsage.get(`${planState.id}:${acqId}`);
              if (usage?.revoked) {
                this.stopRevokedWork(eff.owner.workId);
                return;
              }
              if (usage) {
                usage.activeUsers.add(link.planNodeId);
                this.syncPlanLockHolderMeta(usage, planState);
              }
            }
          }
        }
        const resolvedCap = eff.bucket.startsWith('res:')
          ? this.resolveBucketCapacity(eff.bucket)
          : eff.capacity;
        this.dispatchLockSignal({
          type: 'lock.request',
          bucket: eff.bucket,
          owner: eff.owner,
          capacity: resolvedCap,
        });
        if (eff.owner.kind === 'work') {
          const link = this.planWorkLinks.get(eff.owner.workId);
          if (link) {
            const waitInfo = this.getLockWaitInfo(eff.bucket, ownerKeyOf(eff.owner));
            if (waitInfo) {
              void this.getOrCreatePlanMailbox(link.planId).enqueueSignal({
                type: 'node.lock_wait',
                planNodeId: link.planNodeId,
                lockWaitBucket: eff.bucket,
                lockWaitOwnerKey: ownerKeyOf(eff.owner),
                lockQueuePosition: waitInfo.queuePosition,
                lockHolderSummary: waitInfo.holderSummary,
              });
            }
          }
        }
        return;
      }

      case 'lock_release': {
        if (this.releaseSerialPermit(`${ownerKeyOf(eff.owner)}|${eff.bucket}`)) return;
        this.dispatchLockSignal({
          type: 'lock.release',
          bucket: eff.bucket,
          owner: eff.owner,
        });
        return;
      }

      case 'mount_lease': {
        const leaseId = this.ports.ids.next('lease');
        const res = await this.dispatch({
          type: 'lease.mount',
          leaseId,
          owner: eff.owner,
          workspaceId: eff.workspaceId,
          ...(eff.parent ? { parent: eff.parent } : {}),
        });
        if (!res.ok && eff.owner.kind === 'work') {
          await this.getOrCreateWorkMailbox(eff.owner.workId).enqueueSignal({
            type: 'workspace.mount_failed',
            workspaceId: eff.workspaceId,
            error: res.error,
          });
        }
        return;
      }

      case 'merge_children': {
        if (!this.ports.workspaceOps?.mergeChildren) return;
        const res = await this.ports.workspaceOps.mergeChildren({
          workId: eff.workId,
          childLeaseIds: eff.childLeaseIds,
        });
        const mb = this.getOrCreateWorkMailbox(eff.workId);
        const workState = mb.getState();
        const joinNode = workState.plan.nodes.find((n) => n.id === eff.forkId);
        const nodeId = joinNode?.id ?? eff.forkId;
        await mb.enqueueSignal({
          type: 'node.outcome_reported',
          nodeId,
          turnId: eff.turnId,
          runId: null,
          outcome: res.ok
            ? { kind: 'completed', output: { summary: 'Merged parallel worktrees' } }
            : { kind: 'failed', error: res.error },
        });
        return;
      }
    }
  }

  private executeRunEffect(eff: RunEffect): Promise<void> {
    const run = eff.kind === 'drive_turn' ? this.getRun(eff.runId) : undefined;
    return run
      ? this.trackRepairUser(this.resolveRunPlanLink(run), () => this.runTurnEffect(eff), true)
      : this.runTurnEffect(eff);
  }
  private async runTurnEffect(eff: RunEffect): Promise<void> {
    switch (eff.kind) {
      case 'drive_turn': {
        const runMb = this.getOrCreateRunMailbox(eff.runId);
        const runState = runMb.getState();
        const spec = this.pendingTurnSpecs.get(eff.turnId) ?? this.pendingRunSendSpecs.get(eff.runId);
        if (this.pendingRunSendSpecs.has(eff.runId)) {
          this.pendingRunSendSpecs.delete(eff.runId);
        }
        this.pendingTurnSpecs.delete(eff.turnId);
        const resolveAssistantWaiter = (outcome: TurnOutcome) => {
          const waiter = this.assistantTurnWaiters.get(eff.turnId);
          if (waiter) {
            this.assistantTurnWaiters.delete(eff.turnId);
            waiter(outcome);
          }
        };
        if (!spec) throw new Error(`Missing drive spec for turn "${eff.turnId}"`);

        const driver = this.ports.engines.get(spec.engine);
        if (!driver) {
          const failErr = makeError('ENGINE_NOT_FOUND', `Engine "${spec.engine}" is not registered`);
          resolveAssistantWaiter({ kind: 'failed', error: failErr });
          await runMb.enqueueSignal({
            type: 'turn.outcome',
            turnId: eff.turnId,
            outcome: {
              kind: 'failed',
              error: failErr,
            },
          });
          return;
        }

        const ac = new AbortController();
        this.abortControllers.set(eff.turnId, ac);
        const parentAbortSignal = this.turnParentAbortSignals.get(eff.turnId);
        const onParentAbort = () => {
          ac.abort();
        };
        if (parentAbortSignal) {
          if (parentAbortSignal.aborted) {
            ac.abort();
          } else {
            parentAbortSignal.addEventListener('abort', onParentAbort, { once: true });
          }
        }
        const sink = this.streamHub.createSink(eff.turnId);
        let stoppedWorkNodeId: NodeId | undefined;
        let stoppedWorkId: WorkId | undefined;
        if (spec.origin.kind === 'work') {
          const workMb = this.workMailboxes.get(spec.origin.workId);
          const workState = workMb?.getState();
          const stoppedNode = workState
            ? Object.values(workState.nodes).find((n) => n.status === 'stopped' && n.runId === eff.runId)
            : undefined;
          if (workMb && stoppedNode) {
            stoppedWorkId = spec.origin.workId;
            stoppedWorkNodeId = stoppedNode.id;
            const contResult = await this.waitForStoppedWorkContinuation(
              stoppedWorkId,
              stoppedWorkNodeId,
              eff.turnId,
              eff.runId,
              ac.signal,
            );
            if (contResult !== 'ready') {
              const logRef = await this.streamHub.close(eff.turnId).catch(() => undefined);
              if (contResult === 'aborted') {
                await workMb.enqueueSignal({
                  type: 'node.outcome_reported',
                  nodeId: stoppedWorkNodeId,
                  turnId: eff.turnId,
                  runId: eff.runId,
                  outcome: {
                    kind: 'aborted',
                    cause: 'user_stop',
                    ...(logRef !== undefined ? { logRef } : {}),
                  },
                });
                const workPlanLink = this.planWorkLinks.get(stoppedWorkId);
                if (workPlanLink) {
                  void this.getOrCreatePlanMailbox(workPlanLink.planId).enqueueSignal({
                    type: 'node.lock_wait',
                    planNodeId: workPlanLink.planNodeId,
                    lockWaitBucket: null,
                  });
                }
                resolveAssistantWaiter({ kind: 'aborted' });
                await runMb.enqueueSignal({
                  type: 'turn.outcome',
                  turnId: eff.turnId,
                  outcome: {
                    kind: 'aborted',
                    cause: 'user_stop',
                    ...(logRef !== undefined ? { logRef } : {}),
                  },
                });
              } else {
                const err = makeError('INVALID_STATE_TRANSITION', '工作节点已取消或不再允许继续执行');
                resolveAssistantWaiter({ kind: 'failed', error: err });
                await runMb.enqueueSignal({
                  type: 'turn.outcome',
                  turnId: eff.turnId,
                  outcome: {
                    kind: 'failed',
                    error: err,
                    ...(logRef !== undefined ? { logRef } : {}),
                  },
                });
              }
              return;
            }
          }
        }
        const injectedEnv = this.ports.credentials.issue({
          turnId: eff.turnId,
          runId: eff.runId,
          origin: spec.origin,
          scopes: ['read', 'config.validate', ...(spec.studioAccess as never[])],
        });

        const originWork = spec.origin.kind === 'work' ? this.getWork(spec.origin.workId) : undefined;
        const originNodeId = spec.origin.kind === 'work' ? spec.origin.nodeId : undefined;
        const runWsId =
          originWork?.plan.nodes.find((node) => node.id === originNodeId)?.workspace ??
          originWork?.workspaceId ??
          runState.config.workspaceId ??
          (spec.origin.kind === 'chat' ? spec.origin.workspaceId : undefined);
        const agentCfg = spec.agentId
          ? (this.wishAgents.get(eff.runId) ?? this.ports.compileEnv.getAgent(spec.agentId, runWsId))
          : undefined;
        let runLockOwner: LockOwner | undefined;
        const releaseTurnLocks = () => {
          if (runLockOwner) this.dispatchLockSignal({ type: 'lock.cancel', owner: runLockOwner });
          runLockOwner = undefined;
        };
        const serialUser = `turn:${eff.turnId}`;
        const enteredPlanAcquireKeys: string[] = [];
        let planLinkForLock: { readonly planId: PlanId; readonly planNodeId: PlanNodeId } | undefined;
        try {
          const runWsCfg = runWsId ? this.ports.compileEnv.getWorkspace(runWsId) : undefined;
          const globalLocks = this.ports.compileEnv.getGlobalResourceLocks?.() ?? [];
          const association = this.resolveRunPlanLink(runState);
          const planLink =
            association.planId && association.planNodeId
              ? { planId: association.planId, planNodeId: association.planNodeId }
              : undefined;
          planLinkForLock = planLink;
          const linkedPlan = planLink ? this.planMailboxes.get(planLink.planId)?.getState() : undefined;

          // PLAN-C08 / PLAN-C09: Register usage on upstream explicit lock_acquire nodes & block if revoked
          if (linkedPlan && planLink) {
            const revoked = [...indirectUpstreamIds(linkedPlan, planLink.planNodeId)].some((id) =>
              linkedPlan.nodes.some(
                (node) => node.id === id && node.kind === 'lock_acquire' && node.revokedByForceRelease,
              ),
            );
            const upstreamAcqIds = findUpstreamActiveLockAcquireIds(linkedPlan, planLink.planNodeId);
            for (const acqId of revoked ? [planLink.planNodeId] : upstreamAcqIds) {
              const uKey = `${linkedPlan.id}:${acqId}`;
              const usage = this.planLockUsage.get(uKey);
              if (revoked || usage?.revoked) {
                const revokedErr = makeError(
                  'INVALID_STATE_TRANSITION',
                  `上游资源锁（节点 ${acqId}）已被强行释放，已阻止无锁续跑`,
                );
                await this.streamHub.close(eff.turnId).catch(() => {});
                resolveAssistantWaiter({ kind: 'failed', error: revokedErr });
                await runMb.enqueueSignal({
                  type: 'turn.outcome',
                  turnId: eff.turnId,
                  outcome: { kind: 'failed', error: revokedErr },
                });
                return;
              }
              if (usage && !usage.activeUsers.has(planLink.planNodeId)) {
                usage.activeUsers.add(planLink.planNodeId);
                if (spec.origin.kind !== 'work') enteredPlanAcquireKeys.push(uKey);
                this.syncPlanLockHolderMeta(usage, linkedPlan);
              }
            }
          }

          // WS-E03: Task-level serial scheduling with explicit parallel-branch exemption
          if (
            runWsCfg &&
            runWsCfg.isolation === 'serial' &&
            spec.origin.kind !== 'assistant' &&
            spec.origin.kind !== 'work' &&
            !this.findActiveLeaseByCwd(spec.cwd)
          ) {
            const groupKey =
              linkedPlan && planLink
                ? resolvePlanSerialGroupKey(linkedPlan, planLink.planNodeId)
                : `run:${eff.runId}`;
            const serialBucket = asLockBucketId(`serial:${runWsCfg.id}`);
            const acquiredSerial = await this.acquireSerialPermit(serialUser, groupKey, serialBucket, {
              signal: ac.signal,
            });
            if (!acquiredSerial) {
              const logRef = await this.streamHub.close(eff.turnId).catch(() => undefined);
              resolveAssistantWaiter({ kind: 'aborted' });
              await runMb.enqueueSignal({
                type: 'turn.outcome',
                turnId: eff.turnId,
                outcome: {
                  kind: 'aborted',
                  ...(logRef !== undefined ? { logRef } : {}),
                },
              });
              return;
            }
          }

          if (runWsCfg && isWorkspaceResourceLocksEnabled(runWsCfg) && spec.origin.kind !== 'assistant') {
            const upstreamHeld = new Set<LockBucketId>(
              linkedPlan && planLink ? this.inheritedPlanBuckets(linkedPlan, planLink.planNodeId) : [],
            );
            const workOwner =
              spec.origin.kind === 'work'
                ? ownerKeyOf({ kind: 'work', workId: spec.origin.workId })
                : undefined;
            const rawLockIds = new Set<string>(agentCfg?.requiredLocks ?? []);
            for (const id of linkedPlan?.settings.requiredLocks ?? []) rawLockIds.add(id);
            const specs: ResolvedResourceLockSpec[] = [];
            for (const rawId of rawLockIds) {
              const specRes = resolveResourceLockSpecStrict(rawId, runWsCfg, globalLocks);
              if (!specRes.ok) {
                await this.streamHub.close(eff.turnId).catch(() => {});
                resolveAssistantWaiter({ kind: 'failed', error: specRes.error });
                await runMb.enqueueSignal({
                  type: 'turn.outcome',
                  turnId: eff.turnId,
                  outcome: { kind: 'failed', error: specRes.error },
                });
                return;
              }
              if (specRes.value.enabled === false) continue;
              if (workOwner && this.isLockHeldBy(specRes.value.bucket, workOwner)) {
                upstreamHeld.add(specRes.value.bucket);
              }
              if (!upstreamHeld.has(specRes.value.bucket)) specs.push(specRes.value);
            }
            if (specs.length > 0) {
              runLockOwner = { kind: 'run', runId: eff.runId, turnId: eff.turnId };
              const waitOwnerKey = ownerKeyOf(runLockOwner);
              let notifiedRunWait = false;
              const chainOwnerKeys =
                linkedPlan && planLink
                  ? findUpstreamActiveLockAcquireIds(linkedPlan, planLink.planNodeId).map((id) =>
                      ownerKeyOf({ kind: 'plan_node', planId: linkedPlan.id, planNodeId: id }),
                    )
                  : [];
              if (workOwner) chainOwnerKeys.push(workOwner);
              const acqRes = await this.acquireLocksSequentially(runLockOwner, specs, {
                signal: ac.signal,
                heldBuckets: [...upstreamHeld],
                chainOwnerKeys,
                onWait: (bucket, queuePosition, holderSummary) => {
                  notifiedRunWait = true;
                  const lockId = bucket.split(':').slice(2).join(':') || bucket;
                  void runMb.enqueueSignal({
                    type: 'run.lock_wait_updated',
                    lockWait: { bucket, lockId, ownerKey: waitOwnerKey, queuePosition, holderSummary },
                  });
                  if (planLink) {
                    void this.getOrCreatePlanMailbox(planLink.planId).enqueueSignal({
                      type: 'node.lock_wait',
                      planNodeId: planLink.planNodeId,
                      lockWaitBucket: bucket,
                      lockWaitOwnerKey: waitOwnerKey,
                      lockQueuePosition: queuePosition,
                      lockHolderSummary: holderSummary,
                    });
                  }
                },
              });
              if (notifiedRunWait) {
                void runMb.enqueueSignal({ type: 'run.lock_wait_updated', lockWait: null });
                if (planLink) {
                  void this.getOrCreatePlanMailbox(planLink.planId).enqueueSignal({
                    type: 'node.lock_wait',
                    planNodeId: planLink.planNodeId,
                    lockWaitBucket: null,
                  });
                }
              }
              if (!acqRes.ok) {
                const logRef = await this.streamHub.close(eff.turnId).catch(() => undefined);
                if (acqRes.reason === 'deadlock') {
                  const dlErr = makeError(
                    'INVALID_STATE_TRANSITION',
                    `检测到资源锁循环等待：${acqRes.cycleChain.join(' -> ')}`,
                  );
                  resolveAssistantWaiter({ kind: 'failed', error: dlErr });
                  await runMb.enqueueSignal({
                    type: 'turn.outcome',
                    turnId: eff.turnId,
                    outcome: { kind: 'failed', error: dlErr },
                  });
                  return;
                }
                resolveAssistantWaiter({ kind: 'aborted' });
                await runMb.enqueueSignal({
                  type: 'turn.outcome',
                  turnId: eff.turnId,
                  outcome: {
                    kind: 'aborted',
                    ...(logRef !== undefined ? { logRef } : {}),
                  },
                });
                return;
              }
            }
          }

          const outcome: TurnOutcome = ac.signal.aborted
            ? { kind: 'aborted' }
            : await driver.runTurn(
                {
                  runId: eff.runId,
                  turnId: eff.turnId,
                  ...(runWsId ? { workspaceId: runWsId } : {}),
                  cwd: spec.cwd,
                  ...(spec.resolvedModelConfig ? { resolvedModelConfig: spec.resolvedModelConfig } : {}),
                  model: spec.model,
                  prompt: spec.prompt,
                  ...(spec.systemPrompt ? { systemPrompt: spec.systemPrompt } : {}),
                  ...(spec.images ? { images: spec.images } : {}),
                  session: runState.sessionId
                    ? { mode: 'resume', sessionId: runState.sessionId }
                    : { mode: 'new' },
                  permission: spec.permission,
                  timeouts: spec.timeouts,
                  injectedEnv,
                  ...(agentCfg ? { agent: agentCfg } : {}),
                },
                ac.signal,
                sink,
                {
                  onSession: (sessionId) => {
                    void runMb.enqueueSignal({ type: 'session.observed', turnId: eff.turnId, sessionId });
                  },
                  requestPermission: (req) => {
                    const reqId = asRequestId(req.requestId);
                    return new Promise<'allow' | 'deny'>((resolve) => {
                      let settledPerm = false;
                      const onAbortPerm = () => {
                        if (settledPerm) return;
                        settledPerm = true;
                        this.pendingPermissions.delete(reqId);
                        resolve('deny');
                      };
                      if (ac.signal.aborted) {
                        resolve('deny');
                        return;
                      }
                      ac.signal.addEventListener('abort', onAbortPerm, { once: true });
                      this.pendingPermissions.set(reqId, (decision) => {
                        if (settledPerm) return;
                        settledPerm = true;
                        ac.signal.removeEventListener('abort', onAbortPerm);
                        resolve(decision);
                      });
                      void runMb.enqueueSignal({
                        type: 'permission.asked',
                        turnId: eff.turnId,
                        request: {
                          requestId: reqId,
                          tool: req.tool,
                          category: req.category,
                          summary: req.summary,
                        },
                      });
                    });
                  },
                },
              );

          releaseTurnLocks();
          let logRef: LogRef | undefined;
          let transcriptRef: BlobRef | undefined;
          const transcript = outcome.transcript ?? { turnId: eff.turnId, parts: [] };
          const storedTranscript =
            outcome.kind === 'completed' ? { ...transcript, finalText: outcome.finalText } : transcript;
          const transcriptBytes = new TextEncoder().encode(JSON.stringify(storedTranscript));
          try {
            logRef = await this.streamHub.close(eff.turnId);
            transcriptRef = await this.ports.blobStore.put(transcriptBytes, 'application/json');
          } catch (persistCause) {
            const persistErr = makeError(
              'STORE_UNAVAILABLE',
              persistCause instanceof Error
                ? `保存对话记录失败：${persistCause.message}`
                : '保存对话记录失败',
              {
                stage: logRef === undefined ? 'stream_close' : 'transcript_put',
              },
            );
            resolveAssistantWaiter({ kind: 'failed', error: persistErr });
            await runMb.enqueueSignal({
              type: 'turn.outcome',
              turnId: eff.turnId,
              outcome: {
                kind: 'failed',
                error: persistErr,
                preserveFailureDuringStop: true,
                ...('sessionId' in outcome && outcome.sessionId ? { sessionId: outcome.sessionId } : {}),
                ...(outcome.usage ? { usage: outcome.usage } : {}),
                ...(logRef !== undefined ? { logRef } : {}),
              },
            });
            return;
          }

          resolveAssistantWaiter(outcome);

          if (outcome.kind === 'completed') {
            await runMb.enqueueSignal({
              type: 'turn.outcome',
              turnId: eff.turnId,
              outcome: {
                kind: 'completed',
                finalText: outcome.finalText,
                ...(outcome.sessionId ? { sessionId: outcome.sessionId } : {}),
                ...(outcome.usage ? { usage: outcome.usage } : {}),
                transcript,
                logRef,
                transcriptRef,
              },
            });
          } else if (outcome.kind === 'failed') {
            await runMb.enqueueSignal({
              type: 'turn.outcome',
              turnId: eff.turnId,
              outcome: {
                kind: 'failed',
                error: outcome.error,
                ...(outcome.sessionId ? { sessionId: outcome.sessionId } : {}),
                ...(outcome.usage ? { usage: outcome.usage } : {}),
                ...(outcome.preserveFailureDuringStop ? { preserveFailureDuringStop: true } : {}),
                logRef,
                transcriptRef,
              },
            });
          } else {
            await runMb.enqueueSignal({
              type: 'turn.outcome',
              turnId: eff.turnId,
              outcome: {
                kind: 'aborted',
                ...(outcome.sessionId ? { sessionId: outcome.sessionId } : {}),
                ...(outcome.usage ? { usage: outcome.usage } : {}),
                transcript,
                logRef,
                transcriptRef,
              },
            });
          }
        } catch (cause) {
          releaseTurnLocks();
          await this.streamHub.close(eff.turnId).catch(() => {});
          const crashErr = makeError(
            'RUNNER_CRASHED',
            cause instanceof Error ? cause.message : 'Driver crashed',
          );
          resolveAssistantWaiter({ kind: 'failed', error: crashErr });
          await runMb.enqueueSignal({
            type: 'turn.outcome',
            turnId: eff.turnId,
            outcome: {
              kind: 'failed',
              error: crashErr,
            },
          });
        } finally {
          releaseTurnLocks();
          this.releaseSerialPermit(serialUser);
          if (enteredPlanAcquireKeys.length > 0 && planLinkForLock) {
            for (const uKey of enteredPlanAcquireKeys) {
              const usage = this.planLockUsage.get(uKey);
              if (usage) {
                usage.activeUsers.delete(planLinkForLock.planNodeId);
                await this.maybeFinalizeDeferredRelease(usage, planLinkForLock.planNodeId);
              }
            }
          }
          this.ports.credentials.revoke(eff.turnId);
          if (parentAbortSignal) {
            parentAbortSignal.removeEventListener('abort', onParentAbort);
          }
          this.abortControllers.delete(eff.turnId);
        }
        return;
      }

      case 'abort_drive': {
        this.abortControllers.get(eff.turnId)?.abort();
        return;
      }

      case 'forward_turn': {
        const sig = this.pendingTurnSignals.get(eff.turnId);
        if (sig) {
          this.pendingTurnSignals.delete(eff.turnId);
          await this.getOrCreateRunMailbox(eff.toRunId).enqueueSignal({
            ...sig,
            targetRunId: eff.toRunId,
          });
        } else {
          await this.getOrCreateRunMailbox(eff.toRunId).enqueueSignal({
            type: 'turn.abort',
            turnId: eff.turnId,
            reason: 'forwarded_abort',
          });
        }
        return;
      }

      case 'report_outcome': {
        if (eff.origin.kind !== 'work') return;
        const workMb = this.getOrCreateWorkMailbox(eff.origin.workId);
        if (eff.outcome.kind === 'completed') {
          const work = workMb.getState(),
            id = eff.origin.nodeId;
          const step = work.plan.nodes.find((n) => n.id === id);
          let deliveries: import('@nan-studio/protocol').ArtifactTransferRef[] | undefined;
          if (step?.deliverySlots?.length) {
            try {
              let bad = false;
              const files =
                this.ports.blobStore.collectDelivery?.(slotDirectory(eff.turnId), () => {
                  bad = true;
                }) ?? [];
              if (bad) throw Error('交付目录存在不可读文件');
              const link = this.planWorkLinks.get(eff.origin.workId);
              const previous =
                link && step.takeInputs !== false
                  ? this.planMailboxes
                      .get(link.planId)
                      ?.getState()
                      .nodes.find((n) => n.id === link.planNodeId)?.inputReceipt?.files
                  : undefined;
              deliveries = await bindDeliveries(
                step.deliverySlots,
                files,
                this.ports.blobStore,
                (work.input['ui'] ?? work.plan.inputSchema?.fields['ui']?.default) === true,
                previous,
              );
            } catch (cause) {
              await workMb.enqueueSignal({
                type: 'node.outcome_reported',
                nodeId: id,
                turnId: eff.turnId,
                runId: eff.runId,
                outcome: { kind: 'failed', error: makeError('INVALID_STATE_TRANSITION', String(cause)) },
              });
              return;
            }
          }
          await workMb.enqueueSignal({
            type: 'node.outcome_reported',
            nodeId: eff.origin.nodeId,
            turnId: eff.turnId,
            runId: eff.runId,
            outcome: {
              kind: 'completed',
              output: {
                ...(deliveries ? { deliveries } : {}),
                summary: eff.outcome.finalText,
                logRef: eff.outcome.logRef,
              },
            },
          });
        } else if (eff.outcome.kind === 'failed') {
          await workMb.enqueueSignal({
            type: 'node.outcome_reported',
            nodeId: eff.origin.nodeId,
            turnId: eff.turnId,
            runId: eff.runId,
            outcome: {
              kind: 'failed',
              error: eff.outcome.error,
              ...(eff.outcome.logRef ? { logRef: eff.outcome.logRef } : {}),
            },
          });
        } else {
          await workMb.enqueueSignal({
            type: 'node.outcome_reported',
            nodeId: eff.origin.nodeId,
            turnId: eff.turnId,
            runId: eff.runId,
            outcome: {
              kind: 'aborted',
              ...(eff.outcome.kind === 'aborted' && eff.outcome.cause !== undefined
                ? { cause: eff.outcome.cause }
                : {}),
              ...(eff.outcome.kind === 'aborted' && eff.outcome.logRef !== undefined
                ? { logRef: eff.outcome.logRef }
                : {}),
            },
          });
        }
        return;
      }

      case 'permission_reply': {
        const resolver = this.pendingPermissions.get(eff.requestId);
        if (resolver) {
          this.pendingPermissions.delete(eff.requestId);
          resolver(eff.decision);
        }
        return;
      }

      case 'report_permission_state': {
        if (eff.origin.kind !== 'work') return;
        const workMb = this.getOrCreateWorkMailbox(eff.origin.workId);
        await workMb.enqueueSignal({
          type: 'node.permission_state',
          nodeId: eff.origin.nodeId,
          turnId: eff.turnId,
          requestId: eff.requestId,
          waiting: eff.waiting,
        });
        return;
      }
    }
  }

  private async executeLeaseEffect(eff: LeaseEffect): Promise<void> {
    switch (eff.kind) {
      case 'lock_request': {
        const wsCfg = eff.bucket.startsWith('slot:')
          ? this.ports.compileEnv.getWorkspace(eff.bucket.slice('slot:'.length) as WorkspaceId)
          : undefined;
        const maxSlots = wsCfg?.worktree?.maxSlots;
        const capacity =
          eff.bucket.startsWith('slot:') && typeof maxSlots === 'number' && maxSlots > 0
            ? Math.floor(maxSlots)
            : eff.capacity;
        let reclaim = eff.reclaim;
        if (eff.bucket.startsWith('slot:') && eff.owner.kind === 'lease' && !reclaim) {
          const leaseState = this.leaseMailboxes.get(eff.owner.leaseId)?.getState();
          if (leaseState?.parent) {
            const bucketState = this.lockState.buckets[eff.bucket];
            const holders = bucketState?.holders ?? [];
            if (holders.length > 0 && this.allHoldersAreAncestors(holders, leaseState)) {
              reclaim = true;
            }
          }
        }
        this.dispatchLockSignal({
          type: 'lock.request',
          bucket: eff.bucket,
          owner: eff.owner,
          capacity,
          ...(reclaim !== undefined ? { reclaim } : {}),
        });
        return;
      }
      case 'lock_release': {
        this.dispatchLockSignal({
          type: 'lock.release',
          bucket: eff.bucket,
          owner: eff.owner,
        });
        return;
      }
      case 'ws_op': {
        const mb = this.getOrCreateLeaseMailbox(eff.leaseId);
        const ops = this.ports.workspaceOps;
        if (!ops) {
          if (eff.op === 'mount') {
            await mb.enqueueSignal({
              type: 'ws_op.mounted',
              ok: false,
              error: makeError('INTERNAL_ERROR', 'WorkspaceOps not configured'),
            });
          } else if (eff.op === 'release') {
            await mb.enqueueSignal({
              type: 'ws_op.released',
              error: makeError('WORKTREE_RELEASE_FAILED', '分支清理服务不可用'),
            });
          }
          return;
        }
        if (eff.op === 'mount') {
          const leaseState = mb.getState();
          try {
            const res = await ops.mount({
              leaseId: eff.leaseId,
              owner: leaseState.owner,
              workspaceId: eff.workspaceId,
              strategy: eff.strategy,
              ...(leaseState.branchName ? { branchName: leaseState.branchName } : {}),
              ...(leaseState.targetBranch ? { targetBranch: leaseState.targetBranch } : {}),
              ...(leaseState.parentBranch ? { parentBranch: leaseState.parentBranch } : {}),
            });
            await mb.enqueueSignal(
              res.ok
                ? { type: 'ws_op.mounted', ok: true, mount: res.value }
                : { type: 'ws_op.mounted', ok: false, error: res.error },
            );
          } catch (cause) {
            await mb.enqueueSignal({
              type: 'ws_op.mounted',
              ok: false,
              error: makeError('INTERNAL_ERROR', cause instanceof Error ? cause.message : String(cause)),
            });
          }
        } else if (eff.op === 'sync') {
          const leaseState = mb.getState();
          try {
            const res = await ops.sync({
              leaseId: eff.leaseId,
              workspaceId: eff.workspaceId,
              ...(eff.commit ? { commit: eff.commit } : {}),
              ...(leaseState.landing?.syncConflict ? { continueSync: true } : {}),
              ...(leaseState.targetBranch ? { targetBranch: leaseState.targetBranch } : {}),
              ...(leaseState.mount ? { mount: leaseState.mount } : {}),
            });
            await mb.enqueueSignal(
              res.ok
                ? {
                    type: 'ws_op.synced',
                    ok: true,
                    mount: res.mount,
                    ...(res.commit ? { commit: res.commit } : {}),
                  }
                : {
                    type: 'ws_op.synced',
                    ok: false,
                    ...(res.conflictFiles ? { conflictFiles: res.conflictFiles } : {}),
                    error: res.error,
                  },
            );
          } catch (cause) {
            await mb.enqueueSignal({
              type: 'ws_op.synced',
              ok: false,
              error: makeError('INTERNAL_ERROR', cause instanceof Error ? cause.message : String(cause)),
            });
          }
        } else if (eff.op === 'update_target') {
          if (eff.targetBranch) {
            await ops.updateTargetBranch?.({
              leaseId: eff.leaseId,
              workspaceId: eff.workspaceId,
              targetBranch: eff.targetBranch,
            });
          }
        } else if (eff.op === 'land') {
          const leaseState = mb.getState();
          const targetBranch = eff.targetBranch ?? leaseState.targetBranch;
          const commitContext = this.buildLandingCommitContext(leaseState.owner);
          try {
            const res = await ops.land({
              leaseId: eff.leaseId,
              workspaceId: eff.workspaceId,
              style: eff.style ?? 'squash',
              ...(targetBranch ? { targetBranch } : {}),
              ...(leaseState.mount ? { mount: leaseState.mount } : {}),
              ...(eff.commitMessage !== undefined ? { commitMessage: eff.commitMessage } : {}),
              ...(commitContext ? { commitContext } : {}),
              onRepoDone: (relPath) => {
                void mb.enqueueSignal({ type: 'ws_op.land_repo_done', relPath });
              },
            });
            await mb.enqueueSignal({ type: 'ws_op.landed', result: res });
          } catch (cause) {
            await mb.enqueueSignal({
              type: 'ws_op.landed',
              result: {
                ok: false,
                kind: 'blocked',
                error: makeError('INTERNAL_ERROR', cause instanceof Error ? cause.message : String(cause)),
              },
            });
          }
        } else if (eff.op === 'abort_landing') {
          await ops.abortLanding({ leaseId: eff.leaseId, workspaceId: eff.workspaceId });
        } else if (eff.op === 'release') {
          const leaseState = mb.getState();
          try {
            await ops.release({
              leaseId: eff.leaseId,
              workspaceId: eff.workspaceId,
              dirty: eff.dirty ?? 'discard',
              ...(eff.deleteBranch !== undefined ? { deleteBranch: eff.deleteBranch } : {}),
              ...(leaseState.mount ? { mount: leaseState.mount } : {}),
            });
            await mb.enqueueSignal({ type: 'ws_op.released' });
          } catch (cause) {
            await mb.enqueueSignal({
              type: 'ws_op.released',
              error: makeError(
                'WORKTREE_RELEASE_FAILED',
                cause instanceof Error ? cause.message : String(cause),
              ),
            });
          }
        } else if (eff.op === 'verify') {
          try {
            const savedMount = mb.getState().mount;
            const res = await ops.verify({
              leaseId: eff.leaseId,
              workspaceId: eff.workspaceId,
              ...(savedMount ? { mount: savedMount } : {}),
            });
            if (!res.intact && res.unconfirmed) throw new Error(res.unconfirmed);
            if (!res.intact) {
              await mb.enqueueSignal({ type: 'ws_op.released', reason: 'missing' });
            } else if (res.mount) {
              await mb.enqueueSignal({ type: 'ws_op.mounted', ok: true, mount: res.mount });
            }
          } catch (cause) {
            const error = makeError('INTERNAL_ERROR', cause instanceof Error ? cause.message : String(cause));
            console.error(`[lease:${eff.leaseId}] verify failed:`, cause);
            const leaseState = mb.getState();
            if (leaseState.status === 'mounting') {
              await mb.enqueueSignal({ type: 'ws_op.mounted', ok: false, error });
            } else if (leaseState.status === 'syncing') {
              await mb.enqueueSignal({ type: 'ws_op.synced', ok: false, error });
            } else if (leaseState.status === 'landing') {
              await mb.enqueueSignal({
                type: 'ws_op.landed',
                result: { ok: false, kind: 'blocked', error },
              });
            } else if (leaseState.status === 'releasing') {
              await mb.enqueueSignal({
                type: 'ws_op.released',
                error,
              });
            }
          }
        }
        return;
      }
      case 'notify_owner_bound': {
        if (eff.owner.kind === 'work') {
          const workMb = this.getOrCreateWorkMailbox(eff.owner.workId);
          if (eff.error) {
            await workMb.enqueueSignal({
              type: 'workspace.mount_failed',
              workspaceId: eff.workspaceId,
              error: eff.error,
            });
            return;
          }
          const ws = this.ports.compileEnv.getWorkspace(eff.workspaceId);
          await workMb.enqueueSignal({
            type: 'workspace.bound',
            workspaceId: eff.workspaceId,
            leaseId: eff.cwd ? eff.leaseId : null,
            cwd: eff.cwd ?? ws?.rootPath ?? '.',
          });
        }
        return;
      }
    }
  }
  private repairLease(plan: PlanState, id: PlanNodeId) {
    const n = plan.nodes.find((n) => n.id === id);
    if (!n?.repairOf) return;
    const lease = this.failureLease(plan, n.repairOf);
    const original = plan.nodes.find((x) => x.id === n.repairOf);
    if (
      !lease &&
      (original?.failedLeaseId ||
        original?.kind === 'branch_merge' ||
        (original && 'leaseId' in original && original.leaseId))
    )
      throw new Error('失败来源分支已失效，请重新选择现场');
    if (
      lease &&
      (!lease.mount?.effectiveCwd ||
        !['conflict', 'mounted', 'blocked'].includes(lease.status) ||
        lease.workspaceId !==
          (n.workspaceId ?? plan.defaultWorkspaceId ?? this.ports.compileEnv.getDefaultWorkspaceId()))
    )
      throw new Error('修复节点的原分支或工作目录不可用');
    return lease;
  }

  private async verifiedRepairLease(plan: PlanState, id: PlanNodeId) {
    const lease = this.repairLease(plan, id);
    return this.verifyFailureMount(lease);
  }
  private async verifyFailureMount(lease: LeaseState | undefined) {
    if (!lease) return;
    const live = await this.ports.workspaceOps?.verify({ leaseId: lease.id, workspaceId: lease.workspaceId });
    if (
      !live?.intact ||
      (live.mount &&
        (live.mount.repos.length !== lease.mount?.repos.length ||
          live.mount.effectiveCwd !== lease.mount?.effectiveCwd ||
          live.mount.repos.some(
            (repo) =>
              !lease.mount?.repos.some(
                (saved) => saved.worktreePath === repo.worktreePath && saved.branch === repo.branch,
              ),
          )))
    ) {
      throw new Error('修复来源工作树已丢失或发生变化，请检查原分支');
    }
    return lease;
  }

  // Keep diagnostics out of human notes, display inputs and manual retry text.
  private repairBrief(state: PlanState, anchor: PlanNode) {
    const info = failedAttempt(state, anchor);
    const lease = this.failureLease(state, anchor.id);
    const related = state.edges.filter((e) => e.from === anchor.id || e.to === anchor.id);
    const context = {
      失败节点: anchor.title,
      失败原因: info.message,
      冲突文件: info.conflictFiles,
      执行记录: info,
      工作目录:
        lease?.mount?.effectiveCwd ??
        this.ports.compileEnv.getWorkspace(
          anchor.workspaceId ?? state.defaultWorkspaceId ?? this.ports.compileEnv.getDefaultWorkspaceId()!,
        )?.rootPath,
      来源分支: lease?.branchName,
      目标分支: 'targetBranch' in anchor ? anchor.targetBranch : lease?.targetBranch,
      租约状态: lease?.status,
      上下游: related.map((e) => {
        const n = state.nodes.find((n) => n.id === (e.from === anchor.id ? e.to : e.from));
        return {
          方向: e.from === anchor.id ? '下游' : '上游',
          名称: n?.title,
          类型: n?.kind,
          状态: n?.status,
        };
      }),
      产物: anchor.artifactRefs ?? [],
      交付摘要: anchor.deliverySummary?.slice(-3000) ?? '暂无交付摘要',
    };

    return { attemptId: info.attemptId, text: JSON.stringify(context) };
  }

  private failureLease(plan: PlanState, id: PlanNodeId) {
    const n = plan.nodes.find((n) => n.id === id);
    if (n?.failedLeaseId) return this.leaseMailboxes.get(n.failedLeaseId)?.getState();
    if (n?.kind === 'branch_merge') {
      const remaining = n.sourceLeaseIds?.filter((i) => !n.mergedLeaseIds?.includes(i));
      return remaining?.length === 1 ? this.leaseMailboxes.get(remaining[0]!)?.getState() : undefined;
    }
    if (n && 'leaseId' in n && n.leaseId) return this.leaseMailboxes.get(n.leaseId)?.getState();
    return (
      (n?.kind === 'work' && n.workId ? this.findActiveWorkLease(n.workId) : undefined) ??
      resolveInheritedBranchLease(plan, id, this.getActiveLeasesMap())?.lease ??
      this.findActivePlanLease(plan.id, n?.workspaceId ?? plan.defaultWorkspaceId)
    );
  }
  private expandInstruction(text: string, workspaceId?: WorkspaceId): string {
    const ids = new Set(findDynamicPromptRefs(text).map((m) => m.ref));
    if (!ids.size) return text;
    const prompts = [...ids].flatMap((id) => {
      const content = this.ports.relayPrompt
        ? this.ports.relayPrompt(id, workspaceId)
        : this.ports.compileEnv.getPrompt?.(id, workspaceId);
      return content?.trim() ? [{ id, title: id, content }] : [];
    });
    const result = expandDynamicPromptRefs(text, prompts);
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
  }

  private executePlanEffect(eff: PlanEffect): Promise<void> {
    if (
      eff.kind === 'spawn_work' ||
      eff.kind === 'spawn_run' ||
      eff.kind === 'execute_branch_merge' ||
      eff.kind === 'execute_land'
    )
      return this.trackRepairUser(eff, () => this.runPlanEffect(eff)).catch((cause) => {
        const message = cause instanceof Error ? cause.message : String(cause);
        const target = this.getOrCreatePlanMailbox(eff.planId);
        if (eff.kind === 'spawn_work' || eff.kind === 'spawn_run')
          return target.enqueueSignal({
            type: 'node.execution_failed',
            planNodeId: eff.planNodeId,
            message,
          });
        return target.enqueueSignal({
          type: 'land.failed',
          planNodeId: eff.planNodeId,
          errorCode: 'NODE_INTERRUPTED',
          errorMessage: `合入异常：${message}`,
        });
      });

    return this.runPlanEffect(eff);
  }
  /** Preparing a dispatch takes time. The node may be gone, replaced or retried by the end of it. */
  private isDispatchCurrent(eff: {
    readonly planId: PlanId;
    readonly planNodeId: PlanNodeId;
    readonly dispatchKey?: string;
  }): boolean {
    const plan = this.getPlan(eff.planId);
    if (!plan || plan.status === 'done' || plan.status === 'cancelled') return false;
    const node = plan.nodes.find((n) => n.id === eff.planNodeId);
    if (!node || node.draft || ['archived', 'superseded', 'cancelled'].includes(node.status)) return false;
    return eff.dispatchKey === undefined || node.dispatchKey === eff.dispatchKey;
  }

  private async runPlanEffect(eff: PlanEffect): Promise<void> {
    switch (eff.kind) {
      case 'spawn_work': {
        const planMb = this.getOrCreatePlanMailbox(eff.planId);
        const planStateBefore = planMb.getState();
        const existingNode = planStateBefore.nodes.find((n) => n.id === eff.planNodeId);
        const existingLinkedWork =
          existingNode?.kind === 'work' && existingNode.workId
            ? this.workMailboxes.get(existingNode.workId)?.getState()
            : undefined;
        const existingByDispatch =
          eff.dispatchKey !== undefined
            ? [...this.workMailboxes.values()]
                .map((m) => m.getState())
                .find((ws) => ws.lastSeq > 0 && ws.dispatchKey === eff.dispatchKey)
            : undefined;
        const matchedWork = existingLinkedWork ?? existingByDispatch;
        if (matchedWork && matchedWork.lastSeq > 0) {
          this.planWorkLinks.set(matchedWork.id, { planId: eff.planId, planNodeId: eff.planNodeId });
          if (matchedWork.status === 'draft') {
            await this.dispatch({ type: 'work.start', workId: matchedWork.id });
          }
          await planMb.enqueueSignal({
            type: 'work.linked_status',
            planNodeId: eff.planNodeId,
            workId: matchedWork.id,
            workStatus: this.workMailboxes.get(matchedWork.id)?.getState().status ?? matchedWork.status,
          });
          return;
        }
        const dispatchGuardKey = eff.dispatchKey
          ? `work:${eff.planId}:${eff.planNodeId}:${eff.dispatchKey}`
          : undefined;
        if (dispatchGuardKey) {
          if (this.dispatchedPlanEffects.has(dispatchGuardKey)) return;
          this.dispatchedPlanEffects.add(dispatchGuardKey);
        }
        const workId = this.ports.ids.next('work');
        const resolvedSpawnWsId = eff.workspaceId ?? this.ports.compileEnv.getDefaultWorkspaceId();
        const goal = this.expandInstruction(eff.goal, resolvedSpawnWsId);
        const cEnv = this.ports.compileEnv.getCompileEnv(resolvedSpawnWsId);
        const useTemplate = Boolean(
          eff.flowId && cEnv.templates && Object.hasOwn(cEnv.templates, eff.flowId),
        );
        const planState = this.planMailboxes.get(eff.planId)?.getState();
        const sourceNode = planState?.nodes.find((n) => n.id === eff.planNodeId);
        const pinned = sourceNode?.kind === 'work' ? sourceNode.templateSnapshot : undefined;
        const explicitAgent = sourceNode?.kind === 'work' ? sourceNode.agentId : undefined;
        // Historical canvas references may outlive their workspace definitions.
        // Never replace an explicit missing target with the first available worker.
        const missing =
          eff.flowId && !useTemplate && !pinned
            ? '子规划「' + eff.flowId + '」'
            : !eff.flowId &&
                explicitAgent &&
                explicitAgent !== ASSISTANT_AGENT_ID &&
                cEnv.agents[explicitAgent]?.status !== 'valid'
              ? '智能体「' + explicitAgent + '」'
              : undefined;
        if (
          missing &&
          !eff.inlineFlow &&
          !(eff.nodeId && this.ports.federationRouter?.isRemoteNode(eff.nodeId))
        ) {
          await this.getOrCreatePlanMailbox(eff.planId).enqueueSignal({
            type: 'work.linked_status',
            planNodeId: eff.planNodeId,
            workId,
            workStatus: 'failed',
            deliverySummary: missing + '已删除或不可用，请恢复原配置后重试，或另选执行方式新建任务。',
          });
          return;
        }
        const firstValidWorkerAgent = Object.values(cEnv.agents).find(
          (a) => a.status === 'valid' && (a.id as string) !== (STUDIO_GUIDE_AGENT_ID as string),
        )?.id;
        const requestedAgent = eff.agentId;
        const resolvedAgentId: string | undefined =
          requestedAgent &&
          requestedAgent !== ASSISTANT_AGENT_ID &&
          cEnv.agents[requestedAgent]?.status === 'valid'
            ? requestedAgent
            : firstValidWorkerAgent;
        const templateDoc =
          eff.inlineFlow ??
          pinned ??
          (eff.flowId ? (cEnv.templates?.[eff.flowId] as FlowDocument | undefined) : undefined);
        const effectiveExecMode =
          eff.executionMode === 'target_direct'
            ? 'target_direct'
            : (templateDoc?.executionMode ?? eff.executionMode ?? 'inherit');
        const nodeContext = planState
          ? await this.planContext(planState, eff.planNodeId, eff.goal)
          : undefined;
        const repairLease = await this.verifiedRepairLease(planStateBefore, eff.planNodeId);
        const inherited = repairLease
          ? getActiveBranchFromLease(repairLease)
          : planState && effectiveExecMode !== 'target_direct'
            ? resolveInheritedBranchLease(planState, eff.planNodeId, this.getActiveLeasesMap())
            : undefined;
        const isTargetDirect =
          (!repairLease && effectiveExecMode === 'target_direct') ||
          (!inherited && eff.canvasIsolation === 'direct');
        if (
          !isTargetDirect &&
          !inherited &&
          resolvedSpawnWsId &&
          this.ports.compileEnv.getWorkspace(resolvedSpawnWsId)?.isolation === 'worktree' &&
          eff.canvasIsolation === 'parallel' &&
          planState?.settings.autoMergeToParentBranch !== false
        ) {
          await this.ensureParentPlanLeaseMounted(eff.planId, resolvedSpawnWsId);
        }
        const planLease =
          inherited?.lease ??
          (resolvedSpawnWsId ? this.findActivePlanLease(eff.planId, resolvedSpawnWsId) : undefined);
        const hasParentPlanBranch = Boolean(!isTargetDirect && planLease);
        const wsCfg = resolvedSpawnWsId ? this.ports.compileEnv.getWorkspace(resolvedSpawnWsId) : undefined;
        const targetBranch =
          planLease?.targetBranch ??
          planLease?.mount?.repos[0]?.targetBranch ??
          wsCfg?.worktree?.defaultBaseBranch ??
          'main';
        const planBranch = planLease?.branchName ?? planLease?.mount?.repos[0]?.branch;

        // Keep the delivery directory available even to steps that opt out of outer inputs.
        const workNote = templateDoc?.nodes.some((n) => n.takeInputs !== undefined)
          ? nodeContext?.directory
          : nodeContext?.text;
        const gitContextLines: string[] = [
          '[执行环境与 Git 上下文]',
          `- 目标主线分支：${targetBranch}`,
          ...(inherited
            ? [`- 当前执行分支：${inherited.branchName}，仅在工作目录 ${inherited.effectiveCwd} 中修改文件。`]
            : planBranch
              ? [`- 所属规划分支：${planBranch}`]
              : []),
          isTargetDirect
            ? `- 执行模式：target_direct（直接在目标分支 ${targetBranch} 主工作区执行，非独立 worktree；请勿自行切分支或执行 lease.land）`
            : inherited
              ? '- 使用上游分支工作树，完成后由画布合回分支。'
              : eff.canvasIsolation === 'parallel'
                ? `- 执行模式：parallel（独立子工作区，完成后由平台自动合入规划分支 ${planBranch ?? targetBranch}；勿自行修改无关公共文件或直接合回 ${targetBranch}）`
                : `- 执行模式：${eff.canvasIsolation}`,
          ...(workNote ? [workNote] : []),
        ];
        const contextBlock = `\n\n${gitContextLines.join('\n')}`;
        const branchTaskPrompt = `任务目标（${eff.title}）：\n${goal}${contextBlock}`;
        const steps: LinearSource['steps'][number][] = [
          {
            kind: 'task',
            id: asNodeId('n1'),
            name: eff.title,
            executor: resolvedAgentId
              ? {
                  kind: 'agent',
                  agentRef: asAgentId(resolvedAgentId) as never,
                  prompt: { template: '{{work.goal}}' },
                }
              : { kind: 'simulated' },
            ...(resolvedSpawnWsId ? { workspace: resolvedSpawnWsId } : {}),
            ...(!isTargetDirect && (eff.canvasIsolation === 'parallel' || hasParentPlanBranch)
              ? { autoMount: true }
              : {}),
          },
          ...(eff.includeGate !== false
            ? [{ kind: 'gate' as const, id: asNodeId('g1'), name: 'Review' }]
            : []),
        ];
        const cmd: AnyCommand = {
          type: 'work.create',
          workId,
          title: eff.title,
          ...(resolvedSpawnWsId ? { workspaceId: resolvedSpawnWsId } : {}),
          goal: branchTaskPrompt,
          source:
            eff.inlineFlow || pinned
              ? { kind: 'document', document: (eff.inlineFlow ?? pinned)! }
              : useTemplate
                ? { kind: 'template', ref: eff.flowId! }
                : { kind: 'linear', steps },
          ...(useTemplate || eff.inlineFlow || pinned
            ? {
                input: {
                  ...(sourceNode?.kind === 'work' ? sourceNode.flowInput : {}),
                  goal: branchTaskPrompt,
                },
              }
            : {}),
          ...(eff.dispatchKey !== undefined ? { dispatchKey: eff.dispatchKey } : {}),
        };
        if (!this.isDispatchCurrent(eff)) return;
        if (eff.nodeId && this.ports.federationRouter?.isRemoteNode(eff.nodeId)) {
          this.planWorkLinks.set(workId, { planId: eff.planId, planNodeId: eff.planNodeId });
          const res = await this.ports.federationRouter.dispatchRemote({
            targetNodeId: eff.nodeId,
            command: cmd,
            idempotencyKey: `plan-spawn-${eff.planNodeId}-${workId}`,
          });
          if (res.ok) {
            await this.ports.federationRouter.dispatchRemote({
              targetNodeId: eff.nodeId,
              command: { type: 'work.start', workId },
              idempotencyKey: `plan-start-${eff.planNodeId}-${workId}`,
            });
            await this.getOrCreatePlanMailbox(eff.planId).enqueueSignal({
              type: 'work.linked_status',
              planNodeId: eff.planNodeId,
              workId,
              workStatus: 'running',
            });
          } else {
            this.planWorkLinks.delete(workId);
            await planMb.enqueueSignal({
              type: 'node.execution_failed',
              planNodeId: eff.planNodeId,
              message: `远端节点未接受任务：${res.error.message}`,
            });
          }
          return;
        }
        this.planWorkLinks.set(workId, { planId: eff.planId, planNodeId: eff.planNodeId });
        const created = await this.dispatch(cmd);
        if (created.ok) {
          if (!this.isDispatchCurrent(eff)) {
            this.planWorkLinks.delete(workId);
            await this.dispatch({ type: 'work.cancel', workId, reason: '规划节点已移除或已重新执行' });
            return;
          }
          await this.dispatch({ type: 'work.start', workId });
          await this.getOrCreatePlanMailbox(eff.planId).enqueueSignal({
            type: 'work.linked_status',
            planNodeId: eff.planNodeId,
            workId,
            workStatus: this.workMailboxes.get(workId)?.getState().status ?? 'running',
          });
        } else {
          this.planWorkLinks.delete(workId);
          await this.getOrCreatePlanMailbox(eff.planId).enqueueSignal({
            type: 'node.execution_failed',
            planNodeId: eff.planNodeId,
            message: created.error.message,
            ...(inherited ? { failedLeaseId: inherited.leaseId } : {}),
            ...(inherited?.lease.landing?.conflictFiles
              ? { conflictFiles: inherited.lease.landing.conflictFiles }
              : {}),
          });
        }
        return;
      }

      case 'spawn_run': {
        const planMb = this.getOrCreatePlanMailbox(eff.planId);
        const planState = planMb.getState();
        const existingNode = planState.nodes.find((n) => n.id === eff.planNodeId);
        // Neither old wishes nor tree nodes are run by the ordinary scheduler.
        if (existingNode?.wish || existingNode?.wishTree) return;
        const existingLinkedRun =
          existingNode?.kind === 'run' && existingNode.runId
            ? this.runMailboxes.get(existingNode.runId)?.getState()
            : undefined;
        const existingByDispatch =
          eff.dispatchKey !== undefined
            ? [...this.runMailboxes.values()]
                .map((m) => m.getState())
                .find((rs) => rs.lastSeq > 0 && rs.dispatchKey === eff.dispatchKey)
            : undefined;
        const matchedRun = existingLinkedRun ?? existingByDispatch;
        if (matchedRun && matchedRun.lastSeq > 0) {
          this.planRunLinks.set(matchedRun.id, { planId: eff.planId, planNodeId: eff.planNodeId });
          if (matchedRun.turns.length === 0 && matchedRun.status !== 'closed') {
            const { text: upstreamCtx, receipt } = await this.planContext(
              planState,
              eff.planNodeId,
              eff.goal,
            );
            const goal = this.expandInstruction(
              eff.goal,
              eff.workspaceId ?? this.ports.compileEnv.getDefaultWorkspaceId(),
            );
            const finalPrompt = upstreamCtx ? `${upstreamCtx}\n\n---\n${goal}` : goal;
            if (!this.isDispatchCurrent(eff)) return;
            const sent = await this.dispatch({
              type: 'run.send',
              runId: matchedRun.id,
              text: finalPrompt,
              ...(eff.images?.length || receipt.files.length
                ? { images: inputImages(receipt.files, eff.images) }
                : {}),
            });
            if (!sent.ok) {
              await planMb.enqueueSignal({
                type: 'run.linked_status',
                planNodeId: eff.planNodeId,
                runId: matchedRun.id,
                nodeStatus: 'failed',
                deliverySummary: `任务消息发送失败：${sent.error.message}`,
              });
              return;
            }
          }
          const latestRun = this.runMailboxes.get(matchedRun.id)?.getState() ?? matchedRun;
          const derivedStatus = linkedRunStatus(latestRun) ?? 'running';
          await planMb.enqueueSignal({
            type: 'run.linked_status',
            planNodeId: eff.planNodeId,
            runId: latestRun.id,
            nodeStatus: derivedStatus,
            ...linkedReplyFields(latestRun),
            turnCount: latestRun.turns.length,
          });
          return;
        }
        const dispatchGuardKey = eff.dispatchKey
          ? `run:${eff.planId}:${eff.planNodeId}:${eff.dispatchKey}`
          : undefined;
        if (dispatchGuardKey) {
          if (this.dispatchedPlanEffects.has(dispatchGuardKey)) return;
          this.dispatchedPlanEffects.add(dispatchGuardKey);
        }
        const resolvedWsId = eff.workspaceId ?? this.ports.compileEnv.getDefaultWorkspaceId();
        if (!resolvedWsId) {
          await planMb.enqueueSignal({
            type: 'run.linked_status',
            planNodeId: eff.planNodeId,
            runId: asRunId(`missing_ws_${eff.planNodeId}`),
            nodeStatus: 'failed',
            deliverySummary: '未配置工作区，无法启动对话节点',
          });
          return;
        }
        const cEnv = this.ports.compileEnv.getCompileEnv(resolvedWsId);
        const firstValidWorkerAgent = Object.values(cEnv.agents).find(
          (a) => a.status === 'valid' && (a.id as string) !== (STUDIO_GUIDE_AGENT_ID as string),
        )?.id;
        const resolvedAgentId =
          eff.agentId && eff.agentId !== ASSISTANT_AGENT_ID
            ? cEnv.agents[eff.agentId]?.status === 'valid'
              ? eff.agentId
              : undefined
            : firstValidWorkerAgent;
        if (!resolvedAgentId) {
          await planMb.enqueueSignal({
            type: 'run.linked_status',
            planNodeId: eff.planNodeId,
            runId: this.ports.ids.next('run'),
            nodeStatus: 'failed',
            deliverySummary: eff.agentId
              ? '智能体「' + eff.agentId + '」已删除或不可用，请恢复原配置后重试，或另选智能体新建对话。'
              : '未找到可用的执行智能体',
          });
          return;
        }

        const activeLeases = this.getActiveLeasesMap();
        const inherited =
          getActiveBranchFromLease(await this.verifiedRepairLease(planState, eff.planNodeId)) ??
          resolveInheritedBranchLease(planState, eff.planNodeId, activeLeases);
        const wsCfg = this.ports.compileEnv.getWorkspace(resolvedWsId);
        const effectiveCwd = inherited?.effectiveCwd ?? wsCfg?.rootPath ?? '.';

        const { text: upstreamCtx, receipt } = await this.planContext(planState, eff.planNodeId, eff.goal);
        const goal = this.expandInstruction(
          eff.goal,
          eff.workspaceId ?? this.ports.compileEnv.getDefaultWorkspaceId(),
        );
        const finalPrompt = upstreamCtx ? `${upstreamCtx}\n\n---\n${goal}` : goal;

        if (!this.isDispatchCurrent(eff)) return;
        const runId = this.ports.ids.next('run');
        this.planRunLinks.set(runId, { planId: eff.planId, planNodeId: eff.planNodeId });

        const createRes = await this.dispatch({
          type: 'run.create',
          runId,
          agentId: asAgentId(resolvedAgentId),
          workspaceId: resolvedWsId,
          title: eff.title,
          cwd: effectiveCwd,
          planId: eff.planId,
          planNodeId: eff.planNodeId,
          ...(inherited ? { leaseId: inherited.leaseId } : {}),
          ...(eff.dispatchKey !== undefined ? { dispatchKey: eff.dispatchKey } : {}),
        });
        if (!createRes.ok) {
          this.planRunLinks.delete(runId);
          await planMb.enqueueSignal({
            type: 'run.linked_status',
            planNodeId: eff.planNodeId,
            runId,
            nodeStatus: 'failed',
            deliverySummary: createRes.error.message,
          });
          return;
        }

        await planMb.enqueueSignal({
          type: 'run.linked_status',
          planNodeId: eff.planNodeId,
          runId,
          nodeStatus: 'running',
          ...(inherited ? { leaseId: inherited.leaseId } : {}),
        });

        if (!this.isDispatchCurrent(eff)) {
          this.planRunLinks.delete(runId);
          await this.dispatch({ type: 'run.close', runId, reason: '规划节点已移除或已重新执行' });
          return;
        }
        const sent = await this.dispatch({
          type: 'run.send',
          runId,
          text: finalPrompt,
          ...(eff.images?.length || receipt.files.length
            ? { images: inputImages(receipt.files, eff.images) }
            : {}),
        });
        if (!sent.ok)
          await planMb.enqueueSignal({
            type: 'run.linked_status',
            planNodeId: eff.planNodeId,
            runId,
            nodeStatus: 'failed',
            deliverySummary: `任务消息发送失败：${sent.error.message}`,
          });
        return;
      }

      case 'execute_branch_fork': {
        const planMb = this.getOrCreatePlanMailbox(eff.planId);
        const planState = planMb.getState();
        const wsId =
          eff.workspaceId ?? planState.defaultWorkspaceId ?? this.ports.compileEnv.getDefaultWorkspaceId();
        if (!wsId) {
          await planMb.enqueueSignal({
            type: 'branch_fork.synced',
            planNodeId: eff.planNodeId,
            nodeStatus: 'failed',
            errorMessage: '未配置工作区，无法拉出分支',
          });
          return;
        }
        const wsCfg = this.ports.compileEnv.getWorkspace(wsId);
        // GIT-M11 / PLAN-C05: Hard block branch_fork when workspace does not enable Git worktree
        if (wsCfg?.isolation !== 'worktree') {
          await planMb.enqueueSignal({
            type: 'branch_fork.synced',
            planNodeId: eff.planNodeId,
            nodeStatus: 'failed',
            errorMessage: '当前工作区未开启 Git 独立工作树，无法拉出分支。请前往工作区设置开启后重试。',
          });
          return;
        }
        const defaultBaseBranch = wsCfg?.worktree?.defaultBaseBranch ?? 'main';
        const activeLeases = mountedPlanLeases(planState, wsId, this.getActiveLeasesMap());
        const inheritedRes = resolveInheritedBranchLeaseDetailed(planState, eff.planNodeId, activeLeases);
        const explicitBase = eff.baseBranch?.trim() || undefined;
        // GIT-M03: Ambiguous upstream branch sources must block instead of guessing a parent branch
        if (!explicitBase && inheritedRes.kind === 'ambiguous') {
          const names = inheritedRes.branches.map((b) => b.branchName ?? b.leaseId).join('、');
          await planMb.enqueueSignal({
            type: 'branch_fork.synced',
            planNodeId: eff.planNodeId,
            nodeStatus: 'failed',
            errorMessage: `上游存在多个活跃分支（${names}），无法自动判断切出父分支，请显式指定目标基准分支。`,
          });
          return;
        }
        const parentInfo = inheritedRes.kind === 'single' ? inheritedRes.info : undefined;
        const planLease = this.findActivePlanLease(eff.planId, wsId);
        const planSource = planLease ? getActiveBranchFromLease(activeLeases.get(planLease.id)) : undefined;
        const rootBranch = planSource?.branchName ?? defaultBaseBranch;
        const baseBranch = explicitBase ?? parentInfo?.branchName ?? rootBranch;
        const matchedParent =
          parentInfo?.branchName === baseBranch
            ? parentInfo
            : planSource?.branchName === baseBranch
              ? planSource
              : undefined;
        const lostParent = planState.edges.some((edge) => {
          if (edge.to !== eff.planNodeId || edge.draft) return false;
          const source = planState.nodes.find((node) => node.id === edge.from);
          return source?.kind === 'branch_fork' && (!source.leaseId || !activeLeases.has(source.leaseId));
        });
        if (
          lostParent ||
          (!matchedParent && (baseBranch !== defaultBaseBranch || (planLease && !planSource)))
        ) {
          await planMb.enqueueSignal({
            type: 'branch_fork.synced',
            planNodeId: eff.planNodeId,
            nodeStatus: 'failed',
            errorMessage: '所选分支来源已失效，请重新选择当前画布的有效分支。',
          });
          return;
        }
        // GIT-M06: Apply workspace branchPrefix when generating default branch name
        const branchName =
          eff.branchName?.trim() ||
          formatWorkspaceBranchName(wsCfg, `${eff.planId.slice(-6)}-${eff.planNodeId.slice(-4)}`);

        const leaseId = this.ports.ids.next('lease');
        this.planNodeLeaseLinks.set(leaseId, { planId: eff.planId, planNodeId: eff.planNodeId });

        await planMb.enqueueSignal({
          type: 'branch_fork.synced',
          planNodeId: eff.planNodeId,
          nodeStatus: 'running',
          leaseId,
          branchName,
          baseBranch,
          targetBranch: baseBranch,
          errorMessage: null,
        });

        const settled = new Promise<LeaseState>((resolve) => {
          this.leaseLandWaiters.set(leaseId, resolve);
        });
        const mountRes = await this.dispatch({
          type: 'lease.mount',
          leaseId,
          owner: { kind: 'plan', planId: eff.planId },
          workspaceId: wsId,
          strategy: 'worktree',
          branchName,
          targetBranch: baseBranch,
          ...(matchedParent
            ? {
                parent: {
                  leaseId: matchedParent.leaseId,
                  forkId: asNodeId(eff.planNodeId),
                  branch: matchedParent.branchName ?? baseBranch,
                },
                parentBranch: matchedParent.branchName ?? baseBranch,
                targetBranchLocked: true,
              }
            : {}),
        });
        if (!mountRes.ok) {
          this.leaseLandWaiters.delete(leaseId);
          this.planNodeLeaseLinks.delete(leaseId);
          await planMb.enqueueSignal({
            type: 'branch_fork.synced',
            planNodeId: eff.planNodeId,
            nodeStatus: 'failed',
            branchName,
            baseBranch,
            targetBranch: baseBranch,
            errorMessage: mountRes.error.message,
          });
          return;
        }
        const afterImmediate = this.leaseMailboxes.get(leaseId)?.getState();
        let finalLease: LeaseState;
        if (
          afterImmediate &&
          afterImmediate.status !== 'waiting_slot' &&
          afterImmediate.status !== 'mounting'
        ) {
          this.leaseLandWaiters.delete(leaseId);
          finalLease = afterImmediate;
        } else {
          finalLease = await settled;
        }

        if (finalLease.status === 'mounted') {
          await planMb.enqueueSignal({
            type: 'branch_fork.synced',
            planNodeId: eff.planNodeId,
            nodeStatus: 'completed',
            leaseId: finalLease.id,
            branchName: finalLease.branchName ?? branchName,
            baseBranch,
            targetBranch: finalLease.targetBranch ?? baseBranch,
            ...(finalLease.mount?.effectiveCwd ? { effectiveCwd: finalLease.mount.effectiveCwd } : {}),
            errorMessage: null,
          });
        } else {
          await planMb.enqueueSignal({
            type: 'branch_fork.synced',
            planNodeId: eff.planNodeId,
            nodeStatus: 'failed',
            leaseId: finalLease.id,
            branchName,
            baseBranch,
            targetBranch: baseBranch,
            errorMessage: finalLease.error?.message ?? '拉出分支失败',
          });
        }
        return;
      }

      case 'execute_branch_merge': {
        const mb = this.getOrCreatePlanMailbox(eff.planId);
        const planState = mb.getState();
        const wsId =
          eff.workspaceId ?? planState.defaultWorkspaceId ?? this.ports.compileEnv.getDefaultWorkspaceId();
        const wsCfg = wsId ? this.ports.compileEnv.getWorkspace(wsId) : undefined;
        const defaultBaseBranch = wsCfg?.worktree?.defaultBaseBranch ?? 'main';
        let resolved = collectUpstreamBranchLeasesForMerge(
          planState,
          eff.planNodeId,
          this.getActiveLeasesMap(),
          defaultBaseBranch,
        );

        const mergeNode = planState.nodes.find((n) => n.id === eff.planNodeId);
        const done = new Set(mergeNode?.kind === 'branch_merge' ? mergeNode.mergedLeaseIds : []);
        if (mergeNode?.kind === 'branch_merge' && mergeNode.repairOf && mergeNode.sourceLeaseIds) {
          const active = this.getActiveLeasesMap();
          const remaining = mergeNode.sourceLeaseIds.filter((id) => !done.has(id));
          const approved = remaining
            .map((id) => getActiveBranchFromLease(active.get(id)))
            .filter((x) => x !== undefined);
          if (approved.length !== remaining.length || !mergeNode.targetBranch) {
            await mb.enqueueSignal({
              type: 'branch_merge.synced',
              planNodeId: eff.planNodeId,
              nodeStatus: 'failed',
              mergeErrorMessage: '原合回来源或授权已失效',
            });
            return;
          }
          resolved = { ...resolved, leases: approved, targetBranch: mergeNode.targetBranch };
        }
        const scope = { ...resolved, leases: resolved.leases.filter((item) => !done.has(item.leaseId)) };
        if (mergeNode?.kind === 'branch_merge' && mergeNode.parentOnly) {
          const active = wsId
            ? mountedPlanLeases(planState, wsId, this.getActiveLeasesMap())
            : new Map<LeaseId, LeaseState>();
          const validParent = [...active.values()].some(
            (lease) =>
              lease.status === 'mounted' &&
              lease.owner.kind === 'plan' &&
              lease.owner.planId === planState.id &&
              getActiveBranchFromLease(lease)?.branchName === scope.targetBranch,
          );
          if (
            !validParent ||
            planState.settings.autoMergeToParentBranch === false ||
            scope.targetBranch === defaultBaseBranch ||
            ['main', 'master'].includes(scope.targetBranch) ||
            scope.leases.some(
              (item) =>
                !item.lease.targetBranchLocked ||
                item.lease.parentBranch !== scope.targetBranch ||
                !planState.nodes.some(
                  (node) =>
                    node.kind === 'branch_fork' &&
                    node.leaseId === item.leaseId &&
                    node.relayOwner === mergeNode.relayOwner,
                ),
            )
          ) {
            await mb.enqueueSignal({
              type: 'branch_merge.synced',
              planNodeId: eff.planNodeId,
              nodeStatus: 'failed',
              mergeErrorMessage:
                '自动合回仅允许本轮新建分支合入当前规划已锁定的父分支，请人工核对来源和目标。',
            });
            return;
          }
        }
        const sources = [...done, ...scope.leases.map((l) => l.leaseId)];
        if (
          !scope.leases.length ||
          scope.leases.some((item) => item.lease.workspaceId !== (wsId ?? scope.leases[0]?.lease.workspaceId))
        ) {
          await mb.enqueueSignal({
            type: 'branch_merge.synced',
            planNodeId: eff.planNodeId,
            nodeStatus: 'failed',
            preflight: {
              checkedAtMs: this.ports.clock.nowMs(),
              ready: false,
              targetBranch: scope.targetBranch,
              ahead: 0,
              behind: 0,
              targetDirty: false,
              blockerMessage: '没有可合回的来源分支',
            },
            targetBranch: scope.targetBranch,
            sourceLeaseIds: [],
            mergeErrorMessage: '来源分支已失效，合回已停止',
          });
          return;
        }

        let failureSource = scope.leases[0]?.leaseId;
        const queueKey = (
          await Promise.all(scope.leases.map((item) => this.landingKeys(item.lease, scope.targetBranch)))
        ).flat();
        await mb.enqueueSignal({
          type: 'branch_merge.synced',
          planNodeId: eff.planNodeId,
          nodeStatus: 'running',
          mergeStatus: 'queued',
          targetBranch: scope.targetBranch,
          mergeConflictFiles: [],
          sourceLeaseIds: sources,
          mergeErrorMessage: null,
        });

        await this.enqueueOnTargetBranchQueue(
          queueKey,
          {
            leaseId: scope.leases[0]!.leaseId,
            targetBranch: scope.targetBranch,
            planId: eff.planId,
            planNodeId: eff.planNodeId,
          },
          async () => {
            if (this.recoveryStopped(eff.planId, eff.planNodeId)) return;
            const firstLease = scope.leases[0];
            let report: LandPreflightReport;
            if (this.ports.workspaceOps?.preflightLand && wsId && firstLease) {
              const reports: LandPreflightReport[] = [];
              for (const source of scope.leases) {
                failureSource = source.leaseId;
                const lockedTarget = source.lease.parentBranch ?? source.targetBranch;
                if (
                  source.branchName === scope.targetBranch ||
                  (source.lease.targetBranchLocked && lockedTarget && lockedTarget !== scope.targetBranch)
                ) {
                  reports.push({
                    checkedAtMs: this.ports.clock.nowMs(),
                    targetBranch: scope.targetBranch,
                    ...(source.branchName ? { sourceBranch: source.branchName } : {}),
                    ready: false,
                    ahead: 0,
                    behind: 0,
                    targetDirty: false,
                    blockerMessage:
                      source.branchName === scope.targetBranch
                        ? '来源分支不能作为自己的合回目标'
                        : `请合回已锁定的父分支 ${lockedTarget}`,
                  });
                  continue;
                }
                if (source.lease.status === 'conflict') {
                  reports.push({
                    checkedAtMs: this.ports.clock.nowMs(),
                    targetBranch: scope.targetBranch,
                    ready: true,
                    ahead: 0,
                    behind: 0,
                    targetDirty: false,
                  });
                  continue;
                }

                reports.push(
                  await this.ports.workspaceOps.preflightLand({
                    workspaceId: wsId,
                    leaseId: source.leaseId,
                    ...(source.branchName ? { branchName: source.branchName } : {}),
                    targetBranch: scope.targetBranch,
                    ...(source.effectiveCwd ? { worktreePath: source.effectiveCwd } : {}),
                  }),
                );
              }
              // Validate every source before the first write.
              const first = reports.find((r) => !r.ready) ?? reports[0]!;
              failureSource = scope.leases[reports.indexOf(first)]?.leaseId;
              report =
                reports.length === 1
                  ? first
                  : {
                      ...first,
                      alreadyLanded: reports.every((r) => r.alreadyLanded),
                      sourceBranch: scope.leases.map((l) => l.branchName ?? l.leaseId).join('、'),
                      ...(first.blockerMessage && first.sourceBranch
                        ? { blockerMessage: `${first.sourceBranch}：${first.blockerMessage}` }
                        : {}),
                    };
            } else {
              report = {
                checkedAtMs: this.ports.clock.nowMs(),
                ...(firstLease?.branchName ? { sourceBranch: firstLease.branchName } : {}),
                targetBranch: scope.targetBranch,
                ready: false,
                blockerMessage: !firstLease
                  ? '没有可合回的活跃来源分支，请检查上游拉出分支节点'
                  : '当前工作区无法执行合回体检',
                ahead: 0,
                behind: 0,
                targetDirty: false,
              };
              if (!this.ports.workspaceOps?.preflightLand) report = { ...report, ready: true };
            }
            if (!report.ready) {
              await mb.enqueueSignal({
                type: 'branch_merge.synced',
                planNodeId: eff.planNodeId,
                nodeStatus: 'failed',
                ...(failureSource ? { failedLeaseId: failureSource } : {}),
                mergeStatus: 'idle',
                preflight: report,
                mergeErrorMessage: report.blockerMessage ?? '目标分支校验未通过',
              });
              return;
            }
            await mb.enqueueSignal({
              type: 'branch_merge.synced',

              planNodeId: eff.planNodeId,
              nodeStatus: 'running',
              mergeStatus: 'merging',
              targetBranch: scope.targetBranch,
              sourceLeaseIds: sources,
              mergeErrorMessage: null,
            });

            const mergedNames: string[] = [...done];
            for (const item of scope.leases) {
              if (this.recoveryStopped(eff.planId, eff.planNodeId)) return;
              failureSource = item.leaseId;
              const latestLease = this.leaseMailboxes.get(item.leaseId)?.getState();
              if (!latestLease || latestLease.status === 'released') {
                await mb.enqueueSignal({
                  type: 'branch_merge.synced',
                  planNodeId: eff.planNodeId,
                  nodeStatus: 'failed',
                  ...(failureSource ? { failedLeaseId: failureSource } : {}),
                  mergeErrorMessage: '来源分支已释放',
                });
                return;
              }
              if (this.leaseLandWaiters.has(item.leaseId)) {
                await mb.enqueueSignal({
                  type: 'branch_merge.synced',
                  planNodeId: eff.planNodeId,
                  nodeStatus: 'failed',
                  ...(failureSource ? { failedLeaseId: failureSource } : {}),
                  mergeErrorMessage: '来源分支正在合入',
                });
                return;
              }
              if (this.recoveryStopped(eff.planId, eff.planNodeId)) return;
              const settled = new Promise<LeaseState>((resolve) => {
                this.leaseLandWaiters.set(item.leaseId, resolve);
              });
              const landRes = await this.dispatchDirect({
                type: latestLease.status === 'conflict' ? 'lease.continue_landing' : 'lease.land',
                leaseId: item.leaseId,
                seenSeq: latestLease.lastSeq,
                style: eff.style,
                releaseAfter: eff.releaseAfter,
                targetBranch: scope.targetBranch,
              });
              if (!landRes.ok) {
                this.leaseLandWaiters.delete(item.leaseId);
                await mb.enqueueSignal({
                  type: 'branch_merge.synced',
                  planNodeId: eff.planNodeId,
                  nodeStatus: 'failed',
                  ...(failureSource ? { failedLeaseId: failureSource } : {}),
                  mergeStatus: 'idle',

                  targetBranch: scope.targetBranch,
                  mergeErrorMessage: landRes.error.message,
                });
                return;
              }
              const finalLease = await settled;
              if (this.recoveryStopped(eff.planId, eff.planNodeId)) return;
              if (finalLease.status !== 'mounted' && finalLease.status !== 'released') {
                await mb.enqueueSignal({
                  type: 'branch_merge.synced',
                  planNodeId: eff.planNodeId,
                  nodeStatus: 'failed',
                  ...(failureSource ? { failedLeaseId: failureSource } : {}),
                  mergeStatus: finalLease.status === 'conflict' ? 'conflict' : 'idle',
                  targetBranch: scope.targetBranch,
                  ...(finalLease.landing?.conflictFiles
                    ? { mergeConflictFiles: finalLease.landing.conflictFiles }
                    : {}),
                  mergeErrorMessage:
                    finalLease.landing?.blockedError?.message ??
                    finalLease.error?.message ??
                    `合回 ${scope.targetBranch} 存在冲突或被阻塞`,
                });
                return;
              }
              done.add(item.leaseId);
              await mb.enqueueSignal({
                type: 'branch_merge.synced',
                planNodeId: eff.planNodeId,
                nodeStatus: 'running',
                mergeStatus: 'merging',
                sourceLeaseIds: sources,
                mergedLeaseIds: [...done],
              });
              mergedNames.push(item.branchName ?? item.leaseId);
            }

            await mb.enqueueSignal({
              type: 'branch_merge.synced',
              planNodeId: eff.planNodeId,
              nodeStatus: 'completed',
              mergeStatus: 'merged',
              targetBranch: scope.targetBranch,
              sourceLeaseIds: sources,
              mergedAtMs: this.ports.clock.nowMs(),
              deliverySummary: `已合回 ${mergedNames.join('、')} → ${scope.targetBranch}`,
              mergeErrorMessage: null,
            });
          },
        ).catch(async (cause) => {
          await mb.enqueueSignal({
            type: 'branch_merge.synced',
            planNodeId: eff.planNodeId,
            nodeStatus: 'failed',
            ...(failureSource ? { failedLeaseId: failureSource } : {}),
            mergeStatus: 'idle',
            mergeErrorMessage: `分支合入异常：${String(cause)}`,
          });
        });
        return;
      }

      case 'execute_land': {
        const mb = this.getOrCreatePlanMailbox(eff.planId);
        const planState = mb.getState();
        const wsId =
          eff.workspaceId ?? planState.defaultWorkspaceId ?? this.ports.compileEnv.getDefaultWorkspaceId();
        const wsCfg = wsId ? this.ports.compileEnv.getWorkspace(wsId) : undefined;
        const planLease = wsId ? this.findActivePlanLease(eff.planId, wsId) : undefined;
        const targetBranch =
          eff.targetBranch ??
          planLease?.targetBranch ??
          planLease?.mount?.repos[0]?.targetBranch ??
          wsCfg?.worktree?.defaultBaseBranch ??
          'main';
        const branchName = planLease?.branchName ?? planLease?.mount?.repos[0]?.branch;
        const worktreePath = planLease?.mount?.repos[0]?.worktreePath ?? planLease?.mount?.effectiveCwd;
        if (!planLease) {
          if (
            planState.nodes.some((n) => n.id === eff.planNodeId && n.failedAttempts?.some((t) => t.leaseId))
          ) {
            await mb.enqueueSignal({
              type: 'land.failed',
              planNodeId: eff.planNodeId,
              errorCode: 'LEASE_NOT_FOUND',
              errorMessage: '上次合入的来源分支已失效',
            });
            return;
          }
          await mb.enqueueSignal({
            type: 'land.completed',

            planNodeId: eff.planNodeId,
            targetBranch,
            note: `当前规划图无独立工作分支，改动已在目标分支 ${targetBranch} 中`,
          });
          return;
        }

        try {
          if (this.ports.workspaceOps?.preflightLand && wsId && planLease.status !== 'conflict') {
            const preflight = await this.ports.workspaceOps.preflightLand({
              workspaceId: wsId,
              leaseId: planLease.id,
              ...(branchName ? { branchName } : {}),
              targetBranch,
              ...(worktreePath ? { worktreePath } : {}),
            });
            await mb.enqueueSignal({
              type: 'land.preflight_result',
              planNodeId: eff.planNodeId,
              report: preflight,
            });
            if (!preflight.ready) {
              await mb.enqueueSignal({
                type: 'land.failed',
                failedLeaseId: planLease.id,
                planNodeId: eff.planNodeId,
                errorCode: preflight.blockerCode ?? 'LANDING_BLOCKED_DIRTY',
                errorMessage: preflight.blockerMessage ?? '目标分支或当前工作区尚未满足合入条件',
                ...(preflight.conflictFiles ? { conflictFiles: preflight.conflictFiles } : {}),
                preflight,
              });
              return;
            }
            if (preflight.alreadyLanded && planLease.status === 'mounted') {
              await mb.enqueueSignal({
                type: 'land.completed',
                planNodeId: eff.planNodeId,
                targetBranch,
                ...(branchName ? { sourceBranch: branchName } : {}),
                note: `规划分支${branchName ? ` ${branchName}` : ''} 与 ${targetBranch} 已无未合入提交`,
              });
              return;
            }
          }

          const landRes = await this.dispatch({
            type: planLease.status === 'conflict' ? 'lease.continue_landing' : 'lease.land',
            leaseId: planLease.id,
            seenSeq: planLease.lastSeq,
            style: eff.style ?? 'squash',
            releaseAfter: eff.releaseAfter,
            targetBranch,
          });
          const finalLease = this.leaseMailboxes.get(planLease.id)?.getState() ?? planLease;
          if (!landRes.ok || (finalLease.status !== 'mounted' && finalLease.status !== 'released')) {
            await mb.enqueueSignal({
              type: 'land.failed',
              planNodeId: eff.planNodeId,
              failedLeaseId: planLease.id,
              errorCode: !landRes.ok
                ? landRes.error.code
                : finalLease.landing?.conflictFiles?.length
                  ? 'LANDING_CONFLICT'
                  : 'LANDING_BLOCKED',
              errorMessage: finalLease.landing?.conflictFiles?.length
                ? `合入 ${targetBranch} 存在冲突：${finalLease.landing.conflictFiles.join('、')}`
                : (finalLease.landing?.blockedError?.message ??
                  finalLease.error?.message ??
                  (!landRes.ok ? landRes.error.message : undefined) ??
                  `合入 ${targetBranch} 被阻塞`),
              ...(finalLease.landing?.conflictFiles
                ? { conflictFiles: finalLease.landing.conflictFiles }
                : {}),
            });
            return;
          }
          await mb.enqueueSignal({
            type: 'land.completed',
            planNodeId: eff.planNodeId,
            targetBranch,
            ...(branchName ? { sourceBranch: branchName } : {}),
            note: `已将 ${branchName ?? '规划分支'} 合入 ${targetBranch}`,
          });
        } catch (cause) {
          await mb.enqueueSignal({
            type: 'land.failed',
            planNodeId: eff.planNodeId,
            failedLeaseId: planLease.id,
            errorCode: 'GIT_FAILED',
            errorMessage: `合入执行异常：${String(cause)}`,
          });
        }
        return;
      }

      case 'cancel_work': {
        const cmd: AnyCommand = { type: 'work.cancel', workId: eff.workId, reason: eff.reason };
        if (eff.nodeId && this.ports.federationRouter?.isRemoteNode(eff.nodeId)) {
          await this.ports.federationRouter.dispatchRemote({
            targetNodeId: eff.nodeId,
            command: cmd,
            idempotencyKey: `plan-cancel-${eff.workId}`,
          });
          return;
        }
        await this.dispatch(cmd);
        return;
      }

      case 'close_run': {
        const rs = this.getRun(eff.runId);
        if (rs && rs.status !== 'closed') {
          await this.dispatch({ type: 'run.close', runId: eff.runId, reason: eff.reason });
        }
        return;
      }

      case 'schedule_wake': {
        const key = `${eff.planId}:${eff.waitId}`;
        this.wakeCancels.get(key)?.();
        const now = this.ports.clock.nowMs();
        const delay = Math.max(0, eff.atMs - now);
        const late = eff.atMs < now;
        const cancel = this.ports.timer.schedule(delay, () => {
          this.wakeCancels.delete(key);
          void this.getOrCreatePlanMailbox(eff.planId).enqueueSignal({
            type: 'wake.fired',
            waitId: eff.waitId,
            late,
          });
        });
        this.wakeCancels.set(key, cancel);
        return;
      }

      case 'run_planner': {
        const mb = this.getOrCreatePlanMailbox(eff.planId);
        const state = mb.getState();
        const template = state.nodes.find((n) => n.id === eff.anchorNodeId);
        if (template?.kind === 'planner' && template.subPlan) {
          await mb.enqueueSignal({
            type: 'planner.proposed',
            anchorNodeId: template.id,
            templateExpansion: true,
            proposal: {
              ...template.subPlan,
              steps: template.subPlan.steps.map((step) =>
                step.kind === 'propose_branch' && step.takeInputs && template.sourceRefs
                  ? {
                      ...step,
                      sourceRefs: step.sourceRefs
                        ? {
                            ...template.sourceRefs,
                            nodeIds: [
                              ...new Set([...template.sourceRefs.nodeIds, ...step.sourceRefs.nodeIds]),
                            ],
                            slots: { ...template.sourceRefs.slots, ...step.sourceRefs.slots },
                          }
                        : template.sourceRefs,
                    }
                  : step,
              ),
            },
            intent: 'task',
            ...(eff.requestSeq !== undefined ? { requestSeq: eff.requestSeq } : {}),
          });
          return;
        }
        if (!this.ports.assistantPlanner) {
          if (template?.kind === 'planner' && eff.requestSeq !== undefined) {
            const message = '规划助理不可用，请检查引擎配置后重试。';
            await mb.enqueueSignal({
              type: 'planner.proposed',
              anchorNodeId: template.id,
              requestSeq: eff.requestSeq,
              proposal: { summary: message, validationError: message, steps: [] },
            });
          }
          return;
        }
        const scopeWsId =
          state.scope.kind === 'workspace' ? state.scope.workspaceId : state.defaultWorkspaceId;
        const scopedCwd = scopeWsId ? this.ports.compileEnv.getWorkspace(scopeWsId)?.rootPath : undefined;
        let leaseMounted = false;
        for (const lmb of this.leaseMailboxes.values()) {
          const lst = lmb.getState();
          if (
            lst.status === 'mounted' &&
            ((lst.owner.kind === 'work' && state.workIds.includes(lst.owner.workId)) ||
              (lst.owner.kind === 'plan' && lst.owner.planId === state.id))
          ) {
            leaseMounted = true;
            break;
          }
        }
        const nodesSummary = state.nodes.map((n) => ({
          ...(n.sourceRefs
            ? {
                sourceRefs: {
                  nodeIds: n.sourceRefs.nodeIds,
                  materialIds: n.sourceRefs.materialIds,
                  ...(n.sourceRefs.slots ? { slots: n.sourceRefs.slots } : {}),
                  ...(n.sourceRefs.rounds ? { rounds: n.sourceRefs.rounds } : {}),
                  ...(n.sourceRefs.reviewSources ? { reviewSources: n.sourceRefs.reviewSources } : {}),
                  ...(n.sourceRefs.review ? { review: true as const } : {}),
                },
              }
            : {}),
          id: n.id,
          kind: n.kind,
          title: n.title,
          status: n.status,
          draft: n.draft,
          ...(n.kind === 'work' && n.stepProgress !== undefined ? { stepProgress: n.stepProgress } : {}),
          ...(n.mergeStatus !== undefined ? { mergeStatus: n.mergeStatus } : {}),
          ...(n.mergeConflictFiles !== undefined ? { mergeConflictFiles: n.mergeConflictFiles } : {}),
        }));
        const anchorNodeFound = eff.anchorNodeId
          ? state.nodes.find((n) => n.id === eff.anchorNodeId)
          : undefined;
        const anchorNode = anchorNodeFound
          ? {
              id: anchorNodeFound.id,
              kind: anchorNodeFound.kind,
              title: anchorNodeFound.title,
              status: anchorNodeFound.status,
              draft: anchorNodeFound.draft,
              ...(anchorNodeFound.goal !== undefined ? { goal: anchorNodeFound.goal } : {}),
              ...(anchorNodeFound.kind === 'work' && anchorNodeFound.stepProgress !== undefined
                ? { stepProgress: anchorNodeFound.stepProgress }
                : {}),
              ...(anchorNodeFound.mergeStatus !== undefined
                ? { mergeStatus: anchorNodeFound.mergeStatus }
                : {}),
              ...(anchorNodeFound.mergeConflictFiles !== undefined
                ? { mergeConflictFiles: anchorNodeFound.mergeConflictFiles }
                : {}),
            }
          : undefined;
        const rootNodeId = state.nodes.find((n) => n.kind === 'root')?.id;
        const isScopedSubNode = Boolean(anchorNodeFound && anchorNodeFound.id !== rootNodeId);
        const subNodeWorkLease =
          isScopedSubNode && anchorNodeFound?.kind === 'work' && anchorNodeFound.workId
            ? this.findActiveWorkLease(anchorNodeFound.workId)
            : undefined;
        const activePlanLease = scopeWsId ? this.findActivePlanLease(state.id, scopeWsId) : undefined;
        const wsCfg = scopeWsId ? this.ports.compileEnv.getWorkspace(scopeWsId) : undefined;
        const planBranch = activePlanLease?.branchName ?? activePlanLease?.mount?.repos[0]?.branch;
        const targetBranch =
          activePlanLease?.targetBranch ??
          subNodeWorkLease?.targetBranch ??
          activePlanLease?.mount?.repos[0]?.targetBranch ??
          wsCfg?.worktree?.defaultBaseBranch ??
          'main';
        const anchorTemplateDoc =
          anchorNodeFound?.kind === 'work' && anchorNodeFound.inlineFlow
            ? anchorNodeFound.inlineFlow
            : anchorNodeFound?.kind === 'work' && anchorNodeFound.flowId
              ? (this.ports.compileEnv.getCompileEnv(scopeWsId).templates?.[anchorNodeFound.flowId] as
                  | FlowDocument
                  | undefined)
              : undefined;
        const anchorEffectiveExecMode =
          anchorNodeFound?.kind === 'work'
            ? anchorNodeFound.executionMode === 'target_direct'
              ? 'target_direct'
              : (anchorTemplateDoc?.executionMode ?? anchorNodeFound.executionMode)
            : undefined;
        const anchorLease =
          anchorNodeFound &&
          (anchorNodeFound.status === 'failed' || anchorNodeFound.mergeStatus === 'conflict')
            ? this.failureLease(state, anchorNodeFound.id)
            : undefined;
        const currentBranch =
          anchorLease?.branchName ??
          (anchorEffectiveExecMode === 'target_direct' || state.canvasIsolation === 'direct'
            ? targetBranch
            : (subNodeWorkLease?.branchName ??
              subNodeWorkLease?.mount?.repos[0]?.branch ??
              planBranch ??
              targetBranch));
        const repo0 = activePlanLease?.mount?.repos[0];
        const mergedNodes = state.nodes
          .filter((n) => n.mergeStatus === 'merged')
          .map((n) => ({
            id: n.id,
            title: n.title,
          }));
        const gitContext = {
          branchSourceNodeIds: branchSourceNodeIds(state, this.getActiveLeasesMap()),
          ...(currentBranch ? { currentBranch } : {}),
          ...(planBranch ? { planBranch } : {}),
          ...(targetBranch ? { targetBranch } : {}),
          ...(anchorEffectiveExecMode ? { executionMode: anchorEffectiveExecMode } : {}),
          ...(repo0?.ahead !== undefined ? { ahead: repo0.ahead } : {}),
          ...(repo0?.behind !== undefined ? { behind: repo0.behind } : {}),
          ...(mergedNodes.length > 0 ? { mergedNodes } : {}),
        };
        const effectiveTurnCwd =
          anchorLease?.mount?.effectiveCwd ??
          subNodeWorkLease?.mount?.effectiveCwd ??
          (isScopedSubNode && anchorNodeFound?.kind === 'work' && anchorEffectiveExecMode !== 'target_direct'
            ? activePlanLease?.mount?.effectiveCwd
            : undefined) ??
          scopedCwd;
        const activeLeasesMap = this.getActiveLeasesMap();
        const selectedNodes: AssistantSelectedNodeItem[] | undefined =
          anchorNodeFound?.kind === 'planner' &&
          !anchorNodeFound.relay &&
          !anchorNodeFound.subPlan &&
          anchorNodeFound.sourceRefs &&
          anchorNodeFound.sourceRefs.nodeIds.length > 0
            ? [...new Set(anchorNodeFound.sourceRefs.nodeIds)].map((selId) => {
                const sn = state.nodes.find((n) => n.id === selId);
                if (!sn) {
                  return {
                    id: selId,
                    kind: 'missing',
                    title: selId,
                    status: 'missing',
                    draft: false,
                    dependencyAllowed: false,
                    dependencyBlockedReason: '节点不存在或已删除',
                  };
                }
                const dependencyAllowed = canBeSelectedJoinDependency(sn);
                const dependencyBlockedReason = !dependencyAllowed
                  ? sn.status === 'archived'
                    ? '节点已归档，不可作为执行依赖'
                    : sn.status === 'superseded'
                      ? '节点已被替代，不可作为执行依赖'
                      : '该节点类型不可作为汇合执行依赖'
                  : undefined;
                const branchLease =
                  sn.kind === 'branch_fork' || sn.kind === 'branch_merge'
                    ? undefined
                    : resolveInheritedBranchLease(state, sn.id, activeLeasesMap, false);
                const branchName = sn.kind === 'branch_fork' ? sn.branchName : branchLease?.branchName;
                const targetBranch =
                  sn.kind === 'branch_fork' || sn.kind === 'branch_merge'
                    ? sn.targetBranch
                    : branchLease?.targetBranch;
                return {
                  id: sn.id,
                  kind: sn.kind,
                  title: sn.title,
                  status: sn.status,
                  draft: sn.draft,
                  ...(sn.mergeStatus !== undefined ? { mergeStatus: sn.mergeStatus } : {}),
                  ...(branchName ? { branchName } : {}),
                  ...(targetBranch ? { targetBranch } : {}),
                  dependencyAllowed,
                  ...(dependencyBlockedReason ? { dependencyBlockedReason } : {}),
                };
              })
            : undefined;
        const selectedMaterialCount =
          anchorNodeFound?.kind === 'planner'
            ? (anchorNodeFound.sourceRefs?.materialIds.length ?? 0)
            : undefined;
        const latestHumanDecisionEntry = [...state.timeline]
          .reverse()
          .find(
            (e) =>
              e.kind === 'note' &&
              e.by === 'human' &&
              e.selectionDecision !== undefined &&
              (eff.anchorNodeId ? e.anchorNodeId === eff.anchorNodeId : !e.anchorNodeId),
          );
        const latestHumanSelectionDecision: SelectionDecision | undefined =
          latestHumanDecisionEntry?.kind === 'note' ? latestHumanDecisionEntry.selectionDecision : undefined;
        const targetAssistantRunId = makeAssistantNodeRunId(eff.planId, eff.anchorNodeId, rootNodeId);
        const plannerRoundId = String(state.lastSeq);
        const existingAssistantRun = this.getOrCreateRunMailbox(targetAssistantRunId).getState();
        const frozen = existingAssistantRun.lastSeq > 0 ? existingAssistantRun.config : undefined;
        // Older runs stored the effective permission on the turn only.
        const frozenPermission = frozen?.permission ?? existingAssistantRun.turns[0]?.permission;
        const isContinuation = Boolean(frozen && existingAssistantRun.sessionId);
        const activePendingMaterialBatch = state.pendingMaterialDrafts?.find(
          (b) => b.scopeRunId === targetAssistantRunId,
        );
        const effectiveSourceRefs = eff.sourceRefs ?? activePendingMaterialBatch?.sourceRefs;
        const sourceNodes: AssistantSourceNodeItem[] = [];
        if (effectiveSourceRefs) {
          for (const nid of effectiveSourceRefs.nodeIds) {
            const node = state.nodes.find((n) => n.id === nid);
            if (node) {
              sourceNodes.push({
                id: node.id,
                kind: node.kind,
                title: node.title,
              });
            }
          }
        }
        const curReqState = state.assistantRequests?.[targetAssistantRunId];
        if (eff.requestSeq !== undefined) {
          if (!curReqState || curReqState.requestSeq !== eff.requestSeq || curReqState.status === 'aborted') {
            return;
          }
          if (curReqState.status === 'stopping') {
            await mb.enqueueSignal({
              type: 'planner.aborted',
              ...(eff.anchorNodeId !== undefined ? { anchorNodeId: eff.anchorNodeId } : {}),
              requestSeq: eff.requestSeq,
            });
            return;
          }
        }
        const ac = new AbortController();
        this.assistantPlannerAbortControllers.get(targetAssistantRunId)?.controller.abort();
        this.assistantPlannerAbortControllers.set(targetAssistantRunId, {
          ...(eff.requestSeq !== undefined ? { requestSeq: eff.requestSeq } : {}),
          controller: ac,
        });
        let res: Awaited<ReturnType<NonNullable<StudioEnginePorts['assistantPlanner']>['propose']>>;
        let scopeCatalog: Parameters<typeof checkReferenceScope>[3] | undefined;
        try {
          const relay = anchorNodeFound?.relay;
          const inventory = this.ports.planCanvasSidecar?.readWithRevision(state.id);
          const inputIds = new Set([
            ...(anchorNodeFound?.sourceRefs?.nodeIds ?? []),
            ...(effectiveSourceRefs?.nodeIds ?? []),
          ]);
          const materialIds = new Set([
            ...(anchorNodeFound?.sourceRefs?.materialIds ?? []),
            ...(effectiveSourceRefs?.materialIds ?? []),
          ]);
          const catalog = {
            materials: inventory?.ok
              ? inventory.value.state.materials
                  .filter((m) => !isScopedSubNode || materialIds.has(m.id))
                  .map((m) => ({ id: m.id, title: m.title, version: m.source.snapshotHash }))
              : [],
            nodes: state.nodes
              .filter((n) => !isScopedSubNode || n.id === eff.anchorNodeId || inputIds.has(n.id))
              .map((n) => ({
                id: n.id,
                title: n.title,
                draft: n.draft,
                refs: n.sourceRefs
                  ? {
                      nodeIds: n.sourceRefs.nodeIds,
                      materialIds: n.sourceRefs.materialIds,
                      slots: n.sourceRefs.slots,
                      rounds: n.sourceRefs.rounds,
                      review: n.sourceRefs.review,
                      reviewSources: n.sourceRefs.reviewSources,
                    }
                  : undefined,
                outputs:
                  n.kind === 'planner' && n.subPlan
                    ? proposalSlots(n.subPlan)
                    : n.kind === 'work' && publicSlots(n.templateSnapshot ?? n.inlineFlow).length
                      ? publicSlots(n.templateSnapshot ?? n.inlineFlow)
                      : fileOutputs(n),
              })),
            templates: Object.entries(this.ports.compileEnv.getCompileEnv(scopeWsId).templates ?? {}).flatMap(
              ([id, doc]) => {
                const outputs = templateSlots(
                  doc as FlowDocument,
                  (key) =>
                    this.ports.compileEnv.getCompileEnv(scopeWsId).templates?.[key] as
                      | FlowDocument
                      | undefined,
                );
                return outputs.length ? [{ id, outputs }] : [];
              },
            ),
          };
          scopeCatalog = catalog;
          const binding =
            anchorNodeFound?.kind === 'planner' &&
            !anchorNodeFound.draft &&
            (relay ||
              anchorNodeFound.sourceRefs?.materialIds.length ||
              (anchorNodeFound.sourceRefs?.nodeIds.length &&
                !selectedNodes?.some((n) => n.status !== 'completed')) ||
              eff.repairPolicy ||
              anchorNodeFound.plannerDraftOrigin)
              ? await this.prepareNodeInputs(state, anchorNodeFound.id)
              : undefined;
          let chatText = '';
          const chatFiles = [];
          if (
            effectiveSourceRefs?.nodeIds.length &&
            effectiveSourceRefs.nodeIds.every((id) =>
              state.nodes.some((n) => n.id === id && n.status === 'completed'),
            )
          ) {
            const receiver = asPlanNodeId('assistant:' + targetAssistantRunId);
            const r = await resolveInputs(
              {
                ...state,
                nodes: [
                  ...state.nodes,
                  {
                    id: receiver,
                    title: '本轮助理',
                    kind: 'planner',
                    draft: false,
                    status: 'running',
                    sourceRefs: { ...effectiveSourceRefs, materialIds: [], pins: [] },
                  },
                ],
              },
              receiver,
              this.ports,
              (n, round) => this.referenceTurn(n, round),
            );
            chatText = await renderInputs(r, this.ports.blobStore);
            chatFiles.push(...r.files);
          }
          const attached = inputImages(
            [...(binding?.receipt.files ?? []), ...chatFiles, ...(eff.sourceRefs?.pins ?? [])],
            eff.images,
          );
          const source = state.nodes.find((n) => n.id === relay?.source);
          const relayStart = relay && eff.prompt === relay.settings.prompt;
          const template =
            relayStart && relay.settings.asset
              ? serializeDynamicPromptRef(relay.settings.prompt)
              : eff.prompt;
          const instruction = this.expandInstruction(template, scopeWsId);
          const clean =
            relayStart &&
            template === serializeDynamicPromptRef('ns-fix-relay') &&
            binding &&
            (await cleanRegression(binding.receipt.files, this.ports.blobStore));
          res = clean
            ? ok({
                summary: '无需后续工作 · 本轮回归清单为空，跳过修复。',
                relayOutcome: { kind: 'no_followup', reason: '本轮回归清单为空，跳过修复。' },
                steps: [{ kind: 'reply', markdown: '本轮清单无未关闭缺陷，未创建修复或发布任务。' }],
              })
            : !instruction?.trim()
              ? err(makeError('INVALID_COMMAND_PAYLOAD', '接力提示词资产不可用：' + eff.prompt))
              : await this.ports.assistantPlanner.propose(
                  {
                    planId: eff.planId,
                    prompt: [
                      relay && source
                        ? [
                            instruction,
                            '仅以本次显式引用清单作为输入。未绑定的前置任务只控制顺序。',
                            '可引用规划模板（通过 flowId 指定）：' +
                              Object.keys(
                                this.ports.compileEnv.getCompileEnv(scopeWsId).templates ?? {},
                              ).join('、'),
                            '可用 tempId 和 parentNodeId 串联工作，用 propose_join 的 dependsOn 汇合并行结果。回归成功生成问题清单属于已完成，依据清单判断是否还需要修复。',
                            '需要后续工作时提出规划；可在 propose_branch 中用 relayPrompt 指定该项完成后下一轮的接力指令。信息不足用 request_human 请求补充。',
                            '无需后续工作时只返回 {"relayOutcome":{"kind":"no_followup","reason":"具体判断依据"},"steps":[]}，这是允许空步骤的接力结束结果。不要用普通回复或摘要代替。',
                          ].join('\n')
                        : instruction,
                      binding?.text,
                      chatText,
                    ]
                      .filter(Boolean)
                      .join('\n\n'),
                    displayPrompt: instruction,
                    ...(eff.repairPolicy
                      ? { repairPolicy: eff.repairPolicy }
                      : {
                          referenceCatalog: [
                            '可用引用目录（仅索引，不能据此扩大任务范围）：' + JSON.stringify(catalog),
                            '按本次指令和选定原件确定目标、任务名和分支名。规划标题、环境和其他任务仅供定位。流程只控制顺序，绝不提供资料。助理收到的资料仅供本次规划，不自动分配。propose_branch 和 propose_patch_node 可用 sourceRefs 显式指定完整输入清单 {"nodeIds":["已有节点或本批前序tempId"],"materialIds":["素材编号"],"slots":{"节点编号":["公开槽位编号"]},"rounds":{"节点编号":1},"review":false}。后面三项可省略。独立验收须设 review 为 true，另列 reviewSources，requirement、proposal 分别指定两份不同的素材编号，delivery 指定被测节点编号或本批临时编号，均须已选。指定文件用目录提供的 @file/ 交付编号及对应轮次。按用户要求保留原引用并增删替换，清空则两数组为空。多项用同批步骤。需要等待时另外声明父节点。不得把输入摘要写入目标。版本或同名来源不明确先询问。已有分支名或拟议任务主题与选定原件有冲突时，只用 request_human 展示差异并确认范围。用户未确认不得生成任务。',
                          ].join('\n'),
                        }),
                    ...(eff.repairPolicy && anchorNodeFound
                      ? { repairBrief: this.repairBrief(state, anchorNodeFound) }
                      : {}),
                    scope: scopeWsId ? { kind: 'workspace', workspaceId: scopeWsId } : state.scope,
                    interactionMode: 'plan',
                    ...(rootNodeId ? { rootNodeId } : {}),
                    ...(frozen ? { engineOverride: frozen.engine } : {}),
                    ...(frozenPermission ? { frozenPermission } : {}),
                    ...(frozen?.resolvedModelConfig
                      ? { frozenModelConfig: frozen.resolvedModelConfig }
                      : frozen?.model
                        ? { modelOverride: frozen.model }
                        : {}),
                    sessionKey: targetAssistantRunId,
                    isContinuation,
                    workTypeId: state.workTypeId,
                    settings: state.settings,
                    leaseMounted,
                    hasTimeline: state.timeline.length > 0,
                    hasDraftNodes: state.nodes.some((n) => n.draft),
                    hasWaitNodes: state.nodes.some((n) => n.kind === 'wait' && n.waitArm.status !== 'fed'),
                    nodesSummary,
                    ...(selectedNodes ? { selectedNodes } : {}),
                    ...(selectedMaterialCount !== undefined ? { selectedMaterialCount } : {}),
                    ...(anchorNodeFound?.kind === 'planner' && anchorNodeFound.resolvedSelectionIntent
                      ? { resolvedSelectionIntent: anchorNodeFound.resolvedSelectionIntent }
                      : {}),
                    ...(anchorNodeFound?.kind === 'planner' && anchorNodeFound.pendingClarificationId
                      ? { hasPendingClarification: true }
                      : {}),
                    ...(latestHumanSelectionDecision
                      ? { selectionDecision: latestHumanSelectionDecision }
                      : {}),
                    ...(attached?.length ? { images: attached } : {}),
                    ...(anchorNode ? { anchorNode } : {}),
                    ...(sourceNodes.length > 0 ? { sourceNodes } : {}),
                    ...(eff.sourceMaterials?.length ? { sourceMaterials: eff.sourceMaterials } : {}),
                    ...(activePendingMaterialBatch
                      ? { pendingMaterialBatch: activePendingMaterialBatch }
                      : {}),
                    ...(eff.intent !== undefined ? { intent: eff.intent } : {}),
                    ...(eff.entry !== undefined ? { entry: eff.entry } : {}),
                    gitContext,
                    ...(effectiveTurnCwd ? { cwd: effectiveTurnCwd } : {}),
                    branchAssist: state.branchAssist,
                    joinAssist: state.joinAssist,
                    topologyEditAssist: state.settings.topologyEditAssist ?? 'off',
                    summarySnapshot: {
                      nodeCount: state.nodes.length,
                      workTypeId: state.workTypeId,
                      settings: state.settings as unknown as never,
                      canvasIsolation: state.canvasIsolation,
                      leaseMounted,
                      ...(anchorNode ? { anchorNode } : {}),
                    },
                    onProgress: async (progress) => {
                      if (ac.signal.aborted) return;
                      await mb.enqueueSignal({
                        type: 'planner.progress',
                        ...(eff.anchorNodeId ? { anchorNodeId: eff.anchorNodeId } : {}),
                        roundId: plannerRoundId,
                        ...(eff.requestSeq !== undefined ? { requestSeq: eff.requestSeq } : {}),
                        progress,
                      });
                    },
                    executeFormalTurn: (spec, sig) =>
                      this.executeAssistantOrchestratorTurn(
                        eff.planId,
                        spec,
                        sig,
                        eff.anchorNodeId,
                        rootNodeId,
                      ),
                  },
                  ac.signal,
                );
        } catch (cause) {
          res = err(
            makeError('INVALID_STATE_TRANSITION', cause instanceof Error ? cause.message : '规划引用未就绪'),
          );
        } finally {
          if (this.assistantPlannerAbortControllers.get(targetAssistantRunId)?.controller === ac) {
            this.assistantPlannerAbortControllers.delete(targetAssistantRunId);
          }
        }
        if (ac.signal.aborted) {
          if (eff.requestSeq !== undefined) {
            await mb.enqueueSignal({
              type: 'planner.aborted',
              ...(eff.anchorNodeId !== undefined ? { anchorNodeId: eff.anchorNodeId } : {}),
              requestSeq: eff.requestSeq,
            });
          }
          return;
        }
        {
          let proposal: PlanProposal;
          if (res.ok) {
            try {
              proposal = bindSubPlans(
                scopeCatalog && !eff.repairPolicy && !anchorNodeFound?.relay
                  ? checkReferenceScope(
                      res.value,
                      eff.prompt,
                      effectiveSourceRefs ?? anchorNodeFound?.sourceRefs,
                      scopeCatalog,
                      state.brief.title,
                    )
                  : res.value,
                this.ports.compileEnv.getCompileEnv(scopeWsId).templates ?? {},
              );
              const known = new Set(state.nodes.map((n) => n.id));
              const future = new Map<string, readonly string[]>();
              const steps = [];
              for (const step of proposal.steps) {
                if (
                  (step.kind === 'propose_branch' || step.kind === 'propose_patch_node') &&
                  step.sourceRefs
                ) {
                  const refs = step.sourceRefs;
                  if (
                    !isPlanNodeSourceRefsValid(refs) ||
                    refs.nodeIds.some((id) => !known.has(id) && !future.has(id))
                  )
                    throw Error('助理引用来源无效');
                  for (const id of refs.nodeIds) {
                    const outputs = future.get(id);
                    if (
                      outputs &&
                      (refs.rounds?.[id] || refs.slots?.[id]?.some((slot) => !outputs.includes(slot)))
                    )
                      throw Error('预选交付必须使用当前模板公开的输出，不能提前指定轮次');
                  }
                  const previous =
                    step.kind === 'propose_patch_node'
                      ? state.nodes.find((n) => n.id === step.planNodeId)
                      : undefined;
                  if (
                    previous &&
                    JSON.stringify(previous.sourceRefs) !==
                      JSON.stringify(mb.getState().nodes.find((n) => n.id === previous.id)?.sourceRefs)
                  )
                    throw Error('草稿引用已变化，请重新规划');
                  const frozenRefs = await freezeSources(
                    state,
                    {
                      nodeIds: refs.nodeIds.filter((id) => known.has(id)),
                      materialIds: refs.materialIds,
                      ...(refs.rounds ? { rounds: refs.rounds } : {}),
                      ...(refs.slots ? { slots: refs.slots } : {}),
                      ...(refs.reviewSources ? { reviewSources: refs.reviewSources } : {}),
                      ...(refs.review ? { review: true } : {}),
                    },
                    this.ports,
                    previous?.sourceRefs,
                  );
                  steps.push({ ...step, sourceRefs: { ...frozenRefs, nodeIds: refs.nodeIds } });
                } else steps.push(step);
                if ('tempId' in step && step.tempId)
                  future.set(
                    step.tempId,
                    step.kind === 'propose_branch'
                      ? (step.subPlan
                          ? proposalSlots(step.subPlan)
                          : publicSlots(step.inlineFlow ?? step.templateSnapshot)
                        ).map((s) => s.id)
                      : [],
                  );
              }
              proposal = { ...proposal, steps };
            } catch (e) {
              proposal = { summary: String(e), validationError: String(e), steps: [] };
            }
          } else {
            const details = res.error.details as Record<string, unknown> | undefined;
            const validationIssues = Array.isArray(details?.['validationIssues'])
              ? (details['validationIssues'] as readonly ProposalValidationIssue[])
              : [{ reason: res.error.message }];
            const rawResponse =
              typeof details?.['rawResponse'] === 'string' ? details['rawResponse'] : undefined;
            const firstFailureRawResponse =
              typeof details?.['firstFailureRawResponse'] === 'string'
                ? details['firstFailureRawResponse']
                : undefined;
            const firstFailureError =
              typeof details?.['firstFailureError'] === 'string' ? details['firstFailureError'] : undefined;
            const retryCount =
              typeof details?.['retryCount'] === 'number' ? details['retryCount'] : undefined;
            proposal = {
              summary: '规划生成失败',
              validationError: res.error.message,
              validationIssues,
              ...(rawResponse !== undefined ? { rawResponse } : {}),
              ...(firstFailureRawResponse !== undefined ? { firstFailureRawResponse } : {}),
              ...(firstFailureError !== undefined ? { firstFailureError } : {}),
              ...(retryCount !== undefined ? { retryCount } : {}),
              steps: [
                {
                  kind: 'reply',
                  markdown: `规划生成失败，未创建任何节点。${res.error.message}`,
                },
              ],
            };
          }
          if (eff.draftFlowOnly) {
            const drafts = proposal.steps.filter((s) => s.kind === 'draft_lite_flow');
            proposal =
              drafts.length === 1
                ? { summary: '子规划提案待确认', steps: drafts }
                : {
                    summary: '未生成有效提案',
                    steps: [
                      {
                        kind: 'reply',
                        markdown: proposal.validationError ?? '请只提供一份子规划草稿。已拦截其他操作。',
                      },
                    ],
                  };
          }
          const signal: PlanSignal = {
            type: 'planner.proposed',
            proposal,
            ...(eff.requestSeq !== undefined ? { requestSeq: eff.requestSeq } : {}),
            ...(eff.anchorNodeId ? { anchorNodeId: eff.anchorNodeId } : {}),
            ...(eff.sourceRefs !== undefined ? { sourceRefs: eff.sourceRefs } : {}),
            ...(eff.intent !== undefined ? { intent: eff.intent } : {}),
            ...(eff.entry !== undefined ? { entry: eff.entry } : {}),
          };
          const saved = await mb.enqueueSignalWithResult(signal);
          if (!saved.ok && saved.error.code === 'STORE_UNAVAILABLE' && signal.requestSeq !== undefined) {
            // Never retry the topology. The decider checks ownership and cancellation again.
            const message = '规划方案保存失败，画布未更改，请重试。';
            await mb.enqueueSignal({
              ...signal,
              intent: signal.intent ?? 'task',
              proposal: {
                summary: message,
                validationError: message,
                steps: [{ kind: 'reply', markdown: message }],
              },
            });
          }
        }
        return;
      }

      case 'abort_assistant_planner': {
        const targetRunId = makeAssistantNodeRunId(eff.planId, eff.anchorNodeId, eff.rootNodeId);
        const entry = this.assistantPlannerAbortControllers.get(targetRunId);
        if (!entry || entry.requestSeq !== eff.requestSeq) {
          // No matching execution remains to acknowledge a stop. The decider rechecks ownership.
          await this.getOrCreatePlanMailbox(eff.planId).enqueueSignal({
            type: 'planner.aborted',
            ...(eff.anchorNodeId ? { anchorNodeId: eff.anchorNodeId } : {}),
            requestSeq: eff.requestSeq,
          });
          return;
        }
        entry.controller.abort();
        const runMb = this.runMailboxes.get(targetRunId);
        const activeTurnId = runMb?.getState().activeTurnId;
        if (activeTurnId) {
          this.abortControllers.get(activeTurnId)?.abort();
        }
        return;
      }

      case 'reset_assistant_session': {
        const targetRunId = makeAssistantNodeRunId(eff.planId, eff.anchorNodeId, eff.rootNodeId);
        const inflight = this.assistantPlannerAbortControllers.get(targetRunId);
        if (inflight) {
          this.assistantPlannerAbortControllers.delete(targetRunId);
          inflight.controller.abort();
        }
        if (this.getRun(targetRunId)) {
          await this.deleteRun(targetRunId);
        } else {
          this.runMailboxes.delete(targetRunId);
        }
        return;
      }

      case 'execute_lock_acquire': {
        const planMb = this.getOrCreatePlanMailbox(eff.planId);
        const planState = planMb.getState();
        const attemptKey = planState.nodes.find((n) => n.id === eff.planNodeId)?.dispatchKey;
        const wsId =
          eff.workspaceId ?? planState.defaultWorkspaceId ?? this.ports.compileEnv.getDefaultWorkspaceId();
        const wsCfg = wsId ? this.ports.compileEnv.getWorkspace(wsId) : undefined;
        const globalLocks = this.ports.compileEnv.getGlobalResourceLocks?.() ?? [];
        if (wsCfg && !isWorkspaceResourceLocksEnabled(wsCfg)) {
          await planMb.enqueueSignal({
            type: 'lock_acquire.synced',
            ...(attemptKey ? { dispatchKey: attemptKey } : {}),
            planNodeId: eff.planNodeId,
            nodeStatus: 'completed',
            acquiredBuckets: [],
            waitingBucket: null,
            queuePosition: null,
            holderSummary: null,
            released: false,
            pendingRelease: false,
            errorMessage: null,
          });
          return;
        }
        const upstreamHeld = new Set<LockBucketId>(collectUpstreamHeldLockBuckets(planState, eff.planNodeId));
        const specs: ResolvedResourceLockSpec[] = [];
        for (const rawId of eff.lockIds) {
          if (!rawId.trim()) continue;
          const resolvedRes = resolveResourceLockSpecStrict(rawId, wsCfg, globalLocks);
          if (!resolvedRes.ok) {
            await planMb.enqueueSignal({
              type: 'lock_acquire.synced',
              ...(attemptKey ? { dispatchKey: attemptKey } : {}),
              planNodeId: eff.planNodeId,
              nodeStatus: 'failed',
              waitingBucket: null,
              queuePosition: null,
              holderSummary: null,
              released: true,
              errorMessage: resolvedRes.error.message,
            });
            return;
          }
          if (resolvedRes.value.enabled !== false && !upstreamHeld.has(resolvedRes.value.bucket)) {
            specs.push(resolvedRes.value);
          }
        }
        if (specs.length === 0) {
          await planMb.enqueueSignal({
            type: 'lock_acquire.synced',
            ...(attemptKey ? { dispatchKey: attemptKey } : {}),
            planNodeId: eff.planNodeId,
            nodeStatus: 'completed',
            acquiredBuckets: [],
            waitingBucket: null,
            queuePosition: null,
            holderSummary: null,
            released: false,
            pendingRelease: false,
            errorMessage: null,
          });
          return;
        }
        const owner: LockOwner = {
          kind: 'plan_node',
          planId: eff.planId,
          planNodeId: eff.planNodeId,
        };
        const abortKey = `${eff.planId}:${eff.planNodeId}`;
        this.planLockAcquireAborts.get(abortKey)?.abort();
        const ac = new AbortController();
        this.planLockAcquireAborts.set(abortKey, ac);
        const chainOwnerKeys = findUpstreamActiveLockAcquireIds(planState, eff.planNodeId).map((id) =>
          ownerKeyOf({ kind: 'plan_node', planId: eff.planId, planNodeId: id }),
        );
        let acqRes:
          | { readonly ok: true; readonly buckets: readonly LockBucketId[] }
          | { readonly ok: false; readonly reason: 'aborted' | 'timeout' }
          | { readonly ok: false; readonly reason: 'deadlock'; readonly cycleChain: readonly string[] };
        try {
          acqRes = await this.acquireLocksSequentially(owner, specs, {
            signal: ac.signal,
            heldBuckets: [...upstreamHeld],
            chainOwnerKeys,
            onWait: (bucket, queuePosition, holderSummary) => {
              void planMb.enqueueSignal({
                type: 'lock_acquire.synced',
                ...(attemptKey ? { dispatchKey: attemptKey } : {}),
                planNodeId: eff.planNodeId,
                nodeStatus: 'waiting',
                waitingBucket: bucket,
                waitingOwnerKey: ownerKeyOf(owner),
                queuePosition,
                holderSummary,
              });
            },
          });
        } finally {
          if (this.planLockAcquireAborts.get(abortKey) === ac) {
            this.planLockAcquireAborts.delete(abortKey);
          }
        }
        if (ac.signal.aborted || planMb.getState().nodes.find((n) => n.id === eff.planNodeId)?.draft) return;
        if (!acqRes.ok) {
          await planMb.enqueueSignal({
            type: 'lock_acquire.synced',
            ...(attemptKey ? { dispatchKey: attemptKey } : {}),
            planNodeId: eff.planNodeId,
            nodeStatus: acqRes.reason === 'deadlock' ? 'failed' : 'cancelled',
            waitingBucket: null,
            queuePosition: null,
            holderSummary: null,
            released: true,
            pendingRelease: false,
            errorMessage:
              acqRes.reason === 'deadlock'
                ? `检测到资源锁循环等待：${acqRes.cycleChain.join(' -> ')}`
                : acqRes.reason,
          });
          return;
        }
        const genMap = new Map<LockBucketId, number>();
        const ownerKey = ownerKeyOf(owner);
        let firstGen: number | undefined;
        for (const b of acqRes.buckets) {
          const holder = this.lockState.buckets[b]?.holders.find((h) => h.ownerKey === ownerKey);
          if (holder?.generation !== undefined) {
            genMap.set(b, holder.generation);
            if (firstGen === undefined) firstGen = holder.generation;
          }
        }
        this.planLockUsage.set(abortKey, {
          planId: eff.planId,
          acquireNodeId: eff.planNodeId,
          buckets: [...acqRes.buckets],
          generationByBucket: genMap,
          activeUsers: new Set(),
          pendingRelease: false,
          revoked: false,
        });
        await planMb.enqueueSignal({
          type: 'lock_acquire.synced',
          ...(attemptKey ? { dispatchKey: attemptKey } : {}),
          planNodeId: eff.planNodeId,
          nodeStatus: 'completed',
          acquiredBuckets: acqRes.buckets,
          ...(firstGen !== undefined ? { lockGeneration: firstGen } : {}),
          waitingBucket: null,
          queuePosition: null,
          holderSummary: null,
          released: false,
          pendingRelease: false,
          revokedByForceRelease: false,
          activeUserPaths: [],
          errorMessage: null,
        });
        return;
      }

      case 'execute_lock_release': {
        const planMb = this.getOrCreatePlanMailbox(eff.planId);
        const planState = planMb.getState();
        const wsId =
          eff.workspaceId ?? planState.defaultWorkspaceId ?? this.ports.compileEnv.getDefaultWorkspaceId();
        const wsCfg = wsId ? this.ports.compileEnv.getWorkspace(wsId) : undefined;
        const globalLocks = this.ports.compileEnv.getGlobalResourceLocks?.() ?? [];
        const explicitTargetBuckets =
          eff.lockIds && eff.lockIds.length > 0
            ? new Set<LockBucketId>(
                eff.lockIds.map((id) => resolveResourceLockSpec(id, wsCfg, globalLocks).bucket),
              )
            : null;
        const upstreamAcquires = collectUpstreamActiveLockAcquireNodes(planState, eff.planNodeId);
        const releasedBuckets: LockBucketId[] = [];
        const deferredBuckets: LockBucketId[] = [];
        for (const acqNode of upstreamAcquires) {
          const buckets = acqNode.acquiredBuckets ?? [];
          const toRelease = explicitTargetBuckets
            ? buckets.filter((b) => explicitTargetBuckets.has(b))
            : buckets;
          if (toRelease.length === 0) continue;
          const uKey = `${eff.planId}:${acqNode.id}`;
          const usage = this.planLockUsage.get(uKey);
          const hasOtherPaths = hasOtherActiveDownstreamPaths(
            planState,
            acqNode.id,
            eff.planNodeId,
            usage?.activeUsers ?? new Set(),
          );
          if (usage && hasOtherPaths) {
            usage.pendingRelease = true;
            this.syncPlanLockHolderMeta(usage, planState);
            deferredBuckets.push(...toRelease);
            await planMb.enqueueSignal({
              type: 'lock_acquire.synced',
              planNodeId: acqNode.id,
              nodeStatus: acqNode.status,
              pendingRelease: true,
              activeUserPaths: [...usage.activeUsers],
              released: false,
            });
            continue;
          }
          const owner: LockOwner = {
            kind: 'plan_node',
            planId: eff.planId,
            planNodeId: acqNode.id,
          };
          for (const bucket of toRelease) {
            const expectedGen = usage?.generationByBucket.get(bucket);
            this.dispatchLockSignal({
              type: 'lock.release',
              bucket,
              owner,
              ...(expectedGen !== undefined ? { expectedGeneration: expectedGen } : {}),
            });
            releasedBuckets.push(bucket);
          }
          const remaining = buckets.filter((b) => !toRelease.includes(b));
          if (usage) {
            usage.buckets.splice(0, usage.buckets.length, ...remaining);
            if (remaining.length === 0) {
              this.planLockUsage.delete(uKey);
            }
          }
          await planMb.enqueueSignal({
            type: 'lock_acquire.synced',
            planNodeId: acqNode.id,
            nodeStatus: acqNode.status,
            acquiredBuckets: remaining,
            released: remaining.length === 0,
            pendingRelease: false,
            activeUserPaths: [],
            waitingBucket: null,
            queuePosition: null,
            holderSummary: null,
          });
        }
        await planMb.enqueueSignal({
          type: 'lock_release.synced',
          planNodeId: eff.planNodeId,
          nodeStatus: 'completed',
          releasedBuckets: [...new Set(releasedBuckets)],
          errorMessage:
            deferredBuckets.length > 0
              ? '尚有其他活跃路径使用该锁，已登记待释放并在最后路径退出后归还'
              : null,
        });
        return;
      }

      case 'release_plan_locks': {
        if (eff.planNodeId) {
          const uKey = `${eff.planId}:${eff.planNodeId}`;
          this.planLockAcquireAborts.get(uKey)?.abort();
          const usage = this.planLockUsage.get(uKey);
          const planMb = this.getOrCreatePlanMailbox(eff.planId);
          const planState = planMb.getState();
          if (
            usage &&
            usage.activeUsers.size > 0 &&
            hasOtherActiveDownstreamPaths(planState, eff.planNodeId, undefined, usage.activeUsers)
          ) {
            usage.pendingRelease = true;
            this.syncPlanLockHolderMeta(usage, planState);
            await planMb.enqueueSignal({
              type: 'lock_acquire.synced',
              planNodeId: eff.planNodeId,
              nodeStatus: planState.nodes.find((n) => n.id === eff.planNodeId)?.status ?? 'completed',
              pendingRelease: true,
              activeUserPaths: [...usage.activeUsers],
              released: false,
            });
            return;
          }
          this.planLockUsage.delete(uKey);
          this.dispatchLockSignal({
            type: 'lock.cancel',
            owner: { kind: 'plan_node', planId: eff.planId, planNodeId: eff.planNodeId },
          });
          return;
        }
        const prefix = `${eff.planId}:`;
        for (const [k, ac] of [...this.planLockAcquireAborts.entries()]) {
          if (k.startsWith(prefix)) ac.abort();
        }
        const planState = this.planMailboxes.get(eff.planId)?.getState();
        if (planState) {
          for (const n of planState.nodes) {
            if (n.kind === 'lock_acquire') {
              const uKey = `${eff.planId}:${n.id}`;
              const usage = this.planLockUsage.get(uKey);
              if (usage && usage.activeUsers.size > 0) {
                usage.pendingRelease = true;
                this.syncPlanLockHolderMeta(usage, planState);
                void this.getOrCreatePlanMailbox(eff.planId).enqueueSignal({
                  type: 'lock_acquire.synced',
                  planNodeId: n.id,
                  nodeStatus: n.status,
                  pendingRelease: true,
                  activeUserPaths: [...usage.activeUsers],
                  released: false,
                });
              } else {
                this.planLockUsage.delete(uKey);
                this.dispatchLockSignal({
                  type: 'lock.cancel',
                  owner: { kind: 'plan_node', planId: eff.planId, planNodeId: n.id },
                });
              }
            }
          }
        }
        return;
      }
    }
  }

  private async executeAssistantOrchestratorTurn(
    planId: PlanId,
    spec: AssistantFormalTurnSpec,
    signal: AbortSignal,
    anchorNodeId?: PlanNodeId,
    rootNodeId?: PlanNodeId,
  ): Promise<TurnOutcome> {
    if (signal.aborted) {
      return { kind: 'aborted' };
    }
    const runId = makeAssistantNodeRunId(planId, anchorNodeId, rootNodeId);
    const turnId = this.ports.ids.next('turn');
    const runMb = this.getOrCreateRunMailbox(runId);
    const existing = runMb.getState();
    const driver = this.ports.engines.get(spec.engine);
    const status = driver ? await driver.probe() : undefined;
    if (signal.aborted) {
      return { kind: 'aborted' };
    }
    const caps = status?.capabilities ?? DEFAULT_EXT_CAPS;
    const displayInput = spec.displayPrompt ?? spec.prompt;
    const inputRef = await this.ports.blobStore.put(new TextEncoder().encode(displayInput), 'text/plain');
    if (signal.aborted) {
      return { kind: 'aborted' };
    }
    const origin = {
      kind: 'assistant' as const,
      planId,
      agentId: asAgentId('orchestrator'),
      ...(anchorNodeId && anchorNodeId !== rootNodeId ? { planNodeId: anchorNodeId } : {}),
    };

    const drive: Omit<TurnDriveSpec, 'runId' | 'turnId' | 'session'> = {
      cwd: spec.cwd,
      engine: spec.engine,
      ...(spec.resolvedModelConfig ? { resolvedModelConfig: spec.resolvedModelConfig } : {}),
      model: spec.model,
      prompt: spec.prompt,
      ...(spec.systemPrompt ? { systemPrompt: spec.systemPrompt } : {}),
      ...(spec.images && spec.images.length > 0 ? { images: spec.images } : {}),
      permission: spec.permission,
      timeouts: spec.timeouts,
      origin,
      studioAccess: spec.studioAccess,
    };
    this.pendingTurnSpecs.set(turnId, drive);

    const mode: 'new' | 'continue' =
      existing.lastSeq > 0 && existing.sessionId && caps.resume ? 'continue' : 'new';
    const isScopedSubNode = Boolean(anchorNodeId && anchorNodeId !== rootNodeId);
    const sig: Extract<RunSignal, { type: 'turn.requested' }> = {
      type: 'turn.requested',
      targetRunId: runId,
      turnId,
      title: isScopedSubNode ? `Orchestrator (${planId} · ${anchorNodeId})` : `Orchestrator (${planId})`,
      origin: { kind: 'assistant', planId },
      runOrigin: origin,
      open: {
        engine: spec.engine,
        model: spec.model,
        ...(spec.resolvedModelConfig ? { resolvedModelConfig: spec.resolvedModelConfig } : {}),
        cwd: spec.cwd,
        capabilities: caps,
      },
      ...(spec.resolvedModelConfig ? { resolvedModelConfig: spec.resolvedModelConfig } : {}),
      model: spec.model,
      permission: spec.permission,
      inputRef,
      ...(spec.images && spec.images.length > 0 ? { images: spec.images } : {}),
      mode,
      drive,
    };
    this.pendingTurnSignals.set(turnId, sig);

    const outcomePromise = new Promise<TurnOutcome>((resolve) => {
      this.assistantTurnWaiters.set(turnId, resolve);
    });
    this.turnParentAbortSignals.set(turnId, signal);

    const onAbort = () => {
      this.abortControllers.get(turnId)?.abort();
    };
    signal.addEventListener('abort', onAbort, { once: true });

    try {
      await runMb.enqueueSignal(sig);
      return await outcomePromise;
    } finally {
      signal.removeEventListener('abort', onAbort);
      this.turnParentAbortSignals.delete(turnId);
    }
  }

  private async createHandoffDraftWork(
    runState: RunState,
    draftWorkId: WorkId,
    note?: string,
  ): Promise<void> {
    const lastTurn = runState.turns[runState.turns.length - 1];
    const summary = await this.recoverDelivery(lastTurn?.summary ?? '', runState.id, lastTurn?.turnId);
    const goal = note ? `${note}\n\n${summary}`.trim() : summary || runState.title;
    const wsId = runState.origin.kind === 'chat' ? runState.origin.workspaceId : undefined;
    const cEnv = this.ports.compileEnv.getCompileEnv(wsId);
    const firstValidAgent = Object.values(cEnv.agents).find((a) => a.status === 'valid')?.id;
    await this.dispatch({
      type: 'work.create',
      workId: draftWorkId,
      title: `对话接力：${runState.title}`,
      goal,
      source: {
        kind: 'linear',
        steps: [
          {
            kind: 'task',
            id: asNodeId('follow_up'),
            name: '跟进任务',
            executor: firstValidAgent
              ? { kind: 'agent', agentRef: asAgentId(firstValidAgent) as never, prompt: { template: goal } }
              : { kind: 'simulated' },
            ...(wsId ? { workspace: wsId } : {}),
          },
          { kind: 'gate', id: asNodeId('review'), name: '审核' },
        ],
      },
    });
  }

  syncRemoteWorkSummaries(_nodeId: FederatedNodeId, works: readonly WorkSummary[]): void {
    for (const ws of works) {
      const link = this.planWorkLinks.get(ws.id);
      if (!link) continue;
      const mb = this.getOrCreatePlanMailbox(link.planId);
      const curNode = mb.getState().nodes.find((n) => n.id === link.planNodeId);
      if (curNode?.failedAttempts?.some((t) => t.workId === ws.id)) continue;
      if (curNode?.kind === 'work' && curNode.workStatus === ws.status) continue;
      void mb.enqueueSignal({
        type: 'work.linked_status',
        planNodeId: link.planNodeId,
        workId: ws.id,
        workStatus: ws.status,
      });
    }
  }

  private findActiveWorkLease(workId: WorkId): LeaseState | undefined {
    for (const mb of this.leaseMailboxes.values()) {
      const st = mb.getState();
      if (st.lastSeq === 0 || st.status === 'released') continue;
      if (st.owner.kind === 'work' && st.owner.workId === workId) {
        return st;
      }
    }
    return undefined;
  }

  private getActiveLeasesMap(): ReadonlyMap<LeaseId, LeaseState> {
    const map = new Map<LeaseId, LeaseState>();
    for (const [lid, mb] of this.leaseMailboxes.entries()) {
      const st = mb.getState();
      if (st.lastSeq > 0 && st.status !== 'released') {
        map.set(lid, st);
      }
    }
    return map;
  }

  private async landingKeys(lease: LeaseState, target: string) {
    const paths = lease.mount?.repos.map((repo) => repo.relPath) ?? ['.'];
    const identities = await this.ports.workspaceOps?.repositoryKeys?.(lease.workspaceId, paths);
    const fallback = this.ports.compileEnv.getWorkspace(lease.workspaceId)?.rootPath ?? lease.workspaceId;
    const branch = target.trim().replace(/^refs\/heads\//, '');
    return (identities?.length ? identities : [fallback]).map((repo) => JSON.stringify([repo, branch]));
  }
  private enqueueOnTargetBranchQueue(
    keys: readonly string[],
    source: Omit<LandingQueueMember, 'position' | 'status'>,
    task: () => Promise<void>,
  ): Promise<void> {
    // Reserve all participating repositories synchronously so partially overlapping merges cannot interleave.
    const unique = [...new Set(keys)].sort();
    const ahead = unique.map((key) => this.targetBranchMergeQueues.get(key));
    const member = { ...source, status: 'queued' as LandingQueueMember['status'] };
    const next = Promise.allSettled(ahead)
      .then(() => {
        member.status = 'running';
        this.notifyLocks();
        return task();
      })
      .finally(() => {
        for (const key of unique) {
          const queue = this.landingMembers.get(key);
          queue?.delete(member);
          if (!queue?.size) this.landingMembers.delete(key);
          if (this.targetBranchMergeQueues.get(key) === next) this.targetBranchMergeQueues.delete(key);
        }
        this.notifyLocks();
      });
    for (const key of unique) {
      this.targetBranchMergeQueues.set(key, next);
      const entries = this.landingMembers.get(key) ?? new Set<typeof member>();
      entries.add(member);
      this.landingMembers.set(key, entries);
    }
    this.notifyLocks();
    return next;
  }

  private syncLinkedPlanFromRun(rs: RunState): void {
    const link = this.planRunLinks.get(rs.id);
    if (!link) return;
    const planMb = this.planMailboxes.get(link.planId);
    if (
      !planMb ||
      planMb.getState().lastSeq === 0 ||
      planMb
        .getState()
        .nodes.some((n) => n.id === link.planNodeId && n.failedAttempts?.some((t) => t.runId === rs.id))
    )
      return;
    const nodeStatus = linkedRunStatus(rs) ?? 'pending';
    const files = ['completed', 'failed'].includes(nodeStatus)
      ? this.deliveryFiles(planMb.getState(), link.planNodeId, rs.turns.length || 1)
      : undefined;
    void planMb.enqueueSignal({
      type: 'run.linked_status',
      planNodeId: link.planNodeId,
      runId: rs.id,
      nodeStatus: files?.failed ? 'failed' : nodeStatus,
      turnCount: rs.turns.length,
      ...linkedReplyFields(rs),
      ...(files ? { artifactRefs: files.refs } : {}),
      ...(files?.failed ? { deliverySummary: '交付文件收集不完整，请检查交付目录' } : {}),
      ...(rs.config.leaseId ? { leaseId: rs.config.leaseId } : {}),
    });
  }

  private syncLinkedPlanFromLease(leaseAfter: LeaseState, envs: readonly AnyEnvelope[]): void {
    const nodeLink = this.planNodeLeaseLinks.get(leaseAfter.id);
    if (nodeLink) {
      const planMb = this.planMailboxes.get(nodeLink.planId);
      if (planMb && planMb.getState().lastSeq > 0) {
        const planState = planMb.getState();
        const forkNode = planState.nodes.find((n) => n.id === nodeLink.planNodeId);
        if (forkNode?.kind === 'branch_fork') {
          if (envs.some((e) => e.type === 'lease.mounted')) {
            void planMb.enqueueSignal({
              type: 'branch_fork.synced',
              planNodeId: forkNode.id,
              nodeStatus: 'completed',
              leaseId: leaseAfter.id,
              ...(leaseAfter.branchName ? { branchName: leaseAfter.branchName } : {}),
              ...(leaseAfter.targetBranch ? { targetBranch: leaseAfter.targetBranch } : {}),
              ...(leaseAfter.mount?.effectiveCwd ? { effectiveCwd: leaseAfter.mount.effectiveCwd } : {}),
              errorMessage: null,
            });
          } else if (envs.some((e) => e.type === 'lease.mount_failed')) {
            void planMb.enqueueSignal({
              type: 'branch_fork.synced',
              planNodeId: forkNode.id,
              nodeStatus: 'failed',
              leaseId: leaseAfter.id,
              errorMessage: leaseAfter.error?.message ?? '拉出分支失败',
            });
          }
        }
      }
    }
    if (leaseAfter.owner.kind !== 'work' || !leaseAfter.targetBranchLocked) return;
    if (leaseAfter.status === 'blocked' && isSyncBlock(leaseAfter.error)) return;
    const link = this.planWorkLinks.get(leaseAfter.owner.workId);
    if (!link) return;

    const planMb = this.getOrCreatePlanMailbox(link.planId);
    const targetBranch = leaseAfter.landing?.targetBranch ?? leaseAfter.targetBranch;
    const workId = leaseAfter.owner.workId;

    if (envs.some((e) => e.type === 'landing.completed')) {
      void planMb.enqueueSignal({
        type: 'work.merge_status',
        planNodeId: link.planNodeId,
        workId,
        mergeStatus: 'merged',
        mergedAtMs: this.ports.clock.nowMs(),
        mergeConflictFiles: [],
        mergeResolveRunId: null,
        mergeErrorSummary: null,
        ...(targetBranch ? { targetBranch } : {}),
      });
      return;
    }

    if (envs.some((e) => e.type === 'landing.started')) {
      void planMb.enqueueSignal({
        type: 'work.merge_status',
        planNodeId: link.planNodeId,
        workId,
        mergeStatus: 'merging',
        mergeErrorSummary: null,
        ...(targetBranch ? { targetBranch } : {}),
      });
      return;
    }

    if (envs.some((e) => e.type === 'landing.conflict' || e.type === 'lease.sync_conflict')) {
      void planMb.enqueueSignal({
        type: 'work.merge_status',
        planNodeId: link.planNodeId,
        workId,
        mergeStatus: 'conflict',
        ...(leaseAfter.landing?.conflictFiles
          ? { mergeConflictFiles: leaseAfter.landing.conflictFiles }
          : {}),
        mergeErrorSummary: leaseAfter.error?.message ?? null,
        ...(targetBranch ? { targetBranch } : {}),
      });
      return;
    }

    if (envs.some((e) => e.type === 'landing.blocked')) {
      void planMb.enqueueSignal({
        type: 'work.merge_status',
        planNodeId: link.planNodeId,
        workId,
        mergeStatus: 'conflict',
        mergeErrorSummary: leaseAfter.error?.message ?? '合入被阻塞',
        ...(targetBranch ? { targetBranch } : {}),
      });
      return;
    }

    if (
      envs.some(
        (e) =>
          e.type === 'landing.aborted' ||
          (e.type === 'lease.synced' && (e.payload as { continued?: boolean }).continued),
      )
    ) {
      void planMb.enqueueSignal({
        type: 'work.merge_status',
        planNodeId: link.planNodeId,
        workId,
        mergeStatus: 'idle',
        mergeConflictFiles: [],
        mergeResolveRunId: null,
        mergeErrorSummary: null,
        ...(targetBranch ? { targetBranch } : {}),
      });
    }
  }

  private maybeEnqueueAutoMergeToParentBranch(planId: PlanId, planNodeId: PlanNodeId, workId: WorkId): void {
    if (!this.canAutoMergeWorkToParentBranch(planId, workId)) return;

    const workLease = this.findActiveWorkLease(workId);
    if (workLease?.status !== 'mounted') return;
    if (!workLease.targetBranchLocked || !workLease.targetBranch) return;

    const parentPlanLease = this.findActivePlanLease(planId, workLease.workspaceId);
    if (parentPlanLease?.status !== 'mounted') return;
    const parentBranch = parentPlanLease.branchName ?? parentPlanLease.mount?.repos[0]?.branch;
    if (!parentBranch || workLease.targetBranch !== parentBranch) return;

    if (this.queuedAutoMergeLeaseIds.has(workLease.id)) return;
    this.queuedAutoMergeLeaseIds.add(workLease.id);

    const planMb = this.getOrCreatePlanMailbox(planId);
    void planMb.enqueueSignal({
      type: 'work.merge_status',
      planNodeId,
      workId,
      mergeStatus: 'queued',
      targetBranch: parentBranch,
    });

    void this.trackRepairUser({ planId, planNodeId }, () =>
      this.landingKeys(workLease, parentBranch)
        .then((queueKey) =>
          this.enqueueOnTargetBranchQueue(
            queueKey,
            { leaseId: workLease.id, targetBranch: parentBranch, planId, planNodeId },
            async () => {
              try {
                if (
                  this.recoveryStopped(planId, planNodeId) ||
                  !this.canAutoMergeWorkToParentBranch(planId, workId)
                )
                  return;
                const latestLease = this.leaseMailboxes.get(workLease.id)?.getState();
                if (latestLease?.status !== 'mounted') return;
                if (!latestLease.targetBranchLocked || latestLease.targetBranch !== parentBranch) return;

                await planMb.enqueueSignal({
                  type: 'work.merge_status',
                  planNodeId,
                  workId,
                  mergeStatus: 'merging',
                  targetBranch: parentBranch,
                });
                if (!this.canAutoMergeWorkToParentBranch(planId, workId)) return;

                const settled = new Promise<LeaseState>((resolve) => {
                  this.leaseLandWaiters.set(workLease.id, resolve);
                });

                const landRes = await this.dispatchDirect({
                  type: 'lease.land',
                  leaseId: workLease.id,
                  seenSeq: latestLease.lastSeq,
                  style: 'squash',
                  releaseAfter: true,
                  targetBranch: parentBranch,
                });

                if (!landRes.ok) {
                  this.leaseLandWaiters.delete(workLease.id);
                  await planMb.enqueueSignal({
                    type: 'work.merge_status',
                    planNodeId,
                    workId,
                    mergeStatus: 'conflict',
                    mergeErrorSummary: landRes.error.message,
                    targetBranch: parentBranch,
                  });
                  return;
                }

                const finalLease = await settled;
                if (this.recoveryStopped(planId, planNodeId)) return;
                if (finalLease.status !== 'mounted' && finalLease.status !== 'released') {
                  await planMb.enqueueSignal({
                    type: 'work.merge_status',
                    planNodeId,
                    workId,
                    mergeStatus: 'conflict',
                    ...(finalLease.landing?.conflictFiles
                      ? { mergeConflictFiles: finalLease.landing.conflictFiles }
                      : {}),
                    targetBranch: parentBranch,
                  });
                } else {
                  await planMb.enqueueSignal({
                    type: 'work.merge_status',
                    planNodeId,
                    workId,
                    mergeStatus: 'merged',
                    mergedAtMs: this.ports.clock.nowMs(),
                    targetBranch: parentBranch,
                  });
                }
              } finally {
                this.queuedAutoMergeLeaseIds.delete(workLease.id);
              }
            },
          ),
        )
        .catch((cause) => {
          this.queuedAutoMergeLeaseIds.delete(workLease.id);
          return planMb.enqueueSignal({
            type: 'work.merge_status',
            planNodeId,
            workId,
            mergeStatus: 'conflict',
            mergeErrorSummary: String(cause),
          });
        }),
    ).finally(() => this.queuedAutoMergeLeaseIds.delete(workLease.id));
  }

  private canAutoMergeWorkToParentBranch(planId: PlanId, workId: WorkId): boolean {
    const planState = this.planMailboxes.get(planId)?.getState();
    if (!planState || planState.lastSeq === 0) return false;
    if (planState.status === 'done' || planState.status === 'cancelled') return false;
    if (planState.settings.autoMergeToParentBranch === false) return false;
    const workLease = this.findActiveWorkLease(workId);
    if (workLease?.status !== 'mounted' || !workLease.targetBranchLocked || !workLease.targetBranch) {
      return false;
    }
    const parentPlanLease = this.findActivePlanLease(planId, workLease.workspaceId);
    if (parentPlanLease?.status !== 'mounted') return false;
    const parentBranch = parentPlanLease.branchName ?? parentPlanLease.mount?.repos[0]?.branch;
    return Boolean(parentBranch && workLease.targetBranch === parentBranch);
  }

  private syncLinkedPlanFromWork(ws: WorkState): void {
    const link = this.planWorkLinks.get(ws.id);
    if (!link) return;
    const progress = computeWorkStepProgress(ws);
    let deliverySummary: string | undefined;
    for (const n of ws.plan.nodes) {
      const ns = ws.nodes[n.id];
      if (ns?.status === 'completed' && ns.output?.summary) {
        deliverySummary = ns.output.summary.slice(0, 2000);
      }
    }
    const plan = this.planMailboxes.get(link.planId)?.getState();
    const files =
      plan && ['completed', 'failed', 'cancelled'].includes(ws.status)
        ? this.workFiles(plan, link.planNodeId, ws)
        : undefined;
    const willAutoMerge =
      !files?.failed && ws.status === 'completed' && this.canAutoMergeWorkToParentBranch(link.planId, ws.id);
    void this.getOrCreatePlanMailbox(link.planId).enqueueSignal({
      type: 'work.linked_status',
      planNodeId: link.planNodeId,
      workId: ws.id,
      workStatus: files?.failed ? 'failed' : ws.status,
      ...(files ? { artifactRefs: files.refs } : {}),
      workTimingActive: ws.timing ? ws.timing.activeSegmentStartedAtMs !== null : true,
      stepProgress: progress.text,
      ...(files?.failed
        ? { deliverySummary: '交付文件收集失败，请检查交付目录' }
        : deliverySummary !== undefined
          ? { deliverySummary }
          : {}),
      ...(willAutoMerge ? { mergeStatus: 'queued' } : {}),
    });
    if (!files?.failed && ws.status === 'completed') {
      this.maybeEnqueueAutoMergeToParentBranch(link.planId, link.planNodeId, ws.id);
    }
    if (ws.status === 'completed' || ws.status === 'failed' || ws.status === 'cancelled') {
      for (const usage of this.planLockUsage.values()) {
        if (usage.planId === link.planId && usage.activeUsers.delete(link.planNodeId)) {
          void this.maybeFinalizeDeferredRelease(usage, link.planNodeId);
        }
      }
    }
  }

  private async waitForStoppedWorkContinuation(
    workId: WorkId,
    nodeId: NodeId,
    turnId: TurnId,
    runId: RunId,
    signal: AbortSignal,
  ): Promise<'ready' | 'aborted' | 'failed'> {
    if (signal.aborted) {
      return 'aborted';
    }
    const workMb = this.getOrCreateWorkMailbox(workId);
    return new Promise<'ready' | 'aborted' | 'failed'>((resolve) => {
      let settled = false;
      const finish = (res: 'ready' | 'aborted' | 'failed') => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        this.workContinuationWaiters.delete(turnId);
        resolve(res);
      };
      const onAbort = () => finish('aborted');
      signal.addEventListener('abort', onAbort, { once: true });
      this.workContinuationWaiters.set(turnId, { workId, nodeId, resolve: finish });

      void workMb
        .enqueueSignal({
          type: 'node.turn_continued',
          nodeId,
          turnId,
          runId,
        })
        .then(() => {
          if (settled) return;
          const ns = workMb.getState()?.nodes[nodeId];
          if (ns?.status === 'running' && ns.turnId === turnId) {
            finish('ready');
          } else if (ns?.status !== 'queued' || ns.pendingContinuation?.turnId !== turnId) {
            finish('failed');
          }
        })
        .catch(() => finish('failed'));
    });
  }

  private dispatchLockSignal(sig: LockSignal): void {
    const res = lockSchedulerDecider.decide(this.lockState, sig, {
      nowMs: this.ports.clock.nowMs(),
      newId: (k) => this.ports.ids.next(k),
    });
    if (!res.ok) return;
    let next = this.lockState;
    const effects: LockEffect[] = [];
    for (const ev of res.value) {
      next = lockSchedulerDecider.evolve(next, ev);
      effects.push(...lockSchedulerDecider.react(next, ev));
    }
    if (
      res.value.some(
        (event) => event.bucket.startsWith('res:') && 'owner' in event && event.owner.kind === 'external',
      )
    ) {
      this.saveExternalLockLeases(next);
    }
    this.lockState = next;
    for (const event of res.value) {
      if (event.type !== 'lock.released') continue;
      const key = `${event.bucket}|${ownerKeyOf(event.owner)}`;
      for (const wake of this.lockGrantWaiters.get(key) ?? []) wake();
    }
    this.notifyLocks();

    for (const eff of effects) {
      if (eff.kind === 'notify_lock_granted') {
        const key = `${eff.bucket}|${ownerKeyOf(eff.owner)}`;
        const waiters = this.lockGrantWaiters.get(key);
        if (waiters) {
          this.lockGrantWaiters.delete(key);
          for (const wake of waiters) wake();
        }
        if (eff.owner.kind === 'work') {
          const link = this.planWorkLinks.get(eff.owner.workId);
          if (link) {
            const existingNode = this.planMailboxes
              .get(link.planId)
              ?.getState()
              .nodes.find((n) => n.id === link.planNodeId);
            if (existingNode?.lockWaitBucket) {
              void this.getOrCreatePlanMailbox(link.planId).enqueueSignal({
                type: 'node.lock_wait',
                planNodeId: link.planNodeId,
                lockWaitBucket: null,
              });
            }
          }
          void this.getOrCreateWorkMailbox(eff.owner.workId).enqueueSignal({
            type: 'lock.granted',
            bucket: eff.bucket,
          });
        } else if (eff.owner.kind === 'lease') {
          void this.getOrCreateLeaseMailbox(eff.owner.leaseId).enqueueSignal({
            type: 'lock.granted',
            bucket: eff.bucket,
          });
        }
      }
    }
  }

  private resolveBucketCapacity(bucket: LockBucketId): number {
    if (!bucket.startsWith('res:')) return 1;
    const parts = bucket.split(':');
    const scopePart = parts[1];
    const lockId = parts.slice(2).join(':');
    const globalLocks = this.ports.compileEnv.getGlobalResourceLocks?.() ?? [];
    if (scopePart === 'global') {
      const g = globalLocks.find((r) => r.id.trim() === lockId);
      return Math.max(1, Math.floor(g?.capacity ?? 1));
    }
    const wsCfg = scopePart ? this.ports.compileEnv.getWorkspace(scopePart as WorkspaceId) : undefined;
    if (wsCfg) {
      const resolved = resolveResourceLockSpec(`workspace:${lockId}`, wsCfg, globalLocks);
      return resolved.capacity;
    }
    return 1;
  }

  /**
   * Synchronize live lock bucket capacities after global settings or workspace configs change (WS-R04).
   * Scale-down preserves existing holders; scale-up wakes queued waiters in FIFO order.
   */
  syncLockCapacities(): void {
    for (const [bKey, bucketState] of Object.entries(this.lockState.buckets)) {
      const bucket = bKey as LockBucketId;
      if (bucket.startsWith('res:')) {
        const nextCap = this.resolveBucketCapacity(bucket);
        if (bucketState.capacity !== nextCap) {
          this.dispatchLockSignal({ type: 'lock.set_capacity', bucket, capacity: nextCap });
        }
      } else if (bucket.startsWith('slot:')) {
        const wsId = bucket.slice('slot:'.length) as WorkspaceId;
        const wsCfg = this.ports.compileEnv.getWorkspace(wsId);
        const maxSlots = wsCfg?.worktree?.maxSlots;
        const nextCap = typeof maxSlots === 'number' && maxSlots > 0 ? Math.floor(maxSlots) : 0;
        if (bucketState.capacity !== nextCap) {
          this.dispatchLockSignal({ type: 'lock.set_capacity', bucket, capacity: nextCap });
        }
      }
    }
    this.notifyLocks();
  }

  private findActiveLeaseByCwd(cwd: string): LeaseState | undefined {
    const norm = cwd.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    for (const mb of this.leaseMailboxes.values()) {
      const st = mb.getState();
      if (st.lastSeq === 0 || st.status === 'released') continue;
      const eff = st.mount?.effectiveCwd;
      if (eff && eff.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() === norm) {
        return st;
      }
    }
    return undefined;
  }

  private allHoldersAreAncestors(
    holders: readonly { readonly owner: LockOwner }[],
    leaseState: LeaseState,
  ): boolean {
    const ancestors = new Set<LeaseId>();
    let cur: LeaseState | undefined = leaseState;
    const seen = new Set<LeaseId>();
    while (cur?.parent && !seen.has(cur.parent.leaseId)) {
      seen.add(cur.parent.leaseId);
      ancestors.add(cur.parent.leaseId);
      cur = this.leaseMailboxes.get(cur.parent.leaseId)?.getState();
    }
    if (ancestors.size === 0) return false;
    return holders.every((h) => h.owner.kind === 'lease' && ancestors.has(h.owner.leaseId));
  }

  /** Members of one group share a single lock. It is given back when the last member leaves. */
  private async acquireSerialPermit(
    user: string,
    groupKey: string,
    bucket: LockBucketId,
    opts?: { readonly signal?: AbortSignal },
  ): Promise<boolean> {
    const id = `${groupKey}|${bucket}`;
    let claim = this.serialClaims.get(user);
    if (claim?.group !== id) {
      this.releaseSerialPermit(user);
      claim = { group: id };
      this.serialClaims.set(user, claim);
    }
    let group = this.serialGroups.get(id);
    if (!group) {
      const owner: LockOwner = {
        kind: 'external',
        leaseToken: `serial_${groupKey}`,
        label: `串行组 ${groupKey}`,
      };
      group = { bucket, owner, users: new Set() };
      this.serialGroups.set(id, group);
    }
    group.users.add(user);
    const { owner } = group;
    const ownerKey = ownerKeyOf(owner);
    if (!this.isLockHeldBy(bucket, ownerKey)) {
      this.dispatchLockSignal({ type: 'lock.request', bucket, owner, capacity: 1, scope: 'workspace' });
      const waited = await this.waitForLockGrant(bucket, ownerKey, {
        ...(opts?.signal ? { signal: opts.signal } : {}),
      });
      if (!waited.ok) {
        if (this.serialClaims.get(user) === claim) this.releaseSerialPermit(user);
        return false;
      }
    }
    return this.serialClaims.get(user) === claim;
  }

  private releaseSerialPermit(user: string): boolean {
    const claim = this.serialClaims.get(user);
    if (!claim) return false;
    this.serialClaims.delete(user);
    const group = this.serialGroups.get(claim.group);
    group?.users.delete(user);
    if (group?.users.size === 0) {
      this.serialGroups.delete(claim.group);
      this.dispatchLockSignal({ type: 'lock.release', bucket: group.bucket, owner: group.owner });
    }
    return true;
  }

  private syncPlanLockHolderMeta(
    usage: {
      readonly planId: PlanId;
      readonly acquireNodeId: PlanNodeId;
      readonly buckets: readonly LockBucketId[];
      readonly activeUsers: ReadonlySet<PlanNodeId>;
      pendingRelease: boolean;
    },
    planState?: PlanState,
  ): void {
    const ownerKey = ownerKeyOf({
      kind: 'plan_node',
      planId: usage.planId,
      planNodeId: usage.acquireNodeId,
    });
    const activeUsers = [...usage.activeUsers].map((uid) => {
      const node = planState?.nodes.find((n) => n.id === uid);
      return {
        kind: node?.kind ?? 'plan_node',
        id: uid,
        label: node?.title ?? uid,
      };
    });
    for (const bucket of usage.buckets) {
      this.dispatchLockSignal({
        type: 'lock.update_holder_meta',
        bucket,
        ownerKey,
        activeUsers,
        pendingRelease: usage.pendingRelease,
      });
    }
  }

  private async maybeFinalizeDeferredRelease(
    usage: {
      readonly planId: PlanId;
      readonly acquireNodeId: PlanNodeId;
      readonly buckets: LockBucketId[];
      readonly generationByBucket: Map<LockBucketId, number>;
      readonly activeUsers: Set<PlanNodeId>;
      pendingRelease: boolean;
      revoked: boolean;
    },
    exitingNodeId?: PlanNodeId,
  ): Promise<void> {
    const planMb = this.planMailboxes.get(usage.planId);
    const planState = planMb?.getState();
    this.syncPlanLockHolderMeta(usage, planState);
    if (!usage.pendingRelease) return;
    const stillActive =
      planState &&
      hasOtherActiveDownstreamPaths(planState, usage.acquireNodeId, exitingNodeId, usage.activeUsers);
    if (stillActive) return;

    const uKey = `${usage.planId}:${usage.acquireNodeId}`;
    this.planLockUsage.delete(uKey);
    const owner: LockOwner = {
      kind: 'plan_node',
      planId: usage.planId,
      planNodeId: usage.acquireNodeId,
    };
    for (const bucket of usage.buckets) {
      const expectedGen = usage.generationByBucket.get(bucket);
      this.dispatchLockSignal({
        type: 'lock.release',
        bucket,
        owner,
        ...(expectedGen !== undefined ? { expectedGeneration: expectedGen } : {}),
      });
    }
    if (planMb && planState) {
      const acqNode = planState.nodes.find((n) => n.id === usage.acquireNodeId);
      if (acqNode && acqNode.kind === 'lock_acquire') {
        await planMb.enqueueSignal({
          type: 'lock_acquire.synced',
          planNodeId: usage.acquireNodeId,
          nodeStatus: acqNode.status,
          acquiredBuckets: [],
          released: true,
          pendingRelease: false,
          activeUserPaths: [],
          waitingBucket: null,
          queuePosition: null,
          holderSummary: null,
        });
      }
    }
  }

  private describeLockOwner(owner: LockOwner): string {
    return this.resolveLockParticipant(owner).title;
  }

  private resolveLockParticipant(owner: LockOwner): LockParticipantView {
    const unavailable = (title: string, reason: 'deleted' | 'unresolved'): LockParticipantView => ({
      title,
      target: { kind: 'unavailable', reason },
    });
    if (owner.kind === 'external') {
      const label = owner.label?.trim();
      const suffix = label || (owner.pid !== undefined ? `PID ${owner.pid}` : undefined);
      return {
        title: suffix ? `外部进程 · ${suffix}` : '外部进程',
        target: {
          kind: 'external',
          ...(label ? { label } : {}),
          ...(owner.pid !== undefined ? { pid: owner.pid } : {}),
        },
      };
    }

    const lease = owner.kind === 'lease' ? this.getLease(owner.leaseId) : undefined;
    const workId =
      owner.kind === 'work' ? owner.workId : lease?.owner.kind === 'work' ? lease.owner.workId : undefined;
    const runId =
      owner.kind === 'run' ? owner.runId : lease?.owner.kind === 'run' ? lease.owner.runId : undefined;
    const run = runId ? this.getRun(runId) : undefined;
    const work = workId ? this.getWork(workId) : undefined;
    if ((runId && !run) || (workId && !work) || (owner.kind === 'lease' && !lease)) {
      return unavailable('目标任务或节点已不存在', 'deleted');
    }
    const associatedWorkId = run?.origin.kind === 'work' ? run.origin.workId : workId;
    const link =
      owner.kind === 'plan_node'
        ? owner
        : run
          ? this.resolveRunPlanLink(run)
          : associatedWorkId
            ? this.resolveWorkPlanLink(associatedWorkId)
            : lease?.owner.kind === 'plan'
              ? { planId: lease.owner.planId }
              : undefined;
    const workspaceId =
      run?.config.workspaceId ??
      (run?.origin.kind === 'chat' ? run.origin.workspaceId : undefined) ??
      work?.workspaceId ??
      lease?.workspaceId;
    if (link?.planId) {
      const plan = this.getPlan(link.planId);
      const node = plan?.nodes.find((candidate) => candidate.id === link.planNodeId);
      if (!plan || (link.planNodeId && !node)) return unavailable('目标任务或节点已不存在', 'deleted');
      const planWorkspace =
        plan.scope.kind === 'workspace' ? plan.scope.workspaceId : (plan.defaultWorkspaceId ?? workspaceId);
      if (node && planWorkspace) {
        const workspaceName = this.ports.compileEnv.getWorkspace(planWorkspace)?.title;
        return {
          title: `${plan.brief.title} / ${node.title}`,
          ...(workspaceName ? { workspaceName } : {}),
          planTitle: plan.brief.title,
          nodeTitle: node.title,
          target: {
            kind: 'plan_node',
            workspaceId: planWorkspace,
            planId: plan.id,
            planNodeId: node.id,
            ...(associatedWorkId ? { workId: associatedWorkId } : {}),
            ...(runId ? { runId } : {}),
          },
        };
      }
      return unavailable(node?.title ?? plan.brief.title, 'unresolved');
    }
    const title = run?.title?.trim() || work?.title.trim() || (run ? '单聊' : work ? '工作' : '分支租约');
    if (workspaceId && (runId || workId)) {
      const workspaceName = this.ports.compileEnv.getWorkspace(workspaceId)?.title;
      return {
        title,
        ...(workspaceName ? { workspaceName } : {}),
        target: workId ? { kind: 'work', workspaceId, workId } : { kind: 'chat', workspaceId, runId: runId! },
      };
    }
    return unavailable(title, 'unresolved');
  }

  private getLockWaitInfo(
    bucket: LockBucketId,
    ownerKey: string,
  ): { readonly queuePosition: number; readonly holderSummary: string } | null {
    const b = this.lockState.buckets[bucket];
    if (!b) return null;
    const idx = b.waiters.findIndex((w) => w.ownerKey === ownerKey);
    if (idx < 0) return null;
    const holderSummary = b.holders.map((h) => this.describeLockOwner(h.owner)).join('、') || '其他任务';
    return { queuePosition: idx + 1, holderSummary };
  }

  private isLockHeldBy(bucket: LockBucketId, ownerKey: string): boolean {
    const b = this.lockState.buckets[bucket];
    return Boolean(b?.holders.some((h) => h.ownerKey === ownerKey));
  }

  private waitForLockGrant(
    bucket: LockBucketId,
    ownerKey: string,
    opts?: { readonly signal?: AbortSignal; readonly timeoutMs?: number },
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: 'aborted' | 'timeout' }> {
    if (this.isLockHeldBy(bucket, ownerKey)) return Promise.resolve({ ok: true });
    if (opts?.signal?.aborted) return Promise.resolve({ ok: false, reason: 'aborted' });

    const waitKey = `${bucket}|${ownerKey}`;
    return new Promise((resolve) => {
      let settled = false;
      let cancelTimer: (() => void) | undefined;
      const cleanup = () => {
        const set = this.lockGrantWaiters.get(waitKey);
        if (set) {
          set.delete(onGrant);
          if (set.size === 0) this.lockGrantWaiters.delete(waitKey);
        }
        opts?.signal?.removeEventListener('abort', onAbort);
        cancelTimer?.();
      };
      const onGrant = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(this.isLockHeldBy(bucket, ownerKey) ? { ok: true } : { ok: false, reason: 'aborted' });
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({ ok: false, reason: 'aborted' });
      };
      let set = this.lockGrantWaiters.get(waitKey);
      if (!set) {
        set = new Set();
        this.lockGrantWaiters.set(waitKey, set);
      }
      set.add(onGrant);
      opts?.signal?.addEventListener('abort', onAbort, { once: true });
      if (opts?.timeoutMs !== undefined && opts.timeoutMs >= 0) {
        cancelTimer = this.ports.timer.schedule(opts.timeoutMs, () => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve({ ok: false, reason: 'timeout' });
        });
      }
    });
  }

  private async acquireLocksSequentially(
    owner: LockOwner,
    specs: readonly ResolvedResourceLockSpec[],
    opts?: {
      readonly signal?: AbortSignal;
      readonly timeoutMs?: number;
      readonly heldBuckets?: readonly LockBucketId[];
      readonly chainOwnerKeys?: readonly string[];
      readonly onWait?: (bucket: LockBucketId, queuePosition: number, holderSummary: string) => void;
    },
  ): Promise<
    | { readonly ok: true; readonly buckets: readonly LockBucketId[] }
    | { readonly ok: false; readonly reason: 'aborted' | 'timeout' }
    | { readonly ok: false; readonly reason: 'deadlock'; readonly cycleChain: readonly string[] }
  > {
    this.sweepStaleExternalLocks();
    const sorted = sortLockSpecsDeterministically([
      ...new Map(specs.map((spec) => [spec.bucket, spec])).values(),
    ]);
    const ownerKey = ownerKeyOf(owner);
    const acquired: LockBucketId[] = [];
    for (const spec of sorted) {
      if (opts?.signal?.aborted) {
        if (acquired.length > 0) this.dispatchLockSignal({ type: 'lock.cancel', owner });
        return { ok: false, reason: 'aborted' };
      }
      // GIT-Q05: Cross-node cycle wait detection before entering wait queue
      const heldSoFar = [...(opts?.heldBuckets ?? []), ...acquired];
      const cycle = detectLockWaitCycle(
        this.lockState,
        ownerKey,
        spec.bucket,
        heldSoFar,
        opts?.chainOwnerKeys ?? [],
        (waiter) => {
          if (waiter.kind !== 'run') return [];
          const run = this.getRun(waiter.runId);
          return run?.origin.kind === 'work' ? [ownerKeyOf({ kind: 'work', workId: run.origin.workId })] : [];
        },
      );
      if (cycle) {
        if (acquired.length > 0) this.dispatchLockSignal({ type: 'lock.cancel', owner });
        return { ok: false, reason: 'deadlock', cycleChain: cycle };
      }
      this.dispatchLockSignal({
        type: 'lock.request',
        bucket: spec.bucket,
        owner,
        capacity: spec.capacity,
        scope: spec.scope,
      });
      if (!this.isLockHeldBy(spec.bucket, ownerKey)) {
        const waitInfo = this.getLockWaitInfo(spec.bucket, ownerKey);
        if (waitInfo && opts?.onWait) {
          opts.onWait(spec.bucket, waitInfo.queuePosition, waitInfo.holderSummary);
        }
        const waitRes = await this.waitForLockGrant(spec.bucket, ownerKey, {
          ...(opts?.signal ? { signal: opts.signal } : {}),
          ...(opts?.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
        });
        if (!waitRes.ok) {
          this.dispatchLockSignal({ type: 'lock.cancel', owner });
          return waitRes;
        }
      }
      acquired.push(spec.bucket);
    }
    if (opts?.signal?.aborted) {
      this.dispatchLockSignal({ type: 'lock.cancel', owner });
      return { ok: false, reason: 'aborted' };
    }
    return { ok: true, buckets: acquired };
  }

  private saveExternalLockLeases(state = this.lockState): void {
    this.ports.externalLockLeases?.save(
      [...this.externalLockMeta.values()].filter(({ bucket, owner }) =>
        state.buckets[bucket]?.holders.some((holder) => holder.ownerKey === ownerKeyOf(owner)),
      ),
    );
  }

  sweepStaleExternalLocks(): void {
    const now = this.ports.clock.nowMs();
    const toRelease: { bucket: LockBucketId; owner: LockOwner; metaKey: string }[] = [];
    for (const [metaKey, entry] of this.externalLockMeta.entries()) {
      const expired = entry.expiresAtMs <= now;
      const deadPid =
        entry.owner.pid !== undefined &&
        this.ports.isPidAlive !== undefined &&
        !this.ports.isPidAlive(entry.owner.pid);
      if (expired || deadPid) {
        toRelease.push({ bucket: entry.bucket, owner: entry.owner, metaKey });
      }
    }
    for (const item of toRelease) {
      this.dispatchLockSignal({ type: 'lock.release', bucket: item.bucket, owner: item.owner });
      this.externalLockMeta.delete(item.metaKey);
    }
  }

  async acquireExternalLock(req: ExternalLockAcquireRequest): Promise<ExternalLockAcquireResult> {
    this.sweepStaleExternalLocks();
    const wsCfg = req.workspaceId ? this.ports.compileEnv.getWorkspace(req.workspaceId) : undefined;
    const globalLocks = this.ports.compileEnv.getGlobalResourceLocks?.() ?? [];
    const spec = resolveResourceLockSpec(req.lockId, wsCfg, globalLocks);
    const leaseToken = req.leaseToken?.trim() || `ext_${this.ports.ids.next('event')}`;
    const ttlMs = Math.max(1000, req.ttlMs ?? 5 * 60 * 1000);
    const owner: Extract<LockOwner, { kind: 'external' }> = {
      kind: 'external',
      leaseToken,
      ...(req.label ? { label: req.label } : {}),
      ...(req.pid !== undefined ? { pid: req.pid } : {}),
    };
    const ownerKey = ownerKeyOf(owner);
    const metaKey = `${spec.bucket}|${leaseToken}`;
    const expiresAtMs = this.ports.clock.nowMs() + ttlMs;
    const previous = this.externalLockMeta.get(metaKey);
    this.externalLockMeta.set(metaKey, { bucket: spec.bucket, owner, expiresAtMs });
    try {
      this.dispatchLockSignal({
        type: 'lock.request',
        bucket: spec.bucket,
        owner,
        capacity: spec.capacity,
      });
    } catch (cause) {
      if (previous) this.externalLockMeta.set(metaKey, previous);
      else this.externalLockMeta.delete(metaKey);
      throw cause;
    }

    let granted = this.isLockHeldBy(spec.bucket, ownerKey);
    if (!granted && req.wait) {
      const waitRes = await this.waitForLockGrant(spec.bucket, ownerKey, {
        timeoutMs: Math.max(0, req.waitTimeoutMs ?? 30_000),
      });
      granted = waitRes.ok;
      if (!granted) {
        this.dispatchLockSignal({ type: 'lock.release', bucket: spec.bucket, owner });
        this.externalLockMeta.delete(metaKey);
      }
    }
    const bucketState = this.lockState.buckets[spec.bucket];
    const qIdx = bucketState?.waiters.findIndex((w) => w.ownerKey === ownerKey) ?? -1;
    return {
      granted,
      leaseToken,
      bucket: spec.bucket,
      capacity: spec.capacity,
      ...(qIdx >= 0 ? { queuePosition: qIdx + 1 } : {}),
      holders: bucketState?.holders ?? [],
      ...(granted ? { expiresAtMs } : {}),
    };
  }

  heartbeatExternalLock(
    req: ExternalLockHeartbeatRequest,
  ): { readonly ok: true; readonly expiresAtMs: number } | { readonly ok: false } {
    this.sweepStaleExternalLocks();
    const metaKey = `${req.bucket}|${req.leaseToken}`;
    const entry = this.externalLockMeta.get(metaKey);
    if (!entry || !this.isLockHeldBy(req.bucket, ownerKeyOf(entry.owner))) return { ok: false };
    const ttlMs = Math.max(1000, req.ttlMs ?? 5 * 60 * 1000);
    const expiresAtMs = this.ports.clock.nowMs() + ttlMs;
    this.externalLockMeta.set(metaKey, { ...entry, expiresAtMs });
    try {
      this.saveExternalLockLeases();
    } catch (cause) {
      this.externalLockMeta.set(metaKey, entry);
      throw cause;
    }
    return { ok: true, expiresAtMs };
  }

  releaseExternalLock(req: ExternalLockReleaseRequest): { readonly ok: true } {
    if (req.bucket) {
      const metaKey = `${req.bucket}|${req.leaseToken}`;
      const entry = this.externalLockMeta.get(metaKey);
      const owner: LockOwner = entry?.owner ?? { kind: 'external', leaseToken: req.leaseToken };
      this.dispatchLockSignal({ type: 'lock.release', bucket: req.bucket, owner });
      this.externalLockMeta.delete(metaKey);
    } else {
      for (const [k, entry] of [...this.externalLockMeta.entries()]) {
        if (entry.owner.leaseToken === req.leaseToken) {
          this.dispatchLockSignal({ type: 'lock.release', bucket: entry.bucket, owner: entry.owner });
          this.externalLockMeta.delete(k);
        }
      }
      this.dispatchLockSignal({
        type: 'lock.cancel',
        owner: { kind: 'external', leaseToken: req.leaseToken },
      });
    }
    return { ok: true };
  }

  forceReleaseLock(req: ForceReleaseLockRequest): CommandResult<{ readonly ok: true }> {
    const holder = this.lockState.buckets[req.bucket]?.holders.find((h) => h.ownerKey === req.ownerKey);
    if (!holder || (req.expectedGeneration !== undefined && req.expectedGeneration !== holder.generation)) {
      return err(
        makeError('INVALID_STATE_TRANSITION', '资源锁持有方已变化，请刷新后重新确认', {
          reason: holder ? 'LOCK_HOLDER_CHANGED' : 'LOCK_HOLDER_NOT_FOUND',
        }),
      );
    }
    const target = holder.owner;
    if (target.kind === 'run') {
      const turnId = target.turnId ?? this.getRun(target.runId)?.activeTurnId;
      if (turnId) this.abortControllers.get(turnId)?.abort();
    }
    if (target.kind === 'work') this.stopRevokedWork(target.workId);
    if (target.kind === 'plan_node') {
      const repair = Array.from(this.repairLocks.entries()).find(
        ([, lock]) => ownerKeyOf(lock.owner) === req.ownerKey,
      );
      if (repair) {
        const [id, lock] = repair;
        if (req.bucket !== asLockBucketId('res:global:auto-recovery'))
          return err(makeError('INVALID_STATE_TRANSITION', '锁归属已变化'));
        lock.abort.abort();
        void this.getOrCreatePlanMailbox(target.planId).enqueueSignal({
          type: 'recovery.result',
          id,
          result: 'interrupted',
        });
        return ok({ ok: true });
      }
      const uKey = `${target.planId}:${target.planNodeId}`;
      const usage = this.planLockUsage.get(uKey);
      if (!usage) {
        return err(
          makeError('INVALID_STATE_TRANSITION', '该申请节点尚未集齐资源锁，请取消节点或等待申请完成', {
            reason: 'LOCK_HOLDER_CHANGED',
          }),
        );
      }
      const planMb = this.getOrCreatePlanMailbox(target.planId);
      const remaining = usage.buckets.filter((bucket) => bucket !== req.bucket);
      usage.revoked = true;
      usage.buckets.splice(0, usage.buckets.length, ...remaining);
      usage.generationByBucket.delete(req.bucket);
      const plan = this.getPlan(target.planId);
      for (const nodeId of usage.activeUsers) {
        const node = plan?.nodes.find((candidate) => candidate.id === nodeId);
        if (node?.kind === 'work' && node.workId) this.stopRevokedWork(node.workId);
      }
      for (const run of this.runMailboxes.values()) {
        const state = run.getState();
        const link = this.resolveRunPlanLink(state);
        if (
          link.planId === target.planId &&
          link.planNodeId &&
          usage.activeUsers.has(link.planNodeId) &&
          state.activeTurnId
        ) {
          this.abortControllers.get(state.activeTurnId)?.abort();
        }
      }
      this.dispatchLockSignal({ type: 'lock.force_release', bucket: req.bucket, ownerKey: req.ownerKey });
      void planMb.enqueueSignal({
        type: 'lock_acquire.synced',
        planNodeId: target.planNodeId,
        nodeStatus: remaining.length === 0 ? 'cancelled' : 'completed',
        acquiredBuckets: remaining,
        released: remaining.length === 0,
        pendingRelease: remaining.length > 0 && usage.pendingRelease,
        revokedByForceRelease: true,
        activeUserPaths: [],
        waitingBucket: null,
        queuePosition: null,
        holderSummary: null,
        errorMessage: '已由管理员强行释放（使用权已撤销，阻止无锁续跑）',
      });
    } else {
      this.dispatchLockSignal({ type: 'lock.force_release', bucket: req.bucket, ownerKey: req.ownerKey });
      if (target.kind === 'external') this.externalLockMeta.delete(`${req.bucket}|${target.leaseToken}`);
    }
    return ok({ ok: true });
  }

  private stopRevokedWork(workId: WorkId): void {
    for (const run of this.collectRunsForWork(workId)) {
      if (run.activeTurnId) this.abortControllers.get(run.activeTurnId)?.abort();
    }
    void this.dispatch({ type: 'work.cancel', workId, reason: '资源锁已被强行释放' });
  }

  /** Rebuild a frozen replica without recovery signals, rehydration or external effects. */
  replaySnapshot(events: readonly AnyEnvelope[]): void {
    const plans = new Map<PlanId, PlanState>();
    const works = new Map<WorkId, WorkState>();
    const runs = new Map<RunId, RunState>();
    const leases = new Map<LeaseId, LeaseState>();
    for (const ev of events) {
      const sid = parseStreamId(ev.streamId);
      if (!sid) continue;
      switch (sid.kind) {
        case 'plan': {
          const id = sid.id as PlanId;
          plans.set(id, planDecider.evolve(plans.get(id) ?? planDecider.initial, ev as never));
          break;
        }
        case 'run': {
          const id = sid.id as RunId;
          runs.set(id, runDecider.evolve(runs.get(id) ?? runDecider.initial, ev as never));
          break;
        }
        case 'lease': {
          const id = sid.id as LeaseId;
          leases.set(id, leaseDecider.evolve(leases.get(id) ?? leaseDecider.initial, ev as never));
          break;
        }
        case 'work': {
          const id = sid.id as WorkId;
          works.set(id, workDecider.evolve(works.get(id) ?? workDecider.initial, ev as never));
          break;
        }
      }
    }
    this.planMailboxes.clear();
    this.workMailboxes.clear();
    this.runMailboxes.clear();
    this.leaseMailboxes.clear();
    for (const [id, state] of plans) this.getOrCreatePlanMailbox(id).setState(state);
    for (const [id, state] of works) this.getOrCreateWorkMailbox(id).setState(state);
    for (const [id, state] of runs) this.getOrCreateRunMailbox(id).setState(state);
    for (const [id, state] of leases) this.getOrCreateLeaseMailbox(id).setState(state);
  }

  async recoverAll(restoreShare?: (initial: PlanState) => PlanState): Promise<void> {
    const externalRecords = this.ports.externalLockLeases?.load();
    if (externalRecords) {
      for (const record of externalRecords) {
        if (record.expiresAtMs <= this.ports.clock.nowMs()) continue;
        if (
          record.owner.pid !== undefined &&
          this.ports.isPidAlive &&
          !this.ports.isPidAlive(record.owner.pid)
        )
          continue;
        this.externalLockMeta.set(`${record.bucket}|${record.owner.leaseToken}`, record);
      }
      let restored = this.lockState;
      for (const record of this.externalLockMeta.values()) {
        const result = lockSchedulerDecider.decide(
          restored,
          {
            type: 'lock.request',
            bucket: record.bucket,
            owner: record.owner,
            capacity: this.resolveBucketCapacity(record.bucket),
            reclaim: true,
          },
          { nowMs: this.ports.clock.nowMs(), newId: (kind) => this.ports.ids.next(kind) },
        );
        if (result.ok)
          for (const event of result.value) restored = lockSchedulerDecider.evolve(restored, event);
      }
      this.saveExternalLockLeases(restored);
      this.lockState = restored;
    }
    const recoveredWorkIds: WorkId[] = [];
    const recoveredPlanEffects: PlanEffect[] = [];
    const prefixes = ['work:', 'run:', 'lease:', 'plan:'] as const;
    for (const prefix of prefixes) {
      const streams = await this.ports.eventStore.listStreams(prefix);
      for (const sid of streams) {
        const events = await this.ports.eventStore.read(sid, 0);
        if (events.length === 0) continue;
        const parsed = parseStreamId(sid);
        if (!parsed) continue;
        if (parsed.kind === 'work') {
          const mb = this.getOrCreateWorkMailbox(parsed.id as WorkId);
          let st = workDecider.initial;
          for (const ev of events) st = workDecider.evolve(st, ev as never);
          mb.setState(st);
          recoveredWorkIds.push(st.id);
        } else if (parsed.kind === 'run') {
          const mb = this.getOrCreateRunMailbox(parsed.id as RunId);
          let st = runDecider.initial;
          for (const ev of events) st = runDecider.evolve(st, ev as never);
          mb.setState(st);
          if (st.status !== 'closed') {
            await mb.enqueueSignalFront({ type: 'host.recovered' });
          }
        } else if (parsed.kind === 'lease') {
          const mb = this.getOrCreateLeaseMailbox(parsed.id as LeaseId);
          let st = leaseDecider.initial;
          for (const ev of events) st = leaseDecider.evolve(st, ev as never);
          mb.setState(st);
          if (st.status !== 'released') {
            await mb.enqueueSignalFront({ type: 'host.recovered' });
            const rehydrateEffects = leaseDecider.rehydrate?.(mb.getState()) ?? [];
            for (const eff of rehydrateEffects) {
              this.startLeaseEffect(st.id, eff);
            }
          }
        } else if (parsed.kind === 'plan') {
          const mb = this.getOrCreatePlanMailbox(parsed.id as PlanId);
          let st = planDecider.initial;
          for (const ev of events) {
            // A removed card still owns its historical sessions until the plan itself is deleted.
            if (ev.type === 'plan.branch_removed') {
              const p = ev.payload as { planNodeId: PlanNodeId; cascadeRemovedIds?: PlanNodeId[] };
              for (const n of st.nodes)
                if (n.well && (n.id === p.planNodeId || p.cascadeRemovedIds?.includes(n.id)))
                  this.indexWish(st.id, n);
            }
            st = planDecider.evolve(st, ev as never);
            if (ev.type === 'plan.created' && st.importedMode === 'share' && restoreShare)
              st = restoreShare(st);
            const p = ev.payload as Record<string, unknown> | undefined;
            if (!p) continue;
            if (ev.type === 'plan.branch_added') {
              const node = p['node'] as PlanNode | undefined;
              if (node?.kind === 'run' && node.runId) {
                this.planRunLinks.set(node.runId, { planId: st.id, planNodeId: node.id });
              }
            } else if (ev.type === 'plan.branch_forked') {
              const newNode = p['newNode'] as PlanNode | undefined;
              if (newNode?.kind === 'run' && newNode.runId) {
                this.planRunLinks.set(newNode.runId, { planId: st.id, planNodeId: newNode.id });
              }
            } else if (ev.type === 'plan.branch_confirmed' || ev.type === 'plan.node_synced') {
              const runId = p['runId'] as RunId | undefined;
              const planNodeId = p['planNodeId'] as PlanNodeId | undefined;
              if (runId && planNodeId) {
                this.planRunLinks.set(runId, { planId: st.id, planNodeId });
              }
            }
          }
          mb.setState(st);
          for (const n of st.nodes) {
            this.indexWish(st.id, n);
            if (n.kind === 'work' && n.workId) {
              this.planWorkLinks.set(n.workId, { planId: st.id, planNodeId: n.id });
            } else if (n.kind === 'run' && n.runId) {
              this.planRunLinks.set(n.runId, { planId: st.id, planNodeId: n.id });
            } else if (n.kind === 'branch_fork' && n.leaseId) {
              this.planNodeLeaseLinks.set(n.leaseId, { planId: st.id, planNodeId: n.id });
            }
          }
          if (st.importedMode === 'feedback' || (st.importedMode && st.lastSeq === 1)) continue;
          if (st.status !== 'done' && st.status !== 'cancelled') {
            for (const n of st.nodes) {
              if (n.kind === 'work' && n.workId) {
                const ws = this.workMailboxes.get(n.workId)?.getState();
                if (ws && ws.lastSeq > 0 && ws.status !== 'draft') {
                  const expectedStatus: PlanNodeStatus =
                    ws.status === 'completed'
                      ? 'completed'
                      : ws.status === 'failed'
                        ? 'failed'
                        : ws.status === 'cancelled'
                          ? 'cancelled'
                          : ws.status === 'awaiting_approval'
                            ? 'awaiting_approval'
                            : 'running';
                  if (n.status !== expectedStatus) {
                    const files = expectedStatus === 'completed' ? this.workFiles(st, n.id, ws) : undefined;
                    await mb.enqueueSignal({
                      type: 'work.linked_status',
                      planNodeId: n.id,
                      workId: ws.id,
                      workStatus: files?.failed ? 'failed' : ws.status,
                      ...(files ? { artifactRefs: files.refs } : {}),
                    });
                  }
                }
              } else if (n.kind === 'run' && n.runId) {
                const rs = this.runMailboxes.get(n.runId)?.getState();
                if (rs && rs.lastSeq > 0) {
                  const expectedStatus = linkedRunStatus(rs) ?? n.status;
                  if (
                    n.status !== expectedStatus ||
                    n.latestCompletedReply?.turnId !== selectLatestCompletedReply(rs.turns)?.turnId
                  ) {
                    const files =
                      expectedStatus === 'completed'
                        ? this.deliveryFiles(st, n.id, rs.turns.length || 1)
                        : undefined;
                    await mb.enqueueSignal({
                      type: 'run.linked_status',
                      planNodeId: n.id,
                      runId: rs.id,
                      nodeStatus: files?.failed ? 'failed' : expectedStatus,
                      ...(files ? { artifactRefs: files.refs } : {}),
                      ...linkedReplyFields(rs),
                      turnCount: rs.turns.length,
                    });
                  }
                }
              }
            }
            await mb.enqueueSignalFront({ type: 'host.recovered' });
            const recoveredPlan = mb.getState();
            // PLAN-C09: Reconcile explicit lock_acquire nodes against surviving downstream paths on restart
            for (const n of recoveredPlan.nodes) {
              if (n.lockWaitBucket)
                await mb.enqueueSignal({
                  type: 'node.lock_wait',
                  planNodeId: n.id,
                  lockWaitBucket: null,
                });
              if (n.kind !== 'lock_acquire' || n.released || (n.acquiredBuckets?.length ?? 0) === 0) {
                continue;
              }
              const stillInUse = hasOtherActiveDownstreamPaths(recoveredPlan, n.id, undefined, new Set());
              const uKey = `${recoveredPlan.id}:${n.id}`;
              if (stillInUse) {
                const owner: LockOwner = { kind: 'plan_node', planId: recoveredPlan.id, planNodeId: n.id };
                const genMap = new Map<LockBucketId, number>();
                for (const bucket of n.acquiredBuckets ?? []) {
                  const cap = bucket.startsWith('res:') ? this.resolveBucketCapacity(bucket) : 1;
                  this.dispatchLockSignal({
                    type: 'lock.request',
                    bucket,
                    owner,
                    capacity: cap,
                    reclaim: true,
                  });
                  const h = this.lockState.buckets[bucket]?.holders.find(
                    (x) => x.ownerKey === ownerKeyOf(owner),
                  );
                  if (h?.generation !== undefined) genMap.set(bucket, h.generation);
                }
                this.planLockUsage.set(uKey, {
                  planId: recoveredPlan.id,
                  acquireNodeId: n.id,
                  buckets: [...(n.acquiredBuckets ?? [])],
                  generationByBucket: genMap,
                  activeUsers: new Set(),
                  pendingRelease: Boolean(n.pendingRelease),
                  revoked: Boolean(n.revokedByForceRelease),
                });
              } else {
                await mb.enqueueSignal({
                  type: 'lock_acquire.synced',
                  planNodeId: n.id,
                  nodeStatus: n.status,
                  acquiredBuckets: [],
                  released: true,
                  pendingRelease: false,
                  activeUserPaths: [],
                  waitingBucket: null,
                  queuePosition: null,
                  holderSummary: null,
                });
              }
            }
            // The node records its lease id before the lease exists, so a crash in between leaves nothing
            // that would ever finish it. Leases still mounting report back through their own events.
            for (const n of recoveredPlan.nodes) {
              if (n.kind !== 'branch_fork' || n.status !== 'running' || !n.leaseId) continue;
              const lease = this.leaseMailboxes.get(n.leaseId)?.getState();
              if (lease?.status === 'mounted') {
                await mb.enqueueSignal({
                  type: 'branch_fork.synced',
                  planNodeId: n.id,
                  nodeStatus: 'completed',
                  leaseId: lease.id,
                  ...(lease.branchName ? { branchName: lease.branchName } : {}),
                  ...(lease.targetBranch ? { targetBranch: lease.targetBranch } : {}),
                  ...(lease.mount?.effectiveCwd ? { effectiveCwd: lease.mount.effectiveCwd } : {}),
                  errorMessage: null,
                });
              } else if (!lease?.lastSeq || lease.status === 'released') {
                await mb.enqueueSignal({
                  type: 'branch_fork.synced',
                  planNodeId: n.id,
                  nodeStatus: 'failed',
                  errorMessage: lease?.error?.message ?? '服务重启中断了拉出分支，请重试',
                });
              }
            }
            const rehydrateEffects = planDecider.rehydrate?.(mb.getState()) ?? [];
            recoveredPlanEffects.push(...rehydrateEffects);
            if (this.ports.planCanvasSidecar && (recoveredPlan.pendingMaterialDrafts?.length ?? 0) > 0) {
              const receipts = this.ports.planCanvasSidecar.listMaterialBatchReceipts(recoveredPlan.id);
              if (receipts.length > 0) {
                const receiptByBatch = new Map(receipts.map((r) => [r.batchId, r]));
                for (const batch of recoveredPlan.pendingMaterialDrafts ?? []) {
                  const receipt = receiptByBatch.get(batch.batchId);
                  if (receipt) {
                    await mb.enqueueSignal({
                      type: 'material_draft.reconciled',
                      batchId: batch.batchId,
                      materialIds: receipt.materialIds,
                    });
                  }
                }
              }
            }
          }
        }
      }
    }
    for (const workId of recoveredWorkIds) {
      const work = this.getOrCreateWorkMailbox(workId);
      await work.enqueueSignalFront({ type: 'host.recovered' });
      const state = work.getState();
      if (state.status === 'completed' || state.status === 'cancelled') continue;
      const buckets = new Set<LockBucketId>();
      for (const node of Object.values(state.nodes)) {
        if (node.status !== 'queued') continue;
        for (const reason of node.waitingFor) if (reason.kind === 'lock') buckets.add(reason.bucket);
      }
      const owner: LockOwner = { kind: 'work', workId };
      const key = ownerKeyOf(owner);
      for (const bucket of buckets) {
        if (this.isLockHeldBy(bucket, key) || this.getLockWaitInfo(bucket, key)) continue;
        this.startWorkEffect({
          kind: 'lock_request',
          owner,
          bucket,
          capacity: 1,
        });
      }
    }
    for (const mb of this.planMailboxes.values()) {
      const plan = mb.getState();
      if (plan.status === 'active' || plan.status === 'paused') {
        for (const n of plan.nodes) {
          this.retireWish(plan.id, n);
          this.startWish(plan, n);
        }
      }
    }
    for (const effect of recoveredPlanEffects) void this.startPlanEffect(effect);
    this.notifyLocks();
  }

  getWork(workId: WorkId): WorkState | undefined {
    const mb = this.workMailboxes.get(workId);
    if (!mb) return undefined;
    const st = mb.getState();
    return st.lastSeq > 0 ? st : undefined;
  }

  listWorks(): readonly WorkSummary[] {
    const out: WorkSummary[] = [];
    for (const mb of this.workMailboxes.values()) {
      const st = mb.getState();
      if (st.lastSeq > 0 && !this.wishOwner(st.id)) out.push(this.toWorkSummary(st));
    }
    return out.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }

  async deleteWork(workId: WorkId): Promise<CommandResult<void>> {
    if (this.wishOwner(workId)) return err(makeError('FORBIDDEN', '许愿中的团队任务不可单独删除'));
    const mb = this.workMailboxes.get(workId);
    const st = mb?.getState();
    if (!mb || !st || st.lastSeq === 0) {
      return err(makeError('WORK_NOT_FOUND', `Work "${workId}" not found`));
    }
    const link = this.planWorkLinks.get(workId);
    if (link && this.getPlan(link.planId)) {
      return err(
        makeError('INVALID_STATE_TRANSITION', '该子规划隶属于工作规划图，请通过所属规划图管理或删除'),
      );
    }
    for (const lmb of this.leaseMailboxes.values()) {
      const lst = lmb.getState();
      if (
        lst.lastSeq > 0 &&
        lst.owner.kind === 'work' &&
        lst.owner.workId === workId &&
        lst.status !== 'released'
      ) {
        return err(
          makeError(
            'ISOLATION_SWITCH_BLOCKED',
            '该子规划仍有未合并或未丢弃的工作分支，请先合并或丢弃后再删除',
          ),
        );
      }
    }
    if (st.status !== 'completed' && st.status !== 'failed' && st.status !== 'cancelled') {
      await this.dispatch({ type: 'work.cancel', workId, reason: 'work_deleted' });
    }
    const childRunIds: RunId[] = [];
    for (const [rid, rmb] of this.runMailboxes.entries()) {
      const rst = rmb.getState();
      if (rst.lastSeq > 0 && rst.origin.kind === 'work' && rst.origin.workId === workId) {
        childRunIds.push(rid);
      }
    }
    for (const rid of childRunIds) {
      await this.deleteRun(rid);
    }
    this.planWorkLinks.delete(workId);
    await this.ports.eventStore.deleteStream?.(makeStreamId('work', workId));
    this.workMailboxes.delete(workId);
    this.notifyList('works', 'remove', [{ id: workId }]);
    this.notifyInbox();
    return ok(undefined);
  }

  getRun(runId: RunId): RunState | undefined {
    const mb = this.runMailboxes.get(runId);
    if (!mb) return undefined;
    const st = mb.getState();
    return st.lastSeq > 0 ? st : undefined;
  }

  listRuns(): readonly RunSummary[] {
    const out: RunSummary[] = [];
    for (const mb of this.runMailboxes.values()) {
      const st = mb.getState();
      if (st.lastSeq > 0 && !this.wishOwner(st.id)) out.push(this.toRunSummary(st));
    }
    return out.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }

  async deleteRun(runId: RunId): Promise<CommandResult<void>> {
    if (this.wishOwner(runId)) return err(makeError('FORBIDDEN', '许愿中的会话不可单独删除'));
    const mb = this.runMailboxes.get(runId);
    const st = mb?.getState();
    if (!mb || !st || st.lastSeq === 0) {
      return err(makeError('RUN_NOT_FOUND', `Run "${runId}" not found`));
    }
    if (st.activeTurnId) {
      this.abortControllers.get(st.activeTurnId)?.abort();
    }
    if (st.pendingPermission) {
      const reqId = st.pendingPermission.requestId;
      const resolver = this.pendingPermissions.get(reqId);
      if (resolver) {
        this.pendingPermissions.delete(reqId);
        resolver('deny');
      }
    }
    this.pendingRunSendSpecs.delete(runId);
    for (const turn of st.turns) {
      this.pendingTurnSpecs.delete(turn.turnId);
      this.pendingTurnSignals.delete(turn.turnId);
      const waiter = this.assistantTurnWaiters.get(turn.turnId);
      if (waiter) {
        this.assistantTurnWaiters.delete(turn.turnId);
        waiter({ kind: 'aborted' });
      }
    }
    await this.ports.eventStore.deleteStream?.(makeStreamId('run', runId));
    this.planRunLinks.delete(runId);
    this.runMailboxes.delete(runId);
    this.notifyList('runs', 'remove', [{ id: runId }]);
    this.notifyInbox();
    return ok(undefined);
  }

  getLease(leaseId: LeaseId): LeaseState | undefined {
    const mb = this.leaseMailboxes.get(leaseId);
    if (!mb) return undefined;
    const st = mb.getState();
    return st.lastSeq > 0 ? st : undefined;
  }

  listLeases(): readonly LeaseSummary[] {
    const out: LeaseSummary[] = [];
    for (const mb of this.leaseMailboxes.values()) {
      const st = mb.getState();
      if (st.lastSeq > 0) out.push(this.toLeaseSummary(st));
    }
    return out.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }

  *projectPlanEvents(events: readonly AnyEnvelope[]) {
    let current = planDecider.initial;
    for (const event of events) {
      current = planDecider.evolve(current, event as never);
      yield { event, current };
    }
  }
  private readonly feedbackViews = new Map<PlanId, PlanState>();
  async importCanvas(
    id: PlanId,
    scope: PlanState['scope'],
    title: string,
    goal: string,
    mode: 'share' | 'feedback',
    nodes: PlanState['nodes'],
    edges: PlanState['edges'],
  ) {
    const streamId = makeStreamId('plan', id);
    const event: AnyEnvelope = {
      streamId,
      seq: 1,
      eventId: asEventId(this.ports.ids.next('event')),
      occurredAtMs: this.ports.clock.nowMs(),
      type: 'plan.created',
      payload: {
        planId: id,
        scope,
        brief: { title, goal, revision: 1 },
        canvasIsolation: 'parallel',
        branchAssist: 'propose',
        joinAssist: 'propose',
        imported: { mode, nodes, edges },
      },
    };
    const state = planDecider.evolve(planDecider.initial, event as never);
    await this.ports.eventStore.append(streamId, 0, [event]);
    this.getOrCreatePlanMailbox(id).setState(state);
    this.notifyList('plans', 'upsert', [this.toPlanSummary(state)]);
  }
  feedbackView(id: PlanId, view?: PlanState) {
    const base = this.planMailboxes.get(id)?.getState();
    if (base?.importedMode !== 'feedback') return;
    if (view) this.feedbackViews.set(id, view);
    else this.feedbackViews.delete(id);
    return base;
  }
  getPlan(planId: PlanId): PlanState | undefined {
    if (this.feedbackViews.has(planId)) return this.feedbackViews.get(planId);
    const mb = this.planMailboxes.get(planId);
    if (!mb) return undefined;
    const st = mb.getState();
    return st.lastSeq > 0 ? st : undefined;
  }

  listPlans(): readonly PlanSummary[] {
    const out: PlanSummary[] = [];
    for (const mb of this.planMailboxes.values()) {
      const st = mb.getState();
      if (st.lastSeq > 0) out.push(this.toPlanSummary(st));
    }
    return out.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }

  private planDeleteLeases(plan: PlanState): LeaseState[] {
    const runs = new Set(this.collectRunsForPlan(plan).map((run) => run.id));
    return [...this.getActiveLeasesMap().values()].filter(({ owner }) =>
      owner.kind === 'plan'
        ? owner.planId === plan.id
        : owner.kind === 'work'
          ? plan.workIds.includes(owner.workId)
          : runs.has(owner.runId),
    );
  }

  private planDeleteReview(plan: PlanState, leases: readonly LeaseState[]): PlanDeleteReview {
    return {
      planId: plan.id,
      planSeq: plan.lastSeq,
      leases: leases.map((lease) => {
        const branches = lease.mount?.repos
          .filter((r) => r.branch)
          .map((r) => (r.relPath === '.' ? r.branch : r.relPath + ' · ' + r.branch));
        return {
          id: lease.id,
          seq: lease.lastSeq,
          branches: branches?.length ? branches : [lease.branchName || '临时工作区 · ' + lease.id],
        };
      }),
    };
  }

  private async discardPlanLease(lease: LeaseState): Promise<CommandResult<void>> {
    if (this.leaseLandWaiters.has(lease.id)) return err(makeError('LOCKED', '分支正在操作，请稍后重试'));
    const settled = new Promise<LeaseState>((resolve) => this.leaseLandWaiters.set(lease.id, resolve));
    try {
      const result = await this.dispatch({
        type: 'lease.release',
        leaseId: lease.id,
        seenSeq: lease.lastSeq,
        dirty: 'discard',
        deleteBranch: true,
      });
      if (!result.ok) return result;
      // Command acceptance only starts the cleanup. Wait for its persisted result.
      const final = await settled;
      return final.status === 'released'
        ? ok(undefined)
        : err(final.error ?? makeError('GIT_FAILED', '分支尚未释放'));
    } finally {
      this.leaseLandWaiters.delete(lease.id);
    }
  }

  async deletePlan(planId: PlanId, release?: PlanDeleteReview): Promise<CommandResult<void>> {
    const mb = this.planMailboxes.get(planId);
    const st = mb?.getState();
    if (!mb || !st || st.lastSeq === 0) {
      return err(makeError('PLAN_NOT_FOUND', `Plan "${planId}" not found`));
    }
    const pending = this.planDeleteLeases(st);
    if (pending.length && !release) {
      return err(
        makeError(
          'ISOLATION_SWITCH_BLOCKED',
          '规划仍有未释放的工作分支，请确认分支清单',
          this.planDeleteReview(st, pending),
        ),
      );
    }
    if (release) {
      if (release.planId !== planId || release.planSeq !== st.lastSeq || !pending.length)
        return err(makeError('STALE_VIEW', '规划或分支已变化，请刷新后重新确认'));
      const remaining = new Map(release.leases.map((item) => [item.id, item]));
      if (remaining.size !== release.leases.length)
        return err(makeError('INVALID_COMMAND_PAYLOAD', '分支清单重复，请重新确认'));
      while (true) {
        if (mb.getState().lastSeq !== st.lastSeq || this.planMailboxes.get(planId) !== mb)
          return err(makeError('STALE_VIEW', '规划已变化，已停止清理，请刷新后重新确认'));
        const live = this.planDeleteLeases(st);
        const review = this.planDeleteReview(st, live);
        if (
          remaining.size !== live.length ||
          review.leases.some(({ id, seq, branches }) => {
            const confirmed = remaining.get(id);
            return (
              !confirmed ||
              confirmed.seq !== seq ||
              branches.length !== confirmed.branches.length ||
              branches.some((name, i) => name !== confirmed.branches[i])
            );
          })
        )
          return err(makeError('STALE_VIEW', '分支清单已变化，请重新核对', review));
        if (!live.length) break;
        const blocker = this.toPlanSummary(st).completion?.issues.find((item) => item.blocksCompletion);
        if (blocker || live.some((l) => l.status === 'waiting_slot' || this.leaseLandWaiters.has(l.id)))
          return err(
            makeError('LOCKED', '请等待当前操作结束后再释放分支。' + (blocker?.reason ?? '分支操作中')),
          );
        // Discard children first. Never take a lease id directly from the request.
        const parents = new Set(live.map((l) => l.parent?.leaseId));
        const leaf =
          live.find((l) => !parents.has(l.id) && l.owner.kind !== 'plan') ??
          live.find((l) => !parents.has(l.id));
        if (!leaf) return err(makeError('ISOLATION_SWITCH_BLOCKED', '分支层级异常，已停止清理'));
        const result = await this.discardPlanLease(leaf);
        if (!result.ok) {
          const left = this.planDeleteLeases(st);
          return err(
            makeError(
              result.error.code,
              '释放「' +
                remaining.get(leaf.id)!.branches.join('、') +
                '」失败，已保留规划。' +
                result.error.message,
              this.planDeleteReview(st, left),
            ),
          );
        }
        remaining.delete(leaf.id);
      }
    }
    for (const wid of st.workIds) {
      const ws = this.getWork(wid);
      if (ws && ws.status !== 'completed' && ws.status !== 'cancelled') {
        await this.dispatch({ type: 'work.cancel', workId: wid, reason: 'plan_deleted' });
      }
      this.planWorkLinks.delete(wid);
    }
    for (const [k, cancel] of this.wakeCancels.entries()) {
      if (k.startsWith(`${planId}:`)) {
        cancel();
        this.wakeCancels.delete(k);
      }
    }
    for (const [wid, link] of this.planWorkLinks.entries()) {
      if (link.planId === planId) {
        this.planWorkLinks.delete(wid);
      }
    }
    const planRunIdsToDelete = new Set<RunId>([asRunId(`assistant_${planId}`)]);
    for (const [id, owner] of this.wishOwners) {
      if (owner.planId !== planId) continue;
      const key = this.wishKey(planId, owner.planNodeId);
      this.wishes.get(key)?.dispose();
      this.wishes.delete(key);
      this.wishOwners.delete(id);
      if (this.getWork(id as WorkId)) await this.deleteWork(id as WorkId);
      else planRunIdsToDelete.add(id as RunId);
    }
    for (const node of st.nodes) {
      planRunIdsToDelete.add(makeAssistantNodeRunId(planId, node.id));
      if (node.kind === 'run' && node.runId) {
        planRunIdsToDelete.add(node.runId);
      }
    }
    for (const rId of this.runMailboxes.keys()) {
      if (rId.startsWith(`assistant_${planId}_`)) {
        planRunIdsToDelete.add(rId);
      }
    }
    for (const [rId, link] of this.planRunLinks.entries()) {
      if (link.planId === planId) {
        planRunIdsToDelete.add(rId);
        this.planRunLinks.delete(rId);
      }
    }
    for (const [rId, rmb] of this.runMailboxes.entries()) {
      const rs = rmb.getState();
      if (rs.lastSeq > 0 && rs.origin.kind === 'chat' && rs.origin.planId === planId) {
        planRunIdsToDelete.add(rId);
      }
    }
    for (const rId of planRunIdsToDelete) {
      if (this.getRun(rId)) {
        await this.deleteRun(rId);
      } else {
        this.runMailboxes.delete(rId);
      }
    }
    for (const [key, abort] of [...this.planLockAcquireAborts])
      if (key.startsWith(`${planId}:`)) abort.abort();
    for (const key of [...this.planLockUsage.keys()])
      if (key.startsWith(`${planId}:`)) this.planLockUsage.delete(key);
    for (const [id, lock] of [...this.repairLocks]) {
      if (lock.owner.kind !== 'plan_node' || lock.owner.planId !== planId) continue;
      lock.abort.abort();
      this.releaseRepairLock(id, lock.abort);
    }
    const held = new Map(
      Object.values(this.lockState.buckets)
        .flatMap((bucket) => [...bucket.holders, ...bucket.waiters])
        .filter(({ owner }) => owner.kind === 'plan_node' && owner.planId === planId)
        .map((entry) => [entry.ownerKey, entry.owner]),
    );
    for (const owner of held.values()) this.dispatchLockSignal({ type: 'lock.cancel', owner });
    await this.ports.eventStore.deleteStream?.(makeStreamId('plan', planId));
    this.feedbackViews.delete(planId);
    this.planMailboxes.delete(planId);
    this.notifyList('plans', 'remove', [{ id: planId }]);
    this.notifyInbox();
    return ok(undefined);
  }

  getInbox(): readonly InboxItem[] {
    const items: InboxItem[] = [];
    for (const mb of this.workMailboxes.values()) {
      const ws = mb.getState();
      if (ws.lastSeq === 0 || this.wishOwner(ws.id)) continue;
      for (const ns of Object.values(ws.nodes)) {
        if (ns.status === 'awaiting') {
          const planId = this.findPlanIdForWork(ws.id);
          if (planId && this.getPlan(planId)?.status === 'done') break;
          const nDef = ws.plan.nodes.find((n) => n.id === ns.id);
          items.push({
            kind: 'gate',
            id: `gate:${ws.id}:${ns.id}:${ns.attempt}`,
            workId: ws.id,
            workTitle: ws.title,
            nodeId: ns.id,
            nodeName: nDef?.name ?? ns.id,
            attempt: ns.attempt,
            ...(ns.context.summary ? { summary: ns.context.summary } : {}),
            createdAtMs: ns.startedAtMs,
          });
        }
      }
    }
    for (const mb of this.runMailboxes.values()) {
      const rs = mb.getState();
      if (rs.lastSeq === 0 || !rs.pendingPermission || this.wishOwner(rs.id)) continue;
      const link = this.resolveRunPlanLink(rs);
      if (link.planId && this.getPlan(link.planId)?.status === 'done') continue;
      items.push({
        kind: 'permission',
        id: `perm:${rs.id}:${rs.pendingPermission.requestId}`,
        ...(rs.origin.kind === 'lease' ? { leaseId: rs.origin.leaseId, ...link } : {}),
        runId: rs.id,
        turnId: rs.pendingPermission.turnId,
        requestId: rs.pendingPermission.requestId,
        tool: rs.pendingPermission.tool,
        category: rs.pendingPermission.category,
        summary: rs.pendingPermission.summary,
        createdAtMs: rs.updatedAtMs,
      });
    }
    for (const mb of this.planMailboxes.values()) {
      const cs = mb.getState();
      if (cs.lastSeq === 0 || cs.status === 'done' || cs.status === 'cancelled') continue;
      for (const n of cs.nodes) {
        if (n.status === 'archived' || n.status === 'superseded') continue;
        const wish = n.wishTree;
        if (wish) {
          const next = wish.role === 'milestone' && wish.phase === 'draft' && !!wish.card;
          const waiting =
            wish.role === 'milestone' && (wish.phase === 'choosing' || wish.phase === 'deciding');
          const failed = wish.role === 'wish' && wish.planning.status === 'failed';
          if (next || waiting || failed)
            items.push({
              kind: 'draft',
              id: `wish:${cs.id}:${n.id}`,
              planId: cs.id,
              planNodeId: n.id,
              title:
                (next
                  ? '待开工 · '
                  : failed
                    ? '规划失败 · '
                    : wish.role === 'milestone' && wish.phase === 'choosing'
                      ? '等你选 · '
                      : '等你决定 · ') + n.title,
              createdAtMs: cs.updatedAtMs,
            });
          continue;
        }
        if (n.draft) {
          items.push({
            kind: 'draft',
            id: `draft:${cs.id}:${n.id}`,
            planId: cs.id,
            planNodeId: n.id,
            title: n.title,
            createdAtMs: cs.updatedAtMs,
          });
        } else if (n.pendingProposal) {
          const prefix =
            n.pendingProposal.kind === 'remove'
              ? '[建议删除]'
              : n.pendingProposal.kind === 'patch'
                ? '[建议修改]'
                : '[建议换路]';
          items.push({
            kind: 'draft',
            id: `proposal:${cs.id}:${n.id}`,
            planId: cs.id,
            planNodeId: n.id,
            title: `${prefix} ${n.title}`,
            createdAtMs: n.pendingProposal.proposedAtMs,
          });
        } else if (n.kind === 'wait' && n.status !== 'completed') {
          items.push({
            kind: 'wait',
            id: `wait:${cs.id}:${n.id}`,
            planId: cs.id,
            planNodeId: n.id,
            label: n.waitArm.label,
            reason: n.waitArm.reason,
            createdAtMs: cs.updatedAtMs,
          });
        }
      }
    }
    return items.sort((a, b) => b.createdAtMs - a.createdAtMs);
  }

  getLocks(): LockSnapshot {
    this.sweepStaleExternalLocks();
    return this.projectLocks();
  }

  private projectLocks(): LockSnapshot {
    const view = projectResourceLocks(this.lockState, this.lockRevision, this.ports.compileEnv, (owner) =>
      this.resolveLockParticipant(owner),
    );
    if (!this.landingMembers.size) return view;
    const landingQueues = Array.from(this.landingMembers, ([key, queue]) => {
      const [repository, targetBranch] = JSON.parse(key) as [string, string];
      let waiting = 0;
      return {
        repository,
        targetBranch,
        capacity: 1 as const,
        members: Array.from(queue, (item) => ({
          ...item,
          position: item.status === 'running' ? 0 : ++waiting,
        })),
      };
    });
    return { ...view, landingQueues };
  }

  private notifyLocks(): void {
    this.lockRevision++;
    if (this.lockListeners.size === 0) return;
    const snapshot = this.projectLocks();
    for (const listener of this.lockListeners) listener(snapshot);
  }

  getBusyReport(): BusyReport {
    const runningNodes: { workId: WorkId; title: string; nodeName: string }[] = [];
    for (const mb of this.workMailboxes.values()) {
      const ws = mb.getState();
      if (ws.lastSeq === 0) continue;
      for (const ns of Object.values(ws.nodes)) {
        if (ns.status === 'running') {
          const nDef = ws.plan.nodes.find((n) => n.id === ns.id);
          runningNodes.push({ workId: ws.id, title: ws.title, nodeName: nDef?.name ?? ns.id });
        }
      }
    }
    const runningRuns: { runId: RunId; title: string }[] = [];
    for (const mb of this.runMailboxes.values()) {
      const rs = mb.getState();
      if (rs.lastSeq > 0 && rs.status === 'running') {
        runningRuns.push({ runId: rs.id, title: rs.title });
      }
    }
    return { runningNodes, runningRuns };
  }

  subscribe(
    streamId: StreamId,
    opts: { readonly afterSeq: number },
    listener: (event: AnyEnvelope) => void,
  ): Unsubscribe {
    let set = this.streamListeners.get(streamId);
    if (!set) {
      set = new Set();
      this.streamListeners.set(streamId, set);
    }

    let maxSent = opts.afterSeq;
    let active = true;
    const buffer: AnyEnvelope[] = [];
    let backfilled = false;

    const wrapped = (env: AnyEnvelope) => {
      if (!active) return;
      if (!backfilled) {
        buffer.push(env);
        return;
      }
      if (env.seq > maxSent) {
        maxSent = env.seq;
        listener(env);
      }
    };
    set.add(wrapped);

    const read = this.ports.eventStore.read(streamId, opts.afterSeq).catch((cause): AnyEnvelope[] => {
      console.error(`[${streamId}] history read failed:`, cause);
      return [];
    });
    void read.then((hist) => {
      if (!active) return;
      for (const env of hist) {
        if (env.seq > maxSent) {
          maxSent = env.seq;
          listener(env);
        }
      }
      backfilled = true;
      for (const env of buffer) {
        if (env.seq > maxSent) {
          maxSent = env.seq;
          listener(env);
        }
      }
      buffer.length = 0;
    });

    return () => {
      active = false;
      set?.delete(wrapped);
    };
  }

  subscribeList(
    kind: 'works' | 'runs' | 'leases' | 'plans',
    listener: (change: { readonly kind: string; readonly items: readonly unknown[] }) => void,
  ): Unsubscribe {
    let set = this.listListeners.get(kind);
    if (!set) {
      set = new Set();
      this.listListeners.set(kind, set);
    }
    set.add(listener);
    const initialItems =
      kind === 'works'
        ? this.listWorks()
        : kind === 'runs'
          ? this.listRuns()
          : kind === 'leases'
            ? this.listLeases()
            : this.listPlans();
    listener({ kind: 'snapshot', items: initialItems });
    return () => {
      set?.delete(listener);
    };
  }

  subscribeInbox(listener: (items: readonly InboxItem[]) => void): Unsubscribe {
    this.inboxListeners.add(listener);
    listener(this.getInbox());
    return () => {
      this.inboxListeners.delete(listener);
    };
  }

  subscribeLocks(listener: (snapshot: LockSnapshot) => void): Unsubscribe {
    this.sweepStaleExternalLocks();
    this.lockListeners.add(listener);
    listener(this.projectLocks());
    return () => {
      this.lockListeners.delete(listener);
    };
  }

  private notifyStream(streamId: StreamId, envs: readonly AnyEnvelope[]): void {
    const set = this.streamListeners.get(streamId);
    if (!set) return;
    for (const env of envs) {
      for (const fn of set) fn(env);
    }
  }

  private notifyList(
    kind: 'works' | 'runs' | 'leases' | 'plans',
    changeKind: string,
    items: readonly unknown[],
  ): void {
    if (
      this.lockListeners.size > 0 &&
      Object.values(this.lockState.buckets).some((bucket) => bucket.holders.length || bucket.waiters.length)
    ) {
      this.notifyLocks();
    }
    const set = this.listListeners.get(kind);
    if (!set) return;
    for (const fn of set) fn({ kind: changeKind, items });
  }

  private notifyInbox(): void {
    const items = this.getInbox();
    for (const fn of this.inboxListeners) fn(items);
  }

  private collectRunsForWork(workId: WorkId): readonly RunState[] {
    const out: RunState[] = [];
    for (const mb of this.runMailboxes.values()) {
      const st = mb.getState();
      if (st.lastSeq > 0 && st.origin.kind === 'work' && st.origin.workId === workId) {
        out.push(st);
      }
    }
    return out;
  }

  collectRunsForPlan(cs: PlanState): readonly RunState[] {
    const workIds = new Set<WorkId>(cs.workIds);
    const directRunIds = new Set<RunId>();
    for (const n of cs.nodes) {
      if (n.kind === 'work' && n.workId) workIds.add(n.workId);
      if (n.kind === 'join' && n.integrateWorkId) workIds.add(n.integrateWorkId);
      if (n.kind === 'run' && n.runId) directRunIds.add(n.runId);
      if (n.well) {
        directRunIds.add(n.well.captain);
        for (const t of n.well.tasks) if (t.runId) directRunIds.add(t.runId);
      }
    }
    for (const [wid, link] of this.planWorkLinks.entries()) {
      if (link.planId === cs.id) workIds.add(wid);
    }
    const out: RunState[] = [];
    for (const mb of this.runMailboxes.values()) {
      const st = mb.getState();
      if (st.lastSeq === 0) continue;
      if (
        directRunIds.has(st.id) ||
        this.planRunLinks.get(st.id)?.planId === cs.id ||
        (st.origin.kind === 'assistant' && st.origin.planId === cs.id) ||
        (st.origin.kind === 'chat' && st.origin.planId === cs.id) ||
        (st.origin.kind === 'work' && workIds.has(st.origin.workId))
      ) {
        out.push(st);
      }
    }
    return out;
  }

  private resolveRunWorkspaceId(rs: RunState): WorkspaceId | undefined {
    if (rs.config.workspaceId) return rs.config.workspaceId;
    if (rs.origin.kind === 'chat') return rs.origin.workspaceId;
    if (rs.origin.kind === 'work') {
      const ws = this.getWork(rs.origin.workId);
      if (ws) {
        return ws.workspaceId ?? (Object.keys(ws.workspaces)[0] as WorkspaceId | undefined);
      }
      return undefined;
    }
    if (rs.origin.kind === 'assistant') {
      const ps = this.getPlan(rs.origin.planId);
      if (ps) {
        return ps.scope.kind === 'workspace' ? ps.scope.workspaceId : ps.defaultWorkspaceId;
      }
      return undefined;
    }
    return this.getLease(rs.origin.leaseId)?.workspaceId;
  }

  getUsageStats(query?: UsageStatsQuery): UsageStatsResult {
    const runs: RunState[] = [];
    for (const mb of this.runMailboxes.values()) {
      const st = mb.getState();
      if (st.lastSeq > 0) runs.push(st);
    }
    return aggregateUsageStats(runs, {
      nowMs: this.ports.clock.nowMs(),
      ...(query ? { query } : {}),
      resolveWorkspaceId: (rs) => this.resolveRunWorkspaceId(rs),
    });
  }

  private toWorkSummary(work: WorkState): WorkSummary {
    const ws = projectHandoffLabels(work);
    const activeNodeNames = ws.plan.nodes
      .filter((n) => {
        const ns = ws.nodes[n.id];
        return (
          ns?.status === 'running' ||
          ns?.status === 'awaiting' ||
          ns?.status === 'queued' ||
          ns?.status === 'coworking'
        );
      })
      .map((n) => n.name);
    const workspaceId = ws.workspaceId ?? (Object.keys(ws.workspaces)[0] as WorkspaceId | undefined);
    const link = this.resolveWorkPlanLink(ws.id);
    const binding = link?.planId
      ? this.planMailboxes
          .get(link.planId)
          ?.getState()
          .nodes.find((n) => n.id === link.planNodeId)
      : undefined;
    const flowId =
      ws.planSource.kind === 'template'
        ? ws.planSource.flowId
        : binding?.kind === 'work'
          ? binding.flowId
          : undefined;
    const failureReason = workFailureReason(ws);
    const timing = ws.timing ?? initialActiveTiming();
    const activeDurationMs = resolveActiveTimingMs(timing, this.ports.clock.nowMs());
    const usage = aggregateTurnsTokenUsage(this.collectRunsForWork(ws.id).flatMap((r) => r.turns));
    return {
      id: ws.id,
      title: ws.title,
      status: ws.status,
      ...(workspaceId !== undefined ? { workspaceId } : {}),
      ...link,
      ...(failureReason ? { failureReason } : {}),
      flowProfile: ws.plan.profile,
      ...(flowId ? { flowId } : {}),
      ...(ws.pinned !== undefined ? { pinned: ws.pinned } : {}),
      ...(ws.pinnedAtMs !== undefined ? { pinnedAtMs: ws.pinnedAtMs } : {}),
      ...(ws.tags !== undefined ? { tags: ws.tags } : {}),
      activeNodeNames,
      lastSeq: ws.lastSeq,
      updatedAtMs: ws.updatedAtMs,
      activeDurationMs,
      timing,
      usage,
    };
  }

  private resolveWorkPlanLink(workId: WorkId): {
    readonly planId?: PlanId;
    readonly planNodeId?: PlanNodeId;
  } {
    const link = this.planWorkLinks.get(workId);
    if (link) return link;
    const planId = this.findPlanIdForWork(workId);
    if (!planId) return {};
    const node = this.getPlan(planId)?.nodes.find(
      (n) =>
        (n.kind === 'work' && n.workId === workId) || (n.kind === 'join' && n.integrateWorkId === workId),
    );
    return { planId, ...(node ? { planNodeId: node.id } : {}) };
  }

  private resolveRunPlanLink(rs: RunState): { readonly planId?: PlanId; readonly planNodeId?: PlanNodeId } {
    if (rs.origin.kind === 'assistant') {
      const { planId, planNodeId } = rs.origin;
      if (planNodeId) return { planId, planNodeId };
      if (rs.id === makeAssistantNodeRunId(planId)) return { planId };
      // Older sessions persisted only the plan. Match the canonical id without splitting user ids.
      const node = this.getPlan(planId)?.nodes.find((n) => makeAssistantNodeRunId(planId, n.id) === rs.id);
      return { planId, ...(node ? { planNodeId: node.id } : {}) };
    }
    if (rs.origin.kind === 'chat') {
      const link = this.planRunLinks.get(rs.id);
      const planId = rs.origin.planId ?? link?.planId;
      const planNodeId = rs.origin.planNodeId ?? link?.planNodeId;
      return {
        ...(planId !== undefined ? { planId } : {}),
        ...(planNodeId !== undefined ? { planNodeId } : {}),
      };
    }
    if (rs.origin.kind === 'work') return this.resolveWorkPlanLink(rs.origin.workId);
    const lease = this.getLease(rs.origin.leaseId);
    if (lease) {
      if (lease.owner.kind === 'plan') {
        const planId = lease.owner.planId;
        const node = this.getPlan(planId)?.nodes.find(
          (n) =>
            n.mergeResolveRunId === rs.id ||
            (n.kind === 'branch_merge' &&
              n.mergeStatus === 'conflict' &&
              n.sourceLeaseIds?.includes(lease.id)),
        );
        return { planId, ...(node ? { planNodeId: node.id } : {}) };
      }
      if (lease.owner.kind === 'work') {
        return this.resolveWorkPlanLink(lease.owner.workId);
      }
      if (lease.owner.kind === 'run' && lease.owner.runId !== rs.id) {
        const ownerRun = this.getRun(lease.owner.runId);
        if (ownerRun) return this.resolveRunPlanLink(ownerRun);
        const link = this.planRunLinks.get(lease.owner.runId);
        if (link) return { planId: link.planId, planNodeId: link.planNodeId };
      }
    }
    return {};
  }

  private toRunSummary(rs: RunState): RunSummary {
    let lastReplyAtMs: number | undefined;
    for (const t of rs.turns) {
      if (t.status !== 'running' && t.endedAtMs !== undefined) {
        if (lastReplyAtMs === undefined || t.endedAtMs > lastReplyAtMs) {
          lastReplyAtMs = t.endedAtMs;
        }
      }
    }
    const timing = rs.timing ?? initialActiveTiming();
    const activeDurationMs = resolveActiveTimingMs(timing, this.ports.clock.nowMs());
    const usage = aggregateTurnsTokenUsage(rs.turns);
    const planLink = this.resolveRunPlanLink(rs);
    const plan = planLink.planId ? this.getPlan(planLink.planId) : undefined;
    const planNodeTitle = planLink.planNodeId
      ? plan?.nodes.find((n) => n.id === planLink.planNodeId)?.title
      : rs.origin.kind === 'assistant'
        ? plan?.brief.title
        : undefined;
    return {
      ...(planNodeTitle ? { planNodeTitle } : {}),
      ...(rs.origin.kind === 'lease' ? { leaseId: rs.origin.leaseId } : {}),
      id: rs.id,
      title: rs.origin.kind === 'assistant' ? (planNodeTitle ?? '规划助理') : rs.title,
      ...(rs.pinned !== undefined ? { pinned: rs.pinned } : {}),
      ...(rs.pinnedAtMs !== undefined ? { pinnedAtMs: rs.pinnedAtMs } : {}),
      ...(rs.tags !== undefined ? { tags: rs.tags } : {}),
      origin: rs.origin,
      ...(planLink.planId !== undefined ? { planId: planLink.planId } : {}),
      ...(planLink.planNodeId !== undefined ? { planNodeId: planLink.planNodeId } : {}),
      status: rs.status,
      ...(rs.lockWait ? { lockWait: rs.lockWait } : {}),
      engine: rs.config.engine,
      ...(rs.config.resolvedModelConfig ? { resolvedModelConfig: rs.config.resolvedModelConfig } : {}),
      ...(rs.config.model !== undefined ? { model: rs.config.model } : {}),
      turnCount: rs.turns.length,
      lastSeq: rs.lastSeq,
      ...(lastReplyAtMs !== undefined ? { lastReplyAtMs } : {}),
      updatedAtMs: rs.updatedAtMs,
      activeDurationMs,
      timing,
      usage,
    };
  }

  private buildLandingCommitContext(owner: LeaseOwner): LandingCommitContext | undefined {
    if (owner.kind === 'plan') {
      const planState = this.planMailboxes.get(owner.planId)?.getState();
      if (!planState || planState.lastSeq === 0) return undefined;
      const title = planState.brief.title.trim() || undefined;
      const items = planState.nodes
        .filter((n) => n.kind === 'work' && !n.draft && n.status === 'completed')
        .map((n) => n.title.trim())
        .filter((t) => t.length > 0);
      if (!title && items.length === 0) return undefined;
      return {
        ...(title ? { title } : {}),
        ...(items.length > 0 ? { items } : {}),
      };
    }
    if (owner.kind === 'work') {
      const workState = this.workMailboxes.get(owner.workId)?.getState();
      let title = workState && workState.lastSeq > 0 ? workState.title.trim() : '';
      if (!title) {
        const link = this.planWorkLinks.get(owner.workId);
        if (link) {
          const planNode = this.planMailboxes
            .get(link.planId)
            ?.getState()
            ?.nodes.find((n) => n.id === link.planNodeId);
          title = planNode?.title.trim() ?? '';
        }
      }
      return title ? { title } : undefined;
    }
    const runState = this.runMailboxes.get(owner.runId)?.getState();
    const title = runState && runState.lastSeq > 0 ? runState.title.trim() : '';
    return title ? { title } : undefined;
  }

  private toLeaseSummary(ls: LeaseState): LeaseSummary {
    const firstRepo = ls.mount?.repos[0];
    const branchName = ls.branchName ?? firstRepo?.branch;
    const targetBranch = ls.targetBranch ?? firstRepo?.targetBranch ?? firstRepo?.baseBranch;
    const parentBranch = ls.parentBranch ?? firstRepo?.parentBranch ?? ls.parent?.branch;
    const ahead = ls.ahead ?? firstRepo?.ahead;
    const behind = ls.behind ?? firstRepo?.behind;
    const dirty = ls.dirty ?? firstRepo?.dirty;
    const conflictFiles = ls.landing?.conflictFiles;
    const blockedError = (ls.status === 'blocked' ? ls.error : undefined) ?? ls.landing?.blockedError;
    return {
      id: ls.id,
      owner: ls.owner,
      workspaceId: ls.workspaceId,
      strategy: ls.strategy,
      status: ls.status,
      ...(ls.lastCommit ? { lastCommit: ls.lastCommit } : {}),
      ...(ls.status === 'conflict' && ls.landing?.syncConflict && ls.error ? { syncConflict: ls.error } : {}),
      ...(branchName !== undefined ? { branchName } : {}),
      ...(targetBranch !== undefined ? { targetBranch } : {}),
      ...(parentBranch !== undefined ? { parentBranch } : {}),
      ...(ls.targetBranchLocked !== undefined ? { targetBranchLocked: ls.targetBranchLocked } : {}),
      ...(ahead !== undefined ? { ahead } : {}),
      ...(behind !== undefined ? { behind } : {}),
      ...(dirty !== undefined ? { dirty } : {}),
      ...(ls.mount ? { effectiveCwd: ls.mount.effectiveCwd } : {}),
      ...(conflictFiles !== undefined ? { conflictFiles } : {}),
      ...(blockedError !== undefined ? { blockedError } : {}),
      ...(ls.conflictResolveRunId !== undefined ? { conflictResolveRunId: ls.conflictResolveRunId } : {}),
      ...(ls.conflictResolveStatus !== undefined ? { conflictResolveStatus: ls.conflictResolveStatus } : {}),
      ...(ls.conflictResolveAutoContinue !== undefined
        ? { conflictResolveAutoContinue: ls.conflictResolveAutoContinue }
        : {}),
      ...(ls.conflictResolveError !== undefined ? { conflictResolveError: ls.conflictResolveError } : {}),
      lastSeq: ls.lastSeq,
      updatedAtMs: ls.updatedAtMs,
    };
  }

  private toPlanSummary(cs: PlanState): PlanSummary {
    const workspaceId = cs.scope.kind === 'workspace' ? cs.scope.workspaceId : cs.defaultWorkspaceId;
    const pendingAttentionCount = cs.nodes.filter((n) =>
      n.wishTree
        ? wishNeedsUser(n.wishTree)
        : n.draft ||
          (n.kind === 'wait' && n.status === 'waiting') ||
          n.status === 'awaiting_approval' ||
          n.pendingProposal !== undefined,
    ).length;
    const timing = cs.timing ?? initialActiveTiming();
    const activeDurationMs = resolveActiveTimingMs(timing, this.ports.clock.nowMs());
    const planRuns = this.collectRunsForPlan(cs);
    const usage = aggregateTurnsTokenUsage(planRuns.flatMap((r) => r.turns));
    return {
      id: cs.id,
      ...(cs.importedMode ? { importedMode: cs.importedMode } : {}),
      title: cs.brief.title,
      status: cs.status,
      ...(workspaceId !== undefined ? { workspaceId } : {}),
      workTypeId: cs.workTypeId,
      canvasIsolation: cs.canvasIsolation,
      nodeCount: cs.nodes.length,
      completion: planCompletion(cs, this.listLeases(), planRuns),
      draftCount: cs.nodes.filter((n) => n.draft && !n.wishTree).length,
      ...(cs.status === 'active' && cs.nodes.some((n) => n.wishTree)
        ? {
            activeWishes: cs.nodes.flatMap((n) => {
              const state = n.wishTree && wishActivity(n.wishTree);
              return state ? [{ nodeId: n.id, title: n.title, state }] : [];
            }),
          }
        : {}),
      pendingAttentionCount: cs.importedMode === 'feedback' ? 0 : pendingAttentionCount,
      attentionNodes:
        cs.importedMode === 'feedback'
          ? []
          : planAttentionNodes(cs, (node) => {
              if (node.kind === 'run' && node.runId) {
                const turn = this.getRun(node.runId)?.turns.at(-1);
                return turn?.status === 'failed' ? turn.error?.message : undefined;
              }
              const workId =
                node.kind === 'work' ? node.workId : node.kind === 'join' ? node.integrateWorkId : undefined;
              return workId ? workFailureReason(this.getWork(workId)) : undefined;
            }),
      ...(cs.pinned !== undefined ? { pinned: cs.pinned } : {}),
      ...(cs.pinnedAtMs !== undefined ? { pinnedAtMs: cs.pinnedAtMs } : {}),
      ...(cs.tags !== undefined ? { tags: cs.tags } : {}),
      lastSeq: cs.lastSeq,
      updatedAtMs: cs.updatedAtMs,
      activeDurationMs,
      timing,
      usage,
    };
  }
}

export class InProcessStudioClient implements StudioClient {
  constructor(private readonly host: AggregateHost) {}

  dispatch(command: AnyCommand): Promise<CommandResult<DispatchAck>> {
    return this.host.dispatch(command);
  }

  async getWork(workId: WorkId): Promise<CommandResult<WorkState>> {
    const w = this.host.getWork(workId);
    return w
      ? ok(projectWorkRuntime(w, (runId) => this.host.getRun(runId)))
      : err(makeError('WORK_NOT_FOUND', `Work "${workId}" not found`));
  }

  async listWorks(): Promise<CommandResult<readonly WorkSummary[]>> {
    return ok(this.host.listWorks());
  }

  deleteWork(workId: WorkId): Promise<CommandResult<void>> {
    return this.host.deleteWork(workId);
  }

  async getRun(runId: RunId): Promise<CommandResult<RunState>> {
    const r = this.host.getRun(runId);
    return r ? ok(r) : err(makeError('RUN_NOT_FOUND', `Run "${runId}" not found`));
  }

  async listRuns(): Promise<CommandResult<readonly RunSummary[]>> {
    return ok(this.host.listRuns());
  }

  deleteRun(runId: RunId): Promise<CommandResult<void>> {
    return this.host.deleteRun(runId);
  }

  async getLease(leaseId: LeaseId): Promise<CommandResult<LeaseState>> {
    const l = this.host.getLease(leaseId);
    return l ? ok(l) : err(makeError('LEASE_NOT_FOUND', `Lease "${leaseId}" not found`));
  }

  async listLeases(): Promise<CommandResult<readonly LeaseSummary[]>> {
    return ok(this.host.listLeases());
  }

  async previewCompletedNodeDelete(planId: PlanId, planNodeId: PlanNodeId) {
    const plan = await this.getPlan(planId);
    if (!plan.ok) return plan;
    return ok(completedNodeDeleteScope(plan.value, planNodeId, this.host.busyPlanNodes(plan.value)).preview);
  }

  async previewPlanRedraft(planId: PlanId, planNodeId: PlanNodeId) {
    const plan = await this.getPlan(planId);
    return plan.ok ? ok(redraftScope(plan.value, planNodeId, this.host.heldPlanLockNodes(plan.value))) : plan;
  }
  async getPlan(planId: PlanId): Promise<CommandResult<PlanState>> {
    const c = this.host.getPlan(planId);
    return c ? ok(c) : err(makeError('PLAN_NOT_FOUND', `Plan "${planId}" not found`));
  }

  async listPlans(): Promise<CommandResult<readonly PlanSummary[]>> {
    return ok(this.host.listPlans());
  }

  deletePlan(planId: PlanId, release?: PlanDeleteReview): Promise<CommandResult<void>> {
    return this.host.deletePlan(planId, release);
  }

  async getInbox(): Promise<CommandResult<readonly InboxItem[]>> {
    return ok(this.host.getInbox());
  }

  async getUsageStats(query?: UsageStatsQuery): Promise<CommandResult<UsageStatsResult>> {
    return ok(this.host.getUsageStats(query));
  }

  async getStreamEvents(
    streamId: StreamId,
    afterSeq: number,
  ): Promise<CommandResult<readonly EventEnvelope[]>> {
    const events = await this.host.ports.eventStore.read(streamId, afterSeq);
    return ok(events);
  }

  subscribe(
    streamId: StreamId,
    opts: { readonly afterSeq: number },
    listener: (event: AnyEnvelope) => void,
  ): Unsubscribe {
    return this.host.subscribe(streamId, opts, listener);
  }

  subscribeWorks(listener: (change: WorkSummaryChange) => void): Unsubscribe {
    return this.host.subscribeList('works', listener as never);
  }

  subscribeStream(
    turnId: TurnId,
    opts: { readonly fromOffset: number },
    listener: (frames: readonly StreamFrame[]) => void,
  ): Unsubscribe {
    return this.host.streamHub.subscribe(turnId, opts.fromOffset, listener);
  }

  subscribeList(
    kind: 'works' | 'runs' | 'leases' | 'plans',
    listener: (change: { readonly kind: string; readonly items: readonly unknown[] }) => void,
  ): Unsubscribe {
    return this.host.subscribeList(kind, listener);
  }

  subscribeInbox(listener: (items: readonly InboxItem[]) => void): Unsubscribe {
    return this.host.subscribeInbox(listener);
  }

  subscribeLocks(listener: (snapshot: LockSnapshot) => void): Unsubscribe {
    return this.host.subscribeLocks(listener);
  }

  async getLocks(): Promise<CommandResult<LockSnapshot>> {
    return ok(this.host.getLocks());
  }

  async forceReleaseLock(req: ForceReleaseLockRequest): Promise<CommandResult<{ readonly ok: true }>> {
    return this.host.forceReleaseLock(req);
  }
}

/** The one mapping from a conversation to its plan node. Undefined until a turn exists. */
function linkedRunStatus(run: RunState): PlanNodeStatus | undefined {
  if (run.status === 'awaiting_permission') return 'awaiting_approval';
  if (run.status !== 'closed' && run.activeTurnId) return 'running';
  const last = run.turns.at(-1)?.status;
  if (last === 'completed' || last === 'failed') return last;
  if (last === 'aborted' || run.status === 'closed') return 'cancelled';
  return last ? 'running' : undefined;
}

function linkedReplyFields(run: RunState) {
  const reply = selectLatestCompletedReply(run.turns);
  return { latestCompletedReply: reply ?? null, deliverySummary: reply?.preview.trim() ?? '' };
}
