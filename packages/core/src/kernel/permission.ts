import type { EngineCapabilities, PermissionPolicy, Result, StudioError } from '@nan-studio/protocol';
import { err, makeError, ok } from '@nan-studio/protocol';

/** A frozen session or explicit invocation takes precedence over the configured default. */
export function resolvePermission(
  engine: string,
  capabilities: Pick<EngineCapabilities, 'permissionModes'> | undefined,
  configured?: PermissionPolicy,
  override?: PermissionPolicy,
): Result<PermissionPolicy, StudioError> {
  const policy = override ?? configured ?? { mode: 'read_only' };
  if (capabilities && !capabilities.permissionModes.includes(policy.mode)) {
    return err(
      makeError('PERMISSION_UNSUPPORTED', `引擎 "${engine}" 不支持权限模式 "${policy.mode}"，请重新选择`),
    );
  }
  return ok(policy);
}
