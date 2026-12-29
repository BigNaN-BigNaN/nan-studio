import type { RelaySettings, ResolvedAssetItem } from '@nan-studio/protocol';
import { useState } from 'react';
import { InstructionEditor, invalidInstruction, relayInstruction } from '../../common/InstructionEditor.js';
import { MarkdownView } from '../../conversation/MarkdownView.js';
import type { CanvasNode } from '../display/canvasDisplayTypes.js';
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
  missingSource,
  assets,
  onSave,
  edit,
  setEdit,
  message,
  readonly,
  round,
  busy,
  saved,
  onDeleteRelay,
  onDeletePlanner,
  onRetry,
  onChat,
}: {
  node: Extract<CanvasNode, { kind: 'planner' }>;
  missingSource: boolean;
  assets: readonly ResolvedAssetItem[];
  onSave: () => Promise<boolean>;
  edit: RelaySettings | undefined;
  setEdit: (v: RelaySettings | undefined) => void;
  message: string;
  readonly: boolean;
  round: number;
  busy: boolean;
  saved: boolean;
  onDeleteRelay?: (() => void) | undefined;
  onDeletePlanner?: (() => void) | undefined;
  onChat: () => void;
  onRetry: (prompt: string) => Promise<void>;
}) {
  const [retryText, setRetryText] = useState<string>();
  const [retrying, setRetrying] = useState(false);
  const settings = edit ?? node.relay?.settings ?? { prompt: node.goal ?? '' };
  const progress = node.plannerProgress;
  const pending = node.status === 'pending';
  const onDelete = node.relay ? onDeleteRelay : onDeletePlanner;
  const prompt = relayInstruction(settings);
  const invalid = invalidInstruction(prompt, assets);
  return (
    <section
      className="col planner-details"
      style={{ gap: 14, overflowWrap: 'anywhere' }}
      data-testid="planner-details"
    >
      <div className="row">
        {node.relay && <span>第 {round} 棒</span>}
        <span className="pill">{labels[node.status]}</span>
        {!readonly && onDelete && (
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
                onDelete();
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
      {progress?.kind === 'clarifying' && <strong>等待补充信息，请查看本轮会话</strong>}
      {!pending && node.deliverySummary && node.status !== 'failed' && (
        <div className="card-subtle">
          <strong>本次结果</strong>
          <MarkdownView text={node.deliverySummary} />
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
            </>
          ) : (
            <div className="col">
              规划目标
              <InstructionEditor
                rows={6}
                disabled={busy}
                assets={assets}
                value={settings.prompt}
                onChange={(prompt) => setEdit({ prompt })}
              />
            </div>
          )}
        </>
      ) : (
        <>
          {node.status !== 'failed' && <MarkdownView text={prompt || '未填写'} />}
          {node.status === 'failed' && !readonly && (
            <div className="col">
              <strong>修改指令后重试</strong>
              <InstructionEditor
                assets={assets}
                value={retryText ?? prompt}
                onChange={setRetryText}
                disabled={retrying}
              />
              <small>只重试当前任务，保留原记录和模板。</small>
              <button
                type="button"
                disabled={retrying || !retryText || invalidInstruction(retryText, assets)}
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
            </div>
          )}
        </>
      )}
      {node.status === 'failed' && !readonly && (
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
