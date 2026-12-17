import type { JsonValue } from '../kernel/json.js';
import type { RuntimeChannel } from '../system/build.js';

export interface OutboundMessage {
  readonly channelId: string;
  readonly target: string;
  readonly title: string;
  readonly body: string;
  readonly metadata?: Readonly<Record<string, JsonValue>>;
}

export interface ChannelContext {
  readonly channel: RuntimeChannel;
  readonly notify: (msg: OutboundMessage) => void;
}

export interface ChannelAdapter {
  readonly id: string;
  start(ctx: ChannelContext): Promise<void>;
  stop(): Promise<void>;
  send?(out: OutboundMessage): Promise<void>;
}
