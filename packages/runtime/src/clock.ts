import { randomUUID } from 'node:crypto';
import type { Clock, IdGenerator, Timer } from '@nan-studio/engine';
import type { IdKind, IdOf } from '@nan-studio/protocol';

export class SystemClock implements Clock {
  nowMs(): number {
    return Date.now();
  }
}

export class NodeTimer implements Timer {
  schedule(delayMs: number, fn: () => void): () => void {
    const handle = setTimeout(fn, Math.max(0, delayMs));
    return () => {
      clearTimeout(handle);
    };
  }
}

export class RandomIds implements IdGenerator {
  next<K extends IdKind>(kind: K): IdOf<K> {
    const short = randomUUID().replace(/-/g, '').slice(0, 12);
    return `${kind}_${short}` as IdOf<K>;
  }
}
