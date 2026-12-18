import type { NodeState } from '@nan-studio/protocol';
import { asNodeId } from '@nan-studio/protocol';
import { describe, expect, it } from 'vitest';
import type { EvalContext } from './expr.js';
import { evalExpr, parseExpr } from './expr.js';

function makeNode(id: string, summary: string): NodeState {
  return {
    id: asNodeId(id),
    status: 'completed',
    attempt: 1,
    stale: false,
    output: { summary },
    history: [],
  };
}

describe('flow expr contains()', () => {
  it('parses and evaluates contains() against node summaries and boolean combinators', () => {
    const ctx: EvalContext = {
      input: {},
      nodes: {
        [asNodeId('code_review')]: makeNode('code_review', 'Checked diff.\nVERDICT: REJECT'),
        [asNodeId('visual_qa')]: makeNode('visual_qa', 'Looks good.\nVERDICT: APPROVE'),
      },
      blackboardWrites: [],
    };

    const rejectAny = parseExpr(
      "contains(nodes.code_review.summary, 'VERDICT: REJECT') || contains(nodes.visual_qa.summary, 'VERDICT: REJECT')",
    );
    expect(evalExpr(rejectAny, ctx)).toBe(true);

    const visualReject = parseExpr("contains(nodes.visual_qa.summary, 'VERDICT: REJECT')");
    expect(evalExpr(visualReject, ctx)).toBe(false);

    const notVisualReject = parseExpr("!contains(nodes.visual_qa.summary, 'VERDICT: REJECT')");
    expect(evalExpr(notVisualReject, ctx)).toBe(true);
  });

  it('returns false when haystack is missing or non-string', () => {
    const ctx: EvalContext = {
      input: { count: 42 },
      nodes: {},
      blackboardWrites: [],
    };
    expect(evalExpr(parseExpr("contains(nodes.missing.summary, 'VERDICT: REJECT')"), ctx)).toBe(false);
    expect(evalExpr(parseExpr("contains(input.count, '42')"), ctx)).toBe(false);
  });
});
