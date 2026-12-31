export function canvas500() {
  const ids = Array.from({ length: 500 }, (_, i) => `n${i}`);
  const nodes = ids.map((id, i) => ({
    id,
    title: `任务 ${i}`,
    kind: i ? 'work' : 'root',
    draft: false,
    folded: false,
    status: ['completed', 'running', 'failed', 'awaiting_approval', 'waiting'][i % 5],
    ...(i ? { workId: `w${i}` } : {}),
    ...(i % 5 === 4 ? { lockWaitBucket: 'fixture' } : {}),
    goal: `BODY_${id}_${'正文'.repeat(512 + (i % 4) * 128)}`,
    deliverySummary: `交付 ${i}`,
  }));
  const edges = ids.slice(1).map((to, j) => ({
    id: (j >= 50 && (j - 49) % 90 ? 'INTERNAL_' : 'edge_') + j,
    from: ids[j],
    to,
    kind: 'branch',
    draft: false,
  }));
  const groups = Array.from({ length: 5 }, (_, g) => ({
    id: `g${g}`,
    name: `组 ${g + 1}`,
    anchor: { x: g * 410, y: 1600 },
    members: ids
      .slice(50 + 90 * g, 140 + 90 * g)
      .map((nodeId, j) => ({ nodeId, offset: { x: (j % 10) * 410, y: Math.floor(j / 10) * 300 } })),
  }));
  for (const [g, group] of groups.entries()) {
    for (const [j, m] of group.members.slice(0, 3).entries()) {
      edges.push({ id: `cross${g}${j}`, from: ids[g + 1], to: m.nodeId, kind: 'wait', draft: false });
      Object.assign(nodes[Number(m.nodeId.slice(1))]!, {
        sourceRefs: { nodeIds: [ids[g + 2]], materialIds: [] },
      });
    }
  }
  const works = nodes.slice(1).map((n) => {
    const stages = ['prepare', 'execute', 'review'].map((id) => ({ id, kind: 'task', name: id }));
    return {
      id: n.workId,
      title: n.title,
      goal: n.goal,
      status: n.status === 'waiting' ? 'running' : n.status,
      plan: { nodes: stages, edges: [] },
      nodes: Object.fromEntries(
        stages.map(({ id }) => [
          id,
          {
            id,
            attempt: 3,
            status: id === 'execute' ? (n.status === 'waiting' ? 'queued' : n.status) : 'completed',
            waitingFor: n.status === 'waiting' ? [{ kind: 'lock', bucket: 'fixture' }] : [],
            stale: false,
            history: [1, 2].map((attempt) => ({
              attempt,
              startedAtMs: 1,
              endedAtMs: 10,
              runId: null,
              turnId: null,
              cause: 'initial',
              result: 'completed',
              comment: `HISTORY_${n.id}_${id}${attempt}${'历史'.repeat(256)}`,
            })),
          },
        ]),
      ),
      definitions: {},
      input: {},
      blackboard: {},
      workspaces: {},
      heldLocks: [],
      lastSeq: 12,
      createdAtMs: 1,
      updatedAtMs: 10,
    };
  });
  const plan = {
    id: 'bench',
    brief: { title: '500 节点', goal: '性能验收', revision: 1 },
    scope: { kind: 'global' },
    status: 'active',
    nodes,
    edges,
    workIds: works.map((w) => w.id),
    settings: { isolation: 'shared', requiredLocks: [] },
    workTypeId: 'fixture',
    branchAssist: 'off',
    joinAssist: 'off',
    canvasIsolation: 'shared',
    timeline: [],
    waits: [],
    pendingHandoffs: [],
    lastSeq: 1,
    createdAtMs: 1,
    updatedAtMs: 10,
  };
  const state = {
    schemaVersion: 1,
    materials: [],
    strokes: [],
    viewport: { x: 30, y: 30, zoom: 0.32 },
    groups,
    groupOverrides: Object.fromEntries(groups.map((g) => [g.id, { collapsed: true }])),
    workOverrides: Object.fromEntries(
      ids.map((id, i) => [
        id,
        {
          position: { x: (i % 10) * 410, y: Math.floor(i / 10) * 310 },
          width: 350,
          height: 220,
          collapsed: i % 3 === 1,
          bodyExpanded: false,
        },
      ]),
    ),
  };
  return { plan, works, state };
}
