import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BlobStore, PromptAssembleRequest } from '@nan-studio/engine';
import type { AgentConfig } from '@nan-studio/protocol';
import { asAgentId, asAgentRef, asNodeId, asTurnId, asWorkId } from '@nan-studio/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfigSnapshot } from '../config/loader.js';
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
