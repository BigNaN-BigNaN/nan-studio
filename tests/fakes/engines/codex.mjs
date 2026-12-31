#!/usr/bin/env node
import { appendFileSync as captureArgs, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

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

async function serveModels() {
  let initialized = false;
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    const { id, method, params } = JSON.parse(line);
    if (method === 'initialize') {
      emit({ id, result: {} });
    } else if (method === 'initialized') {
      initialized = true;
    } else if (method === 'model/list') {
      if (!initialized || scenario === 'models_error' || scenario === 'auth_error') {
        emit({ id, error: { code: -32600, message: 'Model catalog unavailable' } });
      } else if (params.cursor === 'next') {
        const model = scenario === 'models_changed' ? 'codex-new' : 'codex-default';
        emit({
          id,
          result: { data: [{ model, displayName: '默认模型', isDefault: true }], nextCursor: null },
        });
      } else {
        emit({ method: 'account/updated', params: {} });
        emit({
          id,
          result: {
            data: [
              {
                id: 'catalog-entry',
                model: 'codex-fast',
                supportedReasoningEfforts: [{ reasoningEffort: 'ultra' }, { reasoningEffort: 'persistent' }],
                additionalSpeedTiers: ['fast'],
                contextWindow: 272000,
                maxContextWindow: 872000,
                autoCompactTokenLimit: 240000,
                displayName: '快速模型',
              },
              { model: 'codex-hidden', hidden: true },
            ],
            nextCursor: 'next',
          },
        });
      }
    }
  }
}

/** Plays every role of a wish. It answers by what the prompt asks for. */
function wishTree(prompt) {
  if (prompt.includes('"understanding"')) {
    const later = prompt.includes('选定了');
    return JSON.stringify({
      understanding: { said: ['能看文本'], guessed: ['自己在电脑上用'], unconsidered: ['文件编码可能不同'] },
      changes: later ? '你选定了第一版，接着做搜索' : '第一次规划',
      next: {
        title: later ? '搜索文本' : '打开文本',
        card: {
          why: '先确认看起来舒服',
          outcomes: ['打开一份文本文件并阅读'],
          variants: [
            { name: '安静', tradeoff: '只留正文' },
            { name: '齐全', tradeoff: '按钮都在眼前' },
          ],
          acceptance: ['在画布里点开网页，打开示例文本'],
          excluded: ['编辑文本'],
          questions: [{ text: '要不要深色？', advice: '先不要', options: ['先不要', '一起做'] }],
          team: [
            {
              name: '制作一',
              duty: '做网页',
              role: 'maker',
              handoffTo: '检查员',
              prompt: '写一个文本查看网页。',
            },
            {
              name: '检查员',
              duty: '逐份试用',
              role: 'checker',
              handoffTo: '负责人',
              prompt: '逐份打开试用。',
            },
          ],
          scope: ['从零开始，不联网'],
          budget: { minutes: 30, turns: 24 },
        },
      },
      later: ['记住上次读到哪里'],
    });
  }
  if (prompt.includes('"type":"submit"')) {
    const jobs = [...prompt.matchAll(/^- ([A-Z]\d*)「/gm)].map((m) => m[1]);
    const wake = prompt.split('唤醒原因：')[1] ?? '';
    const done = [...prompt.matchAll(/^- t\d+ 检查员 成品 (\S+) 已完成，检查通过/gm)].map((m) => m[1]);
    const made = /(t\d+) 制作一（成品/.exec(wake)?.[1];
    if (made)
      return JSON.stringify({
        actions: [{ type: 'relay', task: made, member: '检查员', instruction: '请打开试用' }],
      });
    const next = jobs.find((j) => !done.includes(j));
    if (next)
      return JSON.stringify({
        actions: [{ type: 'assign', member: '制作一', variant: next, instruction: '按约定做出网页' }],
      });
    return JSON.stringify({
      actions: [
        {
          type: 'submit',
          candidates: jobs.map((variant) => ({
            variant,
            summary: '能打开并阅读文本',
            open: '点开 index.html',
            steps: ['打开示例文本'],
            notVerified: ['很大的文件'],
          })),
        },
      ],
    });
  }
  if (prompt.includes('结论：通过')) return '打开了示例文本，显示正常。\n结论：通过';
  writeFileSync(
    join(process.cwd(), 'index.html'),
    '<!doctype html><meta charset="utf-8"><title>文本查看</title><h1>示例文本</h1><p>第一行</p>',
  );
  return '网页做好了，点开 index.html 就能看。';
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
  if (args[0] === 'app-server') {
    await serveModels();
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
    item: {
      id: 'it_3',
      type: 'agent_message',
      text:
        scenario === 'wish-tree'
          ? wishTree([stdinData, ...args].join('\n'))
          : isResume
            ? 'Codex resumed ok'
            : 'Codex turn ok',
    },
  });
  emit({ type: 'turn.completed', usage: { input_tokens: 80, output_tokens: 30 } });
}

void run();
