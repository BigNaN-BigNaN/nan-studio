import type { CanvasMaterialNode } from '@nan-studio/protocol';

export function preservesMaterialOriginal(previous: CanvasMaterialNode, next: CanvasMaterialNode): boolean {
  const a = previous.snapshot;
  if (a.kind !== 'turn' || previous.source.kind !== 'turn') return true;
  const b = next.snapshot;
  if (b.kind !== 'turn' || next.source.kind !== 'turn') return false;
  return (
    previous.id === next.id &&
    previous.createdAtMs === next.createdAtMs &&
    previous.source.snapshotHash === next.source.snapshotHash &&
    previous.source.runId === next.source.runId &&
    previous.source.turnId === next.source.turnId &&
    previous.source.turnIndex === next.source.turnIndex &&
    previous.source.planNodeId === next.source.planNodeId &&
    previous.source.model === next.source.model &&
    a.userPrompt === b.userPrompt &&
    a.assistantText === b.assistantText &&
    a.partCount === b.partCount &&
    a.truncated === b.truncated &&
    a.fullContent?.sha256 === b.fullContent?.sha256 &&
    a.fullContent?.size === b.fullContent?.size &&
    a.fullContent?.mime === b.fullContent?.mime
  );
}
