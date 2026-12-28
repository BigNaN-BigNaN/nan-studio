import type { RelaySettings, ResolvedAssetItem } from '@nan-studio/protocol';
import { type ReactNode, useState } from 'react';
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
  edit,
  setEdit,
  message,
  readonly,
  onView,
  references,
  round,
  busy,
  saved,
  onDeleteRelay,
  onDeletePlanner,
  onRetry,
  onChat,
}: {
  node: Extract<CanvasNode, { kind: 'planner' }>;
  upstream: readonly CanvasNode[];
  childrenNodes: readonly CanvasNode[];
  assets: readonly ResolvedAssetItem[];
<<<<<<< HEAD
  onSave: () => Promise<boolean>;
  edit: RelaySettings | undefined;
  setEdit: (v: RelaySettings | undefined) => void;
  message: string;
  readonly: boolean;
  references: ReactNode;
  round: number;
  busy: boolean;
  saved: boolean;
  onView: (n: CanvasNode) => void;
  onDeleteRelay: () => void;
=======
  onSave: (settings: RelaySettings) => Promise<void>;
  onDeleteRelay?: (() => void) | undefined;
>>>>>>> main
  onDeletePlanner?: (() => void) | undefined;
  onChat: () => void;
  onRetry: (prompt: string) => Promise<void>;
}) {
  const [retryText, setRetryText] = useState<string>();
  const [retrying, setRetrying] = useState(false);
  const settings = edit ?? node.relay?.settings ?? { prompt: node.goal ?? '' };
  const progress = node.plannerProgress;
  const pending = node.status === 'pending';
  const missingSource = node.relay && !upstream.some((n) => n.id === node.relay?.source);
  const source = upstream.find((n) => n.id === node.relay?.source);
  const scope = (v: RelaySettings) => {
    const m = source?.sourceRefs?.materialIds.length ?? 0;
    return (
      [v.includeOutput !== false ? '本轮交付 1 项' : '', v.includeMaterials ? '固定素材 ' + m + ' 项' : '']
        .filter(Boolean)
        .join('、') || '0 项 · 不带入资料，仍按原条件触发'
    );
  };
  const refs = (node.sourceRefs?.nodeIds.length ?? 0) + (node.sourceRefs?.materialIds.length ?? 0);
  const invalid =
    !settings.prompt.trim() ||
    (settings.asset &&
      !assets.some(
        (a) => a.kind === 'prompts' && a.status !== 'invalid' && a.id === settings.prompt && a.content.trim(),
      ));
  const waiting = upstream.filter((n) => n.status !== 'completed');
  return (
    <section
      className="col planner-details"
      style={{ gap: 14, overflowWrap: 'anywhere' }}
      data-testid="planner-details"
    >
      <div className="row">
        <strong>{node.title}</strong>
        {node.relay && <span>第 {round} 棒</span>}
        <span className="pill">{labels[node.status]}</span>
        {!readonly && ((pending && node.relay) || onDeletePlanner) && (
          <details className="draft-more" style={{ marginLeft: 'auto' }}>
            <summary aria-label="更多">⋯</summary>
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={(e) => {
                const menu = e.currentTarget.closest('details');
                if (menu) {
                  menu.open = false;
                  menu.querySelector('summary')?.focus();
                }
                if (node.relay) onDeleteRelay();
                else onDeletePlanner?.();
              }}
            >
              {node.relay ? '删除接力' : '删除规划任务'}
            </button>
          </details>
        )}
      </div>
      {readonly && <small>当前规划只读，可查看记录。</small>}
      {node.status === 'cancelled' && <div>本轮已取消，历史已保留，不会自动重跑。</div>}
      {progress?.kind === 'correcting' && <strong>纠错中 · 第 {progress.attempt} 次</strong>}
      {progress?.kind === 'clarifying' && <strong>等待补充信息，请打开规划会话</strong>}
      {!pending && node.deliverySummary && node.status !== 'failed' && (
        <div className="card-subtle">
          <strong>本次结果</strong>
          <MarkdownView text={node.deliverySummary} />
        </div>
      )}
      {!pending && !node.deliverySummary && !childrenNodes.length && node.status === 'completed' && (
        <span>等待处理</span>
      )}
      {childrenNodes.length > 0 && (
        <div className="col">
          <strong>
            直接派生 · 已完成 {childrenNodes.filter((n) => n.status === 'completed').length}/
            {childrenNodes.length}
          </strong>
          {childrenNodes.map((n) => (
            <button key={n.id} type="button" onClick={() => onView(n)}>
              {n.title} · {labels[n.status]} · 查看
            </button>
          ))}
        </div>
      )}
      {upstream.length > 0 && (
        <div className="card-subtle col">
          <strong>
            流程前置 ·{' '}
            {waiting.length
              ? '等待「' +
                waiting[0]?.title +
                '」' +
                (waiting.length > 1 ? ' 等 ' + waiting.length + ' 项' : '')
              : '上游已完成'}
          </strong>
          {node.relay && (
            <small>
              {source?.kind === 'work'
                ? '子规划整条成功'
                : source?.kind === 'run'
                  ? '单聊本轮完成'
                  : source?.kind === 'join'
                    ? '全部有效上游满足汇合条件'
                    : '规划及派生工作完成'}
              后触发
            </small>
          )}
          {upstream.map((n) => (
            <div className="row" key={n.id}>
              {n.title} · {labels[n.status]}{' '}
              <button type="button" onClick={() => onView(n)}>
                查看上游
              </button>
            </div>
          ))}
        </div>
      )}
      {message && (
        <div role="alert">
          {message}
          {edit && (
            <details>
              <summary>核对当前已保存内容</summary>
              <p>{node.relay?.settings.prompt ?? node.goal}</p>
            </details>
          )}
        </div>
      )}
      {edit && (!pending || readonly) && <textarea readOnly value={edit.prompt} />}
      {pending && missingSource ? (
        <>
          <span>来源节点已删除，这张接力卡不会触发。</span>
          <div>{settings.prompt}</div>
        </>
      ) : pending && !readonly ? (
        <>
          {node.relay ? (
            <>
              <RelayFields
                value={settings}
                assets={assets}
                onChange={(v) => {
                  if (!busy) setEdit(v);
                }}
              />
              <small className="muted">上游交付后由规划助理执行接力。</small>
            </>
          ) : (
            <label className="col">
              规划目标
              <textarea
                rows={6}
                readOnly={busy}
                value={settings.prompt}
                onChange={(e) => setEdit({ prompt: e.target.value })}
              />
            </label>
          )}
          {node.relay && (
            <small>
              已保存 · {scope(node.relay.settings)}
              {edit && scope(edit) !== scope(node.relay.settings) && <div>拟保存 · {scope(edit)}</div>}
              {!source?.sourceRefs?.materialIds.length && ' · 当前无可带入的固定素材'}
            </small>
          )}
        </>
      ) : (
        <>
          <strong>{node.relay ? (node.relay.settings.asset ? '提示词资产' : '接力指令') : '规划目标'}</strong>
          <MarkdownView text={node.relay?.settings.prompt || node.goal || '未填写'} />
          {node.status === 'failed' && !readonly && (
            <details>
              <summary>修改指令后重试</summary>
              <label className="col">
                本次重试使用直接指令，仅重试当前任务，可能增加用量。原资产保持不变。
                <textarea
                  rows={6}
                  value={retryText ?? (node.relay?.settings.asset ? '' : settings.prompt)}
                  onChange={(e) => setRetryText(e.target.value)}
                />
              </label>
              <button
                type="button"
                disabled={retrying || !retryText?.trim()}
                onClick={async () => {
                  if (!retryText) return;
                  setRetrying(true);
                  try {
                    await onRetry(retryText);
                  } finally {
                    setRetrying(false);
                  }
                }}
              >
                使用新指令重试
              </button>
            </details>
          )}
        </>
      )}
<<<<<<< HEAD
      {(!node.relay || !pending) && (
        <strong>
          任务输入 · {refs} 项{!refs ? '，未引用资料' : ''}
        </strong>
=======
      {onDeleteRelay && (
        <button type="button" disabled={busy} onClick={onDeleteRelay}>
          删除接力
        </button>
>>>>>>> main
      )}
      <details>
        <summary>
          查看引用关系
          {node.inputReceipt
            ? ' · 已锁定' +
              (node.inputReceipt.execution ? ' · 第 ' + node.inputReceipt.execution + ' 次' : '')
            : ''}
        </summary>
        {references}
      </details>
      {(!pending || !node.relay) && !readonly && (
        <button type="button" data-planner-chat onClick={onChat}>
          打开规划会话
        </button>
      )}
      {pending && !readonly && !missingSource && (
        <div
          className="row"
          style={{
            position: 'sticky',
            bottom: 0,
            background: 'var(--surface)',
            padding: 8,
            flexWrap: 'wrap',
          }}
        >
          <small role="status" style={{ flex: 1 }}>
            {busy
              ? '保存中…'
              : edit
                ? invalid
                  ? '请填写有效指令或目标'
                  : '有未保存修改'
                : saved
                  ? '已保存 · 等待触发'
                  : ''}
          </small>
          {edit && (
            <button type="button" disabled={busy} onClick={() => setEdit(undefined)}>
              放弃修改
            </button>
          )}
          <button
            type="button"
            style={{ minHeight: 44 }}
            className="primary"
            disabled={busy || !edit || invalid}
            onClick={() => void onSave()}
          >
            保存修改
          </button>
        </div>
      )}
    </section>
  );
}
