import { type ChangeEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useInteraction } from '../../interaction/InteractionContext.js';
import {
  type ActionId,
  type ActionMetadata,
  type ActionScope,
  DEFAULT_ACTIONS,
  detectBindingConflicts,
  formatBindingForDisplay,
  isBrowserReservedBinding,
  type KeymapPresetId,
  keyEventToStroke,
  parseImportedKeymapPrefs,
  resolveActionBindings,
} from '../../interaction/keymapModel.js';

const PRESET_LABELS: readonly { readonly id: KeymapPresetId; readonly label: string }[] = [
  { id: 'hybrid', label: '混合默认（VS Code + Rider）' },
  { id: 'vscode', label: 'VS Code 风格' },
  { id: 'rider', label: 'Rider 风格' },
];

const SCOPE_LABELS: Readonly<Record<ActionScope, string>> = {
  global: '全局',
  chat: '单聊',
  workspaces: '工作区',
  agents: '智能体',
  settings: '设置',
};

export interface KeymapSettingsPanelProps {
  readonly onStatus?: (msg: string) => void;
  readonly highlighted?: boolean;
}

export function KeymapSettingsPanel({ onStatus, highlighted = false }: KeymapSettingsPanelProps) {
  const { prefs, isMac, updatePrefs, resetPrefs, setRecordingShortcut, copyToClipboard, showToast } =
    useInteraction();

  const [searchText, setSearchText] = useState('');
  const [searchByKey, setSearchByKey] = useState(false);
  const [editingAction, setEditingAction] = useState<ActionMetadata | null>(null);
  const [recordedStrokes, setRecordedStrokes] = useState<readonly string[]>([]);
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState('');

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const recorderBoxRef = useRef<HTMLDivElement | null>(null);

  const notify = (msg: string) => {
    showToast(msg);
    onStatus?.(msg);
  };

  // Pause global shortcuts whenever shortcut recorder or key-search capture is active
  useEffect(() => {
    const active = editingAction !== null || searchByKey;
    setRecordingShortcut(active);
    return () => setRecordingShortcut(false);
  }, [editingAction, searchByKey, setRecordingShortcut]);

  useEffect(() => {
    if (!editingAction) return;
    window.requestAnimationFrame(() => recorderBoxRef.current?.focus());
  }, [editingAction]);

  // Capture key for "search by keystroke" mode
  useEffect(() => {
    if (!searchByKey) return;
    let shiftAlone = false;
    let lastShiftMs = 0;

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Shift' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        if (!ev.repeat) shiftAlone = true;
        return;
      }
      shiftAlone = false;
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.key === 'Escape' && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey) {
        setSearchByKey(false);
        return;
      }
      const stroke = keyEventToStroke(ev, isMac);
      if (stroke) {
        setSearchText(formatBindingForDisplay(stroke, isMac));
        setSearchByKey(false);
      }
    };

    const onKeyUp = (ev: KeyboardEvent) => {
      if (ev.key !== 'Shift' || !shiftAlone) {
        shiftAlone = false;
        return;
      }
      shiftAlone = false;
      const now = Date.now();
      if (lastShiftMs > 0 && now - lastShiftMs <= 320) {
        lastShiftMs = 0;
        setSearchText(formatBindingForDisplay('Double+Shift', isMac));
        setSearchByKey(false);
      } else {
        lastShiftMs = now;
      }
    };

    window.addEventListener('keydown', onKeyDown, { capture: true });
    window.addEventListener('keyup', onKeyUp, { capture: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
      window.removeEventListener('keyup', onKeyUp, { capture: true });
    };
  }, [isMac, searchByKey]);

  // Capture keystrokes inside the inline Shortcut Recorder modal
  useEffect(() => {
    if (!editingAction) return;
    let shiftAlone = false;
    let lastShiftMs = 0;

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Shift' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        if (!ev.repeat) shiftAlone = true;
        return;
      }
      shiftAlone = false;

      // Let clicks/Tab inside modal work normally only if no modifiers? Better: capture all strokes except Escape cancel when empty
      if (ev.key === 'Escape' && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey) {
        ev.preventDefault();
        ev.stopPropagation();
        setEditingAction(null);
        setRecordedStrokes([]);
        return;
      }

      const stroke = keyEventToStroke(ev, isMac);
      if (!stroke) return;
      ev.preventDefault();
      ev.stopPropagation();

      setRecordedStrokes((prev) => {
        if (prev.length === 1 && prev[0] !== 'Double+Shift') {
          return [prev[0]!, stroke];
        }
        return [stroke];
      });
    };

    const onKeyUp = (ev: KeyboardEvent) => {
      if (ev.key !== 'Shift' || !shiftAlone || ev.ctrlKey || ev.metaKey || ev.altKey) {
        shiftAlone = false;
        return;
      }
      shiftAlone = false;
      const now = Date.now();
      if (lastShiftMs > 0 && now - lastShiftMs <= 320) {
        lastShiftMs = 0;
        setRecordedStrokes(['Double+Shift']);
      } else {
        lastShiftMs = now;
      }
    };

    window.addEventListener('keydown', onKeyDown, { capture: true });
    window.addEventListener('keyup', onKeyUp, { capture: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
      window.removeEventListener('keyup', onKeyUp, { capture: true });
    };
  }, [editingAction, isMac]);

  const candidateBinding = recordedStrokes.join(' ');
  const reservedInfo = useMemo(
    () => (candidateBinding ? isBrowserReservedBinding(candidateBinding, isMac) : { reserved: false }),
    [candidateBinding, isMac],
  );
  const conflicts = useMemo(
    () =>
      editingAction && candidateBinding && !reservedInfo.reserved
        ? detectBindingConflicts(prefs, editingAction.id, candidateBinding)
        : [],
    [candidateBinding, editingAction, prefs, reservedInfo.reserved],
  );

  const filteredActions = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return DEFAULT_ACTIONS;
    return DEFAULT_ACTIONS.filter((action) => {
      const bindings = resolveActionBindings(action.id, prefs);
      const bindingText = bindings
        .flatMap((b) => [b, formatBindingForDisplay(b, isMac)])
        .join(' ')
        .toLowerCase();
      return (
        action.title.toLowerCase().includes(q) ||
        action.id.toLowerCase().includes(q) ||
        action.category.toLowerCase().includes(q) ||
        action.keywords.some((k) => k.toLowerCase().includes(q)) ||
        bindingText.includes(q)
      );
    });
  }, [isMac, prefs, searchText]);

  const openRecorder = (action: ActionMetadata) => {
    setEditingAction(action);
    const current = resolveActionBindings(action.id, prefs);
    const first = current[0];
    setRecordedStrokes(first ? first.split(' ') : []);
  };

  const handleSaveBinding = (clearConflicts: boolean) => {
    if (!editingAction || !candidateBinding || reservedInfo.reserved) return;
    updatePrefs((prev) => {
      const nextOverrides: Partial<Record<ActionId, readonly string[]>> = { ...prev.overrides };
      if (clearConflicts) {
        for (const c of conflicts) {
          const existing = resolveActionBindings(c.id, prev).filter((b) => b !== candidateBinding);
          nextOverrides[c.id] = existing;
        }
      }
      const prevBindings = resolveActionBindings(editingAction.id, prev).filter(
        (b) => b !== candidateBinding,
      );
      nextOverrides[editingAction.id] = [candidateBinding, ...prevBindings.slice(0, 1)];
      return { ...prev, overrides: nextOverrides };
    });
    notify(`已更新「${editingAction.title}」快捷键`);
    setEditingAction(null);
    setRecordedStrokes([]);
  };

  const handleClearActionBinding = () => {
    if (!editingAction) return;
    updatePrefs((prev) => ({
      ...prev,
      overrides: {
        ...prev.overrides,
        [editingAction.id]: [],
      },
    }));
    notify(`已清空「${editingAction.title}」快捷键`);
    setEditingAction(null);
    setRecordedStrokes([]);
  };

  const handleResetOne = (action: ActionMetadata) => {
    updatePrefs((prev) => {
      const nextOverrides = { ...prev.overrides };
      delete nextOverrides[action.id];
      return { ...prev, overrides: nextOverrides };
    });
    notify(`已恢复「${action.title}」默认快捷键`);
  };

  const handleExportJson = () => {
    const json = JSON.stringify(prefs, null, 2);
    void copyToClipboard(json, '已复制快捷键 JSON 配置到剪贴板');
    try {
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'nan-studio-keymap.json';
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      // Clipboard copy already succeeded
    }
  };

  const handleImportSubmit = () => {
    const parsed = parseImportedKeymapPrefs(importText);
    if (!parsed.ok) {
      setImportError(parsed.error);
      return;
    }
    updatePrefs(parsed.prefs);
    setImportOpen(false);
    setImportText('');
    setImportError('');
    notify('已导入自定义快捷键配置');
  };

  const handleImportFile = async (ev: ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      setImportText(text);
      const parsed = parseImportedKeymapPrefs(text);
      if (parsed.ok) {
        updatePrefs(parsed.prefs);
        setImportOpen(false);
        setImportError('');
        notify(`已从 ${file.name} 导入快捷键配置`);
      } else {
        setImportError(parsed.error);
      }
    } catch {
      setImportError('读取配置文件失败');
    }
  };

  return (
    <section
      id="settings-keymap-section"
      className={`card col ${highlighted ? 'keymap-highlight' : ''}`}
      style={{ gap: 12 }}
      data-testid="settings-keymap-panel"
    >
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <div className="col" style={{ gap: 2 }}>
          <span className="section-title">快捷键与右键接管（Rider / VS Code 风格）</span>
          <span className="muted">
            支持单键、双段和弦（如 <span className="mono">Ctrl+K Ctrl+S</span>）与双击
            Shift；改键配置实时生效并保存在本地浏览器。
          </span>
        </div>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <button type="button" data-testid="keymap-export-btn" onClick={handleExportJson}>
            导出 JSON
          </button>
          <button
            type="button"
            data-testid="keymap-import-btn"
            onClick={() => {
              setImportOpen((p) => !p);
              setImportError('');
            }}
          >
            导入 JSON
          </button>
          <button type="button" data-testid="keymap-reset-all-btn" onClick={resetPrefs}>
            全部恢复默认
          </button>
        </div>
      </div>

      {/* Preset & Context Menu Escape Hatch */}
      <div className="card-subtle row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <span className="muted" style={{ fontSize: 12 }}>
            键位预设：
          </span>
          {PRESET_LABELS.map((p) => (
            <button
              key={p.id}
              type="button"
              data-testid={`keymap-preset-${p.id}`}
              className={prefs.preset === p.id ? 'btn-amber-solid' : ''}
              onClick={() => {
                updatePrefs((prev) => ({ ...prev, preset: p.id }));
                notify(`已切换预设：${p.label}`);
              }}
            >
              {p.label}
            </button>
          ))}
        </div>

        <label className="row" style={{ gap: 6, cursor: 'pointer', fontSize: 12 }}>
          <input
            type="checkbox"
            data-testid="keymap-shift-native-toggle"
            checked={prefs.allowShiftNativeContextMenu}
            onChange={(ev) => {
              const checked = ev.target.checked;
              updatePrefs((prev) => ({ ...prev, allowShiftNativeContextMenu: checked }));
              notify(checked ? '已开启 Shift+右键 呼出浏览器原生菜单' : '已禁用浏览器原生右键逃生舱');
            }}
          />
          <span>允许 Shift + 右键 呼出浏览器原生菜单（调试用）</span>
        </label>
      </div>

      {/* Search & Filter */}
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <input
          type="text"
          style={{ flex: 1, minWidth: 220 }}
          data-testid="keymap-search-input"
          placeholder="搜索命令名称、Action ID 或快捷键..."
          value={searchText}
          onChange={(ev) => setSearchText(ev.target.value)}
        />
        <button
          type="button"
          data-testid="keymap-search-by-key-btn"
          className={searchByKey ? 'btn-amber-solid' : ''}
          onClick={() => setSearchByKey((p) => !p)}
        >
          {searchByKey ? '请按下任意按键（Esc 取消）…' : '按按键反查'}
        </button>
        {searchText && (
          <button type="button" onClick={() => setSearchText('')}>
            清空筛选
          </button>
        )}
      </div>

      {importOpen && (
        <div className="card-subtle col" style={{ gap: 8 }} data-testid="keymap-import-box">
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 600 }}>导入快捷键配置 JSON</span>
            <div className="row" style={{ gap: 6 }}>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                style={{ display: 'none' }}
                onChange={(ev) => void handleImportFile(ev)}
              />
              <button type="button" onClick={() => fileInputRef.current?.click()}>
                从文件选择…
              </button>
            </div>
          </div>
          <textarea
            className="mono"
            rows={5}
            placeholder="粘贴导出的 JSON 配置..."
            value={importText}
            onChange={(ev) => setImportText(ev.target.value)}
          />
          {importError && <div className="notice-banner error">{importError}</div>}
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" onClick={() => setImportOpen(false)}>
              取消
            </button>
            <button type="button" className="btn-amber-solid" onClick={handleImportSubmit}>
              应用导入配置
            </button>
          </div>
        </div>
      )}

      {/* Keymap Table */}
      <div className="keymap-table-wrap">
        <table className="keymap-table">
          <thead>
            <tr>
              <th className="keymap-th">分类</th>
              <th className="keymap-th">命令</th>
              <th className="keymap-th">作用域</th>
              <th className="keymap-th">快捷键</th>
              <th className="keymap-th" style={{ textAlign: 'right' }}>
                操作
              </th>
            </tr>
          </thead>
          <tbody>
            {filteredActions.length === 0 ? (
              <tr>
                <td colSpan={5} className="keymap-td muted" style={{ textAlign: 'center', padding: 14 }}>
                  未找到匹配的快捷键条目
                </td>
              </tr>
            ) : (
              filteredActions.map((action) => {
                const bindings = resolveActionBindings(action.id, prefs);
                const isCustom = prefs.overrides[action.id] !== undefined;
                return (
                  <tr key={action.id} className="keymap-tr" data-testid={`keymap-row-${action.id}`}>
                    <td className="keymap-td">
                      <span className="pill">{action.category}</span>
                    </td>
                    <td className="keymap-td">
                      <div className="col" style={{ gap: 1 }}>
                        <span>{action.title}</span>
                        <span className="mono muted" style={{ fontSize: 11 }}>
                          {action.id}
                        </span>
                      </div>
                    </td>
                    <td className="keymap-td">
                      <span className="pill">{SCOPE_LABELS[action.scope]}</span>
                    </td>
                    <td className="keymap-td">
                      <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                        {bindings.length === 0 ? (
                          <span className="muted">未绑定</span>
                        ) : (
                          bindings.map((b) => (
                            <kbd key={b} className="keymap-kbd-chip mono">
                              {formatBindingForDisplay(b, isMac)}
                            </kbd>
                          ))
                        )}
                        {isCustom && <span className="pill accent">已自定义</span>}
                      </div>
                    </td>
                    <td className="keymap-td" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <div className="row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                        <button
                          type="button"
                          data-testid={`keymap-edit-${action.id}`}
                          onClick={() => openRecorder(action)}
                        >
                          修改
                        </button>
                        {isCustom && (
                          <button
                            type="button"
                            data-testid={`keymap-reset-${action.id}`}
                            onClick={() => handleResetOne(action)}
                          >
                            恢复默认
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Shortcut Recorder Modal */}
      {editingAction && (
        <div className="modal-backdrop">
          <button
            type="button"
            className="modal-scrim-btn"
            aria-label="关闭快捷键录制"
            onClick={() => {
              setEditingAction(null);
              setRecordedStrokes([]);
            }}
          />
          <div
            ref={recorderBoxRef}
            tabIndex={-1}
            className="card keymap-recorder col"
            role="dialog"
            aria-modal="true"
            data-testid="keymap-recorder"
          >
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="section-title">录制快捷键：{editingAction.title}</span>
              <button
                type="button"
                onClick={() => {
                  setEditingAction(null);
                  setRecordedStrokes([]);
                }}
              >
                取消
              </button>
            </div>

            <div className="muted" style={{ fontSize: 12 }}>
              直接按下目标组合键；如需双段和弦（如 <span className="mono">Ctrl+K Ctrl+S</span>
              ），请连续按两组键；也可连续轻敲两次 <span className="mono">Shift</span>。按{' '}
              <span className="mono">Esc</span> 退出录制。
            </div>

            <div className="keymap-recorder-preview" data-testid="keymap-recorder-preview">
              {candidateBinding ? (
                <kbd className="keymap-kbd-chip keymap-kbd-lg mono">
                  {formatBindingForDisplay(candidateBinding, isMac)}
                </kbd>
              ) : (
                <span className="muted">等待按键输入…</span>
              )}
            </div>

            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <button type="button" onClick={() => setRecordedStrokes(['Double+Shift'])}>
                设为双击 Shift
              </button>
              <button type="button" onClick={() => setRecordedStrokes([])}>
                重新录制
              </button>
            </div>

            {reservedInfo.reserved && (
              <div className="notice-banner error" data-testid="keymap-reserved-error">
                无法绑定：{reservedInfo.reason}
              </div>
            )}

            {conflicts.length > 0 && (
              <div className="notice-banner warn" data-testid="keymap-conflict-warn">
                与以下同作用域命令冲突：{conflicts.map((c) => `「${c.title}」`).join('、')}
              </div>
            )}

            <div className="row" style={{ justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" data-testid="keymap-recorder-clear" onClick={handleClearActionBinding}>
                清空此命令绑定
              </button>
              {conflicts.length > 0 && !reservedInfo.reserved ? (
                <>
                  <button
                    type="button"
                    data-testid="keymap-recorder-save-keep"
                    onClick={() => handleSaveBinding(false)}
                  >
                    保留冲突并保存
                  </button>
                  <button
                    type="button"
                    className="btn-amber-solid"
                    data-testid="keymap-recorder-save"
                    onClick={() => handleSaveBinding(true)}
                  >
                    保存并清空冲突项
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="btn-amber-solid"
                  data-testid="keymap-recorder-save"
                  disabled={!candidateBinding || reservedInfo.reserved}
                  onClick={() => handleSaveBinding(false)}
                >
                  保存快捷键
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
