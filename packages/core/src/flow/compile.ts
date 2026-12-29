import type {
  BackEdge,
  CanvasDocument,
  CompileEnv,
  Diagnostic,
  FlowDocument,
  FlowEdge,
  FlowIR,
  FlowNode,
  FlowSource,
  LinearSource,
  NodeId,
  PermissionPolicy,
  Result,
} from '@nan-studio/protocol';
import { asEdgeId, asNodeId, asWorkspaceId, err, ok, requiredFlowSources } from '@nan-studio/protocol';
import { isModelConfig } from '../kernel/model.js';
import {
  computeDominators,
  computeForkScopes,
  computeForwardAdjacency,
  computeReachable,
  computeResetCandidates,
} from './dominance.js';
import { parseExpr } from './expr.js';

function diag(
  severity: 'error' | 'warning',
  code: string,
  message: string,
  at?: Diagnostic['at'],
): Diagnostic {
  return at ? { severity, code, message, at } : { severity, code, message };
}

function validateExecutorAndAgent(
  node: FlowNode,
  profile: 'linear' | 'canvas' | 'lite' | 'blueprint',
  env: CompileEnv,
  diags: Diagnostic[],
  resolveWorkspaceLocks: string[],
): void {
  const exec = node.executor;
  if (!exec) return;

  if (exec.kind === 'simulated') {
    return;
  }

  if (exec.kind === 'sys_op') {
    if (profile === 'linear') {
      diags.push(
        diag('error', 'EXECUTOR_NOT_SUPPORTED', `sys_op is not supported in linear profile`, {
          nodeId: node.id,
        }),
      );
      return;
    }
    if (env.allowedSysOps && !env.allowedSysOps.includes(exec.op)) {
      diags.push(
        diag('error', 'SYS_OP_NOT_ALLOWED', `sys_op "${exec.op}" is not whitelisted`, {
          nodeId: node.id,
        }),
      );
    }
    return;
  }

  // exec.kind === 'agent'
  if (profile === 'linear') {
    // R0 linear only allows simulated unless env registers agent (for R1+ linear works)
    if (Object.keys(env.agents).length === 0) {
      diags.push(
        diag('error', 'EXECUTOR_NOT_SUPPORTED', `Agent executor is not supported in R0 linear mode`, {
          nodeId: node.id,
        }),
      );
      return;
    }
  }

  const agent = env.agents[exec.agentRef];
  if (!agent) {
    diags.push(diag('error', 'AGENT_NOT_FOUND', `Agent "${exec.agentRef}" not found`, { nodeId: node.id }));
    return;
  }
  if (agent.status === 'invalid') {
    diags.push(
      diag(
        'error',
        agent.errorCode ?? 'AGENT_UNAVAILABLE',
        agent.errorMessage ?? `Agent "${exec.agentRef}" is unavailable`,
        { nodeId: node.id },
      ),
    );
    return;
  }

  // Overrides validation (D66)
  if (exec.overrides) {
    const rawOverrides = exec.overrides as Record<string, unknown>;
    for (const k of Object.keys(rawOverrides)) {
      if (k !== 'modelConfig' && k !== 'model' && k !== 'permission' && k !== 'timeouts') {
        diags.push(
          diag('error', 'OVERRIDE_NOT_ALLOWED', `Node override "${k}" is not allowed`, {
            nodeId: node.id,
          }),
        );
      }
    }
    const overrideModel = exec.overrides.modelConfig?.model ?? exec.overrides.model;
    if (exec.overrides.modelConfig !== undefined && !isModelConfig(exec.overrides.modelConfig))
      diags.push(diag('error', 'MODEL_PARAMETER_UNSUPPORTED', '模型参数格式错误', { nodeId: node.id }));
    if (
      exec.overrides.model &&
      exec.overrides.modelConfig?.model &&
      exec.overrides.model !== exec.overrides.modelConfig.model
    )
      diags.push(diag('error', 'CONFIG_CONFLICT', '模型覆盖冲突', { nodeId: node.id }));
    if (overrideModel?.startsWith('alias:')) {
      diags.push(
        diag(
          'error',
          'CONFIG_LEGACY_FORMAT',
          `Model override "${overrideModel}" uses legacy "alias:" syntax; use "@name"`,
          { nodeId: node.id },
        ),
      );
    } else if (overrideModel?.startsWith('@') && agent.engine) {
      const alias = overrideModel.slice(1).trim();
      if (!alias) {
        diags.push(
          diag('error', 'MODEL_ALIAS_INVALID', `Model alias "${overrideModel}" is invalid`, {
            nodeId: node.id,
          }),
        );
      } else {
        const resolved = env.modelAliases?.[agent.engine]?.[alias];
        if (!resolved) {
          diags.push(
            diag('error', 'MODEL_ALIAS_NOT_FOUND', `Model alias "${overrideModel}" not found`, {
              nodeId: node.id,
            }),
          );
        } else if (resolved.startsWith('@')) {
          diags.push(
            diag(
              'error',
              'MODEL_ALIAS_INVALID',
              `Model alias "${overrideModel}" target "${resolved}" cannot be another @alias`,
              { nodeId: node.id },
            ),
          );
        } else if (resolved.startsWith('alias:')) {
          diags.push(
            diag(
              'error',
              'CONFIG_LEGACY_FORMAT',
              `Model alias "${overrideModel}" target "${resolved}" uses legacy "alias:" syntax`,
              { nodeId: node.id },
            ),
          );
        }
      }
    }
  }

  // Permission validation against engine capabilities
  const effectivePerm: PermissionPolicy | undefined = exec.overrides?.permission ?? agent.permission;
  if (effectivePerm && agent.capabilities) {
    if (!agent.capabilities.permissionModes.includes(effectivePerm.mode)) {
      diags.push(
        diag(
          'error',
          'PERMISSION_UNSUPPORTED',
          `Engine "${agent.engine ?? 'unknown'}" does not support permission mode "${effectivePerm.mode}"`,
          { nodeId: node.id },
        ),
      );
    }
    if (effectivePerm.rules && effectivePerm.rules.length > 0) {
      if (agent.capabilities.toolFilter === 'none') {
        diags.push(
          diag(
            'error',
            'PERMISSION_UNSUPPORTED',
            `Engine "${agent.engine ?? 'unknown'}" does not support tool rules`,
            { nodeId: node.id },
          ),
        );
      }
      if (
        effectivePerm.rules.some((r) => r.action === 'ask') &&
        !agent.capabilities.permissionModes.includes('ask')
      ) {
        diags.push(
          diag(
            'error',
            'PERMISSION_UNSUPPORTED',
            `Engine "${agent.engine ?? 'unknown'}" does not support "ask" rule action`,
            { nodeId: node.id },
          ),
        );
      }
    }
  }

  // Attachment capability check
  const hasAttachmentsBinding =
    node.inputs !== undefined &&
    Object.values(node.inputs).some((v) => v === 'input.attachments' || v === 'input.attachments?');
  if (hasAttachmentsBinding && agent.capabilities?.images === 'none') {
    diags.push(
      diag('error', 'IMAGES_UNSUPPORTED', `Agent "${exec.agentRef}" engine does not support images`, {
        nodeId: node.id,
      }),
    );
  }

  // Workspace pattern rules remain explicit work locks.
  const wsId = node.workspace ?? env.defaultWorkspaceId;
  if (wsId) {
    const ws = env.workspaces[wsId];
    const promptLower = exec.prompt.template.toLowerCase();
    for (const rule of ws?.resourceLockPatterns ?? []) {
      if (rule.patterns.some((p) => promptLower.includes(p.toLowerCase()))) {
        if (!resolveWorkspaceLocks.includes(rule.id)) resolveWorkspaceLocks.push(rule.id);
      }
    }
  }
}

function compileLinear(source: LinearSource, env: CompileEnv): Result<FlowIR, readonly Diagnostic[]> {
  const diags: Diagnostic[] = [];
  if (source.steps.length === 0) {
    return err([diag('error', 'EMPTY_FLOW', 'Linear flow must contain at least one step')]);
  }

  const seenIds = new Set<string>();
  const startId = asNodeId('__start__');
  const endId = asNodeId('__end__');
  const nodes: FlowNode[] = [{ id: startId, kind: 'start', name: 'Start' }];
  const edges: FlowEdge[] = [];
  const taskIds: NodeId[] = [];
  let prevId: NodeId = startId;
  let prevTaskId: NodeId | null = null;
  let edgeSeq = 1;

  for (let i = 0; i < source.steps.length; i++) {
    const step = source.steps[i]!;
    if (!step.name || step.name.trim().length === 0) {
      diags.push(diag('error', 'EMPTY_NAME', `Step at index ${i} must have a non-empty name`));
    }
    const rawId = step.id ?? asNodeId(`n${i + 1}`);
    if (seenIds.has(rawId)) {
      diags.push(diag('error', 'DUPLICATE_ID', `Duplicate step id "${rawId}"`, { nodeId: rawId }));
    }
    seenIds.add(rawId);

    if (step.kind === 'task') {
      const inputs: Record<string, string> = {};
      if (prevTaskId !== null) {
        inputs['previous'] = `nodes.${prevTaskId}.output`;
      } else {
        inputs['attachments'] = 'input.attachments?';
      }

      const locks: string[] = [...(step.locks ?? [])];
      const flowNode: FlowNode = {
        id: rawId,
        kind: 'task',
        name: step.name,
        ...(step.mode !== undefined ? { mode: step.mode } : {}),
        executor: step.executor,
        inputs,
        onInterrupt: step.onInterrupt ?? 'fail',
        ...(step.session !== undefined ? { session: step.session } : {}),
        ...(step.workspace !== undefined
          ? { workspace: asWorkspaceId(step.workspace) }
          : env.defaultWorkspaceId !== undefined
            ? { workspace: env.defaultWorkspaceId }
            : {}),
        ...(step.autoMount !== undefined ? { autoMount: step.autoMount } : {}),
        ...(locks.length > 0 ? { locks } : {}),
      };
      validateExecutorAndAgent(flowNode, 'linear', env, diags, locks);
      const finalizedNode: FlowNode = locks.length > 0 ? { ...flowNode, locks } : flowNode;
      nodes.push(finalizedNode);

      const forwardEdge: FlowEdge = {
        id: asEdgeId(`e${edgeSeq++}`),
        from: prevId,
        to: rawId,
        ...(prevId !== startId && nodes.find((n) => n.id === prevId)?.kind === 'gate'
          ? { exit: 'approve' }
          : {}),
      };
      edges.push(forwardEdge);
      taskIds.push(rawId);
      prevTaskId = rawId;
      prevId = rawId;
    } else {
      const gateNode: FlowNode = {
        id: rawId,
        kind: 'gate',
        name: step.name,
        gate: { form: step.form ?? 'both' },
      };
      nodes.push(gateNode);
      const forwardEdge: FlowEdge = {
        id: asEdgeId(`e${edgeSeq++}`),
        from: prevId,
        to: rawId,
        ...(prevId !== startId && nodes.find((n) => n.id === prevId)?.kind === 'gate'
          ? { exit: 'approve' }
          : {}),
      };
      edges.push(forwardEdge);
      prevId = rawId;
    }
  }

  nodes.push({ id: endId, kind: 'end', name: 'End' });
  edges.push({
    id: asEdgeId(`e${edgeSeq++}`),
    from: prevId,
    to: endId,
    ...(nodes.find((n) => n.id === prevId)?.kind === 'gate' ? { exit: 'approve' } : {}),
  });

  // Generate reject back-edges from every gate to every preceding task
  const nodeIndex = new Map(nodes.map((n, idx) => [n.id, idx]));
  for (const gateNode of nodes) {
    if (gateNode.kind !== 'gate') continue;
    const gIdx = nodeIndex.get(gateNode.id)!;
    for (const tId of taskIds) {
      const tIdx = nodeIndex.get(tId)!;
      if (tIdx < gIdx) {
        const resetCandidates = nodes.slice(tIdx + 1, gIdx + 1).map((n) => n.id);
        edges.push({
          id: asEdgeId(`e_reject_${gateNode.id}_${tId}`),
          from: gateNode.id,
          to: tId,
          back: {
            kind: 'reject',
            resetCandidates,
          },
        });
      }
    }
  }

  if (diags.some((d) => d.severity === 'error')) {
    return err(diags);
  }

  return ok({
    irVersion: 1,
    profile: 'linear',
    nodes,
    edges,
    blackboard: { vars: [], files: [] },
  });
}

function compileDocument(
  doc: FlowDocument,
  profile: 'canvas' | 'lite' | 'blueprint',
  env: CompileEnv,
): Result<FlowIR, readonly Diagnostic[]> {
  const diags: Diagnostic[] = [];

  if (
    ![1, 2].includes(doc.schemaVersion ?? 1) ||
    !['canvas', 'lite', 'blueprint'].includes(profile) ||
    doc.subPlan
  )
    return err([diag('error', 'PROFILE_MISMATCH', '不支持的子规划版本或结构，请从规划画布载入有效版本')]);
  if (doc.profile !== profile) {
    diags.push(
      diag(
        'error',
        'PROFILE_MISMATCH',
        `FlowDocument profile "${doc.profile}" does not match requested "${profile}"`,
      ),
    );
  }

  // Lite profile forbids blackboard & branch & loops (Doc 20 §3)
  if (
    profile === 'lite' &&
    doc.blackboard &&
    (doc.blackboard.vars.length > 0 || doc.blackboard.files.length > 0)
  ) {
    diags.push(
      diag('error', 'PROFILE_FEATURE_FORBIDDEN', 'Blackboard declarations are forbidden in lite profile'),
    );
  }

  const stageIds = new Set((doc.stages ?? []).map((s) => s.id));
  const seenNodeIds = new Set<string>();
  const rawNodes: FlowNode[] = [];

  // Build ordered previous task map for contextFrom sugar
  const incomingByTo = new Map<string, string[]>();
  for (const e of doc.edges) {
    if (e.back) continue;
    const list = incomingByTo.get(e.to) ?? [];
    list.push(e.from);
    incomingByTo.set(e.to, list);
  }

  for (const srcNode of doc.nodes) {
    if (!srcNode.name || srcNode.name.trim().length === 0) {
      diags.push(
        diag('error', 'EMPTY_NAME', `Node "${srcNode.id}" must have a non-empty name`, {
          nodeId: asNodeId(srcNode.id),
        }),
      );
    }
    if (seenNodeIds.has(srcNode.id)) {
      diags.push(
        diag('error', 'DUPLICATE_ID', `Duplicate node id "${srcNode.id}"`, {
          nodeId: asNodeId(srcNode.id),
        }),
      );
      continue;
    }
    seenNodeIds.add(srcNode.id);

    if (profile === 'lite' && srcNode.kind === 'branch') {
      diags.push(
        diag('error', 'PROFILE_FEATURE_FORBIDDEN', 'branch node is forbidden in lite profile', {
          nodeId: asNodeId(srcNode.id),
        }),
      );
    }

    if (srcNode.stageId && !stageIds.has(srcNode.stageId)) {
      diags.push(
        diag('error', 'STAGE_UNKNOWN', `Stage "${srcNode.stageId}" is not declared`, {
          nodeId: asNodeId(srcNode.id),
        }),
      );
    }

    const inputs: Record<string, string> = { ...(srcNode.inputs ?? {}) };
    if (srcNode.contextFrom) {
      for (const refId of srcNode.contextFrom) {
        inputs[refId] = `nodes.${refId}.output`;
      }
    }
    if (srcNode.contextFromOptional) {
      for (const refId of srcNode.contextFromOptional) {
        inputs[refId] = `nodes.${refId}.output?`;
      }
    }

    if (profile === 'lite') {
      for (const [k, expr] of Object.entries(inputs)) {
        const trimmed = expr.trim();
        if (trimmed.startsWith('vars.') || trimmed.startsWith('files.')) {
          diags.push(
            diag(
              'error',
              'PROFILE_FEATURE_FORBIDDEN',
              `Input "${k}" references blackboard ("${trimmed}"), which is forbidden in lite profile`,
              { nodeId: asNodeId(srcNode.id) },
            ),
          );
        }
      }
      if (srcNode.executor?.kind === 'agent') {
        const tmpl = srcNode.executor.prompt.template;
        if (/\{\{\s*(?:vars|files)\./.test(tmpl)) {
          diags.push(
            diag(
              'error',
              'PROFILE_FEATURE_FORBIDDEN',
              'Prompt template references blackboard vars/files, which is forbidden in lite profile',
              { nodeId: asNodeId(srcNode.id) },
            ),
          );
        }
      }
    }

    const locks: string[] = [...(srcNode.locks ?? [])];
    const node: FlowNode = {
      id: asNodeId(srcNode.id),
      kind: srcNode.kind,
      name: srcNode.name,
      ...(srcNode.stageId !== undefined ? { stageId: srcNode.stageId } : {}),
      ...(srcNode.mode !== undefined ? { mode: srcNode.mode } : {}),
      ...(srcNode.executor !== undefined ? { executor: srcNode.executor } : {}),
      ...(srcNode.delivery !== undefined ? { delivery: srcNode.delivery } : {}),
      ...(srcNode.takeInputs !== undefined ? { takeInputs: srcNode.takeInputs } : {}),
      ...(srcNode.deliverySlots?.length ? { deliverySlots: srcNode.deliverySlots } : {}),
      ...(srcNode.deliveryInputs?.length ? { deliveryInputs: srcNode.deliveryInputs } : {}),
      ...(Object.keys(inputs).length > 0 ? { inputs } : {}),
      ...(srcNode.inPins !== undefined ? { inPins: srcNode.inPins } : {}),
      ...(srcNode.outPins !== undefined ? { outPins: srcNode.outPins } : {}),
      ...(srcNode.writes !== undefined ? { writes: srcNode.writes } : {}),
      ...(srcNode.onInterrupt !== undefined ? { onInterrupt: srcNode.onInterrupt } : {}),
      ...(srcNode.session !== undefined ? { session: srcNode.session } : {}),
      ...(srcNode.workspace !== undefined
        ? { workspace: asWorkspaceId(srcNode.workspace) }
        : env.defaultWorkspaceId !== undefined
          ? { workspace: env.defaultWorkspaceId }
          : {}),
      ...(srcNode.autoMount !== undefined ? { autoMount: srcNode.autoMount } : {}),
      ...(srcNode.gate !== undefined ? { gate: srcNode.gate } : {}),
      ...(srcNode.decision ? { decision: srcNode.decision } : {}),
      ...(srcNode.condition !== undefined ? { condition: parseExpr(srcNode.condition) } : {}),
      ...(srcNode.failFast !== undefined ? { failFast: srcNode.failFast } : {}),
      ...(srcNode.branchWorkspaces !== undefined
        ? { branchWorkspaces: srcNode.branchWorkspaces.map((w) => asWorkspaceId(w)) }
        : {}),
      ...(locks.length > 0 ? { locks } : {}),
    };

    if (node.kind === 'task') {
      validateExecutorAndAgent(node, profile, env, diags, locks);
    }

    rawNodes.push(locks.length > 0 ? { ...node, locks } : node);
  }

  const nodeMap = new Map(rawNodes.map((n) => [n.id, n]));

  // Start / End validation
  const starts = rawNodes.filter((n) => n.kind === 'start');
  const ends = rawNodes.filter((n) => n.kind === 'end');
  if (starts.length !== 1) {
    diags.push(diag('error', 'INVALID_START_COUNT', 'Flow must have exactly 1 start node'));
  }
  if (ends.length === 0) {
    diags.push(diag('error', 'MISSING_END', 'Flow must have at least 1 end node'));
  }

  // Build preliminary edges & validate data pin types in blueprint
  const prelimEdges: FlowEdge[] = [];
  const seenEdgeIds = new Set<string>();
  let eSeq = 1;
  for (const srcEdge of doc.edges) {
    const eid = asEdgeId(srcEdge.id ?? `e${eSeq++}`);
    if (seenEdgeIds.has(eid)) {
      diags.push(diag('error', 'DUPLICATE_ID', `Duplicate edge id "${eid}"`, { edgeId: eid }));
    }
    seenEdgeIds.add(eid);

    const fromId = asNodeId(srcEdge.from);
    const toId = asNodeId(srcEdge.to);
    if (!nodeMap.has(fromId) || !nodeMap.has(toId)) {
      diags.push(
        diag('error', 'EDGE_ENDPOINT_MISSING', `Edge "${eid}" references missing node`, { edgeId: eid }),
      );
      continue;
    }

    if (profile === 'lite' && srcEdge.back?.kind === 'loop') {
      diags.push(
        diag('error', 'PROFILE_FEATURE_FORBIDDEN', 'Loop back-edge is forbidden in lite profile', {
          edgeId: eid,
        }),
      );
    }
    if (srcEdge.back?.kind === 'loop' && (!srcEdge.back.maxLoops || srcEdge.back.maxLoops < 1)) {
      diags.push(
        diag('error', 'INVALID_LOOP_LIMIT', 'Loop back-edge must declare maxLoops >= 1', {
          edgeId: eid,
        }),
      );
    }

    // Blueprint pin checking
    if (profile !== 'lite' && srcEdge.data) {
      const fromNode = nodeMap.get(fromId)!;
      const toNode = nodeMap.get(toId)!;
      const outPin = fromNode.outPins?.find((p) => p.name === srcEdge.data!.fromPin);
      const inPin = toNode.inPins?.find((p) => p.name === srcEdge.data!.toPin);
      if (!outPin) {
        diags.push(
          diag('error', 'PIN_UNDECLARED', `Output pin "${srcEdge.data.fromPin}" undeclared`, {
            nodeId: fromId,
            edgeId: eid,
            pin: srcEdge.data.fromPin,
          }),
        );
      } else if (!inPin) {
        diags.push(
          diag('error', 'PIN_UNDECLARED', `Input pin "${srcEdge.data.toPin}" undeclared`, {
            nodeId: toId,
            edgeId: eid,
            pin: srcEdge.data.toPin,
          }),
        );
      } else if (outPin.type !== inPin.type && inPin.type !== 'json') {
        diags.push(
          diag(
            'error',
            'PIN_TYPE_MISMATCH',
            `Pin type mismatch: "${outPin.name}" (${outPin.type}) -> "${inPin.name}" (${inPin.type})`,
            { nodeId: toId, edgeId: eid, pin: inPin.name },
          ),
        );
      }
      // Compile data sugar into inputs
      const targetInputs = { ...(toNode.inputs ?? {}) };
      targetInputs[srcEdge.data.toPin] = `nodes.${fromId}.output`;
      nodeMap.set(toId, { ...toNode, inputs: targetInputs });
    }

    const back: BackEdge | undefined = srcEdge.back
      ? {
          kind: srcEdge.back.kind,
          ...(srcEdge.back.maxLoops !== undefined ? { maxLoops: srcEdge.back.maxLoops } : {}),
          resetCandidates: [],
        }
      : undefined;

    prelimEdges.push({
      id: eid,
      from: fromId,
      to: toId,
      ...(srcEdge.exit !== undefined ? { exit: srcEdge.exit } : {}),
      ...(back !== undefined ? { back } : {}),
    });
  }

  const finalNodes = [...nodeMap.values()];
  const startNode = starts[0];
  let finalEdges: FlowEdge[] = prelimEdges;

  // Validate contextFrom / contextFromOptional & inject implicit `previous` in lite profile (Doc 20 §4.1, §4.3)
  const forwardPreds = new Map<NodeId, NodeId[]>();
  for (const e of prelimEdges) {
    if (e.back) continue;
    const list = forwardPreds.get(e.to) ?? [];
    list.push(e.from);
    forwardPreds.set(e.to, list);
  }
  const collectForwardAncestors = (targetId: NodeId): Set<NodeId> => {
    const visited = new Set<NodeId>();
    const queue: NodeId[] = [...(forwardPreds.get(targetId) ?? [])];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (visited.has(cur)) continue;
      visited.add(cur);
      for (const p of forwardPreds.get(cur) ?? []) {
        if (!visited.has(p)) queue.push(p);
      }
    }
    return visited;
  };
  for (const n of finalNodes) {
    if (!n.decision) continue;
    const exits = prelimEdges.filter((e) => e.from === n.id);
    if (
      n.kind !== 'branch' ||
      n.condition ||
      !['agent', 'human'].includes(n.decision.kind) ||
      ['true', 'false'].some((x) => exits.filter((e) => e.exit === x).length !== 1)
    ) {
      diags.push(
        diag('error', 'CONTEXT_REF_INVALID', '判断节点须分别连接是、否两个出口，并选择一种判断方式', {
          nodeId: n.id,
        }),
      );
      continue;
    }
    if (n.decision.kind !== 'agent') continue;
    const source = asNodeId(n.decision.source);
    const task = nodeMap.get(source);
    if (
      task?.kind !== 'task' ||
      task.executor?.kind !== 'agent' ||
      !collectForwardAncestors(n.id).has(source) ||
      finalNodes.some(
        (other) => other !== n && other.decision?.kind === 'agent' && other.decision.source === source,
      )
    ) {
      diags.push(
        diag('error', 'CONTEXT_REF_INVALID', '请为每个智能体判断指定独立的上游智能体任务', { nodeId: n.id }),
      );
      continue;
    }
    const prompt = task.executor.prompt;
    const updated = {
      ...task,
      executor: {
        ...task.executor,
        prompt: {
          ...prompt,
          template:
            prompt.template +
            '\n\n完成任务后回答判断问题「' +
            n.name +
            '」。最终回复第一行仅写“是”或“否”，第二行说明依据。无法判断时第一行写“待确认”，交给人工。',
        },
      },
    };
    finalNodes[finalNodes.indexOf(task)] = updated;
    nodeMap.set(source, updated);
  }
  const findUniqueSerialPrevTask = (targetId: NodeId): NodeId | null => {
    let cur = targetId;
    const seen = new Set<NodeId>([cur]);
    while (true) {
      const preds = forwardPreds.get(cur) ?? [];
      if (preds.length !== 1) return null;
      const p = preds[0]!;
      if (seen.has(p)) return null;
      seen.add(p);
      const pNode = nodeMap.get(p);
      if (!pNode) return null;
      if (pNode.kind === 'task') return pNode.id;
      if (pNode.kind === 'gate') {
        cur = pNode.id;
        continue;
      }
      return null;
    }
  };

  const slotIds = new Set<string>();
  for (const srcNode of doc.nodes) {
    const nid = asNodeId(srcNode.id);
    for (const slot of srcNode.deliverySlots ?? []) {
      if (
        srcNode.kind !== 'task' ||
        !slot.id?.trim() ||
        slotIds.has(slot.id) ||
        !slot.name?.trim() ||
        !['file', 'image', 'text', 'json', 'list'].includes(slot.type) ||
        !['always', 'optional', 'ui'].includes(slot.required) ||
        (slot.file !== undefined &&
          (!slot.file.trim() ||
            slot.file.includes('..') ||
            slot.file.includes(':') ||
            slot.file.startsWith('/')))
      )
        diags.push(
          diag('error', 'CONTEXT_REF_INVALID', '输出槽位重复或无效，请核对名称、文件和类型', { nodeId: nid }),
        );
      slotIds.add(slot.id);
    }
    const inputs = new Set<string>();
    for (const ref of srcNode.deliveryInputs ?? []) {
      const from = asNodeId(ref.from);
      const def = nodeMap.get(from)?.deliverySlots?.find((slot) => slot.id === ref.slot);
      if (
        !ref.name.trim() ||
        inputs.has(ref.name) ||
        !def ||
        ref.type !== def.type ||
        !!ref.many !== !!def.many ||
        (profile !== 'canvas' && !collectForwardAncestors(nid).has(from)) ||
        srcNode.kind !== 'task' ||
        from === nid
      )
        diags.push(
          diag('error', 'CONTEXT_REF_INVALID', '输入槽位无效，请检查来源、类型与份数', {
            nodeId: nid,
          }),
        );
      inputs.add(ref.name);
    }
    const compiledNode = nodeMap.get(nid);
    if (!compiledNode) continue;

    const allContextRefs = [...(srcNode.contextFrom ?? []), ...(srcNode.contextFromOptional ?? [])];
    if (allContextRefs.length > 0) {
      const ancestors = collectForwardAncestors(nid);
      for (const ref of allContextRefs) {
        const refId = asNodeId(ref);
        if (!nodeMap.has(refId)) {
          diags.push(
            diag('error', 'CONTEXT_REF_NOT_FOUND', `contextFrom references unknown node "${ref}"`, {
              nodeId: nid,
            }),
          );
        } else if (
          refId === nid ||
          (profile !== 'canvas' && !ancestors.has(refId)) ||
          (profile === 'canvas' && nodeMap.get(refId)?.kind !== 'task')
        ) {
          diags.push(
            diag(
              'error',
              'CONTEXT_REF_INVALID',
              `contextFrom target "${ref}" must be a strict upstream ancestor of "${srcNode.id}"`,
              { nodeId: nid },
            ),
          );
        }
      }
    } else if (
      !srcNode.deliveryInputs?.length &&
      (profile === 'lite' || (profile === 'canvas' && doc.serialContext)) &&
      compiledNode.kind === 'task' &&
      !(compiledNode.inputs && 'previous' in compiledNode.inputs)
    ) {
      const prevTask = findUniqueSerialPrevTask(nid);
      if (prevTask) {
        nodeMap.set(nid, {
          ...compiledNode,
          inputs: { ...(compiledNode.inputs ?? {}), previous: `nodes.${prevTask}.output` },
        });
      }
    }
  }

  const resolvedNodes = [...nodeMap.values()];
  if (profile === 'canvas') {
    const waits = new Map(
      resolvedNodes.map((n) => [n.id, [...(forwardPreds.get(n.id) ?? []), ...requiredFlowSources(n)]]),
    );
    for (const task of resolvedNodes) {
      for (const source of requiredFlowSources(task)) {
        if (!nodeMap.has(source)) {
          diags.push(
            diag('error', 'CONTEXT_REF_NOT_FOUND', task.name + ' 引用的来源不存在：' + source, {
              nodeId: task.id,
            }),
          );
          continue;
        }
        const seen = new Set<NodeId>([source]);
        for (const id of seen) {
          if (id === task.id) {
            diags.push(
              diag(
                'error',
                'CONTEXT_REF_INVALID',
                task.name + ' 与 ' + nodeMap.get(source)?.name + ' 互相等待，请修改引用或流程',
                { nodeId: task.id },
              ),
            );
            break;
          }
          for (const next of waits.get(id) ?? []) seen.add(next);
        }
      }
    }
  }

  if (startNode) {
    const { forwardOut } = computeForwardAdjacency(resolvedNodes, prelimEdges);
    const reachable = computeReachable(startNode.id, forwardOut);
    for (const n of resolvedNodes) {
      if (!reachable.has(n.id)) {
        diags.push(
          diag('warning', 'UNREACHABLE_NODE', `Node "${n.id}" is unreachable from start`, {
            nodeId: n.id,
          }),
        );
      }
    }
    if (!ends.some((e) => reachable.has(e.id))) {
      diags.push(diag('error', 'END_UNREACHABLE', 'No end node is reachable from start'));
    }

    const dom = computeDominators(startNode.id, resolvedNodes, prelimEdges);
    const { scopeKey } = computeForkScopes(startNode.id, resolvedNodes, prelimEdges);

    // Parallel blackboard write check
    const scopeWrites = new Map<string, { scope: string; nodeId: NodeId }[]>();
    for (const n of resolvedNodes) {
      for (const w of n.writes ?? []) {
        const list = scopeWrites.get(w.name) ?? [];
        list.push({ scope: scopeKey.get(n.id) ?? '', nodeId: n.id });
        scopeWrites.set(w.name, list);
      }
    }
    for (const [wName, writers] of scopeWrites.entries()) {
      for (let i = 0; i < writers.length; i++) {
        for (let j = i + 1; j < writers.length; j++) {
          const a = writers[i]!;
          const b = writers[j]!;
          if (a.scope !== b.scope) {
            const aFork = a.scope.split(':')[0];
            const bFork = b.scope.split(':')[0];
            if (aFork === bFork && aFork !== '') {
              diags.push(
                diag('error', 'BLACKBOARD_PARALLEL_WRITE', `Parallel branches both write "${wName}"`, {
                  nodeId: b.nodeId,
                }),
              );
            }
          }
        }
      }
    }

    // Check continueFrom dominance & concurrency
    const sessionOwners = new Map<NodeId, { nodeId: NodeId; scope: string }[]>();
    for (const n of resolvedNodes) {
      if (n.kind === 'task' && n.session?.firstRun && typeof n.session.firstRun === 'object') {
        const target = n.session.firstRun.continueFrom;
        const nDom = dom.get(n.id);
        if (!nDom?.has(target)) {
          diags.push(
            diag(
              'error',
              'SESSION_CONTINUE_NOT_DOMINATED',
              `continueFrom target "${target}" does not dominate node "${n.id}"`,
              { nodeId: n.id },
            ),
          );
        } else {
          const list = sessionOwners.get(target) ?? [];
          list.push({ nodeId: n.id, scope: scopeKey.get(n.id) ?? '' });
          sessionOwners.set(target, list);
        }
      }
    }
    for (const [, users] of sessionOwners.entries()) {
      for (let i = 0; i < users.length; i++) {
        for (let j = i + 1; j < users.length; j++) {
          const a = users[i]!;
          const b = users[j]!;
          const aDom = dom.get(a.nodeId);
          const bDom = dom.get(b.nodeId);
          if (!aDom?.has(b.nodeId) && !bDom?.has(a.nodeId)) {
            diags.push(
              diag(
                'error',
                'SESSION_CONCURRENT_CONTINUE',
                `Potentially concurrent nodes "${a.nodeId}" and "${b.nodeId}" resolve to the same session`,
                { nodeId: b.nodeId },
              ),
            );
          }
        }
      }
    }

    // Back-edge dominance, scope, and resetCandidates
    finalEdges = prelimEdges.map((edge) => {
      if (!edge.back) return edge;
      const fromDom = dom.get(edge.from);
      if (!fromDom?.has(edge.to)) {
        diags.push(
          diag(
            'error',
            'BACK_EDGE_NOT_DOMINATED',
            `Back-edge target "${edge.to}" must dominate source "${edge.from}"`,
            { edgeId: edge.id },
          ),
        );
      }
      const fromScope = scopeKey.get(edge.from) ?? '';
      const toScope = scopeKey.get(edge.to) ?? '';
      if (fromScope !== toScope) {
        diags.push(
          diag(
            'error',
            'BACK_EDGE_SCOPE',
            `Back-edge "${edge.from}" -> "${edge.to}" crosses fork scope boundaries`,
            { edgeId: edge.id },
          ),
        );
      }
      const resetCandidates = computeResetCandidates(
        edge.to,
        edge.from,
        resolvedNodes,
        prelimEdges,
        scopeKey,
      );
      return {
        ...edge,
        back: {
          ...edge.back,
          resetCandidates,
        },
      };
    });
  }

  if (diags.some((d) => d.severity === 'error')) {
    return err(diags);
  }

  return ok({
    irVersion: 1,
    profile,
    nodes: resolvedNodes.length > 0 ? resolvedNodes : finalNodes,
    edges: finalEdges,
    blackboard: doc.blackboard ?? { vars: [], files: [] },
    ...(doc.inputSchema !== undefined ? { inputSchema: doc.inputSchema } : {}),
  });
}

export function compile(
  source: FlowSource,
  profile: 'linear' | 'canvas' | 'lite' | 'blueprint',
  env: CompileEnv,
): Result<FlowIR, readonly Diagnostic[]> {
  if ('kind' in source && source.kind === 'linear') {
    return compileLinear(source, env);
  }
  if ('kind' in source && source.kind === 'document') {
    if (profile === 'linear') {
      return err([diag('error', 'PROFILE_MISMATCH', 'FlowDocument cannot be compiled as linear profile')]);
    }
    return compileDocument(source.document, profile, env);
  }
  if ('kind' in source && source.kind === 'template') {
    const tpl = env.templates?.[source.ref] as FlowDocument | undefined;
    if (!tpl) {
      return err([diag('error', 'FLOW_TEMPLATE_NOT_FOUND', `Flow template "${source.ref}" not found`)]);
    }
    return compileDocument(tpl, tpl.profile, env);
  }
  return err([diag('error', 'INVALID_SOURCE', 'Unsupported FlowSource')]);
}

export function validateCanvasSidecar(flow: FlowDocument, canvas: CanvasDocument): readonly Diagnostic[] {
  const diags: Diagnostic[] = [];
  if (canvas.flowId !== flow.id) {
    diags.push(
      diag(
        'warning',
        'FLOW_CANVAS_ORPHAN',
        `Canvas flowId "${canvas.flowId}" does not match flow "${flow.id}"`,
      ),
    );
  }
  const nodeSet = new Set(flow.nodes.map((n) => n.id));
  for (const nid of Object.keys(canvas.nodes)) {
    if (!nodeSet.has(nid)) {
      diags.push(
        diag('warning', 'CANVAS_DANGLING_REF', `Canvas references unknown node "${nid}"`, {
          nodeId: asNodeId(nid),
        }),
      );
    }
  }
  const stageSet = new Set((flow.stages ?? []).map((s) => s.id));
  for (const sid of Object.keys(canvas.stages ?? {})) {
    if (!stageSet.has(sid)) {
      diags.push(diag('warning', 'CANVAS_DANGLING_REF', `Canvas references unknown stage "${sid}"`));
    }
  }
  return diags;
}

/** Task-local documents cannot widen the workspace or introduce a new system operation. */
export function validateTaskFlow(doc: FlowDocument, env: CompileEnv): string | undefined {
  try {
    if (
      !doc?.id?.trim() ||
      !doc.name?.trim() ||
      ![1, 2].includes(doc.schemaVersion) ||
      !['canvas', 'lite', 'blueprint'].includes(doc.profile ?? 'lite') ||
      !Array.isArray(doc.nodes) ||
      !Array.isArray(doc.edges) ||
      doc.executionMode === 'target_direct'
    )
      return '临时流程需要有效的名称、版本、节点和连线，且须继承工作节点的执行模式';
    if (!doc.nodes.some((n) => n.kind === 'task')) return '临时流程缺少任务';
    for (const n of doc.nodes) {
      if (n.workspace || n.branchWorkspaces?.length || n.autoMount) return '临时流程不能切换工作区';
      if (n.kind !== 'task') continue;
      const e = n.executor;
      if (e?.kind === 'agent') {
        if (
          e.overrides ||
          !e.prompt?.template?.trim() ||
          ['studio-guide', '__assistant__'].includes(e.agentRef) ||
          env.agents[e.agentRef]?.status !== 'valid'
        )
          return '请使用可用业务智能体和非空提示词';
      } else if (
        e?.kind !== 'simulated' &&
        (e?.kind !== 'sys_op' ||
          !Object.values(env.templates ?? {}).some((t) =>
            (t as FlowDocument)?.nodes?.some(
              (node) => node.kind === 'task' && JSON.stringify(node.executor) === JSON.stringify(e),
            ),
          ))
      )
        return '仅能复用已有流程的系统操作';
    }
    const result = compile({ kind: 'document', document: doc }, doc.profile, env);
    return result.ok ? undefined : result.error.map((d) => d.message).join('；');
  } catch {
    return '临时流程格式错误，请检查节点和连线';
  }
}
