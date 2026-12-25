import { describe, expect, it } from 'vitest';
import {
  type ContextMenuItem,
  type ContextTargetElement,
  computeMenuPosition,
  computeSubmenuPosition,
  dedupeSeparators,
  resolveContextTarget,
} from './contextMenuModel.js';
import {
  DEFAULT_KEYMAP_PREFS,
  detectBindingConflicts,
  findMatchingActions,
  formatBindingForDisplay,
  isBrowserReservedBinding,
  type KeymapPrefs,
  keyEventToStroke,
  normalizeBinding,
  normalizeKeyStroke,
  parseImportedKeymapPrefs,
} from './keymapModel.js';

describe('keymapModel', () => {
  it('normalizes strokes and chord bindings into canonical modifier order', () => {
    expect(normalizeKeyStroke('shift+mod+p')).toBe('Mod+Shift+P');
    expect(normalizeKeyStroke('shift+ctrl+p')).toBe('Ctrl+Shift+P');
    expect(normalizeKeyStroke('alt+1')).toBe('Alt+1');
    expect(normalizeKeyStroke('esc')).toBe('Escape');
    expect(normalizeKeyStroke('double shift')).toBe('Double+Shift');
    expect(normalizeBinding('mod+k  mod+s')).toBe('Mod+K Mod+S');
    expect(normalizeBinding('shift')).toBe('');
  });

  it('converts KeyboardEventLike into strokes on Windows and macOS including Alt+Digit', () => {
    expect(
      keyEventToStroke(
        { key: 'Shift', code: 'ShiftLeft', ctrlKey: false, metaKey: false, altKey: false, shiftKey: true },
        false,
      ),
    ).toBeNull();

    expect(
      keyEventToStroke(
        { key: 'p', code: 'KeyP', ctrlKey: true, metaKey: false, altKey: false, shiftKey: true },
        false,
      ),
    ).toBe('Mod+Shift+P');

    // macOS Option+1 produces '¡' in ev.key, code fallback restores '1'
    expect(
      keyEventToStroke(
        { key: '¡', code: 'Digit1', ctrlKey: false, metaKey: false, altKey: true, shiftKey: false },
        true,
      ),
    ).toBe('Alt+1');

    expect(
      keyEventToStroke(
        { key: 'k', code: 'KeyK', ctrlKey: false, metaKey: true, altKey: false, shiftKey: false },
        true,
      ),
    ).toBe('Mod+K');
  });

  it('identifies browser-reserved shortcuts while allowing safe Web bindings', () => {
    expect(isBrowserReservedBinding('Mod+W', false).reserved).toBe(true);
    expect(isBrowserReservedBinding('Mod+T', false).reserved).toBe(true);
    expect(isBrowserReservedBinding('Mod+N', false).reserved).toBe(true);
    expect(isBrowserReservedBinding('Mod+Tab', false).reserved).toBe(true);
    expect(isBrowserReservedBinding('Alt+F4', false).reserved).toBe(true);
    expect(isBrowserReservedBinding('Mod+Q', true).reserved).toBe(true);
    expect(isBrowserReservedBinding('Mod+Q', false).reserved).toBe(false);

    expect(isBrowserReservedBinding('Mod+Shift+P', false).reserved).toBe(false);
    expect(isBrowserReservedBinding('Mod+P', false).reserved).toBe(false);
    expect(isBrowserReservedBinding('Alt+W', false).reserved).toBe(false);
    expect(isBrowserReservedBinding('Double+Shift', false).reserved).toBe(false);
    expect(isBrowserReservedBinding('Mod+K Mod+S', false).reserved).toBe(false);
  });

  it('formats bindings cleanly for Windows and macOS display', () => {
    expect(formatBindingForDisplay('Mod+Shift+P', false)).toBe('Ctrl+Shift+P');
    expect(formatBindingForDisplay('Mod+Shift+P', true)).toBe('⌘⇧P');
    expect(formatBindingForDisplay('Double+Shift', false)).toBe('双击 Shift');
    expect(formatBindingForDisplay('Double+Shift', true)).toBe('双击 ⇧');
    expect(formatBindingForDisplay('Mod+K Mod+S', false)).toBe('Ctrl+K Ctrl+S');
  });

  it('matches scope-specific actions, two-stroke chords, and input-focus guards', () => {
    const chordStart = findMatchingActions('Mod+K', null, 'global', false, DEFAULT_KEYMAP_PREFS);
    expect(chordStart.chordPrefix).toBe('Mod+K');
    expect(chordStart.exact).toBeUndefined();

    const chordEnd = findMatchingActions('Mod+S', 'Mod+K', 'global', false, DEFAULT_KEYMAP_PREFS);
    expect(chordEnd.exact?.id).toBe('nav.keymap');

    // Alt+N maps to chat.newRun in chat scope and workspaces.pickDirectory in workspaces scope
    expect(findMatchingActions('Alt+N', null, 'chat', false, DEFAULT_KEYMAP_PREFS).exact?.id).toBe(
      'chat.newRun',
    );
    expect(findMatchingActions('Alt+N', null, 'workspaces', false, DEFAULT_KEYMAP_PREFS).exact?.id).toBe(
      'workspaces.pickDirectory',
    );

    // agents.toggleEdit (F2) has allowInInput: false
    expect(findMatchingActions('F2', null, 'agents', true, DEFAULT_KEYMAP_PREFS).exact).toBeUndefined();
    expect(findMatchingActions('F2', null, 'agents', false, DEFAULT_KEYMAP_PREFS).exact?.id).toBe(
      'agents.toggleEdit',
    );

    // Double+Shift matches Search Everywhere
    expect(findMatchingActions('Double+Shift', null, 'chat', true, DEFAULT_KEYMAP_PREFS).exact?.id).toBe(
      'palette.searchEverywhere',
    );
  });

  it('detects conflicts only across overlapping scopes', () => {
    // Alt+N in chat should NOT conflict with workspaces.pickDirectory (disjoint view scopes)
    expect(detectBindingConflicts(DEFAULT_KEYMAP_PREFS, 'chat.newRun', 'Alt+N')).toHaveLength(0);

    // Alt+2 conflicts with nav.agents (global scope)
    const conflicts = detectBindingConflicts(DEFAULT_KEYMAP_PREFS, 'chat.newRun', 'Alt+2');
    expect(conflicts.map((c) => c.id)).toContain('nav.agents');
  });

  it('validates imported keymap JSON and strips unknown action IDs', () => {
    const bad = parseImportedKeymapPrefs('{not json');
    expect(bad.ok).toBe(false);

    const raw = JSON.stringify({
      version: 1,
      preset: 'rider',
      allowShiftNativeContextMenu: false,
      overrides: {
        'app.refresh': ['Alt+Shift+R'],
        'unknown.action': ['Ctrl+1'],
      },
    } satisfies Record<string, unknown>);
    const parsed = parseImportedKeymapPrefs(raw);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const expected: KeymapPrefs = {
        version: 1,
        preset: 'rider',
        allowShiftNativeContextMenu: false,
        overrides: {
          'app.refresh': ['Alt+Shift+R'],
        },
      };
      expect(parsed.prefs).toEqual(expected);
    }
  });
});

describe('contextMenuModel', () => {
  it('flips menu and submenu coordinates away from viewport edges', () => {
    const pos = computeMenuPosition(
      { x: 980, y: 740 },
      { width: 220, height: 240 },
      { width: 1000, height: 760 },
    );
    expect(pos.left).toBe(760);
    expect(pos.top).toBe(500);

    const subPos = computeSubmenuPosition(
      { left: 780, right: 980, top: 680 },
      { width: 190, height: 180 },
      { width: 1000, height: 760 },
    );
    expect(subPos.left).toBe(592);
    expect(subPos.top).toBe(572);
  });

  it('deduplicates leading, trailing, and consecutive separators', () => {
    const noop = () => {};
    const raw: ContextMenuItem[] = [
      { kind: 'separator', id: 's1' },
      { kind: 'item', id: 'a', label: 'A', onSelect: noop },
      { kind: 'separator', id: 's2' },
      { kind: 'separator', id: 's3' },
      {
        kind: 'submenu',
        id: 'empty-sub',
        label: 'Empty',
        children: [{ kind: 'separator', id: 's4' }],
      },
      { kind: 'item', id: 'b', label: 'B', onSelect: noop },
      { kind: 'separator', id: 's5' },
    ];
    const cleaned = dedupeSeparators(raw);
    expect(cleaned.map((it) => it.id)).toEqual(['a', 's2', 'b']);
  });
});

interface MockElementInit {
  readonly attrs?: Readonly<Record<string, string>>;
  readonly classes?: readonly string[];
  readonly parent?: ContextTargetElement | null;
}

function matchesSingleSelector(
  attrs: Readonly<Record<string, string>>,
  classes: ReadonlySet<string>,
  selector: string,
): boolean {
  let rest = selector.trim();
  const classMatches = rest.match(/\.[a-zA-Z0-9_-]+/g) ?? [];
  for (const cls of classMatches) {
    if (!classes.has(cls.slice(1))) return false;
    rest = rest.replace(cls, '');
  }
  const attrRegex = /\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g;
  let match: RegExpExecArray | null = attrRegex.exec(rest);
  while (match !== null) {
    const key = match[1];
    const expected = match[2];
    if (!key || !(key in attrs)) return false;
    if (expected !== undefined && attrs[key] !== expected) return false;
    match = attrRegex.exec(rest);
  }
  return true;
}

function createMockElement(init: MockElementInit): ContextTargetElement {
  const attrs = init.attrs ?? {};
  const classes = new Set(init.classes ?? []);
  const parent = init.parent ?? null;

  const el: ContextTargetElement = {
    getAttribute(name: string): string | null {
      return name in attrs ? (attrs[name] ?? null) : null;
    },
    closest(selector: string): ContextTargetElement | null {
      const parts = selector.split(',').map((s) => s.trim());
      if (parts.some((p) => matchesSingleSelector(attrs, classes, p))) {
        return el;
      }
      return parent ? parent.closest(selector) : null;
    },
  };

  return el;
}

describe('resolveContextTarget (canvas targets)', () => {
  it('[PLAN-C13] 右键依赖路径优先命中连线', () => {
    const edge = createMockElement({ attrs: { 'data-cm-type': 'plan-edge', 'data-cm-id': 'edge-1' } });
    expect(resolveContextTarget(createMockElement({ parent: edge }))).toEqual({
      kind: 'plan-edge',
      edgeId: 'edge-1',
    });
  });

  it('resolves global when element is null or has no marker', () => {
    expect(resolveContextTarget(null)).toEqual({ kind: 'global' });
    expect(resolveContextTarget(createMockElement({}))).toEqual({ kind: 'global' });
  });

  it('resolves plan-subnode > plan-node > plan-pane by specificity', () => {
    const planPane = createMockElement({ attrs: { 'data-cm-type': 'plan-pane' } });
    const planNode = createMockElement({
      attrs: { 'data-cm-type': 'plan-node', 'data-cm-id': 'cn-1' },
      parent: planPane,
    });
    const subnodeWithWork = createMockElement({
      attrs: {
        'data-cm-type': 'plan-subnode',
        'data-cm-id': 'sub-1',
        'data-cm-work-id': 'work-9',
      },
      parent: planNode,
    });
    const subnodeWithoutWork = createMockElement({
      attrs: {
        'data-cm-type': 'plan-subnode',
        'data-cm-node-id': 'sub-2',
        'data-cm-plan-node-id': 'cn-explicit',
      },
      parent: planPane,
    });
    const leafInsideSubnode = createMockElement({ parent: subnodeWithWork });
    const leafInsideNode = createMockElement({ parent: planNode });
    const leafInsidePane = createMockElement({ parent: planPane });

    expect(resolveContextTarget(leafInsidePane)).toEqual({ kind: 'plan-pane' });
    expect(resolveContextTarget(leafInsideNode)).toEqual({ kind: 'plan-node', nodeId: 'cn-1' });
    expect(resolveContextTarget(leafInsideSubnode)).toEqual({
      kind: 'plan-subnode',
      planNodeId: 'cn-1',
      nodeId: 'sub-1',
      workId: 'work-9',
    });
    expect(resolveContextTarget(subnodeWithoutWork)).toEqual({
      kind: 'plan-subnode',
      planNodeId: 'cn-explicit',
      nodeId: 'sub-2',
    });
  });

  it('resolves flow-node, explicit flow-edge, and flow-pane with editable inheritance', () => {
    const editablePane = createMockElement({
      attrs: { 'data-cm-type': 'flow-pane', 'data-cm-editable': 'true' },
    });
    const readonlyPane = createMockElement({
      attrs: { 'data-cm-type': 'flow-pane', 'data-cm-editable': 'false' },
    });

    const nodeInEditable = createMockElement({
      attrs: { 'data-cm-type': 'flow-node', 'data-cm-id': 'fn-1' },
      parent: editablePane,
    });
    const nodeOverrideReadonly = createMockElement({
      attrs: { 'data-cm-type': 'flow-node', 'data-cm-node-id': 'fn-2', 'data-cm-editable': 'false' },
      parent: editablePane,
    });
    const explicitEdge = createMockElement({
      attrs: { 'data-cm-type': 'flow-edge', 'data-cm-id': 'fe-1' },
      parent: readonlyPane,
    });

    expect(resolveContextTarget(editablePane)).toEqual({ kind: 'flow-pane', editable: true });
    expect(resolveContextTarget(readonlyPane)).toEqual({ kind: 'flow-pane', editable: false });
    expect(resolveContextTarget(nodeInEditable)).toEqual({
      kind: 'flow-node',
      nodeId: 'fn-1',
      editable: true,
    });
    expect(resolveContextTarget(nodeOverrideReadonly)).toEqual({
      kind: 'flow-node',
      nodeId: 'fn-2',
      editable: false,
    });
    expect(resolveContextTarget(explicitEdge)).toEqual({
      kind: 'flow-edge',
      edgeId: 'fe-1',
      editable: false,
    });
  });

  it('resolves ReactFlow SVG .react-flow__edge[data-id] inside flow-pane as flow-edge', () => {
    const editablePane = createMockElement({
      attrs: { 'data-cm-type': 'flow-pane', 'data-cm-editable': 'true' },
    });
    const svgEdgeGroup = createMockElement({
      classes: ['react-flow__edge', 'selected'],
      attrs: { 'data-id': 'e-a-b' },
      parent: editablePane,
    });
    const svgEdgePath = createMockElement({
      classes: ['react-flow__edge-path'],
      parent: svgEdgeGroup,
    });

    expect(resolveContextTarget(svgEdgePath)).toEqual({
      kind: 'flow-edge',
      edgeId: 'e-a-b',
      editable: true,
    });

    // Edge outside [data-cm-type="flow-pane"] must not resolve to flow-edge
    const outsideEdge = createMockElement({
      classes: ['react-flow__edge'],
      attrs: { 'data-id': 'e-outside' },
    });
    expect(resolveContextTarget(outsideEdge)).toEqual({ kind: 'global' });
  });
});
