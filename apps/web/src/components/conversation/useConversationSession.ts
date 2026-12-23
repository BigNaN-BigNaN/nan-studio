import type { RunId, RunState, StreamFrame, Transcript } from '@nan-studio/protocol';
import { makeStreamId } from '@nan-studio/protocol';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';

export interface UseConversationSessionOptions {
  readonly runId: RunId | null;
  readonly active?: boolean;
  readonly enabled?: boolean;
  readonly validateRun?: (run: RunState) => boolean;
}

export interface ConversationSessionState {
  readonly runDetail: RunState | null;
  readonly transcripts: Readonly<Record<string, Transcript>>;
  readonly liveFrames: Readonly<Record<string, readonly StreamFrame[]>>;
  readonly inputTexts: Readonly<Record<string, string>>;
  readonly refreshRun: (targetId?: RunId | null) => Promise<void>;
  readonly resetSessionCache: () => void;
}

/**
 * Shared subscription hook for Run detail, Turn live stream frames,
 * persisted transcripts, and user input blob texts.
 */
export function useConversationSession({
  runId,
  active = true,
  enabled = true,
  validateRun,
}: UseConversationSessionOptions): ConversationSessionState {
  const { client } = useStudio();
  const [runDetail, setRunDetail] = useState<RunState | null>(null);
  const [transcripts, setTranscripts] = useState<Record<string, Transcript>>({});
  const [inputTexts, setInputTexts] = useState<Record<string, string>>({});
  const [liveFrames, setLiveFrames] = useState<Record<string, readonly StreamFrame[]>>({});

  const fetchSeqRef = useRef(0);
  const targetRunIdRef = useRef<RunId | null>(runId);
  const validateRunRef = useRef(validateRun);
  validateRunRef.current = validateRun;

  const loadingInputsRef = useRef(new Set<string>());
  const loadingTranscriptsRef = useRef(new Set<string>());
  const lastOffsetByTurnRef = useRef<Record<string, number>>({});

  const resetSessionCache = useCallback(() => {
    fetchSeqRef.current += 1;
    loadingInputsRef.current.clear();
    loadingTranscriptsRef.current.clear();
    lastOffsetByTurnRef.current = {};
    setRunDetail(null);
    setTranscripts({});
    setInputTexts({});
    setLiveFrames({});
  }, []);

  const refreshRun = useCallback(
    async (explicitId?: RunId | null) => {
      const targetId = explicitId !== undefined ? explicitId : targetRunIdRef.current;
      const seq = ++fetchSeqRef.current;
      if (!targetId || !enabled || !active) {
        if (targetRunIdRef.current === targetId) {
          setRunDetail(null);
        }
        return;
      }
      const res = await client.getRun(targetId);
      if (seq !== fetchSeqRef.current || targetRunIdRef.current !== targetId) return;
      if (!res.ok) {
        setRunDetail(null);
        return;
      }
      if (validateRunRef.current && !validateRunRef.current(res.value)) {
        return;
      }
      setRunDetail(res.value);
    },
    [client, enabled, active],
  );

  useEffect(() => {
    targetRunIdRef.current = runId;
    fetchSeqRef.current += 1;

    if (!active || !enabled || !runId) {
      setRunDetail(null);
      return;
    }

    setRunDetail((prev) => (prev?.id === runId ? prev : null));
    let cancelled = false;
    void refreshRun(runId);

    const unsub = client.subscribe(makeStreamId('run', runId), { afterSeq: 0 }, () => {
      if (!cancelled) void refreshRun(runId);
    });
    return () => {
      cancelled = true;
      fetchSeqRef.current += 1;
      unsub();
    };
  }, [client, runId, active, enabled, refreshRun]);

  const activeTurnId = active && enabled ? (runDetail?.activeTurnId ?? null) : null;
  useEffect(() => {
    if (!activeTurnId) return;
    let cancelled = false;
    const unsub = client.subscribeStream(activeTurnId, { fromOffset: 0 }, (frames) => {
      if (cancelled || frames.length === 0) return;
      setLiveFrames((prev) => {
        const existing = prev[activeTurnId] ?? [];
        let maxOffset = lastOffsetByTurnRef.current[activeTurnId] ?? -1;
        let isStrictlyIncreasing = true;
        for (const frame of frames) {
          if (frame.offset <= maxOffset) {
            isStrictlyIncreasing = false;
            break;
          }
          maxOffset = frame.offset;
        }
        if (isStrictlyIncreasing) {
          lastOffsetByTurnRef.current[activeTurnId] = maxOffset;
          return { ...prev, [activeTurnId]: existing.length === 0 ? frames : [...existing, ...frames] };
        }

        const seen = new Set(existing.map((f) => f.offset));
        const merged = [...existing];
        for (const frame of frames) {
          if (!seen.has(frame.offset)) {
            seen.add(frame.offset);
            merged.push(frame);
          }
        }
        merged.sort((a, b) => a.offset - b.offset);
        if (merged.length > 0) {
          lastOffsetByTurnRef.current[activeTurnId] = merged[merged.length - 1]!.offset;
        }
        return { ...prev, [activeTurnId]: merged };
      });
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [client, activeTurnId]);

  useEffect(() => {
    if (!active || !enabled || !runDetail) return;
    const currentRunId = runDetail.id;
    for (const turn of runDetail.turns) {
      const sha = turn.inputRef.sha256;
      if (
        sha &&
        sha !== 'inline' &&
        inputTexts[sha] === undefined &&
        !loadingInputsRef.current.has(sha) &&
        client.getBlobText
      ) {
        loadingInputsRef.current.add(sha);
        void client
          .getBlobText(sha)
          .then((res) => {
            if (res.ok) {
              setInputTexts((prev) => (prev[sha] !== undefined ? prev : { ...prev, [sha]: res.value }));
            }
          })
          .finally(() => {
            loadingInputsRef.current.delete(sha);
          });
      }

      const isTurnFinal = turn.status !== 'running' && turn.status !== 'stopping';
      if (
        isTurnFinal &&
        turn.transcriptRef &&
        !transcripts[turn.turnId] &&
        !loadingTranscriptsRef.current.has(turn.turnId)
      ) {
        loadingTranscriptsRef.current.add(turn.turnId);
        void client
          .getTranscript(turn.turnId)
          .then((res) => {
            if (targetRunIdRef.current !== currentRunId) return;
            if (res.ok) {
              setTranscripts((prev) => (prev[turn.turnId] ? prev : { ...prev, [turn.turnId]: res.value }));
              delete lastOffsetByTurnRef.current[turn.turnId];
              setLiveFrames((prev) => {
                if (!prev[turn.turnId]) return prev;
                const next = { ...prev };
                delete next[turn.turnId];
                return next;
              });
            }
          })
          .finally(() => {
            loadingTranscriptsRef.current.delete(turn.turnId);
          });
      }
    }
  }, [client, active, enabled, runDetail, inputTexts, transcripts]);

  return {
    runDetail,
    transcripts,
    liveFrames,
    inputTexts,
    refreshRun,
    resetSessionCache,
  };
}
