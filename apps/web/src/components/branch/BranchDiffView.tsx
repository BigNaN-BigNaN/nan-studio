import type {
  DiffFileResult,
  DiffSummaryFile,
  DiffSummaryResult,
  ExtractMaterialRequest,
  LeaseId,
  LeaseSummary,
  WorkState,
  WorkspaceConfig,
} from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { IconGitBranch, IconRefresh } from '../Icons.js';
import { BranchStatusBar } from './BranchStatusBar.js';

interface ParsedDiffRow {
  readonly key: string;
  readonly kind: 'hunk' | 'add' | 'del' | 'ctx' | 'meta';
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly marker: string;
  readonly text: string;
}

export function parseUnifiedDiffRows(patchText: string): readonly ParsedDiffRow[] {
  const lines = patchText.split('\n');
  const rows: ParsedDiffRow[] = [];
  let oldNum = 0;
  let newNum = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (i === lines.length - 1 && line === '') break;

    const hunkMatch = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
    if (hunkMatch) {
      oldNum = Number.parseInt(hunkMatch[1]!, 10);
      newNum = Number.parseInt(hunkMatch[2]!, 10);
      rows.push({
        key: `h-${oldNum}-${newNum}-${rows.length}`,
        kind: 'hunk',
        oldLine: null,
        newLine: null,
        marker: '',
        text: line,
      });
      continue;
    }

    if (
      line.startsWith('diff ') ||
      line.startsWith('index ') ||
      line.startsWith('new file ') ||
      line.startsWith('deleted file ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ') ||
      line.startsWith('\\ No newline') ||
      line.startsWith('Binary files')
    ) {
      rows.push({
        key: `m-${rows.length}`,
        kind: 'meta',
        oldLine: null,
        newLine: null,
        marker: '',
        text: line,
      });
      continue;
    }

    if (line.startsWith('+')) {
      const curNew = newNum++;
      rows.push({
        key: `a-${curNew}-${rows.length}`,
        kind: 'add',
        oldLine: null,
        newLine: curNew,
        marker: '+',
        text: line.slice(1),
      });
      continue;
    }

    if (line.startsWith('-')) {
      const curOld = oldNum++;
      rows.push({
        key: `d-${curOld}-${rows.length}`,
        kind: 'del',
        oldLine: curOld,
        newLine: null,
        marker: '-',
        text: line.slice(1),
      });
      continue;
    }

    const content = line.startsWith(' ') ? line.slice(1) : line;
    const curOld = oldNum++;
    const curNew = newNum++;
    rows.push({
      key: `c-${curOld}-${curNew}-${rows.length}`,
      kind: 'ctx',
      oldLine: curOld,
      newLine: curNew,
      marker: ' ',
      text: content,
    });
  }

  return rows;
}

const FILE_STATUS_LABELS: Readonly<
  Record<DiffSummaryFile['status'], { readonly label: string; readonly cls: string }>
> = {
  added: { label: '新增', cls: 'green' },
  modified: { label: '修改', cls: 'accent' },
  deleted: { label: '删除', cls: 'red' },
  renamed: { label: '重命名', cls: 'wait' },
  copied: { label: '复制', cls: 'wait' },
  unknown: { label: '变更', cls: '' },
};

function splitFilePath(fullPath: string): { readonly dir: string; readonly name: string } {
  const idx = fullPath.lastIndexOf('/');
  if (idx === -1) return { dir: '', name: fullPath };
  return { dir: fullPath.slice(0, idx + 1), name: fullPath.slice(idx + 1) };
}

export interface BranchDiffViewProps {
  readonly work?: WorkState | null;
  readonly lease?: LeaseSummary | null;
  readonly onExtractDiffMaterial?: (req: ExtractMaterialRequest) => Promise<boolean>;
}

export function BranchDiffView({ work = null, lease = null, onExtractDiffMaterial }: BranchDiffViewProps) {
  const { client } = useStudio();
  const [diffSummary, setDiffSummary] = useState<DiffSummaryResult | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [diffFile, setDiffFile] = useState<DiffFileResult | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [loadingFile, setLoadingFile] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [extractingKey, setExtractingKey] = useState<string | null>(null);
  const [extractedKeys, setExtractedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const reqIdRef = useRef(0);
  const fileReqIdRef = useRef(0);

  const leaseId = lease && lease.status !== 'released' ? lease.id : null;

  const handleExtractDiff = async (path?: string) => {
    if (!onExtractDiffMaterial || !diffSummary || diffSummary.files.length === 0) return;
    const key = path ? `file:${path}` : 'all';
    if (extractingKey === key) return;
    setExtractingKey(key);
    try {
      const ok = await onExtractDiffMaterial({
        kind: 'diff',
        ...(work?.id ? { workId: work.id } : {}),
        ...(leaseId ? { leaseId } : {}),
        ...(path
          ? { path, relPath: path, title: `改动：${path}` }
          : { title: `分支改动（${diffSummary.files.length} 个文件）` }),
      });
      if (ok) {
        setExtractedKeys((prev) => new Set([...prev, key]));
      }
    } finally {
      setExtractingKey(null);
    }
  };
  const leaseStatus = lease?.status ?? null;
  const workId = work?.id ?? null;

  const loadSummary = useCallback(async () => {
    const reqId = ++reqIdRef.current;
    setDiffFile(null);
    setSelectedPath(null);
    setDiffError(null);
    if (!leaseId && !workId) {
      setDiffSummary(null);
      return;
    }
    setLoadingSummary(true);
    try {
      const r =
        leaseId && leaseStatus !== 'released'
          ? await client.getLeaseDiffSummary(leaseId)
          : await client.getWorkDiffSummary(workId!);
      if (reqId !== reqIdRef.current) return;
      if (r.ok) {
        setDiffSummary(r.value);
      } else {
        setDiffSummary(null);
        setDiffError(r.error.message);
      }
    } finally {
      if (reqId === reqIdRef.current) setLoadingSummary(false);
    }
  }, [client, leaseId, leaseStatus, workId]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const handleSelectFile = async (filePath: string) => {
    const fReqId = ++fileReqIdRef.current;
    setSelectedPath(filePath);
    setDiffError(null);
    setLoadingFile(true);
    try {
      const r =
        leaseId && leaseStatus !== 'released'
          ? await client.getLeaseDiffFile(leaseId, filePath)
          : workId
            ? await client.getWorkDiffFile(workId, filePath)
            : null;
      if (!r || fReqId !== fileReqIdRef.current) return;
      if (r.ok) {
        setDiffFile(r.value);
      } else {
        setDiffFile(null);
        setDiffError(r.error.message);
      }
    } finally {
      if (fReqId === fileReqIdRef.current) setLoadingFile(false);
    }
  };

  const totalStats = useMemo(() => {
    if (!diffSummary) return { insertions: 0, deletions: 0 };
    return diffSummary.files.reduce(
      (acc, f) => ({
        insertions: acc.insertions + f.insertions,
        deletions: acc.deletions + f.deletions,
      }),
      { insertions: 0, deletions: 0 },
    );
  }, [diffSummary]);

  const parsedRows = useMemo(() => (diffFile?.patch ? parseUnifiedDiffRows(diffFile.patch) : []), [diffFile]);

  const leftTitle = lease?.targetBranch ?? diffSummary?.leftLabel ?? '目标分支';
  const rightTitle = lease?.branchName ?? diffSummary?.rightLabel ?? '当前工作区';

  return (
    <div className="branch-diff-container col" data-testid="diff-viewer">
      <div className="branch-diff-head" data-testid="branch-diff-header">
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
          <span className="pill accent">分支对比</span>
          <span className="mono branch-compare-range">
            {leftTitle} ... {rightTitle}
          </span>
          {diffSummary && (
            <span className="muted mono" style={{ fontSize: 12 }}>
              {diffSummary.files.length} 个文件 · +{totalStats.insertions} / -{totalStats.deletions}
            </span>
          )}
        </div>
        <div className="row" style={{ gap: 6 }}>
          {onExtractDiffMaterial && diffSummary && diffSummary.files.length > 0 && (
            <button
              type="button"
              data-testid="extract-diff-all-btn"
              disabled={extractingKey === 'all' || extractedKeys.has('all')}
              onClick={() => void handleExtractDiff()}
            >
              {extractedKeys.has('all')
                ? '已摘取全部改动'
                : extractingKey === 'all'
                  ? '摘取中…'
                  : '摘取改动为素材'}
            </button>
          )}
          <button type="button" disabled={loadingSummary} onClick={() => void loadSummary()}>
            <IconRefresh />
            <span>{loadingSummary ? '刷新中...' : '刷新对比'}</span>
          </button>
        </div>
      </div>

      {diffError && <div className="notice-banner error">{diffError}</div>}

      <div className="branch-diff-split">
        <div className="branch-diff-files" data-testid="branch-diff-file-list">
          {!diffSummary && !loadingSummary && !diffError && (
            <div className="muted" style={{ padding: 12, fontSize: 12 }}>
              暂无分支变更记录
            </div>
          )}
          {diffSummary && diffSummary.files.length === 0 && (
            <div className="muted" style={{ padding: 12, fontSize: 12 }}>
              当前工作分支与目标分支代码完全一致，暂无文件变更。
            </div>
          )}
          {diffSummary?.files.map((f) => {
            const stMeta = FILE_STATUS_LABELS[f.status] ?? FILE_STATUS_LABELS.unknown;
            const { dir, name } = splitFilePath(f.path);
            const active = selectedPath === f.path;
            return (
              <button
                key={f.path}
                type="button"
                data-testid="diff-file-row"
                className={`branch-diff-file-row ${active ? 'active' : ''}`}
                onClick={() => void handleSelectFile(f.path)}
              >
                <div className="branch-diff-file-main">
                  <span className={`pill ${stMeta.cls}`} style={{ flexShrink: 0 }}>
                    {stMeta.label}
                  </span>
                  <span className="branch-diff-file-path mono" title={f.path}>
                    {dir && <span className="muted">{dir}</span>}
                    <span>{name}</span>
                  </span>
                </div>
                <span className="mono branch-diff-file-stat">
                  <span className="diff-stat-add">+{f.insertions}</span>{' '}
                  <span className="diff-stat-del">-{f.deletions}</span>
                </span>
              </button>
            );
          })}
        </div>

        <div className="branch-diff-viewer">
          {loadingFile ? (
            <div className="branch-diff-placeholder muted">正在加载文件行级 Diff...</div>
          ) : diffFile ? (
            <div className="col" style={{ gap: 0, height: '100%', minHeight: 0 }}>
              <div className="branch-diff-viewer-bar">
                <span className="mono" style={{ fontWeight: 600 }}>
                  {diffFile.path}
                </span>
                <div className="row" style={{ gap: 8 }}>
                  {onExtractDiffMaterial && (
                    <button
                      type="button"
                      data-testid="extract-diff-file-btn"
                      disabled={
                        extractingKey === `file:${diffFile.path}` ||
                        extractedKeys.has(`file:${diffFile.path}`)
                      }
                      onClick={() => void handleExtractDiff(diffFile.path)}
                    >
                      {extractedKeys.has(`file:${diffFile.path}`)
                        ? '已摘取'
                        : extractingKey === `file:${diffFile.path}`
                          ? '摘取中…'
                          : '摘取此文件改动'}
                    </button>
                  )}
                  <span className="muted mono" style={{ fontSize: 11.5 }}>
                    {(diffFile.byteSize / 1024).toFixed(1)} KB
                  </span>
                </div>
              </div>
              <div className="branch-diff-table-wrap" data-testid="diff-patch">
                {parsedRows.length > 0 ? (
                  <table className="branch-diff-table mono">
                    <tbody>
                      {parsedRows.map((row) => (
                        <tr key={row.key} className={`diff-row-${row.kind}`}>
                          <td className="diff-col-ln">{row.oldLine ?? ''}</td>
                          <td className="diff-col-ln">{row.newLine ?? ''}</td>
                          <td className="diff-col-sign">{row.marker}</td>
                          <td className="diff-col-code">{row.text || ' '}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <div className="branch-diff-placeholder muted">该文件暂无文本行级差异</div>
                )}
              </div>
            </div>
          ) : (
            <div className="branch-diff-placeholder muted">请点击左侧变更文件查看行级代码 Diff</div>
          )}
        </div>
      </div>
    </div>
  );
}

export interface BranchDiffModalItem {
  readonly lease: LeaseSummary;
  readonly label: string;
  readonly workspace: WorkspaceConfig | null;
  readonly work?: WorkState | null;
}

export interface BranchDiffModalProps {
  readonly open: boolean;
  readonly title: string;
  readonly items: readonly BranchDiffModalItem[];
  readonly initialLeaseId?: LeaseId | null;
  readonly onExtractDiffMaterial?: (req: ExtractMaterialRequest) => Promise<boolean>;
  readonly onClose: () => void;
}

export function BranchDiffModal({
  open,
  title,
  items,
  initialLeaseId = null,
  onExtractDiffMaterial,
  onClose,
}: BranchDiffModalProps) {
  const [selectedLeaseId, setSelectedLeaseId] = useState<LeaseId | null>(initialLeaseId);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    const justOpened = !wasOpenRef.current;
    wasOpenRef.current = true;
    setSelectedLeaseId((prev) => {
      if (!justOpened && prev && items.some((it) => it.lease.id === prev)) {
        return prev;
      }
      if (initialLeaseId && items.some((it) => it.lease.id === initialLeaseId)) {
        return initialLeaseId;
      }
      return items[0]?.lease.id ?? null;
    });
  }, [open, initialLeaseId, items]);

  useEffect(() => {
    if (!open) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [open, onClose]);

  if (!open) return null;

  const activeItem = items.find((it) => it.lease.id === selectedLeaseId) ?? items[0] ?? null;

  return (
    <div className="modal-backdrop" data-testid="branch-diff-modal">
      <button type="button" className="modal-scrim-btn" aria-label="关闭弹窗" onClick={onClose} />
      <div className="card col branch-diff-modal" role="dialog" aria-modal="true" aria-label={title}>
        <header className="node-conv-modal-head">
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
            <IconGitBranch />
            <strong style={{ fontSize: 15 }}>{title}</strong>
          </div>
          <button type="button" data-testid="branch-diff-modal-close-btn" onClick={onClose}>
            关闭 (Esc)
          </button>
        </header>

        {items.length > 1 && (
          <div className="node-conv-steps-bar branch-diff-switcher" data-testid="branch-diff-switcher">
            <span className="muted" style={{ fontSize: 12, flexShrink: 0 }}>
              切换分支：
            </span>
            {items.map((item) => {
              const active = activeItem?.lease.id === item.lease.id;
              const isConflict = item.lease.status === 'conflict';
              const isBlocked = item.lease.status === 'blocked';
              const isResolving = isConflict && item.lease.conflictResolveStatus === 'running';
              const isResolved = isConflict && item.lease.conflictResolveStatus === 'resolved';
              return (
                <button
                  key={item.lease.id}
                  type="button"
                  data-testid={`branch-switch-${item.lease.branchName ?? item.lease.id}`}
                  className={`node-conv-step-pill ${active ? 'active' : ''}`}
                  onClick={() => setSelectedLeaseId(item.lease.id)}
                >
                  {isConflict && (
                    <span
                      className={`branch-switch-dot ${isResolved ? 'resolved' : isResolving ? 'resolving' : 'conflict'}`}
                      title={isResolved ? '冲突已解·待合入' : isResolving ? 'AI 解冲突中' : '存在合入冲突'}
                    />
                  )}
                  {isBlocked && (
                    <span
                      className="branch-switch-dot blocked"
                      title={item.lease.blockedError?.message ?? '合并受阻'}
                    />
                  )}
                  <span className="mono">{item.lease.branchName ?? '工作分支'}</span>
                  <span className="muted">({item.label})</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="branch-diff-modal-body col">
          {activeItem ? (
            <>
              <BranchStatusBar
                lease={activeItem.lease}
                workspace={activeItem.workspace}
                owner={activeItem.lease.owner}
                hideDiffButton
                onBranchRemoved={() => {
                  if (items.length <= 1) onClose();
                }}
              />
              <BranchDiffView
                lease={activeItem.lease}
                work={activeItem.work ?? null}
                {...(onExtractDiffMaterial ? { onExtractDiffMaterial } : {})}
              />
            </>
          ) : (
            <div className="empty-state-box" style={{ margin: 'auto' }}>
              <strong>暂无活跃工作分支</strong>
              <span className="muted">请先拉取规划图或轻度流分支后再查看对比。</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
