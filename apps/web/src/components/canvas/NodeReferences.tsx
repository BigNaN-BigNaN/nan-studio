import type { PlanNodeSourceRefs } from '@nan-studio/protocol';
import { useState } from 'react';
import type { CanvasNode } from './canvasDisplayTypes.js';

export function NodeReferences({
  node,
  nodes = [],
  materials = [],
  onSave,
}: {
  node: CanvasNode;
  nodes?: readonly CanvasNode[];
  materials?: readonly { id: string; title: string }[] | undefined;
  onSave?: (refs: PlanNodeSourceRefs) => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  const refs = node.sourceRefs ?? { materialIds: [], nodeIds: [] };
  const owner = nodes.find((n) => n.id === node.plannerDraftOrigin?.anchorNodeId);
  const receipt = node.inputReceipt;
  const editable = !!(
    onSave &&
    node.draft &&
    !receipt &&
    !node.relay &&
    ['run', 'work', 'planner'].includes(node.kind)
  );
  const pins = receipt?.files ?? [...(refs.pins ?? []), ...(owner?.sourceRefs?.pins ?? [])];
  const ids = receipt?.sources ?? refs.nodeIds;
  const [search, setSearch] = useState('');
  if (!editable && !pins.length && !ids.length && !owner && !refs.materialIds.length) return null;
  const byId = new Map(nodes.map((n) => [n.id, n.title]));
  const save = async (patch: Partial<PlanNodeSourceRefs>) => {
    if (!onSave || busy) return;
    setBusy(true);
    try {
      await onSave({ ...refs, ...patch, pins: [] });
    } finally {
      setBusy(false);
    }
  };
  const matches = (name: string) => name.toLowerCase().includes(search.trim().toLowerCase());
  return (
    <details className="node-references" data-testid="node-references">
      <summary>
        引用上下文 · {receipt ? '已校验' : '已关联'} {pins.length} 份
        {refs.review || receipt?.review ? ' · 独立验收' : ''}
      </summary>
      <div className="col" style={{ gap: 7 }}>
        {owner && <span>需求来源 · {owner.title}</span>}
        {ids.map((id) => (
          <span key={id}>来源 · {byId.get(id) ?? id}</span>
        ))}
        {editable && (
          <span className="muted">直接引用不改变执行顺序。修改即时保存，首次执行时锁定原件和交付轮次。</span>
        )}
        <input
          type="search"
          aria-label="筛选引用"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="搜索节点、素材或文件"
        />
        <div className="ref-scroll">
          {pins
            .filter((f) => matches(f.name))
            .map((f) => (
              <div
                className="ref-file"
                key={JSON.stringify([f.source, f.materialId, f.round, f.blob.sha256, f.name])}
                title={f.blob.sha256}
              >
                <small>
                  {f.materialId
                    ? '固定素材'
                    : (byId.get(f.source) ?? f.source) + ' · 第 ' + (f.round ?? 1) + ' 轮'}
                </small>
                <span>{f.name}</span>
              </div>
            ))}
        </div>
        {editable && (
          <fieldset disabled={busy} className="col">
            <label>
              <input
                type="checkbox"
                checked={!!refs.review}
                onChange={(e) => void save({ review: e.target.checked })}
              />{' '}
              独立验收 · 要求原始需求与被测成果
            </label>
            <strong>固定素材</strong>
            <div className="ref-scroll">
              {materials
                .filter((m) => matches(m.title))
                .map((m) => (
                  <label key={m.id}>
                    <input
                      type="checkbox"
                      checked={refs.materialIds.includes(m.id)}
                      onChange={(e) =>
                        void save({
                          materialIds: e.target.checked
                            ? [...refs.materialIds, m.id]
                            : refs.materialIds.filter((id) => id !== m.id),
                        })
                      }
                    />{' '}
                    {m.title}
                  </label>
                ))}
            </div>
            <strong>关联节点</strong>
            <div className="ref-scroll">
              {nodes
                .filter(
                  (n) =>
                    n.id !== node.id &&
                    ['planner', 'join', 'work', 'run'].includes(n.kind) &&
                    matches(n.title),
                )
                .map((n) => {
                  const selected = refs.nodeIds.some((id) => id === n.id);
                  const rounds = [
                    ...new Set([
                      ...(n.previousDeliveries ?? []).map((d) => d.round),
                      ...(n.artifactRefs ?? []).map((f) => f.deliveryRound ?? 1),
                    ]),
                  ];
                  return (
                    <div key={n.id}>
                      <label>
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={(e) =>
                            void save({
                              nodeIds: e.target.checked
                                ? [...refs.nodeIds, n.id]
                                : refs.nodeIds.filter((id) => id !== n.id),
                            })
                          }
                        />{' '}
                        {n.title}
                      </label>
                      {selected && rounds.length > 0 && (
                        <select
                          aria-label={n.title + '交付轮次'}
                          value={refs.rounds?.[n.id] ?? ''}
                          onChange={(e) => {
                            const r = { ...refs.rounds };
                            if (e.target.value) r[n.id] = Number(e.target.value);
                            else delete r[n.id];
                            void save({ rounds: r });
                          }}
                        >
                          <option value="">执行时的本轮交付</option>
                          {rounds.map((k) => (
                            <option key={k} value={k}>
                              第 {k} 轮
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  );
                })}
            </div>
          </fieldset>
        )}
      </div>
    </details>
  );
}
