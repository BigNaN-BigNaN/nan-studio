import { readFileSync } from 'node:fs';
import { expandDynamicPromptRefs, type FlowDocument, flowRelays } from '@nan-studio/protocol';
import { expect, it } from 'vitest';
import { analyzePlanProposal, checkBranchPlan } from '../assistant/planner.js';

function asset(path: string) {
  return readFileSync(new URL(`../../../../.ns/${path}`, import.meta.url), 'utf8').replace(
    /^---\r?\n[\s\S]*?\r?\n---\r?\n/,
    '',
  );
}

it('[WORK-B08] expands the report rules for regression only and preserves mandatory evidence', () => {
  const agent = asset('agents/ns-regression.md');
  const prompts = ['ns-web-ux', 'ns-product-design', 'ns-regression-report'].map((id) => ({
    id,
    title: id,
    content: asset(`assets/prompts/${id}.md`),
  }));
  const result = expandDynamicPromptRefs(agent, prompts);
  if (!result.ok) throw Error(result.error.message);
  const rules = result.value;
  expect(rules).toContain('仅在任务要求交付 BugList.json 时');
  expect(rules).toMatch(/scope\.required.*scope\.excluded/);
  expect(rules).toMatch(/checkId.*missing.*attempted.*next.*local/);
  expect(rules).toMatch(/编号仅作索引.*不能直接判缺证据/);
  expect(rules).toMatch(/pass 或 fail.*gaps 为空.*complete=true.*P0.*complete=false/);
  expect(rules).toMatch(/已解决项只留在 verified.*acceptance/);
  expect(rules).toMatch(/证据复制到新交付目录.*重新交付整份清单.*跨版本/);
});

it('[WORK-B08] [PLAN-R08] accepts both relay examples without requiring a development branch for evidence', () => {
  const prompt = asset('assets/prompts/ns-fix-relay.md');
  const retest: FlowDocument = JSON.parse(asset('flows/ns-retest.json'));
  const report: FlowDocument = JSON.parse(asset('flows/ns-regression.json'));
  expect(flowRelays(retest)).toEqual([
    { prompt: 'ns-fix-relay', asset: true, auto: true, includeMaterials: true },
  ]);
  expect(retest.subPlan?.[0]?.goal).toMatch(/^\{\{work.goal\}\}/);
  expect(prompt).toMatch(/supplement 为 0.*允许一次.*补测 1\/1.*supplement=1/);
  expect(prompt).toMatch(/追加补测后仍有缺口.*request_human/);
  const examples = prompt.split('\n').filter((line) => line.startsWith('{"kind":'));
  expect(examples).toHaveLength(2);
  const steps = examples.map((example) => {
    const result = analyzePlanProposal(
      JSON.stringify({ summary: '核对缺口', steps: [JSON.parse(example)] }),
      {
        templates: { [retest.id]: retest, [report.id]: report },
        interactionMode: 'plan',
        branchAssist: 'auto',
        userPrompt: prompt,
      },
    );
    expect(result.kind, JSON.stringify(result)).toBe('valid_proposal');
    expect(checkBranchPlan(result.proposal.steps, { prompt }, 'worktree')).toEqual([]);
    return result.proposal.steps[0];
  });
  expect(steps).toMatchObject([
    { kind: 'request_human', options: [{ label: expect.any(String) }, { label: expect.any(String) }] },
    {
      kind: 'propose_branch',
      nodeKind: 'work',
      flowId: retest.id,
      includeGate: false,
      goal: expect.stringMatching(/^补测 1\/1\n/),
    },
  ]);
  expect(steps[1]).not.toHaveProperty('relayPrompt');
});

it('[WORK-B07] permits a direct regression when the experience review needs no development work', () => {
  const prompt = asset('assets/prompts/ns-demand-relay.md');
  const report: FlowDocument = JSON.parse(asset('flows/ns-regression.json'));
  expect(prompt).toMatch(/回归 goal.*必测范围.*验收标准/);
  expect(
    checkBranchPlan(
      [
        {
          kind: 'propose_branch',
          nodeKind: 'work',
          title: '回归',
          goal: '核对原路径',
          flowId: report.id,
          includeGate: false,
        },
      ],
      { prompt },
      'worktree',
    ),
  ).toEqual([]);
});
