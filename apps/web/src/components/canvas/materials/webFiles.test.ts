import { type Attachment, ok } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import { linkedFiles, resolveAsset, webEntry, webPath } from './webFiles.js';

const file = (name: string, mime = 'application/octet-stream'): Attachment => ({
  name,
  blob: { sha256: name, size: 1, mime },
});

describe('[PLAN-B03] 网页素材', () => {
  it('优先使用根目录主页，多个候选不随意代选', () => {
    const home = file('index.html');
    const pages = [file('demo\\index.htm'), file('reports/INDEX.HTML')];
    expect(webEntry(pages)).toBeUndefined();
    expect(webEntry([...pages, home])).toBe(home);
    expect(webEntry([file('notes.txt'), pages[0]!])).toBe(pages[0]);
    expect(webPath(file('report', 'text/html; charset=UTF-8'))).toBe('report.html');
  });
  it('[PLAN-F03] 只收集文件清单中的引用，支持目录内回溯、转义路径和循环引用', async () => {
    expect(resolveAsset('index.html', '../missing.js')).toBeUndefined();
    expect(resolveAsset('index.html', 'https://example.org/link')).toBeUndefined();
    const page = file('web/report.html');
    const css = file('web/style.css');
    const bg = file('art/背景.png');
    const sub = file('web/nested/extra.css');
    const files = [page, css, sub, bg, file('unrelated.zip')];
    const texts = new Map([
      [page.name, '<link rel="stylesheet" href="./style.css?rev=3">'],
      [css.name, '@import "nested/extra.css";'],
      [sub.name, '@import "../style.css"; body{background:url(../../art/%E8%83%8C%E6%99%AF.png#top)}'],
    ]);
    const reader = {
      fetchBlob: async (key: string) =>
        ok({ bytes: new TextEncoder().encode(texts.get(key)), mime: 'text/plain' }),
    };
    expect(await linkedFiles(reader, files, [page])).toEqual([css, sub, bg]);
    expect(await linkedFiles(reader, files, [page, css])).toEqual([sub, bg]);
  });
});
