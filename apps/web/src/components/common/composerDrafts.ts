import type { Attachment, PlanNodeSourceRefs } from '@nan-studio/protocol';
import { useCallback, useMemo, useSyncExternalStore } from 'react';

export interface ComposerDraft {
  readonly text: string;
  readonly images: readonly Attachment[];
  readonly refs: PlanNodeSourceRefs;
}

type Update<T> = T | ((prev: T) => T);

const EMPTY: ComposerDraft = { text: '', images: [], refs: { nodeIds: [], materialIds: [] } };
// Kept outside React, so closing a panel or switching tasks does not discard unsent input.
const drafts = new Map<string, ComposerDraft>();
const listeners = new Set<() => void>();

export function readComposerDraft(key: string): ComposerDraft {
  return drafts.get(key) ?? EMPTY;
}

export function updateComposerDraft(key: string, update: (prev: ComposerDraft) => ComposerDraft): void {
  const prev = readComposerDraft(key);
  const next = update(prev);
  if (next === prev) return;
  if (!next.text && !next.images.length && !next.refs.nodeIds.length && !next.refs.materialIds.length)
    drafts.delete(key);
  else drafts.set(key, next);
  for (const listener of listeners) listener();
}

/** Removes what was sent and keeps whatever was entered while the request was in flight. */
export function removeSentDraft(key: string, sent: ComposerDraft): void {
  updateComposerDraft(key, (now) => ({
    text: now.text.startsWith(sent.text) ? now.text.slice(sent.text.length).trimStart() : now.text,
    images: now.images.filter((image) => !sent.images.includes(image)),
    refs: now.refs === sent.refs ? EMPTY.refs : now.refs,
  }));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const apply = <T>(update: Update<T>, prev: T): T =>
  typeof update === 'function' ? (update as (prev: T) => T)(prev) : update;

/** Unsent input of one conversation. The setters stay bound to the key they were created for. */
export function useComposerDraft(key: string) {
  const read = useCallback(() => readComposerDraft(key), [key]);
  const draft = useSyncExternalStore(subscribe, read, read);
  const actions = useMemo(
    () => ({
      setText: (text: Update<string>) =>
        updateComposerDraft(key, (prev) => ({ ...prev, text: apply(text, prev.text) })),
      setImages: (images: Update<readonly Attachment[]>) =>
        updateComposerDraft(key, (prev) => ({ ...prev, images: apply(images, prev.images) })),
      setRefs: (refs: Update<PlanNodeSourceRefs>) =>
        updateComposerDraft(key, (prev) => ({ ...prev, refs: apply(refs, prev.refs) })),
      removeSent: (sent: ComposerDraft) => removeSentDraft(key, sent),
    }),
    [key],
  );
  return { draft, ...actions };
}
