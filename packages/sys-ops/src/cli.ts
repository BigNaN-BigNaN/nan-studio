#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as envOps from './env.js';
import { assertPlainObject, type SysOpResult, SysOpUsageError } from './envelope.js';
import * as fsOps from './fs.js';
import * as gitOps from './git.js';
import * as procOps from './proc.js';

export type SysOpHandler = (payload: Record<string, unknown>) => Promise<SysOpResult<unknown>>;

function kebabToCamel(name: string): string {
  return name.replace(/-([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

const DOMAIN_DISPATCH = new Map<string, Map<string, SysOpHandler>>([
  [
    'git',
    new Map<string, SysOpHandler>([
      ['status', (p) => gitOps.status(p as unknown as gitOps.GitBaseOptions)],
      ['branches', (p) => gitOps.branches(p as unknown as gitOps.GitBranchesOptions)],
      ['headCommit', (p) => gitOps.headCommit(p as unknown as gitOps.GitBaseOptions)],
      ['currentBranch', (p) => gitOps.currentBranch(p as unknown as gitOps.GitBaseOptions)],
      ['isRepo', (p) => gitOps.isRepo(p as unknown as gitOps.GitBaseOptions)],
      ['gitDir', (p) => gitOps.gitDir(p as unknown as gitOps.GitBaseOptions)],
      ['untrackedFiles', (p) => gitOps.untrackedFiles(p as unknown as gitOps.GitBaseOptions)],
      ['conflicts', (p) => gitOps.conflicts(p as unknown as gitOps.GitBaseOptions)],
      ['worktreeAdd', (p) => gitOps.worktreeAdd(p as unknown as gitOps.GitWorktreeAddOptions)],
      ['worktreeRemove', (p) => gitOps.worktreeRemove(p as unknown as gitOps.GitWorktreeRemoveOptions)],
      ['worktreeList', (p) => gitOps.worktreeList(p as unknown as gitOps.GitBaseOptions)],
      ['worktreePrune', (p) => gitOps.worktreePrune(p as unknown as gitOps.GitWorktreePruneOptions)],
      ['snapshotCommit', (p) => gitOps.snapshotCommit(p as unknown as gitOps.GitSnapshotCommitOptions)],
      ['merge', (p) => gitOps.merge(p as unknown as gitOps.GitMergeOptions)],
      ['mergeContinue', (p) => gitOps.mergeContinue(p as unknown as gitOps.GitBaseOptions)],
      ['mergeAbort', (p) => gitOps.mergeAbort(p as unknown as gitOps.GitBaseOptions)],
      ['squashInto', (p) => gitOps.squashInto(p as unknown as gitOps.GitSquashIntoOptions)],
      ['ffInto', (p) => gitOps.ffInto(p as unknown as gitOps.GitFfIntoOptions)],
      ['noFfInto', (p) => gitOps.noFfInto(p as unknown as gitOps.GitNoFfIntoOptions)],
      [
        'commitTreeUpdateRef',
        (p) => gitOps.commitTreeUpdateRef(p as unknown as gitOps.GitCommitTreeUpdateRefOptions),
      ],
      ['push', (p) => gitOps.push(p as unknown as gitOps.GitPushOptions)],
      ['stashPush', (p) => gitOps.stashPush(p as unknown as gitOps.GitStashPushOptions)],
      ['stashPop', (p) => gitOps.stashPop(p as unknown as gitOps.GitStashPopOptions)],
      [
        'stashDropByMarker',
        (p) => gitOps.stashDropByMarker(p as unknown as gitOps.GitStashDropByMarkerOptions),
      ],
      ['diffBinary', (p) => gitOps.diffBinary(p as unknown as gitOps.GitDiffBinaryOptions)],
      ['applyPatch', (p) => gitOps.applyPatch(p as unknown as gitOps.GitApplyPatchOptions)],
      ['diffSummary', (p) => gitOps.diffSummary(p as unknown as gitOps.GitDiffSummaryOptions)],
      ['diffFile', (p) => gitOps.diffFile(p as unknown as gitOps.GitDiffFileOptions)],
      ['logRange', (p) => gitOps.logRange(p as unknown as gitOps.GitLogRangeOptions)],
    ]),
  ],
  [
    'proc',
    new Map<string, SysOpHandler>([
      ['spawnManaged', (p) => procOps.spawnManaged(p as unknown as procOps.SpawnManagedOptions)],
      ['killTree', (p) => procOps.killTree(p as unknown as procOps.KillTreeOptions)],
      ['processStartTime', (p) => procOps.processStartTime(p as unknown as procOps.ProcessStartTimeOptions)],
      ['isAlive', (p) => procOps.isAlive(p as unknown as procOps.IsAliveOptions)],
      ['shellExec', (p) => procOps.shellExec(p as unknown as procOps.ShellExecOptions)],
    ]),
  ],
  [
    'env',
    new Map<string, SysOpHandler>([
      ['probeBinary', (p) => envOps.probeBinary(p as unknown as envOps.ProbeBinaryOptions)],
      ['probeSymlink', (p) => envOps.probeSymlink(p as unknown as envOps.ProbeSymlinkOptions)],
      ['openInEditor', (p) => envOps.openInEditor(p as unknown as envOps.OpenInEditorOptions)],
      ['revealInExplorer', (p) => envOps.revealInExplorer(p as unknown as envOps.RevealInExplorerOptions)],
    ]),
  ],
  [
    'fs',
    new Map<string, SysOpHandler>([
      ['scanRepos', (p) => fsOps.scanRepos(p as unknown as fsOps.ScanReposOptions)],
      ['shadowCreate', (p) => fsOps.shadowCreate(p as unknown as fsOps.ShadowCreateOptions)],
      ['shadowRemove', (p) => fsOps.shadowRemove(p as unknown as fsOps.ShadowRemoveOptions)],
      ['copyPaths', (p) => fsOps.copyPaths(p as unknown as fsOps.CopyPathsOptions)],
      ['listWorktreeDirs', (p) => fsOps.listWorktreeDirs(p as unknown as fsOps.ListWorktreeDirsOptions)],
      ['resolveSafePath', (p) => fsOps.resolveSafePath(p as unknown as fsOps.ResolveSafePathOptions)],
      ['samePath', (p) => fsOps.samePath(p as unknown as fsOps.SamePathOptions)],
      ['dirSize', (p) => fsOps.dirSize(p as unknown as fsOps.DirSizeOptions)],
    ]),
  ],
]);

export interface CliIo {
  readonly writeStdout: (chunk: string) => void;
  readonly writeStderr: (chunk: string) => void;
  readonly readStdin: () => Promise<string>;
}

async function defaultReadStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString('utf8');
}

const DEFAULT_IO: CliIo = {
  writeStdout: (chunk) => {
    process.stdout.write(chunk);
  },
  writeStderr: (chunk) => {
    process.stderr.write(chunk);
  },
  readStdin: defaultReadStdin,
};

interface ParsedCliArgs {
  readonly domain: string;
  readonly cmd: string;
  readonly jsonArg?: string;
  readonly fileArg?: string;
  readonly useStdin: boolean;
  readonly stream: boolean;
  readonly help: boolean;
}

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const positionals: string[] = [];
  let jsonArg: string | undefined;
  let fileArg: string | undefined;
  let useStdin = false;
  let stream = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === '--help' || token === '-h') {
      help = true;
      continue;
    }
    if (token === '--stream') {
      stream = true;
      continue;
    }
    if (token === '--stdin') {
      useStdin = true;
      continue;
    }
    if (token === '--json') {
      const val = argv[i + 1];
      if (val === undefined) {
        throw new SysOpUsageError('Missing value for --json');
      }
      jsonArg = val;
      i++;
      continue;
    }
    if (token.startsWith('--json=')) {
      jsonArg = token.slice('--json='.length);
      continue;
    }
    if (token === '--file') {
      const val = argv[i + 1];
      if (val === undefined) {
        throw new SysOpUsageError('Missing value for --file');
      }
      fileArg = val;
      i++;
      continue;
    }
    if (token.startsWith('--file=')) {
      fileArg = token.slice('--file='.length);
      continue;
    }
    if (token.startsWith('-')) {
      throw new SysOpUsageError(`Unknown option: ${token}`);
    }
    positionals.push(token);
  }

  if (help) {
    return {
      domain: positionals[0] ?? '',
      cmd: positionals[1] ?? '',
      useStdin,
      stream,
      help: true,
    };
  }

  if (positionals.length < 2) {
    throw new SysOpUsageError(
      'Usage: nan-sys <domain> <cmd> [--json <payload> | --file <path> | --stdin] [--stream]',
    );
  }
  if (positionals.length > 2) {
    throw new SysOpUsageError(`Unexpected positional argument: ${positionals[2]}`);
  }

  const inputCount = (jsonArg !== undefined ? 1 : 0) + (fileArg !== undefined ? 1 : 0) + (useStdin ? 1 : 0);
  if (inputCount > 1) {
    throw new SysOpUsageError('Specify at most one of --json, --file, or --stdin');
  }

  return {
    domain: positionals[0]!,
    cmd: positionals[1]!,
    ...(jsonArg !== undefined ? { jsonArg } : {}),
    ...(fileArg !== undefined ? { fileArg } : {}),
    useStdin,
    stream,
    help: false,
  };
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function parseJsonPayload(raw: string): Record<string, unknown> {
  const cleaned = stripBom(raw).trim();
  if (cleaned.length === 0) {
    throw new SysOpUsageError('Payload JSON cannot be empty');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new SysOpUsageError(`Invalid JSON payload: ${msg}`);
  }
  return assertPlainObject(parsed, 'JSON payload');
}

export async function runCli(
  argv: readonly string[],
  io: CliIo = DEFAULT_IO,
  overrideHandler?: SysOpHandler,
): Promise<number> {
  const startMs = performance.now();

  try {
    const parsed = parseCliArgs(argv);
    if (parsed.help) {
      io.writeStdout(
        'Usage: nan-sys <domain> <cmd> [--json <payload> | --file <path> | --stdin] [--stream]\n',
      );
      return 0;
    }

    const domainMap = DOMAIN_DISPATCH.get(parsed.domain);
    if (!domainMap) {
      throw new SysOpUsageError(`Unknown domain: "${parsed.domain}"`);
    }

    const normalizedCmd = kebabToCamel(parsed.cmd);
    const handler = overrideHandler ?? domainMap.get(normalizedCmd);
    if (!handler) {
      throw new SysOpUsageError(`Unknown command "${parsed.cmd}" in domain "${parsed.domain}"`);
    }

    let payload: Record<string, unknown> = {};
    if (parsed.jsonArg !== undefined) {
      payload = parseJsonPayload(parsed.jsonArg);
    } else if (parsed.fileArg !== undefined) {
      let fileContent: string;
      try {
        fileContent = await readFile(parsed.fileArg, 'utf8');
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new SysOpUsageError(`Failed to read --file "${parsed.fileArg}": ${msg}`);
      }
      payload = parseJsonPayload(fileContent);
    } else if (parsed.useStdin) {
      const stdinRaw = await io.readStdin();
      payload = parseJsonPayload(stdinRaw);
    }

    if (parsed.stream && parsed.domain === 'proc' && normalizedCmd === 'shellExec') {
      payload = {
        ...payload,
        onOutput: (chunk: procOps.ShellOutputChunk) => {
          io.writeStdout(`${JSON.stringify({ type: 'output', stream: chunk.stream, data: chunk.data })}\n`);
        },
      };
    }

    const result = await handler(payload);
    io.writeStdout(`${JSON.stringify(result)}\n`);
    return result.ok ? 0 : 1;
  } catch (err: unknown) {
    const durationMs = Math.max(0, Math.round(performance.now() - startMs));
    if (err instanceof SysOpUsageError) {
      const envelope: SysOpResult<never> = {
        ok: false,
        status: 'error',
        message: err.message,
        durationMs,
      };
      io.writeStderr(`${err.message}\n`);
      io.writeStdout(`${JSON.stringify(envelope)}\n`);
      return 2;
    }
    const message = err instanceof Error ? err.message : String(err);
    const envelope: SysOpResult<never> = {
      ok: false,
      status: 'error',
      message,
      durationMs,
    };
    io.writeStderr(`Internal error: ${message}\n`);
    io.writeStdout(`${JSON.stringify(envelope)}\n`);
    return 3;
  }
}

function isMainEntry(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const selfPath = realpathSync(fileURLToPath(import.meta.url));
    const argPath = realpathSync(resolve(entry));
    return selfPath === argPath;
  } catch {
    return false;
  }
}

if (isMainEntry()) {
  void runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
