import { readFileSync } from 'node:fs';
import type { ConfigKind, EngineId, ResolvedEngineDefaults } from '@nan-studio/protocol';
import { err, makeError, ok } from '@nan-studio/protocol';
import { parseMarkdownFrontmatter, resolveModelForEngine, VALID_ENGINE_IDS } from '@nan-studio/runtime';
import { type ParsedArgs, strFlag } from '../../args.js';
import { connectClient, type ResolvedTarget } from '../../connect.js';
import { emitResult } from '../../output.js';

const KINDS = new Set<ConfigKind>([
  'settings',
  'workspaces',
  'agents',
  'flows',
  'assets',
  'work-types',
  'themes',
  'prompt-trees',
]);

function computeEngineDefaultView(
  engine: EngineId,
  engineDefaults: Readonly<Record<string, ResolvedEngineDefaults>> | undefined,
  settings: Parameters<typeof resolveModelForEngine>[0]['settings'],
): ResolvedEngineDefaults {
  const fromSnap = engineDefaults?.[engine];
  if (fromSnap) return fromSnap;
  const res = resolveModelForEngine({ engine, settings });
  const aliases = settings.engines[engine]?.aliases ?? {};
  if (res.ok) {
    return {
      ...(res.raw !== undefined ? { rawDefaultModel: res.raw } : {}),
      resolvedDefaultModel: res.resolved,
      source: res.source === 'explicit' ? 'engine_default' : res.source,
      ...(res.aliasName !== undefined ? { aliasName: res.aliasName } : {}),
      aliases,
    };
  }
  return {
    rawDefaultModel: res.raw,
    resolvedDefaultModel: 'default',
    source: res.source === 'global_default' ? 'global_default' : 'engine_default',
    ...(res.aliasName !== undefined ? { aliasName: res.aliasName } : {}),
    aliases,
    error: res.error,
  };
}

export async function runConfigCommand(
  args: ParsedArgs,
  action: string | undefined,
  target: ResolvedTarget,
  json: boolean,
): Promise<number> {
  const conn = await connectClient(target);
  if (!conn.ok) return emitResult('config', conn, json);
  const client = conn.value;

  try {
    if (action === 'snapshot' || action === 'list' || action === 'get' || action === undefined) {
      return emitResult('config.snapshot', await client.getConfigSnapshot(), json);
    }
    if (action === 'show') {
      const targetArg = args.positionals[2];
      const subIdArg = args.positionals[3];
      if (!targetArg) {
        return emitResult(
          'config.show',
          err(
            makeError(
              'INVALID_COMMAND_PAYLOAD',
              'Usage: nan config show <kind>/<id> | settings | workspaces',
            ),
          ),
          json,
        );
      }
      const slashIdx = targetArg.indexOf('/');
      const kind = (slashIdx >= 0 ? targetArg.slice(0, slashIdx) : targetArg) as ConfigKind;
      const id = slashIdx >= 0 ? targetArg.slice(slashIdx + 1) : subIdArg;
      if (!KINDS.has(kind)) {
        return emitResult('config.show', err(makeError('CONFIG_INVALID', `Invalid kind "${kind}"`)), json);
      }

      const snapRes = await client.getConfigSnapshot();
      if (!snapRes.ok) return emitResult('config.show', snapRes, json);
      const snap = snapRes.value;

      if (kind === 'settings') {
        return emitResult(
          'config.show',
          ok({
            kind: 'settings',
            etag: snap.settingsEtag,
            settings: snap.settings,
            engineDefaults: snap.engineDefaults ?? {},
          }),
          json,
        );
      }
      if (kind === 'workspaces') {
        return emitResult(
          'config.show',
          ok({
            kind: 'workspaces',
            etag: snap.workspacesEtag,
            activeWorkspaceId: snap.activeWorkspaceId ?? null,
            workspaces: snap.workspaces,
          }),
          json,
        );
      }
      if (kind === 'agents') {
        if (!id) {
          return emitResult(
            'config.show',
            err(makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan config show agents/<id>')),
            json,
          );
        }
        const entry = snap.agents.find((a) => a.id === id);
        if (!entry) {
          return emitResult('config.show', err(makeError('AGENT_NOT_FOUND', `未找到智能体 "${id}"`)), json);
        }
        let parsedFmEngine: string | undefined;
        let parsedFmModel: string | undefined;
        if (entry.rawMarkdown) {
          const fm = parseMarkdownFrontmatter(entry.rawMarkdown);
          if (fm.ok) {
            if (typeof fm.value.data['engine'] === 'string') parsedFmEngine = fm.value.data['engine'];
            if (typeof fm.value.data['model'] === 'string') {
              parsedFmModel = fm.value.data['model'].trim() || undefined;
            }
          }
        }
        const engineId = entry.config?.engine ?? (parsedFmEngine as EngineId | undefined);
        const validEngine =
          engineId && VALID_ENGINE_IDS.includes(engineId) ? (engineId as EngineId) : undefined;
        const engineDefault = validEngine
          ? computeEngineDefaultView(validEngine, snap.engineDefaults, snap.settings)
          : undefined;
        const rawModel = entry.config?.rawModel ?? parsedFmModel ?? null;
        const resolvedModel = entry.status === 'valid' ? (entry.config?.model ?? 'default') : null;
        const modelSource = entry.config?.modelSource ?? null;
        const modelAlias = entry.config?.modelAlias ?? null;
        const payload = {
          kind: 'agents',
          id: entry.id,
          status: entry.status,
          layer: entry.layer,
          etag: entry.etag,
          engine: engineId ?? null,
          rawModel,
          resolvedModel,
          modelSource,
          modelAlias,
          engineDefault: engineDefault ?? null,
          diagnostics: entry.diagnostics,
        };
        return emitResult('config.show', ok(payload), json, (d) => {
          const lines = [
            `智能体: ${d.id} [${d.status}]`,
            `选中层 (layer): ${d.layer}`,
            `执行引擎: ${d.engine ?? '-'}`,
            `原文 model: ${d.rawModel ?? '（省略，跟随引擎默认）'}`,
            `解析结果: ${d.resolvedModel ?? '（不可用）'}${d.modelAlias ? ` (来自 @${d.modelAlias})` : ''}${
              d.modelSource ? ` [${d.modelSource}]` : ''
            }`,
          ];
          if (d.engineDefault) {
            lines.push(
              `引擎默认 (${d.engine}): raw=${d.engineDefault.rawDefaultModel ?? '（未配置）'} -> resolved=${d.engineDefault.resolvedDefaultModel} [${d.engineDefault.source}]`,
            );
            const aliasEntries = Object.entries(d.engineDefault.aliases);
            lines.push(
              `引擎假名表: ${aliasEntries.length > 0 ? aliasEntries.map(([k, v]) => `@${k}=${v}`).join(', ') : '（空）'}`,
            );
            if (d.engineDefault.source === 'fallback_default' && d.rawModel === null) {
              lines.push(
                `警告: 引擎 ${d.engine} 未配置默认模型，将按字面量 "default" 兜底；建议执行 nan engine default ${d.engine} --model <id>`,
              );
            }
          }
          for (const diag of d.diagnostics) {
            lines.push(`${diag.severity.toUpperCase()} [${diag.code}]: ${diag.message}`);
          }
          return lines.join('\n');
        });
      }
      if (kind === 'flows') {
        if (!id) {
          return emitResult('config.show', ok(snap.flows), json);
        }
        const flow = snap.flows.find((f) => f.id === id);
        if (!flow) {
          return emitResult('config.show', err(makeError('CONFIG_INVALID', `Flow "${id}" not found`)), json);
        }
        return emitResult('config.show', ok(flow), json);
      }
      if (kind === 'assets') {
        if (!id) {
          return emitResult('config.show', ok(snap.assets), json);
        }
        const [assetKind, assetId] = id.includes('/') ? id.split('/') : [undefined, id];
        const asset = snap.assets.find((a) =>
          assetKind ? a.kind === assetKind && a.id === assetId : a.id === assetId,
        );
        if (!asset) {
          return emitResult('config.show', err(makeError('CONFIG_INVALID', `Asset "${id}" not found`)), json);
        }
        return emitResult('config.show', ok(asset), json);
      }
      if (kind === 'prompt-trees') {
        const list = snap.promptTrees ?? [];
        if (!id) {
          return emitResult('config.show', ok(list), json);
        }
        const tree = list.find((t) => t.id === id);
        if (!tree) {
          return emitResult(
            'config.show',
            err(makeError('CONFIG_INVALID', `PromptTree "${id}" not found`)),
            json,
          );
        }
        return emitResult('config.show', ok(tree), json);
      }
      if (kind === 'work-types') {
        const list = snap.workTypes ?? [];
        if (!id) return emitResult('config.show', ok(list), json);
        const wt = list.find((w) => w.id === id);
        return wt
          ? emitResult('config.show', ok(wt), json)
          : emitResult('config.show', err(makeError('CONFIG_INVALID', `WorkType "${id}" not found`)), json);
      }
      if (kind === 'themes') {
        const list = snap.themes ?? [];
        if (!id) return emitResult('config.show', ok(list), json);
        const th = list.find((t) => t.id === id);
        return th
          ? emitResult('config.show', ok(th), json)
          : emitResult('config.show', err(makeError('CONFIG_INVALID', `Theme "${id}" not found`)), json);
      }
    }
    if (action === 'validate') {
      const kindArg = (args.positionals[2] ?? 'settings') as ConfigKind;
      if (!KINDS.has(kindArg)) {
        return emitResult(
          'config.validate',
          err(makeError('CONFIG_INVALID', `Invalid kind "${kindArg}"`)),
          json,
        );
      }
      const res = await client.validateConfig(kindArg);
      return emitResult('config.validate', res, json);
    }
    if (action === 'reload') {
      return emitResult('config.reload', await client.reloadConfig(), json);
    }
    if (action === 'put') {
      const kind = args.positionals[2] as ConfigKind | undefined;
      const id = args.positionals[3];
      if (!kind || !KINDS.has(kind) || !id) {
        return emitResult(
          'config.put',
          err(
            makeError(
              'INVALID_COMMAND_PAYLOAD',
              'Usage: nan config put <kind> <id> --file <path> | --content <str>',
            ),
          ),
          json,
        );
      }
      const filePath = strFlag(args, 'file');
      const inline = strFlag(args, 'content');
      const content = filePath ? readFileSync(filePath, 'utf8') : inline;
      if (content === undefined) {
        return emitResult(
          'config.put',
          err(makeError('INVALID_COMMAND_PAYLOAD', 'Specify --file or --content')),
          json,
        );
      }
      const ifMatch = strFlag(args, 'if-match') ?? '*';
      const rawLayer = strFlag(args, 'layer');
      const layer = rawLayer === 'global' || rawLayer === 'workspace' ? rawLayer : undefined;
      return emitResult('config.put', await client.putConfig(kind, id, content, ifMatch, layer), json);
    }
    if (action === 'delete') {
      const kind = args.positionals[2] as ConfigKind | undefined;
      const id = args.positionals[3];
      if (!kind || !KINDS.has(kind) || !id) {
        return emitResult(
          'config.delete',
          err(
            makeError('INVALID_COMMAND_PAYLOAD', 'Usage: nan config delete <kind> <id> [--if-match <etag>]'),
          ),
          json,
        );
      }
      const ifMatch = strFlag(args, 'if-match') ?? '*';
      const rawLayer = strFlag(args, 'layer');
      const layer = rawLayer === 'global' || rawLayer === 'workspace' ? rawLayer : undefined;
      return emitResult('config.delete', await client.deleteConfig(kind, id, ifMatch, layer), json);
    }
    return emitResult(
      'config',
      err(makeError('INVALID_COMMAND_PAYLOAD', `Unknown config action "${action}"`)),
      json,
    );
  } finally {
    client.dispose();
  }
}
