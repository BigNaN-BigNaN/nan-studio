import type { AssistantDecisionOption, AssistantDecisionQuestion } from '@nan-studio/protocol';

export const DECISION_REMARK_HEADER = '补充备注：';
const DECISION_REMARK_SEPARATOR = `\n\n${DECISION_REMARK_HEADER}\n`;

export interface MultiDecisionSelectionItem {
  readonly question: AssistantDecisionQuestion;
  readonly option: AssistantDecisionOption;
}

export interface FormatDecisionReplyInput {
  readonly multiSelections?: readonly MultiDecisionSelectionItem[];
  readonly singleOption?: AssistantDecisionOption | null;
  readonly remark?: string;
}

export interface ParsedDecisionReply {
  readonly choicesText: string;
  readonly remarkText: string;
}

export interface DecisionSubmitLabelInput {
  readonly submitting: boolean;
  readonly totalQuestions: number;
  readonly selectedCount: number;
  readonly hasAnyRecommended: boolean;
  readonly allMatchRecommended: boolean;
  readonly hasRemark: boolean;
}

const CASE_PROMPT_WRAPPER_RE = /^Case\s+[^\n]+\s+prompt:\n([\s\S]*?)\nContext:\n(\{[\s\S]*\})\s*$/;

export function unwrapUserReplyText(raw?: string): string {
  if (!raw) return '';
  const m = CASE_PROMPT_WRAPPER_RE.exec(raw);
  if (!m) return raw.trim();
  return (m[1] ?? '').trim();
}

export function getDecisionOptionValue(opt: AssistantDecisionOption): string {
  return (opt.value || opt.label).trim();
}

/**
 * Format a structured decision reply combining selected option(s) and an optional remark.
 * Returns empty string when neither selection nor non-whitespace remark is provided.
 */
export function formatDecisionReply(input: FormatDecisionReplyInput): string {
  const trimmedRemark = (input.remark ?? '').trim();
  let choicesText = '';

  if (input.multiSelections && input.multiSelections.length > 0) {
    const lines: string[] = ['已确认以下决策：'];
    input.multiSelections.forEach((item, idx) => {
      lines.push(`${idx + 1}. ${item.question.title}：${getDecisionOptionValue(item.option)}`);
    });
    choicesText = lines.join('\n');
  } else if (input.singleOption) {
    choicesText = getDecisionOptionValue(input.singleOption);
  }

  if (choicesText && trimmedRemark) {
    return `${choicesText}${DECISION_REMARK_SEPARATOR}${trimmedRemark}`;
  }
  return choicesText || trimmedRemark;
}

/**
 * Split a persisted user reply back into the choice section and the remark section.
 * Normalizes CRLF so archived option matching never scans into the remark body.
 */
export function parseDecisionReply(reply: string): ParsedDecisionReply {
  const normalized = reply.replace(/\r\n/g, '\n');
  const sepIdx = normalized.indexOf(DECISION_REMARK_SEPARATOR);
  if (sepIdx === -1) {
    return { choicesText: normalized, remarkText: '' };
  }
  return {
    choicesText: normalized.slice(0, sepIdx),
    remarkText: normalized.slice(sepIdx + DECISION_REMARK_SEPARATOR.length),
  };
}

/**
 * Check whether an option in a multi-question decision card was chosen in the user's reply.
 * Only inspects the choices section (before the remark separator).
 */
export function isMultiOptionChosenFromReply(
  reply: string | null | undefined,
  question: AssistantDecisionQuestion,
  option: AssistantDecisionOption,
): boolean {
  if (!reply) return false;
  const { choicesText } = parseDecisionReply(reply);
  const optVal = getDecisionOptionValue(option);
  const optLabel = option.label.trim();
  const lines = choicesText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const matchingLine = lines.find((l) => l.includes(question.title));
  if (matchingLine) {
    return (
      matchingLine.endsWith(`：${optVal}`) ||
      matchingLine.endsWith(`:${optVal}`) ||
      matchingLine.endsWith(`：${optLabel}`) ||
      matchingLine.endsWith(`:${optLabel}`)
    );
  }
  const trimmedChoices = choicesText.trim();
  return trimmedChoices === optVal || trimmedChoices === optLabel;
}

/**
 * Check whether an option in a single-question decision card was chosen in the user's reply.
 * Only inspects the choices section (before the remark separator).
 */
export function isSingleOptionChosenFromReply(
  reply: string | null | undefined,
  option: AssistantDecisionOption,
): boolean {
  if (!reply) return false;
  const { choicesText } = parseDecisionReply(reply);
  const trimmedChoices = choicesText.trim();
  const optVal = getDecisionOptionValue(option);
  const optLabel = option.label.trim();
  return trimmedChoices === optVal || trimmedChoices === optLabel;
}

/**
 * Compute the primary submit button label for both multi-question and single-option decision cards.
 */
export function getDecisionSubmitLabel(input: DecisionSubmitLabelInput): string {
  if (input.submitting) return '提交中…';
  const unansweredCount = Math.max(0, input.totalQuestions - input.selectedCount);

  if (input.hasRemark) {
    if (input.selectedCount === 0) return '提交补充备注';
    if (unansweredCount > 0) return '提交已选与备注';
    if (input.hasAnyRecommended && input.allMatchRecommended) return '采纳推荐并附备注';
    return '提交选择与备注';
  }

  if (unansweredCount > 0) {
    return input.totalQuestions === 1 ? '请先选择一项' : `还有 ${unansweredCount} 项待选`;
  }
  if (input.hasAnyRecommended && input.allMatchRecommended) return '采纳推荐方案';
  return input.totalQuestions === 1 ? '确认选择' : '确认以上选择';
}

const CONFIRM_SECTION_RE =
  /^#{1,4}\s*.*(待确认|请确认|需要确认|确认事项|确认点|决策点|方案选择|可选方案|拍板|Open Questions?|Decisions?)/i;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const RECOMMEND_HINT_RE = /(推荐|建议选择|建议采用|首选|优先选择|recommended)/i;
const OPTION_LINE_RE =
  /^\s*(?:[-*+]\s+|\d+[.)、]\s+|#{2,5}\s+)?(?:\*\*)?\s*((?:方案|选项|策略|路径|路线|Option|Plan)\s*[A-Za-z0-9]+)\s*(?:\*\*)?\s*(?:[（(][^）)\n]{1,18}[）)])?\s*(?:\*\*)?\s*[:：\-—–]?\s*(.*)$/i;

function stripMdInline(raw: string): string {
  return raw
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1).trimEnd()}…`;
}

function extractPrioritySection(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const collected: string[] = [];
  let activeLevel = 0;

  for (const line of lines) {
    const hm = line.match(HEADING_RE);
    if (hm) {
      const level = hm[1]?.length ?? 0;
      if (CONFIRM_SECTION_RE.test(line)) {
        activeLevel = level;
        collected.push(line);
        continue;
      }
      if (activeLevel > 0 && level <= activeLevel) {
        activeLevel = 0;
      }
    }
    if (activeLevel > 0) {
      collected.push(line);
    }
  }
  return collected.join('\n').trim();
}

function scanFallbackOptionsFromText(text: string): AssistantDecisionOption[] {
  const results: AssistantDecisionOption[] = [];
  const seenKeys = new Set<string>();
  const lines = text.split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('```')) continue;
    const match = rawLine.match(OPTION_LINE_RE);
    if (!match?.[1]) continue;

    const code = match[1].replace(/\s+/g, ' ').trim();
    const key = code.toLowerCase().replace(/\s+/g, '');
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const restClean = stripMdInline(match[2] ?? '');
    const isRecommended = RECOMMEND_HINT_RE.test(rawLine);
    const detailClean = restClean
      .replace(/^[\s*`]*[（(]\s*(?:推荐|首选|建议|recommended)\s*[）)]\s*[\s*`]*[:：\-—–]?\s*/i, '')
      .replace(/[（(]\s*(?:推荐|首选|建议|recommended)\s*[）)]/gi, '')
      .replace(/^[\s*`]*[:：\-—–]+\s*/, '')
      .replace(/^\*+\s*/, '')
      .trim();

    const firstSentence = detailClean.split(/[。；;！!]/)[0]?.trim() ?? '';
    const shortDetail = firstSentence ? truncateText(firstSentence, 28) : '';
    const label = shortDetail ? `${code} · ${shortDetail}` : code;
    const value = shortDetail ? `按${code}执行：${shortDetail}` : `按${code}执行`;

    results.push({
      label,
      ...(detailClean && detailClean !== shortDetail ? { description: truncateText(detailClean, 80) } : {}),
      value,
      ...(isRecommended ? { recommended: true } : {}),
    });
    if (results.length >= 5) break;
  }

  return results;
}

/**
 * Lightweight fallback parser that extracts option lists from plain Markdown
 * when the model forgets to emit structured `request_human.options`.
 * Requires at least 2 options to avoid false positives on prose.
 */
export function extractFallbackDecisionOptions(
  markdown: string | undefined,
): readonly AssistantDecisionOption[] {
  const text = (markdown ?? '').trim();
  if (!text) return [];

  const prioritySection = extractPrioritySection(text);
  let options = prioritySection ? scanFallbackOptionsFromText(prioritySection) : [];
  if (options.length < 2) {
    options = scanFallbackOptionsFromText(text);
  }
  if (options.length < 2) return [];

  options.sort((a, b) => Number(Boolean(b.recommended)) - Number(Boolean(a.recommended)));
  return options;
}
