import {
  isTokenUsageReported,
  type NodeState,
  pauseTimingSegment,
  type RunId,
  type RunState,
  type WorkState,
} from '@nan-studio/protocol';

function currentTurnReference(node: NodeState) {
  if ('turnId' in node) return node;
  if (node.status !== 'completed' && node.status !== 'cancelled') return undefined;
  const last = node.history.at(-1);
  return last?.attempt === node.attempt ? last : undefined;
}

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
  const projected: Record<string, NodeState> = {};
  for (const node of Object.values(work.nodes)) {
    const ref = currentTurnReference(node);
    if (!ref?.runId || !ref.turnId) {
      const frozen = work.definitions.nodeModelConfigs?.[node.id];
      if (frozen && node.attempt === 0)
        projected[node.id] = { ...node, runtime: { modelProjection: { kind: 'expected', config: frozen } } };
      continue;
    }
    const turn = getRun(ref.runId)?.turns.find((entry) => entry.turnId === ref.turnId);
    if (!turn) continue;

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
  return Object.keys(projected).length > 0 ? { ...work, nodes: { ...work.nodes, ...projected } } : work;
}
