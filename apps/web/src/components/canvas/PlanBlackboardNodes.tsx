import type { CanvasCardDisplayState, CanvasMaterialNode } from '@nan-studio/protocol';
import { Handle, type Node, type NodeProps, Position, useUpdateNodeInternals } from '@xyflow/react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { MarkdownView, parseMarkdownChecklist } from '../conversation/MarkdownView.js';
import { IconDocument, IconGitBranch } from '../Icons.js';
import { CardBodyToggle } from './CardBodyToggle.js';
import { CardResizeGrip, type ResizeCard } from './CardResizeGrip.js';
import {
  formatMaterialDisplayTitle,
  formatMaterialSnapshotSummary,
  getMaterialKindLabel,
} from './canvasSidecarStore.js';
import { isMarkdownMaterialBodyOverLimit, isMaterialBodyOverLimit } from './canvasViewModel.js';
import { fetchMaterialBlobText, fullBlob, fullText, type MaterialBodyEdit } from './materialContent.js';
import { isMarkdownFile, isPicture, pictureUrl } from './materialPreview.js';

export interface MaterialRfNodeData extends Record<string, unknown> {
  readonly kindTag: 'bbMaterial';
  readonly onSize: ResizeCard;
  readonly display: CanvasCardDisplayState;
  readonly onDisplay: (id: string, patch: CanvasCardDisplayState) => void;
  readonly material: import('./canvasSidecarStore.js').LocalMaterial;
  readonly region?: import('./canvasQueries.js').Region | undefined;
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
  const m = data.material;
  if (!('snapshot' in m))
    return (
      <div
        className={`bb-material is-card-collapsed bb-material-${m.kind}`}
        data-cm-type="bb-material"
        data-cm-id={m.id}
        style={data.display.compactSize ?? { width: Math.min(288, m.width) }}
        data-material-id={m.id}
        data-testid={`canvas-material-${m.id}`}
      >
        <Handle type="target" position={Position.Left} id="in" isConnectable={false} />
        <header className="bb-material-top">
          <CardBodyToggle
            expanded={!data.display.collapsed}
            label={data.display.collapsed ? '展开素材' : '收起素材'}
            onToggle={() => data.onDisplay(m.id, { collapsed: !data.display.collapsed })}
          />
          <span className="bb-material-kind-badge">{getMaterialKindLabel(m.kind)}</span>
          <span className="plan-work-collapsed-title" title={m.title}>
            {m.title}
          </span>
        </header>
        <CardResizeGrip onSize={data.onSize} minHeight={46} />
        {!data.display.collapsed &&
          (data.region?.pending.get('material-body')?.kind === 'failed' ? (
            <button
              type="button"
              className="canvas-region nodrag nopan"
              onClick={() => {
                const state = data.region?.pending.get('material-body');
                if (state?.kind === 'failed') state.retry();
              }}
            >
              加载失败，重试
            </button>
          ) : (
            <span className="canvas-region">正在加载…</span>
          ))}
        <Handle type="source" position={Position.Right} id="ref-out" isConnectable={false} />
      </div>
    );
  return <LoadedMaterial data={{ ...data, material: m }} selected={selected} />;
}
function LoadedMaterial({
  data,
  selected,
}: {
  data: MaterialRfNodeData & { material: CanvasMaterialNode };
  selected: boolean;
}) {
  const { material, isChecked, isMultiSelectActive, isDimmed = false, onUpdateMaterialTitle } = data;

  const { client } = useStudio();
  const [editingTitle, setEditingTitle] = useState(false);
  const renameTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(renameTimer.current), []);
  const expandedLong = !!data.display.bodyExpanded;
  const collapsed = !!data.display.collapsed;
  const updateNodeInternals = useUpdateNodeInternals();

  const [isLongContent, setIsLongContent] = useState(false);
  const [loadedFullText, setLoadedFullText] = useState<{
    readonly sha256: string;
    readonly text: string;
  } | null>(null);
  const [fullLoadError, setFullLoadError] = useState(false);
  const composing = useRef(false);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  const snap = material.snapshot;
  const file = snap.kind === 'files' && snap.items.length === 1 ? snap.items[0] : undefined;
  const picture =
    snap.kind === 'image' ? snap.items[0] : snap.kind === 'files' ? snap.items.find(isPicture) : undefined;
  const mdFile = file && isMarkdownFile(file) ? file : undefined;
  const isMarkdownMaterial = !!mdFile || snap.kind === 'text' || snap.kind === 'turn';
  const contentBlob = mdFile?.blob ?? (isMarkdownMaterial ? fullBlob(material) : undefined);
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
    const exceeds =
      !picture &&
      (isMarkdownMaterial
        ? isMarkdownMaterialBodyOverLimit(fullH)
        : isMaterialBodyOverLimit(summaryText, fullH));
    setIsLongContent(exceeds);
  }, [isMarkdownMaterial, summaryText, picture]);

  useLayoutEffect(() => {
    updateNodeInternals(material.id);
    if (collapsed) return undefined;
    syncBodyMetrics();
    const el = bodyRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      syncBodyMetrics();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [syncBodyMetrics, collapsed, updateNodeInternals, material.id]);

  const commitTitle = () => {
    composing.current = false;
    const next = titleInputRef.current?.value.trim() ?? '';
    if (next) {
      onUpdateMaterialTitle(material.id, next);
    }
    setEditingTitle(false);
  };

  const showClamp = isLongContent && !expandedLong && !data.display.expandedSize;
  const manual = collapsed ? data.display.compactSize : data.display.expandedSize;
  const expandedPreview = isMarkdownMaterial && (expandedLong || !!manual);

  useLayoutEffect(() => {
    if (!expandedPreview && bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [expandedPreview]);

  return (
    <div
      className={`bb-material ${collapsed ? 'is-card-collapsed' : ''} bb-material-${material.source.kind} ${selected ? 'is-selected' : ''} ${isChecked ? 'is-multi-selected' : ''} ${isDimmed ? 'is-focus-dimmed' : ''}`}
      style={manual ?? { width: collapsed ? Math.min(288, material.width) : material.width }}
      data-sized={manual ? 'true' : undefined}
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
        <CardBodyToggle
          expanded={!collapsed}
          label={collapsed ? '展开素材' : '收起素材'}
          onToggle={() => data.onDisplay(material.id, { collapsed: !collapsed })}
        />
        <span className={`bb-material-kind-badge is-${material.source.kind}`}>
          {material.source.kind === 'diff' ? <IconGitBranch /> : <IconDocument />}
          {kindLabel}
        </span>
        {!collapsed && edited && <span className="material-edited">已编辑</span>}
        {!!tasks.length && (
          <span
            className={`material-progress ${completed === tasks.length ? 'is-complete' : ''}`}
            title={`已完成 ${completed} 项，共 ${tasks.length} 项`}
          >
            {completed === tasks.length ? '✓ ' : ''}
            {completed}/{tasks.length}
          </span>
        )}
        {collapsed ? (
          <span className="plan-work-collapsed-title" title={displayTitle}>
            {displayTitle}
          </span>
        ) : (
          <span className="bb-material-hash mono" title={`固定版本快照 ${material.source.snapshotHash}`}>
            #{hashShort}
          </span>
        )}
      </div>
      <CardResizeGrip onSize={data.onSize} minHeight={collapsed ? 46 : 112} />
      {!collapsed && (
        <div className={manual ? 'canvas-sized-body nowheel nodrag nopan' : 'canvas-auto-body'}>
          {' '}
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
                  // Keep the title mounted for the second click that opens the material.
                  window.clearTimeout(renameTimer.current);
                  if (ev.detail === 0) setEditingTitle(true);
                  else if (ev.detail === 1)
                    renameTimer.current = window.setTimeout(() => setEditingTitle(true), 300);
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
            {picture ? (
              <img
                className="mat-thumb"
                alt={material.title}
                src={pictureUrl(client.getBlobUrl(picture.blob.sha256), picture)}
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
                    disabled: !!mdFile || waitingForBody || !data.onChecklistChange,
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
          {!manual && (isLongContent || expandedLong) && (
            <button
              type="button"
              className="bb-material-expand-btn nodrag nopan"
              data-testid={`material-expand-${material.id}`}
              onClick={(ev) => {
                ev.stopPropagation();
                data.onDisplay(material.id, { bodyExpanded: !expandedLong });
              }}
            >
              {expandedLong ? '收起' : '展开预览'}
            </button>
          )}
        </div>
      )}{' '}
    </div>
  );
}
