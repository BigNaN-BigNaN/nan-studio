import type { DeliverySlot, FlowSourceNode } from '@nan-studio/protocol';
import { useState } from 'react';

const kinds = { file: '文件', text: '文本或日志', image: '图片', json: '结构化文件', list: '清单' };
const required = { always: '必需', optional: '可选', ui: '界面验证时必需' };
export function DeliveryEditor({
  node,
  all,
  upstream,
  change,
}: {
  node: FlowSourceNode;
  all: readonly FlowSourceNode[];
  upstream: readonly FlowSourceNode[];
  change: (next: FlowSourceNode) => void;
}) {
  const [out, setOut] = useState(true);
  const slots = node.deliverySlots ?? [],
    inputs = node.deliveryInputs ?? [];
  const sources = upstream.flatMap((n) => n.deliverySlots?.map((slot) => ({ n, slot })) ?? []);
  const patch = (id: string, attrs: Partial<DeliverySlot>) =>
    change({ ...node, deliverySlots: slots.map((s) => (s.id === id ? { ...s, ...attrs } : s)) });
  return (
    <div className="delivery-editor col" data-testid="delivery-slots">
      <div className="ref-line">
        <button type="button" aria-pressed={!out} onClick={() => setOut(false)}>
          输入槽位 · {inputs.length}
        </button>
        <button type="button" aria-pressed={out} onClick={() => setOut(true)}>
          输出槽位 · {slots.length}
        </button>
        <span />
        {out && (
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
      </div>
      {out ? (
        <>
          {slots.length === 0 && <small>默认提供本轮交付。定义槽位后，仅对外提供勾选的项目。</small>}
          {slots.map((slot) => {
            const users = all.filter((n) =>
              n.deliveryInputs?.some((i) => i.from === node.id && i.slot === slot.id),
            );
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
                      disabled={!!users.length}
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
                        disabled={!!users.length}
                        checked={!!slot.many}
                        onChange={(e) => patch(slot.id, { many: e.target.checked })}
                      />
                      多份
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={!!slot.exposed}
                        onChange={(e) => patch(slot.id, { exposed: e.target.checked })}
                      />
                      对外提供
                    </label>
                    <button
                      type="button"
                      disabled={!!users.length}
                      onClick={() =>
                        change({ ...node, deliverySlots: slots.filter((s) => s.id !== slot.id) })
                      }
                    >
                      删除槽位
                    </button>
                  </div>
                  {users.length > 0 && (
                    <small>修改类型、份数或删除前请先解除绑定 · {users.map((n) => n.name).join('、')}</small>
                  )}
                </div>
              </details>
            );
          })}
          <small>
            子规划对外输出　
            {slots
              .filter((s) => s.exposed)
              .map((s) => s.name)
              .join('、') || (slots.length ? '未公开' : '本轮交付')}
          </small>
        </>
      ) : (
        <>
          {inputs.map((input, i) => (
            <div className="ref-line" key={input.slot}>
              <span>
                {input.name}
                <small>{sources.find((s) => s.slot.id === input.slot)?.n.name ?? '来源失效'}</small>
              </span>
              <label>
                <input
                  type="checkbox"
                  checked={!!input.optional}
                  onChange={(e) =>
                    change({
                      ...node,
                      deliveryInputs: inputs.map((v, k) =>
                        k === i ? { ...v, optional: e.target.checked } : v,
                      ),
                    })
                  }
                />
                可选
              </label>
              <button
                type="button"
                onClick={() => change({ ...node, deliveryInputs: inputs.filter((v) => v !== input) })}
              >
                解除绑定
              </button>
            </div>
          ))}
          <select
            aria-label="添加输入引用"
            value=""
            onChange={(e) => {
              const found = sources.find((x) => x.slot.id === e.target.value);
              if (!found) return;
              const { n, slot } = found;
              change({
                ...node,
                deliveryInputs: [
                  ...inputs,
                  {
                    name: slot.name,
                    from: n.id,
                    slot: slot.id,
                    type: slot.type,
                    many: !!slot.many,
                    optional: slot.required !== 'always',
                  },
                ],
              });
            }}
          >
            <option value="">＋ 绑定前置任务的输出</option>
            {sources
              .filter((s) => !inputs.some((i) => i.slot === s.slot.id))
              .map(({ slot, n }) => (
                <option key={slot.id} value={slot.id}>
                  {n.name} · {slot.name}
                </option>
              ))}
          </select>
          <small>只接收所选交付。请先设置流程前置，绑定不改变执行顺序。</small>
        </>
      )}
    </div>
  );
}
