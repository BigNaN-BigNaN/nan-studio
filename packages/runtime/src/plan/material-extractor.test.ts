import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StudioEngine } from '@nan-studio/engine';
import type { RunId, RunState, Transcript, WorkId, WorkState, WorkspaceId } from '@nan-studio/protocol';
import { asAgentId, asRunId, asTurnId, asWorkId, asWorkspaceId, ok } from '@nan-studio/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import type { ReviewService } from '../review/service.js';
import { FsBlobStore } from '../store/blob-store.js';
import type { JsonlStreamStore } from '../store/stream-store.js';
import type { DefaultWorkspaceOps } from '../workspace/ops.js';
import { MaterialExtractionService } from './material-extractor.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('MaterialExtractionService', () => {
  it.each(['paragraphs', 'stream', 'legacy'])(
    '[PLAN-B03] fixed turn snapshot preserves original paragraphs (streaming %s)',
    async (streaming) => {
      const runtimeDir = makeTempDir('nan-mat-turn-');
      const blobs = new FsBlobStore(runtimeDir);
      const streamStore = {
        read: async () =>
          streaming === 'legacy'
            ? [
                { kind: 'text', data: '第一段分析' },
                { kind: 'text', data: '第二段结论' },
              ]
            : [],
      } as unknown as JsonlStreamStore;

      const inputRef = await blobs.put(Buffer.from('请总结架构边界', 'utf8'), 'text/plain');
      const transcript: Transcript = {
        turnId: asTurnId('turn-done'),
        ...(streaming === 'stream' ? { finalText: '已核对协议字段应为 `kind`。\n\n第二段' } : {}),
        parts: [
          { kind: 'text', text: '第一段分析' },
          { kind: 'text', text: '第二段结论' },
        ],
      };
      const transcriptRef = await blobs.put(
        Buffer.from(JSON.stringify(transcript), 'utf8'),
        'application/json',
      );

      const run: RunState = {
        id: asRunId('run-1'),
        title: '架构讨论',
        origin: { kind: 'chat', agentId: asAgentId('assistant'), workspaceId: asWorkspaceId('ws-1') },
        config: {
          engine: 'native',
          model: 'test-model',
          permission: { mode: 'read_only' },
          workspaceId: asWorkspaceId('ws-1'),
          cwd: runtimeDir,
          capabilities: {
            resume: false,
            permissionModes: ['read_only'],
            images: 'none',
            toolFilter: 'none',
            systemPrompt: 'native',
            mcp: 'native',
          },
        },
        sessionId: null,
        status: 'idle',
        turns: [
          {
            turnId: asTurnId('turn-done'),
            index: 0,
            origin: { kind: 'chat' },
            status: 'completed',
            session: 'new',
            model: 'test-model',
            permission: { mode: 'read_only' },
            inputRef,
            startedAtMs: 1000,
            endedAtMs: 2000,
            transcriptRef,
          },
          {
            turnId: asTurnId('turn-running'),
            index: 1,
            origin: { kind: 'chat' },
            status: 'running',
            session: 'resumed',
            model: 'test-model',
            permission: { mode: 'read_only' },
            inputRef,
            startedAtMs: 3000,
          },
        ],
        activeTurnId: asTurnId('turn-running'),
        redirects: {},
        pendingPermission: null,
        lastSeq: 0,
        createdAtMs: 1000,
        updatedAtMs: 3000,
      };

      const engine = {
        host: {
          getRun: (id: RunId) => (id === run.id ? run : undefined),
          getWork: () => undefined,
          getLease: () => undefined,
        },
      } as unknown as StudioEngine;

      const svc = new MaterialExtractionService({
        engine,
        blobs,
        streamStore,
        review: {} as ReviewService,
        workspaceOps: {} as DefaultWorkspaceOps,
        getWorkspaceRoot: () => undefined,
        nowMs: () => 5000,
      });

      const okRes = await svc.extract({
        kind: 'turn',
        runId: run.id,
        turnId: asTurnId('turn-done'),
      });
      expect(okRes.ok).toBe(true);
      if (okRes.ok) {
        expect(okRes.value.title).toBe('对话轮次 #1');
        expect(okRes.value.createdAtMs).toBe(5000);
        expect(okRes.value.source.kind).toBe('turn');
        expect(okRes.value.snapshot).toEqual({
          kind: 'turn',
          userPrompt: '请总结架构边界',
          assistantText:
            streaming === 'legacy'
              ? '第一段分析第二段结论'
              : streaming === 'stream'
                ? '已核对协议字段应为 `kind`。\n\n第二段'
                : '第一段分析\n\n第二段结论',
          partCount: 2,
          truncated: false,
        });
        expect(okRes.value.source.snapshotHash).toMatch(/^[a-f0-9]{64}$/);
      }

      const runningRes = await svc.extract({
        kind: 'turn',
        runId: run.id,
        turnId: asTurnId('turn-running'),
      });
      expect(runningRes.ok).toBe(false);
      if (!runningRes.ok) {
        expect(runningRes.error.code).toBe('INVALID_STATE_TRANSITION');
      }

      const missingRun = await svc.extract({
        kind: 'turn',
        runId: asRunId('missing-run'),
        turnId: asTurnId('turn-done'),
      });
      expect(missingRun.ok).toBe(false);
      if (!missingRun.ok) {
        expect(missingRun.error.code).toBe('RUN_NOT_FOUND');
      }
    },
  );

  it('extracts artifact files safely, blocks path traversal, and pins immutable blob versions', async () => {
    const runtimeDir = makeTempDir('nan-mat-art-rt-');
    const wsDir = makeTempDir('nan-mat-art-ws-');
    const blobs = new FsBlobStore(runtimeDir);
    const streamStore = { read: async () => [] } as unknown as JsonlStreamStore;

    mkdirSync(join(wsDir, 'docs'), { recursive: true });
    writeFileSync(join(wsDir, 'docs', 'summary.md'), '# 产物结论\n\n版本 v1', 'utf8');

    const engine = {
      host: {
        getRun: () => undefined,
        getWork: () => undefined,
        getLease: () => undefined,
      },
    } as unknown as StudioEngine;

    const svc = new MaterialExtractionService({
      engine,
      blobs,
      streamStore,
      review: {} as ReviewService,
      workspaceOps: {} as DefaultWorkspaceOps,
      getWorkspaceRoot: (id: WorkspaceId) => (id === asWorkspaceId('ws-1') ? wsDir : undefined),
      nowMs: () => 6000,
    });

    const fileRes = await svc.extract({
      kind: 'artifact',
      workspaceId: asWorkspaceId('ws-1'),
      path: 'docs/summary.md',
    });
    expect(fileRes.ok).toBe(true);
    if (!fileRes.ok) return;

    expect(fileRes.value.title).toBe('summary.md');
    expect(fileRes.value.source.kind).toBe('artifact');
    expect(fileRes.value.snapshot).toEqual({
      kind: 'artifact',
      text: '# 产物结论\n\n版本 v1',
      binary: false,
      truncated: false,
    });

    // Modifying the workspace file afterwards does not mutate the pinned blob snapshot
    writeFileSync(join(wsDir, 'docs', 'summary.md'), '# 产物结论\n\n版本 v2', 'utf8');
    const pinnedRes = await svc.extract({
      kind: 'artifact',
      sha256: fileRes.value.source.snapshotHash,
      path: 'docs/summary.md',
    });
    expect(pinnedRes.ok).toBe(true);
    if (pinnedRes.ok) {
      expect(pinnedRes.value.snapshot).toEqual({
        kind: 'artifact',
        text: '# 产物结论\n\n版本 v1',
        binary: false,
        truncated: false,
      });
    }

    // Path traversal is blocked
    const escapeRes = await svc.extract({
      kind: 'artifact',
      workspaceId: asWorkspaceId('ws-1'),
      path: '../outside.txt',
    });
    expect(escapeRes.ok).toBe(false);
    if (!escapeRes.ok) {
      expect(escapeRes.error.code).toBe('INVALID_COMMAND_PAYLOAD');
    }
  });

  it('extracts code diff snapshots by workId and rejects empty diffs', async () => {
    const runtimeDir = makeTempDir('nan-mat-diff-');
    const blobs = new FsBlobStore(runtimeDir);
    const streamStore = { read: async () => [] } as unknown as JsonlStreamStore;

    const work: WorkState = {
      id: asWorkId('work-1'),
      title: 'Test Work',
      status: 'completed',
      workspaces: {},
      nodes: {},
      edges: [],
    } as unknown as WorkState;

    const emptyWork: WorkState = {
      ...work,
      id: asWorkId('work-empty'),
    };

    const engine = {
      host: {
        getRun: () => undefined,
        getWork: (id: WorkId) => (id === work.id ? work : id === emptyWork.id ? emptyWork : undefined),
        getLease: () => undefined,
      },
    } as unknown as StudioEngine;

    const review = {
      getWorkDiffSummary: async (opts: { readonly work: WorkState }) => {
        if (opts.work.id === emptyWork.id) {
          return ok({ relPath: '.', leftLabel: 'main', rightLabel: 'worktree', files: [] });
        }
        return ok({
          relPath: '.',
          leftLabel: 'main',
          rightLabel: 'nan/feat',
          files: [
            {
              path: 'src/app.ts',
              status: 'modified',
              insertions: 12,
              deletions: 3,
              binary: false,
            },
          ],
        });
      },
      getWorkDiffFile: async () =>
        ok({
          relPath: '.',
          path: 'src/app.ts',
          patch: '@@ -1,3 +1,12 @@\n+export const x = 1;',
          byteSize: 38,
        }),
    } as unknown as ReviewService;

    const svc = new MaterialExtractionService({
      engine,
      blobs,
      streamStore,
      review,
      workspaceOps: {} as DefaultWorkspaceOps,
      getWorkspaceRoot: () => undefined,
      nowMs: () => 7000,
    });

    const diffRes = await svc.extract({
      kind: 'diff',
      workId: work.id,
      path: 'src/app.ts',
    });
    expect(diffRes.ok).toBe(true);
    if (diffRes.ok) {
      expect(diffRes.value.title).toBe('改动: src/app.ts');
      expect(diffRes.value.source.kind).toBe('diff');
      expect(diffRes.value.snapshot).toEqual({
        kind: 'diff',
        files: [
          {
            path: 'src/app.ts',
            status: 'modified',
            insertions: 12,
            deletions: 3,
            binary: false,
          },
        ],
        patch: '@@ -1,3 +1,12 @@\n+export const x = 1;',
        totalInsertions: 12,
        totalDeletions: 3,
        truncated: false,
      });
    }

    const group = await svc.extract({ kind: 'diff', workId: work.id });
    expect(group).toMatchObject({
      ok: true,
      value: { snapshot: { patch: expect.stringContaining('+export const x = 1;') } },
    });
    const emptyRes = await svc.extract({
      kind: 'diff',
      workId: emptyWork.id,
    });
    expect(emptyRes.ok).toBe(false);
    if (!emptyRes.ok) {
      expect(emptyRes.error.code).toBe('INVALID_COMMAND_PAYLOAD');
    }
  });
});
