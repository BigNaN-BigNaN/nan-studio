import {
  type EngineId,
  getWorkspaceDisplayName,
  type RunOrigin,
  type SubscriptionQuota,
  type UsageStatsQuery,
  type UsageStatsResult,
  type WorkspaceId,
} from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { EngineSelect, ModelBadge } from '../../components/engines/ModelBadge.js';
import { IconRefresh } from '../../components/Icons.js';
import { useStudio } from '../../studio/StudioContext.js';
import { formatCompactTokens, formatExactTokens } from '../../studio/usageFormatters.js';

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
  { id: 'work', label: '子规划' },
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

export function UsageStatsView({ quota }: { quota: boolean }) {
  const { client, config } = useStudio();
  const workspaces = config?.workspaces ?? [];

  const [refresh, setRefresh] = useState(0);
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
    if (!quota) void loadStats();
  }, [loadStats, quota]);

  const totals = stats?.totals;

  return (
    <div className="ns-stats-view" data-testid="usage-stats-view">
      <div className="ns-stats-toolbar">
        {quota && <span className="muted">当前账号剩余额度</span>}
        {!quota && (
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
                <EngineSelect engine={engineFilter === 'all' ? undefined : engineFilter}>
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
                </EngineSelect>
              </label>

              <label className="ns-stats-select-label">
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
        )}{' '}
        <button
          type="button"
          data-testid="stats-refresh-btn"
          disabled={!quota && loading}
          onClick={() => (quota ? setRefresh((n) => n + 1) : void loadStats())}
        >
          <IconRefresh />
          <span>{!quota && loading ? '统计中…' : '刷新'}</span>
        </button>
      </div>
      {quota ? (
        <div className="ns-quota-grid" key={refresh}>
          <QuotaCard engine="agy" />
          <QuotaCard engine="codex" />
        </div>
      ) : (
        <>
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
                <span className="muted">正在加载 Token 用量…</span>
              </div>
            </div>
          ) : !totals || !stats || !totals.totalTokens ? (
            <div className="empty-state-box col" data-testid="stats-empty-state">
              暂无 Token 用量
            </div>
          ) : (
            <>
              <section
                className="ns-stats-summary-grid"
                aria-label="Token 总览"
                data-testid="stats-summary-grid"
              >
                {(
                  [
                    ['总 Token', totals.totalTokens],
                    ['输入', totals.inputTokens],
                    ['输出', totals.outputTokens],
                  ] as const
                ).map(([label, value]) => (
                  <div className="ns-stats-kpi" key={label}>
                    <span className="ns-stats-kpi-label">{label}</span>
                    <strong className="ns-stats-kpi-value mono" title={formatExactTokens(value)}>
                      {formatCompactTokens(value)}
                    </strong>
                  </div>
                ))}
              </section>
              <div className="ns-token-table">
                <table aria-label="引擎与模型">
                  <thead>
                    <tr>
                      <th>引擎与模型</th>
                      <th>输入</th>
                      <th>输出</th>
                      <th>总 Token</th>
                    </tr>
                  </thead>
                  {stats.byEngine
                    .filter((row) => row.totalTokens > 0)
                    .map((row) => (
                      <tbody key={row.engine}>
                        <tr className="ns-token-engine">
                          <th scope="row">
                            <ModelBadge engine={row.engine} />
                          </th>
                          <td>{formatExactTokens(row.inputTokens)}</td>
                          <td>{formatExactTokens(row.outputTokens)}</td>
                          <td>{formatExactTokens(row.totalTokens)}</td>
                        </tr>
                        {row.models
                          .filter((m) => m.totalTokens > 0)
                          .map((m) => (
                            <tr key={m.model}>
                              <th scope="row">
                                <ModelBadge engine={row.engine} model={m.model} compact />
                              </th>
                              <td>{formatExactTokens(m.inputTokens)}</td>
                              <td>{formatExactTokens(m.outputTokens)}</td>
                              <td>{formatExactTokens(m.totalTokens)}</td>
                            </tr>
                          ))}
                      </tbody>
                    ))}
                </table>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

function windowLabel(minutes: number | null) {
  if (!minutes) return '额度';
  if (minutes === 10080) return '每周';
  if (minutes % 1440 === 0) return `${minutes / 1440} 天`;
  return minutes % 60 === 0 ? `${minutes / 60} 小时` : `${minutes} 分钟`;
}

function QuotaCard({ engine }: { engine: 'agy' | 'codex' }) {
  const { client } = useStudio();
  const [rows, setRows] = useState<readonly SubscriptionQuota[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let current = true;
    async function load() {
      setLoading(true);
      try {
        const res = await client.getSubscriptionQuota?.(engine);
        if (current) setRows(res?.ok ? res.value : []);
      } catch {
        if (current) setRows([]);
      } finally {
        if (current) setLoading(false);
      }
    }
    void load();
    return () => {
      current = false;
    };
  }, [client, engine]);
  return (
    <section className="ns-stats-section" aria-busy={loading}>
      <div className="ns-stats-engine-head">
        <h2 className="ns-stats-section-title">
          <ModelBadge engine={engine} />
        </h2>
        {loading && <span className="muted">查询中…</span>}
      </div>
      {!loading && !rows.length && (
        <span className="muted">暂时无法获取额度，请检查 CLI 登录状态或稍后刷新。</span>
      )}
      {Array.from(new Set(rows.map((row) => row.group))).map((group) => (
        <div className="ns-quota-group" key={group}>
          {group.toLowerCase() !== engine && (
            <strong>{group.replace(/ models$/i, ' 模型').replace(' and ', ' 和 ')}</strong>
          )}
          <div className="ns-quota-periods">
            {rows
              .filter((row) => row.group === group)
              .map((row) => (
                <div
                  className="ns-quota-window"
                  data-low={row.remainingPercent < 10}
                  key={`${row.windowMinutes}-${row.resetsAtMs}`}
                >
                  <span>{windowLabel(row.windowMinutes)}</span>
                  <strong>
                    剩余{' '}
                    {row.remainingPercent > 0 && row.remainingPercent < 1
                      ? '<1'
                      : Math.round(row.remainingPercent)}
                    %
                  </strong>
                  <div className="ns-stats-bar-track">
                    <div className="ns-stats-bar-fill" style={{ width: `${row.remainingPercent}%` }} />
                  </div>
                  {row.resetsAtMs && (
                    <small className="muted">
                      {new Date(row.resetsAtMs).toLocaleString('zh-CN', {
                        month: 'numeric',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}{' '}
                      重置
                    </small>
                  )}
                </div>
              ))}
          </div>
        </div>
      ))}
    </section>
  );
}
