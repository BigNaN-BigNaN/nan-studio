import type { RemoteStudioClient } from '@nan-studio/client';
import { type Attachment, isWebFile } from '@nan-studio/protocol';

type Reader = Pick<RemoteStudioClient, 'fetchBlob'>;

export function webPath(file: Attachment) {
  const path = (file.name || file.blob.sha256).replaceAll('\\', '/').replace(/^(\.\/)+/, '');
  return isWebFile(file) && !/\.html?$/i.test(path) ? path + '.html' : path;
}

export function webEntry(files: readonly Attachment[]) {
  const pages = files.filter(isWebFile);
  if (pages.length === 1) return pages[0];
  const indexes = pages.filter((f) => /(^|\/)index\.html?$/i.test(webPath(f)));
  return (
    indexes.find((f) => /^index\.html$/i.test(webPath(f))) ??
    indexes.find((f) => /^index\.htm$/i.test(webPath(f))) ??
    (indexes.length === 1 ? indexes[0] : undefined)
  );
}

export async function previewUrl(
  client: Pick<RemoteStudioClient, 'createWebPreview'>,
  files: readonly Attachment[],
  entry: Attachment,
  signal?: AbortSignal,
) {
  const response = await client.createWebPreview(
    webPath(entry),
    files.map((f) => ({ path: webPath(f), sha256: f.blob.sha256 })),
    signal,
  );
  if (!response.ok) throw Error(response.error.message);
  return response.value;
}

// Match only names in the supplied snapshot, without resolving any real URL.
export function resolveAsset(base: string, resource: string) {
  const raw = resource.trim().split(/[?#]/)[0];
  if (!raw || /^(?:\/|\\|[a-z][a-z0-9+.-]*:)/i.test(raw)) return;
  const path = base.split('/').slice(0, -1);
  try {
    for (const part of decodeURIComponent(raw).replaceAll('\\', '/').split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (!path.length) return;
        path.pop();
      } else path.push(part);
    }
  } catch {
    return;
  }
  return path.join('/');
}

export async function readWebText(client: Reader, file: Attachment) {
  const res = await client.fetchBlob(file.blob.sha256);
  if (!res.ok) throw Error('无法读取 ' + webPath(file));
  return new TextDecoder().decode(res.value.bytes);
}

function references(text: string) {
  const refs = new Set<string>();
  // Literal JS imports, fetch, JSON paths, CSS imports, unquoted attributes and url().
  for (const match of text.matchAll(
    /["'\x60]([^"'\x60\r\n<>]{1,1024})["'\x60]|(?:\b(?:src|href|poster)\s*=\s*|url\(\s*)([^"'\s)>]{1,1024})/gi,
  )) {
    const ref = match[1] ?? match[2];
    if (ref) refs.add(ref);
  }
  return refs;
}

export async function linkedFiles(
  client: Reader,
  files: readonly Attachment[],
  entries: readonly Attachment[],
  signal?: AbortSignal,
) {
  const byPath = new Map(files.map((f) => [webPath(f), f]));
  const selected = new Set(entries);
  const found = new Set<Attachment>();
  const seen = new Set<string>();
  const cache = new Map<string, string>();
  for (const entry of entries.filter(isWebFile)) {
    const queue = new Set([entry]);
    for (const file of queue) {
      if (signal?.aborted) return [];
      const path = webPath(file);
      if (!isWebFile(file) && !/\.(css|m?js|json|svg)$/i.test(path)) continue;
      const base = isWebFile(file) ? path : webPath(entry);
      const key = JSON.stringify([base, path]);
      if (seen.has(key)) continue;
      seen.add(key);
      const text = cache.get(file.blob.sha256) ?? (await readWebText(client, file));
      cache.set(file.blob.sha256, text);
      for (const ref of references(text)) {
        for (const parent of /\.(m?js|json)$/i.test(path) ? [path, base] : [path]) {
          const name = resolveAsset(parent, ref);
          const asset = name && byPath.get(name);
          if (!asset) continue;
          if (!selected.has(asset)) found.add(asset);
          queue.add(asset);
        }
      }
    }
  }
  return [...found];
}
