import { linkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { FsBlobStore } from './blob-store.js';

it('[WORK-D02] [WORK-D03] archives named files across restart and rejects external links', () => {
  const root = mkdtempSync(join(tmpdir(), 'delivery-'));
  try {
    const store = new FsBlobStore(root);
    const a = store.deliveryDirectory('a');
    mkdirSync(join(a, 'reports'));
    writeFileSync(join(a, 'reports', '检查.md'), '原始报告');
    const files = store.collectDelivery('a');
    expect(files.map((f) => f.path)).toEqual(['reports/检查.md']);
    expect(store.collectDelivery('b')).toEqual([]);
    rmSync(a, { recursive: true });
    const restored = new FsBlobStore(root);
    expect(new TextDecoder().decode(restored.read(files[0]!.blob!.sha256)!)).toBe('原始报告');
    writeFileSync(join(root, 'outside'), 'excluded');
    linkSync(join(root, 'outside'), join(restored.deliveryDirectory('b'), 'file'));
    expect(() => restored.collectDelivery('b')).toThrow();
    writeFileSync(join(restored.deliveryDirectory('b'), 'ok.txt'), 'ok');
    let incomplete = false;
    expect(
      restored
        .collectDelivery('b', () => {
          incomplete = true;
        })
        .map((f) => f.path),
    ).toEqual(['ok.txt']);
    expect(incomplete).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
