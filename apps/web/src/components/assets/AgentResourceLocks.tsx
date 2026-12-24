import {
  getEffectiveWorkspaceResourceLocks,
  isWorkspaceResourceLocksEnabled,
  resolveResourceLockSpecStrict,
  type WorkspaceConfig,
} from '@nan-studio/protocol';
import { useStudio } from '../../studio/StudioContext.js';

export function AgentResourceLocks({
  workspace,
  selected,
  onChange,
}: {
  readonly workspace?: WorkspaceConfig | undefined;
  readonly selected: readonly string[];
  readonly onChange?: (next: string[]) => void;
}) {
  const { config } = useStudio();
  const globalLocks = config?.settings.globalResourceLocks ?? [];
  const rules = getEffectiveWorkspaceResourceLocks(workspace, { includeDisabled: true, globalLocks });
  const bindings = new Map<string, string[]>();
  const unmatched: string[] = [];
  for (const raw of new Set(selected)) {
    const result = resolveResourceLockSpecStrict(raw, workspace, globalLocks);
    const key = result.ok ? `${result.value.scope}:${result.value.id}` : undefined;
    if (key && rules.some((rule) => `${rule.scope}:${rule.id}` === key)) {
      bindings.set(key, [...(bindings.get(key) ?? []), raw]);
    } else {
      unmatched.push(raw);
    }
  }

  return (
    <section className="resource-lock-list" data-testid="agent-required-locks-section">
      <strong>所需资源锁</strong>
      {workspace && !isWorkspaceResourceLocksEnabled(workspace) && (
        <div className="notice-banner warn">当前工作区未开启资源锁，以下配置已保留但暂不生效</div>
      )}
      {(['global', 'workspace'] as const).map((scope) => {
        const group = rules.filter(
          (rule) => rule.scope === scope && (onChange || bindings.has(`${scope}:${rule.id}`)),
        );
        if (!group.length) return null;
        const label = scope === 'global' ? '全局' : '工作区';
        return (
          <div className="resource-lock-list" key={scope}>
            <span className="muted">{label}锁</span>
            {group.map((rule) => {
              const key = `${scope}:${rule.id}`;
              const values = bindings.get(key);
              const Row = onChange ? 'label' : 'div';
              return (
                <Row className="resource-lock-choice" key={key}>
                  {onChange && (
                    <input
                      type="checkbox"
                      data-testid={`agent-lock-check-${key}`}
                      checked={Boolean(values)}
                      onChange={() =>
                        onChange(
                          values ? selected.filter((raw) => !values.includes(raw)) : [...selected, key],
                        )
                      }
                    />
                  )}
                  <strong className="resource-lock-ellipsis" title={rule.label || rule.id}>
                    {rule.label || rule.id}
                  </strong>
                  <span className="mono resource-lock-ellipsis" title={rule.id}>
                    {rule.id}
                  </span>
                  <span className="pill">{label}</span>
                  <span>上限 {rule.capacity}</span>
                  <span className={rule.enabled === false ? 'pill' : 'pill green'}>
                    {rule.enabled === false ? '已停用' : '已启用'}
                  </span>
                </Row>
              );
            })}
          </div>
        );
      })}
      {unmatched.length > 0 && (
        <div className="resource-lock-list">
          <span className="muted">未配置锁</span>
          {unmatched.map((raw) => (
            <div className="resource-lock-choice" key={raw}>
              <span className="mono resource-lock-ellipsis" title={raw}>
                {raw}
              </span>
              <span className="pill wait">未配置</span>
              {onChange && (
                <button
                  type="button"
                  aria-label={`移除资源锁 ${raw}`}
                  onClick={() => onChange(selected.filter((value) => value !== raw))}
                >
                  移除
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {rules.length === 0 && unmatched.length === 0 ? (
        <span className="muted">
          {workspace ? '当前工作区暂无可用资源锁，可前往工作区设置配置' : '当前通道暂无可用全局锁'}
        </span>
      ) : !onChange && selected.length === 0 ? (
        <span className="muted">尚未绑定资源锁</span>
      ) : null}
    </section>
  );
}
