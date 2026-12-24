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

export function projectWorkRuntime(work: WorkState, getRun: (id: RunId) => RunState | undefined): WorkState {
  const projected: Record<string, NodeState> = {};
  for (const node of Object.values(work.nodes)) {
    const ref = currentTurnReference(node);
    if (!ref?.runId || !ref.turnId) continue;
    const turn = getRun(ref.runId)?.turns.find((entry) => entry.turnId === ref.turnId);
    if (!turn) continue;

    const model = turn.model && turn.model !== 'default' ? turn.model : undefined;
    const usage = isTokenUsageReported(turn.usage) ? turn.usage : undefined;
    const timing =
      'endedAtMs' in ref && turn.timing?.activeSegmentStartedAtMs != null
        ? pauseTimingSegment(turn.timing, ref.endedAtMs)
        : turn.timing;
    if (!model && !usage && !timing) continue;
    projected[node.id] = {
      ...node,
      runtime: {
        ...(model ? { model } : {}),
        ...(usage ? { usage } : {}),
        ...(timing ? { timing } : {}),
      },
    };
  }
  return Object.keys(projected).length > 0 ? { ...work, nodes: { ...work.nodes, ...projected } } : work;
}
