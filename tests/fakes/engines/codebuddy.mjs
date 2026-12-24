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
  if (args.includes('--help')) {
    process.stdout.write('Usage: codebuddy [options]\n  --model <model> (default: deepseek-v3, glm-4.5)\n');
    return;
  }
  if (args.includes('--version')) {
    process.stdout.write('codebuddy 2.1.0\n');
    return;
  }
  if (args.includes('-p') && args.includes('echo') && args.includes('ping')) {
    if (scenario === 'auth_error') {
      process.stdout.write('401 Unauthorized: login required\n');
      process.exit(1);
    }
    process.stdout.write('ping\n');
    return;
  }
  const stdinData = readAllStdin();
  if (scenario === 'stall') {
    await new Promise((r) => setTimeout(r, 60000));
    return;
  }
  if (scenario === 'crash') {
    process.stderr.write('codebuddy exit error\n');
    process.exit(3);
  }
  if (scenario === 'auth_error') {
    emit({
      type: 'result',
      subtype: 'error',
      is_error: true,
      errors: ['401 Unauthorized: missing CODEBUDDY_API_KEY or login required'],
    });
    process.exit(1);
  }
  const isResume = args.includes('--resume');
  emit({ type: 'system', subtype: 'init', session_id: 'cb-sess-1', args, stdinLen: stdinData.length });
  emit({
    type: 'assistant',
    message: { content: [{ type: 'text', text: isResume ? 'CodeBuddy resumed ok' : 'CodeBuddy turn ok' }] },
  });
  emit({
    type: 'result',
    subtype: 'success',
    session_id: 'cb-sess-1',
    result: isResume ? 'CodeBuddy resumed ok' : 'CodeBuddy turn ok',
  });
}

void run();
