export type NativeJsonPrimitive = string | number | boolean | null;
export type NativeJsonValue =
  NativeJsonPrimitive | readonly NativeJsonValue[] | { readonly [key: string]: NativeJsonValue };
export type NativeJsonObject = { readonly [key: string]: NativeJsonValue };

export type NativePermissionMode = 'read_only' | 'auto' | 'ask';
export type NativeToolCategory = 'look' | 'edit' | 'shell' | 'todo' | 'other';

export interface NativeEngineCapabilities {
  readonly resume: boolean;
  readonly permissionModes: readonly NativePermissionMode[];
  readonly toolFilter: 'fine' | 'coarse' | 'none';
  readonly systemPrompt: 'native' | 'fold_into_prompt';
  readonly images: 'native' | 'via_file' | 'none';
  readonly mcp: 'native' | 'via_assets_sync';
}

export const NATIVE_ENGINE_CAPABILITIES: NativeEngineCapabilities = {
  resume: true,
  permissionModes: ['read_only', 'auto', 'ask'],
  toolFilter: 'fine',
  systemPrompt: 'native',
  images: 'native',
  mcp: 'native',
};

export type NativeProviderProtocol = 'openai_compatible' | 'anthropic_compatible';

export interface NativeProviderConfig {
  readonly id: string;
  readonly protocol: NativeProviderProtocol;
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly model: string;
}

export interface NativeSkillDeclaration {
  readonly id: string;
  readonly description: string;
}

export interface NativeMcpDeclaration {
  readonly id: string;
  readonly transport: NativeJsonValue;
  readonly env?: Readonly<Record<string, string>>;
}

export interface NativeToolSurface {
  readonly skills: readonly NativeSkillDeclaration[];
  readonly mcp: readonly NativeMcpDeclaration[];
}

export interface NativePermissionRule {
  readonly match: {
    readonly category?: NativeToolCategory;
    readonly tool?: string;
  };
  readonly action: 'allow' | 'deny' | 'ask';
}

export interface NativePermissionPolicy {
  readonly mode: NativePermissionMode;
  readonly rules?: readonly NativePermissionRule[];
}

export interface NativeBlobRef {
  readonly sha256: string;
  readonly size: number;
  readonly mime: string;
}

export interface NativeAttachment {
  readonly blob: NativeBlobRef;
  readonly name?: string;
  readonly dataBase64?: string;
  readonly path?: string;
}

export type NativeTurnSession =
  { readonly mode: 'new' } | { readonly mode: 'resume'; readonly sessionId: string };

export interface NativeTurnTimeouts {
  readonly idleMs: number;
  readonly hardMs: number | null;
}

export interface NativeTurnRequest {
  readonly runId: string;
  readonly turnId: string;
  readonly cwd: string;
  readonly model: string;
  readonly input: string;
  readonly systemPrompt?: string;
  readonly images?: readonly NativeAttachment[];
  readonly session: NativeTurnSession;
  readonly permission: NativePermissionPolicy;
  readonly timeouts: NativeTurnTimeouts;
  readonly provider?: NativeProviderConfig;
  readonly toolSurface?: NativeToolSurface;
  readonly injectedEnv?: Readonly<Record<string, string>>;
}

export type NativeStreamKind = 'text' | 'reasoning' | 'log' | 'tool';

export interface NativeStreamSink {
  write(kind: NativeStreamKind, data: string): void;
}

export interface NativePermissionRequest {
  readonly requestId: string;
  readonly tool: string;
  readonly category: NativeToolCategory;
  readonly summary: string;
}

export type NativePermissionDecision = 'allow' | 'deny';

export interface NativeTurnHooks {
  onSession?(sessionId: string): void;
  requestPermission?(req: NativePermissionRequest): Promise<NativePermissionDecision>;
}

export type NativePart =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'reasoning'; readonly text: string }
  | {
      readonly kind: 'tool';
      readonly id: string;
      readonly name: string;
      readonly category: NativeToolCategory;
      readonly input?: string;
      readonly output?: string;
      readonly status: 'ok' | 'error' | 'unknown';
    }
  | { readonly kind: 'log'; readonly stream: 'stderr'; readonly text: string };

export interface NativeTranscript {
  readonly turnId: string;
  readonly parts: readonly NativePart[];
}

export interface NativeTokenUsage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly totalTokens?: number;
}

export type NativeErrorCode =
  | 'ENGINE_IDLE_TIMEOUT'
  | 'ENGINE_HARD_TIMEOUT'
  | 'ENGINE_NOT_FOUND'
  | 'ENGINE_SPAWN_FAILED'
  | 'ENGINE_EXIT_NONZERO'
  | 'IMAGES_UNSUPPORTED'
  | 'RUNNER_CRASHED'
  | 'NODE_EXECUTION_FAILED'
  | 'INTERNAL_ERROR';

export interface NativeError {
  readonly code: NativeErrorCode;
  readonly message: string;
  readonly details?: NativeJsonValue;
}

export type NativeTurnOutcome =
  | {
      readonly kind: 'completed';
      readonly finalText: string;
      readonly sessionId?: string;
      readonly usage?: NativeTokenUsage;
      readonly transcript: NativeTranscript;
    }
  | {
      readonly kind: 'failed';
      readonly error: NativeError;
      readonly transcript?: NativeTranscript;
    }
  | {
      readonly kind: 'aborted';
    };

export interface NativeLoopDriver {
  readonly id: 'native';
  readonly capabilities: NativeEngineCapabilities;
  runTurn(
    req: NativeTurnRequest,
    signal: AbortSignal,
    sink: NativeStreamSink,
    hooks: NativeTurnHooks,
  ): Promise<NativeTurnOutcome>;
}
