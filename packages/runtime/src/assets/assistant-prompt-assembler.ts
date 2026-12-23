import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { AssistantGitContext, AssistantSelectedNodeItem } from '@nan-studio/engine';
import type {
  AgentConfig,
  AssistantInteractionMode,
  AssistantPromptPreview,
  AssistMode,
  EngineId,
  EngineStatus,
  FacetKey,
  FacetSnapshot,
  FacetValue,
  PlanBrief,
  PlanNodeMergeStatus,
  PromptAssetLike,
  PromptContributionNode,
  PromptHealthWarning,
  PromptPreviewSection,
  PromptTraceItem,
  PromptWhen,
  SelectionIntent,
  WorkExecutionSettings,
  WorkTypeConfig,
} from '@nan-studio/protocol';
import {
  DEFAULT_WORK_EXECUTION_SETTINGS,
  expandDynamicPromptRefs,
  extractPromptPlaceholders,
  findDynamicPromptRefs,
  STUDIO_GUIDE_AGENT_ID,
  serializeDynamicPromptRef,
  validateContributionTree,
} from '@nan-studio/protocol';
import {
  DEFAULT_ASSISTANT_PERSONA,
  DEFAULT_ORCHESTRATOR_CONTRIBUTION_TREE,
} from '../config/builtin-defaults.js';
import type { ConfigSnapshot } from '../config/loader.js';
import { resolveWorkspaceConfigDir } from '../config/loader.js';

export { DEFAULT_ORCHESTRATOR_CONTRIBUTION_TREE };

export interface FacetNodeSummaryItem {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly status: string;
  readonly draft: boolean;
  readonly goal?: string;
  readonly stepProgress?: string;
  readonly mergeStatus?: PlanNodeMergeStatus;
  readonly mergeConflictFiles?: readonly string[];
}

export interface BuildFacetSnapshotInput {
  readonly scope: { readonly kind: 'workspace'; readonly workspaceId: string } | { readonly kind: 'global' };
  readonly interactionMode?: AssistantInteractionMode;
  readonly workTypeId?: string;
  readonly settings?: Partial<WorkExecutionSettings>;
  readonly workTypeDefaultSettings?: WorkExecutionSettings;
  readonly leaseMounted?: boolean;
  readonly engineId?: EngineId;
  readonly brief?: PlanBrief;
  readonly hasTimeline?: boolean;
  readonly hasDraftNodes?: boolean;
  readonly hasWaitNodes?: boolean;
  readonly nodesSummary?: readonly FacetNodeSummaryItem[];
  readonly anchorNode?: FacetNodeSummaryItem;
  readonly selectedNodes?: readonly AssistantSelectedNodeItem[];
  readonly selectedMaterialCount?: number;
  readonly resolvedSelectionIntent?: SelectionIntent;
  readonly hasPendingClarification?: boolean;
  readonly gitContext?: AssistantGitContext;
  readonly extraSlots?: Readonly<Record<string, string>>;
}

export function normalizeWorkExecutionSettings(
  base: WorkExecutionSettings,
  patch?: { readonly [K in keyof WorkExecutionSettings]?: WorkExecutionSettings[K] | undefined },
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
    autoMergeToParentBranch: patch?.autoMergeToParentBranch ?? base.autoMergeToParentBranch ?? true,
    ...(extraFacets !== undefined ? { extraFacets } : {}),
  };
}

export interface BuildAssistantRuntimeSlotsOptions {
  readonly interactionMode?: AssistantInteractionMode;
  readonly branchAssist?: AssistMode;
  readonly cwd?: string;
}

export type ReadGitExecFn = (args: readonly string[], cwd: string) => string;

const defaultReadGitExec: ReadGitExecFn = (args, cwd) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    timeout: 800,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });

export function readWorkspaceGitSummary(
  cwd: string,
  execGit: ReadGitExecFn = defaultReadGitExec,
): string | null {
  if (!cwd || !existsSync(join(cwd, '.git'))) return null;
  try {
    const statusOut = execGit(['status', '--porcelain=v1', '-b'], cwd);
    const lines = statusOut.split(/\r?\n/).filter((l) => l.length > 0);
    const header = lines[0] ?? '';
    let branch = 'HEAD';
    if (header.startsWith('## ')) {
      const rest = header.slice(3).trim();
      const headPart = rest.split('...')[0]?.trim() ?? rest;
      if (headPart.startsWith('No commits yet on ')) {
        branch = headPart.slice('No commits yet on '.length).trim() || 'HEAD';
      } else if (headPart.startsWith('HEAD ')) {
        branch = 'HEAD';
      } else {
        branch = headPart.split(/\s+/)[0] || 'HEAD';
      }
    }
    const dirtyCount = Math.max(0, lines.length - (header.startsWith('## ') ? 1 : 0));

    let latestTag = '';
    try {
      latestTag = execGit(['describe', '--tags', '--abbrev=0'], cwd).trim();
    } catch {
      // Repo has no tags yet
    }

    const cleanPart = dirtyCount === 0 ? '工作区干净' : `有 ${dirtyCount} 项未提交变更`;
    const tagPart = latestTag ? `，最新 tag \`${latestTag}\`` : '';
    return `- 仓库状态：分支 \`${branch}\`，${cleanPart}${tagPart}`;
  } catch {
    return null;
  }
}

function buildCompactPlanRoster(configSnapshot: ConfigSnapshot): string {
  const compactRosterLines: string[] = [];
  const workerAgents = configSnapshot.agents.filter(
    (a) => a.status === 'valid' && a.config && a.id !== STUDIO_GUIDE_AGENT_ID,
  );
  if (workerAgents.length > 0) {
    const items = workerAgents.map((a) => {
      const cfg = a.config!;
      const desc = cfg.description ? `：${cfg.description}` : '';
      return `\`${cfg.id}\` (${cfg.name}${desc})`;
    });
    compactRosterLines.push(`- 可派活智能体（Agents）：${items.join(' | ')}`);
  } else {
    compactRosterLines.push('- 可派活智能体（Agents）：⚠️ 当前工作区尚未配置业务执行智能体');
  }

  const validFlows = configSnapshot.flows.filter((f) => f.status === 'valid');
  if (validFlows.length > 0) {
    const fItems = validFlows.map((f) => {
      let name = f.id;
      if (f.rawJson) {
        try {
          const parsed = JSON.parse(f.rawJson) as import('@nan-studio/protocol').FlowDocument;
          if (parsed.nodes?.length && parsed.edges) {
            const steps = parsed.nodes.map(
              (n) => `${n.id}(${n.name}${n.executor?.kind === 'agent' ? ` · ${n.executor.agentRef}` : ''})`,
            );
            return `${f.id} (${parsed.name})：${steps.join('、')}；${parsed.edges.map((e) => `${e.from}→${e.to}`).join('、')}`;
          }
          if (typeof parsed.name === 'string' && parsed.name.trim()) name = parsed.name.trim();
        } catch {
          // ignore
        }
      }
      return `\`${f.id}\` (${name})`;
    });
    compactRosterLines.push(`- Flows：${fItems.join(' | ')}`);
  }

  return compactRosterLines.join('\n');
}

export function buildAssistantRuntimeSlots(
  configSnapshot: ConfigSnapshot,
  scope: { readonly kind: 'workspace'; readonly workspaceId: string } | { readonly kind: 'global' },
  engines?: readonly EngineStatus[],
  opts?: BuildAssistantRuntimeSlotsOptions,
): { readonly workspaceContext: string; readonly roster: string; readonly workspacePath?: string } {
  const mode: AssistantInteractionMode = opts?.interactionMode ?? 'chat';
  const targetWs =
    scope.kind === 'workspace'
      ? configSnapshot.workspacesById.get(scope.workspaceId as never)
      : configSnapshot.activeWorkspaceId
        ? configSnapshot.workspacesById.get(configSnapshot.activeWorkspaceId)
        : configSnapshot.workspaces[0];

  const effectiveRootPath = opts?.cwd ?? targetWs?.rootPath;

  const isolationLine = targetWs ? `\n- 工作区隔离：${targetWs.isolation}` : '';
  if (mode === 'plan_node') {
    const dirLine = effectiveRootPath
      ? `- 工作目录：\`${effectiveRootPath}\``
      : '- 当前作用域：全局（未指定工作目录）';
    const roster = opts?.branchAssist === 'off' ? '' : buildCompactPlanRoster(configSnapshot);
    return {
      workspaceContext: dirLine + isolationLine,
      roster,
      ...(effectiveRootPath ? { workspacePath: effectiveRootPath } : {}),
    };
  }

  if (mode === 'plan_root') {
    const wsBaseLine = targetWs
      ? `- 目标工作区：**${targetWs.title}**（id: \`${targetWs.id}\`，根目录：\`${effectiveRootPath ?? targetWs.rootPath}\`）`
      : '- 当前作用域：全局（未指定单个工作区）';
    const gitSummaryLine = effectiveRootPath ? readWorkspaceGitSummary(effectiveRootPath) : null;
    const wsLine = wsBaseLine + isolationLine + (gitSummaryLine ? `\n${gitSummaryLine}` : '');

    if (opts?.branchAssist === 'off') {
      return {
        workspaceContext: wsLine,
        roster: '',
        ...(effectiveRootPath ? { workspacePath: effectiveRootPath } : {}),
      };
    }

    return {
      workspaceContext: wsLine,
      roster: buildCompactPlanRoster(configSnapshot),
      ...(effectiveRootPath ? { workspacePath: effectiveRootPath } : {}),
    };
  }

  // mode === 'chat'
  const homeDir = configSnapshot.paths?.homeDir ?? '~/.ns-dev';
  const globalConfigDir = configSnapshot.paths?.globalConfigDir ?? `${homeDir}/config`;
  const targetWsConfigDir = targetWs ? resolveWorkspaceConfigDir(homeDir, targetWs) : undefined;

  const wsLines: string[] = [];
  if (targetWs) {
    wsLines.push(
      `- 目标工作区：**${targetWs.title}**（id: \`${targetWs.id}\`，根目录：\`${targetWs.rootPath}\`）`,
    );
    wsLines.push(
      `- 工作区配置目录（\`.ns\`）：\`${targetWsConfigDir}\` | 全局配置目录：\`${globalConfigDir}\``,
    );
  } else {
    wsLines.push(`- 当前作用域：全局（全局配置目录：\`${globalConfigDir}\`）`);
    if (configSnapshot.workspaces.length > 0) {
      const others = configSnapshot.workspaces
        .map((w) => `\`${w.id}\` (${w.title} -> \`${w.rootPath}\`)`)
        .join('；');
      wsLines.push(`- 已注册工作区清单：${others}`);
    }
  }
  wsLines.push(
    '- 平台配置接口（若已注入 `NAN_STUDIO_URL` / `NAN_STUDIO_TOKEN`）：`PUT $NAN_STUDIO_URL/api/config/<kind>/<id>`（`If-Match: *`）、`POST $NAN_STUDIO_URL/api/config/reload`、`GET $NAN_STUDIO_URL/api/config/snapshot`。',
  );

  // Roster slot for single-chat
  const rosterSections: string[] = [];

  const validAgents = configSnapshot.agents.filter((a) => a.status === 'valid' && a.config);
  if (validAgents.length === 0) {
    rosterSections.push('### 已有智能体（Agents）\n（暂无已配置智能体，可按需为工作区或全局创建。）');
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
    rosterSections.push('### 可用自定义 Prompt 资产\n（暂无自定义 Prompt 资产。）');
  } else {
    const limit = 30;
    const pLines = userPrompts.slice(0, limit).map((p) => {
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
    if (userPrompts.length > limit) {
      pLines.push(`- …（其余 ${userPrompts.length - limit} 个自定义 Prompt 资产已省略，可通过配置快照查询）`);
    }
    rosterSections.push(`### 可用自定义 Prompt 资产（共 ${userPrompts.length} 个）\n${pLines.join('\n')}`);
  }

  if (configSnapshot.flows.length === 0) {
    rosterSections.push('### 已有轻度流（Flows）\n（暂无已配置流程。）');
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
      `### 已有轻度流（Flows，共 ${configSnapshot.flows.length} 个）\n${flowLines.join('\n')}`,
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
    ...(effectiveRootPath ? { workspacePath: effectiveRootPath } : {}),
  };
}

function buildPlanExecutionPolicyLine(settings: WorkExecutionSettings): string {
  const autoMerge = settings.autoMergeToParentBranch ?? true;
  const isoDesc =
    settings.isolation === 'parallel'
      ? `parallel（并行 worktree，子工作完成自动排队合入 plan 分支: ${autoMerge ? '开启' : '关闭'}）`
      : settings.isolation === 'shared'
        ? 'shared（整图共用单工作树，写操作需串行）'
        : 'direct（主目录直跑）';
  const lockDesc =
    settings.requiredLocks.length > 0
      ? `${settings.lockPolicy} (协调锁: ${settings.requiredLocks.join(', ')})`
      : settings.lockPolicy;
  const parts = [`isolation=${isoDesc}`, `lock=${lockDesc}`, `gate=${settings.gatePolicy}`];
  if (settings.branchAssist === 'off') {
    parts.push('branchAssist=off（仅自然语言讨论，由人工手动管理画布节点）');
  }
  if (settings.manualDrag) {
    parts.push('manualDrag=true');
  }
  return parts.join(' | ');
}

export function buildAssistantFacetSnapshot(input: BuildFacetSnapshotInput): FacetSnapshot {
  const base = input.workTypeDefaultSettings ?? DEFAULT_WORK_EXECUTION_SETTINGS;
  const settings = normalizeWorkExecutionSettings(base, input.settings);
  const workTypeId = input.workTypeId ?? 'code-feature';
  const interactionMode: AssistantInteractionMode =
    input.interactionMode ??
    (input.anchorNode && input.anchorNode.kind !== 'root' ? 'plan_node' : 'plan_root');

  const facets: Partial<Record<FacetKey, FacetValue>> = {
    ...(settings.extraFacets ?? {}),
    interactionMode,
    scope: input.scope.kind,
    workType: workTypeId,
    isolation: settings.isolation,
    lockPolicy: settings.lockPolicy,
    hasRequiredLocks: settings.requiredLocks.length > 0,
    landingMode: settings.landingMode,
    gatePolicy: settings.gatePolicy,
    branchAssist: settings.branchAssist,
    joinAssist: settings.joinAssist,
    topologyEditAssist: interactionMode === 'plan_node' ? 'off' : (settings.topologyEditAssist ?? 'off'),
    manualDrag: settings.manualDrag ?? false,
    autoConfirmDrafts: settings.autoConfirmDrafts,
    autoMergeToParentBranch: settings.autoMergeToParentBranch ?? true,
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

  if (interactionMode === 'plan_node') {
    const nodeLines: string[] = [];
    if (input.brief && (input.brief.title.trim() || input.brief.goal.trim())) {
      nodeLines.push(
        `- 所属规划图：${input.brief.title.trim() || '未命名规划'}${input.brief.goal.trim() ? `（总目标：${input.brief.goal.trim()}）` : ''}`,
      );
    }
    nodeLines.push(
      `- 分支协助与执行策略：branchAssist=${settings.branchAssist} | joinAssist=${settings.joinAssist} | topologyEditAssist=off | isolation=${settings.isolation} | gate=${settings.gatePolicy}`,
    );
    if (input.anchorNode) {
      const n = input.anchorNode;
      const progressPart = n.stepProgress ? `，阶段进度：\`${n.stepProgress}\`` : '';
      nodeLines.push(
        `- 当前节点：**${n.title}**（\`id=${n.id}\`，状态：\`${n.draft ? 'draft' : n.status}\`${progressPart}）`,
      );
      if (n.goal?.trim()) {
        nodeLines.push(`- 本节点目标（Goal）：${n.goal.trim()}`);
      }
      if (n.mergeStatus && n.mergeStatus !== 'idle') {
        const conflictHint =
          n.mergeStatus === 'conflict' ? '（串行合入父规划分支时发生冲突，worktree 已保留）' : '';
        nodeLines.push(`- 自动合入规划分支状态：\`${n.mergeStatus}\`${conflictHint}`);
      }
      if (n.mergeConflictFiles && n.mergeConflictFiles.length > 0) {
        nodeLines.push(`- 冲突文件清单：${n.mergeConflictFiles.map((f) => `\`${f}\``).join(', ')}`);
      }
      slots['anchorNode'] =
        `当前用户锚定节点：${n.title} (id=${n.id}, kind=${n.kind}, status=${n.draft ? 'draft' : n.status})。`;
      if (n.kind === 'planner') nodeLines.push('- 会话类型：规划任务节点');
    }
    if (input.selectedNodes && input.selectedNodes.length > 0) {
      nodeLines.push(
        '- 已选中的外部来源节点（仅标记「可接入汇合」的节点允许出现在 `propose_join.dependsOn` 中；禁止改删外部节点或将其用作 `parentNodeId`）：',
      );
      for (const sn of input.selectedNodes) {
        const mergePart = sn.mergeStatus && sn.mergeStatus !== 'idle' ? `, merge=${sn.mergeStatus}` : '';
        const branchPart = sn.branchName
          ? ` | 分支=${sn.branchName}${sn.targetBranch ? `→${sn.targetBranch}` : ''}`
          : sn.targetBranch
            ? ` | 目标分支=${sn.targetBranch}`
            : '';
        const permPart = sn.dependencyAllowed
          ? '可接入汇合（只读依赖）'
          : `不可接入汇合（${sn.dependencyBlockedReason ?? '受限'}）`;
        const summaryPart = sn.deliverySummary ? ` | 摘要=${sn.deliverySummary}` : '';
        const artifactPart = sn.artifactRefs?.length ? ` | 产物=${sn.artifactRefs.length}项` : '';
        nodeLines.push(
          `  - id=${sn.id} | [${sn.kind}] ${sn.title} | 状态=${sn.draft ? 'draft' : sn.status}${mergePart}${branchPart} | ${permPart}${summaryPart}${artifactPart}`,
        );
      }
      if (input.selectedMaterialCount && input.selectedMaterialCount > 0) {
        nodeLines.push(
          `- 已选中固定素材数：${input.selectedMaterialCount}（素材仅作只读上下文引用，禁止作为执行依赖）`,
        );
      }
      if (input.resolvedSelectionIntent) {
        nodeLines.push(
          `- 已确认选择意图：${
            input.resolvedSelectionIntent === 'join'
              ? '等待选中节点全部完成后再自动启动（必须通过 propose_join 绑定全部有效选中节点，再用 tempId 续接下游步骤）'
              : '仅参考当前已有内容立即起草（不建汇合）'
          }`,
        );
      } else if (input.selectedNodes.some((sn) => sn.dependencyAllowed)) {
        nodeLines.push(
          '- 选择意图尚未确认：若需求明确等待完成则用 `propose_join`（绑定全部有效选中节点 ID + `tempId`）续接下游；若明确仅参考内容则直接起草下游不建汇合；若需求未说明是否等待且存在未完成选中节点，**禁止猜测建节点**，必须仅输出单个 `request_human`，且包含两个分别带 `"value": "join"`（推荐）和 `"value": "reference"` 的结构化选项向用户澄清。',
        );
      }
    } else if (input.selectedMaterialCount && input.selectedMaterialCount > 0) {
      nodeLines.push(
        `- 已选中固定素材数：${input.selectedMaterialCount}（纯素材选择仅作上下文引用，不触发执行依赖澄清）`,
      );
    }
    if (input.gitContext) {
      const gc = input.gitContext;
      if (gc.branchSourceNodeIds && input.anchorNode)
        nodeLines.push(
          `- 锚点有上游分支来源：${gc.branchSourceNodeIds.includes(input.anchorNode.id) ? '是' : '否'}`,
        );
      if (gc.currentBranch) nodeLines.push(`- 当前工作区分支：\`${gc.currentBranch}\``);
      if (gc.planBranch) nodeLines.push(`- 所属规划分支：\`${gc.planBranch}\``);
      if (gc.targetBranch) nodeLines.push(`- 目标主线分支：\`${gc.targetBranch}\``);
      if (gc.executionMode) nodeLines.push(`- 节点执行模式：\`${gc.executionMode}\``);
      if (gc.ahead !== undefined || gc.behind !== undefined) {
        nodeLines.push(`- 分支进度：领先 ${gc.ahead ?? 0} / 落后 ${gc.behind ?? 0}`);
      }
      if (gc.mergedNodes && gc.mergedNodes.length > 0) {
        nodeLines.push(
          `- 已合入规划分支节点：${gc.mergedNodes.map((m) => `${m.title} (${m.id})`).join('、')}`,
        );
      }
    }
    if (nodeLines.length > 0) {
      slots['planContext'] = nodeLines.join('\n');
    }
  } else if (interactionMode === 'plan_root') {
    const planLines: string[] = [];
    if (input.brief && (input.brief.title.trim() || input.brief.goal.trim())) {
      const briefLines = [`标题：${input.brief.title}`, `目标：${input.brief.goal}`];
      if (input.brief.constraints?.trim()) {
        briefLines.push(`约束：${input.brief.constraints.trim()}`);
      }
      slots['planBrief'] = briefLines.join('\n');
      planLines.push(`- 标题：${input.brief.title}`);
      planLines.push(`- 目标：${input.brief.goal}`);
      if (input.brief.constraints?.trim()) {
        planLines.push(`- 约束：${input.brief.constraints.trim()}`);
      }
    }

    planLines.push(`- 执行策略：${buildPlanExecutionPolicyLine(settings)}`);

    if (settings.requiredLocks.length > 0) {
      slots['requiredLocks'] = `已声明的资源锁：${settings.requiredLocks.join(', ')}`;
    }

    const nonRootNodes = (input.nodesSummary ?? []).filter((n) => n.kind !== 'root');
    if (nonRootNodes.length > 0) {
      const nodeRows = nonRootNodes.map((n) => {
        const mergePart = n.mergeStatus && n.mergeStatus !== 'idle' ? `, merge=${n.mergeStatus}` : '';
        return `  - id=${n.id} | [${n.kind}] ${n.title} (${n.draft ? 'draft' : n.status}${mergePart})`;
      });
      planLines.push(`- 已有子节点（共 ${nonRootNodes.length} 个）：\n${nodeRows.join('\n')}`);
    } else {
      planLines.push('- 已有子节点：（当前仅 N0 根节点，尚无子工作节点）');
    }

    if (input.nodesSummary && input.nodesSummary.length > 0) {
      slots['topologySummary'] = input.nodesSummary
        .map((n) => `- [${n.kind}] ${n.title} (${n.draft ? 'draft' : n.status}, id=${n.id})`)
        .join('\n');
    }

    if (input.anchorNode) {
      slots['anchorNode'] =
        `当前用户锚定节点：${input.anchorNode.title} (id=${input.anchorNode.id}, kind=${input.anchorNode.kind}, status=${input.anchorNode.draft ? 'draft' : input.anchorNode.status})。`;
    }

    if (input.gitContext) {
      const gc = input.gitContext;
      const parts: string[] = [];
      if (gc.branchSourceNodeIds?.length)
        parts.push(`有上游分支来源的节点：${gc.branchSourceNodeIds.join('、')}`);
      if (gc.planBranch) parts.push(`规划分支=\`${gc.planBranch}\``);
      if (gc.targetBranch) parts.push(`目标分支=\`${gc.targetBranch}\``);
      if (gc.ahead !== undefined || gc.behind !== undefined) {
        parts.push(`+${gc.ahead ?? 0}/-${gc.behind ?? 0}`);
      }
      if (parts.length > 0) {
        planLines.push(`- Git 分支状态：${parts.join(' · ')}`);
      }
      if (gc.mergedNodes && gc.mergedNodes.length > 0) {
        planLines.push(`- 已合入规划分支节点：${gc.mergedNodes.map((m) => m.title).join('、')}`);
      }
    }

    slots['planContext'] = planLines.join('\n');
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

const MARKDOWN_CODE_SPAN_RE = /(```[\s\S]*?```|`[^`\r\n]+`)/g;

function expandNonCodeSegment(
  segment: string,
  prompts: readonly PromptAssetLike[],
  assistantName: string,
  nodeId: string,
  warningsOut: PromptHealthWarning[],
  workspacePath?: string,
): string {
  let text = segment.replace(/\{\{\s*assistant\.name\s*\}\}/g, assistantName);
  const refs = findDynamicPromptRefs(text);
  if (refs.length > 0) {
    let out = '';
    let cursor = 0;
    for (const m of refs) {
      if (m.start > cursor) {
        out += text.slice(cursor, m.start);
      }
      const single = expandDynamicPromptRefs(m.raw, prompts);
      if (single.ok) {
        out += single.value;
      } else {
        out += m.raw;
        warningsOut.push({
          code: 'broken_prompt_ref',
          nodeId,
          message: single.error.message,
        });
      }
      cursor = m.end;
    }
    if (cursor < text.length) {
      out += text.slice(cursor);
    }
    text = out;
  }
  if (workspacePath) {
    text = text.replace(/\{\{\s*workspace\.path\s*\}\}/g, workspacePath);
  }
  return text;
}

function expandBlockText(
  rawText: string,
  configSnapshot: ConfigSnapshot,
  assistantName: string,
  nodeId: string,
  warningsOut: PromptHealthWarning[],
  workspacePath?: string,
): string {
  const prompts: PromptAssetLike[] = [...configSnapshot.assetsByKind.prompts.values()].map((p) => ({
    id: p.id,
    title: typeof p.meta?.['name'] === 'string' && p.meta['name'].trim() ? p.meta['name'].trim() : p.id,
    content: p.content,
    layer: p.layer,
  }));

  let out = '';
  let lastIndex = 0;
  MARKDOWN_CODE_SPAN_RE.lastIndex = 0;
  let match: RegExpExecArray | null = MARKDOWN_CODE_SPAN_RE.exec(rawText);
  while (match !== null) {
    if (match.index > lastIndex) {
      out += expandNonCodeSegment(
        rawText.slice(lastIndex, match.index),
        prompts,
        assistantName,
        nodeId,
        warningsOut,
        workspacePath,
      );
    }
    out += match[0];
    lastIndex = match.index + match[0].length;
    match = MARKDOWN_CODE_SPAN_RE.exec(rawText);
  }
  if (lastIndex < rawText.length) {
    out += expandNonCodeSegment(
      rawText.slice(lastIndex),
      prompts,
      assistantName,
      nodeId,
      warningsOut,
      workspacePath,
    );
  }
  return out.trim();
}

export interface AssembleAssistantPromptOptions {
  readonly planId?: string;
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

  // Add WorkType-bound prompt assets declaratively (only in plan_root mode)
  const interactionMode = opts.snapshot.facets['interactionMode'];
  const workTypeAssets =
    interactionMode === 'chat' || interactionMode === 'plan_node' ? [] : (opts.workType?.promptAssets ?? []);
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
  const expansionWarnings: PromptHealthWarning[] = [];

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

    const whenCheck =
      node.kind === 'asset' &&
      node.assetKey === 'orchestrator-plan-flow' &&
      !opts.configSnapshot.agents.some((a) => a.status === 'valid' && a.id !== STUDIO_GUIDE_AGENT_ID) &&
      !opts.configSnapshot.flows.some((f) => f.status === 'valid')
        ? { matched: false, reason: '暂无可用执行资源' }
        : evaluatePromptWhen(node.when, opts.snapshot);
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
      const personaAsset = opts.configSnapshot.assetsByKind.prompts.get('orchestrator-persona');
      const rawPersona =
        opts.assistantPersona?.trim() ||
        opts.configSnapshot.settings.assistant?.persona?.trim() ||
        opts.orchestrator?.persona.trim() ||
        personaAsset?.content.trim() ||
        DEFAULT_ASSISTANT_PERSONA;
      const expanded = expandBlockText(
        rawPersona,
        opts.configSnapshot,
        assistantName,
        node.id,
        expansionWarnings,
        opts.workspacePath,
      );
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
        : (opts.orchestrator?.layer ?? personaAsset?.layer ?? 'builtin');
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
      const expanded = expandBlockText(
        rawText,
        opts.configSnapshot,
        assistantName,
        node.id,
        expansionWarnings,
        opts.workspacePath,
      );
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
    const expanded = expandBlockText(
      rawInline,
      opts.configSnapshot,
      assistantName,
      node.id,
      expansionWarnings,
      opts.workspacePath,
    );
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
  const treeWarnings = validateContributionTree(
    baseNodes,
    new Set(opts.configSnapshot.assetsByKind.prompts.keys()),
  );
  const warnings = [...treeWarnings, ...expansionWarnings];

  return {
    ...(opts.planId !== undefined ? { planId: opts.planId } : {}),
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
