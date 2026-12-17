import type {
  AgentConfig,
  AssistantPromptPreview,
  CaseBrief,
  EngineId,
  EngineStatus,
  FacetKey,
  FacetSnapshot,
  FacetValue,
  PromptContributionNode,
  PromptPreviewSection,
  PromptTraceItem,
  PromptWhen,
  WorkExecutionSettings,
  WorkTypeConfig,
} from '@nan-studio/protocol';
import {
  DEFAULT_WORK_EXECUTION_SETTINGS,
  extractPromptPlaceholders,
  serializeDynamicPromptRef,
  validateContributionTree,
} from '@nan-studio/protocol';
import {
  DEFAULT_ASSISTANT_PERSONA,
  DEFAULT_ORCHESTRATOR_CONTRIBUTION_TREE,
} from '../config/builtin-defaults.js';
import type { ConfigSnapshot } from '../config/loader.js';
import { resolveWorkspaceConfigDir } from '../config/loader.js';
import { expandAgentPersona } from './prompt-assembler.js';

export { DEFAULT_ORCHESTRATOR_CONTRIBUTION_TREE };

export interface BuildFacetSnapshotInput {
  readonly scope: { readonly kind: 'workspace'; readonly workspaceId: string } | { readonly kind: 'global' };
  readonly workTypeId?: string;
  readonly settings?: Partial<WorkExecutionSettings>;
  readonly workTypeDefaultSettings?: WorkExecutionSettings;
  readonly leaseMounted?: boolean;
  readonly engineId?: EngineId;
  readonly brief?: CaseBrief;
  readonly hasTimeline?: boolean;
  readonly hasDraftNodes?: boolean;
  readonly hasWaitNodes?: boolean;
  readonly nodesSummary?: readonly {
    readonly id: string;
    readonly kind: string;
    readonly title: string;
    readonly status: string;
    readonly draft: boolean;
  }[];
  readonly anchorNode?: {
    readonly id: string;
    readonly kind: string;
    readonly title: string;
    readonly status: string;
    readonly draft: boolean;
  };
  readonly extraSlots?: Readonly<Record<string, string>>;
}

export function normalizeWorkExecutionSettings(
  base: WorkExecutionSettings,
  patch?: Partial<WorkExecutionSettings>,
): WorkExecutionSettings {
  const extraFacets = patch?.extraFacets !== undefined ? patch.extraFacets : base.extraFacets;
  return {
    isolation: patch?.isolation ?? base.isolation,
    lockPolicy: patch?.lockPolicy ?? base.lockPolicy,
    requiredLocks: patch?.requiredLocks ?? base.requiredLocks,
    landingMode: patch?.landingMode ?? base.landingMode,
    gatePolicy: patch?.gatePolicy ?? base.gatePolicy,
    branchAssist: patch?.branchAssist ?? base.branchAssist,
    joinAssist: patch?.joinAssist ?? base.joinAssist,
    topologyEditAssist: patch?.topologyEditAssist ?? base.topologyEditAssist ?? 'off',
    manualDrag: patch?.manualDrag ?? base.manualDrag ?? false,
    autoConfirmDrafts: patch?.autoConfirmDrafts ?? base.autoConfirmDrafts,
    ...(extraFacets !== undefined ? { extraFacets } : {}),
  };
}

export function buildAssistantRuntimeSlots(
  configSnapshot: ConfigSnapshot,
  scope: { readonly kind: 'workspace'; readonly workspaceId: string } | { readonly kind: 'global' },
  engines?: readonly EngineStatus[],
): { readonly workspaceContext: string; readonly roster: string; readonly workspacePath?: string } {
  const targetWs =
    scope.kind === 'workspace'
      ? configSnapshot.workspacesById.get(scope.workspaceId as never)
      : configSnapshot.activeWorkspaceId
        ? configSnapshot.workspacesById.get(configSnapshot.activeWorkspaceId)
        : configSnapshot.workspaces[0];

  const homeDir = configSnapshot.paths?.homeDir ?? '~/.ns-dev';
  const globalConfigDir = configSnapshot.paths?.globalConfigDir ?? `${homeDir}/config`;
  const targetWsConfigDir = targetWs ? resolveWorkspaceConfigDir(homeDir, targetWs) : undefined;

  const wsLines: string[] = [];
  if (targetWs) {
    wsLines.push(
      `- 目标工作区：**${targetWs.title}**（id: \`${targetWs.id}\`，默认隔离: \`${targetWs.isolation}\`）`,
    );
    wsLines.push(`- 工作区根目录：\`${targetWs.rootPath}\``);
    wsLines.push(`- 工作区配置目录（\`.ns\`）：\`${targetWsConfigDir}\``);
  } else {
    wsLines.push('- 当前作用域：全局（未指定单个工作区）');
  }
  wsLines.push(`- 全局配置目录：\`${globalConfigDir}\``);
  if (configSnapshot.workspaces.length > 0) {
    const others = configSnapshot.workspaces
      .map((w) => `\`${w.id}\` (${w.title} -> \`${w.rootPath}\`, ${w.isolation})`)
      .join('；');
    wsLines.push(`- 已注册工作区清单：${others}`);
  } else {
    wsLines.push('- 已注册工作区清单：（暂无已注册工作区）');
  }
  wsLines.push(
    '- 平台配置接口（若环境已注入 `NAN_STUDIO_URL` / `NAN_STUDIO_TOKEN`）：`PUT $NAN_STUDIO_URL/api/config/<kind>/<id>`（`If-Match: *`）、`POST $NAN_STUDIO_URL/api/config/reload`、`GET $NAN_STUDIO_URL/api/config/snapshot`。',
  );

  // Roster slot
  const rosterSections: string[] = [];

  const validAgents = configSnapshot.agents.filter((a) => a.status === 'valid' && a.config);
  if (validAgents.length === 0) {
    rosterSections.push(
      '### 已有智能体（Agents）\n（当前环境尚无已配置的智能体，请按智能体规划规范按需为工作区或全局创建。）',
    );
  } else {
    const agentLines = validAgents.map((a) => {
      const cfg = a.config!;
      const modelPart = cfg.rawModel ?? cfg.model ?? 'default';
      const descPart = cfg.description ? ` — ${cfg.description}` : '';
      return `- \`${cfg.id}\` | **${cfg.name}** | ${cfg.engine}/${modelPart} | ${cfg.permission.mode} | [${cfg.layer}]${descPart}`;
    });
    rosterSections.push(`### 已有智能体（Agents，共 ${validAgents.length} 个）\n${agentLines.join('\n')}`);
  }

  const userPrompts = [...configSnapshot.assetsByKind.prompts.values()].filter(
    (p) => !p.id.startsWith('orchestrator-') && !p.id.startsWith('worktype-'),
  );
  if (userPrompts.length === 0) {
    rosterSections.push(
      '### 可用自定义 Prompt 资产\n（暂无自定义 Prompt 资产，建议先为工作区沉淀 Prompt 资产。）',
    );
  } else {
    const pLines = userPrompts.slice(0, 30).map((p) => {
      const title = typeof p.meta?.['name'] === 'string' ? p.meta['name'] : p.id;
      const slots = extractPromptPlaceholders(p.content);
      const token =
        slots.length === 0
          ? serializeDynamicPromptRef(p.id)
          : serializeDynamicPromptRef(
              p.id,
              slots.map((s) => `<${s.displayLabel}>`),
            );
      return `- \`${token}\` | **${title}** | [${p.layer}]`;
    });
    rosterSections.push(`### 可用自定义 Prompt 资产（共 ${userPrompts.length} 个）\n${pLines.join('\n')}`);
  }

  if (configSnapshot.flows.length === 0) {
    rosterSections.push('### 已有轻量流 / 蓝图（Flows）\n（当前环境暂无已配置的流程。）');
  } else {
    const flowLines = configSnapshot.flows.map((f) => {
      let name = f.id;
      let desc = '';
      if (f.rawJson) {
        try {
          const parsed = JSON.parse(f.rawJson) as { name?: string; description?: string };
          if (typeof parsed.name === 'string' && parsed.name.trim()) name = parsed.name.trim();
          if (typeof parsed.description === 'string' && parsed.description.trim()) {
            desc = ` — ${parsed.description.trim()}`;
          }
        } catch {
          // ignore invalid json
        }
      }
      return `- \`${f.id}\` | **${name}** | ${f.profile ?? 'lite'} | [${f.layer}]${desc}`;
    });
    rosterSections.push(
      `### 已有轻量流 / 蓝图（Flows，共 ${configSnapshot.flows.length} 个）\n${flowLines.join('\n')}`,
    );
  }

  const engineDefaults = configSnapshot.engineDefaults;
  const engLines: string[] = [];
  const engIds: EngineId[] = ['agy', 'cursor', 'codebuddy', 'codex', 'native'];
  for (const id of engIds) {
    const st = engines?.find((e) => e.id === id);
    const def = engineDefaults?.[id];
    const availText = st ? (st.available ? '可用' : '未就绪') : '未探测';
    const defText = def?.resolvedDefaultModel ?? 'default';
    const aliasEntries = Object.entries(def?.aliases ?? {});
    const aliasText =
      aliasEntries.length > 0 ? `，假名: ${aliasEntries.map(([k, v]) => `@${k}→${v}`).join(', ')}` : '';
    engLines.push(`- \`${id}\`：${availText}，默认模型 \`${defText}\`${aliasText}`);
  }
  rosterSections.push(`### 可用执行引擎与模型假名\n${engLines.join('\n')}`);

  return {
    workspaceContext: wsLines.join('\n'),
    roster: rosterSections.join('\n\n'),
    ...(targetWs?.rootPath ? { workspacePath: targetWs.rootPath } : {}),
  };
}

export function buildAssistantFacetSnapshot(input: BuildFacetSnapshotInput): FacetSnapshot {
  const base = input.workTypeDefaultSettings ?? DEFAULT_WORK_EXECUTION_SETTINGS;
  const settings = normalizeWorkExecutionSettings(base, input.settings);
  const workTypeId = input.workTypeId ?? 'code-feature';

  const facets: Partial<Record<FacetKey, FacetValue>> = {
    ...(settings.extraFacets ?? {}),
    scope: input.scope.kind,
    workType: workTypeId,
    isolation: settings.isolation,
    lockPolicy: settings.lockPolicy,
    hasRequiredLocks: settings.requiredLocks.length > 0,
    landingMode: settings.landingMode,
    gatePolicy: settings.gatePolicy,
    branchAssist: settings.branchAssist,
    joinAssist: settings.joinAssist,
    topologyEditAssist: settings.topologyEditAssist ?? 'off',
    manualDrag: settings.manualDrag ?? false,
    autoConfirmDrafts: settings.autoConfirmDrafts,
    leaseMounted: input.leaseMounted ?? false,
    ...(input.engineId !== undefined ? { engineId: input.engineId } : {}),
    hasBrief: Boolean(input.brief?.goal?.trim() || input.brief?.title?.trim()),
    hasTimeline: input.hasTimeline ?? false,
    hasDraftNodes: input.hasDraftNodes ?? false,
    hasWaitNodes: input.hasWaitNodes ?? false,
  };

  const slots: Record<string, string> = {
    ...(input.extraSlots ?? {}),
  };
  if (input.brief && (input.brief.title.trim() || input.brief.goal.trim())) {
    const lines = [`标题：${input.brief.title}`, `目标：${input.brief.goal}`];
    if (input.brief.constraints?.trim()) {
      lines.push(`约束：${input.brief.constraints.trim()}`);
    }
    slots['caseBrief'] = lines.join('\n');
  }

  if (settings.requiredLocks.length > 0) {
    slots['requiredLocks'] = `以下资源锁必须在相关分支目标中显式协调：${settings.requiredLocks.join(', ')}`;
  }

  if (input.nodesSummary && input.nodesSummary.length > 0) {
    slots['topologySummary'] = input.nodesSummary
      .map((n) => `- [${n.kind}] ${n.title} (${n.draft ? 'draft' : n.status}, id=${n.id})`)
      .join('\n');
  }

  if (input.anchorNode) {
    slots['anchorNode'] =
      `当前用户锚定节点：${input.anchorNode.title} (id=${input.anchorNode.id}, kind=${input.anchorNode.kind}, status=${input.anchorNode.draft ? 'draft' : input.anchorNode.status})。` +
      `若使用 propose_branch 提出新分支，请通过 parentNodeId="${input.anchorNode.id}" 接在该节点之后。`;
  }

  return { facets, slots };
}

export function evaluatePromptWhen(
  when: PromptWhen | undefined,
  snapshot: FacetSnapshot,
): { readonly matched: true } | { readonly matched: false; readonly reason: string } {
  if (!when) return { matched: true };

  if (when.facets) {
    for (const [key, allowed] of Object.entries(when.facets)) {
      if (!allowed) continue;
      const cur = snapshot.facets[key as FacetKey];
      if (!allowed.includes(cur as FacetValue)) {
        return {
          matched: false,
          reason: `facet.${key}=${String(cur)} 不在 [${allowed.map((v) => String(v)).join(', ')}]`,
        };
      }
    }
  }

  if (when.hasSlots) {
    for (const slotKey of when.hasSlots) {
      const val = snapshot.slots[slotKey];
      if (!val || val.trim().length === 0) {
        return {
          matched: false,
          reason: `slot.${slotKey} 为空`,
        };
      }
    }
  }

  return { matched: true };
}

function parseFrontmatterWhen(raw: unknown): PromptWhen | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  let facets: Record<string, readonly FacetValue[]> | undefined;
  if (obj['facets'] && typeof obj['facets'] === 'object' && !Array.isArray(obj['facets'])) {
    facets = {};
    for (const [k, vals] of Object.entries(obj['facets'] as Record<string, unknown>)) {
      if (Array.isArray(vals)) {
        const clean = vals.filter(
          (v): v is FacetValue =>
            v === null || typeof v === 'string' || typeof v === 'boolean' || typeof v === 'number',
        );
        if (clean.length > 0) facets[k] = clean;
      }
    }
  }
  const hasSlots = Array.isArray(obj['hasSlots'])
    ? obj['hasSlots'].filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    : undefined;
  if (!facets && !hasSlots) return undefined;
  return {
    ...(facets ? { facets } : {}),
    ...(hasSlots && hasSlots.length > 0 ? { hasSlots } : {}),
  };
}

function collectStaticAssetKeys(nodes: readonly PromptContributionNode[], out: Set<string>): void {
  for (const n of nodes) {
    if (n.kind === 'group') {
      collectStaticAssetKeys(n.children, out);
    } else if (n.kind === 'asset') {
      out.add(n.assetKey);
    }
  }
}

function expandBlockText(
  rawText: string,
  configSnapshot: ConfigSnapshot,
  assistantName: string,
  workspacePath?: string,
): string {
  let text = rawText.replace(/\{\{\s*assistant\.name\s*\}\}/g, assistantName);
  const exp = expandAgentPersona(text, configSnapshot, workspacePath ? { cwd: workspacePath } : undefined);
  if (exp.ok) {
    text = exp.value;
  }
  return text.trim();
}

export interface AssembleAssistantPromptOptions {
  readonly caseId?: string;
  readonly workTypeId: string;
  readonly workType?: WorkTypeConfig;
  readonly snapshot: FacetSnapshot;
  readonly configSnapshot: ConfigSnapshot;
  readonly orchestrator?: AgentConfig;
  readonly treeOverride?: readonly PromptContributionNode[];
  readonly assistantName?: string;
  readonly assistantPersona?: string;
  readonly workspacePath?: string;
}

export function assembleAssistantPrompt(opts: AssembleAssistantPromptOptions): AssistantPromptPreview {
  const configuredTree = opts.configSnapshot.promptTreesById?.get('assistant');
  const baseNodes =
    opts.treeOverride ??
    (configuredTree?.status === 'valid' ? configuredTree.config?.nodes : undefined) ??
    DEFAULT_ORCHESTRATOR_CONTRIBUTION_TREE;

  const tree: PromptContributionNode[] = [...baseNodes];
  const staticAssetKeys = new Set<string>();
  collectStaticAssetKeys(tree, staticAssetKeys);

  // Add WorkType-bound prompt assets declaratively
  const workTypeAssets = opts.workType?.promptAssets ?? [];
  if (workTypeAssets.length > 0) {
    tree.push({
      id: 'group.worktype',
      kind: 'group',
      title: `工作类型专项资产 (${opts.workType?.name ?? opts.workTypeId})`,
      autoHeading: true,
      headingLevel: 2,
      children: workTypeAssets.map((assetKey) => ({
        id: `worktype.${assetKey}`,
        kind: 'asset',
        title: `工作类型专项: ${assetKey}`,
        assetKey,
        when: { facets: { workType: [opts.workTypeId] } },
      })),
    });
    for (const k of workTypeAssets) staticAssetKeys.add(k);
  }

  // Add any custom workspace/global/builtin prompt assets carrying declarative `when` frontmatter
  const customWhenChildren: PromptContributionNode[] = [];
  for (const asset of opts.configSnapshot.assetsByKind.prompts.values()) {
    if (staticAssetKeys.has(asset.id)) continue;
    const parsedWhen = parseFrontmatterWhen(asset.meta?.['when']);
    if (!parsedWhen) continue;
    customWhenChildren.push({
      id: `custom.${asset.id}`,
      kind: 'asset',
      title: typeof asset.meta?.['name'] === 'string' ? asset.meta['name'] : asset.id,
      assetKey: asset.id,
      when: parsedWhen,
    });
  }
  if (customWhenChildren.length > 0) {
    tree.push({
      id: 'group.custom-when',
      kind: 'group',
      title: '扩展条件提示词资产',
      autoHeading: true,
      headingLevel: 2,
      children: customWhenChildren,
    });
  }

  const assistantName =
    opts.assistantName?.trim() || opts.configSnapshot.settings.assistant?.name?.trim() || 'NaN 助理';
  const trace: PromptTraceItem[] = [];
  const sectionsMeta: PromptPreviewSection[] = [];
  const sections: string[] = [];

  const headingFor = (node: PromptContributionNode, depth: number, body: string): string => {
    if (node.autoHeading !== true || !body) return body;
    const level = node.headingLevel ?? Math.min(4, Math.max(2, depth + 2));
    return `${'#'.repeat(level)} ${node.title}\n\n${body}`;
  };

  const visit = (node: PromptContributionNode, depth: number, groupTitle?: string): string[] => {
    if (node.enabled === false) {
      trace.push({
        id: node.id,
        title: node.title,
        kind: node.kind,
        status: 'skip',
        reason: 'enabled=false',
        chars: 0,
      });
      return [];
    }

    const whenCheck = evaluatePromptWhen(node.when, opts.snapshot);
    if (!whenCheck.matched) {
      trace.push({
        id: node.id,
        title: node.title,
        kind: node.kind,
        status: 'skip',
        reason: whenCheck.reason,
        ...(node.kind === 'asset' ? { assetKey: node.assetKey } : {}),
        chars: 0,
      });
      return [];
    }

    if (node.kind === 'group') {
      const childTexts: string[] = [];
      for (const child of node.children) {
        childTexts.push(...visit(child, depth + 1, node.title));
      }
      if (childTexts.length === 0) {
        trace.push({
          id: node.id,
          title: node.title,
          kind: 'group',
          status: 'skip',
          reason: '组内无命中子节点（已剪枝）',
          chars: 0,
        });
        return [];
      }
      const joined = childTexts.join('\n\n');
      const finalGroup = headingFor(node, depth, joined);
      trace.push({
        id: node.id,
        title: node.title,
        kind: 'group',
        status: 'hit',
        chars: finalGroup.length,
      });
      return [finalGroup];
    }

    if (node.kind === 'persona') {
      const rawPersona =
        opts.assistantPersona?.trim() ||
        opts.configSnapshot.settings.assistant?.persona?.trim() ||
        opts.orchestrator?.persona.trim() ||
        DEFAULT_ASSISTANT_PERSONA;
      const expanded = expandBlockText(rawPersona, opts.configSnapshot, assistantName, opts.workspacePath);
      if (!expanded) {
        trace.push({
          id: node.id,
          title: node.title,
          kind: 'persona',
          status: 'skip',
          reason: '助理人设为空',
          chars: 0,
        });
        return [];
      }
      const text = headingFor(node, depth, expanded);
      const layer = opts.configSnapshot.settings.assistant?.persona?.trim()
        ? 'global'
        : (opts.orchestrator?.layer ?? 'builtin');
      trace.push({
        id: node.id,
        title: node.title,
        kind: 'persona',
        status: 'hit',
        layer,
        chars: text.length,
      });
      sectionsMeta.push({
        nodeId: node.id,
        title: node.title,
        kind: 'persona',
        ...(groupTitle ? { groupTitle } : {}),
        layer,
        chars: text.length,
        text,
      });
      return [text];
    }

    if (node.kind === 'asset') {
      const item = opts.configSnapshot.assetsByKind.prompts.get(node.assetKey);
      const rawText = item?.content.trim() ?? '';
      if (!item || !rawText) {
        trace.push({
          id: node.id,
          title: node.title,
          kind: 'asset',
          status: 'skip',
          reason: `未找到提示词资产 "${node.assetKey}"`,
          assetKey: node.assetKey,
          chars: 0,
        });
        return [];
      }
      const expanded = expandBlockText(rawText, opts.configSnapshot, assistantName, opts.workspacePath);
      const text = headingFor(node, depth, expanded);
      trace.push({
        id: node.id,
        title: node.title,
        kind: 'asset',
        status: 'hit',
        layer: item.layer,
        assetKey: node.assetKey,
        chars: text.length,
      });
      sectionsMeta.push({
        nodeId: node.id,
        title: node.title,
        kind: 'asset',
        ...(groupTitle ? { groupTitle } : {}),
        layer: item.layer,
        assetKey: node.assetKey,
        chars: text.length,
        text,
      });
      return [text];
    }

    if (node.kind === 'slot') {
      const raw = opts.snapshot.slots[node.slotKey]?.trim() ?? '';
      if (!raw) {
        trace.push({
          id: node.id,
          title: node.title,
          kind: 'slot',
          status: 'skip',
          reason: `slot.${node.slotKey} 为空`,
          chars: 0,
        });
        return [];
      }
      const body = node.prefix ? `${node.prefix}\n${raw}` : raw;
      const text = headingFor(node, depth, body);
      trace.push({
        id: node.id,
        title: node.title,
        kind: 'slot',
        status: 'hit',
        chars: text.length,
      });
      sectionsMeta.push({
        nodeId: node.id,
        title: node.title,
        kind: 'slot',
        ...(groupTitle ? { groupTitle } : {}),
        chars: text.length,
        text,
      });
      return [text];
    }

    const rawInline = node.text.trim();
    if (!rawInline) {
      trace.push({
        id: node.id,
        title: node.title,
        kind: 'inline',
        status: 'skip',
        reason: '内容为空',
        chars: 0,
      });
      return [];
    }
    const expanded = expandBlockText(rawInline, opts.configSnapshot, assistantName, opts.workspacePath);
    const text = headingFor(node, depth, expanded);
    trace.push({
      id: node.id,
      title: node.title,
      kind: 'inline',
      status: 'hit',
      chars: text.length,
    });
    sectionsMeta.push({
      nodeId: node.id,
      title: node.title,
      kind: 'inline',
      ...(groupTitle ? { groupTitle } : {}),
      chars: text.length,
      text,
    });
    return [text];
  };

  for (const rootChild of tree) {
    sections.push(...visit(rootChild, 0));
  }

  const systemPrompt = sections.join('\n\n');
  const warnings = validateContributionTree(
    baseNodes,
    new Set(opts.configSnapshot.assetsByKind.prompts.keys()),
  );

  return {
    ...(opts.caseId !== undefined ? { caseId: opts.caseId } : {}),
    workTypeId: opts.workTypeId,
    snapshot: opts.snapshot,
    systemPrompt,
    totalChars: systemPrompt.length,
    estimatedTokens: systemPrompt.length > 0 ? Math.ceil(systemPrompt.length / 3.5) : 0,
    trace,
    sections: sectionsMeta,
    warnings,
  };
}
