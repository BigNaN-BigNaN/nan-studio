import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, extname, resolve, sep } from 'node:path';
import type { StudioEngine } from '@nan-studio/engine';
import type {
  BlobRef,
  CanvasMaterialSnapshot,
  CanvasMaterialSource,
  DiffQuery,
  DiffSummaryFile,
  ExtractedMaterialDraft,
  ExtractMaterialRequest,
  LeaseId,
  Result,
  StudioError,
  Transcript,
  WorkId,
  WorkspaceId,
} from '@nan-studio/protocol';
import { err, IMAGE_LIMITS, makeError, ok } from '@nan-studio/protocol';
import type { ReviewService } from '../review/service.js';
import type { FsBlobStore } from '../store/blob-store.js';
import type { JsonlStreamStore } from '../store/stream-store.js';
import type { DefaultWorkspaceOps } from '../workspace/ops.js';

const DEFAULT_MAX_TURN_CHARS = 16_384;
const DEFAULT_MAX_ARTIFACT_BYTES = 65_536;
const DEFAULT_MAX_DIFF_BYTES = 65_536;

export interface MaterialExtractorDeps {
  readonly engine: StudioEngine;
  readonly blobs: FsBlobStore;
  readonly streamStore: JsonlStreamStore;
  readonly review: ReviewService;
  readonly workspaceOps: DefaultWorkspaceOps;
  readonly getWorkspaceRoot: (workspaceId: WorkspaceId) => string | undefined;
  readonly nowMs?: () => number;
}

function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex');
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function inferMimeFromPath(filePath: string, bytes: Uint8Array): string {
  const ext = extname(filePath).toLowerCase();
  switch (ext) {
    case '.md':
    case '.markdown':
      return 'text/markdown';
    case '.txt':
    case '.log':
      return 'text/plain';
    case '.json':
      return 'application/json';
    case '.ts':
    case '.tsx':
    case '.js':
    case '.jsx':
    case '.mjs':
    case '.cjs':
    case '.css':
    case '.html':
    case '.yaml':
    case '.yml':
      return 'text/plain';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.svg':
      return 'image/svg+xml';
    default:
      return isLikelyBinary(bytes, 'application/octet-stream') ? 'application/octet-stream' : 'text/plain';
  }
}

function isLikelyBinary(bytes: Uint8Array, mime: string): boolean {
  if (mime.startsWith('text/') || mime === 'application/json' || mime === 'image/svg+xml') {
    return false;
  }
  if (mime.startsWith('image/') || mime === 'application/pdf') {
    return true;
  }
  const sampleLen = Math.min(bytes.byteLength, 8192);
  for (let i = 0; i < sampleLen; i++) {
    if (bytes[i] === 0) return true;
  }
  return false;
}

/**
 * Extracts immutable, content-addressed fixed-version snapshots for Canvas Material Nodes
 * from conversation turns, artifact files/blobs, or code diffs.
 */
export class MaterialExtractionService {
  constructor(private readonly deps: MaterialExtractorDeps) {}

  async extract(req: ExtractMaterialRequest): Promise<Result<ExtractedMaterialDraft, StudioError>> {
    switch (req.kind) {
      case 'turn':
        return this.extractTurn(req);
      case 'artifact':
        return this.extractArtifact(req);
      case 'diff':
        return this.extractDiff(req);
    }
  }

  private async extractTurn(
    req: Extract<ExtractMaterialRequest, { readonly kind: 'turn' }>,
  ): Promise<Result<ExtractedMaterialDraft, StudioError>> {
    const run = this.deps.engine.host.getRun(req.runId);
    if (!run) {
      return err(makeError('RUN_NOT_FOUND', `Run "${req.runId}" not found`));
    }
    const turn = run.turns.find((t) => t.turnId === req.turnId);
    if (!turn) {
      return err(
        makeError('INVALID_COMMAND_PAYLOAD', `Turn "${req.turnId}" not found in run "${req.runId}"`),
      );
    }
    if (turn.status === 'running') {
      return err(
        makeError('INVALID_STATE_TRANSITION', '只能摘取已结束的对话轮次作为固定版本素材，当前轮次仍在运行中'),
      );
    }

    const inputBytes = await this.deps.blobs.get(turn.inputRef.sha256);
    const rawPrompt = inputBytes ? Buffer.from(inputBytes).toString('utf8') : '';

    let rawAssistant = '';
    let partCount = 0;
    if (turn.transcriptRef) {
      const tBytes = await this.deps.blobs.get(turn.transcriptRef.sha256);
      if (tBytes) {
        try {
          const transcript = JSON.parse(Buffer.from(tBytes).toString('utf8')) as Transcript;
          partCount = Array.isArray(transcript.parts) ? transcript.parts.length : 0;
          const texts = (transcript.parts ?? [])
            .filter((p): p is { readonly kind: 'text'; readonly text: string } => p.kind === 'text')
            .map((p) => p.text);
          rawAssistant = transcript.finalText || texts.join('\n\n');
          if (!transcript.finalText && texts.length > 1) {
            const frames = await this.deps.streamStore.read(turn.turnId, 0).catch(() => []);
            const streamed = frames
              .filter((f) => f.kind === 'text')
              .map((f) => f.data)
              .join('');
            if (streamed && streamed === texts.join('')) rawAssistant = streamed;
          }
        } catch {
          rawAssistant = turn.summary ?? '';
        }
      }
    }
    if (!rawAssistant) {
      const frames = await this.deps.streamStore.read(turn.turnId, 0);
      if (frames.length > 0) {
        partCount = frames.length;
        rawAssistant = frames
          .filter((f) => f.kind !== 'log')
          .map((f) => f.data)
          .join('');
      } else {
        rawAssistant = turn.summary ?? '';
      }
    }

    const maxChars = clampInt(req.maxChars, DEFAULT_MAX_TURN_CHARS, 256, 65_536);
    const promptTruncated = rawPrompt.length > maxChars;
    const assistantTruncated = rawAssistant.length > maxChars;
    const userPrompt = promptTruncated ? rawPrompt.slice(0, maxChars) : rawPrompt;
    const assistantText = assistantTruncated ? rawAssistant.slice(0, maxChars) : rawAssistant;
    const truncated = promptTruncated || assistantTruncated;

    const snapshotHash = sha256Hex(
      JSON.stringify({
        kind: 'turn',
        runId: req.runId,
        turnId: req.turnId,
        turnIndex: turn.index,
        userPrompt,
        assistantText: rawAssistant,
        partCount,
        truncated,
      }),
    );

    const source: CanvasMaterialSource = {
      kind: 'turn',
      runId: req.runId,
      turnId: req.turnId,
      turnIndex: turn.index,
      ...(req.planNodeId ? { planNodeId: req.planNodeId } : {}),
      ...(turn.model ? { model: turn.model } : {}),
      snapshotHash,
    };
    const snapshot: CanvasMaterialSnapshot = {
      kind: 'turn',
      ...(assistantTruncated
        ? { fullContent: await this.deps.blobs.put(Buffer.from(rawAssistant), 'text/plain') }
        : {}),
      userPrompt,
      assistantText,
      partCount,
      truncated,
    };
    const title = req.title?.trim() || `对话轮次 #${turn.index + 1}`;
    return ok({
      title,
      createdAtMs: (this.deps.nowMs ?? Date.now)(),
      source,
      snapshot,
    });
  }

  private async extractArtifact(
    req: Extract<ExtractMaterialRequest, { readonly kind: 'artifact' }>,
  ): Promise<Result<ExtractedMaterialDraft, StudioError>> {
    let bytes: Uint8Array;
    let blobRef: BlobRef;
    let resolvedWorkspaceId = req.workspaceId;

    if (req.sha256) {
      if (!/^[a-f0-9]{64}$/i.test(req.sha256)) {
        return err(makeError('INVALID_COMMAND_PAYLOAD', 'Invalid artifact sha256 digest'));
      }
      const normalizedSha = req.sha256.toLowerCase();
      const found = await this.deps.blobs.get(normalizedSha);
      if (!found) {
        return err(makeError('BLOB_NOT_FOUND', `Artifact blob "${normalizedSha}" not found`));
      }
      bytes = found;
      const mime = req.path
        ? inferMimeFromPath(req.path, bytes)
        : isLikelyBinary(bytes, 'application/octet-stream')
          ? 'application/octet-stream'
          : 'text/plain';
      blobRef = { sha256: normalizedSha, size: bytes.byteLength, mime };
    } else if (req.path) {
      if (req.path.includes('\0') || !req.path.trim()) {
        return err(makeError('INVALID_COMMAND_PAYLOAD', 'Invalid artifact file path'));
      }
      const baseRes = this.resolveArtifactBaseDir({
        ...(req.leaseId ? { leaseId: req.leaseId } : {}),
        ...(req.workId ? { workId: req.workId } : {}),
        ...(req.workspaceId ? { workspaceId: req.workspaceId } : {}),
      });
      if (!baseRes.ok) return baseRes;
      resolvedWorkspaceId = baseRes.value.workspaceId ?? resolvedWorkspaceId;

      const resolvedBase = resolve(baseRes.value.dir);
      const resolvedFile = resolve(resolvedBase, req.path);
      if (resolvedFile === resolvedBase || !resolvedFile.startsWith(`${resolvedBase}${sep}`)) {
        return err(
          makeError('INVALID_COMMAND_PAYLOAD', `Artifact path "${req.path}" escapes workspace root`),
        );
      }
      if (!existsSync(resolvedFile)) {
        return err(makeError('INVALID_COMMAND_PAYLOAD', `Artifact file "${req.path}" does not exist`));
      }
      if (!realpathSync(resolvedFile).startsWith(realpathSync(resolvedBase) + sep)) {
        return err(makeError('INVALID_COMMAND_PAYLOAD', '文件实际位置超出工作区'));
      }
      const st = statSync(resolvedFile);
      if (!st.isFile()) {
        return err(makeError('INVALID_COMMAND_PAYLOAD', `Artifact path "${req.path}" is not a regular file`));
      }
      if (st.size > IMAGE_LIMITS.MAX_BYTES_PER_IMAGE) {
        return err(makeError('INVALID_COMMAND_PAYLOAD', `Artifact file "${req.path}" exceeds 20MB limit`));
      }
      bytes = readFileSync(resolvedFile);
      const mime = inferMimeFromPath(resolvedFile, bytes);
      blobRef = await this.deps.blobs.put(bytes, mime);
    } else {
      return err(
        makeError(
          'INVALID_COMMAND_PAYLOAD',
          '摘取产物文件需要提供 sha256 或 workspaceId/workId/leaseId + path',
        ),
      );
    }

    const maxBytes = clampInt(req.maxBytes, DEFAULT_MAX_ARTIFACT_BYTES, 256, 262_144);
    const binary = isLikelyBinary(bytes, blobRef.mime);
    const truncated = !binary && bytes.byteLength > maxBytes;
    const text = binary ? undefined : Buffer.from(bytes.subarray(0, maxBytes)).toString('utf8');

    const source: CanvasMaterialSource = {
      kind: 'artifact',
      sha256: blobRef.sha256,
      size: blobRef.size,
      mime: blobRef.mime,
      ...(req.path ? { path: req.path } : {}),
      ...(resolvedWorkspaceId ? { workspaceId: resolvedWorkspaceId } : {}),
      ...(req.workId ? { workId: req.workId } : {}),
      ...(req.leaseId ? { leaseId: req.leaseId } : {}),
      ...(req.planNodeId ? { planNodeId: req.planNodeId } : {}),
      blobRef,
      snapshotHash: blobRef.sha256,
    };
    const snapshot: CanvasMaterialSnapshot = {
      kind: 'artifact',
      ...(text !== undefined ? { text } : {}),
      binary,
      truncated,
    };
    const title = req.title?.trim() || (req.path ? basename(req.path) : `产物 ${blobRef.sha256.slice(0, 8)}`);
    return ok({
      title,
      createdAtMs: (this.deps.nowMs ?? Date.now)(),
      source,
      snapshot,
    });
  }

  private resolveArtifactBaseDir(opts: {
    readonly leaseId?: LeaseId;
    readonly workId?: WorkId;
    readonly workspaceId?: WorkspaceId;
  }): Result<{ readonly dir: string; readonly workspaceId?: WorkspaceId }, StudioError> {
    if (opts.leaseId) {
      const lease = this.deps.engine.host.getLease(opts.leaseId);
      if (!lease) {
        return err(makeError('LEASE_NOT_FOUND', `Lease "${opts.leaseId}" not found`));
      }
      if (!lease.mount?.effectiveCwd) {
        return err(makeError('INVALID_STATE_TRANSITION', `Lease "${opts.leaseId}" has no active mount`));
      }
      return ok({ dir: lease.mount.effectiveCwd, workspaceId: lease.workspaceId });
    }
    if (opts.workId) {
      const work = this.deps.engine.host.getWork(opts.workId);
      if (!work) {
        return err(makeError('WORK_NOT_FOUND', `Work "${opts.workId}" not found`));
      }
      const wsId = opts.workspaceId ?? (Object.keys(work.workspaces)[0] as WorkspaceId | undefined);
      const binding = wsId ? work.workspaces[wsId] : undefined;
      if (!binding) {
        return err(
          makeError('WORKSPACE_NOT_FOUND', `Work "${opts.workId}" has no matching workspace binding`),
        );
      }
      return ok({ dir: binding.cwd, ...(wsId ? { workspaceId: wsId } : {}) });
    }
    if (opts.workspaceId) {
      const root = this.deps.getWorkspaceRoot(opts.workspaceId);
      if (!root) {
        return err(makeError('WORKSPACE_NOT_FOUND', `Workspace "${opts.workspaceId}" not found`));
      }
      return ok({ dir: root, workspaceId: opts.workspaceId });
    }
    return err(
      makeError('INVALID_COMMAND_PAYLOAD', 'Artifact path requires leaseId, workId, or workspaceId'),
    );
  }

  private async extractDiff(
    req: Extract<ExtractMaterialRequest, { readonly kind: 'diff' }>,
  ): Promise<Result<ExtractedMaterialDraft, StudioError>> {
    let summaryRes: Awaited<ReturnType<ReviewService['getLeaseDiffSummary']>>;
    let readPatch: (path: string) => ReturnType<ReviewService['getLeaseDiffFile']>;
    let resolvedWorkspaceId = req.workspaceId;

    if (req.leaseId) {
      const lease = this.deps.engine.host.getLease(req.leaseId);
      if (!lease) {
        return err(makeError('LEASE_NOT_FOUND', `Lease "${req.leaseId}" not found`));
      }
      resolvedWorkspaceId = lease.workspaceId;
      summaryRes = await this.deps.review.getLeaseDiffSummary(lease, req.relPath);
      readPatch = (path) => this.deps.review.getLeaseDiffFile(lease, path, req.relPath);
    } else if (req.workId) {
      const work = this.deps.engine.host.getWork(req.workId);
      if (!work) {
        return err(makeError('WORK_NOT_FOUND', `Work "${req.workId}" not found`));
      }
      summaryRes = await this.deps.review.getWorkDiffSummary({
        work,
        ...(req.relPath ? { relPath: req.relPath } : {}),
      });
      readPatch = (path) =>
        this.deps.review.getWorkDiffFile({ work, path, ...(req.relPath ? { relPath: req.relPath } : {}) });
    } else if (req.workspaceId && req.left && req.right) {
      const query: DiffQuery = {
        workspaceId: req.workspaceId,
        left: req.left,
        right: req.right,
        ...(req.path ? { pathspec: [req.path] } : {}),
      };
      summaryRes = await this.deps.workspaceOps.diffSummary(query, req.relPath);
      readPatch = (path) => this.deps.workspaceOps.diffFile(query, path, req.relPath);
    } else {
      return err(
        makeError(
          'INVALID_COMMAND_PAYLOAD',
          '摘取代码改动需要提供 leaseId、workId 或 workspaceId + left + right',
        ),
      );
    }

    if (!summaryRes.ok) return summaryRes;

    const summary = summaryRes.value;
    const files: readonly DiffSummaryFile[] = req.path
      ? summary.files.filter((f) => f.path === req.path || f.oldPath === req.path)
      : summary.files;

    const parts: string[] = [];
    for (const file of files) {
      const result = await readPatch(file.path);
      if (!result.ok) return result;
      const patch = result.value.patch;
      parts.push(req.path ? patch : `### ${file.path}\n${patch || '（无文本补丁）'}`);
    }
    const rawPatch = parts.join('\n');
    if (files.length === 0 && !rawPatch) {
      return err(
        makeError(
          'INVALID_COMMAND_PAYLOAD',
          req.path ? `指定路径 "${req.path}" 无代码改动` : '当前范围内无代码改动可摘取',
        ),
      );
    }

    const maxBytes = clampInt(req.maxBytes, DEFAULT_MAX_DIFF_BYTES, 512, 262_144);
    let patch = rawPatch;
    let truncated = false;
    if (patch !== undefined && Buffer.byteLength(patch, 'utf8') > maxBytes) {
      patch = Buffer.from(patch, 'utf8').subarray(0, maxBytes).toString('utf8');
      truncated = true;
    }

    let totalInsertions = 0;
    let totalDeletions = 0;
    for (const f of files) {
      totalInsertions += f.insertions;
      totalDeletions += f.deletions;
    }

    const snapshotHash = sha256Hex(
      JSON.stringify({
        kind: 'diff',
        relPath: summary.relPath,
        leftLabel: summary.leftLabel,
        rightLabel: summary.rightLabel,
        filePath: req.path ?? null,
        files,
        patch: rawPatch,
        truncated,
      }),
    );

    const source: CanvasMaterialSource = {
      kind: 'diff',
      relPath: summary.relPath,
      leftLabel: summary.leftLabel,
      rightLabel: summary.rightLabel,
      ...(req.path ? { filePath: req.path } : {}),
      ...(resolvedWorkspaceId ? { workspaceId: resolvedWorkspaceId } : {}),
      ...(req.workId ? { workId: req.workId } : {}),
      ...(req.leaseId ? { leaseId: req.leaseId } : {}),
      ...(req.planNodeId ? { planNodeId: req.planNodeId } : {}),
      snapshotHash,
    };
    const snapshot: CanvasMaterialSnapshot = {
      kind: 'diff',
      files,
      ...(patch !== undefined ? { patch } : {}),
      ...(truncated && rawPatch
        ? { fullContent: await this.deps.blobs.put(Buffer.from(rawPatch), 'text/plain') }
        : {}),
      totalInsertions,
      totalDeletions,
      truncated,
    };
    const title = req.title?.trim() || (req.path ? `改动: ${req.path}` : `代码改动 (${files.length} 个文件)`);
    return ok({
      title,
      createdAtMs: (this.deps.nowMs ?? Date.now)(),
      source,
      snapshot,
    });
  }
}
