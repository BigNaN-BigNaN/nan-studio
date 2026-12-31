import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

const root = import.meta.dirname;

const sharedAliases = {
  '@nan-studio/protocol': resolve(root, 'packages/protocol/src/index.ts'),
  '@nan-studio/core': resolve(root, 'packages/core/src/index.ts'),
  '@nan-studio/engine/testing': resolve(root, 'packages/engine/src/testing/index.ts'),
  '@nan-studio/engine': resolve(root, 'packages/engine/src/index.ts'),
  '@nan-studio/sys-ops': resolve(root, 'packages/sys-ops/src/index.ts'),
  '@nan-studio/native-loop': resolve(root, 'packages/native-loop/src/index.ts'),
  '@nan-studio/runtime': resolve(root, 'packages/runtime/src/index.ts'),
  '@nan-studio/server': resolve(root, 'packages/server/src/index.ts'),
  '@nan-studio/client': resolve(root, 'packages/client/src/index.ts'),
  '@nan-studio/test-sandbox': resolve(root, 'tests/sandbox/src/index.ts'),
};

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias: sharedAliases },
        test: {
          name: 'protocol',
          include: ['packages/protocol/src/**/*.test.ts'],
        },
      },
      {
        resolve: { alias: sharedAliases },
        test: {
          name: 'core',
          include: ['packages/core/src/**/*.test.ts'],
        },
      },
      {
        resolve: { alias: sharedAliases },
        test: {
          name: 'engine',
          include: ['packages/engine/src/**/*.test.ts'],
        },
      },
      {
        resolve: { alias: sharedAliases },
        test: {
          name: 'sys-ops',
          include: ['packages/sys-ops/src/**/*.test.ts'],
          testTimeout: 60000,
        },
      },
      {
        resolve: { alias: sharedAliases },
        test: {
          name: 'native-loop',
          include: ['packages/native-loop/src/**/*.test.ts'],
        },
      },
      {
        resolve: { alias: sharedAliases },
        test: {
          name: 'runtime',
          include: ['packages/runtime/src/**/*.test.ts'],
          testTimeout: 30000,
        },
      },
      {
        resolve: { alias: sharedAliases },
        test: {
          name: 'server',
          include: ['packages/server/src/**/*.test.ts'],
          testTimeout: 60000,
        },
      },
      {
        resolve: { alias: sharedAliases },
        test: {
          name: 'client',
          include: ['packages/client/src/**/*.test.ts'],
        },
      },
      {
        resolve: { alias: sharedAliases },
        test: {
          name: 'cli',
          include: ['apps/cli/src/**/*.test.ts'],
        },
      },
      {
        resolve: { alias: sharedAliases },
        test: {
          name: 'web',
          include: ['apps/web/src/**/*.test.ts'],
        },
      },
      {
        resolve: { alias: sharedAliases },
        test: {
          name: 'e2e',
          include: ['tests/e2e/**/*.e2e.test.ts'],
          testTimeout: 60000,
          hookTimeout: 30000,
          fileParallelism: false,
          // These start real servers and browsers with tight waits, so they run after everything else.
          sequence: { groupOrder: 1 },
        },
      },
    ],
  },
});
