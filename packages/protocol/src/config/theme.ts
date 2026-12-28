import type { ConfigDiagnostic } from './types.js';

export type ThemeColorScheme = 'dark' | 'light';
export type ThemeMode = 'preset' | 'system' | 'external';
export type ThemeLayer = 'builtin' | 'global' | 'external';

export interface ThemeColorOverrides {
  readonly okText?: string;
  readonly waitText?: string;
  readonly askText?: string;
  readonly dangerText?: string;
  readonly scrim?: string;
  readonly shadowColor?: string;
  readonly gridDot?: string;
  readonly gridLine?: string;
  readonly edgeDefault?: string;
}

export interface ThemeColors {
  readonly bg: string;
  readonly surface: string;
  readonly surface2: string;
  readonly surfaceHover: string;
  readonly surfaceInset: string;
  readonly topbar: string;
  readonly canvasBg: string;

  readonly text: string;
  readonly textSecondary: string;
  readonly muted: string;

  readonly accent: string;
  readonly accentHover: string;
  readonly accentContrast: string;

  readonly ok: string;
  readonly wait: string;
  readonly gate: string;
  readonly ask: string;
  readonly danger: string;
  readonly draft: string;

  readonly border: string;
  readonly borderStrong: string;
  readonly borderDashed: string;

  readonly overrides?: ThemeColorOverrides;
}

export interface ThemeTypography {
  readonly fontDisplay: string;
  readonly fontUi: string;
  readonly fontMono: string;
  readonly baseSizePx?: number;
  readonly lineHeight?: number;
  readonly fontFaceUrls?: readonly string[];
}

export interface ThemeRadius {
  readonly sm?: string;
  readonly md?: string;
  readonly lg?: string;
}

export interface ThemeConfig {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly colorScheme: ThemeColorScheme;
  readonly colors: ThemeColors;
  readonly typography: ThemeTypography;
  readonly radius?: ThemeRadius;
}

export interface ThemeSettings {
  readonly simplifyCanvasOnZoomOut?: boolean;
  readonly mode: ThemeMode;
  readonly activeId?: string;
  readonly lightId?: string;
  readonly darkId?: string;
  readonly externalPath?: string;
}

export interface ThemeCatalogEntry {
  readonly id: string;
  readonly status: 'valid' | 'invalid';
  readonly layer: ThemeLayer;
  readonly etag: string;
  readonly sourcePath?: string;
  readonly config?: ThemeConfig;
  readonly rawJson?: string;
  readonly diagnostics: readonly ConfigDiagnostic[];
}

export const THEME_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const DEFAULT_DARK_THEME_ID = 'studio-teal-dark';
export const DEFAULT_LIGHT_THEME_ID = 'studio-teal-light';

export const DEFAULT_THEME_SETTINGS: ThemeSettings = {
  mode: 'preset',
  activeId: DEFAULT_LIGHT_THEME_ID,
  lightId: DEFAULT_LIGHT_THEME_ID,
  darkId: DEFAULT_DARK_THEME_ID,
};

const SYSTEM_FONT =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';

const DEFAULT_TYPOGRAPHY: ThemeTypography = {
  fontDisplay: SYSTEM_FONT,
  fontUi: SYSTEM_FONT,
  fontMono: '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  baseSizePx: 13,
  lineHeight: 1.48,
};

const DEFAULT_RADIUS: ThemeRadius = {
  sm: '3px',
  md: '5px',
  lg: '6px',
};

const legacyThemes: readonly ThemeConfig[] = [
  {
    schemaVersion: 1,
    id: 'graphite-amber',
    name: '石墨琥珀',
    description: '深色仪表盘配色与等宽工程字体',
    colorScheme: 'dark',
    colors: {
      bg: '#12141a',
      surface: '#1a1d26',
      surface2: '#22262f',
      surfaceHover: '#282d39',
      surfaceInset: '#0e1015',
      topbar: '#161921',
      canvasBg: '#111319',
      text: '#e8eaef',
      textSecondary: '#bcc2cf',
      muted: '#8b929e',
      accent: '#e6a23c',
      accentHover: '#f0b14f',
      accentContrast: '#14120d',
      ok: '#52a866',
      wait: '#c98229',
      gate: '#e6a23c',
      ask: '#5b8fd9',
      danger: '#c94a44',
      draft: '#6e7685',
      border: '#2e3340',
      borderStrong: '#3e4556',
      borderDashed: '#5a6273',
      overrides: {
        okText: '#8ad89c',
        waitText: '#ebb05f',
        askText: '#8fb8f0',
        dangerText: '#ef918c',
        scrim: 'rgba(8, 10, 14, 0.74)',
        shadowColor: 'rgba(0, 0, 0, 0.55)',
        gridDot: 'rgba(139, 146, 158, 0.14)',
        gridLine: 'rgba(139, 146, 158, 0.045)',
        edgeDefault: '#6f7787',
      },
    },
    typography: DEFAULT_TYPOGRAPHY,
    radius: DEFAULT_RADIUS,
  },
  {
    schemaVersion: 1,
    id: 'paper-amber',
    name: '晨纸浅色（日间模式）',
    description: '高对比暖白纸感界面与深墨工程字体',
    colorScheme: 'light',
    colors: {
      bg: '#f5f4f0',
      surface: '#ffffff',
      surface2: '#eeece6',
      surfaceHover: '#e5e2da',
      surfaceInset: '#f0eee8',
      topbar: '#fbfaf7',
      canvasBg: '#eceae3',
      text: '#1b1f27',
      textSecondary: '#464d5b',
      muted: '#6d7484',
      accent: '#c47b14',
      accentHover: '#a9680e',
      accentContrast: '#ffffff',
      ok: '#2d8a47',
      wait: '#b56d12',
      gate: '#c47b14',
      ask: '#2e6bc4',
      danger: '#c63b35',
      draft: '#767e8e',
      border: '#dad6cc',
      borderStrong: '#c2bdb0',
      borderDashed: '#9a9589',
      overrides: {
        okText: '#236e38',
        waitText: '#94580c',
        askText: '#2458a6',
        dangerText: '#a82b26',
        scrim: 'rgba(18, 22, 30, 0.42)',
        shadowColor: 'rgba(15, 20, 30, 0.16)',
        gridDot: 'rgba(60, 68, 84, 0.18)',
        gridLine: 'rgba(60, 68, 84, 0.06)',
        edgeDefault: '#7a8294',
      },
    },
    typography: DEFAULT_TYPOGRAPHY,
    radius: DEFAULT_RADIUS,
  },
  {
    schemaVersion: 1,
    id: 'slate-blue',
    name: '深海冷蓝（深色变体）',
    description: '冷石板深色底板搭配高辨识度冷青蓝信号色',
    colorScheme: 'dark',
    colors: {
      bg: '#0f141d',
      surface: '#161d29',
      surface2: '#1e2736',
      surfaceHover: '#263144',
      surfaceInset: '#0b0f17',
      topbar: '#131924',
      canvasBg: '#0d121a',
      text: '#e6edf7',
      textSecondary: '#b4c0d4',
      muted: '#8190a8',
      accent: '#4da3ff',
      accentHover: '#6eb5ff',
      accentContrast: '#071321',
      ok: '#4ab87d',
      wait: '#e09b3d',
      gate: '#4da3ff',
      ask: '#78b4ff',
      danger: '#e05b5b',
      draft: '#6d7c94',
      border: '#273245',
      borderStrong: '#36455e',
      borderDashed: '#4f6282',
      overrides: {
        okText: '#84e0ad',
        waitText: '#f0bb6d',
        askText: '#a3ccff',
        dangerText: '#f59c9c',
        scrim: 'rgba(5, 8, 14, 0.76)',
        shadowColor: 'rgba(0, 0, 0, 0.6)',
        gridDot: 'rgba(129, 144, 168, 0.14)',
        gridLine: 'rgba(129, 144, 168, 0.045)',
        edgeDefault: '#667894',
      },
    },
    typography: DEFAULT_TYPOGRAPHY,
    radius: DEFAULT_RADIUS,
  },
];

const studioAccents = [
  ['indigo', '星云蓝', '#4655ce', '#3947b6', '#a4afff', '#bbc4ff'],
  ['amber', '暖琥珀', '#a75408', '#904600', '#ffbf70', '#ffcf95'],
  ['teal', '青瓷绿', '#08766e', '#00625b', '#63dacc', '#86e5db'],
  ['mono', '极简墨', '#232530', '#11131a', '#eef0ff', '#ffffff'],
] as const;

function studioThemes(dark: boolean): ThemeConfig[] {
  const base = legacyThemes[dark ? 0 : 1]!;
  return studioAccents.map(([id, name, light, lightHover, night, nightHover]) => ({
    ...base,
    id: `studio-${id}-${base.colorScheme}`,
    name: name + (dark ? ' · 深色' : ' · 浅色'),
    description: `工作台 · ${name}`,
    colors: {
      ...base.colors,
      bg: dark ? '#11131b' : '#fafbfd',
      surface: dark ? '#1c202d' : '#ffffff',
      surface2: dark ? '#171a25' : '#f1f3f8',
      surfaceInset: dark ? '#121521' : '#f6f7fb',
      surfaceHover: dark ? '#272c3b' : '#e9edf6',
      topbar: dark ? '#1c202d' : '#ffffff',
      canvasBg: dark ? '#11131b' : '#fafbfd',
      text: dark ? '#eff1ff' : '#192039',
      textSecondary: dark ? '#c1cbe0' : '#44516b',
      muted: dark ? '#adb6ce' : '#606b81',
      border: dark ? '#32394b' : '#e1e5ef',
      borderStrong: dark ? '#47506a' : '#cbd2e3',
      accent: dark ? night : light,
      accentHover: dark ? nightHover : lightHover,
      accentContrast: dark ? '#111322' : '#ffffff',
      ok: dark ? '#54d5b7' : '#087963',
      wait: dark ? '#ffc074' : '#ab5a09',
    },
    typography: { ...DEFAULT_TYPOGRAPHY, baseSizePx: 14, lineHeight: 1.55 },
    radius: { sm: '6px', md: '9px', lg: '14px' },
  }));
}

export const BUILTIN_THEMES: readonly ThemeConfig[] = [
  ...legacyThemes,
  ...studioThemes(false),
  ...studioThemes(true),
];

// The gallery is deliberately smaller than the catalog used to read saved settings.
export const THEME_PALETTES = (['teal', 'indigo', 'mono'] as const).map((key) => ({
  key,
  name: studioAccents.find(([id]) => id === key)![1],
  light: BUILTIN_THEMES.find((theme) => theme.id === `studio-${key}-light`)!,
  dark: BUILTIN_THEMES.find((theme) => theme.id === `studio-${key}-dark`)!,
}));

export function selectThemePalette(
  settings: ThemeSettings,
  palette: (typeof THEME_PALETTES)[number],
  display: ThemeColorScheme | 'system',
): ThemeSettings {
  return {
    ...settings,
    lightId: palette.light.id,
    darkId: palette.dark.id,
    ...(display === 'system' ? { mode: 'system' } : { mode: 'preset', activeId: palette[display].id }),
  };
}

const FORBIDDEN_CSS_SUBSTRINGS = [';', '{', '}', 'url(', 'expression(', '@import', '\\', '/*'];
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const FUNC_COLOR_RE = /^(?:rgb|rgba|hsl|hsla|oklch)\(\s*[0-9a-zA-Z.,%+\-\s/]+\s*\)$/i;
const FONT_FAMILY_RE = /^[\p{L}\p{N}\s,'"._-]+$/u;
const CSS_LENGTH_RE = /^\d+(?:\.\d+)?(?:px|rem|em)$/;

export function isSafeCssColor(val: string): boolean {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > 96) return false;
  const lower = trimmed.toLowerCase();
  for (const bad of FORBIDDEN_CSS_SUBSTRINGS) {
    if (lower.includes(bad)) return false;
  }
  if (lower === 'transparent') return true;
  return HEX_COLOR_RE.test(trimmed) || FUNC_COLOR_RE.test(trimmed);
}

export function isSafeFontFamily(val: string): boolean {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > 300) return false;
  const lower = trimmed.toLowerCase();
  for (const bad of [';', '{', '}', '(', ')', '\\', '<', '>', '/*', '@import', 'url(']) {
    if (lower.includes(bad)) return false;
  }
  return FONT_FAMILY_RE.test(trimmed);
}

export function isSafeCssLength(val: string): boolean {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  return CSS_LENGTH_RE.test(trimmed);
}

export function isSafeFontFaceUrl(val: string): boolean {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > 512) return false;
  if (/[\s"'`;(){}<>\\]/.test(trimmed)) return false;
  if (trimmed.startsWith('https://')) return trimmed.length > 'https://'.length;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed.length > 1;
  return false;
}

const REQUIRED_COLOR_KEYS: readonly (keyof Omit<ThemeColors, 'overrides'>)[] = [
  'bg',
  'surface',
  'surface2',
  'surfaceHover',
  'surfaceInset',
  'topbar',
  'canvasBg',
  'text',
  'textSecondary',
  'muted',
  'accent',
  'accentHover',
  'accentContrast',
  'ok',
  'wait',
  'gate',
  'ask',
  'danger',
  'draft',
  'border',
  'borderStrong',
  'borderDashed',
];

const OVERRIDE_COLOR_KEYS: readonly (keyof ThemeColorOverrides)[] = [
  'okText',
  'waitText',
  'askText',
  'dangerText',
  'scrim',
  'shadowColor',
  'gridDot',
  'gridLine',
  'edgeDefault',
];

const KNOWN_TOP_KEYS = new Set([
  'schemaVersion',
  'id',
  'name',
  'description',
  'colorScheme',
  'colors',
  'typography',
  'radius',
]);

export type ThemeValidationResult =
  | {
      readonly ok: true;
      readonly config: ThemeConfig;
      readonly warnings: readonly ConfigDiagnostic[];
    }
  | {
      readonly ok: false;
      readonly diagnostics: readonly ConfigDiagnostic[];
    };

export function validateThemeConfig(
  raw: unknown,
  opts?: { readonly expectedId?: string; readonly path?: string },
): ThemeValidationResult {
  const diags: ConfigDiagnostic[] = [];
  const pushErr = (code: string, message: string, id?: string) => {
    diags.push({
      severity: 'error',
      code,
      kind: 'themes',
      ...(id ? { id } : {}),
      ...(opts?.path ? { path: opts.path } : {}),
      message,
    });
  };
  const pushWarn = (code: string, message: string, id?: string) => {
    diags.push({
      severity: 'warning',
      code,
      kind: 'themes',
      ...(id ? { id } : {}),
      ...(opts?.path ? { path: opts.path } : {}),
      message,
    });
  };

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    pushErr('CONFIG_SCHEMA_INVALID', 'Theme config root must be a JSON object', opts?.expectedId);
    return { ok: false, diagnostics: diags };
  }

  const data = raw as Record<string, unknown>;
  const rawId = typeof data['id'] === 'string' ? data['id'].trim() : '';
  const effectiveId = rawId || opts?.expectedId;

  for (const key of Object.keys(data)) {
    if (!KNOWN_TOP_KEYS.has(key)) {
      pushWarn('CONFIG_UNKNOWN_KEY', `Unknown theme key "${key}" ignored`, effectiveId);
    }
  }

  const schemaVersion = data['schemaVersion'] === undefined ? 1 : data['schemaVersion'];
  if (schemaVersion !== 1) {
    pushErr(
      typeof schemaVersion === 'number' && schemaVersion > 1
        ? 'CONFIG_VERSION_TOO_NEW'
        : 'CONFIG_SCHEMA_INVALID',
      `Unsupported theme schemaVersion "${String(data['schemaVersion'])}"`,
      effectiveId,
    );
  }

  if (!rawId || !THEME_ID_RE.test(rawId)) {
    pushErr(
      'CONFIG_SCHEMA_INVALID',
      'Theme requires a valid "id" matching /^[a-z0-9][a-z0-9_-]{0,63}$/',
      effectiveId,
    );
  } else if (opts?.expectedId && rawId !== opts.expectedId) {
    pushErr(
      'CONFIG_ID_MISMATCH',
      `Theme id "${rawId}" does not match filename "${opts.expectedId}"`,
      opts.expectedId,
    );
  }

  const name = typeof data['name'] === 'string' ? data['name'].trim() : '';
  if (!name) {
    pushErr('CONFIG_SCHEMA_INVALID', 'Theme requires non-empty "name"', effectiveId);
  }

  const description = typeof data['description'] === 'string' ? data['description'].trim() : undefined;
  const colorScheme = data['colorScheme'];
  if (colorScheme !== 'dark' && colorScheme !== 'light') {
    pushErr('CONFIG_SCHEMA_INVALID', 'Theme "colorScheme" must be "dark" or "light"', effectiveId);
  }

  const rawColors = data['colors'];
  const colorsOut: Record<string, unknown> = {};
  if (!rawColors || typeof rawColors !== 'object' || Array.isArray(rawColors)) {
    pushErr('CONFIG_SCHEMA_INVALID', 'Theme requires "colors" object', effectiveId);
  } else {
    const cObj = rawColors as Record<string, unknown>;
    for (const key of REQUIRED_COLOR_KEYS) {
      const v = cObj[key];
      if (typeof v !== 'string' || !isSafeCssColor(v)) {
        pushErr('CONFIG_SCHEMA_INVALID', `Invalid or unsafe color "colors.${key}"`, effectiveId);
      } else {
        colorsOut[key] = v.trim();
      }
    }
    if (cObj['overrides'] !== undefined) {
      if (!cObj['overrides'] || typeof cObj['overrides'] !== 'object' || Array.isArray(cObj['overrides'])) {
        pushErr('CONFIG_SCHEMA_INVALID', 'Theme "colors.overrides" must be an object', effectiveId);
      } else {
        const rawOv = cObj['overrides'] as Record<string, unknown>;
        const ovOut: Record<string, string> = {};
        for (const key of OVERRIDE_COLOR_KEYS) {
          const ovVal = rawOv[key];
          if (ovVal === undefined) continue;
          if (typeof ovVal !== 'string' || !isSafeCssColor(ovVal)) {
            pushErr(
              'CONFIG_SCHEMA_INVALID',
              `Invalid or unsafe color "colors.overrides.${key}"`,
              effectiveId,
            );
          } else {
            ovOut[key] = ovVal.trim();
          }
        }
        if (Object.keys(ovOut).length > 0) {
          colorsOut['overrides'] = ovOut;
        }
      }
    }
  }

  const rawTypo = data['typography'];
  let typoOut: ThemeTypography | undefined;
  if (!rawTypo || typeof rawTypo !== 'object' || Array.isArray(rawTypo)) {
    pushErr('CONFIG_SCHEMA_INVALID', 'Theme requires "typography" object', effectiveId);
  } else {
    const tObj = rawTypo as Record<string, unknown>;
    const fontDisplay = typeof tObj['fontDisplay'] === 'string' ? tObj['fontDisplay'].trim() : '';
    const fontUi = typeof tObj['fontUi'] === 'string' ? tObj['fontUi'].trim() : '';
    const fontMono = typeof tObj['fontMono'] === 'string' ? tObj['fontMono'].trim() : '';
    if (!isSafeFontFamily(fontDisplay)) {
      pushErr('CONFIG_SCHEMA_INVALID', 'Invalid or unsafe "typography.fontDisplay"', effectiveId);
    }
    if (!isSafeFontFamily(fontUi)) {
      pushErr('CONFIG_SCHEMA_INVALID', 'Invalid or unsafe "typography.fontUi"', effectiveId);
    }
    if (!isSafeFontFamily(fontMono)) {
      pushErr('CONFIG_SCHEMA_INVALID', 'Invalid or unsafe "typography.fontMono"', effectiveId);
    }

    let baseSizePx: number | undefined;
    if (tObj['baseSizePx'] !== undefined) {
      if (
        typeof tObj['baseSizePx'] !== 'number' ||
        !Number.isFinite(tObj['baseSizePx']) ||
        tObj['baseSizePx'] < 11 ||
        tObj['baseSizePx'] > 20
      ) {
        pushErr(
          'CONFIG_SCHEMA_INVALID',
          'Theme "typography.baseSizePx" must be between 11 and 20',
          effectiveId,
        );
      } else {
        baseSizePx = tObj['baseSizePx'];
      }
    }

    let lineHeight: number | undefined;
    if (tObj['lineHeight'] !== undefined) {
      if (
        typeof tObj['lineHeight'] !== 'number' ||
        !Number.isFinite(tObj['lineHeight']) ||
        tObj['lineHeight'] < 1.15 ||
        tObj['lineHeight'] > 2.2
      ) {
        pushErr(
          'CONFIG_SCHEMA_INVALID',
          'Theme "typography.lineHeight" must be between 1.15 and 2.2',
          effectiveId,
        );
      } else {
        lineHeight = tObj['lineHeight'];
      }
    }

    let fontFaceUrls: readonly string[] | undefined;
    if (tObj['fontFaceUrls'] !== undefined) {
      if (!Array.isArray(tObj['fontFaceUrls']) || tObj['fontFaceUrls'].length > 6) {
        pushErr(
          'CONFIG_SCHEMA_INVALID',
          'Theme "typography.fontFaceUrls" must be an array of at most 6 URLs',
          effectiveId,
        );
      } else {
        const cleaned: string[] = [];
        for (const url of tObj['fontFaceUrls']) {
          if (typeof url !== 'string' || !isSafeFontFaceUrl(url)) {
            pushErr(
              'CONFIG_SCHEMA_INVALID',
              `Unsafe font stylesheet URL in "typography.fontFaceUrls": "${String(url)}"`,
              effectiveId,
            );
          } else {
            cleaned.push(url.trim());
          }
        }
        fontFaceUrls = cleaned;
      }
    }

    typoOut = {
      fontDisplay,
      fontUi,
      fontMono,
      ...(baseSizePx !== undefined ? { baseSizePx } : {}),
      ...(lineHeight !== undefined ? { lineHeight } : {}),
      ...(fontFaceUrls !== undefined ? { fontFaceUrls } : {}),
    };
  }

  let radiusOut: ThemeRadius | undefined;
  if (data['radius'] !== undefined) {
    if (!data['radius'] || typeof data['radius'] !== 'object' || Array.isArray(data['radius'])) {
      pushErr('CONFIG_SCHEMA_INVALID', 'Theme "radius" must be an object', effectiveId);
    } else {
      const rObj = data['radius'] as Record<string, unknown>;
      const nextRadius: { sm?: string; md?: string; lg?: string } = {};
      for (const rk of ['sm', 'md', 'lg'] as const) {
        const rv = rObj[rk];
        if (rv === undefined) continue;
        if (typeof rv !== 'string' || !isSafeCssLength(rv)) {
          pushErr('CONFIG_SCHEMA_INVALID', `Invalid CSS length "radius.${rk}"`, effectiveId);
        } else {
          nextRadius[rk] = rv.trim();
        }
      }
      radiusOut = nextRadius;
    }
  }

  if (diags.some((d) => d.severity === 'error') || !typoOut) {
    return { ok: false, diagnostics: diags };
  }

  const config: ThemeConfig = {
    schemaVersion: 1,
    id: rawId,
    name,
    ...(description ? { description } : {}),
    colorScheme: colorScheme as ThemeColorScheme,
    colors: colorsOut as unknown as ThemeColors,
    typography: typoOut,
    ...(radiusOut ? { radius: radiusOut } : {}),
  };

  return { ok: true, config, warnings: diags };
}

export function resolveThemeCssVars(theme: ThemeConfig): Readonly<Record<string, string>> {
  const c = theme.colors;
  const ov = c.overrides;
  const isDark = theme.colorScheme === 'dark';

  const okText =
    ov?.okText ??
    (isDark ? 'color-mix(in srgb, var(--ok) 68%, #ffffff)' : 'color-mix(in srgb, var(--ok) 72%, #000000)');
  const waitText =
    ov?.waitText ??
    (isDark
      ? 'color-mix(in srgb, var(--wait) 68%, #ffffff)'
      : 'color-mix(in srgb, var(--wait) 72%, #000000)');
  const askText =
    ov?.askText ??
    (isDark ? 'color-mix(in srgb, var(--ask) 68%, #ffffff)' : 'color-mix(in srgb, var(--ask) 72%, #000000)');
  const dangerText =
    ov?.dangerText ??
    (isDark
      ? 'color-mix(in srgb, var(--danger) 68%, #ffffff)'
      : 'color-mix(in srgb, var(--danger) 72%, #000000)');

  const scrim = ov?.scrim ?? (isDark ? 'rgba(8, 10, 14, 0.74)' : 'rgba(18, 22, 30, 0.42)');
  const shadowColor = ov?.shadowColor ?? (isDark ? 'rgba(0, 0, 0, 0.55)' : 'rgba(15, 20, 30, 0.16)');
  const gridDot = ov?.gridDot ?? (isDark ? 'rgba(139, 146, 158, 0.14)' : 'rgba(60, 68, 84, 0.18)');
  const gridLine = ov?.gridLine ?? (isDark ? 'rgba(139, 146, 158, 0.045)' : 'rgba(60, 68, 84, 0.06)');
  const edgeDefault = ov?.edgeDefault ?? c.draft;

  const baseSizePx = theme.typography.baseSizePx ?? 13;
  const lineHeight = theme.typography.lineHeight ?? 1.48;

  return {
    '--color-scheme': theme.colorScheme,
    '--bg': c.bg,
    '--surface': c.surface,
    '--surface-2': c.surface2,
    '--surface-hover': c.surfaceHover,
    '--surface-inset': c.surfaceInset,
    '--topbar-bg': c.topbar,
    '--canvas-bg': c.canvasBg,
    '--panel': c.surface,
    '--panel-alt': c.surface2,

    '--text': c.text,
    '--text-secondary': c.textSecondary,
    '--muted': c.muted,

    '--accent': c.accent,
    '--accent-hover': c.accentHover,
    '--accent-contrast': c.accentContrast,

    '--ok': c.ok,
    '--wait': c.wait,
    '--gate': c.gate,
    '--ask': c.ask,
    '--danger': c.danger,
    '--draft': c.draft,
    '--green': c.ok,
    '--yellow': c.accent,
    '--red': c.danger,

    '--border': c.border,
    '--border-strong': c.borderStrong,
    '--border-dashed': c.borderDashed,

    '--ok-text': okText,
    '--wait-text': waitText,
    '--ask-text': askText,
    '--danger-text': dangerText,
    '--scrim': scrim,
    '--shadow-color': shadowColor,
    '--grid-dot': gridDot,
    '--grid-line': gridLine,
    '--edge-default': edgeDefault,

    '--font-display': theme.typography.fontDisplay,
    '--font-ui': theme.typography.fontUi,
    '--font-mono': theme.typography.fontMono,
    '--font-size-base': `${baseSizePx}px`,
    '--line-height-base': String(lineHeight),

    '--radius-sm': theme.radius?.sm ?? '3px',
    '--radius-md': theme.radius?.md ?? '5px',
    '--radius-lg': theme.radius?.lg ?? '6px',
  };
}

export function resolveActiveTheme(opts: {
  readonly settings?: ThemeSettings;
  readonly themes?: readonly ThemeCatalogEntry[];
  readonly externalTheme?: ThemeCatalogEntry;
  readonly themeEnvOverridePath?: string;
  readonly systemPrefersDark: boolean;
}): {
  readonly theme: ThemeConfig;
  readonly source: ThemeLayer;
  readonly fallbackReason?: string;
} {
  const defaultDark = BUILTIN_THEMES.find((theme) => theme.id === DEFAULT_DARK_THEME_ID)!;
  const defaultLight = BUILTIN_THEMES.find((theme) => theme.id === DEFAULT_LIGHT_THEME_ID)!;
  const catalog = opts.themes ?? [];
  const findValid = (id?: string): ThemeCatalogEntry | undefined => {
    if (!id) return undefined;
    const hit = catalog.find((t) => t.id === id && t.status === 'valid' && t.config);
    if (hit) return hit;
    const builtin = BUILTIN_THEMES.find((b) => b.id === id);
    if (builtin) {
      return {
        id: builtin.id,
        status: 'valid',
        layer: 'builtin',
        etag: '',
        config: builtin,
        diagnostics: [],
      };
    }
    return undefined;
  };

  if (opts.themeEnvOverridePath) {
    if (opts.externalTheme?.status === 'valid' && opts.externalTheme.config) {
      return { theme: opts.externalTheme.config, source: 'external' };
    }
    return {
      theme: defaultLight,
      source: 'builtin',
      fallbackReason: `环境变量 NAN_STUDIO_THEME_FILE 指向的主题文件不可用，已回退默认主题`,
    };
  }

  const mode = opts.settings?.mode ?? 'preset';
  if (mode === 'external') {
    if (opts.externalTheme?.status === 'valid' && opts.externalTheme.config) {
      return { theme: opts.externalTheme.config, source: 'external' };
    }
    return {
      theme: defaultLight,
      source: 'builtin',
      fallbackReason: opts.settings?.externalPath
        ? `外部主题文件不可用或校验失败，已回退默认主题`
        : '未指定外部主题文件路径，已回退默认主题',
    };
  }

  if (mode === 'system') {
    const targetId = opts.systemPrefersDark
      ? (opts.settings?.darkId ?? DEFAULT_DARK_THEME_ID)
      : (opts.settings?.lightId ?? DEFAULT_LIGHT_THEME_ID);
    const hit = findValid(targetId);
    if (hit?.config) {
      return { theme: hit.config, source: hit.layer };
    }
    return {
      theme: opts.systemPrefersDark ? defaultDark : defaultLight,
      source: 'builtin',
      fallbackReason: `未找到主题 "${targetId}"，已回退系统默认`,
    };
  }

  const activeId = opts.settings?.activeId ?? DEFAULT_LIGHT_THEME_ID;
  const hit = findValid(activeId);
  if (hit?.config) {
    return { theme: hit.config, source: hit.layer };
  }
  return {
    theme: defaultLight,
    source: 'builtin',
    fallbackReason: `未找到主题 "${activeId}"，已回退默认主题`,
  };
}
