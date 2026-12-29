import { useEffect, useRef, useState } from 'react';
import { ModelBadge } from '../../components/engines/ModelBadge.js';
import { BrandSignature } from '../../components/Icons.js';
import type { LaunchMode } from '../../components/tasks/LaunchTaskModal.js';
import { useStudio } from '../../studio/StudioContext.js';
import { type HomeRow, type HomeTarget, homeMode, startupChecks, workbench } from './overviewModel.js';
import './overview.css';

type Checks = ReturnType<typeof startupChecks>;
type Environment = { kind: 'loading' } | { kind: 'error' } | { kind: 'checked'; checks: Checks };

function useEnvironment() {
  const { client, config, engines, enginesLoading, engineError } = useStudio();
  const [result, setResult] = useState<Environment>({ kind: 'loading' });
  useEffect(() => {
    if (!config || enginesLoading || engineError) return;
    let cancelled = false;
    async function load() {
      if (!config) return;
      const ids = config.workspaces.filter((w) => config.workspaceNsReady?.[w.id]).map((w) => w.id);
      const snapshots = await Promise.all(
        (ids.length ? ids : [undefined]).map(async (id) => {
          const res = await client.getConfigSnapshot(id);
          if (!res.ok) throw new Error(res.error.message);
          return res.value;
        }),
      );
      if (cancelled) return;
      if (
        snapshots.some((s) => !s.assistantEngineResolution || s.assistantEngineResolution.kind === 'pending')
      ) {
        setResult({ kind: 'error' });
        return;
      }
      setResult({ kind: 'checked', checks: startupChecks(engines, snapshots) });
    }
    setResult({ kind: 'loading' });
    void load().catch(() => {
      if (!cancelled) setResult({ kind: 'error' });
    });
    return () => {
      cancelled = true;
    };
  }, [client, config, enginesLoading, engines, engineError]);
  return result;
}

function TaskList({
  title,
  rows,
  onOpen,
  busy,
}: {
  title: string;
  rows: HomeRow[];
  onOpen: (t: HomeTarget) => void;
  busy: boolean;
}) {
  if (!rows.length) return null;
  return (
    <section>
      <h2>
        {title}
        <span>{rows.length}</span>
      </h2>
      {rows.map((r) => (
        <button
          title={[r.title, r.context, r.detail].join(' · ')}
          key={r.key}
          type="button"
          className="desk-row"
          disabled={busy}
          onClick={() => onOpen(r.target)}
        >
          <span className={r.duration ? 'desk-state live' : 'desk-state'}>{r.label}</span>
          <strong title={r.title}>{r.title}</strong>
          <span className="desk-info">
            <span title={r.context}>{r.context}</span>
            <span title={r.detail}>{r.detail}</span>
          </span>
          {r.duration && <time>{r.duration}</time>}
        </button>
      ))}
    </section>
  );
}

export function OverviewView({ onLaunch }: { onLaunch: (mode: LaunchMode) => void }) {
  const studio = useStudio();
  const {
    initialLoading,
    tasksLoading,
    config,
    enginesLoading,
    engineError,
    snapshotError,
    plans,
    works,
    runs,
    hello,
    setView,
    setAgentsSubTab,
    refresh,
    openHomeTarget,
  } = studio;
  const key = `studio.home.ready.${hello?.build.channel}.${config?.paths?.homeDir ?? hello?.instanceId}`;
  const history = !!(plans.length || works.length || runs.length);
  const env = useEnvironment();
  const [used, setUsed] = useState<boolean | null>(null);
  const [now, setNow] = useState(Date.now);
  const [navigation, setNavigation] = useState<'idle' | 'opening' | HomeTarget>('idle');
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const loading = initialLoading || tasksLoading;
  const failed = snapshotError || !config || engineError || env.kind === 'error';
  const ready = !enginesLoading && !engineError && env.kind === 'checked' && env.checks.every((c) => c.ready);
  useEffect(() => {
    if (loading || !hello) return;
    try {
      if (history || (ready && !snapshotError)) {
        setUsed(true);
        localStorage.setItem(key, '1');
      } else setUsed(localStorage.getItem(key) === '1');
    } catch {
      setUsed((prev) => prev || history || ready);
    }
  }, [hello, key, history, ready, loading, snapshotError]);
  const { attention, running } = workbench(studio, now);
  const ticking = running.length > 0;
  useEffect(() => {
    if (!ticking) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [ticking]);
  function configure(view: Checks[number]['view']) {
    if (view === 'agents') setAgentsSubTab('agents');
    setView(view);
  }
  async function open(target: HomeTarget) {
    if (navigation === 'opening') return;
    setNavigation('opening');
    try {
      await openHomeTarget(target);
    } catch {
      if (mounted.current) setNavigation(target);
    }
  }
  const mode = homeMode(history, used === true, ready);
  const retry = (
    <div className="desk-alert" role="alert">
      读取环境或任务失败
      <button type="button" onClick={() => void refresh()}>
        重试
      </button>
    </div>
  );
  if (
    loading ||
    (!failed && used === null) ||
    (!failed && mode === 'onboarding' && (enginesLoading || env.kind === 'loading'))
  )
    return (
      <p className="desk" role="status">
        正在检查环境与任务状态…
      </p>
    );
  if (!config || (failed && mode === 'onboarding')) return <div className="desk">{retry}</div>;
  if (mode === 'onboarding' && env.kind === 'checked')
    return (
      <div className="desk" data-testid="home-checklist">
        <BrandSignature />
        <h2>
          开工检查清单<span>{env.checks.filter((c) => c.ready).length} / 4</span>
        </h2>
        {env.checks.map((c) => (
          <div className="desk-check" key={c.view}>
            <span className={c.ready ? 'desk-state live' : 'desk-state'}>
              {c.ready ? '已就绪' : '未就绪'}
            </span>
            <div>
              <strong>{c.label}</strong>
              <div className="muted">
                {'engine' in c && c.engine ? <ModelBadge engine={c.engine} label={c.detail} /> : c.detail}
              </div>
            </div>
            <button type="button" onClick={() => configure(c.view)}>
              {c.ready ? '查看配置' : '前往配置'}
            </button>
          </div>
        ))}
      </div>
    );
  const repairs = !enginesLoading && env.kind === 'checked' ? env.checks.filter((c) => !c.ready) : [];
  return (
    <div className="desk" data-testid="home-workbench">
      {failed
        ? retry
        : repairs.length > 0 && (
            <div className="desk-alert" role="status">
              <span>{repairs.length} 项配置需要修复</span>
              {repairs.map((c) => (
                <button key={c.view} type="button" title={c.detail} onClick={() => configure(c.view)}>
                  {c.label} · 前往修复
                </button>
              ))}
            </div>
          )}
      {typeof navigation === 'object' && (
        <div className="desk-alert" role="alert">
          目标已变更或无法加载
          <button type="button" onClick={() => void open(navigation)}>
            重试
          </button>
          <button
            type="button"
            onClick={() => {
              setNavigation('idle');
              void refresh();
            }}
          >
            刷新列表
          </button>
        </div>
      )}
      <TaskList rows={attention} title="待我处理" onOpen={open} busy={navigation === 'opening'} />
      <TaskList rows={running} title="运行中" onOpen={open} busy={navigation === 'opening'} />
      {!attention.length && !running.length && (
        <section className="desk-empty">
          <BrandSignature />
          <p>当前没有待处理或运行中的任务</p>
          <div className="row">
            <button className="btn-amber-outline" type="button" onClick={() => onLaunch('plan')}>
              新建规划
            </button>
            <button type="button" onClick={() => onLaunch('chat')}>
              新建单聊
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
