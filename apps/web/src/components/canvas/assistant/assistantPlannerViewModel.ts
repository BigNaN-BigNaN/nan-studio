import type {
  AssistantDecisionQuestion,
  AssistantRequestState,
  Attachment,
  PlanNode,
  PlannerProgress,
  ProposalValidationIssue,
  SelectionIntent,
  TimelineEntry,
  TurnRecord,
} from '@nan-studio/protocol';

export function resolveClarificationOptionIntent(value?: string): SelectionIntent | null {
  return value === 'join' || value === 'reference' ? value : null;
}

import type { OrchestratorTurnOutcome } from '../../conversation/AssistantTurn.js';

export type AssistantPlannerPhase =
  'idle' | 'planning' | 'correcting' | 'clarifying' | 'succeeded' | 'failed';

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
  readonly clarification?: AssistantDecisionQuestion;
  readonly clarificationRetryText?: string;
  readonly failure?: AssistantPlannerFailure;
  readonly turnErrors: Readonly<Record<string, string>>;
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
  readonly reason: string | undefined;
  readonly failed: boolean;
  readonly hasDecision: boolean;
}

function extractTimelineCycles(scopedTimeline: readonly TimelineEntry[]): readonly TimelineCycle[] {
  const cycles: TimelineCycle[] = [];
  let reason: string | undefined;
  let inCycle = false;
  let failed = false;
  let hasDecision = false;

  for (const entry of scopedTimeline) {
    if (entry.kind === 'note' && entry.by === 'human') {
      if (inCycle) {
        cycles.push({ failed, hasDecision, reason });
      }
      inCycle = true;
      failed = false;
      reason = undefined;
      hasDecision = false;
      continue;
    }
    if (!inCycle) continue;
    if (entry.kind === 'decision') {
      hasDecision = true;
      failed = false;
      reason = undefined;
    } else if (entry.kind === 'note' && entry.by === 'assistant') {
      reason = entry.validationError;
      failed = Boolean(reason);
    }
  }
  if (inCycle) {
    cycles.push({ failed, hasDecision, reason });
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

// Older clients stored the generated diagnostic suffix in the human note, sometimes repeatedly.
function originalRequest(note: Extract<TimelineEntry, { kind: 'note' }>): string {
  const context = note.planningContext;
  if (context?.kind !== 'failure_repair') return note.text;
  const marker = '\n基于失败节点创建串行修复草稿，保留原失败记录，末端接回未执行下游。\n';
  let text = note.text;
  for (let index = text.lastIndexOf(marker); index >= 0; index = text.lastIndexOf(marker)) {
    try {
      const data = JSON.parse(text.slice(index + marker.length));
      if (
        data?.执行记录?.attemptId !== context.failedAttemptId ||
        typeof data.失败节点 !== 'string' ||
        data.失败原因 !== data.执行记录.message
      )
        break;
      text = text.slice(0, index);
    } catch {
      break;
    }
  }
  return text;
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
  readonly assistantRequest?: AssistantRequestState | undefined;
  readonly plannerProgress?: PlannerProgress | undefined;
  readonly sending: boolean;
}): AssistantPlannerViewState {
  const { scopedTimeline, turns, inputTexts, anchorNode, assistantRequest, plannerProgress, sending } = opts;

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

  const isStopped = assistantRequest?.status === 'aborted' || assistantRequest?.status === 'stopping';
  const effectiveProgress = isStopped
    ? undefined
    : (plannerProgress ?? (anchorNode?.kind === 'planner' ? anchorNode.plannerProgress : undefined));
  const isPlannerNodeFailed = anchorNode?.kind === 'planner' && anchorNode.status === 'failed';
  const hasActiveFailure = Boolean(
    !isStopped &&
      (failureNote ||
        (effectiveProgress?.kind === 'failed' && lastOutcome?.kind !== 'decision') ||
        (isPlannerNodeFailed && lastOutcome?.kind !== 'decision')),
  );

  const retryText = lastHumanNote ? originalRequest(lastHumanNote) : anchorNode?.goal;
  const retryImages = lastHumanNote?.images;

  const failure: AssistantPlannerFailure | undefined = hasActiveFailure
    ? {
        error:
          failureNote?.validationError ??
          (effectiveProgress?.kind === 'failed' ? effectiveProgress.message : undefined) ??
          (anchorNode?.deliverySummary || '规划生成失败，请重试'),
        issues: failureNote?.validationIssues ?? [],
        ...(failureNote?.rawResponse ? { rawResponse: failureNote.rawResponse } : {}),
        ...(retryText ? { retryText } : {}),
        ...(retryImages && retryImages.length > 0 ? { retryImages } : {}),
      }
    : undefined;

  const currentTurn = turns.at(-1);
  const currentInput = currentTurn ? inputTexts[currentTurn.inputRef.sha256] : undefined;
  const isPlannerNodeRunning = anchorNode?.kind === 'planner' && anchorNode.status === 'running';
  const isProgressActive = effectiveProgress?.kind === 'planning' || effectiveProgress?.kind === 'correcting';
  const isRunning =
    !isStopped &&
    (assistantRequest?.status === 'running' ||
      sending ||
      currentTurn?.status === 'running' ||
      isPlannerNodeRunning ||
      isProgressActive);

  // V-1: Ordinary natural-language assistant notes must stay neutral ('idle'),
  // never showing the green "规划成功" banner unless a structured proposal succeeded.
  const hasProposalSuccess =
    lastOutcome?.kind === 'decision' ||
    effectiveProgress?.kind === 'succeeded' ||
    (anchorNode?.kind === 'planner' && anchorNode.status === 'completed' && !hasActiveFailure);

  let phase: AssistantPlannerPhase;
  let correctionLabel: string | undefined;
  let clarification: AssistantDecisionQuestion | undefined;

  if (isStopped) {
    phase = 'idle';
  } else if (isRunning) {
    if (effectiveProgress?.kind === 'correcting') {
      phase = 'correcting';
      correctionLabel = `纠错中（第 ${effectiveProgress.attempt}/2 次）…`;
    } else if (currentTurn?.status === 'running' && currentInput?.startsWith('正在纠正规划')) {
      phase = 'correcting';
      correctionLabel = `${currentInput.trim()}…`;
    } else {
      phase = 'planning';
    }
  } else if (effectiveProgress?.kind === 'clarifying') {
    phase = 'clarifying';
    clarification = effectiveProgress.question;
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
  const turnErrors: Record<string, string> = {};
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
      if (
        tIdx === cycleTurns.length - 1 &&
        turn.status !== 'running' &&
        turn.status !== 'stopping' &&
        cycleFailed
      ) {
        const reason = tlCycle?.reason ?? (isLatestCycle ? failure?.error : undefined);
        if (reason) turnErrors[turn.turnId] = reason;
        orchestratorTurnOutcomes[turn.turnId] = 'invalid';
        continue;
      }
      orchestratorTurnOutcomes[turn.turnId] = 'valid';
    }
  }

  return {
    phase,
    ...(correctionLabel ? { correctionLabel } : {}),
    ...(clarification ? { clarification } : {}),
    ...(clarification && retryText ? { clarificationRetryText: retryText } : {}),
    ...(failure ? { failure } : {}),
    turnErrors,
    orchestratorTurnOutcomes,
  };
}
