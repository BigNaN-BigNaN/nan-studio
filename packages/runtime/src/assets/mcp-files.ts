import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { applyEdits, parse as json, modify, type ParseError } from 'jsonc-parser';
import { parse, stringify } from 'smol-toml';

export type Dict = Record<string, unknown>;
export function fail(message: string): never {
  const e = new Error(message);
  e.name = 'McpError';
  throw e;
}
export function dict(v: unknown): Dict {
  if (v === undefined) return {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail('配置对象格式异常');
  return v as Dict;
}
export function get(o: Dict, k: string) {
  return Object.hasOwn(o, k) ? o[k] : undefined;
}
export function raw(path: string) {
  if (lstatSync(dirname(path), { throwIfNoEntry: false })?.isSymbolicLink()) fail('不支持链接目录');
  if (!existsSync(path)) return '';
  if (lstatSync(path).isSymbolicLink() || statSync(path).size > 4194304) fail('不支持符号链接或超大配置文件');
  return readFileSync(path, 'utf8');
}
export function decode(s: string, toml = false) {
  if (!s.trim()) return {};
  if (toml) return dict(parse(s));
  const errors: ParseError[] = [];
  const data = json(s.replace(/^\uFEFF/, ''), errors);
  if (errors.length) fail('配置解析失败，请先修复原文件');
  return dict(data);
}
export function patchJson(s: string, path: string[], value: unknown) {
  const text = s.trim() ? s : '{}';
  return applyEdits(
    text,
    modify(text, path, value, {
      formattingOptions: { insertSpaces: true, tabSize: 2, eol: text.includes('\r\n') ? '\r\n' : '\n' },
    }),
  );
}
// Only edit a named table. Reparse and compare before committing any TOML change.
export function patchToml(s: string, name: string, entry: Dict | undefined) {
  const expected = decode(s, true);
  const map = dict(expected['mcp_servers']);
  expected['mcp_servers'] = map;
  if (entry) map[name] = entry;
  else delete map[name];
  const lines = s.split(/(?<=\n)/);
  let inside = false;
  const kept = lines.filter((line) => {
    if (/^\s*\[/.test(line)) {
      const key = line.match(/^\s*\[\s*mcp_servers\s*\.\s*(?:"([^"]+)"|'([^']+)'|([\w-]+))\s*[.\]]/);
      inside = !!key && key.slice(1).includes(name);
    }
    return !inside || /^\s*(#|$)/.test(line);
  });
  const result = kept.join('') + (entry ? `\n${stringify({ mcp_servers: { [name]: entry } })}\n` : '');
  const actual = decode(result, true);
  actual['mcp_servers'] ??= {};
  if (!isDeepStrictEqual(actual, expected, { skipPrototype: true }))
    fail('复杂表结构，已取消写入，请在原文件中修改');
  return result;
}
export function commit(path: string, before: string, after: string) {
  const parent = dirname(path);
  mkdirSync(parent, { recursive: true });
  if (lstatSync(parent).isSymbolicLink() || raw(path) !== before) fail('路径异常或内容已变化，请刷新');
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, after, { flag: 'wx', mode: 0o600 });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}
