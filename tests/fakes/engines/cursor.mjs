#!/usr/bin/env node
import { appendFileSync as captureArgs, readFileSync } from 'node:fs';

const scenario = process.env['NAN_FAKE_SCRIPT'] ?? 'happy';
if (process.env['NAN_ARGV_TRACE'])
  captureArgs(process.env['NAN_ARGV_TRACE'], `${JSON.stringify(process.argv.slice(2))}\n`);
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
  if (args.includes('--list-models')) {
    if (process.env['NAN_FAKE_SCRIPT'] === 'advanced_catalog') {
      process.stdout.write('gpt-6.2-sol-high - Test High\n');
      return;
    }
    process.stdout.write('composer-1 - Composer 1 (default)\ngpt-5 - GPT-5\n');
    return;
  }
  if (args.includes('--version')) {
    process.stdout.write('cursor-agent 0.9.1\n');
    return;
  }
  if (args.includes('login')) {
    process.stdout.write('Open https://cursor.example.test/login\nLogged in\n');
    return;
  }
  if (args.includes('logout')) {
    process.stdout.write('Logged out\n');
    return;
  }
  if (args.includes('update')) {
    process.stdout.write('cursor-agent updated\n');
    return;
  }
  if (args.includes('status')) {
    if (scenario === 'auth_error') {
      process.stdout.write('Not logged in\n');
      process.exit(1);
    }
    process.stdout.write('✓ Logged in as fake@cursor.test\n');
    return;
  }
  const stdinData = readAllStdin();
  if (scenario === 'stall') {
    await new Promise((r) => setTimeout(r, 60000));
    return;
  }
  if (scenario === 'crash') {
    process.stderr.write('cursor-agent error\n');
    process.exit(1);
  }
  if (scenario === 'auth_error') {
    process.stderr.write('Not logged in. Please run cursor-agent login or set CURSOR_API_KEY.\n');
    process.exit(1);
  }
  const isResume = args.includes('--resume');
  emit({ type: 'system', subtype: 'init', session_id: 'cur-sess-1', args, stdinLen: stdinData.length });
  emit({ type: 'thinking', text: 'Analyzing codebase' });
  emit({
    type: 'tool_call',
    subtype: 'started',
    call_id: 'c1',
    tool_call: { readToolCall: { args: { path: 'src/index.ts' } } },
  });
  emit({ type: 'tool_call', subtype: 'completed', call_id: 'c1', result: 'ok' });
  emit({
    type: 'result',
    subtype: 'success',
    session_id: 'cur-sess-1',
    result: isResume ? 'Cursor resumed ok' : 'Cursor turn ok',
  });
}

void run();
