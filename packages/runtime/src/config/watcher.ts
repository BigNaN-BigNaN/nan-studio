import {
  appendFileSync,
  existsSync,
  type FSWatcher,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  watch,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type {
  ConfigChangeNotification,
  ConfigDiagnostic,
  ConfigKind,
  Result,
  RuntimeChannel,
  StudioError,
  Unsubscribe,
  WorkspaceId,
} from '@nan-studio/protocol';
import {
  err,
  makeError,
  normalizeAssistantPromptTreeConfig,
  ok,
  THEME_ID_RE,
  validateThemeConfig,
} from '@nan-studio/protocol';
import {
  type ConfigSnapshot,
  loadConfigSnapshot,
  resolveWorkspaceConfigDir,
  sha256Hex,
  snapshotToCompileEnv,
  validateFlowJsonContent,
} from './loader.js';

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
    layer: 'global' | 'workspace' = 'global',
  ): Result<string, StudioError> {
    const activeWs = this.snapshot.activeWorkspaceId
      ? this.snapshot.workspacesById.get(this.snapshot.activeWorkspaceId)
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
    return hit ? (hit.etag ?? hit.sha256) : undefined;
  }

  private getCurrentEtag(kind: ConfigKind, id: string, layer?: 'global' | 'workspace'): string | undefined {
    if (kind === 'settings') return this.snapshot.settingsEtag;
    if (kind === 'workspaces') return this.snapshot.workspacesEtag;
    if (kind === 'agents') {
      const list = layer ? (this.snapshot.agentLayers?.[layer] ?? []) : this.snapshot.agents;
      return list.find((a) => a.id === id)?.etag;
    }
    if (kind === 'assets') {
      const list = layer ? (this.snapshot.assetLayers?.[layer] ?? []) : this.snapshot.assets;
      return this.findAssetEtag(list, id);
    }
    if (kind === 'flows') {
      if (id.endsWith('.canvas')) {
        const flowId = id.slice(0, -'.canvas'.length);
        return this.snapshot.flowsById.get(flowId)?.canvasEtag;
      }
      return this.snapshot.flowsById.get(id)?.etag;
    }
    if (kind === 'work-types') return this.snapshot.workTypesById.get(id)?.etag;
    if (kind === 'prompt-trees') {
      const list = layer ? (this.snapshot.promptTreeLayers?.[layer] ?? []) : this.snapshot.promptTrees;
      return list.find((t) => t.id === id)?.etag;
    }
    if (kind === 'themes') return this.snapshot.themesById.get(id)?.etag;
    return undefined;
  }

  putConfig(opts: {
    readonly kind: ConfigKind;
    readonly id: string;
    readonly content: string;
    readonly ifMatch?: string;
    readonly layer?: 'global' | 'workspace';
    readonly by?: unknown;
  }): Result<{ readonly etag: string }, StudioError> {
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
          compileEnv: snapshotToCompileEnv(this.snapshot),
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

    const curEtag = this.getCurrentEtag(opts.kind, opts.id, opts.layer);
    if (
      opts.ifMatch !== undefined &&
      curEtag !== undefined &&
      opts.ifMatch !== '*' &&
      opts.ifMatch !== curEtag
    ) {
      return err(
        makeError('CONFIG_CONFLICT', `If-Match mismatch: expected ${curEtag}, got ${opts.ifMatch}`, {
          expectedEtag: curEtag,
        }),
      );
    }

    const targetRes = this.resolveTargetPath(opts.kind, opts.id, opts.layer ?? 'global');
    if (!targetRes.ok) return targetRes;
    const targetPath = targetRes.value;
    mkdirSync(dirname(targetPath), { recursive: true });
    const tmpPath = `${targetPath}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(tmpPath, opts.content, 'utf8');
    renameSync(tmpPath, targetPath);

    const newEtag = sha256Hex(opts.content);
    this.writeAudit('put', opts.kind, opts.id, opts.by);
    this.reload({ kind: opts.kind, id: opts.id, etag: newEtag, change: 'put' });
    return ok({ etag: newEtag });
  }

  deleteConfig(opts: {
    readonly kind: ConfigKind;
    readonly id: string;
    readonly ifMatch?: string;
    readonly layer?: 'global' | 'workspace';
    readonly by?: unknown;
  }): Result<void, StudioError> {
    if (opts.kind === 'themes' && !THEME_ID_RE.test(opts.id)) {
      return err(
        makeError('CONFIG_INVALID', `Invalid theme id "${opts.id}"; must match /^[a-z0-9][a-z0-9_-]{0,63}$/`),
      );
    }
    const curEtag = this.getCurrentEtag(opts.kind, opts.id, opts.layer);
    if (
      opts.ifMatch !== undefined &&
      curEtag !== undefined &&
      opts.ifMatch !== '*' &&
      opts.ifMatch !== curEtag
    ) {
      return err(
        makeError('CONFIG_CONFLICT', `If-Match mismatch: expected ${curEtag}, got ${opts.ifMatch}`, {
          expectedEtag: curEtag,
        }),
      );
    }
    const targetRes = this.resolveTargetPath(opts.kind, opts.id, opts.layer ?? 'global');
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
