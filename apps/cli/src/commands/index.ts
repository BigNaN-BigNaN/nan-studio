import { err, makeError, ok } from '@nan-studio/protocol';
import { boolFlag, parseCliArgs } from '../args.js';
import { checkAgentCredentialGuard, resolveCliTarget } from '../connect.js';
import { emitResult } from '../output.js';
import { runDemoCommand } from './examples/demo.js';
import { runDogfoodCommand } from './examples/dogfood.js';
import { runPlanCommand } from './execution/plan.js';
import { runRunCommand } from './execution/run.js';
import { runWorkCommand } from './execution/work.js';
import { runOperations } from './operations/operations.js';
import { runOperator } from './operations/operator.js';
import { runAdminCommand } from './system/admin.js';
import { runEngineCommand } from './system/engine.js';
import { runHubCommand } from './system/hub.js';
import { runServerCommand } from './system/server.js';
import { runStartCommand } from './system/start.js';
import { runWebCommand } from './system/web.js';
import { consumeUpdateResultNotice, runUpdateCommand } from './update/update.js';
import { runConfigCommand } from './workspace/config.js';
import { runLocksCommand } from './workspace/locks.js';
import { runWorkspaceCommand } from './workspace/workspace.js';

const HELP_TEXT = `NaN-Studio CLI (nan)

Usage: nan <domain> [action] [args] [flags]

Domains:
  start        Ensure local server is running and open Web UI in browser (--no-open|--port|--view)
  demo         Run an interactive sample workflow & plan
  op           list|catalog|<operation> --workspace <id> [--packs view,draft] [--input <json>|--input-file <file>]
  review       list|show|approve|reject [id] [--confirm <code>]
  operator     list|<operation> [--input <json>|--input-file <file>] [--confirm <operation>]
  mcp          stdio --workspace <id> [--packs view,draft]
  dogfood      seed|new|templates (self-host workspace & rich seed)
  work         create|list|show|start|approve|reject|retry|rerun|cancel|diff|export
  run          create|list|show|send|decide|abort|close|handoff|transcript
  plan         create|list|show|claim-handoff|chat|branch-add|branch-confirm|join-add|wait-feed|isolation|assist|ask-next|close
  config       snapshot|show|validate|reload|put|delete
  workspace    register|topology|orphans|gc|lease list|mount|sync|land|release
  locks        list|acquire|release|force-release
  engine       list|probe|models|default|alias|auth|install|update|login|logout|codebuddy-key
  server       start|run|status|stop|restart|restart-cancel|logs
  hub          init|join|status|members|workspaces|sync|dispatch|diff
  admin        version|backup|rebuild|diagnostics
  update       check|apply (prod channel only)
  web          Mint a reusable 24-hour browser login URL (--next|--view|--plan)

Global flags:
  --channel prod|dev|test   --home <dir>   --server <url>   --token <tok>   --json   --help`;

export async function runCli(argv: readonly string[]): Promise<number> {
  const args = parseCliArgs(argv);
  const json = boolFlag(args, 'json');
  const domain = args.positionals[0];
  const action = args.positionals[1];

  if (!domain || domain === 'help' || boolFlag(args, 'help')) {
    return emitResult('help', ok({ usage: HELP_TEXT }), json, () => HELP_TEXT);
  }

  const targetRes = resolveCliTarget(args);
  if (!targetRes.ok) {
    return emitResult(domain, targetRes, json);
  }
  const target = targetRes.value;

  const guardErr = checkAgentCredentialGuard(target.channel, domain, action);
  if (guardErr) {
    return emitResult(domain, err(guardErr), json);
  }

  if (domain === 'operator' || domain === 'review') return runOperator(args, target, json);
  if (domain === 'mcp' || domain === 'op') return runOperations(args, target, json);
  if (domain !== 'update') {
    consumeUpdateResultNotice(target.homeDir, json);
  }

  switch (domain) {
    case 'start':
      return runStartCommand(args, target, json);
    case 'demo':
      return runDemoCommand(args, target, json);
    case 'dogfood':
      return runDogfoodCommand(args, action, target, json);
    case 'work':
      return runWorkCommand(args, action, target, json);
    case 'run':
      return runRunCommand(args, action, target, json);
    case 'plan':
      return runPlanCommand(args, action, target, json);
    case 'config':
      return runConfigCommand(args, action, target, json);
    case 'workspace':
      return runWorkspaceCommand(args, action, target, json);
    case 'locks':
      return runLocksCommand(args, action, target, json);
    case 'engine':
      return runEngineCommand(args, action, target, json);
    case 'server':
      return runServerCommand(args, action, target, json);
    case 'hub':
      return runHubCommand(args, action, target, json);
    case 'admin':
      return runAdminCommand(args, action, target, json);
    case 'update':
      return runUpdateCommand(args, action, target, json);
    case 'web':
      return runWebCommand(args, target, json);
    case 'version':
      return runAdminCommand(args, 'version', target, json);
    default:
      return emitResult(
        domain,
        err(makeError('INVALID_COMMAND_PAYLOAD', `Unknown command "${domain}". Run "nan --help".`)),
        json,
      );
  }
}
