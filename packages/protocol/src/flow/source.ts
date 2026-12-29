import type { StageExecutionMode } from '../config/stage-contract.js';
import type { EdgeId, NodeId } from '../kernel/brand.js';
import type { JsonValue } from '../kernel/json.js';
import type { PlanNodeExecutionMode } from '../plan/state.js';
import type { ExecutorSpec, SessionSpec } from './ir.js';

export type LinearStep =
  | {
      readonly kind: 'task';
      readonly id?: NodeId;
      readonly name: string;
      readonly mode?: StageExecutionMode;
      readonly executor: ExecutorSpec;
      readonly onInterrupt?: 'fail' | 'resume' | 'rerun';
      readonly session?: SessionSpec;
      readonly workspace?: string;
      readonly autoMount?: boolean;
      readonly locks?: readonly string[];
    }
  | {
      readonly kind: 'gate';
      readonly id?: NodeId;
      readonly name: string;
      readonly form?: 'report' | 'diff' | 'both' | 'plain';
    };

export interface LinearSource {
  readonly kind: 'linear';
  readonly steps: readonly LinearStep[];
}

export type PinType =
  'string' | 'number' | 'boolean' | 'null' | 'json' | 'node_output' | 'file_ref' | 'blob_attachments';

export interface PinDecl {
  readonly name: string;
  readonly type: PinType;
  readonly optional?: boolean;
}

export interface StageDecl {
  readonly id: string;
  readonly name: string;
}

export interface InputFieldSchema {
  readonly type: 'string' | 'number' | 'boolean' | 'json' | 'blob_attachments';
  readonly required?: boolean;
  readonly default?: JsonValue;
}

export interface InputSchema {
  readonly fields: Readonly<Record<string, InputFieldSchema>>;
}

export interface BlackboardVarDecl {
  readonly name: string;
  readonly type: 'string' | 'number' | 'boolean' | 'json';
  readonly default?: JsonValue;
}

export interface BlackboardFileDecl {
  readonly name: string;
  readonly headSchema?: Readonly<Record<string, 'string' | 'number' | 'boolean'>>;
}

export interface BlackboardSchema {
  readonly vars: readonly BlackboardVarDecl[];
  readonly files: readonly BlackboardFileDecl[];
}

export interface DeliverySlot {
  readonly id: string;
  readonly name: string;
  readonly purpose?: string;
  readonly type: 'file' | 'text' | 'image' | 'json' | 'list';
  readonly file?: string;
  readonly many?: boolean;
  readonly required: 'always' | 'optional' | 'ui';
  readonly exposed?: boolean;
}
export interface DeliveryBinding {
  readonly name: string;
  readonly from: string;
  readonly slot: string;
  readonly type: DeliverySlot['type'];
  readonly many?: boolean;
  readonly optional?: boolean;
}
export interface FlowSourceNode {
  readonly takeInputs?: boolean;
  readonly deliverySlots?: readonly DeliverySlot[];
  readonly deliveryInputs?: readonly DeliveryBinding[];
  readonly id: string;
  readonly kind: 'start' | 'end' | 'task' | 'gate' | 'branch' | 'fork' | 'join';
  readonly name: string;
  readonly stageId?: string;
  readonly mode?: StageExecutionMode;
  readonly executor?: ExecutorSpec;
  readonly delivery?: boolean;
  readonly contextFrom?: readonly string[];
  readonly contextFromOptional?: readonly string[];
  readonly inputs?: Readonly<Record<string, string>>;
  readonly inPins?: readonly PinDecl[];
  readonly outPins?: readonly PinDecl[];
  readonly writes?: readonly { readonly name: string; readonly pinType?: PinType }[];
  readonly onInterrupt?: 'fail' | 'resume' | 'rerun';
  readonly session?: SessionSpec;
  readonly workspace?: string;
  readonly autoMount?: boolean;
  readonly locks?: readonly string[];
  readonly gate?: { readonly form: 'report' | 'diff' | 'both' | 'plain' };
  readonly condition?: string;
  readonly decision?: { readonly kind: 'human' } | { readonly kind: 'agent'; readonly source: string };
  readonly failFast?: boolean;
  readonly branchWorkspaces?: readonly string[];
}

export interface FlowSourceEdge {
  readonly id?: string;
  readonly from: string;
  readonly to: string;
  readonly exit?: string;
  readonly back?: {
    readonly kind: 'reject' | 'loop';
    readonly maxLoops?: number;
  };
  readonly data?: {
    readonly fromPin: string;
    readonly toPin: string;
  };
}

export interface RelaySettings {
  readonly includeOutput?: boolean;
  readonly includeMaterials?: boolean;
  readonly prompt: string;
  readonly asset?: boolean;
  readonly auto?: boolean;
}
export function validRelay(r: RelaySettings) {
  return (
    !!r &&
    typeof r.prompt === 'string' &&
    !!r.prompt.trim() &&
    [r.auto, r.asset, r.includeOutput, r.includeMaterials].every(
      (x) => x === undefined || typeof x === 'boolean',
    )
  );
}

export function flowRelays(flow?: Pick<FlowDocument, 'relays' | 'relay'>): readonly RelaySettings[] {
  return flow?.relays ?? (flow?.relay ? [flow.relay] : []);
}

export interface SubPlanItem {
  readonly references?: readonly { readonly from: string; readonly slot?: string }[];
  readonly takeInputs?: boolean;
  readonly publishOutput?: boolean;
  readonly id: string;
  readonly kind: 'work' | 'run' | 'join' | 'branch_fork' | 'branch_merge';
  readonly title: string;
  readonly goal?: string;
  readonly parents: readonly string[];
  readonly agentId?: string;
  readonly flowId?: string;
  readonly includeGate?: boolean;
  readonly relay?: RelaySettings;
  readonly relays?: readonly RelaySettings[];
}
export function validSubPlan(items: readonly SubPlanItem[]) {
  const seen = new Set<string>();
  const outputs = new Set<string>();
  return (
    Array.isArray(items) &&
    items.length > 0 &&
    items.every((item: SubPlanItem) => {
      if (
        !item ||
        typeof item.id !== 'string' ||
        !item.id.trim() ||
        seen.has(item.id) ||
        typeof item.title !== 'string' ||
        !item.title.trim() ||
        !['work', 'run', 'join', 'branch_fork', 'branch_merge'].includes(item.kind) ||
        !Array.isArray(item.parents) ||
        !item.parents.every((id) => seen.has(id)) ||
        (item.references !== undefined &&
          (!['run', 'work'].includes(item.kind) ||
            !Array.isArray(item.references) ||
            !item.references.every(
              (ref) =>
                ref &&
                outputs.has(ref.from) &&
                (ref.slot === undefined || (typeof ref.slot === 'string' && ref.slot.trim())),
            ) ||
            new Set(item.references.map((r) => JSON.stringify([r.from, r.slot]))).size !==
              item.references.length)) ||
        (['branch_merge', 'join'].includes(item.kind) ? !item.parents.length : item.parents.length > 1) ||
        [item.goal, item.flowId, item.agentId].some((s) => s !== undefined && typeof s !== 'string') ||
        (item.flowId && (item.agentId || item.kind !== 'work')) ||
        (item.includeGate !== undefined && typeof item.includeGate !== 'boolean') ||
        (item.relays !== undefined && (!Array.isArray(item.relays) || !item.relays.every(validRelay))) ||
        (item.relay !== undefined && !validRelay(item.relay))
      )
        return false;
      seen.add(item.id);
      if (item.kind === 'work' || item.kind === 'run') outputs.add(item.id);
      return true;
    })
  );
}
// Legacy documents keep their original bytes until the user explicitly saves the selected layer.
export function canvasDocument(doc: FlowDocument): FlowDocument {
  if (
    ![1, 2].includes(doc.schemaVersion ?? 1) ||
    !['canvas', 'lite', 'blueprint'].includes(doc.profile ?? 'lite')
  )
    throw Error('不支持的规划模板版本或格式：' + doc.id);
  if (doc.subPlan && (doc.nodes.length || doc.edges.length))
    throw Error('规划模板包含两套不兼容的拓扑：' + doc.id);
  if (doc.profile === 'canvas') return doc;
  if (
    doc.profile === 'lite' &&
    (doc.blackboard ||
      doc.nodes.some((n) => n.kind === 'branch') ||
      doc.edges.some((e) => e.back?.kind === 'loop'))
  )
    throw Error('旧文件包含不能等价转换的条件或循环：' + doc.id);
  return { ...doc, profile: 'canvas', ...(doc.profile === 'lite' ? { serialContext: true } : {}) };
}
export interface FlowDocument {
  /** Bind the nearest unambiguous serial predecessor when no input is selected. */
  readonly serialContext?: boolean;
  readonly relays?: readonly RelaySettings[];
  readonly subPlan?: readonly SubPlanItem[];
  readonly relay?: RelaySettings;
  readonly schemaVersion: number;
  readonly id: string;
  readonly name: string;
  readonly profile: 'canvas' | 'lite' | 'blueprint';
  readonly executionMode?: PlanNodeExecutionMode;
  readonly description?: string;
  readonly inputSchema?: InputSchema;
  readonly blackboard?: BlackboardSchema;
  readonly stages?: readonly StageDecl[];
  readonly nodes: readonly FlowSourceNode[];
  readonly edges: readonly FlowSourceEdge[];
}

export interface CanvasDocument {
  /** Optional editor presentation. Execution and legacy position readers use the existing document. */
  readonly display?: Omit<
    import('../plan/canvas-sidecar.js').PlanCanvasSidecarState,
    'materials' | 'viewport' | 'materialOverrides'
  >;
  readonly schemaVersion: number;
  readonly flowId: string;
  readonly viewport?: { readonly x: number; readonly y: number; readonly zoom: number };
  readonly nodes: Readonly<Record<string, { readonly x: number; readonly y: number }>>;
  readonly edges?: Readonly<Record<string, { readonly kind?: string; readonly points?: readonly number[] }>>;
  readonly stages?: Readonly<
    Record<
      string,
      {
        readonly x: number;
        readonly y: number;
        readonly w: number;
        readonly h: number;
        readonly color?: string;
      }
    >
  >;
}

export type FlowSource =
  | LinearSource
  | { readonly kind: 'document'; readonly document: FlowDocument }
  | { readonly kind: 'template'; readonly ref: string; readonly version?: string };

export type PlanSource =
  | { readonly kind: 'linear' }
  | { readonly kind: 'inline'; readonly profile: 'linear' | 'canvas' | 'lite' | 'blueprint' }
  | {
      readonly kind: 'template';
      readonly flowId: string;
      readonly version: string;
      readonly profile: 'canvas' | 'lite' | 'blueprint';
    };

export type { EdgeId, NodeId };
