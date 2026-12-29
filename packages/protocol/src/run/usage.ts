import type { RunId, WorkspaceId } from '../kernel/brand.js';
import { resolveActiveTimingMs } from '../kernel/timing.js';
import type {
  AggregatedTokenUsage,
  EngineId,
  RunOrigin,
  RunState,
  TokenUsage,
  TurnRecord,
  UsageCompleteness,
} from './state.js';

export interface UsageTotals {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly activeDurationMs: number;
  readonly runCount: number;
  readonly turnCount: number;
  readonly completedTurnCount: number;
  readonly failedTurnCount: number;
  readonly abortedTurnCount: number;
  readonly interruptedTurnCount: number;
  readonly runningTurnCount: number;
  readonly reportedTurnCount: number;
  readonly unreportedTurnCount: number;
  readonly usageStatus: UsageCompleteness;
}

export interface EngineModelUsageEntry extends UsageTotals {
  readonly engine: EngineId;
  readonly model: string;
}

export interface EngineUsageEntry extends UsageTotals {
  readonly engine: EngineId;
  readonly models: readonly EngineModelUsageEntry[];
}

export interface UsageStatsQuery {
  readonly workspaceId?: WorkspaceId;
  readonly engine?: EngineId;
  readonly originKind?: RunOrigin['kind'];
  readonly sinceMs?: number;
  readonly untilMs?: number;
}

export interface UsageStatsResult {
  readonly generatedAtMs: number;
  readonly totals: UsageTotals;
  readonly byEngine: readonly EngineUsageEntry[];
  readonly byEngineModel: readonly EngineModelUsageEntry[];
}

interface NormalizedUsageValues {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly reported: boolean;
}

function finiteNonNeg(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return undefined;
  }
  return value;
}

export function isTokenUsageReported(usage: TokenUsage | undefined): boolean {
  if (!usage || usage.source === 'unreported') {
    return false;
  }
  return (
    finiteNonNeg(usage.inputTokens) !== undefined ||
    finiteNonNeg(usage.outputTokens) !== undefined ||
    finiteNonNeg(usage.totalTokens) !== undefined ||
    finiteNonNeg(usage.cacheReadTokens) !== undefined ||
    finiteNonNeg(usage.cacheWriteTokens) !== undefined
  );
}

export function normalizeTokenUsage(usage: TokenUsage | undefined): NormalizedUsageValues {
  if (!usage || usage.source === 'unreported') {
    return {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reported: false,
    };
  }
  const rawIn = finiteNonNeg(usage.inputTokens);
  const rawOut = finiteNonNeg(usage.outputTokens);
  const rawTotal = finiteNonNeg(usage.totalTokens);
  const rawCacheRead = finiteNonNeg(usage.cacheReadTokens);
  const rawCacheWrite = finiteNonNeg(usage.cacheWriteTokens);
  const reported =
    rawIn !== undefined ||
    rawOut !== undefined ||
    rawTotal !== undefined ||
    rawCacheRead !== undefined ||
    rawCacheWrite !== undefined;
  const inputTokens = rawIn ?? 0;
  const outputTokens = rawOut ?? 0;
  const totalTokens =
    rawTotal ?? (rawIn !== undefined || rawOut !== undefined ? inputTokens + outputTokens : 0);
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    cacheReadTokens: rawCacheRead ?? 0,
    cacheWriteTokens: rawCacheWrite ?? 0,
    reported,
  };
}

export function resolveUsageCompleteness(
  reportedTurnCount: number,
  unreportedTurnCount: number,
): UsageCompleteness {
  if (reportedTurnCount === 0) return 'unreported';
  if (unreportedTurnCount === 0) return 'complete';
  return 'partial';
}

export function aggregateTurnsTokenUsage(turns: readonly Pick<TurnRecord, 'usage'>[]): AggregatedTokenUsage {
  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let reportedTurnCount = 0;
  let unreportedTurnCount = 0;

  for (const turn of turns) {
    const norm = normalizeTokenUsage(turn.usage);
    if (norm.reported) {
      reportedTurnCount += 1;
      inputTokens += norm.inputTokens;
      outputTokens += norm.outputTokens;
      totalTokens += norm.totalTokens;
      cacheReadTokens += norm.cacheReadTokens;
      cacheWriteTokens += norm.cacheWriteTokens;
    } else {
      unreportedTurnCount += 1;
    }
  }

  return {
    inputTokens,
    outputTokens,
    totalTokens,
    cacheReadTokens,
    cacheWriteTokens,
    turnCount: turns.length,
    reportedTurnCount,
    unreportedTurnCount,
    status: resolveUsageCompleteness(reportedTurnCount, unreportedTurnCount),
  };
}

export function resolveTurnActiveDurationMs(turn: TurnRecord, nowMs: number): number {
  if (turn.timing) {
    return resolveActiveTimingMs(turn.timing, nowMs);
  }
  const end =
    turn.endedAtMs ?? (turn.status === 'running' || turn.status === 'stopping' ? nowMs : turn.startedAtMs);
  return Math.max(0, end - turn.startedAtMs);
}

interface MutableBucket {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  activeDurationMs: number;
  readonly runIds: Set<RunId>;
  turnCount: number;
  completedTurnCount: number;
  failedTurnCount: number;
  abortedTurnCount: number;
  interruptedTurnCount: number;
  runningTurnCount: number;
  reportedTurnCount: number;
  unreportedTurnCount: number;
}

function createMutableBucket(): MutableBucket {
  return {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    activeDurationMs: 0,
    runIds: new Set<RunId>(),
    turnCount: 0,
    completedTurnCount: 0,
    failedTurnCount: 0,
    abortedTurnCount: 0,
    interruptedTurnCount: 0,
    runningTurnCount: 0,
    reportedTurnCount: 0,
    unreportedTurnCount: 0,
  };
}

function addTurnToBucket(
  bucket: MutableBucket,
  runId: RunId,
  turn: TurnRecord,
  activeDurationMs: number,
): void {
  bucket.runIds.add(runId);
  bucket.turnCount += 1;
  bucket.activeDurationMs += activeDurationMs;

  if (turn.status === 'completed') bucket.completedTurnCount += 1;
  else if (turn.status === 'failed') bucket.failedTurnCount += 1;
  else if (turn.status === 'aborted') bucket.abortedTurnCount += 1;
  else if (turn.status === 'interrupted') bucket.interruptedTurnCount += 1;
  else if (turn.status === 'running' || turn.status === 'stopping') bucket.runningTurnCount += 1;

  const norm = normalizeTokenUsage(turn.usage);
  if (norm.reported) {
    bucket.reportedTurnCount += 1;
    bucket.inputTokens += norm.inputTokens;
    bucket.outputTokens += norm.outputTokens;
    bucket.totalTokens += norm.totalTokens;
    bucket.cacheReadTokens += norm.cacheReadTokens;
    bucket.cacheWriteTokens += norm.cacheWriteTokens;
  } else {
    bucket.unreportedTurnCount += 1;
  }
}

function finalizeBucket(bucket: MutableBucket): UsageTotals {
  return {
    inputTokens: bucket.inputTokens,
    outputTokens: bucket.outputTokens,
    totalTokens: bucket.totalTokens,
    cacheReadTokens: bucket.cacheReadTokens,
    cacheWriteTokens: bucket.cacheWriteTokens,
    activeDurationMs: bucket.activeDurationMs,
    runCount: bucket.runIds.size,
    turnCount: bucket.turnCount,
    completedTurnCount: bucket.completedTurnCount,
    failedTurnCount: bucket.failedTurnCount,
    abortedTurnCount: bucket.abortedTurnCount,
    interruptedTurnCount: bucket.interruptedTurnCount,
    runningTurnCount: bucket.runningTurnCount,
    reportedTurnCount: bucket.reportedTurnCount,
    unreportedTurnCount: bucket.unreportedTurnCount,
    usageStatus: resolveUsageCompleteness(bucket.reportedTurnCount, bucket.unreportedTurnCount),
  };
}

function compareUsageOrder(a: UsageTotals, b: UsageTotals): number {
  if (b.totalTokens !== a.totalTokens) return b.totalTokens - a.totalTokens;
  if (b.activeDurationMs !== a.activeDurationMs) return b.activeDurationMs - a.activeDurationMs;
  if (b.turnCount !== a.turnCount) return b.turnCount - a.turnCount;
  return 0;
}

function resolveTurnModelName(run: RunState, turn: TurnRecord): string {
  const turnModel = turn.model.trim();
  if (turnModel && turnModel !== 'default') {
    return turnModel;
  }
  const configModel = run.config.model?.trim();
  if (configModel && configModel !== 'default') {
    return configModel;
  }
  return turnModel || 'default';
}

export function aggregateUsageStats(
  runs: readonly RunState[],
  opts: {
    readonly nowMs: number;
    readonly query?: UsageStatsQuery;
    readonly resolveWorkspaceId?: (run: RunState) => WorkspaceId | undefined;
  },
): UsageStatsResult {
  const q = opts.query;
  const totalBucket = createMutableBucket();
  const engineBuckets = new Map<EngineId, MutableBucket>();
  const modelBuckets = new Map<
    string,
    { readonly engine: EngineId; readonly model: string; readonly bucket: MutableBucket }
  >();

  for (const run of runs) {
    if (run.lastSeq === 0) continue;
    if (q?.engine && run.config.engine !== q.engine) continue;
    if (q?.originKind && run.origin.kind !== q.originKind) continue;
    if (q?.workspaceId) {
      const wsId =
        opts.resolveWorkspaceId?.(run) ??
        run.config.workspaceId ??
        (run.origin.kind === 'chat' ? run.origin.workspaceId : undefined);
      if (wsId !== q.workspaceId) continue;
    }

    for (const turn of run.turns) {
      if (q?.sinceMs !== undefined && turn.startedAtMs < q.sinceMs) continue;
      if (q?.untilMs !== undefined && turn.startedAtMs > q.untilMs) continue;

      const durationMs = resolveTurnActiveDurationMs(turn, opts.nowMs);
      const engine = run.config.engine;
      const model = resolveTurnModelName(run, turn);

      addTurnToBucket(totalBucket, run.id, turn, durationMs);

      let engBucket = engineBuckets.get(engine);
      if (!engBucket) {
        engBucket = createMutableBucket();
        engineBuckets.set(engine, engBucket);
      }
      addTurnToBucket(engBucket, run.id, turn, durationMs);

      const modelKey = `${engine}\u0000${model}`;
      let modEntry = modelBuckets.get(modelKey);
      if (!modEntry) {
        modEntry = { engine, model, bucket: createMutableBucket() };
        modelBuckets.set(modelKey, modEntry);
      }
      addTurnToBucket(modEntry.bucket, run.id, turn, durationMs);
    }
  }

  const byEngineModel: EngineModelUsageEntry[] = Array.from(modelBuckets.values())
    .map((entry) => ({
      engine: entry.engine,
      model: entry.model,
      ...finalizeBucket(entry.bucket),
    }))
    .sort(
      (a, b) => compareUsageOrder(a, b) || a.engine.localeCompare(b.engine) || a.model.localeCompare(b.model),
    );

  const modelsByEngine = new Map<EngineId, EngineModelUsageEntry[]>();
  for (const row of byEngineModel) {
    let list = modelsByEngine.get(row.engine);
    if (!list) {
      list = [];
      modelsByEngine.set(row.engine, list);
    }
    list.push(row);
  }

  const byEngine: EngineUsageEntry[] = Array.from(engineBuckets.entries())
    .map(([engine, bucket]) => ({
      engine,
      ...finalizeBucket(bucket),
      models: modelsByEngine.get(engine) ?? [],
    }))
    .sort((a, b) => compareUsageOrder(a, b) || a.engine.localeCompare(b.engine));

  return {
    generatedAtMs: opts.nowMs,
    totals: finalizeBucket(totalBucket),
    byEngine,
    byEngineModel,
  };
}

export interface SubscriptionQuota {
  readonly group: string;
  readonly windowMinutes: number | null;
  readonly remainingPercent: number;
  readonly resetsAtMs: number | null;
}
