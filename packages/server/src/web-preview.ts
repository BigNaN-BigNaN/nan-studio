import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { extname } from 'node:path';
import type { FsBlobStore } from '@nan-studio/runtime';
import { z } from 'zod';

const fileName = z
  .string()
  .min(1)
  .max(1024)
  .refine((name) => !/[\\:\p{Cc}]/u.test(name) && name.split('/').every((s) => s && s !== '.' && s !== '..'));
const manifest = z
  .object({
    entry: fileName.refine((p) => /\.html?$/i.test(p)),
    files: z
      .array(z.object({ path: fileName, sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict())
      .min(1)
      .max(1024),
  })
  .strict();

export const previewPrefix = '/web-preview/';
const timeout = 30 * 60_000;
interface Preview {
  readonly files: Map<string, string>;
  readonly policy: string;
  expires: number;
}

// Each opaque frame has a short-lived read capability for exactly one set of
// immutable blobs. Never resolve paths against the filesystem or a workspace.
export class WebPreviews {
  private readonly sites = new Map<string, Preview>();

  expire(now: number) {
    for (const [id, site] of this.sites) if (site.expires <= now) this.sites.delete(id);
  }

  register(input: unknown, origin: string) {
    const result = manifest.safeParse(input);
    if (!result.success) return;
    const { files, entry } = result.data;
    const index = new Map(files.map((f) => [f.path, f.sha256]));
    if (index.size !== files.length || !index.has(entry)) return;
    const id = randomUUID();
    const root = previewPrefix + id + '/';
    // Restrict every subresource (including fetch and module imports) to this manifest.
    const base = origin + root;
    const policy = [
      'sandbox allow-scripts',
      "default-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'self'",
      "script-src 'unsafe-inline' " + base,
      "style-src 'unsafe-inline' " + base,
      'img-src data: blob: ' + base,
      'font-src data: ' + base,
      'media-src data: blob: ' + base,
      'connect-src ' + base,
    ].join('; ');
    if (this.sites.size >= 128) this.sites.delete(this.sites.keys().next().value!);
    this.sites.set(id, { files: index, policy, expires: Date.now() + timeout });
    return root + entry.split('/').map(encodeURIComponent).join('/');
  }

  async serve(
    path: string,
    res: ServerResponse,
    blobs: Pick<FsBlobStore, 'get'>,
    types: Record<string, string>,
  ) {
    const [id, ...parts] = path.slice(previewPrefix.length).split('/');
    const site = this.sites.get(id ?? '');
    let name = '';
    try {
      name = decodeURIComponent(parts.join('/'));
    } catch {
      /* malformed path */
    }
    const hash = site?.files.get(name);
    const bytes = site && site.expires > Date.now() && hash ? await blobs.get(hash) : undefined;
    if (!site || !bytes) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('文件不可用或预览已过期，请从画布重新打开。');
      return;
    }
    site.expires = Date.now() + timeout;
    res.writeHead(200, {
      'Content-Type': types[extname(name).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': bytes.byteLength,
      'Content-Security-Policy': site.policy,
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': 'null',
    });
    res.end(bytes);
  }
}
