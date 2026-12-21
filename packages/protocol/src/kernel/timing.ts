/**
 * Segmented active execution timing state derived deterministically from event timestamps.
 * Excludes paused, awaiting-approval, queued, idle, and terminal intervals.
 */
export interface ActiveTimingState {
  readonly accumulatedActiveMs: number;
  readonly activeSegmentStartedAtMs: number | null;
}

export function initialActiveTiming(): ActiveTimingState {
  return {
    accumulatedActiveMs: 0,
    activeSegmentStartedAtMs: null,
  };
}

export function startTimingSegment(timing: ActiveTimingState | undefined, atMs: number): ActiveTimingState {
  const accumulated = timing?.accumulatedActiveMs ?? 0;
  if (timing && timing.activeSegmentStartedAtMs !== null) {
    return timing;
  }
  return {
    accumulatedActiveMs: accumulated,
    activeSegmentStartedAtMs: atMs,
  };
}

export function pauseTimingSegment(timing: ActiveTimingState | undefined, atMs: number): ActiveTimingState {
  if (!timing) {
    return initialActiveTiming();
  }
  if (timing.activeSegmentStartedAtMs === null) {
    return timing;
  }
  const delta = Math.max(0, atMs - timing.activeSegmentStartedAtMs);
  return {
    accumulatedActiveMs: timing.accumulatedActiveMs + delta,
    activeSegmentStartedAtMs: null,
  };
}

export function syncTimingActivity(
  timing: ActiveTimingState | undefined,
  active: boolean,
  atMs: number,
): ActiveTimingState {
  return active ? startTimingSegment(timing, atMs) : pauseTimingSegment(timing, atMs);
}

export function resolveActiveTimingMs(timing: ActiveTimingState | undefined, nowMs: number): number {
  if (!timing) return 0;
  if (timing.activeSegmentStartedAtMs === null) {
    return timing.accumulatedActiveMs;
  }
  return timing.accumulatedActiveMs + Math.max(0, nowMs - timing.activeSegmentStartedAtMs);
}
