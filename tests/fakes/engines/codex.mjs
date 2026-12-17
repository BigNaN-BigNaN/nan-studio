#!/usr/bin/env node
import { readFileSync } from 'node:fs';

const scenario = process.env['NAN_FAKE_SCRIPT'] ?? 'happy';
const args = process.argv.slice(2);

function readAllStdin() {
  if (process.stdin.isTTY) return '';
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function emit(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

async function run() {
  if (args.includes('--version')) {
    process.stdout.write('codex-cli 0.21.0\n');
    return;
  }
  if (args[0] === 'login' && args[1] === 'status') {
    if (scenario === 'auth_error') {
      process.stdout.write('Not logged in\n');
      process.exit(1);
    }
    process.stdout.write('Logged in as fake@openai.test\n');
    return;
  }
  if (args[0] === 'login' && args.includes('--device-auth')) {
    process.stdout.write('Visit https://auth.openai.example.test/device and enter code ABCD-1234\n');
    return;
  }
  if (args[0] === 'logout') {
    process.stdout.write('Logged out\n');
    return;
  }
  const stdinData = readAllStdin();
  if (scenario === 'stall') {
    await new Promise((r) => setTimeout(r, 60000));
    return;
  }
  if (scenario === 'crash') {
    process.stderr.write('codex fatal error\n');
    process.exit(1);
  }
  if (scenario === 'auth_error') {
    process.stderr.write('401 Unauthorized: Missing OPENAI_API_KEY or not logged in.\n');
    process.exit(1);
  }
  const isResume = args.includes('resume');
  emit({ type: 'thread.started', thread_id: 'codex-thread-1', args, stdinLen: stdinData.length });
  emit({ type: 'item.started', item: { id: 'it_1', type: 'command_execution', command: 'git status' } });
  emit({
    type: 'item.completed',
    item: { id: 'it_1', type: 'command_execution', aggregated_output: 'clean', exit_code: 0 },
  });
  emit({ type: 'item.completed', item: { id: 'it_2', type: 'reasoning', text: 'Reviewed status' } });
  emit({
    type: 'item.completed',
    item: { id: 'it_3', type: 'agent_message', text: isResume ? 'Codex resumed ok' : 'Codex turn ok' },
  });
  emit({ type: 'turn.completed', usage: { input_tokens: 80, output_tokens: 30 } });
}

void run();
