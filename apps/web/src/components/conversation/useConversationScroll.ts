import type { StreamFrame, Transcript, TurnRecord } from '@nan-studio/protocol';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

export const PIN_RELEASE_THRESHOLD_PX = 48;
export const PIN_REATTACH_THRESHOLD_PX = 16;

export interface ScrollMetrics {
  readonly scrollHeight: number;
  readonly scrollTop: number;
  readonly clientHeight: number;
}

export interface ScrollStepResult {
  readonly pinned: boolean;
  readonly showScrollBottom: boolean;
  readonly hasUnread: boolean;
}

export interface OutputSnapshot {
  readonly turnCount: number;
  readonly lastTurnId: string;
  readonly liveFrameCount: number;
  readonly lastFrameOffset: number;
  readonly transcriptPartsCount: number;
}

export function captureOutputSnapshot(
  turns: readonly TurnRecord[],
  transcripts: Readonly<Record<string, Transcript>>,
  liveFrames: Readonly<Record<string, readonly StreamFrame[]>>,
): OutputSnapshot {
  const lastTurn = turns[turns.length - 1];
  if (!lastTurn) {
    return {
      turnCount: 0,
      lastTurnId: '',
      liveFrameCount: 0,
      lastFrameOffset: -1,
      transcriptPartsCount: 0,
    };
  }
  const frames = liveFrames[lastTurn.turnId] ?? [];
  const lastFrameOffset = frames.length > 0 ? frames[frames.length - 1]!.offset : -1;
  const transcriptPartsCount = transcripts[lastTurn.turnId]?.parts.length ?? 0;
  return {
    turnCount: turns.length,
    lastTurnId: lastTurn.turnId,
    liveFrameCount: frames.length,
    lastFrameOffset,
    transcriptPartsCount,
  };
}

/**
 * Determine whether a snapshot transition represents genuine new output arrival
 * (as opposed to pure turn status changes like running -> stopping -> aborted,
 * or persisted transcript replacing already-streamed live frames).
 */
export function hasNewOutputArrival(prev: OutputSnapshot, next: OutputSnapshot): boolean {
  if (next.turnCount === 0) return false;
  if (next.turnCount > prev.turnCount || next.lastTurnId !== prev.lastTurnId) {
    return true;
  }
  if (next.liveFrameCount > prev.liveFrameCount || next.lastFrameOffset > prev.lastFrameOffset) {
    return true;
  }
  // Persisted transcript arrived: only treat as new output if we had no live frames for this turn yet.
  if (next.transcriptPartsCount > prev.transcriptPartsCount && prev.liveFrameCount === 0) {
    return true;
  }
  return false;
}

/**
 * Pure transition helper for conversation scroll pinning state.
 */
export function computeScrollTransition(metrics: ScrollMetrics, current: ScrollStepResult): ScrollStepResult {
  const distance = metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight;
  if (distance > PIN_RELEASE_THRESHOLD_PX) {
    return {
      pinned: false,
      showScrollBottom: true,
      hasUnread: current.hasUnread,
    };
  }
  if (distance <= PIN_REATTACH_THRESHOLD_PX) {
    return {
      pinned: true,
      showScrollBottom: false,
      hasUnread: false,
    };
  }
  return current;
}

export interface UseConversationScrollOptions {
  readonly focusTurnId?: string | undefined;
  readonly sessionKey: string;
  readonly turns: readonly TurnRecord[];
  readonly transcripts: Readonly<Record<string, Transcript>>;
  readonly liveFrames: Readonly<Record<string, readonly StreamFrame[]>>;
  readonly pinSignal?: number;
}

export function useConversationScroll({
  sessionKey,
  turns,
  transcripts,
  liveFrames,
  focusTurnId,
  pinSignal = 0,
}: UseConversationScrollOptions) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const pinnedRef = useRef(true);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [hasUnread, setHasUnread] = useState(false);

  const outputSnapshot = useMemo(
    () => captureOutputSnapshot(turns, transcripts, liveFrames),
    [turns, transcripts, liveFrames],
  );

  const prevSessionKeyRef = useRef(sessionKey);
  const prevSnapshotRef = useRef(outputSnapshot);
  const prevPinSignalRef = useRef(pinSignal);

  const applyBottom = useCallback(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  const scrollToBottom = useCallback(() => {
    pinnedRef.current = true;
    setShowScrollBottom(false);
    setHasUnread(false);
    applyBottom();
  }, [applyBottom]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const next = computeScrollTransition(
      {
        scrollHeight: el.scrollHeight,
        scrollTop: el.scrollTop,
        clientHeight: el.clientHeight,
      },
      {
        pinned: pinnedRef.current,
        showScrollBottom,
        hasUnread,
      },
    );
    pinnedRef.current = next.pinned;
    if (next.showScrollBottom !== showScrollBottom) {
      setShowScrollBottom(next.showScrollBottom);
    }
    if (next.hasUnread !== hasUnread) {
      setHasUnread(next.hasUnread);
    }
  }, [showScrollBottom, hasUnread]);

  // Reset and pin to bottom when switching sessions/nodes or when caller triggers pinSignal (e.g. send).
  useLayoutEffect(() => {
    const sessionChanged = prevSessionKeyRef.current !== sessionKey;
    const pinTriggered = prevPinSignalRef.current !== pinSignal;
    if (sessionChanged || pinTriggered) {
      prevSessionKeyRef.current = sessionKey;
      prevPinSignalRef.current = pinSignal;
      prevSnapshotRef.current = outputSnapshot;
      pinnedRef.current = true;
      setShowScrollBottom(false);
      setHasUnread(false);
      applyBottom();
      return;
    }

    const prevSnapshot = prevSnapshotRef.current;
    if (
      prevSnapshot.turnCount !== outputSnapshot.turnCount ||
      prevSnapshot.lastTurnId !== outputSnapshot.lastTurnId ||
      prevSnapshot.liveFrameCount !== outputSnapshot.liveFrameCount ||
      prevSnapshot.lastFrameOffset !== outputSnapshot.lastFrameOffset ||
      prevSnapshot.transcriptPartsCount !== outputSnapshot.transcriptPartsCount
    ) {
      prevSnapshotRef.current = outputSnapshot;
      if (pinnedRef.current) {
        applyBottom();
      } else if (hasNewOutputArrival(prevSnapshot, outputSnapshot)) {
        setHasUnread(true);
      }
    }
  }, [sessionKey, pinSignal, outputSnapshot, applyBottom]);

  // Seek a historical failed turn once, without re-pinning on every update.
  const focused = useRef('');
  useLayoutEffect(() => {
    if (
      !focusTurnId ||
      focusTurnId === outputSnapshot.lastTurnId ||
      !scrollRef.current ||
      focused.current === sessionKey + focusTurnId
    )
      return;
    const target = Array.from(scrollRef.current.querySelectorAll<HTMLElement>('[data-cm-turn-id]')).find(
      (el) => el.dataset['cmTurnId'] === focusTurnId,
    );
    if (!target) return;
    focused.current = sessionKey + focusTurnId;
    pinnedRef.current = false;
    (target.querySelector('[data-testid="chat-turn-error"]') ?? target).scrollIntoView({ block: 'center' });
    handleScroll();
  }, [focusTurnId, sessionKey, handleScroll, outputSnapshot.lastTurnId]);

  // Keep pinned to bottom when async Markdown/images/collapse expand content height without marking unread.
  useEffect(() => {
    const contentEl = contentRef.current;
    if (!contentEl || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (pinnedRef.current) {
        applyBottom();
      }
    });
    observer.observe(contentEl);
    return () => observer.disconnect();
  }, [applyBottom]);

  return {
    scrollRef,
    contentRef,
    showScrollBottom,
    hasUnread,
    handleScroll,
    scrollToBottom,
  };
}
