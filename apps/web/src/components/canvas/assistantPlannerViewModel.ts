import type {
  Attachment,
  PlanNode,
  ProposalValidationIssue,
  TimelineEntry,
  TurnRecord,
} from '@nan-studio/protocol';
import type { OrchestratorTurnOutcome } from '../conversation/AssistantTurn.js';

export type AssistantPlannerPhase = 'idle' | 'planning' | 'correcting' | 'succeeded' | 'failed';

export interface AssistantPlannerFailure {
  readonly error: string;
  readonly issues: readonly ProposalValidationIssue[];
  readonly rawResponse?: string;
  readonly retryText?: string;
  readonly retryImages?: readonly Attachment[];
}

export interface AssistantPlannerViewState {
  readonly phase: AssistantPlannerPhase;
  readonly correctionLabel?: string;
  readonly failure?: AssistantPlannerFailure;
  readonly orchestratorTurnOutcomes: Readonly<Record<string, OrchestratorTurnOutcome>>;
}

export function formatValidationIssue(issue: ProposalValidationIssue): string {
  if (issue.stepIndex !== undefined && issue.field) {
    return `第 ${issue.stepIndex + 1} 步（${issue.field}）：${issue.reason}`;
  }
  if (issue.stepIndex !== undefined) {
    return `第 ${issue.stepIndex + 1} 步：${issue.reason}`;
  }
  if (issue.field) {
    return `字段（${issue.field}）：${issue.reason}`;
  }
  return issue.reason;
}

interface TimelineCycle {
  readonly failed: boolean;
  readonly hasDecision: boolean;
}

function extractTimelineCycles(scopedTimeline: readonly TimelineEntry[]): readonly TimelineCycle[] {
  const cycles: TimelineCycle[] = [];
  let inCycle = false;
  let failed = false;
  let hasDecision = false;

  for (const entry of scopedTimeline) {
    if (entry.kind === 'note' && entry.by === 'human') {
      if (inCycle) {
        cycles.push({ failed, hasDecision });
      }
      inCycle = true;
      failed = false;
      hasDecision = false;
      continue;
    }
    if (!inCycle) continue;
    if (entry.kind === 'decision') {
      hasDecision = true;
      failed = false;
    } else if (entry.kind === 'note' && entry.by === 'assistant') {
      failed = Boolean(entry.validationError);
    }
  }
  if (inCycle) {
    cycles.push({ failed, hasDecision });
  }
  return cycles;
}

function groupTurnCycles(
  turns: readonly TurnRecord[],
  inputTexts: Readonly<Record<string, string>>,
): readonly (readonly TurnRecord[])[] {
  const cycles: TurnRecord[][] = [];
  for (const turn of turns) {
    const input = inputTexts[turn.inputRef.sha256];
    const isCorrection = Boolean(input?.startsWith('正在纠正规划'));
    if (!isCorrection || cycles.length === 0) {
      cycles.push([turn]);
    } else {
      cycles[cycles.length - 1]!.push(turn);
    }
  }
  return cycles;
}

/**
 * Derive planner execution phase, failure diagnostics, and per-turn validity
 * purely from protocol timeline, run turns, and anchor node state.
 */
export function deriveAssistantPlannerViewState(opts: {
  readonly scopedTimeline: readonly TimelineEntry[];
  readonly turns: readonly TurnRecord[];
  readonly inputTexts: Readonly<Record<string, string>>;
  readonly anchorNode?: PlanNode | null | undefined;
  readonly sending: boolean;
}): AssistantPlannerViewState {
  const { scopedTimeline, turns, inputTexts, anchorNode, sending } = opts;

  let lastHumanIndex = -1;
  for (let i = scopedTimeline.length - 1; i >= 0; i--) {
    const entry = scopedTimeline[i]!;
    if (entry.kind === 'note' && entry.by === 'human') {
      lastHumanIndex = i;
      break;
    }
  }

  let lastOutcome: TimelineEntry | undefined;
  for (let i = scopedTimeline.length - 1; i > lastHumanIndex; i--) {
    const entry = scopedTimeline[i]!;
    if (entry.kind === 'decision' || (entry.kind === 'note' && entry.by === 'assistant')) {
      lastOutcome = entry;
      break;
    }
  }

  const lastHumanNote =
    lastHumanIndex >= 0 && scopedTimeline[lastHumanIndex]?.kind === 'note'
      ? (scopedTimeline[lastHumanIndex] as Extract<TimelineEntry, { readonly kind: 'note' }>)
      : undefined;

  const failureNote = lastOutcome?.kind === 'note' && lastOutcome.validationError ? lastOutcome : undefined;

  const isPlannerNodeFailed = anchorNode?.kind === 'planner' && anchorNode.status === 'failed';
  const hasActiveFailure = Boolean(failureNote || (isPlannerNodeFailed && lastOutcome?.kind !== 'decision'));

  const retryText = lastHumanNote?.text ?? anchorNode?.goal;
  const retryImages = lastHumanNote?.images;

  const failure: AssistantPlannerFailure | undefined = hasActiveFailure
    ? {
        error: failureNote?.validationError ?? (anchorNode?.deliverySummary || '规划生成失败，请重试'),
        issues: failureNote?.validationIssues ?? [],
        ...(failureNote?.rawResponse ? { rawResponse: failureNote.rawResponse } : {}),
        ...(retryText ? { retryText } : {}),
        ...(retryImages && retryImages.length > 0 ? { retryImages } : {}),
      }
    : undefined;

  const currentTurn = turns.at(-1);
  const currentInput = currentTurn ? inputTexts[currentTurn.inputRef.sha256] : undefined;
  const isPlannerNodeRunning = anchorNode?.kind === 'planner' && anchorNode.status === 'running';
  const isRunning = sending || currentTurn?.status === 'running' || isPlannerNodeRunning;

  // V-1: Ordinary natural-language assistant notes must stay neutral ('idle'),
  // never showing the green "规划成功" banner unless a structured proposal succeeded.
  const hasProposalSuccess =
    lastOutcome?.kind === 'decision' ||
    (anchorNode?.kind === 'planner' && anchorNode.status === 'completed' && !hasActiveFailure);

  let phase: AssistantPlannerPhase;
  let correctionLabel: string | undefined;

  if (isRunning) {
    if (currentTurn?.status === 'running' && currentInput?.startsWith('正在纠正规划')) {
      phase = 'correcting';
      correctionLabel = `${currentInput.trim()}…`;
    } else {
      phase = 'planning';
    }
  } else if (failure) {
    phase = 'failed';
  } else if (hasProposalSuccess) {
    phase = 'succeeded';
  } else {
    phase = 'idle';
  }

  // Match turn cycles against timeline human-request cycles so manual retries
  // never retroactively mark an earlier failed turn as 'valid'.
  const timelineCycles = extractTimelineCycles(scopedTimeline);
  const turnCycles = groupTurnCycles(turns, inputTexts);
  const cycleOffset = Math.max(0, timelineCycles.length - turnCycles.length);
  const orchestratorTurnOutcomes: Record<string, OrchestratorTurnOutcome> = {};

  for (let cIdx = 0; cIdx < turnCycles.length; cIdx++) {
    const cycleTurns = turnCycles[cIdx]!;
    const tlCycle = timelineCycles[cycleOffset + cIdx];
    const isLatestCycle = cIdx === turnCycles.length - 1;
    const cycleFailed = Boolean(tlCycle?.failed || (isLatestCycle && failure));

    for (let tIdx = 0; tIdx < cycleTurns.length; tIdx++) {
      const turn = cycleTurns[tIdx]!;
      if (turn.status === 'failed' || turn.status === 'aborted' || turn.status === 'interrupted') {
        orchestratorTurnOutcomes[turn.turnId] = 'invalid';
        continue;
      }
      const nextTurn = tIdx < cycleTurns.length - 1 ? cycleTurns[tIdx + 1] : undefined;
      const nextInput = nextTurn ? inputTexts[nextTurn.inputRef.sha256] : undefined;
      if (nextInput?.startsWith('正在纠正规划')) {
        orchestratorTurnOutcomes[turn.turnId] = 'retried';
        continue;
      }
      if (tIdx === cycleTurns.length - 1 && turn.status !== 'running' && cycleFailed) {
        orchestratorTurnOutcomes[turn.turnId] = 'invalid';
        continue;
      }
      orchestratorTurnOutcomes[turn.turnId] = 'valid';
    }
  }

  return {
    phase,
    ...(correctionLabel ? { correctionLabel } : {}),
    ...(failure ? { failure } : {}),
    orchestratorTurnOutcomes,
  };
}
