export interface BlobRef {
  readonly sha256: string;
  readonly size: number;
  readonly mime: string;
}

export interface Attachment {
  readonly blob: BlobRef;
  readonly name?: string;
}

export const IMAGE_LIMITS = {
  MAX_BYTES_PER_IMAGE: 20 * 1024 * 1024,
  MAX_IMAGES_PER_TURN: 8,
  MAX_TOTAL_IMAGE_BYTES: 64 * 1024 * 1024,
  ALLOWED_MIMES: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const,
} as const;
