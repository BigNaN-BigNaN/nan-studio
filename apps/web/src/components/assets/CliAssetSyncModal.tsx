import type {
  CliAssetEngineStatus,
  CliAssetSyncPreviewResult,
  CliAssetSyncScope,
  ExternalCliEngineId,
  ResolvedAssetItem,
  WorkspaceId,
} from '@nan-studio/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { ModelBadge } from '../engines/ModelBadge.js';
import { getAssetTitle, LAYER_SHORT } from './assetFormatters.js';

const EXTERNAL_ENGINES: readonly ExternalCliEngineId[] = ['agy', 'cursor', 'codebuddy', 'codex'];
const CLI_LABELS: Readonly<Record<ExternalCliEngineId, string>> = {
  agy: 'AGY',
  cursor: 'Cursor',
  codebuddy: 'CodeBuddy',
  codex: 'Codex',
};

export interface CliAssetSyncModalProps {
  readonly open: boolean;
  readonly assets: readonly ResolvedAssetItem[];
  readonly activeWorkspaceId: WorkspaceId | null;
  readonly onClose: () => void;
  readonly onApplied: (msg: string) => void;
}

export function CliAssetSyncModal({
  open,
  assets,
  activeWorkspaceId,
  onClose,
  onApplied,
}: CliAssetSyncModalProps) {
  const { client } = useStudio();
  const syncableAssets = useMemo(() => assets.filter((a) => a.kind !== 'prompts'), [assets]);

  const [step, setStep] = useState<'config' | 'diff'>('config');
  const [scope, setScope] = useState<CliAssetSyncScope>('workspace');
  const [engines, setEngines] = useState<readonly ExternalCliEngineId[]>(['cursor', 'agy']);
  const [selectedKeys, setSelectedKeys] = useState<Record<string, boolean>>({});
  const [statuses, setStatuses] = useState<readonly CliAssetEngineStatus[]>([]);
  const [preview, setPreview] = useState<CliAssetSyncPreviewResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const syncableAssetsRef = useRef(syncableAssets);
  syncableAssetsRef.current = syncableAssets;

  useEffect(() => {
    if (!open) return;
    setStep('config');
    setScope(activeWorkspaceId ? 'workspace' : 'global');
    setPreview(null);
    setErrMsg(null);
    const nextKeys: Record<string, boolean> = {};
    for (const a of syncableAssetsRef.current) {
      nextKeys[`${a.kind}:${a.id}`] = true;
    }
    setSelectedKeys(nextKeys);
  }, [open, activeWorkspaceId]);

  const pickedKeys = useMemo(
    () => syncableAssets.map((a) => `${a.kind}:${a.id}`).filter((k) => selectedKeys[k]),
    [syncableAssets, selectedKeys],
  );

  useEffect(() => {
    if (!open || step !== 'config' || pickedKeys.length === 0) return;
    if (scope === 'workspace' && !activeWorkspaceId) return;
    let cancelled = false;
    void client
      .inspectCliAssetSync({
        scope,
        ...(scope === 'workspace' && activeWorkspaceId ? { workspaceId: activeWorkspaceId } : {}),
        keys: pickedKeys,
      })
      .then((res) => {
        if (!cancelled && res.ok) {
          setStatuses(res.value);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, step, scope, activeWorkspaceId, pickedKeys, client]);

  if (!open) return null;

  const handlePreview = async () => {
    if (engines.length === 0 || pickedKeys.length === 0) return;
    setBusy(true);
    setErrMsg(null);
    try {
      const res = await client.previewCliAssetSync({
        scope,
        ...(scope === 'workspace' && activeWorkspaceId ? { workspaceId: activeWorkspaceId } : {}),
        engines,
        keys: pickedKeys,
      });
      if (!res.ok) {
        setErrMsg(`${res.error.code}：${res.error.message}`);
        return;
      }
      setPreview(res.value);
      setStep('diff');
    } finally {
      setBusy(false);
    }
  };

  const handleApply = async () => {
    if (engines.length === 0 || pickedKeys.length === 0) return;
    setBusy(true);
    setErrMsg(null);
    try {
      const res = await client.applyCliAssetSync({
        scope,
        ...(scope === 'workspace' && activeWorkspaceId ? { workspaceId: activeWorkspaceId } : {}),
        engines,
        keys: pickedKeys,
      });
      if (!res.ok) {
        setErrMsg(`${res.error.code}：${res.error.message}`);
        return;
      }
      onApplied(
        res.value.writtenPaths.length > 0
          ? `已同步写入 ${res.value.writtenPaths.length} 个 CLI 配置文件`
          : '目标端均已最新，无需写入',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" data-testid="cli-sync-modal" role="dialog" aria-modal="true">
      <button
        type="button"
        className="modal-scrim-btn"
        aria-label="关闭弹窗"
        disabled={busy}
        onClick={onClose}
      />
      <div className="modal-dialog">
        <div className="modal-header">
          <div className="modal-title-group">
            <strong className="section-title" style={{ fontSize: 15 }}>
              {step === 'config' ? '同步资产到外部 CLI' : '落盘变更 Diff 预览'}
            </strong>
            <span className="pill">强制 Diff 预览后确认写入</span>
          </div>
          <button type="button" disabled={busy} onClick={onClose}>
            ×
          </button>
        </div>

        <div className="modal-body">
          {step === 'config' ? (
            <>
              <div className="notice-banner">
                <span>Prompt 仅由 Studio 通过引用胶囊在运行期展开，不落盘外部 CLI 目录。</span>
                <select value={scope} onChange={(e) => setScope(e.target.value as CliAssetSyncScope)}>
                  <option value="workspace" disabled={!activeWorkspaceId}>
                    同步到当前工作区目录
                  </option>
                  <option value="global">同步到全局用户目录</option>
                </select>
              </div>

              <div className="col" style={{ gap: 6 }}>
                <span className="muted">选择目标 CLI 引擎（{engines.length} 端）</span>
                <div className="nan-cli-grid">
                  {EXTERNAL_ENGINES.map((eng) => {
                    const active = engines.includes(eng);
                    const st = statuses.find((s) => s.engine === eng);
                    return (
                      <button
                        key={eng}
                        type="button"
                        className={`nan-cli-card ${active ? 'selected' : ''}`}
                        onClick={() =>
                          setEngines((prev) =>
                            prev.includes(eng) ? prev.filter((x) => x !== eng) : [...prev, eng],
                          )
                        }
                      >
                        <div className="row" style={{ justifyContent: 'space-between', width: '100%' }}>
                          <ModelBadge engine={eng} label={CLI_LABELS[eng]} />
                          <span className={`pill ${active ? 'accent' : ''}`}>{active ? '已选' : '未选'}</span>
                        </div>
                        <span
                          className={`pill ${
                            st?.state === 'synced' ? 'green' : st?.state === 'diff' ? 'accent' : ''
                          }`}
                        >
                          {!st
                            ? '检测中'
                            : st.state === 'synced'
                              ? `已同步 ${st.syncedCount}/${st.totalCount}`
                              : `差异 ${st.diffCount} · 未落盘 ${st.missingCount}`}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="col" style={{ gap: 6 }}>
                <span className="muted">
                  选择待同步资产（已选 {pickedKeys.length}/{syncableAssets.length}）
                </span>
                <div className="nan-prompt-pick-list" style={{ maxHeight: 210 }}>
                  {syncableAssets.length === 0 ? (
                    <div className="empty-state-box">暂无可同步的 Rules / Skills / MCP 资产。</div>
                  ) : (
                    syncableAssets.map((a) => {
                      const k = `${a.kind}:${a.id}`;
                      return (
                        <label
                          key={k}
                          className="nan-check-row"
                          style={{ padding: '6px 10px', borderBottom: '1px solid var(--border)' }}
                        >
                          <div className="row" style={{ gap: 6 }}>
                            <input
                              type="checkbox"
                              checked={Boolean(selectedKeys[k])}
                              onChange={(e) =>
                                setSelectedKeys((prev) => ({ ...prev, [k]: e.target.checked }))
                              }
                            />
                            <span className={`nan-kind-badge kind-${a.kind}`}>{a.kind.toUpperCase()}</span>
                            <span>{getAssetTitle(a)}</span>
                            <span className="pill mono">{a.id}</span>
                          </div>
                          <span className="muted">{LAYER_SHORT[a.layer]}</span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="col" style={{ gap: 10 }}>
              <div className="notice-banner">
                <span>{preview?.statText ?? '预览就绪'}</span>
              </div>
              {(preview?.files.length ?? 0) === 0 ? (
                <div className="empty-state-box">所有选中目标端均已同步，无需写入磁盘。</div>
              ) : (
                preview?.files.map((f) => (
                  <div key={f.path} className="nan-diff-block">
                    <div className="nan-diff-head">
                      <span>{f.path}</span>
                      <span className={`pill ${f.status === 'A' ? 'green' : 'accent'}`}>
                        {f.status === 'A' ? '新增 A' : '修改 M'} (+{f.additions}/-{f.deletions})
                      </span>
                    </div>
                    <pre className="asset-pre" style={{ border: 'none', borderRadius: 0 }}>
                      {f.patch}
                    </pre>
                  </div>
                ))
              )}
            </div>
          )}

          {errMsg && <div className="notice-banner error">{errMsg}</div>}
        </div>

        <div className="modal-footer">
          {step === 'diff' ? (
            <button type="button" disabled={busy} onClick={() => setStep('config')}>
              返回调整
            </button>
          ) : (
            <span className="muted">按各引擎真实路径生成 Unified Diff</span>
          )}
          <div className="row">
            <button type="button" disabled={busy} onClick={onClose}>
              取消
            </button>
            {step === 'config' ? (
              <button
                type="button"
                className="btn-amber-solid"
                data-testid="cli-sync-preview-btn"
                disabled={busy || engines.length === 0 || pickedKeys.length === 0}
                onClick={() => void handlePreview()}
              >
                {busy ? '生成 Diff…' : '下一步：预览 Diff'}
              </button>
            ) : (
              <button
                type="button"
                className="btn-amber-solid"
                data-testid="cli-sync-apply-btn"
                disabled={busy}
                onClick={() => void handleApply()}
              >
                {busy ? '写入中…' : '确认写入磁盘'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
