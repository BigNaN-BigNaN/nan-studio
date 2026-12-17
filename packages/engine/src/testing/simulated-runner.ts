import type { StreamFrame } from '@nan-studio/protocol';
import { makeError } from '@nan-studio/protocol';
import type { NodeOutcome, NodeRunner, RunNodeRequest, StreamSink, Timer } from '../ports/index.js';

export interface SimulatedBehavior {
  readonly durationMs: number;
  readonly frames?: readonly {
    readonly atMs: number;
    readonly kind: StreamFrame['kind'];
    readonly data: string;
  }[];
  readonly outcome:
    | { readonly kind: 'completed'; readonly summary?: string }
    | { readonly kind: 'failed'; readonly runnerCode: string; readonly message: string };
}

export interface SimulatedScript {
  readonly [key: string]: SimulatedBehavior;
}

const DEFAULT_BEHAVIOR: SimulatedBehavior = {
  durationMs: 10,
  frames: [{ atMs: 5, kind: 'text', data: 'Simulated step output' }],
  outcome: { kind: 'completed', summary: 'Completed by SimulatedNodeRunner' },
};

export class SimulatedNodeRunner implements NodeRunner {
  constructor(
    private readonly timer: Timer,
    private readonly script: SimulatedScript = {},
    private readonly speed = 1,
  ) {}

  execute(req: RunNodeRequest, signal: AbortSignal, sink: StreamSink): Promise<NodeOutcome> {
    if (signal.aborted) return Promise.resolve({ kind: 'aborted' });

    const behavior =
      this.script[`${req.input.node.name}@${req.attempt}`] ??
      this.script[req.input.node.name] ??
      this.script[`${req.nodeId}@${req.attempt}`] ??
      this.script[req.nodeId] ??
      this.script['default'] ??
      DEFAULT_BEHAVIOR;

    const scale = (ms: number) => Math.max(0, Math.round(ms / Math.max(0.01, this.speed)));

    return new Promise((resolve) => {
      const cancels: (() => void)[] = [];
      let settled = false;

      const finish = (outcome: NodeOutcome) => {
        if (settled) return;
        settled = true;
        for (const c of cancels) c();
        signal.removeEventListener('abort', onAbort);
        resolve(outcome);
      };

      const onAbort = () => {
        finish({ kind: 'aborted' });
      };
      signal.addEventListener('abort', onAbort, { once: true });

      for (const f of behavior.frames ?? []) {
        cancels.push(
          this.timer.schedule(scale(f.atMs), () => {
            if (!settled && !signal.aborted) {
              sink.write(f.kind, f.data);
            }
          }),
        );
      }

      cancels.push(
        this.timer.schedule(scale(behavior.durationMs), () => {
          if (behavior.outcome.kind === 'completed') {
            finish({
              kind: 'completed',
              ...(behavior.outcome.summary !== undefined
                ? { output: { summary: behavior.outcome.summary } }
                : {}),
            });
          } else {
            finish({
              kind: 'failed',
              error: makeError('NODE_EXECUTION_FAILED', behavior.outcome.message, {
                runnerCode: behavior.outcome.runnerCode,
              }),
            });
          }
        }),
      );
    });
  }
}
