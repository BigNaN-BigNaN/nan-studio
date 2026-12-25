import type {
  AssistantStep,
  AssistMode,
  PlanEdge,
  PlanNodeKind,
  PlanNodeSourceRefs,
  PlanNodeStatus,
  PlanState,
  ProposalValidationCode,
  ProposalValidationIssue,
  SelectionIntent,
} from '@nan-studio/protocol';
import { canAuthorizeExternalJoinSource, isValidJoinDependencyKind } from '@nan-studio/protocol';

export interface ProposalIntegrityNode {
  readonly id: string;
  readonly kind: PlanNodeKind;
  readonly status: PlanNodeStatus;
  readonly draft: boolean;
  readonly mergeStatus?: string;
  readonly sourceRefs?: PlanNodeSourceRefs;
  readonly resolvedSelectionIntent?: SelectionIntent;
  readonly pendingClarificationId?: string;
}

export interface ProposalIntegrityEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: PlanEdge['kind'];
}

export interface RepairProposalPolicy {
  readonly anchorId: string;
  readonly managed: boolean;
  readonly siteCount: number;
  readonly workspaceId?: string;
}

export function validateRepairSteps(
  steps: readonly AssistantStep[],
  policy: RepairProposalPolicy,
): ProposalValidationIssue[] {
  const issues: ProposalValidationIssue[] = [];
  // A manual merge may join several repair branches. Its graph is verified after resolution.
  const serial = policy.managed || !steps.some((step) => step.kind === 'propose_branch_merge');
  let previous: string | undefined = policy.anchorId;
  let tasks = 0;
  for (const [stepIndex, step] of steps.entries()) {
    if (step.kind === 'reply' || step.kind === 'request_human') continue;
    if (!policy.managed && step.kind === 'propose_branch_merge') continue;
    if (step.kind !== 'propose_branch') {
      issues.push({
        stepIndex,
        field: 'kind',
        reason: policy.managed
          ? '自动修复仅允许任务草稿，锁和合回由系统按原授权处理。请移除额外操作并重新串联任务'
          : '修复规划仅支持新建串行草稿和原授权范围内的合回，不要添加锁或分叉',
      });
      continue;
    }
    if (!serial) continue;
    if (policy.managed && step.workspaceId && step.workspaceId !== policy.workspaceId)
      issues.push({ stepIndex, field: 'workspaceId', reason: '修复必须继承失败现场，请勿切换工作区' });
    if (!previous || (step.parentNodeId?.trim() ?? policy.anchorId) !== previous)
      issues.push({
        stepIndex,
        field: 'parentNodeId',
        reason:
          tasks === 0
            ? '首个任务须从失败节点出发'
            : '请为前一个修复任务设置唯一 tempId，并把它作为本步的父节点',
      });
    previous = step.tempId?.trim();
    tasks++;
  }
  if (tasks > 0 && tasks < policy.siteCount)
    issues.push({
      field: 'steps',
      reason: `须按顺序为 ${policy.siteCount} 个独立现场分别生成串行修复任务，当前仅有 ${tasks} 个`,
    });
  return issues;
}

export interface ProposalIntegrityInput {
  readonly steps: readonly AssistantStep[];
  readonly nodes: readonly ProposalIntegrityNode[];
  readonly edges?: readonly ProposalIntegrityEdge[];
  readonly scope: PlanState['scope'];
  readonly branchAssist: AssistMode;
  readonly joinAssist: AssistMode;
  readonly topologyEditAssist: AssistMode;
  readonly anchorNodeId?: string;
  readonly rootNodeId?: string;
  readonly selectedSourceNodeIds?: readonly string[];
  readonly resolvedSelectionIntent?: SelectionIntent;
  readonly userPrompt?: string;
  readonly hasPendingClarification?: boolean;
  readonly skipExternalExistenceCheck?: boolean;
}

const TOPOLOGY_CREATION_KINDS: ReadonlySet<AssistantStep['kind']> = new Set([
  'propose_branch',
  'propose_branch_fork',
  'propose_branch_merge',
  'propose_lock_acquire',
  'propose_lock_release',
  'propose_join',
  'arm_wait',
  'spawn_work',
  'draft_lite_flow',
  'propose_patch_node',
  'propose_remove_node',
  'propose_fork_alternative',
]);

const EXECUTION_TOPOLOGY_KINDS: ReadonlySet<AssistantStep['kind']> = new Set([
  'propose_branch',
  'propose_branch_fork',
  'propose_branch_merge',
  'propose_lock_acquire',
  'propose_lock_release',
  'arm_wait',
]);

const REFERENCE_INTENT_RE =
  /(?:仅|只|单纯|仅仅)\s*(?:参考|总结|归纳|整理|汇总|提取|读取|分析|起草)|不需要?\s*等待|不用\s*等|不等待|立即\s*起草|直接\s*(?:起草|总结|整理|生成|基于当前)|reference\s*only|without\s*waiting/i;

const JOIN_INTENT_RE =
  /(?:等|等待|待)(?:选中|上述|这些|所有|全部|前后端|各|两|多)?.*?(?:全部)?(?:完成|结束|跑完|通过|就绪|合入)(?:后|之后|以后)|全部完成后|汇合(?:后|执行|启动|单任务|轻度流|流程)?|执行依赖|等待上游|\bjoin\b|wait\s+for\s+(?:all|selected|both)/i;

export function stripDerivedContextPrefix(prompt: string): string {
  const trimmed = prompt.trim();
  if (!trimmed.startsWith('### 引用')) return trimmed;
  const sep = '\n\n---\n';
  const idx = trimmed.indexOf(sep);
  if (idx >= 0) {
    return trimmed.slice(idx + sep.length).trim();
  }
  return trimmed;
}

export function assessSelectionIntent(
  userPrompt: string,
  selectedNodes: readonly {
    readonly status: string;
    readonly mergeStatus?: string;
    readonly dependencyAllowed: boolean;
  }[],
): SelectionIntent | 'ambiguous' {
  const eligible = selectedNodes.filter((n) => n.dependencyAllowed);
  if (eligible.length === 0) return 'reference';

  const cleanPrompt = stripDerivedContextPrefix(userPrompt);
  const wantsRef = REFERENCE_INTENT_RE.test(cleanPrompt);
  const wantsJoin = JOIN_INTENT_RE.test(cleanPrompt);

  if (wantsJoin && !wantsRef) return 'join';
  if (wantsRef && !wantsJoin) return 'reference';

  const hasUnfinished = eligible.some(
    (n) =>
      n.status !== 'completed' ||
      n.mergeStatus === 'queued' ||
      n.mergeStatus === 'merging' ||
      n.mergeStatus === 'conflict' ||
      n.mergeStatus === 'resolving' ||
      n.mergeStatus === 'resolved',
  );

  if (hasUnfinished) {
    return 'ambiguous';
  }
  return 'reference';
}

function makeIssue(
  reason: string,
  opts?: {
    readonly stepIndex?: number;
    readonly field?: string;
    readonly code?: ProposalValidationCode;
  },
): ProposalValidationIssue {
  return {
    ...(opts?.stepIndex !== undefined ? { stepIndex: opts.stepIndex } : {}),
    ...(opts?.field !== undefined ? { field: opts.field } : {}),
    ...(opts?.code !== undefined ? { code: opts.code } : {}),
    reason,
  };
}

function hasDirectedCycle(edges: readonly { readonly from: string; readonly to: string }[]): boolean {
  const adj = new Map<string, string[]>();
  const nodes = new Set<string>();
  for (const e of edges) {
    nodes.add(e.from);
    nodes.add(e.to);
    const list = adj.get(e.from);
    if (list) list.push(e.to);
    else adj.set(e.from, [e.to]);
  }
  const color = new Map<string, 1 | 2>(); // 1=visiting, 2=visited
  const dfs = (u: string): boolean => {
    color.set(u, 1);
    for (const v of adj.get(u) ?? []) {
      const c = color.get(v);
      if (c === 1) return true;
      if (c === undefined && dfs(v)) return true;
    }
    color.set(u, 2);
    return false;
  };
  for (const n of nodes) {
    if (color.get(n) === undefined && dfs(n)) return true;
  }
  return false;
}

export function validatePlanProposalIntegrity(
  input: ProposalIntegrityInput,
): readonly ProposalValidationIssue[] {
  const issues: ProposalValidationIssue[] = [];
  const byId = new Map<string, ProposalIntegrityNode>(input.nodes.map((n) => [n.id, n]));
  const anchorNode = input.anchorNodeId ? byId.get(input.anchorNodeId) : undefined;
  if (input.anchorNodeId && !anchorNode) {
    issues.push(
      makeIssue('目标锚点节点不存在或已删除', {
        field: 'anchorNodeId',
        code: 'DEPENDENCY_INVALID',
      }),
    );
    return issues;
  }
  if (input.steps.length === 0) {
    issues.push(makeIssue('步骤为空', { field: 'steps' }));
    return issues;
  }

  const isAnchoredSubNode = Boolean(anchorNode && anchorNode.kind !== 'root');
  const isPlannerAnchor = anchorNode?.kind === 'planner';
  const anchorId = isAnchoredSubNode ? anchorNode!.id : undefined;
  const rootId = input.rootNodeId ?? input.nodes.find((n) => n.kind === 'root')?.id;

  const rawSelectedIds = isPlannerAnchor
    ? (input.selectedSourceNodeIds ?? anchorNode?.sourceRefs?.nodeIds ?? [])
    : [];
  const selectedSourceSet = new Set<string>(rawSelectedIds);
  const selectedEligibleIds: string[] = [];
  const selectedEligibleMeta: {
    readonly status: string;
    readonly mergeStatus?: string;
    readonly dependencyAllowed: boolean;
  }[] = [];

  for (const sid of selectedSourceSet) {
    const sn = byId.get(sid);
    if (!sn || sn.id === anchorId) continue;
    const allowed = canAuthorizeExternalJoinSource(
      {
        id: sn.id as never,
        kind: sn.kind,
        title: sn.id,
        draft: sn.draft,
        status: sn.status,
      } as never,
      selectedSourceSet,
    );
    if (allowed) {
      selectedEligibleIds.push(sn.id);
      selectedEligibleMeta.push({
        status: sn.status,
        ...(sn.mergeStatus !== undefined ? { mergeStatus: sn.mergeStatus } : {}),
        dependencyAllowed: true,
      });
    }
  }
  const selectedEligibleSet = new Set<string>(selectedEligibleIds);

  // 1. Check clarification / intent resolution rules
  const humanStepIndices: number[] = [];
  const topoStepIndices: number[] = [];
  for (let i = 0; i < input.steps.length; i++) {
    const kind = input.steps[i]!.kind;
    if (kind === 'request_human') {
      humanStepIndices.push(i);
    }
    if (TOPOLOGY_CREATION_KINDS.has(kind)) {
      topoStepIndices.push(i);
    }
  }
  const humanStepIndex = humanStepIndices[0] ?? -1;
  if (
    humanStepIndex >= 0 &&
    topoStepIndices.length > 0 &&
    isPlannerAnchor &&
    selectedEligibleIds.length > 0
  ) {
    issues.push(
      makeIssue('澄清问题期间禁止混入拓扑创建或修改步骤，请仅输出 request_human', {
        stepIndex: topoStepIndices[0]!,
        field: 'kind',
        code: 'INTENT_UNRESOLVED',
      }),
    );
    return issues;
  }

  if (isPlannerAnchor && selectedEligibleIds.length > 0 && humanStepIndices.length > 0) {
    for (const hIdx of humanStepIndices) {
      const hStep = input.steps[hIdx]!;
      if (hStep.kind !== 'request_human') continue;
      const clarificationOptions =
        hStep.questions && hStep.questions.length > 0 ? hStep.questions[0]?.options : hStep.options;
      const isMaterialTaskClarification =
        Array.isArray(clarificationOptions) &&
        clarificationOptions.length === 2 &&
        clarificationOptions.some((o) => o.value === 'material') &&
        clarificationOptions.some((o) => o.value === 'task');
      if (isMaterialTaskClarification) continue;
      const hasSemanticOptions =
        Array.isArray(clarificationOptions) &&
        clarificationOptions.length >= 2 &&
        clarificationOptions.every((o) => o.value === 'join' || o.value === 'reference') &&
        clarificationOptions.filter((o) => o.value === 'join').length === 1 &&
        clarificationOptions.filter((o) => o.value === 'reference').length === 1;
      if (!hasSemanticOptions) {
        issues.push(
          makeIssue(
            '多选意图澄清的 request_human 必须包含恰好两个分别带 value="join" 与 value="reference" 的结构化选项',
            {
              stepIndex: hIdx,
              field: hStep.questions?.length ? 'questions' : 'options',
              code: 'INTENT_UNRESOLVED',
            },
          ),
        );
        return issues;
      }
    }
  }

  const effectiveResolvedIntent = input.resolvedSelectionIntent ?? anchorNode?.resolvedSelectionIntent;
  const assessedIntent =
    isPlannerAnchor && selectedEligibleIds.length > 0
      ? (effectiveResolvedIntent ??
        (input.userPrompt !== undefined
          ? assessSelectionIntent(input.userPrompt, selectedEligibleMeta)
          : undefined))
      : undefined;

  if (
    isPlannerAnchor &&
    selectedEligibleIds.length > 0 &&
    topoStepIndices.length > 0 &&
    humanStepIndex < 0 &&
    !effectiveResolvedIntent &&
    (input.hasPendingClarification || anchorNode?.pendingClarificationId || assessedIntent === 'ambiguous')
  ) {
    issues.push(
      makeIssue(
        '选中节点包含未完成项且意图尚不明确，请先通过 request_human 向用户澄清是等待全部完成还是仅参考当前内容',
        {
          stepIndex: topoStepIndices[0]!,
          field: 'kind',
          code: 'INTENT_UNRESOLVED',
        },
      ),
    );
    return issues;
  }

  // 2. Sequential simulation & per-step dependency/whitelist checks
  const tempNodeMap = new Map<string, string>();
  const downstreamNodeIds = new Set<string>();
  const simNodeKinds = new Map<string, PlanNodeKind>(input.nodes.map((n) => [n.id, n.kind]));
  const simulatedEdges: { readonly from: string; readonly to: string }[] = [
    ...(input.edges ?? []).map((e) => ({ from: e.from, to: e.to })),
  ];
  const createdJoinIds: string[] = [];
  const createdJoinStepIndices: number[] = [];
  const joinDepsByJoinId = new Map<string, readonly string[]>();
  const createdExecNodes: { readonly id: string; readonly stepIndex: number }[] = [];

  const registerTempId = (stepIndex: number, rawTempId: string | undefined, simId: string): boolean => {
    if (rawTempId === undefined) return true;
    const trimmed = rawTempId.trim();
    if (
      !trimmed ||
      trimmed !== rawTempId ||
      trimmed === anchorId ||
      byId.has(trimmed) ||
      tempNodeMap.has(trimmed)
    ) {
      issues.push(
        makeIssue(`临时编号 "${rawTempId}" 无效、重复或与已有节点冲突`, {
          stepIndex,
          field: 'tempId',
          code: 'TEMP_ID_INVALID',
        }),
      );
      return false;
    }
    tempNodeMap.set(trimmed, simId);
    return true;
  };

  const resolveParent = (stepIndex: number, rawParent: string | undefined): string | null | undefined => {
    if (isAnchoredSubNode) {
      if (rawParent !== undefined) {
        const trimmed = rawParent.trim();
        if (!trimmed) {
          issues.push(
            makeIssue('parentNodeId 不能为空', {
              stepIndex,
              field: 'parentNodeId',
              code: 'DEPENDENCY_INVALID',
            }),
          );
          return undefined;
        }
        const resolved = tempNodeMap.get(trimmed) ?? trimmed;
        if (resolved !== anchorId && !downstreamNodeIds.has(resolved)) {
          issues.push(
            makeIssue(`父节点 "${rawParent}" 不在当前锚点子树范围内`, {
              stepIndex,
              field: 'parentNodeId',
              code: byId.has(resolved) ? 'DEPENDENCY_OUT_OF_SCOPE' : 'DEPENDENCY_INVALID',
            }),
          );
          return undefined;
        }
        return resolved;
      }
      return anchorId ?? null;
    }

    if (rawParent !== undefined) {
      const trimmed = rawParent.trim();
      if (!trimmed) {
        issues.push(
          makeIssue('parentNodeId 不能为空', {
            stepIndex,
            field: 'parentNodeId',
            code: 'DEPENDENCY_INVALID',
          }),
        );
        return undefined;
      }
      const resolved = tempNodeMap.get(trimmed) ?? trimmed;
      if (!byId.has(resolved) && !downstreamNodeIds.has(resolved) && !input.skipExternalExistenceCheck) {
        issues.push(
          makeIssue(`父节点 "${rawParent}" 不存在或尚未创建`, {
            stepIndex,
            field: 'parentNodeId',
            code: 'DEPENDENCY_INVALID',
          }),
        );
        return undefined;
      }
      return resolved;
    }
    return rootId ?? null;
  };

  const resolveDeps = (
    stepIndex: number,
    rawDeps: readonly string[],
    opts: { readonly stepTempId?: string; readonly allowSelectedExternal: boolean },
  ): readonly string[] | undefined => {
    const resolvedDeps: string[] = [];
    const seen = new Set<string>();
    for (const rawDep of rawDeps) {
      const trimmed = rawDep.trim();
      if (!trimmed) {
        issues.push(
          makeIssue('依赖节点编号不能为空', {
            stepIndex,
            field: 'dependsOn',
            code: 'DEPENDENCY_INVALID',
          }),
        );
        return undefined;
      }
      if (opts.stepTempId && trimmed === opts.stepTempId.trim()) {
        issues.push(
          makeIssue(`步骤不能依赖自身的临时编号 "${rawDep}"`, {
            stepIndex,
            field: 'dependsOn',
            code: 'DEPENDENCY_CYCLE',
          }),
        );
        return undefined;
      }
      const resolved = tempNodeMap.get(trimmed) ?? trimmed;

      if (isAnchoredSubNode) {
        if (resolved === anchorId) {
          if (isPlannerAnchor && opts.allowSelectedExternal) {
            issues.push(
              makeIssue('汇合节点不能依赖当前规划任务自身', {
                stepIndex,
                field: 'dependsOn',
                code: 'DEPENDENCY_INVALID',
              }),
            );
            return undefined;
          }
        } else if (downstreamNodeIds.has(resolved)) {
          if (opts.allowSelectedExternal) {
            const depKind = simNodeKinds.get(resolved);
            if (depKind && !isValidJoinDependencyKind(depKind)) {
              issues.push(
                makeIssue(
                  depKind === 'join'
                    ? '不支持汇合节点直接依赖另一个汇合节点，请将上游任务直接接入同一汇合节点'
                    : `节点 "${rawDep}" 的类型不可作为汇合执行依赖`,
                  {
                    stepIndex,
                    field: 'dependsOn',
                    code: 'DEPENDENCY_INVALID',
                  },
                ),
              );
              return undefined;
            }
          }
        } else if (opts.allowSelectedExternal && isPlannerAnchor && selectedSourceSet.has(resolved)) {
          const depNode = byId.get(resolved);
          if (
            !depNode ||
            !canAuthorizeExternalJoinSource(
              {
                id: depNode.id as never,
                kind: depNode.kind,
                title: depNode.id,
                draft: depNode.draft,
                status: depNode.status,
              } as never,
              selectedSourceSet,
            )
          ) {
            issues.push(
              makeIssue(`选中节点 "${rawDep}" 的类型或状态不可作为汇合执行依赖`, {
                stepIndex,
                field: 'dependsOn',
                code: 'DEPENDENCY_INVALID',
              }),
            );
            return undefined;
          }
        } else if (byId.has(resolved)) {
          const depNode = byId.get(resolved)!;
          const isRootOrPlanner = depNode.kind === 'root' || depNode.kind === 'planner';
          issues.push(
            makeIssue(
              opts.allowSelectedExternal && isPlannerAnchor
                ? `依赖节点 "${rawDep}" 不在当前规划任务选中的外部节点白名单或本批下游范围内`
                : `依赖节点 "${rawDep}" 不在当前锚点子树范围内`,
              {
                stepIndex,
                field: 'dependsOn',
                code: isRootOrPlanner ? 'DEPENDENCY_INVALID' : 'DEPENDENCY_OUT_OF_SCOPE',
              },
            ),
          );
          return undefined;
        } else {
          issues.push(
            makeIssue(`依赖节点 "${rawDep}" 不存在、尚未创建或不可作为依赖来源`, {
              stepIndex,
              field: 'dependsOn',
              code: 'DEPENDENCY_INVALID',
            }),
          );
          return undefined;
        }
      } else {
        if (downstreamNodeIds.has(resolved)) {
          if (opts.allowSelectedExternal) {
            const depKind = simNodeKinds.get(resolved);
            if (depKind && !isValidJoinDependencyKind(depKind)) {
              issues.push(
                makeIssue(
                  depKind === 'join'
                    ? '不支持汇合节点直接依赖另一个汇合节点，请将上游任务直接接入同一汇合节点'
                    : `节点 "${rawDep}" 的类型不可作为汇合执行依赖`,
                  {
                    stepIndex,
                    field: 'dependsOn',
                    code: 'DEPENDENCY_INVALID',
                  },
                ),
              );
              return undefined;
            }
          }
        } else if (!input.skipExternalExistenceCheck) {
          const depNode = byId.get(resolved);
          if (
            !depNode ||
            depNode.kind === 'root' ||
            depNode.status === 'archived' ||
            depNode.status === 'superseded' ||
            (opts.allowSelectedExternal && !isValidJoinDependencyKind(depNode.kind))
          ) {
            issues.push(
              makeIssue(`依赖节点 "${rawDep}" 不存在、尚未创建或不可作为合回/汇合来源`, {
                stepIndex,
                field: 'dependsOn',
                code: 'DEPENDENCY_INVALID',
              }),
            );
            return undefined;
          }
        }
      }

      if (!seen.has(resolved)) {
        seen.add(resolved);
        resolvedDeps.push(resolved);
      }
    }
    if (resolvedDeps.length === 0) {
      issues.push(
        makeIssue('缺少有效依赖节点', {
          stepIndex,
          field: 'dependsOn',
          code: 'DEPENDENCY_INVALID',
        }),
      );
      return undefined;
    }
    return resolvedDeps;
  };

  for (const [stepIndex, step] of input.steps.entries()) {
    switch (step.kind) {
      case 'propose_branch': {
        if (input.branchAssist === 'off') {
          issues.push(makeIssue('当前已关闭分支协助（branchAssist=off）', { stepIndex, field: 'kind' }));
          continue;
        }
        if (
          input.scope.kind === 'workspace' &&
          step.workspaceId &&
          step.workspaceId !== input.scope.workspaceId
        ) {
          issues.push(makeIssue('工作区超出当前规划范围', { stepIndex, field: 'workspaceId' }));
          continue;
        }
        if (
          step.inlineFlow &&
          (step.nodeKind === 'run' || step.agentId || step.flowId || step.workspaceId || step.nodeId)
        ) {
          issues.push(makeIssue('临时流程只能单独绑定本地工作节点', { stepIndex, field: 'inlineFlow' }));
          continue;
        }
        if (step.tempId && step.parentNodeId?.trim() === step.tempId.trim()) {
          issues.push(
            makeIssue(`步骤不能依赖自身的临时编号 "${step.tempId}"`, {
              stepIndex,
              field: 'parentNodeId',
              code: 'DEPENDENCY_CYCLE',
            }),
          );
          continue;
        }
        const parentId = resolveParent(stepIndex, step.parentNodeId);
        if (parentId === undefined) continue;
        const simId = `__sim_branch_${stepIndex}`;
        if (!registerTempId(stepIndex, step.tempId, simId)) continue;
        downstreamNodeIds.add(simId);
        simNodeKinds.set(simId, step.nodeKind === 'run' ? 'run' : 'work');
        if (parentId) simulatedEdges.push({ from: parentId, to: simId });
        createdExecNodes.push({ id: simId, stepIndex });
        break;
      }

      case 'propose_branch_fork': {
        if (input.branchAssist === 'off') {
          issues.push(makeIssue('当前已关闭分支协助（branchAssist=off）', { stepIndex, field: 'kind' }));
          continue;
        }
        if (
          input.scope.kind === 'workspace' &&
          step.workspaceId &&
          step.workspaceId !== input.scope.workspaceId
        ) {
          issues.push(makeIssue('工作区超出当前规划范围', { stepIndex, field: 'workspaceId' }));
          continue;
        }
        if (step.tempId && step.parentNodeId?.trim() === step.tempId.trim()) {
          issues.push(
            makeIssue(`步骤不能依赖自身的临时编号 "${step.tempId}"`, {
              stepIndex,
              field: 'parentNodeId',
              code: 'DEPENDENCY_CYCLE',
            }),
          );
          continue;
        }
        const parentId = resolveParent(stepIndex, step.parentNodeId);
        if (parentId === undefined) continue;
        const simId = `__sim_fork_${stepIndex}`;
        if (!registerTempId(stepIndex, step.tempId, simId)) continue;
        downstreamNodeIds.add(simId);
        simNodeKinds.set(simId, 'branch_fork');
        if (parentId) simulatedEdges.push({ from: parentId, to: simId });
        createdExecNodes.push({ id: simId, stepIndex });
        break;
      }

      case 'propose_branch_merge': {
        if (input.joinAssist === 'off') {
          issues.push(makeIssue('当前已关闭汇合协助（joinAssist=off）', { stepIndex, field: 'kind' }));
          continue;
        }
        const deps = resolveDeps(stepIndex, step.dependsOn, {
          ...(step.tempId !== undefined ? { stepTempId: step.tempId } : {}),
          allowSelectedExternal: false,
        });
        if (!deps) continue;
        const simId = `__sim_merge_${stepIndex}`;
        if (!registerTempId(stepIndex, step.tempId, simId)) continue;
        downstreamNodeIds.add(simId);
        simNodeKinds.set(simId, 'branch_merge');
        for (const d of deps) simulatedEdges.push({ from: d, to: simId });
        createdExecNodes.push({ id: simId, stepIndex });
        break;
      }

      case 'propose_lock_acquire': {
        if (input.branchAssist === 'off') {
          issues.push(makeIssue('当前已关闭分支协助（branchAssist=off）', { stepIndex, field: 'kind' }));
          continue;
        }
        if (step.lockIds.length === 0 || step.lockIds.some((id) => !id.trim())) {
          issues.push(makeIssue('资源锁列表不能为空', { stepIndex, field: 'lockIds' }));
          continue;
        }
        if (step.tempId && step.parentNodeId?.trim() === step.tempId.trim()) {
          issues.push(
            makeIssue(`步骤不能依赖自身的临时编号 "${step.tempId}"`, {
              stepIndex,
              field: 'parentNodeId',
              code: 'DEPENDENCY_CYCLE',
            }),
          );
          continue;
        }
        const parentId = resolveParent(stepIndex, step.parentNodeId);
        if (parentId === undefined) continue;
        const simId = `__sim_lock_acq_${stepIndex}`;
        if (!registerTempId(stepIndex, step.tempId, simId)) continue;
        downstreamNodeIds.add(simId);
        simNodeKinds.set(simId, 'lock_acquire');
        if (parentId) simulatedEdges.push({ from: parentId, to: simId });
        createdExecNodes.push({ id: simId, stepIndex });
        break;
      }

      case 'propose_lock_release': {
        if (input.branchAssist === 'off') {
          issues.push(makeIssue('当前已关闭分支协助（branchAssist=off）', { stepIndex, field: 'kind' }));
          continue;
        }
        let deps: readonly string[];
        if (step.dependsOn !== undefined) {
          const resolved = resolveDeps(stepIndex, step.dependsOn, {
            ...(step.tempId !== undefined ? { stepTempId: step.tempId } : {}),
            allowSelectedExternal: false,
          });
          if (!resolved) continue;
          deps = resolved;
        } else {
          if (step.tempId && step.parentNodeId?.trim() === step.tempId.trim()) {
            issues.push(
              makeIssue(`步骤不能依赖自身的临时编号 "${step.tempId}"`, {
                stepIndex,
                field: 'parentNodeId',
                code: 'DEPENDENCY_CYCLE',
              }),
            );
            continue;
          }
          const parentId = resolveParent(stepIndex, step.parentNodeId);
          if (parentId === undefined) continue;
          deps = parentId ? [parentId] : [];
        }
        const simId = `__sim_lock_rel_${stepIndex}`;
        if (!registerTempId(stepIndex, step.tempId, simId)) continue;
        downstreamNodeIds.add(simId);
        simNodeKinds.set(simId, 'lock_release');
        for (const d of deps) simulatedEdges.push({ from: d, to: simId });
        createdExecNodes.push({ id: simId, stepIndex });
        break;
      }

      case 'propose_join': {
        if (input.joinAssist === 'off') {
          issues.push(makeIssue('当前已关闭汇合协助（joinAssist=off）', { stepIndex, field: 'kind' }));
          continue;
        }
        const deps = resolveDeps(stepIndex, step.dependsOn, {
          ...(step.tempId !== undefined ? { stepTempId: step.tempId } : {}),
          allowSelectedExternal: true,
        });
        if (!deps) continue;
        const simId = `__sim_join_${stepIndex}`;
        if (!registerTempId(stepIndex, step.tempId, simId)) continue;
        downstreamNodeIds.add(simId);
        simNodeKinds.set(simId, 'join');
        for (const d of deps) simulatedEdges.push({ from: d, to: simId });
        createdJoinIds.push(simId);
        createdJoinStepIndices.push(stepIndex);
        joinDepsByJoinId.set(simId, deps);
        break;
      }

      case 'arm_wait': {
        const parentId = resolveParent(stepIndex, step.parentNodeId);
        if (parentId === undefined) continue;
        const simId = `__sim_wait_${stepIndex}`;
        downstreamNodeIds.add(simId);
        simNodeKinds.set(simId, 'wait');
        if (parentId) simulatedEdges.push({ from: parentId, to: simId });
        createdExecNodes.push({ id: simId, stepIndex });
        break;
      }

      case 'spawn_work': {
        if (isAnchoredSubNode) {
          issues.push(
            makeIssue('节点会话仅允许从当前锚点向下追加，不支持 spawn_work', {
              stepIndex,
              field: 'kind',
              code: 'DEPENDENCY_OUT_OF_SCOPE',
            }),
          );
          continue;
        }
        if (input.branchAssist === 'off') {
          issues.push(makeIssue('当前已关闭分支协助（branchAssist=off）', { stepIndex, field: 'kind' }));
          continue;
        }
        if (input.scope.kind === 'workspace' && step.workspaceId !== input.scope.workspaceId) {
          issues.push(makeIssue('工作区超出当前规划范围', { stepIndex, field: 'workspaceId' }));
          continue;
        }
        break;
      }

      case 'propose_patch_node':
      case 'propose_remove_node':
      case 'propose_fork_alternative': {
        if (isAnchoredSubNode) {
          issues.push(
            makeIssue('节点会话禁止改删既有节点', {
              stepIndex,
              field: 'kind',
              code: 'DEPENDENCY_OUT_OF_SCOPE',
            }),
          );
          continue;
        }
        if (input.topologyEditAssist === 'off') {
          issues.push(
            makeIssue('当前已关闭拓扑编辑协助（topologyEditAssist=off）', {
              stepIndex,
              field: 'kind',
            }),
          );
          continue;
        }
        if (!input.skipExternalExistenceCheck) {
          const target = byId.get(step.planNodeId);
          if (!target || target.kind === 'root') {
            issues.push(
              makeIssue(`目标节点 "${step.planNodeId}" 不存在或不可编辑`, {
                stepIndex,
                field: 'planNodeId',
                code: 'DEPENDENCY_INVALID',
              }),
            );
            continue;
          }
        }
        break;
      }

      case 'draft_lite_flow': {
        if (isAnchoredSubNode) {
          issues.push(
            makeIssue('节点会话仅允许从当前锚点向下追加，不支持 draft_lite_flow', {
              stepIndex,
              field: 'kind',
              code: 'DEPENDENCY_OUT_OF_SCOPE',
            }),
          );
          continue;
        }
        if (input.scope.kind === 'workspace' && step.layer === 'global') {
          issues.push(makeIssue('工作区级规划禁止提议全局层轻度流', { stepIndex, field: 'layer' }));
          continue;
        }
        break;
      }

      case 'suggest_land': {
        if (isAnchoredSubNode) {
          issues.push(
            makeIssue('节点会话不支持 suggest_land', {
              stepIndex,
              field: 'kind',
              code: 'DEPENDENCY_OUT_OF_SCOPE',
            }),
          );
          continue;
        }
        break;
      }

      case 'draft_materials':
      case 'reply':
      case 'request_human':
        break;

      default:
        issues.push(
          makeIssue(`当前规划环境不支持步骤类型 "${step.kind}"`, {
            stepIndex,
            field: 'kind',
          }),
        );
        continue;
    }
  }

  if (issues.length > 0) {
    return issues;
  }

  // 3. Cycle check on resulting graph
  if (hasDirectedCycle(simulatedEdges)) {
    issues.push(
      makeIssue('检测到依赖环路，拓扑必须保持为有向无环图', {
        field: 'dependsOn',
        code: 'DEPENDENCY_CYCLE',
      }),
    );
    return issues;
  }

  // 4. Multi-node selection join completeness & anti-recreation checks
  if (isPlannerAnchor && selectedEligibleIds.length > 0 && topoStepIndices.length > 0) {
    const finalIntent = effectiveResolvedIntent ?? assessedIntent;
    const coveredByJoins = new Set<string>();
    for (const jId of createdJoinIds) {
      for (const dep of joinDepsByJoinId.get(jId) ?? []) {
        coveredByJoins.add(dep);
      }
    }

    if (finalIntent === 'reference' && createdJoinIds.length > 0) {
      const referencesExternal = [...coveredByJoins].some((id) => selectedEligibleSet.has(id));
      if (referencesExternal) {
        issues.push(
          makeIssue('当前明确为仅参考内容意图，禁止对选中节点建立汇合执行依赖', {
            stepIndex: createdJoinStepIndices[0]!,
            field: 'kind',
            code: 'INTENT_UNRESOLVED',
          }),
        );
        return issues;
      }
    }

    if (finalIntent === 'join' && createdJoinIds.length === 0) {
      issues.push(
        makeIssue('当前为多节点汇合执行意图，缺少绑定选中上游节点的 propose_join 步骤', {
          field: 'steps',
          code: 'JOIN_INCOMPLETE',
        }),
      );
      return issues;
    }

    if (createdJoinIds.length > 0) {
      const missingSelected = selectedEligibleIds.filter((id) => !coveredByJoins.has(id));
      if (missingSelected.length > 0) {
        const hasNewUpstreamInstead = [...coveredByJoins].some((id) => downstreamNodeIds.has(id));
        if (missingSelected.length === selectedEligibleIds.length && hasNewUpstreamInstead) {
          issues.push(
            makeIssue(
              '禁止重复新建已有选中节点作为上游，请在 propose_join.dependsOn 中直接引用选中节点编号',
              {
                stepIndex: createdJoinStepIndices[0]!,
                field: 'dependsOn',
                code: 'SOURCE_RECREATED',
              },
            ),
          );
          return issues;
        }
        if (finalIntent === 'join' || coveredByJoins.size > 0) {
          issues.push(
            makeIssue(`汇合依赖缺少选中的有效上游节点（${missingSelected.join('、')}）`, {
              stepIndex: createdJoinStepIndices[0]!,
              field: 'dependsOn',
              code: 'JOIN_INCOMPLETE',
            }),
          );
          return issues;
        }
      }

      // Check per-join and per-downstream-execution-node barrier coverage & connectivity
      const forwardAdj = new Map<string, string[]>();
      const reverseAdj = new Map<string, string[]>();
      for (const e of simulatedEdges) {
        const fl = forwardAdj.get(e.from);
        if (fl) fl.push(e.to);
        else forwardAdj.set(e.from, [e.to]);
        const rl = reverseAdj.get(e.to);
        if (rl) rl.push(e.from);
        else reverseAdj.set(e.to, [e.from]);
      }

      const joinCoveredMemo = new Map<string, ReadonlySet<string>>();
      const getJoinCoveredSelected = (nodeId: string): ReadonlySet<string> => {
        const cached = joinCoveredMemo.get(nodeId);
        if (cached) return cached;
        const covered = new Set<string>();
        joinCoveredMemo.set(nodeId, covered);
        if (joinDepsByJoinId.has(nodeId)) {
          for (const dep of joinDepsByJoinId.get(nodeId) ?? []) {
            if (selectedEligibleSet.has(dep)) {
              covered.add(dep);
            } else {
              for (const sub of getJoinCoveredSelected(dep)) {
                covered.add(sub);
              }
            }
          }
          return covered;
        }
        for (const prev of reverseAdj.get(nodeId) ?? []) {
          for (const sub of getJoinCoveredSelected(prev)) {
            covered.add(sub);
          }
        }
        return covered;
      };

      for (let idx = 0; idx < createdJoinIds.length; idx++) {
        const jId = createdJoinIds[idx]!;
        const jStepIndex = createdJoinStepIndices[idx]!;
        const jCovered = getJoinCoveredSelected(jId);
        const missingInJoin = selectedEligibleIds.filter((id) => !jCovered.has(id));
        if (missingInJoin.length > 0) {
          issues.push(
            makeIssue(
              `汇合节点必须覆盖全部选中的有效上游节点，禁止拆分汇合绕过（缺少：${missingInJoin.join('、')}）`,
              {
                stepIndex: jStepIndex,
                field: 'dependsOn',
                code: 'JOIN_INCOMPLETE',
              },
            ),
          );
          return issues;
        }
      }

      const reachableFromJoins = new Set<string>(createdJoinIds);
      const fq = [...createdJoinIds];
      while (fq.length > 0) {
        const cur = fq.shift()!;
        for (const nxt of forwardAdj.get(cur) ?? []) {
          if (!reachableFromJoins.has(nxt)) {
            reachableFromJoins.add(nxt);
            fq.push(nxt);
          }
        }
      }

      const ancestorsOfJoins = new Set<string>(createdJoinIds);
      const rq = [...createdJoinIds];
      while (rq.length > 0) {
        const cur = rq.shift()!;
        for (const prev of reverseAdj.get(cur) ?? []) {
          if (!ancestorsOfJoins.has(prev)) {
            ancestorsOfJoins.add(prev);
            rq.push(prev);
          }
        }
      }

      const firstJoinIndex = createdJoinStepIndices[0]!;
      for (const execNode of createdExecNodes) {
        const step = input.steps[execNode.stepIndex]!;
        if (!EXECUTION_TOPOLOGY_KINDS.has(step.kind)) continue;
        if (execNode.stepIndex > firstJoinIndex) {
          if (!reachableFromJoins.has(execNode.id)) {
            issues.push(
              makeIssue('汇合之后的下游步骤必须通过汇合节点的 tempId 挂载在汇合下游', {
                stepIndex: execNode.stepIndex,
                field: 'parentNodeId',
                code: 'JOIN_INCOMPLETE',
              }),
            );
            return issues;
          }
          const coveredForExec = getJoinCoveredSelected(execNode.id);
          const missingForExec = selectedEligibleIds.filter((id) => !coveredForExec.has(id));
          if (missingForExec.length > 0) {
            issues.push(
              makeIssue(
                `下游执行步骤必须经过覆盖全部选中上游的汇合屏障（缺少：${missingForExec.join('、')}）`,
                {
                  stepIndex: execNode.stepIndex,
                  field: 'parentNodeId',
                  code: 'JOIN_INCOMPLETE',
                },
              ),
            );
            return issues;
          }
        }
        if (execNode.stepIndex < firstJoinIndex && !ancestorsOfJoins.has(execNode.id)) {
          issues.push(
            makeIssue('汇合之前的步骤必须汇入汇合节点，不得脱离汇合单独执行', {
              stepIndex: execNode.stepIndex,
              field: 'parentNodeId',
              code: 'JOIN_INCOMPLETE',
            }),
          );
          return issues;
        }
      }
    }
  }

  return issues;
}
