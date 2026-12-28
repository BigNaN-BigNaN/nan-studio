import {
  asLeaseId,
  asPlanId,
  asWorkspaceId,
  type LeaseSummary,
  makeError,
  syncBlockedError,
} from '@nan-studio/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { BranchStatusBar } from './BranchStatusBar.js';

vi.mock('../../studio/StudioContext.js', () => ({ useStudio: () => ({}) }));

function render(state: Pick<LeaseSummary, 'status' | 'blockedError'>) {
  const lease: LeaseSummary = {
    id: asLeaseId('source'),
    owner: { kind: 'plan', planId: asPlanId('plan') },
    workspaceId: asWorkspaceId('ws'),
    strategy: 'worktree',
    branchName: 'feature',
    targetBranch: 'main',
    lastSeq: 5,
    updatedAtMs: 1,
    ...state,
  };
  return renderToStaticMarkup(createElement(BranchStatusBar, { lease, workspace: null }));
}

describe('BranchStatusBar', () => {
  it('[GIT-S05] offers a pull for refused sync without suggesting a landing retry', () => {
    const html = render({
      status: 'blocked',
      blockedError: syncBlockedError(makeError('LANDING_CONFLICT', 'would be overwritten by merge')),
    });
    expect(html).toContain('提交或妥善保存改动');
    expect(html).toContain('branch-blocked-sync-btn');
    expect(html).toMatch(/data-testid="branch-commit-pull-btn"(?![^>]*disabled)/);
    expect(html).not.toContain('branch-blocked-retry-merge-btn');
    expect(html).not.toContain('branch-conflict-banner');
    const blocked = render({
      status: 'blocked',
      blockedError: makeError('LANDING_TARGET_MOVED', '目标分支已前移'),
    });
    expect(blocked).toContain('branch-blocked-retry-merge-btn');
  });

  it('[GIT-S01] shows syncing and disables concurrent operations', () => {
    const html = render({ status: 'syncing' });
    expect(html).toContain('同步中');
    for (const action of ['sync', 'commit', 'commit-pull', 'merge', 'discard']) {
      expect(html).toMatch(new RegExp(`data-testid="branch-${action}-btn"[^>]*disabled`));
    }
  });
});
