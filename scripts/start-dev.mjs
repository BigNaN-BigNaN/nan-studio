import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const home = join(homedir(), '.ns-dev');
const url = 'http://127.0.0.1:47220/';

function instance() {
  let info;
  try {
    info = JSON.parse(readFileSync(join(home, 'server.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  if (info.build?.channel !== 'dev' || info.host !== '127.0.0.1' || info.port !== 47220) {
    throw Error('现有服务与本机 dev 配置不符，已停止操作。');
  }
  return info.instanceId;
}

function server(action, ...flags) {
  const args = [
    '--import',
    'tsx',
    'apps/cli/src/main.ts',
    'server',
    action,
    '--channel',
    'dev',
    '--home',
    home,
    '--json',
    ...flags,
  ];
  const result = spawnSync(process.execPath, args, { encoding: 'utf8', windowsHide: true });
  if (result.error) throw result.error;
  if (!result.stdout) throw Error(result.stderr || '开发服务命令未返回结果。');
  const { ok, data, error } = JSON.parse(result.stdout);
  if (!ok && action === 'status' && error.code === 'STORE_UNAVAILABLE') return;
  if (!ok) throw Error(error.message);
  return data;
}

async function startDev() {
  const index = readFileSync('dist/web/index.html', 'utf8');
  const previous = instance();
  let current = previous && server('status');
  if (current && (current.busy.runningNodes.length || current.busy.runningRuns.length)) {
    console.log('[nan] dev 还有任务在执行，等待空闲后重启。关闭窗口可取消等待。');
    do {
      await sleep(5000);
      current = instance() && server('status');
    } while (current && (current.busy.runningNodes.length || current.busy.runningRuns.length));
  }
  if (current && (current.instanceId !== previous || current.build.channel !== 'dev')) {
    throw Error('开发服务实例已变更，请重试。');
  }
  const start = () => server('start', '--host', '127.0.0.1', '--port', '47220');
  if (current) {
    const result = server('restart', '--idle');
    // A deferred restart only shuts down the old process. The CLI starts a successor only when idle.
    if (result.pending) {
      console.log('[nan] 正在等待现有任务完成，请保持窗口打开。');
      while (instance() === previous) await sleep(1000);
      if (!instance()) start();
    }
  } else {
    start();
  }

  // The restart command may return while the old in-memory bundle is still being served.
  for (let i = 0; i < 80; i++) {
    const next = instance();
    if (next && next !== previous) {
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (response.ok && (await response.text()) === index) {
        console.log(`[nan] dev 已就绪，请打开或刷新 ${url}`);
        return;
      }
      throw Error('开发服务返回的网页与本次编译结果不一致。');
    }
    await sleep(250);
  }
  throw Error('等待开发服务启动超时，请检查 .ns-dev 下的服务日志。');
}

startDev().catch((error) => {
  console.error('[nan]', error.message);
  process.exitCode = 1;
});
