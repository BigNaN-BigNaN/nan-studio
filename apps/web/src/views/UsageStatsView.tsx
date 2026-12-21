import {
  type EngineId,
  getWorkspaceDisplayName,
  type RunOrigin,
  type UsageStatsQuery,
  type UsageStatsResult,
  type WorkspaceId,
} from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { IconRefresh } from '../components/Icons.js';
import { useStudio } from '../studio/StudioContext.js';
import {
  formatActiveDuration,
  formatCompactTokens,
  formatCompletenessLabel,
  formatEngineLabel,
  formatExactTokens,
} from '../studio/usageFormatters.js';

type TimeRangeKey = 'all' | 'today' | '7d' | '30d';

const ENGINE_OPTIONS: readonly { readonly id: EngineId | 'all'; readonly label: string }[] = [
  { id: 'all', label: '全部引擎' },
  { id: 'agy', label: 'AGY' },
  { id: 'codex', label: 'Codex' },
  { id: 'codebuddy', label: 'CodeBuddy' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'native', label: 'Native' },
];

const ORIGIN_OPTIONS: readonly { readonly id: RunOrigin['kind'] | 'all'; readonly label: string }[] = [
  { id: 'all', label: '全部来源' },
  { id: 'chat', label: '对话' },
  { id: 'work', label: '轻度流' },
  { id: 'assistant', label: '规划助理' },
  { id: 'lease', label: '分支修复' },
];

const TIME_RANGE_OPTIONS: readonly { readonly id: TimeRangeKey; readonly label: string }[] = [
  { id: 'all', label: '全部时间' },
  { id: 'today', label: '今日' },
  { id: '7d', label: '近 7 天' },
  { id: '30d', label: '近 30 天' },
];

function resolveSinceMs(range: TimeRangeKey): number | undefined {
  if (range === 'all') return undefined;
  const now = new Date();
  if (range === 'today') {
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    return startOfDay;
  }
  const days = range === '7d' ? 7 : 30;
  return Date.now() - days * 24 * 60 * 60 * 1000;
}

export function UsageStatsView() {
  const { client, config, activeWorkspaceId } = useStudio();
  const workspaces = config?.workspaces ?? [];

  const [timeRange, setTimeRange] = useState<TimeRangeKey>('all');
  const [workspaceFilter, setWorkspaceFilter] = useState<string>('all');
  const [engineFilter, setEngineFilter] = useState<EngineId | 'all'>('all');
  const [originFilter, setOriginFilter] = useState<RunOrigin['kind'] | 'all'>('all');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<UsageStatsResult | null>(null);

  const query = useMemo<UsageStatsQuery>(() => {
    const sinceMs = resolveSinceMs(timeRange);
    return {
      ...(workspaceFilter !== 'all' ? { workspaceId: workspaceFilter as WorkspaceId } : {}),
      ...(engineFilter !== 'all' ? { engine: engineFilter } : {}),
      ...(originFilter !== 'all' ? { originKind: originFilter } : {}),
      ...(sinceMs !== undefined ? { sinceMs } : {}),
    };
  }, [timeRange, workspaceFilter, engineFilter, originFilter]);

  const loadStats = useCallback(async () => {
    if (!client.getUsageStats) {
      setError('当前客户端暂不支持用量统计接口');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    const res = await client.getUsageStats(query);
    if (res.ok) {
      setStats(res.value);
    } else {
      setError(res.error.message || '加载统计数据失败');
    }
    setLoading(false);
  }, [client, query]);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  const maxEngineTokens = useMemo(() => {
    if (!stats || stats.byEngine.length === 0) return 0;
    return stats.byEngine.reduce((max, item) => Math.max(max, item.totalTokens), 0);
  }, [stats]);

  const totals = stats?.totals;

  return (
    <div className="ns-stats-view" data-testid="usage-stats-view">
      <header className="ns-stats-header">
        <div className="ns-stats-title-group">
          <h1 className="ns-stats-title">用量统计</h1>
          <p className="ns-stats-subtitle">
            按 CLI 引擎与模型维度统计 Token 消耗与有效执行耗时（仅计入实际执行时间，不含排队与等待审批）
          </p>
        </div>
        <div className="ns-stats-header-actions">
          {activeWorkspaceId && workspaceFilter !== activeWorkspaceId && (
            <button
              type="button"
              className="btn-amber-outline"
              data-testid="stats-filter-current-ws-btn"
              onClick={() => setWorkspaceFilter(activeWorkspaceId)}
            >
              仅看当前工作区
            </button>
          )}
          <button
            type="button"
            data-testid="stats-refresh-btn"
            disabled={loading}
            onClick={() => void loadStats()}
          >
            <IconRefresh />
            <span>{loading ? '统计中…' : '刷新'}</span>
          </button>
        </div>
      </header>

      <section className="ns-stats-filters" aria-label="统计筛选条件">
        <div className="ns-seg-bar">
          {TIME_RANGE_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              data-testid={`stats-range-${opt.id}`}
              className={`ns-seg-btn ${timeRange === opt.id ? 'active' : ''}`}
              onClick={() => setTimeRange(opt.id)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="ns-stats-select-group">
          <label className="ns-stats-select-label">
            <span>工作区</span>
            <select
              aria-label="按工作区筛选"
              data-testid="stats-workspace-select"
              value={workspaceFilter}
              onChange={(e) => setWorkspaceFilter(e.target.value)}
            >
              <option value="all">全部工作区</option>
              {workspaces.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {getWorkspaceDisplayName(ws)}
                </option>
              ))}
            </select>
          </label>

          <label className="ns-stats-select-label">
            <span>引擎</span>
            <select
              aria-label="按引擎筛选"
              data-testid="stats-engine-select"
              value={engineFilter}
              onChange={(e) => setEngineFilter(e.target.value as EngineId | 'all')}
            >
              {ENGINE_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>

          <label className="ns-stats-select-label">
            <span>来源</span>
            <select
              aria-label="按来源筛选"
              data-testid="stats-origin-select"
              value={originFilter}
              onChange={(e) => setOriginFilter(e.target.value as RunOrigin['kind'] | 'all')}
            >
              {ORIGIN_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </section>

      {error && (
        <div className="ns-stats-error" role="alert" data-testid="stats-error-banner">
          <span>{error}</span>
          <button type="button" onClick={() => void loadStats()}>
            重试
          </button>
        </div>
      )}

      {loading && !stats ? (
        <div className="empty-state-box col" data-testid="stats-loading-state">
          <div className="ns-loading-inline">
            <span className="ns-loading-spinner" aria-hidden="true" />
            <span className="muted">正在聚合全流程用量数据…</span>
          </div>
        </div>
      ) : !totals || totals.turnCount === 0 ? (
        <div className="empty-state-box col" data-testid="stats-empty-state">
          <span className="section-title">暂无统计数据</span>
          <span className="muted">当前筛选条件下尚未产生执行轮次。</span>
        </div>
      ) : (
        <>
          <section className="ns-stats-summary-grid" aria-label="总览指标" data-testid="stats-summary-grid">
            <div className="ns-stats-kpi">
              <span className="ns-stats-kpi-label">总 Token 消耗</span>
              <span className="ns-stats-kpi-value mono">
                {totals.usageStatus === 'unreported' ? '未上报' : formatCompactTokens(totals.totalTokens)}
              </span>
              <span className="ns-stats-kpi-sub mono">
                {totals.usageStatus === 'unreported'
                  ? '所选轮次均未返回用量'
                  : `输入 ${formatExactTokens(totals.inputTokens)} · 输出 ${formatExactTokens(totals.outputTokens)}`}
              </span>
              {(totals.cacheReadTokens > 0 || totals.cacheWriteTokens > 0) && (
                <span className="ns-stats-kpi-sub mono">
                  缓存读 {formatCompactTokens(totals.cacheReadTokens)} · 缓存写{' '}
                  {formatCompactTokens(totals.cacheWriteTokens)}
                </span>
              )}
            </div>

            <div className="ns-stats-kpi">
              <span className="ns-stats-kpi-label">有效执行耗时</span>
              <span className="ns-stats-kpi-value mono">{formatActiveDuration(totals.activeDurationMs)}</span>
              <span className="ns-stats-kpi-sub">仅统计实际执行片段</span>
            </div>

            <div className="ns-stats-kpi">
              <span className="ns-stats-kpi-label">运行与轮次</span>
              <span className="ns-stats-kpi-value mono">
                {totals.runCount} / {totals.turnCount}
              </span>
              <span className="ns-stats-kpi-sub">
                完成 {totals.completedTurnCount} · 失败 {totals.failedTurnCount} · 中止{' '}
                {totals.abortedTurnCount + totals.interruptedTurnCount}
              </span>
            </div>

            <div className="ns-stats-kpi">
              <span className="ns-stats-kpi-label">上报完整度</span>
              <div className="ns-stats-kpi-value-row">
                <span
                  className={`pill ${
                    totals.usageStatus === 'complete'
                      ? 'green'
                      : totals.usageStatus === 'partial'
                        ? 'ask'
                        : 'ns-pill-degraded'
                  }`}
                >
                  {formatCompletenessLabel(totals.usageStatus)}
                </span>
              </div>
              <span className="ns-stats-kpi-sub mono">
                已上报 {totals.reportedTurnCount}/{totals.turnCount} 轮
              </span>
            </div>
          </section>

          <section className="ns-stats-section" aria-label="按 CLI 引擎统计" data-testid="stats-by-engine">
            <div className="ns-stats-section-head">
              <h2 className="ns-stats-section-title">按 CLI 引擎汇总</h2>
              <span className="muted mono" style={{ fontSize: 12 }}>
                {stats.byEngine.length} 个引擎
              </span>
            </div>

            <div className="ns-stats-engine-list">
              {stats.byEngine.map((eng) => {
                const ratio =
                  maxEngineTokens > 0 ? Math.min(100, (eng.totalTokens / maxEngineTokens) * 100) : 0;
                const isUnreported = eng.usageStatus === 'unreported';
                return (
                  <div
                    key={eng.engine}
                    className="ns-stats-engine-row"
                    data-testid={`stats-engine-${eng.engine}`}
                  >
                    <div className="ns-stats-engine-main">
                      <div className="ns-stats-engine-head">
                        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                          <span className="pill accent mono">{formatEngineLabel(eng.engine)}</span>
                          <span
                            className={`pill ${
                              eng.usageStatus === 'complete'
                                ? 'green'
                                : eng.usageStatus === 'partial'
                                  ? 'ask'
                                  : 'ns-pill-degraded'
                            }`}
                          >
                            {formatCompletenessLabel(eng.usageStatus)}
                          </span>
                          <span className="muted mono" style={{ fontSize: 11.5 }}>
                            {eng.runCount} 次运行 · {eng.turnCount} 轮
                          </span>
                        </div>
                        <div className="ns-stats-engine-figures mono">
                          <strong className={isUnreported ? 'muted' : ''}>
                            {isUnreported ? '未上报' : `${formatExactTokens(eng.totalTokens)} tok`}
                          </strong>
                          <span className="muted">有效耗时 {formatActiveDuration(eng.activeDurationMs)}</span>
                        </div>
                      </div>

                      <div className="ns-stats-bar-track" aria-hidden="true">
                        <div
                          className={`ns-stats-bar-fill ${isUnreported ? 'is-unreported' : ''}`}
                          style={{
                            width: `${isUnreported ? 0 : Math.max(ratio, eng.totalTokens > 0 ? 2 : 0)}%`,
                          }}
                        />
                      </div>

                      <div className="ns-stats-engine-breakdown mono muted">
                        <span>输入 {formatExactTokens(eng.inputTokens)}</span>
                        <span>输出 {formatExactTokens(eng.outputTokens)}</span>
                        <span>缓存读 {formatExactTokens(eng.cacheReadTokens)}</span>
                        <span>缓存写 {formatExactTokens(eng.cacheWriteTokens)}</span>
                        <span>
                          已上报 {eng.reportedTurnCount}/{eng.turnCount} 轮
                        </span>
                      </div>
                    </div>

                    {eng.models.length > 0 && (
                      <div className="ns-stats-submodels">
                        {eng.models.map((m) => (
                          <div key={`${m.engine}:${m.model}`} className="ns-stats-submodel-item">
                            <span className="mono ns-stats-model-name" title={m.model}>
                              {m.model}
                            </span>
                            <span className="mono muted">
                              {m.usageStatus === 'unreported'
                                ? '未上报'
                                : `${formatCompactTokens(m.totalTokens)} tok`}
                            </span>
                            <span className="mono muted">{formatActiveDuration(m.activeDurationMs)}</span>
                            <span className="mono muted">{m.turnCount} 轮</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          <section className="ns-stats-section" aria-label="按模型明细" data-testid="stats-by-model">
            <div className="ns-stats-section-head">
              <h2 className="ns-stats-section-title">按模型明细</h2>
              <span className="muted mono" style={{ fontSize: 12 }}>
                {stats.byEngineModel.length} 个模型组合
              </span>
            </div>

            <div className="ns-stats-model-list">
              <div className="ns-stats-model-head mono muted" aria-hidden="true">
                <span>引擎 / 模型</span>
                <span>总 Token</span>
                <span>输入 / 输出</span>
                <span>缓存读 / 写</span>
                <span>有效耗时</span>
                <span>轮次 / 状态</span>
              </div>
              {stats.byEngineModel.map((row) => {
                const isUnreported = row.usageStatus === 'unreported';
                return (
                  <div
                    key={`${row.engine}:${row.model}`}
                    className="ns-stats-model-row"
                    data-testid={`stats-model-${row.engine}-${row.model}`}
                  >
                    <div className="ns-stats-model-cell-primary">
                      <span className="pill accent mono">{formatEngineLabel(row.engine)}</span>
                      <span className="mono ns-stats-model-name" title={row.model}>
                        {row.model}
                      </span>
                    </div>
                    <div className="ns-stats-model-cell mono" data-label="总 Token">
                      <span className={isUnreported ? 'muted' : ''}>
                        {isUnreported ? '未上报' : formatExactTokens(row.totalTokens)}
                      </span>
                    </div>
                    <div className="ns-stats-model-cell mono muted" data-label="输入 / 输出">
                      {isUnreported
                        ? '—'
                        : `${formatCompactTokens(row.inputTokens)} / ${formatCompactTokens(row.outputTokens)}`}
                    </div>
                    <div className="ns-stats-model-cell mono muted" data-label="缓存读 / 写">
                      {isUnreported
                        ? '—'
                        : `${formatCompactTokens(row.cacheReadTokens)} / ${formatCompactTokens(row.cacheWriteTokens)}`}
                    </div>
                    <div className="ns-stats-model-cell mono" data-label="有效耗时">
                      {formatActiveDuration(row.activeDurationMs)}
                    </div>
                    <div className="ns-stats-model-cell" data-label="轮次 / 状态">
                      <span className="mono muted">{row.turnCount} 轮</span>
                      <span
                        className={`pill ${
                          row.usageStatus === 'complete'
                            ? 'green'
                            : row.usageStatus === 'partial'
                              ? 'ask'
                              : 'ns-pill-degraded'
                        }`}
                      >
                        {formatCompletenessLabel(row.usageStatus)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
