import { execSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { defineConfig } from 'tsdown';

const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
let gitSha = 'dev';
try {
  gitSha = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
} catch {
  gitSha = 'nogit';
}

const promptDir = 'packages/runtime/resources/builtin/assets/prompts';
const prompts = Object.fromEntries(
  readdirSync(promptDir)
    .filter((f) => f.endsWith('.md'))
    .map((f) => [f.slice(0, -3), readFileSync(`${promptDir}/${f}`, 'utf8').replace(/\r\n/g, '\n')]),
);

const shared = {
  format: ['esm'] as const,
  platform: 'node' as const,
  target: 'node24' as const,
  outDir: 'dist',
  clean: false,
  dts: false,
  noExternal: [/^@nan-studio\//, 'yaml', 'zod', 'ws', 'cross-spawn', 'which', 'smol-toml', 'jsonc-parser'],
  external: ['node:sqlite'],
  alias: {
    'jsonc-parser': createRequire(import.meta.url).resolve('jsonc-parser/lib/esm/main.js', {
      paths: ['./packages/runtime'],
    }),
  },
  inputOptions: {
    transform: {
      define: {
        __NAN_BUILTIN_PROMPTS__: JSON.stringify(JSON.stringify(prompts)),
        __NAN_BUILD_CHANNEL__: JSON.stringify(process.env['NAN_BUILD_CHANNEL'] ?? 'prod'),
        __NAN_BUILD_VERSION__: JSON.stringify(pkg.version),
        __NAN_BUILD_ID__: JSON.stringify(`${pkg.version}-${gitSha}`),
      },
    },
  },
};

export default defineConfig([
  { ...shared, entry: { cli: 'apps/cli/src/main.ts' } },
  { ...shared, entry: { sys: 'packages/sys-ops/src/cli.ts' } },
  { ...shared, entry: { server: 'packages/server/src/bin.ts' } },
]);
