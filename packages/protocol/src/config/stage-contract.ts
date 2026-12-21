export type StageExecutionMode = 'cowork' | 'auto';

export type StageGateTrigger = 'human_click_confirm' | 'approval_gate';

export interface StageGateSpec {
  readonly name: string;
  readonly trigger: StageGateTrigger;
  readonly prompt?: string;
}

export interface StageTransitionRule {
  readonly stage: string;
  readonly when: string;
}

/**
 * OFS-inspired Stage prompt contract frontmatter:
 * separates stage SOP, inputs/outputs, human gates, and prose-based transition routing
 * from the agent's general persona.
 */
export interface StageContractFrontmatter {
  readonly schemaVersion: 1;
  readonly stage: string;
  readonly name: string;
  readonly mode: StageExecutionMode;
  readonly agent?: string;
  readonly inputs: readonly string[];
  readonly outputs: readonly string[];
  readonly gates: readonly StageGateSpec[];
  readonly to: readonly StageTransitionRule[];
}

export interface ParsedStageContract {
  readonly contract: StageContractFrontmatter;
  readonly body: string;
}

export type StageDecisionAction =
  | { readonly action: 'write_blackboard'; readonly key: string; readonly summary: string }
  | { readonly action: 'transition_to'; readonly stage: string; readonly reason: string }
  | { readonly action: 'pause_for_gate'; readonly gateName: string; readonly summary: string }
  | { readonly action: 'split_work'; readonly titles: readonly string[]; readonly reason: string };

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseInlineList(raw: string): readonly string[] | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return null;
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return [];
  return inner
    .split(',')
    .map((item) => unquote(item))
    .filter((item) => item.length > 0);
}

/**
 * Parse an OFS-style Stage Markdown file (YAML frontmatter + Markdown SOP body).
 * Zero external dependencies so protocol remains pure ES2022.
 */
export function parseStageContractMarkdown(raw: string): ParsedStageContract | null {
  const normalized = raw.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) return null;
  const endIdx = normalized.indexOf('\n---\n', 4);
  if (endIdx < 0) return null;

  const frontmatterText = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + 5).trim();
  const lines = frontmatterText.split('\n');

  let stage = '';
  let name = '';
  let mode: StageExecutionMode = 'auto';
  let agent: string | undefined;
  const inputs: string[] = [];
  const outputs: string[] = [];
  const gates: { name: string; trigger: StageGateTrigger; prompt?: string }[] = [];
  const to: { stage: string; when: string }[] = [];

  let section: 'none' | 'inputs' | 'outputs' | 'gates' | 'to' = 'none';

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const indent = rawLine.length - rawLine.trimStart().length;
    if (indent === 0) {
      section = 'none';
      const colonIdx = trimmed.indexOf(':');
      if (colonIdx < 0) continue;
      const key = trimmed.slice(0, colonIdx).trim();
      const val = trimmed.slice(colonIdx + 1).trim();

      if (key === 'stage') stage = unquote(val);
      else if (key === 'name') name = unquote(val);
      else if (key === 'mode') {
        const parsed = unquote(val);
        if (parsed === 'cowork' || parsed === 'auto') mode = parsed;
      } else if (key === 'agent' && val) {
        agent = unquote(val);
      } else if (key === 'inputs') {
        const inline = parseInlineList(val);
        if (inline) inputs.push(...inline);
        else section = 'inputs';
      } else if (key === 'outputs') {
        const inline = parseInlineList(val);
        if (inline) outputs.push(...inline);
        else section = 'outputs';
      } else if (key === 'gates') {
        section = 'gates';
      } else if (key === 'to') {
        section = 'to';
      }
      continue;
    }

    if (section === 'inputs' && trimmed.startsWith('- ')) {
      inputs.push(unquote(trimmed.slice(2)));
    } else if (section === 'outputs' && trimmed.startsWith('- ')) {
      outputs.push(unquote(trimmed.slice(2)));
    } else if (section === 'gates') {
      if (trimmed.startsWith('- ')) {
        const rest = trimmed.slice(2).trim();
        const entry: { name: string; trigger: StageGateTrigger; prompt?: string } = {
          name: '',
          trigger: 'approval_gate',
        };
        const ci = rest.indexOf(':');
        if (ci > 0) {
          const k = rest.slice(0, ci).trim();
          const v = unquote(rest.slice(ci + 1));
          if (k === 'name') entry.name = v;
          else if (k === 'trigger' && (v === 'human_click_confirm' || v === 'approval_gate')) {
            entry.trigger = v;
          } else if (k === 'prompt') entry.prompt = v;
        }
        gates.push(entry);
      } else if (gates.length > 0) {
        const last = gates[gates.length - 1]!;
        const ci = trimmed.indexOf(':');
        if (ci > 0) {
          const k = trimmed.slice(0, ci).trim();
          const v = unquote(trimmed.slice(ci + 1));
          if (k === 'name') last.name = v;
          else if (k === 'trigger' && (v === 'human_click_confirm' || v === 'approval_gate')) {
            last.trigger = v;
          } else if (k === 'prompt') last.prompt = v;
        }
      }
    } else if (section === 'to') {
      if (trimmed.startsWith('- ')) {
        const rest = trimmed.slice(2).trim();
        const entry = { stage: '', when: '' };
        const ci = rest.indexOf(':');
        if (ci > 0) {
          const k = rest.slice(0, ci).trim();
          const v = unquote(rest.slice(ci + 1));
          if (k === 'stage') entry.stage = v;
          else if (k === 'when') entry.when = v;
        }
        to.push(entry);
      } else if (to.length > 0) {
        const last = to[to.length - 1]!;
        const ci = trimmed.indexOf(':');
        if (ci > 0) {
          const k = trimmed.slice(0, ci).trim();
          const v = unquote(trimmed.slice(ci + 1));
          if (k === 'stage') last.stage = v;
          else if (k === 'when') last.when = v;
        }
      }
    }
  }

  if (!stage || !name) return null;

  return {
    contract: {
      schemaVersion: 1,
      stage,
      name,
      mode,
      ...(agent ? { agent } : {}),
      inputs,
      outputs,
      gates: gates.filter((g) => g.name.length > 0),
      to: to.filter((t) => t.stage.length > 0 && t.when.length > 0),
    },
    body,
  };
}
