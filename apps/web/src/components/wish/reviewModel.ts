import type { ArtifactTransferRef } from '@nan-studio/protocol';
export function resolveFile(path: string, base: string, files: readonly ArtifactTransferRef[]) {
  if (/^(?:[a-z]+:|[\\/])/i.test(path)) return;
  let relative: string;
  try {
    relative = decodeURIComponent(path.split(/[?#]/)[0] ?? '');
  } catch {
    return;
  }
  if (!relative) return;
  const parts = base.split(/[\\/]/);
  parts.pop();
  for (const part of relative.split(/[\\/]/)) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  const match = files.find((f) => f.path?.replaceAll('\\', '/') === parts.join('/'));
  if (match) return match;
  const candidates = files.filter((f) => f.path?.split(/[\\/]/).pop() === parts.at(-1));
  if (new Set(candidates.map((f) => f.blob?.sha256)).size === 1) return candidates[0];
  return undefined;
}
export type Pair = [number, number];
export function chooseImage(pair: Pair, slot: 0 | 1, n: number): Pair {
  if (pair[1 - slot] === n) return [pair[1], pair[0]];
  return slot ? [pair[0], n] : [n, pair[1]];
}
export const fitStyle = (zoom: number) =>
  zoom === 0
    ? { width: '100%', height: '100%', objectFit: 'contain' as const }
    : { width: 'auto', height: 'auto', zoom };

export function swapPair([a, b]: Pair): Pair {
  return [b, a];
}
export const markdownFile = (name: string) => /\.(md|markdown|mdown)$/i.test(name);
export function fileLabel(name: string) {
  const chars = Array.from(name);
  const tail = name.match(/[-_.]v\d+(?:\.\d+)*\.\w+$/i)?.[0];
  const n = Math.min(12, tail?.length ?? 7);
  return chars.length <= n
    ? (['', name] as const)
    : ([chars.slice(0, -n).join(''), chars.slice(-n).join('')] as const);
}
