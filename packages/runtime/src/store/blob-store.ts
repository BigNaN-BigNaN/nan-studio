import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative } from 'node:path';
import type { BlobStore } from '@nan-studio/engine';
import { type ArtifactTransferRef, asFederatedNodeId, type BlobRef } from '@nan-studio/protocol';

export class FsBlobStore implements BlobStore {
  private readonly blobsDir: string;

  constructor(runtimeDir: string) {
    this.blobsDir = join(runtimeDir, 'blobs');
    mkdirSync(this.blobsDir, { recursive: true });
  }

  async put(data: Uint8Array, mime: string): Promise<BlobRef> {
    return this.save(data, mime);
  }
  deliveryDirectory(key: string): string {
    const dir = join(dirname(this.blobsDir), 'deliveries', createHash('sha256').update(key).digest('hex'));
    mkdirSync(dir, { recursive: true });
    if (lstatSync(dir).isSymbolicLink()) throw new Error('无效交付目录');
    return dir;
  }
  collectDelivery(key: string, onError?: () => void): ArtifactTransferRef[] {
    const root = this.deliveryDirectory(key);
    const types: Record<string, string> = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.gif': 'image/gif',
      '.webp': 'image/webp',
      '.md': 'text/plain',
      '.txt': 'text/plain',
      '.json': 'application/json',
      '.log': 'text/plain',
    };
    const refs: ArtifactTransferRef[] = [];
    const queue = [root];
    while (queue.length) {
      const dir = queue.pop()!;
      for (const name of readdirSync(dir)) {
        try {
          const file = join(dir, name);
          const stat = lstatSync(file);
          if (stat.isSymbolicLink()) throw new Error('交付目录不支持链接');
          if (stat.isDirectory()) {
            queue.push(file);
            continue;
          }
          if (!stat.isFile() || stat.nlink !== 1) throw new Error('不支持的交付文件');
          const blob = this.save(
            readFileSync(file),
            types[extname(name).toLowerCase()] ?? 'application/octet-stream',
          );
          refs.push({
            nodeId: asFederatedNodeId('local'),
            blob,
            path: relative(root, file).split('\\').join('/'),
          });
        } catch (error) {
          if (!onError) throw error;
          onError();
        }
      }
    }
    return refs;
  }
  private save(data: Uint8Array, mime: string): BlobRef {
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

  has(sha256: string): boolean {
    return /^[a-f0-9]{64}$/i.test(sha256) && existsSync(this.blobPath(sha256));
  }

  read(sha256: string): Uint8Array | null {
    if (!/^[a-f0-9]{64}$/i.test(sha256)) return null;
    const path = this.blobPath(sha256);
    if (!existsSync(path)) return null;
    return readFileSync(path);
  }

  verifyInput(blob: BlobRef) {
    const bytes = this.read(blob.sha256);
    return (
      !!bytes &&
      bytes.length === blob.size &&
      createHash('sha256').update(bytes).digest('hex') === blob.sha256
    );
  }
  localTextPath(sha256: string): string {
    if (!/^[a-f0-9]{64}$/i.test(sha256)) throw new Error('Invalid blob id');
    return this.blobPath(sha256);
  }

  private blobPath(sha256: string): string {
    return join(this.blobsDir, sha256.slice(0, 2), sha256);
  }
}
