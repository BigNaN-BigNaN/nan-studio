import { useEffect, useState } from 'react';
import { formatActiveDuration, resolveEffectiveActiveDurationMs } from '../../../studio/usageFormatters.js';
import type { NodeSecondLineMeta } from '../layout/canvasViewModel.js';

export function CanvasNodeSecondLine({
  meta,
  work,
  compact = false,
  metricsOnly = false,
  showEmpty = false,
}: {
  readonly meta: NodeSecondLineMeta;
  readonly work?: boolean;
  readonly compact?: boolean;
  readonly metricsOnly?: boolean;
  readonly showEmpty?: boolean;
}) {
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
      ) + (meta.concurrentStarts?.reduce((sum, start) => sum + Math.max(0, nowMs - start), 0) ?? 0)
    : undefined;

  const durationText =
    durationMs !== undefined && meta.hasDurationData ? formatActiveDuration(durationMs) : '—';

  if (work) {
    const identity =
      !metricsOnly &&
      [meta.agentAlias === '—' ? undefined : meta.agentAlias, !compact && meta.modelLabel]
        .filter(Boolean)
        .join(' · ');
    const usage = metricsOnly || meta.tokenText !== '—' || meta.hasDurationData;
    if (!identity && !usage) return null;
    return (
      <div className="work-info" data-testid="canvas-node-second-line">
        {identity && (
          <div className="work-identity" title={identity}>
            {meta.agentAlias !== '—' && <span className="work-agent">{meta.agentAlias}</span>}
            {!compact && meta.agentAlias !== '—' && meta.modelLabel && ' · '}
            {!compact && meta.modelLabel && <span className="work-model">{meta.modelLabel}</span>}
          </div>
        )}
        {usage && (
          <span className="work-metrics" title={meta.tokenTooltip}>
            {!compact && meta.tokenText !== '—' && meta.tokenText + ' · '}累计耗时 {durationText}
          </span>
        )}
      </div>
    );
  }
  if (meta.agentAlias === '—' && meta.tokenText === '—' && !meta.hasDurationData) {
    return showEmpty ? (
      <div className="canvas-usage mono" data-testid="canvas-node-second-line">
        —
      </div>
    ) : null;
  }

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
