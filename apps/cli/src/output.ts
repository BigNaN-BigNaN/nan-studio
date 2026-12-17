import type { CommandResult, StudioError, StudioErrorCode } from '@nan-studio/protocol';

export interface CliEnvelope<T = unknown> {
  readonly ok: boolean;
  readonly command: string;
  readonly data?: T;
  readonly error?: StudioError;
}

export function exitCodeForError(code: StudioErrorCode): number {
  switch (code) {
    case 'INVALID_COMMAND_PAYLOAD':
    case 'CONFIG_INVALID':
    case 'INVALID_REJECT_TARGET':
    case 'LOOP_LIMIT_EXCEEDED':
      return 2;
    case 'UNAUTHENTICATED':
    case 'FORBIDDEN':
    case 'ORIGIN_REJECTED':
    case 'CHANNEL_INVALID':
    case 'CHANNEL_MISMATCH':
    case 'HOME_REQUIRED':
    case 'HOME_FORBIDDEN':
    case 'FEDERATED_AUTH_FAILED':
    case 'STORE_UNAVAILABLE':
      return 3;
    case 'STALE_VIEW':
    case 'CONFIG_CONFLICT':
    case 'IDEMPOTENCY_MISMATCH':
    case 'LOCKED':
    case 'WORK_ALREADY_EXISTS':
    case 'LEASE_ALREADY_EXISTS':
    case 'INVALID_STATE_TRANSITION':
      return 4;
    default:
      return 1;
  }
}

export function emitJson(obj: unknown): void {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

export function emitResult<T>(
  command: string,
  res: CommandResult<T>,
  json: boolean,
  humanFormatter?: (val: T) => string,
): number {
  if (res.ok) {
    if (json) {
      emitJson({ ok: true, command, data: res.value } satisfies CliEnvelope<T>);
    } else if (humanFormatter) {
      const text = humanFormatter(res.value);
      if (text) process.stdout.write(`${text}\n`);
    } else if (res.value !== undefined) {
      process.stdout.write(`${JSON.stringify(res.value, null, 2)}\n`);
    }
    return 0;
  }

  if (json) {
    emitJson({ ok: false, command, error: res.error } satisfies CliEnvelope);
  } else {
    process.stderr.write(`Error [${res.error.code}]: ${res.error.message}\n`);
  }
  return exitCodeForError(res.error.code);
}
