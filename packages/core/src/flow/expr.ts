import type {
  BindingRef,
  BlackboardSchema,
  ExprAst,
  FileVersionRef,
  JsonValue,
  NodeId,
  NodeState,
} from '@nan-studio/protocol';
import { asNodeId } from '@nan-studio/protocol';

export interface EvalContext {
  readonly input: Readonly<Record<string, JsonValue>>;
  readonly nodes: Readonly<Record<NodeId, NodeState>>;
  readonly blackboardWrites: readonly {
    readonly name: string;
    readonly value: JsonValue | FileVersionRef;
    readonly voided: boolean;
  }[];
  readonly blackboardSchema?: BlackboardSchema;
  readonly gatesLastFeedback?: string | null;
  readonly gatesLastApproval?: string | null;
}

export function getActiveBlackboardValue(
  name: string,
  writes: EvalContext['blackboardWrites'],
  schema?: BlackboardSchema,
): JsonValue | FileVersionRef | undefined {
  for (let i = writes.length - 1; i >= 0; i--) {
    const w = writes[i];
    if (w && !w.voided && w.name === name) {
      return w.value;
    }
  }
  if (schema && name.startsWith('vars.')) {
    const varName = name.slice(5);
    const decl = schema.vars.find((v) => v.name === varName);
    if (decl && decl.default !== undefined) return decl.default;
  }
  return undefined;
}

// Only settled task attempts have a duration here. Gates and engine-only
// decisions have no turn. Merge overlaps so concurrent reviews count once.
function executedMs(nodes: EvalContext['nodes']): number {
  const intervals = Object.values(nodes)
    .flatMap((node) =>
      node.history.filter((attempt) => attempt.turnId && attempt.endedAtMs > attempt.startedAtMs),
    )
    .sort((a, b) => a.startedAtMs - b.startedAtMs);
  let total = 0;
  let end = 0;
  for (const attempt of intervals) {
    total += Math.max(0, attempt.endedAtMs - Math.max(end, attempt.startedAtMs));
    end = Math.max(end, attempt.endedAtMs);
  }
  return total;
}

export function resolveBindingValue(refRaw: BindingRef, ctx: EvalContext): JsonValue | undefined {
  const optional = refRaw.endsWith('?');
  const ref = optional ? refRaw.slice(0, -1) : refRaw;

  if (ref === 'work.executedMs') return executedMs(ctx.nodes);

  if (ref.startsWith('input.')) {
    const key = ref.slice(6);
    const val = ctx.input[key];
    return val !== undefined ? val : optional ? null : undefined;
  }

  if (ref.startsWith('vars.')) {
    const val = getActiveBlackboardValue(ref, ctx.blackboardWrites, ctx.blackboardSchema);
    return val !== undefined ? (val as JsonValue) : optional ? null : undefined;
  }

  if (ref.startsWith('files.')) {
    const rest = ref.slice(6);
    const headIdx = rest.indexOf('.head.');
    if (headIdx > 0) {
      const fileName = rest.slice(0, headIdx);
      const field = rest.slice(headIdx + 6);
      const fv = getActiveBlackboardValue(`files.${fileName}`, ctx.blackboardWrites) as
        | FileVersionRef
        | undefined;
      const hv = fv?.head?.[field];
      return hv !== undefined ? hv : optional ? null : undefined;
    }
    const fv = getActiveBlackboardValue(`files.${rest}`, ctx.blackboardWrites) as FileVersionRef | undefined;
    return fv !== undefined ? (fv as unknown as JsonValue) : optional ? null : undefined;
  }

  if (ref === 'gates.lastFeedback') {
    return ctx.gatesLastFeedback ?? (optional ? null : undefined);
  }
  if (ref === 'gates.lastApproval') {
    return ctx.gatesLastApproval ?? (optional ? null : undefined);
  }

  if (ref.startsWith('nodes.')) {
    const parts = ref.slice(6).split('.');
    const nid = parts[0];
    if (!nid) return optional ? null : undefined;
    const node = ctx.nodes[asNodeId(nid)];
    if (node?.status !== 'completed') return optional ? null : undefined;
    const field = parts[1] ?? 'output';
    if (field === 'attempt') return node.attempt;
    if (field === 'summary' || field === 'text') {
      return node.output?.summary ?? (optional ? null : undefined);
    }
    if (field === 'artifacts') {
      return (node.output?.artifacts as unknown as JsonValue) ?? [];
    }
    return (node.output as unknown as JsonValue) ?? (optional ? null : undefined);
  }

  return optional ? null : undefined;
}

export function evalExpr(ast: ExprAst, ctx: EvalContext): JsonValue {
  if ('lit' in ast) return ast.lit;
  if ('op' in ast) {
    switch (ast.op) {
      case 'not':
        return !evalExpr(ast.arg, ctx);
      case 'and':
        return ast.args.every((a) => Boolean(evalExpr(a, ctx)));
      case 'or':
        return ast.args.some((a) => Boolean(evalExpr(a, ctx)));
      case 'eq':
        return evalExpr(ast.left, ctx) === evalExpr(ast.right, ctx);
      case 'ne':
        return evalExpr(ast.left, ctx) !== evalExpr(ast.right, ctx);
      case 'lt': {
        const l = evalExpr(ast.left, ctx);
        const r = evalExpr(ast.right, ctx);
        return typeof l === 'number' && typeof r === 'number' && l < r;
      }
      case 'le': {
        const l = evalExpr(ast.left, ctx);
        const r = evalExpr(ast.right, ctx);
        return typeof l === 'number' && typeof r === 'number' && l <= r;
      }
      case 'gt': {
        const l = evalExpr(ast.left, ctx);
        const r = evalExpr(ast.right, ctx);
        return typeof l === 'number' && typeof r === 'number' && l > r;
      }
      case 'ge': {
        const l = evalExpr(ast.left, ctx);
        const r = evalExpr(ast.right, ctx);
        return typeof l === 'number' && typeof r === 'number' && l >= r;
      }
      case 'in': {
        const item = evalExpr(ast.item, ctx);
        return ast.list.some((x) => evalExpr(x, ctx) === item);
      }
      case 'contains': {
        const haystack = evalExpr(ast.haystack, ctx);
        const needle = evalExpr(ast.needle, ctx);
        return typeof haystack === 'string' && typeof needle === 'string' && haystack.includes(needle);
      }
      case 'exists': {
        const v = resolveBindingValue(ast.ref, ctx);
        return v !== undefined && v !== null;
      }
    }
  }
  if ('ref' in ast) {
    const v = resolveBindingValue(ast.ref, ctx);
    return v === undefined ? null : v;
  }
  return false;
}

/**
 * Minimal pure expression parser for Blueprint branch conditions:
 * supports literals, refs (`vars.x`, `input.y`, `files.a.head.b`, `nodes.n.summary`),
 * cumulative settled task time (`work.executedMs`), comparisons (`==`, `!=`, `<`, `<=`, `>`, `>=`), `!`, `&&`, `||`, `exists(...)`, `contains(a, b)`.
 */
export function parseExpr(raw: string): ExprAst {
  const s = raw.trim();
  if (s === 'true') return { lit: true };
  if (s === 'false') return { lit: false };
  if (s === 'null') return { lit: null };

  const orParts = splitTopLevel(s, '||');
  if (orParts.length > 1) {
    return { op: 'or', args: orParts.map(parseExpr) };
  }
  const andParts = splitTopLevel(s, '&&');
  if (andParts.length > 1) {
    return { op: 'and', args: andParts.map(parseExpr) };
  }

  for (const [sym, op] of [
    ['==', 'eq'],
    ['!=', 'ne'],
    ['<=', 'le'],
    ['>=', 'ge'],
    ['<', 'lt'],
    ['>', 'gt'],
  ] as const) {
    const parts = splitTopLevel(s, sym);
    if (parts.length === 2) {
      return { op, left: parseExpr(parts[0]!), right: parseExpr(parts[1]!) };
    }
  }

  if (s.startsWith('!')) {
    return { op: 'not', arg: parseExpr(s.slice(1)) };
  }
  if (s.startsWith('(') && s.endsWith(')')) {
    return parseExpr(s.slice(1, -1));
  }
  if (s.startsWith('exists(') && s.endsWith(')')) {
    return { op: 'exists', ref: s.slice(7, -1).trim() };
  }
  if (s.startsWith('contains(') && s.endsWith(')')) {
    const inner = s.slice(9, -1);
    const args = splitTopLevel(inner, ',');
    if (args.length === 2) {
      return { op: 'contains', haystack: parseExpr(args[0]!), needle: parseExpr(args[1]!) };
    }
  }
  if ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) {
    return { lit: s.slice(1, -1) };
  }
  if (/^-?\d+(\.\d+)?$/.test(s)) {
    return { lit: Number(s) };
  }
  return { ref: s };
}

function splitTopLevel(s: string, op: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (depth === 0 && s.startsWith(op, i)) {
      parts.push(s.slice(start, i));
      i += op.length - 1;
      start = i + 1;
    }
  }
  if (parts.length === 0) return [s];
  parts.push(s.slice(start));
  return parts;
}
