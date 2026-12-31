import type { Attachment } from '@nan-studio/protocol';
import { expect, it } from 'vitest';
import { readComposerDraft, removeSentDraft, updateComposerDraft } from './composerDrafts.js';

const image = (name: string) => ({ name, blob: { sha256: name, mime: 'image/png', size: 1 } }) as Attachment;

it('keeps drafts apart and keeps input entered while a message is being sent', () => {
  const a = image('a');
  const b = image('b');
  updateComposerDraft('run:1', (d) => ({ ...d, text: '第一条', images: [a] }));
  updateComposerDraft('run:2', (d) => ({ ...d, text: '另一个会话' }));
  const sent = readComposerDraft('run:1');
  updateComposerDraft('run:1', (d) => ({ ...d, text: '第一条\n补充', images: [a, b] }));

  removeSentDraft('run:1', sent);
  expect(readComposerDraft('run:1')).toMatchObject({ text: '补充', images: [b] });
  expect(readComposerDraft('run:2').text).toBe('另一个会话');

  // Text that was rewritten meanwhile is not the sent text any more.
  updateComposerDraft('run:1', (d) => ({ ...d, text: '改写后的内容' }));
  removeSentDraft('run:1', sent);
  expect(readComposerDraft('run:1').text).toBe('改写后的内容');
});
