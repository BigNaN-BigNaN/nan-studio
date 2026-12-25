import { useEffect, useState } from 'react';
import { formatActiveDuration, resolveEffectiveActiveDurationMs } from '../../studio/usageFormatters.js';
import type { NodeSecondLineMeta } from './canvasViewModel.js';

export function CanvasNodeSecondLine({ meta }: { readonly meta: NodeSecondLineMeta }) {
  const isActivelyRunning = Boolean(meta.timing && meta.timing.activeSegmentStartedAtMs !== null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!isActivelyRunning) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1_000);
    return () => window.clearInterval(id);
  }, [isActivelyRunning]);

  const durationMs = meta.hasDurationData
    ? resolveEffectiveActiveDurationMs(
        {
          ...(meta.activeDurationMs !== undefined ? { activeDurationMs: meta.activeDurationMs } : {}),
          ...(meta.timing !== undefined ? { timing: meta.timing } : {}),
        },
        isActivelyRunning ? nowMs : Date.now(),
      )
    : undefined;

  const durationText =
    durationMs !== undefined && meta.hasDurationData ? formatActiveDuration(durationMs) : '—';

  if (meta.agentAlias === '—' && meta.tokenText === '—' && !meta.hasDurationData) return null;

  return (
    <div className="canvas-usage mono" data-testid="canvas-node-second-line">
      <span className="canvas-usage-agent" title={meta.modelTooltip}>
        {meta.agentAlias}
      </span>
      <span className="canvas-usage-sep" aria-hidden="true">
        {' · '}
      </span>
      <span className="canvas-usage-tokens" title={meta.tokenTooltip}>
        {meta.tokenText}
      </span>
      <span className="canvas-usage-sep" aria-hidden="true">
        {' · '}
      </span>
      <span
        className="canvas-usage-duration"
        title={meta.hasDurationData ? `有效执行时长 ${durationText}` : '尚无执行时长记录'}
      >
        {durationText}
      </span>
    </div>
  );
}
