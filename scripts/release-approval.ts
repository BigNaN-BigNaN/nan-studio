import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** What preflight tested and a person approved. Kept in the Git directory, so it is never committed. */
interface ReleaseCandidate {
  readonly headSha: string;
  readonly version: string;
  readonly packageJsonSha256: string;
}

function git(root: string, args: readonly string[]): string {
  const res = spawnSync('git', [...args], { cwd: root, encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} 失败: ${(res.stderr ?? '').trim()}`);
  return res.stdout.trim();
}

function approvalPath(root: string): string {
  return resolve(root, git(root, ['rev-parse', '--git-path', 'nan-release-approval.json']));
}

export function currentRelease(root: string): ReleaseCandidate {
  const raw = readFileSync(join(root, 'package.json'));
  return {
    headSha: git(root, ['rev-parse', 'HEAD']),
    version: (JSON.parse(raw.toString('utf8')) as { readonly version?: string }).version ?? '',
    packageJsonSha256: createHash('sha256').update(raw).digest('hex'),
  };
}

export function saveApproval(root: string, candidate: ReleaseCandidate): void {
  writeFileSync(approvalPath(root), `${JSON.stringify(candidate, null, 2)}\n`);
}

export function clearApproval(root: string): void {
  rmSync(approvalPath(root), { force: true });
}

export function assertApproved(root: string, expectSha: string | undefined): void {
  const now = currentRelease(root);
  if (expectSha && !now.headSha.startsWith(expectSha)) {
    throw new Error(`当前提交 ${now.headSha} 与审批的提交 ${expectSha} 不一致，已停止发布。`);
  }
  const path = approvalPath(root);
  if (!existsSync(path)) {
    throw new Error('没有找到完整预检记录，请先运行 pnpm release:preflight 并重新审批。');
  }
  const approved = JSON.parse(readFileSync(path, 'utf8')) as ReleaseCandidate;
  if (approved.headSha !== now.headSha || approved.packageJsonSha256 !== now.packageJsonSha256) {
    throw new Error(
      `预检的是 ${approved.version}（提交 ${approved.headSha}），当前是 ${now.version}（提交 ${now.headSha}），或 package.json 已改动。请重新预检并审批。`,
    );
  }
}
