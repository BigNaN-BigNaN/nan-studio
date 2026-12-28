import type { DeliverySlot, FlowSourceNode } from '@nan-studio/protocol';
import { useState } from 'react';
import {
  addInput,
  inputRows,
  type ReferenceFocus,
  type ReferenceTab,
  removeInput,
  setOptional,
} from './templateReferences.js';

const kinds = { file: '文件', text: '文本或日志', image: '图片', json: '结构化文件', list: '清单' };
const required = { always: '必需', optional: '可选', ui: '界面验证时必需' };
export function DeliveryEditor({
  node,
  all,
  external,
  focus,
  change,
  jump,
  nested,
  upstream,
}: {
  node: FlowSourceNode;
  external: ReadonlyMap<string, string[]>;
  all: readonly FlowSourceNode[];
  focus: ReferenceFocus | undefined;
  nested: boolean;
  upstream: readonly FlowSourceNode[];
  change: (next: FlowSourceNode) => void;
  jump: (id: string, tab: ReferenceTab) => void;
}) {
  const [tab, setTab] = useState<ReferenceTab>(focus?.tab ?? 'inputs');
  const [source, setSource] = useState(focus?.from);
  const slots = node.deliverySlots ?? [],
    inputs = inputRows(node);
  const uses = all.flatMap((n) =>
    inputRows(n)
      .filter((r) => r.from === node.id)
      .map((row) => ({ n, row })),
  );
  const candidates = all.filter(
    (n) =>
      n.id !== node.id && (!source || n.id === source) && (!nested || all.indexOf(n) < all.indexOf(node)),
  );
  const options = candidates.flatMap((n) =>
    (n.deliverySlots?.length ? n.deliverySlots : [undefined])
      .filter((slot) => !inputs.some((i) => i.from === n.id && i.slot === slot?.id))
      .map((slot) => ({ n, slot })),
  );
  const out = tab === 'outputs';
  const patch = (id: string, attrs: Partial<DeliverySlot>) =>
    change({ ...node, deliverySlots: slots.map((s) => (s.id === id ? { ...s, ...attrs } : s)) });
  return (
    <div className="delivery-editor col" data-testid="delivery-slots">
      <div className="ref-line">
        {(
          [
            ['inputs', '输入引用', inputs.length],
            ['outputs', '输出槽位', slots.length],
            ['uses', '被引用', uses.length],
          ] as const
        ).map(([id, title, count]) => (
          <button
            key={id}
            type="button"
            aria-pressed={tab === id}
            onClick={() => {
              setTab(id);
              setSource(undefined);
            }}
          >
            {title} · {count}
          </button>
        ))}
      </div>
      {out && !nested && (
        <button
          type="button"
          onClick={() =>
            change({
              ...node,
              deliverySlots: [
                ...slots,
                {
                  id: 'slot-' + crypto.randomUUID(),
                  name: '交付 ' + (slots.length + 1),
                  type: 'file',
                  required: 'always',
                },
              ],
            })
          }
        >
          ＋ 新增槽位
        </button>
      )}
      {tab === 'uses' ? (
        <>
          {!uses.length && <small>暂无其他节点引用本次交付。</small>}
          {uses.map(({ n, row }) => (
            <div className="ref-line" key={JSON.stringify([n.id, row.key, row.slot])}>
              <button type="button" onClick={() => jump(n.id, 'inputs')}>
                {n.name}
              </button>
              <small>
                {row.slot ? (slots.find((s) => s.id === row.slot)?.name ?? '槽位失效') : '本轮交付'}
              </small>
            </div>
          ))}
        </>
      ) : out ? (
        <>
          {slots.length === 0 && <small>默认提供本轮交付。定义槽位后，仅对外提供勾选的项目。</small>}
          {nested && slots.length > 0 && <small>公开槽位来自所选规划模板，请在来源模板中修改。</small>}
          {slots.map((slot) => {
            if (nested)
              return (
                <div className="ref-line" key={slot.id}>
                  {slot.name} · {kinds[slot.type]}
                </div>
              );
            const downstream = external.get(slot.id) ?? [];
            const users = all.filter((n) =>
              n.deliveryInputs?.some((i) => i.from === node.id && i.slot === slot.id),
            );
            const affected = [...users.map((n) => n.name), ...downstream];
            return (
              <details key={slot.id}>
                <summary>
                  <span>{slot.name || '待命名'}</span>
                  <span>{slot.file || kinds[slot.type]}</span>
                  <span>
                    {slot.many ? '多份' : '1 份'} · {required[slot.required]}
                  </span>
                </summary>
                <div className="col">
                  <label>
                    交付名称
                    <input value={slot.name} onChange={(e) => patch(slot.id, { name: e.target.value })} />
                  </label>
                  <label>
                    用途
                    <input
                      value={slot.purpose ?? ''}
                      onChange={(e) => patch(slot.id, { purpose: e.target.value })}
                    />
                  </label>
                  <label>
                    文件名或相对路径
                    <input
                      value={slot.file ?? ''}
                      placeholder="留空时按类型匹配"
                      onChange={(e) => {
                        const file = e.target.value;
                        change({
                          ...node,
                          deliverySlots: slots.map((s) => {
                            if (s.id !== slot.id) return s;
                            const { file: _prev, ...other } = s;
                            return file ? { ...other, file } : other;
                          }),
                        });
                      }}
                    />
                  </label>
                  <div className="ref-line">
                    <select
                      aria-label="交付类型"
                      value={slot.type}
                      disabled={!!affected.length}
                      onChange={(e) => patch(slot.id, { type: e.target.value as DeliverySlot['type'] })}
                    >
                      {Object.entries(kinds).map(([id, name]) => (
                        <option key={id} value={id}>
                          {name}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="交付要求"
                      value={slot.required}
                      onChange={(e) =>
                        patch(slot.id, { required: e.target.value as DeliverySlot['required'] })
                      }
                    >
                      {Object.entries(required).map(([id, name]) => (
                        <option key={id} value={id}>
                          {name}
                        </option>
                      ))}
                    </select>
                    <label>
                      <input
                        type="checkbox"
                        disabled={!!affected.length}
                        checked={!!slot.many}
                        onChange={(e) => patch(slot.id, { many: e.target.checked })}
                      />
                      多份
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        disabled={!!downstream.length}
                        checked={!!slot.exposed}
                        onChange={(e) => patch(slot.id, { exposed: e.target.checked })}
                      />
                      对外提供
                    </label>
                    <button
                      type="button"
                      disabled={!!affected.length}
                      onClick={() =>
                        change({ ...node, deliverySlots: slots.filter((s) => s.id !== slot.id) })
                      }
                    >
                      删除槽位
                    </button>
                  </div>
                  {affected.length > 0 && (
                    <small>修改类型、份数或删除前请先解除绑定 · {affected.join('、')}</small>
                  )}
                </div>
              </details>
            );
          })}
          <small>
            规划模板对外输出　
            {slots
              .filter((s) => s.exposed)
              .map((s) => s.name)
              .join('、') || (slots.length ? '未公开' : '本轮交付')}
          </small>
        </>
      ) : (
        <>
          {!nested && (
            <label>
              <input
                type="checkbox"
                checked={node.takeInputs !== false}
                onChange={(e) => change({ ...node, takeInputs: e.target.checked })}
              />{' '}
              接收外层任务明确选择的输入
            </label>
          )}
          {!inputs.length && <small>无输入引用。流程线只安排执行顺序。</small>}
          {inputs.map((row) => {
            const src = all.find((n) => n.id === row.from);
            const def = src?.deliverySlots?.find((s) => s.id === row.slot);
            return (
              <div className="ref-line" key={JSON.stringify([row.from, row.key, row.slot])}>
                <span>
                  <button type="button" disabled={!src} onClick={() => jump(row.from, 'outputs')}>
                    {src?.name ?? '来源失效'}
                  </button>
                  <small>
                    {row.slot ? (def?.name ?? '槽位失效') : '本轮交付'}
                    {row.key === 'previous' ? ' · 原串行输入' : ''}
                  </small>
                  {!nested && !upstream.some((n) => n.id === row.from) && (
                    <small className="danger">只引用交付，不添加流程前置</small>
                  )}
                </span>
                {!nested && (
                  <label>
                    <input
                      type="checkbox"
                      checked={row.optional}
                      onChange={(e) => change(setOptional(node, row, e.target.checked))}
                    />
                    可选
                  </label>
                )}
                <button type="button" onClick={() => change(removeInput(node, row))}>
                  移除引用
                </button>
              </div>
            );
          })}
          {source && (
            <div className="ref-line">
              <small>来自「{all.find((n) => n.id === source)?.name}」</small>
              <button type="button" onClick={() => setSource(undefined)}>
                全部来源
              </button>
            </div>
          )}
          <select
            aria-label="添加输入引用"
            value=""
            disabled={!options.length}
            onChange={(e) => {
              const picked = options[Number(e.target.value)];
              if (picked) {
                change(addInput(node, picked.n.id, picked.slot));
                setSource(undefined);
              }
            }}
          >
            <option value="" disabled>
              {options.length ? '＋ 添加输入引用' : '暂无可添加的交付'}
            </option>
            {options.map(({ n, slot }, i) => (
              <option key={JSON.stringify([n.id, slot?.id])} value={i}>
                {n.name} · {slot?.name ?? '本轮交付'}
              </option>
            ))}
          </select>
        </>
      )}
    </div>
  );
}
