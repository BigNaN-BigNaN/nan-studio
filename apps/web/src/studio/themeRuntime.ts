import {
  BUILTIN_THEMES,
  DEFAULT_THEME_SETTINGS,
  isSafeFontFaceUrl,
  resolveThemeCssVars,
  type ThemeConfig,
  validateThemeConfig,
} from '@nan-studio/protocol';

const defaultTheme =
  BUILTIN_THEMES.find((t) => t.id === DEFAULT_THEME_SETTINGS.activeId) ?? BUILTIN_THEMES[0]!;
export const THEME_CACHE_KEY = 'nan-studio:theme-cache:v1';

const FONT_LINK_ATTR = 'data-nan-theme-font';

export function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function subscribeSystemColorScheme(cb: (prefersDark: boolean) => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {};
  }
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const onChange = (ev: MediaQueryListEvent) => {
    cb(ev.matches);
  };
  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }
  mq.addListener(onChange);
  return () => mq.removeListener(onChange);
}

function syncExternalFontLinks(urls: readonly string[]): void {
  if (typeof document === 'undefined' || !document.head) return;
  const safeUrls = new Set(urls.filter((u) => isSafeFontFaceUrl(u)));
  const existing = document.head.querySelectorAll<HTMLLinkElement>(`link[${FONT_LINK_ATTR}="true"]`);
  const kept = new Set<string>();
  for (const link of existing) {
    const href = link.getAttribute('href') ?? '';
    if (!safeUrls.has(href)) {
      link.remove();
    } else {
      kept.add(href);
    }
  }
  for (const url of safeUrls) {
    if (kept.has(url)) continue;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = url;
    link.setAttribute(FONT_LINK_ATTR, 'true');
    document.head.appendChild(link);
  }
}

export function applyThemeToDocument(theme: ThemeConfig): void {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const root = document.documentElement;
  const vars = resolveThemeCssVars(theme);
  for (const [key, value] of Object.entries(vars)) {
    root.style.setProperty(key, value);
  }
  root.dataset['themeId'] = theme.id;
  root.dataset['colorScheme'] = theme.colorScheme;
  root.style.colorScheme = theme.colorScheme;
  syncExternalFontLinks(theme.typography.fontFaceUrls ?? []);
}

export function saveThemeCache(theme: ThemeConfig): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(THEME_CACHE_KEY, JSON.stringify(theme));
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

export function applyCachedThemeEarly(): void {
  try {
    if (typeof localStorage === 'undefined') {
      applyThemeToDocument(defaultTheme);
      return;
    }
    const raw = localStorage.getItem(THEME_CACHE_KEY);
    if (!raw) {
      applyThemeToDocument(defaultTheme);
      return;
    }
    const parsed = JSON.parse(raw) as unknown;
    const checked = validateThemeConfig(parsed);
    if (checked.ok) {
      applyThemeToDocument(checked.config);
      return;
    }
  } catch {
    // ignore corrupted cache
  }
  applyThemeToDocument(defaultTheme);
}
