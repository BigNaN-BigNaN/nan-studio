import { expect, it } from 'vitest';
import { placeTemplateSteps, stepKey, templateGroup } from './templateGroup.js';

const flow = {
  id: 'review',
  steps: [
    { id: 'work', kind: 'task', name: '开发' },
    { id: 'ready', kind: 'branch', name: '是否送验' },
    { id: 'review', kind: 'gate', name: '验收' },
    { id: 'end', kind: 'end', name: '结束' },
  ],
  edges: [
    { from: 'work', to: 'ready' },
    { from: 'ready', to: 'review', exit: 'true' },
    { from: 'ready', to: 'end', exit: 'false' },
    { from: 'review', to: 'work', back: { kind: 'reject' } },
    { from: 'review', to: 'end' },
  ],
} as const;

it('[PLAN-B22] 在同一组里连接执行步骤和验收，保留打回，折叠只改变展示', () => {
  const group = templateGroup('a', flow, {});
  expect(group.members.map((m) => m.step.id)).toEqual(['work', 'review']);
  expect(group.edges).toMatchObject([
    { from: 'work', to: 'review', exit: 'true' },
    { from: 'review', to: 'work', back: { kind: 'reject' } },
  ]);
  const folded = templateGroup('a', flow, { a: { collapsed: true } });
  expect(folded.height).toBeLessThan(group.height);
  expect(folded.members).toEqual(group.members);
  expect(folded.edges).toEqual(group.edges);
});

it('[PLAN-B22] 保留模板中节点相对位置，多个实例的拖动相互独立', () => {
  const saved = placeTemplateSteps('one', flow.steps, {
    work: { x: -340, y: -45 },
    review: { x: 100, y: 45 },
  });
  const first = templateGroup('one', flow, saved);
  const second = templateGroup('two', flow, saved);
  const [work, review] = first.members;
  expect(review!.position.x - work!.position.x).toBe(440);
  expect(review!.position.y - work!.position.y).toBe(90);
  expect(second.members).toEqual(templateGroup('two', flow, {}).members);
  expect(second.members[0]?.id).toBe(stepKey('two', 'work'));
});
