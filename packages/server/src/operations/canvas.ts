import { createHash } from 'node:crypto';
import { type CommandResult, err, makeError, ok, type PlanState } from '@nan-studio/protocol';
import { canvasDisplay, type FsPlanCanvasSidecarStore, mergeCanvasDisplay } from '@nan-studio/runtime';
import { canvasDisplayWriteSchema } from '../schema/index.js';

type CanvasAction = 'canvas.layout.get' | 'canvas.layout.save' | 'material.list' | 'material.text.add';
export function canvasOperation(
  store: FsPlanCanvasSidecarStore,
  plan: PlanState,
  scope: string,
  op: CanvasAction,
  input: Record<string, unknown>,
): CommandResult<unknown> {
  const side = store.readWithRevision(plan.id);
  if (!side.ok) return side;
  const display = canvasDisplay(side.value);
  if (op === 'material.list') return ok({ revision: display.revision, items: display.state.materials });
  if (op === 'canvas.layout.get') return ok(display);
  if (plan.importedMode) return err(makeError('FORBIDDEN', '导入规划只读'));
  if (op === 'material.text.add') {
    const id =
      'mat_' +
      createHash('sha256')
        .update(JSON.stringify([scope, plan.id, input['operationId']]))
        .digest('hex')
        .slice(0, 32);
    const { state } = side.value;
    const title = String(input['title']);
    const text = String(input['text']);
    const existing = state.materials.find((m) => m.id === id);
    if (existing) {
      if (existing.title !== title || existing.snapshot.kind !== 'text' || existing.snapshot.text !== text)
        return err(makeError('IDEMPOTENCY_MISMATCH', '该素材已修改或编号冲突'));
      return ok({ id, revision: side.value.revision, changed: false });
    }
    const material = {
      id,
      x: 0,
      y: state.materials.length * 200,
      width: 300,
      height: 180,
      title,
      createdAtMs: Date.now(),
      source: { kind: 'text' as const, snapshotHash: createHash('sha256').update(text).digest('hex') },
      snapshot: { kind: 'text' as const, text },
    };
    const saved = store.writeChecked(
      plan.id,
      { ...state, materials: [...state.materials, material] },
      Number(input['revision']),
    );
    return saved.ok ? ok({ id, revision: saved.value.revision, changed: true }) : saved;
  }
  const parsed = canvasDisplayWriteSchema.safeParse(input['display']);
  if (!parsed.success || parsed.data.upsertMaterials.length || parsed.data.removeMaterialIds.length)
    return err(makeError('INVALID_COMMAND_PAYLOAD', '仅可保存布局，不能修改素材正文'));
  const merged = mergeCanvasDisplay(side.value, parsed.data);
  if (!merged.ok) return merged;
  const ids = new Set(plan.nodes.filter((n) => n.kind !== 'root').map((n) => n.id));
  if (merged.value.groups?.some((g) => g.members.some((m) => !ids.has(m.nodeId))))
    return err(makeError('INVALID_COMMAND_PAYLOAD', '无效的分组成员'));
  const saved = store.writeChecked(plan.id, merged.value, parsed.data.revision);
  return saved.ok ? ok(canvasDisplay(saved.value)) : saved;
}
