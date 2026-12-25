import { DEFAULT_RECOVERY_POLICY, type RecoveryPolicy } from '@nan-studio/protocol';
import './nodeRecovery.css';

export function RecoverySettings({
  policy = DEFAULT_RECOVERY_POLICY,
  onChange,
}: {
  readonly policy: RecoveryPolicy | undefined;
  readonly onChange: (policy: RecoveryPolicy) => void;
}) {
  const manual = policy.mode === 'manual';
  return (
    <section className="recovery-settings">
      <strong>失败自动恢复</strong>
      <label>
        恢复策略
        <select
          value={policy.mode}
          onChange={(e) => onChange({ ...policy, mode: e.target.value as RecoveryPolicy['mode'] })}
        >
          <option value="manual">手动处理</option>
          <option value="assisted">助理介入</option>
          <option value="automatic">全自动恢复</option>
        </select>
      </label>
      <label>
        恢复范围
        <select
          value={policy.scope}
          onChange={(e) => onChange({ ...policy, scope: e.target.value as RecoveryPolicy['scope'] })}
        >
          <option value="join_first">汇合级优先（无汇合时单节点）</option>
          <option value="node">单节点恢复</option>
        </select>
      </label>
      <label>
        最大自动恢复次数
        <select
          disabled={manual}
          value={policy.maxAttempts}
          onChange={(e) => onChange({ ...policy, maxAttempts: Number(e.target.value) })}
        >
          {Array.from({ length: 10 }, (_, i) => i + 1).map((attempt) => (
            <option key={attempt} value={attempt}>
              {attempt} 次
            </option>
          ))}
        </select>
      </label>
      <span className="muted">
        {manual
          ? '次数上限仅在助理介入或全自动恢复时生效。'
          : policy.mode === 'assisted'
            ? '修复草稿需确认后执行。'
            : '修复草稿通过校验后自动执行。'}
        达到上限后暂停，等待人工介入。失败记录保留，合回冲突沿用同一修复流程。
      </span>
    </section>
  );
}
