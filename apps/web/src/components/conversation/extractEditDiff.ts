import type { Part } from '@nan-studio/protocol';

export interface DiffLine {
  readonly type: 'ctx' | 'add' | 'del';
  readonly text: string;
}

export interface EditDiffHunk {
  readonly filePath?: string;
  readonly lines: readonly DiffLine[];
  readonly additions: number;
  readonly deletions: number;
}

export interface ExtractedEditDiff {
  readonly hunks: readonly EditDiffHunk[];
  readonly totalAdditions: number;
  readonly totalDeletions: number;
}

function splitLines(s: string): string[] {
  const norm = s.replace(/\r\n/g, '\n');
  const lines = norm.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function computeLineDiff(oldText: string, newText: string): readonly DiffLine[] {
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);

  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const midOld = oldLines.slice(prefix, oldLines.length - suffix);
  const midNew = newLines.slice(prefix, newLines.length - suffix);
  if (midOld.length === 0 && midNew.length === 0) {
    return [];
  }

  const result: DiffLine[] = [];
  const ctxBeforeStart = Math.max(0, prefix - 2);
  for (let i = ctxBeforeStart; i < prefix; i += 1) {
    result.push({ type: 'ctx', text: oldLines[i]! });
  }

  const m = midOld.length;
  const n = midNew.length;

  if (m * n <= 40_000) {
    const dp = new Uint16Array((m + 1) * (n + 1));
    const stride = n + 1;
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        if (midOld[i] === midNew[j]) {
          dp[i * stride + j] = (dp[(i + 1) * stride + (j + 1)] ?? 0) + 1;
        } else {
          const down = dp[(i + 1) * stride + j] ?? 0;
          const right = dp[i * stride + (j + 1)] ?? 0;
          dp[i * stride + j] = Math.max(down, right);
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midOld[i] === midNew[j]) {
        result.push({ type: 'ctx', text: midOld[i]! });
        i += 1;
        j += 1;
      } else if ((dp[(i + 1) * stride + j] ?? 0) >= (dp[i * stride + (j + 1)] ?? 0)) {
        result.push({ type: 'del', text: midOld[i]! });
        i += 1;
      } else {
        result.push({ type: 'add', text: midNew[j]! });
        j += 1;
      }
    }
    while (i < m) {
      result.push({ type: 'del', text: midOld[i]! });
      i += 1;
    }
    while (j < n) {
      result.push({ type: 'add', text: midNew[j]! });
      j += 1;
    }
  } else {
    for (const line of midOld) result.push({ type: 'del', text: line });
    for (const line of midNew) result.push({ type: 'add', text: line });
  }

  const ctxAfterEnd = Math.min(oldLines.length, oldLines.length - suffix + 2);
  for (let i = oldLines.length - suffix; i < ctxAfterEnd; i += 1) {
    result.push({ type: 'ctx', text: oldLines[i]! });
  }

  return result;
}

function makeHunk(filePath: string | undefined, lines: readonly DiffLine[]): EditDiffHunk | null {
  let additions = 0;
  let deletions = 0;
  for (const l of lines) {
    if (l.type === 'add') additions += 1;
    else if (l.type === 'del') deletions += 1;
  }
  if (additions === 0 && deletions === 0) return null;
  return {
    ...(filePath ? { filePath } : {}),
    lines,
    additions,
    deletions,
  };
}

function pickString(obj: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string') return v;
  }
  return undefined;
}

function extractFromJsonObj(obj: Record<string, unknown>): EditDiffHunk[] {
  const hunks: EditDiffHunk[] = [];
  const filePath = pickString(obj, ['file_path', 'filePath', 'path', 'target_file', 'targetFile', 'file']);

  const editsArr = obj['edits'];
  if (Array.isArray(editsArr)) {
    for (const item of editsArr) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      const itemPath = pickString(rec, ['file_path', 'filePath', 'path', 'target_file', 'file']) ?? filePath;
      const oldText = pickString(rec, [
        'old_string',
        'oldString',
        'oldText',
        'old_text',
        'old_str',
        'search',
        'before',
      ]);
      const newText = pickString(rec, [
        'new_string',
        'newString',
        'newText',
        'new_text',
        'new_str',
        'replace',
        'after',
      ]);
      if (oldText !== undefined && newText !== undefined) {
        const hunk = makeHunk(itemPath, computeLineDiff(oldText, newText));
        if (hunk) hunks.push(hunk);
      }
    }
    if (hunks.length > 0) return hunks;
  }

  const oldText = pickString(obj, [
    'old_string',
    'oldString',
    'oldText',
    'old_text',
    'old_str',
    'search',
    'before',
  ]);
  const newText = pickString(obj, [
    'new_string',
    'newString',
    'newText',
    'new_text',
    'new_str',
    'replace',
    'after',
  ]);
  if (oldText !== undefined && newText !== undefined) {
    const hunk = makeHunk(filePath, computeLineDiff(oldText, newText));
    if (hunk) hunks.push(hunk);
    return hunks;
  }

  const patchStr = pickString(obj, ['patch', 'diff', 'changes']);
  if (patchStr) {
    const parsedPatch = parseUnifiedOrApplyPatch(patchStr, filePath);
    if (parsedPatch.length > 0) return parsedPatch;
  }

  const content = pickString(obj, ['content', 'text', 'code']);
  if (content !== undefined && filePath) {
    const lines = splitLines(content);
    if (lines.length > 0 && lines.length <= 200) {
      const hunk = makeHunk(
        filePath,
        lines.map((line) => ({ type: 'add' as const, text: line })),
      );
      if (hunk) hunks.push(hunk);
    }
  }

  return hunks;
}

function parseUnifiedOrApplyPatch(raw: string, fallbackPath?: string): EditDiffHunk[] {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const hunks: EditDiffHunk[] = [];
  let curPath: string | undefined = fallbackPath;
  let curLines: DiffLine[] = [];

  const flush = () => {
    const hunk = makeHunk(curPath, curLines);
    if (hunk) hunks.push(hunk);
    curLines = [];
  };

  for (const line of lines) {
    const updMatch = /^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+(.+)$/.exec(line);
    if (updMatch?.[1]) {
      flush();
      curPath = updMatch[1].trim();
      continue;
    }
    if (line.startsWith('diff --git ')) {
      flush();
      const m = /\sb\/(.+)$/.exec(line);
      if (m?.[1]) curPath = m[1].trim();
      continue;
    }
    if (line.startsWith('+++ ')) {
      const p = line.slice(4).trim().replace(/^b\//, '');
      if (p && p !== '/dev/null') curPath = p;
      continue;
    }
    if (
      line.startsWith('--- ') ||
      line.startsWith('index ') ||
      line.startsWith('*** Begin Patch') ||
      line.startsWith('*** End Patch')
    ) {
      continue;
    }
    if (line.startsWith('@@')) {
      if (curLines.length > 0) flush();
      continue;
    }
    if (line.startsWith('+')) {
      curLines.push({ type: 'add', text: line.slice(1) });
    } else if (line.startsWith('-')) {
      curLines.push({ type: 'del', text: line.slice(1) });
    } else if (line.startsWith(' ')) {
      curLines.push({ type: 'ctx', text: line.slice(1) });
    }
  }
  flush();
  return hunks;
}

/**
 * Extract minimal inline red/green diff hunks from an edit tool call when available.
 * Returns `null` if no structured diff can be extracted (caller falls back to raw pre).
 */
export function extractEditDiff(tool: Extract<Part, { readonly kind: 'tool' }>): ExtractedEditDiff | null {
  const candidates = [tool.input, tool.output].filter((s): s is string => Boolean(s?.trim()));
  for (const raw of candidates) {
    const trimmed = raw.trim();
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const hunks = extractFromJsonObj(parsed as Record<string, unknown>);
          if (hunks.length > 0) {
            return summarizeHunks(hunks);
          }
        }
      } catch {
        // try patch text fallback
      }
    }
    if (
      trimmed.includes('*** Update File:') ||
      trimmed.includes('*** Add File:') ||
      trimmed.includes('@@') ||
      (trimmed.includes('--- ') && trimmed.includes('+++ '))
    ) {
      const hunks = parseUnifiedOrApplyPatch(trimmed);
      if (hunks.length > 0) {
        return summarizeHunks(hunks);
      }
    }
  }
  return null;
}

function summarizeHunks(hunks: readonly EditDiffHunk[]): ExtractedEditDiff {
  let totalAdditions = 0;
  let totalDeletions = 0;
  for (const h of hunks) {
    totalAdditions += h.additions;
    totalDeletions += h.deletions;
  }
  return { hunks, totalAdditions, totalDeletions };
}
