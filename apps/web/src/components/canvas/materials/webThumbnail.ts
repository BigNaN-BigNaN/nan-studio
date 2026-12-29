import type { RemoteStudioClient } from '@nan-studio/client';
import type { Attachment } from '@nan-studio/protocol';
import { readWebText, resolveAsset, webPath } from './webFiles.js';

// Render only as an image. The detached document is never mounted or allowed
// to execute scripts. Keep the thumbnail bounded even for large reports.
export async function webThumbnail(
  client: Pick<RemoteStudioClient, 'fetchBlob' | 'getBlobUrl'>,
  files: readonly Attachment[],
  entry: Attachment,
  signal: AbortSignal,
) {
  if (entry.blob.size > 2 * 1024 * 1024) return;
  const source = await readWebText(client, entry);
  if (signal.aborted) return;
  const doc = document.implementation.createHTMLDocument('');
  doc.documentElement.innerHTML = source;
  const byName = new Map(files.map((f) => [webPath(f), f]));
  const asset = (value: string) => byName.get(resolveAsset(webPath(entry), value) ?? '');
  for (const node of doc.querySelectorAll(
    'script,iframe,frame,object,embed,meta,base,audio,video,source,animate,animateMotion,animateTransform,set,noscript',
  ))
    node.remove();
  // Script-driven pages can leave empty media slots or browser fallback
  // messages in the markup. Prefer a supplied cover, then the page title.
  const canvas = doc.querySelector('canvas');
  if (canvas || (!doc.body?.textContent?.trim() && !doc.querySelector('svg,img'))) {
    const cover = files.find((f) =>
      /(?:^|\/)(?:cover|poster|thumbnail|00-entry)\.(?:png|jpe?g|webp)$/i.test(webPath(f)),
    );
    if (cover) return client.getBlobUrl(cover.blob.sha256);
    if (!doc.title || !doc.body) return;
    for (const el of doc.querySelectorAll('canvas')) el.remove();
    const title = doc.createElement('div');
    title.textContent = doc.title;
    title.style.cssText =
      'position:absolute;inset:0;display:grid;place-items:center;padding:60px;color:white;background:linear-gradient(120deg,#101f3ef5,#285572cc);font:bold 54px/1.4 system-ui;text-align:center;z-index:99999';
    doc.body.append(title);
  }
  const emptyImage = doc.querySelector('img:not([src])');
  if (emptyImage) {
    const embedded = source.match(/data:image\/(?:png|jpeg|webp|svg\+xml);base64,[a-z0-9+/]{256,}={0,2}/i);
    if (embedded) emptyImage.setAttribute('src', embedded[0]);
  }
  for (const el of doc.querySelectorAll('*')) {
    for (const name of el.getAttributeNames()) {
      if ((name === 'href' || name === 'xlink:href') && el.getAttribute(name)?.startsWith('#')) continue;
      if (/^(?:on|href$|xlink:href$|action$|formaction$)/i.test(name) && el.localName !== 'link')
        el.removeAttribute(name);
    }
  }
  let budget = 2 * 1024 * 1024;
  for (const link of doc.querySelectorAll('link[rel="stylesheet"]')) {
    if (signal.aborted) return;
    const file = asset(link.getAttribute('href') ?? '');
    if (!file || file.blob.size > budget) continue;
    budget -= file.blob.size;
    const style = doc.createElement('style');
    style.textContent = await readWebText(client, file).catch(() => '');
    link.replaceWith(style);
  }
  for (const link of doc.querySelectorAll('link')) link.remove();
  for (const img of Array.from(doc.images).slice(0, 6)) {
    if (signal.aborted) return;
    const file = asset(img.getAttribute('src') ?? '');
    if (!file || file.blob.size > budget) continue;
    budget -= file.blob.size;
    const result = await client.fetchBlob(file.blob.sha256);
    if (!result.ok) continue;
    const type = /\.svg$/i.test(webPath(file)) ? 'image/svg+xml' : result.value.mime;
    const reader = new FileReader();
    const loaded = new Promise<string>((resolve) => {
      reader.onloadend = () => resolve(String(reader.result ?? ''));
    });
    reader.readAsDataURL(new Blob([Uint8Array.from(result.value.bytes)], { type }));
    img.removeAttribute('srcset');
    img.setAttribute('src', await loaded);
  }
  const freeze = doc.createElement('style');
  freeze.textContent =
    '*{animation:none!important;transition:none!important;caret-color:transparent}html{overflow:hidden;height:100%}body{margin:0!important;min-height:100%;padding:16px;box-sizing:border-box}';
  doc.head.append(freeze);
  const html = new XMLSerializer().serializeToString(doc.documentElement);
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="576"><foreignObject width="1024" height="576">' +
    html +
    '</foreignObject></svg>';
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}
