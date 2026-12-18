import type {
  AnyEnvelope,
  DecisionChainItem,
  DiffFileResult,
  DiffQuery,
  DiffSummaryResult,
  LeaseState,
  Result,
  ReviewInfoBlock,
  StudioError,
  WorkState,
  WorkspaceId,
} from '@nan-studio/protocol';
import { err, makeError, projectDecisionChain } from '@nan-studio/protocol';
import type { DefaultWorkspaceOps } from '../workspace/ops.js';

export class ReviewService {
  constructor(private readonly workspaceOps: DefaultWorkspaceOps) {}

  resolveWorkDiffQuery(opts: {
    readonly work: WorkState;
    readonly lease?: LeaseState;
    readonly workspaceId?: WorkspaceId;
    readonly nodeId?: string;
    readonly vs?: 'worktree' | 'targetBranch';
  }): Result<DiffQuery, StudioError> {
    const wsId = opts.workspaceId ?? (Object.keys(opts.work.workspaces)[0] as WorkspaceId | undefined);
    if (!wsId) {
      return err(makeError('DIFF_BASE_UNKNOWN', 'Work has no bound workspace'));
    }

    if (opts.lease?.mount) {
      const mountRepo = opts.lease.mount.repos[0];
      if (!mountRepo?.baseCommit) {
        return err(makeError('DIFF_BASE_UNKNOWN', 'Lease mount has no baseCommit'));
      }
      return {
        ok: true,
        value: {
          workspaceId: wsId,
          left: { kind: 'commit', sha: mountRepo.baseCommit },
          right: { kind: 'worktree', cwd: opts.lease.mount.effectiveCwd },
        },
      };
    }

    const binding = opts.work.workspaces[wsId];
    if (!binding) {
      return err(makeError('DIFF_BASE_UNKNOWN', `Workspace "${wsId}" not bound to work`));
    }

    return {
      ok: true,
      value: {
        workspaceId: wsId,
        left: { kind: 'commit', sha: 'HEAD' },
        right: { kind: 'worktree', cwd: binding.cwd },
      },
    };
  }

  resolveLeaseDiffQuery(lease: LeaseState): Result<DiffQuery, StudioError> {
    const repo = lease.mount?.repos[0];
    if (!lease.mount || !repo?.baseCommit) {
      return err(makeError('DIFF_BASE_UNKNOWN', 'Lease mount has no baseCommit'));
    }
    return {
      ok: true,
      value: {
        workspaceId: lease.workspaceId,
        left: { kind: 'commit', sha: repo.baseCommit },
        right: { kind: 'worktree', cwd: lease.mount.effectiveCwd },
      },
    };
  }

  private async resolveLeaseDiffQueryAsync(
    lease: LeaseState,
    relPath?: string,
  ): Promise<
    Result<
      {
        readonly query: DiffQuery;
        readonly leftLabel: string;
        readonly rightLabel: string;
      },
      StudioError
    >
  > {
    const repo =
      (relPath ? lease.mount?.repos.find((r) => r.relPath === relPath) : undefined) ?? lease.mount?.repos[0];
    if (!lease.mount || !repo?.baseCommit) {
      return err(makeError('DIFF_BASE_UNKNOWN', 'Lease mount has no baseCommit'));
    }
    const targetBranch = lease.targetBranch ?? repo.targetBranch ?? repo.baseBranch;
    const branchName = lease.branchName ?? repo.branch;
    const leftSha = await this.workspaceOps.resolveBranchDiffBase({
      workspaceId: lease.workspaceId,
      worktreeCwd: lease.mount.effectiveCwd,
      ...(targetBranch ? { targetBranch } : {}),
      fallbackCommit: repo.baseCommit,
      ...(relPath ? { relPath } : {}),
    });
    return {
      ok: true,
      value: {
        query: {
          workspaceId: lease.workspaceId,
          left: { kind: 'commit', sha: leftSha },
          right: { kind: 'worktree', cwd: lease.mount.effectiveCwd },
        },
        leftLabel: targetBranch ?? repo.baseCommit.slice(0, 8),
        rightLabel: branchName ?? 'worktree',
      },
    };
  }

  async getWorkDiffSummary(opts: {
    readonly work: WorkState;
    readonly lease?: LeaseState;
    readonly relPath?: string;
  }): Promise<Result<DiffSummaryResult, StudioError>> {
    if (opts.lease?.mount) {
      return this.getLeaseDiffSummary(opts.lease, opts.relPath);
    }
    const q = this.resolveWorkDiffQuery(opts);
    if (!q.ok) return q;
    return this.workspaceOps.diffSummary(q.value, opts.relPath);
  }

  async getWorkDiffFile(opts: {
    readonly work: WorkState;
    readonly path: string;
    readonly lease?: LeaseState;
    readonly relPath?: string;
  }): Promise<Result<DiffFileResult, StudioError>> {
    if (opts.lease?.mount) {
      return this.getLeaseDiffFile(opts.lease, opts.path, opts.relPath);
    }
    const q = this.resolveWorkDiffQuery(opts);
    if (!q.ok) return q;
    return this.workspaceOps.diffFile(q.value, opts.path, opts.relPath);
  }

  async getLeaseDiffSummary(
    lease: LeaseState,
    relPath?: string,
  ): Promise<Result<DiffSummaryResult, StudioError>> {
    const resolved = await this.resolveLeaseDiffQueryAsync(lease, relPath);
    if (!resolved.ok) return resolved;
    const res = await this.workspaceOps.diffSummary(resolved.value.query, relPath);
    if (!res.ok) return res;
    return {
      ok: true,
      value: {
        ...res.value,
        leftLabel: resolved.value.leftLabel,
        rightLabel: resolved.value.rightLabel,
      },
    };
  }

  async getLeaseDiffFile(
    lease: LeaseState,
    path: string,
    relPath?: string,
  ): Promise<Result<DiffFileResult, StudioError>> {
    const resolved = await this.resolveLeaseDiffQueryAsync(lease, relPath);
    if (!resolved.ok) return resolved;
    return this.workspaceOps.diffFile(resolved.value.query, path, relPath);
  }

  getDecisionChain(events: readonly AnyEnvelope[]): readonly DecisionChainItem[] {
    return projectDecisionChain(events);
  }

  buildGateInfoBlocks(work: WorkState, gateNodeId: string): readonly ReviewInfoBlock[] {
    const blocks: ReviewInfoBlock[] = [];
    const idx = work.plan.nodes.findIndex((n) => n.id === gateNodeId);
    const limit = idx >= 0 ? idx : work.plan.nodes.length;
    for (let i = limit - 1; i >= 0; i--) {
      const nDef = work.plan.nodes[i];
      if (nDef?.kind !== 'task') continue;
      const ns = work.nodes[nDef.id];
      if (ns?.status === 'completed' && ns.output) {
        if (ns.output.summary) {
          blocks.push({
            kind: 'markdown',
            title: `${nDef.name} Summary`,
            body: ns.output.summary,
          });
        }
        for (const art of ns.output.artifacts ?? []) {
          blocks.push({
            kind: 'blob',
            title: `Artifact (${art.mime})`,
            ref: art,
            mime: art.mime,
          });
        }
        break;
      }
    }
    return blocks;
  }
}
