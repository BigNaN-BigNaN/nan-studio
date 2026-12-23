import { describe, expect, it } from 'vitest';
import {
  computeScrollTransition,
  hasNewOutputArrival,
  type OutputSnapshot,
  PIN_REATTACH_THRESHOLD_PX,
  PIN_RELEASE_THRESHOLD_PX,
} from './useConversationScroll.js';

describe('[CHAT-T13] computeScrollTransition', () => {
  it('releases pin and shows scroll-bottom button when scrolled up past release threshold (48px)', () => {
    const next = computeScrollTransition(
      { scrollHeight: 1000, scrollTop: 500, clientHeight: 400 }, // distance = 100 > 48
      { pinned: true, showScrollBottom: false, hasUnread: false },
    );
    expect(next).toEqual({
      pinned: false,
      showScrollBottom: true,
      hasUnread: false,
    });
  });

  it('keeps pinned state when distance is within reattach threshold (16px)', () => {
    const next = computeScrollTransition(
      { scrollHeight: 1000, scrollTop: 584, clientHeight: 400 }, // distance = 16 <= 16
      { pinned: false, showScrollBottom: true, hasUnread: true },
    );
    expect(next).toEqual({
      pinned: true,
      showScrollBottom: false,
      hasUnread: false,
    });
  });

  it('preserves current state in hysteresis band (16px < distance <= 48px)', () => {
    const current = { pinned: false, showScrollBottom: true, hasUnread: true };
    const next = computeScrollTransition(
      {
        scrollHeight: 1000,
        scrollTop: 1000 - 400 - (PIN_REATTACH_THRESHOLD_PX + 10),
        clientHeight: 400,
      },
      current,
    );
    expect(next).toBe(current);

    const pinnedCurrent = { pinned: true, showScrollBottom: false, hasUnread: false };
    const nextPinned = computeScrollTransition(
      {
        scrollHeight: 1000,
        scrollTop: 1000 - 400 - PIN_RELEASE_THRESHOLD_PX,
        clientHeight: 400,
      },
      pinnedCurrent,
    );
    expect(nextPinned).toBe(pinnedCurrent);
  });

  it('does not mark unread on pure status change (running -> stopping -> aborted) or transcript backfill after live frames', () => {
    const base: OutputSnapshot = {
      turnCount: 1,
      lastTurnId: 't1',
      liveFrameCount: 3,
      lastFrameOffset: 2,
      transcriptPartsCount: 0,
    };

    // Pure status transition with no new frames
    expect(hasNewOutputArrival(base, { ...base })).toBe(false);

    // Persisted transcript replaces already-streamed live frames
    expect(
      hasNewOutputArrival(base, {
        turnCount: 1,
        lastTurnId: 't1',
        liveFrameCount: 0,
        lastFrameOffset: -1,
        transcriptPartsCount: 2,
      }),
    ).toBe(false);

    // Genuine new frame or new turn triggers unread
    expect(hasNewOutputArrival(base, { ...base, liveFrameCount: 4, lastFrameOffset: 3 })).toBe(true);
    expect(
      hasNewOutputArrival(base, {
        turnCount: 2,
        lastTurnId: 't2',
        liveFrameCount: 0,
        lastFrameOffset: -1,
        transcriptPartsCount: 0,
      }),
    ).toBe(true);
  });
});
