import {
  type AgentCatalogEntry,
  type DecisionChainItem,
  getWorkspaceDisplayName,
  makeStreamId,
  type WorkId,
} from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { DiffPanelSection } from '../components/canvas/DiffPanelSection.js';
import { MarkdownView } from '../components/conversation/MarkdownView.js';
import { LiteFlowCanvas } from '../components/flows/LiteFlowCanvas.js';
import { WorkNodeInspector } from '../components/flows/WorkNodeInspector.js';
import { InlineTagList, InlineTitleEditor, PinToggleButton } from '../components/tasks/WorkMetaControls.js';
import { useStudio } from '../studio/StudioContext.js';
import { buildUnifiedTaskItems, collectUnifiedTags } from '../studio/taskSidebarModel.js';

type WorkSubTab = 'flow' | 'report' | 'diff';
const EMPTY_AGENTS: readonly AgentCatalogEntry[] = [];

const WORK_STATUS_LABELS: Readonly<Record<string, string>> = {
  draft: '草稿',
  running: '执行中',
  awaiting_approval: '待拍板',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

export function WorkStageView() {
  const {
    client,
    config,
    cases,
    works,
    runs,
    leases,
    inbox,
    activeWork,
    activeWorkId,
    fromCaseId,
    openCase,
    selectLease,
    dispatchResult,
    refresh,
  } = useStudio();

  const [subTab, setSubTab] = useState<WorkSubTab>('flow');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [decisionChain, setDecisionChain] = useState<readonly DecisionChainItem[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!activeWorkId) return;
    return client.subscribe(makeStreamId('work', activeWorkId), { afterSeq: 0 }, () => {
      void refresh();
    });
  }, [client, activeWorkId, refresh]);

  const loadDecisionChain = useCallback(async () => {
    if (!activeWorkId) {
      setDecisionChain([]);
      return;
    }
    const r = await client.getDecisionChain(activeWorkId);
    if (r.ok) setDecisionChain(r.value);
  }, [client, activeWorkId]);

  useEffect(() => {
    void loadDecisionChain();
  }, [loadDecisionChain]);

  const allTags = useMemo(
    () => collectUnifiedTags(buildUnifiedTaskItems({ cases, works, runs, inbox, leases })),
    [cases, works, runs, inbox, leases],
  );

  const boundWorkspace = useMemo(() => {
    if (!activeWork || !config) return null;
    const wsId =
      activeWork.workspaceId ?? (Object.keys(activeWork.workspaces)[0] as typeof activeWork.workspaceId);
    return wsId ? (config.workspaces.find((w) => w.id === wsId) ?? null) : null;
  }, [activeWork, config]);

  const workLease = useMemo(() => {
    if (!activeWork) return null;
    return leases.find((l) => l.owner.kind === 'work' && l.owner.workId === activeWork.id) ?? null;
  }, [leases, activeWork]);

  if (!activeWork) {
    return (
      <div className="empty-state-box" style={{ margin: 'auto' }} data-testid="work-stage-empty">
        <strong>正在加载轻度流…</strong>
      </div>
    );
  }

  const updateMeta = async (patch: {
    readonly title?: string;
    readonly pinned?: boolean;
    readonly tags?: readonly string[];
  }) => {
    const res = await dispatchResult({
      type: 'work.update_meta',
      workId: activeWork.id as WorkId,
      ...patch,
    });
    if (!res.ok) throw new Error(res.error.message);
  };

  const handleStart = async () => {
    setBusy(true);
    try {
      await dispatchResult({ type: 'work.start', workId: activeWork.id as WorkId });
    } finally {
      setBusy(false);
    }
  };

  const handleCancel = async () => {
    setBusy(true);
    try {
      await dispatchResult({
        type: 'work.cancel',
        workId: activeWork.id as WorkId,
        reason: '用户从轻度流画布取消',
      });
    } finally {
      setBusy(false);
    }
  };

  const reportBlocks = activeWork.plan.nodes
    .filter((n) => n.kind === 'task' || n.kind === 'gate')
    .map((n) => {
      const ns = activeWork.nodes[n.id];
      const summary = ns?.status === 'completed' ? ns.output?.summary : undefined;
      const errMsg = ns?.status === 'failed' ? `${ns.error.code}: ${ns.error.message}` : undefined;
      return { node: n, state: ns, summary, errMsg };
    });

  return (
    <div className="work-stage-shell" data-testid="work-stage-view">
      <header className="stage-header-bar">
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', flex: 1, minWidth: 0 }}>
          {fromCaseId && (
            <button
              type="button"
              className="btn-amber-outline"
              data-testid="work-back-to-case-btn"
              onClick={() => openCase(fromCaseId)}
            >
              ← 返回所属规划图
            </button>
          )}
          <span className="pill accent">轻度流</span>
          <InlineTitleEditor
            title={activeWork.title}
            onSave={(nextTitle) => updateMeta({ title: nextTitle })}
            testIdPrefix="stage-work-title"
          />
          <PinToggleButton
            size="md"
            pinned={Boolean(activeWork.pinned)}
            testId="stage-work-pin-btn"
            onToggle={() => void updateMeta({ pinned: !activeWork.pinned })}
          />
          <InlineTagList
            tags={activeWork.tags ?? []}
            maxVisible={4}
            allTags={allTags}
            onChangeTags={(nextTags) => updateMeta({ tags: nextTags })}
            testId="stage-work-tags"
          />
          {boundWorkspace && (
            <span className="pill" title={boundWorkspace.rootPath}>
              {getWorkspaceDisplayName(boundWorkspace)}
            </span>
          )}
          <span
            className={`pill ${
              activeWork.status === 'awaiting_approval'
                ? 'gate'
                : activeWork.status === 'completed'
                  ? 'green'
                  : activeWork.status === 'failed'
                    ? 'red'
                    : 'accent'
            }`}
          >
            {WORK_STATUS_LABELS[activeWork.status] ?? activeWork.status}
          </span>
        </div>

        <div className="row" style={{ gap: 6 }}>
          <div className="ns-seg-bar" role="tablist" aria-label="轻度流视图">
            {(
              [
                ['flow', '流程画布'],
                ['report', '交付报告'],
                ['diff', '代码 Diff'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={subTab === k}
                data-testid={`work-tab-${k}`}
                className={`ns-seg-btn ${subTab === k ? 'active' : ''}`}
                onClick={() => setSubTab(k)}
              >
                {lbl}
              </button>
            ))}
          </div>

          {activeWork.status === 'draft' && (
            <button
              type="button"
              className="btn-amber-solid"
              disabled={busy}
              data-testid="stage-work-start-btn"
              onClick={() => void handleStart()}
            >
              启动流程
            </button>
          )}
          {(activeWork.status === 'running' || activeWork.status === 'awaiting_approval') && (
            <button type="button" className="danger" disabled={busy} onClick={() => void handleCancel()}>
              中止
            </button>
          )}
          {subTab === 'flow' && (
            <button
              type="button"
              data-testid="work-toggle-drawer-btn"
              onClick={() => setDrawerOpen((v) => !v)}
            >
              {drawerOpen ? '收起详情' : '展开详情'}
            </button>
          )}
        </div>
      </header>

      <div className="work-stage-body">
        {subTab === 'flow' && (
          <div className="work-stage-flow-split">
            <div className="work-stage-canvas-col" data-testid="work-dag-canvas">
              <LiteFlowCanvas
                nodes={activeWork.plan.nodes}
                edges={activeWork.plan.edges}
                agents={config?.agents ?? EMPTY_AGENTS}
                workState={activeWork}
                selectedNodeId={selectedNodeId}
                onSelectNode={(nid) => {
                  setSelectedNodeId(nid);
                  if (nid) setDrawerOpen(true);
                }}
              />
            </div>

            {drawerOpen && (
              <aside className="work-stage-drawer" data-testid="work-stage-drawer">
                <WorkNodeInspector
                  work={activeWork}
                  selectedNodeId={selectedNodeId}
                  onDecisionMade={() => void loadDecisionChain()}
                />
                <DiffPanelSection
                  work={activeWork}
                  lease={workLease}
                  defaultMountWorkspace={boundWorkspace ?? config?.workspaces[0] ?? null}
                  decisionChain={decisionChain}
                  onDecisionMade={() => void loadDecisionChain()}
                  onLeaseMounted={(lid) => selectLease(lid)}
                />
              </aside>
            )}
          </div>
        )}

        {subTab === 'report' && (
          <div className="work-stage-scroll-pane col" style={{ gap: 12 }} data-testid="work-report-pane">
            <div className="card col" style={{ gap: 6 }}>
              <span className="section-title">目标</span>
              <div>{activeWork.goal}</div>
            </div>
            {reportBlocks.map(({ node, state, summary, errMsg }) => (
              <div key={node.id} className="card col" style={{ gap: 6 }}>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <strong>{node.name}</strong>
                  <span className="pill mono">{state?.status ?? 'pending'}</span>
                </div>
                {summary ? (
                  <MarkdownView text={summary} />
                ) : errMsg ? (
                  <div className="notice-banner error">{errMsg}</div>
                ) : (
                  <div className="muted">暂无输出摘要</div>
                )}
              </div>
            ))}
          </div>
        )}

        {subTab === 'diff' && (
          <div className="work-stage-scroll-pane" data-testid="work-diff-pane">
            <DiffPanelSection
              work={activeWork}
              lease={workLease}
              defaultMountWorkspace={boundWorkspace ?? config?.workspaces[0] ?? null}
              decisionChain={decisionChain}
              onDecisionMade={() => void loadDecisionChain()}
              onLeaseMounted={(lid) => selectLease(lid)}
            />
          </div>
        )}
      </div>
    </div>
  );
}
