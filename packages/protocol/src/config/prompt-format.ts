import type { StudioError } from '../kernel/error.js';
import { makeError } from '../kernel/error.js';
import type { Result } from '../kernel/result.js';
import { err, ok } from '../kernel/result.js';
import type { ConfigLayer } from './types.js';

export interface PromptPlaceholder {
  readonly index: number;
  readonly raw: string;
  readonly label: string;
  readonly displayLabel: string;
  readonly start: number;
  readonly end: number;
}

export interface FormatPromptValidation {
  readonly ok: boolean;
  readonly expected: number;
  readonly actual: number;
  readonly error?: string;
}

export interface DynamicPromptRefMatch {
  readonly raw: string;
  readonly ref: string;
  readonly args: readonly string[];
  readonly start: number;
  readonly end: number;
  readonly parseError?: string;
}

export type PromptAssetToken =
  | { readonly kind: 'text'; readonly text: string }
  | {
      readonly kind: 'placeholder';
      readonly raw: string;
      readonly index: number;
      readonly label: string;
      readonly displayLabel: string;
    };

export type AgentPromptToken =
  | { readonly kind: 'text'; readonly text: string }
  | {
      readonly kind: 'var';
      readonly raw: string;
      readonly varKey: string;
      readonly varType: 'input' | 'workspace' | 'flow';
    }
  | {
      readonly kind: 'prompt_ref';
      readonly raw: string;
      readonly ref: string;
      readonly args: readonly string[];
      readonly parseError?: string;
    };

export type PromptPreviewSegment =
  | { readonly kind: 'text'; readonly text: string }
  | {
      readonly kind: 'var';
      readonly raw: string;
      readonly varKey: string;
      readonly varType: 'input' | 'workspace' | 'flow';
      readonly resolvedValue?: string;
    }
  | { readonly kind: 'arg'; readonly label: string; readonly value: string; readonly index: number }
  | { readonly kind: 'error'; readonly raw: string; readonly message: string };

export interface PromptAssetLike {
  readonly id: string;
  readonly title: string;
  readonly content: string;
  readonly layer?: ConfigLayer;
}

const PROMPT_SLOT_RE = /(\\)?\{\{(?:\s*:\s*([^}\r\n]*?)\s*|\s*)\}\}/g;
const AGENT_VAR_RE = /\{\{\s*(input|workspace\.path|studio\.workspace|studio\.roster)\s*\}\}/g;
const FLOW_VAR_RE =
  /\{\{\s*(input|previous|prev\.output|workspace\.path|workspace\.gitDiffStat|gate\.comment|payload\.json|inputs\.[a-zA-Z0-9_-]+|input\.[a-zA-Z0-9_-]+|vars\.[a-zA-Z0-9_-]+|globals\.[a-zA-Z0-9_-]+|step\.[a-zA-Z0-9_-]+\.output)\s*\}\}/g;

const ASSISTANT_VAR_RE =
  /\{\{\s*(input|workspace\.path|studio\.workspace|studio\.roster|context\.\w+)\s*\}\}/g;
function getScopeVarRegex(scope: 'agent' | 'flow' | 'assistant'): RegExp {
  if (scope === 'assistant') return ASSISTANT_VAR_RE;
  return scope === 'flow' ? FLOW_VAR_RE : AGENT_VAR_RE;
}

function classifyVarType(varKey: string): 'input' | 'workspace' | 'flow' {
  if (varKey === 'input') return 'input';
  if (varKey === 'workspace.path' || varKey === 'studio.workspace' || varKey === 'studio.roster') {
    return 'workspace';
  }
  return 'flow';
}

export function makePromptSlotRaw(label?: string): string {
  const clean = String(label ?? '')
    .replace(/[}\r\n]+/g, '')
    .trim();
  return clean ? `{{:${clean}}}` : '{{}}';
}

export function extractPromptPlaceholders(template: string): readonly PromptPlaceholder[] {
  const source = String(template || '');
  const result: PromptPlaceholder[] = [];
  PROMPT_SLOT_RE.lastIndex = 0;
  let match: RegExpExecArray | null = PROMPT_SLOT_RE.exec(source);
  while (match !== null) {
    if (match[1] !== '\\') {
      const index = result.length;
      const label = (match[2] ?? '').trim();
      result.push({
        index,
        raw: match[0],
        label,
        displayLabel: label || `参数 ${index + 1}`,
        start: match.index,
        end: match.index + match[0].length,
      });
    }
    match = PROMPT_SLOT_RE.exec(source);
  }
  return result;
}

export function validatePromptFormatArgs(template: string, args: readonly string[]): FormatPromptValidation {
  const placeholders = extractPromptPlaceholders(template);
  const expected = placeholders.length;
  const actual = args.length;
  if (actual !== expected) {
    return {
      ok: false,
      expected,
      actual,
      error: `占位符个数不匹配：模板预留了 ${expected} 个占位符，当前提供了 ${actual} 个参数`,
    };
  }
  return { ok: true, expected, actual };
}

export function formatPromptAsset(template: string, args: readonly string[]): string {
  const check = validatePromptFormatArgs(template, args);
  if (!check.ok) {
    throw new Error(check.error);
  }
  const source = String(template || '');
  let idx = 0;
  return source.replace(PROMPT_SLOT_RE, (full, escaped: string | undefined) => {
    if (escaped === '\\') return full.slice(1);
    return String(args[idx++] ?? '');
  });
}

export function tokenizePromptAsset(template: string): readonly PromptAssetToken[] {
  const source = String(template || '');
  const tokens: PromptAssetToken[] = [];
  let cursor = 0;
  let slotIdx = 0;
  PROMPT_SLOT_RE.lastIndex = 0;
  let match: RegExpExecArray | null = PROMPT_SLOT_RE.exec(source);
  while (match !== null) {
    if (match[1] !== '\\') {
      if (match.index > cursor) {
        tokens.push({ kind: 'text', text: source.slice(cursor, match.index) });
      }
      const label = (match[2] ?? '').trim();
      tokens.push({
        kind: 'placeholder',
        raw: match[0],
        index: slotIdx,
        label,
        displayLabel: label || `参数 ${slotIdx + 1}`,
      });
      slotIdx++;
      cursor = match.index + match[0].length;
    }
    match = PROMPT_SLOT_RE.exec(source);
  }
  if (cursor < source.length) {
    tokens.push({ kind: 'text', text: source.slice(cursor) });
  }
  return tokens;
}

export function serializeDynamicPromptRef(ref: string, args: readonly string[] = []): string {
  const cleanRef = String(ref || '').trim();
  if (!args || args.length === 0) return `{{prompt:${cleanRef}}}`;
  return `{{prompt:${cleanRef} | ${JSON.stringify(args.map((a) => String(a ?? '')))}}}`;
}

export function findDynamicPromptRefs(text: string): readonly DynamicPromptRefMatch[] {
  const source = String(text || '');
  const matches: DynamicPromptRefMatch[] = [];
  const prefix = '{{prompt:';
  let pos = 0;

  while (pos < source.length) {
    const start = source.indexOf(prefix, pos);
    if (start < 0) break;
    if (start > 0 && source[start - 1] === '\\') {
      pos = start + prefix.length;
      continue;
    }

    let i = start + prefix.length;
    let refEnd = -1;
    let hasPipe = false;

    while (i < source.length) {
      if (source[i] === '|') {
        refEnd = i;
        hasPipe = true;
        break;
      }
      if (source[i] === '}' && source[i + 1] === '}') {
        refEnd = i;
        break;
      }
      if (source[i] === '\n' || source[i] === '\r') {
        break;
      }
      i++;
    }

    if (refEnd < 0) {
      pos = start + prefix.length;
      continue;
    }

    const ref = source.slice(start + prefix.length, refEnd).trim();
    if (!hasPipe) {
      const end = refEnd + 2;
      matches.push({
        raw: source.slice(start, end),
        ref,
        args: [],
        start,
        end,
        ...(ref ? {} : { parseError: '动态 Prompt 引用缺少 ID' }),
      });
      pos = end;
      continue;
    }

    let j = refEnd + 1;
    while (j < source.length && /\s/.test(source[j] ?? '')) j++;

    if (source[j] === '[') {
      let depth = 0;
      let inStr = false;
      let esc = false;
      let arrEnd = -1;
      for (let k = j; k < source.length; k++) {
        const ch = source[k];
        if (inStr) {
          if (esc) {
            esc = false;
          } else if (ch === '\\') {
            esc = true;
          } else if (ch === '"') {
            inStr = false;
          }
          continue;
        }
        if (ch === '"') {
          inStr = true;
        } else if (ch === '[') {
          depth++;
        } else if (ch === ']') {
          depth--;
          if (depth === 0) {
            arrEnd = k + 1;
            break;
          }
        }
      }

      if (arrEnd > 0) {
        let closePos = arrEnd;
        while (closePos < source.length && /\s/.test(source[closePos] ?? '')) closePos++;
        if (source[closePos] === '}' && source[closePos + 1] === '}') {
          const end = closePos + 2;
          const jsonText = source.slice(j, arrEnd);
          let args: string[] = [];
          let parseError: string | undefined;
          if (!ref) {
            parseError = '动态 Prompt 引用缺少 ID';
          } else {
            try {
              const parsed: unknown = JSON.parse(jsonText);
              if (!Array.isArray(parsed)) {
                parseError = '参数列表必须是 JSON 字符串数组';
              } else {
                args = parsed.map((v) => (v === null || v === undefined ? '' : String(v)));
              }
            } catch {
              parseError = '参数列表 JSON 语法错误';
            }
          }
          matches.push({
            raw: source.slice(start, end),
            ref,
            args,
            start,
            end,
            ...(parseError ? { parseError } : {}),
          });
          pos = end;
          continue;
        }
      }
    }

    const fallbackClose = source.indexOf('}}', refEnd + 1);
    if (fallbackClose < 0) {
      pos = start + prefix.length;
      continue;
    }
    const end = fallbackClose + 2;
    matches.push({
      raw: source.slice(start, end),
      ref,
      args: [],
      start,
      end,
      parseError: '参数列表格式无效，应为 JSON 数组如 ["值1", "值2"]',
    });
    pos = end;
  }

  return matches;
}

export function tokenizeAgentPrompt(
  text: string,
  scope: 'agent' | 'flow' | 'assistant' = 'agent',
): readonly AgentPromptToken[] {
  const source = String(text || '');
  const refs = findDynamicPromptRefs(source);

  interface Span {
    readonly start: number;
    readonly end: number;
    readonly token: AgentPromptToken;
  }

  const spans: Span[] = refs.map((r) => ({
    start: r.start,
    end: r.end,
    token: {
      kind: 'prompt_ref',
      raw: r.raw,
      ref: r.ref,
      args: r.args,
      ...(r.parseError ? { parseError: r.parseError } : {}),
    },
  }));

  const varRe = getScopeVarRegex(scope);
  varRe.lastIndex = 0;
  let vm: RegExpExecArray | null = varRe.exec(source);
  while (vm !== null) {
    const start = vm.index;
    const end = start + vm[0].length;
    if (!spans.some((s) => start >= s.start && start < s.end)) {
      const varKey = (vm[1] ?? '').trim();
      spans.push({
        start,
        end,
        token: {
          kind: 'var',
          raw: vm[0],
          varKey,
          varType: classifyVarType(varKey),
        },
      });
    }
    vm = varRe.exec(source);
  }

  spans.sort((a, b) => a.start - b.start);

  const tokens: AgentPromptToken[] = [];
  let cursor = 0;
  for (const s of spans) {
    if (s.start > cursor) {
      tokens.push({ kind: 'text', text: source.slice(cursor, s.start) });
    }
    tokens.push(s.token);
    cursor = s.end;
  }
  if (cursor < source.length) {
    tokens.push({ kind: 'text', text: source.slice(cursor) });
  }
  return tokens;
}

export function resolvePromptAssetById(
  ref: string,
  prompts: readonly PromptAssetLike[],
): PromptAssetLike | undefined {
  const key = String(ref || '').trim();
  if (!key) return undefined;
  return prompts.find((p) => p.id === key);
}

export function expandDynamicPromptRefs(
  template: string,
  prompts: readonly PromptAssetLike[],
): Result<string, StudioError> {
  const source = String(template || '');
  const refs = findDynamicPromptRefs(source);
  if (refs.length === 0) return ok(source);

  let out = '';
  let cursor = 0;
  for (const m of refs) {
    if (m.start > cursor) out += source.slice(cursor, m.start);
    if (m.parseError) {
      return err(makeError('CONFIG_INVALID', `动态 Prompt「${m.ref || '未命名'}」解析失败：${m.parseError}`));
    }
    const found = resolvePromptAssetById(m.ref, prompts);
    if (!found) {
      return err(makeError('CONFIG_INVALID', `找不到动态 Prompt 资产「${m.ref}」，请检查当前工作区三层配置`));
    }
    const check = validatePromptFormatArgs(found.content || '', m.args);
    if (!check.ok) {
      return err(makeError('CONFIG_INVALID', `Prompt「${found.title}」${check.error}`));
    }
    out += formatPromptAsset(found.content || '', m.args);
    cursor = m.end;
  }
  if (cursor < source.length) out += source.slice(cursor);
  return ok(out);
}

function pushTextWithTemplateVars(
  out: PromptPreviewSegment[],
  text: string,
  scope: 'agent' | 'flow',
  workspacePath?: string,
): void {
  if (!text) return;
  let cursor = 0;
  const varRe = getScopeVarRegex(scope);
  varRe.lastIndex = 0;
  let match: RegExpExecArray | null = varRe.exec(text);
  while (match !== null) {
    if (match.index > cursor) {
      out.push({ kind: 'text', text: text.slice(cursor, match.index) });
    }
    const varKey = (match[1] ?? '').trim();
    const varType = classifyVarType(varKey);
    out.push({
      kind: 'var',
      raw: match[0],
      varKey,
      varType,
      ...(varType === 'workspace' && workspacePath ? { resolvedValue: workspacePath } : {}),
    });
    cursor = match.index + match[0].length;
    match = varRe.exec(text);
  }
  if (cursor < text.length) {
    out.push({ kind: 'text', text: text.slice(cursor) });
  }
}

export function buildAgentPromptPreviewSegments(
  template: string,
  prompts: readonly PromptAssetLike[],
  workspacePath?: string,
  scope: 'agent' | 'flow' = 'agent',
): readonly PromptPreviewSegment[] {
  const tokens = tokenizeAgentPrompt(template, scope);
  const out: PromptPreviewSegment[] = [];

  for (const tok of tokens) {
    if (tok.kind === 'text') {
      out.push({ kind: 'text', text: tok.text });
      continue;
    }
    if (tok.kind === 'var') {
      out.push({
        kind: 'var',
        raw: tok.raw,
        varKey: tok.varKey,
        varType: tok.varType,
        ...(tok.varType === 'workspace' && workspacePath ? { resolvedValue: workspacePath } : {}),
      });
      continue;
    }
    if (tok.parseError) {
      out.push({ kind: 'error', raw: tok.raw, message: `Prompt「${tok.ref || '未命名'}」${tok.parseError}` });
      continue;
    }
    const found = resolvePromptAssetById(tok.ref, prompts);
    if (!found) {
      out.push({ kind: 'error', raw: tok.raw, message: `找不到 Prompt 资产「${tok.ref}」` });
      continue;
    }
    const content = found.content || '';
    const check = validatePromptFormatArgs(content, tok.args);
    if (!check.ok) {
      out.push({ kind: 'error', raw: tok.raw, message: `Prompt「${found.title}」${check.error}` });
      continue;
    }
    const slotTokens = tokenizePromptAsset(content);
    for (const st of slotTokens) {
      if (st.kind === 'text') {
        const unescaped = st.text.replace(/\\(\{\{(?:\s*:\s*[^}\r\n]*?\s*|\s*)\}\})/g, '$1');
        pushTextWithTemplateVars(out, unescaped, scope, workspacePath);
      } else {
        out.push({
          kind: 'arg',
          label: st.displayLabel,
          value: String(tok.args[st.index] ?? ''),
          index: st.index,
        });
      }
    }
  }

  return out;
}
