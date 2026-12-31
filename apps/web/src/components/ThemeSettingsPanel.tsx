import type { RemoteStudioClient } from '@nan-studio/client';
import {
  type ConfigSnapshotPublic,
  DEFAULT_DARK_THEME_ID,
  DEFAULT_LIGHT_THEME_ID,
  DEFAULT_THEME_SETTINGS,
  selectThemePalette,
  THEME_PALETTES,
  type ThemeCatalogEntry,
  type ThemeColorScheme,
  type ThemeConfig,
  type ThemeLayer,
  type ThemeSettings,
  validateThemeConfig,
} from '@nan-studio/protocol';
import { type ChangeEvent, useEffect, useRef, useState } from 'react';

import { RemoveDialog } from './assets/RemoveDialog.js';
import { IconCheck, IconChevronDown } from './Icons.js';
import { StudioIcon } from './StudioVisuals.js';

const displayModes = [
  ['light', '浅色', 'sun'],
  ['dark', '深色', 'appearance'],
  ['system', '跟随系统', 'monitor'],
] as const;

function WorkbenchPreview({ theme }: { readonly theme: ThemeConfig }) {
  const c = theme.colors;
  return (
    <svg className="theme-preview" viewBox="0 0 264 132" aria-hidden="true">
      <defs>
        <pattern id={theme.id} width="9" height="9" patternUnits="userSpaceOnUse">
          <circle cx="2" cy="2" r="0.85" fill={c.muted} opacity=".35" />
        </pattern>
      </defs>
      <rect width="264" height="132" fill={c.canvasBg} />
      <rect width="264" height="132" fill={`url(#${theme.id})`} />
      <rect width="58" height="132" fill={c.surface2} />
      <path d="M58 0v132" stroke={c.border} />
      <rect x="7" y="9" width="44" height="12" rx="3" fill={c.accent} />
      <path d="M25 15h8m-4-4v8" stroke={c.accentContrast} strokeWidth="1.4" />
      <rect x="5" y="45" width="48" height="16" rx="4" fill={c.accent} opacity=".13" />
      {[34, 53, 72, 91, 110].map((y, i) => (
        <g key={y} fill={i === 1 ? c.accent : c.muted} opacity={i === 1 ? 1 : 0.45}>
          <rect x="10" y={y - 3} width="6" height="6" rx="1.5" />
          <rect x="21" y={y - 1.5} width={i % 2 ? 25 : 18} height="3" rx="1.5" />
        </g>
      ))}
      <path
        d="M137 66C165 66 156 35 184 35M137 66C165 66 156 97 184 97"
        stroke={c.accent}
        strokeWidth="1.8"
        fill="none"
      />
      {[
        [76, 51],
        [184, 20],
        [184, 82],
      ].map(([x, y], i) => (
        <g key={y} transform={`translate(${x} ${y})`}>
          <rect
            width="61"
            height="30"
            rx="5"
            fill={c.surface}
            stroke={i ? c.borderStrong : c.accent}
            strokeWidth="1.5"
          />
          <rect x="8" y="7" width="8" height="8" rx="2" fill={c.accent} />
          <rect x="21" y="9" width="29" height="4" rx="2" fill={c.textSecondary} opacity=".75" />
          <rect x="8" y="20" width="34" height="3" rx="1.5" fill={c.muted} opacity=".4" />
          <circle cx={i ? 0 : 61} cy="15" r="3" fill={c.accent} />
        </g>
      ))}
    </svg>
  );
}

export interface ThemeSettingsPanelProps {
  readonly client: RemoteStudioClient;
  readonly config: ConfigSnapshotPublic;
  readonly activeTheme: ThemeConfig;
  readonly activeThemeSource: ThemeLayer;
  readonly activeThemeFallbackReason?: string;
  readonly systemPrefersDark: boolean;
  readonly onStatus: (msg: string) => void;
  readonly onSaved: () => Promise<void>;
}

export function ThemeSettingsPanel({
  client,
  config,
  activeTheme,
  activeThemeSource,
  activeThemeFallbackReason,
  systemPrefersDark,
  onStatus,
  onSaved,
}: ThemeSettingsPanelProps) {
  const themeSettings: ThemeSettings = config.settings.theme ?? DEFAULT_THEME_SETTINGS;
  const display = themeSettings.mode === 'system' ? 'system' : activeTheme.colorScheme;
  const scheme = display === 'system' ? (systemPrefersDark ? 'dark' : 'light') : display;
  const selected =
    activeThemeSource === 'builtin' ? THEME_PALETTES.find((p) => p[scheme].id === activeTheme.id) : undefined;
  const catalog = config.themes ?? [];
  const customThemes = catalog.filter((entry) => entry.layer === 'global' && entry.status === 'valid');
  const invalidThemes = catalog.filter((entry) => entry.status === 'invalid');

  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [externalPathInput, setExternalPathInput] = useState(themeSettings.externalPath ?? '');
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorText, setEditorText] = useState(() => JSON.stringify(activeTheme, null, 2));
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (errorMsg) errorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [errorMsg]);

  useEffect(() => {
    setExternalPathInput(themeSettings.externalPath ?? '');
  }, [themeSettings.externalPath]);

  const persistThemeSettings = async (theme: ThemeSettings, toast?: string) => {
    setSaving(true);
    setErrorMsg('');
    try {
      const res = await client.putConfig(
        'settings',
        'settings',
        JSON.stringify({ ...config.settings, theme }, null, 2),
        config.settingsEtag,
      );
      if (!res.ok) {
        setErrorMsg(res.error.message);
        return;
      }
      if (toast) onStatus(toast);
      await onSaved();
    } finally {
      setSaving(false);
    }
  };

  const changeDisplay = (next: ThemeColorScheme | 'system') => {
    if (next === display) return;
    if (selected) {
      void persistThemeSettings(selectThemePalette(themeSettings, selected, next));
      return;
    }
    // A custom or historical theme need not have a matching opposite variant.
    if (next === 'system') {
      void persistThemeSettings({ ...themeSettings, mode: 'system' });
    } else {
      const activeId =
        next === 'light'
          ? (themeSettings.lightId ?? DEFAULT_LIGHT_THEME_ID)
          : (themeSettings.darkId ?? DEFAULT_DARK_THEME_ID);
      void persistThemeSettings({ ...themeSettings, mode: 'preset', activeId });
    }
  };

  const handleBindExternalPath = () => {
    const trimmed = externalPathInput.trim();
    if (!trimmed) {
      setErrorMsg('请输入本机外部主题 JSON 文件路径');
      return;
    }
    const nextSettings: ThemeSettings = {
      ...themeSettings,
      mode: 'external',
      externalPath: trimmed,
    };
    void persistThemeSettings(nextSettings);
  };

  const handleImportFile = async (ev: ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    setErrorMsg('');
    let rawText: string;
    try {
      rawText = await file.text();
    } catch {
      setErrorMsg('读取所选 JSON 文件失败');
      return;
    }
    await saveCustomTheme(rawText);
  };

  const saveCustomTheme = async (rawText: string) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      setErrorMsg('主题 JSON 格式错误，请检查引号、逗号和括号。');
      return;
    }
    const checked = validateThemeConfig(parsed);
    if (!checked.ok) {
      setErrorMsg(`主题配置校验失败：${checked.diagnostics.map((d) => d.message).join('；')}`);
      return;
    }
    setSaving(true);
    try {
      const existing = catalog.find((t) => t.id === checked.config.id && t.layer === 'global');
      const formatted = JSON.stringify(checked.config, null, 2);
      const putRes = await client.putConfig('themes', checked.config.id, formatted, existing?.etag ?? '*');
      if (!putRes.ok) {
        setErrorMsg(putRes.error.message);
        return;
      }
      setEditorText(formatted);
      await persistThemeSettings(
        { ...themeSettings, mode: 'preset', activeId: checked.config.id },
        '已保存并应用自定义主题',
      );
    } finally {
      setSaving(false);
    }
  };

  const [confirmRemove, setConfirmRemove] = useState<ThemeCatalogEntry | null>(null);
  const handleDeleteGlobalTheme = async (entry: ThemeCatalogEntry) => {
    setSaving(true);
    setErrorMsg('');
    try {
      const delRes = await client.deleteConfig('themes', entry.id, entry.etag || '*');
      if (!delRes.ok) {
        setErrorMsg(delRes.error.message);
        return;
      }
      if ([themeSettings.activeId, themeSettings.lightId, themeSettings.darkId].includes(entry.id)) {
        await persistThemeSettings(
          {
            ...themeSettings,
            ...(themeSettings.activeId === entry.id ? { activeId: DEFAULT_LIGHT_THEME_ID } : {}),
            ...(themeSettings.lightId === entry.id ? { lightId: DEFAULT_LIGHT_THEME_ID } : {}),
            ...(themeSettings.darkId === entry.id ? { darkId: DEFAULT_DARK_THEME_ID } : {}),
          },
          '已删除自定义主题',
        );
      } else {
        onStatus('已删除自定义主题');
        await onSaved();
      }
    } finally {
      setSaving(false);
    }
  };

  const handleExportCurrent = () => {
    const json = JSON.stringify(activeTheme, null, 2);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeTheme.id}.theme.json`;
    a.click();
    URL.revokeObjectURL(url);
    onStatus(`已导出当前主题配置：${activeTheme.id}.theme.json`);
  };

  return (
    <section className="card appearance-panel" data-testid="settings-theme-panel">
      {confirmRemove && (
        <RemoveDialog
          title={`删除主题「${confirmRemove.config?.name ?? confirmRemove.id}」？`}
          confirmLabel="确认删除"
          confirmTestId="theme-confirm-remove"
          busy={saving}
          onCancel={() => setConfirmRemove(null)}
          onConfirm={() => {
            setConfirmRemove(null);
            void handleDeleteGlobalTheme(confirmRemove);
          }}
        >
          主题文件会被删除，无法撤销。正在使用它的外观设置会恢复为默认主题。
        </RemoveDialog>
      )}
      {config.themeEnvOverridePath && (
        <div className="notice-banner ask" data-testid="theme-env-override-banner">
          当前由环境变量 <span className="mono">NAN_STUDIO_THEME_FILE</span> 强制接管主题：
          <span className="mono">{config.themeEnvOverridePath}</span>
        </div>
      )}

      {activeThemeFallbackReason && (
        <div className="notice-banner warn" data-testid="theme-fallback-banner">
          {activeThemeFallbackReason}
        </div>
      )}

      <div className="appearance-group">
        <h2>显示模式</h2>
        <fieldset className="nan-seg appearance-modes" aria-label="显示模式">
          {displayModes.map(([key, label, icon]) => (
            <button
              key={key}
              type="button"
              data-testid={`theme-mode-${key}`}
              className={`nan-seg-btn ${display === key ? 'active' : ''}`}
              aria-pressed={display === key}
              disabled={saving || !!config.themeEnvOverridePath}
              onClick={() => changeDisplay(key)}
            >
              <StudioIcon name={icon} />
              {label}
            </button>
          ))}
        </fieldset>
      </div>
      <div className="appearance-group">
        <h2>主题配色</h2>
        <div className="theme-card-grid">
          {THEME_PALETTES.map((palette) => {
            const active = selected === palette;
            const theme = palette[scheme];
            return (
              <button
                type="button"
                key={palette.key}
                data-testid={`theme-card-${palette.key}`}
                className="theme-card"
                aria-pressed={active}
                disabled={saving || !!config.themeEnvOverridePath}
                onClick={() => void persistThemeSettings(selectThemePalette(themeSettings, palette, display))}
              >
                <WorkbenchPreview theme={theme} />
                <span className="theme-caption">
                  <span className="theme-dot" style={{ background: theme.colors.accent }} />
                  {palette.name}
                  {palette.light.id === DEFAULT_LIGHT_THEME_ID && <span className="theme-default">默认</span>}
                  {active && (
                    <span className="theme-check">
                      <IconCheck />
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
        {!selected && (
          <span className="muted" data-testid="theme-active-badge">
            当前主题：{activeTheme.name}
          </span>
        )}
      </div>
      <div className="appearance-group">
        <h2>画布</h2>
        <div className="row canvas-appearance">
          <div>
            <div>缩小时精简节点信息</div>
            <span className="muted">缩放低于 60% 时生效</span>
          </div>
          <button
            type="button"
            role="switch"
            className="canvas-density-switch"
            aria-label="缩小时精简节点信息"
            aria-checked={!!themeSettings.simplifyCanvasOnZoomOut}
            disabled={saving}
            onClick={() =>
              void persistThemeSettings({
                ...themeSettings,
                simplifyCanvasOnZoomOut: !themeSettings.simplifyCanvasOnZoomOut,
              })
            }
          />
        </div>
      </div>
      {errorMsg && (
        <div role="alert" ref={errorRef} className="notice-banner error" data-testid="theme-error-banner">
          {errorMsg}
        </div>
      )}
      <details className="appearance-group theme-advanced">
        <summary data-testid="theme-advanced">
          高级设置
          <IconChevronDown />
        </summary>
        <div className="col">
          <div className="row">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              style={{ display: 'none' }}
              data-testid="theme-import-file-input"
              onChange={(ev) => void handleImportFile(ev)}
            />
            <button
              type="button"
              data-testid="theme-import-btn"
              disabled={saving}
              onClick={() => fileInputRef.current?.click()}
            >
              导入主题
            </button>
            <button type="button" data-testid="theme-export-btn" onClick={handleExportCurrent}>
              导出当前主题
            </button>
            <button
              type="button"
              data-testid="theme-editor-toggle-btn"
              onClick={() => {
                if (!editorOpen) {
                  setEditorText(JSON.stringify(activeTheme, null, 2));
                }
                setEditorOpen((prev) => !prev);
              }}
            >
              {editorOpen ? '收起编辑器' : '编辑自定义主题'}
            </button>
          </div>
          {invalidThemes.length > 0 && (
            <div className="notice-banner warn">
              以下全局主题文件存在格式或校验错误（已自动跳过）：
              {invalidThemes
                .map((t) => `${t.id}: ${t.diagnostics.map((d) => d.message).join('、')}`)
                .join('；')}
            </div>
          )}

          {editorOpen && (
            <div className="card-subtle col" style={{ gap: 8 }} data-testid="theme-json-editor-box">
              <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                <span className="muted">
                  修改 <span className="mono">id</span> 可另存为新主题，保留原值将更新同名配置。
                </span>
                <button
                  type="button"
                  className="primary"
                  data-testid="theme-json-save-btn"
                  disabled={saving}
                  onClick={() => void saveCustomTheme(editorText)}
                >
                  保存并应用主题 JSON
                </button>
              </div>
              <textarea
                className="mono"
                rows={16}
                data-testid="theme-json-textarea"
                value={editorText}
                onChange={(ev) => setEditorText(ev.target.value)}
              />
            </div>
          )}

          {customThemes.map((entry) => (
            <div key={entry.id} className="row">
              <button
                type="button"
                data-testid={`theme-custom-${entry.id}`}
                aria-pressed={activeThemeSource === 'global' && activeTheme.id === entry.id}
                disabled={saving}
                onClick={() =>
                  void persistThemeSettings({ ...themeSettings, mode: 'preset', activeId: entry.id })
                }
              >
                {entry.config?.name}
              </button>
              <button
                type="button"
                className="danger"
                disabled={saving}
                data-testid={`theme-delete-btn-${entry.id}`}
                onClick={() => setConfirmRemove(entry)}
              >
                删除
              </button>
            </div>
          ))}
          {themeSettings.mode === 'system' && (
            <div className="row">
              {(['lightId', 'darkId'] as const).map((key) => (
                <label key={key} className="row">
                  {key === 'lightId' ? '浅色主题' : '深色主题'}
                  <select
                    disabled={saving}
                    data-testid={key === 'lightId' ? 'theme-system-light-select' : 'theme-system-dark-select'}
                    value={
                      themeSettings[key] ??
                      (key === 'lightId' ? DEFAULT_LIGHT_THEME_ID : DEFAULT_DARK_THEME_ID)
                    }
                    onChange={(event) =>
                      void persistThemeSettings({ ...themeSettings, [key]: event.target.value })
                    }
                  >
                    {catalog
                      .filter((entry) => entry.status === 'valid')
                      .map((entry) => (
                        <option key={entry.id} value={entry.id}>
                          {entry.config?.name}
                        </option>
                      ))}
                  </select>
                </label>
              ))}
            </div>
          )}
          <strong>外部配置</strong>
          <div className="row" data-testid="theme-external-box">
            <input
              className="mono"
              aria-label="外部主题文件路径"
              data-testid="theme-external-path-input"
              placeholder="输入本机主题 JSON 绝对路径..."
              value={externalPathInput}
              disabled={saving}
              onChange={(ev) => setExternalPathInput(ev.target.value)}
            />
            <button
              type="button"
              className="btn-amber-solid"
              data-testid="theme-external-bind-btn"
              disabled={saving}
              onClick={handleBindExternalPath}
            >
              绑定并应用
            </button>
          </div>
          {config.externalTheme?.status === 'invalid' && (
            <div className="notice-banner error" data-testid="theme-external-error">
              外部主题加载失败：
              {config.externalTheme.diagnostics.map((d) => d.message).join('；')}
            </div>
          )}
          {config.externalTheme?.status === 'valid' && config.externalTheme.config && (
            <div className="notice-banner ok" data-testid="theme-external-ok">
              已加载外部主题：<strong>{config.externalTheme.config.name}</strong>
            </div>
          )}
        </div>
      </details>
    </section>
  );
}
