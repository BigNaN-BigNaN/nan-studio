import { createHash } from 'node:crypto';
import type { CommandReceipt } from '@nan-studio/engine';
import { type CommandResult, type DispatchAck, err, makeError, ok } from '@nan-studio/protocol';
import type { SqliteEventStore } from '@nan-studio/runtime';

type Ack = CommandResult<DispatchAck>;

function fingerprint(value: unknown): string {
  const json = JSON.stringify(value, (_, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((k) => [k, item[k]]),
        )
      : item,
  );
  return createHash('sha256').update(json).digest('hex');
}

// Authenticate and authorize before accessing this index, including on retries.
// The database stores the event range, never the command or a client credential.
export class Receipts {
  private readonly pending = new Map<string, { digest: string; result: Promise<Ack> }>();
  constructor(private readonly store: SqliteEventStore) {}

  lookup(scope: string, operationId: string) {
    return this.store.getReceipt(fingerprint([scope, operationId]));
  }

  async run(
    scope: string,
    operationId: string,
    input: unknown,
    apply: (receipt: CommandReceipt) => Promise<Ack>,
    waitsForLanding = false,
  ): Promise<Ack> {
    const key = fingerprint([scope, operationId]);
    const digest = fingerprint(input);
    const current = this.pending.get(key);
    const saved = this.store.getReceipt(key);
    if ((current && current.digest !== digest) || (saved && saved.digest !== digest))
      return err(makeError('IDEMPOTENCY_MISMATCH', '同一操作编号不能用于不同请求'));
    if (current) return current.result;
    if (saved) {
      if (saved.waiting)
        return err(makeError('INVALID_STATE_TRANSITION', '合入已提交但未确认完成，请检查原租约状态'));
      const { streamId, fromSeq, toSeq } = saved;
      return ok({ streamId, fromSeq, toSeq });
    }
    const result = Promise.resolve().then(() => apply({ key, digest, waitsForLanding }));
    this.pending.set(key, { digest, result });
    try {
      const ack = await result;
      if (waitsForLanding && ack.ok) this.store.landingSettled(key);
      return ack;
    } finally {
      this.pending.delete(key);
    }
  }
}
