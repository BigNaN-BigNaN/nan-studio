import type { ToolPart } from '../conversation/ToolCard.js';
// Older transcripts stored each structured tool frame as a separate text part.
export function splitReport(parts: readonly string[]) {
  const tools = new Map<string, ToolPart>(),
    prose: string[] = [];
  for (const text of parts) {
    if (text.trimStart().startsWith('{')) {
      try {
        const e = JSON.parse(text);
        if (
          e &&
          typeof e.id === 'string' &&
          typeof e.name === 'string' &&
          ['start', 'end'].includes(e.phase) &&
          ['look', 'edit', 'shell', 'todo', 'other'].includes(e.category)
        ) {
          tools.set(e.id, {
            ...tools.get(e.id),
            kind: 'tool',
            id: e.id,
            name: e.name,
            category: e.category,
            status:
              e.phase === 'start'
                ? 'unknown'
                : e.status === 'error' || e.error
                  ? 'error'
                  : e.status === 'ok'
                    ? 'ok'
                    : 'unknown',
            ...(typeof e.input === 'string' ? { input: e.input } : {}),
            ...(typeof e.output === 'string' ? { output: e.output } : {}),
          });
          continue;
        }
      } catch {
        /* Plain prose or an incomplete example. */
      }
    }
    prose.push(text);
  }
  return { text: prose.join('\n'), tools: [...tools.values()] };
}
