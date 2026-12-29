import {
  type AgentCatalogEntry,
  type DecisionChainItem,
  getWorkspaceDisplayName,
  makeStreamId,
  type WorkId,
} from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BranchStatusBar } from '../../components/branch/BranchStatusBar.js';
import { NodeConversationModal } from '../../components/canvas/nodes/NodeConversationModal.js';
import { UsageMetricPill } from '../../components/common/UsageMetricPill.js';
import {
  InlineTagList,
  InlineTitleEditor,
  PinToggleButton,
} from '../../components/tasks/WorkMetaControls.js';
import { StageAppendModal, type StageAppendPrefill } from '../../components/work/StageAppendModal.js';
import { type BlackboardTab, WorkBlackboardPane } from '../../components/work/WorkBlackboardPane.js';
import { WorkPhaseTimeline } from '../../components/work/WorkPhaseTimeline.js';
import { WorkStageInteractionPane } from '../../components/work/WorkStageInteractionPane.js';
import {
  buildWorkTimelineItems,
  extractStageContracts,
  pickDefaultSelectedNodeId,
} from '../../components/work/workWorkbenchModel.js';
import { useStudio } from '../../studio/StudioContext.js';
import {
  buildPlanWorkLinkMap,
  buildUnifiedTaskItems,
  collectUnifiedTags,
  WORK_STATUS_LABELS,
} from '../../studio/taskSidebarModel.js';
import './workStageWorkbench.css';

const EMPTY_AGENTS: readonly AgentCatalogEntry[] = [];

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
    homeFocus,
    consumeHomeFocus,
  } = useStudio();

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [conflictRun, setConflictRun] = useState<Extract<typeof homeFocus, { kind: 'work' }> | null>(null);
  const [bbTab, setBbTab] = useState<BlackboardTab>('blackboard');
  const [mobilePane, setMobilePane] = useState<'left' | 'right'>('right');
  const [appendModal, setAppendModal] = useState<{
    readonly open: boolean;
    readonly prefill: StageAppendPrefill | null;
  }>({ open: false, prefill: null });
  const [decisionChain, setDecisionChain] = useState<readonly DecisionChainItem[]>([]);
  const [busy, setBusy] = useState(false);

  const prevWorkIdRef = useRef<WorkId | null>(activeWorkId);
  useEffect(() => {
    if (prevWorkIdRef.current === activeWorkId) return;
    prevWorkIdRef.current = activeWorkId;
    setSelectedNodeId(null);
    setConflictRun(null);
    setBbTab('blackboard');
    setAppendModal({ open: false, prefill: null });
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

  const parentPlanBranch = useMemo(() => {
    if (!parentPlanId) return null;
    const cl = leases.find(
      (l) => l.status !== 'released' && l.owner.kind === 'plan' && l.owner.planId === parentPlanId,
    );
    return cl?.branchName ?? null;
  }, [leases, parentPlanId]);

  const stageContracts = useMemo(() => extractStageContracts(config?.assets), [config?.assets]);

  const timelineItems = useMemo(() => (activeWork ? buildWorkTimelineItems(activeWork) : []), [activeWork]);

  useEffect(() => {
    if (homeFocus?.kind !== 'work' || homeFocus.workId !== activeWork?.id) return;
    const item = homeFocus.item;
    if (homeFocus.leaseId && homeFocus.runId) setConflictRun(homeFocus);
    if (item?.kind === 'gate') setSelectedNodeId(item.nodeId);
    if (item?.kind === 'permission' && !homeFocus.leaseId) {
      const node = Object.values(activeWork.nodes).find((n) => 'runId' in n && n.runId === item.runId);
      if (node) setSelectedNodeId(node.id);
    }
    setMobilePane('right');
    consumeHomeFocus();
  }, [activeWork, homeFocus, consumeHomeFocus]);
  const effectiveSelectedNodeId = useMemo(() => {
    if (selectedNodeId && timelineItems.some((i) => i.nodeId === selectedNodeId)) {
      return selectedNodeId;
    }
    return pickDefaultSelectedNodeId(timelineItems);
  }, [selectedNodeId, timelineItems]);

  if (!activeWork) {
    return (
      <div className="empty-state-box" style={{ margin: 'auto' }} data-testid="work-stage-empty">
        <strong>正在加载子规划…</strong>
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
        reason: '用户从子规划作战台取消',
      });
    } finally {
      setBusy(false);
    }
  };

  const selectedPlanNode = effectiveSelectedNodeId
    ? (activeWork.plan.nodes.find((n) => n.id === effectiveSelectedNodeId) ?? null)
    : null;
  const selectedNodeState = selectedPlanNode ? activeWork.nodes[selectedPlanNode.id] : undefined;
  const awaitingGateNode =
    activeWork.plan.nodes.find((n) => n.kind === 'gate' && activeWork.nodes[n.id]?.status === 'awaiting') ??
    null;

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
              返回所属规划图
            </button>
          )}
          <span className="pill accent">子规划</span>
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
            {WORK_STATUS_LABELS[activeWork.status] ?? '未知状态'}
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

      {conflictRun?.workId === activeWork.id && conflictRun.runId && (
        <NodeConversationModal
          open
          title="解决分支冲突"
          directRunId={conflictRun.runId}
          lease={leases.find((l) => l.id === conflictRun.leaseId) ?? null}
          onClose={() => setConflictRun(null)}
        />
      )}
      <BranchStatusBar
        lease={workLease}
        workspace={boundWorkspace ?? config?.workspaces[0] ?? null}
        owner={{ kind: 'work', workId: activeWork.id }}
        parentBranch={parentPlanBranch}
        onOpenDiff={() => {
          setBbTab('diff');
          setMobilePane('left');
        }}
        onBranchChanged={(lid) => {
          if (lid) selectLease(lid);
        }}
      />

      <WorkPhaseTimeline
        items={timelineItems}
        selectedNodeId={effectiveSelectedNodeId}
        disabled={busy}
        onSelectNode={(nid) => {
          setSelectedNodeId(nid);
          setMobilePane('right');
        }}
        onOpenAppendStage={() => setAppendModal({ open: true, prefill: null })}
      />

      <div className="work-mobile-pane-switch">
        <div className="ns-seg-bar" style={{ width: '100%' }} role="tablist" aria-label="移动端视图切换">
          <button
            type="button"
            role="tab"
            style={{ flex: 1 }}
            aria-selected={mobilePane === 'left'}
            className={`ns-seg-btn ${mobilePane === 'left' ? 'active' : ''}`}
            onClick={() => setMobilePane('left')}
          >
            共享黑板与 Diff
          </button>
          <button
            type="button"
            role="tab"
            style={{ flex: 1 }}
            aria-selected={mobilePane === 'right'}
            className={`ns-seg-btn ${mobilePane === 'right' ? 'active' : ''}`}
            onClick={() => setMobilePane('right')}
          >
            当前阶段交互
          </button>
        </div>
      </div>

      <div className="work-workbench-body" data-mobile-pane={mobilePane}>
        <WorkBlackboardPane
          work={activeWork}
          activeTab={bbTab}
          onChangeTab={setBbTab}
          lease={workLease}
          boundWorkspace={boundWorkspace ?? config?.workspaces[0] ?? null}
          parentPlanBranch={parentPlanBranch}
          decisionChain={decisionChain}
          stageContracts={stageContracts}
          selectedNode={selectedPlanNode}
          agents={config?.agents ?? EMPTY_AGENTS}
          onSelectNode={(nid) => {
            setSelectedNodeId(nid);
            setMobilePane('right');
          }}
          onDecisionMade={() => void loadDecisionChain()}
          onLeaseMounted={(lid) => selectLease(lid)}
        />

        <WorkStageInteractionPane
          work={activeWork}
          selectedNode={selectedPlanNode}
          selectedNodeState={selectedNodeState}
          lease={workLease}
          onSelectNode={(nid) => setSelectedNodeId(nid)}
          onDecisionMade={() => void loadDecisionChain()}
          onOpenDiffTab={() => {
            setBbTab('diff');
            setMobilePane('left');
          }}
          onOpenAppendModal={(prefill) => setAppendModal({ open: true, prefill })}
        />
      </div>

      <StageAppendModal
        open={appendModal.open}
        work={activeWork}
        agents={config?.agents ?? EMPTY_AGENTS}
        awaitingGateNode={awaitingGateNode}
        prefill={appendModal.prefill}
        onAppended={(newNodeId) => {
          setSelectedNodeId(newNodeId);
          setMobilePane('right');
        }}
        onClose={() => setAppendModal({ open: false, prefill: null })}
      />
    </div>
  );
}
