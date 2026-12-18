export interface UpdateResultRecord {
  readonly ok: boolean;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly channel: string;
  readonly finishedAtMs: number;
  readonly message?: string;
}

export interface UpdateCheckResponse {
  readonly available?: boolean;
  readonly currentVersion?: string;
  readonly latestVersion?: string;
  readonly canUpdate?: boolean;
  readonly cannotUpdateReason?: string;
  readonly updateCommand?: string;
  readonly runningTaskCount?: number;
  readonly updating?: boolean;
  readonly channel?: string;
  readonly registry?: string;
  readonly fromCache?: boolean;
  readonly checkFailed?: boolean;
  readonly error?: string;
  readonly lastUpdateResult?: UpdateResultRecord | null;
}

export interface UpdateHint {
  readonly currentVersion: string;
  readonly latestVersion: string;
  readonly canUpdate: boolean;
  readonly cannotUpdateReason?: string;
  readonly updateCommand?: string;
  readonly runningTaskCount: number;
  readonly updating: boolean;
}

export interface TriggerSelfUpdateResponse {
  readonly status: 'scheduled' | 'up_to_date';
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly command?: string;
  readonly registry?: string;
  readonly startedAtMs: number;
}

const UPDATE_CHECK_EVENT = 'nan:update-check';
const OPEN_UPDATE_MODAL_EVENT = 'nan:open-update-modal';

export function toUpdateHint(data: UpdateCheckResponse | null): UpdateHint | null {
  if (!data?.available || !data.latestVersion || !data.currentVersion) return null;
  return {
    currentVersion: data.currentVersion,
    latestVersion: data.latestVersion,
    canUpdate: Boolean(data.canUpdate),
    ...(data.cannotUpdateReason ? { cannotUpdateReason: data.cannotUpdateReason } : {}),
    ...(data.updateCommand ? { updateCommand: data.updateCommand } : {}),
    runningTaskCount: data.runningTaskCount ?? 0,
    updating: Boolean(data.updating),
  };
}

export async function fetchUpdateCheck(opts?: {
  readonly force?: boolean;
  readonly signal?: AbortSignal;
}): Promise<UpdateCheckResponse | null> {
  const url = opts?.force ? '/api/admin/update-check?force=1' : '/api/admin/update-check';
  const res = await fetch(url, {
    cache: 'no-store',
    ...(opts?.signal ? { signal: opts.signal } : {}),
  });
  if (!res.ok) return null;
  return (await res.json()) as UpdateCheckResponse;
}

export async function triggerWebSelfUpdate(opts?: {
  readonly force?: boolean;
  readonly version?: string;
}): Promise<
  | { readonly ok: true; readonly data: TriggerSelfUpdateResponse }
  | { readonly ok: false; readonly message: string }
> {
  try {
    const res = await fetch('/api/admin/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts ?? {}),
    });
    const raw = (await res.json().catch(() => null)) as
      | (TriggerSelfUpdateResponse & { error?: { message?: string } })
      | null;
    if (!res.ok) {
      return {
        ok: false,
        message: raw?.error?.message ?? `更新请求失败 (HTTP ${res.status})`,
      };
    }
    if (!raw?.status) {
      return { ok: false, message: '服务端返回格式异常' };
    }
    return { ok: true, data: raw };
  } catch (cause) {
    return {
      ok: false,
      message: cause instanceof Error ? cause.message : '网络请求失败',
    };
  }
}

export function broadcastUpdateHint(hint: UpdateHint | null): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<UpdateHint | null>(UPDATE_CHECK_EVENT, { detail: hint }));
}

export function subscribeUpdateHint(listener: (hint: UpdateHint | null) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: Event) => {
    listener((event as CustomEvent<UpdateHint | null>).detail ?? null);
  };
  window.addEventListener(UPDATE_CHECK_EVENT, handler);
  return () => {
    window.removeEventListener(UPDATE_CHECK_EVENT, handler);
  };
}

export function requestOpenUpdateModal(hint: UpdateHint): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<UpdateHint>(OPEN_UPDATE_MODAL_EVENT, { detail: hint }));
}

export function subscribeOpenUpdateModal(listener: (hint: UpdateHint) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<UpdateHint | undefined>).detail;
    if (detail) listener(detail);
  };
  window.addEventListener(OPEN_UPDATE_MODAL_EVENT, handler);
  return () => {
    window.removeEventListener(OPEN_UPDATE_MODAL_EVENT, handler);
  };
}
