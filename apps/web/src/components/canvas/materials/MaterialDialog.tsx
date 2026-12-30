import {
  type Attachment,
  type CanvasMaterialNode,
  collectMaterialSourceRefs,
  type ExtractedMaterialDraft,
  IMAGE_LIMITS,
  isWebFile,
  makeAssistantNodeRunId,
  type PlanId,
  type RunId,
  type TurnRecord,
  type WorkspaceId,
  webMaterialFiles,
} from '@nan-studio/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ContextMenuItem } from '../../../interaction/contextMenuModel.js';
import { useStudio } from '../../../studio/StudioContext.js';
import { parseUnifiedDiffRows } from '../../branch/BranchDiffView.js';
import {
  type MarkdownChecklistItem,
  MarkdownView,
  setMarkdownChecklistItem,
} from '../../conversation/MarkdownView.js';
import { ModelBadge } from '../../engines/ModelBadge.js';
import type { CanvasNode } from '../display/canvasDisplayTypes.js';
import { formatMaterialDisplayTitle, getMaterialKindLabel } from '../display/canvasSidecarStore.js';
import { extractNodeArtifacts, extractNodeRunId } from '../review/gateReviewModel.js';
import {
  customDraft,
  fetchMaterialBlobText,
  fullBlob,
  fullText,
  type MaterialBodyEdit,
} from './materialContent.js';
import { isMarkdownFile, isPicture, pictureUrl } from './materialPreview.js';
import { WebDocument } from './WebMaterial.js';
import { webEntry, webPath } from './webFiles.js';
import './material.css';

type Mode = 'text' | 'image' | 'files' | 'turn' | 'latest' | 'diff' | 'detail';
export interface MaterialAction {
  mode: Mode;
  node?: CanvasNode;
  step?: string;
  material?: CanvasMaterialNode;
  files?: File[];
  initialText?: string;
  anchor?: { x: number; y: number; centered?: boolean };
}
export function materialMenu(
  open: (v: MaterialAction) => void,
  base: Omit<MaterialAction, 'mode'>,
  delivery?: { count: number; open: () => void },
): ContextMenuItem {
  const n = base.node;
  const children: ContextMenuItem[] = [];
  function item(mode: Mode, label: string, subtitle?: string) {
    children.push({
      kind: 'item',
      id: `material-${mode}`,
      label,
      subtitle,
      onSelect: () => open({ ...base, mode }),
    });
  }
  if (!n) item('text', '文本素材', '记录笔记、摘录或参考说明');
  if (n && n.kind !== 'branch_fork') {
    item('latest', n.kind === 'work' && !base.step ? '最终交付结论' : '最新回复');
    item('turn', n.kind === 'work' && !base.step ? '选择步骤与轮次…' : '选择对话轮次…');
  }
  if (delivery)
    children.push({
      kind: 'item',
      id: 'delivery-files',
      label: `交付文件（${delivery.count}）`,
      onSelect: delivery.open,
    });
  item(
    'files',
    !n ? '文件组' : n.kind === 'work' ? '选择产物或文件…' : '选择文件…',
    n ? undefined : '引入本地或工作区文件作为引用',
  );
  item('image', n ? '图片与对话附件…' : '图片组', n ? undefined : '引入截图、原型或视觉参考');
  if ((n?.kind === 'work' && n.workId) || (n && 'leaseId' in n && n.leaseId)) item('diff', '代码改动…');
  return { kind: 'submenu', id: 'material-menu', label: n ? '切出素材' : '新建素材', children };
}
interface Choice {
  label: string;
  runId?: RunId;
  artifacts: readonly Attachment[];
}
export function MaterialSourcesBar({
  material,
  allMaterials,
  planNodes,
  onLocate,
}: {
  readonly material: CanvasMaterialNode | undefined;
  readonly allMaterials?: readonly CanvasMaterialNode[] | undefined;
  readonly planNodes?: readonly CanvasNode[] | undefined;
  readonly onLocate: (target: { readonly kind: 'node' | 'material'; readonly id: string }) => void;
}) {
  const sourceRefs = material ? collectMaterialSourceRefs(material.source) : { nodeIds: [], materialIds: [] };
  if (sourceRefs.nodeIds.length === 0 && sourceRefs.materialIds.length === 0) return null;
  return (
    <div className="material-sources" data-testid="material-sources">
      {sourceRefs.nodeIds.map((nid) => {
        const targetNode = planNodes?.find((n) => n.id === nid);
        if (planNodes && !targetNode) {
          return (
            <span
              key={`node-${nid}`}
              className="material-source-missing"
              data-testid={`missing-source-node-${nid}`}
            >
              原节点已移除
            </span>
          );
        }
        return (
          <button
            key={`node-${nid}`}
            type="button"
            data-testid={`locate-source-node-${nid}`}
            onClick={() => onLocate({ kind: 'node', id: nid })}
          >
            定位来源{targetNode ? ` · ${targetNode.title}` : ''}
            {material &&
            'deliveryRound' in material.source &&
            material.source.deliveryRound &&
            nid === material.source.planNodeId
              ? ' · 第 ' + material.source.deliveryRound + ' 轮'
              : ''}
            {material?.source.kind === 'turn' && nid === material.source.planNodeId
              ? ` · 第 ${material.source.turnIndex + 1} 轮`
              : ''}
          </button>
        );
      })}
      {sourceRefs.materialIds.map((mid) => {
        const targetMat = allMaterials?.find((item) => item.id === mid);
        if (allMaterials && !targetMat) {
          return (
            <span
              key={`mat-${mid}`}
              className="material-source-missing"
              data-testid={`missing-source-material-${mid}`}
            >
              原素材已移除
            </span>
          );
        }
        return (
          <button
            key={`mat-${mid}`}
            type="button"
            data-testid={`locate-source-material-${mid}`}
            onClick={() => onLocate({ kind: 'material', id: mid })}
          >
            定位来源素材{targetMat ? ` · ${formatMaterialDisplayTitle(targetMat)}` : ''}
          </button>
        );
      })}
    </div>
  );
}

export function MaterialDialog({
  action,
  planId,
  workspaceId,
  allMaterials,
  planNodes,
  onClose,
  onSave,
  onEditMaterial,
  onDerive,
  onLocate,
}: {
  action: MaterialAction;
  planId: PlanId;
  workspaceId: WorkspaceId | undefined;
  allMaterials?: readonly CanvasMaterialNode[];
  planNodes?: readonly CanvasNode[];
  onClose: () => void;
  onSave: (d: ExtractedMaterialDraft) => void;
  onEditMaterial: (options: { edit?: MaterialBodyEdit; title?: string }) => Promise<boolean>;
  onDerive: (m: CanvasMaterialNode) => void;
  onLocate: (target: { readonly kind: 'node' | 'material'; readonly id: string }) => void;
}) {
  const { client } = useStudio();
  const { node, step, material: m } = action;
  const [mode, setMode] = useState(action.mode);
  const allowTypeChange = action.mode === 'text' && !node && !m && action.initialText === undefined;
  const snap = m?.snapshot;
  const [title, setTitle] = useState(m ? formatMaterialDisplayTitle(m) : '');
  const [text, setText] = useState(m ? fullText(m) : (action.initialText ?? ''));
  const [preview, setPreview] = useState(false);
  const [copy, setCopy] = useState(false);
  const initialTitle = useRef(title);
  const [fileGroup, setFileGroup] = useState<File[]>(action.mode === 'files' ? (action.files ?? []) : []);
  const [images, setImages] = useState<File[]>(action.mode === 'image' ? (action.files ?? []) : []);
  const [files, setFiles] =
    mode === 'image' ? ([images, setImages] as const) : ([fileGroup, setFileGroup] as const);
  const [paths, setPaths] = useState('');
  const [choices, setChoices] = useState<Choice[]>([]);
  const [choice, setChoice] = useState(0);
  const [turnEngine, setTurnEngine] = useState<import('@nan-studio/protocol').EngineId>();
  const [turns, setTurns] = useState<readonly TurnRecord[]>([]);
  const webFiles = useMemo(() => (m ? webMaterialFiles(m) : []), [m]);
  const [index, setIndex] = useState(() => {
    const entry = webEntry(webFiles) ?? webFiles.find(isWebFile);
    return entry ? webFiles.indexOf(entry) : 0;
  });
  const page = webFiles[index];
  const [diffFiles, setDiffFiles] = useState<string[]>([]);
  const [selected, setSelected] = useState<Attachment[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const current = choices[choice];
  const runId = current?.runId;
  const workId = node?.kind === 'work' ? node.workId : undefined;
  const leaseId = node && 'leaseId' in node ? node.leaseId : undefined;
  const isText = mode === 'text' || copy;
  const isEditableMaterial = !copy && (snap?.kind === 'text' || snap?.kind === 'turn');
  const isEdited = snap?.kind === 'turn' && !!snap.editedBody;
  const [version, setVersion] = useState<'current' | 'original'>('current');
  const [bodyDraft, setBodyDraft] = useState<{ kind: 'edit'; text: string } | { kind: 'restore' } | null>(
    null,
  );
  const [blobBody, setBlobBody] = useState<{
    sha: string;
    result: { ok: true; text: string } | { ok: false };
  } | null>(null);
  const [bodyRetry, retryBody] = useState(0);
  const visibleVersion = bodyDraft?.kind === 'restore' ? 'original' : version;
  const bodySha = isEditableMaterial && m ? fullBlob(m, visibleVersion)?.sha256 : undefined;
  const bodyResult = blobBody?.sha === bodySha ? blobBody?.result : undefined;
  const bodyPending = !!bodySha && !bodyResult;
  const bodyFailed = !!bodySha && bodyResult?.ok === false;
  const visibleBody = bodySha
    ? bodyResult?.ok
      ? bodyResult.text
      : ''
    : m
      ? fullText(m, visibleVersion)
      : '';
  const renderedBody = bodyDraft?.kind === 'edit' ? bodyDraft.text : visibleBody;
  const bodyBlocked = bodyPending || bodyFailed;
  const originalView = visibleVersion === 'original';
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry the same blob after a failed request.
  useEffect(() => {
    if (!bodySha) return;
    let live = true;
    void fetchMaterialBlobText(client, bodySha).then(
      (loaded) => {
        if (live) setBlobBody({ sha: bodySha, result: { ok: true, text: loaded } });
      },
      () => {
        if (live) setBlobBody({ sha: bodySha, result: { ok: false } });
      },
    );
    return () => {
      live = false;
    };
  }, [bodyRetry, bodySha, client]);

  function checkBody(item: MarkdownChecklistItem, checked: boolean) {
    const source = renderedBody;
    if (bodyDraft?.kind === 'edit') {
      setBodyDraft({ kind: 'edit', text: setMarkdownChecklistItem(source, item, checked) });
      return;
    }
    void onEditMaterial({
      edit: { kind: 'check', source, item, checked, ...(bodySha ? { sourceBlobSha: bodySha } : {}) },
    }).then(
      (saved) => {
        if (!saved) setError('未能保存勾选，请重试。');
      },
      (e: Error) => setError(e.message),
    );
  }
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    if (el.hasAttribute('data-preview')) el.focus();
    return () => el.close();
  }, []);
  useEffect(() => {
    if (!node || mode === 'detail' || mode === 'text') return;
    let live = true;
    async function load() {
      if (mode === 'diff') {
        const res = leaseId
          ? await client.getLeaseDiffSummary(leaseId)
          : workId
            ? await client.getWorkDiffSummary(workId)
            : null;
        if (!res?.ok) throw new Error(res?.error.message ?? '没有可用分支');
        if (live) setDiffFiles(res.value.files.map((f) => f.path));
        return;
      }
      if (workId) {
        const result = await client.getWork(workId);
        if (!result.ok) throw new Error('未找到这份工作记录，查看副本可能未包含步骤详情。');
        const w = result.value;
        const list = w.plan.nodes
          .filter((n) => !step || n.id === step)
          .map((n) => {
            const state = w.nodes[n.id];
            const rid = extractNodeRunId(state);
            return {
              label: n.name,
              ...(rid ? { runId: rid } : {}),
              artifacts: extractNodeArtifacts(state).map((blob, i) => ({
                blob,
                name: `${n.name} · 产物 ${i + 1}`,
              })),
            };
          })
          .filter((v) => (mode === 'files' ? v.artifacts.length : v.runId));
        if (live) setChoices(list.reverse());
        return;
      }
      const id =
        node?.kind === 'run'
          ? node.runId
          : node?.kind === 'root' || node?.kind === 'planner'
            ? makeAssistantNodeRunId(planId, node.id, node.kind === 'root' ? node.id : null)
            : undefined;
      if (live && id) setChoices([{ label: node!.title, runId: id, artifacts: [] }]);
    }
    void load().catch((e) => {
      if (live) setError(String(e.message));
    });
    return () => {
      live = false;
    };
  }, [client, node, step, mode, workId, leaseId, planId]);
  useEffect(() => {
    if (!runId || mode === 'files') return;
    let live = true;
    setLoading(true);
    void client
      .getRun(runId)
      .then((r) => {
        if (!live) return;
        if (r.ok) {
          setTurnEngine(r.value.config.engine);
          setTurns(
            r.value.turns
              .filter((t) => t.status === 'completed')
              .slice()
              .reverse(),
          );
        } else setError('未找到原始对话，请确认该会话仍在当前环境中。');
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [client, runId, mode]);
  useEffect(() => {
    if (!m || copy || isEditableMaterial) return;
    if (snap?.kind === 'files' && snap.items[index] && isPicture(snap.items[index]!)) {
      setLoading(false);
      return;
    }
    const blob = snap?.kind === 'files' ? snap.items[index]?.blob : fullBlob(m);
    if (!blob) return;
    let live = true;
    setText('');
    setLoading(true);
    void client
      .fetchBlob(blob.sha256)
      .then((res) => {
        if (!live) return;
        if (!res.ok) {
          setError(res.error.message);
          return;
        }
        try {
          if (res.value.bytes.slice(0, 4096).includes(0)) throw Error();
          setText(new TextDecoder('utf8', { fatal: true }).decode(res.value.bytes));
        } catch {
          setText('二进制文件，请下载原件查看。');
        }
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [client, m, snap, index, copy, isEditableMaterial]);
  const available = mode === 'image' ? turns.flatMap((t) => t.images ?? []) : (current?.artifacts ?? []);
  async function save() {
    if (busy || bodyBlocked) return;
    setBusy(true);
    setError('');
    try {
      if (m && !copy) {
        if (bodyDraft?.kind === 'edit' && !bodyDraft.text.trim()) throw Error('请输入正文');
        const edit: MaterialBodyEdit | undefined =
          bodyDraft?.kind === 'edit'
            ? { kind: 'text', text: bodyDraft.text }
            : bodyDraft?.kind === 'restore'
              ? { kind: 'restore' }
              : undefined;
        const saved = await onEditMaterial({
          ...(edit ? { edit } : {}),
          ...(title.trim() !== initialTitle.current && title.trim() ? { title: title.trim() } : {}),
        });
        if (!saved) throw Error('未能保存素材，请重试。');
        onClose();
        return;
      }
      let draft: ExtractedMaterialDraft;
      if (isText) {
        if (!text.trim()) throw Error('请输入正文');
        draft = await customDraft(title.trim() || text.split('\n')[0]?.slice(0, 40) || '文本', {
          kind: 'text',
          text,
        });
      } else if (m) draft = m;
      else if (mode === 'files' || mode === 'image') {
        const items = [...selected];
        for (const path of (mode === 'files' ? paths : '')
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean)) {
          const res = await client.extractPlanMaterial(planId, {
            kind: 'artifact',
            path,
            ...(leaseId ? { leaseId } : workId ? { workId } : workspaceId ? { workspaceId } : {}),
          });
          if (!res.ok) throw Error(res.error.message);
          const s = res.value.source;
          if (s.kind !== 'artifact' || !s.blobRef) throw Error('无法保存文件快照');
          items.push({ blob: s.blobRef, name: path });
        }
        if (mode === 'image' && items.length + files.length > IMAGE_LIMITS.MAX_IMAGES_PER_TURN)
          throw Error('每组最多 8 张图片');
        for (const f of files) {
          if (mode === 'image' && !IMAGE_LIMITS.ALLOWED_MIMES.some((x) => x === f.type))
            throw Error('仅支持 PNG、JPEG、WebP 或 GIF');
          if (f.size > IMAGE_LIMITS.MAX_BYTES_PER_IMAGE) throw Error('单个文件不能超过 20 MB');
          const res = await client.uploadBlob(
            new Uint8Array(await f.arrayBuffer()),
            f.type || 'application/octet-stream',
          );
          if (!res.ok) throw Error(res.error.message);
          items.push({ blob: res.value, name: f.webkitRelativePath || f.name });
        }
        if (!items.length) throw Error('请先选择内容');
        if (
          mode === 'image' &&
          items.reduce((n, item) => n + item.blob.size, 0) > IMAGE_LIMITS.MAX_TOTAL_IMAGE_BYTES
        )
          throw Error('图片总大小不能超过 64 MB');
        draft = await customDraft(title.trim() || items[0]?.name || '素材', { kind: mode, items }, node?.id);
      } else {
        if (!node) throw Error('来源节点不可用');
        const turn = turns[index];
        if (mode === 'latest' && node.kind === 'work' && !step && node.deliverySummary) {
          draft = await customDraft(
            title.trim() || `${node.title} · 交付结论`,
            { kind: 'text', text: node.deliverySummary },
            node.id,
          );
        } else {
          if (mode !== 'diff' && (!runId || !turn)) throw Error('暂无已完成轮次');
          const path = diffFiles[index - 1];
          const res = await client.extractPlanMaterial(planId, {
            ...(mode === 'diff'
              ? {
                  kind: 'diff' as const,
                  ...(leaseId ? { leaseId } : workId ? { workId } : {}),
                  ...(path ? { path } : {}),
                }
              : { kind: 'turn' as const, runId: runId!, turnId: turn!.turnId }),
            planNodeId: node.id,
            ...(title.trim() ? { title: title.trim() } : {}),
          });
          if (!res.ok) throw Error(res.error.message);
          draft = res.value;
        }
      }
      if (!dialog.current?.open) return;
      onSave({ ...draft, title: title.trim() || draft.title });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  const heading =
    m && !copy
      ? webFiles.length === 1 && page && isWebFile(page)
        ? '网页'
        : getMaterialKindLabel(m.source.kind)
      : isText
        ? '文本'
        : mode === 'diff'
          ? '代码改动'
          : mode === 'image'
            ? '图片'
            : mode === 'files'
              ? '文件'
              : '对话结论';
  const file = snap?.kind === 'files' ? snap.items[index] : undefined;
  const image = snap?.kind === 'image' ? snap.items[index] : file && isPicture(file) ? file : undefined;
  const download =
    snap?.kind === 'files'
      ? snap.items[index]?.blob
      : snap?.kind === 'artifact' && m?.source.kind === 'artifact'
        ? m.source.blobRef
        : undefined;
  const isPreview = !!m && !copy && !isEditableMaterial;
  const canSummary = mode === 'latest' && node?.kind === 'work' && !step && node.deliverySummary;
  return (
    <dialog
      ref={dialog}
      className="material-dialog"
      data-mode={mode}
      data-preview={isPreview || undefined}
      aria-label={heading}
      onCancel={onClose}
      onKeyDown={(ev) => ev.stopPropagation()}
      onPaste={(e) => {
        if (mode === 'image' && e.clipboardData.files.length) {
          e.preventDefault();
          setFiles([...files, ...e.clipboardData.files]);
        }
      }}
    >
      <header>
        <strong>{heading}</strong>
        <input
          placeholder="素材标题"
          title="编辑素材标题"
          aria-label="素材标题"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        {isPreview && download && (
          <a href={client.getBlobUrl(download.sha256)} download={file?.name ?? m.title}>
            下载原件
          </a>
        )}
        {isPreview && image && !file && (
          <a href={client.getBlobUrl(image.blob.sha256)} target="_blank" rel="noreferrer">
            查看原图
          </a>
        )}
        <button type="button" onClick={onClose}>
          关闭
        </button>
      </header>
      <section>
        {allowTypeChange && (
          <fieldset className="material-mode-switch" aria-label="素材类型">
            {(
              [
                ['text', '文本'],
                ['files', '文件组'],
                ['image', '图片组'],
              ] as const
            ).map(([kind, label]) => (
              <button
                type="button"
                key={kind}
                aria-pressed={mode === kind}
                disabled={busy}
                onClick={() => {
                  setMode(kind);
                  setError('');
                }}
              >
                {label}
              </button>
            ))}
          </fieldset>
        )}
        {node && (
          <small>
            来源 · {node.title}
            {!canSummary && current && current.label !== node.title ? ` / ${current.label}` : ''}
          </small>
        )}
        {snap && 'truncated' in snap && snap.truncated && snap.kind !== 'turn' && !fullBlob(m!) && (
          <small>旧快照只包含已保存的部分内容。</small>
        )}
        <MaterialSourcesBar
          material={m}
          allMaterials={allMaterials}
          planNodes={planNodes}
          onLocate={onLocate}
        />
        {isEditableMaterial ? (
          <>
            <div className="material-body-tools">
              {isEdited && <span className="material-edited">已编辑</span>}
              {isEdited && !bodyDraft && (
                <fieldset aria-label="正文版本" className="material-body-tools material-versions">
                  <button
                    type="button"
                    aria-pressed={version === 'current'}
                    onClick={() => setVersion('current')}
                  >
                    当前版本
                  </button>
                  <button
                    type="button"
                    aria-pressed={version === 'original'}
                    onClick={() => setVersion('original')}
                  >
                    原始版本
                  </button>
                </fieldset>
              )}
              {!originalView && !bodyDraft && (
                <button
                  type="button"
                  disabled={busy || bodyBlocked}
                  onClick={() => {
                    setBodyDraft({ kind: 'edit', text: visibleBody });
                    setPreview(false);
                  }}
                >
                  编辑正文
                </button>
              )}
              {bodyDraft?.kind === 'edit' && (
                <button type="button" onClick={() => setPreview(!preview)}>
                  {preview ? '继续编辑' : '预览排版'}
                </button>
              )}
              {isEdited && !bodyDraft && (
                <button
                  type="button"
                  disabled={busy || bodyBlocked}
                  onClick={() => setBodyDraft({ kind: 'restore' })}
                >
                  恢复原始版本
                </button>
              )}
            </div>
            {bodyPending ? (
              <p role="status">正在加载完整内容…</p>
            ) : bodyFailed ? (
              <div role="alert" className="material-body-tools">
                完整内容加载失败
                <button
                  type="button"
                  onClick={() => {
                    setBlobBody(null);
                    retryBody((attempt) => attempt + 1);
                  }}
                >
                  重试
                </button>
              </div>
            ) : bodyDraft?.kind === 'edit' && !preview ? (
              <textarea
                aria-label="素材正文"
                value={bodyDraft.text}
                onChange={(e) => setBodyDraft({ kind: 'edit', text: e.target.value })}
              />
            ) : (
              <MarkdownView
                text={renderedBody}
                checklist={{ disabled: originalView || busy, onChange: checkBody }}
              />
            )}
          </>
        ) : isText ? (
          <>
            <button type="button" onClick={() => setPreview(!preview)}>
              {preview ? '继续编辑' : '预览排版'}
            </button>
            {preview ? (
              <MarkdownView text={text} />
            ) : (
              <textarea
                aria-label="素材正文"
                placeholder="输入 Markdown 文本"
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            )}
          </>
        ) : m ? (
          <div className="material-preview">
            {(snap?.kind === 'files' || snap?.kind === 'image') && snap.items.length > 1 && (
              <select
                className="material-preview-picker"
                aria-label="切换预览文件"
                value={index}
                onChange={(e) => setIndex(Number(e.target.value))}
              >
                {snap.items.map((item, i) => (
                  <option key={`${item.blob.sha256}-${item.name}`} value={i}>
                    {item.name || `第 ${i + 1} 项`}
                  </option>
                ))}
              </select>
            )}
            {snap?.kind === 'files' && snap.items.length > 1 && (
              <nav aria-label="文件列表">
                <FileTree
                  items={snap.items.map((a, i) => ({ name: a.name || a.blob.sha256, index: i }))}
                  selected={index}
                  select={setIndex}
                />
              </nav>
            )}
            {snap?.kind === 'image' && snap.items.length > 1 && (
              <nav aria-label="图片列表">
                {snap.items.map((item, i) => (
                  <button
                    type="button"
                    key={`${item.blob.sha256}-${item.name}`}
                    aria-pressed={index === i}
                    title={item.name}
                    onClick={() => setIndex(i)}
                  >
                    {item.name || `第 ${i + 1} 项`}
                  </button>
                ))}
              </nav>
            )}
            {snap?.kind === 'diff' && snap.files.length > 1 && (
              <nav aria-label="改动文件">
                {snap.files.map((f) => (
                  <button
                    type="button"
                    key={f.path}
                    title={f.path}
                    onClick={() => document.getElementById(`patch-${f.path}`)?.scrollIntoView()}
                  >
                    {f.path} +{f.insertions} −{f.deletions}
                  </button>
                ))}
              </nav>
            )}
            <article className={image ? 'material-preview-image' : undefined}>
              {page && isWebFile(page) ? (
                <WebDocument
                  key={webPath(page) + page.blob.sha256}
                  entry={page}
                  files={webFiles}
                  source={text}
                />
              ) : image ? (
                <img
                  alt={image.name ?? '图片'}
                  src={pictureUrl(client.getBlobUrl(image.blob.sha256), image)}
                />
              ) : snap?.kind === 'turn' || snap?.kind === 'text' || (file && isMarkdownFile(file)) ? (
                <MarkdownView text={text} />
              ) : snap?.kind === 'diff' ? (
                <pre>
                  {parseUnifiedDiffRows(text).map((row) => (
                    <div
                      key={row.key}
                      id={row.text.startsWith('### ') ? `patch-${row.text.slice(4)}` : undefined}
                      className={`mat-${row.kind}`}
                    >
                      {row.marker}
                      {row.text}
                    </div>
                  ))}
                </pre>
              ) : (
                <pre>
                  <code>{highlightFile(text)}</code>
                </pre>
              )}
            </article>
          </div>
        ) : (
          <>
            {choices.length > 1 && !canSummary && (
              <select
                aria-label="选择步骤"
                value={choice}
                onChange={(e) => {
                  setChoice(Number(e.target.value));
                  setIndex(0);
                  setTurns([]);
                  setError('');
                }}
              >
                {choices.map((v, i) => (
                  <option key={v.runId ?? v.label} value={i}>
                    {v.label}
                  </option>
                ))}
              </select>
            )}
            {mode === 'turn' || mode === 'latest' ? (
              canSummary ? (
                <MarkdownView text={canSummary} />
              ) : loading ? (
                '正在加载…'
              ) : turns.length ? (
                <>
                  <select
                    aria-label="选择轮次"
                    value={index}
                    onChange={(e) => setIndex(Number(e.target.value))}
                  >
                    {turns.map((turn, i) => (
                      <option key={turn.turnId} value={i}>
                        第 {turn.index + 1} 轮 · {turn.summary?.slice(0, 80) || turn.model}
                      </option>
                    ))}
                  </select>
                  {turns[index] && (
                    <ModelBadge
                      engine={turnEngine}
                      config={turns[index].resolvedModelConfig}
                      model={turns[index].model}
                      compact
                      source="recorded"
                    />
                  )}
                </>
              ) : (
                '暂无已完成轮次'
              )
            ) : mode === 'diff' ? (
              <select aria-label="选择改动" value={index} onChange={(e) => setIndex(Number(e.target.value))}>
                <option value="0">全部改动（{diffFiles.length} 个文件）</option>
                {diffFiles.map((path, i) => (
                  <option key={path} value={i + 1}>
                    {path}
                  </option>
                ))}
              </select>
            ) : (
              <>
                <label
                  className="material-drop"
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    setFiles([...files, ...e.dataTransfer.files]);
                  }}
                >
                  <strong>{mode === 'image' ? '拖入图片，或直接粘贴' : '将文件拖到这里'}</strong>
                  <span>{mode === 'image' ? '选择图片' : '选择文件'}</span>
                  <small>
                    {mode === 'image' ? '最多 8 张 · 合计不超过 64 MB' : '支持多选 · 单个文件不超过 20 MB'}
                  </small>
                  <input
                    key={mode}
                    type="file"
                    aria-label={mode === 'image' ? '选择图片' : '选择文件'}
                    multiple
                    accept={mode === 'image' ? 'image/png,image/jpeg,image/webp,image/gif' : undefined}
                    onChange={(e) => setFiles([...files, ...(e.target.files ?? [])])}
                  />
                </label>
                {files.map((f, i) => (
                  <button
                    type="button"
                    key={`${f.name}-${f.lastModified}`}
                    onClick={() => setFiles(files.filter((_, j) => i !== j))}
                  >
                    {f.name} ×
                  </button>
                ))}
                {mode === 'files' && (
                  <textarea
                    className="material-paths"
                    placeholder="也可填写工作区相对路径，每行一个"
                    value={paths}
                    onChange={(e) => setPaths(e.target.value)}
                  />
                )}
                {available.map((a) => (
                  <label key={`${a.blob.sha256}-${a.name}`}>
                    <input
                      type="checkbox"
                      checked={selected.includes(a)}
                      onChange={(e) =>
                        setSelected(e.target.checked ? [...selected, a] : selected.filter((v) => v !== a))
                      }
                    />
                    {a.name || a.blob.sha256.slice(0, 10)} · {a.blob.size} 字节
                  </label>
                ))}
              </>
            )}
          </>
        )}
      </section>
      {error && <div role="alert">{error}</div>}
      <footer>
        {m && !copy && (
          <>
            {!image && (
              <button
                type="button"
                disabled={bodyBlocked || loading}
                onClick={() =>
                  void navigator.clipboard
                    .writeText(isEditableMaterial ? visibleBody : text)
                    .catch(() => setError('无法复制内容'))
                }
              >
                复制内容
              </button>
            )}
            {snap?.kind !== 'text' && !image && !originalView && (
              <button
                type="button"
                disabled={busy || loading || bodyBlocked}
                onClick={() => {
                  if (isEditableMaterial) setText(visibleBody);
                  setCopy(true);
                  setLoading(false);
                  setTitle(`副本 · ${title}`);
                }}
              >
                复制为文本
              </button>
            )}
            <button type="button" disabled={busy || loading || bodyBlocked} onClick={() => onDerive(m)}>
              基于此素材创建节点
            </button>
          </>
        )}
        <button
          className="mat-save"
          type="button"
          disabled={busy || loading || bodyBlocked}
          onClick={() => void save()}
        >
          {busy ? '保存中…' : m && !copy ? '保存' : '放到画布'}
        </button>
      </footer>
    </dialog>
  );
}

function highlightFile(text: string) {
  if (text.length > 150000) return text;
  const result = [];
  let pos = 0;
  for (const m of text.matchAll(
    /\b(?:class|const|let|function|import|export|return|interface|type|from|async|await|def|true|false|null)\b/g,
  )) {
    result.push(
      text.slice(pos, m.index),
      <strong className="mat-keyword" key={m.index}>
        {m[0]}
      </strong>,
    );
    pos = m.index + m[0].length;
  }
  result.push(text.slice(pos));
  return result;
}

interface FileEntry {
  name: string;
  index: number;
}
function FileTree({
  items,
  selected,
  select,
}: {
  items: FileEntry[];
  selected: number;
  select: (index: number) => void;
}) {
  const folders = new Map<string, FileEntry[]>();
  const leaves: FileEntry[] = [];
  for (const item of items) {
    const slash = item.name.search(/[\\/]/);
    if (slash < 0) {
      leaves.push(item);
      continue;
    }
    const key = item.name.slice(0, slash);
    const group = folders.get(key) ?? [];
    group.push({ ...item, name: item.name.slice(slash + 1) });
    folders.set(key, group);
  }
  return (
    <>
      {Array.from(folders, ([name, children]) => (
        <details open key={name}>
          <summary title={name}>{name}</summary>
          <FileTree items={children} selected={selected} select={select} />
        </details>
      ))}
      {leaves.map((item) => (
        <button
          key={item.index}
          type="button"
          title={item.name}
          aria-pressed={selected === item.index}
          onClick={() => select(item.index)}
        >
          {item.name}
        </button>
      ))}
    </>
  );
}
