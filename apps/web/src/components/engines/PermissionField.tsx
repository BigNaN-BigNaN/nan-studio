import type { EngineId, EngineStatus, PermissionMode } from '@nan-studio/protocol';

export const permissionLabels: Record<PermissionMode, string> = {
  read_only: '只读',
  auto: '全自动',
  ask: '逐次询问',
};

export function getAvailablePermissionModes(
  engine?: EngineId,
  meta?: EngineStatus,
): readonly PermissionMode[] {
  return (
    meta?.capabilities?.permissionModes ??
    (engine === 'native' ? ['read_only', 'ask', 'auto'] : ['read_only', 'auto'])
  );
}

export function PermissionField({
  value,
  modes,
  disabled,
  testId,
  onChange,
  engine,
}: {
  value: PermissionMode;
  modes: readonly PermissionMode[];
  engine?: EngineId | undefined;
  disabled?: boolean;
  testId: string;
  onChange: (value: PermissionMode) => void;
}) {
  const supported = modes.includes(value);
  return (
    <label className="col" style={{ gap: 4 }}>
      <span className="muted">权限模式</span>
      <select
        data-testid={testId}
        disabled={disabled}
        value={supported ? value : ''}
        onChange={(e) => onChange(e.target.value as PermissionMode)}
      >
        {!supported && (
          <option disabled value="">
            请选择权限
          </option>
        )}
        {modes.map((mode) => (
          <option value={mode} key={mode}>
            {permissionLabels[mode]}
          </option>
        ))}
      </select>
      {!supported && <small role="alert">当前引擎不支持「{permissionLabels[value]}」，请重新选择。</small>}
      {supported && value === 'auto' && (
        <small className="muted">
          {engine === 'codex' ? 'Codex 将跳过命令审批和沙箱限制。' : '允许引擎自动执行命令和修改文件。'}
        </small>
      )}
    </label>
  );
}
