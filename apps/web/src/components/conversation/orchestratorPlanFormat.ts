import type { AssistantDecisionOption, AssistantDecisionQuestion } from '@nan-studio/protocol';

export interface OrchestratorActionItem {
  readonly kind: string;
  readonly icon: string;
  readonly label: string;
  readonly title: string;
  readonly detail?: string;
  readonly meta?: readonly string[];
}

export interface OrchestratorDecisionRequest {
  readonly prompt: string;
  readonly options?: readonly AssistantDecisionOption[];
  readonly questions?: readonly AssistantDecisionQuestion[];
}

export interface ParsedOrchestratorPlan {
  readonly kind: 'plan';
  readonly summary?: string;
  readonly replies: readonly string[];
  readonly actions: readonly OrchestratorActionItem[];
  readonly decisions: readonly OrchestratorDecisionRequest[];
  readonly rawJson: string;
  readonly leadingProse?: string;
  readonly trailingProse?: string;
  readonly streaming?: boolean;
}

const KNOWN_ORCHESTRATOR_STEP_KINDS = new Set([
  'reply',
  'draft_agent',
  'draft_lite_flow',
  'draft_materials',
  'draft_assets_ref',
  'propose_config_write',
  'spawn_work',
  'start_work',
  'adopt_draft',
  'arm_wait',
  'propose_branch',
  'propose_join',
  'propose_patch_node',
  'propose_remove_node',
  'propose_fork_alternative',
  'suggest_land',
  'request_human',
  'close_plan',
]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function asNonEmptyString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

function parseDecisionOptions(raw: unknown): readonly AssistantDecisionOption[] {
  if (!Array.isArray(raw)) return [];
  const out: AssistantDecisionOption[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const label = asNonEmptyString(item['label']);
    if (!label) continue;
    const description = asNonEmptyString(item['description']);
    const value = asNonEmptyString(item['value']);
    const recommended = item['recommended'] === true;
    out.push({
      label,
      ...(description ? { description } : {}),
      ...(value ? { value } : {}),
      ...(recommended ? { recommended: true } : {}),
    });
  }
  return out;
}

function parseDecisionQuestions(raw: unknown): readonly AssistantDecisionQuestion[] {
  if (!Array.isArray(raw)) return [];
  const out: AssistantDecisionQuestion[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = asNonEmptyString(item['id']);
    const title = asNonEmptyString(item['title']);
    const options = parseDecisionOptions(item['options']);
    if (!id || !title || options.length === 0) continue;
    const detail = asNonEmptyString(item['detail']);
    out.push({
      id,
      title,
      ...(detail ? { detail } : {}),
      options,
    });
  }
  return out;
}

function parseRequestHumanDecision(step: Record<string, unknown>): OrchestratorDecisionRequest | null {
  const prompt = asNonEmptyString(step['prompt']) ?? '请确认以下决策';
  const options = parseDecisionOptions(step['options']);
  const questions = parseDecisionQuestions(step['questions']);
  if (options.length === 0 && questions.length === 0) return null;
  return {
    prompt,
    ...(options.length > 0 ? { options } : {}),
    ...(questions.length > 0 ? { questions } : {}),
  };
}

function formatStepToAction(step: Record<string, unknown>): OrchestratorActionItem | null {
  const kind = typeof step['kind'] === 'string' ? step['kind'] : '';
  if (!kind || kind === 'reply') return null;

  switch (kind) {
    case 'propose_branch': {
      const title = asNonEmptyString(step['title']) ?? '新分支';
      const goal = asNonEmptyString(step['goal']);
      const meta: string[] = [];
      const tempId = asNonEmptyString(step['tempId']);
      if (tempId) meta.push(`#${tempId}`);
      const agentId = asNonEmptyString(step['agentId']);
      if (agentId) meta.push(`@${agentId}`);
      const wsId = asNonEmptyString(step['workspaceId']);
      if (wsId) meta.push(wsId);
      if (step['includeGate'] === true) meta.push('含门禁');
      return {
        kind,
        icon: '🌿',
        label: '规划分支',
        title,
        ...(goal ? { detail: goal } : {}),
        ...(meta.length > 0 ? { meta } : {}),
      };
    }
    case 'propose_join': {
      const title = asNonEmptyString(step['title']) ?? '汇合节点';
      const deps = Array.isArray(step['dependsOn']) ? step['dependsOn'] : [];
      return {
        kind,
        icon: '🔀',
        label: '规划汇合',
        title,
        ...(deps.length > 0 ? { meta: [`汇合 ${deps.length} 路`] } : {}),
      };
    }
    case 'arm_wait': {
      const wait = isRecord(step['wait']) ? step['wait'] : undefined;
      const label = asNonEmptyString(wait?.['label']) ?? '人工等待节点';
      const reason = asNonEmptyString(wait?.['reason']);
      return {
        kind,
        icon: '⏸',
        label: '等待投喂',
        title: label,
        ...(reason ? { detail: reason } : {}),
      };
    }
    case 'propose_patch_node': {
      const nodeId = asNonEmptyString(step['planNodeId']) ?? '目标节点';
      const title = asNonEmptyString(step['title']) ?? nodeId;
      const detail = asNonEmptyString(step['reason']) ?? asNonEmptyString(step['goal']);
      return {
        kind,
        icon: '✏️',
        label: '调整节点',
        title,
        ...(detail ? { detail } : {}),
      };
    }
    case 'propose_remove_node': {
      const nodeId = asNonEmptyString(step['planNodeId']) ?? '目标节点';
      const reason = asNonEmptyString(step['reason']);
      return {
        kind,
        icon: '🗑',
        label: '移除节点',
        title: nodeId,
        ...(reason ? { detail: reason } : {}),
      };
    }
    case 'propose_fork_alternative': {
      const title = asNonEmptyString(step['title']) ?? '换路分叉';
      const detail = asNonEmptyString(step['reason']) ?? asNonEmptyString(step['goal']);
      return {
        kind,
        icon: '🔱',
        label: '换路分叉',
        title,
        ...(detail ? { detail } : {}),
      };
    }
    case 'spawn_work': {
      const title = asNonEmptyString(step['title']) ?? '新工作';
      const goal = asNonEmptyString(step['goal']);
      const agentId = asNonEmptyString(step['agentId']);
      return {
        kind,
        icon: '⚡',
        label: '派发工作',
        title,
        ...(goal ? { detail: goal } : {}),
        ...(agentId ? { meta: [`@${agentId}`] } : {}),
      };
    }
    case 'start_work': {
      const workId = asNonEmptyString(step['workId']) ?? '工作';
      return { kind, icon: '▶', label: '启动工作', title: workId };
    }
    case 'adopt_draft': {
      const workId = asNonEmptyString(step['workId']) ?? '草稿工作';
      return { kind, icon: '✓', label: '采纳草稿', title: workId };
    }
    case 'suggest_land': {
      const target = asNonEmptyString(step['planNodeId']) ?? asNonEmptyString(step['leaseId']) ?? '工作分支';
      const reason = asNonEmptyString(step['reason']);
      return {
        kind,
        icon: '🚀',
        label: '建议合并分支',
        title: target,
        detail: reason ?? '需由你在分支操作条或「分支对比」视图中显式确认合并',
      };
    }
    case 'request_human': {
      const prompt = asNonEmptyString(step['prompt']) ?? '等待人工确认';
      return {
        kind,
        icon: '🙋',
        label: '需你确认',
        title: prompt,
      };
    }
    case 'close_plan': {
      const reason = asNonEmptyString(step['reason']) ?? '建议结束当前规划图';
      return {
        kind,
        icon: '✅',
        label: '建议收口',
        title: reason,
      };
    }
    case 'draft_lite_flow': {
      const id = asNonEmptyString(step['id']) ?? '规划模板草案';
      const layer = step['layer'] === 'global' ? '全局层' : '工作区层';
      return { kind, icon: '📐', label: '规划模板草案', title: id, meta: [layer] };
    }
    case 'draft_materials': {
      const items = Array.isArray(step['items']) ? step['items'] : [];
      const titles = items
        .map((it) => (isRecord(it) ? asNonEmptyString(it['title']) : undefined))
        .filter((t): t is string => Boolean(t));
      return {
        kind,
        icon: '📄',
        label: '素材草稿',
        title: items.length > 0 ? `生成 ${items.length} 份素材草稿` : '素材草稿',
        ...(titles.length > 0 ? { detail: titles.join('、') } : {}),
      };
    }
    case 'draft_agent': {
      const id = asNonEmptyString(step['id']) ?? '智能体草案';
      const layer = step['layer'] === 'global' ? '全局层' : '工作区层';
      return { kind, icon: '◈', label: '智能体草案', title: id, meta: [layer] };
    }
    case 'draft_assets_ref': {
      const agentId = asNonEmptyString(step['agentId']) ?? '智能体';
      return { kind, icon: '🧩', label: '资产挂载草案', title: `@${agentId}` };
    }
    case 'propose_config_write': {
      const paths = Array.isArray(step['paths'])
        ? step['paths'].filter((p): p is string => typeof p === 'string')
        : [];
      return {
        kind,
        icon: '⚙',
        label: '配置写入提议',
        title: paths.length > 0 ? paths.join(', ') : '配置变更',
      };
    }
    default:
      return null;
  }
}

function tryParsePlanObject(
  candidate: string,
  extra: { readonly leadingProse?: string; readonly trailingProse?: string },
): ParsedOrchestratorPlan | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;

  const stepsRaw = parsed['steps'];
  const summary = asNonEmptyString(parsed['summary']);
  if (!Array.isArray(stepsRaw)) return null;

  const validSteps = stepsRaw.filter(
    (s): s is Record<string, unknown> =>
      isRecord(s) && typeof s['kind'] === 'string' && KNOWN_ORCHESTRATOR_STEP_KINDS.has(s['kind']),
  );

  // Require either at least one recognized orchestrator step or an empty steps[] accompanied by a summary
  if (validSteps.length === 0 && !(stepsRaw.length === 0 && summary)) {
    return null;
  }

  const replies: string[] = [];
  const actions: OrchestratorActionItem[] = [];
  const decisions: OrchestratorDecisionRequest[] = [];
  for (const step of validSteps) {
    if (step['kind'] === 'reply') {
      const md = asNonEmptyString(step['markdown']);
      if (md) replies.push(md);
    } else if (step['kind'] === 'request_human') {
      const structured = parseRequestHumanDecision(step);
      if (structured) {
        decisions.push(structured);
      } else {
        const act = formatStepToAction(step);
        if (act) actions.push(act);
      }
    } else {
      const act = formatStepToAction(step);
      if (act) actions.push(act);
    }
  }

  let prettyJson = candidate;
  try {
    prettyJson = JSON.stringify(parsed, null, 2);
  } catch {
    // keep raw candidate
  }

  return {
    kind: 'plan',
    ...(summary ? { summary } : {}),
    replies,
    actions,
    decisions,
    rawJson: prettyJson,
    ...(extra.leadingProse ? { leadingProse: extra.leadingProse } : {}),
    ...(extra.trailingProse ? { trailingProse: extra.trailingProse } : {}),
  };
}

function unescapePartialJsonString(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1]!;
      if (next === 'n') {
        out += '\n';
        i += 1;
        continue;
      }
      if (next === 'r') {
        i += 1;
        continue;
      }
      if (next === 't') {
        out += '\t';
        i += 1;
        continue;
      }
      if (next === '"' || next === '\\' || next === '/') {
        out += next;
        i += 1;
        continue;
      }
      if (next === 'u' && i + 5 < raw.length) {
        const hex = raw.slice(i + 2, i + 6);
        const code = Number.parseInt(hex, 16);
        if (!Number.isNaN(code)) {
          out += String.fromCharCode(code);
          i += 5;
          continue;
        }
      }
    }
    out += ch;
  }
  return out;
}

function extractPartialJsonStringField(text: string, fieldName: string): string | undefined {
  const re = new RegExp(`"${fieldName}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`);
  const match = re.exec(text);
  if (!match?.[1]) return undefined;
  const decoded = unescapePartialJsonString(match[1]).trim();
  return decoded.length > 0 ? decoded : undefined;
}

/**
 * Attempts to recognize and format an Orchestrator structured JSON plan (`{ summary, steps }`)
 * into readable Markdown replies and structured action cards.
 * Returns `null` for ordinary Markdown text that is not an Orchestrator JSON envelope.
 */
export function parseOrchestratorPlanText(
  rawText: string,
  options?: { readonly isStreaming?: boolean },
): ParsedOrchestratorPlan | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  // 1. Direct JSON object
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    const direct = tryParsePlanObject(trimmed, {});
    if (direct) return direct;
  }

  // 2. Fenced ```json ... ``` or ``` ... ``` block
  const fenceRe = /```(?:json)?\s*\r?\n([\s\S]*?)```/i;
  const fenceMatch = fenceRe.exec(rawText);
  if (fenceMatch?.[1]) {
    const leadingProse = rawText.slice(0, fenceMatch.index).trim();
    const trailingProse = rawText.slice(fenceMatch.index + fenceMatch[0].length).trim();
    const fromFence = tryParsePlanObject(fenceMatch[1].trim(), {
      ...(leadingProse ? { leadingProse } : {}),
      ...(trailingProse ? { trailingProse } : {}),
    });
    if (fromFence) return fromFence;
  }

  // 3. Fallback: balanced outer `{ ... }` inside text
  const firstBrace = rawText.indexOf('{');
  const lastBrace = rawText.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const slice = rawText.slice(firstBrace, lastBrace + 1);
    const leadingProse = rawText
      .slice(0, firstBrace)
      .replace(/```(?:json)?\s*$/i, '')
      .trim();
    const trailingProse = rawText
      .slice(lastBrace + 1)
      .replace(/^\s*```/, '')
      .trim();
    const fromSlice = tryParsePlanObject(slice, {
      ...(leadingProse ? { leadingProse } : {}),
      ...(trailingProse ? { trailingProse } : {}),
    });
    if (fromSlice) return fromSlice;
  }

  // 4. Streaming partial JSON: avoid flashing raw escaped JSON while model is still typing
  if (options?.isStreaming) {
    const looksLikePlanStart =
      /^(?:```(?:json)?\s*)?\{\s*"(?:summary|steps)"/.test(trimmed) ||
      (trimmed.includes('"summary"') && trimmed.includes('"steps"'));
    if (looksLikePlanStart) {
      const partialSummary = extractPartialJsonStringField(trimmed, 'summary');
      const partialMarkdown = extractPartialJsonStringField(trimmed, 'markdown');
      return {
        kind: 'plan',
        ...(partialSummary ? { summary: partialSummary } : {}),
        replies: partialMarkdown ? [partialMarkdown] : [],
        actions: [],
        decisions: [],
        rawJson: trimmed,
        streaming: true,
      };
    }
  }

  return null;
}

export function formatOrchestratorPlanForCopy(plan: ParsedOrchestratorPlan): string {
  const chunks: string[] = [];
  if (plan.leadingProse) chunks.push(plan.leadingProse);
  if (plan.summary && plan.replies.length === 0) chunks.push(plan.summary);
  for (const md of plan.replies) chunks.push(md);
  if (plan.actions.length > 0) {
    const lines = plan.actions.map((a) =>
      a.detail ? `- [${a.label}] ${a.title}：${a.detail}` : `- [${a.label}] ${a.title}`,
    );
    chunks.push(lines.join('\n'));
  }
  for (const dec of plan.decisions) {
    chunks.push(`[需你确认] ${dec.prompt}`);
  }
  if (plan.trailingProse) chunks.push(plan.trailingProse);
  if (chunks.length === 0 && plan.summary) chunks.push(plan.summary);
  return chunks.join('\n\n').trim();
}
