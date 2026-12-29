import {
  DEFAULT_RECOVERY_POLICY,
  type FailedAttempt,
  isUpstreamPlanNodeReady,
  type PlanNode,
  type PlanNodeId,
  type PlanRecovery,
  type PlanState,
  type RecoveryId,
} from '@nan-studio/protocol';

export function failedSource(node: PlanNode) {
  return node.status === 'failed' || (node.status === 'completed' && node.mergeStatus === 'conflict');
}

export function validSources(
  state: PlanState,
  r: PlanRecovery,
  attempt: (state: PlanState, node: PlanNode) => FailedAttempt,
) {
  const join = state.nodes.find((n) => n.id === r.target.nodeId);
  if (
    r.target.kind === 'join' &&
    (join?.kind !== 'join' ||
      join.draft ||
      join.status === 'completed' ||
      !r.failures.every((f) => join.dependsOn.includes(f.nodeId) || r.chainNodeIds?.includes(f.nodeId)) ||
      (r.chainNodeIds && !join.dependsOn.includes(r.chainNodeIds[r.chainNodeIds.length - 1]!)) ||
      !join.dependsOn.every((id) => {
        const dep = state.nodes.find((n) => n.id === id);
        if (!dep) return false;
        if (r.failures.some((f) => f.nodeId === id) || r.chainNodeIds?.includes(id)) return true;
        return (
          dep.status === 'cancelled' || (r.successfulNodeIds.includes(id) && isUpstreamPlanNodeReady(dep))
        );
      }))
  )
    return false;
  return (
    r.failures.length > 0 &&
    r.failures.every((f) => {
      const node = state.nodes.find((n) => n.id === f.nodeId);
      return node && failedSource(node) && attempt(state, node).attemptId === f.attemptId;
    })
  );
}

export function recoveryUpdates(
  state: PlanState,
  attempt: (state: PlanState, node: PlanNode) => FailedAttempt,
  newId: () => RecoveryId,
  restarted: boolean,
): PlanRecovery[] {
  const policy = state.settings.recovery ?? DEFAULT_RECOVERY_POLICY;
  const changes: PlanRecovery[] = [];
  const claimed = new Set<PlanNodeId>();
  const nodes = new Map(state.nodes.map((n) => [n.id, n]));
  const runningTargets = new Set<PlanNodeId>();
  const enabled = policy.mode !== 'manual' && state.status === 'active';
  const covered = new Set(state.nodes.filter((n) => !n.draft && n.repairOf).map((n) => n.repairOf));
  const candidates = state.nodes.filter(
    (n) =>
      !n.draft &&
      !n.wish &&
      failedSource(n) &&
      (state.repairedAttempts?.[n.id] !== undefined
        ? state.repairedAttempts[n.id] !== attempt(state, n).attemptId
        : !covered.has(n.id)) &&
      !state.repairs?.some((p) => p.failedNodeId === n.id || p.failures?.some((f) => f.nodeId === n.id)),
  );
  const candidatesById = new Set(candidates.map((n) => n.id));
  const pending = new Map<PlanNodeId, PlanRecovery>();
  for (const record of state.recoveries ?? []) {
    const phase = record.phase;
    if (phase.status === 'running') {
      const chain = phase.nodeIds.map((id) => nodes.get(id));
      if (chain.every((n) => n && isUpstreamPlanNodeReady(n))) {
        changes.push({ ...record, phase: { status: 'succeeded' } });
        continue;
      }
      const failedTask = chain.find((n) => n && failedSource(n));
      if (failedTask) {
        if (!enabled || restarted) {
          changes.push({
            ...record,
            failures: [{ nodeId: failedTask.id, attemptId: attempt(state, failedTask).attemptId }],
            phase: { status: 'paused', reason: 'interrupted' },
          });
          claimed.add(failedTask.id);
          continue;
        }
        // The join points at the tail. A failed predecessor prevents that tail from ever starting.
        const failures = [{ nodeId: failedTask.id, attemptId: attempt(state, failedTask).attemptId }];
        const exhausted = record.attemptsUsed >= policy.maxAttempts;
        changes.push({ ...record, phase: { status: 'superseded' } });
        changes.push({
          ...record,
          id: newId(),
          failures,
          policy,
          chainNodeIds: phase.nodeIds,
          attemptsUsed: record.attemptsUsed + (exhausted ? 0 : 1),
          phase: exhausted ? { status: 'paused', reason: 'limit_reached' } : { status: 'planning' },
        });
        claimed.add(failedTask.id);
        runningTargets.add(record.target.nodeId);
        continue;
      }
      if (
        restarted ||
        state.status === 'cancelled' ||
        chain.some(
          (n) => !n || n.status === 'cancelled' || n.status === 'archived' || n.status === 'superseded',
        )
      ) {
        changes.push({ ...record, phase: { status: 'paused', reason: 'interrupted' } });
      }
    } else if (phase.status === 'waiting_upstreams') {
      if (!enabled || !record.failures.some((f) => candidatesById.has(f.nodeId))) {
        changes.push({ ...record, phase: { status: 'superseded' } });
        continue;
      }
      pending.set(record.target.nodeId, record);
      continue;
    } else if (phase.status === 'succeeded' || phase.status === 'superseded') continue;
    else if (phase.status === 'paused' || phase.status === 'cancelled') {
      if (!validSources(state, record, attempt)) continue;
    } else if (
      restarted ||
      state.status === 'cancelled' ||
      policy.mode === 'manual' ||
      !validSources(state, record, attempt)
    ) {
      changes.push({ ...record, phase: { status: 'paused', reason: 'interrupted' } });
    }
    runningTargets.add(record.target.nodeId);
    for (const f of record.failures) claimed.add(f.nodeId);
  }
  if (!enabled) return changes;
  for (const node of candidates) {
    if (claimed.has(node.id)) continue;
    const previous = Array.from(pending.values()).find((r) => r.failures.some((f) => f.nodeId === node.id));
    const join =
      previous?.target.kind === 'join'
        ? nodes.get(previous.target.nodeId)
        : !previous && policy.scope === 'join_first'
          ? state.nodes.find(
              (n) =>
                n.kind === 'join' && n.dependsOn.includes(node.id) && !n.draft && n.status !== 'completed',
            )
          : undefined;
    const target =
      previous?.target ??
      (join ? { kind: 'join' as const, nodeId: join.id } : { kind: 'node' as const, nodeId: node.id });
    if (runningTargets.has(target.nodeId)) continue;
    const prior = pending.get(target.nodeId);
    const upstream = prior?.chainNodeIds
      ? [node]
      : join?.kind === 'join'
        ? join.dependsOn.map((id) => nodes.get(id))
        : [node];
    const failed = upstream.filter(
      (n): n is PlanNode => !!n && failedSource(n) && !claimed.has(n.id) && candidatesById.has(n.id),
    );
    if (!failed.length) continue;
    for (const n of failed) claimed.add(n.id);
    runningTargets.add(target.nodeId);
    const failures = failed.map((n) => ({ nodeId: n.id, attemptId: attempt(state, n).attemptId }));
    const waiting = upstream.some(
      (n) => n && !isUpstreamPlanNodeReady(n) && !failedSource(n) && n.status !== 'cancelled',
    );
    const attempts = prior?.attemptsUsed ?? 0;
    const phase: PlanRecovery['phase'] = upstream.includes(undefined)
      ? { status: 'paused', reason: 'source_unavailable' }
      : waiting
        ? { status: 'waiting_upstreams' }
        : attempts >= policy.maxAttempts
          ? { status: 'paused', reason: 'limit_reached' }
          : failed.some((n) => n.kind === 'branch_merge' && n.requiresApproval)
            ? { status: 'paused', reason: 'approval_required' }
            : { status: 'planning' };
    const next: PlanRecovery = {
      id: prior?.phase.status === 'waiting_upstreams' ? prior.id : newId(),
      target,
      failures,
      ...(waiting
        ? {
            waitingNodeIds: upstream
              .filter(
                (n): n is PlanNode =>
                  !!n && !isUpstreamPlanNodeReady(n) && !failedSource(n) && n.status !== 'cancelled',
              )
              .map((n) => n.id),
          }
        : {}),
      successfulNodeIds: upstream
        .filter((n): n is PlanNode => !!n && isUpstreamPlanNodeReady(n))
        .map((n) => n.id),
      ...(prior?.chainNodeIds
        ? { chainNodeIds: prior.chainNodeIds, successfulNodeIds: prior.successfulNodeIds }
        : {}),
      attemptsUsed: attempts + (phase.status === 'planning' ? 1 : 0),
      policy,
      phase,
    };

    if (
      phase.status !== 'waiting_upstreams' ||
      !prior ||
      JSON.stringify(next.waitingNodeIds) !== JSON.stringify(prior.waitingNodeIds) ||
      JSON.stringify(next.failures) !== JSON.stringify(prior.failures) ||
      JSON.stringify(next.successfulNodeIds) !== JSON.stringify(prior.successfulNodeIds)
    )
      changes.push(next);
  }
  return changes;
}
