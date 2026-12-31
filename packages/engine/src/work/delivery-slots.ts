import {
  type ArtifactTransferRef,
  asNodeId,
  type DeliverySlot,
  type FlowNode,
  type PlanInputFile,
  type WorkState,
} from '@nan-studio/protocol';
import type { BlobStore } from '../ports/index.js';

function matches(file: ArtifactTransferRef, slot: DeliverySlot) {
  const path = file.path ?? '';
  if (slot.file && slot.file !== path && path.split('/').at(-1) !== slot.file) return false;
  switch (slot.type) {
    case 'image':
      return file.blob?.mime.startsWith('image/');
    case 'json':
    case 'list':
      return path.endsWith('.json');
    case 'text':
      return file.blob?.mime.startsWith('text/') || /\.(txt|log|md)$/i.test(path);
    default:
      return true;
  }
}
export async function bindDeliveries(
  slots: readonly DeliverySlot[],
  files: readonly ArtifactTransferRef[],
  blobs: BlobStore,
  ui: boolean,
  inputs: readonly PlanInputFile[] = [],
) {
  const result: ArtifactTransferRef[] = [];
  for (const slot of slots) {
    const selected = files.filter((f) => matches(f, slot));
    if (!selected.length && (slot.required === 'always' || (slot.required === 'ui' && ui)))
      throw Error('缺少必需交付「' + slot.name + '」，请补交 ' + (slot.file ?? slot.type));
    if (selected.length > 1 && !slot.many) throw Error('「' + slot.name + '」匹配到多份文件，请只保留一份');
    for (const f of selected) {
      if (!f.blob || (blobs.verifyInput && !blobs.verifyInput(f.blob)))
        throw Error('交付原件不可读：' + slot.name);
      if (slot.type === 'json' || slot.type === 'list') {
        const bytes = await blobs.get(f.blob.sha256);
        try {
          if (!bytes) throw Error();
          const json = JSON.parse(new TextDecoder().decode(bytes));
          if (slot.type === 'list' && !Array.isArray(json) && !Array.isArray(json?.bugs)) throw Error();
          if (
            slot.file === 'BugList.json' &&
            !Array.isArray(json) &&
            (!Array.isArray(json?.bugs) || typeof json.complete !== 'boolean')
          )
            throw Error();
          if (slot.file === 'BugList.json') {
            const ids = await priorDefects(inputs, blobs);
            checkReport(
              json,
              ids,
              new Set(files.flatMap((file) => (file.blob && file.path ? [file.path] : []))),
            );
          }
        } catch (cause) {
          throw Error(
            '「' +
              slot.name +
              '」格式无效或检查未完成，请补齐后重试' +
              (cause instanceof ReportError ? '：' + cause.message : ''),
          );
        }
      }
      result.push({ ...f, deliverySlot: slot.id });
    }
  }
  return result;
}
export function deliveryInputs(work: WorkState, node: FlowNode, blobs: BlobStore) {
  const lines: string[] = [];
  for (const input of node.deliveryInputs ?? []) {
    const source = work.nodes[asNodeId(input.from)];
    const files =
      source?.status === 'completed'
        ? source.output?.deliveries?.filter((f) => f.deliverySlot === input.slot)
        : undefined;
    if (!files?.length && !input.optional) throw Error('待补齐输入「' + input.name + '」，请检查上游交付');
    for (const f of files ?? []) {
      if (!f.blob || (blobs.verifyInput && !blobs.verifyInput(f.blob)))
        throw Error('引用原件损坏：' + input.name);
      lines.push(
        JSON.stringify({
          输入: input.name,
          文件: f.path,
          只读位置: blobs.localTextPath?.(f.blob.sha256) ?? f.blob.sha256,
        }),
      );
    }
  }
  return lines.join('\n');
}
export function slotDirectory(turnId: string) {
  return JSON.stringify(['step', turnId]);
}

class ReportError extends Error {}
type Evidence = { path: string; location?: string };
type Check = { id: string; result: string; evidence?: Evidence[] };
type Gap = { checkId: string; missing: string };
type Report = {
  complete: boolean;
  bugs: Check[];
  verified?: Check[];
  checks?: Check[];
  scope?: { required: Check[] };
  gaps?: Gap[];
  blockedReason?: string;
};
const unresolved = (row: Check) => row.result === 'missing' || row.result === 'blocked';
async function readReport(file: PlanInputFile, blobs: BlobStore): Promise<Report | Check[]> {
  const bytes = await blobs.get(file.blob.sha256);
  if (!bytes) throw new ReportError('原清单不可读');
  return JSON.parse(new TextDecoder().decode(bytes));
}
async function priorDefects(inputs: readonly PlanInputFile[], blobs: BlobStore) {
  const ids = new Set<string>();
  for (const file of inputs) {
    if (file.materialId || file.name.split('/').at(-1) !== 'BugList.json') continue;
    const data = await readReport(file, blobs);
    for (const bug of Array.isArray(data) ? data : data.bugs) {
      if (!bug.id) throw new ReportError('原缺陷编号缺失');
      ids.add(bug.id);
    }
    // An incomplete report may leave earlier defects unverified. They stay open for the next round.
    if (!Array.isArray(data)) for (const row of data.verified ?? []) if (unresolved(row)) ids.add(row.id);
  }
  return ids;
}
export function checkReport(data: Report | Check[], prior: ReadonlySet<string>, files: ReadonlySet<string>) {
  const bugs = Array.isArray(data) ? data : data.bugs;
  const verify = Array.isArray(data) ? [] : (data.verified ?? []);
  const validEvidence = (row: Check) =>
    Array.isArray(row.evidence) &&
    row.evidence.length > 0 &&
    row.evidence.every((e) => e.path !== 'BugList.json' && files.has(e.path));
  if (
    !Array.isArray(bugs) ||
    new Set(bugs.map((b) => b.id)).size !== bugs.length ||
    bugs.some((b) => !b.id || !validEvidence(b))
  )
    throw new ReportError('缺陷编号重复、缺失或缺少本轮证据');
  const gaps = new Set<string>();
  if (!Array.isArray(data)) {
    if (data.complete) {
      if (data.gaps?.length || data.blockedReason) throw new ReportError('报告仍有未完成项');
    } else {
      if (!Array.isArray(data.gaps) || !data.gaps.length) throw new ReportError('未完成的报告须逐项列出缺口');
      for (const gap of data.gaps) {
        if (!gap?.checkId || !gap.missing) throw new ReportError('缺口须写明检查编号和缺少的内容');
        gaps.add(gap.checkId);
      }
    }
    for (const item of data.scope?.required ?? []) {
      if (gaps.has(item.id)) continue;
      const checks = data.checks?.filter((c) => c.id === item.id) ?? [];
      const c = checks[0];
      if (
        !c ||
        checks.length !== 1 ||
        !['pass', 'fail'].includes(c.result) ||
        !validEvidence(c) ||
        (c.result === 'fail' && !bugs.length)
      )
        throw new ReportError('缺少有效检查或证据：' + item.id);
    }
  }
  for (const id of prior) {
    const entries = verify.filter((v) => v.id === id);
    const row = entries[0];
    if (row && entries.length === 1 && unresolved(row) && gaps.has(id)) continue;
    if (
      !row ||
      entries.length !== 1 ||
      !validEvidence(row) ||
      row.result !== (bugs.some((b) => b.id === id) ? 'fail' : 'pass')
    )
      throw new ReportError('须按原编号复验并补交证据：' + id);
  }
}
export async function cleanRegression(inputs: readonly PlanInputFile[], blobs: BlobStore) {
  const reports = inputs.filter((f) => !f.materialId && f.name.split('/').at(-1) === 'BugList.json');
  if (reports.length !== 1) return false;
  const data = await readReport(reports[0]!, blobs);
  return Array.isArray(data)
    ? !data.length
    : data.complete === true &&
        data.bugs?.length === 0 &&
        !data.gaps?.length &&
        !data.blockedReason &&
        !!data.scope?.required?.length &&
        data.scope.required.every((r) =>
          data.checks?.some((c) => c.id === r.id && c.result === 'pass' && c.evidence?.length),
        );
}
