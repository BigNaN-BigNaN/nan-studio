export type KeymapPresetId = 'hybrid' | 'vscode' | 'rider';

export type ActionCategory = '核心面板' | '导航' | '单聊' | '工作区' | '智能体' | '通用';

export type ActionScope = 'global' | 'chat' | 'workspaces' | 'agents' | 'settings';

export type ActionId =
  | 'palette.searchEverywhere'
  | 'palette.commands'
  | 'palette.quickOpen'
  | 'nav.home'
  | 'nav.workspaces'
  | 'nav.agents'
  | 'nav.assistant'
  | 'nav.chat'
  | 'nav.canvas'
  | 'nav.settings'
  | 'nav.keymap'
  | 'app.refresh'
  | 'app.openContextMenu'
  | 'app.dismiss'
  | 'chat.newRun'
  | 'chat.prevRun'
  | 'chat.nextRun'
  | 'chat.focusComposer'
  | 'chat.focusSidebar'
  | 'chat.send'
  | 'chat.abortTurn'
  | 'chat.closeRun'
  | 'chat.focusPermission'
  | 'workspaces.pickDirectory'
  | 'agents.startChat'
  | 'agents.toggleEdit'
  | 'agents.saveEdit'
  | 'settings.saveActive';

export interface ActionMetadata {
  readonly id: ActionId;
  readonly title: string;
  readonly category: ActionCategory;
  readonly scope: ActionScope;
  readonly keywords: readonly string[];
  readonly allowInInput?: boolean;
  readonly danger?: boolean;
  readonly defaultBindings: Readonly<Record<KeymapPresetId, readonly string[]>>;
}

export interface KeymapPrefs {
  readonly version: 1;
  readonly preset: KeymapPresetId;
  readonly overrides: Readonly<Partial<Record<ActionId, readonly string[]>>>;
  readonly allowShiftNativeContextMenu: boolean;
}

export interface KeyboardEventLike {
  readonly key: string;
  readonly code?: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

export const KEYMAP_STORAGE_KEY = 'nan-studio:keymap:v1';

export const DEFAULT_KEYMAP_PREFS: KeymapPrefs = {
  version: 1,
  preset: 'hybrid',
  overrides: {},
  allowShiftNativeContextMenu: true,
};

export const DEFAULT_ACTIONS: readonly ActionMetadata[] = [
  {
    id: 'palette.searchEverywhere',
    title: '全站搜索（Search Everywhere）',
    category: '核心面板',
    scope: 'global',
    keywords: ['search', 'everywhere', 'double shift', 'find', '搜索', '全局'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Double+Shift'],
      vscode: ['Double+Shift'],
      rider: ['Double+Shift'],
    },
  },
  {
    id: 'palette.commands',
    title: '命令面板（Find Action）',
    category: '核心面板',
    scope: 'global',
    keywords: ['command', 'palette', 'action', '命令', '面板'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Mod+Shift+P', 'F1'],
      vscode: ['Mod+Shift+P', 'F1'],
      rider: ['Mod+Shift+A', 'Mod+Shift+P', 'F1'],
    },
  },
  {
    id: 'palette.quickOpen',
    title: '快速跳转（会话 / 工作区 / 智能体）',
    category: '核心面板',
    scope: 'global',
    keywords: ['quick', 'open', 'goto', 'jump', '跳转', '切换'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Mod+P'],
      vscode: ['Mod+P'],
      rider: ['Mod+Shift+O', 'Mod+P'],
    },
  },
  {
    id: 'nav.home',
    title: '切换到工作台',
    category: '导航',
    scope: 'global',
    keywords: ['home', 'overview', 'desk', 'workbench', '工作台', '主页', '首页'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Alt+0'],
      vscode: ['Alt+0'],
      rider: ['Alt+0'],
    },
  },
  {
    id: 'nav.workspaces',
    title: '切换到工作区',
    category: '导航',
    scope: 'global',
    keywords: ['workspace', 'nav', 'tab', '工作区'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Alt+1'],
      vscode: ['Alt+1'],
      rider: ['Alt+1'],
    },
  },
  {
    id: 'nav.agents',
    title: '切换到智能体中心',
    category: '导航',
    scope: 'global',
    keywords: ['agent', 'assets', 'nav', '智能体', '资产'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Alt+2'],
      vscode: ['Alt+2'],
      rider: ['Alt+2'],
    },
  },
  {
    id: 'nav.chat',
    title: '切换到单聊',
    category: '导航',
    scope: 'global',
    keywords: ['chat', 'run', 'nav', '单聊', '对话'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Alt+3'],
      vscode: ['Alt+3'],
      rider: ['Alt+3'],
    },
  },
  {
    id: 'nav.canvas',
    title: '切换到规划图',
    category: '导航',
    scope: 'global',
    keywords: ['canvas', 'case', 'flow', '规划图', '画布'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Alt+4'],
      vscode: ['Alt+4'],
      rider: ['Alt+4'],
    },
  },
  {
    id: 'nav.assistant',
    title: '切换到助理设置',
    category: '导航',
    scope: 'global',
    keywords: ['assistant', 'prompt', 'tree', '助理', '提示词', '积木'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Alt+6'],
      vscode: ['Alt+6'],
      rider: ['Alt+6'],
    },
  },
  {
    id: 'nav.settings',
    title: '打开设置',
    category: '导航',
    scope: 'global',
    keywords: ['settings', 'preferences', '设置', '偏好'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Alt+5', 'Mod+,', 'Mod+Alt+S'],
      vscode: ['Mod+,', 'Alt+5'],
      rider: ['Mod+Alt+S', 'Alt+5', 'Mod+,'],
    },
  },
  {
    id: 'nav.keymap',
    title: '打开快捷键设置',
    category: '导航',
    scope: 'global',
    keywords: ['keymap', 'shortcut', 'hotkey', '快捷键', '改键'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Mod+K Mod+S'],
      vscode: ['Mod+K Mod+S'],
      rider: ['Mod+K Mod+S', 'Alt+Shift+K'],
    },
  },
  {
    id: 'app.refresh',
    title: '刷新全局状态',
    category: '通用',
    scope: 'global',
    keywords: ['refresh', 'reload', 'sync', '刷新'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Alt+R'],
      vscode: ['Alt+R'],
      rider: ['Alt+R'],
    },
  },
  {
    id: 'app.openContextMenu',
    title: '弹出当前焦点右键菜单',
    category: '通用',
    scope: 'global',
    keywords: ['context', 'menu', 'right click', '菜单', '右键'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Shift+F10', 'ContextMenu'],
      vscode: ['Shift+F10', 'ContextMenu'],
      rider: ['Shift+F10', 'ContextMenu'],
    },
  },
  {
    id: 'app.dismiss',
    title: '逐层关闭浮层 / 取消输入焦点',
    category: '通用',
    scope: 'global',
    keywords: ['escape', 'close', 'dismiss', '关闭', '退出'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Escape'],
      vscode: ['Escape'],
      rider: ['Escape'],
    },
  },
  {
    id: 'chat.newRun',
    title: '新建单聊会话',
    category: '单聊',
    scope: 'chat',
    keywords: ['chat', 'new', 'create', 'run', '新建', '会话'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Alt+N'],
      vscode: ['Alt+N'],
      rider: ['Alt+N'],
    },
  },
  {
    id: 'chat.prevRun',
    title: '切换到上一个单聊会话',
    category: '单聊',
    scope: 'chat',
    keywords: ['chat', 'prev', 'up', '上一个', '会话'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Alt+ArrowUp'],
      vscode: ['Alt+ArrowUp'],
      rider: ['Alt+ArrowUp'],
    },
  },
  {
    id: 'chat.nextRun',
    title: '切换到下一个单聊会话',
    category: '单聊',
    scope: 'chat',
    keywords: ['chat', 'next', 'down', '下一个', '会话'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Alt+ArrowDown'],
      vscode: ['Alt+ArrowDown'],
      rider: ['Alt+ArrowDown'],
    },
  },
  {
    id: 'chat.focusComposer',
    title: '聚焦单聊输入框',
    category: '单聊',
    scope: 'chat',
    keywords: ['chat', 'focus', 'input', 'composer', '聚焦', '输入框'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Mod+I'],
      vscode: ['Mod+I'],
      rider: ['Mod+I'],
    },
  },
  {
    id: 'chat.focusSidebar',
    title: '聚焦左侧会话列表',
    category: '单聊',
    scope: 'chat',
    keywords: ['chat', 'sidebar', 'list', '列表', '侧边栏'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Mod+0'],
      vscode: ['Mod+0'],
      rider: ['Mod+0'],
    },
  },
  {
    id: 'chat.send',
    title: '发送当前消息',
    category: '单聊',
    scope: 'chat',
    keywords: ['chat', 'send', 'submit', '发送'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Mod+Enter'],
      vscode: ['Mod+Enter'],
      rider: ['Mod+Enter'],
    },
  },
  {
    id: 'chat.abortTurn',
    title: '中止当前轮次执行',
    category: '单聊',
    scope: 'chat',
    keywords: ['chat', 'abort', 'stop', 'cancel', '中止', '停止'],
    allowInInput: true,
    danger: true,
    defaultBindings: {
      hybrid: ['Shift+Escape'],
      vscode: ['Shift+Escape'],
      rider: ['Shift+Escape'],
    },
  },
  {
    id: 'chat.closeRun',
    title: '关闭当前单聊会话',
    category: '单聊',
    scope: 'chat',
    keywords: ['chat', 'close', '关闭', '对话'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Alt+W'],
      vscode: ['Alt+W'],
      rider: ['Alt+W'],
    },
  },
  {
    id: 'chat.focusPermission',
    title: '定位待确认权限卡片',
    category: '单聊',
    scope: 'chat',
    keywords: ['chat', 'permission', 'ask', '权限', '确认'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Alt+Enter'],
      vscode: ['Alt+Enter'],
      rider: ['Alt+Enter'],
    },
  },
  {
    id: 'workspaces.pickDirectory',
    title: '选择本地目录以初始化工作区',
    category: '工作区',
    scope: 'workspaces',
    keywords: ['workspace', 'directory', 'pick', 'add', '目录', '添加'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Alt+N'],
      vscode: ['Alt+N'],
      rider: ['Alt+N'],
    },
  },
  {
    id: 'agents.startChat',
    title: '使用当前智能体发起单聊',
    category: '智能体',
    scope: 'agents',
    keywords: ['agent', 'chat', 'start', '发起', '单聊'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Mod+Enter'],
      vscode: ['Mod+Enter'],
      rider: ['Mod+Enter'],
    },
  },
  {
    id: 'agents.toggleEdit',
    title: '编辑 / 另存当前智能体配置',
    category: '智能体',
    scope: 'agents',
    keywords: ['agent', 'edit', 'rename', '编辑', '另存'],
    allowInInput: false,
    defaultBindings: {
      hybrid: ['F2', 'Alt+E'],
      vscode: ['F2', 'Alt+E'],
      rider: ['F2', 'Alt+E'],
    },
  },
  {
    id: 'agents.saveEdit',
    title: '保存智能体编辑',
    category: '智能体',
    scope: 'agents',
    keywords: ['agent', 'save', '保存'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Mod+S'],
      vscode: ['Mod+S'],
      rider: ['Mod+S'],
    },
  },
  {
    id: 'settings.saveActive',
    title: '保存当前设置面板改动',
    category: '通用',
    scope: 'settings',
    keywords: ['settings', 'save', '保存'],
    allowInInput: true,
    defaultBindings: {
      hybrid: ['Mod+S'],
      vscode: ['Mod+S'],
      rider: ['Mod+S'],
    },
  },
];

const ACTION_BY_ID: ReadonlyMap<ActionId, ActionMetadata> = new Map(DEFAULT_ACTIONS.map((a) => [a.id, a]));

const VALID_ACTION_IDS = new Set<string>(DEFAULT_ACTIONS.map((a) => a.id));

const LONE_MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'OS', 'AltGraph']);

const KEY_ALIASES: Readonly<Record<string, string>> = {
  esc: 'Escape',
  escape: 'Escape',
  enter: 'Enter',
  return: 'Enter',
  tab: 'Tab',
  space: 'Space',
  ' ': 'Space',
  up: 'ArrowUp',
  arrowup: 'ArrowUp',
  down: 'ArrowDown',
  arrowdown: 'ArrowDown',
  left: 'ArrowLeft',
  arrowleft: 'ArrowLeft',
  right: 'ArrowRight',
  arrowright: 'ArrowRight',
  backspace: 'Backspace',
  delete: 'Delete',
  del: 'Delete',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  contextmenu: 'ContextMenu',
  comma: ',',
  period: '.',
  slash: '/',
};

export function detectIsMac(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { readonly userAgentData?: { readonly platform?: string } };
  const platform = nav.userAgentData?.platform ?? navigator.platform ?? navigator.userAgent ?? '';
  return /Mac|iPhone|iPad|iPod/i.test(platform);
}

function normalizeMainKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  const aliased = KEY_ALIASES[lower];
  if (aliased) return aliased;
  if (/^f([1-9]|1[0-2])$/i.test(trimmed)) return trimmed.toUpperCase();
  if (trimmed.length === 1) return trimmed.toUpperCase();
  return trimmed[0]!.toUpperCase() + trimmed.slice(1);
}

export function normalizeKeyStroke(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^double\+shift$/i.test(trimmed) || /^double\s+shift$/i.test(trimmed)) {
    return 'Double+Shift';
  }
  const tokens = trimmed
    .split('+')
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return '';

  let mod = false;
  let ctrl = false;
  let alt = false;
  let shift = false;
  let mainKey = '';

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    const low = tok.toLowerCase();
    const isLast = i === tokens.length - 1;
    if (!isLast && (low === 'mod' || low === 'cmdorctrl' || low === 'meta' || low === 'cmd')) {
      mod = true;
    } else if (!isLast && (low === 'ctrl' || low === 'control')) {
      ctrl = true;
    } else if (!isLast && (low === 'alt' || low === 'option' || low === 'opt')) {
      alt = true;
    } else if (!isLast && low === 'shift') {
      shift = true;
    } else if (
      low === 'mod' ||
      low === 'ctrl' ||
      low === 'control' ||
      low === 'alt' ||
      low === 'shift' ||
      low === 'meta' ||
      low === 'cmd'
    ) {
      // Modifier without a main key is invalid as a standalone stroke.
      return '';
    } else {
      mainKey = normalizeMainKey(tok);
    }
  }

  if (!mainKey) return '';
  const parts: string[] = [];
  if (mod) parts.push('Mod');
  if (ctrl) parts.push('Ctrl');
  if (alt) parts.push('Alt');
  if (shift) parts.push('Shift');
  parts.push(mainKey);
  return parts.join('+');
}

export function normalizeBinding(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^double[\s+]shift$/i.test(trimmed)) return 'Double+Shift';
  const strokes = trimmed
    .split(/\s+/)
    .map((s) => normalizeKeyStroke(s))
    .filter((s) => s.length > 0);
  if (strokes.length === 0 || strokes.length > 2) return '';
  return strokes.join(' ');
}

function resolveKeyFromCode(code: string | undefined): string | null {
  if (!code) return null;
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (code === 'Comma') return ',';
  if (code === 'Period') return '.';
  if (code === 'Slash') return '/';
  if (code === 'Backquote') return '`';
  if (code === 'Minus') return '-';
  if (code === 'Equal') return '=';
  if (code === 'BracketLeft') return '[';
  if (code === 'BracketRight') return ']';
  if (code === 'Space') return 'Space';
  return null;
}

export function keyEventToStroke(ev: KeyboardEventLike, isMac: boolean): string | null {
  if (!ev.key || LONE_MODIFIER_KEYS.has(ev.key)) return null;

  const hasMod = isMac ? ev.metaKey : ev.ctrlKey;
  const hasExtraCtrl = isMac ? ev.ctrlKey : false;

  let mainKey = '';
  if ((ev.altKey || hasMod || hasExtraCtrl) && ev.code) {
    const codeKey = resolveKeyFromCode(ev.code);
    if (codeKey) {
      mainKey = codeKey;
    }
  }
  if (!mainKey) {
    mainKey = normalizeMainKey(ev.key);
  }
  if (!mainKey) return null;

  const parts: string[] = [];
  if (hasMod) parts.push('Mod');
  if (hasExtraCtrl) parts.push('Ctrl');
  if (ev.altKey) parts.push('Alt');
  if (ev.shiftKey) parts.push('Shift');
  parts.push(mainKey);
  return parts.join('+');
}

const RESERVED_STROKES_COMMON: Readonly<Record<string, string>> = {
  'Mod+W': '浏览器强制关闭标签页（Ctrl+W / Cmd+W），网页无法接管',
  'Mod+T': '浏览器强制新建标签页（Ctrl+T / Cmd+T），网页无法接管',
  'Mod+N': '浏览器强制新建窗口（Ctrl+N / Cmd+N），网页无法接管',
  'Mod+Shift+N': '浏览器强制新建无痕窗口，网页无法接管',
  'Mod+Shift+T': '浏览器强制恢复已关闭标签页，网页无法接管',
  'Mod+Tab': '浏览器强制切换标签页，网页无法接管',
  'Mod+Shift+Tab': '浏览器强制切换标签页，网页无法接管',
  'Mod+L': '浏览器地址栏焦点快捷键，部分场景无法可靠拦截',
  'Alt+F4': '操作系统关闭窗口快捷键，网页无法接管',
};

export function isBrowserReservedBinding(
  binding: string,
  isMac: boolean,
): { readonly reserved: boolean; readonly reason?: string } {
  const norm = normalizeBinding(binding);
  if (!norm) return { reserved: false };
  const strokes = norm.split(' ');
  for (const stroke of strokes) {
    const commonReason = RESERVED_STROKES_COMMON[stroke];
    if (commonReason) {
      return { reserved: true, reason: commonReason };
    }
    if (isMac && stroke === 'Mod+Q') {
      return { reserved: true, reason: 'macOS 系统退出应用快捷键（Cmd+Q），网页无法接管' };
    }
  }
  return { reserved: false };
}

const DISPLAY_KEY_MAP: Readonly<Record<string, string>> = {
  Escape: 'Esc',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  ContextMenu: 'Menu',
};

function formatStrokeForDisplay(stroke: string, isMac: boolean): string {
  if (stroke === 'Double+Shift') {
    return isMac ? '双击 ⇧' : '双击 Shift';
  }
  const parts = stroke.split('+');
  const out = parts.map((p) => {
    if (p === 'Mod') return isMac ? '⌘' : 'Ctrl';
    if (p === 'Ctrl') return isMac ? '⌃' : 'Ctrl';
    if (p === 'Alt') return isMac ? '⌥' : 'Alt';
    if (p === 'Shift') return isMac ? '⇧' : 'Shift';
    return DISPLAY_KEY_MAP[p] ?? p;
  });
  return isMac ? out.join('') : out.join('+');
}

export function formatBindingForDisplay(binding: string, isMac: boolean): string {
  const norm = normalizeBinding(binding);
  if (!norm) return binding;
  return norm
    .split(' ')
    .map((s) => formatStrokeForDisplay(s, isMac))
    .join(' ');
}

export function getActionMetadata(actionId: ActionId): ActionMetadata | undefined {
  return ACTION_BY_ID.get(actionId);
}

export function resolveActionBindings(actionId: ActionId, prefs: KeymapPrefs): readonly string[] {
  const override = prefs.overrides[actionId];
  if (override !== undefined) {
    return override.map(normalizeBinding).filter((b) => b.length > 0);
  }
  const meta = ACTION_BY_ID.get(actionId);
  if (!meta) return [];
  return meta.defaultBindings[prefs.preset];
}

export function getPrimaryDisplayShortcut(
  actionId: ActionId,
  prefs: KeymapPrefs,
  isMac: boolean,
): string | undefined {
  const bindings = resolveActionBindings(actionId, prefs);
  const first = bindings[0];
  return first ? formatBindingForDisplay(first, isMac) : undefined;
}

export function scopesOverlap(a: ActionScope, b: ActionScope): boolean {
  return a === 'global' || b === 'global' || a === b;
}

export function detectBindingConflicts(
  prefs: KeymapPrefs,
  targetActionId: ActionId,
  candidateBinding: string,
): readonly ActionMetadata[] {
  const norm = normalizeBinding(candidateBinding);
  if (!norm) return [];
  const targetMeta = ACTION_BY_ID.get(targetActionId);
  if (!targetMeta) return [];

  const conflicts: ActionMetadata[] = [];
  for (const action of DEFAULT_ACTIONS) {
    if (action.id === targetActionId) continue;
    if (!scopesOverlap(targetMeta.scope, action.scope)) continue;
    const bindings = resolveActionBindings(action.id, prefs);
    if (bindings.includes(norm)) {
      conflicts.push(action);
    }
  }
  return conflicts;
}

export function findMatchingActions(
  stroke: string,
  pendingPrefix: string | null,
  activeScope: ActionScope,
  inInput: boolean,
  prefs: KeymapPrefs,
): { readonly exact?: ActionMetadata; readonly chordPrefix?: string } {
  const normStroke = normalizeKeyStroke(stroke);
  if (!normStroke) return {};

  const isEligible = (action: ActionMetadata): boolean => {
    if (action.scope !== 'global' && action.scope !== activeScope) return false;
    if (inInput && !action.allowInInput) return false;
    return true;
  };

  // Prefer view-scoped actions over global actions on exact tie.
  const orderedActions = [...DEFAULT_ACTIONS].sort((a, b) => {
    const aScore = a.scope === activeScope && activeScope !== 'global' ? 0 : 1;
    const bScore = b.scope === activeScope && activeScope !== 'global' ? 0 : 1;
    return aScore - bScore;
  });

  if (pendingPrefix) {
    const targetChord = `${pendingPrefix} ${normStroke}`;
    for (const action of orderedActions) {
      if (!isEligible(action)) continue;
      const bindings = resolveActionBindings(action.id, prefs);
      if (bindings.includes(targetChord)) {
        return { exact: action };
      }
    }
    return {};
  }

  for (const action of orderedActions) {
    if (!isEligible(action)) continue;
    const bindings = resolveActionBindings(action.id, prefs);
    if (bindings.includes(normStroke)) {
      return { exact: action };
    }
  }

  const prefixSearch = `${normStroke} `;
  for (const action of orderedActions) {
    if (!isEligible(action)) continue;
    const bindings = resolveActionBindings(action.id, prefs);
    if (bindings.some((b) => b.startsWith(prefixSearch))) {
      return { chordPrefix: normStroke };
    }
  }

  return {};
}

export function loadKeymapPrefs(): KeymapPrefs {
  if (typeof window === 'undefined') return DEFAULT_KEYMAP_PREFS;
  try {
    const raw = window.localStorage.getItem(KEYMAP_STORAGE_KEY);
    if (!raw) return DEFAULT_KEYMAP_PREFS;
    const parsed = parseImportedKeymapPrefs(raw);
    return parsed.ok ? parsed.prefs : DEFAULT_KEYMAP_PREFS;
  } catch {
    return DEFAULT_KEYMAP_PREFS;
  }
}

export function saveKeymapPrefs(prefs: KeymapPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(KEYMAP_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
}

export function parseImportedKeymapPrefs(
  rawJson: string,
): { readonly ok: true; readonly prefs: KeymapPrefs } | { readonly ok: false; readonly error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: 'JSON 格式无效，无法解析快捷键配置。' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '快捷键配置必须是 JSON 对象。' };
  }
  const obj = parsed as Record<string, unknown>;
  const rawPreset = obj['preset'];
  const preset: KeymapPresetId =
    rawPreset === 'hybrid' || rawPreset === 'vscode' || rawPreset === 'rider' ? rawPreset : 'hybrid';

  const allowShiftNativeContextMenu =
    typeof obj['allowShiftNativeContextMenu'] === 'boolean' ? obj['allowShiftNativeContextMenu'] : true;

  const overrides: Partial<Record<ActionId, readonly string[]>> = {};
  const rawOverrides = obj['overrides'];
  if (rawOverrides && typeof rawOverrides === 'object' && !Array.isArray(rawOverrides)) {
    for (const [key, val] of Object.entries(rawOverrides as Record<string, unknown>)) {
      if (!VALID_ACTION_IDS.has(key) || !Array.isArray(val)) continue;
      const cleaned = val
        .filter((item): item is string => typeof item === 'string')
        .map(normalizeBinding)
        .filter((b) => b.length > 0);
      overrides[key as ActionId] = cleaned;
    }
  }

  return {
    ok: true,
    prefs: {
      version: 1,
      preset,
      overrides,
      allowShiftNativeContextMenu,
    },
  };
}
