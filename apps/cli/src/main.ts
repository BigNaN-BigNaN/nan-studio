#!/usr/bin/env node
import { runCli } from './commands/index.js';

void runCli(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
