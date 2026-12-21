import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type {
  CanvasInkStroke,
  CanvasStickyNote,
  CanvasWorkBoxOverride,
  PlanCanvasSidecarState,
  PlanId,
  Result,
  StudioError,
} from '@nan-studio/protocol';
import { err, makeError, ok } from '@nan-studio/protocol';

function encodeSidecarFileName(planId: string): string {
  const encoded = encodeURIComponent(planId).replace(/\./g, '%2E').replace(/\*/g, '%2A');
  return `${encoded}.json`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidSidecarSnapshot(value: unknown): value is Record<string, unknown> {
  if (!isPlainRecord(value)) return false;
  return (
    value['schemaVersion'] === 1 &&
    Array.isArray(value['stickies']) &&
    Array.isArray(value['strokes']) &&
    isPlainRecord(value['workOverrides'])
  );
}

/**
 * Normalize a persisted sidecar snapshot, silently stripping legacy `areas` / `areaId`
 * fields and downgrading legacy `area`-owned strokes to `global` for backward compatibility.
 */
function normalizeSidecarSnapshot(raw: Record<string, unknown>): PlanCanvasSidecarState {
  const rawStickies = raw['stickies'] as readonly unknown[];
  const stickies: CanvasStickyNote[] = rawStickies.filter(isPlainRecord).map((s) => {
    const { areaId: _legacyAreaId, ...rest } = s;
    return rest as unknown as CanvasStickyNote;
  });

  const rawStrokes = raw['strokes'] as readonly unknown[];
  const strokes: CanvasInkStroke[] = rawStrokes.filter(isPlainRecord).map((st) => {
    if (st['ownerType'] === 'area') {
      return {
        id: String(st['id'] ?? ''),
        ownerType: 'global',
        ownerId: null,
        color: String(st['color'] ?? ''),
        points: (Array.isArray(st['points']) ? st['points'] : []) as readonly (readonly [number, number])[],
      };
    }
    return st as unknown as CanvasInkStroke;
  });

  const rawOverrides = raw['workOverrides'] as Record<string, unknown>;
  const workOverrides: Record<string, CanvasWorkBoxOverride> = {};
  for (const [workId, ov] of Object.entries(rawOverrides)) {
    if (!isPlainRecord(ov)) continue;
    const { areaId: _legacyAreaId, ...rest } = ov;
    workOverrides[workId] = rest as unknown as CanvasWorkBoxOverride;
  }

  return {
    schemaVersion: 1,
    stickies,
    strokes,
    workOverrides,
  };
}

/**
 * File-backed atomic store for Plan Canvas sidecar state (`StickyNote`,
 * `ScopedInkStroke`, `WorkOverrides`) under `<runtimeDir>/plan-canvas-sidecars/`.
 * Kept outside SQLite event streams and FlowIR to avoid polluting execution history.
 */
export class FsPlanCanvasSidecarStore {
  private readonly sidecarsDir: string;
  private readonly resolvedSidecarsDir: string;
  private tmpSeq = 0;

  constructor(runtimeDir: string) {
    this.sidecarsDir = join(runtimeDir, 'plan-canvas-sidecars');
    mkdirSync(this.sidecarsDir, { recursive: true });
    this.resolvedSidecarsDir = resolve(this.sidecarsDir);
  }

  read(planId: PlanId): Result<PlanCanvasSidecarState | null, StudioError> {
    const pathRes = this.resolveSidecarPath(planId);
    if (!pathRes.ok) return pathRes;
    const filePath = pathRes.value;
    if (!existsSync(filePath)) {
      return ok(null);
    }
    try {
      const raw = readFileSync(filePath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (!isValidSidecarSnapshot(parsed)) {
        return err(makeError('STORE_UNAVAILABLE', `Corrupted plan canvas sidecar snapshot for "${planId}"`));
      }
      return ok(normalizeSidecarSnapshot(parsed));
    } catch (cause) {
      return err(
        makeError(
          'STORE_UNAVAILABLE',
          `Failed to read plan canvas sidecar for "${planId}": ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
      );
    }
  }

  write(planId: PlanId, state: PlanCanvasSidecarState): Result<PlanCanvasSidecarState, StudioError> {
    const pathRes = this.resolveSidecarPath(planId);
    if (!pathRes.ok) return pathRes;
    const filePath = pathRes.value;
    const tmpPath = `${filePath}.tmp-${process.pid}-${this.tmpSeq++}`;
    try {
      mkdirSync(this.sidecarsDir, { recursive: true });
      writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
      renameSync(tmpPath, filePath);
      return ok(state);
    } catch (cause) {
      try {
        rmSync(tmpPath, { force: true });
      } catch {
        // Best-effort cleanup of temp file
      }
      return err(
        makeError(
          'STORE_UNAVAILABLE',
          `Failed to persist plan canvas sidecar for "${planId}": ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
      );
    }
  }

  delete(planId: PlanId): Result<void, StudioError> {
    const pathRes = this.resolveSidecarPath(planId);
    if (!pathRes.ok) return pathRes;
    try {
      rmSync(pathRes.value, { force: true });
      return ok(undefined);
    } catch (cause) {
      return err(
        makeError(
          'STORE_UNAVAILABLE',
          `Failed to delete plan canvas sidecar for "${planId}": ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
      );
    }
  }

  private resolveSidecarPath(planId: PlanId): Result<string, StudioError> {
    if (!planId || planId.includes('\0')) {
      return err(makeError('INVALID_COMMAND_PAYLOAD', 'Invalid planId'));
    }
    const target = resolve(this.resolvedSidecarsDir, encodeSidecarFileName(planId));
    if (!target.startsWith(`${this.resolvedSidecarsDir}${sep}`)) {
      return err(makeError('INVALID_COMMAND_PAYLOAD', `Invalid planId "${planId}"`));
    }
    return ok(target);
  }
}
