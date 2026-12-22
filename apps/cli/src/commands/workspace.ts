import { existsSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { RemoteStudioClient } from '@nan-studio/client';
import type {
  IsolationStrategy,
  LandingMode,
  LandingStyle,
  LeaseId,
  Result,
  StudioError,
  WorkspaceConfig,
  WorkspaceTopology,
} from '@nan-studio/protocol';
import { asLeaseId, asRunId, asWorkId, asWorkspaceId, err, makeError, ok } from '@nan-studio/protocol';
import { ensureWorkspaceNsDir } from '@nan-studio/runtime';
import { boolFlag, numFlag, type ParsedArgs, strFlag } from '../args.js';
import { connectClient, type ResolvedTarget } from '../connect.js';
import { emitResult } from '../output.js';

export interface RegisterWorkspaceResult {
  readonly workspace: WorkspaceConfig;
  readonly topology: WorkspaceTopology;
  readonly created: boolean;
  readonly warning?: string;
  readonly nsDirPath?: string;
}

export async function registerWorkspaceEntry(
  client: RemoteStudioClient,
  opts: {
    readonly workspaceId: string;
    readonly path: string;
    readonly title?: string;
    readonly isolation?: IsolationStrategy;
    readonly configMode?: 'repo' | 'external';
    readonly landingMode?: LandingMode;
    readonly landingStyle?: LandingStyle;
    readonly verifyCommand?: string;
  },
): Promise<Result<RegisterWorkspaceResult, StudioError>> {
  const rootPath = resolve(opts.path);
  if (!existsSync(rootPath)) {
    return err(makeError('WORKSPACE_INVALID', `工作区路径不存在：${rootPath}`));
  }
  const hasGit = existsSync(join(rootPath, '.git'));
  let warning: string | undefined;
  let isolation = opts.isolation;
  if (!isolation) {
    if (hasGit) {
      isolation = 'worktree';
    } else {
      isolation = 'serial';
      warning = `目录 ${rootPath} 非 Git 仓库（non_git），已降级为 serial 串行模式（执行 git init 后可启用 worktree）。`;
    }
  } else if (isolation === 'worktree' && !hasGit) {
    warning = `所选路径 ${rootPath} 非 Git 仓库，无法使用 worktree 隔离，拓扑将显示为 non_git。`;
  }

  const nsInit = ensureWorkspaceNsDir(rootPath);

  const snap = await client.getConfigSnapshot();
  if (!snap.ok) return snap;

  const wsId = asWorkspaceId(opts.workspaceId);
  const existingIdx = snap.value.workspaces.findIndex((w) => w.id === wsId);
  const hasLanding =
    opts.landingMode !== undefined || opts.landingStyle !== undefined || opts.verifyCommand !== undefined;
  const entry: WorkspaceConfig = {
    id: wsId,
    title: opts.title ?? (basename(rootPath) || opts.workspaceId),
    rootPath,
    configMode: opts.configMode ?? 'repo',
    isolation,
    worktree: {
      carry: 'none',
      branchPrefix: 'nan/',
    },
    ...(hasLanding
      ? {
          landing: {
            mode: opts.landingMode ?? 'merge_local',
            style: opts.landingStyle ?? 'squash',
            ...(opts.verifyCommand ? { verifyCommand: opts.verifyCommand } : {}),
          },
        }
      : {}),
  };

  const next =
    existingIdx >= 0
      ? snap.value.workspaces.map((w, i) => (i === existingIdx ? entry : w))
      : [...snap.value.workspaces, entry];
  const activeWorkspaceId = snap.value.activeWorkspaceId ?? wsId;

  const putRes = await client.putConfig(
    'workspaces',
    'workspaces',
    JSON.stringify({ schemaVersion: 1, activeWorkspaceId, workspaces: next }, null, 2),
    snap.value.workspacesEtag,
  );
  if (!putRes.ok) return putRes;

  const topoRes = await client.getWorkspaceTopology(wsId);
  if (!topoRes.ok) return topoRes;

  return ok({
    workspace: entry,
    topology: topoRes.value,
    created: existingIdx < 0,
    ...(warning ? { warning } : {}),
    nsDirPath: nsInit.nsDirPath,
  });
}

export async function runWorkspaceCommand(
  args: ParsedArgs,
  action: string | undefined,
  target: ResolvedTarget,
  json: boolean,
): Promise<number> {
  const conn = await connectClient(target);
  if (!conn.ok) return emitResult('workspace', conn, json);
  const client = conn.value;

  try {
    if (action === 'list') {
      const snap = await client.getConfigSnapshot();
      return emitResult('workspace.list', snap, json, (s) => {
        if (s.workspaces.length === 0) return '尚未配置工作区（请运行 nan workspace init <目录>）';
        return s.workspaces
          .map((w) => {
            const cur = s.activeWorkspaceId === w.id ? '*' : ' ';
            const nsOk = s.workspaceNsReady?.[w.id] ? '.ns就绪' : '未建.ns';
            return `${cur} ${w.id}\t${w.title}\t${w.isolation}\t${nsOk}\t${w.rootPath}`;
          })
          .join('\n');
      });
    }

    if (action === 'init') {
      const pathFlag = strFlag(args, 'path') ?? args.positionals[2];
      if (!pathFlag) {
        return emitResult(
          'workspace.init',
          err(
            makeError(
              'INVALID_COMMAND_PAYLOAD',
              '用法: nan workspace init <目录路径> [--id <id>] [--title <名称>] [--isolation worktree|serial|direct|shadow]',
            ),
          ),
          json,
        );
      }
      const idFlag = strFlag(args, 'id');
      const titleFlag = strFlag(args, 'title');
      const isoRaw = strFlag(args, 'isolation');
      const isolation: IsolationStrategy | undefined =
        isoRaw === 'direct' || isoRaw === 'serial' || isoRaw === 'worktree' || isoRaw === 'shadow'
          ? isoRaw
          : undefined;
      if (isoRaw && !isolation) {
        return emitResult(
          'workspace.init',
          err(makeError('INVALID_COMMAND_PAYLOAD', `不支持的隔离策略 "${isoRaw}"`)),
          json,
        );
      }
      const res = await client.registerWorkspace({
        rootPath: resolve(pathFlag),
        ...(idFlag ? { id: idFlag } : {}),
        ...(titleFlag ? { title: titleFlag } : {}),
        ...(isolation ? { isolation } : {}),
        setCurrent: true,
      });
      return emitResult('workspace.init', res, json, (v) => {
        const lines = [
          `已${v.created ? '初始化' : '更新'}工作区 ${v.workspace.id}（${v.workspace.title}）`,
          `目录: ${v.workspace.rootPath}`,
          `.ns 配置目录: ${v.nsDirPath}`,
          `拓扑: ${v.topology.kind} · 隔离策略: ${v.workspace.isolation}`,
        ];
        if (v.warning) lines.push(`提示: ${v.warning}`);
        return lines.join('\n');
      });
    }

    if (action === 'use') {
      const wsId = args.positionals[2];
      if (!wsId) {
        return emitResult(
          'workspace.use',
          err(makeError('INVALID_COMMAND_PAYLOAD', '用法: nan workspace use <workspaceId>')),
          json,
        );
      }
      return emitResult(
        'workspace.use',
        await client.setActiveWorkspace(asWorkspaceId(wsId)),
        json,
        (v) => `已将当前工作区切换为：${v.activeWorkspaceId ?? wsId}`,
      );
    }

    if (action === 'remove') {
      const wsId = args.positionals[2];
      if (!wsId) {
        return emitResult(
          'workspace.remove',
          err(makeError('INVALID_COMMAND_PAYLOAD', '用法: nan workspace remove <workspaceId>')),
          json,
        );
      }
      return emitResult(
        'workspace.remove',
        await client.removeWorkspace(asWorkspaceId(wsId)),
        json,
        () => `已移除工作区记录：${wsId}（磁盘目录与 .ns 文件保留未删）`,
      );
    }

    if (action === 'register') {
      const wsId = args.positionals[2];
      const pathFlag = strFlag(args, 'path');
      if (!wsId || !pathFlag) {
        return emitResult(
          'workspace.register',
          err(
            makeError(
              'INVALID_COMMAND_PAYLOAD',
              'Usage: nan workspace register <workspaceId> --path <dir> [--title <title>] [--isolation worktree|serial|direct|shadow]',
            ),
          ),
          json,
        );
      }
      const isoRaw = strFlag(args, 'isolation');
      const isolation: IsolationStrategy | undefined =
        isoRaw === 'direct' || isoRaw === 'serial' || isoRaw === 'worktree' || isoRaw === 'shadow'
          ? isoRaw
          : undefined;
      if (isoRaw && !isolation) {
        return emitResult(
          'workspace.register',
          err(makeError('INVALID_COMMAND_PAYLOAD', `Invalid isolation "${isoRaw}"`)),
          json,
        );
      }
      const landingModeRaw = strFlag(args, 'landing') as LandingMode | undefined;
      const landingStyleRaw = strFlag(args, 'style') as LandingStyle | undefined;
      const verifyCmd = strFlag(args, 'verify');
      const title = strFlag(args, 'title');

      const regRes = await registerWorkspaceEntry(client, {
        workspaceId: wsId,
        path: pathFlag,
        ...(title ? { title } : {}),
        ...(isolation ? { isolation } : {}),
        ...(landingModeRaw ? { landingMode: landingModeRaw } : {}),
        ...(landingStyleRaw ? { landingStyle: landingStyleRaw } : {}),
        ...(verifyCmd ? { verifyCommand: verifyCmd } : {}),
      });
      return emitResult('workspace.register', regRes, json, (v) => {
        const base = `${v.created ? 'Registered' : 'Updated'} workspace=${v.workspace.id} path=${v.workspace.rootPath} isolation=${v.workspace.isolation} topology=${v.topology.kind}`;
        return v.warning ? `${base}\nWarning: ${v.warning}` : base;
      });
    }

    if (action === 'topology') {
      const wsId = args.positionals[2];
      if (!wsId) {
        return emitResult(
          'workspace.topology',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing workspaceId')),
          json,
        );
      }
      return emitResult('workspace.topology', await client.getWorkspaceTopology(asWorkspaceId(wsId)), json);
    }

    if (action === 'orphans') {
      const wsId = args.positionals[2];
      return emitResult(
        'workspace.orphans',
        await client.getWorkspaceOrphans(wsId ? asWorkspaceId(wsId) : undefined),
        json,
      );
    }

    if (action === 'gc') {
      const targetPath = args.positionals[2];
      if (!targetPath) {
        return emitResult(
          'workspace.gc',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing orphan path')),
          json,
        );
      }
      const mode = strFlag(args, 'mode') === 'force' ? 'force' : 'snapshot';
      return emitResult('workspace.gc', await client.gcWorkspaceOrphan(targetPath, mode), json);
    }

    if (action === 'lease') {
      const sub = args.positionals[2] ?? 'list';
      if (sub === 'list') {
        return emitResult('lease.list', await client.listLeases(), json, (items) =>
          items.map((l) => `${l.id}\t${l.status}\t${l.strategy}\t${l.workspaceId}`).join('\n'),
        );
      }
      if (sub === 'show') {
        const lid = args.positionals[3];
        if (!lid)
          return emitResult('lease.show', err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing leaseId')), json);
        return emitResult('lease.show', await client.getLease(asLeaseId(lid)), json);
      }
      if (sub === 'mount') {
        const wsId = args.positionals[3];
        const workId = strFlag(args, 'work');
        const runId = strFlag(args, 'run');
        if (!wsId || (!workId && !runId)) {
          return emitResult(
            'lease.mount',
            err(
              makeError(
                'INVALID_COMMAND_PAYLOAD',
                'Usage: nan workspace lease mount <workspaceId> --work <id>|--run <id>',
              ),
            ),
            json,
          );
        }
        const strategy = strFlag(args, 'strategy') === 'shadow' ? 'shadow' : 'worktree';
        const owner = workId
          ? { kind: 'work' as const, workId: asWorkId(workId) }
          : { kind: 'run' as const, runId: asRunId(runId!) };
        const leaseId = strFlag(args, 'id');
        return emitResult(
          'lease.mount',
          await client.dispatch({
            type: 'lease.mount',
            ...(leaseId ? { leaseId: asLeaseId(leaseId) } : {}),
            owner,
            workspaceId: asWorkspaceId(wsId),
            strategy,
          }),
          json,
        );
      }
      const resolveSeq = async (lid: LeaseId): Promise<number> => {
        const explicit = numFlag(args, 'seen-seq');
        if (explicit !== undefined) return explicit;
        const l = await client.getLease(lid);
        return l.ok ? l.value.lastSeq : 1;
      };
      if (sub === 'sync') {
        const lid = args.positionals[3];
        if (!lid)
          return emitResult('lease.sync', err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing leaseId')), json);
        const leaseId = asLeaseId(lid);
        const seenSeq = await resolveSeq(leaseId);
        return emitResult(
          'lease.sync',
          await client.dispatch({ type: 'lease.sync', leaseId, seenSeq }),
          json,
        );
      }
      if (sub === 'land') {
        // Explicit Land guardrail: never silent; must invoke `lease land` deliberately
        const lid = args.positionals[3];
        if (!lid)
          return emitResult('lease.land', err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing leaseId')), json);
        const leaseId = asLeaseId(lid);
        const seenSeq = await resolveSeq(leaseId);
        const style = strFlag(args, 'style') as LandingStyle | undefined;
        const releaseAfter = boolFlag(args, 'release');
        const commitMessage = strFlag(args, 'message') ?? strFlag(args, 'm');
        return emitResult(
          'lease.land',
          await client.dispatch({
            type: 'lease.land',
            leaseId,
            seenSeq,
            ...(style ? { style } : {}),
            ...(commitMessage ? { commitMessage } : {}),
            releaseAfter,
          }),
          json,
        );
      }
      if (sub === 'release') {
        const lid = args.positionals[3];
        if (!lid)
          return emitResult(
            'lease.release',
            err(makeError('INVALID_COMMAND_PAYLOAD', 'Missing leaseId')),
            json,
          );
        const leaseId = asLeaseId(lid);
        const seenSeq = await resolveSeq(leaseId);
        const dirty = strFlag(args, 'dirty') === 'discard' ? 'discard' : 'snapshot';
        return emitResult(
          'lease.release',
          await client.dispatch({ type: 'lease.release', leaseId, seenSeq, dirty }),
          json,
        );
      }
      return emitResult(
        'workspace.lease',
        err(makeError('INVALID_COMMAND_PAYLOAD', `Unknown lease action "${sub}"`)),
        json,
      );
    }

    return emitResult(
      'workspace',
      err(makeError('INVALID_COMMAND_PAYLOAD', `Unknown workspace action "${action ?? ''}"`)),
      json,
    );
  } finally {
    client.dispose();
  }
}
