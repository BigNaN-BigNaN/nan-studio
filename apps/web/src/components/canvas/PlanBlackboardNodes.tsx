import type { CanvasMaterialNode } from '@nan-studio/protocol';
import { Handle, type Node, type NodeProps, Position } from '@xyflow/react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { MarkdownView, parseMarkdownChecklist } from '../conversation/MarkdownView.js';
import { IconDocument, IconGitBranch } from '../Icons.js';
import {
  formatMaterialDisplayTitle,
  formatMaterialSnapshotSummary,
  getMaterialKindLabel,
} from './canvasSidecarStore.js';
import { isMarkdownMaterialBodyOverLimit, isMaterialBodyOverLimit } from './canvasViewModel.js';
import { fetchMaterialBlobText, fullBlob, fullText, type MaterialBodyEdit } from './materialContent.js';

export interface MaterialRfNodeData extends Record<string, unknown> {
  readonly kindTag: 'bbMaterial';
  readonly material: CanvasMaterialNode;
  readonly isChecked: boolean;
  readonly isMultiSelectActive: boolean;
  readonly isDimmed?: boolean;
  readonly onChecklistChange?: (id: string, edit: Extract<MaterialBodyEdit, { kind: 'check' }>) => void;
  readonly onUpdateMaterialTitle: (materialId: string, title: string) => void;
}

function formatMaterialSourceMeta(material: CanvasMaterialNode): string {
  if (material.source.kind === 'turn') {
    return '';
  }
  if (material.source.kind === 'artifact') {
    return material.source.path || `${material.source.mime} · ${material.source.size} B`;
  }
  if (material.snapshot.kind === 'text') return `${material.snapshot.text.length} 字符`;
  if (material.snapshot.kind === 'image' || material.snapshot.kind === 'files')
    return `${material.snapshot.items.length} ${material.snapshot.kind === 'image' ? '张图片' : '个文件'} · ${Math.ceil(material.snapshot.items.reduce((n, i) => n + i.blob.size, 0) / 1024)} KB`;
  if (material.source.kind !== 'diff') return '';
  const { relPath } = material.source;
  const { totalInsertions, totalDeletions } =
    material.snapshot.kind === 'diff' ? material.snapshot : { totalInsertions: 0, totalDeletions: 0 };
  return `${relPath} (+${totalInsertions}/-${totalDeletions})`;
}

export function PlanMaterialRfNode({ data, selected }: NodeProps<Node<MaterialRfNodeData>>) {
  const { material, isChecked, isMultiSelectActive, isDimmed = false, onUpdateMaterialTitle } = data;

  const { client } = useStudio();
  const [editingTitle, setEditingTitle] = useState(false);
  const [expandedLong, setExpandedLong] = useState(false);
  const [isLongContent, setIsLongContent] = useState(false);
  const [loadedFullText, setLoadedFullText] = useState<{
    readonly sha256: string;
    readonly text: string;
  } | null>(null);
  const [fullLoadError, setFullLoadError] = useState(false);
  const composing = useRef(false);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  const isMarkdownMaterial = material.snapshot.kind === 'text' || material.snapshot.kind === 'turn';
  const contentBlob = isMarkdownMaterial ? fullBlob(material) : undefined;
  const contentBlobSha = contentBlob?.sha256;

  useEffect(() => {
    if (!contentBlobSha) {
      setLoadedFullText(null);
      setFullLoadError(false);
      return;
    }
    let live = true;
    setFullLoadError(false);
    void fetchMaterialBlobText(client, contentBlobSha)
      .then((text) => {
        if (!live) return;
        setLoadedFullText({ sha256: contentBlobSha, text });
      })
      .catch(() => {
        if (!live) return;
        setFullLoadError(true);
      });
    return () => {
      live = false;
    };
  }, [client, contentBlobSha]);

  const inlineMarkdownText = isMarkdownMaterial ? fullText(material) : '';
  const waitingForBody = !!contentBlobSha && loadedFullText?.sha256 !== contentBlobSha;
  const edited = material.snapshot.kind === 'turn' && !!material.snapshot.editedBody;

  const resolvedMarkdownText =
    contentBlobSha && loadedFullText?.sha256 === contentBlobSha ? loadedFullText.text : inlineMarkdownText;

  const tasks = useMemo(
    () => (isMarkdownMaterial && !waitingForBody ? parseMarkdownChecklist(resolvedMarkdownText) : []),
    [isMarkdownMaterial, resolvedMarkdownText, waitingForBody],
  );
  const completed = tasks.filter((task) => task.checked).length;
  const summaryText = isMarkdownMaterial
    ? resolvedMarkdownText
    : formatMaterialSnapshotSummary(material, 600);
  const kindLabel = getMaterialKindLabel(material.source.kind);
  const displayTitle = formatMaterialDisplayTitle(material);
  const sourceMeta = formatMaterialSourceMeta(material);
  const hashShort = material.source.snapshotHash.slice(0, 8);

  useEffect(() => {
    if (editingTitle) {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    }
  }, [editingTitle]);

  const syncBodyMetrics = useCallback(() => {
    const el = bodyRef.current;
    if (!el) return;
    const wasClamped = el.classList.contains('is-clamped');
    if (wasClamped) el.classList.remove('is-clamped');
    const fullH = el.scrollHeight;
    if (wasClamped) el.classList.add('is-clamped');
    const exceeds = isMarkdownMaterial
      ? isMarkdownMaterialBodyOverLimit(fullH)
      : isMaterialBodyOverLimit(summaryText, fullH);
    setIsLongContent(exceeds);
    if (!exceeds) {
      setExpandedLong(false);
    }
  }, [isMarkdownMaterial, summaryText]);

  useLayoutEffect(() => {
    syncBodyMetrics();
    const el = bodyRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      syncBodyMetrics();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [syncBodyMetrics]);

  const commitTitle = () => {
    composing.current = false;
    const next = titleInputRef.current?.value.trim() ?? '';
    if (next) {
      onUpdateMaterialTitle(material.id, next);
    }
    setEditingTitle(false);
  };

  const showClamp = isLongContent && !expandedLong;
  const expandedPreview = isMarkdownMaterial && expandedLong;

  useLayoutEffect(() => {
    if (!expandedPreview && bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [expandedPreview]);

  return (
    <div
      className={`bb-material bb-material-${material.source.kind} ${selected ? 'is-selected' : ''} ${isChecked ? 'is-multi-selected' : ''} ${isDimmed ? 'is-focus-dimmed' : ''}`}
      style={{ width: material.width }}
      data-cm-type="bb-material"
      data-cm-id={material.id}
      data-material-id={material.id}
      data-testid={`canvas-material-${material.id}`}
    >
      {isMultiSelectActive && isChecked && (
        <div className="bb-select-check" aria-hidden="true">
          ✓
        </div>
      )}
      <Handle type="target" position={Position.Left} id="in" isConnectable={false} />
      <Handle
        type="source"
        position={Position.Right}
        id="ref-out"
        isConnectable={false}
        className="bb-material-ref-handle"
      />

      <div className="bb-material-top">
        <span className={`bb-material-kind-badge is-${material.source.kind}`}>
          {material.source.kind === 'diff' ? <IconGitBranch /> : <IconDocument />}
          {kindLabel}
        </span>
        {edited && <span className="material-edited">已编辑</span>}
        {!!tasks.length && (
          <span
            className={`material-progress ${completed === tasks.length ? 'is-complete' : ''}`}
            title={`已完成 ${completed} 项，共 ${tasks.length} 项`}
          >
            {completed === tasks.length ? '✓ ' : ''}
            {completed}/{tasks.length}
          </span>
        )}
        <span className="bb-material-hash mono" title={`固定版本快照 ${material.source.snapshotHash}`}>
          #{hashShort}
        </span>
      </div>

      <div className="bb-material-title-row">
        {editingTitle ? (
          <input
            ref={titleInputRef}
            type="text"
            className="bb-material-title-input nodrag nopan nowheel"
            aria-label="素材标题"
            defaultValue={displayTitle}
            onMouseDown={(ev) => ev.stopPropagation()}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
            onBlur={commitTitle}
            onKeyDown={(ev) => {
              if (composing.current || ev.nativeEvent.isComposing || ev.keyCode === 229) return;
              if (ev.key === 'Enter') {
                ev.preventDefault();
                commitTitle();
              } else if (ev.key === 'Escape') {
                ev.preventDefault();
                setEditingTitle(false);
              }
            }}
          />
        ) : (
          <button
            type="button"
            className="bb-material-title-btn nodrag nopan"
            title="点击重命名素材"
            onClick={(ev) => {
              ev.stopPropagation();
              setEditingTitle(true);
            }}
          >
            {displayTitle}
          </button>
        )}
      </div>

      {sourceMeta && (
        <div className="bb-material-source-meta mono" title={sourceMeta}>
          {sourceMeta}
        </div>
      )}

      <div
        ref={bodyRef}
        className={`bb-material-body ${isMarkdownMaterial ? 'is-markdown' : ''} ${showClamp ? 'is-clamped' : ''} ${expandedPreview ? 'is-expanded nowheel nodrag nopan' : ''}`.trim()}
        data-testid={`material-body-${material.id}`}
      >
        {material.snapshot.kind === 'image' ? (
          <img
            className="mat-thumb"
            alt={material.title}
            src={client.getBlobUrl(material.snapshot.items[0]!.blob.sha256)}
          />
        ) : material.snapshot.kind === 'diff' ? (
          material.snapshot.files.slice(0, 4).map((f) => (
            <div key={f.path}>
              {f.path}{' '}
              <strong>
                +{f.insertions} −{f.deletions}
              </strong>
            </div>
          ))
        ) : isMarkdownMaterial ? (
          waitingForBody && !fullLoadError ? (
            '正在加载完整内容…'
          ) : (
            <MarkdownView
              text={resolvedMarkdownText}
              className="bb-material-md"
              checklist={{
                disabled: waitingForBody || !data.onChecklistChange,
                onChange: (item, checked) =>
                  data.onChecklistChange?.(material.id, {
                    kind: 'check',
                    source: resolvedMarkdownText,
                    ...(contentBlobSha ? { sourceBlobSha: contentBlobSha } : {}),
                    item,
                    checked,
                  }),
              }}
            />
          )
        ) : (
          summaryText
        )}
      </div>

      {fullLoadError && contentBlobSha && (
        <button
          type="button"
          className="bb-material-expand-btn bb-material-retry-btn nodrag nopan"
          data-testid={`material-retry-${material.id}`}
          onClick={(ev) => {
            ev.stopPropagation();
            setFullLoadError(false);
            void fetchMaterialBlobText(client, contentBlobSha)
              .then((text) => setLoadedFullText({ sha256: contentBlobSha, text }))
              .catch(() => setFullLoadError(true));
          }}
        >
          完整内容加载失败，点击重试
        </button>
      )}

      {isLongContent && (
        <button
          type="button"
          className="bb-material-expand-btn nodrag nopan"
          data-testid={`material-expand-${material.id}`}
          onClick={(ev) => {
            ev.stopPropagation();
            setExpandedLong((v) => !v);
          }}
        >
          {expandedLong ? '收起' : '展开预览'}
        </button>
      )}
    </div>
  );
}
