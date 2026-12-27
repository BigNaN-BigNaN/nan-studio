import type { RemoteStudioClient } from '@nan-studio/client';
import {
  BUILTIN_THEMES,
  type ConfigSnapshotPublic,
  DEFAULT_DARK_THEME_ID,
  DEFAULT_LIGHT_THEME_ID,
  DEFAULT_THEME_SETTINGS,
  type ThemeCatalogEntry,
  type ThemeConfig,
  type ThemeLayer,
  type ThemeMode,
  type ThemeSettings,
  validateThemeConfig,
} from '@nan-studio/protocol';
import { type ChangeEvent, useEffect, useRef, useState } from 'react';

const MODE_LABELS: Readonly<Record<ThemeMode, string>> = {
  preset: '固定主题',
  system: '跟随系统',
  external: '外部配置文件',
};

const LAYER_LABELS: Readonly<Record<ThemeLayer, string>> = {
  builtin: '内置',
  global: '全局自定义',
  external: '外部文件',
};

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
  const mode: ThemeMode = themeSettings.mode ?? 'preset';
  const catalog: readonly ThemeCatalogEntry[] =
    config.themes && config.themes.length > 0
      ? config.themes
      : BUILTIN_THEMES.map((t) => ({
          id: t.id,
          status: 'valid' as const,
          layer: 'builtin' as const,
          etag: '',
          config: t,
          diagnostics: [],
        }));

  const validThemes = catalog.filter(
    (entry): entry is ThemeCatalogEntry & { readonly config: ThemeConfig } =>
      entry.status === 'valid' && Boolean(entry.config),
  );
  const invalidThemes = catalog.filter((entry) => entry.status === 'invalid');

  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [externalPathInput, setExternalPathInput] = useState(themeSettings.externalPath ?? '');
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorText, setEditorText] = useState(() => JSON.stringify(activeTheme, null, 2));
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setExternalPathInput(themeSettings.externalPath ?? '');
  }, [themeSettings.externalPath]);

  const persistThemeSettings = async (nextTheme: ThemeSettings, toast: string) => {
    setSaving(true);
    setErrorMsg('');
    try {
      const nextSettings = {
        ...config.settings,
        theme: nextTheme,
      };
      const res = await client.putConfig(
        'settings',
        'settings',
        JSON.stringify(nextSettings, null, 2),
        config.settingsEtag,
      );
      if (!res.ok) {
        setErrorMsg(res.error.message);
        return;
      }
      onStatus(toast);
      await onSaved();
    } finally {
      setSaving(false);
    }
  };

  const handleModeChange = (nextMode: ThemeMode) => {
    if (nextMode === mode) return;
    const nextSettings: ThemeSettings = {
      ...themeSettings,
      mode: nextMode,
      ...(nextMode === 'preset' && !themeSettings.activeId ? { activeId: activeTheme.id } : {}),
      ...(nextMode === 'system'
        ? {
            lightId: themeSettings.lightId ?? DEFAULT_LIGHT_THEME_ID,
            darkId: themeSettings.darkId ?? DEFAULT_DARK_THEME_ID,
          }
        : {}),
    };
    void persistThemeSettings(nextSettings, `已切换外观模式：${MODE_LABELS[nextMode]}`);
  };

  const handleSelectPreset = (themeId: string, themeName: string) => {
    const nextSettings: ThemeSettings = {
      ...themeSettings,
      mode: 'preset',
      activeId: themeId,
    };
    void persistThemeSettings(nextSettings, `已应用主题：${themeName}`);
  };

  const handleSystemPairChange = (key: 'lightId' | 'darkId', value: string) => {
    const nextSettings: ThemeSettings = {
      ...themeSettings,
      mode: 'system',
      lightId: key === 'lightId' ? value : (themeSettings.lightId ?? DEFAULT_LIGHT_THEME_ID),
      darkId: key === 'darkId' ? value : (themeSettings.darkId ?? DEFAULT_DARK_THEME_ID),
    };
    void persistThemeSettings(nextSettings, '已更新跟随系统主题映射');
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
    void persistThemeSettings(nextSettings, `已绑定外部主题配置：${trimmed}`);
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
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch (cause) {
      setErrorMsg(`主题 JSON 解析失败：${cause instanceof Error ? cause.message : '语法错误'}`);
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
      const nextSettings: ThemeSettings = {
        ...themeSettings,
        mode: 'preset',
        activeId: checked.config.id,
      };
      const setRes = await client.putConfig(
        'settings',
        'settings',
        JSON.stringify({ ...config.settings, theme: nextSettings }, null, 2),
        config.settingsEtag,
      );
      if (!setRes.ok) {
        setErrorMsg(setRes.error.message);
        return;
      }
      setEditorText(formatted);
      onStatus(`已导入并应用主题：${checked.config.name}（${checked.config.id}）`);
      await onSaved();
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEditorTheme = async () => {
    setErrorMsg('');
    let parsed: unknown;
    try {
      parsed = JSON.parse(editorText);
    } catch (cause) {
      setErrorMsg(`JSON 解析失败：${cause instanceof Error ? cause.message : '语法错误'}`);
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
      const setRes = await client.putConfig(
        'settings',
        'settings',
        JSON.stringify(
          {
            ...config.settings,
            theme: { ...themeSettings, mode: 'preset', activeId: checked.config.id },
          },
          null,
          2,
        ),
        config.settingsEtag,
      );
      if (!setRes.ok) {
        setErrorMsg(setRes.error.message);
        return;
      }
      setEditorText(formatted);
      onStatus(`已保存并应用自定义主题：${checked.config.name}`);
      await onSaved();
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteGlobalTheme = async (entry: ThemeCatalogEntry) => {
    setSaving(true);
    setErrorMsg('');
    try {
      const delRes = await client.deleteConfig('themes', entry.id, entry.etag || '*');
      if (!delRes.ok) {
        setErrorMsg(delRes.error.message);
        return;
      }
      if (themeSettings.activeId === entry.id) {
        await client.putConfig(
          'settings',
          'settings',
          JSON.stringify(
            {
              ...config.settings,
              theme: { ...themeSettings, activeId: DEFAULT_DARK_THEME_ID },
            },
            null,
            2,
          ),
          config.settingsEtag,
        );
      }
      onStatus(`已删除自定义主题：${entry.id}`);
      await onSaved();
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

  const lightChoices = validThemes;
  const darkChoices = validThemes;
  const selectedActiveId = themeSettings.activeId ?? activeTheme.id;

  return (
    <section className="card col" style={{ gap: 10 }} data-testid="settings-theme-panel">
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <div className="col" style={{ gap: 2 }}>
          <span className="section-title">外观、主题与统一视觉配置</span>
          <span className="muted">
            将全局配色、字体栈、字号与圆角收束为单一 JSON 配置，支持内置预设、跟随系统及外部配置文件热更新。
          </span>
        </div>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          <span className="pill accent" data-testid="theme-active-badge">
            当前：{activeTheme.name}（{LAYER_LABELS[activeThemeSource]}）
          </span>
          <span className="pill mono">{activeTheme.colorScheme === 'dark' ? '深色' : '浅色'}</span>
        </div>
      </div>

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

      {errorMsg && (
        <div className="notice-banner error" data-testid="theme-error-banner">
          {errorMsg}
        </div>
      )}

      {/* Mode Switch */}
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <div className="row" style={{ gap: 6 }}>
          {(['preset', 'system', 'external'] as const).map((m) => (
            <button
              key={m}
              type="button"
              data-testid={`theme-mode-${m}`}
              className={mode === m ? 'btn-amber-solid' : ''}
              disabled={saving}
              onClick={() => handleModeChange(m)}
            >
              {MODE_LABELS[m]}
            </button>
          ))}
        </div>

        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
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
            导入外部 JSON
          </button>
          <button type="button" data-testid="theme-export-btn" onClick={handleExportCurrent}>
            导出当前配置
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
            {editorOpen ? '收起主题 JSON 编辑' : '编辑 / 新建自定义主题'}
          </button>
        </div>
      </div>

      <div className="card-subtle row canvas-appearance">
        <div className="col" style={{ gap: 3 }}>
          <strong>画布 · 缩小时精简节点信息</strong>
          <span className="muted">缩放低于 60% 时，仅保留节点类型、标题、状态和附件入口。</span>
        </div>
        <button
          type="button"
          role="switch"
          className="canvas-density-switch"
          aria-label="缩小时精简节点信息"
          aria-checked={!!themeSettings.simplifyCanvasOnZoomOut}
          disabled={saving}
          onClick={() =>
            void persistThemeSettings(
              { ...themeSettings, simplifyCanvasOnZoomOut: !themeSettings.simplifyCanvasOnZoomOut },
              '已更新画布显示设置',
            )
          }
        />
      </div>

      {/* System mode selector */}
      {mode === 'system' && (
        <div
          className="card-subtle row"
          style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}
        >
          <span className="muted">
            当前系统偏好：
            <strong style={{ color: 'var(--text)' }}>{systemPrefersDark ? '深色' : '浅色'}</strong>
          </span>
          <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
            <label className="row" style={{ gap: 6 }}>
              <span className="muted">浅色主题</span>
              <select
                data-testid="theme-system-light-select"
                disabled={saving}
                value={themeSettings.lightId ?? DEFAULT_LIGHT_THEME_ID}
                onChange={(ev) => handleSystemPairChange('lightId', ev.target.value)}
              >
                {lightChoices.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.config.name} ({t.id})
                  </option>
                ))}
              </select>
            </label>
            <label className="row" style={{ gap: 6 }}>
              <span className="muted">深色主题</span>
              <select
                data-testid="theme-system-dark-select"
                disabled={saving}
                value={themeSettings.darkId ?? DEFAULT_DARK_THEME_ID}
                onChange={(ev) => handleSystemPairChange('darkId', ev.target.value)}
              >
                {darkChoices.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.config.name} ({t.id})
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      )}

      {/* External path binding */}
      {mode === 'external' && (
        <div className="card-subtle col" style={{ gap: 8 }} data-testid="theme-external-box">
          <div className="col" style={{ gap: 2 }}>
            <span style={{ fontWeight: 600 }}>本机外部主题 JSON 文件路径（保存即热更新）</span>
            <span className="muted">
              指向任意合法的主题 JSON（例如 <span className="mono">D:\dotfiles\nan-theme.json</span>
              ），外部编辑器保存文件后界面将自动刷新应用。
            </span>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <input
              className="mono"
              style={{ flex: 1, minWidth: 260 }}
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
              已监听并加载外部主题：<strong>{config.externalTheme.config.name}</strong>（
              <span className="mono">{config.externalTheme.sourcePath}</span>）
            </div>
          )}
        </div>
      )}

      {/* Theme Preset / Global Catalog Grid */}
      <div className="theme-card-grid">
        {validThemes.map((entry) => {
          const t = entry.config;
          const isActive =
            mode === 'preset'
              ? selectedActiveId === t.id && !config.themeEnvOverridePath
              : activeTheme.id === t.id;
          return (
            <div
              key={t.id}
              className={`theme-card ${isActive ? 'active' : ''}`}
              data-testid={`theme-card-${t.id}`}
            >
              <div className="row" style={{ justifyContent: 'space-between', gap: 6 }}>
                <strong style={{ fontFamily: t.typography.fontDisplay }}>{t.name}</strong>
                <span className="pill">{LAYER_LABELS[entry.layer]}</span>
              </div>

              <div className="theme-swatch-row" aria-hidden="true">
                <span className="theme-swatch" style={{ background: t.colors.bg }} title="背景" />
                <span className="theme-swatch" style={{ background: t.colors.surface }} title="面板" />
                <span className="theme-swatch" style={{ background: t.colors.accent }} title="强调色" />
                <span className="theme-swatch" style={{ background: t.colors.text }} title="文字" />
                <span className="muted mono" style={{ marginLeft: 'auto', fontSize: 'var(--font-size-xs)' }}>
                  {t.colorScheme === 'dark' ? '深色' : '浅色'} · {t.typography.baseSizePx ?? 13}px
                </span>
              </div>

              <div
                className="theme-typo-preview"
                style={{
                  background: t.colors.bg,
                  color: t.colors.text,
                  fontFamily: t.typography.fontUi,
                }}
              >
                <span>界面 AaBb 中文</span>
                <span style={{ fontFamily: t.typography.fontMono, color: t.colors.accent }}>0xFF</span>
              </div>

              {t.description && <span className="muted">{t.description}</span>}

              <div className="row" style={{ justifyContent: 'space-between', marginTop: 'auto' }}>
                <button
                  type="button"
                  className={isActive && mode === 'preset' ? 'btn-amber-outline' : ''}
                  data-testid={`theme-select-btn-${t.id}`}
                  disabled={saving}
                  onClick={() => handleSelectPreset(t.id, t.name)}
                >
                  {isActive && mode === 'preset' ? '当前使用' : '切换为此主题'}
                </button>
                {entry.layer === 'global' && (
                  <button
                    type="button"
                    className="danger"
                    data-testid={`theme-delete-btn-${t.id}`}
                    disabled={saving}
                    onClick={() => void handleDeleteGlobalTheme(entry)}
                  >
                    删除
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {invalidThemes.length > 0 && (
        <div className="notice-banner warn">
          以下全局主题文件存在格式或校验错误（已自动跳过）：
          {invalidThemes.map((t) => `${t.id}: ${t.diagnostics.map((d) => d.message).join('、')}`).join('；')}
        </div>
      )}

      {/* Inline Theme JSON Editor */}
      {editorOpen && (
        <div className="card-subtle col" style={{ gap: 8 }} data-testid="theme-json-editor-box">
          <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <span className="muted">
              修改 <span className="mono">id</span> 可另存为新主题（写入全局{' '}
              <span className="mono">themes/&lt;id&gt;.json</span>）；保持与已有自定义主题同{' '}
              <span className="mono">id</span> 则更新该主题。
            </span>
            <button
              type="button"
              className="primary"
              data-testid="theme-json-save-btn"
              disabled={saving}
              onClick={() => void handleSaveEditorTheme()}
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
    </section>
  );
}
