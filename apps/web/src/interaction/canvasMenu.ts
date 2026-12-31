import type { ContextMenuItem as Item } from './contextMenuModel.js';

const stages = ['轻量', '标准', '正式', '需求', '完整', '回归', '功能验证', '发布'];
const groups = [
  '日常开发',
  '日常开发',
  '日常开发',
  '日常开发',
  '全自动交付',
  '回归与验证',
  '回归与验证',
  '发布',
  '自定义模板',
];
type Template = { id: string; name?: string; layer: string; description?: string };
export function sortedTemplates<T extends Template>(flows: readonly T[]) {
  const rank = (f: T) => (f.layer === 'workspace' ? 0 : f.layer === 'global' ? 1 : 2);
  const unique = new Map<string, T>();
  for (const f of flows) {
    const prev = unique.get(f.id);
    if (!prev || rank(prev) > rank(f)) unique.set(f.id, f);
  }
  return [...unique.values()]
    .map((entry) => {
      const name = entry.name?.trim() || entry.id;
      const match = /^(.+?)\s*·\s*(.+)$/.exec(name);
      const prefix = match?.[1]?.trim() ?? '';
      const index = stages.indexOf(prefix);
      const warning = /[（(](?:需(?:人工)?确认|人工确认)[）)]$/.test(name);
      const order = index < 0 ? stages.length : index;
      const label =
        (index < 0 ? name : (match?.[2] ?? name))
          .replace(/[（(](?:需(?:人工)?确认|人工确认)[）)]$/, '')
          .trim() || name;
      return {
        entry,
        order,
        label,
        section: groups[order]!,
        badge: warning
          ? '需确认'
          : index < 0 || prefix === '完整'
            ? ''
            : prefix === '功能验证'
              ? '验证'
              : prefix,
      };
    })
    .sort(
      (a, b) =>
        a.order - b.order ||
        (a.order === stages.length ? rank(a.entry) - rank(b.entry) : 0) ||
        a.label.localeCompare(b.label, 'zh-CN', { numeric: true }) ||
        (a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0),
    );
}
export function nodeMenu(items: Item[]) {
  const buckets: Item[][] = [[], [], [], [], []];
  const names = ['执行与恢复', '流程与下游', '详情与素材', '组织与编辑', '危险操作'];
  const collect = (pattern: RegExp, label: string, id: string, always = false) => {
    const children = items.filter((x) => pattern.test(x.id));
    if (children.length && (always || children.length > 1)) {
      items = items.filter((x) => !pattern.test(x.id));
      items.push({ kind: 'submenu', id, label, children });
    }
  };
  collect(/^relay-(attach|detach|dissolve)/, '分组', 'groups', true);
  collect(/^save-sub-plan/, '另存为规划模板', 'save-templates');
  for (const item of items) {
    const id = item.id;
    const danger = /delete|remove-join/.test(id) || (item.kind === 'item' && item.danger);
    const group = danger
      ? 4
      : /retry|repair|redraft|repeat|review|confirm-draft/.test(id)
        ? 0
        : /tab-next|insert-template|relay-|edit-join|edit-wait/.test(id)
          ? 1
          : /rename|group|save-|edit-draft/.test(id)
            ? 3
            : 2;
    buckets[group]!.push(item.kind === 'item' && danger ? { ...item, danger: true } : item);
  }
  return buckets.flatMap((list, index) => list.map((item) => ({ ...item, section: names[index]! })));
}
type Point = { x: number; y: number };
export function dragged(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y) > 5;
}
export function towardMenu(a: Point, b: Point, rect: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>) {
  const edge = a.x < rect.left ? rect.left : a.x > rect.right ? rect.right : a.x;
  if (edge === a.x) return false;
  const t = (b.x - a.x) / (edge - a.x);
  return t > 0 && t <= 1 && b.y >= a.y + (rect.top - 8 - a.y) * t && b.y <= a.y + (rect.bottom + 8 - a.y) * t;
}

type FilterKey = Pick<KeyboardEvent, 'key' | 'keyCode' | 'isComposing' | 'ctrlKey' | 'metaKey' | 'altKey'>;

export function templateFilterKey(ev: FilterKey, focused: boolean) {
  if (ev.isComposing || ev.key === 'Process' || ev.keyCode === 229) {
    return focused ? 'compose' : 'focus-ime';
  }
  if (focused || ev.ctrlKey || ev.metaKey || ev.altKey || ev.key.length !== 1 || ev.key === ' ') {
    return 'menu';
  }
  return ev.key === '/' ? 'focus' : 'type';
}
