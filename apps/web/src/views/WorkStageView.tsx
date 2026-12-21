import {
  type AgentCatalogEntry,
  computeWorkStepProgress,
  type DecisionChainItem,
  getWorkspaceDisplayName,
  makeStreamId,
  type NodeId,
  parseStageContractMarkdown,
  type WorkId,
} from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BranchStatusBar } from '../components/branch/BranchStatusBar.js';
import { DiffPanelSection } from '../components/canvas/DiffPanelSection.js';
import { findNextStepName } from '../components/canvas/gateReviewModel.js';
import { NodeConversationModal } from '../components/canvas/NodeConversationModal.js';
import { UsageMetricPill } from '../components/common/UsageMetricPill.js';
import { MarkdownView } from '../components/conversation/MarkdownView.js';
import { LiteFlowCanvas } from '../components/flows/LiteFlowCanvas.js';
import { InlineTagList, InlineTitleEditor, PinToggleButton } from '../components/tasks/WorkMetaControls.js';
import { useStudio } from '../studio/StudioContext.js';
import {
  buildPlanWorkLinkMap,
  buildUnifiedTaskItems,
  collectUnifiedTags,
} from '../studio/taskSidebarModel.js';

type WorkSubTab = 'flow' | 'report' | 'diff' | 'contracts';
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
    plans,
    activePlan,
    works,
    runs,
    leases,
    inbox,
    activeWork,
    activeWorkId,
    fromPlanId,
    openPlan,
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
    readonly initialShowRejectPanel?: boolean;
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

  const extraPlanWorkMap = useMemo(() => buildPlanWorkLinkMap(activePlan), [activePlan]);

  const allTags = useMemo(
    () => collectUnifiedTags(buildUnifiedTaskItems({ plans, works, runs, inbox, leases, extraPlanWorkMap })),
    [plans, works, runs, inbox, leases, extraPlanWorkMap],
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

  const parentPlanId = useMemo(() => {
    if (fromPlanId) return fromPlanId;
    if (!activeWork) return null;
    return works.find((w) => w.id === activeWork.id)?.planId ?? null;
  }, [fromPlanId, activeWork, works]);

  const stageContracts = useMemo(() => {
    const assets = config?.assets ?? [];
    const parsed: {
      readonly id: string;
      readonly contract: NonNullable<ReturnType<typeof parseStageContractMarkdown>>['contract'];
      readonly body: string;
    }[] = [];
    for (const entry of assets) {
      if (entry.kind !== 'prompts' || !entry.id.startsWith('stage-')) continue;
      const raw = entry.rawContent ?? entry.content;
      if (!raw) continue;
      const res = parseStageContractMarkdown(raw);
      if (res) parsed.push({ id: entry.id, contract: res.contract, body: res.body });
    }
    return parsed;
  }, [config?.assets]);

  const firstUpstreamTaskNode = useMemo(() => {
    if (!activeWork) return null;
    const tasks = activeWork.plan.nodes.filter((n) => n.kind === 'task');
    return tasks.find((n) => /策划|规划|方案|spec|plan/i.test(n.name ?? n.id)) ?? tasks[0] ?? null;
  }, [activeWork]);
  const parentPlanBranch = useMemo(() => {
    if (!parentPlanId) return null;
    const cl = leases.find(
      (l) => l.status !== 'released' && l.owner.kind === 'plan' && l.owner.planId === parentPlanId,
    );
    return cl?.branchName ?? null;
  }, [leases, parentPlanId]);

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

  const openNodeModal = (
    nodeId: string,
    initialTab: 'conversation' | 'diff' = 'conversation',
    initialShowRejectPanel = false,
  ) => {
    const targetNode = activeWork.plan.nodes.find((n) => n.id === nodeId);
    if (!targetNode || (targetNode.kind !== 'task' && targetNode.kind !== 'gate')) return;
    setSelectedNodeId(nodeId);
    setConvModal({ open: true, nodeId, initialTab, initialShowRejectPanel });
  };

  const selectedPlanNode = selectedNodeId
    ? (activeWork.plan.nodes.find((n) => n.id === selectedNodeId) ?? null)
    : null;
  const selectedNodeState = selectedPlanNode ? activeWork.nodes[selectedPlanNode.id] : undefined;

  const awaitingGatePlanNode = activeWork.plan.nodes.find(
    (n) => n.kind === 'gate' && activeWork.nodes[n.id]?.status === 'awaiting',
  );
  const awaitingGateNodeState = awaitingGatePlanNode ? activeWork.nodes[awaitingGatePlanNode.id] : undefined;
  const awaitingGateNextStep = awaitingGatePlanNode
    ? findNextStepName(activeWork, awaitingGatePlanNode.id)
    : null;
  const stepProgress = computeWorkStepProgress(activeWork);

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
          {fromPlanId && (
            <button
              type="button"
              className="btn-amber-outline"
              data-testid="work-back-to-plan-btn"
              onClick={() => openPlan(fromPlanId)}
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
          {(() => {
            const workSummary = works.find((w) => w.id === activeWork.id);
            return (
              <UsageMetricPill
                usage={workSummary?.usage}
                activeDurationMs={workSummary?.activeDurationMs}
                timing={activeWork.timing ?? workSummary?.timing}
                testId="stage-work-usage"
              />
            );
          })()}
        </div>

        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <div className="ns-seg-bar" role="tablist" aria-label="轻度流视图">
            {(
              [
                ['flow', '流程画布'],
                ['report', '共享黑板'],
                ['diff', '分支 Diff'],
                ['contracts', '阶段契约'],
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
        parentBranch={parentPlanBranch}
        onOpenDiff={() => setSubTab('diff')}
        onBranchChanged={(lid) => {
          if (lid) selectLease(lid);
        }}
      />

      <div className="work-stage-body">
        {subTab === 'flow' && (
          <div className="work-stage-flow-full">
            {awaitingGatePlanNode && awaitingGateNodeState?.status === 'awaiting' && (
              <section className="work-gate-banner" data-testid="work-top-gate-banner">
                <div className="work-gate-banner-main">
                  <span className="work-gate-banner-dot" aria-hidden="true" />
                  <strong className="work-gate-banner-title">待确认 · {awaitingGatePlanNode.name}</strong>
                  <span className="work-gate-banner-hint">
                    {awaitingGateNextStep
                      ? `确认后继续「${awaitingGateNextStep}」`
                      : '审阅产出后决定批准通过或打回重做'}
                  </span>
                </div>
                <div className="work-gate-banner-actions">
                  <button
                    type="button"
                    data-testid="work-gate-banner-inspect-btn"
                    onClick={() => openNodeModal(awaitingGatePlanNode.id, 'conversation', false)}
                  >
                    查看产出
                  </button>
                  {workLease && (
                    <button type="button" onClick={() => setSubTab('diff')}>
                      查看代码变更
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="work-gate-banner-reject-btn"
                    onClick={() => openNodeModal(awaitingGatePlanNode.id, 'conversation', true)}
                  >
                    打回开发 / 选人重议
                  </button>
                  {firstUpstreamTaskNode && (
                    <button
                      type="button"
                      data-testid="work-gate-banner-pull-planner-btn"
                      title={`直接查看或回跳到前置节点「${firstUpstreamTaskNode.name ?? firstUpstreamTaskNode.id}」继续沟通修订`}
                      onClick={() => openNodeModal(firstUpstreamTaskNode.id, 'conversation', false)}
                    >
                      拉回「{firstUpstreamTaskNode.name ?? firstUpstreamTaskNode.id}」
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-amber-solid"
                    data-testid="work-gate-banner-approve-btn"
                    disabled={busy}
                    onClick={() => {
                      setBusy(true);
                      void dispatchResult({
                        type: 'node.approve',
                        workId: activeWork.id as WorkId,
                        nodeId: awaitingGatePlanNode.id as NodeId,
                        attempt: awaitingGateNodeState.attempt,
                        comment: '在流程顶栏门禁条中批准',
                      })
                        .then(() => loadDecisionChain())
                        .finally(() => setBusy(false));
                    }}
                  >
                    {busy ? '提交中…' : '批准通过'}
                  </button>
                </div>
              </section>
            )}

            <div className="work-stage-canvas-col" data-testid="work-dag-canvas">
              <LiteFlowCanvas
                nodes={activeWork.plan.nodes}
                edges={activeWork.plan.edges}
                agents={config?.agents ?? EMPTY_AGENTS}
                workState={activeWork}
                selectedNodeId={selectedNodeId}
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
                          onClick={() => openNodeModal(selectedPlanNode.id, 'conversation', true)}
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
                    <span>步骤进度 {stepProgress.text}</span>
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
              parentBranch={parentPlanBranch}
              decisionChain={decisionChain}
              onDecisionMade={() => void loadDecisionChain()}
              onLeaseMounted={(lid) => selectLease(lid)}
            />
          </div>
        )}

        {subTab === 'contracts' && (
          <div className="work-stage-scroll-pane col" style={{ gap: 12 }} data-testid="work-contracts-pane">
            <div className="card col" style={{ gap: 6 }}>
              <span className="section-title">OFS 阶段契约与决策动作协议</span>
              <div className="muted" style={{ fontSize: 12.5 }}>
                以下内置/工作区阶段契约定义各阶段的协作模式（cowork 互动拉扯 / auto
                黑盒执行）、输入输出黑板键及流转判定规则（to / when）。
              </div>
            </div>
            {stageContracts.length === 0 ? (
              <div className="card muted">当前配置快照未加载到 stage-* 契约资产。</div>
            ) : (
              stageContracts.map(({ id, contract, body }) => (
                <div key={id} className="card col" style={{ gap: 8 }}>
                  <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                    <strong>{contract.name}</strong>
                    <div className="row" style={{ gap: 6 }}>
                      <span className={`pill mono ${contract.mode === 'cowork' ? 'accent' : 'green'}`}>
                        mode: {contract.mode}
                      </span>
                      <span className="pill mono">{contract.stage}</span>
                    </div>
                  </div>
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
                    <span className="muted">输入：{contract.inputs.join(', ') || '无'}</span>
                    <span className="muted">输出：{contract.outputs.join(', ') || '无'}</span>
                  </div>
                  {contract.to.length > 0 && (
                    <div className="col" style={{ gap: 4, fontSize: 12 }}>
                      {contract.to.map((rule) => (
                        <div key={`${id}-${rule.stage}`} className="row" style={{ gap: 6 }}>
                          <span className="pill mono">→ {rule.stage}</span>
                          <span className="muted">{rule.when}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  <MarkdownView text={body} />
                </div>
              ))
            )}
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
        parentBranch={parentPlanBranch}
        decisionChain={decisionChain}
        initialTab={convModal.initialTab}
        {...(convModal.initialShowRejectPanel ? { initialShowRejectPanel: true } : {})}
        onDecisionMade={() => void loadDecisionChain()}
        onLeaseMounted={(lid) => selectLease(lid)}
        onClose={() => setConvModal({ open: false, nodeId: null, initialTab: 'conversation' })}
      />
    </div>
  );
}
