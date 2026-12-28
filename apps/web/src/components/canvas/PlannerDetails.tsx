import type { RelaySettings, ResolvedAssetItem } from '@nan-studio/protocol';
import { useState } from 'react';
import { MarkdownView } from '../conversation/MarkdownView.js';
import type { CanvasNode } from './canvasDisplayTypes.js';
import { RelayFields } from './RelayFields.js';

const labels = {
  draft: '草稿',
  pending: '待触发',
  waiting: '等待交付',
  running: '规划中',
  awaiting_approval: '等待确认',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  archived: '已归档',
  superseded: '已替代',
};

export function PlannerDetails({
  node,
  upstream,
  childrenNodes,
  assets,
  onSave,
  onDeleteRelay,
  onDeletePlanner,
  onRetry,
  onChat,
}: {
  node: Extract<CanvasNode, { kind: 'planner' }>;
  upstream: readonly CanvasNode[];
  childrenNodes: readonly CanvasNode[];
  assets: readonly ResolvedAssetItem[];
  onSave: (settings: RelaySettings) => Promise<void>;
  onDeleteRelay?: (() => void) | undefined;
  onDeletePlanner?: (() => void) | undefined;
  onChat: () => void;
  onRetry: (prompt: string) => Promise<void>;
}) {
  const [edit, setEdit] = useState<RelaySettings>();
  const [busy, setBusy] = useState(false);
  const settings = edit ?? node.relay?.settings ?? { prompt: node.goal ?? '' };
  const progress = node.plannerProgress;
  const pending = node.status === 'pending';
  const missingSource = node.relay && !upstream.some((n) => n.id === node.relay?.source);
  return (
    <section className="col" style={{ gap: 14, overflowWrap: 'anywhere' }} data-testid="planner-details">
      <div className="row">
        <strong>{node.title}</strong>
        <span className="pill">{labels[node.status]}</span>
      </div>
      {upstream.length > 0 && (
        <div>
          上游输入
          {upstream.map((n) => (
            <div key={n.id} className="muted">
              {n.title} · {labels[n.status]}
              {n.deliverySummary && <MarkdownView text={n.deliverySummary} />}
            </div>
          ))}
        </div>
      )}
      {pending && missingSource ? (
        <>
          <span>来源节点已删除，这张接力卡不会触发。</span>
          <div>{settings.prompt}</div>
        </>
      ) : pending ? (
        <>
          {node.relay ? (
            <>
              <RelayFields value={settings} assets={assets} onChange={setEdit} />
              <small className="muted">上游交付后由规划助理执行接力。</small>
            </>
          ) : (
            <label className="col">
              规划目标
              <textarea
                rows={6}
                value={settings.prompt}
                onChange={(e) => setEdit({ prompt: e.target.value })}
              />
            </label>
          )}
          <button
            type="button"
            className="primary"
            disabled={busy || !edit || !settings.prompt.trim()}
            onClick={async () => {
              setBusy(true);
              try {
                await onSave(settings);
              } finally {
                setBusy(false);
              }
            }}
          >
            保存修改
          </button>
        </>
      ) : (
        <>
          <strong>{node.relay ? (node.relay.settings.asset ? '提示词资产' : '接力指令') : '规划目标'}</strong>
          <MarkdownView text={node.relay?.settings.prompt || node.goal || '未填写'} />
          {node.status === 'failed' && (
            <details>
              <summary>修改指令后重试</summary>
              <label className="col">
                本次重试使用直接指令
                <textarea
                  rows={6}
                  value={edit?.prompt ?? (node.relay?.settings.asset ? '' : settings.prompt)}
                  onChange={(e) => setEdit({ prompt: e.target.value })}
                />
              </label>
              <button
                type="button"
                disabled={busy || !edit?.prompt.trim()}
                onClick={async () => {
                  if (!edit) return;
                  setBusy(true);
                  try {
                    await onRetry(edit.prompt);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                使用新指令重试
              </button>
            </details>
          )}
          {progress?.kind === 'correcting' && <span>正在纠错（第 {progress.attempt} 次）</span>}
          {progress?.kind === 'clarifying' && <span>助理正在等待补充信息</span>}
          {node.deliverySummary && (
            <>
              <strong>规划结果</strong>
              <MarkdownView text={node.deliverySummary} />
            </>
          )}
          {childrenNodes.length > 0 && (
            <div>
              派生任务 · {childrenNodes.length}
              {childrenNodes.map((n) => (
                <div key={n.id}>
                  {n.title} · {labels[n.status]}
                </div>
              ))}
            </div>
          )}
        </>
      )}
      {onDeleteRelay && (
        <button type="button" disabled={busy} onClick={onDeleteRelay}>
          删除接力
        </button>
      )}
      {(!pending || !node.relay) && (
        <button type="button" onClick={onChat}>
          打开规划会话
        </button>
      )}
      {onDeletePlanner && (
        <button type="button" className="danger" onClick={onDeletePlanner}>
          删除规划任务
        </button>
      )}
    </section>
  );
}
