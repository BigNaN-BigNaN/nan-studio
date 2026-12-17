import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asWorkspaceId } from '@nan-studio/protocol';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfigSnapshot } from '../config/loader.js';
import {
  assembleAssistantPrompt,
  buildAssistantFacetSnapshot,
  buildAssistantRuntimeSlots,
} from './assistant-prompt-assembler.js';

const temps: string[] = [];

function makeTempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'nan-prompt-assembler-'));
  temps.push(dir);
  mkdirSync(join(dir, 'config'), { recursive: true });
  return dir;
}

afterEach(() => {
  while (temps.length > 0) {
    rmSync(temps.pop()!, { recursive: true, force: true });
  }
});

describe('Assistant Prompt Assembler (Facet + when-Contribution + 3-layer Assets)', () => {
  it('switches hit/skip trace cleanly when changing isolation, leaseMounted, lockPolicy, and branchAssist with zero builtin agents', () => {
    const home = makeTempHome();
    const snap = loadConfigSnapshot({ homeDir: home, channel: 'dev', generation: 1, nowMs: 1000 });
    expect(snap.agents).toHaveLength(0);

    const parallelFacet = buildAssistantFacetSnapshot({
      scope: { kind: 'workspace', workspaceId: 'ws-1' },
      workTypeId: 'code-feature',
      settings: {
        isolation: 'parallel',
        lockPolicy: 'advisory',
        requiredLocks: [],
        landingMode: 'merge_local',
        gatePolicy: 'required',
        branchAssist: 'propose',
        joinAssist: 'propose',
        autoConfirmDrafts: false,
      },
      leaseMounted: true,
      brief: { title: 'Feature X', goal: 'Build X', revision: 1 },
    });

    const parallelWt = snap.workTypesById.get('code-feature')?.config;
    const parallelRes = assembleAssistantPrompt({
      caseId: 'c1',
      workTypeId: 'code-feature',
      ...(parallelWt ? { workType: parallelWt } : {}),
      snapshot: parallelFacet,
      configSnapshot: snap,
    });

    const hitIds = new Set(parallelRes.trace.filter((t) => t.status === 'hit').map((t) => t.id));
    expect(hitIds.has('base.agent-planning')).toBe(true);
    expect(hitIds.has('base.liteflow-planning')).toBe(true);
    expect(hitIds.has('rule.isolation-parallel')).toBe(true);
    expect(hitIds.has('rule.lease-mounted')).toBe(true);
    expect(hitIds.has('rule.branch-propose')).toBe(true);
    expect(hitIds.has('worktype.worktype-code-feature')).toBe(true);
    expect(hitIds.has('slot.case-brief')).toBe(true);
    expect(hitIds.has('rule.isolation-direct')).toBe(false);
    expect(parallelRes.systemPrompt).toContain('parallel');
    expect(parallelRes.systemPrompt).toContain('Feature X');
    expect(parallelRes.systemPrompt).toContain('严禁把存在先后依赖的步骤拆成并行分支');
    expect(parallelRes.systemPrompt).toContain('避免为纯只读分析单独开 Worktree 分支');
    expect(parallelRes.systemPrompt).toContain('flowId');
    expect(parallelRes.sections?.length).toBeGreaterThan(0);
    expect(parallelRes.estimatedTokens).toBeGreaterThan(0);

    // Switch to direct + strict lock + branchAssist=off without touching assembler branches
    const directFacet = buildAssistantFacetSnapshot({
      scope: { kind: 'workspace', workspaceId: 'ws-1' },
      workTypeId: 'bugfix',
      settings: {
        isolation: 'direct',
        lockPolicy: 'strict',
        requiredLocks: ['build'],
        landingMode: 'merge_local',
        gatePolicy: 'required',
        branchAssist: 'off',
        joinAssist: 'off',
        autoConfirmDrafts: false,
      },
      leaseMounted: false,
    });

    const bugfixWt = snap.workTypesById.get('bugfix')?.config;
    const directRes = assembleAssistantPrompt({
      caseId: 'c1',
      workTypeId: 'bugfix',
      ...(bugfixWt ? { workType: bugfixWt } : {}),
      snapshot: directFacet,
      configSnapshot: snap,
    });

    const directHits = new Set(directRes.trace.filter((t) => t.status === 'hit').map((t) => t.id));
    expect(directHits.has('rule.isolation-direct')).toBe(true);
    expect(directHits.has('rule.locks-strict')).toBe(true);
    expect(directHits.has('rule.branch-off')).toBe(true);
    expect(directHits.has('slot.required-locks')).toBe(true);
    expect(directHits.has('worktype.worktype-bugfix')).toBe(true);
    expect(directHits.has('rule.isolation-parallel')).toBe(false);
    expect(directHits.has('rule.lease-mounted')).toBe(false);
    expect(directRes.systemPrompt).toContain('build');
  });

  it('supports workspace asset override and custom frontmatter `when` matching extraFacets', () => {
    const home = makeTempHome();
    const wsRoot = mkdtempSync(join(tmpdir(), 'nan-prompt-ws-'));
    temps.push(wsRoot);
    mkdirSync(join(wsRoot, '.ns', 'assets', 'prompts'), { recursive: true });

    // Override builtin orchestrator-isolation-parallel
    writeFileSync(
      join(wsRoot, '.ns', 'assets', 'prompts', 'orchestrator-isolation-parallel.md'),
      `---\nschemaVersion: 1\nname: Workspace Parallel Override\nkind: prompt\n---\nCUSTOM WORKSPACE PARALLEL RULE\n`,
      'utf8',
    );
    // Add a custom facet-driven prompt asset without changing code
    writeFileSync(
      join(wsRoot, '.ns', 'assets', 'prompts', 'canary-deploy.md'),
      `---\nschemaVersion: 1\nname: 金丝雀发布护栏\nkind: prompt\nwhen:\n  facets:\n    deployMode:\n      - canary\n---\nCANARY DEPLOYMENT GUARDRAIL\n`,
      'utf8',
    );

    writeFileSync(
      join(home, 'config', 'workspaces.json'),
      JSON.stringify({
        schemaVersion: 1,
        activeWorkspaceId: 'ws-ov',
        workspaces: [
          {
            id: asWorkspaceId('ws-ov'),
            title: 'Override WS',
            rootPath: wsRoot,
            configMode: 'repo',
            isolation: 'worktree',
          },
        ],
      }),
      'utf8',
    );

    const snap = loadConfigSnapshot({ homeDir: home, channel: 'dev', generation: 1, nowMs: 1000 });
    const facetSnap = buildAssistantFacetSnapshot({
      scope: { kind: 'workspace', workspaceId: 'ws-ov' },
      workTypeId: 'code-feature',
      settings: {
        isolation: 'parallel',
        extraFacets: { deployMode: 'canary' },
      },
    });

    const codeWt = snap.workTypesById.get('code-feature')?.config;
    const res = assembleAssistantPrompt({
      caseId: 'c-ov',
      workTypeId: 'code-feature',
      ...(codeWt ? { workType: codeWt } : {}),
      snapshot: facetSnap,
      configSnapshot: snap,
    });

    const parallelTrace = res.trace.find((t) => t.id === 'rule.isolation-parallel');
    expect(parallelTrace?.status).toBe('hit');
    expect(parallelTrace?.layer).toBe('workspace');
    expect(res.systemPrompt).toContain('CUSTOM WORKSPACE PARALLEL RULE');

    const canaryTrace = res.trace.find((t) => t.id === 'custom.canary-deploy');
    expect(canaryTrace?.status).toBe('hit');
    expect(canaryTrace?.layer).toBe('workspace');
    expect(res.systemPrompt).toContain('CANARY DEPLOYMENT GUARDRAIL');
  });

  it('activates manualDrag, topologyEditAssist, anchorNode, workspaceContext, roster slots & treeOverride', () => {
    const home = makeTempHome();
    const wsRoot = mkdtempSync(join(tmpdir(), 'nan-prompt-slots-'));
    temps.push(wsRoot);
    writeFileSync(
      join(home, 'config', 'workspaces.json'),
      JSON.stringify({
        schemaVersion: 1,
        activeWorkspaceId: 'ws-1',
        workspaces: [
          { id: 'ws-1', title: 'Slot WS', rootPath: wsRoot, configMode: 'repo', isolation: 'parallel' },
        ],
      }),
    );
    const snap = loadConfigSnapshot({ homeDir: home, channel: 'dev', generation: 1, nowMs: 1000 });
    const slots = buildAssistantRuntimeSlots(snap, { kind: 'workspace', workspaceId: asWorkspaceId('ws-1') });

    const facetSnap = buildAssistantFacetSnapshot({
      scope: { kind: 'workspace', workspaceId: 'ws-1' },
      workTypeId: 'code-feature',
      settings: {
        manualDrag: true,
        topologyEditAssist: 'propose',
      },
      anchorNode: {
        id: 'node_anchor_1',
        kind: 'work',
        title: 'Backend API',
        status: 'running',
        draft: false,
      },
      extraSlots: {
        workspaceContext: slots.workspaceContext,
        roster: slots.roster,
      },
    });

    const wt = snap.workTypesById.get('code-feature')?.config;
    const res = assembleAssistantPrompt({
      caseId: 'c-anchor',
      workTypeId: 'code-feature',
      ...(wt ? { workType: wt } : {}),
      snapshot: facetSnap,
      configSnapshot: snap,
      ...(slots.workspacePath ? { workspacePath: slots.workspacePath } : {}),
    });

    const hitIds = new Set(res.trace.filter((t) => t.status === 'hit').map((t) => t.id));
    expect(hitIds.has('slot.workspace-context')).toBe(true);
    expect(hitIds.has('slot.roster')).toBe(true);
    expect(hitIds.has('rule.topology-edit-propose')).toBe(true);
    expect(hitIds.has('rule.manual-drag-on')).toBe(true);
    expect(hitIds.has('slot.anchor-node')).toBe(true);
    expect(res.systemPrompt).toContain('node_anchor_1');
    expect(res.systemPrompt).toContain('Backend API');
    expect(res.systemPrompt).toContain(wsRoot);

    // Zero-token live treeOverride disables persona and produces warning
    const overrideRes = assembleAssistantPrompt({
      workTypeId: 'code-feature',
      snapshot: facetSnap,
      configSnapshot: snap,
      treeOverride: [{ id: 'custom.inline', kind: 'inline', title: 'Custom Block', text: 'OVERRIDE_BODY' }],
    });
    expect(overrideRes.systemPrompt).toContain('OVERRIDE_BODY');
    expect(overrideRes.warnings?.some((w) => w.code === 'missing_persona')).toBe(true);
  });
});
