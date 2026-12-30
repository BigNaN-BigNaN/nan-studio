import { serializeDynamicPromptRef } from '../config/prompt-format.js';
import type {
  AgentConfig,
  ArtifactTransferRef,
  AssetsRef,
  ExternalCliEngineId,
  FlowDocument,
  JsonValue,
  ModelConfig,
  PermissionMode,
  RunId,
  WorkId,
} from '../index.js';

export interface WishRole {
  /** Empty for a role defined in this wish, otherwise an agent or flow asset ID. */
  ref: string;
  engine?: ExternalCliEngineId;
  assets?: Pick<AssetsRef, 'rules' | 'skills' | 'mcp'>;
  permission?: PermissionMode;
  model?: string;
  modelConfig?: ModelConfig;
}
export interface WishResource extends WishRole {
  id: string;
  kind: 'chat' | 'flow';
  name: string;
  usage: string;
}
export interface WishDefinition {
  name: string;
  description?: string;
  version?: number;
  captain: WishRole;
  playbook: string;
  requirements: string;
  playbookRef?: string;
  requirementsRef?: string;
  resources: WishResource[];
  maxRounds: number;
  maxMinutes: number;
  watchdogMinutes: number;
  research?: boolean;
}
/** Legacy single-asset fields take precedence until the text is edited. */
export function wishInstruction(d: WishDefinition, key: 'playbook' | 'requirements') {
  const ref = d[key === 'playbook' ? 'playbookRef' : 'requirementsRef'];
  return ref ? serializeDynamicPromptRef(ref) : d[key];
}

export const WISH_COUNT_LIMIT = 1_000_000;
export function isWishCount(n: unknown) {
  return Number.isSafeInteger(n) && Number(n) > 0 && Number(n) <= WISH_COUNT_LIMIT;
}

export interface WishTemplate {
  etag?: string;
  id: string;
  layer: 'builtin' | 'global' | 'workspace';
  definition: WishDefinition;
}
export function newWish(agent: string): WishDefinition {
  return {
    name: '自定义许愿',
    captain: { ref: agent, permission: 'auto' },
    playbook: '先建立基线，再根据反馈调整策略，验证成果后收口。',
    requirements: '',
    resources: agent
      ? [
          {
            id: 'r1',
            kind: 'chat',
            ref: agent,
            name: '执行员',
            usage: '按队长指令执行，报告结果和验证依据。',
          },
        ]
      : [],
    maxRounds: 20,
    maxMinutes: 60,
    watchdogMinutes: 8,
  };
}
export function inlineWish(engine: ExternalCliEngineId): WishDefinition {
  return {
    ...newWish(''),
    captain: { ref: '', engine, permission: 'auto' },
    resources: [{ id: 'r1', kind: 'chat', name: '执行员', ref: '', engine, permission: 'auto', usage: '' }],
  };
}

export const researchFiles = [
  '01-调研报告.md',
  '02-方案对比.md',
  '03-推荐实施方案.md',
  '04-参考资料与来源.md',
];
export function researchWish(agent: string, engine: ExternalCliEngineId = 'codex'): WishDefinition {
  return {
    ...(agent ? newWish(agent) : inlineWish(engine)),
    name: '深度方案调研',
    description: '多路联网查证、对比路线、独立反审，形成可追溯的实施建议。',
    version: 1,
    research: true,
    playbook:
      '担任调研负责人。先派资料调研员验证实际联网检索能力并提交访问证据，无法联网须如实说明并宣告未达成。拆解问题，分派独立调研与交叉验证，至少安排一次反方审查，追查证据缺口。委托队员整合、写入各自交付目录，核验四份文件后收口。不得虚构链接、数据、案例或为了凑数杜撰方案。',
    requirements:
      researchFiles
        .map(
          (file, i) =>
            file +
            ' — ' +
            [
              '正文不少于 3000 字，含背景、现状、核心问题、发现、结论，区分事实、推断、待验证信息。',
              'Markdown 表格，首列为方案名，至少 3 个方案数据行、6 个维度列。',
              '给出推荐理由、成本与验证、退出条件。分条列出至少 3 个实施阶段和 3 项风险及缓解措施，分别标注阶段 1、阶段 2、阶段 3、风险 1、风险 2、风险 3。',
              '至少 10 条有效来源，其中 5 条为一手资料，每条一行，给出标题、完整网址、访问日期及支持观点，一手资料行标注「一手」。',
            ][i],
        )
        .join('\n') + '\n四份 Markdown 文档，重要观点逐条引用，证据不足不得宣布达成。',
    resources: [
      ['资料调研员', '联网搜索原始资料，核对出处及日期，提供可复查的链接。'],
      ['方案分析员', '统一维度评估成本、可行性和风险，整理交付文档。'],
      ['反方审查员', '独立质疑结论、核查引用、寻找反例，报告缺口。'],
    ].map(([name, usage], i) => ({
      kind: 'chat',
      ref: agent,
      ...(!agent ? { engine, permission: 'auto' as const } : {}),
      id: 'r' + (i + 1),
      name: name!,
      usage: usage!,
    })),
  };
}
export type WishPhase =
  | 'thinking'
  | 'waiting'
  | 'pausing'
  | 'paused'
  | 'exhausted'
  | 'unachieved'
  | 'achieved'
  | 'failed'
  | 'stopped';
export const wishPhaseText: Record<WishPhase, string> = {
  thinking: '队长决策中',
  waiting: '等待反馈',
  pausing: '暂停中',
  paused: '已暂停',
  exhausted: '预算耗尽',
  unachieved: '未达成',
  achieved: '已达成',
  failed: '失败',
  stopped: '已停止',
};
export interface WishControl {
  action: 'pause' | 'resume' | 'extend' | 'stop';
  rounds?: number;
  minutes?: number;
  advice?: string;
}
export interface WishTask {
  key: string;
  resource: string;
  label: string;
  turn: number;
  runId?: RunId;
  workId?: WorkId;
  status: 'queued' | 'running' | 'blocked' | 'completed' | 'failed' | 'cancelled';
  instruction: string;
  input?: Record<string, JsonValue>;
  summary?: string;
  gate?: { id: string; attempt: number; kind: string; seq: number };
  files?: readonly ArtifactTransferRef[];
  tokens?: number;
  partial?: boolean;
  due: number;
}
export interface WishAction {
  type:
    | 'dispatch_chat'
    | 'dispatch_flow'
    | 'cancel_task'
    | 'resolve_work'
    | 'schedule_check'
    | 'wait'
    | 'finish';
  resource?: string;
  mode?: 'new' | 'continue';
  key?: string;
  label?: string;
  instruction?: string;
  input?: Record<string, JsonValue>;
  gateId?: string;
  attempt?: number;
  decision?: 'approve' | 'reject' | 'reply' | 'signoff';
  branch?: boolean;
  target?: string;
  afterSeconds?: number;
  outcome?: 'achieved' | 'unachieved';
  deliverables?: string[];
}
export interface WishRound {
  at: number;
  round: number;
  turn: number;
  reason: string;
  summary: string;
  actions: WishAction[];
}
export interface WishFrozen {
  /** Reusable draft with live prompt references. Execution only reads definition. */
  source?: WishDefinition;
  compileAgents: Record<string, import('../flow/ir.js').CompileAgentInfo>;
  agents: Record<string, AgentConfig>;
  flows: Record<string, FlowDocument>;
  definition: WishDefinition;
}
export interface WishState {
  rev: number;
  phase: WishPhase;
  rounds: number;
  limit: number;
  budgetMs: number;
  usedMs: number;
  since: number | null;
  pausedAt?: number;
  captain: RunId;
  turn: number;
  retries: number;
  reason: string;
  queue: string[];
  timeline: WishRound[];
  tasks: WishTask[];
  notes: { at: number; text: string }[];
  summary: string;
  files: ArtifactTransferRef[];
  alarm?: number | null;
  all?: string[];
  pending?: WishAction[];
  captainTokens?: number;
  partial?: boolean;
  context: string;
}
export function wishElapsed(w: WishState, now: number) {
  return w.usedMs + (w.since === null ? 0 : Math.max(0, now - w.since));
}
export function wishTaskId(t: WishTask) {
  return t.key + '#' + t.turn;
}
export function wishArtifacts(w: WishState) {
  return w.tasks.flatMap((t) =>
    (t.files ?? []).map((file, i) => ({ id: wishTaskId(t) + ':' + (i + 1), file })),
  );
}
