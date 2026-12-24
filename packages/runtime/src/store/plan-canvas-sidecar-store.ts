import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { preservesMaterialOriginal } from '@nan-studio/core';
import type {
  CommitMaterialBatchRequest,
  CommitMaterialBatchResult,
  MaterialBatchReceipt,
  PlanCanvasSidecarPort,
} from '@nan-studio/engine';
import type {
  CanvasAnnotationRegion,
  CanvasInkStroke,
  CanvasMaterialNode,
  CanvasWorkBoxOverride,
  MaterialBatchId,
  PlanCanvasSidecarState,
  PlanId,
  Result,
  StudioError,
} from '@nan-studio/protocol';
import {
  asMaterialBatchId,
  createEmptyCanvasSidecar,
  err,
  isCanvasAnnotationRegionValid,
  isCanvasMaterialNodeValid,
  makeError,
  ok,
} from '@nan-studio/protocol';
import { FsBlobStore } from './blob-store.js';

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
  if (
    value['snapshot']['kind'] === 'turn' &&
    !isCanvasMaterialNodeValid(value as unknown as CanvasMaterialNode)
  ) {
    // Keep the stored original recoverable and block writes over the damaged record.
    throw new Error(`Invalid persisted turn material "${String(value['id'])}"`);
  }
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

function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

function normalizeBatchReceipts(raw: unknown): readonly MaterialBatchReceipt[] {
  if (!Array.isArray(raw)) return [];
  const out: MaterialBatchReceipt[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) continue;
    if (
      typeof item['batchId'] !== 'string' ||
      !item['batchId'].trim() ||
      typeof item['requestDigest'] !== 'string' ||
      !item['requestDigest'].trim() ||
      !Array.isArray(item['materialIds']) ||
      typeof item['createdAtMs'] !== 'number'
    ) {
      continue;
    }
    const materialIds = item['materialIds'].filter(
      (id): id is string => typeof id === 'string' && id.trim().length > 0,
    );
    out.push({
      batchId: asMaterialBatchId(item['batchId']),
      requestDigest: item['requestDigest'],
      materialIds,
      createdAtMs: item['createdAtMs'],
    });
  }
  return out;
}

interface InternalSidecarRecord {
  readonly state: PlanCanvasSidecarState;
  readonly revision: number;
  readonly receipts: readonly MaterialBatchReceipt[];
}

/**
 * File-backed atomic store for Plan Canvas sidecar state (`MaterialNode`,
 * `ScopedInkStroke`, `WorkOverrides`) under `<runtimeDir>/plan-canvas-sidecars/`.
 * Kept outside SQLite event streams and FlowIR to avoid polluting execution history.
 */
export class FsPlanCanvasSidecarStore implements PlanCanvasSidecarPort {
  private readonly sidecarsDir: string;
  private readonly resolvedSidecarsDir: string;
  private tmpSeq = 0;

  constructor(
    runtimeDir: string,
    private readonly blobs = new FsBlobStore(runtimeDir),
  ) {
    this.sidecarsDir = join(runtimeDir, 'plan-canvas-sidecars');
    mkdirSync(this.sidecarsDir, { recursive: true });
    this.resolvedSidecarsDir = resolve(this.sidecarsDir);
  }

  private readInternalRecord(planId: PlanId): Result<InternalSidecarRecord | null, StudioError> {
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
      const rawRev = parsed['revision'];
      const revision = typeof rawRev === 'number' && Number.isInteger(rawRev) && rawRev >= 0 ? rawRev : 0;
      const receipts = normalizeBatchReceipts(parsed['materialBatchReceipts']);
      return ok({
        state: normalizeSidecarSnapshot(parsed),
        revision,
        receipts,
      });
    } catch (cause) {
      return err(
        makeError(
          'STORE_UNAVAILABLE',
          `Failed to read plan canvas sidecar for "${planId}": ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
      );
    }
  }

  read(planId: PlanId): Result<PlanCanvasSidecarState | null, StudioError> {
    const rec = this.readInternalRecord(planId);
    if (!rec.ok) return rec;
    return ok(rec.value ? rec.value.state : null);
  }

  readWithRevision(
    planId: PlanId,
  ): Result<{ readonly state: PlanCanvasSidecarState; readonly revision: number }, StudioError> {
    const rec = this.readInternalRecord(planId);
    if (!rec.ok) return rec;
    if (!rec.value) {
      return ok({ state: createEmptyCanvasSidecar(), revision: 0 });
    }
    return ok({ state: rec.value.state, revision: rec.value.revision });
  }

  write(planId: PlanId, state: PlanCanvasSidecarState): Result<PlanCanvasSidecarState, StudioError> {
    const res = this.writeInternalChecked(planId, state, undefined, true);
    if (!res.ok) return res;
    return ok(res.value.state);
  }

  writeChecked(
    planId: PlanId,
    state: PlanCanvasSidecarState,
    expectedRevision?: number,
  ): Result<{ readonly state: PlanCanvasSidecarState; readonly revision: number }, StudioError> {
    return this.writeInternalChecked(planId, state, expectedRevision, false);
  }

  private writeInternalChecked(
    planId: PlanId,
    state: PlanCanvasSidecarState,
    expectedRevision: number | undefined,
    allowUnchecked: boolean,
  ): Result<{ readonly state: PlanCanvasSidecarState; readonly revision: number }, StudioError> {
    const materialIds = new Set<string>();
    for (const material of state.materials) {
      if (!isCanvasMaterialNodeValid(material) || materialIds.has(material.id)) {
        return err(
          makeError(
            'INVALID_COMMAND_PAYLOAD',
            `Invalid material node "${material.id || '(empty)'}" in plan canvas sidecar`,
          ),
        );
      }
      materialIds.add(material.id);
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
    const existingRes = this.readInternalRecord(planId);
    if (!existingRes.ok) return existingRes;
    const currentRevision = existingRes.value?.revision ?? 0;
    const existingReceipts = existingRes.value?.receipts ?? [];
    if (!allowUnchecked && expectedRevision === undefined && currentRevision > 0) {
      return err(
        makeError('INVALID_STATE_TRANSITION', '画布侧车已存在版本记录，保存时必须携带预期版本号', {
          reason: 'sidecar_revision_required',
          currentRevision,
        }),
      );
    }
    if (expectedRevision !== undefined && expectedRevision !== currentRevision) {
      return err(
        makeError('INVALID_STATE_TRANSITION', '画布侧车版本冲突，请刷新后重试', {
          reason: 'sidecar_revision_conflict',
          currentRevision,
        }),
      );
    }
    const previousMaterials = new Map(
      existingRes.value?.state.materials.map((material) => [material.id, material]),
    );
    for (const material of state.materials) {
      const previous = previousMaterials.get(material.id);
      if (previous && !preservesMaterialOriginal(previous, material)) {
        return err(
          makeError('INVALID_STATE_TRANSITION', '轮次结论的原始版本不可修改', {
            reason: 'material_original_immutable',
            materialId: material.id,
          }),
        );
      }
      const body = material.snapshot.kind === 'turn' ? material.snapshot.editedBody : undefined;
      if (body?.kind === 'blob') {
        const valid = this.validateEditedBlob(body.ref);
        if (!valid.ok) return valid;
      }
    }
    const nextRevision = currentRevision + 1;
    const writeRes = this.writeInternalRecord(planId, {
      state,
      revision: nextRevision,
      receipts: existingReceipts,
    });
    if (!writeRes.ok) return writeRes;
    return ok({ state, revision: nextRevision });
  }

  private validateEditedBlob(ref: {
    readonly sha256: string;
    readonly size: number;
  }): Result<void, StudioError> {
    let bytes: Uint8Array | null;
    try {
      bytes = this.blobs.read(ref.sha256);
    } catch {
      return err(makeError('STORE_UNAVAILABLE', '无法读取素材编辑正文'));
    }
    if (!bytes) return err(makeError('BLOB_NOT_FOUND', '找不到素材编辑正文'));
    try {
      if (bytes.byteLength === ref.size && new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim()) {
        return ok(undefined);
      }
    } catch (cause) {
      if (!(cause instanceof TypeError)) throw cause;
    }
    return err(makeError('INVALID_COMMAND_PAYLOAD', '素材编辑正文必须是有效的非空文本'));
  }

  commitMaterialBatch(req: CommitMaterialBatchRequest): Result<CommitMaterialBatchResult, StudioError> {
    const existingRes = this.readInternalRecord(req.planId);
    if (!existingRes.ok) return existingRes;
    const currentState = existingRes.value?.state ?? createEmptyCanvasSidecar();
    const currentRevision = existingRes.value?.revision ?? 0;
    const receipts = existingRes.value?.receipts ?? [];
    const requestDigest = sha256Hex(req.requestDigestInput);

    const existingReceipt = receipts.find((r) => r.batchId === req.batchId);
    if (existingReceipt) {
      if (existingReceipt.requestDigest === requestDigest) {
        return ok({
          materialIds: existingReceipt.materialIds,
          revision: currentRevision,
          alreadyCommitted: true,
        });
      }
      return err(
        makeError('INVALID_STATE_TRANSITION', `批次 "${req.batchId}" 已确认且请求内容不一致`, {
          reason: 'batch_conflict',
        }),
      );
    }

    if (req.expectedRevision !== currentRevision) {
      return err(
        makeError('INVALID_STATE_TRANSITION', '画布侧车版本冲突，请刷新后重试', {
          reason: 'sidecar_revision_conflict',
          currentRevision,
        }),
      );
    }

    const existingMaterialIds = new Set(currentState.materials.map((m) => m.id));
    const newMaterials: CanvasMaterialNode[] = [];
    for (const item of req.items) {
      if (existingMaterialIds.has(item.materialId)) {
        return err(
          makeError('INVALID_STATE_TRANSITION', `素材 "${item.materialId}" 已存在`, {
            reason: 'duplicate_material_id',
          }),
        );
      }
      existingMaterialIds.add(item.materialId);
      const snapshotHash = sha256Hex(item.text);
      const node: CanvasMaterialNode = {
        id: item.materialId,
        x: item.rect.x,
        y: item.rect.y,
        width: item.rect.width,
        height: item.rect.height,
        title: item.title.trim(),
        createdAtMs: req.createdAtMs,
        source: {
          kind: 'text',
          snapshotHash,
          ...(req.sourceRefs.nodeIds.length === 1 ? { planNodeId: req.sourceRefs.nodeIds[0] } : {}),
          sourceRefs: req.sourceRefs,
        },
        snapshot: {
          kind: 'text',
          text: item.text,
        },
      };
      if (!isCanvasMaterialNodeValid(node)) {
        return err(makeError('INVALID_COMMAND_PAYLOAD', `Invalid generated material node "${node.id}"`));
      }
      newMaterials.push(node);
    }

    const nextState: PlanCanvasSidecarState = {
      ...currentState,
      materials: [...currentState.materials, ...newMaterials],
    };
    const createdIds = newMaterials.map((m) => m.id);
    const nextReceipts: readonly MaterialBatchReceipt[] = [
      ...receipts,
      {
        batchId: req.batchId,
        requestDigest,
        materialIds: createdIds,
        createdAtMs: req.createdAtMs,
      },
    ];
    const nextRevision = currentRevision + 1;
    const writeRes = this.writeInternalRecord(req.planId, {
      state: nextState,
      revision: nextRevision,
      receipts: nextReceipts,
    });
    if (!writeRes.ok) return writeRes;
    return ok({
      materialIds: createdIds,
      revision: nextRevision,
      alreadyCommitted: false,
    });
  }

  isMatchingConfirmReceipt(planId: PlanId, batchId: MaterialBatchId, requestDigestInput: string): boolean {
    const rec = this.readInternalRecord(planId);
    if (!rec.ok || !rec.value) return false;
    const receipt = rec.value.receipts.find((r) => r.batchId === batchId);
    if (!receipt) return false;
    return receipt.requestDigest === sha256Hex(requestDigestInput);
  }

  listMaterialBatchReceipts(planId: PlanId): readonly MaterialBatchReceipt[] {
    const rec = this.readInternalRecord(planId);
    if (!rec.ok || !rec.value) return [];
    return rec.value.receipts;
  }

  private writeInternalRecord(planId: PlanId, record: InternalSidecarRecord): Result<void, StudioError> {
    const pathRes = this.resolveSidecarPath(planId);
    if (!pathRes.ok) return pathRes;
    const filePath = pathRes.value;
    const tmpPath = `${filePath}.tmp-${process.pid}-${this.tmpSeq++}`;
    try {
      mkdirSync(this.sidecarsDir, { recursive: true });
      const diskPayload = {
        ...record.state,
        revision: record.revision,
        ...(record.receipts.length > 0 ? { materialBatchReceipts: record.receipts } : {}),
      };
      writeFileSync(tmpPath, JSON.stringify(diskPayload, null, 2), 'utf8');
      renameSync(tmpPath, filePath);
      return ok(undefined);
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
