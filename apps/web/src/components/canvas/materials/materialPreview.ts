import type { BlobRef } from '@nan-studio/protocol';

type FileItem = { readonly name?: string; readonly blob: BlobRef };
export function isSvg(item: FileItem) {
  return item.blob.mime.split(';')[0] === 'image/svg+xml' || /\.svg$/i.test(item.name ?? '');
}
export function isPicture(item: FileItem) {
  return isSvg(item) || item.blob.mime.startsWith('image/');
}
export function isMarkdownFile(item: FileItem) {
  return (
    !isPicture(item) &&
    (item.blob.mime.startsWith('text/markdown') || /\.(?:md|markdown)$/i.test(item.name ?? ''))
  );
}
export function pictureUrl(url: string, item: FileItem) {
  return isSvg(item) ? url + (url.includes('?') ? '&' : '?') + 'mime=image%2Fsvg%2Bxml' : url;
}
