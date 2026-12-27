import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { createTestSandbox } from '@nan-studio/test-sandbox';
import { describe, expect, it, vi } from 'vitest';
import { getSessionFilePath, type SessionRecord, startSandboxServer } from '../../scripts/ux-browser.ts';

const ROOT = resolve(import.meta.dirname, '../..');
const SCRIPT = resolve(ROOT, 'scripts/ux-browser.ts');

describe('ux:browser CLI', () => {
  it.each(process.platform === 'win32' ? ['failure', 'timeout', 'locked'] : ['failure', 'timeout'])(
    '[REL-D02] [UX-07] start cleans up before session registration and reports leftovers (%s)',
    async (scenario) => {
      const sb = createTestSandbox();
      const session = `ux07-${basename(sb.root)}`;
      const file = getSessionFilePath(session);
      const preload = resolve(sb.root, 'ticket.mjs');
      const evidence = resolve(sb.root, 'sandbox.json');
      // Fail at the ticket request after the real server is up, independent of installed browsers.
      writeFileSync(
        preload,
        `
        import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
        import { tmpdir } from 'node:os';
        import { join } from 'node:path';
        import { DatabaseSync } from 'node:sqlite';
        if (process.argv.includes('__daemon')) {
          globalThis.fetch = async () => {
            const root = tmpdir();
            const home = join(root, readdirSync(root).find(name => name.startsWith('nan-ux-sandbox-')));
            const { pid } = JSON.parse(readFileSync(join(home, 'server.json'), 'utf8'));
            writeFileSync(join(root, 'sandbox.json'), JSON.stringify({ home, pid }));
            if ('${scenario}' === 'locked') globalThis.lock = new DatabaseSync(join(home, 'held.db'));
            if ('${scenario}' === 'timeout') return new Promise(() => {});
            throw new Error('UX-07 ticket failure');
          };
        }`,
      );
      const env = {
        TEMP: sb.root,
        TMP: sb.root,
        TMPDIR: sb.root,
        NODE_OPTIONS: `--import=${pathToFileURL(preload)}`,
      };
      const run = (...args: string[]) =>
        sb.spawnNode(SCRIPT, [...args, '--session', session], { cwd: ROOT, env }).wait();
      try {
        const started = await run('start', '--sandbox');
        expect(started.code, started.stderr).toBe(1);
        expect(started.stderr).toContain(scenario === 'timeout' ? '超时' : 'UX-07 ticket failure');
        const { home, pid } = JSON.parse(readFileSync(evidence, 'utf8'));
        expect(dirname(home)).toBe(sb.root);
        expect(existsSync(file)).toBe(false);
        expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
        if (scenario === 'locked') {
          expect(existsSync(resolve(home, 'held.db'))).toBe(true);
          expect(started.stderr).toContain('警告：沙箱清理失败');
          expect(started.stderr).toContain(home);
          expect(started.stderr).toMatch(/EBUSY|EPERM|EACCES|ENOTEMPTY/);
        } else {
          expect(existsSync(home)).toBe(false);
          expect(started.stderr).not.toContain('警告：');
        }
        const stopped = await run('stop');
        expect(stopped.code, stopped.stderr).toBe(0);
        expect(stopped.stdout).toContain('未运行');
      } finally {
        if (existsSync(file)) await run('stop');
        await sb.dispose();
      }
    },
  );

  it.each(process.platform === 'win32' ? ['clean', 'locked'] : ['clean'])(
    '[REL-D02] [UX-05] stop waits for sandbox cleanup and reports the result (%s)',
    async (scenario) => {
      const sb = createTestSandbox();
      const session = `ux05-${basename(sb.root)}`;
      const file = getSessionFilePath(session);
      const env = { TEMP: sb.root, TMP: sb.root, TMPDIR: sb.root };
      const run = (...args: string[]) =>
        sb.spawnNode(SCRIPT, [...args, '--session', session], { cwd: ROOT, env }).wait();
      let lock: DatabaseSync | undefined;
      try {
        if (process.platform === 'win32') mkdirSync(resolve(sb.home, 'AppData/Local'), { recursive: true });
        const started = await run('start', '--sandbox');
        expect(started.code, started.stderr).toBe(0);
        const record = JSON.parse(readFileSync(file, 'utf8')) as SessionRecord;
        const home = record.sandboxHome!;
        expect(dirname(home)).toBe(sb.root);
        expect(existsSync(resolve(home, 'server.json'))).toBe(true);
        if (scenario === 'locked') lock = new DatabaseSync(resolve(home, 'held.db'));

        const stopped = await run('stop');
        expect(stopped.code, stopped.stderr).toBe(0);
        expect(existsSync(file)).toBe(false);
        expect(() => process.kill(record.sandboxServerPid!, 0)).toThrow(/ESRCH/);
        if (lock) {
          expect(stopped.stderr).toContain('沙箱清理失败');
          expect(stopped.stderr).toContain(home);
          expect(stopped.stderr).toMatch(/EBUSY|EPERM|EACCES|ENOTEMPTY/);
          expect(stopped.stdout).not.toContain('释放全部资源锁');
        } else {
          expect(existsSync(home)).toBe(false);
          expect(stopped.stderr).not.toContain('沙箱清理失败');
        }
      } finally {
        lock?.close();
        if (existsSync(file)) await run('stop');
        await sb.dispose();
      }
    },
  );

  it('[REL-D02] [UX-02] reassigns a hidden sidebar ref to the visible canvas control on resize', async () => {
    const sb = createTestSandbox();
    const session = `ux02-${process.pid}`;
    const run = async (...args: string[]) => {
      const result = await sb.spawnNode(SCRIPT, [...args, '--session', session], { cwd: ROOT }).wait();
      expect(result.code, result.stderr).toBe(0);
      return result.stdout;
    };
    const html = `
      <style>@media (max-width: 600px) { aside { display: none } }</style>
      ${'<button>工具</button>'.repeat(17)}
      <aside><button>添加标签</button></aside>
      <button onclick="document.title = this.textContent">适应画布</button>
      <span data-ux-ref="e99"></span>
      <button style="visibility: hidden">隐藏</button>
      <div style="opacity: 0"><button>透明</button></div>
      <button style="pointer-events: none">不可点击</button>
      <div inert><button>不可交互</button></div>
      <button disabled>禁用</button>`;
    try {
      // Installed Chromium browsers need a local app data directory in the sandbox profile.
      if (process.platform === 'win32') mkdirSync(resolve(sb.home, 'AppData/Local'), { recursive: true });
      await run('start', '--url', `data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      expect(await run('snapshot')).toContain('[e18] <button> 添加标签');
      await run('viewport', '390x844');
      expect(await run('snapshot')).toContain('[e18] <button> 适应画布');
      const refs = await run(
        'eval',
        "[...document.querySelectorAll('[data-ux-ref]')].map(el => el.dataset.uxRef)",
      );
      expect(JSON.parse(refs).value).toEqual(Array.from({ length: 18 }, (_, i) => `e${i + 1}`));
      await run('click', 'e18');
      expect(JSON.parse(await run('eval', 'document.title')).value).toBe('适应画布');
    } finally {
      try {
        await run('stop');
      } finally {
        await sb.dispose();
      }
    }
  });

  it('[REL-D02] starts an isolated sandbox from an agent with another channel credential', async () => {
    const sb = createTestSandbox();
    vi.stubEnv('NAN_STUDIO_CRED_CHANNEL', 'prod');
    vi.stubEnv('NAN_STUDIO_TOKEN', 'fixture-token');
    try {
      const { child, info } = await startSandboxServer(sb.home);
      try {
        expect(info.build.channel).toBe('test');
        expect(info.port).toBeGreaterThan(0);
        expect(info.token).not.toBe('fixture-token');
      } finally {
        const closed = once(child, 'close');
        child.kill();
        await closed;
      }
    } finally {
      vi.unstubAllEnvs();
      await sb.dispose();
    }
  });

  it('[REL-D02] prints sandbox usage and hard-blocks prod port 47120 and ~/.ns home', async () => {
    const sb = await createTestSandbox({ channel: 'test' });
    try {
      const help = await sb.spawnNode(SCRIPT, ['--help'], { cwd: ROOT }).wait();
      expect(help.code).toBe(0);
      expect(help.stdout).toContain('--sandbox');
      expect(help.stdout).toContain('dev-47220');

      const blockPort = await sb
        .spawnNode(SCRIPT, ['start', '--url', 'http://127.0.0.1:47120'], { cwd: ROOT })
        .wait();
      expect(blockPort.code).not.toBe(0);
      expect(blockPort.stderr).toContain('47120');

      const prodHome = resolve(sb.home, '.ns');
      const blockHome = await sb
        .spawnNode(SCRIPT, ['start', '--dev', '--home', prodHome], { cwd: ROOT })
        .wait();
      expect(blockHome.code).not.toBe(0);
      expect(blockHome.stderr).toContain('.ns');
    } finally {
      await sb.dispose();
    }
  });
});
