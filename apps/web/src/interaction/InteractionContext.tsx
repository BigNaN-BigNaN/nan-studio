import {
  createContext,
  type MutableRefObject,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  type ActiveTaskSelection,
  type SettingsSubTab,
  type StudioNavTarget,
  type StudioViewId,
  useStudio,
} from '../studio/StudioContext.js';
import { dragged } from './canvasMenu.js';
import {
  type ContextMenuItem,
  type ContextMenuProviderFn,
  type ContextMenuRequest,
  dedupeSeparators,
  resolveContextTarget,
} from './contextMenuModel.js';
import {
  type ActionId,
  type ActionScope,
  DEFAULT_KEYMAP_PREFS,
  detectIsMac,
  findMatchingActions,
  type KeymapPrefs,
  keyEventToStroke,
  loadKeymapPrefs,
  saveKeymapPrefs,
} from './keymapModel.js';

export type PaletteMode = 'everywhere' | 'commands' | 'quick-open' | 'workspaces';

export interface PaletteState {
  readonly open: boolean;
  readonly mode: PaletteMode;
  readonly returnFocusTo: HTMLElement | null;
}

export interface ContextMenuState {
  readonly x: number;
  readonly y: number;
  readonly items: readonly ContextMenuItem[];
  readonly returnFocusTo: HTMLElement | null;
  readonly planMenu?: { readonly id: string; readonly read: () => readonly ContextMenuItem[] };
}

type ActionHandlerMap = Partial<Record<ActionId, () => void | Promise<void>>>;

type CanvasSearch = () => { id: string; title: string; kind: string; locate: () => void }[];
type WorkspaceSwitchGuard = (nextId: string) => boolean;

export interface InteractionContextValue {
  readonly workspaceSwitchGuardRef: MutableRefObject<WorkspaceSwitchGuard | null>;
  readonly canvasSearchRef: MutableRefObject<CanvasSearch | null>;
  readonly prefs: KeymapPrefs;
  readonly isMac: boolean;
  readonly palette: PaletteState;
  readonly contextMenu: ContextMenuState | null;
  readonly pendingChord: string | null;
  readonly toast: string | null;
  readonly focusKeymapCounter: number;
  readonly recordingShortcutRef: MutableRefObject<boolean>;
  setRecordingShortcut(recording: boolean): void;
  updatePrefs(updater: KeymapPrefs | ((prev: KeymapPrefs) => KeymapPrefs)): void;
  resetPrefs(): void;
  openPalette(mode: PaletteMode): void;
  closePalette(restoreFocus?: boolean): void;
  closeContextMenu(restoreFocus?: boolean): void;
  openContextMenuForElement(targetEl: Element | null, x: number, y: number): void;
  executeAction(actionId: ActionId): Promise<void>;
  showToast(message: string): void;
  copyToClipboard(text: string, label?: string): Promise<boolean>;
  registerActionHandler(id: ActionId, fn: () => void | Promise<void>): () => void;
  registerContextMenuProvider(id: string, fn: ContextMenuProviderFn): () => void;
  registerQuoteHandler(fn: (text: string) => void): () => void;
}

const InteractionContext = createContext<InteractionContextValue | null>(null);

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

function isTextEditableElement(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement) {
    return !el.readOnly && !el.disabled;
  }
  if (el instanceof HTMLInputElement) {
    const t = (el.type || 'text').toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(t) && !el.readOnly && !el.disabled;
  }
  return false;
}

function isInputFocused(el: Element | null): boolean {
  if (!el) return false;
  if (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
  ) {
    return true;
  }
  return el instanceof HTMLElement && el.isContentEditable;
}

function setReactInputValue(
  el: HTMLInputElement | HTMLTextAreaElement,
  nextValue: string,
  nextCaret: number,
): void {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  if (descriptor?.set) {
    descriptor.set.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  el.focus();
  el.setSelectionRange(nextCaret, nextCaret);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function viewToScope(
  view: StudioViewId,
  activeTask: ActiveTaskSelection,
  settingsSubTab: SettingsSubTab,
): ActionScope {
  if (view === 'work') {
    return activeTask?.kind === 'chat' ? 'chat' : 'global';
  }
  if (view === 'settings') {
    return settingsSubTab === 'workspaces' ? 'workspaces' : 'settings';
  }
  if (view === 'agents') {
    return 'agents';
  }
  return 'global';
}

function getSelectedTextForElement(el: Element | null): {
  readonly text: string;
  readonly isPassword: boolean;
} {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const isPassword = el instanceof HTMLInputElement && el.type.toLowerCase() === 'password';
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    if (end > start) {
      return { text: isPassword ? '' : el.value.slice(start, end), isPassword };
    }
    return { text: '', isPassword };
  }
  const sel = window.getSelection()?.toString() ?? '';
  return { text: sel, isPassword: false };
}

export function InteractionProvider({ children }: { readonly children: ReactNode }) {
  const {
    authRequired,
    view,
    activeTask,
    settingsSubTab,
    setView,
    setSettingsSubTab,
    refresh,
    plans,
    snapshotError,
  } = useStudio();

  const [prefs, setPrefs] = useState<KeymapPrefs>(() => loadKeymapPrefs());
  const isMac = useMemo(() => detectIsMac(), []);

  const [palette, setPalette] = useState<PaletteState>({
    open: false,
    mode: 'everywhere',
    returnFocusTo: null,
  });
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [pendingChord, setPendingChord] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [focusKeymapCounter, setFocusKeymapCounter] = useState(0);

  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const authRequiredRef = useRef(authRequired);
  authRequiredRef.current = authRequired;
  const viewRef = useRef(view);
  viewRef.current = view;
  const activeTaskRef = useRef(activeTask);
  activeTaskRef.current = activeTask;
  const settingsSubTabRef = useRef(settingsSubTab);
  settingsSubTabRef.current = settingsSubTab;
  const paletteRef = useRef(palette);
  paletteRef.current = palette;
  const contextMenuRef = useRef(contextMenu);
  contextMenuRef.current = contextMenu;
  const pendingChordRef = useRef(pendingChord);
  pendingChordRef.current = pendingChord;

  const recordingShortcutRef = useRef(false);
  const chordTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const actionHandlersRef = useRef(new Map<ActionId, () => void | Promise<void>>());
  const workspaceSwitchGuardRef = useRef<WorkspaceSwitchGuard | null>(null);
  const canvasSearchRef = useRef<CanvasSearch | null>(null);
  const contextProvidersRef = useRef(new Map<string, ContextMenuProviderFn>());
  // A running plan can stop or start while its menu is open, even if its row moves to another group.
  const planMenu = contextMenu?.planMenu;
  const menuPlan = planMenu && plans.find((p) => p.id === planMenu.id);
  useEffect(() => {
    if (!planMenu) return;
    const items = menuPlan && !authRequired ? planMenu.read() : [];
    setContextMenu((prev) => {
      if (prev?.planMenu !== planMenu) return prev;
      if (!items.length) return null;
      const same =
        items.length === prev.items.length &&
        items.every((item, i) => {
          const old = prev.items[i];
          return (
            item.id === old?.id &&
            (item.kind !== 'item' ||
              (old.kind === 'item' && old.label === item.label && old.disabled === item.disabled))
          );
        });
      return same && !snapshotError ? prev : { ...prev, items };
    });
  }, [planMenu, menuPlan, authRequired, snapshotError]);
  const quoteHandlerRef = useRef<((text: string) => void) | null>(null);

  const setRecordingShortcut = useCallback((recording: boolean) => {
    recordingShortcutRef.current = recording;
  }, []);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 2400);
  }, []);

  useEffect(() => {
    return () => {
      if (chordTimerRef.current !== null) window.clearTimeout(chordTimerRef.current);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const copyToClipboard = useCallback(
    async (text: string, label = '已复制到剪贴板'): Promise<boolean> => {
      if (!text) return false;
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
          showToast(label);
          return true;
        }
      } catch {
        // Fallback below
      }
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        if (ok) {
          showToast(label);
          return true;
        }
      } catch {
        // Ignore
      }
      showToast('剪贴板写入受限，请使用 Ctrl+C 复制');
      return false;
    },
    [showToast],
  );

  const updatePrefs = useCallback((updater: KeymapPrefs | ((prev: KeymapPrefs) => KeymapPrefs)) => {
    setPrefs((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      saveKeymapPrefs(next);
      return next;
    });
  }, []);

  const resetPrefs = useCallback(() => {
    setPrefs(DEFAULT_KEYMAP_PREFS);
    saveKeymapPrefs(DEFAULT_KEYMAP_PREFS);
    showToast('已恢复默认快捷键配置');
  }, [showToast]);

  const clearPendingChord = useCallback(() => {
    if (chordTimerRef.current !== null) {
      window.clearTimeout(chordTimerRef.current);
      chordTimerRef.current = null;
    }
    setPendingChord(null);
  }, []);

  const startPendingChord = useCallback((prefix: string) => {
    if (chordTimerRef.current !== null) {
      window.clearTimeout(chordTimerRef.current);
    }
    setPendingChord(prefix);
    chordTimerRef.current = window.setTimeout(() => {
      chordTimerRef.current = null;
      setPendingChord(null);
    }, 1500);
  }, []);

  const openPalette = useCallback((mode: PaletteMode) => {
    setContextMenu(null);
    const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPalette((prev) => ({
      open: true,
      mode,
      returnFocusTo: prev.open ? prev.returnFocusTo : activeEl,
    }));
  }, []);

  const closePalette = useCallback((restoreFocus = true) => {
    setPalette((prev) => {
      if (!prev.open) return prev;
      if (restoreFocus && prev.returnFocusTo?.isConnected) {
        window.requestAnimationFrame(() => prev.returnFocusTo?.focus());
      }
      return { open: false, mode: prev.mode, returnFocusTo: null };
    });
  }, []);

  const closeContextMenu = useCallback((restoreFocus = true) => {
    setContextMenu((prev) => {
      if (!prev) return prev;
      if (restoreFocus && prev.returnFocusTo?.isConnected) {
        window.requestAnimationFrame(() => prev.returnFocusTo?.focus());
      }
      return null;
    });
  }, []);

  const registerActionHandler = useCallback((id: ActionId, fn: () => void | Promise<void>) => {
    actionHandlersRef.current.set(id, fn);
    return () => {
      if (actionHandlersRef.current.get(id) === fn) {
        actionHandlersRef.current.delete(id);
      }
    };
  }, []);

  const registerContextMenuProvider = useCallback((id: string, fn: ContextMenuProviderFn) => {
    contextProvidersRef.current.set(id, fn);
    return () => {
      if (contextProvidersRef.current.get(id) === fn) {
        contextProvidersRef.current.delete(id);
      }
    };
  }, []);

  const registerQuoteHandler = useCallback((fn: (text: string) => void) => {
    quoteHandlerRef.current = fn;
    return () => {
      if (quoteHandlerRef.current === fn) {
        quoteHandlerRef.current = null;
      }
    };
  }, []);

  const executeActionRef = useRef<(actionId: ActionId) => Promise<void>>(async () => {});

  const openContextMenuForElement = useCallback(
    (targetEl: Element | null, x: number, y: number) => {
      const target = resolveContextTarget(targetEl);
      const taskButton =
        target.kind === 'sidebar-task'
          ? (targetEl?.closest('button') ?? targetEl?.closest('[data-task-key]')?.querySelector('button'))
          : null;
      const returnFocusTo =
        taskButton ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      const { text: selectedText, isPassword } = getSelectedTextForElement(targetEl);
      const editableEl = isTextEditableElement(targetEl) ? targetEl : null;
      const isEditable = editableEl !== null;

      const preEl = targetEl?.closest('pre[data-cm-code="true"], pre');
      const codeBlockText = preEl?.textContent?.trimEnd() ?? '';

      const items: ContextMenuItem[] = [];

      // 1. Custom Edit / Selection group (replaces browser native selection menu)
      if ((selectedText.length > 0 && !isPassword) || isEditable) {
        if (selectedText.length > 0 && !isPassword) {
          items.push({
            kind: 'item',
            id: 'edit-copy',
            label: '复制',
            shortcutHint: isMac ? '⌘C' : 'Ctrl+C',
            onSelect: () => {
              void copyToClipboard(selectedText, '已复制选中文本');
            },
          });
        }
        if (isEditable && editableEl && selectedText.length > 0 && !isPassword) {
          const start = editableEl.selectionStart ?? 0;
          const end = editableEl.selectionEnd ?? 0;
          items.push({
            kind: 'item',
            id: 'edit-cut',
            label: '剪切',
            shortcutHint: isMac ? '⌘X' : 'Ctrl+X',
            onSelect: () => {
              void copyToClipboard(selectedText, '已剪切');
              const nextVal = editableEl.value.slice(0, start) + editableEl.value.slice(end);
              setReactInputValue(editableEl, nextVal, start);
            },
          });
        }
        if (isEditable && editableEl) {
          const start = editableEl.selectionStart ?? editableEl.value.length;
          const end = editableEl.selectionEnd ?? editableEl.value.length;
          items.push({
            kind: 'item',
            id: 'edit-paste',
            label: '粘贴',
            shortcutHint: isMac ? '⌘V' : 'Ctrl+V',
            onSelect: async () => {
              try {
                if (!navigator.clipboard?.readText) {
                  showToast('浏览器限制读取剪贴板，请使用 Ctrl+V 粘贴');
                  return;
                }
                const clip = await navigator.clipboard.readText();
                const nextVal = editableEl.value.slice(0, start) + clip + editableEl.value.slice(end);
                setReactInputValue(editableEl, nextVal, start + clip.length);
              } catch {
                showToast('浏览器拒绝读取剪贴板，请使用 Ctrl+V 粘贴');
              }
            },
          });
        }
        if (isEditable && editableEl) {
          items.push({
            kind: 'item',
            id: 'edit-select-all',
            label: '全选',
            shortcutHint: isMac ? '⌘A' : 'Ctrl+A',
            onSelect: () => {
              editableEl.focus();
              editableEl.select();
            },
          });
        }
        if (
          selectedText.trim().length > 0 &&
          !isPassword &&
          targetEl?.closest('[data-cm-type="chat-turn"], [data-testid="chat-messages"]') &&
          quoteHandlerRef.current
        ) {
          const quoteFn = quoteHandlerRef.current;
          const snippet = selectedText.trim();
          items.push({
            kind: 'item',
            id: 'edit-quote-chat',
            label: '引用选中内容到输入框',
            onSelect: () => quoteFn(snippet),
          });
        }
        items.push({ kind: 'separator', id: 'sep-after-edit' });
      }

      // 2. Code fence copy
      if (codeBlockText.length > 0) {
        items.push({
          kind: 'item',
          id: 'copy-code-block',
          label: '复制代码块',
          onSelect: () => {
            void copyToClipboard(codeBlockText, '已复制代码块');
          },
        });
        items.push({ kind: 'separator', id: 'sep-after-code' });
      }

      // 3. Nav tab context
      if (target.kind === 'nav-tab') {
        const targetViewId = target.viewId as StudioNavTarget;
        items.push(
          {
            kind: 'item',
            id: `nav-tab-switch-${target.viewId}`,
            label: '切换到该视图',
            onSelect: () => setView(targetViewId),
          },
          {
            kind: 'item',
            id: `nav-tab-open-new-${target.viewId}`,
            label: '在新标签页打开此视图',
            onSelect: () => {
              const url = new URL(window.location.href);
              url.searchParams.set('view', target.viewId);
              window.open(url.toString(), '_blank', 'noopener');
            },
          },
        );
        items.push({ kind: 'separator', id: 'sep-after-navtab' });
      }

      // 4. View / Entity providers
      let livePlan: ContextMenuState['planMenu'];
      if (!authRequiredRef.current) {
        const req: ContextMenuRequest = {
          target,
          selectedText,
          codeBlockText,
          isEditable,
          editableElement: editableEl,
          clientX: x,
          clientY: y,
        };
        for (const provider of contextProvidersRef.current.values()) {
          const provided = provider(req);
          if (provided && provided.length > 0) {
            if (target.kind === 'sidebar-task' && target.taskKind === 'plan') {
              const prefix = items.slice();
              livePlan = {
                id: target.id,
                read: () => dedupeSeparators([...prefix, ...(provider(req) ?? [])]),
              };
            }
            items.push(...provided);
            items.push({ kind: 'separator', id: `sep-provider-${items.length}` });
          }
        }
      }

      // Keep canvas menus local, including nested nodes, annotations and edges.
      const inCanvas = targetEl?.closest('[data-cm-type="plan-pane"], [data-cm-type="flow-pane"]');
      if (!authRequiredRef.current && !inCanvas && !targetEl?.closest('[data-cm-type="sidebar-task"]')) {
        items.push(
          {
            kind: 'item',
            id: 'global-commands',
            label: '命令面板…',
            actionId: 'palette.commands',
            onSelect: () => executeActionRef.current('palette.commands'),
          },
          {
            kind: 'item',
            id: 'global-search',
            label: '全站搜索…',
            actionId: 'palette.searchEverywhere',
            onSelect: () => executeActionRef.current('palette.searchEverywhere'),
          },
          {
            kind: 'submenu',
            id: 'global-switch-view',
            label: '切换视图',
            children: [
              {
                kind: 'item',
                id: 'global-nav-home',
                label: '工作台',
                actionId: 'nav.home',
                onSelect: () => executeActionRef.current('nav.home'),
              },
              {
                kind: 'item',
                id: 'global-nav-workspaces',
                label: '工作区',
                actionId: 'nav.workspaces',
                onSelect: () => executeActionRef.current('nav.workspaces'),
              },
              {
                kind: 'item',
                id: 'global-nav-agents',
                label: '资产中心',
                actionId: 'nav.agents',
                onSelect: () => executeActionRef.current('nav.agents'),
              },
              {
                kind: 'item',
                id: 'global-nav-chat',
                label: '单聊',
                actionId: 'nav.chat',
                onSelect: () => executeActionRef.current('nav.chat'),
              },
              {
                kind: 'item',
                id: 'global-nav-canvas',
                label: '规划图',
                actionId: 'nav.canvas',
                onSelect: () => executeActionRef.current('nav.canvas'),
              },
              {
                kind: 'item',
                id: 'global-nav-assistant',
                label: '规划助理设置',
                actionId: 'nav.assistant',
                onSelect: () => executeActionRef.current('nav.assistant'),
              },
              {
                kind: 'item',
                id: 'global-nav-settings',
                label: '设置',
                actionId: 'nav.settings',
                onSelect: () => executeActionRef.current('nav.settings'),
              },
            ],
          },
          {
            kind: 'item',
            id: 'global-refresh',
            label: '刷新工作台状态',
            actionId: 'app.refresh',
            onSelect: () => executeActionRef.current('app.refresh'),
          },
          {
            kind: 'item',
            id: 'global-keymap',
            label: '快捷键设置…',
            actionId: 'nav.keymap',
            onSelect: () => executeActionRef.current('nav.keymap'),
          },
        );
      }

      const finalItems = dedupeSeparators(
        inCanvas ? items.map((item) => ({ ...item, canvas: true })) : items,
      );
      if (finalItems.length === 0) {
        setContextMenu(null);
        return;
      }

      setPalette((prev) => (prev.open ? { ...prev, open: false } : prev));
      setContextMenu({
        x,
        y,
        items: finalItems,
        returnFocusTo,
        ...(livePlan ? { planMenu: livePlan } : {}),
      });
    },
    [copyToClipboard, isMac, setView, showToast],
  );

  const executeAction = useCallback(
    async (actionId: ActionId): Promise<void> => {
      if (authRequiredRef.current) return;

      switch (actionId) {
        case 'palette.searchEverywhere':
          openPalette('everywhere');
          return;
        case 'palette.commands':
          openPalette('commands');
          return;
        case 'palette.quickOpen':
          openPalette('quick-open');
          return;
        case 'nav.workspaces':
          setView('workspaces');
          return;
        case 'nav.agents':
          setView('agents');
          return;
        case 'nav.chat':
          setView('chat');
          return;
        case 'nav.canvas':
          setView('canvas');
          return;
        case 'nav.assistant':
          setView('assistant');
          return;
        case 'nav.settings':
          setView('settings');
          return;
        case 'nav.keymap':
          setView('settings');
          setSettingsSubTab('keymap');
          setFocusKeymapCounter((c) => c + 1);
          return;
        case 'app.refresh':
          await refresh();
          showToast('已刷新工作台状态');
          return;
        case 'app.openContextMenu': {
          const activeEl = document.activeElement;
          if (activeEl instanceof HTMLElement && activeEl !== document.body) {
            const rect = activeEl.getBoundingClientRect();
            openContextMenuForElement(activeEl, Math.round(rect.left + 12), Math.round(rect.bottom + 4));
          } else {
            openContextMenuForElement(
              document.body,
              Math.round(window.innerWidth / 2),
              Math.round(window.innerHeight / 3),
            );
          }
          return;
        }
        case 'app.dismiss': {
          if (contextMenuRef.current) {
            closeContextMenu(true);
            return;
          }
          if (paletteRef.current.open) {
            closePalette(true);
            return;
          }
          if (pendingChordRef.current) {
            clearPendingChord();
            return;
          }
          const activeEl = document.activeElement;
          if (isInputFocused(activeEl) && activeEl instanceof HTMLElement) {
            activeEl.blur();
          }
          return;
        }
        default: {
          const handler = actionHandlersRef.current.get(actionId);
          if (handler) {
            await handler();
          }
        }
      }
    },
    [
      clearPendingChord,
      closeContextMenu,
      closePalette,
      openContextMenuForElement,
      openPalette,
      refresh,
      setSettingsSubTab,
      setView,
      showToast,
    ],
  );

  executeActionRef.current = executeAction;

  // Global right-click takeover
  useEffect(() => {
    const controller = new AbortController();
    const opts = { capture: true, signal: controller.signal };
    let press:
      | { x: number; y: number; down: boolean; moved: boolean; pending: MouseEvent | null; shown: boolean }
      | undefined;
    const show = (ev: MouseEvent) =>
      openContextMenuForElement(ev.target instanceof Element ? ev.target : null, ev.clientX, ev.clientY);
    document.addEventListener(
      'pointerdown',
      (ev) => {
        press =
          ev.button === 2 &&
          ev.target instanceof Element &&
          ev.target.closest('[data-cm-type="plan-pane"],[data-cm-type="flow-pane"]')
            ? { x: ev.clientX, y: ev.clientY, down: true, moved: false, pending: null, shown: false }
            : undefined;
      },
      opts,
    );
    const track = (ev: MouseEvent) => {
      if (press?.down && dragged(press, { x: ev.clientX, y: ev.clientY })) press.moved = true;
    };
    document.addEventListener('pointermove', track, opts);
    // React Flow pans on mousemove. Keep sub-threshold right clicks stationary.
    window.addEventListener(
      'mousemove',
      (ev) => {
        if (press?.down && ev.buttons & 2) {
          track(ev);
          if (!press.moved) ev.stopImmediatePropagation();
        }
      },
      opts,
    );
    document.addEventListener(
      'pointerup',
      (ev) => {
        if (!press || ev.button !== 2) return;
        track(ev);
        press.down = false;
        if (press.pending && !press.moved) {
          show(press.pending);
          press.shown = true;
        }
      },
      opts,
    );
    window.addEventListener(
      'blur',
      () => {
        press = undefined;
      },
      opts,
    );
    document.addEventListener(
      'pointercancel',
      () => {
        press = undefined;
      },
      opts,
    );
    document.addEventListener(
      'contextmenu',
      (ev) => {
        if (prefsRef.current.allowShiftNativeContextMenu && ev.shiftKey) return;
        ev.preventDefault();
        ev.stopPropagation();
        if (press && ev.button === 2) {
          if (press.shown || press.moved || dragged(press, { x: ev.clientX, y: ev.clientY })) return;
          if (press.down) {
            press.pending = ev;
            return;
          }
          press.shown = true;
        }
        show(ev);
      },
      opts,
    );
    return () => controller.abort();
  }, [openContextMenuForElement]);

  // Global keyboard shortcuts + Double Shift + Chord tracker
  useEffect(() => {
    let shiftDownAlone = false;
    let lastShiftTapMs = 0;

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (recordingShortcutRef.current || document.querySelector('dialog[open]')) return;

      if (ev.key === 'Shift' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        if (!ev.repeat) {
          shiftDownAlone = true;
        }
        return;
      }
      shiftDownAlone = false;

      if (authRequiredRef.current) return;

      // Escape layered handling (respect existing view modals/popovers when no interaction overlay is open)
      if (ev.key === 'Escape' && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey) {
        if (contextMenuRef.current) return;
        if (paletteRef.current.open) {
          ev.preventDefault();
          closePalette(true);
          return;
        }
        if (pendingChordRef.current) {
          ev.preventDefault();
          clearPendingChord();
          return;
        }
        const hasOpenModalOrPopover = Boolean(
          document.querySelector(
            '[role="dialog"], .modal-backdrop, .model-select-popover, .more-menu-popover',
          ),
        );
        if (document.activeElement?.closest('[data-handles-escape], .canvas-panel')) return;
        if (!hasOpenModalOrPopover && isInputFocused(document.activeElement)) {
          ev.preventDefault();
          (document.activeElement as HTMLElement).blur();
        }
        return;
      }

      // When context menu is open, let ContextMenuOverlay handle navigation keys
      if (contextMenuRef.current) {
        return;
      }

      const stroke = keyEventToStroke(ev, isMac);
      if (!stroke) return;

      // When command palette is open, only allow palette-switching / dismiss shortcuts globally
      if (paletteRef.current.open) {
        const match = findMatchingActions(stroke, pendingChordRef.current, 'global', true, prefsRef.current);
        if (
          match.exact &&
          (match.exact.id === 'palette.commands' ||
            match.exact.id === 'palette.quickOpen' ||
            match.exact.id === 'palette.searchEverywhere')
        ) {
          ev.preventDefault();
          clearPendingChord();
          void executeAction(match.exact.id);
        }
        return;
      }

      // The view behind a modal must not react to keys typed in it.
      if (document.querySelector('[aria-modal="true"]')) return;

      const inInput = isInputFocused(document.activeElement);
      const activeScope = viewToScope(viewRef.current, activeTaskRef.current, settingsSubTabRef.current);
      const match = findMatchingActions(
        stroke,
        pendingChordRef.current,
        activeScope,
        inInput,
        prefsRef.current,
      );

      if (match.exact) {
        ev.preventDefault();
        clearPendingChord();
        void executeAction(match.exact.id);
        return;
      }
      if (match.chordPrefix) {
        ev.preventDefault();
        startPendingChord(match.chordPrefix);
        return;
      }
      if (pendingChordRef.current) {
        clearPendingChord();
      }
    };

    const onKeyUp = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (recordingShortcutRef.current) return;
      if (ev.key !== 'Shift') {
        shiftDownAlone = false;
        return;
      }
      if (!shiftDownAlone || ev.ctrlKey || ev.metaKey || ev.altKey) {
        shiftDownAlone = false;
        return;
      }
      shiftDownAlone = false;
      if (authRequiredRef.current) return;

      const now = Date.now();
      if (lastShiftTapMs > 0 && now - lastShiftTapMs <= 320) {
        lastShiftTapMs = 0;
        const inInput = isInputFocused(document.activeElement);
        const activeScope = viewToScope(viewRef.current, activeTaskRef.current, settingsSubTabRef.current);
        const match = findMatchingActions('Double+Shift', null, activeScope, inInput, prefsRef.current);
        if (match.exact) {
          clearPendingChord();
          void executeAction(match.exact.id);
        }
      } else {
        lastShiftTapMs = now;
      }
    };

    const onBlur = () => {
      shiftDownAlone = false;
      lastShiftTapMs = 0;
      clearPendingChord();
    };

    window.addEventListener('keydown', onKeyDown, { capture: true });
    window.addEventListener('keyup', onKeyUp, { capture: true });
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
      window.removeEventListener('keyup', onKeyUp, { capture: true });
      window.removeEventListener('blur', onBlur);
    };
  }, [clearPendingChord, closePalette, executeAction, isMac, startPendingChord]);

  return (
    <InteractionContext.Provider
      value={{
        prefs,
        isMac,
        palette,
        contextMenu,
        pendingChord,
        toast,
        focusKeymapCounter,
        recordingShortcutRef,
        setRecordingShortcut,
        updatePrefs,
        resetPrefs,
        openPalette,
        closePalette,
        closeContextMenu,
        openContextMenuForElement,
        executeAction,
        showToast,
        copyToClipboard,
        registerActionHandler,
        canvasSearchRef,
        workspaceSwitchGuardRef,
        registerContextMenuProvider,
        registerQuoteHandler,
      }}
    >
      {children}
    </InteractionContext.Provider>
  );
}

export function useInteraction(): InteractionContextValue {
  const ctx = useContext(InteractionContext);
  if (!ctx) throw new Error('useInteraction must be used within InteractionProvider');
  return ctx;
}

export function useWorkspaceSwitchGuard(guard: WorkspaceSwitchGuard | null): void {
  const { workspaceSwitchGuardRef } = useInteraction();
  useEffect(() => {
    if (!guard) return;
    workspaceSwitchGuardRef.current = guard;
    return () => {
      if (workspaceSwitchGuardRef.current === guard) workspaceSwitchGuardRef.current = null;
    };
  }, [workspaceSwitchGuardRef, guard]);
}

export function useRegisterActionHandlers(handlers: ActionHandlerMap): void {
  const { registerActionHandler } = useInteraction();
  const latestRef = useRef(handlers);
  latestRef.current = handlers;
  const keySignature = Object.keys(handlers).sort().join('|');

  useEffect(() => {
    const keys = keySignature ? (keySignature.split('|') as ActionId[]) : [];
    const unsubs = keys.map((id) =>
      registerActionHandler(id, () => {
        const fn = latestRef.current[id];
        return fn ? fn() : undefined;
      }),
    );
    return () => {
      for (const u of unsubs) u();
    };
  }, [keySignature, registerActionHandler]);
}

export function useRegisterContextMenuProvider(id: string, fn: ContextMenuProviderFn): void {
  const { registerContextMenuProvider } = useInteraction();
  const latestRef = useRef(fn);
  latestRef.current = fn;

  useEffect(() => {
    return registerContextMenuProvider(id, (req) => latestRef.current(req));
  }, [id, registerContextMenuProvider]);
}

export function useRegisterQuoteHandler(fn: (text: string) => void): void {
  const { registerQuoteHandler } = useInteraction();
  const latestRef = useRef(fn);
  latestRef.current = fn;

  useEffect(() => {
    return registerQuoteHandler((text) => latestRef.current(text));
  }, [registerQuoteHandler]);
}
