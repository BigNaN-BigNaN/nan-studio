import { RemoteStudioClient } from '@nan-studio/client';
import { asPlanId, asPlanNodeId, asRunId, asTurnId, type CanvasMaterialNode } from '@nan-studio/protocol';
import { describe, expect, it, vi } from 'vitest';
import { buildDerivedNodeContextPrompt } from '../editing/canvasQuickCreateModel.js';
import { materialMenu } from './MaterialDialog.js';
import {
  changeMaterialBody,
  customDraft,
  fullBlob,
  fullText,
  materialImages,
  prepareMaterialContext,
  saveMaterialBody,
} from './materialContent.js';

const base = { id: 'm', width: 280, height: 180, x: 0, y: 0 };
const plan = asPlanId('plan');
describe('画布素材', () => {
  it('[PLAN-B06] 短文本保留全文，长文本和文件使用可读取的快照，图片单独传递', async () => {
    const client = new RemoteStudioClient({ baseUrl: 'http://localhost' });
    const blob = { sha256: 'a'.repeat(64), size: 12, mime: 'text/plain' };
    const upload = vi.spyOn(client, 'uploadBlob').mockResolvedValue({ ok: true, value: blob });
    vi.spyOn(client, 'materialReference').mockResolvedValue({ ok: true, value: { path: '/snapshot/file' } });
    const text = `${'结论'.repeat(500)}末尾`;
    const short = { ...base, ...(await customDraft('文本', { kind: 'text', text })) };
    const long = {
      ...base,
      id: 'long',
      ...(await customDraft('长文', { kind: 'text', text: text.repeat(15) })),
    };
    const files = {
      ...base,
      id: 'files',
      ...(await customDraft('文件', {
        kind: 'files',
        items: [
          { blob, name: 'a.md' },
          { blob, name: 'b.md' },
        ],
      })),
    };
    const image = {
      ...base,
      id: 'image',
      ...(await customDraft('图片', { kind: 'image', items: [{ blob: { ...blob, mime: 'image/png' } }] })),
    };
    const selectedMaterials: CanvasMaterialNode[] = [short, long, files, image];
    const materialRefs = await prepareMaterialContext(client, plan, selectedMaterials);
    const ctx = buildDerivedNodeContextPrompt({
      selectedNodes: [],
      selectedMaterials,
      materialRefs,
      workStatesById: {},
    });
    expect(ctx).toContain(text);
    expect(ctx).toContain('a.md');
    expect(ctx).toContain('b.md');
    expect(ctx).toContain('/snapshot/file');
    expect(new TextDecoder().decode(upload.mock.calls[0]![0])).toBe(text.repeat(15));
    expect(materialImages(selectedMaterials)).toHaveLength(1);
  });
  it('[PLAN-B19] 保存与恢复轮次正文时保留原始全文和来源，超预算引用指向最新正文', async () => {
    const client = new RemoteStudioClient({ baseUrl: 'http://localhost' });
    const original = { sha256: 'a'.repeat(64), mime: 'text/plain', size: 25000 };
    const revised = { sha256: 'b'.repeat(64), mime: 'text/plain', size: 25000 };
    const upload = vi.spyOn(client, 'uploadBlob').mockResolvedValue({ ok: true, value: revised });
    const reference = vi.spyOn(client, 'materialReference').mockImplementation(async (_plan, sha) => ({
      ok: true,
      value: { path: `/snapshot/${sha}` },
    }));
    const turn: CanvasMaterialNode = {
      ...base,
      title: '验收结论',
      createdAtMs: 1,
      source: {
        kind: 'turn',
        turnId: asTurnId('turn1'),
        runId: asRunId('run1'),
        turnIndex: 0,
        snapshotHash: 'c'.repeat(64),
      },
      snapshot: {
        kind: 'turn',
        userPrompt: '任务',
        assistantText: '原文预览',
        truncated: true,
        partCount: 1,
        fullContent: original,
      },
    };
    expect(() => changeMaterialBody(turn, { kind: 'text', text: '  \n' })).toThrow('请输入正文');
    const before = await prepareMaterialContext(client, plan, [turn]);
    const historicalGoal = buildDerivedNodeContextPrompt({
      selectedNodes: [],
      selectedMaterials: [turn],
      materialRefs: before,
      workStatesById: {},
    });
    const longText = `- [x] 完成\n${'新'.repeat(12000)}`;
    const edit = changeMaterialBody(turn, { kind: 'text', text: longText });
    const persisted = await saveMaterialBody(client, edit);
    expect(persisted.source).toBe(turn.source);
    expect(fullBlob(persisted, 'original')).toEqual(original);
    expect(fullBlob(persisted)).toEqual(revised);
    expect(new TextDecoder().decode(upload.mock.calls[0]![0])).toBe(longText);
    const after = await prepareMaterialContext(client, plan, [persisted]);
    expect(reference.mock.calls.map(([, hash]) => hash)).toEqual([original.sha256, revised.sha256]);
    expect(before.get(turn.id)).toContain(original.sha256);
    expect(after.get(turn.id)).toContain(revised.sha256);
    const latestGoal = buildDerivedNodeContextPrompt({
      selectedNodes: [],
      selectedMaterials: [persisted],
      materialRefs: after,
      workStatesById: {},
    });
    expect(historicalGoal).toContain(original.sha256);
    expect(historicalGoal).not.toContain(revised.sha256);
    expect(latestGoal).toContain(revised.sha256);
    expect(latestGoal).not.toContain(original.sha256);
    expect(changeMaterialBody(persisted, { kind: 'restore' })).toEqual(turn);
  });

  it('[PLAN-B20] 带来源文本编辑保留来源关联，后续派生使用勾选后的正文', async () => {
    const text = '- [ ] 确认';
    const material = {
      ...base,
      ...(await customDraft('清单', { kind: 'text', text }, asPlanNodeId('source'))),
    };
    const after = changeMaterialBody(material, {
      kind: 'check',
      source: text,
      item: { markerOffset: 3, checked: false },
      checked: true,
    });
    const client = new RemoteStudioClient({ baseUrl: 'http://localhost' });
    const saved = await saveMaterialBody(client, after);
    expect(saved.source.planNodeId).toBe(material.source.planNodeId);
    expect(saved.source.snapshotHash).not.toBe(material.source.snapshotHash);
    expect(fullText(material)).toBe(text);
    expect(fullText(saved)).toBe('- [x] 确认');
  });

  it('[PLAN-B03] 子规划阶段右键保留步骤来源', () => {
    const open = vi.fn();
    const menu = materialMenu(open, {
      node: {
        kind: 'work',
        id: asPlanNodeId('n'),
        title: '开发',
        draft: false,
        status: 'completed',
        folded: false,
      },
      step: 's1',
    });
    if (menu.kind !== 'submenu') throw Error();
    const choice = menu.children.find((it) => it.id === 'material-turn');
    if (choice?.kind !== 'item') throw Error();
    choice.onSelect();
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ mode: 'turn', step: 's1' }));
  });
});
