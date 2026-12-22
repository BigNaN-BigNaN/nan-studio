import type { CanvasMaterialNode } from '@nan-studio/protocol';
import { Handle, type Node, type NodeProps, Position } from '@xyflow/react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { IconDocument, IconGitBranch } from '../Icons.js';
import { formatMaterialSnapshotSummary, getMaterialKindLabel } from './canvasSidecarStore.js';
import { isMaterialBodyOverLimit } from './canvasViewModel.js';

export interface MaterialRfNodeData extends Record<string, unknown> {
  readonly kindTag: 'bbMaterial';
  readonly material: CanvasMaterialNode;
  readonly isChecked: boolean;
  readonly isMultiSelectActive: boolean;
  readonly isDimmed?: boolean;
  readonly onUpdateMaterialTitle: (materialId: string, title: string) => void;
}

function formatMaterialSourceMeta(material: CanvasMaterialNode): string {
  if (material.source.kind === 'turn') {
    return `轮次 #${material.source.turnIndex + 1}`;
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
  const composing = useRef(false);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  const summaryText = formatMaterialSnapshotSummary(material, 600);
  const kindLabel = getMaterialKindLabel(material.source.kind);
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
    const exceeds = isMaterialBodyOverLimit(summaryText, fullH);
    setIsLongContent(exceeds);
    if (!exceeds) {
      setExpandedLong(false);
    }
  }, [summaryText]);

  useLayoutEffect(() => {
    syncBodyMetrics();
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
            defaultValue={material.title}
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
            {material.title}
          </button>
        )}
      </div>

      <div className="bb-material-source-meta mono" title={sourceMeta}>
        {sourceMeta}
      </div>

      <div
        ref={bodyRef}
        className={`bb-material-body ${showClamp ? 'is-clamped' : ''}`}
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
        ) : (
          summaryText
        )}
      </div>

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
