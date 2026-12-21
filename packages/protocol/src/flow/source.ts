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

export interface FlowSourceNode {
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

export interface FlowDocument {
  readonly schemaVersion: number;
  readonly id: string;
  readonly name: string;
  readonly profile: 'lite' | 'blueprint';
  readonly executionMode?: PlanNodeExecutionMode;
  readonly description?: string;
  readonly inputSchema?: InputSchema;
  readonly blackboard?: BlackboardSchema;
  readonly stages?: readonly StageDecl[];
  readonly nodes: readonly FlowSourceNode[];
  readonly edges: readonly FlowSourceEdge[];
}

export interface CanvasDocument {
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
  | { readonly kind: 'inline'; readonly profile: 'linear' | 'lite' | 'blueprint' }
  | {
      readonly kind: 'template';
      readonly flowId: string;
      readonly version: string;
      readonly profile: 'lite' | 'blueprint';
    };

export type { EdgeId, NodeId };
