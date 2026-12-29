import type { RemoteStudioClient } from '@nan-studio/client';
import type {
  CliJob,
  CodebuddyLoginMethod,
  EngineId,
  EngineSettingsEntry,
  ExternalCliEngineId,
  SettingsConfig,
} from '@nan-studio/protocol';
import { err, makeError, ok } from '@nan-studio/protocol';
import {
  resolveModelForEngine,
  VALID_ENGINE_IDS,
  validateEngineAliasName,
  validateEngineAliasTarget,
} from '@nan-studio/runtime';
import { boolFlag, type ParsedArgs, strFlag } from '../../args.js';
import { connectClient, type ResolvedTarget } from '../../connect.js';
import { emitResult } from '../../output.js';

function assertEngineId(raw: string | undefined): EngineId | null {
  if (!raw) return null;
  return VALID_ENGINE_IDS.includes(raw as EngineId) ? (raw as EngineId) : null;
}

function buildUpdatedSettings(
  current: SettingsConfig,
  engine: EngineId,
  updater: (prev: EngineSettingsEntry) => EngineSettingsEntry,
): SettingsConfig {
  const prevEntry: EngineSettingsEntry = current.engines[engine] ?? {};
  const nextEntry = updater(prevEntry);
  return {
    ...current,
    engines: {
      ...current.engines,
      [engine]: nextEntry,
    },
  };
}

function formatDefaultSummary(
  engine: EngineId,
  settings: SettingsConfig,
): {
  readonly engine: EngineId;
  readonly raw: string | null;
  readonly resolved: string;
  readonly source: string;
  readonly alias?: string;
  readonly aliases: Readonly<Record<string, string>>;
  readonly globalDefault?: string;
  readonly error?: { readonly code: string; readonly message: string };
} {
  const aliases = settings.engines[engine]?.aliases ?? {};
  const res = resolveModelForEngine({ engine, settings });
  if (res.ok) {
    return {
      engine,
      raw: res.raw ?? null,
      resolved: res.resolved,
      source: res.source,
      ...(res.aliasName ? { alias: res.aliasName } : {}),
      aliases,
      ...(settings.defaultModel ? { globalDefault: settings.defaultModel } : {}),
    };
  }
  return {
    engine,
    raw: res.raw,
    resolved: 'default',
    source: res.source,
    ...(res.aliasName ? { alias: res.aliasName } : {}),
    aliases,
    ...(settings.defaultModel ? { globalDefault: settings.defaultModel } : {}),
    error: res.error,
  };
}

async function pollCliJobUntilDone(
  client: RemoteStudioClient,
  initial: CliJob,
  json: boolean,
): Promise<number> {
  let lastLogLen = 0;
  const printedUrls = new Set<string>();
  let current = initial;

  const flushDelta = (job: CliJob) => {
    if (json) return;
    if (job.log.length > lastLogLen) {
      process.stdout.write(job.log.slice(lastLogLen));
      lastLogLen = job.log.length;
    }
    for (const u of job.urls) {
      if (!printedUrls.has(u)) {
        printedUrls.add(u);
        process.stdout.write(`\n[授权链接] ${u}\n`);
      }
    }
  };

  flushDelta(current);
  while (current.status === 'running') {
    await new Promise((r) => setTimeout(r, 800));
    const res = await client.getCliJob(current.id);
    if (!res.ok) {
      return emitResult('engine.job', res, json);
    }
    current = res.value;
    flushDelta(current);
  }
  if (!json && lastLogLen === 0 && current.log) {
    process.stdout.write(current.log);
  }
  if (current.status === 'done') {
    return 0;
  }
  if (!json) {
    process.stderr.write(`\n${current.label}失败（退出码 ${current.exitCode ?? '-'}）\n`);
  }
  return 1;
}

export async function runEngineCommand(
  args: ParsedArgs,
  action: string | undefined,
  target: ResolvedTarget,
  json: boolean,
): Promise<number> {
  const act = action ?? 'list';
  const engineArg = args.positionals[2];
  const conn = await connectClient(target);
  if (!conn.ok) return emitResult(`engine.${act}`, conn, json);

  try {
    if (act === 'list' || act === 'probe') {
      const probe = act === 'probe' || boolFlag(args, 'probe');
      const res = await conn.value.listEngines(probe);
      return emitResult('engine.list', res, json, (list) =>
        list
          .map((e) => {
            const ver = e.version
              ? e.hasUpdate && e.latestVersion
                ? `${e.version} -> ${e.latestVersion}`
                : e.version
              : '-';
            const authText = e.auth
              ? e.auth.status === 'authenticated'
                ? `已登录(${e.auth.detail})`
                : e.auth.status === 'unauthenticated'
                  ? `未登录(${e.auth.detail})`
                  : `待确认(${e.auth.detail})`
              : '-';
            const defaultText = e.configuredDefaultModel
              ? e.configuredDefaultModel.startsWith('@')
                ? `默认:${e.configuredDefaultModel}(${e.resolvedDefaultModel ?? 'invalid'})`
                : `默认:${e.configuredDefaultModel}`
              : `默认:未配置(${e.resolvedDefaultModel ?? 'default'})`;
            return `${e.id}\t${e.available ? '可用' : '不可用'}\t${ver}\t${e.models.length}模型\t${defaultText}\t${authText}`;
          })
          .join('\n'),
      );
    }

    if (act === 'default') {
      const engine = assertEngineId(engineArg);
      if (!engine) {
        return emitResult(
          'engine.default',
          err(
            makeError(
              engineArg ? 'ENGINE_NOT_FOUND' : 'INVALID_COMMAND_PAYLOAD',
              engineArg
                ? `未注册执行引擎 "${engineArg}"`
                : 'Usage: nan engine default <engine> [--model <@alias|id>] [--clear]',
            ),
          ),
          json,
        );
      }

      const snapRes = await conn.value.getConfigSnapshot();
      if (!snapRes.ok) return emitResult('engine.default', snapRes, json);
      const snap = snapRes.value;

      const clearFlag = boolFlag(args, 'clear');
      const hasModelFlag = Object.hasOwn(args.flags, 'model');
      const modelFlag = strFlag(args, 'model');
      if (hasModelFlag && modelFlag === undefined) {
        return emitResult(
          'engine.default',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan engine default <engine> --model <@alias|id>')),
          json,
        );
      }

      if (!clearFlag && !hasModelFlag) {
        const summary = formatDefaultSummary(engine, snap.settings);
        return emitResult('engine.default', ok(summary), json, (d) => {
          const lines = [
            `引擎: ${d.engine}`,
            `配置默认 (raw): ${d.raw ?? '（未配置）'}`,
            `解析结果 (resolved): ${d.resolved}${d.alias ? ` (via @${d.alias})` : ''} [${d.source}]`,
          ];
          if (d.error) lines.push(`错误 [${d.error.code}]: ${d.error.message}`);
          return lines.join('\n');
        });
      }

      const nextModel = clearFlag || !modelFlag?.trim() ? undefined : modelFlag.trim();
      const nextSettings = buildUpdatedSettings(snap.settings, engine, (prev) => {
        const next: EngineSettingsEntry = {
          ...(prev.aliases ? { aliases: prev.aliases } : {}),
          ...(prev.provider ? { provider: prev.provider } : {}),
          ...(nextModel !== undefined
            ? {
                defaultModel: nextModel,
                ...(prev.defaultModelConfig?.model === nextModel
                  ? { defaultModelConfig: prev.defaultModelConfig }
                  : {}),
              }
            : {}),
        };
        return next;
      });

      if (nextModel !== undefined) {
        const check = resolveModelForEngine({
          engine,
          explicitModel: nextModel,
          settings: nextSettings,
        });
        if (!check.ok) {
          return emitResult('engine.default', err(makeError(check.error.code, check.error.message)), json);
        }
      }

      const putRes = await conn.value.putConfig(
        'settings',
        'settings',
        JSON.stringify(nextSettings, null, 2),
        snap.settingsEtag,
      );
      if (!putRes.ok) return emitResult('engine.default', putRes, json);

      const summary = formatDefaultSummary(engine, nextSettings);
      return emitResult(
        'engine.default',
        ok({ ...summary, etag: putRes.value.etag }),
        json,
        (d) =>
          `${d.engine} 默认模型已更新：raw=${d.raw ?? '（已清除）'} -> resolved=${d.resolved}${
            d.alias ? ` (@${d.alias})` : ''
          }`,
      );
    }

    if (act === 'alias') {
      const sub = args.positionals[2];
      const engName = args.positionals[3];
      const engine = assertEngineId(engName);
      if (!sub || !['list', 'set', 'rm'].includes(sub)) {
        return emitResult(
          'engine.alias',
          err(
            makeError(
              'INVALID_COMMAND_PAYLOAD',
              'Usage: nan engine alias list|set|rm <engine> [<name> <modelId>]',
            ),
          ),
          json,
        );
      }
      if (!engine) {
        return emitResult(
          `engine.alias.${sub}`,
          err(
            makeError(
              engName ? 'ENGINE_NOT_FOUND' : 'INVALID_COMMAND_PAYLOAD',
              engName ? `未注册执行引擎 "${engName}"` : `Usage: nan engine alias ${sub} <engine> ...`,
            ),
          ),
          json,
        );
      }

      const snapRes = await conn.value.getConfigSnapshot();
      if (!snapRes.ok) return emitResult(`engine.alias.${sub}`, snapRes, json);
      const snap = snapRes.value;

      if (sub === 'list') {
        const summary = formatDefaultSummary(engine, snap.settings);
        return emitResult('engine.alias.list', ok(summary), json, (d) => {
          const entries = Object.entries(d.aliases);
          if (entries.length === 0) {
            return `${d.engine} 暂无假名（默认：${d.raw ?? '未配置'} -> ${d.resolved}）`;
          }
          return entries
            .map(([name, target]) => {
              const star = d.raw === `@${name}` ? '★ ' : '  ';
              return `${star}@${name}\t->\t${target}`;
            })
            .join('\n');
        });
      }

      if (sub === 'set') {
        const rawAlias = args.positionals[4];
        const rawTarget = args.positionals[5];
        if (!rawAlias || !rawTarget) {
          return emitResult(
            'engine.alias.set',
            err(
              makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan engine alias set <engine> <name> <modelId>'),
            ),
            json,
          );
        }
        const nameRes = validateEngineAliasName(rawAlias);
        if (!nameRes.ok) return emitResult('engine.alias.set', nameRes, json);
        const targetRes = validateEngineAliasTarget(rawTarget);
        if (!targetRes.ok) return emitResult('engine.alias.set', targetRes, json);

        const nextSettings = buildUpdatedSettings(snap.settings, engine, (prev) => ({
          ...prev,
          aliases: {
            ...(prev.aliases ?? {}),
            [nameRes.value]: targetRes.value,
          },
        }));
        const putRes = await conn.value.putConfig(
          'settings',
          'settings',
          JSON.stringify(nextSettings, null, 2),
          snap.settingsEtag,
        );
        if (!putRes.ok) return emitResult('engine.alias.set', putRes, json);

        const summary = formatDefaultSummary(engine, nextSettings);
        return emitResult(
          'engine.alias.set',
          ok({
            ...summary,
            name: nameRes.value,
            target: targetRes.value,
            etag: putRes.value.etag,
          }),
          json,
          (d) => `已设置 ${d.engine} 假名 @${d.name} -> ${d.target}`,
        );
      }

      // sub === 'rm'
      const rawAlias = args.positionals[4];
      if (!rawAlias) {
        return emitResult(
          'engine.alias.rm',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan engine alias rm <engine> <name>')),
          json,
        );
      }
      const cleanName = rawAlias.startsWith('@') ? rawAlias.slice(1) : rawAlias;
      const existingAliases = snap.settings.engines[engine]?.aliases ?? {};
      if (!Object.hasOwn(existingAliases, cleanName)) {
        return emitResult(
          'engine.alias.rm',
          err(makeError('MODEL_ALIAS_NOT_FOUND', `引擎 ${engine} 中未找到假名 "@${cleanName}"`)),
          json,
        );
      }
      const remaining: Record<string, string> = { ...existingAliases };
      delete remaining[cleanName];

      const nextSettings = buildUpdatedSettings(snap.settings, engine, (prev) => ({
        ...prev,
        aliases: remaining,
      }));
      const putRes = await conn.value.putConfig(
        'settings',
        'settings',
        JSON.stringify(nextSettings, null, 2),
        snap.settingsEtag,
      );
      if (!putRes.ok) return emitResult('engine.alias.rm', putRes, json);

      const summary = formatDefaultSummary(engine, nextSettings);
      return emitResult(
        'engine.alias.rm',
        ok({
          ...summary,
          removed: cleanName,
          etag: putRes.value.etag,
        }),
        json,
        (d) => {
          const base = `已删除 ${d.engine} 假名 @${d.removed}`;
          return d.error ? `${base}\n警告 [${d.error.code}]: ${d.error.message}` : base;
        },
      );
    }

    if (act === 'preview') {
      const raw = strFlag(args, 'model-config');
      if (!engineArg || !raw)
        return emitResult(
          'engine.preview',
          err(makeError('INVALID_COMMAND_PAYLOAD', '请指定引擎和模型配置')),
          json,
        );
      let modelConfig: unknown;
      try {
        modelConfig = JSON.parse(raw);
      } catch {
        return emitResult(
          'engine.preview',
          err(makeError('INVALID_COMMAND_PAYLOAD', '模型配置需要有效的 JSON')),
          json,
        );
      }
      const preview = await conn.value.previewModelConfig({
        engine: engineArg as EngineId,
        modelConfig: modelConfig as import('@nan-studio/protocol').ModelConfig,
      });
      return emitResult('engine.preview', preview, json, (value) => JSON.stringify(value, null, 2));
    }
    if (act === 'models') {
      if (!engineArg) {
        return emitResult(
          'engine.models',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan engine models <engine> [--refresh]')),
          json,
        );
      }
      const refresh = boolFlag(args, 'refresh');
      const res = await conn.value.getEngineModels(engineArg as EngineId, refresh);
      return emitResult('engine.models', res, json, (data) =>
        data.catalog
          ? [
              `来源 ${data.catalog.source.kind}/${data.catalog.source.origin}`,
              `推荐 ${data.catalog.recommendedModel ?? '—'}`,
              `生效 ${JSON.stringify(data.catalog.effectiveDefault)}`,
              ...data.catalog.groups.map(
                (g) => `${g.variants.map((v) => v.id).join(', ')}\t${JSON.stringify(g.capabilities)}`,
              ),
            ].join('\n')
          : data.modelOptions
              .map((m) => (m.label && m.label !== m.id ? `${m.id}\t${m.label}` : m.id))
              .join('\n'),
      );
    }

    if (act === 'auth') {
      if (!engineArg) {
        return emitResult(
          'engine.auth',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan engine auth <engine> [--refresh]')),
          json,
        );
      }
      const refresh = boolFlag(args, 'refresh');
      const res = await conn.value.getEngineAuth(engineArg as ExternalCliEngineId, refresh);
      return emitResult(
        'engine.auth',
        res,
        json,
        (a) =>
          `${a.engine}\t${a.installed ? '已安装' : '未安装'}\t${a.loggedIn ? '已登录' : '未登录'}\t${a.account || '-'}\t${a.detail}`,
      );
    }

    if (act === 'install' || act === 'update') {
      if (!engineArg) {
        return emitResult(
          `engine.${act}`,
          err(makeError('INVALID_COMMAND_PAYLOAD', `Usage: nan engine ${act} <engine> [--no-wait]`)),
          json,
        );
      }
      const res = await conn.value.startEngineToolJob(engineArg as ExternalCliEngineId, act);
      if (!res.ok) return emitResult(`engine.${act}`, res, json);
      if (json || boolFlag(args, 'no-wait')) {
        return emitResult(`engine.${act}`, ok(res.value), json, (j) => `${j.id}\t${j.label}\t${j.status}`);
      }
      return pollCliJobUntilDone(conn.value, res.value, json);
    }

    if (act === 'login') {
      if (!engineArg) {
        return emitResult(
          'engine.login',
          err(
            makeError(
              'INVALID_COMMAND_PAYLOAD',
              'Usage: nan engine login <engine> [--method iOA|internal|external] [--no-wait]',
            ),
          ),
          json,
        );
      }
      const method = strFlag(args, 'method') as CodebuddyLoginMethod | undefined;
      const res = await conn.value.startEngineLogin(engineArg as ExternalCliEngineId, method);
      if (!res.ok) return emitResult('engine.login', res, json);
      if (json || boolFlag(args, 'no-wait')) {
        return emitResult('engine.login', ok(res.value), json, (j) => `${j.id}\t${j.label}\t${j.status}`);
      }
      return pollCliJobUntilDone(conn.value, res.value, json);
    }

    if (act === 'logout') {
      if (!engineArg) {
        return emitResult(
          'engine.logout',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan engine logout <engine>')),
          json,
        );
      }
      const res = await conn.value.logoutEngine(engineArg as ExternalCliEngineId);
      return emitResult(
        'engine.logout',
        res,
        json,
        (a) => `${a.engine}\t${a.loggedIn ? '已登录' : '未登录'}\t${a.detail}`,
      );
    }

    if (act === 'codebuddy-key') {
      const sub = engineArg;
      if (sub === 'set') {
        const key = strFlag(args, 'key') ?? '';
        const envName = strFlag(args, 'env') ?? '';
        const res = await conn.value.setCodebuddyApiKey(key, envName);
        return emitResult(
          'engine.codebuddy-key.set',
          res,
          json,
          (a) => `${a.engine}\tapiKeyConfigured=${String(a.apiKeyConfigured)}\t${a.detail}`,
        );
      }
      if (sub === 'clear') {
        const res = await conn.value.clearCodebuddyApiKey();
        return emitResult(
          'engine.codebuddy-key.clear',
          res,
          json,
          (a) => `${a.engine}\tapiKeyConfigured=${String(a.apiKeyConfigured)}\t${a.detail}`,
        );
      }
      return emitResult(
        'engine.codebuddy-key',
        err(
          makeError(
            'INVALID_COMMAND_PAYLOAD',
            'Usage: nan engine codebuddy-key set --key <key> [--env ioa|internal] | clear',
          ),
        ),
        json,
      );
    }

    return emitResult(
      'engine',
      err(makeError('INVALID_COMMAND_PAYLOAD', `Unknown engine action "${act}"`)),
      json,
    );
  } finally {
    conn.value.dispose();
  }
}
