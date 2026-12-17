import type { Part, StreamFrame, ToolCategory } from '@nan-studio/protocol';

type ToolPart = Extract<Part, { readonly kind: 'tool' }>;

interface ToolFramePayload {
  readonly phase?: unknown;
  readonly id?: unknown;
  readonly name?: unknown;
  readonly category?: unknown;
  readonly input?: unknown;
  readonly output?: unknown;
  readonly status?: unknown;
}

function inferToolCategory(name: string): ToolCategory {
  const n = name.toLowerCase();
  if (
    n.includes('read') ||
    n.includes('view') ||
    n.includes('search') ||
    n.includes('grep') ||
    n.includes('glob') ||
    n.includes('list') ||
    n.includes('find') ||
    n.includes('look')
  ) {
    return 'look';
  }
  if (
    n.includes('write') ||
    n.includes('edit') ||
    n.includes('patch') ||
    n.includes('replace') ||
    n.includes('create_file') ||
    n.includes('delete_file')
  ) {
    return 'edit';
  }
  if (
    n.includes('bash') ||
    n.includes('shell') ||
    n.includes('exec') ||
    n.includes('command') ||
    n.includes('terminal') ||
    n.includes('pwsh')
  ) {
    return 'shell';
  }
  if (n.includes('todo') || n.includes('task') || n.includes('subagent')) {
    return 'todo';
  }
  return 'other';
}

function normalizeCategory(raw: unknown, toolName: string): ToolCategory {
  if (raw === 'look' || raw === 'edit' || raw === 'shell' || raw === 'todo' || raw === 'other') {
    return raw;
  }
  return inferToolCategory(toolName);
}

function normalizeStatus(raw: unknown): ToolPart['status'] {
  if (raw === 'ok' || raw === 'error' || raw === 'unknown') {
    return raw;
  }
  return 'ok';
}

/**
 * Normalize live `StreamFrame[]` into the exact same `Part[]` shape as `Transcript.parts`
 * so streaming and completed turns share a single rendering path.
 */
export function normalizeLiveParts(frames: readonly StreamFrame[]): readonly Part[] {
  if (frames.length === 0) return [];
  const sorted = [...frames].sort((a, b) => a.offset - b.offset);
  const parts: Part[] = [];
  const toolIndexById = new Map<string, number>();

  for (const frame of sorted) {
    if (frame.kind === 'text') {
      if (frame.data.length === 0) continue;
      const lastIdx = parts.length - 1;
      const last = lastIdx >= 0 ? parts[lastIdx] : undefined;
      if (last && last.kind === 'text') {
        parts[lastIdx] = { kind: 'text', text: last.text + frame.data };
      } else {
        parts.push({ kind: 'text', text: frame.data });
      }
      continue;
    }

    if (frame.kind === 'reasoning') {
      if (frame.data.length === 0) continue;
      const lastIdx = parts.length - 1;
      const last = lastIdx >= 0 ? parts[lastIdx] : undefined;
      if (last && last.kind === 'reasoning') {
        parts[lastIdx] = { kind: 'reasoning', text: last.text + frame.data };
      } else {
        parts.push({ kind: 'reasoning', text: frame.data });
      }
      continue;
    }

    if (frame.kind === 'log') {
      if (frame.data.length === 0) continue;
      const lastIdx = parts.length - 1;
      const last = lastIdx >= 0 ? parts[lastIdx] : undefined;
      if (last && last.kind === 'log') {
        const sep = last.text.endsWith('\n') ? '' : '\n';
        parts[lastIdx] = { kind: 'log', stream: 'stderr', text: `${last.text}${sep}${frame.data}` };
      } else {
        parts.push({ kind: 'log', stream: 'stderr', text: frame.data });
      }
      continue;
    }

    // frame.kind === 'tool'
    let parsed: ToolFramePayload | null = null;
    try {
      const val = JSON.parse(frame.data) as unknown;
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        parsed = val as ToolFramePayload;
      }
    } catch {
      parsed = null;
    }

    if (!parsed) {
      parts.push({
        kind: 'tool',
        id: `raw-tool-${frame.offset}`,
        name: 'tool',
        category: 'other',
        output: frame.data,
        status: 'ok',
      });
      continue;
    }

    const name = typeof parsed.name === 'string' && parsed.name ? parsed.name : 'tool';
    const category = normalizeCategory(parsed.category, name);
    const id =
      typeof parsed.id === 'string' && parsed.id ? parsed.id : `live-tool-${frame.offset}-${parts.length}`;
    const input = typeof parsed.input === 'string' ? parsed.input : undefined;
    const output = typeof parsed.output === 'string' ? parsed.output : undefined;
    const existingIdx = toolIndexById.get(id);

    if (parsed.phase === 'start') {
      if (existingIdx !== undefined) {
        const prev = parts[existingIdx] as ToolPart;
        parts[existingIdx] = {
          ...prev,
          name: prev.name || name,
          category: prev.category || category,
          ...(input !== undefined ? { input } : {}),
        };
      } else {
        toolIndexById.set(id, parts.length);
        parts.push({
          kind: 'tool',
          id,
          name,
          category,
          ...(input !== undefined ? { input } : {}),
          status: 'unknown',
        });
      }
      continue;
    }

    if (parsed.phase === 'output') {
      if (existingIdx !== undefined) {
        const prev = parts[existingIdx] as ToolPart;
        parts[existingIdx] = {
          ...prev,
          ...(output !== undefined ? { output } : {}),
        };
      } else {
        toolIndexById.set(id, parts.length);
        parts.push({
          kind: 'tool',
          id,
          name,
          category,
          ...(input !== undefined ? { input } : {}),
          ...(output !== undefined ? { output } : {}),
          status: 'unknown',
        });
      }
      continue;
    }

    if (parsed.phase === 'end') {
      const status = normalizeStatus(parsed.status);
      if (existingIdx !== undefined) {
        const prev = parts[existingIdx] as ToolPart;
        parts[existingIdx] = {
          ...prev,
          name: prev.name || name,
          category: prev.category || category,
          ...(output !== undefined ? { output } : {}),
          status,
        };
      } else {
        toolIndexById.set(id, parts.length);
        parts.push({
          kind: 'tool',
          id,
          name,
          category,
          ...(input !== undefined ? { input } : {}),
          ...(output !== undefined ? { output } : {}),
          status,
        });
      }
      continue;
    }

    // Fallback for tool object without explicit phase
    const status = normalizeStatus(parsed.status);
    toolIndexById.set(id, parts.length);
    parts.push({
      kind: 'tool',
      id,
      name,
      category,
      ...(input !== undefined ? { input } : {}),
      ...(output !== undefined ? { output } : {}),
      status,
    });
  }

  return parts;
}
