import type {
  AgentConfig,
  AnyEnvelope,
  BlobRef,
  CompileEnv,
  EngineId,
  EngineStatus,
  IdKind,
  IdOf,
  LogRef,
  StreamFrame,
  StreamId,
  TurnId,
  WorkspaceConfig,
  WorkspaceId,
} from '@nan-studio/protocol';
import type {
  BlobStore,
  Clock,
  CompileEnvReader,
  EngineDriver,
  EngineRegistry,
  EventStore,
  IdGenerator,
  PromptAssembleRequest,
  PromptAssembler,
  StreamStore,
  Timer,
  TurnCredentialIssuer,
} from '../ports/index.js';

export class InMemoryEventStore implements EventStore {
  private readonly streams = new Map<StreamId, AnyEnvelope[]>();
  private readonly globalLog: { readonly globalPos: number; readonly envelope: AnyEnvelope }[] = [];
  private nextGlobalPos = 1;
  failNextAppend = false;

  async append(streamId: StreamId, expectedSeq: number, events: readonly AnyEnvelope[]): Promise<void> {
    if (this.failNextAppend) {
      this.failNextAppend = false;
      throw new Error('Injected EventStore append failure');
    }
    const list = this.streams.get(streamId) ?? [];
    const curSeq = list.length > 0 ? list[list.length - 1]!.seq : 0;
    if (curSeq !== expectedSeq) {
      throw new Error(`Seq conflict on ${streamId}: expected ${expectedSeq}, got ${curSeq}`);
    }
    for (const ev of events) {
      list.push(ev);
      this.globalLog.push({ globalPos: this.nextGlobalPos++, envelope: ev });
    }
    this.streams.set(streamId, list);
  }

  async read(streamId: StreamId, afterSeq: number): Promise<readonly AnyEnvelope[]> {
    const list = this.streams.get(streamId) ?? [];
    return list.filter((e) => e.seq > afterSeq);
  }

  async readGlobal(afterGlobalPos: number, limit: number) {
    return this.globalLog.filter((x) => x.globalPos > afterGlobalPos).slice(0, limit);
  }

  async listStreams(prefix: string): Promise<readonly StreamId[]> {
    return [...this.streams.keys()].filter((k) => k.startsWith(prefix));
  }

  async deleteStream(streamId: StreamId): Promise<void> {
    this.streams.delete(streamId);
    for (let i = this.globalLog.length - 1; i >= 0; i--) {
      if (this.globalLog[i]!.envelope.streamId === streamId) {
        this.globalLog.splice(i, 1);
      }
    }
  }
}

export class InMemoryStreamStore implements StreamStore {
  private readonly frames = new Map<TurnId, StreamFrame[]>();

  async append(turnId: TurnId, batch: readonly StreamFrame[]): Promise<void> {
    const list = this.frames.get(turnId) ?? [];
    list.push(...batch);
    this.frames.set(turnId, list);
  }

  async read(turnId: TurnId, fromOffset: number): Promise<readonly StreamFrame[]> {
    const list = this.frames.get(turnId) ?? [];
    return list.filter((f) => f.offset > fromOffset);
  }

  async close(turnId: TurnId): Promise<LogRef> {
    const list = this.frames.get(turnId) ?? [];
    let byteSize = 0;
    for (const f of list) byteSize += f.data.length;
    return {
      turnId,
      runId: null,
      frameCount: list.length,
      byteSize,
    };
  }
}

export class InMemoryBlobStore implements BlobStore {
  private readonly blobs = new Map<string, Uint8Array>();
  private seq = 0;

  async put(data: Uint8Array, mime: string): Promise<BlobRef> {
    const sha256 = `mem_${++this.seq}_${data.byteLength}`;
    this.blobs.set(sha256, new Uint8Array(data));
    return { sha256, size: data.byteLength, mime };
  }

  async get(sha256: string): Promise<Uint8Array | null> {
    return this.blobs.get(sha256) ?? null;
  }
}

export class FakeClock implements Clock {
  private currentMs: number;
  constructor(initialMs = 1000) {
    this.currentMs = initialMs;
  }
  nowMs(): number {
    return this.currentMs;
  }
  advance(ms: number): void {
    this.currentMs += ms;
  }
}

export class SequentialIds implements IdGenerator {
  private counters = new Map<string, number>();
  next<K extends IdKind>(kind: K): IdOf<K> {
    const n = (this.counters.get(kind) ?? 0) + 1;
    this.counters.set(kind, n);
    return `${kind}_${n}` as IdOf<K>;
  }
}

interface ScheduledTask {
  readonly id: number;
  readonly fireAt: number;
  readonly fn: () => void;
  cancelled: boolean;
}

export class FakeTimer implements Timer {
  private now = 0;
  private nextId = 1;
  private readonly tasks: ScheduledTask[] = [];

  constructor(private readonly autoMicrotask = false) {}

  schedule(delayMs: number, fn: () => void): () => void {
    const task: ScheduledTask = {
      id: this.nextId++,
      fireAt: this.now + Math.max(0, delayMs),
      fn,
      cancelled: false,
    };
    this.tasks.push(task);
    if (this.autoMicrotask && delayMs <= 50) {
      queueMicrotask(() => {
        if (!task.cancelled) {
          task.cancelled = true;
          task.fn();
        }
      });
    }
    return () => {
      task.cancelled = true;
    };
  }

  advanceBy(ms: number): void {
    this.now += ms;
    this.tasks.sort((a, b) => a.fireAt - b.fireAt);
    while (this.tasks.length > 0 && this.tasks[0]!.fireAt <= this.now) {
      const t = this.tasks.shift()!;
      if (!t.cancelled) {
        t.cancelled = true;
        t.fn();
      }
    }
  }

  flushAll(): void {
    while (this.tasks.length > 0) {
      const t = this.tasks.shift()!;
      if (!t.cancelled) {
        t.cancelled = true;
        t.fn();
      }
    }
  }
}

export class NoopTurnCredentialIssuer implements TurnCredentialIssuer {
  issue(): Readonly<Record<string, string>> {
    return {};
  }
  revoke(): void {}
}

export class InMemoryCompileEnvReader implements CompileEnvReader {
  constructor(private readonly env: CompileEnv = { configGeneration: 1, agents: {}, workspaces: {} }) {}
  getCompileEnv(): CompileEnv {
    return this.env;
  }
  getAgent(): AgentConfig | undefined {
    return undefined;
  }
  getWorkspace(): WorkspaceConfig | undefined {
    return undefined;
  }
  getDefaultWorkspaceId(): WorkspaceId | undefined {
    return this.env.defaultWorkspaceId;
  }
}

export class SimplePromptAssembler implements PromptAssembler {
  constructor(private readonly blobs: BlobStore) {}
  async assemble(req: PromptAssembleRequest) {
    const prompt = `${req.input.work.goal}\nNode: ${req.input.node.name}`;
    const inputRef = await this.blobs.put(new TextEncoder().encode(prompt), 'text/plain');
    return { prompt, inputRef };
  }
}

export class InMemoryEngineRegistry implements EngineRegistry {
  private readonly drivers = new Map<EngineId, EngineDriver>();
  register(driver: EngineDriver): void {
    this.drivers.set(driver.id, driver);
  }
  get(id: EngineId): EngineDriver | undefined {
    return this.drivers.get(id);
  }
  async list(): Promise<readonly EngineStatus[]> {
    return Promise.all([...this.drivers.values()].map((d) => d.probe()));
  }
}
