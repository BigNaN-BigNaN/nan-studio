import type { ConfigKind } from '@nan-studio/protocol';

export type MigratorStep = (raw: Record<string, unknown>) => Record<string, unknown>;

export const CURRENT_CONFIG_SCHEMA: Readonly<Record<ConfigKind, number>> = {
  settings: 2,
  workspaces: 2,
  agents: 1,
  flows: 2,
  assets: 1,
  'work-types': 2,
  themes: 1,
  wishes: 1,
  'prompt-trees': 1,
};

const MIGRATORS: Readonly<Record<ConfigKind, Readonly<Record<number, MigratorStep>>>> = {
  settings: {},
  workspaces: {},
  agents: {},
  flows: {},
  assets: {},
  'work-types': {},
  themes: {},
  wishes: {},
  'prompt-trees': {},
};

export type MigrateResult =
  | { readonly ok: true; readonly data: Record<string, unknown>; readonly migratedFrom?: number }
  | {
      readonly ok: false;
      readonly code: 'CONFIG_SCHEMA_INVALID' | 'CONFIG_VERSION_TOO_NEW';
      readonly message: string;
    };

/**
 * In-memory stepwise migration chain `n -> n+1` without writing back to disk (D68).
 */
export function migrateConfigInMemory(kind: ConfigKind, raw: Record<string, unknown>): MigrateResult {
  const currentMax = CURRENT_CONFIG_SCHEMA[kind];
  const rawVer = raw['schemaVersion'];
  const version = rawVer === undefined ? 1 : rawVer;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    return {
      ok: false,
      code: 'CONFIG_SCHEMA_INVALID',
      message: `Invalid schemaVersion "${String(rawVer)}" for ${kind}`,
    };
  }
  if (version > currentMax) {
    return {
      ok: false,
      code: 'CONFIG_VERSION_TOO_NEW',
      message: `Config ${kind} schemaVersion ${version} is newer than supported ${currentMax}`,
    };
  }
  if (version === currentMax) {
    return { ok: true, data: { ...raw, schemaVersion: version } };
  }

  let cur: Record<string, unknown> = { ...raw };
  let v = version;
  while (v < currentMax) {
    const step = MIGRATORS[kind][v];
    if (step) {
      cur = step(cur);
    }
    v += 1;
    cur['schemaVersion'] = v;
  }
  return { ok: true, data: cur, migratedFrom: version };
}
