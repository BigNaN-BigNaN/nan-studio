import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  extractCliVersion,
  isVersionOlder,
  parseAgyModelOptions,
  parseCodebuddyModelOptions,
  parseCursorModelOptions,
} from './external/adapters.js';
import { CliJobManager, extractAuthUrls, pickUrl, stripJobAnsi } from './external/cli-jobs.js';
import {
  buildWhitelistedToolCommand,
  CliManager,
  parseAgyAuthOutput,
  parseCodebuddyAuthOutput,
  parseCodexAuthOutput,
  parseCursorAuthOutput,
  readCodebuddyApiKeyState,
  removeCodebuddyApiKey,
  writeCodebuddyApiKey,
} from './external/cli-manager.js';

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'nan-cli-mgr-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe('CLI version extraction, comparison, and model parsers', () => {
  it('extracts semver and Cursor date-hash versions cleanly', () => {
    expect(extractCliVersion('2.179.3')).toBe('2.179.3');
    expect(extractCliVersion('codex-cli 0.163.0\n')).toBe('0.163.0');
    expect(extractCliVersion('agy version 1.5.24')).toBe('1.5.24');
    expect(extractCliVersion('2026.12.04-3564be9')).toBe('2026.12.04-3564be9');
  });

  it('compares semver tuples accurately', () => {
    expect(isVersionOlder('2.179.3', '2.180.0')).toBe(true);
    expect(isVersionOlder('0.163.0', '0.163.0')).toBe(false);
    expect(isVersionOlder('2.180.1', '2.180.0')).toBe(false);
    expect(isVersionOlder('2026.12.04-3564be9', '2.0.0')).toBe(false);
  });

  it('parses AGY, Cursor, and CodeBuddy model options cleanly', () => {
    const esc = String.fromCharCode(27);
    const agyRaw = `${esc}[36mgemini-4-neon-high\tGemini 4 Neon (High)${esc}[0m\nclaude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)\n`;
    expect(parseAgyModelOptions(agyRaw)).toEqual([
      { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
      { id: 'claude-sonnet-5-5-high', label: 'Claude Sonnet 5.5 (High)' },
    ]);
    expect(parseAgyModelOptions('claude-sonnet-4-5\ngemini-2.5-pro\n')).toEqual([
      { id: 'claude-sonnet-4-5', label: 'claude-sonnet-4-5' },
      { id: 'gemini-2.5-pro', label: 'gemini-2.5-pro' },
    ]);

    const cursorRaw =
      'Available models\nauto - Auto (current, default)\ncomposer-2.5 - Composer 2.5 (current)\ngpt-5.3-codex - GPT-5.3 Codex\nTip: use --model\n';
    expect(parseCursorModelOptions(cursorRaw)).toEqual([
      { id: 'auto', label: 'Auto' },
      { id: 'composer-2.5', label: 'Composer 2.5' },
      { id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex' },
    ]);

    const cbRaw =
      '  --model <model>  Currently supported: (claude-sonnet-5,\n    claude-opus-5, gemini-3.1-pro)\n';
    expect(parseCodebuddyModelOptions(cbRaw)).toEqual([
      { id: 'claude-sonnet-5', label: 'claude-sonnet-5' },
      { id: 'claude-opus-5', label: 'claude-opus-5' },
      { id: 'gemini-3.1-pro', label: 'gemini-3.1-pro' },
    ]);
    expect(parseCodebuddyModelOptions('unrelated help text')).toEqual([]);
  });
});

describe('Whitelisted tool commands and input validation', () => {
  it('generates expected whitelisted install/update commands across engines', () => {
    const cbInstall = buildWhitelistedToolCommand('codebuddy', 'install', { platform: 'win32' });
    expect(cbInstall?.display).toBe('npm install -g @tencent-ai/codebuddy-code');
    const cbUpdate = buildWhitelistedToolCommand('codebuddy', 'update', { platform: 'win32' });
    expect(cbUpdate?.display).toBe('npm install -g @tencent-ai/codebuddy-code@latest');

    const codexInstall = buildWhitelistedToolCommand('codex', 'install', { platform: 'linux' });
    expect(codexInstall?.display).toBe('npm install -g @openai/codex');
    const codexUpdate = buildWhitelistedToolCommand('codex', 'update', { platform: 'linux' });
    expect(codexUpdate?.display).toBe('npm install -g @openai/codex@latest');

    const curInstallWin = buildWhitelistedToolCommand('cursor', 'install', { platform: 'win32' });
    expect(curInstallWin?.display).toContain('https://cursor.com/install?win32=true');
    const curInstallPosix = buildWhitelistedToolCommand('cursor', 'install', { platform: 'darwin' });
    expect(curInstallPosix?.display).toBe('curl https://cursor.com/install -fsS | bash');

    const agyInstallWin = buildWhitelistedToolCommand('agy', 'install', { platform: 'win32' });
    expect(agyInstallWin?.display).toContain('https://antigravity.google/cli/install.ps1');
    const agyUpdate = buildWhitelistedToolCommand('agy', 'update', {
      platform: 'win32',
      resolveLaunch: () => ({ command: 'C:\\agy\\agy.exe', baseArgs: [], displayPath: 'C:\\agy\\agy.exe' }),
    });
    expect(agyUpdate?.display).toBe('agy update');
  });

  it('rejects unknown/native engines and invalid actions with INVALID_COMMAND_PAYLOAD', () => {
    const mgr = new CliManager();
    const badEng = mgr.startToolJob('unknown-cli', 'install');
    expect(badEng.ok).toBe(false);
    if (!badEng.ok) expect(badEng.error.code).toBe('INVALID_COMMAND_PAYLOAD');

    const nativeEng = mgr.startToolJob('native', 'install');
    expect(nativeEng.ok).toBe(false);
    if (!nativeEng.ok) expect(nativeEng.error.code).toBe('INVALID_COMMAND_PAYLOAD');

    const badAct = mgr.startToolJob('codebuddy', 'rm -rf /');
    expect(badAct.ok).toBe(false);
    if (!badAct.ok) expect(badAct.error.code).toBe('INVALID_COMMAND_PAYLOAD');

    mgr.disposeAll();
  });
});

describe('CliJobManager ANSI strip, URL extraction, 64KB cap, 409 lock, stdin & cancel', () => {
  it('strips ANSI sequences and extracts only non-loopback OAuth URLs', () => {
    const esc = String.fromCharCode(27);
    const raw = `${esc}[32mListening on http://127.0.0.1:43210${esc}[0m\nOpen https://auth.example.com/oauth?code=123&next=ok\nLocal http://localhost:3000/cb`;
    const clean = stripJobAnsi(raw);
    expect(clean).not.toContain(esc);
    const urls = extractAuthUrls(clean);
    expect(urls).toEqual(['https://auth.example.com/oauth?code=123&next=ok']);
  });

  it('extracts URL from pasted curl/quoted strings or preserves raw code in pickUrl', () => {
    expect(pickUrl("curl 'http://127.0.0.1:8080/callback?code=abc123'")).toBe(
      'http://127.0.0.1:8080/callback?code=abc123',
    );
    expect(pickUrl('  ABCD-1234  ')).toBe('ABCD-1234');
  });

  it('enforces 64KB log cap, extracts URLs, writes stdin via pickUrl, rejects concurrent same-key with CLI_JOB_CONFLICT, and cancels cleanly', async () => {
    const jobs = new CliJobManager();
    const script = [
      'process.stdout.write("\\x1b[36mVisit https://accounts.example.com/login?state=xyz\\x1b[0m\\n");',
      'process.stdout.write("A".repeat(70 * 1024) + "\\n");',
      'process.stdin.setEncoding("utf8");',
      'process.stdin.on("data", (d) => { process.stdout.write("GOT:" + d.trim() + "\\n"); if (d.includes("callback")) process.exit(0); });',
    ].join(' ');

    const started = jobs.startJob({
      key: 'login:agy',
      engine: 'agy',
      kind: 'login',
      label: 'AGY 登录测试',
      cmd: {
        file: process.execPath,
        args: ['-e', script],
        display: 'node -e <test>',
        acceptsInput: true,
      },
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const job = started.value;

    const dup = jobs.startJob({
      key: 'login:agy',
      engine: 'agy',
      kind: 'login',
      label: 'AGY 登录重复',
      cmd: { file: process.execPath, args: ['-e', 'setTimeout(()=>{},5000)'], display: 'node' },
    });
    expect(dup.ok).toBe(false);
    if (!dup.ok) {
      expect(dup.error.code).toBe('CLI_JOB_CONFLICT');
    }

    const urlDeadline = Date.now() + 5000;
    while (Date.now() < urlDeadline) {
      const snap = jobs.getJob(job.id);
      if (snap.ok && snap.value.urls.length > 0) break;
      await new Promise((r) => setTimeout(r, 40));
    }
    const snap = jobs.getJob(job.id);
    expect(snap.ok).toBe(true);
    if (snap.ok) {
      expect(snap.value.urls).toContain('https://accounts.example.com/login?state=xyz');
      expect(snap.value.log.length).toBeLessThanOrEqual(64 * 1024);
    }

    const inputRes = jobs.writeJobInput(job.id, "curl 'http://127.0.0.1:9999/callback?code=ok'");
    expect(inputRes.ok).toBe(true);

    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const cur = jobs.getJob(job.id);
      if (cur.ok && cur.value.status !== 'running') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const finalJob = jobs.getJob(job.id);
    expect(finalJob.ok).toBe(true);
    if (finalJob.ok) {
      expect(finalJob.value.status).toBe('done');
      expect(finalJob.value.log).toContain('GOT:http://127.0.0.1:9999/callback?code=ok');
    }

    const sleeper = jobs.startJob({
      key: 'tool:cursor',
      engine: 'cursor',
      kind: 'update',
      label: 'Cursor 更新测试',
      cmd: { file: process.execPath, args: ['-e', 'setTimeout(()=>{}, 30000)'], display: 'node sleep' },
    });
    expect(sleeper.ok).toBe(true);
    if (sleeper.ok) {
      jobs.cancelJob(sleeper.value.id);
    }
    jobs.disposeAll();
  });
});

describe('Auth status parsers & CodeBuddy API Key atomic storage', () => {
  it('parses Cursor status output', () => {
    const logged = parseCursorAuthOutput('Logged in as jackynlin@tencent.com\nTeam: Tencent (id 12345)\n');
    expect(logged.loggedIn).toBe(true);
    expect(logged.account).toBe('jackynlin@tencent.com');
    expect(logged.detail).toContain('Team: Tencent');

    const loggedOut = parseCursorAuthOutput('Not logged in. Run cursor-agent login\n');
    expect(loggedOut.loggedIn).toBe(false);
    expect(loggedOut.account).toBe('');
  });

  it('parses AGY auth output (credentials, GEMINI_API_KEY, and unauthenticated)', () => {
    const okSys = parseAgyAuthOutput(0, 'gemini-4-neon-high\tGemini 4 Neon (High)\n', {});
    expect(okSys.loggedIn).toBe(true);
    expect(okSys.detail).toContain('系统凭据');

    const okKey = parseAgyAuthOutput(0, 'gemini-4-neon-high\tGemini 4 Neon (High)\n', {
      GEMINI_API_KEY: 'gk-test',
    });
    expect(okKey.loggedIn).toBe(true);
    expect(okKey.detail).toContain('GEMINI_API_KEY');

    const fail = parseAgyAuthOutput(1, 'Error: Please sign in with agy first\n', {});
    expect(fail.loggedIn).toBe(false);
    expect(fail.detail).toContain('Please sign in');
  });

  it('parses CodeBuddy echo ping auth output', () => {
    const okKey = parseCodebuddyAuthOutput(0, 'ping\n', true);
    expect(okKey.loggedIn).toBe(true);
    expect(okKey.detail).toContain('API Key');

    const okAcc = parseCodebuddyAuthOutput(0, 'ping\n', false, {
      account: 'jackynlin',
      detail: 'Tencent',
    });
    expect(okAcc.loggedIn).toBe(true);
    expect(okAcc.account).toBe('jackynlin');
    expect(okAcc.detail).toBe('Tencent');

    const fail = parseCodebuddyAuthOutput(1, 'Error 401: Unauthorized, please login\n', false);
    expect(fail.loggedIn).toBe(false);
  });

  it('parses Codex login status output', () => {
    const ok = parseCodexAuthOutput(0, 'Logged in using ChatGPT (dev@example.com)\n', {});
    expect(ok.loggedIn).toBe(true);
    expect(ok.account).toBe('dev@example.com');

    const okEnv = parseCodexAuthOutput(1, 'Not logged in\n', { OPENAI_API_KEY: 'sk-test' });
    expect(okEnv.loggedIn).toBe(true);
    expect(okEnv.detail).toContain('OPENAI_API_KEY');

    const fail = parseCodexAuthOutput(1, 'Not logged in\n', {});
    expect(fail.loggedIn).toBe(false);
  });

  it('atomically writes and clears CodeBuddy API key while preserving unrelated fields and never leaking plaintext', async () => {
    const dir = makeTempDir();
    const settingsPath = join(dir, 'settings.json');
    writeFileSync(settingsPath, JSON.stringify({ theme: 'dark', env: { CUSTOM_FLAG: 'keep-me' } }, null, 2));

    const writeRes = writeCodebuddyApiKey('cb-secret-12345', 'ioa', settingsPath);
    expect(writeRes.ok).toBe(true);
    const afterWrite = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
      theme: string;
      env: Record<string, string>;
    };
    expect(afterWrite.theme).toBe('dark');
    expect(afterWrite.env['CUSTOM_FLAG']).toBe('keep-me');
    expect(afterWrite.env['CODEBUDDY_API_KEY']).toBe('cb-secret-12345');
    expect(afterWrite.env['CODEBUDDY_INTERNET_ENVIRONMENT']).toBe('ioa');

    const state = readCodebuddyApiKeyState(settingsPath, {});
    expect(state.configured).toBe(true);
    expect(state.env).toBe('ioa');

    const mgr = new CliManager({
      codebuddySettingsPath: settingsPath,
      resolveLaunch: () => ({ command: 'node', baseArgs: [], displayPath: 'node' }),
      execCli: async () => ({ code: 0, out: 'ping' }),
    });
    const authRes = await mgr.getAuthStatus('codebuddy', true);
    expect(authRes.ok).toBe(true);
    if (authRes.ok) {
      expect(authRes.value.apiKeyConfigured).toBe(true);
      expect(JSON.stringify(authRes.value)).not.toContain('cb-secret-12345');
    }

    removeCodebuddyApiKey(settingsPath);
    const afterClear = JSON.parse(readFileSync(settingsPath, 'utf8')) as {
      theme: string;
      env: Record<string, string | undefined>;
    };
    expect(afterClear.theme).toBe('dark');
    expect(afterClear.env['CUSTOM_FLAG']).toBe('keep-me');
    expect(afterClear.env['CODEBUDDY_API_KEY']).toBeUndefined();
    expect(afterClear.env['CODEBUDDY_INTERNET_ENVIRONMENT']).toBeUndefined();
    mgr.disposeAll();
  });

  it('never replaces a CodeBuddy settings file it cannot parse, and keeps comments in one it can', () => {
    const settingsPath = join(makeTempDir(), 'settings.json');
    const broken = '{ "theme": "dark", ';
    writeFileSync(settingsPath, broken);
    expect(writeCodebuddyApiKey('cb-secret', '', settingsPath).ok).toBe(false);
    expect(removeCodebuddyApiKey(settingsPath).ok).toBe(false);
    expect(readFileSync(settingsPath, 'utf8')).toBe(broken);

    writeFileSync(settingsPath, '\uFEFF{\n  // my note\n  "theme": "dark"\n}\n');
    expect(writeCodebuddyApiKey('cb-secret', '', settingsPath).ok).toBe(true);
    const saved = readFileSync(settingsPath, 'utf8');
    expect(saved).toContain('// my note');
    expect(saved).toContain('"theme": "dark"');
    expect(saved).toContain('cb-secret');
  });
});
