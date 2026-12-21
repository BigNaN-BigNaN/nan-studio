import type {
  LeaseConflictPromptInput,
  LeaseConflictPromptOutput,
  LeaseConflictResolver,
} from '@nan-studio/engine';
import type { EngineStatus, Result, StudioError } from '@nan-studio/protocol';
import { ok } from '@nan-studio/protocol';
import { git, proc } from '@nan-studio/sys-ops';
import { expandAgentPersona } from '../assets/prompt-assembler.js';
import type { ConfigSnapshot } from '../config/loader.js';

export function formatLeaseConflictPrompt(opts: LeaseConflictPromptInput): string {
  const conflictSection =
    opts.conflictFiles.length > 0
      ? opts.conflictFiles.map((f) => `- \`${f}\``).join('\n')
      : '- （Git 暂未检出未解决标记，请使用 `git status` 检查当前合并状态）';

  const verifyStep = opts.verifyCommand?.trim()
    ? `4. **运行项目校验指令**：在 \`${opts.effectiveCwd}\` 内执行 \`${opts.verifyCommand.trim()}\`，确保变更通过校验。`
    : '4. **运行基础校验**：在当前工作目录运行仓库对应的类型检查/单测/校验命令（如 `pnpm check` 或对应包测试），确认未引入破坏性改动。';

  const lines = [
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
    `1. **仅在当前 Worktree 目录（\`${opts.effectiveCwd}\`）解决冲突**：逐一检查上述冲突文件中的冲突标记（\`<<<<<<<\` / \`=======\` / \`>>>>>>>\`），结合两边语义保留正确实现。`,
    '2. **暂存并核对干净**：执行 `git add` 暂存所有已解决文件，并执行 `git status` 与 `git diff --check` 确认无遗留 unmerged 文件或冲突标记。',
    '3. **完成合并提交**：执行 `git commit --no-edit`（或补充清晰的提交说明）完成当前工作分支上的合并提交，确保 worktree 处于干净的已提交状态。',
    verifyStep,
    '',
    '## 安全红线（必须严格遵守）',
    '- **严禁直接操作或切换目标分支**：严禁在当前 Worktree 外操作仓库，严禁调用 `lease.land`、`lease.continue_landing` 或任何合并接口，严禁切换、直接修改或推送目标分支。',
    opts.autoContinue
      ? '- 冲突解决、提交与校验完成后，仅需在回复中简要汇报已解决的冲突文件、提交信息与校验结果；系统会自动复检冲突标记并继续完成向规划分支的合入。'
      : '- 冲突解决、提交与校验完成后，仅需在回复中汇报已解决的冲突文件、提交信息与校验结果，等待用户人工点击「继续合并」完成最终合入。',
  ];

  if (opts.userNote?.trim()) {
    lines.push('', '## 补充指令', opts.userNote.trim());
  }

  return lines.join('\n');
}

export class DefaultLeaseConflictResolver implements LeaseConflictResolver {
  constructor(
    private readonly getSnapshot: () => ConfigSnapshot,
    private readonly getEngines?: () => readonly EngineStatus[],
  ) {}

  async inspectConflicts(opts: {
    readonly effectiveCwd: string;
    readonly fallbackFiles?: readonly string[];
  }): Promise<readonly string[]> {
    const res = await git.conflicts({ repo: opts.effectiveCwd });
    if (res.ok && res.data) {
      const live = res.data.unresolved.length > 0 ? res.data.unresolved : res.data.unmerged;
      if (live.length > 0) return live;
    }
    return opts.fallbackFiles ?? [];
  }

  async verifyConflictResolved(opts: {
    readonly effectiveCwd: string;
    readonly verifyCommand?: string;
  }): Promise<
    | { readonly ok: true }
    | { readonly ok: false; readonly conflictFiles?: readonly string[]; readonly error: string }
  > {
    const firstCheck = await git.conflicts({ repo: opts.effectiveCwd });
    if (firstCheck.ok && firstCheck.data) {
      if (firstCheck.data.unresolved.length > 0) {
        return {
          ok: false,
          conflictFiles: firstCheck.data.unresolved,
          error: `仍有 ${firstCheck.data.unresolved.length} 个文件残留冲突标记`,
        };
      }
      if (firstCheck.data.unmerged.length > 0) {
        await git.snapshotCommit({
          repo: opts.effectiveCwd,
          message: 'chore: resolve merge conflicts',
        });
        const recheck = await git.conflicts({ repo: opts.effectiveCwd });
        if (recheck.ok && recheck.data) {
          const remaining =
            recheck.data.unresolved.length > 0 ? recheck.data.unresolved : recheck.data.unmerged;
          if (remaining.length > 0) {
            return {
              ok: false,
              conflictFiles: remaining,
              error: `仍有 ${remaining.length} 个未暂存或未解决的冲突文件`,
            };
          }
        }
      }
    }

    const stRes = await git.status({ repo: opts.effectiveCwd });
    if (stRes.ok && stRes.data && (stRes.data.mergeInProgress || stRes.data.dirty)) {
      const snap = await git.snapshotCommit({
        repo: opts.effectiveCwd,
        message: 'chore: resolve merge conflicts',
        allowEmpty: stRes.data.mergeInProgress,
      });
      if (!snap.ok) {
        return {
          ok: false,
          error: `提交解冲突改动失败：${snap.message ?? 'git commit failed'}`,
        };
      }
      const stAfter = await git.status({ repo: opts.effectiveCwd });
      if (stAfter.ok && stAfter.data?.mergeInProgress) {
        return {
          ok: false,
          error: 'Worktree 仍处于未完成的合并状态，请检查并完成提交',
        };
      }
    }

    if (opts.verifyCommand?.trim()) {
      const vRes = await proc.shellExec({
        command: opts.verifyCommand.trim(),
        cwd: opts.effectiveCwd,
      });
      if (!vRes.ok || vRes.data?.exitCode !== 0) {
        const tail = (vRes.data?.stderr || vRes.data?.stdout || vRes.message || '').trim().slice(-300);
        return {
          ok: false,
          error: tail ? `项目校验未通过：${tail}` : '项目校验命令执行失败',
        };
      }
    }

    return { ok: true };
  }

  buildConflictPrompt(opts: LeaseConflictPromptInput): Result<LeaseConflictPromptOutput, StudioError> {
    const engines = this.getEngines?.();
    let systemPrompt: string | undefined;
    if (opts.agent.persona.trim()) {
      const expanded = expandAgentPersona(opts.agent.persona, this.getSnapshot(), {
        cwd: opts.effectiveCwd,
        workspaceId: opts.workspaceId,
        ...(engines && engines.length > 0 ? { engines } : {}),
      });
      if (!expanded.ok) return expanded;
      systemPrompt = expanded.value;
    }
    const prompt = formatLeaseConflictPrompt(opts);
    return ok({
      prompt,
      ...(systemPrompt !== undefined ? { systemPrompt } : {}),
    });
  }
}
