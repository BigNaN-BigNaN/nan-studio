import { useNodeId } from '@xyflow/react';
import { createContext, useContext } from 'react';
import type { PlanRenderEdge } from '../../views/planning/planLayout.js';

type Counts = { inputs: number; outputs: number; missing: number };
export function referenceCounts(
  edges: readonly PlanRenderEdge[],
  groups: ReadonlyMap<string, string>,
  warnings: ReadonlyMap<string, number>,
) {
  const counts = new Map<string, Counts>();
  function at(id: string) {
    let n = counts.get(id);
    if (!n) {
      n = { inputs: 0, outputs: 0, missing: 0 };
      counts.set(id, n);
    }
    return n;
  }
  for (const edge of edges) {
    if (edge.kind !== 'source_ref') continue;
    const from = groups.get(edge.from) ?? edge.from,
      to = groups.get(edge.to) ?? edge.to;
    if (from === to) continue;
    at(from).outputs += edge.count ?? 1;
    at(to).inputs += edge.count ?? 1;
  }
  for (const [id, n] of warnings) if (n) at(groups.get(id) ?? id).missing += n;
  return counts;
}

export const ReferenceFocus = createContext<{
  counts: ReadonlyMap<string, Counts>;
  pin: string | null;
  toggle: (id: string) => void;
} | null>(null);

export function ReferenceBadge() {
  const ctx = useContext(ReferenceFocus);
  const id = useNodeId();
  const n = id && ctx?.counts.get(id);
  if (!ctx || !id || !n) return null;
  const locked = ctx.pin === id;
  const label = [
    n.inputs ? '引用 ' + n.inputs : '',
    n.outputs ? '被引用 ' + n.outputs : '',
    n.missing ? '失效 ' + n.missing : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <button
      type="button"
      className="canvas-ref-count nodrag nopan"
      data-error={!!n.missing}
      aria-pressed={locked}
      title={(locked ? '解除锁定' : '锁定引用关系') + ' · ' + label}
      onClick={(e) => {
        e.stopPropagation();
        ctx.toggle(id);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 16 16"
        width="12"
        height="12"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      >
        <path d="M6 9l5-5a2 2 0 0 1 3 3l-6 6a3.5 3.5 0 0 1-5-5l6-6M5 10l4-4" />
      </svg>
      {label}
    </button>
  );
}
