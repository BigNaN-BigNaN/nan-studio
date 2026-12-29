import type { StageExecutionMode } from '../config/stage-contract.js';
import type { AgentRef, EdgeId, NodeId, WorkspaceId } from '../kernel/brand.js';
import type { JsonValue } from '../kernel/json.js';
import type { EngineCapabilities, EngineId, PermissionPolicy } from '../run/state.js';
import type { BlackboardSchema, InputSchema, PinDecl } from './source.js';

export type NodeKind = 'start' | 'end' | 'task' | 'gate' | 'branch' | 'fork' | 'join';

export type BindingRef = string;

export type ExprAst =
  | { readonly lit: string | number | boolean | null }
  | { readonly ref: BindingRef }
  | { readonly op: 'not'; readonly arg: ExprAst }
  | { readonly op: 'and' | 'or'; readonly args: readonly ExprAst[] }
  | {
      readonly op: 'eq' | 'ne' | 'lt' | 'le' | 'gt' | 'ge';
      readonly left: ExprAst;
      readonly right: ExprAst;
    }
  | { readonly op: 'in'; readonly item: ExprAst; readonly list: readonly ExprAst[] }
  | { readonly op: 'contains'; readonly haystack: ExprAst; readonly needle: ExprAst }
  | { readonly op: 'exists'; readonly ref: BindingRef };

export interface AgentOverrides {
  readonly modelConfig?: import('../config/model.js').ModelConfig;
  readonly model?: string;
  readonly permission?: PermissionPolicy;
  readonly timeouts?: { readonly idleSec?: number; readonly hardSec?: number | null };
}

export interface PromptSpec {
  readonly template: string;
}

export type ExecutorSpec =
  | { readonly kind: 'simulated' }
  | {
      readonly kind: 'agent';
      readonly agentRef: AgentRef;
      readonly prompt: PromptSpec;
      readonly overrides?: AgentOverrides;
    }
  | {
      readonly kind: 'sys_op';
      readonly op: string;
      readonly args: Readonly<Record<string, BindingRef | JsonValue>>;
    };

export interface SessionSpec {
  readonly firstRun?: 'new' | 'continue_agent' | { readonly continueFrom: NodeId };
  readonly onRestart?: 'continue' | 'new';
}

export interface WriteDecl {
  readonly name: string;
  readonly pinType?: string;
}

export function requiredFlowSources(node: FlowNode): readonly NodeId[] {
  const sources = new Set<NodeId>();
  for (const expr of Object.values(node.inputs ?? {})) {
    const from = /^nodes\.(.+)\.output$/.exec(expr.trim())?.[1];
    if (from) sources.add(from as NodeId);
  }
  for (const ref of node.deliveryInputs ?? []) if (!ref.optional) sources.add(ref.from as NodeId);
  return [...sources];
}
export interface FlowNode {
  readonly takeInputs?: boolean;
  readonly deliverySlots?: readonly import('./source.js').DeliverySlot[];
  readonly deliveryInputs?: readonly import('./source.js').DeliveryBinding[];
  readonly id: NodeId;
  readonly kind: NodeKind;
  readonly name: string;
  readonly stageId?: string;
  readonly mode?: StageExecutionMode;
  readonly executor?: ExecutorSpec;
  readonly delivery?: boolean;
  readonly inputs?: Readonly<Record<string, BindingRef>>;
  readonly inPins?: readonly PinDecl[];
  readonly outPins?: readonly PinDecl[];
  readonly writes?: readonly WriteDecl[];
  readonly onInterrupt?: 'fail' | 'resume' | 'rerun';
  readonly session?: SessionSpec;
  readonly workspace?: WorkspaceId;
  readonly autoMount?: boolean;
  readonly locks?: readonly string[];
  readonly gate?: { readonly form: 'report' | 'diff' | 'both' | 'plain' };
  readonly condition?: ExprAst;
  readonly decision?: NonNullable<import('./source.js').FlowSourceNode['decision']>;
  readonly failFast?: boolean;
  readonly branchWorkspaces?: readonly WorkspaceId[];
}

export interface BackEdge {
  readonly kind: 'reject' | 'loop';
  readonly maxLoops?: number;
  readonly resetCandidates: readonly NodeId[];
}

export interface FlowEdge {
  readonly id: EdgeId;
  readonly from: NodeId;
  readonly to: NodeId;
  readonly exit?: string;
  readonly back?: BackEdge;
}

export interface FlowIR {
  readonly irVersion: number;
  readonly profile: 'linear' | 'canvas' | 'lite' | 'blueprint';
  readonly nodes: readonly FlowNode[];
  readonly edges: readonly FlowEdge[];
  readonly blackboard: BlackboardSchema;
  readonly inputSchema?: InputSchema;
}

export interface Diagnostic {
  readonly severity: 'error' | 'warning';
  readonly code: string;
  readonly message: string;
  readonly at?: {
    readonly nodeId?: NodeId;
    readonly edgeId?: EdgeId;
    readonly pin?: string;
  };
}

export interface CompileAgentInfo {
  readonly id: AgentRef;
  readonly status: 'valid' | 'invalid';
  readonly engine?: EngineId;
  readonly model?: string;
  readonly permission?: PermissionPolicy;
  readonly capabilities?: EngineCapabilities;
  readonly requiredLocks?: readonly string[];
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

export interface CompileWorkspaceInfo {
  readonly id: WorkspaceId;
  readonly resourceLockPatterns?: readonly { readonly id: string; readonly patterns: readonly string[] }[];
}

export interface CompileEnv {
  readonly configGeneration: number;
  readonly defaultWorkspaceId?: WorkspaceId;
  readonly agents: Readonly<Record<string, CompileAgentInfo>>;
  readonly workspaces: Readonly<Record<string, CompileWorkspaceInfo>>;
  readonly modelAliases?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly allowedSysOps?: readonly string[];
  readonly templates?: Readonly<Record<string, unknown>>;
}
