import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import type {
  CanvasAnnotationRegion,
  CanvasInkStroke,
  CanvasMaterialNode,
  CanvasWorkBoxOverride,
  PlanCanvasSidecarState,
  PlanId,
  Result,
  StudioError,
} from '@nan-studio/protocol';
import {
  err,
  isCanvasAnnotationRegionValid,
  isCanvasMaterialNodeValid,
  makeError,
  ok,
} from '@nan-studio/protocol';

function encodeSidecarFileName(planId: string): string {
  const encoded = encodeURIComponent(planId).replace(/\./g, '%2E').replace(/\*/g, '%2A');
  return `${encoded}.json`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidSidecarSnapshot(value: unknown): value is Record<string, unknown> {
  if (!isPlainRecord(value)) return false;
  if (
    value['schemaVersion'] !== 1 ||
    !Array.isArray(value['materials']) ||
    !Array.isArray(value['strokes']) ||
    !isPlainRecord(value['workOverrides'])
  ) {
    return false;
  }
  if (value['annotations'] !== undefined && !Array.isArray(value['annotations'])) {
    return false;
  }
  return true;
}

function isMaterialCandidate(value: unknown): value is CanvasMaterialNode {
  if (!isPlainRecord(value)) return false;
  if (!isPlainRecord(value['source']) || !isPlainRecord(value['snapshot'])) return false;
  return isCanvasMaterialNodeValid(value as unknown as CanvasMaterialNode);
}

function isAnnotationRegionCandidate(value: unknown): value is CanvasAnnotationRegion {
  if (!isPlainRecord(value)) return false;
  if (
    typeof value['id'] !== 'string' ||
    typeof value['color'] !== 'string' ||
    typeof value['x'] !== 'number' ||
    typeof value['y'] !== 'number' ||
    typeof value['width'] !== 'number' ||
    typeof value['height'] !== 'number'
  ) {
    return false;
  }
  if (value['label'] !== undefined && typeof value['label'] !== 'string') {
    return false;
  }
  return isCanvasAnnotationRegionValid(value as unknown as CanvasAnnotationRegion);
}

/**
 * Normalize a persisted sidecar snapshot, silently stripping legacy `areas` / `areaId`
 * fields and downgrading legacy `area`-owned strokes to `global` for backward compatibility.
 */
function normalizeSidecarSnapshot(raw: Record<string, unknown>): PlanCanvasSidecarState {
  const rawMaterials = raw['materials'] as readonly unknown[];
  const materials: CanvasMaterialNode[] = rawMaterials.filter(isMaterialCandidate);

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

  const rawAnnotations = raw['annotations'];
  const annotations: CanvasAnnotationRegion[] | undefined = Array.isArray(rawAnnotations)
    ? rawAnnotations.filter(isAnnotationRegionCandidate).map((ann) => ({
        id: ann.id,
        x: ann.x,
        y: ann.y,
        width: ann.width,
        height: ann.height,
        color: ann.color,
        ...(ann.label !== undefined ? { label: ann.label } : {}),
      }))
    : undefined;

  return {
    schemaVersion: 1,
    materials,
    strokes,
    workOverrides,
    ...(annotations !== undefined ? { annotations } : {}),
  };
}

/**
 * File-backed atomic store for Plan Canvas sidecar state (`MaterialNode`,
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
      // v1.2.0 used the same schema version, but stored stickies instead of pinned materials.
      if (isPlainRecord(parsed) && Array.isArray(parsed['stickies']) && parsed['materials'] === undefined) {
        parsed['materials'] = [];
      }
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
    for (const material of state.materials) {
      if (!isCanvasMaterialNodeValid(material)) {
        return err(
          makeError(
            'INVALID_COMMAND_PAYLOAD',
            `Invalid material node "${material.id || '(empty)'}" in plan canvas sidecar`,
          ),
        );
      }
    }
    if (state.annotations !== undefined) {
      for (const annotation of state.annotations) {
        if (!isCanvasAnnotationRegionValid(annotation)) {
          return err(
            makeError(
              'INVALID_COMMAND_PAYLOAD',
              `Invalid annotation region "${annotation.id || '(empty)'}" in plan canvas sidecar`,
            ),
          );
        }
      }
    }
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
