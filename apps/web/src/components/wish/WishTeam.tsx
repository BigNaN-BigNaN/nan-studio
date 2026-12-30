import {
  type ConfigSnapshotPublic,
  type EngineStatus,
  EXTERNAL_CLI_ENGINES,
  type ExternalCliEngineId,
  inlineWish,
  type PermissionMode,
  type WishDefinition,
  type WishResource,
  type WishRole,
} from '@nan-studio/protocol';
import { useEffect, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { formatEngineLabel } from '../../studio/usageFormatters.js';
import { ModelConfigField, modelPayload } from '../engines/ModelSelect.js';
import './wish.css';

export function defaultWish(
  config: ConfigSnapshotPublic | null | undefined,
  engines: readonly EngineStatus[],
) {
  const preferred = config?.settings.defaultEngine;
  const available = engines.filter((e) => e.available && e.id !== 'native');
  const fallback = available[0]?.id;
  return inlineWish(
    preferred && preferred !== 'native' && (!available.length || available.some((e) => e.id === preferred))
      ? preferred
      : fallback && fallback !== 'native'
        ? fallback
        : 'codex',
  );
}

const modes = { auto: '自动全授权', ask: '询问', read_only: '只读' };
const assetKinds = { rules: '规则', skills: '技能', mcp: 'MCP' };
function Tools({
  config,
  role,
  change,
}: {
  config: ConfigSnapshotPublic;
  role: WishRole;
  change: (r: WishRole) => void;
}) {
  const count = Object.values(role.assets ?? {}).flat().length;
  return (
    <details className="wish-tools-picker">
      <summary>规则、技能与 MCP{count ? ' · 已选 ' + count : ''}</summary>
      {(['rules', 'skills', 'mcp'] as const).map((kind) => {
        const current = role.assets?.[kind] ?? [];
        const toggle = (id: string, selected: boolean) => {
          const assets = { ...role.assets };
          const next = selected ? [...current, id] : current.filter((a) => a !== id);
          if (next.length) assets[kind] = next;
          else delete assets[kind];
          change({ ...role, assets });
        };
        const items = config.assets.filter((a) => a.kind === kind && a.status !== 'invalid').map((a) => a.id);
        return (
          <div key={kind}>
            <small>{assetKinds[kind]}</small>
            {[...new Set([...items, ...current])].map((id) => (
              <label key={id}>
                <input
                  type="checkbox"
                  checked={current.includes(id)}
                  onChange={(e) => toggle(id, e.target.checked)}
                />
                {id}
                {!items.includes(id) && '（不可用）'}
              </label>
            ))}
            {!items.length && !current.length && <small>暂无可用资产</small>}
          </div>
        );
      })}
    </details>
  );
}

function RoleIcon({ type }: { type: 'captain' | 'chat' | 'flow' }) {
  return (
    <span className={'wish-avatar is-' + type}>
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
        strokeLinecap="round"
        aria-hidden="true"
      >
        {type === 'captain' ? (
          <path d="M4 16 2 6l6 5 4-8 4 8 6-5-2 10zM5 20h14" />
        ) : type === 'flow' ? (
          <path d="M4 4h6v6H4zM14 14h6v6h-6zM7 10v7h7" />
        ) : (
          <>
            <rect x="4" y="7" width="16" height="13" rx="4" />
            <path d="M12 7V3h-2m-1 9v2m6-2v2M2 13h2m16 0h2" />
          </>
        )}
      </svg>
    </span>
  );
}

type Props = {
  config: ConfigSnapshotPublic;
  value: WishDefinition;
  onChange: (d: WishDefinition) => void;
  locked?: boolean;
  onInvalidChange?: (invalid: boolean) => void;
};

export function WishEditor({ config, value: d, onChange, locked = false, onInvalidChange }: Props) {
  const { engines } = useStudio();
  const [expanded, expand] = useState<number>();
  const openRole = useRef<HTMLElement>(null);
  useEffect(() => {
    if (expanded !== undefined) openRole.current?.scrollIntoView({ block: 'nearest' });
  }, [expanded]);
  const [invalid, flag] = useState<Record<string, boolean>>({});
  const problem = !!(invalid['captain'] || d.resources.some((r) => invalid['member:' + r.id]));
  useEffect(() => {
    onInvalidChange?.(problem);
  }, [problem, onInvalidChange]);
  const set = (patch: Partial<WishDefinition>) => onChange({ ...d, ...patch });
  const agents = config.agents.filter(
    (a) => a.status === 'valid' && !['assistant', '__assistant__', 'studio-guide'].includes(a.id),
  );
  const flows = config.flows.filter((f) => {
    if (f.status !== 'valid') return false;
    if (!f.rawJson) return true;
    try {
      const flow = JSON.parse(f.rawJson);
      return !!flow.nodes?.length && !flow.subPlan?.length && !flow.nodes.some((n: object) => 'wish' in n);
    } catch {
      return false;
    }
  });
  const engineDefault = defaultWish(config, engines).captain.engine!;
  function add(selection: string | WishResource) {
    let i = d.resources.length + 1;
    while (d.resources.some((r) => r.id === 'r' + i)) i++;
    const id = 'r' + i;
    let resource: WishResource;
    if (typeof selection !== 'string') {
      resource = { ...selection, id, name: selection.name + ' · 副本' };
    } else if (selection === 'custom') {
      resource = {
        id,
        kind: 'chat',
        name: '执行员 ' + i,
        ref: '',
        engine: engineDefault,
        usage: '',
        permission: 'auto',
      };
    } else if (selection.startsWith('asset:')) {
      const agent = agents.find((a) => a.id === selection.slice(6));
      if (!agent) return;
      resource = { id, kind: 'chat', ref: agent.id, name: agent.config?.name ?? agent.id, usage: '' };
    } else {
      const flow = flows.find((f) => f.id === selection.slice(5));
      if (!flow) return;
      resource = { id, kind: 'flow', ref: flow.id, name: flow.name ?? flow.id, usage: '' };
    }
    expand(d.resources.length);
    set({ resources: [...d.resources, resource] });
  }
  function row(r: WishRole, index: number) {
    const member = d.resources[index];
    const isFlow = member?.kind === 'flow';
    const agent = agents.find((a) => a.id === r.ref)?.config;
    const engine = r.engine ?? agent?.engine;
    const meta = engines.find((e) => e.id === engine);
    const name = member?.name ?? '队长';
    const roleId = member ? 'member:' + member.id : 'captain';
    const isOpen = expanded === index;
    const permission = r.permission ?? (member && r.ref ? '' : 'auto');
    const source = r.ref
      ? ((isFlow ? flows.find((f) => f.id === r.ref)?.name : agent?.name) ?? r.ref)
      : '自定义';
    const patch = (p: Partial<WishResource>) =>
      set({ resources: d.resources.map((x, j) => (index === j ? { ...x, ...p } : x)) });
    const change = (next: WishRole) => {
      if (!member) {
        set({ captain: next });
        return;
      }
      const { id, name, usage, kind } = member;
      set({ resources: d.resources.map((x, j) => (index === j ? { id, name, usage, kind, ...next } : x)) });
    };
    const { model: _, modelConfig: __, engine: ___, ...base } = r;
    const protectedRole = d.research && member && ['r1', 'r2', 'r3'].includes(member.id);
    return (
      <section
        key={roleId}
        ref={isOpen ? openRole : undefined}
        className={'wish-person' + (isOpen ? ' is-open' : '')}
      >
        <div className="wish-person-line">
          <button
            type="button"
            className="wish-identity"
            aria-expanded={isOpen}
            onClick={() => expand(isOpen ? undefined : index)}
          >
            <RoleIcon type={member?.kind ?? 'captain'} />
            <span>
              <strong>{name || '未命名队员'}</strong>
              <small>
                {isFlow
                  ? '子规划 · ' + source
                  : (r.ref && source !== name ? source + ' · ' : '') +
                    (member ? member.usage || '由队长分配任务' : '负责调度与验收')}
              </small>
            </span>
          </button>
          {!isFlow &&
            (locked ? (
              <small className="wish-read-model">
                {[
                  engine,
                  r.modelConfig?.model ?? r.model ?? agent?.model,
                  r.modelConfig?.fast === 'on' ? 'Fast' : '',
                  r.modelConfig?.reasoningEffort,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            ) : (
              <ModelConfigField
                key={r.ref + '-' + engine}
                nodeOverride
                engineId={engine}
                agentRef={r.ref || undefined}
                workspaceId={config.activeWorkspaceId}
                {...(meta
                  ? { engineMeta: meta, aliases: config.settings.engines[meta.id]?.aliases ?? {} }
                  : {})}
                engineSelect={
                  <>
                    {engine && <span className="wish-cli-name">{formatEngineLabel(engine)}</span>}
                    <select
                      aria-label={name + ' CLI'}
                      value={r.engine ?? ''}
                      onChange={(e) =>
                        change(
                          e.target.value ? { ...base, engine: e.target.value as ExternalCliEngineId } : base,
                        )
                      }
                    >
                      {r.ref && <option value="">跟随智能体 · {agent?.engine}</option>}
                      {EXTERNAL_CLI_ENGINES.map((id) => (
                        <option key={id} value={id}>
                          {formatEngineLabel(id)}
                          {engines.find((x) => x.id === id)?.available === false ? '（不可用）' : ''}
                        </option>
                      ))}
                    </select>
                  </>
                }
                value={r.modelConfig ?? (r.model ? { model: r.model } : {})}
                onInvalidChange={(bad) => {
                  if (!!invalid[roleId] !== bad) flag((prev) => ({ ...prev, [roleId]: bad }));
                }}
                onChange={(cfg) =>
                  change({ ...base, ...(r.engine ? { engine: r.engine } : {}), ...modelPayload(cfg) })
                }
              />
            ))}
          <button
            type="button"
            className="wish-expand"
            aria-label={(isOpen ? '收起' : '查看') + name + '设置'}
            aria-expanded={isOpen}
            onClick={() => expand(isOpen ? undefined : index)}
          >
            <span>{isFlow ? '子规划' : permission ? modes[permission] : '沿用权限'}</span>
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              aria-hidden="true"
            >
              <path d="m4 6 4 4 4-4" />
            </svg>
          </button>
        </div>
        {isOpen &&
          (locked ? (
            <div className="wish-role-body">
              <p>
                {source} · {member?.usage || (member ? '由队长分配任务' : '仅负责指挥、审批与验收')}
              </p>
              {Object.values(r.assets ?? {})
                .flat()
                .join(' · ')}
            </div>
          ) : (
            <div className="wish-role-body">
              <div className="wish-fields">
                {member && (
                  <label>
                    角色名称
                    <input value={member.name} onChange={(e) => patch({ name: e.target.value })} />
                  </label>
                )}
                {isFlow ? (
                  <label>
                    子规划
                    <select value={r.ref} onChange={(e) => patch({ ref: e.target.value })}>
                      {!flows.some((f) => f.id === r.ref) && <option value={r.ref}>{r.ref}（不可用）</option>}
                      {flows.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name ?? f.id}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <>
                    <label>
                      智能体
                      <select
                        value={r.ref}
                        onChange={(e) => {
                          const ref = e.target.value;
                          const mode = r.permission ?? agent?.permission.mode;
                          change(
                            ref
                              ? {
                                  ref,
                                  ...(mode && mode !== 'auto'
                                    ? { permission: mode }
                                    : member
                                      ? {}
                                      : { permission: 'auto' as const }),
                                }
                              : { ref: '', engine: engineDefault, permission: mode ?? 'auto' },
                          );
                        }}
                      >
                        <option value="">自定义智能体</option>
                        {r.ref && !agent && <option value={r.ref}>{r.ref}（不可用）</option>}
                        <optgroup label="从资产选择">
                          {agents.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.config?.name ?? a.id} · {a.config?.engine}
                            </option>
                          ))}
                        </optgroup>
                      </select>
                    </label>
                    <label>
                      工具权限
                      <select
                        value={permission}
                        onChange={(e) => {
                          const { permission: _, ...rest } = r;
                          change(
                            e.target.value ? { ...r, permission: e.target.value as PermissionMode } : rest,
                          );
                        }}
                      >
                        {member && r.ref && <option value="">沿用智能体</option>}
                        {Object.entries(modes).map(([id, title]) => (
                          <option key={id} value={id}>
                            {title}
                          </option>
                        ))}
                      </select>
                    </label>
                  </>
                )}
              </div>
              {member && (
                <label>
                  职责
                  <textarea
                    rows={2}
                    placeholder="可选，留空由队长按愿望分配任务"
                    value={member.usage}
                    onChange={(e) => patch({ usage: e.target.value })}
                  />
                </label>
              )}
              {!r.ref && !isFlow && <Tools config={config} role={r} change={change} />}
              <div className="wish-line">
                <small>
                  {!member ? '队长按提示词只负责指挥。' : ''}
                  {permission === 'auto'
                    ? '允许修改文件和执行命令。'
                    : permission === 'ask'
                      ? '无人审批时额外授权请求会被拒绝。'
                      : ''}
                </small>
                {member && (
                  <div className="wish-tools">
                    <button type="button" onClick={() => add(member)}>
                      复制角色
                    </button>
                    <button
                      type="button"
                      disabled={protectedRole || d.resources.length === 1}
                      title={protectedRole ? '调研模板需保留此角色' : '至少保留一名队员'}
                      onClick={() => {
                        expand(undefined);
                        set({ resources: d.resources.filter((x) => x.id !== member.id) });
                      }}
                    >
                      移除
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
      </section>
    );
  }
  return (
    <div className="wish-editor">
      <div className="wish-line wish-team-title">
        <strong>
          团队 <small>{1 + d.resources.length}</small>
        </strong>
        {!locked && (
          <label className="wish-add">
            ＋ 添加队员
            <select aria-label="添加队员" value="" onChange={(e) => add(e.target.value)}>
              <option value="" disabled>
                添加队员
              </option>
              <option value="custom">自定义智能体</option>
              {agents.length > 0 && (
                <optgroup label="从资产选择">
                  {agents.map((a) => (
                    <option key={a.id} value={'asset:' + a.id}>
                      {a.config?.name ?? a.id} · {a.config?.engine}
                    </option>
                  ))}
                </optgroup>
              )}
              {flows.length > 0 && (
                <optgroup label="添加子规划">
                  {flows.map((f) => (
                    <option key={f.id} value={'flow:' + f.id}>
                      {f.name ?? f.id}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </label>
        )}
      </div>
      <div className="wish-roster">
        {row(d.captain, -1)}
        {d.resources.map(row)}
      </div>
      {d.research && (
        <small>需保留前三个角色的分工，确保资料调研员能联网。收口时将校验四份文档，详见交付要求。</small>
      )}
      <div className="wish-options">
        {(['playbook', 'requirements'] as const).map((field, i) => {
          const key = i === 0 ? 'playbookRef' : 'requirementsRef';
          const ref = d[key];
          const label = i ? '交付要求' : '做事倾向';
          const content =
            ref && !locked
              ? (config.assets.find((a) => a.kind === 'prompts' && a.id === ref)?.content ?? '引用已失效')
              : d[field];
          return (
            <details key={field}>
              <summary>
                <strong>{label}</strong>
                <span>{ref || content || (i ? '按愿望交付' : '由队长决定')}</span>
              </summary>
              {locked ? (
                <p>{content || '未额外指定'}</p>
              ) : (
                <div className="wish-text-option">
                  <select
                    aria-label={'引用' + label}
                    value={ref ?? ''}
                    onChange={(e) => set({ [key]: e.target.value })}
                  >
                    <option value="">直接填写</option>
                    {config.assets
                      .filter((a) => a.kind === 'prompts')
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.id}
                        </option>
                      ))}
                  </select>
                  <textarea
                    aria-label={label}
                    rows={d.research ? 6 : 3}
                    readOnly={!!ref}
                    placeholder={i ? '写下需要的交付物、格式和验收标准' : '告诉队长如何组织工作'}
                    value={content}
                    onChange={(e) => set({ [field]: e.target.value })}
                  />
                </div>
              )}
            </details>
          );
        })}
        <details>
          <summary>
            <strong>运行设置</strong>
            <span>
              {d.maxRounds} 轮　{d.maxMinutes} 分钟　超时 {d.watchdogMinutes} 分钟提醒
            </span>
          </summary>
          <div className="wish-fields">
            {(['maxRounds', 'maxMinutes', 'watchdogMinutes'] as const).map((k, i) => (
              <label key={k}>
                {['轮数上限', '时长上限（分钟）', '超时提醒（分钟）'][i]}
                <input
                  type="number"
                  min="1"
                  readOnly={locked}
                  value={d[k] || ''}
                  onChange={(e) => set({ [k]: Number(e.target.value) })}
                />
              </label>
            ))}
          </div>
        </details>
      </div>
    </div>
  );
}
