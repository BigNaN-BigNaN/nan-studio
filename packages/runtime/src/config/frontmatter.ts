import { parse as parseYaml } from 'yaml';

export interface ParsedFrontmatter {
  readonly data: Record<string, unknown>;
  readonly body: string;
}

export type FrontmatterParseResult =
  | { readonly ok: true; readonly value: ParsedFrontmatter }
  | {
      readonly ok: false;
      readonly code: 'CONFIG_PARSE_ERROR' | 'CONFIG_SCHEMA_INVALID';
      readonly message: string;
    };

/**
 * Parses YAML frontmatter starting at byte 0 (`---` line) and ending at the next `---` line.
 * Preserves any subsequent `---` lines in the Markdown body verbatim (AC-C1).
 * Disables custom YAML tags and merge keys (`<<`).
 */
export function parseMarkdownFrontmatter(raw: string): FrontmatterParseResult {
  const normalized = raw.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return {
      ok: false,
      code: 'CONFIG_PARSE_ERROR',
      message: 'Frontmatter must start at byte 0 with "---"',
    };
  }

  const closeIdx = normalized.indexOf('\n---\n', 4);
  const closeAtEof = closeIdx === -1 && normalized.endsWith('\n---');
  if (closeIdx === -1 && !closeAtEof) {
    return {
      ok: false,
      code: 'CONFIG_PARSE_ERROR',
      message: 'Unclosed YAML frontmatter "---"',
    };
  }

  const yamlText = closeAtEof ? normalized.slice(4, -4) : normalized.slice(4, closeIdx);
  const body = closeAtEof ? '' : normalized.slice(closeIdx + 5);

  if (/(^|\s)<<\s*:/.test(yamlText)) {
    return {
      ok: false,
      code: 'CONFIG_PARSE_ERROR',
      message: 'YAML merge keys (<<) are forbidden',
    };
  }

  let parsed: unknown;
  try {
    parsed = parseYaml(yamlText, {
      merge: false,
      customTags: [],
      uniqueKeys: true,
    });
  } catch (cause) {
    return {
      ok: false,
      code: 'CONFIG_PARSE_ERROR',
      message: cause instanceof Error ? cause.message : 'Invalid YAML frontmatter',
    };
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      code: 'CONFIG_SCHEMA_INVALID',
      message: 'Frontmatter must be a YAML mapping object',
    };
  }

  return {
    ok: true,
    value: {
      data: parsed as Record<string, unknown>,
      body,
    },
  };
}
