import type { PlanNode, PlanState } from '@nan-studio/protocol';

// Indexed rows omit authored dependencies and execution-only fields.
type DisplayRow<T> = T extends PlanNode
  ? Partial<T> & Pick<T, 'id' | 'kind' | 'title' | 'status' | 'draft'>
  : never;
export type CanvasNode = DisplayRow<PlanNode>;
export type CanvasPlan = Pick<PlanState, 'id' | 'edges' | 'workIds'> & {
  readonly nodes: readonly CanvasNode[];
};
