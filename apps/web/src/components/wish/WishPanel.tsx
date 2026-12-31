import type { ArtifactTransferRef, ConfigSnapshotPublic, PlanNode } from '@nan-studio/protocol';
import { Workbench } from './Workbench.js';

/** Wishes from before trees. They can be read, but no longer run. */
export function WishPanel({
  node,
  config,
  error,
  files,
}: {
  node: PlanNode;
  config: ConfigSnapshotPublic | null | undefined;
  error?: string | undefined;
  files: (refs: readonly ArtifactTransferRef[]) => void;
}) {
  if (!config) return <p>正在加载…</p>;
  const notice = <small>旧版许愿，只能查看。想继续，请在画布右键开始许愿。</small>;
  if (!node.well)
    return (
      <div className="wish-board">
        <p>{node.goal ?? node.title}</p>
        {notice}
        {error && <small role="alert">{error}</small>}
      </div>
    );
  return (
    <Workbench
      again={null}
      node={node}
      w={node.well}
      files={files}
      config={config}
      budgetForm={null}
      controls={
        <>
          {notice}
          {error && <div role="alert">{error}</div>}
        </>
      }
    />
  );
}
