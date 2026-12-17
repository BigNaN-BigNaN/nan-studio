import type { FederatedRole, RuntimeChannel } from '@nan-studio/protocol';
import { asFederatedNodeId } from '@nan-studio/protocol';
import { startStudioServer } from './lifecycle.js';

function parseArgv(argv: readonly string[]) {
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const cur = argv[i]!;
    if (!cur.startsWith('--')) continue;
    const eq = cur.indexOf('=');
    if (eq > 0) {
      flags[cur.slice(2, eq)] = cur.slice(eq + 1);
    } else {
      const key = cur.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    }
  }
  return flags;
}

async function main(): Promise<void> {
  const flags = parseArgv(process.argv.slice(2));
  const homeDir = typeof flags['home'] === 'string' ? flags['home'] : undefined;
  const channel =
    flags['channel'] === 'prod' || flags['channel'] === 'dev' || flags['channel'] === 'test'
      ? (flags['channel'] as RuntimeChannel)
      : undefined;
  const port = typeof flags['port'] === 'string' ? Number(flags['port']) : undefined;
  const host = typeof flags['host'] === 'string' ? flags['host'] : undefined;
  const federatedBind = flags['federated-bind'];
  const federationRoles =
    flags['roles'] === 'hub' || flags['roles'] === 'node' || flags['roles'] === 'both'
      ? (flags['roles'] as FederatedRole)
      : undefined;
  const nodeId = typeof flags['node-id'] === 'string' ? asFederatedNodeId(flags['node-id']) : undefined;
  const joinToken = typeof flags['join-token'] === 'string' ? flags['join-token'] : undefined;
  const hubUrl = typeof flags['hub-url'] === 'string' ? flags['hub-url'] : undefined;
  const successorOfPid =
    typeof flags['successor-of'] === 'string' ? Number(flags['successor-of']) : undefined;

  const res = await startStudioServer({
    ...(homeDir ? { homeDir } : {}),
    ...(channel ? { channel } : {}),
    ...(port !== undefined && !Number.isNaN(port) ? { port } : {}),
    ...(host ? { host } : {}),
    ...(federatedBind !== undefined ? { federatedBind } : {}),
    ...(federationRoles ? { federationRoles } : {}),
    ...(nodeId ? { nodeId } : {}),
    ...(joinToken ? { joinToken } : {}),
    ...(hubUrl ? { hubUrl } : {}),
    ...(successorOfPid !== undefined && !Number.isNaN(successorOfPid) ? { successorOfPid } : {}),
    registerSignalHandlers: true,
    onExitProcess: (code) => {
      process.exit(code);
    },
  });

  if (!res.ok) {
    process.stderr.write(`${JSON.stringify(res.error)}\n`);
    process.exit(1);
  }
}

void main();
