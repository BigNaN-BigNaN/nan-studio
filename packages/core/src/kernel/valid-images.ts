import { type Attachment, IMAGE_LIMITS } from '@nan-studio/protocol';

export function validImages(images: readonly Attachment[] | undefined) {
  return !(
    images !== undefined &&
    (!Array.isArray(images) ||
      images.length > IMAGE_LIMITS.MAX_IMAGES_PER_TURN ||
      images.some(
        (image) =>
          typeof image?.blob?.sha256 !== 'string' ||
          !image.blob.sha256.trim() ||
          !Number.isSafeInteger(image.blob.size) ||
          image.blob.size <= 0 ||
          image.blob.size > IMAGE_LIMITS.MAX_BYTES_PER_IMAGE ||
          !IMAGE_LIMITS.ALLOWED_MIMES.some((m) => m === image.blob.mime),
      ) ||
      images.reduce((bytes, image) => bytes + image.blob.size, 0) > IMAGE_LIMITS.MAX_TOTAL_IMAGE_BYTES)
  );
}
