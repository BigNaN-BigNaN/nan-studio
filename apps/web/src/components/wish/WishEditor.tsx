import {
  asPlanId,
  CONFIG_IF_MATCH_ABSENT,
  type ConfigSnapshotPublic,
  type WishTemplate,
} from '@nan-studio/protocol';
import { useState } from 'react';
import { useWorkspaceSwitchGuard } from '../../interaction/InteractionContext.js';
import { useStudio } from '../../studio/StudioContext.js';
import { defaultWish, WishEditor } from './WishTeam.js';
export function WishLibrary({ config }: { config: ConfigSnapshotPublic }) {
  const { engines, client, reloadConfig, openPlan, plans, activeWorkspaceId, dispatchResult } = useStudio();
  const [edit, change] = useState<WishTemplate | null>(null);
  const [error, report] = useState('');
  const [using, apply] = useState(false);
  const [invalid, flag] = useState(false);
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
    definition: defaultWish(config, engines),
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
    close();
  }
  function close() {
    change(null);
    describe('');
    apply(false);
    choose('');
    report('');
    flag(false);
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
                        队长 {t.definition.captain.ref || t.definition.captain.engine} ·{' '}
                        {t.definition.resources.length} 项资源 · {t.definition.maxRounds} 轮 /{' '}
                        {t.definition.maxMinutes} 分钟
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
        <div className="wish-template-page">
          <div className="wish-line">
            <button type="button" onClick={close}>
              ‹ 返回模板
            </button>
            <div className="wish-tools">
              {edit.layer !== 'builtin' ? (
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
                  <button
                    type="button"
                    className="primary"
                    disabled={busy || invalid || !edit.definition.name.trim()}
                    onClick={() => void run(() => save(edit))}
                  >
                    保存模板
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => change({ ...blank(), id: edit.id, definition: edit.definition })}
                >
                  复制覆盖
                </button>
              )}
              <button
                type="button"
                className={edit.layer === 'builtin' ? 'primary' : ''}
                aria-expanded={using}
                onClick={() => apply(!using)}
              >
                {using ? '收起愿望' : '使用模板'}
              </button>
            </div>
          </div>
          <div className="wish-template-meta">
            <span className="wish-star">✦</span>
            <div>
              {edit.layer === 'builtin' ? (
                <>
                  <h2>{edit.definition.name}</h2>
                  <p>{edit.definition.description}</p>
                </>
              ) : (
                <>
                  <input
                    aria-label="团队名称"
                    placeholder="给模板起个名字"
                    value={edit.definition.name}
                    onChange={(e) =>
                      change({ ...edit, definition: { ...edit.definition, name: e.target.value } })
                    }
                  />
                  <input
                    aria-label="简介"
                    placeholder="添加一句简介，方便下次找到它"
                    value={edit.definition.description ?? ''}
                    onChange={(e) =>
                      change({ ...edit, definition: { ...edit.definition, description: e.target.value } })
                    }
                  />
                </>
              )}
            </div>
          </div>
          {using && (
            <div className="wish-box">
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
                  disabled={busy || invalid || !goal.trim()}
                  onClick={() => void run(() => applyTeam(edit))}
                >
                  投入画布
                </button>
              </div>
            </div>
          )}
          <WishEditor
            onInvalidChange={flag}
            config={config}
            value={edit.definition}
            locked={edit.layer === 'builtin'}
            onChange={(definition) => change({ ...edit, definition })}
          />
        </div>
      )}
    </div>
  );
}
