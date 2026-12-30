import type { ActionId } from './keymapModel.js';

export type ContextMenuItem = {
  readonly section?: string;
  readonly sectionNote?: string;
  readonly subtitle?: string | undefined;
  readonly badge?: string;
  readonly swatch?: string;
  readonly checked?: boolean;
  readonly binding?: string;
  readonly canvas?: boolean;
  readonly searchable?: boolean;
} & (
  | {
      readonly kind: 'item';
      readonly id: string;
      readonly label: string;
      readonly actionId?: ActionId;
      readonly shortcutHint?: string;
      readonly disabled?: boolean;
      readonly disabledReason?: string;
      readonly resolveItem?: () => Promise<Extract<ContextMenuItem, { kind: 'item' }>>;
      readonly danger?: boolean;
      readonly onPreview?: () => () => void;
      readonly onSelect: () => void | Promise<void>;
    }
  | {
      readonly kind: 'submenu';
      readonly id: string;
      readonly label: string;
      readonly children: readonly ContextMenuItem[];
    }
  | {
      readonly kind: 'separator';
      readonly id: string;
    }
);

export type ContextTargetInfo =
  | { readonly kind: 'sidebar-task'; readonly taskKind: 'plan' | 'work' | 'chat'; readonly id: string }
  | { readonly kind: 'chat-run'; readonly id: string }
  | { readonly kind: 'chat-turn'; readonly turnId: string; readonly role?: 'user' | 'assistant' }
  | { readonly kind: 'chat-stage' }
  | { readonly kind: 'workspace'; readonly id: string }
  | { readonly kind: 'agent'; readonly id: string }
  | { readonly kind: 'asset'; readonly key: string }
  | { readonly kind: 'nav-tab'; readonly viewId: string }
  | { readonly kind: 'plan-pane' }
  | {
      readonly kind: 'reference-edge';
      readonly from: string;
      readonly to: string;
      readonly template: boolean;
    }
  | { readonly kind: 'plan-edge'; readonly edgeId: string }
  | { readonly kind: 'plan-node'; readonly nodeId: string }
  | {
      readonly kind: 'plan-subnode';
      readonly planNodeId: string;
      readonly nodeId: string;
      readonly workId?: string;
    }
  | { readonly kind: 'flow-pane'; readonly editable: boolean }
  | { readonly kind: 'flow-node'; readonly nodeId: string; readonly editable: boolean }
  | { readonly kind: 'flow-edge'; readonly edgeId: string; readonly editable: boolean }
  | { readonly kind: 'bb-material'; readonly materialId: string }
  | { readonly kind: 'bb-annotation'; readonly annotationId: string }
  | { readonly kind: 'global' };

export interface ContextMenuRequest {
  readonly target: ContextTargetInfo;
  readonly selectedText: string;
  readonly codeBlockText: string;
  readonly isEditable: boolean;
  readonly editableElement: HTMLInputElement | HTMLTextAreaElement | HTMLElement | null;
  readonly clientX?: number;
  readonly clientY?: number;
}

export type ContextMenuProviderFn = (req: ContextMenuRequest) => readonly ContextMenuItem[] | null;

export function computeMenuPosition(
  anchor: { readonly x: number; readonly y: number },
  menuSize: { readonly width: number; readonly height: number },
  viewport: { readonly width: number; readonly height: number },
  margin = 8,
): { readonly left: number; readonly top: number } {
  let left = anchor.x;
  let top = anchor.y;

  if (left + menuSize.width > viewport.width - margin) {
    left = anchor.x - menuSize.width;
  }
  if (top + menuSize.height > viewport.height - margin) {
    top = anchor.y - menuSize.height;
  }

  const maxLeft = Math.max(margin, viewport.width - menuSize.width - margin);
  const maxTop = Math.max(margin, viewport.height - menuSize.height - margin);

  return {
    left: Math.min(Math.max(margin, left), maxLeft),
    top: Math.min(Math.max(margin, top), maxTop),
  };
}

export function computeSubmenuPosition(
  parentRect: { readonly left: number; readonly right: number; readonly top: number },
  subSize: { readonly width: number; readonly height: number },
  viewport: { readonly width: number; readonly height: number },
  margin = 8,
): { readonly left: number; readonly top: number } {
  let left = parentRect.right + 4;
  if (left + subSize.width > viewport.width - margin && parentRect.left > viewport.width - parentRect.right) {
    left = parentRect.left - subSize.width - 4;
  }
  const maxLeft = Math.max(margin, viewport.width - subSize.width - margin);
  const maxTop = Math.max(margin, viewport.height - subSize.height - margin);

  return {
    left: Math.min(Math.max(margin, left), maxLeft),
    top: Math.min(Math.max(margin, parentRect.top - 4), maxTop),
  };
}

export function dedupeSeparators(items: readonly ContextMenuItem[]): readonly ContextMenuItem[] {
  const result: ContextMenuItem[] = [];
  for (const item of items) {
    if (item.kind === 'separator') {
      if (result.length === 0 || result[result.length - 1]?.kind === 'separator') {
        continue;
      }
      result.push(item);
      continue;
    }
    if (item.kind === 'submenu') {
      const cleanedChildren = dedupeSeparators(item.children);
      if (cleanedChildren.length === 0) continue;
      result.push({ ...item, children: cleanedChildren });
      continue;
    }
    result.push(item);
  }
  while (result.length > 0 && result[result.length - 1]?.kind === 'separator') {
    result.pop();
  }
  return result;
}

export interface ContextTargetElement {
  getAttribute(name: string): string | null;
  closest(selector: string): ContextTargetElement | null;
}

function resolveFlowEditable(el: ContextTargetElement | null, marker: ContextTargetElement): boolean {
  const attr =
    marker.getAttribute('data-cm-editable') ??
    el?.closest('[data-cm-editable]')?.getAttribute('data-cm-editable') ??
    marker.closest('[data-cm-type="flow-pane"]')?.getAttribute('data-cm-editable');
  return attr === 'true';
}

export function resolveContextTarget(el: ContextTargetElement | null): ContextTargetInfo {
  const marker = el?.closest('[data-cm-type]');
  if (!marker) return { kind: 'global' };
  const cmType = marker.getAttribute('data-cm-type');
  const cmId = marker.getAttribute('data-cm-id') ?? '';
  if (cmType === 'sidebar-task' && cmId) {
    const taskKind = marker.getAttribute('data-cm-kind');
    if (taskKind === 'plan' || taskKind === 'work' || taskKind === 'chat') {
      return { kind: 'sidebar-task', taskKind, id: cmId };
    }
  }
  if (cmType === 'chat-run' && cmId) return { kind: 'chat-run', id: cmId };
  if (cmType === 'chat-turn') {
    const turnId = marker.getAttribute('data-cm-turn-id') ?? cmId;
    const roleAttr = el?.closest('[data-cm-role]')?.getAttribute('data-cm-role');
    const role = roleAttr === 'user' || roleAttr === 'assistant' ? roleAttr : undefined;
    return role ? { kind: 'chat-turn', turnId, role } : { kind: 'chat-turn', turnId };
  }
  if (cmType === 'chat-stage') return { kind: 'chat-stage' };
  if (cmType === 'workspace' && cmId) return { kind: 'workspace', id: cmId };
  if (cmType === 'agent' && cmId) return { kind: 'agent', id: cmId };
  if (cmType === 'asset' && cmId) return { kind: 'asset', key: cmId };
  if (cmType === 'nav-tab' && cmId) return { kind: 'nav-tab', viewId: cmId };
  if (cmType === 'plan-subnode') {
    const nodeId = marker.getAttribute('data-cm-node-id') ?? cmId;
    const planNodeMarker = marker.closest('[data-cm-type="plan-node"]');
    const planNodeId =
      marker.getAttribute('data-cm-plan-node-id') ??
      planNodeMarker?.getAttribute('data-cm-node-id') ??
      planNodeMarker?.getAttribute('data-cm-id') ??
      '';
    const workId = marker.getAttribute('data-cm-work-id') ?? '';
    if (nodeId && planNodeId) {
      return workId
        ? { kind: 'plan-subnode', planNodeId, nodeId, workId }
        : { kind: 'plan-subnode', planNodeId, nodeId };
    }
  }
  if (cmType === 'plan-node') {
    const nodeId = marker.getAttribute('data-cm-node-id') ?? cmId;
    if (nodeId) return { kind: 'plan-node', nodeId };
  }
  if (cmType === 'bb-material') {
    const materialId = marker.getAttribute('data-material-id') ?? cmId;
    if (materialId) return { kind: 'bb-material', materialId };
  }
  if (cmType === 'bb-annotation') {
    const annotationId = marker.getAttribute('data-annotation-id') ?? cmId;
    if (annotationId) return { kind: 'bb-annotation', annotationId };
  }
  if (cmType === 'reference-edge') {
    const from = marker.getAttribute('data-ref-from'),
      to = marker.getAttribute('data-ref-to');
    if (from && to)
      return { kind: 'reference-edge', from, to, template: !!marker.closest('[data-cm-type="flow-pane"]') };
  }
  if (cmType === 'plan-edge' && cmId) return { kind: 'plan-edge', edgeId: cmId };
  if (cmType === 'plan-pane') return { kind: 'plan-pane' };
  if (cmType === 'flow-node') {
    const nodeId = marker.getAttribute('data-cm-node-id') ?? cmId;
    if (nodeId) {
      return { kind: 'flow-node', nodeId, editable: resolveFlowEditable(el, marker) };
    }
  }
  if (cmType === 'flow-edge') {
    const edgeId = marker.getAttribute('data-cm-edge-id') ?? cmId;
    if (edgeId) {
      return { kind: 'flow-edge', edgeId, editable: resolveFlowEditable(el, marker) };
    }
  }
  if (cmType === 'flow-pane') {
    const rfEdge = el?.closest('.react-flow__edge[data-id]');
    if (rfEdge && rfEdge.closest('[data-cm-type="flow-pane"]') === marker) {
      const edgeId = rfEdge.getAttribute('data-id') ?? '';
      if (edgeId) {
        return { kind: 'flow-edge', edgeId, editable: resolveFlowEditable(rfEdge, rfEdge) };
      }
    }
    return { kind: 'flow-pane', editable: resolveFlowEditable(el, marker) };
  }
  return { kind: 'global' };
}
