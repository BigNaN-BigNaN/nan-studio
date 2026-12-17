import type { ChannelAdapter } from '@nan-studio/protocol';

/**
 * Doc 21 IM Channels placeholder.
 * IM SDKs (Feishu/WeCom/Slack) are intentionally NOT implemented in this phase.
 * Future ChannelAdapters mount here and dispatch exclusively via StudioClient / engine facade.
 */
export const REGISTERED_CHANNELS: readonly ChannelAdapter[] = [];
