import { RemoteStudioClient } from '@nan-studio/client';
import { asPlanId, asPlanNodeId, type CanvasMaterialNode } from '@nan-studio/protocol';
import { describe, expect, it, vi } from 'vitest';
import { buildDerivedNodeContextPrompt } from './canvasQuickCreateModel.js';
import { materialMenu } from './MaterialDialog.js';
import { customDraft, materialImages, prepareMaterialContext } from './materialContent.js';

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
  it('[PLAN-B03] 轻度流阶段右键保留步骤来源', () => {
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
