import { describe, expect, it } from 'vitest';
import {
  BUILTIN_THEMES,
  isSafeCssColor,
  isSafeFontFaceUrl,
  isSafeFontFamily,
  resolveActiveTheme,
  resolveThemeCssVars,
  selectThemePalette,
  THEME_PALETTES,
  type ThemeCatalogEntry,
  type ThemeConfig,
  validateThemeConfig,
} from './theme.js';

function cloneBase(): ThemeConfig {
  return structuredClone(BUILTIN_THEMES[0]!) as ThemeConfig;
}

describe('theme config schema, security & resolution', () => {
  it('[WEB-N05] defaults to light teal and retains saved presets outside the gallery', () => {
    expect(resolveActiveTheme({ systemPrefersDark: true }).theme.id).toBe('studio-teal-light');
    expect(THEME_PALETTES.map((p) => p.name)).toEqual(['青瓷绿', '星云蓝', '极简墨']);
    for (const activeId of ['studio-indigo-light', 'studio-amber-dark', 'graphite-amber', 'slate-blue']) {
      const saved = resolveActiveTheme({ settings: { mode: 'preset', activeId }, systemPrefersDark: false });
      expect(saved.theme.id).toBe(activeId);
      expect(saved.fallbackReason).toBeUndefined();
    }
  });

  it('[WEB-N05] [PLAN-B30] keeps the canvas preference when selecting a palette and following the system', () => {
    for (const palette of THEME_PALETTES) {
      const previous = { mode: 'preset', simplifyCanvasOnZoomOut: true, darkId: 'slate-blue' } as const;
      const system = selectThemePalette(previous, palette, 'system');
      expect(system.simplifyCanvasOnZoomOut).toBe(true);
      for (const display of ['light', 'dark'] as const) {
        const fixed = selectThemePalette(system, palette, display);
        const id = `studio-${palette.key}-${display}`;
        expect(resolveActiveTheme({ settings: fixed, systemPrefersDark: display === 'light' }).theme.id).toBe(
          id,
        );
        expect(resolveActiveTheme({ settings: system, systemPrefersDark: display === 'dark' }).theme.id).toBe(
          id,
        );
      }
    }
  });

  it('[WEB-N05] uses the same system font for headings and UI in every preset', () => {
    for (const { typography } of BUILTIN_THEMES) {
      expect(typography.fontDisplay).toBe(typography.fontUi);
      expect(typography.fontUi).toContain('system-ui');
      expect(typography.fontUi).toContain('PingFang SC');
      expect(typography.fontMono).toContain('monospace');
    }
  });

  it('validates all builtin themes cleanly', () => {
    expect(BUILTIN_THEMES.length).toBeGreaterThanOrEqual(3);
    for (const theme of BUILTIN_THEMES) {
      const res = validateThemeConfig(theme, { expectedId: theme.id });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.warnings).toHaveLength(0);
        expect(res.config.id).toBe(theme.id);
      }
    }
  });

  it('rejects CSS injection in colors, font families, lengths, and fontFaceUrls', () => {
    expect(isSafeCssColor('#12141a')).toBe(true);
    expect(isSafeCssColor('rgba(230, 162, 60, 0.5)')).toBe(true);
    expect(isSafeCssColor('oklch(0.7 0.15 70)')).toBe(true);
    expect(isSafeCssColor('transparent')).toBe(true);
    expect(isSafeCssColor('#12141a; color: red')).toBe(false);
    expect(isSafeCssColor('url(https://evil.test/x)')).toBe(false);
    expect(isSafeCssColor('expression(alert(1))')).toBe(false);

    expect(isSafeFontFamily('"IBM Plex Sans", "微软雅黑", sans-serif')).toBe(true);
    expect(isSafeFontFamily('Inter; } body { display: none')).toBe(false);
    expect(isSafeFontFamily('Inter <script>')).toBe(false);

    expect(isSafeFontFaceUrl('https://fonts.example.com/css2?family=Inter')).toBe(true);
    expect(isSafeFontFaceUrl('/assets/fonts/custom.css')).toBe(true);
    expect(isSafeFontFaceUrl('http://insecure.example.com/f.css')).toBe(false);
    expect(isSafeFontFaceUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeFontFaceUrl('//evil.example.com/f.css')).toBe(false);

    const badColor = cloneBase();
    const resColor = validateThemeConfig({
      ...badColor,
      colors: { ...badColor.colors, accent: '#fff; background: url(x)' },
    });
    expect(resColor.ok).toBe(false);

    const badTypo = cloneBase();
    const resSize = validateThemeConfig({
      ...badTypo,
      typography: { ...badTypo.typography, baseSizePx: 40, lineHeight: 3 },
    });
    expect(resSize.ok).toBe(false);

    const resMismatch = validateThemeConfig(cloneBase(), { expectedId: 'other-id' });
    expect(resMismatch.ok).toBe(false);
    if (!resMismatch.ok) {
      expect(resMismatch.diagnostics[0]?.code).toBe('CONFIG_ID_MISMATCH');
    }
  });

  it('derives CSS variables cleanly for dark and light themes without overrides', () => {
    const base = cloneBase();
    const noOvColors = { ...base.colors };
    delete (noOvColors as { overrides?: unknown }).overrides;
    const darkTheme: ThemeConfig = { ...base, colors: noOvColors };
    const darkVars = resolveThemeCssVars(darkTheme);
    expect(darkVars['--color-scheme']).toBe('dark');
    expect(darkVars['--ok-text']).toContain('#ffffff');
    expect(darkVars['--font-size-base']).toBe('13px');

    const lightBase = structuredClone(BUILTIN_THEMES[1]!) as ThemeConfig;
    const lightNoOv = { ...lightBase.colors };
    delete (lightNoOv as { overrides?: unknown }).overrides;
    const lightVars = resolveThemeCssVars({ ...lightBase, colors: lightNoOv });
    expect(lightVars['--color-scheme']).toBe('light');
    expect(lightVars['--ok-text']).toContain('#000000');
  });

  it('resolves preset, system, external, env override, and fallback cleanly', () => {
    const catalog: ThemeCatalogEntry[] = BUILTIN_THEMES.map((t) => ({
      id: t.id,
      status: 'valid',
      layer: 'builtin',
      etag: 'e1',
      config: t,
      diagnostics: [],
    }));

    const sysLight = resolveActiveTheme({
      settings: { mode: 'system', lightId: 'paper-amber', darkId: 'slate-blue' },
      themes: catalog,
      systemPrefersDark: false,
    });
    expect(sysLight.theme.id).toBe('paper-amber');

    const sysDark = resolveActiveTheme({
      settings: { mode: 'system', lightId: 'paper-amber', darkId: 'slate-blue' },
      themes: catalog,
      systemPrefersDark: true,
    });
    expect(sysDark.theme.id).toBe('slate-blue');

    const extConfig: ThemeConfig = { ...cloneBase(), id: 'my-ext', name: 'My External' };
    const extEntry: ThemeCatalogEntry = {
      id: 'external',
      status: 'valid',
      layer: 'external',
      etag: 'ext1',
      sourcePath: '/tmp/my-ext.json',
      config: extConfig,
      diagnostics: [],
    };
    const extActive = resolveActiveTheme({
      settings: { mode: 'external', externalPath: '/tmp/my-ext.json' },
      themes: catalog,
      externalTheme: extEntry,
      systemPrefersDark: true,
    });
    expect(extActive.theme.id).toBe('my-ext');
    expect(extActive.source).toBe('external');

    const envOverride = resolveActiveTheme({
      settings: { mode: 'preset', activeId: 'paper-amber' },
      themes: catalog,
      externalTheme: extEntry,
      themeEnvOverridePath: '/tmp/my-ext.json',
      systemPrefersDark: false,
    });
    expect(envOverride.theme.id).toBe('my-ext');

    const fallback = resolveActiveTheme({
      settings: { mode: 'preset', activeId: 'non-existent' },
      themes: catalog,
      systemPrefersDark: true,
    });
    expect(fallback.theme.id).toBe('studio-teal-light');
    expect(fallback.fallbackReason).toBeTruthy();
  });
});
