import type {
  LeaseCommandInput,
  LeaseEffect,
  LeaseSignal,
  LockEffect,
  LockSignal,
  PlanEffect,
  PlanSignal,
  PreprocessedLeaseResolveConflict,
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
  compile,
  initialLockSnapshot,
  leaseDecider,
  lockSchedulerDecider,
  planDecider,
  runDecider,
  workDecider,
} from '@nan-studio/core';
import type {
  AgentConfig,
  AgentId,
  AnyCommand,
  AnyEnvelope,
  BlobRef,
  BusyReport,
  CommandResult,
  CompileEnv,
  DispatchAck,
  EngineCapabilities,
  EngineId,
  EventEnvelope,
  ExecutorSpec,
  FederatedNodeId,
  FlowDocument,
  FrozenAgent,
  InboxItem,
  LandPreflightReport,
  LeaseCommand,
  LeaseId,
  LeaseOwner,
  LeaseState,
  LeaseSummary,
  LinearSource,
  LockSnapshot,
  PermissionPolicy,
  PlanCommand,
  PlanId,
  PlanNodeId,
  PlanSource,
  PlanState,
  PlanSummary,
  RequestId,
  Result,
  RunConfig,
  RunId,
  RunOrigin,
  RunState,
  RunSummary,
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
  asNodeId,
  asRequestId,
  asRunId,
  computeWorkStepProgress,
  err,
  initialActiveTiming,
  makeAssistantNodeRunId,
  makeError,
  makeStreamId,
  ok,
  parseStreamId,
  resolveActiveTimingMs,
  routeCommand,
  STUDIO_GUIDE_AGENT_ID,
} from '@nan-studio/protocol';
import { Mailbox } from './mailbox.js';
import type {
  AssistantFormalTurnSpec,
  LandingCommitContext,
  LeaseConflictPromptInput,
  StudioEnginePorts,
  TurnOutcome,
} from './ports/index.js';
import { StreamHub } from './stream-hub.js';

const DEFAULT_EXT_CAPS: EngineCapabilities = {
  resume: true,
  permissionModes: ['read_only', 'auto'],
  toolFilter: 'none',
  systemPrompt: 'fold_into_prompt',
  images: 'via_file',
  mcp: 'via_assets_sync',
};

export class AggregateHost {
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
    Mailbox<PlanState, PlanCommand, PlanSignal, AnyEnvelope, PlanEffect>
  >();

  private lockState: LockSnapshot = initialLockSnapshot;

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
  private readonly wakeCancels = new Map<string, () => void>();
  private readonly assistantTurnWaiters = new Map<TurnId, (outcome: TurnOutcome) => void>();
  private readonly assistantPlannerAbortControllers = new Map<RunId, AbortController>();
  private readonly assistantResetPromises = new Map<PlanId, Promise<void>>();
  private readonly planMergeQueues = new Map<PlanId, Promise<void>>();
  private readonly planLeaseMountPromises = new Map<string, Promise<LeaseState | undefined>>();
  private readonly queuedAutoMergeLeaseIds = new Set<LeaseId>();
  private readonly leaseLandWaiters = new Map<LeaseId, (state: LeaseState) => void>();
  private readonly pendingLeaseConflictSpecs = new Map<
    RunId,
    {
      readonly turnId: TurnId;
      readonly title: string;
      readonly openConfig: RunConfig;
      readonly model: string;
      readonly inputRef: BlobRef;
      readonly drive: Omit<TurnDriveSpec, 'runId' | 'turnId' | 'session'>;
    }
  >();
  private readonly leaseConflictRunInitPromises = new Map<RunId, Promise<void>>();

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
        hooks: {
          onEventsPersisted: (streamId, envs, stateAfter) => {
            this.notifyStream(streamId, envs);
            const ws = stateAfter as WorkState;
            this.notifyList('works', 'upsert', [this.toWorkSummary(ws)]);
            this.notifyInbox();
            this.syncLinkedPlanFromWork(ws);
          },
          onEffects: (effs) => {
            for (const eff of effs) {
              void this.executeWorkEffect(eff);
            }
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
        hooks: {
          onEventsPersisted: (streamId, envs, stateAfter) => {
            this.notifyStream(streamId, envs);
            const rs = stateAfter as RunState;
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
            }
            this.notifyInbox();
            for (const env of envs) {
              if (env.type === 'run.handoff_requested') {
                const p = env.payload as { readonly draftWorkId: WorkId; readonly note?: string };
                void this.createHandoffDraftWork(rs, p.draftWorkId, p.note);
              }
            }
          },
          onEffects: (effs) => {
            for (const eff of effs) {
              void this.executeRunEffect(eff);
            }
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
            for (const eff of effs) {
              void this.executeLeaseEffect(eff);
            }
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
        hooks: {
          onEventsPersisted: (streamId, envs, stateAfter) => {
            this.notifyStream(streamId, envs);
            this.notifyList('plans', 'upsert', [this.toPlanSummary(stateAfter as PlanState)]);
            this.notifyInbox();
          },
          onEffects: (effs) => {
            for (const eff of effs) {
              const p = this.executePlanEffect(eff);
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

  async dispatch(command: AnyCommand): Promise<CommandResult<DispatchAck>> {
    const routed = routeCommand(command, (kind) => this.ports.ids.next(kind));
    const parsed = parseStreamId(routed.streamId);
    if (!parsed) {
      return err(makeError('INVALID_COMMAND_PAYLOAD', 'Cannot route command'));
    }

    switch (parsed.kind) {
      case 'work': {
        const mb = this.getOrCreateWorkMailbox(parsed.id as WorkId);
        return mb.enqueueCommand(routed.command as never, async (cmd) => {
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
        });
      }
      case 'run': {
        const mb = this.getOrCreateRunMailbox(parsed.id as RunId);
        return mb.enqueueCommand(routed.command as never, async (cmd) => {
          const c = cmd as { readonly type: string };
          if (c.type === 'run.create') {
            return this.preprocessRunCreate(cmd as Extract<AnyCommand, { type: 'run.create' }>);
          }
          if (c.type === 'run.send') {
            return this.preprocessRunSend(mb.getState(), cmd as Extract<AnyCommand, { type: 'run.send' }>);
          }
          return ok(cmd);
        });
      }
      case 'lease': {
        const mb = this.getOrCreateLeaseMailbox(parsed.id as LeaseId);
        return mb.enqueueCommand(routed.command as never, async (cmd) =>
          this.preprocessLeaseCommand(mb.getState(), cmd as LeaseCommand),
        );
      }
      case 'plan': {
        const mb = this.getOrCreatePlanMailbox(parsed.id as PlanId);
        const ackRes = await mb.enqueueCommand(routed.command as never);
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
      if (st.owner.kind === 'plan' && st.owner.planId === planId) {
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
        const existing = this.findActivePlanLease(cmd.owner.planId, cmd.workspaceId);
        if (existing) {
          return err(makeError('LEASE_ALREADY_EXISTS', '该规划图已拉取工作分支，请勿重复拉取'));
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
                `该轻度流隶属于已拉取分支的规划图，目标分支锁定为父规划图分支 "${parentBranch}"，禁止越级修改目标分支`,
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
            `目标分支已锁定为父规划图分支 "${lockedTo}"，子轻度流禁止修改目标分支`,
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
              `目标分支已锁定为父规划图分支 "${parentBranch}"，子轻度流禁止修改目标分支`,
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

    if (cmd.type === 'lease.land') {
      if (state.lastSeq > 0 && state.owner.kind === 'plan') {
        const planId = state.owner.planId;
        for (const lmb of this.leaseMailboxes.values()) {
          const lst = lmb.getState();
          if (
            lst.lastSeq > 0 &&
            lst.status !== 'released' &&
            lst.owner.kind === 'work' &&
            this.findPlanIdForWork(lst.owner.workId) === planId
          ) {
            return err(
              makeError(
                'ISOLATION_SWITCH_BLOCKED',
                '规划图下仍有未合并或未丢弃的子轻度流分支，请先处理子分支后再合并规划图分支',
              ),
            );
          }
        }
      }
      if (cmd.targetBranch !== undefined) {
        const requested = cmd.targetBranch.trim();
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

    if (cmd.type === 'lease.resolve_conflict') {
      if (
        state.lastSeq === 0 ||
        cmd.seenSeq !== state.lastSeq ||
        state.status !== 'conflict' ||
        !state.mount?.effectiveCwd
      ) {
        return ok(cmd);
      }
      return this.preprocessLeaseResolveConflict(state, cmd, state.mount.effectiveCwd);
    }

    return ok(cmd);
  }

  private validateConflictAgent(
    workspaceId: WorkspaceId,
    agentId: AgentId,
  ): Result<AgentConfig, StudioError> {
    if (agentId === ASSISTANT_AGENT_ID) {
      return err(makeError('PERMISSION_UNSUPPORTED', '统筹助理仅支持只读模式，不能用于解决合并冲突'));
    }
    const ag = this.ports.compileEnv.getAgent(agentId);
    if (!ag) {
      const envAgent = this.ports.compileEnv.getCompileEnv(workspaceId).agents[agentId];
      if (envAgent && envAgent.status === 'invalid') {
        return err(
          makeError(
            (envAgent.errorCode as StudioErrorCode | undefined) ?? 'AGENT_UNAVAILABLE',
            envAgent.errorMessage ?? `智能体 "${agentId}" 不可用`,
          ),
        );
      }
      return err(makeError('AGENT_NOT_FOUND', `未找到智能体 "${agentId}"`));
    }
    if (ag.permission.mode === 'read_only') {
      return err(
        makeError('PERMISSION_UNSUPPORTED', `智能体 "${ag.name}" 为只读权限 (read_only)，无法执行冲突解算`),
      );
    }
    return ok(ag);
  }

  private collectBoundConflictAgents(state: LeaseState): AgentId[] {
    const out: AgentId[] = [];
    const seen = new Set<AgentId>();
    const push = (id?: AgentId) => {
      if (id && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    };

    const pushFromWork = (work: WorkState | undefined) => {
      if (!work) return;
      const priority: string[] = [];
      const fallback: string[] = [];
      for (const n of work.plan.nodes) {
        if (n.kind !== 'task' || n.executor?.kind !== 'agent') continue;
        const ns = work.nodes[n.id];
        if (
          ns &&
          (ns.status === 'running' ||
            ns.status === 'failed' ||
            ns.status === 'awaiting' ||
            ns.status === 'completed')
        ) {
          priority.push(n.executor.agentRef);
        } else {
          fallback.push(n.executor.agentRef);
        }
      }
      for (const id of [...priority, ...fallback]) {
        push(asAgentId(id));
      }
    };

    if (state.owner.kind === 'work') {
      const work = this.getWork(state.owner.workId);
      const link = this.planWorkLinks.get(state.owner.workId);
      const linkedPlan = link ? this.getPlan(link.planId) : undefined;
      const linkedNode = linkedPlan?.nodes.find((n) => n.id === link?.planNodeId);
      push(linkedNode?.agentId);
      pushFromWork(work);
    } else if (state.owner.kind === 'plan') {
      const cs = this.getPlan(state.owner.planId);
      if (cs) {
        for (const n of cs.nodes) {
          if (n.mergeStatus === 'conflict') push(n.agentId);
        }
        for (const n of cs.nodes) {
          if (n.kind === 'work' || n.kind === 'run') push(n.agentId);
        }
        for (const wid of cs.workIds) {
          pushFromWork(this.getWork(wid));
        }
      }
    } else if (state.owner.kind === 'run') {
      const rs = this.getRun(state.owner.runId);
      if (rs && (rs.origin.kind === 'chat' || rs.origin.kind === 'lease')) {
        push(rs.origin.agentId);
      }
    }
    return out;
  }

  private resolveConflictAgent(
    state: LeaseState,
    requestedAgentId?: AgentId,
  ): Result<AgentConfig, StudioError> {
    if (requestedAgentId) {
      return this.validateConflictAgent(state.workspaceId, requestedAgentId);
    }

    for (const candidateId of this.collectBoundConflictAgents(state)) {
      const v = this.validateConflictAgent(state.workspaceId, candidateId);
      if (v.ok) return v;
    }

    const cEnv = this.ports.compileEnv.getCompileEnv(state.workspaceId);
    const validRoster = Object.values(cEnv.agents)
      .filter(
        (a) =>
          a.status === 'valid' &&
          (a.id as string) !== (ASSISTANT_AGENT_ID as string) &&
          (a.id as string) !== (STUDIO_GUIDE_AGENT_ID as string),
      )
      .map((a) => this.ports.compileEnv.getAgent(a.id))
      .filter((ag): ag is AgentConfig => Boolean(ag && ag.permission.mode !== 'read_only'));

    validRoster.sort((a, b) => {
      const aBuiltin = a.layer === 'builtin' ? 1 : 0;
      const bBuiltin = b.layer === 'builtin' ? 1 : 0;
      if (aBuiltin !== bBuiltin) return aBuiltin - bBuiltin;
      const aAuto = a.permission.mode === 'auto' ? 0 : 1;
      const bAuto = b.permission.mode === 'auto' ? 0 : 1;
      return aAuto - bAuto;
    });

    if (validRoster[0]) {
      return ok(validRoster[0]);
    }

    return err(
      makeError(
        'AGENT_NOT_FOUND',
        '未找到可用于解冲突的非只读执行智能体，请先在智能体中心配置或在弹窗中指定执行智能体',
      ),
    );
  }

  private buildFallbackConflictPrompt(opts: LeaseConflictPromptInput): {
    readonly prompt: string;
    readonly systemPrompt?: string;
  } {
    const conflictSection =
      opts.conflictFiles.length > 0
        ? opts.conflictFiles.map((f) => `- \`${f}\``).join('\n')
        : '- （当前未检出未解决标记，请使用 `git status` 检查合并状态）';
    const verifyStep = opts.verifyCommand?.trim()
      ? `4. 运行项目校验指令：\`${opts.verifyCommand.trim()}\``
      : '4. 运行项目基础校验/测试命令（如 `pnpm check` 或对应测试脚本）确认修改无误。';
    const prompt = [
      '你当前被指派解决工作分支的 Git 合并冲突。',
      '',
      '## 冲突上下文',
      `- Lease ID: \`${opts.leaseId}\``,
      `- Worktree 工作目录: \`${opts.effectiveCwd}\``,
      `- 当前分支: \`${opts.branchName ?? '未知'}\``,
      `- 目标分支: \`${opts.targetBranch ?? '未知'}\``,
      '- 冲突文件清单:',
      conflictSection,
      '',
      '## 执行与验证步骤',
      `1. 仅在 \`${opts.effectiveCwd}\` 内解决上述冲突文件中的冲突标记，保持语义正确。`,
      '2. 执行 `git add` 暂存已解决文件，并用 `git status` / `git diff --check` 核对无残留冲突。',
      '3. 执行 `git commit --no-edit` 完成当前分支合并提交。',
      verifyStep,
      '',
      '## 安全红线',
      '- 严禁执行 `lease.land`、`lease.continue_landing` 或自动继续合并，严禁切换或修改目标分支。',
      opts.autoContinue
        ? '- 完成后仅输出精简处理摘要，系统将自动复检冲突并继续合入规划分支。'
        : '- 完成后仅输出精简处理摘要，等待用户人工点击「继续合并」。',
      ...(opts.userNote?.trim() ? ['', '## 补充指令', opts.userNote.trim()] : []),
    ].join('\n');

    let systemPrompt: string | undefined;
    if (opts.agent.persona.trim()) {
      if (this.ports.promptAssembler.expandPersona) {
        const exp = this.ports.promptAssembler.expandPersona(opts.agent.persona, {
          cwd: opts.effectiveCwd,
          workspaceId: opts.workspaceId,
        });
        systemPrompt = exp.ok ? exp.value : opts.agent.persona;
      } else {
        systemPrompt = opts.agent.persona;
      }
    }
    return { prompt, ...(systemPrompt !== undefined ? { systemPrompt } : {}) };
  }

  private async preprocessLeaseResolveConflict(
    state: LeaseState,
    cmd: Extract<LeaseCommand, { type: 'lease.resolve_conflict' }>,
    effectiveCwd: string,
  ): Promise<Result<PreprocessedLeaseResolveConflict, StudioError>> {
    const agRes = this.resolveConflictAgent(state, cmd.agentId);
    if (!agRes.ok) return agRes;
    const ag = agRes.value;

    let engine: EngineId = cmd.engine ?? ag.engine;
    let driver = this.ports.engines.get(engine);
    if (!driver) {
      return err(makeError('ENGINE_NOT_FOUND', `未注册执行引擎 "${engine}"`));
    }
    let status = await driver.probe();
    if (!cmd.engine && ag.layer === 'builtin' && status && !status.available) {
      const listed = await this.ports.engines.list(false).catch(() => []);
      const firstAvail = listed.find(
        (e) => e.available && e.capabilities.permissionModes.includes('auto') && this.ports.engines.get(e.id),
      );
      if (firstAvail) {
        const fallbackDriver = this.ports.engines.get(firstAvail.id);
        if (fallbackDriver) {
          engine = firstAvail.id;
          driver = fallbackDriver;
          status = await fallbackDriver.probe();
        }
      }
    }
    const caps = status?.capabilities ?? DEFAULT_EXT_CAPS;
    if (!caps.permissionModes.includes('auto')) {
      return err(makeError('PERMISSION_UNSUPPORTED', `引擎 "${engine}" 不支持解冲突所需的 auto 权限模式`));
    }

    const explicitForTarget = cmd.model?.trim()
      ? cmd.model.trim()
      : engine === ag.engine
        ? ag.rawModel
        : undefined;
    let resolvedModel: string;
    if (this.ports.compileEnv.resolveModel) {
      const res = this.ports.compileEnv.resolveModel(engine, explicitForTarget);
      if (!res.ok) return err(res.error);
      resolvedModel = res.value;
    } else {
      resolvedModel = explicitForTarget ?? (engine === ag.engine ? ag.model : undefined) ?? 'default';
    }

    const fallbackFiles = state.landing?.conflictFiles ?? [];
    const conflictFiles = this.ports.leaseConflictResolver
      ? await this.ports.leaseConflictResolver.inspectConflicts({ effectiveCwd, fallbackFiles })
      : fallbackFiles;

    const firstRepo = state.mount?.repos[0];
    const branchName = state.branchName ?? firstRepo?.branch;
    const targetBranch =
      state.landing?.targetBranch ?? state.targetBranch ?? firstRepo?.targetBranch ?? firstRepo?.baseBranch;
    const ws = this.ports.compileEnv.getWorkspace(state.workspaceId);
    const verifyCommand = ws?.landing?.verifyCommand;

    const promptInput: LeaseConflictPromptInput = {
      leaseId: state.id,
      workspaceId: state.workspaceId,
      effectiveCwd,
      ...(branchName ? { branchName } : {}),
      ...(targetBranch ? { targetBranch } : {}),
      conflictFiles,
      ...(verifyCommand ? { verifyCommand } : {}),
      ...(cmd.autoContinue !== undefined ? { autoContinue: cmd.autoContinue } : {}),
      agent: ag,
      ...(cmd.prompt ? { userNote: cmd.prompt } : {}),
    };

    const built = this.ports.leaseConflictResolver
      ? this.ports.leaseConflictResolver.buildConflictPrompt(promptInput)
      : ok(this.buildFallbackConflictPrompt(promptInput));
    if (!built.ok) return built;

    const inputRef = await this.ports.blobStore.put(
      new TextEncoder().encode(built.value.prompt),
      'text/plain',
    );
    const runId = cmd.runId ?? this.ports.ids.next('run');
    const turnId = this.ports.ids.next('turn');
    const title = `解冲突: ${branchName ?? state.id}${targetBranch ? ` → ${targetBranch}` : ''}`;

    const openConfig: RunConfig = {
      engine,
      cwd: effectiveCwd,
      capabilities: caps,
      systemPrompt: ag.personaRef,
      workspaceId: state.workspaceId,
      leaseId: state.id,
      model: resolvedModel,
      permission: { mode: 'auto' },
    };
    const drive: Omit<TurnDriveSpec, 'runId' | 'turnId' | 'session'> = {
      agentId: ag.id,
      cwd: effectiveCwd,
      engine,
      model: resolvedModel,
      prompt: built.value.prompt,
      ...(built.value.systemPrompt ? { systemPrompt: built.value.systemPrompt } : {}),
      permission: { mode: 'auto' },
      timeouts: {
        idleMs: ag.timeouts.idleSec * 1000,
        hardMs: ag.timeouts.hardSec !== null ? ag.timeouts.hardSec * 1000 : null,
      },
      origin: { kind: 'lease', leaseId: state.id, agentId: ag.id },
      studioAccess: ag.studioAccess,
    };

    this.pendingLeaseConflictSpecs.set(runId, {
      turnId,
      title,
      openConfig,
      model: resolvedModel,
      inputRef,
      drive,
    });

    return ok({
      ...cmd,
      agentId: ag.id,
      runId,
      engine,
      model: resolvedModel,
      conflictFiles,
    });
  }

  async waitForLeaseConflictRun(runId: RunId): Promise<void> {
    const p = this.leaseConflictRunInitPromises.get(runId);
    if (p) await p;
  }

  private freezeAgentConfig(
    ag: AgentConfig,
    overrides?: {
      readonly model?: string;
      readonly permission?: PermissionPolicy;
      readonly timeouts?: { readonly idleSec?: number; readonly hardSec?: number | null };
    },
  ): Result<FrozenAgent, StudioError> {
    let resolvedNodeModel: string | undefined;
    if (overrides?.model) {
      const modRes = this.ports.compileEnv.resolveModel?.(ag.engine, overrides.model);
      if (modRes) {
        if (!modRes.ok) {
          return err(modRes.error);
        }
        resolvedNodeModel = modRes.value;
      } else {
        resolvedNodeModel = overrides.model;
      }
    }
    return ok({
      id: ag.id,
      layer: ag.layer,
      engine: ag.engine,
      model: resolvedNodeModel ?? ag.model ?? 'default',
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
            '统筹助理仅负责只读规划与拆解指派，不能作为工作流或分支节点的执行人',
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
      const ag = this.ports.compileEnv.getAgent(executor.agentRef);
      if (ag) {
        const frozenRes = this.freezeAgentConfig(ag, executor.overrides);
        if (!frozenRes.ok) return frozenRes;
        frozenAgent = frozenRes.value;
      } else if (envAgent?.status === 'valid') {
        const engine = envAgent.engine ?? 'codex';
        let model = executor.overrides?.model ?? envAgent.model ?? 'default';
        if (executor.overrides?.model) {
          const modRes = this.ports.compileEnv.resolveModel?.(engine, executor.overrides.model);
          if (modRes) {
            if (!modRes.ok) return modRes;
            model = modRes.value;
          }
        }
        frozenAgent = {
          id: asAgentId(executor.agentRef),
          layer: 'workspace',
          engine,
          model,
          permission: executor.overrides?.permission ?? envAgent.permission ?? { mode: 'read_only' },
          timeouts: {
            idleSec: executor.overrides?.timeouts?.idleSec ?? 1800,
            hardSec: executor.overrides?.timeouts?.hardSec ?? null,
          },
          personaRef: { sha256: '', size: 0, mime: 'text/plain' },
          studioAccess: [],
        };
      } else if (state.definitions.agents[executor.agentRef]) {
        frozenAgent = state.definitions.agents[executor.agentRef];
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
        binding: { leaseId: null, cwd: wsCfg?.rootPath ?? '.' },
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
    const env: CompileEnv = this.ports.compileEnv.getCompileEnv(resolvedWsId);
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
        makeError(
          'INVALID_COMMAND_PAYLOAD',
          '统筹助理仅负责只读规划与拆解指派，不能作为工作流或分支节点的执行人',
        ),
      );
    }
    const profile =
      'kind' in cmd.source && cmd.source.kind === 'document'
        ? cmd.source.document.profile
        : 'kind' in cmd.source && cmd.source.kind === 'template'
          ? ((env.templates?.[cmd.source.ref] as { readonly profile?: 'lite' | 'blueprint' } | undefined)
              ?.profile ?? 'lite')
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
      workspaces[resolvedWsId] = { leaseId: null, cwd: wsCfg?.rootPath ?? '.' };
    }
    for (const n of compiled.value.nodes) {
      if (n.workspace && !workspaces[n.workspace]) {
        const wsCfg = this.ports.compileEnv.getWorkspace(n.workspace);
        workspaces[n.workspace] = { leaseId: null, cwd: wsCfg?.rootPath ?? '.' };
      }
      if (n.executor?.kind === 'agent') {
        const ag = this.ports.compileEnv.getAgent(n.executor.agentRef);
        if (ag) {
          const frozenRes = this.freezeAgentConfig(ag, n.executor.overrides);
          if (!frozenRes.ok) return frozenRes;
          agents[ag.id] = frozenRes.value;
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
    const finalPlan =
      parentPlanId !== undefined
        ? {
            ...compiled.value,
            nodes: compiled.value.nodes.map((n) => {
              if (n.kind !== 'task') return n;
              if (effectiveExecMode === 'target_direct' || parentPlanIsolation === 'direct') {
                return n.autoMount ? { ...n, autoMount: false } : n;
              }
              const nodeWs = n.workspace ?? resolvedWsId;
              const parentPlanLease = nodeWs ? this.findActivePlanLease(parentPlanId, nodeWs) : undefined;
              if (parentPlanLease && nodeWs) {
                return { ...n, workspace: nodeWs, autoMount: true };
              }
              return n;
            }),
          }
        : compiled.value;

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
      if (cmd.permission && cmd.permission.mode !== 'read_only') {
        return err(
          makeError('PERMISSION_UNSUPPORTED', '统筹助理仅支持只读模式 (read_only)，不直接执行修改操作'),
        );
      }
      if (!this.ports.assistantPlanner?.resolveRuntimeConfig) {
        return err(makeError('AGENT_NOT_FOUND', '助理规划器尚未就绪'));
      }
      const cfgRes = await this.ports.assistantPlanner.resolveRuntimeConfig({
        workspaceId: cmd.workspaceId,
        ...(cmd.engine ? { engineOverride: cmd.engine } : {}),
        ...(cmd.model?.trim() ? { modelOverride: cmd.model.trim() } : {}),
      });
      if (!cfgRes.ok) return cfgRes;
      const cfg = cfgRes.value;
      const driver = this.ports.engines.get(cfg.engine);
      if (!driver) {
        return err(makeError('ENGINE_NOT_FOUND', `未注册执行引擎 "${cfg.engine}"`));
      }
      const status = await driver.probe();
      const caps = status?.capabilities ?? DEFAULT_EXT_CAPS;
      return ok({
        ...cmd,
        openConfig: {
          engine: cfg.engine,
          cwd: ws?.rootPath ?? '.',
          capabilities: caps,
          systemPrompt: { sha256: 'assistant-tree', size: 0, mime: 'text/markdown' },
          workspaceId: cmd.workspaceId,
          model: cfg.model,
          permission: { mode: 'read_only' },
        },
      });
    }

    const ag = this.ports.compileEnv.getAgent(cmd.agentId);
    if (!ag) {
      const envAgent = this.ports.compileEnv.getCompileEnv().agents[cmd.agentId];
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
    let engine = cmd.engine ?? ag.engine;
    let driver = this.ports.engines.get(engine);
    if (!driver) {
      return err(makeError('ENGINE_NOT_FOUND', `未注册执行引擎 "${engine}"`));
    }
    let status = await driver.probe();
    if (!cmd.engine && ag.layer === 'builtin' && status && !status.available) {
      const listed = await this.ports.engines.list(false).catch(() => []);
      const firstAvail = listed.find((e) => e.available && this.ports.engines.get(e.id));
      if (firstAvail) {
        const fallbackDriver = this.ports.engines.get(firstAvail.id);
        if (fallbackDriver) {
          engine = firstAvail.id;
          driver = fallbackDriver;
          status = await fallbackDriver.probe();
        }
      }
    }
    const caps = status?.capabilities ?? DEFAULT_EXT_CAPS;
    let permission: PermissionPolicy = cmd.permission ?? ag.permission;
    if (cmd.permission && !caps.permissionModes.includes(cmd.permission.mode)) {
      return err(
        makeError('PERMISSION_UNSUPPORTED', `引擎 "${engine}" 不支持权限模式 "${cmd.permission.mode}"`),
      );
    }
    if (!cmd.permission && !caps.permissionModes.includes(permission.mode)) {
      permission = { mode: 'read_only' };
    }
    const explicitForTarget = cmd.model?.trim()
      ? cmd.model.trim()
      : engine === ag.engine
        ? ag.rawModel
        : undefined;
    let resolvedModel: string;
    if (this.ports.compileEnv.resolveModel) {
      const res = this.ports.compileEnv.resolveModel(engine, explicitForTarget);
      if (!res.ok) {
        return err(res.error);
      }
      resolvedModel = res.value;
    } else {
      resolvedModel = explicitForTarget ?? (engine === ag.engine ? ag.model : undefined) ?? 'default';
    }
    return ok({
      ...cmd,
      openConfig: {
        engine,
        cwd: ws?.rootPath ?? '.',
        capabilities: caps,
        systemPrompt: ag.personaRef,
        workspaceId: cmd.workspaceId,
        model: resolvedModel,
        permission,
      },
    });
  }

  private async preprocessRunSend(
    state: RunState,
    cmd: Extract<AnyCommand, { type: 'run.send' }>,
  ): Promise<Result<PreprocessedRunSend, StudioError>> {
    const bytes = new TextEncoder().encode(cmd.text);
    const inputRef = await this.ports.blobStore.put(bytes, 'text/plain');

    if (state.origin.kind === 'chat' && state.origin.agentId === ASSISTANT_AGENT_ID) {
      if (!this.ports.assistantPlanner?.resolveRuntimeConfig || !this.ports.assistantPlanner.previewPrompt) {
        return err(makeError('AGENT_NOT_FOUND', '助理规划器尚未就绪'));
      }
      const wsId = state.config.workspaceId ?? state.origin.workspaceId;
      const cfgRes = await this.ports.assistantPlanner.resolveRuntimeConfig({
        ...(wsId ? { workspaceId: wsId } : {}),
        engineOverride: state.config.engine,
        ...(state.config.model ? { modelOverride: state.config.model } : {}),
      });
      if (!cfgRes.ok) return cfgRes;
      const cfg = cfgRes.value;
      const preview = this.ports.assistantPlanner.previewPrompt({
        planId: state.id,
        prompt: cmd.text,
        scope: wsId ? { kind: 'workspace', workspaceId: wsId } : { kind: 'global' },
        interactionMode: 'chat',
        cwd: state.config.cwd,
      });
      const driveSpec: Omit<TurnDriveSpec, 'runId' | 'turnId' | 'session'> = {
        agentId: ASSISTANT_AGENT_ID,
        cwd: state.config.cwd,
        engine: state.config.engine,
        model: state.config.model ?? cfg.model,
        prompt: cmd.text,
        ...(preview.systemPrompt ? { systemPrompt: preview.systemPrompt } : {}),
        ...(cmd.images ? { images: cmd.images } : {}),
        permission: { mode: 'read_only' },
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
        model: driveSpec.model,
        permission: driveSpec.permission,
        drive: driveSpec,
      });
    }

    let agentId =
      state.origin.kind === 'chat' || state.origin.kind === 'lease' ? (state.origin.agentId ?? '') : '';
    let workFrozenAgent: FrozenAgent | undefined;
    let workWorkspaceId: WorkspaceId | undefined;
    let workTurnOrigin: TurnOrigin | undefined;
    if (state.origin.kind === 'work') {
      const workState = this.getWork(state.origin.workId);
      if (workState) {
        workWorkspaceId = workState.workspaceId;
        const coworkNodeState = Object.values(workState.nodes).find(
          (n) => n.status === 'coworking' && n.runId === state.id,
        );
        const targetNodeId = coworkNodeState?.id ?? state.origin.nodeId;
        const targetNodeDef = workState.plan.nodes.find((n) => n.id === targetNodeId);
        if (targetNodeDef?.executor?.kind === 'agent') {
          agentId = targetNodeDef.executor.agentRef;
          workFrozenAgent = workState.definitions.agents[agentId];
        }
        if (coworkNodeState) {
          workTurnOrigin = {
            kind: 'work',
            workId: state.origin.workId,
            nodeId: coworkNodeState.id,
            attempt: coworkNodeState.attempt,
          };
        }
      }
    }

    const ag = agentId ? this.ports.compileEnv.getAgent(agentId) : undefined;
    const resolvedModel = state.config.model ?? workFrozenAgent?.model ?? ag?.model ?? 'default';
    const fallbackPermission = state.config.permission ??
      workFrozenAgent?.permission ??
      ag?.permission ?? { mode: 'read_only' };
    const resolvedPermission = state.config.capabilities.permissionModes.includes(fallbackPermission.mode)
      ? fallbackPermission
      : { mode: 'read_only' as const };
    let resolvedPersona = ag?.persona;
    if (resolvedPersona && this.ports.promptAssembler.expandPersona) {
      const wsId =
        state.config.workspaceId ??
        (state.origin.kind === 'chat' ? state.origin.workspaceId : workWorkspaceId);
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
      engine: state.config.engine,
      model: resolvedModel,
      prompt: cmd.text,
      ...(resolvedPersona ? { systemPrompt: resolvedPersona } : {}),
      ...(cmd.images ? { images: cmd.images } : {}),
      permission: resolvedPermission,
      timeouts: {
        idleMs: (effectiveTimeouts?.idleSec ?? 1800) * 1000,
        hardMs:
          effectiveTimeouts?.hardSec !== null && effectiveTimeouts?.hardSec !== undefined
            ? effectiveTimeouts.hardSec * 1000
            : null,
      },
      origin: state.origin,
      studioAccess: workFrozenAgent?.studioAccess ?? ag?.studioAccess ?? [],
    };
    this.pendingRunSendSpecs.set(state.id, driveSpec);
    return ok({
      ...cmd,
      inputRef,
      model: driveSpec.model,
      permission: driveSpec.permission,
      ...(workTurnOrigin ? { turnOrigin: workTurnOrigin } : {}),
      drive: driveSpec,
    });
  }

  private async executeWorkEffect(eff: WorkEffect): Promise<void> {
    switch (eff.kind) {
      case 'run_node': {
        const ac = new AbortController();
        this.abortControllers.set(eff.turnId, ac);
        const sink = this.streamHub.createSink(eff.turnId);
        const workState = this.workMailboxes.get(eff.workId)?.getState();
        const wsId = workState?.plan.nodes.find((n) => n.id === eff.nodeId)?.workspace;
        const cwd =
          (wsId ? workState?.workspaces[wsId]?.cwd : undefined) ??
          (workState ? Object.values(workState.workspaces)[0]?.cwd : undefined);
        try {
          const outcome = await this.ports.nodeRunner.execute(
            {
              workId: eff.workId,
              nodeId: eff.nodeId,
              turnId: eff.turnId,
              attempt: eff.attempt,
              input: eff.input,
              ...(cwd ? { cwd } : {}),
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
        const ag = this.ports.compileEnv.getAgent(eff.agentRef);
        const workState = this.workMailboxes.get(eff.workId)?.getState();
        const frozen = workState?.definitions.agents[eff.agentRef];
        const targetEngine = frozen?.engine ?? ag?.engine;
        const driver = targetEngine ? this.ports.engines.get(targetEngine) : undefined;
        const status = driver ? await driver.probe() : undefined;
        const nodeWsId = workState?.plan.nodes.find((n) => n.id === eff.nodeId)?.workspace;
        const wsId = nodeWsId ?? workState?.workspaceId;
        const cwd =
          (wsId ? workState?.workspaces[wsId]?.cwd : undefined) ??
          (workState ? Object.values(workState.workspaces)[0]?.cwd : undefined) ??
          '.';
        const caps = status?.capabilities ?? DEFAULT_EXT_CAPS;
        const assembled = await this.ports.promptAssembler.assemble({
          input: eff.input,
          session: eff.target.mode === 'continue' ? 'resumed' : 'new',
          systemPromptMode: caps.systemPrompt,
          ...(ag ? { agent: ag } : {}),
        });
        const model = frozen?.model ?? ag?.model ?? 'default';
        const permission = frozen?.permission ?? ag?.permission ?? { mode: 'read_only' };
        const timeouts = frozen?.timeouts ?? ag?.timeouts ?? { idleSec: 1800, hardSec: null };
        const drive: Omit<TurnDriveSpec, 'runId' | 'turnId' | 'session'> = {
          cwd,
          engine: frozen?.engine ?? ag?.engine ?? 'codex',
          model,
          prompt: assembled.prompt,
          ...(assembled.systemPrompt ? { systemPrompt: assembled.systemPrompt } : {}),
          permission,
          timeouts: {
            idleMs: timeouts.idleSec * 1000,
            hardMs: timeouts.hardSec !== null ? timeouts.hardSec * 1000 : null,
          },
          origin: { kind: 'work', workId: eff.workId, nodeId: eff.nodeId },
          studioAccess: frozen?.studioAccess ?? ag?.studioAccess ?? [],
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
            cwd,
            capabilities: caps,
            ...(frozen?.personaRef ? { systemPrompt: frozen.personaRef } : {}),
            ...(wsId ? { workspaceId: wsId } : {}),
          },
          model,
          permission,
          inputRef: assembled.inputRef,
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
        this.dispatchLockSignal({
          type: 'lock.request',
          bucket: eff.bucket,
          owner: eff.owner,
          capacity: eff.capacity,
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
          const ws = this.ports.compileEnv.getWorkspace(eff.workspaceId);
          await this.getOrCreateWorkMailbox(eff.owner.workId).enqueueSignal({
            type: 'workspace.bound',
            workspaceId: eff.workspaceId,
            leaseId: null,
            cwd: ws?.rootPath ?? '.',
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

  private async executeRunEffect(eff: RunEffect): Promise<void> {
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
        if (!spec) {
          resolveAssistantWaiter({
            kind: 'failed',
            error: makeError('INTERNAL_ERROR', `Missing drive spec for turn "${eff.turnId}"`),
          });
          return;
        }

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
        const sink = this.streamHub.createSink(eff.turnId);
        const injectedEnv = this.ports.credentials.issue({
          turnId: eff.turnId,
          runId: eff.runId,
          origin: spec.origin,
          scopes: ['read', 'config.validate', ...(spec.studioAccess as never[])],
        });

        const agentCfg = spec.agentId ? this.ports.compileEnv.getAgent(spec.agentId) : undefined;
        try {
          const outcome = await driver.runTurn(
            {
              runId: eff.runId,
              turnId: eff.turnId,
              cwd: spec.cwd,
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
                  this.pendingPermissions.set(reqId, resolve);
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

          const logRef = await this.streamHub.close(eff.turnId);
          const transcript =
            outcome.kind === 'aborted'
              ? { turnId: eff.turnId, parts: [] }
              : (outcome.transcript ?? { turnId: eff.turnId, parts: [] });
          const transcriptBytes = new TextEncoder().encode(JSON.stringify(transcript));
          const transcriptRef = await this.ports.blobStore.put(transcriptBytes, 'application/json');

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
                ...(outcome.usage ? { usage: outcome.usage } : {}),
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
                ...(outcome.usage ? { usage: outcome.usage } : {}),
              },
            });
          }
        } catch (cause) {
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
          this.ports.credentials.revoke(eff.turnId);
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
        if (eff.origin.kind === 'lease') {
          await this.handleLeaseConflictRunOutcome(eff.origin.leaseId, eff.runId, eff.outcome);
          return;
        }
        if (eff.origin.kind !== 'work') return;
        const workMb = this.getOrCreateWorkMailbox(eff.origin.workId);
        if (eff.outcome.kind === 'completed') {
          await workMb.enqueueSignal({
            type: 'node.outcome_reported',
            nodeId: eff.origin.nodeId,
            turnId: eff.turnId,
            runId: eff.runId,
            outcome: {
              kind: 'completed',
              output: {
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
            outcome: { kind: 'aborted' },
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
        this.dispatchLockSignal({
          type: 'lock.request',
          bucket: eff.bucket,
          owner: eff.owner,
          capacity: eff.capacity,
          ...(eff.reclaim !== undefined ? { reclaim: eff.reclaim } : {}),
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
            await mb.enqueueSignal({ type: 'ws_op.released', reason: 'no_ops' });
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
              ...(leaseState.targetBranch ? { targetBranch: leaseState.targetBranch } : {}),
              ...(leaseState.mount ? { mount: leaseState.mount } : {}),
            });
            await mb.enqueueSignal(
              res.ok
                ? { type: 'ws_op.synced', ok: true, mount: res.mount }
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
              reason: `release_error: ${cause instanceof Error ? cause.message : String(cause)}`,
            });
          }
        } else if (eff.op === 'verify') {
          try {
            const res = await ops.verify({ leaseId: eff.leaseId, workspaceId: eff.workspaceId });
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
                reason: `verify_error: ${error.message}`,
              });
            }
          }
        }
        return;
      }
      case 'notify_owner_bound': {
        if (eff.owner.kind === 'work') {
          const workMb = this.getOrCreateWorkMailbox(eff.owner.workId);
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
      case 'resolve_conflict': {
        const prepared = this.pendingLeaseConflictSpecs.get(eff.runId);
        this.pendingLeaseConflictSpecs.delete(eff.runId);
        if (prepared) {
          const origin: RunOrigin = {
            kind: 'lease',
            leaseId: eff.leaseId,
            agentId: eff.agentId,
          };
          const turnOrigin: TurnOrigin = {
            kind: 'lease',
            leaseId: eff.leaseId,
            agentId: eff.agentId,
          };
          const sig: Extract<RunSignal, { type: 'turn.requested' }> = {
            type: 'turn.requested',
            targetRunId: eff.runId,
            turnId: prepared.turnId,
            title: prepared.title,
            origin: turnOrigin,
            runOrigin: origin,
            open: prepared.openConfig,
            model: prepared.model,
            permission: { mode: 'auto' },
            inputRef: prepared.inputRef,
            mode: 'new',
            drive: prepared.drive,
          };
          this.pendingTurnSpecs.set(prepared.turnId, prepared.drive);
          this.pendingTurnSignals.set(prepared.turnId, sig);
          const initPromise = this.getOrCreateRunMailbox(eff.runId)
            .enqueueSignal(sig)
            .finally(() => {
              this.leaseConflictRunInitPromises.delete(eff.runId);
            });
          this.leaseConflictRunInitPromises.set(eff.runId, initPromise);
          await initPromise;
        } else {
          const fallbackInit = (async () => {
            const ag = this.ports.compileEnv.getAgent(eff.agentId);
            const leaseState = this.getLease(eff.leaseId);
            const firstRepo = leaseState?.mount?.repos[0];
            const branchName = leaseState?.branchName ?? firstRepo?.branch;
            const targetBranch =
              leaseState?.landing?.targetBranch ??
              leaseState?.targetBranch ??
              firstRepo?.targetBranch ??
              firstRepo?.baseBranch;
            const ws = this.ports.compileEnv.getWorkspace(eff.workspaceId);
            const verifyCommand = ws?.landing?.verifyCommand;
            const engine: EngineId = eff.engine ?? ag?.engine ?? 'codex';
            const driver = this.ports.engines.get(engine);
            const status = driver ? await driver.probe() : undefined;
            const caps = status?.capabilities ?? DEFAULT_EXT_CAPS;
            const model = eff.model ?? ag?.model ?? 'default';
            const fallbackPrompt = [
              `请解决 Lease ${eff.leaseId} 在 ${eff.effectiveCwd} 的合并冲突。`,
              ...(eff.conflictFiles.length > 0 ? [`冲突文件：${eff.conflictFiles.join(', ')}`] : []),
              ...(verifyCommand ? [`校验指令：${verifyCommand}`] : []),
              '请解决冲突、git add、git commit 并跑校验；严禁调用 lease.land 或自动继续合并。',
            ].join('\n');
            const inputRef = await this.ports.blobStore.put(
              new TextEncoder().encode(fallbackPrompt),
              'text/plain',
            );
            const turnId = this.ports.ids.next('turn');
            const origin: RunOrigin = { kind: 'lease', leaseId: eff.leaseId, agentId: eff.agentId };
            const turnOrigin: TurnOrigin = { kind: 'lease', leaseId: eff.leaseId, agentId: eff.agentId };
            const openConfig: RunConfig = {
              engine,
              cwd: eff.effectiveCwd,
              capabilities: caps,
              ...(ag ? { systemPrompt: ag.personaRef } : {}),
              workspaceId: eff.workspaceId,
              leaseId: eff.leaseId,
              model,
              permission: { mode: 'auto' },
            };
            const drive: Omit<TurnDriveSpec, 'runId' | 'turnId' | 'session'> = {
              agentId: eff.agentId,
              cwd: eff.effectiveCwd,
              engine,
              model,
              prompt: fallbackPrompt,
              ...(ag?.persona ? { systemPrompt: ag.persona } : {}),
              permission: { mode: 'auto' },
              timeouts: {
                idleMs: (ag?.timeouts.idleSec ?? 1800) * 1000,
                hardMs:
                  ag?.timeouts.hardSec !== null && ag?.timeouts.hardSec !== undefined
                    ? ag.timeouts.hardSec * 1000
                    : null,
              },
              origin,
              studioAccess: ag?.studioAccess ?? [],
            };
            const sig: Extract<RunSignal, { type: 'turn.requested' }> = {
              type: 'turn.requested',
              targetRunId: eff.runId,
              turnId,
              title: `解冲突: ${branchName ?? eff.leaseId}${targetBranch ? ` → ${targetBranch}` : ''}`,
              origin: turnOrigin,
              runOrigin: origin,
              open: openConfig,
              model,
              permission: { mode: 'auto' },
              inputRef,
              mode: 'new',
              drive,
            };
            this.pendingTurnSpecs.set(turnId, drive);
            this.pendingTurnSignals.set(turnId, sig);
            await this.getOrCreateRunMailbox(eff.runId).enqueueSignal(sig);
          })().finally(() => {
            this.leaseConflictRunInitPromises.delete(eff.runId);
          });
          this.leaseConflictRunInitPromises.set(eff.runId, fallbackInit);
          await fallbackInit;
        }
        return;
      }
    }
  }

  private async executePlanEffect(eff: PlanEffect): Promise<void> {
    switch (eff.kind) {
      case 'spawn_work': {
        const workId = this.ports.ids.next('work');
        const cEnv = this.ports.compileEnv.getCompileEnv(eff.workspaceId);
        const useTemplate = Boolean(eff.flowId && cEnv.templates && eff.flowId in cEnv.templates);
        const firstValidWorkerAgent = Object.values(cEnv.agents).find(
          (a) => a.status === 'valid' && (a.id as string) !== (STUDIO_GUIDE_AGENT_ID as string),
        )?.id;
        const requestedAgent = eff.agentId;
        const resolvedSpawnWsId = eff.workspaceId ?? this.ports.compileEnv.getDefaultWorkspaceId();
        const resolvedAgentId: string | undefined =
          requestedAgent &&
          requestedAgent !== ASSISTANT_AGENT_ID &&
          cEnv.agents[requestedAgent]?.status === 'valid'
            ? requestedAgent
            : firstValidWorkerAgent;
        const planState = this.planMailboxes.get(eff.planId)?.getState();
        const templateDoc = eff.flowId
          ? (cEnv.templates?.[eff.flowId] as FlowDocument | undefined)
          : undefined;
        const effectiveExecMode =
          eff.executionMode === 'target_direct'
            ? 'target_direct'
            : (templateDoc?.executionMode ?? eff.executionMode ?? 'inherit');
        const isTargetDirect = effectiveExecMode === 'target_direct' || eff.canvasIsolation === 'direct';
        if (
          !isTargetDirect &&
          resolvedSpawnWsId &&
          eff.canvasIsolation === 'parallel' &&
          planState?.settings.autoMergeToParentBranch !== false
        ) {
          await this.ensureParentPlanLeaseMounted(eff.planId, resolvedSpawnWsId);
        }
        const planLease = resolvedSpawnWsId
          ? this.findActivePlanLease(eff.planId, resolvedSpawnWsId)
          : undefined;
        const hasParentPlanBranch = Boolean(!isTargetDirect && planLease);
        const wsCfg = resolvedSpawnWsId ? this.ports.compileEnv.getWorkspace(resolvedSpawnWsId) : undefined;
        const targetBranch =
          planLease?.targetBranch ??
          planLease?.mount?.repos[0]?.targetBranch ??
          wsCfg?.worktree?.defaultBaseBranch ??
          'main';
        const planBranch = planLease?.branchName ?? planLease?.mount?.repos[0]?.branch;

        const upstreamNotes: string[] = [];
        if (planState) {
          const incomingEdges = planState.edges.filter((e) => e.to === eff.planNodeId && e.kind !== 'join');
          for (const edge of incomingEdges) {
            const pNode = planState.nodes.find((n) => n.id === edge.from);
            if (!pNode || pNode.kind === 'root') continue;
            if (pNode.deliverySummary?.trim()) {
              const clipped =
                pNode.deliverySummary.trim().length > 600
                  ? `${pNode.deliverySummary.trim().slice(0, 600)}…`
                  : pNode.deliverySummary.trim();
              upstreamNotes.push(`- 上游节点【${pNode.title}】摘要：\n${clipped}`);
            }
          }
          const mergedChildren = planState.nodes.filter(
            (n) => n.kind === 'work' && n.mergeStatus === 'merged' && n.id !== eff.planNodeId,
          );
          if (mergedChildren.length > 0) {
            upstreamNotes.push(`- 已合入规划分支的子工作：${mergedChildren.map((m) => m.title).join('、')}`);
          }
        }
        const gitContextLines: string[] = [
          '[执行环境与 Git 上下文]',
          `- 目标主线分支：${targetBranch}`,
          ...(planBranch ? [`- 所属规划分支：${planBranch}`] : []),
          isTargetDirect
            ? `- 执行模式：target_direct（直接在目标分支 ${targetBranch} 主工作区执行，非独立 worktree；请勿自行切分支或执行 lease.land）`
            : eff.canvasIsolation === 'parallel'
              ? `- 执行模式：parallel（独立子工作区，完成后由平台自动合入规划分支 ${planBranch ?? targetBranch}；勿自行修改无关公共文件或直接合回 ${targetBranch}）`
              : `- 执行模式：${eff.canvasIsolation}`,
          ...upstreamNotes,
        ];
        const planTitle = planState?.brief.title.trim();
        const contextBlock = `\n\n${gitContextLines.join('\n')}`;
        const branchTaskPrompt = planTitle
          ? `[所属规划：${planTitle}]\n任务目标（${eff.title}）：\n${eff.goal}${contextBlock}`
          : `${eff.goal}${contextBlock}`;
        const steps: LinearSource['steps'][number][] = [
          {
            kind: 'task',
            id: asNodeId('n1'),
            name: eff.title,
            executor: resolvedAgentId
              ? {
                  kind: 'agent',
                  agentRef: asAgentId(resolvedAgentId) as never,
                  prompt: { template: branchTaskPrompt },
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
          goal: branchTaskPrompt,
          source: useTemplate ? { kind: 'template', ref: eff.flowId! } : { kind: 'linear', steps },
          ...(useTemplate ? { input: { goal: branchTaskPrompt } } : {}),
        };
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
          }
          return;
        }
        this.planWorkLinks.set(workId, { planId: eff.planId, planNodeId: eff.planNodeId });
        const created = await this.dispatch(cmd);
        if (created.ok) {
          await this.dispatch({ type: 'work.start', workId });
          await this.getOrCreatePlanMailbox(eff.planId).enqueueSignal({
            type: 'work.linked_status',
            planNodeId: eff.planNodeId,
            workId,
            workStatus: this.workMailboxes.get(workId)?.getState().status ?? 'running',
          });
        }
        return;
      }

      case 'preflight_land': {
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
        let report: LandPreflightReport;
        if (this.ports.workspaceOps?.preflightLand && wsId) {
          report = await this.ports.workspaceOps.preflightLand({
            workspaceId: wsId,
            ...(planLease ? { leaseId: planLease.id } : {}),
            ...(branchName ? { branchName } : {}),
            targetBranch,
            ...(worktreePath ? { worktreePath } : {}),
          });
        } else {
          report = {
            checkedAtMs: this.ports.clock.nowMs(),
            ...(branchName ? { sourceBranch: branchName } : {}),
            targetBranch,
            ready: true,
            alreadyLanded: !planLease,
            ahead: 0,
            behind: 0,
            targetDirty: false,
          };
        }
        await mb.enqueueSignal({
          type: 'land.preflight_result',
          planNodeId: eff.planNodeId,
          report,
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
          await mb.enqueueSignal({
            type: 'land.completed',
            planNodeId: eff.planNodeId,
            targetBranch,
            note: `当前规划图无独立工作分支，改动已在目标分支 ${targetBranch} 中`,
          });
          return;
        }

        if (this.ports.workspaceOps?.preflightLand && wsId) {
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
              planNodeId: eff.planNodeId,
              errorCode: preflight.blockerCode ?? 'LANDING_BLOCKED_DIRTY',
              errorMessage: preflight.blockerMessage ?? '目标分支或当前工作区尚未满足合入条件',
              ...(preflight.conflictFiles ? { conflictFiles: preflight.conflictFiles } : {}),
              preflight,
            });
            return;
          }
          if (preflight.alreadyLanded) {
            if (eff.releaseAfter && planLease.status === 'mounted') {
              await this.dispatch({
                type: 'lease.release',
                leaseId: planLease.id,
                seenSeq: planLease.lastSeq,
                dirty: 'discard',
              });
            }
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

        const settled = new Promise<LeaseState>((resolve) => {
          this.leaseLandWaiters.set(planLease.id, resolve);
        });
        const landRes = await this.dispatch({
          type: 'lease.land',
          leaseId: planLease.id,
          seenSeq: planLease.lastSeq,
          style: eff.style ?? 'squash',
          releaseAfter: eff.releaseAfter,
          targetBranch,
        });
        if (!landRes.ok) {
          this.leaseLandWaiters.delete(planLease.id);
          await mb.enqueueSignal({
            type: 'land.failed',
            planNodeId: eff.planNodeId,
            errorCode: landRes.error.code,
            errorMessage: landRes.error.message,
          });
          return;
        }
        const finalLease = await settled;
        if (finalLease.status === 'conflict' || finalLease.status === 'blocked') {
          await mb.enqueueSignal({
            type: 'land.failed',
            planNodeId: eff.planNodeId,
            errorCode: finalLease.landing?.conflictFiles?.length ? 'LANDING_CONFLICT' : 'LANDING_BLOCKED',
            errorMessage:
              finalLease.landing?.blockedError?.message ??
              finalLease.error?.message ??
              (finalLease.landing?.conflictFiles?.length
                ? `合入 ${targetBranch} 存在冲突：${finalLease.landing.conflictFiles.join(', ')}`
                : `合入 ${targetBranch} 被阻塞`),
            ...(finalLease.landing?.conflictFiles ? { conflictFiles: finalLease.landing.conflictFiles } : {}),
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
        if (!this.ports.assistantPlanner) return;
        const mb = this.getOrCreatePlanMailbox(eff.planId);
        const state = mb.getState();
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
          id: n.id,
          kind: n.kind,
          title: n.title,
          status: n.status,
          draft: n.draft,
          ...(n.goal !== undefined ? { goal: n.goal } : {}),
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
          anchorNodeFound?.kind === 'work' && anchorNodeFound.flowId
            ? (this.ports.compileEnv.getCompileEnv().templates?.[anchorNodeFound.flowId] as
                | FlowDocument
                | undefined)
            : undefined;
        const anchorEffectiveExecMode =
          anchorNodeFound?.kind === 'work'
            ? anchorNodeFound.executionMode === 'target_direct'
              ? 'target_direct'
              : (anchorTemplateDoc?.executionMode ?? anchorNodeFound.executionMode)
            : undefined;
        const currentBranch =
          anchorEffectiveExecMode === 'target_direct' || state.canvasIsolation === 'direct'
            ? targetBranch
            : (subNodeWorkLease?.branchName ??
              subNodeWorkLease?.mount?.repos[0]?.branch ??
              planBranch ??
              targetBranch);
        const repo0 = activePlanLease?.mount?.repos[0];
        const mergedNodes = state.nodes
          .filter((n) => n.mergeStatus === 'merged')
          .map((n) => ({
            id: n.id,
            title: n.title,
            ...(n.deliverySummary ? { summary: n.deliverySummary.slice(0, 200) } : {}),
          }));
        const gitContext = {
          ...(currentBranch ? { currentBranch } : {}),
          ...(planBranch ? { planBranch } : {}),
          ...(targetBranch ? { targetBranch } : {}),
          ...(anchorEffectiveExecMode ? { executionMode: anchorEffectiveExecMode } : {}),
          ...(repo0?.ahead !== undefined ? { ahead: repo0.ahead } : {}),
          ...(repo0?.behind !== undefined ? { behind: repo0.behind } : {}),
          ...(mergedNodes.length > 0 ? { mergedNodes } : {}),
        };
        const effectiveTurnCwd =
          subNodeWorkLease?.mount?.effectiveCwd ??
          (isScopedSubNode && anchorNodeFound?.kind === 'work' && anchorEffectiveExecMode !== 'target_direct'
            ? activePlanLease?.mount?.effectiveCwd
            : undefined) ??
          scopedCwd;
        const targetAssistantRunId = makeAssistantNodeRunId(eff.planId, eff.anchorNodeId, rootNodeId);
        const existingAssistantRun = this.getOrCreateRunMailbox(targetAssistantRunId).getState();
        const isContinuation = existingAssistantRun.lastSeq > 0 && Boolean(existingAssistantRun.sessionId);
        const ac = new AbortController();
        this.assistantPlannerAbortControllers.get(targetAssistantRunId)?.abort();
        this.assistantPlannerAbortControllers.set(targetAssistantRunId, ac);
        let res: Awaited<ReturnType<NonNullable<typeof this.ports.assistantPlanner>['propose']>>;
        try {
          res = await this.ports.assistantPlanner.propose(
            {
              planId: eff.planId,
              prompt: eff.prompt,
              scope: state.scope,
              interactionMode: isScopedSubNode ? 'plan_node' : 'plan_root',
              ...(rootNodeId ? { rootNodeId } : {}),
              sessionKey: targetAssistantRunId,
              isContinuation,
              workTypeId: state.workTypeId,
              settings: state.settings,
              leaseMounted,
              brief: state.brief,
              hasTimeline: state.timeline.length > 0,
              hasDraftNodes: state.nodes.some((n) => n.draft),
              hasWaitNodes: state.nodes.some((n) => n.kind === 'wait' && n.waitArm.status !== 'fed'),
              nodesSummary,
              ...(eff.images && eff.images.length > 0 ? { images: eff.images } : {}),
              ...(anchorNode ? { anchorNode } : {}),
              gitContext,
              ...(effectiveTurnCwd ? { cwd: effectiveTurnCwd } : {}),
              branchAssist: state.branchAssist,
              joinAssist: state.joinAssist,
              topologyEditAssist: state.settings.topologyEditAssist ?? 'off',
              summarySnapshot: {
                brief: state.brief as unknown as never,
                nodeCount: state.nodes.length,
                workTypeId: state.workTypeId,
                settings: state.settings as unknown as never,
                canvasIsolation: state.canvasIsolation,
                leaseMounted,
                ...(anchorNode ? { anchorNode } : {}),
              },
              executeFormalTurn: (spec, sig) =>
                this.executeAssistantOrchestratorTurn(eff.planId, spec, sig, eff.anchorNodeId, rootNodeId),
            },
            ac.signal,
          );
        } finally {
          if (this.assistantPlannerAbortControllers.get(targetAssistantRunId) === ac) {
            this.assistantPlannerAbortControllers.delete(targetAssistantRunId);
          }
        }
        if (res.ok && !ac.signal.aborted) {
          await mb.enqueueSignal({
            type: 'planner.proposed',
            proposal: res.value,
            ...(eff.anchorNodeId ? { anchorNodeId: eff.anchorNodeId } : {}),
          });
        }
        return;
      }

      case 'reset_assistant_session': {
        const targetRunId = makeAssistantNodeRunId(eff.planId, eff.anchorNodeId, eff.rootNodeId);
        const inflightAc = this.assistantPlannerAbortControllers.get(targetRunId);
        if (inflightAc) {
          this.assistantPlannerAbortControllers.delete(targetRunId);
          inflightAc.abort();
        }
        if (this.getRun(targetRunId)) {
          await this.deleteRun(targetRunId);
        } else {
          this.runMailboxes.delete(targetRunId);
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
    const runId = makeAssistantNodeRunId(planId, anchorNodeId, rootNodeId);
    const turnId = this.ports.ids.next('turn');
    const runMb = this.getOrCreateRunMailbox(runId);
    const existing = runMb.getState();
    const driver = this.ports.engines.get(spec.engine);
    const status = driver ? await driver.probe() : undefined;
    const caps = status?.capabilities ?? DEFAULT_EXT_CAPS;
    const displayInput = spec.displayPrompt ?? spec.prompt;
    const inputRef = await this.ports.blobStore.put(new TextEncoder().encode(displayInput), 'text/plain');
    const origin = { kind: 'assistant' as const, planId, agentId: asAgentId('orchestrator') };

    const drive: Omit<TurnDriveSpec, 'runId' | 'turnId' | 'session'> = {
      cwd: spec.cwd,
      engine: spec.engine,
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
        cwd: spec.cwd,
        capabilities: caps,
      },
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

    const onAbort = () => {
      this.abortControllers.get(turnId)?.abort();
    };
    signal.addEventListener('abort', onAbort, { once: true });

    try {
      await runMb.enqueueSignal(sig);
      return await outcomePromise;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  private async createHandoffDraftWork(
    runState: RunState,
    draftWorkId: WorkId,
    note?: string,
  ): Promise<void> {
    const lastTurn = runState.turns[runState.turns.length - 1];
    const summary = lastTurn?.summary ?? '';
    const goal = note ? `${note}\n\n${summary}`.trim() : summary || runState.title;
    const wsId = runState.origin.kind === 'chat' ? runState.origin.workspaceId : undefined;
    const cEnv = this.ports.compileEnv.getCompileEnv(wsId);
    const firstValidAgent = Object.values(cEnv.agents).find((a) => a.status === 'valid')?.id;
    await this.dispatch({
      type: 'work.create',
      workId: draftWorkId,
      title: `Handoff: ${runState.title}`,
      goal,
      source: {
        kind: 'linear',
        steps: [
          {
            kind: 'task',
            id: asNodeId('follow_up'),
            name: 'Follow Up',
            executor: firstValidAgent
              ? { kind: 'agent', agentRef: asAgentId(firstValidAgent) as never, prompt: { template: goal } }
              : { kind: 'simulated' },
            ...(wsId ? { workspace: wsId } : {}),
          },
          { kind: 'gate', id: asNodeId('review'), name: 'Review' },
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

  private syncLinkedPlanFromLease(leaseAfter: LeaseState, envs: readonly AnyEnvelope[]): void {
    if (leaseAfter.owner.kind !== 'work' || !leaseAfter.targetBranchLocked) return;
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

    if (envs.some((e) => e.type === 'lease.conflict_resolve_started')) {
      void planMb.enqueueSignal({
        type: 'work.merge_status',
        planNodeId: link.planNodeId,
        workId,
        mergeStatus: 'resolving',
        ...(leaseAfter.landing?.conflictFiles
          ? { mergeConflictFiles: leaseAfter.landing.conflictFiles }
          : {}),
        mergeResolveRunId: leaseAfter.conflictResolveRunId ?? null,
        mergeErrorSummary: null,
        ...(targetBranch ? { targetBranch } : {}),
      });
      return;
    }

    if (envs.some((e) => e.type === 'lease.conflict_resolved')) {
      void planMb.enqueueSignal({
        type: 'work.merge_status',
        planNodeId: link.planNodeId,
        workId,
        mergeStatus: 'resolved',
        mergeConflictFiles: [],
        mergeResolveRunId: leaseAfter.conflictResolveRunId ?? null,
        mergeErrorSummary: null,
        ...(targetBranch ? { targetBranch } : {}),
      });
      return;
    }

    if (envs.some((e) => e.type === 'lease.conflict_resolve_failed')) {
      void planMb.enqueueSignal({
        type: 'work.merge_status',
        planNodeId: link.planNodeId,
        workId,
        mergeStatus: 'conflict',
        ...(leaseAfter.landing?.conflictFiles
          ? { mergeConflictFiles: leaseAfter.landing.conflictFiles }
          : {}),
        mergeResolveRunId: leaseAfter.conflictResolveRunId ?? null,
        mergeErrorSummary: leaseAfter.conflictResolveError ?? 'AI 解冲突失败',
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

    if (envs.some((e) => e.type === 'landing.aborted')) {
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

  private async handleLeaseConflictRunOutcome(
    leaseId: LeaseId,
    runId: RunId,
    outcome:
      | { readonly kind: 'completed'; readonly finalText: string }
      | { readonly kind: 'failed'; readonly error: StudioError }
      | { readonly kind: 'aborted' },
  ): Promise<void> {
    const leaseMb = this.leaseMailboxes.get(leaseId);
    if (!leaseMb) return;
    const leaseState = leaseMb.getState();
    if (leaseState.status !== 'conflict' || leaseState.conflictResolveRunId !== runId) {
      return;
    }

    if (outcome.kind === 'failed') {
      await leaseMb.enqueueSignal({
        type: 'conflict_resolve.finished',
        runId,
        ok: false,
        error: outcome.error.message || '解冲突智能体执行失败',
      });
      return;
    }

    if (outcome.kind === 'aborted') {
      await leaseMb.enqueueSignal({
        type: 'conflict_resolve.finished',
        runId,
        ok: false,
        error: '解冲突已中止',
      });
      return;
    }

    const effectiveCwd = leaseState.mount?.effectiveCwd;
    if (!effectiveCwd) {
      await leaseMb.enqueueSignal({
        type: 'conflict_resolve.finished',
        runId,
        ok: false,
        error: '缺少有效的 Worktree 工作目录，无法校验解冲突结果',
      });
      return;
    }

    const ws = this.ports.compileEnv.getWorkspace(leaseState.workspaceId);
    const verifyCommand = ws?.landing?.verifyCommand;

    try {
      const resolver = this.ports.leaseConflictResolver;
      if (resolver?.verifyConflictResolved) {
        const verified = await resolver.verifyConflictResolved({
          effectiveCwd,
          ...(verifyCommand ? { verifyCommand } : {}),
        });
        if (!verified.ok) {
          await leaseMb.enqueueSignal({
            type: 'conflict_resolve.finished',
            runId,
            ok: false,
            ...(verified.conflictFiles ? { conflictFiles: verified.conflictFiles } : {}),
            error: verified.error,
          });
          return;
        }
      } else if (resolver) {
        const remaining = await resolver.inspectConflicts({ effectiveCwd });
        if (remaining.length > 0) {
          await leaseMb.enqueueSignal({
            type: 'conflict_resolve.finished',
            runId,
            ok: false,
            conflictFiles: remaining,
            error: `仍有 ${remaining.length} 个文件未解决冲突`,
          });
          return;
        }
      }

      await leaseMb.enqueueSignal({
        type: 'conflict_resolve.finished',
        runId,
        ok: true,
      });
    } catch (cause) {
      await leaseMb.enqueueSignal({
        type: 'conflict_resolve.finished',
        runId,
        ok: false,
        error: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  private maybeEnqueueAutoMergeToParentBranch(planId: PlanId, planNodeId: PlanNodeId, workId: WorkId): void {
    const planState = this.planMailboxes.get(planId)?.getState();
    if (!planState || planState.lastSeq === 0) return;
    if (planState.settings.autoMergeToParentBranch === false) return;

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

    const prev = this.planMergeQueues.get(planId) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(async () => {
        try {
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

          const settled = new Promise<LeaseState>((resolve) => {
            this.leaseLandWaiters.set(workLease.id, resolve);
          });

          const landRes = await this.dispatch({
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
          if (finalLease.status === 'conflict' || finalLease.status === 'blocked') {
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
      });
    this.planMergeQueues.set(planId, next);
  }

  private canAutoMergeWorkToParentBranch(planId: PlanId, workId: WorkId): boolean {
    const planState = this.planMailboxes.get(planId)?.getState();
    if (!planState || planState.lastSeq === 0) return false;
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
        deliverySummary = ns.output.summary;
      }
    }
    const willAutoMerge =
      ws.status === 'completed' && this.canAutoMergeWorkToParentBranch(link.planId, ws.id);
    void this.getOrCreatePlanMailbox(link.planId).enqueueSignal({
      type: 'work.linked_status',
      planNodeId: link.planNodeId,
      workId: ws.id,
      workStatus: ws.status,
      workTimingActive: ws.timing ? ws.timing.activeSegmentStartedAtMs !== null : true,
      stepProgress: progress.text,
      ...(deliverySummary !== undefined ? { deliverySummary } : {}),
      ...(willAutoMerge ? { mergeStatus: 'queued' } : {}),
    });
    if (ws.status === 'completed') {
      this.maybeEnqueueAutoMergeToParentBranch(link.planId, link.planNodeId, ws.id);
    }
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
    this.lockState = next;
    for (const fn of this.lockListeners) fn(this.lockState);

    for (const eff of effects) {
      if (eff.kind === 'notify_lock_granted') {
        if (eff.owner.kind === 'work') {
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

  async recoverAll(): Promise<void> {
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
          if (st.status !== 'completed' && st.status !== 'cancelled') {
            await mb.enqueueSignalFront({ type: 'host.recovered' });
          }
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
              void this.executeLeaseEffect(eff);
            }
          }
        } else if (parsed.kind === 'plan') {
          const mb = this.getOrCreatePlanMailbox(parsed.id as PlanId);
          let st = planDecider.initial;
          for (const ev of events) st = planDecider.evolve(st, ev as never);
          mb.setState(st);
          for (const n of st.nodes) {
            if (n.kind === 'work' && n.workId) {
              this.planWorkLinks.set(n.workId, { planId: st.id, planNodeId: n.id });
            }
          }
          if (st.status !== 'done' && st.status !== 'cancelled') {
            await mb.enqueueSignalFront({ type: 'host.recovered' });
            const rehydrateEffects = planDecider.rehydrate?.(mb.getState()) ?? [];
            for (const eff of rehydrateEffects) {
              void this.executePlanEffect(eff);
            }
          }
        }
      }
    }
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
      if (st.lastSeq > 0) out.push(this.toWorkSummary(st));
    }
    return out.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }

  async deleteWork(workId: WorkId): Promise<CommandResult<void>> {
    const mb = this.workMailboxes.get(workId);
    const st = mb?.getState();
    if (!mb || !st || st.lastSeq === 0) {
      return err(makeError('WORK_NOT_FOUND', `Work "${workId}" not found`));
    }
    const link = this.planWorkLinks.get(workId);
    if (link && this.getPlan(link.planId)) {
      return err(
        makeError('INVALID_STATE_TRANSITION', '该轻度流隶属于工作规划图，请通过所属规划图管理或删除'),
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
            '该轻度流仍有未合并或未丢弃的工作分支，请先合并或丢弃后再删除',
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
      if (st.lastSeq > 0) out.push(this.toRunSummary(st));
    }
    return out.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }

  async deleteRun(runId: RunId): Promise<CommandResult<void>> {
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

  getPlan(planId: PlanId): PlanState | undefined {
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

  async deletePlan(planId: PlanId): Promise<CommandResult<void>> {
    const mb = this.planMailboxes.get(planId);
    const st = mb?.getState();
    if (!mb || !st || st.lastSeq === 0) {
      return err(makeError('PLAN_NOT_FOUND', `Plan "${planId}" not found`));
    }
    for (const lmb of this.leaseMailboxes.values()) {
      const lst = lmb.getState();
      if (
        lst.lastSeq > 0 &&
        lst.status !== 'released' &&
        ((lst.owner.kind === 'work' && st.workIds.includes(lst.owner.workId)) ||
          (lst.owner.kind === 'plan' && lst.owner.planId === planId))
      ) {
        return err(
          makeError(
            'ISOLATION_SWITCH_BLOCKED',
            '该工作规划图仍有未合并或未丢弃的工作分支，请先合并或丢弃后再删除',
          ),
        );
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
    const assistantRunIdsToDelete = new Set<RunId>([asRunId(`assistant_${planId}`)]);
    for (const node of st.nodes) {
      assistantRunIdsToDelete.add(makeAssistantNodeRunId(planId, node.id));
    }
    for (const rId of this.runMailboxes.keys()) {
      if (rId.startsWith(`assistant_${planId}_`)) {
        assistantRunIdsToDelete.add(rId);
      }
    }
    for (const rId of assistantRunIdsToDelete) {
      await this.deleteRun(rId);
    }
    await this.ports.eventStore.deleteStream?.(makeStreamId('plan', planId));
    this.planMailboxes.delete(planId);
    this.notifyList('plans', 'remove', [{ id: planId }]);
    this.notifyInbox();
    return ok(undefined);
  }

  getInbox(): readonly InboxItem[] {
    const items: InboxItem[] = [];
    for (const mb of this.workMailboxes.values()) {
      const ws = mb.getState();
      if (ws.lastSeq === 0) continue;
      for (const ns of Object.values(ws.nodes)) {
        if (ns.status === 'awaiting') {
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
      if (rs.lastSeq === 0 || !rs.pendingPermission) continue;
      items.push({
        kind: 'permission',
        id: `perm:${rs.id}:${rs.pendingPermission.requestId}`,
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
        } else if (n.kind === 'land' && n.status === 'awaiting_approval') {
          items.push({
            kind: 'wait',
            id: `land:${cs.id}:${n.id}`,
            planId: cs.id,
            planNodeId: n.id,
            label: `[合入主线] ${n.title}`,
            reason: n.preflight?.blockerMessage ?? `等待人工确认合入 ${n.targetBranch ?? 'main'}`,
            createdAtMs: cs.updatedAtMs,
          });
        }
      }
    }
    return items.sort((a, b) => b.createdAtMs - a.createdAtMs);
  }

  getLocks(): LockSnapshot {
    return this.lockState;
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

    void this.ports.eventStore.read(streamId, opts.afterSeq).then((hist) => {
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
    this.lockListeners.add(listener);
    listener(this.lockState);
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

  private collectRunsForPlan(cs: PlanState): readonly RunState[] {
    const workIds = new Set<WorkId>(cs.workIds);
    const directRunIds = new Set<RunId>();
    for (const n of cs.nodes) {
      if (n.kind === 'work' && n.workId) workIds.add(n.workId);
      if (n.kind === 'join' && n.integrateWorkId) workIds.add(n.integrateWorkId);
      if (n.kind === 'run' && n.runId) directRunIds.add(n.runId);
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
        (st.origin.kind === 'assistant' && st.origin.planId === cs.id) ||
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

  private toWorkSummary(ws: WorkState): WorkSummary {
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
    const planId = this.planWorkLinks.get(ws.id)?.planId;
    const timing = ws.timing ?? initialActiveTiming();
    const activeDurationMs = resolveActiveTimingMs(timing, this.ports.clock.nowMs());
    const usage = aggregateTurnsTokenUsage(this.collectRunsForWork(ws.id).flatMap((r) => r.turns));
    return {
      id: ws.id,
      title: ws.title,
      status: ws.status,
      ...(workspaceId !== undefined ? { workspaceId } : {}),
      ...(planId !== undefined ? { planId } : {}),
      flowProfile: ws.plan.profile,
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
    return {
      id: rs.id,
      title: rs.title,
      ...(rs.pinned !== undefined ? { pinned: rs.pinned } : {}),
      ...(rs.pinnedAtMs !== undefined ? { pinnedAtMs: rs.pinnedAtMs } : {}),
      ...(rs.tags !== undefined ? { tags: rs.tags } : {}),
      origin: rs.origin,
      status: rs.status,
      engine: rs.config.engine,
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
    const blockedError = ls.landing?.blockedError ?? (ls.status === 'blocked' ? ls.error : undefined);
    return {
      id: ls.id,
      owner: ls.owner,
      workspaceId: ls.workspaceId,
      strategy: ls.strategy,
      status: ls.status,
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
    const pendingAttentionCount = cs.nodes.filter(
      (n) =>
        n.draft ||
        (n.kind === 'wait' && n.status === 'waiting') ||
        n.status === 'awaiting_approval' ||
        n.pendingProposal !== undefined,
    ).length;
    const timing = cs.timing ?? initialActiveTiming();
    const activeDurationMs = resolveActiveTimingMs(timing, this.ports.clock.nowMs());
    const usage = aggregateTurnsTokenUsage(this.collectRunsForPlan(cs).flatMap((r) => r.turns));
    return {
      id: cs.id,
      title: cs.brief.title,
      status: cs.status,
      ...(workspaceId !== undefined ? { workspaceId } : {}),
      workTypeId: cs.workTypeId,
      canvasIsolation: cs.canvasIsolation,
      nodeCount: cs.nodes.length,
      draftCount: cs.nodes.filter((n) => n.draft).length,
      pendingAttentionCount,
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
    return w ? ok(w) : err(makeError('WORK_NOT_FOUND', `Work "${workId}" not found`));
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

  async getPlan(planId: PlanId): Promise<CommandResult<PlanState>> {
    const c = this.host.getPlan(planId);
    return c ? ok(c) : err(makeError('PLAN_NOT_FOUND', `Plan "${planId}" not found`));
  }

  async listPlans(): Promise<CommandResult<readonly PlanSummary[]>> {
    return ok(this.host.listPlans());
  }

  deletePlan(planId: PlanId): Promise<CommandResult<void>> {
    return this.host.deletePlan(planId);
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
}
