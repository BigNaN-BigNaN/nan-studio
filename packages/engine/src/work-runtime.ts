import { workConversation } from '@nan-studio/core';
import {
  currentNodeTurn,
  isTokenUsageReported,
  type NodeId,
  type NodeState,
  pauseTimingSegment,
  type RunId,
  type RunState,
  type WorkState,
} from '@nan-studio/protocol';

// Translate only the old generated handoff template, without rewriting stored events or custom titles.
export function projectHandoffLabels(work: WorkState): WorkState {
  const { title, plan } = work;
  if (!title.startsWith('Handoff: ') || plan.profile !== 'linear') return work;
  const task = plan.nodes.find((n) => n.id === 'follow_up' && n.name === 'Follow Up');
  const gate = plan.nodes.find((n) => n.id === 'review' && n.name === 'Review');
  if (!task || !gate) return work;
  return {
    ...work,
    title: title.replace(/^Handoff: /, '对话接力：'),
    plan: {
      ...plan,
      nodes: plan.nodes.map((n) =>
        n === task ? { ...n, name: '跟进任务' } : n === gate ? { ...n, name: '审核' } : n,
      ),
    },
  };
}

export function projectWorkRuntime(state: WorkState, getRun: (id: RunId) => RunState | undefined): WorkState {
  const work = projectHandoffLabels(state);
  const times = new Map<NodeId, number>();
  const projected: Record<string, NodeState> = {};
  for (const node of Object.values(work.nodes)) {
    const ref = currentNodeTurn(node);
    if (!ref?.runId || !ref.turnId) {
      const frozen = work.definitions.nodeModelConfigs?.[node.id];
      if (frozen && node.attempt === 0)
        projected[node.id] = { ...node, runtime: { modelProjection: { kind: 'expected', config: frozen } } };
      continue;
    }
    const run = getRun(ref.runId);
    const turn = run?.turns.find((entry) => entry.turnId === ref.turnId);
    if (!turn) continue;
    times.set(
      node.id,
      turn.endedAtMs ?? (run?.activeTurnId === turn.turnId ? run.updatedAtMs : turn.startedAtMs),
    );

    const model = turn.model && turn.model !== 'default' ? turn.model : undefined;
    const usage = isTokenUsageReported(turn.usage) ? turn.usage : undefined;
    const timing =
      'endedAtMs' in ref && turn.timing?.activeSegmentStartedAtMs != null
        ? pauseTimingSegment(turn.timing, ref.endedAtMs)
        : turn.timing;
    if (!turn.resolvedModelConfig && !model && !usage && !timing) continue;
    projected[node.id] = {
      ...node,
      runtime: {
        ...(turn.resolvedModelConfig
          ? { modelProjection: { kind: 'recorded' as const, config: turn.resolvedModelConfig } }
          : model
            ? { modelProjection: { kind: 'unknown' as const, legacyModel: model } }
            : {}),
        ...(model ? { model } : {}),
        ...(turn.resolvedModelConfig ? { resolvedModelConfig: turn.resolvedModelConfig } : {}),
        ...(usage ? { usage } : {}),
        ...(timing ? { timing } : {}),
      },
    };
  }
  if (!work.plan.nodes.length && !Object.keys(projected).length) return work;
  return { ...work, nodes: { ...work.nodes, ...projected }, conversation: workConversation(work, times) };
}
