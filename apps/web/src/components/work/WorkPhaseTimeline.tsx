import type { NodeId } from '@nan-studio/protocol';
import { STAGE_MODE_LABELS, STEP_STATUS_LABELS, type WorkTimelineItem } from './workWorkbenchModel.js';

export interface WorkPhaseTimelineProps {
  readonly items: readonly WorkTimelineItem[];
  readonly selectedNodeId: string | null;
  readonly disabled?: boolean;
  readonly onSelectNode: (nodeId: NodeId) => void;
  readonly onOpenAppendStage: () => void;
}

export function WorkPhaseTimeline({
  items,
  selectedNodeId,
  disabled = false,
  onSelectNode,
  onOpenAppendStage,
}: WorkPhaseTimelineProps) {
  return (
    <nav className="work-timeline-bar" aria-label="阶段时间轴" data-testid="work-phase-timeline">
      <div className="work-timeline-track">
        {items.map((item, idx) => {
          const isSelected = item.nodeId === selectedNodeId;
          const statusTitle = STEP_STATUS_LABELS[item.status] ?? item.status;
          return (
            <div key={item.nodeId} className="work-tl-step-wrap">
              <button
                type="button"
                className={`work-tl-node status-${item.status}${isSelected ? ' is-selected' : ''}${item.isRejected ? ' is-rejected' : ''}`}
                data-testid={`work-tl-node-${item.nodeId}`}
                aria-current={isSelected ? 'step' : undefined}
                title={`${item.name} · ${statusTitle} (${STAGE_MODE_LABELS[item.mode]})`}
                onClick={() => onSelectNode(item.nodeId)}
              >
                <span className={`work-tl-dot status-${item.status}`} aria-hidden="true" />
                <span className="work-tl-name">{item.name}</span>
                <span className={`work-tl-mode mode-${item.mode}`}>{STAGE_MODE_LABELS[item.mode]}</span>
                {item.attempt > 1 && <span className="work-tl-attempt">第{item.attempt}轮</span>}
                {item.isRejected && <span className="work-tl-reject-tag">退回</span>}
              </button>
              {idx < items.length - 1 && (
                <span className="work-tl-arrow" aria-hidden="true">
                  →
                </span>
              )}
            </div>
          );
        })}
        <button
          type="button"
          className="work-tl-add-btn"
          data-testid="work-add-stage-btn"
          disabled={disabled}
          onClick={onOpenAppendStage}
        >
          + 动态追加阶段
        </button>
      </div>
    </nav>
  );
}
