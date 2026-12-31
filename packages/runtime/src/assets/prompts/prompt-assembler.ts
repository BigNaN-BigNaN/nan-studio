import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BlobStore, PromptAssembleRequest, PromptAssembler } from '@nan-studio/engine';
import { deliveryBudget } from '@nan-studio/engine';
import type {
  EngineStatus,
  PromptAssetLike,
  PromptTreeNode,
  ResolvedAssets,
  Result,
  StudioError,
  TurnRecord,
  WorkspaceId,
} from '@nan-studio/protocol';
import { err, expandDynamicPromptRefs, makeError, ok } from '@nan-studio/protocol';
import type { ConfigSnapshot } from '../../config/loader.js';
import { resolveAssetsForAgent } from '../../config/loader.js';
import { buildAssistantRuntimeSlots } from './assistant-prompt-assembler.js';

export function expandAgentPersona(
  persona: string,
  snapshot: ConfigSnapshot,
  opts?: {
    readonly cwd?: string;
    readonly workspaceId?: WorkspaceId;
    readonly engines?: readonly EngineStatus[];
  },
): Result<string, StudioError> {
  const prompts: PromptAssetLike[] = [...snapshot.assetsByKind.prompts.values()].map((p) => ({
    id: p.id,
    title: typeof p.meta?.['name'] === 'string' && p.meta['name'].trim() ? p.meta['name'].trim() : p.id,
    content: p.content,
    layer: p.layer,
  }));
  const expanded = expandDynamicPromptRefs(persona, prompts);
  if (!expanded.ok) return expanded;
  let out = expanded.value;
  const needsStudioSlots = /\{\{\s*studio\.(workspace|roster)\s*\}\}/.test(out);
  const slots = needsStudioSlots
    ? buildAssistantRuntimeSlots(
        snapshot,
        opts?.workspaceId ? { kind: 'workspace', workspaceId: opts.workspaceId } : { kind: 'global' },
        opts?.engines,
        { interactionMode: 'chat', ...(opts?.cwd ? { cwd: opts.cwd } : {}) },
      )
    : undefined;
  const effectiveCwd = opts?.cwd ?? slots?.workspacePath;
  if (effectiveCwd) {
    out = out.replace(/\{\{\s*workspace\.path\s*\}\}/g, effectiveCwd);
  }
  if (slots) {
    out = out.replace(/\{\{\s*studio\.workspace\s*\}\}/g, slots.workspaceContext);
    out = out.replace(/\{\{\s*studio\.roster\s*\}\}/g, slots.roster);
  }
  return ok(out);
}

export function buildPromptTree(
  req: PromptAssembleRequest,
  assets: ResolvedAssets,
  expandedPersona?: string,
): PromptTreeNode {
  const children: PromptTreeNode[] = [];

  const personaText = expandedPersona ?? req.agent?.persona;
  if (req.agent && personaText) {
    children.push({
      kind: 'persona',
      id: req.agent.id,
      title: `Agent: ${req.agent.name}`,
      text: personaText,
      priority: 100,
    });
  }

  for (const r of assets.rules) {
    children.push({
      kind: 'rules',
      id: r.id,
      title: `Rule: ${r.id}`,
      text: r.content,
      priority: 90,
    });
  }

  for (const s of assets.skills) {
    children.push({
      kind: 'skill',
      id: s.id,
      title: `Skill: ${s.id}`,
      text: s.content,
      priority: 70,
    });
  }

  const templateRaw =
    req.input.executor.kind === 'agent' ? req.input.executor.prompt.template : req.input.work.goal;
  const renderedTemplate = renderTemplate(templateRaw, req);
  children.push({
    kind: 'task_template',
    title: `Task: ${req.input.node.name}`,
    text: renderedTemplate,
    priority: 95,
  });

  if (req.input.feedback.length > 0) {
    const fbText = req.input.feedback.map((f) => `- ${f.reason}`).join('\n');
    children.push({
      kind: 'feedback',
      title: 'Gate Feedback',
      text: fbText,
      priority: 98,
    });
  }

  return {
    kind: 'group',
    label: 'turn',
    children,
  };
}

function renderTemplate(tpl: string, req: PromptAssembleRequest): string {
  // Render once. Never interpret template syntax or replacement sequences in delivered text.
  return tpl.replace(
    /\{\{(work\.goal|input\.goal|previous|feedback|inputs\.([a-zA-Z0-9_-]+)\.(?:summary|text))\}\}/g,
    (_, token, key) => {
      if (token === 'work.goal' || token === 'input.goal') return req.input.work.goal;
      if (token === 'previous') key = 'previous';
      if (token === 'feedback') return req.input.feedback.map((f) => f.reason).join('\n');
      const inp = req.input.inputs[key];
      if (inp?.kind === 'output') return inp.summary ?? '';
      if (inp?.kind === 'value') return typeof inp.value === 'string' ? inp.value : JSON.stringify(inp.value);
      return '';
    },
  );
}

function flattenLeaves(
  node: PromptTreeNode,
): Extract<
  PromptTreeNode,
  { kind: 'persona' | 'rules' | 'skill' | 'task_template' | 'turn_input' | 'feedback' }
>[] {
  if (node.kind === 'group') {
    return node.children.flatMap(flattenLeaves);
  }
  return [node];
}

export class DefaultPromptAssembler implements PromptAssembler {
  constructor(
    private readonly blobs: BlobStore,
    private readonly getSnapshot: (workspaceId?: WorkspaceId) => ConfigSnapshot,
    private readonly getEngines?: () => readonly EngineStatus[],
  ) {}

  expandPersona(
    persona: string,
    opts?: { readonly cwd?: string; readonly workspaceId?: WorkspaceId },
  ): Result<string, StudioError> {
    const engines = this.getEngines?.();
    return expandAgentPersona(persona, this.getSnapshot(opts?.workspaceId), {
      ...(opts ?? {}),
      ...(engines && engines.length > 0 ? { engines } : {}),
    });
  }

  async assemble(req: PromptAssembleRequest) {
    const snapshot = this.getSnapshot(req.workspaceId);
    const assets = resolveAssetsForAgent(snapshot, req.agent);
    let expandedPersona = req.agent?.persona;
    if (expandedPersona) {
      const engines = this.getEngines?.();
      const expRes = expandAgentPersona(expandedPersona, snapshot, {
        ...(req.cwd ? { cwd: req.cwd } : {}),
        ...(req.workspaceId ? { workspaceId: req.workspaceId } : {}),
        ...(engines && engines.length > 0 ? { engines } : {}),
      });
      if (expRes.ok) {
        expandedPersona = expRes.value;
      } else {
        throw new Error(expRes.error.message);
      }
    }
    const executor = req.input.executor;
    if (executor.kind === 'agent' && executor.prompt.template.includes('{{prompt:')) {
      const prompts = [...snapshot.assetsByKind.prompts.values()]
        .filter((p) => p.status !== 'invalid' && p.content.trim())
        .map((p) => ({ id: p.id, title: p.id, content: p.content }));
      const result = expandDynamicPromptRefs(executor.prompt.template, prompts);
      if (!result.ok) throw new Error(result.error.message);
      req = {
        ...req,
        input: {
          ...req.input,
          executor: { ...executor, prompt: { ...executor.prompt, template: result.value } },
        },
      };
    }
    const template = req.input.executor.kind === 'agent' ? req.input.executor.prompt.template : '';
    const inputs = { ...req.input.inputs };
    const extra: string[] = [];
    const deliveries: Array<NonNullable<TurnRecord['inputRef']['deliveries']>[number]> = [];
    const empty = Object.fromEntries(Object.entries(inputs).filter(([, v]) => v.kind !== 'output'));
    const base = flattenLeaves(
      buildPromptTree({ ...req, input: { ...req.input, inputs: empty } }, assets, expandedPersona),
    );
    const fit = deliveryBudget(
      this.blobs,
      base.reduce((n, l) => n + l.text.length + 2, 0),
    );
    for (const [key, value] of Object.entries(inputs)) {
      if (value.kind !== 'output' || !value.summary) continue;
      const copies =
        (key === 'previous' ? (template.match(/\{\{previous\}\}/g)?.length ?? 0) : 0) +
        [...template.matchAll(/\{\{inputs\.([\w-]+)\.(?:summary|text)\}\}/g)].filter((m) => m[1] === key)
          .length;
      const summary = await fit(value.summary, Math.max(1, copies));
      const original = await this.blobs.put(new TextEncoder().encode(value.summary), 'text/plain');
      deliveries.push({
        name: key === '上轮产出' ? key : value.nodeId,
        chars: summary.length,
        original,
        excerpt: summary !== value.summary,
      });
      inputs[key] = { ...value, summary };
      if (
        !copies ||
        (req.session === 'resumed' && req.input.node.cause === 'reject' && req.systemPromptMode !== 'native')
      ) {
        extra.push(`【${key === '上轮产出' ? key : `上游交付物 · ${value.nodeId}`}】\n${summary}`);
      }
    }
    req = { ...req, input: { ...req.input, inputs } };
    const tree = buildPromptTree(req, assets, expandedPersona);
    const leaves = flattenLeaves(tree);

    let systemPrompt: string | undefined;
    const promptParts: string[] = [];

    if (req.systemPromptMode === 'native') {
      const sysLeaves = leaves.filter((l) => l.kind === 'persona' || l.kind === 'rules');
      if (sysLeaves.length > 0) {
        systemPrompt = sysLeaves.map((l) => l.text).join('\n\n');
      }
      for (const l of leaves) {
        if (l.kind === 'persona' || l.kind === 'rules') continue;
        promptParts.push(l.text);
      }
    } else {
      if (req.session === 'resumed' && req.input.node.cause === 'reject') {
        const fb = leaves
          .filter((l) => l.kind === 'feedback')
          .map((l) => l.text)
          .join('\n');
        promptParts.push(`Previous output was rejected. Please address the feedback:\n${fb}`);
      } else if (req.session === 'resumed' && req.input.node.cause === 'retry') {
        promptParts.push(
          `Previous attempt failed. Please retry and fix the failure.\n\n${renderTemplate(req.input.executor.kind === 'agent' ? req.input.executor.prompt.template : req.input.work.goal, req)}`,
        );
      } else if (req.session === 'resumed') {
        for (const l of leaves) {
          if (l.kind === 'persona' || l.kind === 'rules' || l.kind === 'skill') continue;
          promptParts.push(l.text);
        }
      } else {
        for (const l of leaves) {
          promptParts.push(l.text);
        }
      }
    }

    promptParts.push(...extra);
    const prompt = promptParts.join('\n\n').trim() || req.input.work.goal;
    const inputRef = await this.blobs.put(new TextEncoder().encode(prompt), 'text/plain');
    return {
      prompt,
      ...(systemPrompt !== undefined ? { systemPrompt } : {}),
      inputRef: { ...inputRef, deliveries, systemChars: systemPrompt?.length ?? 0 },
    };
  }
}

export function syncAssetsForExternalCli(assets: ResolvedAssets, cwd: string): Result<void, StudioError> {
  if (assets.mcp.length === 0 && assets.rules.length === 0) {
    return ok(undefined);
  }
  const mcpEntries: Record<string, unknown> = {};
  for (const m of assets.mcp) {
    if (!m.meta || m.meta['__invalid']) {
      return err(makeError('ASSETS_SYNC_FAILED', `Invalid MCP manifest "${m.id}"`));
    }
    const cmd = m.meta['command'];
    const url = m.meta['url'];
    if ((typeof cmd !== 'string' || cmd.trim() === '') && (typeof url !== 'string' || url.trim() === '')) {
      return err(makeError('ASSETS_SYNC_FAILED', `MCP manifest "${m.id}" requires non-empty command or url`));
    }
    mcpEntries[m.id] = m.meta;
  }

  try {
    const syncDir = join(cwd, '.ns', 'synced-assets');
    mkdirSync(syncDir, { recursive: true });
    if (Object.keys(mcpEntries).length > 0) {
      writeFileSync(join(syncDir, 'mcp.json'), JSON.stringify({ mcpServers: mcpEntries }, null, 2));
    }
    if (assets.rules.length > 0) {
      writeFileSync(
        join(syncDir, 'rules.md'),
        assets.rules.map((r) => `## ${r.id}\n\n${r.content}`).join('\n\n'),
      );
    }
    return ok(undefined);
  } catch (cause) {
    return err(
      makeError(
        'ASSETS_SYNC_FAILED',
        cause instanceof Error ? cause.message : 'Failed to sync assets into cwd',
      ),
    );
  }
}
