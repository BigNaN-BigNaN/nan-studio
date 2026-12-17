import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface DetachedSwapSpec {
  readonly homeDir: string;
  readonly fromBundleDir: string;
  readonly targetDir: string;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly channel: string;
  readonly successorCmd?: readonly string[];
}

export interface DetachedNpmUpdateSpec {
  readonly homeDir: string;
  readonly fromVersion: string;
  readonly toVersion: string;
  readonly channel: string;
  readonly managerCommand: string;
  readonly managerArgs: readonly string[];
  readonly serverUrl?: string;
  readonly token?: string;
  readonly force?: boolean;
}

export function writeAndSpawnDetachedUpdater(spec: DetachedSwapSpec): { readonly scriptPath: string } {
  const updatesDir = join(spec.homeDir, 'runtime');
  mkdirSync(updatesDir, { recursive: true });
  const resultPath = join(spec.homeDir, 'update-result.json');
  const stagingPath = join(updatesDir, `update-result-${process.pid}.json`);
  const payload = JSON.stringify(
    {
      ok: true,
      fromVersion: spec.fromVersion,
      toVersion: spec.toVersion,
      channel: spec.channel,
      finishedAtMs: Date.now(),
    },
    null,
    2,
  );
  writeFileSync(stagingPath, payload, 'utf8');

  if (process.platform === 'win32') {
    const scriptPath = join(updatesDir, `apply-update-${process.pid}.cmd`);
    const lines = [
      '@echo off',
      'ping -n 2 127.0.0.1 >nul',
      `xcopy /E /Y /I /Q "${spec.fromBundleDir}\\*" "${spec.targetDir}\\" >nul`,
      `move /Y "${stagingPath}" "${resultPath}" >nul`,
    ];
    if (spec.successorCmd && spec.successorCmd.length > 0) {
      lines.push(`start "" /B ${spec.successorCmd.map((a) => `"${a}"`).join(' ')}`);
    }
    writeFileSync(scriptPath, `${lines.join('\r\n')}\r\n`, 'utf8');
    const child = spawn('cmd.exe', ['/c', scriptPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    return { scriptPath };
  }

  const scriptPath = join(updatesDir, `apply-update-${process.pid}.sh`);
  const shLines = [
    '#!/usr/bin/env sh',
    'sleep 1',
    `mkdir -p "${spec.targetDir}"`,
    `cp -R "${spec.fromBundleDir}/." "${spec.targetDir}/"`,
    `mv "${stagingPath}" "${resultPath}"`,
  ];
  if (spec.successorCmd && spec.successorCmd.length > 0) {
    shLines.push(`${spec.successorCmd.map((a) => `"${a}"`).join(' ')} &`);
  }
  writeFileSync(scriptPath, `${shLines.join('\n')}\n`, 'utf8');
  chmodSync(scriptPath, 0o755);
  const child = spawn('/bin/sh', [scriptPath], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  return { scriptPath };
}

export function writeAndSpawnDetachedNpmUpdater(spec: DetachedNpmUpdateSpec): {
  readonly scriptPath: string;
} {
  const updatesDir = join(spec.homeDir, 'runtime');
  mkdirSync(updatesDir, { recursive: true });
  const scriptPath = join(updatesDir, `npm-updater-${process.pid}.mjs`);
  const resultPath = join(spec.homeDir, 'update-result.json');
  const specJson = JSON.stringify({
    parentPid: process.pid,
    resultPath,
    fromVersion: spec.fromVersion,
    toVersion: spec.toVersion,
    channel: spec.channel,
    managerCommand: spec.managerCommand,
    managerArgs: spec.managerArgs,
    serverUrl: spec.serverUrl ?? null,
    token: spec.token ?? null,
    force: Boolean(spec.force),
  });

  const scriptSource = `
import { spawnSync } from 'node:child_process';
import { renameSync, unlinkSync, writeFileSync } from 'node:fs';

const spec = ${specJson};

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && pidAlive(spec.parentPid)) {
    await sleep(200);
  }
  await sleep(400);

  const isWin = process.platform === 'win32';
  const cmd = isWin ? (process.env.ComSpec || 'cmd.exe') : spec.managerCommand;
  const args = isWin
    ? ['/d', '/s', '/c', spec.managerCommand, ...spec.managerArgs]
    : [...spec.managerArgs];

  const res = spawnSync(cmd, args, {
    encoding: 'utf8',
    stdio: 'pipe',
    shell: false,
  });

  const ok = res.status === 0;
  if (ok && spec.serverUrl) {
    try {
      await fetch(spec.serverUrl + '/api/admin/restart', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(spec.token ? { Authorization: 'Bearer ' + spec.token } : {}),
        },
        body: JSON.stringify({ when: spec.force ? 'now' : 'idle' }),
      });
    } catch {
      // server might already be stopped
    }
  }

  const summary = {
    ok,
    fromVersion: spec.fromVersion,
    toVersion: spec.toVersion,
    channel: spec.channel,
    finishedAtMs: Date.now(),
    ...(ok ? {} : { message: (res.stderr || res.stdout || 'install failed').trim().slice(0, 400) }),
  };
  const tmp = spec.resultPath + '.tmp-' + process.pid;
  writeFileSync(tmp, JSON.stringify(summary, null, 2), 'utf8');
  renameSync(tmp, spec.resultPath);
  try {
    unlinkSync(new URL(import.meta.url));
  } catch {}
}

void main();
`;

  writeFileSync(scriptPath, scriptSource, 'utf8');
  const child = spawn(process.execPath, [scriptPath], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  return { scriptPath };
}
