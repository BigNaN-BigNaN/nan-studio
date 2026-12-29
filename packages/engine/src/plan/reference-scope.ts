import type { PlanNodeSourceRefs, PlanProposal } from '@nan-studio/protocol';

type Source = { id: string; title: string; version?: string };
export function checkReferenceScope(
  proposal: PlanProposal,
  request: string,
  selected: PlanNodeSourceRefs | undefined,
  catalog: { nodes: readonly Source[]; materials: readonly Source[] },
  planTitle: string,
): PlanProposal {
  const ask = (prompt: string, options: string[]): PlanProposal => ({
    summary: prompt,
    steps: [{ kind: 'request_human', prompt, options: options.map((label) => ({ label, value: label })) }],
  });
  const picked = new Set<string>([...(selected?.materialIds ?? []), ...(selected?.nodeIds ?? [])]);
  const all = [...catalog.materials, ...catalog.nodes];
  const changes = proposal.steps.filter(
    (s) => s.kind === 'propose_branch' || s.kind === 'propose_patch_node',
  );
  for (const change of changes) {
    const refs = change.sourceRefs;
    if (!refs) continue;
    for (const id of [...refs.materialIds, ...refs.nodeIds]) {
      if (picked.has(id) || request.split(/[^a-zA-Z0-9_./:-]+/).includes(id)) continue;
      const pool = refs.materialIds.includes(id) ? catalog.materials : catalog.nodes;
      const target = pool.find((t) => t.id === id);
      if (!target) continue;
      const same = pool.filter((x) => x.title.trim() === target.title.trim());
      if (same.length > 1) {
        return ask(
          '找到多份「' + target.title + '」，请确认要绑定的来源和版本。',
          same.map((s) => [s.title, s.version?.slice(0, 10), s.id].filter(Boolean).join(' · ')),
        );
      }
    }
  }
  // Only block a concrete collision with another known topic. Neutral names are allowed.
  const chosen = all.filter((n) => picked.has(n.id));
  const normalize = (s: string) =>
    s.toLowerCase().replace(/优化|开发|需求|定稿|任务|规划|实现|测试|验收|[\s·，。、：.\-_]/g, '');
  const scope = normalize([request, ...chosen.map((n) => n.title)].join(' '));
  if (!chosen.length || !scope) return proposal;
  const topics = [planTitle, ...catalog.nodes.filter((n) => !picked.has(n.id)).map((n) => n.title)]
    .map(normalize)
    .filter((t) => t.length >= 3 && !scope.includes(t));
  const names = proposal.steps.flatMap((s) =>
    s.kind === 'propose_branch_fork'
      ? [s.title, s.branchName]
      : s.kind === 'propose_branch' || s.kind === 'propose_patch_node'
        ? [s.title]
        : [],
  );
  for (const name of names) {
    if (!name || request.includes(name)) continue;
    const proposed = normalize(name);
    if (!proposed || !topics.some((t) => proposed.includes(t))) continue;
    const original = chosen.map((n) => n.title).join('、');
    return ask(
      '本轮选定「' +
        original +
        '」，拟议任务或分支「' +
        name +
        '」与另一主题重名。尚未应用，请确认交付范围。',
      ['按选定原件重新规划：' + original, '确认沿用拟议范围：' + name],
    );
  }
  return proposal;
}
