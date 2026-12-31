import {
  appendFileSync,
  existsSync,
  type FSWatcher,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  watch,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { isModelConfig, resolveModelConfig, wishError } from '@nan-studio/core';
import type {
  AssetExtraFile,
  ConfigChangeNotification,
  ConfigDiagnostic,
  ConfigKind,
  EngineId,
  ModelCatalog,
  ModelConfig,
  Result,
  RuntimeChannel,
  SettingsConfig,
  StudioError,
  Unsubscribe,
  WorkspaceId,
} from '@nan-studio/protocol';
import {
  CONFIG_IF_MATCH_ABSENT,
  err,
  makeError,
  normalizeAssistantPromptTreeConfig,
  ok,
  THEME_ID_RE,
  validateThemeConfig,
} from '@nan-studio/protocol';
import { parseDocument } from 'yaml';
import { parseMarkdownFrontmatter } from './frontmatter.js';
import {
  type ConfigSnapshot,
  loadConfigSnapshot,
  parseAgentMarkdown,
  resolveWorkspaceConfigDir,
  sha256Hex,
  snapshotToCompileEnv,
  stripBom,
  validateFlowJsonContent,
} from './loader.js';
import { migrateConfigInMemory } from './migrate/index.js';

export class ConfigManager {
  private snapshot: ConfigSnapshot;
  private generation = 1;
  private watchers: FSWatcher[] = [];
  private watchedDirs = new Set<string>();
  private watchingActive = false;
  private activeWorkspaceOverride: WorkspaceId | undefined;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private externalThemeWatcher: FSWatcher | null = null;
  private watchedExternalThemePath: string | null = null;
  private readonly listeners = new Set<(notif: ConfigChangeNotification) => void>();

  constructor(
    private readonly opts: {
      readonly homeDir: string;
      readonly runtimeDir: string;
      readonly channel: RuntimeChannel;
      readonly activeWorkspaceId?: WorkspaceId;
      readonly builtinDir?: string;
    },
  ) {
    this.activeWorkspaceOverride = opts.activeWorkspaceId;
    this.snapshot = loadConfigSnapshot({
      homeDir: opts.homeDir,
      channel: opts.channel,
      generation: this.generation,
      nowMs: Date.now(),
      ...(this.activeWorkspaceOverride ? { activeWorkspaceId: this.activeWorkspaceOverride } : {}),
      ...(opts.builtinDir ? { builtinDir: opts.builtinDir } : {}),
    });
  }

  setActiveWorkspaceId(workspaceId: WorkspaceId | null): ConfigSnapshot {
    this.activeWorkspaceOverride = workspaceId ?? undefined;
    return this.reload();
  }

  // A plan can outlive the current workspace selection. Never switch the global
  // selection or notify subscribers to serve a workspace-scoped read.
  private readonly workspaceSnapshots = new Map<WorkspaceId, ConfigSnapshot>();

  getSnapshot(workspaceId?: WorkspaceId): ConfigSnapshot {
    if (!workspaceId || workspaceId === this.snapshot.activeWorkspaceId) return this.snapshot;
    const cached = this.workspaceSnapshots.get(workspaceId);
    if (cached) return cached;
    const scoped = loadConfigSnapshot({
      homeDir: this.opts.homeDir,
      channel: this.opts.channel,
      generation: this.snapshot.generation,
      nowMs: this.snapshot.loadedAtMs,
      activeWorkspaceId: workspaceId,
      ...(this.opts.builtinDir ? { builtinDir: this.opts.builtinDir } : {}),
    });
    if (scoped.activeWorkspaceId === workspaceId) this.workspaceSnapshots.set(workspaceId, scoped);
    return scoped;
  }

  subscribe(listener: (notif: ConfigChangeNotification) => void): Unsubscribe {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  reload(trigger?: ConfigChangeNotification): ConfigSnapshot {
    const prevSettingsPort = this.snapshot.settings.server?.port;
    this.generation += 1;
    this.workspaceSnapshots.clear();
    this.snapshot = loadConfigSnapshot({
      homeDir: this.opts.homeDir,
      channel: this.opts.channel,
      generation: this.generation,
      nowMs: Date.now(),
      ...(this.activeWorkspaceOverride ? { activeWorkspaceId: this.activeWorkspaceOverride } : {}),
      ...(this.opts.builtinDir ? { builtinDir: this.opts.builtinDir } : {}),
    });
    if (this.watchingActive) {
      this.syncWatchers();
    }
    const restartRequired =
      prevSettingsPort !== undefined && this.snapshot.settings.server?.port !== prevSettingsPort;
    const notif: ConfigChangeNotification = trigger ?? {
      kind: 'settings',
      id: 'reload',
      etag: this.snapshot.settingsEtag,
      change: 'reload',
      ...(restartRequired ? { restartRequired: true } : {}),
    };
    for (const fn of this.listeners) fn(notif);
    return this.snapshot;
  }

  startWatching(): void {
    this.watchingActive = true;
    this.syncWatchers();
  }

  private syncWatchers(): void {
    const dirs = [join(this.opts.homeDir, 'config')];
    for (const ws of this.snapshot.workspaces) {
      dirs.push(resolveWorkspaceConfigDir(this.opts.homeDir, ws));
    }
    let watchFailed = false;
    for (const dir of dirs) {
      if (this.watchedDirs.has(dir)) continue;
      mkdirSync(dir, { recursive: true });
      let realDir = dir;
      try {
        realDir = realpathSync.native(dir);
      } catch {
        realDir = dir;
      }
      if (this.watchedDirs.has(realDir)) {
        this.watchedDirs.add(dir);
        continue;
      }
      try {
        const w = watch(realDir, { recursive: true }, (_ev, filename) => {
          const kind = this.inferKind(filename ?? undefined);
          this.scheduleReload(kind);
        });
        w.on('error', () => {
          this.enablePollingFallback();
        });
        this.watchers.push(w);
        this.watchedDirs.add(dir);
        this.watchedDirs.add(realDir);
      } catch {
        watchFailed = true;
      }
    }
    if (watchFailed) {
      this.enablePollingFallback();
    }
    this.syncExternalThemeWatcher();
  }

  private syncExternalThemeWatcher(): void {
    const target =
      this.snapshot.themeEnvOverridePath ??
      (this.snapshot.settings.theme?.mode === 'external'
        ? this.snapshot.settings.theme.externalPath?.trim()
        : undefined);
    const normalizedTarget = target || null;
    if (normalizedTarget === this.watchedExternalThemePath) return;

    if (this.externalThemeWatcher) {
      try {
        this.externalThemeWatcher.close();
      } catch {
        // ignore close errors
      }
      this.externalThemeWatcher = null;
    }
    this.watchedExternalThemePath = normalizedTarget;
    if (!normalizedTarget) return;

    const parentDir = dirname(normalizedTarget);
    const targetBase = basename(normalizedTarget);
    if (!existsSync(parentDir)) return;

    let realParentDir = parentDir;
    try {
      realParentDir = realpathSync.native(parentDir);
    } catch {
      realParentDir = parentDir;
    }

    try {
      const w = watch(realParentDir, { recursive: false }, (_ev, filename) => {
        if (!filename || basename(String(filename)) === targetBase) {
          this.scheduleReload('themes');
        }
      });
      w.on('error', () => {
        // Do not degrade main config watcher when an external theme path is unwatchable
      });
      this.externalThemeWatcher = w;
    } catch {
      // ignore unwatchable external directory
    }
  }

  private enablePollingFallback(): void {
    if (this.pollTimer) return;
    const fallbackDiag: ConfigDiagnostic = {
      severity: 'warning',
      code: 'CONFIG_WATCH_FALLBACK',
      kind: 'settings',
      message: 'Recursive fs.watch unavailable; degraded to 2s polling',
    };
    this.snapshot = {
      ...this.snapshot,
      diagnostics: [...this.snapshot.diagnostics, fallbackDiag],
    };
    this.pollTimer = setInterval(() => {
      this.reload();
    }, 2000);
  }

  private scheduleReload(kind: ConfigKind): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.reload({
        kind,
        id: '*',
        etag: String(this.generation + 1),
        change: 'reload',
      });
    }, 300);
  }

  private inferKind(filename?: string): ConfigKind {
    if (!filename) return 'settings';
    const f = filename.replace(/\\/g, '/');
    if (f.includes('agents/')) return 'agents';
    if (f.includes('flows/')) return 'flows';
    if (f.includes('assets/')) return 'assets';
    if (f.includes('work-types/')) return 'work-types';
    if (f.includes('prompt-trees/')) return 'prompt-trees';
    if (f.includes('themes/')) return 'themes';
    if (f.includes('workspaces.json')) return 'workspaces';
    return 'settings';
  }

  stopWatching(): void {
    this.watchingActive = false;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.externalThemeWatcher) {
      try {
        this.externalThemeWatcher.close();
      } catch {
        // ignore close errors
      }
      this.externalThemeWatcher = null;
    }
    this.watchedExternalThemePath = null;
    for (const w of this.watchers) w.close();
    this.watchers = [];
    this.watchedDirs.clear();
  }

  private resolveAssetRelPath(rawId: string): Result<string, StudioError> {
    const norm = rawId.trim().replace(/\\/g, '/').replace(/^\/+/, '');
    if (!norm || norm.includes('..') || norm.includes('\0')) {
      return err(makeError('CONFIG_INVALID', `Invalid asset path "${rawId}"`));
    }
    const parts = norm.split('/').filter(Boolean);
    const kind = parts[0];
    // "skills/." or "skills/.md" would otherwise address the whole layer directory.
    if (parts.some((p) => p === '.' || p.includes(':')) || !/^[^.]/.test(parts[1] ?? '')) {
      return err(makeError('CONFIG_INVALID', `资产路径「${rawId}」无效`));
    }
    if (kind === 'rules' || kind === 'prompts') {
      if (parts.length !== 2) {
        return err(makeError('CONFIG_INVALID', `Asset path "${rawId}" must be "<kind>/<id>"`));
      }
      const file = parts[1]!.endsWith('.md') ? parts[1]! : `${parts[1]!}.md`;
      return ok(join(kind, file));
    }
    if (kind === 'mcp') {
      if (parts.length !== 2) {
        return err(makeError('CONFIG_INVALID', `MCP asset path "${rawId}" must be "mcp/<id>"`));
      }
      const file = parts[1]!.endsWith('.json') ? parts[1]! : `${parts[1]!}.json`;
      return ok(join('mcp', file));
    }
    if (kind === 'skills') {
      if (parts.length < 2) {
        return err(
          makeError(
            'CONFIG_INVALID',
            `Skill asset path "${rawId}" must be "skills/<id>" or "skills/<id>/<relPath>"`,
          ),
        );
      }
      const rawSkill = parts[1]!;
      if (parts.length === 2) {
        if (rawSkill.endsWith('.md')) {
          return ok(join('skills', rawSkill.slice(0, -3), 'SKILL.md'));
        }
        return ok(join('skills', rawSkill, 'SKILL.md'));
      }
      return ok(join('skills', rawSkill, ...parts.slice(2)));
    }
    return err(makeError('CONFIG_INVALID', `Unsupported asset kind in "${rawId}"`));
  }

  private resolveTargetPath(
    kind: ConfigKind,
    id: string,
    layer: 'global' | 'workspace',
    snapshot: ConfigSnapshot,
  ): Result<string, StudioError> {
    const activeWs = snapshot.activeWorkspaceId
      ? snapshot.workspacesById.get(snapshot.activeWorkspaceId)
      : undefined;
    if (
      layer === 'workspace' &&
      kind !== 'settings' &&
      kind !== 'workspaces' &&
      kind !== 'themes' &&
      !activeWs
    ) {
      return err(makeError('WORKSPACE_NOT_FOUND', 'No active workspace selected for workspace config write'));
    }
    const base =
      layer === 'workspace' && activeWs
        ? resolveWorkspaceConfigDir(this.opts.homeDir, activeWs)
        : join(this.opts.homeDir, 'config');
    if (kind !== 'settings' && kind !== 'workspaces' && kind !== 'assets') {
      const fileId = kind === 'flows' && id.endsWith('.canvas') ? id.slice(0, -'.canvas'.length) : id;
      if (!THEME_ID_RE.test(fileId))
        return err(makeError('CONFIG_INVALID', `标识「${id}」无效，只能使用小写字母、数字、下划线和连字符`));
    }
    switch (kind) {
      case 'settings':
        return ok(join(this.opts.homeDir, 'config', 'settings.json'));
      case 'workspaces':
        return ok(join(this.opts.homeDir, 'config', 'workspaces.json'));
      case 'agents':
        return ok(join(base, 'agents', `${id}.md`));
      case 'flows':
        return ok(
          id.endsWith('.canvas') ? join(base, 'flows', `${id}.json`) : join(base, 'flows', `${id}.json`),
        );
      case 'assets': {
        const rel = this.resolveAssetRelPath(id);
        if (!rel.ok) return rel;
        return ok(join(base, 'assets', rel.value));
      }
      case 'wishes':
        return THEME_ID_RE.test(id)
          ? ok(join(base, 'assets', 'wishes', id + '.json'))
          : err(makeError('CONFIG_INVALID', '无效的许愿模板标识'));
      case 'work-types':
        return ok(join(base, 'work-types', `${id}.json`));
      case 'prompt-trees':
        return ok(join(base, 'prompt-trees', `${id}.json`));
      case 'themes':
        return ok(join(this.opts.homeDir, 'config', 'themes', `${id}.json`));
    }
  }

  private findAssetEtag(
    items: readonly {
      readonly kind: string;
      readonly id: string;
      readonly etag?: string;
      readonly sha256: string;
      readonly extraFiles?: readonly AssetExtraFile[];
    }[],
    rawId: string,
  ): string | undefined {
    const norm = rawId.trim().replace(/\\/g, '/').replace(/^\/+/, '');
    const parts = norm.split('/').filter(Boolean);
    const kind = parts[0];
    const second = parts[1];
    if (!kind || !second) return undefined;
    const cleanId =
      kind === 'mcp' && second.endsWith('.json')
        ? second.slice(0, -5)
        : second.endsWith('.md')
          ? second.slice(0, -3)
          : second;
    const hit = items.find((a) => a.kind === kind && a.id === cleanId);
    if (kind === 'skills' && parts.length > 2) {
      const relPath = parts.slice(2).join('/');
      if (relPath.toLowerCase() !== 'skill.md') {
        const extra = hit?.extraFiles?.find((f) => f.relPath === relPath);
        return extra && (extra.etag ?? 'unreadable');
      }
    }
    return hit ? (hit.etag ?? hit.sha256) : undefined;
  }

  private getCurrentEtag(
    snapshot: ConfigSnapshot,
    kind: ConfigKind,
    id: string,
    layer: 'global' | 'workspace',
  ): string | undefined {
    if (kind === 'settings') return snapshot.settingsEtag;
    if (kind === 'workspaces') return snapshot.workspacesEtag;
    if (kind === 'agents') return snapshot.agentLayers?.[layer].find((a) => a.id === id)?.etag;
    if (kind === 'assets') return this.findAssetEtag(snapshot.assetLayers?.[layer] ?? [], id);
    if (kind === 'flows') {
      const canvas = id.endsWith('.canvas');
      const flow = snapshot.flowLayers?.[layer].find((f) => f.id === (canvas ? id.slice(0, -7) : id));
      return canvas ? flow?.canvasEtag : flow?.etag;
    }
    if (kind === 'work-types') {
      const entry = snapshot.workTypesById.get(id);
      return entry?.layer === layer ? entry.etag : undefined;
    }
    if (kind === 'wishes') return snapshot.wishes?.find((t) => t.id === id && t.layer === layer)?.etag;
    if (kind === 'prompt-trees') return snapshot.promptTreeLayers?.[layer].find((t) => t.id === id)?.etag;
    if (kind === 'themes') return snapshot.themesById.get(id)?.etag;
    return undefined;
  }

  private writeScope(opts: {
    kind: ConfigKind;
    layer?: 'global' | 'workspace';
    workspaceId?: WorkspaceId;
  }): Result<ConfigSnapshot, StudioError> {
    if (opts.workspaceId === undefined) return ok(this.snapshot);
    if (opts.layer !== 'workspace' || ['settings', 'themes', 'workspaces'].includes(opts.kind))
      return err(makeError('CONFIG_INVALID', '指定工作区只能写入工作区层资产'));
    if (!opts.workspaceId || !this.snapshot.workspacesById.has(opts.workspaceId))
      return err(makeError('WORKSPACE_NOT_FOUND', '指定工作区不存在'));
    const snapshot = this.getSnapshot(opts.workspaceId);
    if (snapshot.activeWorkspaceId !== opts.workspaceId)
      return err(makeError('WORKSPACE_NOT_FOUND', '工作区不可用'));
    return ok(snapshot);
  }

  private checkIfMatch(
    snapshot: ConfigSnapshot,
    kind: ConfigKind,
    id: string,
    layer: 'global' | 'workspace',
    ifMatch: string | undefined,
  ): Result<void, StudioError> {
    if (ifMatch === undefined || ifMatch === '*') return ok(undefined);
    const curEtag = this.getCurrentEtag(snapshot, kind, id, layer);
    if (ifMatch === CONFIG_IF_MATCH_ABSENT) {
      if (curEtag === undefined) return ok(undefined);
      return err(
        makeError('CONFIG_CONFLICT', `If-Match mismatch: target already exists with ${curEtag}`, {
          expectedEtag: curEtag,
        }),
      );
    }
    if (curEtag === undefined) {
      return err(
        makeError('CONFIG_CONFLICT', `If-Match mismatch: target is absent, got ${ifMatch}`, {
          expectedEtag: CONFIG_IF_MATCH_ABSENT,
        }),
      );
    }
    if (ifMatch !== curEtag) {
      return err(
        makeError('CONFIG_CONFLICT', `If-Match mismatch: expected ${curEtag}, got ${ifMatch}`, {
          expectedEtag: curEtag,
        }),
      );
    }
    return ok(undefined);
  }

  /** An unreadable file loads as empty, so saving over it would drop everything it held. */
  private checkReadable(kind: 'settings' | 'workspaces', path: string): Result<void, StudioError> {
    if (!existsSync(path)) return ok(undefined);
    let reason: string | undefined;
    try {
      const data: unknown = JSON.parse(stripBom(readFileSync(path, 'utf8')));
      if (!data || typeof data !== 'object' || Array.isArray(data)) reason = '内容不是 JSON 对象';
      else {
        const migrated = migrateConfigInMemory(kind, data as Record<string, unknown>);
        if (!migrated.ok) reason = migrated.message;
      }
    } catch (cause) {
      reason = cause instanceof Error ? cause.message : String(cause);
    }
    if (reason === undefined) return ok(undefined);
    return err(
      makeError('CONFIG_INVALID', `${path} 无法读取，已停止保存以免覆盖原内容。请先修复该文件：${reason}`),
    );
  }

  private catalogFor: (engine: EngineId) => ModelCatalog | undefined = () => undefined;

  setModelCatalogProvider(provider: (engine: EngineId) => ModelCatalog | undefined) {
    this.catalogFor = provider;
  }

  private validateModel(engine: EngineId, config: ModelConfig, settings: SettingsConfig) {
    const catalog = this.catalogFor(engine);
    const check = resolveModelConfig({ engine, settings, explicit: config, ...(catalog ? { catalog } : {}) });
    if (!check.ok) return check;
    if (
      (!catalog || (catalog.source.origin === 'builtin' && engine !== 'native')) &&
      (check.value.reasoningEffort ||
        check.value.fast ||
        check.value.contextWindow ||
        check.value.autoCompact)
    )
      return err(makeError('MODEL_CATALOG_UNAVAILABLE', '保存高级参数前请刷新引擎目录', { engine }));
    return check;
  }

  putConfig(opts: {
    readonly kind: ConfigKind;
    readonly id: string;
    readonly content: string;
    /** For binary files next to a skill. */
    readonly encoding?: 'base64';
    readonly ifMatch?: string;
    readonly layer?: 'global' | 'workspace';
    readonly workspaceId?: WorkspaceId;
    readonly by?: unknown;
  }): Result<{ readonly etag: string }, StudioError> {
    const scope = this.writeScope(opts);
    if (!scope.ok) return scope;
    if (opts.encoding && !(opts.kind === 'assets' && /^skills\/[^/]+\/./.test(opts.id)))
      return err(makeError('CONFIG_INVALID', '只有技能附件可以保存为二进制内容'));
    if (opts.kind === 'wishes') {
      try {
        const d = JSON.parse(opts.content);
        const error = wishError(d);
        if (error || d.schemaVersion > 1) return err(makeError('CONFIG_INVALID', error || '模板版本过高'));
      } catch {
        return err(makeError('CONFIG_INVALID', '请检查许愿模板格式'));
      }
    }
    if (opts.kind === 'flows') {
      if (opts.id.endsWith('.canvas')) {
        const baseId = opts.id.slice(0, -'.canvas'.length);
        if (!THEME_ID_RE.test(baseId)) {
          return err(
            makeError(
              'CONFIG_INVALID',
              `Invalid flow canvas id "${opts.id}"; base flow id must match /^[a-z0-9][a-z0-9_-]{0,63}$/`,
            ),
          );
        }
        try {
          const parsedCanvas: unknown = JSON.parse(opts.content);
          if (!parsedCanvas || typeof parsedCanvas !== 'object' || Array.isArray(parsedCanvas)) {
            return err(makeError('CONFIG_INVALID', 'Canvas sidecar must be a JSON object'));
          }
        } catch (cause) {
          return err(
            makeError(
              'CONFIG_INVALID',
              cause instanceof Error ? cause.message : 'Invalid JSON in flow canvas sidecar',
            ),
          );
        }
      } else {
        if (!THEME_ID_RE.test(opts.id)) {
          return err(
            makeError(
              'CONFIG_INVALID',
              `Invalid flow id "${opts.id}"; must match /^[a-z0-9][a-z0-9_-]{0,63}$/`,
            ),
          );
        }
        const validated = validateFlowJsonContent({
          content: opts.content,
          expectedId: opts.id,
          compileEnv: snapshotToCompileEnv(scope.value),
        });
        const errors = validated.diagnostics.filter((d) => d.severity === 'error');
        if (errors.length > 0) {
          return err(
            makeError('CONFIG_INVALID', errors.map((d) => `[${d.code}] ${d.message}`).join('; '), {
              diagnostics: validated.diagnostics as unknown as never,
            }),
          );
        }
      }
    }

    if (opts.kind === 'themes') {
      if (!THEME_ID_RE.test(opts.id)) {
        return err(
          makeError(
            'CONFIG_INVALID',
            `Invalid theme id "${opts.id}"; must match /^[a-z0-9][a-z0-9_-]{0,63}$/`,
          ),
        );
      }
      let parsedTheme: unknown;
      try {
        parsedTheme = JSON.parse(opts.content);
      } catch (cause) {
        return err(
          makeError(
            'CONFIG_INVALID',
            cause instanceof Error ? cause.message : 'Invalid JSON in theme config',
          ),
        );
      }
      const validated = validateThemeConfig(parsedTheme, { expectedId: opts.id });
      if (!validated.ok) {
        return err(makeError('CONFIG_INVALID', validated.diagnostics.map((d) => d.message).join('; ')));
      }
    }
    if (opts.kind === 'prompt-trees') {
      if (!THEME_ID_RE.test(opts.id)) {
        return err(
          makeError(
            'CONFIG_INVALID',
            `Invalid prompt-tree id "${opts.id}"; must match /^[a-z0-9][a-z0-9_-]{0,63}$/`,
          ),
        );
      }
      let parsedTree: unknown;
      try {
        parsedTree = JSON.parse(opts.content);
      } catch (cause) {
        return err(
          makeError(
            'CONFIG_INVALID',
            cause instanceof Error ? cause.message : 'Invalid JSON in prompt-tree config',
          ),
        );
      }
      if (!normalizeAssistantPromptTreeConfig(parsedTree, opts.id)) {
        return err(makeError('CONFIG_INVALID', 'PromptTree JSON must be an object with a "nodes" array'));
      }
    }

    let content = opts.content;
    let settings: Record<string, unknown> | undefined;
    if (
      opts.kind === 'settings' ||
      opts.kind === 'workspaces' ||
      opts.kind === 'work-types' ||
      (opts.kind === 'flows' && !opts.id.endsWith('.canvas'))
    ) {
      let raw: unknown;
      try {
        raw = JSON.parse(content);
      } catch {
        return err(makeError('CONFIG_INVALID', '配置文件必须是有效的 JSON'));
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return err(makeError('CONFIG_INVALID', '配置文件必须是对象'));
      const migrated = migrateConfigInMemory(opts.kind, raw as Record<string, unknown>);
      if (!migrated.ok) return err(makeError('CONFIG_INVALID', migrated.message));
      if (migrated.migratedFrom !== undefined) content = JSON.stringify(migrated.data, null, 2);
      if (opts.kind === 'settings') settings = migrated.data;
    }
    if (settings) {
      const data = settings;
      if (Array.isArray(data['globalResourceLocks']) && data['recoveryLockInitialized'] !== true) {
        data['recoveryLockInitialized'] = true;
        content = JSON.stringify(data, null, 2);
      }
      const engines = data['engines'];
      if (engines !== undefined && (!engines || typeof engines !== 'object' || Array.isArray(engines)))
        return err(makeError('CONFIG_INVALID', '引擎设置必须是对象'));
      const candidate = { ...this.snapshot.settings, ...data, engines: engines ?? {} } as SettingsConfig;
      if (!candidate.engines || typeof candidate.engines !== 'object')
        return err(makeError('CONFIG_INVALID', 'Invalid engine settings'));
      const fallback = candidate.defaultEngine ?? candidate.assistant?.engine ?? 'codex';
      const entries = engines && typeof engines === 'object' ? Object.entries(engines) : [];
      for (const [engine, entry] of [['global', data], ...entries] as const) {
        if (!entry || typeof entry !== 'object' || !('defaultModelConfig' in entry)) continue;
        if (!isModelConfig(entry.defaultModelConfig))
          return err(makeError('MODEL_PARAMETER_UNSUPPORTED', '默认模型参数格式错误', { engine }));
        if (
          'defaultModel' in entry &&
          entry.defaultModel &&
          entry.defaultModelConfig.model &&
          entry.defaultModel !== entry.defaultModelConfig.model
        )
          return err(makeError('CONFIG_CONFLICT', '新旧默认模型冲突', { engine }));
        const model =
          'defaultModel' in entry && typeof entry.defaultModel === 'string' ? entry.defaultModel : undefined;
        const check = this.validateModel(
          engine === 'global' ? fallback : (engine as EngineId),
          { ...(model ? { model } : {}), ...entry.defaultModelConfig },
          candidate,
        );
        if (!check.ok) return check;
      }
      const assistant = data['assistant'];
      if (assistant && typeof assistant === 'object' && 'modelConfig' in assistant) {
        if (!isModelConfig(assistant.modelConfig))
          return err(makeError('MODEL_PARAMETER_UNSUPPORTED', '助理模型参数无效'));
        if (
          'model' in assistant &&
          assistant.model &&
          assistant.modelConfig.model &&
          assistant.model !== assistant.modelConfig.model
        )
          return err(makeError('CONFIG_CONFLICT', '新旧助理模型冲突'));
        const selected = candidate.assistant;
        const check = this.validateModel(
          selected?.engine ?? fallback,
          { ...(selected?.model ? { model: selected.model } : {}), ...assistant.modelConfig },
          candidate,
        );
        if (!check.ok) return check;
      }
    }
    if (opts.kind === 'agents') {
      const fm = parseMarkdownFrontmatter(content);
      if (
        fm.ok &&
        (fm.value.data['modelProfiles'] !== undefined || fm.value.data['modelConfig'] !== undefined)
      ) {
        const entry = parseAgentMarkdown(opts.id, content, opts.layer ?? 'global', this.snapshot.settings, {
          homeDir: this.opts.homeDir,
          channel: this.opts.channel,
          generation: this.generation,
          modelCatalogFor: this.catalogFor,
          nowMs: Date.now(),
        });
        if (!entry.config) {
          const problem = entry.diagnostics.find((d) => d.severity === 'error');
          return err(
            makeError(
              (problem?.code as StudioError['code']) ?? 'MODEL_PROFILE_INVALID',
              problem?.message ?? '模型方案无效',
            ),
          );
        }
        for (const profile of entry.config.modelProfiles?.profiles ?? []) {
          const check = this.validateModel(profile.engine, profile.modelConfig, this.snapshot.settings);
          if (!check.ok) return check;
        }
        if (fm.value.data['modelProfiles'] !== undefined) {
          const normalized = content.replace(/\r\n/g, '\n');
          const end = normalized.indexOf('\n---', 4);
          const doc = parseDocument(normalized.slice(4, end));
          const layers = scope.value.agentLayers;
          const layer = opts.layer ?? 'global';
          const previous =
            layers?.[layer]?.find((a) => a.id === opts.id) ??
            (layer === 'workspace' ? layers?.global.find((a) => a.id === opts.id) : undefined) ??
            layers?.builtin.find((a) => a.id === opts.id);
          if (previous?.rawMarkdown) {
            const old = parseMarkdownFrontmatter(previous.rawMarkdown);
            if (old.ok) {
              // Profile switches and modal saves both serialize a fresh frontmatter block.
              const timeouts = old.value.data['timeouts'];
              if (timeouts && typeof timeouts === 'object') {
                for (const key of ['idleSec', 'hardSec']) {
                  if (key in timeouts && !doc.hasIn(['timeouts', key]))
                    doc.setIn(['timeouts', key], Reflect.get(timeouts, key));
                }
              }
              for (const [key, value] of Object.entries(old.value.data)) {
                if (
                  !doc.has(key) &&
                  ![
                    'engine',
                    'model',
                    'modelConfig',
                    'modelProfiles',
                    'description',
                    'tags',
                    'studioAccess',
                    'requiredLocks',
                    'assets',
                    'timeouts',
                  ].includes(key)
                )
                  doc.set(key, value);
              }
            }
          }
          doc.delete('modelConfig');
          doc.set('engine', entry.config.engine);
          if (entry.config.rawModel) doc.set('model', entry.config.rawModel);
          else doc.delete('model');
          content = `---\n${doc.toString().trimEnd()}${normalized.slice(end)}`;
        }
      }
    }
    const targetLayer = opts.layer ?? 'global';
    const matchRes = this.checkIfMatch(scope.value, opts.kind, opts.id, targetLayer, opts.ifMatch);
    if (!matchRes.ok) return matchRes;

    const targetRes = this.resolveTargetPath(opts.kind, opts.id, targetLayer, scope.value);
    if (!targetRes.ok) return targetRes;
    const targetPath = targetRes.value;
    if (opts.kind === 'settings' || opts.kind === 'workspaces') {
      const readable = this.checkReadable(opts.kind, targetPath);
      if (!readable.ok) return readable;
    }
    mkdirSync(dirname(targetPath), { recursive: true });
    const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
    const bytes = Buffer.from(content, opts.encoding ?? 'utf8');
    writeFileSync(tmpPath, bytes);
    renameSync(tmpPath, targetPath);

    const newEtag = sha256Hex(bytes);
    this.writeAudit('put', opts.kind, opts.id, opts.by);
    this.reload({ kind: opts.kind, id: opts.id, etag: newEtag, change: 'put' });
    return ok({ etag: newEtag });
  }

  deleteConfig(opts: {
    readonly kind: ConfigKind;
    readonly id: string;
    readonly ifMatch?: string;
    readonly layer?: 'global' | 'workspace';
    readonly workspaceId?: WorkspaceId;
    readonly by?: unknown;
  }): Result<void, StudioError> {
    const scope = this.writeScope(opts);
    if (!scope.ok) return scope;
    if (opts.kind === 'themes' && !THEME_ID_RE.test(opts.id)) {
      return err(
        makeError('CONFIG_INVALID', `Invalid theme id "${opts.id}"; must match /^[a-z0-9][a-z0-9_-]{0,63}$/`),
      );
    }
    const targetLayer = opts.layer ?? 'global';
    const matchRes = this.checkIfMatch(scope.value, opts.kind, opts.id, targetLayer, opts.ifMatch);
    if (!matchRes.ok) return matchRes;
    const targetRes = this.resolveTargetPath(opts.kind, opts.id, targetLayer, scope.value);
    if (!targetRes.ok) return targetRes;
    const targetPath = targetRes.value;

    if (opts.kind === 'assets') {
      const norm = opts.id.trim().replace(/\\/g, '/').replace(/^\/+/, '');
      const parts = norm.split('/').filter(Boolean);
      if (parts[0] === 'skills' && parts.length === 2) {
        const skillId = parts[1]!.endsWith('.md') ? parts[1]!.slice(0, -3) : parts[1]!;
        const skillDir = dirname(targetPath);
        if (existsSync(skillDir)) {
          rmSync(skillDir, { recursive: true, force: true });
        }
        const flatSkillFile = join(dirname(skillDir), `${skillId}.md`);
        if (existsSync(flatSkillFile)) {
          rmSync(flatSkillFile, { force: true });
        }
      } else if (existsSync(targetPath)) {
        rmSync(targetPath, { force: true });
      }
    } else if (existsSync(targetPath)) {
      rmSync(targetPath, { force: true });
    }
    this.writeAudit('delete', opts.kind, opts.id, opts.by);
    this.reload({ kind: opts.kind, id: opts.id, etag: '', change: 'delete' });
    return ok(undefined);
  }

  validateConfigContent(kind?: ConfigKind, content?: string): readonly ConfigDiagnostic[] {
    if (kind === 'agents' && content !== undefined) {
      const fm = parseMarkdownFrontmatter(content);
      const id = fm.ok && typeof fm.value.data['id'] === 'string' ? fm.value.data['id'] : 'preview';
      return parseAgentMarkdown(id, content, 'workspace', this.snapshot.settings, {
        homeDir: this.opts.homeDir,
        channel: this.opts.channel,
        generation: this.generation,
        nowMs: Date.now(),
      }).diagnostics;
    }
    if (kind === 'flows' && content !== undefined) {
      return validateFlowJsonContent({
        content,
        compileEnv: snapshotToCompileEnv(this.snapshot),
      }).diagnostics;
    }
    if (kind) {
      return this.snapshot.diagnostics.filter((d) => d.kind === kind);
    }
    return this.snapshot.diagnostics;
  }

  private writeAudit(op: 'put' | 'delete', kind: ConfigKind, id: string, by?: unknown): void {
    const logDir = join(this.opts.runtimeDir, 'logs');
    mkdirSync(logDir, { recursive: true });
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      op,
      kind,
      id,
      ...(by !== undefined ? { by } : {}),
    });
    appendFileSync(join(logDir, 'config-audit.jsonl'), `${line}\n`, 'utf8');
  }
}
