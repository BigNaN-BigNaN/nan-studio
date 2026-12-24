import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { BlobStore } from '@nan-studio/engine';
import type { BlobRef } from '@nan-studio/protocol';

export class FsBlobStore implements BlobStore {
  private readonly blobsDir: string;

  constructor(runtimeDir: string) {
    this.blobsDir = join(runtimeDir, 'blobs');
    mkdirSync(this.blobsDir, { recursive: true });
  }

  async put(data: Uint8Array, mime: string): Promise<BlobRef> {
    const sha256 = createHash('sha256').update(data).digest('hex');
    const path = this.blobPath(sha256);
    if (!existsSync(path)) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, data);
    }
    return { sha256, size: data.byteLength, mime };
  }

  async get(sha256: string): Promise<Uint8Array | null> {
    return this.read(sha256);
  }

  read(sha256: string): Uint8Array | null {
    if (!/^[a-f0-9]{64}$/i.test(sha256)) return null;
    const path = this.blobPath(sha256);
    if (!existsSync(path)) return null;
    return readFileSync(path);
  }

  localTextPath(sha256: string): string {
    if (!/^[a-f0-9]{64}$/i.test(sha256)) throw new Error('Invalid blob id');
    return this.blobPath(sha256);
  }

  private blobPath(sha256: string): string {
    return join(this.blobsDir, sha256.slice(0, 2), sha256);
  }
}
