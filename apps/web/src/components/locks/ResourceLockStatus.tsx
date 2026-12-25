import type {
  LockBucketId,
  LockBucketState,
  LockHolder,
  LockParticipantView,
  LockSnapshot,
  WorkspaceConfig,
} from '@nan-studio/protocol';
import { useEffect, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';

export function workspaceLockBuckets(locks: LockSnapshot | null, workspace?: WorkspaceConfig) {
  if (!workspace) return [];
  return Object.values(locks?.buckets ?? {}).filter(({ resource }) =>
    resource?.scope === 'workspace'
      ? resource.workspaceId === workspace.id
      : resource?.scope === 'global' &&
        (resource.id === 'auto-recovery' || workspace.globalLockRefs?.includes(resource.id)),
  );
}

export function lockQueuePosition(bucket: LockBucketState | undefined, ownerKey: string | undefined) {
  if (!ownerKey) return 0;
  return (bucket?.waiters.findIndex((waiter) => waiter.ownerKey === ownerKey) ?? -1) + 1;
}

function Participant({ participant }: { readonly participant: LockParticipantView | undefined }) {
  const { navigateToLockParticipant } = useStudio();
  const [navigation, setNavigation] = useState<'idle' | 'pending' | { readonly error: string }>('idle');
  const title = participant?.title ?? '任务信息暂不可用';
  const target = participant?.target;
  if (
    !target ||
    target.kind === 'external' ||
    (target.kind === 'unavailable' && target.reason === 'unresolved')
  ) {
    return (
      <span className="resource-lock-ellipsis muted" title={title}>
        {title}
      </span>
    );
  }
  return (
    <div className="resource-lock-participant">
      <button
        type="button"
        className="resource-lock-link resource-lock-ellipsis"
        title={title}
        disabled={navigation === 'pending'}
        onClick={async () => {
          setNavigation('pending');
          const error = await navigateToLockParticipant(target);
          setNavigation(error ? { error } : 'idle');
        }}
      >
        {title}
      </button>
      {typeof navigation === 'object' && (
        <span role="alert" className="notice-banner error">
          {navigation.error}
        </span>
      )}
    </div>
  );
}

export function ResourceLockStatus({
  bucket,
  waitingOwnerKey,
  allowRelease,
}: {
  readonly bucket: LockBucketState;
  readonly waitingOwnerKey?: string | undefined;
  readonly allowRelease?: boolean;
}) {
  const { forceReleaseLock } = useStudio();
  const [confirmation, setConfirmation] = useState<{
    readonly holder: LockHolder;
    readonly name: string;
    readonly scope: string;
  } | null>(null);
  const [releasing, setReleasing] = useState(false);
  const cancelConfirmationRef = useRef<HTMLButtonElement>(null);
  const releaseTriggerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirmation) cancelConfirmationRef.current?.focus();
  }, [confirmation]);
  const [feedback, setFeedback] = useState<{ readonly error: boolean; readonly text: string } | null>(null);
  const { resource } = bucket;
  if (!resource) return null;
  const scope = resource.scope === 'global' ? '全局' : '工作区';

  return (
    <section className="resource-lock-status resource-lock-list" data-testid="resource-lock-status">
      <div className="resource-lock-choice">
        <strong className="resource-lock-ellipsis" title={resource.name}>
          {resource.name}
        </strong>
        <span className="mono muted resource-lock-ellipsis" title={resource.id}>
          {resource.id}
        </span>
        <span className="pill">{scope}</span>
        {resource.definition === 'legacy' && <span className="pill wait">未配置</span>}
        {resource.definition === 'disabled' && <span className="pill">已停用</span>}
        <span className="pill">
          占用 {bucket.holders.length}/{bucket.capacity}
        </span>
      </div>
      <div className="resource-lock-list">
        <span className="muted">持有方{bucket.holders.length === 0 ? ' · 无' : ''}</span>
        {bucket.holders.map((holder) => (
          <div className="resource-lock-list" key={holder.ownerKey}>
            <div className="resource-lock-owner">
              <Participant participant={holder.participant} />
              {holder.pendingRelease && <span className="pill wait">待释放</span>}
              {allowRelease && (
                <button
                  type="button"
                  className="danger"
                  disabled={holder.generation === undefined || releasing}
                  title={holder.generation === undefined ? '当前持有代次不可用' : undefined}
                  onClick={(event) => {
                    releaseTriggerRef.current = event.currentTarget;
                    setFeedback(null);
                    setConfirmation({ holder, name: resource.name, scope });
                  }}
                >
                  强行释放
                </button>
              )}
            </div>
            {holder.activeUsers?.map((user) => (
              <div className="resource-lock-choice" key={user.id}>
                <span className="muted">使用路径</span>
                {user.participant ? (
                  <Participant participant={user.participant} />
                ) : (
                  <span className="resource-lock-ellipsis" title={user.label}>
                    {user.label}
                  </span>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="resource-lock-list">
        <span className="muted">
          排队{bucket.waiters.length === 0 ? ' · 无' : ` · ${bucket.waiters.length} 项`}
        </span>
        {bucket.waiters.map((waiter, index) => (
          <div className="resource-lock-queue-entry" key={waiter.ownerKey}>
            <span className={waiter.ownerKey === waitingOwnerKey ? 'pill wait' : 'pill'}>#{index + 1}</span>
            <Participant participant={waiter.participant} />
          </div>
        ))}
      </div>
      {feedback && (
        <div
          role={feedback.error ? 'alert' : 'status'}
          className={`notice-banner ${feedback.error ? 'error' : 'ok'}`}
        >
          {feedback.text}
        </div>
      )}
      {confirmation && (
        <section
          className="notice-banner warn resource-lock-list"
          aria-label="确认强行释放"
          data-testid="lock-release-confirmation"
        >
          <strong className="resource-lock-ellipsis" title={confirmation.name}>
            确认强行释放「{confirmation.name}」？
          </strong>
          <span>作用域 · {confirmation.scope}</span>
          <span className="resource-lock-ellipsis" title={confirmation.holder.participant?.title}>
            持有方 · {confirmation.holder.participant?.title ?? '任务信息暂不可用'}
          </span>
          <span>受影响路径</span>
          {(confirmation.holder.activeUsers ?? []).length > 0 ? (
            confirmation.holder.activeUsers?.map((user) => {
              const title = user.participant?.title ?? user.label;
              return (
                <span className="resource-lock-ellipsis" key={user.id} title={title}>
                  {title}
                </span>
              );
            })
          ) : (
            <span>当前持有方</span>
          )}
          <span>确认后将撤销使用权并推进等待队列。</span>
          <div className="resource-lock-choice">
            <button
              type="button"
              ref={cancelConfirmationRef}
              disabled={releasing}
              onClick={() => {
                setConfirmation(null);
                releaseTriggerRef.current?.focus();
              }}
            >
              取消
            </button>
            <button
              type="button"
              className="danger"
              data-testid="lock-release-confirm-btn"
              disabled={releasing}
              onClick={async () => {
                const { holder } = confirmation;
                if (holder.generation === undefined) return;
                setReleasing(true);
                try {
                  const result = await forceReleaseLock({
                    bucket: bucket.bucket,
                    ownerKey: holder.ownerKey,
                    expectedGeneration: holder.generation,
                  });
                  setFeedback(
                    result.ok
                      ? { error: false, text: '已强行释放资源锁' }
                      : {
                          error: true,
                          text:
                            result.error.code === 'INVALID_STATE_TRANSITION'
                              ? result.error.message
                              : '强行释放失败，请核对当前持有方后重试',
                        },
                  );
                } catch {
                  setFeedback({ error: true, text: '无法确认释放结果，请核对当前锁状态' });
                } finally {
                  setConfirmation(null);
                  setReleasing(false);
                }
              }}
            >
              {releasing ? '正在释放…' : '确认强行释放'}
            </button>
          </div>
        </section>
      )}
    </section>
  );
}

export function ResourceLockMonitor({ workspace }: { readonly workspace?: WorkspaceConfig | undefined }) {
  const { locks, locksError } = useStudio();
  const buckets = workspace
    ? workspaceLockBuckets(locks, workspace)
    : Object.values(locks?.buckets ?? {}).filter((bucket) => bucket.resource);
  if (locksError)
    return (
      <div role="alert" className="notice-banner error">
        {locksError}
      </div>
    );
  if (!locks) return <span role="status">正在加载资源锁状态…</span>;
  return (
    <div className="resource-lock-list">
      {buckets.length === 0 && <span className="muted">当前无资源锁占用或排队</span>}
      {buckets.map((bucket) => (
        <ResourceLockStatus key={bucket.bucket} bucket={bucket} allowRelease />
      ))}
    </div>
  );
}

export function ResourceLockWait({
  bucketId,
  ownerKey,
  label,
}: {
  readonly bucketId: LockBucketId;
  readonly ownerKey?: string | undefined;
  readonly label?: string;
}) {
  const { locks, locksError } = useStudio();
  const bucket = locks?.buckets[bucketId];
  const rank = lockQueuePosition(bucket, ownerKey);
  return (
    <div className="resource-lock-list">
      <strong className="resource-lock-ellipsis" title={label}>
        等待资源锁{!bucket?.resource && label ? ` · ${label}` : ''}
        {rank ? ` · #${rank}` : ''}
      </strong>
      {bucket?.resource ? (
        <ResourceLockStatus bucket={bucket} waitingOwnerKey={ownerKey} />
      ) : (
        <span role={locksError ? 'alert' : 'status'} className="muted">
          {locksError ?? (locks ? '当前锁状态暂不可用' : '正在同步资源锁状态…')}
        </span>
      )}
    </div>
  );
}
