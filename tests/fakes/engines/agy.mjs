#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { appendFileSync as captureArgs, readFileSync } from 'node:fs';

const scenario = process.env['NAN_FAKE_SCRIPT'] ?? 'happy';
if (process.env['NAN_ARGV_TRACE'])
  captureArgs(process.env['NAN_ARGV_TRACE'], `${JSON.stringify(process.argv.slice(2))}\n`);
const args = process.argv.slice(2);

function emit(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function readAllStdin() {
  if (process.stdin.isTTY) return '';
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

async function run() {
  if (args.includes('--version')) {
    process.stdout.write('agy 1.2.0\n');
    return;
  }
  if (args[0] === 'models') {
    if (scenario === 'auth_error') {
      process.stderr.write('Error: Authentication required. Please sign in with agy login.\n');
      process.exit(1);
    }
    process.stdout.write('claude-sonnet-4-5\tClaude Sonnet 4.5\ngemini-2.5-pro\tGemini 2.5 Pro\n');
    return;
  }
  if (args[0] === 'update') {
    process.stdout.write('agy updated to 1.2.0\n');
    return;
  }
  if (args[0] === '-p' && args[1] === '/logout') {
    process.stdout.write('Logged out of AGY\n');
    return;
  }
  if (args[0] === 'acp' && args.includes('--login')) {
    process.stdout.write('Open https://auth.example.test/agy?state=1 to authenticate\n');
    process.stdin.setEncoding('utf8');
    await new Promise((resolve) => {
      let buf = '';
      const onData = (chunk) => {
        buf += chunk;
        if (buf.includes('\n')) {
          process.stdin.off('data', onData);
          process.stdout.write(`CALLBACK:${buf.trim()}\n`);
          resolve();
        }
      };
      process.stdin.on('data', onData);
      process.stdin.once('end', resolve);
    });
    return;
  }

  const stdinData = readAllStdin();

  if (scenario === 'stall') {
    emit({ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'slow.ts' } });
    await new Promise((r) => setTimeout(r, 60000));
    return;
  }
  if (scenario === 'crash') {
    process.stderr.write('agy fatal error: simulated crash\n');
    process.exit(2);
  }
  if (scenario === 'auth_error') {
    process.stderr.write('Error: Authentication required. Please sign in with agy login.\n');
    process.exit(1);
  }
  if (scenario === 'grandchild') {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    emit({ type: 'system', subtype: 'init', session_id: 'agy-sess-gc', childPid: child.pid });
    await new Promise((r) => setTimeout(r, 60000));
    return;
  }

  const isResume = args.includes('--resume');
  emit({
    type: 'system',
    subtype: 'init',
    session_id: isResume ? 'agy-sess-resumed' : 'agy-sess-1',
    args,
    stdinLen: stdinData.length,
  });
  emit({
    type: 'assistant',
    message: { content: [{ type: 'thinking', thinking: 'Checking workspace files' }] },
  });
  emit({ type: 'tool_use', id: 'tool_1', name: 'read_file', input: { path: 'README.md' } });
  emit({ type: 'tool_result', id: 'tool_1', output: 'ok', is_error: false });
  emit({
    type: 'result',
    subtype: 'success',
    session_id: 'agy-sess-1',
    result: isResume ? 'AGY resumed complete' : 'AGY turn complete',
    usage: { input_tokens: 100, output_tokens: 40 },
  });
}

void run();
