import type {
  CanvasDisplaySnapshot,
  CanvasDisplayWrite,
  CanvasMaterialNode,
  CommandResult,
  PlanCanvasSidecarSnapshot,
  PlanCanvasSidecarState,
} from '@nan-studio/protocol';
import { err, isWebFile, makeError, ok, webMaterialFiles } from '@nan-studio/protocol';

export function canvasDisplay({ state, revision }: PlanCanvasSidecarSnapshot): CanvasDisplaySnapshot {
  return {
    revision,
    state: {
      ...state,
      materials: state.materials.map((m) => {
        const { id, x, y, width, height, title, createdAtMs, source } = m;
        return {
          ...(webMaterialFiles(m).some(isWebFile) ? { hasWebPage: true as const } : {}),
          id,
          x,
          y,
          width,
          height,
          title,
          createdAtMs,
          kind: source.kind,
        };
      }),
    },
  };
}

// The display revision covers both geometry and content. Only explicit edits replace snapshots.
export function mergeCanvasDisplay(
  current: PlanCanvasSidecarSnapshot,
  write: CanvasDisplayWrite,
): CommandResult<PlanCanvasSidecarState> {
  if (current.revision !== write.revision)
    return err(
      makeError('INVALID_STATE_TRANSITION', '画布版本冲突', {
        reason: 'sidecar_revision_conflict',
        currentRevision: current.revision,
      }),
    );
  const originals = new Map(current.state.materials.map((m) => [m.id, m]));
  const removed = new Set(write.removeMaterialIds);
  const updates = new Map(write.upsertMaterials.map((m) => [m.id, m]));
  const materials: CanvasMaterialNode[] = [];
  const invalid = err(makeError('INVALID_COMMAND_PAYLOAD', '素材变更与展示清单不一致'));
  if (removed.size !== write.removeMaterialIds.length || updates.size !== write.upsertMaterials.length)
    return invalid;
  for (const id of removed) if (!originals.delete(id)) return invalid;
  const seen = new Set<string>();
  for (const { id, kind, x, y, width, height, title } of write.state.materials) {
    const material = updates.get(id) ?? originals.get(id);
    if (!material || material.source.kind !== kind || removed.has(id) || seen.has(id)) return invalid;
    seen.add(id);
    materials.push({ ...material, x, y, width, height, title });
    updates.delete(id);
    originals.delete(id);
  }
  if (originals.size || updates.size) return invalid;
  return ok({ ...write.state, materials });
}
