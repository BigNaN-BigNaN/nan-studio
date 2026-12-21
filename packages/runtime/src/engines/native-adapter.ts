import type { EngineDriver, StreamSink, TurnHooks, TurnOutcome, TurnRequest } from '@nan-studio/engine';
import {
  AnthropicCompatibleProvider,
  createNativeLoopDriver,
  NATIVE_ENGINE_CAPABILITIES,
  type NativeLoopDriver,
  type NativeTurnRequest,
  OpenAICompatibleProvider,
  type ProviderClient,
} from '@nan-studio/native-loop';
import type {
  EngineStatus,
  ProviderProfile,
  SettingsConfig,
  StudioErrorCode,
  TokenUsage,
} from '@nan-studio/protocol';
import { makeError } from '@nan-studio/protocol';
import type { ConfigSnapshot } from '../config/loader.js';
import { resolveAssetsForAgent } from '../config/loader.js';

function resolveEnvVarPlaceholder(raw?: string): {
  readonly value?: string;
  readonly envVarName?: string;
} {
  if (!raw) return {};
  const trimmed = raw.trim();
  const m = /^\$\{env:([^}]+)\}$/.exec(trimmed);
  if (m?.[1]) {
    const val = process.env[m[1]];
    return { ...(val !== undefined ? { value: val } : {}), envVarName: m[1] };
  }
  if (/^[A-Z][A-Z0-9_]{2,}$/.test(trimmed)) {
    const val = process.env[trimmed];
    return { ...(val !== undefined ? { value: val } : {}), envVarName: trimmed };
  }
  return { value: trimmed };
}

function buildProviderFromProfile(profile: ProviderProfile, apiKey?: string): ProviderClient {
  if (profile.protocol === 'anthropic_compatible') {
    return new AnthropicCompatibleProvider({
      baseUrl: profile.baseUrl,
      ...(apiKey ? { apiKey } : {}),
    });
  }
  return new OpenAICompatibleProvider({
    baseUrl: profile.baseUrl,
    ...(apiKey ? { apiKey } : {}),
  });
}

export class NativeDriverAdapter implements EngineDriver {
  readonly id = 'native' as const;
  private readonly driverCache = new Map<string, NativeLoopDriver>();
  private fakeDriver: NativeLoopDriver | null = null;

  constructor(
    private readonly getSnapshot: () => ConfigSnapshot,
    private readonly fakeProvider?: ProviderClient,
  ) {
    if (fakeProvider) {
      this.fakeDriver = createNativeLoopDriver({ provider: fakeProvider });
    }
  }

  private getOrCreateDriver(profile: ProviderProfile, apiKey?: string): NativeLoopDriver {
    const cacheKey = `${profile.id}|${profile.protocol}|${profile.baseUrl}|${apiKey ?? ''}`;
    let driver = this.driverCache.get(cacheKey);
    if (!driver) {
      driver = createNativeLoopDriver({ provider: buildProviderFromProfile(profile, apiKey) });
      this.driverCache.set(cacheKey, driver);
    }
    return driver;
  }

  probeSync(): EngineStatus {
    const settings: SettingsConfig = this.getSnapshot().settings;
    const providers = Object.values(settings.providers ?? {});
    const models = providers.flatMap((p) => p.models);
    const modelOptions = models.map((id) => ({ id, label: id }));

    if (this.fakeProvider) {
      return {
        id: 'native',
        available: true,
        models,
        modelOptions,
        ...(models[0] ? { defaultModel: models[0] } : {}),
        capabilities: NATIVE_ENGINE_CAPABILITIES,
        auth: {
          status: 'authenticated',
          detail: '已挂载测试模型提供器',
        },
      };
    }

    if (providers.length === 0) {
      return {
        id: 'native',
        available: false,
        models: [],
        modelOptions: [],
        capabilities: NATIVE_ENGINE_CAPABILITIES,
        reason: '未在 settings.json 中配置 native 模型供应商（providers）',
        auth: {
          status: 'unauthenticated',
          detail: '尚未配置 native providers',
          loginHint:
            '请在「设置」页或 settings.json 的 providers 字段中配置 OpenAI / Anthropic 兼容接口与 API Key。',
        },
      };
    }

    const providerKey = settings.engines['native']?.provider;
    const primary = providerKey ? settings.providers?.[providerKey] : providers[0];
    const keyInfo = primary ? resolveEnvVarPlaceholder(primary.apiKeyEnv) : {};
    const missingKey = Boolean(keyInfo.envVarName && !keyInfo.value?.trim());
    return {
      id: 'native',
      available: !missingKey,
      models,
      modelOptions,
      ...(models[0] ? { defaultModel: models[0] } : {}),
      capabilities: NATIVE_ENGINE_CAPABILITIES,
      ...(missingKey ? { reason: `环境变量 ${keyInfo.envVarName} 未配置` } : {}),
      auth: missingKey
        ? {
            status: 'unauthenticated',
            detail: `缺少环境变量 ${keyInfo.envVarName}`,
            loginHint: `请设置环境变量 ${keyInfo.envVarName} 后重试。`,
          }
        : {
            status: 'authenticated',
            detail: primary ? `已配置供应商 ${primary.id}（${primary.protocol}）` : '已配置供应商',
          },
    };
  }

  async probe(): Promise<EngineStatus> {
    return this.probeSync();
  }

  async runTurn(
    req: TurnRequest,
    signal: AbortSignal,
    sink: StreamSink,
    hooks: TurnHooks,
  ): Promise<TurnOutcome> {
    const snap = this.getSnapshot();
    const providerKey = snap.settings.engines['native']?.provider;
    const profile = providerKey
      ? snap.settings.providers?.[providerKey]
      : Object.values(snap.settings.providers ?? {})[0];

    let driver: NativeLoopDriver;
    let apiKey: string | undefined;

    if (this.fakeDriver) {
      driver = this.fakeDriver;
    } else if (!profile) {
      return {
        kind: 'failed',
        error: makeError(
          'ENGINE_AUTH_REQUIRED',
          '原生引擎（native）尚未配置模型供应商（providers）或 API Key，请在「设置」页或 settings.json 中配置后重试。',
        ),
      };
    } else {
      const keyInfo = resolveEnvVarPlaceholder(profile.apiKeyEnv);
      if (keyInfo.envVarName && !keyInfo.value?.trim()) {
        return {
          kind: 'failed',
          error: makeError(
            'ENGINE_AUTH_REQUIRED',
            `原生引擎（native）缺少 API Key：请先设置环境变量 ${keyInfo.envVarName} 后再发送消息。`,
          ),
        };
      }
      apiKey = keyInfo.value;
      driver = this.getOrCreateDriver(profile, apiKey);
    }

    const assets = resolveAssetsForAgent(snap, req.agent);

    const nativeReq: NativeTurnRequest = {
      runId: req.runId,
      turnId: req.turnId,
      cwd: req.cwd,
      model: req.model,
      input: req.prompt,
      ...(req.systemPrompt !== undefined ? { systemPrompt: req.systemPrompt } : {}),
      ...(req.images !== undefined ? { images: req.images } : {}),
      session: req.session,
      permission: req.permission,
      timeouts: req.timeouts,
      ...(profile
        ? {
            provider: {
              id: profile.id,
              protocol: profile.protocol,
              baseUrl: profile.baseUrl,
              ...(apiKey ? { apiKey } : {}),
              model: req.model,
            },
          }
        : {}),
      ...(req.injectedEnv !== undefined ? { injectedEnv: req.injectedEnv } : {}),
      ...(assets.skills.length > 0 || assets.mcp.length > 0
        ? {
            toolSurface: {
              skills: assets.skills.map((s) => ({
                id: s.id,
                description: String(s.meta?.['description'] ?? s.content.slice(0, 120)),
              })),
              mcp: assets.mcp.map((m) => ({
                id: m.id,
                transport: (m.meta ?? {}) as never,
              })),
            },
          }
        : {}),
    };

    const res = await driver.runTurn(nativeReq, signal, sink, {
      ...(hooks.onSession ? { onSession: (sid) => hooks.onSession(sid) } : {}),
      ...(hooks.requestPermission ? { requestPermission: (p) => hooks.requestPermission!(p as never) } : {}),
    });

    if (res.kind === 'completed') {
      const usage: TokenUsage = res.usage ? { ...res.usage, source: 'reported' } : { source: 'unreported' };
      return {
        kind: 'completed',
        finalText: res.finalText,
        ...(res.sessionId !== undefined ? { sessionId: res.sessionId } : {}),
        usage,
        transcript: res.transcript as never,
      };
    }
    if (res.kind === 'failed') {
      const status =
        res.error.details && typeof res.error.details === 'object'
          ? (res.error.details as Record<string, unknown>)['status']
          : undefined;
      const isAuthFail =
        status === 401 ||
        status === 403 ||
        /\b(401|403)\b|invalid[_\s-]?api[_\s-]?key|unauthorized/i.test(res.error.message);
      return {
        kind: 'failed',
        error: isAuthFail
          ? makeError(
              'ENGINE_AUTH_REQUIRED',
              `原生引擎（native）鉴权失败：${res.error.message}。请检查 providers 中的 API Key 配置。`,
            )
          : makeError(res.error.code as StudioErrorCode, res.error.message),
        ...(res.transcript ? { transcript: res.transcript as never } : {}),
      };
    }
    return { kind: 'aborted' };
  }
}
