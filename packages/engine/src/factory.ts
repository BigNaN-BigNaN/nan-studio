import { compile } from '@nan-studio/core';
import { AggregateHost, InProcessStudioClient } from './host.js';
import type { StudioEnginePorts } from './ports/index.js';

export interface StudioEngine {
  readonly host: AggregateHost;
  readonly client: InProcessStudioClient;
  readonly compile: typeof compile;
}

/**
 * Composition factory for server and CLI memory mode.
 * Statically binds all core Deciders & FlowIR compiler inside engine so server/cli never import core.
 */
export function createStudioEngine(ports: StudioEnginePorts): StudioEngine {
  const host = new AggregateHost(ports);
  const client = new InProcessStudioClient(host);
  return { host, client, compile };
}
