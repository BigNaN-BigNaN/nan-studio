import {
  asPlanId,
  CONFIG_IF_MATCH_ABSENT,
  type ConfigSnapshotPublic,
  newWish,
  type PermissionMode,
  type WishDefinition,
  type WishRole,
  type WishTemplate,
} from '@nan-studio/protocol';
import { useState } from 'react';
import { useWorkspaceSwitchGuard } from '../../interaction/InteractionContext.js';
import { useStudio } from '../../studio/StudioContext.js';
import { ModelConfigField, modelPayload } from '../engines/ModelSelect.js';
import './wish.css';
export function WishEditor({
  config,
  value: d,
  onChange,
  locked = false,
}: {
  config: ConfigSnapshotPublic;
  value: WishDefinition;
  onChange: (d: WishDefinition) => void;
  locked?: boolean;
}) {
  const { engines } = useStudio();
  const set = (patch: Partial<WishDefinition>) => onChange({ ...d, ...patch });
  const agents = config.agents.filter(
    (a) => a.status === 'valid' && !['assistant', 'studio-guide'].includes(a.id),
  );
  const flows = config.flows.filter((f) => {
    if (f.status !== 'valid') return false;
    if (!f.rawJson) return true;
    try {
      const flow = JSON.parse(f.rawJson);
      return !!flow.nodes?.length && !flow.subPlan?.length;
    } catch {
      return false;
    }
  });
  function role(r: WishRole, change: (next: WishRole) => void, captain: boolean) {
    const engine = engines.find((e) => e.id === agents.find((a) => a.id === r.ref)?.config?.engine);
    const reset = () => {
      const { model: _, modelConfig: __, ...rest } = r;
      return rest;
    };
    return (
      <>
        <div className="wish-row">
          <label>
            智能体
            <select value={r.ref} onChange={(e) => change({ ...reset(), ref: e.target.value })}>
              {!agents.some((a) => a.id === r.ref) && (
                <option value={r.ref}>{r.ref || '请选择'}（不可用）</option>
              )}
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.config?.name ?? a.id} · {a.config?.engine}
                </option>
              ))}
            </select>
          </label>
          <label>
            工具权限
            <select
              value={r.permission ?? (captain ? 'auto' : '')}
              onChange={(e) => {
                const updated = { ...r };
                if (e.target.value) updated.permission = e.target.value as PermissionMode;
                else delete updated.permission;
                change(updated);
              }}
            >
              {!captain && <option value="">沿用智能体</option>}
              <option value="auto">自动全授权</option>
              <option value="ask">询问</option>
              <option value="read_only">只读</option>
            </select>
          </label>
        </div>
        <div className="wish-model">
          <small>模型与高级参数</small>
          <ModelConfigField
            key={r.ref}
            disabled={locked}
            nodeOverride
            agentRef={r.ref}
            {...(engine
              ? { engineMeta: engine, aliases: config.settings.engines[engine.id]?.aliases ?? {} }
              : {})}
            value={r.modelConfig ?? (r.model ? { model: r.model } : {})}
            onChange={(value) => change({ ...reset(), ...modelPayload(value) })}
          />
        </div>
      </>
    );
  }
  const updateResource = (index: number, patch: Partial<WishDefinition['resources'][number]>) =>
    set({ resources: d.resources.map((r, i) => (index === i ? { ...r, ...patch } : r)) });
  function add(kind: 'chat' | 'flow') {
    let i = d.resources.length + 1;
    while (d.resources.some((r) => r.id === 'r' + i)) i++;
    const f = flows[0];
    set({
      resources: [
        ...d.resources,
        {
          id: 'r' + i,
          kind,
          name: kind === 'chat' ? '执行员 ' + i : (f?.name ?? '子规划'),
          ref: kind === 'chat' ? (agents[0]?.id ?? '') : (f?.id ?? ''),
          usage: '',
        },
      ],
    });
  }
  return (
    <fieldset className="wish-editor" disabled={locked}>
      <div className="wish-row">
        <label>
          团队名称
          <input value={d.name} onChange={(e) => set({ name: e.target.value })} />
        </label>
        <label>
          简介
          <input value={d.description ?? ''} onChange={(e) => set({ description: e.target.value })} />
        </label>
      </div>
      {d.research && (
        <small>
          调研模板会核对四份文档的文件名、正文长度、对比表、阶段与风险标注、来源数量。请保留前三个角色的职责，确认资料调研员具备联网工具。
        </small>
      )}
      <div className="wish-heading">队长</div>
      {role(d.captain, (captain) => set({ captain }), true)}
      <small>队长按提示词只负责指挥。自动全授权允许工具修改文件和执行命令，额外授权请求将被拒绝。</small>
      {(['playbook', 'requirements'] as const).map((field, i) => {
        const key = i === 0 ? 'playbookRef' : 'requirementsRef';
        const ref = d[key];
        return (
          <div key={field} className="wish-block">
            <div className="wish-line">
              <strong>{i ? '交付要求' : '做事倾向'}</strong>
              <select
                aria-label={'引用' + (i ? '交付要求' : '做事倾向')}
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
            </div>
            <textarea
              aria-label={i ? '交付要求' : '做事倾向'}
              rows={d.research ? 5 : 3}
              readOnly={!!ref}
              value={
                ref && !locked
                  ? (config.assets.find((a) => a.kind === 'prompts' && a.id === ref)?.content ?? '引用已失效')
                  : d[field]
              }
              onChange={(e) => set({ [field]: e.target.value })}
            />
          </div>
        );
      })}
      <div className="wish-line">
        <strong>可用资源 · {d.resources.length}</strong>
        {!locked && (
          <div className="row">
            <button type="button" disabled={!agents.length} onClick={() => add('chat')}>
              ＋ 智能体
            </button>
            <button type="button" disabled={!flows.length} onClick={() => add('flow')}>
              ＋ 子规划
            </button>
          </div>
        )}
      </div>
      {d.resources.map((r, i) => (
        <section className="wish-box" key={r.id}>
          <div className="wish-line">
            <b>
              {r.kind === 'chat' ? '单聊' : '子规划'} · {r.id}
            </b>
            <input
              aria-label="资源别名"
              value={r.name}
              onChange={(e) => updateResource(i, { name: e.target.value })}
            />
            {!locked && !(d.research && ['r1', 'r2', 'r3'].includes(r.id)) && (
              <button
                type="button"
                onClick={() => set({ resources: d.resources.filter((t) => t.id !== r.id) })}
              >
                移除
              </button>
            )}
          </div>
          {r.kind === 'chat' ? (
            role(
              r,
              (next) =>
                set({
                  resources: d.resources.map((item, j) => (j === i ? (next as typeof r) : item)),
                }),
              false,
            )
          ) : (
            <select
              aria-label="子规划"
              value={r.ref}
              onChange={(e) => updateResource(i, { ref: e.target.value })}
            >
              {flows.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name ?? f.id}
                </option>
              ))}
            </select>
          )}
          <textarea
            aria-label="资源使用说明"
            rows={2}
            placeholder="告诉队长何时调用、适合续聊还是新开，以及期待的交付"
            value={r.usage}
            onChange={(e) => updateResource(i, { usage: e.target.value })}
          />
        </section>
      ))}
      <div className="wish-heading">运行限制</div>
      <div className="wish-row">
        {(['maxRounds', 'maxMinutes', 'watchdogMinutes'] as const).map((k, i) => (
          <label key={k}>
            {['决策轮次', '总时长（分钟）', '超时提醒（分钟）'][i]}
            <input
              type="number"
              min={1}
              value={d[k] || ''}
              onChange={(e) => set({ [k]: Number(e.target.value) })}
            />
          </label>
        ))}
      </div>
    </fieldset>
  );
}
export function WishLibrary({ config }: { config: ConfigSnapshotPublic }) {
  const { client, reloadConfig, openPlan, plans, activeWorkspaceId, dispatchResult } = useStudio();
  const [edit, change] = useState<WishTemplate | null>(null);
  const [error, report] = useState('');
  const [target, choose] = useState('');
  const [goal, describe] = useState('');
  const [busy, setBusy] = useState(false);
  useWorkspaceSwitchGuard(
    () =>
      !busy &&
      (!edit ||
        (edit.layer === 'builtin' && !goal) ||
        window.confirm('切换工作区会关闭当前许愿模板，未保存的修改将丢失。继续切换？')),
  );
  const items = config.wishes ?? [];
  const blank = (): WishTemplate => ({
    id: 'wish-' + Date.now().toString(36),
    layer: activeWorkspaceId ? 'workspace' : 'global',
    definition: newWish(
      config.agents.find((a) => a.status === 'valid' && !['assistant', 'studio-guide'].includes(a.id))?.id ??
        '',
    ),
  });
  async function run(action: () => Promise<void>) {
    setBusy(true);
    report('');
    try {
      await action();
    } catch (e) {
      report(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  async function save(t: WishTemplate) {
    if (t.layer === 'builtin') return;
    const result = await client.putConfig(
      'wishes',
      t.id,
      JSON.stringify(
        { ...t.definition, schemaVersion: 1, version: (t.definition.version ?? 0) + 1 },
        null,
        2,
      ),
      t.etag ?? CONFIG_IF_MATCH_ABSENT,
      t.layer,
    );
    if (!result.ok) throw Error(result.error.message);
    await reloadConfig();
    change(null);
  }
  async function applyTeam(t: WishTemplate) {
    if (!activeWorkspaceId) throw Error('请先选择工作区');
    const planId = asPlanId(target || 'wish_' + crypto.randomUUID());
    if (!target) {
      const created = await dispatchResult({
        type: 'plan.create',
        scope: { kind: 'workspace', workspaceId: activeWorkspaceId },
        defaultWorkspaceId: activeWorkspaceId,
        planId,
        title: goal.slice(0, 26),
        goal,
      });
      if (!created.ok) throw Error(created.error.message);
    }
    const res = await dispatchResult({
      type: 'plan.branch_add',
      planId,
      title: goal.slice(0, 26),
      goal,
      kind: 'run',
      detached: true,
      wish: t.definition,
      draft: true,
    });
    if (!res.ok) throw Error(res.error.message);
    openPlan(planId);
  }
  return (
    <div className="wish-library">
      {error && <div role="alert">{error}</div>}
      {!edit ? (
        <>
          <div className="wish-line">
            <h3>许愿模板</h3>
            <button type="button" className="primary" onClick={() => change(blank())}>
              ＋ 新建模板
            </button>
          </div>
          {['workspace', 'global', 'builtin'].map((layer, i) => (
            <section key={layer}>
              <div className="wish-heading">{['工作区', '全局', '内置'][i]}</div>
              {items
                .filter((t) => t.layer === layer)
                .map((t) => (
                  <div key={t.id} className="wish-tile">
                    <span className="wish-star">✦</span>
                    <div>
                      <strong>{t.definition.name}</strong>{' '}
                      <small>
                        {t.id} · 第 {t.definition.version ?? 1} 版
                      </small>
                      <p>{t.definition.description}</p>
                      <small>
                        队长 {t.definition.captain.ref} · {t.definition.resources.length} 项资源 ·{' '}
                        {t.definition.maxRounds} 轮 / {t.definition.maxMinutes} 分钟
                      </small>
                    </div>
                    <div className="row">
                      <button
                        type="button"
                        onClick={() =>
                          change({
                            ...blank(),
                            definition: { ...t.definition, name: t.definition.name + ' · 副本' },
                          })
                        }
                      >
                        复制
                      </button>
                      {t.layer !== 'builtin' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            if (window.confirm('删除本层模板？已创建的许愿节点不受影响。'))
                              void run(async () => {
                                const r = await client.deleteConfig(
                                  'wishes',
                                  t.id,
                                  t.etag!,
                                  t.layer === 'workspace' ? 'workspace' : 'global',
                                );
                                if (!r.ok) throw Error(r.error.message);
                                await reloadConfig();
                              });
                          }}
                        >
                          删除
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          change(t);
                          report('');
                        }}
                      >
                        {t.layer === 'builtin' ? '查看与使用' : '编辑与使用'}
                      </button>
                    </div>
                  </div>
                ))}
              {!items.some((t) => t.layer === layer) && <small>暂无模板</small>}
            </section>
          ))}
        </>
      ) : (
        <>
          <div className="wish-line">
            <button type="button" onClick={() => change(null)}>
              ‹ 返回模板
            </button>
            {edit.layer !== 'builtin' && (
              <>
                <select
                  aria-label="保存层"
                  value={edit.layer}
                  onChange={(e) =>
                    change({
                      id: edit.id,
                      definition: edit.definition,
                      layer: e.target.value === 'workspace' ? 'workspace' : 'global',
                    })
                  }
                >
                  <option disabled={!activeWorkspaceId} value="workspace">
                    工作区
                  </option>
                  <option value="global">全局</option>
                </select>
                <button type="button" disabled={busy} onClick={() => void run(() => save(edit))}>
                  保存模板
                </button>
              </>
            )}
            {edit.layer === 'builtin' && (
              <button
                type="button"
                onClick={() => change({ ...blank(), id: edit.id, definition: edit.definition })}
              >
                复制覆盖
              </button>
            )}
          </div>
          <div className="wish-box">
            <strong>使用这支团队</strong>
            <textarea
              aria-label="本次愿望"
              placeholder="填入本次愿望，先创建画布草稿"
              value={goal}
              onChange={(e) => describe(e.target.value)}
            />
            <div className="wish-line">
              <select aria-label="目标画布" value={target} onChange={(e) => choose(e.target.value)}>
                <option value="">创建新规划</option>
                {plans
                  .filter((p) => p.status === 'active' && p.workspaceId === activeWorkspaceId)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
              </select>
              <button
                type="button"
                className="primary"
                disabled={busy || !goal.trim()}
                onClick={() => void run(() => applyTeam(edit))}
              >
                投入画布
              </button>
            </div>
          </div>
          <WishEditor
            config={config}
            value={edit.definition}
            locked={edit.layer === 'builtin'}
            onChange={(definition) => change({ ...edit, definition })}
          />
        </>
      )}
    </div>
  );
}
