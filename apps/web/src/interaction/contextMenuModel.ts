import type { ActionId } from './keymapModel.js';

export type ContextMenuItem =
  | {
      readonly kind: 'item';
      readonly id: string;
      readonly label: string;
      readonly actionId?: ActionId;
      readonly shortcutHint?: string;
      readonly disabled?: boolean;
      readonly disabledReason?: string;
      readonly danger?: boolean;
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
    };

export type ContextTargetInfo =
  | { readonly kind: 'sidebar-task'; readonly taskKind: 'case' | 'work' | 'chat'; readonly id: string }
  | { readonly kind: 'chat-run'; readonly id: string }
  | { readonly kind: 'chat-turn'; readonly turnId: string; readonly role?: 'user' | 'assistant' }
  | { readonly kind: 'chat-stage' }
  | { readonly kind: 'workspace'; readonly id: string }
  | { readonly kind: 'agent'; readonly id: string }
  | { readonly kind: 'asset'; readonly key: string }
  | { readonly kind: 'nav-tab'; readonly viewId: string }
  | { readonly kind: 'global' };

export interface ContextMenuRequest {
  readonly target: ContextTargetInfo;
  readonly selectedText: string;
  readonly codeBlockText: string;
  readonly isEditable: boolean;
  readonly editableElement: HTMLInputElement | HTMLTextAreaElement | HTMLElement | null;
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
  let left = parentRect.right - 2;
  if (left + subSize.width > viewport.width - margin) {
    left = parentRect.left - subSize.width + 2;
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
