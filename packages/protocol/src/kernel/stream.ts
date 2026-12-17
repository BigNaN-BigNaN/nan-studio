import type { RunId, TurnId } from './brand.js';

export interface StreamFrame {
  readonly turnId: TurnId;
  readonly offset: number;
  readonly atMs: number;
  readonly kind: 'text' | 'reasoning' | 'log' | 'tool';
  readonly data: string;
}

export interface LogRef {
  readonly turnId: TurnId;
  readonly runId: RunId | null;
  readonly frameCount: number;
  readonly byteSize: number;
}
