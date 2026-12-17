/**
 * Unified result envelope, status codes, usage error, and timing/validation helpers for sys-ops.
 */

export type SysOpStatus =
  | 'ok'
  | 'conflict'
  | 'dirty'
  | 'not_found'
  | 'locked'
  | 'blocked'
  | 'timeout'
  | 'aborted'
  | 'permission_denied'
  | 'error';

export type SysOpFailureStatus = Exclude<SysOpStatus, 'ok'>;

export interface SysOpDiagnostics {
  readonly command?: string;
  readonly exitCode?: number;
  readonly stderrTail?: string;
}

export interface SysOpResult<T> {
  readonly ok: boolean;
  readonly status: SysOpStatus;
  readonly data?: T;
  readonly message?: string;
  readonly diagnostics?: SysOpDiagnostics;
  readonly durationMs: number;
}

export type UntimedSysOpResult<T> = Omit<SysOpResult<T>, 'durationMs'>;

/**
 * Thrown strictly when a caller provides invalid arguments (missing required fields, wrong types).
 * All operational/runtime failures return a SysOpResult envelope instead of throwing.
 */
export class SysOpUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SysOpUsageError';
  }
}

export function okResult<T>(
  data?: T,
  extras?: {
    readonly message?: string | undefined;
    readonly diagnostics?: SysOpDiagnostics | undefined;
  },
): UntimedSysOpResult<T> {
  return {
    ok: true,
    status: 'ok',
    ...(data !== undefined ? { data } : {}),
    ...(extras?.message !== undefined ? { message: extras.message } : {}),
    ...(extras?.diagnostics !== undefined ? { diagnostics: extras.diagnostics } : {}),
  };
}

export function failResult<T = never>(
  status: SysOpFailureStatus,
  message: string,
  extras?: {
    readonly data?: T | undefined;
    readonly diagnostics?: SysOpDiagnostics | undefined;
  },
): UntimedSysOpResult<T> {
  return {
    ok: false,
    status,
    message,
    ...(extras?.data !== undefined ? { data: extras.data } : {}),
    ...(extras?.diagnostics !== undefined ? { diagnostics: extras.diagnostics } : {}),
  };
}

export async function runTimed<T>(fn: () => Promise<UntimedSysOpResult<T>>): Promise<SysOpResult<T>> {
  const startMs = performance.now();
  try {
    const res = await fn();
    const durationMs = Math.max(0, Math.round(performance.now() - startMs));
    return {
      ...res,
      durationMs,
    };
  } catch (err: unknown) {
    if (err instanceof SysOpUsageError) {
      throw err;
    }
    const durationMs = Math.max(0, Math.round(performance.now() - startMs));
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      status: 'error',
      message,
      durationMs,
    };
  }
}

const MAX_STDERR_TAIL_BYTES = 4096;

export function truncateTail(text: string, maxBytes: number = MAX_STDERR_TAIL_BYTES): string {
  const buf = Buffer.from(text, 'utf8');
  if (buf.byteLength <= maxBytes) {
    return text;
  }
  const sliced = buf.subarray(buf.byteLength - maxBytes);
  return sliced.toString('utf8');
}

export function sanitizeCommand(command: string): string {
  // Redact userinfo in URLs such as https://user:token@host/repo.git
  return command.replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/\s@]+)@/g, '$1***@');
}

export function makeDiagnostics(opts: {
  readonly command?: string;
  readonly exitCode?: number;
  readonly stderr?: string;
}): SysOpDiagnostics | undefined {
  const command = opts.command !== undefined ? sanitizeCommand(opts.command) : undefined;
  const stderrTail =
    opts.stderr !== undefined && opts.stderr.length > 0 ? truncateTail(opts.stderr) : undefined;
  const exitCode = opts.exitCode;

  if (command === undefined && exitCode === undefined && stderrTail === undefined) {
    return undefined;
  }
  return {
    ...(command !== undefined ? { command } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(stderrTail !== undefined ? { stderrTail } : {}),
  };
}

export function assertPlainObject(value: unknown, label = 'options'): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SysOpUsageError(`${label} must be a non-null plain object`);
  }
  return value as Record<string, unknown>;
}

export function requireNonEmptyString(obj: Record<string, unknown>, key: string): string {
  const val = obj[key];
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new SysOpUsageError(`"${key}" must be a non-empty string`);
  }
  return val;
}

export function requireString(obj: Record<string, unknown>, key: string): string {
  const val = obj[key];
  if (typeof val !== 'string') {
    throw new SysOpUsageError(`"${key}" must be a string`);
  }
  return val;
}

export function optionalString(obj: Record<string, unknown>, key: string): string | undefined {
  const val = obj[key];
  if (val === undefined) {
    return undefined;
  }
  if (typeof val !== 'string') {
    throw new SysOpUsageError(`"${key}" must be a string if provided`);
  }
  return val;
}

export function optionalBoolean(obj: Record<string, unknown>, key: string): boolean | undefined {
  const val = obj[key];
  if (val === undefined) {
    return undefined;
  }
  if (typeof val !== 'boolean') {
    throw new SysOpUsageError(`"${key}" must be a boolean if provided`);
  }
  return val;
}

export function optionalNumber(obj: Record<string, unknown>, key: string): number | undefined {
  const val = obj[key];
  if (val === undefined) {
    return undefined;
  }
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new SysOpUsageError(`"${key}" must be a finite number if provided`);
  }
  return val;
}

export function optionalPositiveInt(obj: Record<string, unknown>, key: string): number | undefined {
  const val = optionalNumber(obj, key);
  if (val === undefined) {
    return undefined;
  }
  if (!Number.isInteger(val) || val <= 0) {
    throw new SysOpUsageError(`"${key}" must be a positive integer if provided`);
  }
  return val;
}

export function optionalStringArray(
  obj: Record<string, unknown>,
  key: string,
): readonly string[] | undefined {
  const val = obj[key];
  if (val === undefined) {
    return undefined;
  }
  if (!Array.isArray(val) || val.some((item) => typeof item !== 'string')) {
    throw new SysOpUsageError(`"${key}" must be an array of strings if provided`);
  }
  return val as readonly string[];
}

export function optionalAbortSignal(obj: Record<string, unknown>, key = 'signal'): AbortSignal | undefined {
  const val = obj[key];
  if (val === undefined) {
    return undefined;
  }
  if (typeof val !== 'object' || val === null || !('aborted' in val)) {
    throw new SysOpUsageError(`"${key}" must be an AbortSignal if provided`);
  }
  return val as AbortSignal;
}
