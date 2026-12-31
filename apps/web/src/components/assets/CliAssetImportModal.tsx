import type {
  CliAssetSyncScope,
  CliDiscoveredAsset,
  ExternalCliEngineId,
  WorkspaceId,
} from '@nan-studio/protocol';
import { useCallback, useEffect, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { EngineSelect } from '../engines/ModelBadge.js';

const EXTERNAL_ENGINES: readonly ExternalCliEngineId[] = ['cursor', 'agy', 'codebuddy', 'codex'];

export interface CliAssetImportModalProps {
  readonly open: boolean;
  readonly activeWorkspaceId: WorkspaceId | null;
  readonly onClose: () => void;
  readonly onImported: (msg: string) => void;
}

export function CliAssetImportModal({
  open,
  activeWorkspaceId,
  onClose,
  onImported,
}: CliAssetImportModalProps) {
  const { client, reloadConfig } = useStudio();
  const [engine, setEngine] = useState<ExternalCliEngineId>('cursor');
  const [sourceScope, setSourceScope] = useState<CliAssetSyncScope>('workspace');
  const [targetLayer, setTargetLayer] = useState<'workspace' | 'global'>('workspace');
  const [items, setItems] = useState<readonly CliDiscoveredAsset[]>([]);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [scanning, setScanning] = useState(false);
  const [importing, setImporting] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const runScan = useCallback(
    async (eng: ExternalCliEngineId, sc: CliAssetSyncScope, tl: 'workspace' | 'global') => {
      if (sc === 'workspace' && !activeWorkspaceId) {
        setItems([]);
        return;
      }
      setScanning(true);
      setErrMsg(null);
      try {
        const res = await client.scanCliAssets({
          engine: eng,
          scope: sc,
          ...(sc === 'workspace' && activeWorkspaceId ? { workspaceId: activeWorkspaceId } : {}),
          targetLayer: tl,
        });
        if (!res.ok) {
          setErrMsg(`扫描失败：${res.error.message}`);
          setItems([]);
          return;
        }
        setItems(res.value);
        const nextPicked: Record<string, boolean> = {};
        for (const it of res.value) {
          if (!it.alreadyInTarget) nextPicked[it.key] = true;
        }
        setPicked(nextPicked);
      } finally {
        setScanning(false);
      }
    },
    [client, activeWorkspaceId],
  );

  useEffect(() => {
    if (!open) return;
    const initScope: CliAssetSyncScope = activeWorkspaceId ? 'workspace' : 'global';
    const initLayer: 'workspace' | 'global' = activeWorkspaceId ? 'workspace' : 'global';
    setSourceScope(initScope);
    setTargetLayer(initLayer);
    void runScan(engine, initScope, initLayer);
  }, [open, activeWorkspaceId, engine, runScan]);

  if (!open) return null;

  const pickedKeys = items.map((i) => i.key).filter((k) => picked[k]);

  const handleImport = async () => {
    if (pickedKeys.length === 0) return;
    setImporting(true);
    setErrMsg(null);
    try {
      const res = await client.importCliAssets({
        engine,
        scope: sourceScope,
        ...(sourceScope === 'workspace' && activeWorkspaceId ? { workspaceId: activeWorkspaceId } : {}),
        targetLayer,
        keys: pickedKeys,
      });
      if (!res.ok) {
        setErrMsg(`导入失败：${res.error.message}`);
        return;
      }
      await reloadConfig();
      const { importedCount, skippedFiles } = res.value;
      onImported(
        `已导入 ${importedCount} 项资产${skippedFiles?.length ? `。以下附件超过 128 KB 或无法读取，未导入：${skippedFiles.join('、')}` : ''}`,
      );
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="modal-backdrop" data-testid="cli-import-modal" role="dialog" aria-modal="true">
      <button
        type="button"
        className="modal-scrim-btn"
        aria-label="关闭弹窗"
        disabled={importing}
        onClick={onClose}
      />
      <div className="modal-dialog md">
        <div className="modal-header">
          <div className="modal-title-group">
            <strong className="section-title" style={{ fontSize: 15 }}>
              从外部 CLI 扫描导入资产
            </strong>
            <span className="pill">写入 Studio 独立文件真源</span>
          </div>
          <button type="button" disabled={importing} onClick={onClose}>
            ×
          </button>
        </div>

        <div className="modal-body">
          <div className="grid-3" style={{ gap: 10 }}>
            <label className="col" style={{ gap: 4 }}>
              <span className="muted">源 CLI 引擎</span>
              <EngineSelect engine={engine}>
                <select
                  value={engine}
                  onChange={(e) => {
                    const next = e.target.value as ExternalCliEngineId;
                    setEngine(next);
                    void runScan(next, sourceScope, targetLayer);
                  }}
                >
                  {EXTERNAL_ENGINES.map((eng) => (
                    <option key={eng} value={eng}>
                      {eng}
                    </option>
                  ))}
                </select>
              </EngineSelect>
            </label>
            <label className="col" style={{ gap: 4 }}>
              <span className="muted">扫描来源范围</span>
              <select
                value={sourceScope}
                onChange={(e) => {
                  const next = e.target.value as CliAssetSyncScope;
                  setSourceScope(next);
                  void runScan(engine, next, targetLayer);
                }}
              >
                <option value="workspace" disabled={!activeWorkspaceId}>
                  当前工作区目录
                </option>
                <option value="global">全局用户目录</option>
              </select>
            </label>
            <label className="col" style={{ gap: 4 }}>
              <span className="muted">导入到 Studio 层</span>
              <select
                value={targetLayer}
                onChange={(e) => {
                  const next = e.target.value as 'workspace' | 'global';
                  setTargetLayer(next);
                  void runScan(engine, sourceScope, next);
                }}
              >
                <option value="workspace" disabled={!activeWorkspaceId}>
                  工作区层 (.ns/assets)
                </option>
                <option value="global">全局用户层 (config/assets)</option>
              </select>
            </label>
          </div>

          <div className="nan-prompt-pick-list" style={{ maxHeight: 260 }}>
            {scanning ? (
              <div className="empty-state-box">扫描中…</div>
            ) : items.length === 0 ? (
              <div className="empty-state-box">该目录下未发现可导入的 Rule / Skill / MCP 资产。</div>
            ) : (
              items.map((item) => (
                <label
                  key={item.key}
                  className="nan-check-row"
                  style={{ padding: '7px 10px', borderBottom: '1px solid var(--border)' }}
                >
                  <div className="row" style={{ gap: 6 }}>
                    <input
                      type="checkbox"
                      checked={Boolean(picked[item.key])}
                      onChange={(e) => setPicked((prev) => ({ ...prev, [item.key]: e.target.checked }))}
                    />
                    <span className={`nan-kind-badge kind-${item.kind}`}>{item.kind.toUpperCase()}</span>
                    <strong>{item.title}</strong>
                    <span className="mono muted">{item.id}</span>
                  </div>
                  <span className={`pill ${item.alreadyInTarget ? 'accent' : 'green'}`}>
                    {item.alreadyInTarget ? '已存在（覆盖）' : '新增'}
                  </span>
                </label>
              ))
            )}
          </div>

          {errMsg && <div className="notice-banner error">{errMsg}</div>}
        </div>

        <div className="modal-footer">
          <span className="muted">导入后自动触发 ConfigSnapshot 重载</span>
          <div className="row">
            <button type="button" disabled={importing} onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="btn-amber-solid"
              data-testid="cli-import-confirm-btn"
              disabled={importing || pickedKeys.length === 0}
              onClick={() => void handleImport()}
            >
              {importing ? '导入中…' : `导入选中项 (${pickedKeys.length})`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
