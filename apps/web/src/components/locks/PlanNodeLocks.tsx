import {
  getEffectiveWorkspaceResourceLocks,
  type LockBucketId,
  type PlanNode,
  resolveResourceLockSpecStrict,
  type WorkspaceConfig,
} from '@nan-studio/protocol';
import { useStudio } from '../../studio/StudioContext.js';
import type { CanvasNode } from '../canvas/display/canvasDisplayTypes.js';
import { lockQueuePosition, ResourceLockStatus, ResourceLockWait } from './ResourceLockStatus.js';

export function nodeLockWait(node: CanvasNode) {
  if (node.kind === 'lock_acquire' && node.waitingBucket && node.status === 'waiting') {
    return { bucket: node.waitingBucket, ownerKey: node.waitingOwnerKey };
  }
  return node.lockWaitBucket ? { bucket: node.lockWaitBucket, ownerKey: node.lockWaitOwnerKey } : null;
}

export function ResourceLockWaitBadge({
  node,
  onOpen,
  detached = false,
}: {
  readonly node: CanvasNode;
  readonly detached?: boolean;
  readonly onOpen?: ((id: PlanNode['id']) => void) | undefined;
}) {
  const { locks } = useStudio();
  const wait = nodeLockWait(node);
  if (!wait) return null;
  const bucket = locks?.buckets[wait.bucket];
  const rank = lockQueuePosition(bucket, wait.ownerKey);
  const label = `等锁${bucket?.resource ? ` · ${bucket.resource.name}` : ''}${rank ? ` #${rank}` : ''}`;
  const holders = bucket?.holders.map((holder) => holder.participant?.title ?? '任务信息暂不可用').join('、');
  const title = bucket
    ? `${label} · 占用 ${bucket.holders.length}/${bucket.capacity} · 持有方 ${holders || '无'}`
    : label;
  return (
    <>
      {!detached && (
        <span className="pill wait resource-lock-ellipsis plan-mobile-lock-label" title={title}>
          {label}
        </span>
      )}
      <button
        type="button"
        className={`pill wait nodrag nopan resource-lock-ellipsis resource-lock-wait-badge${detached ? ' is-detached' : ''}`}
        data-testid={`${detached ? 'mobile-lock-wait' : 'node-lock-wait-badge'}-${node.id}`}
        title={detached ? `${node.title} · ${title}` : title}
        onClick={(event) => {
          event.stopPropagation();
          onOpen?.(node.id);
        }}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        {detached ? (
          <>
            <strong className="resource-lock-ellipsis">{node.title}</strong>
            <span className="resource-lock-ellipsis">
              {rank ? `#${rank} · ` : ''}
              {bucket?.resource?.name ?? '等待资源锁'}
            </span>
          </>
        ) : (
          label
        )}
      </button>
    </>
  );
}

export function PlanNodeLocks({
  node,
  workspace,
}: {
  readonly node: CanvasNode;
  readonly workspace: WorkspaceConfig | undefined;
}) {
  const { locks, locksError, config } = useStudio();
  const wait = nodeLockWait(node);
  const explicit = node.kind === 'lock_acquire' || node.kind === 'lock_release';
  const globalLocks = config?.settings.globalResourceLocks ?? [];
  const rules = getEffectiveWorkspaceResourceLocks(workspace, { globalLocks, includeDisabled: true });
  const released = new Set<LockBucketId>(node.kind === 'lock_release' ? node.releasedBuckets : undefined);
  const acquired = node.kind === 'lock_acquire' ? (node.acquiredBuckets ?? []) : [];
  const specs = explicit
    ? (node.lockIds ?? []).map((id) => ({
        id,
        result: resolveResourceLockSpecStrict(id, workspace, globalLocks),
      }))
    : [];
  const buckets = new Set([...released, ...acquired]);
  for (const { result } of specs) {
    if (result.ok) buckets.add(result.value.bucket);
  }
  if (wait) buckets.delete(wait.bucket);
  const knownRules = rules.map((rule) => ({
    rule,
    result: resolveResourceLockSpecStrict(`${rule.scope}:${rule.id}`, workspace, globalLocks),
  }));
  return (
    <div className="resource-lock-list">
      {wait && <ResourceLockWait bucketId={wait.bucket} ownerKey={wait.ownerKey} />}
      {!wait && !locks && (
        <span role={locksError ? 'alert' : 'status'}>{locksError ?? '正在加载资源锁状态…'}</span>
      )}
      {Array.from(buckets, (id) => {
        const bucket = locks?.buckets[id];
        const outcome = released.has(id) ? <span className="pill green">本节点已归还</span> : null;
        if (bucket?.resource) {
          return (
            <div key={id} className="resource-lock-list">
              {outcome}
              <ResourceLockStatus bucket={bucket} />
            </div>
          );
        }
        const match = [...specs, ...knownRules].find(
          ({ result }) => result.ok && result.value.bucket === id,
        )?.result;
        if (!match?.ok) return <span key={id}>{outcome} 锁资料暂不可用</span>;
        const { scope, capacity, id: shortId } = match.value;
        const name = rules.find((rule) => rule.scope === scope && rule.id === shortId)?.label || shortId;
        return (
          <div key={id} className="resource-lock-choice">
            {outcome}
            <strong className="resource-lock-ellipsis" title={name}>
              {name}
            </strong>
            <span className="mono resource-lock-ellipsis" title={shortId}>
              {shortId}
            </span>
            <span className="pill">{scope === 'global' ? '全局' : '工作区'}</span>
            <span className="pill">上限 {capacity}</span>
          </div>
        );
      })}
      {specs.map(
        ({ id, result }) =>
          !result.ok && (
            <span className="resource-lock-ellipsis pill wait" key={id} title={id}>
              {id} · 未配置
            </span>
          ),
      )}
      {node.kind === 'lock_release' && specs.length === 0 && released.size === 0 && (
        <span className="muted">释放上游全部已持锁</span>
      )}
      {node.kind === 'lock_release' && node.errorMessage && (
        <span className="notice-banner warn">{node.errorMessage}</span>
      )}
      {node.kind === 'lock_release' &&
        node.status === 'completed' &&
        released.size === 0 &&
        !node.errorMessage && <span className="muted">本节点未归还资源锁</span>}
      {node.kind === 'lock_acquire' && node.errorMessage && (
        <span className="notice-banner error">{node.errorMessage}</span>
      )}
      {!explicit && !wait && <span className="muted">当前节点已结束等锁</span>}
    </div>
  );
}
