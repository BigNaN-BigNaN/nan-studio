import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BlobStore, PromptAssembleRequest } from '@nan-studio/engine';
import type { AgentConfig } from '@nan-studio/protocol';
import { asAgentId, asAgentRef, asNodeId, asTurnId, asWorkId } from '@nan-studio/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfigSnapshot } from '../../config/loader.js';
import { FsBlobStore } from '../../store/blob-store.js';
import { DefaultPromptAssembler } from './prompt-assembler.js';

const temps: string[] = [];

function makeTempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'nan-pa-resume-'));
  temps.push(dir);
  mkdirSync(join(dir, 'config'), { recursive: true });
  return dir;
}

function makeMemoryBlobs(): BlobStore {
  let seq = 0;
  return {
    async put(bytes: Uint8Array, mime: string) {
      seq += 1;
      return { mime, size: bytes.byteLength, sha256: `sha_${seq}` };
    },
    async get() {
      return null;
    },
  };
}

function makeAgent(): AgentConfig {
  return {
    schemaVersion: 1,
    id: asAgentId('ns-core-dev'),
    name: 'Core Dev',
    engine: 'agy',
    permission: { mode: 'auto' },
    timeouts: { idleSec: 1800, hardSec: null },
    studioAccess: [],
    requiredLocks: [],
    personaRef: { mime: 'text/plain', size: 1, sha256: 'sha_0' },
    persona: 'PERSONA_MARKER_DO_NOT_REPEAT',
    layer: 'workspace',
  };
}

function makeReq(
  overrides: Partial<PromptAssembleRequest> & { cause?: 'initial' | 'retry' | 'reject' },
): PromptAssembleRequest {
  const { cause = 'initial', ...rest } = overrides;
  return {
    input: {
      work: { id: asWorkId('work_1'), title: 'Test Work', goal: 'Fix bug X' },
      node: { id: asNodeId('fix_core'), name: 'Fix Core', attempt: 1, cause, turnId: asTurnId('turn_1') },
      executor: {
        kind: 'agent',
        agentRef: asAgentRef('ns-core-dev'),
        prompt: { template: 'Review feedback:\n{{inputs.code_review.summary}}' },
      },
      inputs: {
        code_review: { kind: 'output', nodeId: asNodeId('code_review'), summary: 'R-1: fix null check' },
      },
      feedback: [{ reason: 'Please add test', atMs: 1000 }],
    },
    session: 'new',
    systemPromptMode: 'fold_into_prompt',
    agent: makeAgent(),
    ...rest,
  };
}

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop()!, { recursive: true, force: true });
  }
});

describe('DefaultPromptAssembler resumed session handling', () => {
  it('[WORK-B11] expands mixed task capsules before binding flow inputs and fails closed for missing assets', async () => {
    const home = makeTempHome();
    const dir = join(home, 'config', 'assets', 'prompts');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'review.md'),
      '---\nschemaVersion: 1\nname: 核验\nkind: prompt\n---\n检查{{:内容}}',
    );
    const snap = loadConfigSnapshot({ homeDir: home, channel: 'dev', generation: 1, nowMs: 1000 });
    const assembler = new DefaultPromptAssembler(makeMemoryBlobs(), () => snap);
    const req = makeReq({});
    const run = (template: string) =>
      assembler.assemble({
        ...req,
        input: {
          ...req.input,
          executor: { kind: 'agent', agentRef: asAgentRef('ns-core-dev'), prompt: { template } },
        },
      });
    const out = await run(
      '先{{prompt:review | ["边界"]}}再{{prompt:review | ["交付"]}}。{{inputs.code_review.summary}}',
    );
    expect(out.prompt).toContain('先检查边界再检查交付。R-1: fix null check');
    await expect(run('{{prompt:unknown}}')).rejects.toThrow('unknown');
  });
  it('resolves the workspace path placeholder to the directory of the current turn', async () => {
    const snap = loadConfigSnapshot({ homeDir: makeTempHome(), channel: 'dev', generation: 1, nowMs: 1000 });
    const assembler = new DefaultPromptAssembler(makeMemoryBlobs(), () => snap);
    const agent = { ...makeAgent(), persona: '工作区根路径：{{workspace.path}}' };
    for (const systemPromptMode of ['native', 'fold_into_prompt'] as const) {
      const out = await assembler.assemble(makeReq({ agent, systemPromptMode, cwd: 'D:/trees/lease_1' }));
      expect(out.systemPrompt ?? out.prompt).toContain('工作区根路径：D:/trees/lease_1');
    }
  });
  it('includes persona on new sessions and omits persona/rules/skills on continueFrom resumed sessions', async () => {
    const home = makeTempHome();
    const snap = loadConfigSnapshot({ homeDir: home, channel: 'dev', generation: 1, nowMs: 1000 });
    const assembler = new DefaultPromptAssembler(makeMemoryBlobs(), () => snap);

    const newRes = await assembler.assemble(makeReq({ session: 'new', cause: 'initial' }));
    expect(newRes.prompt).toContain('PERSONA_MARKER_DO_NOT_REPEAT');
    expect(newRes.prompt).toContain('R-1: fix null check');

    const resumedRes = await assembler.assemble(makeReq({ session: 'resumed', cause: 'initial' }));
    expect(resumedRes.prompt).not.toContain('PERSONA_MARKER_DO_NOT_REPEAT');
    expect(resumedRes.prompt).toContain('Review feedback:\nR-1: fix null check');
  });

  it('[WORK-G06] stores the exact long input and supplies a readable original when over budget', async () => {
    const home = makeTempHome();
    const snap = loadConfigSnapshot({ homeDir: home, channel: 'test', generation: 1, nowMs: 1000 });
    const blobs = new FsBlobStore(home);
    const assembler = new DefaultPromptAssembler(blobs, () => snap);
    const req = makeReq({});
    const full = `${'长'.repeat(30000)}末尾条件$&{{feedback}}`;
    const assemble = (summary: string) =>
      assembler.assemble({
        ...req,
        input: {
          ...req.input,
          inputs: {
            code_review: { kind: 'output', nodeId: asNodeId('review'), summary },
            previous: { kind: 'output', nodeId: asNodeId('previous'), summary: '隐式依赖末尾' },
          },
        },
      });
    const normal = await assemble(full);
    expect(normal.prompt).toContain(full);
    expect(normal.prompt).toContain('隐式依赖末尾');
    expect(new TextDecoder().decode((await blobs.get(normal.inputRef.sha256))!)).toBe(normal.prompt);
    const large = await assemble(full.repeat(3));
    const ref = large.inputRef.deliveries[0]!;
    expect(ref.excerpt).toBe(true);
    expect(large.prompt).toContain(blobs.localTextPath(ref.original.sha256));
    expect(new TextDecoder().decode((await new FsBlobStore(home).get(ref.original.sha256))!)).toBe(
      full.repeat(3),
    );
  });

  it('preserves reject and retry resumed prompt behavior', async () => {
    const home = makeTempHome();
    const snap = loadConfigSnapshot({ homeDir: home, channel: 'dev', generation: 1, nowMs: 1000 });
    const assembler = new DefaultPromptAssembler(makeMemoryBlobs(), () => snap);

    const rejectRes = await assembler.assemble(makeReq({ session: 'resumed', cause: 'reject' }));
    expect(rejectRes.prompt).toContain('Previous output was rejected');
    expect(rejectRes.prompt).toContain('Please add test');
    expect(rejectRes.prompt).not.toContain('PERSONA_MARKER_DO_NOT_REPEAT');

    const retryRes = await assembler.assemble(makeReq({ session: 'resumed', cause: 'retry' }));
    expect(retryRes.prompt).toContain('Previous attempt failed');
    expect(retryRes.prompt).toContain('R-1: fix null check');
    expect(retryRes.prompt).not.toContain('PERSONA_MARKER_DO_NOT_REPEAT');
  });
});
