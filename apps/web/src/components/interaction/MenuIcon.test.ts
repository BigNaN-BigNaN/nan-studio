import { expect, it } from 'vitest';
import { menuIconKey } from './MenuIcon.js';

it('[PLAN-C14] 图标按动作标识区分', () => {
  expect(
    ['material-image', 'material-latest', 'material-files', 'bb-material-derive-node'].map(menuIconKey),
  ).toEqual(['image', 'summary', 'folder', 'derive']);
  for (const ids of [
    ['lf-add-task', 'lf-add-branch', 'lf-add-parallel', 'lf-add-join', 'lf-add-gate'],
    ['plan-node-open-flow', 'plan-node-confirm-draft', 'plan-node-edit-draft'],
  ])
    expect(new Set(ids.map(menuIconKey)).size).toBe(ids.length);
});
