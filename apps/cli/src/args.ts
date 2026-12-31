export interface ParsedArgs {
  readonly positionals: readonly string[];
  readonly flags: Readonly<Record<string, string | boolean>>;
}

export function parseCliArgs(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx > 2) {
        flags[arg.slice(2, eqIdx)] = arg.slice(eqIdx + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('-')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
      continue;
    }
    if (arg === '-h') {
      flags['help'] = true;
      continue;
    }
    if (arg === '-y') {
      flags['yes'] = true;
      continue;
    }
    if (arg === '-j') {
      flags['json'] = true;
      continue;
    }
    positionals.push(arg);
  }

  return { positionals, flags };
}

export function strFlag(args: ParsedArgs, key: string): string | undefined {
  const v = args.flags[key];
  return typeof v === 'string' ? v : undefined;
}

export function boolFlag(args: ParsedArgs, key: string): boolean {
  return args.flags[key] === true || args.flags[key] === 'true';
}

/** Exactly one of --allow / --deny. A word after the flag does not change its meaning. */
export function permissionDecision(args: ParsedArgs): 'allow' | 'deny' | undefined {
  const { allow, deny } = args.flags;
  if (allow === 'false' || deny === 'false' || (allow === undefined) === (deny === undefined))
    return undefined;
  return deny === undefined ? 'allow' : 'deny';
}

export function numFlag(args: ParsedArgs, key: string): number | undefined {
  const v = strFlag(args, key);
  if (v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}
