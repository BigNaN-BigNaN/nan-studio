import type { BlobStore, EngineDriver, EngineRegistry } from '@nan-studio/engine';
import type { ProviderClient } from '@nan-studio/native-loop';
import type { EngineId, EngineModelsResult, EngineStatus, Result, StudioError } from '@nan-studio/protocol';
import { err, makeError, ok } from '@nan-studio/protocol';
import type { ConfigSnapshot } from '../config/loader.js';
import type { ProcessRegistry } from '../store/process-registry.js';
import { agyAdapter, codebuddyAdapter, codexAdapter, cursorAdapter } from './external/adapters.js';
import { ExternalCliDriver } from './external/driver.js';
import { NativeDriverAdapter } from './native-adapter.js';

export class DefaultEngineRegistry implements EngineRegistry {
  private readonly drivers = new Map<EngineId, EngineDriver>();

  constructor(opts: {
    readonly runtimeDir: string;
    readonly blobs: BlobStore;
    readonly getSnapshot: () => ConfigSnapshot;
    readonly processes?: ProcessRegistry;
    readonly fakeNativeProvider?: ProviderClient;
  }) {
    const extOpts = {
      runtimeDir: opts.runtimeDir,
      blobs: opts.blobs,
      getSnapshot: opts.getSnapshot,
      ...(opts.processes ? { processes: opts.processes } : {}),
    };
    this.drivers.set('agy', new ExternalCliDriver(agyAdapter, extOpts));
    this.drivers.set('cursor', new ExternalCliDriver(cursorAdapter, extOpts));
    this.drivers.set('codebuddy', new ExternalCliDriver(codebuddyAdapter, extOpts));
    this.drivers.set('codex', new ExternalCliDriver(codexAdapter, extOpts));
    this.drivers.set('native', new NativeDriverAdapter(opts.getSnapshot, opts.fakeNativeProvider));
  }

  register(driver: EngineDriver): void {
    this.drivers.set(driver.id, driver);
  }

  get(id: EngineId): EngineDriver | undefined {
    return this.drivers.get(id);
  }

  invalidate(id?: EngineId): void {
    if (id) {
      const driver = this.drivers.get(id);
      if (driver instanceof ExternalCliDriver) {
        driver.invalidateProbeCache();
      }
      return;
    }
    for (const driver of this.drivers.values()) {
      if (driver instanceof ExternalCliDriver) {
        driver.invalidateProbeCache();
      }
    }
  }

  async getModels(id: EngineId, refresh = false): Promise<Result<EngineModelsResult, StudioError>> {
    const driver = this.drivers.get(id);
    if (!driver) {
      return err(makeError('ENGINE_NOT_FOUND', `未注册执行引擎 "${id}"`));
    }
    if (driver instanceof ExternalCliDriver) {
      return ok(await driver.getModels(refresh));
    }
    const st = await driver.probe();
    const modelOptions = st.modelOptions ?? st.models.map((m) => ({ id: m, label: m }));
    return ok({
      engine: st.id,
      models: st.models,
      modelOptions,
      ...(st.defaultModel !== undefined ? { defaultModel: st.defaultModel } : {}),
    });
  }

  async list(probe = false): Promise<readonly EngineStatus[]> {
    const entries = [...this.drivers.values()];
    return Promise.all(entries.map((d) => (d instanceof ExternalCliDriver ? d.probe(probe) : d.probe())));
  }

  listCached(): readonly EngineStatus[] {
    const out: EngineStatus[] = [];
    for (const d of this.drivers.values()) {
      if (d instanceof ExternalCliDriver) {
        const st = d.getCachedStatus();
        if (st) out.push(st);
      } else if (d instanceof NativeDriverAdapter) {
        out.push(d.probeSync());
      }
    }
    return out;
  }
}
