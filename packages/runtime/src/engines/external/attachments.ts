import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BlobStore } from '@nan-studio/engine';
import type { Attachment, EngineCapabilities, Result, StudioError, TurnId } from '@nan-studio/protocol';
import { err, IMAGE_LIMITS, makeError, ok } from '@nan-studio/protocol';

const MIME_TO_EXT: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

export function validateImageAttachments(images: readonly Attachment[]): Result<void, StudioError> {
  if (images.length > IMAGE_LIMITS.MAX_IMAGES_PER_TURN) {
    return err(
      makeError(
        'TOO_MANY_IMAGES',
        `Too many images (${images.length} > ${IMAGE_LIMITS.MAX_IMAGES_PER_TURN})`,
      ),
    );
  }
  let total = 0;
  for (const img of images) {
    if (!(IMAGE_LIMITS.ALLOWED_MIMES as readonly string[]).includes(img.blob.mime)) {
      return err(makeError('IMAGE_TYPE_UNSUPPORTED', `Unsupported image mime "${img.blob.mime}"`));
    }
    if (img.blob.size > IMAGE_LIMITS.MAX_BYTES_PER_IMAGE) {
      return err(makeError('IMAGE_TOO_LARGE', `Image "${img.name ?? img.blob.sha256}" exceeds 20 MB limit`));
    }
    total += img.blob.size;
  }
  if (total > IMAGE_LIMITS.MAX_TOTAL_IMAGE_BYTES) {
    return err(makeError('IMAGE_TOO_LARGE', 'Total image attachment size exceeds 64 MB limit'));
  }
  return ok(undefined);
}

export async function materializeTurnImages(opts: {
  readonly images: readonly Attachment[] | undefined;
  readonly mode: EngineCapabilities['images'];
  readonly turnId: TurnId;
  readonly cwd: string;
  readonly runtimeDir: string;
  readonly blobs: BlobStore;
}): Promise<Result<{ readonly filePaths: readonly string[]; readonly promptAppend?: string }, StudioError>> {
  const images = opts.images ?? [];
  if (images.length === 0) return ok({ filePaths: [] });

  const vRes = validateImageAttachments(images);
  if (!vRes.ok) return vRes;

  if (opts.mode === 'none') {
    return err(makeError('IMAGES_UNSUPPORTED', 'Engine does not support image attachments'));
  }

  const destDir =
    opts.mode === 'native'
      ? join(opts.runtimeDir, 'attachments', opts.turnId)
      : join(opts.cwd, '.ns', 'attachments', opts.turnId);

  try {
    mkdirSync(destDir, { recursive: true });
  } catch (cause) {
    if (opts.mode === 'via_file') {
      return err(
        makeError(
          'IMAGES_UNSUPPORTED',
          `Cannot write attachment directory in cwd "${opts.cwd}": ${cause instanceof Error ? cause.message : String(cause)}`,
        ),
      );
    }
    return err(makeError('INTERNAL_ERROR', 'Failed to create attachment dir'));
  }

  const filePaths: string[] = [];
  for (const [index, img] of images.entries()) {
    const bytes = await opts.blobs.get(img.blob.sha256);
    if (!bytes) {
      return err(makeError('BLOB_NOT_FOUND', `Blob "${img.blob.sha256}" not found`));
    }
    const ext = MIME_TO_EXT[img.blob.mime] ?? 'bin';
    const file = join(destDir, `${String(index + 1).padStart(2, '0')}-${img.blob.sha256.slice(0, 8)}.${ext}`);
    try {
      writeFileSync(file, bytes);
    } catch (cause) {
      return err(
        makeError(
          opts.mode === 'via_file' ? 'IMAGES_UNSUPPORTED' : 'INTERNAL_ERROR',
          cause instanceof Error ? cause.message : 'Failed writing image file',
        ),
      );
    }
    filePaths.push(file);
  }

  if (opts.mode === 'via_file') {
    const lines = filePaths
      .map((p, i) => {
        const label = images[i]?.name?.trim();
        return label ? `- Image ${i + 1} (${label}): ${p}` : `- Image ${i + 1}: ${p}`;
      })
      .join('\n');
    return ok({
      filePaths,
      promptAppend: `\n\nAttached image files:\n${lines}`,
    });
  }

  return ok({ filePaths });
}
