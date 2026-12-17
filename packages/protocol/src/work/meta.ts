export const MAX_TASK_TITLE_LENGTH = 80;
export const MAX_TASK_TAG_LENGTH = 20;
export const MAX_TASK_TAGS = 6;

export function normalizeTaskTitle(raw: string): string | null {
  const clean = raw.trim().replace(/\s+/g, ' ');
  if (!clean) return null;
  return clean.slice(0, MAX_TASK_TITLE_LENGTH);
}

export function normalizeTaskTags(raw: readonly string[] | undefined): readonly string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    const clean = String(entry ?? '')
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, MAX_TASK_TAG_LENGTH);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= MAX_TASK_TAGS) break;
  }
  return out;
}

export function getWorkspaceDisplayName(ws: { readonly title: string; readonly alias?: string }): string {
  const alias = ws.alias?.trim();
  return alias && alias.length > 0 ? alias : ws.title;
}
