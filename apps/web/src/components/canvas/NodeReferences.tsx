import {
  fileOutputs,
  fileSlot,
  type PlanInputFile,
  type PlanNodeId,
  type PlanNodeSourceRefs,
  publicSlots,
  selectReference,
} from '@nan-studio/protocol';
import { useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import type { CanvasNode } from './canvasDisplayTypes.js';

const empty: PlanNodeSourceRefs = { materialIds: [], nodeIds: [] };
export function slotsOf(n: CanvasNode, round?: number) {
  const slots = n.outputSlots ?? (n.kind === 'work' ? publicSlots(n.templateSnapshot ?? n.inlineFlow) : []);
  return slots.length ? slots : fileOutputs(n, round);
}
type Target = { kind: 'node' | 'material'; id: string };
type Material = { id: string; title: string };
export function RefPicker({
  refs,
  nodes,
  materials,
  exclude,
  onPick,
  initial,
}: {
  refs: PlanNodeSourceRefs;
  nodes: readonly CanvasNode[];
  materials: readonly Material[];
  exclude?: string;
  initial?: string | undefined;
  onPick: (t: Target, slot?: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState('全部');
  const matches = (s: string) => s.toLowerCase().includes(search.trim().toLowerCase());
  const items = [
    ...materials
      .filter((m) => tab !== '节点' && !refs.materialIds.includes(m.id) && matches(m.title))
      .map((m) => ({ id: m.id, title: m.title, kind: 'material' as const, slots: [], desc: '固定素材' })),
    ...nodes
      .filter(
        (n) =>
          tab !== '素材' &&
          n.id !== exclude &&
          !refs.nodeIds.includes(n.id) &&
          ['planner', 'work', 'run', 'join'].includes(n.kind) &&
          !['superseded', 'archived'].includes(n.status ?? '') &&
          matches(n.title),
      )
      .map((n) => ({
        id: n.id,
        title: n.title,
        kind: 'node' as const,
        slots: slotsOf(n),
        desc: n.status === 'completed' ? '最近完整一轮' : '尚未交付 · 可预选输出',
      })),
  ].filter((t) => !initial || t.id === initial);
  return (
    <div className="ref-picker col">
      <div className="ref-line">
        <strong>添加引用</strong>
        {!initial &&
          ['全部', '节点', '素材'].map((k) => (
            <button type="button" key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>
              {k}
            </button>
          ))}
      </div>
      {!initial && (
        <input
          type="search"
          aria-label="筛选引用"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="搜索节点或素材"
        />
      )}
      <div className="ref-scroll">
        {!items.length && <small>没有可添加的来源</small>}
        {items.map((t) => (
          <div className="ref-line" key={t.kind + t.id}>
            <span>
              {t.title}
              <small>{t.desc}</small>
            </span>
            {t.slots.length ? (
              <select
                aria-label={t.title + '选择输出'}
                value=""
                onChange={(e) => {
                  if (e.target.value) onPick(t, e.target.value === '*' ? undefined : e.target.value);
                }}
              >
                <option value="">选择输出</option>
                <option value="*">本轮全部公开交付</option>
                {t.slots.map((slot) => (
                  <option key={slot.id} value={slot.id}>
                    {slot.name}
                  </option>
                ))}
              </select>
            ) : (
              <button type="button" onClick={() => onPick(t)}>
                ＋ 引用
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
export function addReference(refs: PlanNodeSourceRefs, t: Target, slot?: string) {
  const next = selectReference(refs, t.kind, t.id, true);
  if (!slot) return next;
  const round = slot.startsWith('@file/') ? Number(slot.split('/')[1]) : undefined;
  return {
    ...next,
    slots: { ...next.slots, [t.id]: [slot] },
    ...(round ? { rounds: { ...next.rounds, [t.id]: round } } : {}),
  };
}
export function ReferenceDiff({
  before = empty,
  after,
  nodes,
  materials,
}: {
  before?: PlanNodeSourceRefs | undefined;
  after: PlanNodeSourceRefs;
  nodes: readonly CanvasNode[];
  materials: readonly Material[];
}) {
  function list(r: PlanNodeSourceRefs) {
    const rows = new Map<string, string>();
    for (const id of r.materialIds)
      rows.set('m' + id, materials.find((m) => m.id === id)?.title ?? '来源已移除');
    for (const id of r.nodeIds) {
      const n = nodes.find((n) => n.id === id);
      rows.set(
        'n' + id,
        (n?.title ?? '来源已移除') +
          ' · ' +
          (r.rounds?.[id] ? '第 ' + r.rounds[id] + ' 轮' : '执行时本轮') +
          (r.slots?.[id]
            ?.map((k) => ' / ' + ((n && slotsOf(n, r.rounds?.[id]).find((x) => x.id === k)?.name) || k))
            .join('') ?? ''),
      );
    }
    return rows;
  }
  const a = list(before),
    b = list(after);
  return (
    <div className="ref-diff">
      {[...new Set([...a.keys(), ...b.keys()])].map((key) => (
        <div key={key}>
          {a.has(key)
            ? b.has(key)
              ? a.get(key) === b.get(key)
                ? '保留　' + a.get(key)
                : '替换　' + a.get(key) + ' → ' + b.get(key)
              : '移除　' + a.get(key)
            : '新增　' + b.get(key)}
        </div>
      ))}
    </div>
  );
}

export function NodeReferences({
  node,
  nodes = [],
  materials = [],
  onSave,
  onUndo,
  onLocate,
  reverse = false,
  expanded = false,
  initial,
  legacy,
}: {
  node: CanvasNode;
  nodes?: readonly CanvasNode[];
  materials?: readonly Material[] | undefined;
  onSave?: (r: PlanNodeSourceRefs) => Promise<boolean>;
  onUndo?: (id: string) => Promise<boolean>;
  onLocate?: (id: string, material: boolean, round?: number) => void;
  reverse?: boolean;
  expanded?: boolean;
  initial?: string | undefined;
  legacy?: PlanNodeSourceRefs | undefined;
}) {
  const { client } = useStudio();
  const receipt = node.inputReceipt,
    refs = node.sourceRefs ?? empty;
  const [busy, setBusy] = useState(false),
    [output, setOutput] = useState(reverse);
  const [picker, setPicker] = useState(!!initial),
    [replace, setReplace] = useState<Target>();
  const [error, setError] = useState('');
  const [submittedUndo, setSubmittedUndo] = useState<string>();
  const [checked, setChecked] = useState<PlanNodeSourceRefs>(refs);
  const [preview, setPreview] = useState<{ name: string; text?: string; image?: string }>();
  const editable = !!(
    onSave &&
    node.draft &&
    !receipt &&
    !node.relay &&
    ['run', 'work', 'planner'].includes(node.kind)
  );
  const users = nodes.filter((n) =>
    n.inputReceipt ? n.inputReceipt.sources.includes(node.id) : n.sourceRefs?.nodeIds.includes(node.id),
  );
  const pins = receipt?.files ?? refs.pins ?? [];
  const inputs = [
    ...new Set(receipt ? receipt.sources.filter((id) => !String(id).startsWith('material:')) : refs.nodeIds),
  ];
  const mats = [
    ...new Set(receipt ? pins.flatMap((f) => (f.materialId ? [f.materialId] : [])) : refs.materialIds),
  ];
  const legacyPending = !!(legacy && (legacy.nodeIds.length || legacy.materialIds.length) && !refs.explicit);
  const save = async (next: PlanNodeSourceRefs, undoId?: string) => {
    if (!editable || !onSave || busy) return;
    setBusy(true);
    setError('');
    try {
      if (await (undoId && onUndo ? onUndo(undoId) : onSave(next))) {
        setSubmittedUndo(node.referenceUndo?.id);
        setPicker(false);
        setReplace(undefined);
        setPreview(undefined);
      } else setError('保存失败，当前清单未更改，请重试。');
    } catch {
      setError('无法保存，请刷新后重试。');
    } finally {
      setBusy(false);
    }
  };
  const showFile = async (f: PlanInputFile) => {
    setError('');
    setPreview(undefined);
    setBusy(true);
    try {
      if (!client.fetchBlob) throw Error();
      const res = await client.fetchBlob(f.blob.sha256);
      if (!res.ok) throw Error();
      setPreview({
        name: f.name,
        ...(f.blob.mime.startsWith('image/')
          ? { image: client.getBlobUrl(f.blob.sha256) }
          : {
              text:
                /^(text\/|application\/json)/.test(f.blob.mime) || /\.(md|json|txt|html?|log)$/i.test(f.name)
                  ? new TextDecoder().decode(res.value.bytes)
                  : '文件大小 ' + f.blob.size + ' 字节',
            }),
      });
    } catch {
      setError('原件不可读或没有访问权限，请检查后重试。');
    } finally {
      setBusy(false);
    }
  };
  const locate = (id: string, material: boolean, round?: number) =>
    onLocate && (
      <button type="button" onClick={() => onLocate(id, material, round)}>
        定位 ↗
      </button>
    );
  const edit = (kind: Target['kind'], id: string) =>
    editable &&
    !legacyPending && (
      <>
        <button
          type="button"
          onClick={() => {
            setReplace({ kind, id });
            setPicker(true);
          }}
        >
          替换
        </button>
        <button
          type="button"
          aria-label="移除引用"
          title="只移除引用，保留原件和流程"
          onClick={() => void save(selectReference(refs, kind, id, false))}
        >
          ×
        </button>
      </>
    );
  const files = (list: readonly PlanInputFile[]) =>
    list.map((f) => (
      <button
        type="button"
        className="ref-preview"
        key={f.name + f.blob.sha256}
        onClick={() => void showFile(f)}
      >
        预览 · {f.name}
      </button>
    ));
  const count = inputs.length + mats.length;
  return (
    <details
      className="node-references"
      data-testid="node-references"
      open={expanded || legacyPending || undefined}
    >
      <summary>
        {output ? '被引用 · ' + users.length : '输入引用 · ' + count}
        {receipt ? '　已锁定 · 第 ' + (receipt.execution ?? 1) + ' 次执行' : editable ? '　草稿' : ''}
        {refs.review || receipt?.review ? '　独立验收' : ''}
      </summary>
      <fieldset disabled={busy} className="col">
        <div className="ref-line">
          <button type="button" aria-pressed={!output} onClick={() => setOutput(false)}>
            输入引用 · {count}
          </button>
          <button type="button" aria-pressed={output} onClick={() => setOutput(true)}>
            被引用 · {users.length}
          </button>
          <span />
          {editable && !output && !legacyPending && (
            <button
              type="button"
              onClick={() => {
                setReplace(undefined);
                setPicker(!picker);
              }}
            >
              {picker ? '取消' : '＋ 添加引用'}
            </button>
          )}
        </div>
        {output ? (
          <>
            {!users.length && <small>暂无任务引用这份输出</small>}
            {users.map((n) => {
              const used = n.inputReceipt?.turns?.find((t) => t.source === node.id);
              return (
                <div key={n.id}>
                  <div className="ref-line">
                    <span>
                      {n.title}
                      <small>
                        {n.inputReceipt
                          ? '第 ' +
                            (n.inputReceipt.execution ?? 1) +
                            ' 次执行 · ' +
                            (used ? '锁定第 ' + used.round + ' 轮' : '历史轮次未记录')
                          : '待使用'}
                      </small>
                    </span>
                    {locate(n.id, false)}
                  </div>
                  {used && (
                    <details>
                      <summary>查看当次输入</summary>
                      <div className="ref-content">
                        {[used.message, used.reply].filter(Boolean).join('\n')}
                      </div>
                      {files(n.inputReceipt?.files.filter((f) => f.source === node.id) ?? [])}
                    </details>
                  )}
                </div>
              );
            })}
          </>
        ) : (
          <>
            {!count && <small>暂无引用</small>}
            {inputs.map((id) => {
              const n = nodes.find((n) => n.id === id),
                locked = receipt?.turns?.find((t) => t.source === id);
              const round = locked?.round ?? refs.rounds?.[id];
              const options = [
                ...new Set([
                  ...(n?.previousDeliveries ?? []).map((d) => d.round),
                  ...(n?.artifactRefs ?? []).map((f) => f.deliveryRound ?? 1),
                  ...(round ? [round] : []),
                ]),
              ];
              const slots = n ? slotsOf(n, round) : [];
              const previewFiles = receipt
                ? pins.filter((f) => f.source === id)
                : (
                    (round
                      ? n?.previousDeliveries?.find((d) => d.round === round)?.files
                      : n?.artifactRefs) ??
                    n?.artifactRefs ??
                    []
                  ).flatMap((f) =>
                    f.blob &&
                    (!round || round === (f.deliveryRound ?? 1)) &&
                    (!refs.slots?.[id] || refs.slots[id]!.includes(fileSlot(f)))
                      ? [{ name: f.path ?? '交付', blob: f.blob, source: id }]
                      : [],
                  );
              return (
                <div key={id}>
                  <div className="ref-line">
                    <span>
                      {locked?.title ?? n?.title ?? '来源不可用'}
                      <small>
                        {round
                          ? '节点输出 · 第 ' + round + ' 轮'
                          : receipt
                            ? '历史记录不完整'
                            : n?.status === 'completed'
                              ? '执行时最近完整一轮'
                              : '待交付'}
                        {!n ? ' · 原位置不可用' : ''}
                      </small>
                    </span>
                    {n && locate(id, false, round)}
                    {edit('node', id)}
                  </div>
                  {editable && options.length > 0 && (
                    <select
                      aria-label="交付轮次"
                      value={round ?? ''}
                      onChange={(e) => {
                        const rounds = { ...refs.rounds };
                        if (e.target.value) rounds[id] = Number(e.target.value);
                        else delete rounds[id];
                        const keys = { ...refs.slots };
                        if (keys[id]?.some((k) => k.startsWith('@file/'))) delete keys[id];
                        void save({ ...refs, rounds, slots: keys });
                      }}
                    >
                      <option value="">执行时最近完整一轮</option>
                      {options.map((k) => (
                        <option key={k} value={k}>
                          固定第 {k} 轮
                        </option>
                      ))}
                    </select>
                  )}
                  {editable && slots.length > 0 && (
                    <small>
                      {refs.slots?.[id] ? '仅引用勾选的交付' : '引用本轮全部公开交付，可勾选指定项'}
                    </small>
                  )}
                  {editable &&
                    slots.map((slot) => (
                      <label key={slot.id}>
                        <input
                          type="checkbox"
                          checked={refs.slots?.[id]?.includes(slot.id) ?? false}
                          onChange={(e) => {
                            const keys = new Set(refs.slots?.[id]);
                            if (e.target.checked) keys.add(slot.id);
                            else keys.delete(slot.id);
                            if (!keys.size) {
                              void save(selectReference(refs, 'node', id, false));
                              return;
                            }
                            const fixed = slot.id.startsWith('@file/')
                              ? Number(slot.id.split('/')[1])
                              : undefined;
                            void save({
                              ...refs,
                              slots: { ...refs.slots, [id]: [...keys] },
                              ...(fixed ? { rounds: { ...refs.rounds, [id]: fixed } } : {}),
                            });
                          }}
                        />
                        {slot.name}
                      </label>
                    ))}
                  <details>
                    <summary>预览{receipt ? '当次输入' : '交付'}</summary>
                    <div className="ref-content">
                      {locked?.message && <p>用户消息 · {locked.message}</p>}
                      {locked?.reply ??
                        (!receipt && !round && !refs.slots?.[id] ? n?.deliverySummary : undefined)}
                      {!previewFiles.length && (
                        <small>{receipt ? '本轮无交付文件' : '暂无可预览的文件'}</small>
                      )}
                      {files(previewFiles)}
                    </div>
                  </details>
                </div>
              );
            })}
            {mats.map((id) => {
              const m = materials.find((m) => m.id === id),
                list = pins.filter((f) => f.materialId === id);
              return (
                <div key={id}>
                  <div className="ref-line">
                    <span>
                      {m?.title ?? list[0]?.name ?? '素材不可用'}
                      <small>
                        固定素材 · {list[0]?.snapshotHash?.slice(0, 8) ?? '待校验'}
                        {!m ? (receipt ? ' · 原位置不可用' : ' · 来源已删除，请换源') : ''}
                      </small>
                    </span>
                    {m && !list.length && editable && !legacyPending && (
                      <button type="button" onClick={() => void save(refs)}>
                        固定当前版本
                      </button>
                    )}
                    {m && locate(id, true)}
                    {edit('material', id)}
                  </div>
                  {files(list)}
                </div>
              );
            })}
            {editable && legacyPending && legacy && (
              <div className="ref-picker">
                <b>旧草稿 · 核对原先自动带入的资料</b>
                <p>现有引用保留。请勾选需要额外保留的资料，并检查目标中是否有旧摘要。</p>
                {[
                  ...legacy.nodeIds.map((id) => ({
                    id,
                    kind: 'node' as const,
                    name: nodes.find((n) => n.id === id)?.title,
                  })),
                  ...legacy.materialIds.map((id) => ({
                    id,
                    kind: 'material' as const,
                    name: materials.find((m) => m.id === id)?.title,
                  })),
                ].map((t) => (
                  <label key={t.id}>
                    <input
                      type="checkbox"
                      disabled={!t.name}
                      onChange={(e) => setChecked(selectReference(checked, t.kind, t.id, e.target.checked))}
                    />
                    {t.name ?? '已失效的来源'}
                  </label>
                ))}
                <button type="button" onClick={() => void save(checked)}>
                  确认保留的引用
                </button>
              </div>
            )}
            {editable && picker && (
              <>
                {replace && <small>选择新来源以替换原引用</small>}
                <RefPicker
                  refs={refs}
                  nodes={nodes}
                  materials={materials}
                  exclude={node.id}
                  initial={initial}
                  onPick={(t, slot) =>
                    void save(
                      addReference(
                        replace ? selectReference(refs, replace.kind, replace.id, false) : refs,
                        t,
                        slot,
                      ),
                    )
                  }
                />
              </>
            )}
            {editable && !legacyPending && (
              <>
                <label>
                  <input
                    type="checkbox"
                    checked={!!refs.review}
                    onChange={(e) => void save({ ...refs, review: e.target.checked })}
                  />{' '}
                  独立验收 · 分别选择原始需求、定稿与被测成果
                </label>
                <small>修改引用不改变顺序。节点输出在执行时锁定。</small>
                {node.referenceUndo && node.referenceUndo.id !== submittedUndo && onUndo && (
                  <button type="button" onClick={() => void save(refs, node.referenceUndo?.id)}>
                    {node.referenceUndo.targets.length > 1
                      ? '撤销整批引用修改（' + node.referenceUndo.targets.length + ' 个草稿）'
                      : '撤销上次引用修改'}
                  </button>
                )}
              </>
            )}
          </>
        )}
        {preview && (
          <div className="ref-content">
            <strong>{preview.name}</strong>
            <button type="button" onClick={() => setPreview(undefined)}>
              关闭预览
            </button>
            {preview.image ? <img src={preview.image} alt={preview.name} /> : <pre>{preview.text}</pre>}
          </div>
        )}
        {busy && <small role="status">正在处理…</small>}
        {error && <span role="alert">{error}</span>}
      </fieldset>
    </details>
  );
}
