import {
  ASSISTANT_SLOT_META,
  type FacetValue,
  type PromptContributionNode,
  type PromptWhen,
} from '@nan-studio/protocol';
import { useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { ModelBadge } from '../engines/ModelBadge.js';
import {
  FACET_PRESETS,
  getFacetKeyLabel,
  getFacetValueLabel,
  getSlotLabel,
} from './assistantPromptOutlineModel.js';

export function AssistantConditions({
  node,
  parents,
  disabled,
  onChange,
}: {
  node: PromptContributionNode;
  parents: readonly PromptContributionNode[];
  disabled: boolean;
  onChange: (when: PromptWhen | undefined) => void;
}) {
  const { config, engines } = useStudio();
  const [open, setOpen] = useState('');
  const facets = node.when?.facets ?? {};
  const slots = node.when?.hasSlots ?? [];
  function rules(item: PromptContributionNode) {
    const values = Object.entries(item.when?.facets ?? {}) as [string, readonly FacetValue[]][];
    if (item.when?.hasSlots?.length) values.push(['slots', item.when.hasSlots]);
    return values;
  }
  const entries = rules(node);
  const workTypes = (config?.workTypes ?? []).flatMap((w) =>
    w.status === 'valid' && w.config ? [w.config] : [],
  );
  function choices(key: string): readonly FacetValue[] {
    if (key === 'slots') return ASSISTANT_SLOT_META.map((s) => s.key);
    if (key === 'workType') return workTypes.map((w) => w.id);
    if (key === 'engineId') return (engines ?? []).map((e) => e.id);
    return FACET_PRESETS.find((f) => f.key === key)?.values ?? [];
  }
  const states: Record<string, [string, string, string]> = {
    gitPlanning: ['Git 分支操作', '允许', '不允许'],
    managedRecovery: ['自动修复', '进行中', '未进行'],
    hasSelectedNodes: ['来源节点', '已选中', '未选中'],
    autoMergeToParentBranch: ['自动合入父分支', '已开启', '已关闭'],
    leaseMounted: ['工作分支', '已挂载', '未挂载'],
    hasRequiredLocks: ['资源锁', '已声明', '未声明'],
    hasDraftNodes: ['草稿节点', '有', '无'],
    hasWaitNodes: ['等待节点', '有', '无'],
    hasBrief: ['工作摘要', '已填写', '未填写'],
  };
  const label = (key: string) =>
    key === 'slots' ? '可用上下文' : (states[key]?.[0] ?? getFacetKeyLabel(key));
  const name = (key: string, x: FacetValue) =>
    key === 'engineId' ? (
      <ModelBadge engine={engines?.find((e) => e.id === x)?.id} label={getFacetValueLabel(x)} compact />
    ) : typeof x === 'boolean' && states[key] ? (
      states[key][x ? 1 : 2]
    ) : key === 'slots' ? (
      getSlotLabel(String(x))
    ) : key === 'workType' ? (
      (workTypes.find((w) => w.id === x)?.name ?? String(x))
    ) : (
      getFacetValueLabel(x)
    );
  function save(key: string, values: readonly FacetValue[]) {
    const next = { ...facets };
    const required = key === 'slots' ? values.map(String) : slots;
    if (key !== 'slots') {
      if (values.length) next[key] = values;
      else delete next[key];
    }
    onChange(
      Object.keys(next).length || required.length
        ? {
            ...(Object.keys(next).length ? { facets: next } : {}),
            ...(required.length ? { hasSlots: required } : {}),
          }
        : undefined,
    );
  }
  const rows = parents.flatMap((parent) =>
    rules(parent).map(([key, values]) => ({
      key,
      values,
      parent: parent as PromptContributionNode | undefined,
    })),
  );
  rows.push(...entries.map(([key, values]) => ({ key, values, parent: undefined })));
  if (open && !entries.some(([k]) => k === open)) rows.push({ key: open, values: [], parent: undefined });
  const ancestors = [...parents, node];
  const conflict = ancestors.some((n) =>
    Object.entries(n.when?.facets ?? {}).some(
      ([k, values]) =>
        !values?.some((x) =>
          ancestors.every((p) => {
            const allowed = p.when?.facets?.[k];
            return !allowed || allowed.includes(x);
          }),
        ),
    ),
  );
  return (
    <div className="assistant-detail-body col assistant-conditions" data-testid="assistant-when-details">
      <div className="row" style={{ flexWrap: 'wrap' }}>
        <strong className="assistant-row-title">生效条件</strong>
        {entries.length > 1 && (
          <button
            className="condition-clear"
            type="button"
            disabled={disabled}
            onClick={() => {
              setOpen('');
              onChange(undefined);
            }}
          >
            清空条件
          </button>
        )}
        <select aria-label="添加条件" disabled={disabled} value="" onChange={(e) => setOpen(e.target.value)}>
          <option value="">＋ 添加条件</option>
          {[...FACET_PRESETS, { key: 'slots', label: '指定上下文可用' }].map((f) => (
            <option key={f.key} disabled={entries.some(([k]) => k === f.key)} value={f.key}>
              {label(f.key)}
            </option>
          ))}
        </select>
      </div>
      {!rows.length && (
        <div className="condition-empty">
          <span>始终生效</span>
          <button type="button" disabled={disabled} onClick={() => save('interactionMode', ['chat'])}>
            仅普通对话
          </button>
          <button type="button" disabled={disabled} onClick={() => save('interactionMode', ['plan'])}>
            仅规划对话
          </button>
        </div>
      )}
      {rows.length > 0 && (
        <div className="condition-list">
          {rows.map(({ key: k, values: vs, parent }, index) => {
            const opts = choices(k);
            const expanded = !parent && open === k;
            const values = vs;
            const content = (
              <>
                {!values.length && <span className="muted">请选择</span>}
                {values.map((x, i) => (
                  <span key={String(x)}>
                    {i > 0 && <span className="condition-op">{k === 'slots' ? '且' : '或'}</span>}
                    {name(k, x)}
                  </span>
                ))}
              </>
            );
            return (
              <div key={JSON.stringify([parent?.id, k])} className="condition-line">
                <div className="condition-fields">
                  <span className="condition-link">{index ? '且' : '当'}</span>
                  <span className="condition-label">{label(k)}</span>
                  {parent ? (
                    <div className="condition-value">{content}</div>
                  ) : (
                    <button
                      type="button"
                      disabled={disabled}
                      className="condition-value"
                      aria-label={`编辑${label(k)}`}
                      aria-expanded={expanded}
                      onClick={() => setOpen(expanded ? '' : k)}
                    >
                      {content}
                      <span className="muted">⌄</span>
                    </button>
                  )}
                  {parent ? (
                    <span className="condition-parent" title={parent.title}>
                      继承自 {parent.title}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="condition-remove"
                      aria-label={`移除${label(k)}`}
                      title="移除条件"
                      disabled={disabled}
                      onClick={() => {
                        if (vs.length) save(k, []);
                        setOpen('');
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
                {expanded && (
                  <div className="condition-options">
                    {opts.map((x) => (
                      <label
                        className="row"
                        key={String(x)}
                        title={
                          k === 'slots'
                            ? ASSISTANT_SLOT_META.find((s) => s.key === x)?.description
                            : undefined
                        }
                      >
                        <input
                          type="checkbox"
                          disabled={disabled}
                          checked={vs.includes(x)}
                          onChange={(e) =>
                            save(
                              k,
                              e.target.checked
                                ? typeof x === 'boolean'
                                  ? [x]
                                  : [...vs, x]
                                : vs.filter((v) => v !== x),
                            )
                          }
                        />
                        {name(k, x)}
                      </label>
                    ))}
                    {!opts.length && '暂无可选项'}
                    <button type="button" onClick={() => setOpen('')}>
                      完成
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {conflict ? (
        <span className="notice-banner ask">与上级分组的条件冲突，当前项无法生效。</span>
      ) : ancestors.some((n) => n.enabled === false) ? (
        <span className="muted">当前项或上级分组已停用</span>
      ) : null}
    </div>
  );
}
