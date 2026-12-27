import type { AgentId, WorkspaceId } from '../kernel/brand.js';
import type { CanvasIsolation, LandingMode } from '../workspace/config.js';
import type { AssistMode, ConfigDiagnostic, ConfigLayer } from './types.js';

export type LockPolicy = 'none' | 'advisory' | 'strict';
export type GatePolicy = 'required' | 'optional' | 'none';
export type AssistantInteractionMode = 'chat' | 'plan';

export type FacetValue = string | boolean | number | null;

export type KnownFacetKey =
  | 'interactionMode'
  | 'scope'
  | 'workType'
  | 'isolation'
  | 'lockPolicy'
  | 'hasRequiredLocks'
  | 'landingMode'
  | 'gatePolicy'
  | 'branchAssist'
  | 'joinAssist'
  | 'topologyEditAssist'
  | 'manualDrag'
  | 'autoConfirmDrafts'
  | 'autoMergeToParentBranch'
  | 'leaseMounted'
  | 'engineId'
  | 'hasBrief'
  | 'hasTimeline'
  | 'hasDraftNodes'
  | 'hasWaitNodes';

export type FacetKey = KnownFacetKey | (string & {});

export interface RecoveryPolicy {
  readonly mode: 'manual' | 'assisted' | 'automatic';
  readonly scope: 'node' | 'join_first';
  readonly maxAttempts: number;
}
export const DEFAULT_RECOVERY_POLICY: RecoveryPolicy = {
  mode: 'manual',
  scope: 'join_first',
  maxAttempts: 3,
};
export function isRecoveryPolicy(value: unknown): value is RecoveryPolicy {
  if (!value || typeof value !== 'object') return false;
  const { mode, scope, maxAttempts } = value as Partial<RecoveryPolicy>;
  return (
    (mode === 'manual' || mode === 'assisted' || mode === 'automatic') &&
    (scope === 'node' || scope === 'join_first') &&
    typeof maxAttempts === 'number' &&
    Number.isInteger(maxAttempts) &&
    maxAttempts >= 1 &&
    maxAttempts <= 10
  );
}
export interface WorkExecutionSettings {
  readonly maxConcurrentWorks?: number;
  readonly maxRelayRounds?: number;
  readonly recovery?: RecoveryPolicy;
  readonly isolation: CanvasIsolation;
  readonly lockPolicy: LockPolicy;
  readonly requiredLocks: readonly string[];
  readonly landingMode: LandingMode;
  readonly gatePolicy: GatePolicy;
  readonly branchAssist: AssistMode;
  readonly joinAssist: AssistMode;
  readonly topologyEditAssist?: AssistMode;
  readonly manualDrag?: boolean;
  readonly autoConfirmDrafts: boolean;
  readonly autoMergeToParentBranch?: boolean;
  readonly extraFacets?: Readonly<Record<string, FacetValue>>;
}

export const DEFAULT_WORK_EXECUTION_SETTINGS: WorkExecutionSettings = {
  recovery: DEFAULT_RECOVERY_POLICY,
  isolation: 'parallel',
  lockPolicy: 'advisory',
  requiredLocks: [],
  landingMode: 'merge_local',
  gatePolicy: 'required',
  branchAssist: 'propose',
  joinAssist: 'propose',
  topologyEditAssist: 'off',
  manualDrag: false,
  autoConfirmDrafts: false,
  autoMergeToParentBranch: true,
};

export interface WorkTypeConfig {
  readonly schemaVersion: number;
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly layer: ConfigLayer;
  readonly defaultSettings: WorkExecutionSettings;
  readonly defaultAgentId?: AgentId;
  readonly promptAssets?: readonly string[];
  readonly tags?: readonly string[];
}

export interface WorkTypeCatalogEntry {
  readonly id: string;
  readonly status: 'valid' | 'invalid';
  readonly layer: ConfigLayer;
  readonly etag: string;
  readonly config?: WorkTypeConfig;
  readonly rawJson?: string;
  readonly diagnostics: readonly ConfigDiagnostic[];
}

export interface FacetSnapshot {
  readonly facets: Readonly<Partial<Record<FacetKey, FacetValue>>>;
  readonly slots: Readonly<Record<string, string>>;
}

export interface PromptWhen {
  readonly facets?: Readonly<Partial<Record<FacetKey, readonly FacetValue[]>>>;
  readonly hasSlots?: readonly string[];
}

export type PromptContributionNode =
  | {
      readonly id: string;
      readonly kind: 'group';
      readonly title: string;
      readonly enabled?: boolean;
      readonly autoHeading?: boolean;
      readonly headingLevel?: 1 | 2 | 3 | 4;
      readonly when?: PromptWhen;
      readonly children: readonly PromptContributionNode[];
    }
  | {
      readonly id: string;
      readonly kind: 'persona';
      readonly title: string;
      readonly enabled?: boolean;
      readonly autoHeading?: boolean;
      readonly headingLevel?: 1 | 2 | 3 | 4;
      readonly when?: PromptWhen;
    }
  | {
      readonly id: string;
      readonly kind: 'asset';
      readonly title: string;
      readonly assetKey: string;
      readonly enabled?: boolean;
      readonly autoHeading?: boolean;
      readonly headingLevel?: 1 | 2 | 3 | 4;
      readonly when?: PromptWhen;
    }
  | {
      readonly id: string;
      readonly kind: 'slot';
      readonly title: string;
      readonly slotKey: string;
      readonly prefix?: string;
      readonly enabled?: boolean;
      readonly autoHeading?: boolean;
      readonly headingLevel?: 1 | 2 | 3 | 4;
      readonly when?: PromptWhen;
    }
  | {
      readonly id: string;
      readonly kind: 'inline';
      readonly title: string;
      readonly text: string;
      readonly enabled?: boolean;
      readonly autoHeading?: boolean;
      readonly headingLevel?: 1 | 2 | 3 | 4;
      readonly when?: PromptWhen;
    };

export interface AssistantPromptTreeConfig {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly baseBuiltinVersion: number;
  /** Defaults known at save time, including deliberately removed blocks. */
  readonly baseBuiltinIds?: readonly string[];
  readonly nodes: readonly PromptContributionNode[];
  readonly updatedAtMs?: number;
}

export interface PromptTreeCatalogEntry {
  readonly id: string;
  readonly status: 'valid' | 'invalid';
  readonly layer: ConfigLayer;
  readonly overridesLayers?: readonly ConfigLayer[];
  readonly etag: string;
  readonly config?: AssistantPromptTreeConfig;
  readonly rawJson?: string;
  readonly diagnostics: readonly ConfigDiagnostic[];
}

export interface PromptPreviewSection {
  readonly nodeId: string;
  readonly title: string;
  readonly kind: PromptContributionNode['kind'];
  readonly groupTitle?: string;
  readonly layer?: ConfigLayer;
  readonly assetKey?: string;
  readonly chars: number;
  readonly text: string;
}

export interface PromptHealthWarning {
  readonly code:
    | 'missing_asset'
    | 'missing_persona'
    | 'missing_planning_prompt'
    | 'missing_roster'
    | 'broken_prompt_ref';
  readonly nodeId?: string;
  readonly message: string;
}

export interface BuiltinPromptNodeDiffItem {
  readonly node: PromptContributionNode;
  readonly parentId: string | null;
  readonly parentTitle: string;
}

export const ASSISTANT_SLOT_META: readonly {
  readonly key: string;
  readonly label: string;
  readonly description: string;
  readonly defaultPrefix?: string;
}[] = [
  {
    key: 'planContext',
    label: '规划图与节点状态',
    description: '当前 Plan 摘要、一行执行策略及已有节点（或当前独立子节点上下文）',
    defaultPrefix: '## 当前规划图（Plan）状态',
  },
  {
    key: 'workspaceContext',
    label: '工作区与配置环境',
    description: '当前目标工作区路径、.ns 配置目录、全局配置目录与平台 API 环境变量说明',
    defaultPrefix: '## 当前工作区与配置环境',
  },
  {
    key: 'roster',
    label: '环境名册',
    description: '当前环境已有智能体、Prompt 资产、子规划与可用引擎/模型假名清单',
    defaultPrefix: '## 当前环境名册（智能体 / 提示词资产 / 子规划 / 引擎）',
  },
  {
    key: 'anchorNode',
    label: '锚定规划节点',
    description: '用户在规划图上锚定的父节点上下文（anchorNode）',
    defaultPrefix: '## 锚定规划上下文',
  },
  {
    key: 'planBrief',
    label: '工作摘要（Brief）',
    description: '当前工作规划图的标题、目标与约束条件',
    defaultPrefix: '## 当前工作摘要（Brief）',
  },
  {
    key: 'requiredLocks',
    label: '显式声明的资源锁',
    description: '需要协调保护的资源锁列表（requiredLocks）',
    defaultPrefix: '## 显式声明的资源锁',
  },
  {
    key: 'topologySummary',
    label: '规划图当前节点',
    description: '当前工作规划图已有分支、状态与草稿节点列表',
    defaultPrefix: '## 规划图当前节点状态',
  },
];

export interface PromptTraceItem {
  readonly id: string;
  readonly title: string;
  readonly kind: PromptContributionNode['kind'];
  readonly status: 'hit' | 'skip';
  readonly reason?: string;
  readonly layer?: ConfigLayer;
  readonly assetKey?: string;
  readonly chars: number;
}

export interface AssistantPromptPreview {
  readonly planId?: string;
  readonly workTypeId: string;
  readonly snapshot: FacetSnapshot;
  readonly systemPrompt: string;
  readonly totalChars: number;
  readonly estimatedTokens?: number;
  readonly trace: readonly PromptTraceItem[];
  readonly sections?: readonly PromptPreviewSection[];
  readonly warnings?: readonly PromptHealthWarning[];
}

export interface AssistantPromptPreviewRequest {
  readonly interactionMode?: AssistantInteractionMode;
  readonly planId?: string;
  readonly anchorNodeId?: string;
  readonly workspaceId?: WorkspaceId;
  readonly workTypeId?: string;
  readonly settings?: Partial<WorkExecutionSettings>;
  readonly prompt?: string;
  readonly treeOverride?: readonly PromptContributionNode[];
  readonly simulateLeaseMounted?: boolean;
}
