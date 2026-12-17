import type { Part } from '@nan-studio/protocol';

export type ToolPart = Extract<Part, { readonly kind: 'tool' }>;

export type TurnRenderSegment =
  | { readonly kind: 'part'; readonly part: Exclude<Part, { readonly kind: 'tool' }> }
  | { readonly kind: 'tool'; readonly tool: ToolPart }
  | { readonly kind: 'tool_group'; readonly tools: readonly ToolPart[] };

/**
 * Coalesce adjacent text, reasoning, and log parts so token-delta transcripts
 * never render as fragmented blocks.
 */
export function coalesceParts(parts: readonly Part[]): readonly Part[] {
  if (parts.length === 0) return [];
  const out: Part[] = [];

  for (const part of parts) {
    const lastIdx = out.length - 1;
    const last = lastIdx >= 0 ? out[lastIdx] : undefined;

    if (part.kind === 'text') {
      if (part.text.length === 0) continue;
      if (last && last.kind === 'text') {
        out[lastIdx] = { kind: 'text', text: last.text + part.text };
      } else {
        out.push(part);
      }
      continue;
    }

    if (part.kind === 'reasoning') {
      if (last && last.kind === 'reasoning') {
        out[lastIdx] = { kind: 'reasoning', text: last.text + part.text };
      } else {
        out.push(part);
      }
      continue;
    }

    if (part.kind === 'log') {
      if (part.text.length === 0) continue;
      if (last && last.kind === 'log') {
        const sep = last.text.endsWith('\n') ? '' : '\n';
        out[lastIdx] = { kind: 'log', stream: 'stderr', text: `${last.text}${sep}${part.text}` };
      } else {
        out.push(part);
      }
      continue;
    }

    out.push(part);
  }

  return out;
}

/**
 * Coalesce parts and group >= 3 consecutive tool calls into a ToolGroup segment.
 */
export function groupTurnParts(parts: readonly Part[]): readonly TurnRenderSegment[] {
  const coalesced = coalesceParts(parts);
  const segments: TurnRenderSegment[] = [];
  let pendingTools: ToolPart[] = [];

  const flushTools = () => {
    if (pendingTools.length === 0) return;
    if (pendingTools.length >= 3) {
      segments.push({ kind: 'tool_group', tools: pendingTools });
    } else {
      for (const tool of pendingTools) {
        segments.push({ kind: 'tool', tool });
      }
    }
    pendingTools = [];
  };

  for (const part of coalesced) {
    if (part.kind === 'tool') {
      pendingTools.push(part);
      continue;
    }
    flushTools();
    segments.push({ kind: 'part', part });
  }
  flushTools();

  return segments;
}
