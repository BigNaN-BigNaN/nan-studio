import type {
  AgentCatalogEntry,
  DecisionChainItem,
  FlowNode,
  JsonValue,
  LeaseId,
  LeaseSummary,
  NodeId,
  WorkState,
  WorkspaceConfig,
} from '@nan-studio/protocol';
import { useMemo } from 'react';
import { DiffPanelSection } from '../canvas/DiffPanelSection.js';
import { MarkdownView } from '../conversation/MarkdownView.js';
import { LiteFlowCanvas } from '../flows/LiteFlowCanvas.js';
import {
  buildBlackboardViewModel,
  matchStageContract,
  type ParsedStageContractEntry,
  STAGE_MODE_LABELS,
  STEP_STATUS_LABELS,
} from './workWorkbenchModel.js';

export type BlackboardTab = 'blackboard' | 'diff' | 'contracts' | 'flow';

export interface WorkBlackboardPaneProps {
  readonly work: WorkState;
  readonly activeTab: BlackboardTab;
  readonly onChangeTab: (tab: BlackboardTab) => void;
  readonly lease: LeaseSummary | null;
  readonly boundWorkspace: WorkspaceConfig | null;
  readonly parentPlanBranch: string | null;
  readonly decisionChain: readonly DecisionChainItem[];
  readonly stageContracts: readonly ParsedStageContractEntry[];
  readonly selectedNode: FlowNode | null;
  readonly agents: readonly AgentCatalogEntry[];
  readonly onSelectNode: (nodeId: NodeId) => void;
  readonly onDecisionMade: () => void;
  readonly onLeaseMounted: (leaseId: LeaseId) => void;
}

function formatJsonValue(value: JsonValue): string {
  if (typeof value === 'string') return value;
  return JSON.stringify(value, null, 2);
}

export function WorkBlackboardPane({
  work,
  activeTab,
  onChangeTab,
  lease,
  boundWorkspace,
  parentPlanBranch,
  decisionChain,
  stageContracts,
  selectedNode,
  agents,
  onSelectNode,
  onDecisionMade,
  onLeaseMounted,
}: WorkBlackboardPaneProps) {
  const bb = useMemo(() => buildBlackboardViewModel(work), [work]);
  const matchedContract = useMemo(
    () => matchStageContract(selectedNode, stageContracts),
    [selectedNode, stageContracts],
  );

  return (
    <section className="work-pane work-pane-left" aria-label="共享黑板" data-testid="work-blackboard-pane">
      <div className="work-pane-bar">
        <span className="work-pane-title">共享黑板</span>
        <div className="ns-seg-bar work-pane-tabs" role="tablist" aria-label="共享黑板视图">
          {(
            [
              ['blackboard', '黑板与方案'],
              ['diff', 'Diff 与门禁'],
              ['contracts', '阶段契约'],
              ['flow', '流程图'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={activeTab === key}
              data-testid={`work-bb-tab-${key}`}
              className={`ns-seg-btn ${activeTab === key ? 'active' : ''}`}
              onClick={() => onChangeTab(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="work-pane-scroll">
        {activeTab === 'blackboard' && (
          <div className="col" style={{ gap: 12 }} data-testid="work-bb-content">
            <div className="work-bb-card col" style={{ gap: 6 }}>
              <div className="work-bb-card-head">
                <strong>任务目标与原始输入</strong>
                <span className="pill">真源</span>
              </div>
              <div className="work-bb-goal">{bb.goal || '暂无目标描述'}</div>
              {bb.inputEntries.length > 0 && (
                <div className="work-bb-input-list">
                  {bb.inputEntries.map(({ key, value }) => (
                    <div key={key} className="work-bb-input-row">
                      <span className="pill mono">{key}</span>
                      <span className="work-bb-input-val">{formatJsonValue(value)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="work-bb-card col" style={{ gap: 8 }}>
              <div className="work-bb-card-head">
                <strong>版本化黑板产出 ({bb.activeWrites.length})</strong>
                {bb.lockedSeq !== undefined && (
                  <span className="pill green">已定稿锁定 ≤ #{bb.lockedSeq}</span>
                )}
              </div>
              {bb.activeWrites.length === 0 ? (
                <div className="muted" style={{ fontSize: 12.5 }}>
                  暂无黑板写入记录，阶段执行或协作定稿后将同步展示在此。
                </div>
              ) : (
                <div className="col" style={{ gap: 8 }}>
                  {bb.activeWrites.map(({ write, version, isLocked }) => {
                    const author =
                      write.by === 'human' ? '人工修订' : `${write.by.nodeId} · 第${write.by.attempt}轮`;
                    const text =
                      typeof write.value === 'string' ? write.value : JSON.stringify(write.value, null, 2);
                    return (
                      <div key={`${write.seq}-${write.name}`} className="work-bb-write-item">
                        <div className="work-bb-write-meta">
                          <span className="pill accent mono">v{version}</span>
                          <strong className="mono" style={{ fontSize: 12 }}>
                            {write.name}
                          </strong>
                          <span className="muted" style={{ fontSize: 11.5 }}>
                            {author}
                          </span>
                          {isLocked && <span className="pill green">已定稿</span>}
                        </div>
                        {typeof write.value === 'string' ? (
                          <MarkdownView text={text} />
                        ) : (
                          <pre className="work-bb-json">{text}</pre>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              {bb.voidedWrites.length > 0 && (
                <details className="work-bb-voided">
                  <summary className="muted" style={{ fontSize: 12, cursor: 'pointer' }}>
                    已作废历史版本 ({bb.voidedWrites.length})
                  </summary>
                  <div className="col" style={{ gap: 6, marginTop: 6 }}>
                    {bb.voidedWrites.map((w) => (
                      <div key={`void-${w.seq}-${w.name}`} className="muted mono" style={{ fontSize: 11.5 }}>
                        #{w.seq} {w.name}（已作废）
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </div>

            <div className="work-bb-card col" style={{ gap: 8 }}>
              <div className="work-bb-card-head">
                <strong>阶段产出摘要</strong>
              </div>
              {bb.nodeOutputs.map(({ node, state, summary, errMsg }) => (
                <div key={node.id} className="work-bb-node-summary">
                  <div className="work-bb-card-head">
                    <button type="button" className="work-bb-node-link" onClick={() => onSelectNode(node.id)}>
                      {node.name}
                    </button>
                    <span className="pill mono">
                      {STEP_STATUS_LABELS[state?.status ?? 'pending'] ?? state?.status ?? 'pending'}
                    </span>
                  </div>
                  {summary ? (
                    <MarkdownView text={summary} />
                  ) : errMsg ? (
                    <div className="notice-banner error">{errMsg}</div>
                  ) : (
                    <div className="muted" style={{ fontSize: 12 }}>
                      暂无产出摘要
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === 'diff' && (
          <div data-testid="work-diff-pane">
            <DiffPanelSection
              work={work}
              lease={lease}
              defaultMountWorkspace={boundWorkspace}
              parentBranch={parentPlanBranch}
              decisionChain={decisionChain}
              onDecisionMade={onDecisionMade}
              onLeaseMounted={onLeaseMounted}
            />
          </div>
        )}

        {activeTab === 'contracts' && (
          <div className="col" style={{ gap: 12 }} data-testid="work-contracts-pane">
            {matchedContract && (
              <div className="work-bb-card col" style={{ gap: 8, borderColor: 'var(--accent-border)' }}>
                <div className="work-bb-card-head">
                  <strong>当前阶段契约 · {matchedContract.contract.name}</strong>
                  <span className="pill accent mono">{STAGE_MODE_LABELS[matchedContract.contract.mode]}</span>
                </div>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
                  <span className="muted">输入：{matchedContract.contract.inputs.join(', ') || '无'}</span>
                  <span className="muted">输出：{matchedContract.contract.outputs.join(', ') || '无'}</span>
                </div>
                <MarkdownView text={matchedContract.body} />
              </div>
            )}

            {stageContracts.length === 0 ? (
              <div className="work-bb-card muted">当前配置快照未加载到 stage-* 契约资产。</div>
            ) : (
              stageContracts
                .filter((c) => c.id !== matchedContract?.id)
                .map(({ id, contract, body }) => (
                  <div key={id} className="work-bb-card col" style={{ gap: 8 }}>
                    <div className="work-bb-card-head">
                      <strong>{contract.name}</strong>
                      <div className="row" style={{ gap: 6 }}>
                        <span className={`pill mono ${contract.mode === 'cowork' ? 'accent' : 'green'}`}>
                          {STAGE_MODE_LABELS[contract.mode]}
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

        {activeTab === 'flow' && (
          <div className="work-bb-flow-wrap" data-testid="work-dag-canvas">
            <LiteFlowCanvas
              nodes={work.plan.nodes}
              edges={work.plan.edges}
              agents={agents}
              workState={work}
              selectedNodeId={selectedNode?.id ?? null}
              onSelectNode={(nid) => onSelectNode(nid as NodeId)}
              onDoubleClickNode={(nid) => onSelectNode(nid as NodeId)}
            />
          </div>
        )}
      </div>
    </section>
  );
}
