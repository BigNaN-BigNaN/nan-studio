import type { PlanNode } from '@nan-studio/protocol';

export const NODE_KIND_LABELS: Readonly<Record<PlanNode['kind'], string>> = {
  root: '规划',
  work: '子规划',
  run: '对话',
  planner: '规划任务',
  branch_fork: '拉出分支',
  branch_merge: '合回分支',
  lock_acquire: '申请资源锁',
  lock_release: '释放资源锁',
  wait: '等待',
  join: '汇合',
  land: '合入主线',
};

const typePaths: Record<PlanNode['kind'], string> = {
  root: 'M3 4h10v9H3z M5 2v4m6-4v4M3 7h10',
  planner: 'M8 1l2 5 5 2-5 2-2 5-2-5-5-2 5-2z',
  work: 'M2 3h5v4H2zM9 9h5v4H9zM7 5h5v4',
  run: 'M2 3h12v8H7l-4 3v-3H2z',
  join: 'M2 3h3l4 5h5M2 13h3l4-5',
  land: 'M2 4l5 4-5 4m5-4h6m0-5v10',
  wait: 'M5 3v10m6-10v10',
  branch_fork: 'M2 8h12M6 8l5-5h3',
  branch_merge: 'M2 8h12M2 3h3l5 5',
  lock_acquire: 'M3 7h10v7H3zM5 7V5a3 3 0 0 1 6 0v2',
  lock_release: 'M3 7h10v7H3zM5 7V5a3 3 0 0 1 6 0',
};

export function NodeKindIcon({
  kind,
  label = NODE_KIND_LABELS[kind],
  decision = false,
}: {
  decision?: boolean;
  kind: PlanNode['kind'];
  label?: string | undefined;
}) {
  return (
    <svg
      className="canvas-kind"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
      strokeLinecap="round"
      role="img"
      aria-label={label}
    >
      <title>{label}</title>
      <path d={decision ? 'M8 1L15 8 8 15 1 8Z' : typePaths[kind]} />
    </svg>
  );
}

const statusSymbols: Readonly<Record<string, string>> = { green: '✓', red: '⊗', amber: '!' };

export function CardStatus({ tone, label, cancelled }: { tone: string; label: string; cancelled?: boolean }) {
  const symbol = cancelled ? '⊘' : (statusSymbols[tone] ?? '●');
  return (
    <span className={`canvas-state st-${tone}`} title={label} aria-label={label} role="img">
      {symbol}
    </span>
  );
}
