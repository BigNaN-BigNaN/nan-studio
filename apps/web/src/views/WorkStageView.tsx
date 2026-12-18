import {
  type AgentCatalogEntry,
  type DecisionChainItem,
  getWorkspaceDisplayName,
  makeStreamId,
  type NodeId,
  type WorkId,
} from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BranchStatusBar } from '../components/branch/BranchStatusBar.js';
import { DiffPanelSection } from '../components/canvas/DiffPanelSection.js';
import { NodeConversationModal } from '../components/canvas/NodeConversationModal.js';
import { MarkdownView } from '../components/conversation/MarkdownView.js';
import { LiteFlowCanvas } from '../components/flows/LiteFlowCanvas.js';
import { InlineTagList, InlineTitleEditor, PinToggleButton } from '../components/tasks/WorkMetaControls.js';
import { useStudio } from '../studio/StudioContext.js';
import {
  buildCaseWorkLinkMap,
  buildUnifiedTaskItems,
  collectUnifiedTags,
} from '../studio/taskSidebarModel.js';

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

const STEP_STATUS_LABELS: Readonly<Record<string, string>> = {
  pending: '待执行',
  queued: '排队中',
  running: '执行中',
  awaiting: '待拍板',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

export function WorkStageView() {
  const {
    client,
    config,
    cases,
    activeCase,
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
  const [convModal, setConvModal] = useState<{
    readonly open: boolean;
    readonly nodeId: string | null;
    readonly initialTab: 'conversation' | 'diff';
  }>({ open: false, nodeId: null, initialTab: 'conversation' });
  const [decisionChain, setDecisionChain] = useState<readonly DecisionChainItem[]>([]);
  const [busy, setBusy] = useState(false);

  const prevWorkIdRef = useRef<WorkId | null>(activeWorkId);
  useEffect(() => {
    if (prevWorkIdRef.current === activeWorkId) return;
    prevWorkIdRef.current = activeWorkId;
    setSelectedNodeId(null);
    setConvModal({ open: false, nodeId: null, initialTab: 'conversation' });
  }, [activeWorkId]);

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

  const extraCaseWorkMap = useMemo(() => buildCaseWorkLinkMap(activeCase), [activeCase]);

  const allTags = useMemo(
    () => collectUnifiedTags(buildUnifiedTaskItems({ cases, works, runs, inbox, leases, extraCaseWorkMap })),
    [cases, works, runs, inbox, leases, extraCaseWorkMap],
  );

  const boundWorkspace = useMemo(() => {
    if (!activeWork || !config) return null;
    const wsId =
      activeWork.workspaceId ?? (Object.keys(activeWork.workspaces)[0] as typeof activeWork.workspaceId);
    return wsId ? (config.workspaces.find((w) => w.id === wsId) ?? null) : null;
  }, [activeWork, config]);

  const workLease = useMemo(() => {
    if (!activeWork) return null;
    return (
      leases.find(
        (l) => l.status !== 'released' && l.owner.kind === 'work' && l.owner.workId === activeWork.id,
      ) ?? null
    );
  }, [leases, activeWork]);

  const parentCaseId = useMemo(() => {
    if (fromCaseId) return fromCaseId;
    if (!activeWork) return null;
    return works.find((w) => w.id === activeWork.id)?.caseId ?? null;
  }, [fromCaseId, activeWork, works]);

  const parentCaseBranch = useMemo(() => {
    if (!parentCaseId) return null;
    const cl = leases.find(
      (l) => l.status !== 'released' && l.owner.kind === 'case' && l.owner.caseId === parentCaseId,
    );
    return cl?.branchName ?? null;
  }, [leases, parentCaseId]);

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

  const openNodeModal = (nodeId: string, initialTab: 'conversation' | 'diff' = 'conversation') => {
    const targetNode = activeWork.plan.nodes.find((n) => n.id === nodeId);
    if (!targetNode || (targetNode.kind !== 'task' && targetNode.kind !== 'gate')) return;
    setSelectedNodeId(nodeId);
    setConvModal({ open: true, nodeId, initialTab });
  };

  const selectedPlanNode = selectedNodeId
    ? (activeWork.plan.nodes.find((n) => n.id === selectedNodeId) ?? null)
    : null;
  const selectedNodeState = selectedPlanNode ? activeWork.nodes[selectedPlanNode.id] : undefined;

  const awaitingGatePlanNode = activeWork.plan.nodes.find(
    (n) => n.kind === 'gate' && activeWork.nodes[n.id]?.status === 'awaiting',
  );
  const completedCount = activeWork.plan.nodes.filter(
    (n) => (n.kind === 'task' || n.kind === 'gate') && activeWork.nodes[n.id]?.status === 'completed',
  ).length;
  const totalStepCount = activeWork.plan.nodes.filter((n) => n.kind === 'task' || n.kind === 'gate').length;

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
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', flex: '1 1 240px', minWidth: 0 }}>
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

        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <div className="ns-seg-bar" role="tablist" aria-label="轻度流视图">
            {(
              [
                ['flow', '流程画布'],
                ['report', '交付报告'],
                ['diff', '分支 Diff'],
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
        </div>
      </header>

      <BranchStatusBar
        lease={workLease}
        workspace={boundWorkspace ?? config?.workspaces[0] ?? null}
        owner={{ kind: 'work', workId: activeWork.id }}
        parentBranch={parentCaseBranch}
        onOpenDiff={() => setSubTab('diff')}
        onBranchChanged={(lid) => {
          if (lid) selectLease(lid);
        }}
      />

      <div className="work-stage-body">
        {subTab === 'flow' && (
          <div className="work-stage-flow-full">
            <div className="work-stage-canvas-col" data-testid="work-dag-canvas">
              <LiteFlowCanvas
                nodes={activeWork.plan.nodes}
                edges={activeWork.plan.edges}
                agents={config?.agents ?? EMPTY_AGENTS}
                workState={activeWork}
                selectedNodeId={selectedNodeId}
                showDoubleClickHint
                onSelectNode={(nid) => setSelectedNodeId(nid)}
                onDoubleClickNode={(nid) => openNodeModal(nid, 'conversation')}
              />
            </div>

            <div className="work-canvas-bar" data-testid="work-canvas-bar">
              {selectedPlanNode ? (
                <>
                  <div className="row" style={{ gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
                    <span className="pill">{selectedPlanNode.kind}</span>
                    <strong>{selectedPlanNode.name}</strong>
                    <span className="pill mono">
                      {STEP_STATUS_LABELS[selectedNodeState?.status ?? 'pending'] ??
                        selectedNodeState?.status ??
                        'pending'}
                    </span>
                    {(selectedPlanNode.kind === 'task' || selectedPlanNode.kind === 'gate') && (
                      <span className="muted" style={{ fontSize: 11.5 }}>
                        双击查看对话
                      </span>
                    )}
                  </div>
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    {selectedPlanNode.kind === 'gate' && selectedNodeState?.status === 'awaiting' && (
                      <>
                        <button
                          type="button"
                          className="btn-amber-solid"
                          data-testid="work-bar-gate-approve-btn"
                          disabled={busy}
                          onClick={() => {
                            setBusy(true);
                            void dispatchResult({
                              type: 'node.approve',
                              workId: activeWork.id as WorkId,
                              nodeId: selectedPlanNode.id as NodeId,
                              attempt: selectedNodeState.attempt,
                              comment: '在轻度流画布中批准',
                            })
                              .then(() => loadDecisionChain())
                              .finally(() => setBusy(false));
                          }}
                        >
                          批准通过
                        </button>
                        <button
                          type="button"
                          className="danger"
                          disabled={busy}
                          onClick={() => openNodeModal(selectedPlanNode.id, 'conversation')}
                        >
                          打回重做…
                        </button>
                      </>
                    )}
                    {(selectedNodeState?.status === 'failed' ||
                      selectedNodeState?.status === 'cancelled') && (
                      <button
                        type="button"
                        className="btn-amber-outline"
                        disabled={busy}
                        onClick={() => {
                          setBusy(true);
                          void dispatchResult({
                            type: 'node.retry',
                            workId: activeWork.id as WorkId,
                            nodeId: selectedPlanNode.id as NodeId,
                            attempt: selectedNodeState.attempt,
                          }).finally(() => setBusy(false));
                        }}
                      >
                        重试此步
                      </button>
                    )}
                    {(selectedPlanNode.kind === 'task' || selectedPlanNode.kind === 'gate') && (
                      <button
                        type="button"
                        className="btn-amber-outline"
                        data-testid="work-open-node-conv-btn"
                        onClick={() => openNodeModal(selectedPlanNode.id, 'conversation')}
                      >
                        打开节点对话
                      </button>
                    )}
                    {workLease && (
                      <button type="button" onClick={() => setSubTab('diff')}>
                        查看分支 Diff
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div className="row muted mono" style={{ fontSize: 12, gap: 8, flexWrap: 'wrap' }}>
                    <span>
                      步骤进度 {completedCount}/{totalStepCount} · 单击选中节点 ·
                      双击任务/门禁节点查看对话与审批
                    </span>
                  </div>
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    {awaitingGatePlanNode && (
                      <button
                        type="button"
                        className="btn-amber-solid"
                        data-testid="work-bar-open-awaiting-gate-btn"
                        onClick={() => openNodeModal(awaitingGatePlanNode.id, 'conversation')}
                      >
                        处理待审批门禁 ({awaitingGatePlanNode.name})
                      </button>
                    )}
                    {workLease && (
                      <button type="button" className="btn-amber-outline" onClick={() => setSubTab('diff')}>
                        查看分支 Diff
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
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
              parentBranch={parentCaseBranch}
              decisionChain={decisionChain}
              onDecisionMade={() => void loadDecisionChain()}
              onLeaseMounted={(lid) => selectLease(lid)}
            />
          </div>
        )}
      </div>

      <NodeConversationModal
        open={convModal.open}
        title={activeWork.title}
        subtitle={`${activeWork.id} · ${WORK_STATUS_LABELS[activeWork.status] ?? activeWork.status}`}
        work={activeWork}
        initialWorkNodeId={convModal.nodeId}
        lease={workLease}
        defaultMountWorkspace={boundWorkspace ?? config?.workspaces[0] ?? null}
        parentBranch={parentCaseBranch}
        decisionChain={decisionChain}
        initialTab={convModal.initialTab}
        onDecisionMade={() => void loadDecisionChain()}
        onLeaseMounted={(lid) => selectLease(lid)}
        onClose={() => setConvModal({ open: false, nodeId: null, initialTab: 'conversation' })}
      />
    </div>
  );
}
