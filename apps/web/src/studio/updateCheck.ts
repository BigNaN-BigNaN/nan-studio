export interface UpdateResultRecord {
  readonly ok: boolean;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly channel: string;
  readonly finishedAtMs: number;
  readonly message?: string;
}

export interface UpdateVersionOption {
  readonly version: string;
  readonly stability: 'stable' | 'unstable';
  readonly isRecommended: boolean;
  readonly updateCommand?: string;
}

export interface UpdateCheckResponse {
  readonly available?: boolean;
  readonly currentVersion?: string;
  readonly currentIsStable?: boolean;
  readonly latestVersion?: string;
  readonly latestStableVersion?: string | null;
  readonly latestUnstableVersion?: string | null;
  readonly recommendedVersion?: string | null;
  readonly availableVersions?: readonly UpdateVersionOption[];
  readonly autoAvailable?: boolean;
  readonly manualAvailable?: boolean;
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
  readonly recommendedVersion: string;
  readonly latestStableVersion: string | null;
  readonly latestUnstableVersion: string | null;
  readonly availableVersions: readonly UpdateVersionOption[];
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

function normalizeAvailableVersions(data: UpdateCheckResponse): readonly UpdateVersionOption[] {
  if (Array.isArray(data.availableVersions) && data.availableVersions.length > 0) {
    return data.availableVersions.filter(
      (item): item is UpdateVersionOption =>
        Boolean(item) &&
        typeof item.version === 'string' &&
        item.version.length > 0 &&
        (item.stability === 'stable' || item.stability === 'unstable'),
    );
  }

  const fallback: UpdateVersionOption[] = [];
  if (typeof data.latestStableVersion === 'string' && data.latestStableVersion.length > 0) {
    fallback.push({
      version: data.latestStableVersion,
      stability: 'stable',
      isRecommended: true,
      ...(data.updateCommand ? { updateCommand: data.updateCommand } : {}),
    });
  }
  if (typeof data.latestUnstableVersion === 'string' && data.latestUnstableVersion.length > 0) {
    fallback.push({
      version: data.latestUnstableVersion,
      stability: 'unstable',
      isRecommended: fallback.length === 0,
      ...(data.updateCommand ? { updateCommand: data.updateCommand } : {}),
    });
  }
  if (fallback.length > 0) return fallback;

  if (typeof data.latestVersion === 'string' && data.latestVersion.length > 0) {
    // 保守策略：旧响应缺少稳定性元数据时不假设为稳定版，避免跳过风险提示与二次确认。
    const isExplicitlyStable = data.latestStableVersion === data.latestVersion;
    return [
      {
        version: data.latestVersion,
        stability: isExplicitlyStable ? 'stable' : 'unstable',
        isRecommended: true,
        ...(data.updateCommand ? { updateCommand: data.updateCommand } : {}),
      },
    ];
  }
  return [];
}

export function getDefaultUpdateOption(hint: UpdateHint): UpdateVersionOption | null {
  const stable = hint.availableVersions.find((item) => item.stability === 'stable');
  if (stable) return stable;
  const recommended = hint.availableVersions.find((item) => item.version === hint.recommendedVersion);
  if (recommended) return recommended;
  return hint.availableVersions[0] ?? null;
}

export function isOnlyUnstableAvailable(hint: UpdateHint): boolean {
  return (
    hint.availableVersions.length > 0 && hint.availableVersions.every((item) => item.stability === 'unstable')
  );
}

export function toUpdateHint(data: UpdateCheckResponse | null): UpdateHint | null {
  if (!data?.available || !data.currentVersion) return null;
  const availableVersions = normalizeAvailableVersions(data);
  if (availableVersions.length === 0) return null;

  const stableOption = availableVersions.find((item) => item.stability === 'stable');
  const recommendedVersion =
    data.recommendedVersion ?? stableOption?.version ?? data.latestVersion ?? availableVersions[0]?.version;
  if (!recommendedVersion) return null;

  const latestVersion = data.latestVersion ?? recommendedVersion;
  return {
    currentVersion: data.currentVersion,
    latestVersion,
    recommendedVersion,
    latestStableVersion:
      data.latestStableVersion ??
      availableVersions.find((item) => item.stability === 'stable')?.version ??
      null,
    latestUnstableVersion:
      data.latestUnstableVersion ??
      availableVersions.find((item) => item.stability === 'unstable')?.version ??
      null,
    availableVersions,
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
