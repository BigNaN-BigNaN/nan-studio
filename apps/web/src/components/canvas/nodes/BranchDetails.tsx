import { useEffect, useState } from 'react';
import { useStudio } from '../../../studio/StudioContext.js';
import type { CanvasNode } from '../display/canvasDisplayTypes.js';

export function BranchDetails({ node }: { node: Extract<CanvasNode, { kind: 'branch_fork' }> }) {
  const { client } = useStudio();
  const [summary, setSummary] = useState<string>();
  const [copy, setCopy] = useState('');
  const lease = node.status === 'completed' ? node.leaseId : undefined;
  useEffect(() => {
    let live = true;
    setSummary(undefined);
    if (lease)
      void client
        .getLeaseDiffSummary(lease)
        .then((r) => {
          if (!live) return;
          if (!r.ok) {
            setSummary('暂时无法读取变更');
            return;
          }
          const files = r.value.files;
          const totals = files.reduce(
            (total, f) => [total[0]! + f.insertions, total[1]! + f.deletions],
            [0, 0],
          );
          setSummary(
            files.length ? files.length + ' 个文件 · +' + totals[0] + ' / −' + totals[1] : '暂无文件变更',
          );
        })
        .catch(() => {
          if (live) setSummary('暂时无法读取变更');
        });
    return () => {
      live = false;
    };
  }, [client, lease]);
  return (
    <section className="branch-details col">
      <div className="row">
        <span className={'pill ' + (lease ? 'accent' : '')}>
          {node.status === 'completed'
            ? '已拉出'
            : node.status === 'failed'
              ? '拉出失败'
              : node.status === 'running'
                ? '正在拉出'
                : node.draft
                  ? '草稿'
                  : '等待执行'}
        </span>
        {summary && <span>{summary}</span>}
      </div>
      <div className="branch-route">
        <code>{node.baseBranch ?? 'main'}</code>
        <span aria-hidden="true">→</span>
        <strong>{node.branchName || '自动生成分支名'}</strong>
        {node.branchName && (
          <button
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(node.branchName!);
                setCopy('已复制');
              } catch {
                setCopy('请手动复制');
              }
            }}
          >
            {copy || '复制分支名'}
          </button>
        )}
      </div>
      {node.effectiveCwd && (
        <details>
          <summary>工作目录</summary>
          <code>{node.effectiveCwd}</code>
        </details>
      )}
      {node.errorMessage && <div role="alert">{node.errorMessage}</div>}
    </section>
  );
}
