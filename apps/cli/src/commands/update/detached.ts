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
