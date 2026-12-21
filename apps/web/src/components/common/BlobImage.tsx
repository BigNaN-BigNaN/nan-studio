import type { CommandResult } from '@nan-studio/protocol';
import { useEffect, useState } from 'react';

export type FetchBlobFn = (
  sha256: string,
) => Promise<CommandResult<{ readonly bytes: Uint8Array; readonly mime: string }>>;

export interface BlobImageProps {
  readonly sha256: string;
  readonly src: string;
  readonly alt: string;
  readonly className?: string;
  readonly fetchBlob?: FetchBlobFn;
}

/**
 * Renders an image from `/api/blobs/:sha256` and falls back to authenticated
 * `fetchBlob` + `ObjectURL` when cookie-less `<img>` requests fail (e.g. via
 * remote HTTPS proxies after Bearer token login).
 */
export function BlobImage({ sha256, src, alt, className, fetchBlob }: BlobImageProps) {
  const targetKey = `${sha256}:${src}`;
  const [fallback, setFallback] = useState<{ readonly key: string; readonly url: string } | null>(null);
  const [triedKey, setTriedKey] = useState<string | null>(null);

  useEffect(() => {
    const urlToRevoke = fallback?.url;
    return () => {
      if (urlToRevoke) URL.revokeObjectURL(urlToRevoke);
    };
  }, [fallback?.url]);

  const handleError = () => {
    if (triedKey === targetKey || !fetchBlob) return;
    setTriedKey(targetKey);
    void fetchBlob(sha256).then((res) => {
      if (!res.ok) return;
      const bytes = new Uint8Array(res.value.bytes);
      const url = URL.createObjectURL(new Blob([bytes], { type: res.value.mime }));
      setFallback({ key: targetKey, url });
    });
  };

  const activeSrc = fallback && fallback.key === targetKey ? fallback.url : src;

  return <img className={className} src={activeSrc} alt={alt} onError={handleError} />;
}
