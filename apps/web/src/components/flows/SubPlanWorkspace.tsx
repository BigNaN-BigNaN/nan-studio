import type {
  AgentCatalogEntry,
  ConfigDiagnostic,
  ConfigSnapshotPublic,
  FlowCatalogEntry,
  FlowDocument,
  FlowSourceEdge,
  FlowSourceNode,
  InputFieldSchema,
  PermissionMode,
  RelaySettings,
  SubPlanItem,
  WorkspaceConfig,
} from '@nan-studio/protocol';
import {
  asAgentRef,
  asNodeId,
  asPlanId,
  CONFIG_IF_MATCH_ABSENT,
  canvasDocument,
  flowRelays,
  validRelay,
} from '@nan-studio/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStudio } from '../../studio/StudioContext.js';
import { CanvasPanel } from '../canvas/CanvasPanel.js';
import { RelayFields } from '../canvas/nodes/RelayFields.js';
import { ModelConfigField, modelPayload } from '../engines/ModelSelect.js';
import { DeliveryEditor } from './DeliveryEditor.js';
import {
  FlowEditorCanvas,
  flowGraph,
  planSteps,
  readFlowDisplay,
  subPlanWireId,
  writeFlowDisplay,
} from './FlowEditorCanvas.js';
import { FlowMenu } from './FlowMenu.js';
import {
  type ClientFlowDiagnostic,
  connectWorkflow,
  createBlankSubPlan,
  getUpstreamAncestors,
  nextUniqueEdgeId,
  nextUniqueNodeId,
  parseFlowDocumentSafe,
  validateSubPlanDraft,
} from './flowGraphLayout.js';
import {
  addInput,
  inputRows,
  itemReferences,
  type ReferenceFocus,
  removeInput,
  templateDraft,
  templateTasks,
} from './templateReferences.js';

export interface SubPlanWorkspaceProps {
  readonly scopedConfig?: ConfigSnapshotPublic;
  readonly open: boolean;
  readonly entry?: FlowCatalogEntry | null;
  readonly initialDraftDoc?: FlowDocument | null;
  readonly initialLayer?: 'workspace' | 'global';
  readonly onSaveLocal?: (doc: FlowDocument, canvas?: string) => Promise<boolean>;
  readonly onClose: () => void;
  readonly onSaved?: (flowId: string, doc: FlowDocument) => void;
  readonly onRunFlow?: (flowId: string, doc: FlowDocument) => void;
  readonly allowProposal?: boolean;
  readonly initialAsk?: boolean;
  readonly initialStep?: string;
  readonly initialCanvas?: string;
}

const SYS_OPS = [
  { id: 'git.status', label: 'git.status（查看工作区状态）' },
  { id: 'git.diffSummary', label: 'git.diffSummary（变更摘要）' },
  { id: 'proc.shellExec', label: 'proc.shellExec（执行命令）' },
] as const;

export function SubPlanWorkspace({
  open,
  entry,
  initialDraftDoc,
  initialLayer,
  onSaveLocal,
  onClose,
  onSaved,
  onRunFlow,
  allowProposal,
  initialAsk,
  initialStep,
  initialCanvas,
  scopedConfig,
}: SubPlanWorkspaceProps) {
  const { client, config: current, engines, refresh } = useStudio();
  const config = scopedConfig ?? current;

  const agents: readonly AgentCatalogEntry[] = useMemo(
    () => (config?.agents ?? []).filter((a) => a.status === 'valid'),
    [config],
  );
  const workspaces: readonly WorkspaceConfig[] = config?.workspaces ?? [];
  const defaultAgentId = agents[0]?.id ?? 'developer';

  const [doc, setDoc] = useState<FlowDocument>(() =>
    createBlankSubPlan('my-lite-flow', '新规划模板', defaultAgentId),
  );
  const [layer, setLayer] = useState<'workspace' | 'global'>('workspace');
  const [display, setDisplay] = useState(() => readFlowDisplay());
  const initialSavedDisplay = useRef(display);
  const [baseline, setBaseline] = useState('');
  const [saved, setSaved] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const undo = useRef<FlowDocument[]>([]);
  const redo = useRef<FlowDocument[]>([]);
  const [ask, setAsk] = useState(false);
  const [request, setRequest] = useState('');
  const [thinking, setThinking] = useState(false);
  const [proposal, setProposal] = useState<{ doc: FlowDocument; basedOn: string } | null>(null);
  const [panel, setPanel] = useState(false);
  const revision = useRef(new Map<string, string>());
  const [invalidNodes, setInvalidNodes] = useState<ReadonlySet<string>>(new Set());
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [focus, setFocus] = useState<ReferenceFocus & { revision: number }>();
  const [drawerTab, setDrawerTab] = useState<'node' | 'meta' | 'inputs'>('node');
  const [jsonMode, setJsonMode] = useState(false);
  const [jsonText, setJsonText] = useState('');
  const [jsonParseErr, setJsonParseErr] = useState<string | null>(null);
  const [serverDiags, setServerDiags] = useState<readonly ConfigDiagnostic[]>([]);
  const [saving, setSaving] = useState(false);
  const [validating, setValidating] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [newInputKey, setNewInputKey] = useState('');
  const [newInputType, setNewInputType] = useState<InputFieldSchema['type']>('string');
  const [newInputRequired, setNewInputRequired] = useState(true);

  const isEditingExisting = Boolean(entry) || saved;
  const editSession = useRef<{ workspace: string | undefined } | null>(null);

  useEffect(() => {
    if (!open) {
      setBaseline('');
      editSession.current = null;
      return;
    }
    // A catalog refresh must not replace an open draft or its original revisions.
    if (editSession.current) return;
    editSession.current = { workspace: config?.activeWorkspaceId ?? undefined };
    const initDoc =
      initialDraftDoc ??
      (entry ? parseFlowDocumentSafe(entry.rawJson) : null) ??
      createBlankSubPlan(
        entry?.id ?? `flow-${Date.now().toString(36)}`,
        entry?.name ?? '新规划模板',
        defaultAgentId,
      );
    const initialDisplay = readFlowDisplay(
      initialCanvas ?? (initialDraftDoc ? undefined : entry?.canvasJson),
    );
    const initLayer =
      entry && !initialDraftDoc
        ? entry.layer === 'global'
          ? 'global'
          : 'workspace'
        : (initialLayer ?? (config?.activeWorkspaceId ? 'workspace' : 'global'));
    revision.current.clear();
    if (entry) {
      revision.current.set(initLayer + '/' + entry.id, entry.etag);
      if (entry.canvasEtag) revision.current.set(initLayer + '/' + entry.id + '.canvas', entry.canvasEtag);
    }
    setAsk(!!initialAsk);
    setRequest('');
    setProposal(null);
    setThinking(false);
    setSaved(!!entry);
    setPanel(!!initialStep);
    setConfirmClose(false);
    setLayer(initLayer);
    initialSavedDisplay.current = initialDisplay;
    setDisplay(initialDisplay);
    const draft = templateDraft(canvasDocument(initDoc));
    setFocus(undefined);
    setBaseline(JSON.stringify([draft, initLayer, initialDisplay]));
    setInvalidNodes(new Set());
    undo.current = [];
    redo.current = [];
    setDoc(draft);
    setJsonText(JSON.stringify(draft, null, 2));
    setJsonParseErr(null);
    setSelectedNodeId(initialStep ?? null);
    setDrawerTab('node');
    setJsonMode(false);
    setServerDiags([]);
    setStatusMsg(null);
    setErrorMsg(null);
  }, [
    open,
    entry,
    initialDraftDoc,
    initialLayer,
    config?.activeWorkspaceId,
    defaultAgentId,
    initialAsk,
    initialStep,
    initialCanvas,
  ]);

  const clientDiags = useMemo(() => validateSubPlanDraft(doc), [doc]);

  const mergedCanvasDiags = useMemo<readonly ClientFlowDiagnostic[]>(() => {
    const out: ClientFlowDiagnostic[] = [...clientDiags];
    for (const sd of serverDiags) {
      const nodeMatch = /\[node:([^,\]]+)/.exec(sd.message);
      const edgeMatch = /edge:([^,\]]+)/.exec(sd.message);
      out.push({
        severity: sd.severity,
        code: sd.code,
        message: sd.message,
        ...(nodeMatch?.[1] ? { nodeId: nodeMatch[1] } : {}),
        ...(edgeMatch?.[1] ? { edgeId: edgeMatch[1] } : {}),
      });
    }
    return out;
  }, [clientDiags, serverDiags]);

  const selectedNode = useMemo(
    () => doc.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [doc.nodes, selectedNodeId],
  );
  const tasks = useMemo(() => templateTasks(doc, config?.flows), [doc, config?.flows]);
  const externalUsers = useMemo(() => {
    const users = new Map<string, string[]>();
    for (const entry of config?.flows ?? []) {
      if (!entry.rawJson?.includes(doc.id)) continue;
      const items = parseFlowDocumentSafe(entry.rawJson)?.subPlan ?? [];
      for (const item of items)
        for (const ref of item.references ?? []) {
          if (!ref.slot || !items.some((n) => n.id === ref.from && n.flowId === doc.id)) continue;
          const names = users.get(ref.slot) ?? [];
          names.push((entry.name ?? entry.id) + ' / ' + item.title);
          users.set(ref.slot, names);
        }
    }
    return users;
  }, [config?.flows, doc.id]);
  const selectedTask = tasks.find((n) => n.id === selectedNodeId);
  const selectedRef = selectedNode?.executor?.kind === 'agent' ? selectedNode.executor.agentRef : undefined;
  const nodeEngine = engines.find(
    (e) => e.id === agents.find((a) => String(a.id) === selectedRef)?.config?.engine,
  );

  const upstreamAncestors = useMemo(() => {
    if (!selectedNode) return new Set<string>();
    return getUpstreamAncestors(doc.nodes, doc.edges, selectedNode.id);
  }, [doc.nodes, doc.edges, selectedNode]);

  const upstreamTasks = useMemo(
    () => doc.nodes.filter((n) => n.kind === 'task' && upstreamAncestors.has(n.id)),
    [doc.nodes, upstreamAncestors],
  );

  const dirty = baseline !== JSON.stringify([doc, layer, display]) || (jsonMode && !!jsonParseErr);
  const readonly = entry?.layer === 'builtin';
  const restore = (forward: boolean) => {
    const from = forward ? redo : undo;
    const to = forward ? undo : redo;
    const next = from.current.pop();
    if (!next) return;
    to.current.push(doc);
    setDoc(next);
    setJsonText(JSON.stringify(next, null, 2));
    setServerDiags([]);
  };
  useEffect(() => {
    if (!open) return;
    const unload = (event: BeforeUnloadEvent) => {
      if (dirty && !readonly) {
        event.preventDefault();
        event.returnValue = true;
      }
    };
    const navigate = (event: MouseEvent) => {
      if (
        !dirty ||
        readonly ||
        !(event.target instanceof Element) ||
        event.target.closest('.subplan-workspace,.modal-backdrop,[role="menu"],[role="listbox"]') ||
        !event.target.closest('a,button,[role="tab"]')
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      setConfirmClose(true);
    };
    document.addEventListener('click', navigate, true);
    window.addEventListener('beforeunload', unload);
    return () => {
      document.removeEventListener('click', navigate, true);
      window.removeEventListener('beforeunload', unload);
    };
  }, [open, dirty, readonly]);
  const closeEditor = () => {
    if (saving) return;
    if (dirty && !readonly) setConfirmClose(true);
    else onClose();
  };
  useEffect(() => {
    if (!open || !panel) return;
    const handleEscape = (e: KeyboardEvent) => {
      if (
        e.key !== 'Escape' ||
        e.isComposing ||
        e.defaultPrevented ||
        confirmClose ||
        (e.target instanceof Element && e.target.closest('[data-handles-escape]'))
      )
        return;
      e.stopPropagation();
      setPanel(false);
    };
    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [open, panel, confirmClose]);

  if (!open || !baseline) return null;
  const openTab = (tab: typeof drawerTab) => {
    setDrawerTab(tab);
    setPanel(true);
  };
  const openRelay = (index = 0) => {
    openTab('meta');
    requestAnimationFrame(() => {
      const group = document.querySelector('[data-relay-index="' + index + '"]');
      const el =
        group?.querySelector('textarea') ??
        group?.querySelectorAll('select')[1] ??
        group?.querySelector('select');
      el?.scrollIntoView({ block: 'center' });
      el?.focus();
    });
  };
  const editStep = (id: string) => {
    setSelectedNodeId(id);
    openTab('node');
  };

  const updateDoc = (updater: (prev: FlowDocument) => FlowDocument) => {
    if (readonly) return;
    undo.current = [...undo.current.slice(-59), doc];
    redo.current = [];
    setDoc((prev) => {
      const next = updater(prev);
      setJsonText(JSON.stringify(next, null, 2));
      return next;
    });
    setStatusMsg(null);
    setServerDiags([]);
    setErrorMsg(null);
  };

  const relays = flowRelays(doc);
  const setRelays = (items: readonly RelaySettings[]) =>
    updateDoc(({ relay: _relay, relays: _relays, ...rest }) =>
      items.length === 1 && items[0]
        ? { ...rest, relay: items[0] }
        : items.length
          ? { ...rest, relays: items }
          : rest,
    );

  const updateNode = (nodeId: string, patch: (n: FlowSourceNode) => FlowSourceNode) => {
    updateDoc((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n) => (n.id === nodeId ? patch(n) : n)),
    }));
  };

  const selectedItem = doc.subPlan?.find((item) => item.id === selectedNodeId);
  const editItems = (change: (items: readonly SubPlanItem[]) => readonly SubPlanItem[]) =>
    updateDoc((prev) => (prev.subPlan ? { ...prev, subPlan: change(prev.subPlan) } : prev));
  const editItem = (id: string, change: (item: SubPlanItem) => SubPlanItem) =>
    editItems((items) => items.map((n) => (n.id === id ? change(n) : n)));
  const openReferences = (target: ReferenceFocus) => {
    setFocus((prev) => ({ ...target, revision: (prev?.revision ?? 0) + 1 }));
    editStep(target.id);
  };
  const saveTask = (next: FlowSourceNode) => {
    if (doc.subPlan) editItem(next.id, (n) => ({ ...n, references: itemReferences(next) ?? [] }));
    else updateNode(next.id, () => next);
  };
  const changeReference = (from: string, to: string, add: boolean) => {
    if (readonly) return;
    const src = tasks.find((n) => n.id === from),
      dest = tasks.find((n) => n.id === to);
    if (!src || !dest || from === to) return;
    if (doc.subPlan && add && tasks.indexOf(src) >= tasks.indexOf(dest)) {
      setErrorMsg('只能引用先声明的任务，请调整步骤顺序');
      return;
    }
    const rows = inputRows(dest).filter((r) => r.from === from);
    if ((add && (src.deliverySlots?.length || rows.length)) || (!add && rows.length > 1)) {
      openReferences({ id: to, tab: 'inputs', from });
      return;
    }
    if (add) saveTask(addInput(dest, from));
    else if (rows[0]) saveTask(removeInput(dest, rows[0]));
  };
  const addPlanStep = (kind: SubPlanItem['kind'], after = selectedItem?.id) => {
    const id = nextUniqueNodeId(doc.subPlan ?? [], 'step');
    editItems((items) => [...items, { kind, id, title: planSteps[kind], parents: after ? [after] : [] }]);
    editStep(id);
  };
  const handleQuickAdd = (
    kind: 'branch' | 'task' | 'parallel' | 'fork' | 'join' | 'gate',
    after = selectedNodeId,
  ) => {
    openTab('node');
    updateDoc((prev) => {
      const endNode = prev.nodes.find((n) => n.kind === 'end');
      const anchor =
        prev.nodes.find((n) => n.id === after && n.kind !== 'end') ??
        prev.nodes.find((n) => n.kind === 'start');
      const anchorId = anchor?.id ?? prev.nodes[0]?.id ?? 'start';

      if (kind === 'parallel') {
        const forkId = nextUniqueNodeId(prev.nodes, 'fork');
        const b1Id = nextUniqueNodeId(
          [...prev.nodes, { id: forkId, kind: 'fork', name: '并行扇出' }],
          'branch',
        );
        const b2Id = nextUniqueNodeId(
          [
            ...prev.nodes,
            { id: forkId, kind: 'fork', name: '并行扇出' },
            { id: b1Id, kind: 'task', name: '分支 A' },
          ],
          'branch',
        );
        const joinId = nextUniqueNodeId(prev.nodes, 'join');
        const nextNodes: FlowSourceNode[] = [
          ...prev.nodes,
          { id: forkId, kind: 'fork', name: '并行扇出' },
          {
            id: b1Id,
            kind: 'task',
            name: '并行分支 A',
            executor: {
              kind: 'agent',
              agentRef: asAgentRef(defaultAgentId),
              prompt: { template: '执行并行任务 A：\n{{input.goal}}' },
            },
          },
          {
            id: b2Id,
            kind: 'task',
            name: '并行分支 B',
            executor: {
              kind: 'agent',
              agentRef: asAgentRef(defaultAgentId),
              prompt: { template: '执行并行任务 B：\n{{input.goal}}' },
            },
          },
          { id: joinId, kind: 'join', name: '汇合收口' },
        ];
        // Rewire anchor's first outgoing forward edge (if any) through fork -> branches -> join -> oldTarget
        const outEdge = prev.edges.find((e) => !e.back && e.from === anchorId);
        const targetAfter = outEdge?.to ?? endNode?.id;
        const keptEdges = outEdge ? prev.edges.filter((e) => e !== outEdge) : [...prev.edges];
        const addedEdges: FlowSourceEdge[] = [
          {
            id: nextUniqueEdgeId(keptEdges, 'e'),
            from: anchorId,
            to: forkId,
            ...(outEdge?.exit ? { exit: outEdge.exit } : anchor?.kind === 'gate' ? { exit: 'approve' } : {}),
          },
          { id: `e_${forkId}_${b1Id}`, from: forkId, to: b1Id },
          { id: `e_${forkId}_${b2Id}`, from: forkId, to: b2Id },
          { id: `e_${b1Id}_${joinId}`, from: b1Id, to: joinId },
          { id: `e_${b2Id}_${joinId}`, from: b2Id, to: joinId },
          ...(targetAfter ? [{ id: `e_${joinId}_${targetAfter}`, from: joinId, to: targetAfter }] : []),
        ];
        setSelectedNodeId(b1Id);
        setDrawerTab('node');
        return { ...prev, nodes: nextNodes, edges: [...keptEdges, ...addedEdges] };
      }

      const newId = nextUniqueNodeId(
        prev.nodes,
        kind === 'branch' ? 'check' : kind === 'gate' ? 'gate' : kind === 'join' ? 'join' : 'step',
      );
      const newNode: FlowSourceNode =
        kind === 'branch'
          ? { id: newId, kind: 'branch', name: '条件判断', condition: 'true' }
          : kind === 'gate'
            ? { id: newId, kind: 'gate', name: '人工验收', gate: { form: 'both' } }
            : kind === 'join'
              ? { id: newId, kind: 'join', name: '汇合收口' }
              : kind === 'fork'
                ? { id: newId, kind: 'fork', name: '并行扇出' }
                : {
                    id: newId,
                    kind: 'task',
                    takeInputs: false,
                    name: `任务 ${prev.nodes.filter((n) => n.kind === 'task').length + 1}`,
                    executor: {
                      kind: 'agent',
                      agentRef: asAgentRef(defaultAgentId),
                      prompt: { template: '请完成以下目标：\n{{input.goal}}' },
                    },
                  };

      const outEdge = prev.edges.find((e) => !e.back && e.from === anchorId);
      const targetAfter = outEdge?.to ?? endNode?.id;
      const keptEdges = outEdge ? prev.edges.filter((e) => e !== outEdge) : [...prev.edges];
      const addedEdges: FlowSourceEdge[] = [
        {
          id: nextUniqueEdgeId(keptEdges, 'e'),
          from: anchorId,
          to: newId,
          ...(outEdge?.exit ? { exit: outEdge.exit } : anchor?.kind === 'gate' ? { exit: 'approve' } : {}),
        },
      ];
      if (targetAfter && targetAfter !== newId) {
        addedEdges.push({
          id: `e_${newId}_${targetAfter}`,
          from: newId,
          to: targetAfter,
          ...(kind === 'gate' ? { exit: 'approve' } : kind === 'branch' ? { exit: 'true' } : {}),
        });
      }
      if (kind === 'branch' && anchor?.kind === 'task')
        addedEdges.push({
          id: 'e_repeat_' + newId,
          from: newId,
          to: anchor.id,
          exit: 'false',
          back: { kind: 'loop', maxLoops: 1 },
        });
      if (kind === 'gate' && anchor?.kind === 'task') {
        addedEdges.push({
          id: `e_reject_${newId}_${anchor.id}`,
          from: newId,
          to: anchor.id,
          back: { kind: 'reject' },
        });
      }

      setSelectedNodeId(newId);
      setDrawerTab('node');
      return {
        ...prev,
        ...(kind === 'branch' && prev.profile === 'lite' ? { profile: 'canvas' as const } : {}),
        nodes: [...prev.nodes, newNode],
        edges: [...keptEdges, ...addedEdges],
      };
    });
  };

  const createFrom = (from: string, ref: boolean) => {
    if (readonly) return;
    if (!ref) {
      if (doc.subPlan) addPlanStep('work', from);
      else handleQuickAdd('task', from);
      return;
    }
    const id = nextUniqueNodeId<{ readonly id: string }>(doc.subPlan ?? doc.nodes, 'step');
    const choose = !!tasks.find((n) => n.id === from)?.deliverySlots?.length;
    if (doc.subPlan)
      editItems((items) => [
        ...items,
        { id, title: '新任务', kind: 'work', parents: [], references: choose ? [] : [{ from }] },
      ]);
    else
      updateDoc((prev) => ({
        ...prev,
        nodes: [
          ...prev.nodes,
          {
            id,
            name: '新任务',
            kind: 'task',
            takeInputs: false,
            contextFrom: choose ? [] : [from],
            executor: {
              kind: 'agent',
              agentRef: asAgentRef(defaultAgentId),
              prompt: { template: '{{input.goal}}' },
            },
          },
        ],
      }));
    openReferences({ id, tab: 'inputs', from });
  };
  const copyStep = (source: string) => {
    const id = nextUniqueNodeId<{ readonly id: string }>(doc.subPlan ?? doc.nodes, 'copy');
    const item = doc.subPlan?.find((n) => n.id === source);
    const node = doc.nodes.find((n) => n.id === source);
    if (item) editItems((items) => [...items, { ...item, id, title: item.title + ' · 副本' }]);
    else if (node)
      updateDoc((prev) => ({
        ...prev,
        nodes: [
          ...prev.nodes,
          {
            ...node,
            id,
            name: node.name + ' · 副本',
            ...(node.deliverySlots
              ? {
                  deliverySlots: node.deliverySlots.map((s) => ({ ...s, id: 'slot-' + crypto.randomUUID() })),
                }
              : {}),
          },
        ],
      }));
    else return;
    editStep(id);
  };
  const insertStep = (edgeId: string) => {
    const id = nextUniqueNodeId<{ readonly id: string }>(doc.subPlan ?? doc.nodes, 'step');
    if (doc.subPlan) {
      const edge = flowGraph(doc).edges.find((e) => e.id === edgeId);
      if (!edge) return;
      editItems((items) =>
        items.flatMap((item): SubPlanItem[] =>
          item.id !== edge.to
            ? [item]
            : [
                {
                  id,
                  kind: 'work',
                  agentId: defaultAgentId,
                  parents: [edge.from],
                  title: '新任务',
                  goal: '{{work.goal}}',
                },
                { ...item, parents: item.parents.map((parent) => (parent === edge.from ? id : parent)) },
              ],
        ),
      );
    } else {
      const edge = doc.edges.find((e, i) => (e.id ?? 'e_' + i + '_' + e.from + '_' + e.to) === edgeId);
      if (!edge) return;
      if (edge.back || edge.data) {
        setErrorMsg('打回、循环和数据连线不能安全拆分，请先编辑去向');
        return;
      }
      const task: FlowSourceNode = {
        id,
        name: '新任务',
        takeInputs: false,
        kind: 'task',
        executor: {
          kind: 'agent',
          agentRef: asAgentRef(defaultAgentId),
          prompt: { template: '{{work.goal}}' },
        },
      };
      updateDoc((prev) => ({
        ...prev,
        nodes: [...prev.nodes, task],
        edges: prev.edges.flatMap((e) =>
          e === edge
            ? [
                { ...e, to: id },
                { from: id, to: edge.to, id: nextUniqueEdgeId(prev.edges, 'e') },
              ]
            : [e],
        ),
      }));
    }
    editStep(id);
  };
  const handleConnect = (fromId: string, toId: string, kind: 'forward' | 'reject' | 'true' | 'false') => {
    if (doc.subPlan) {
      editItem(toId, (n) => ({ ...n, parents: [...new Set([...n.parents, fromId])] }));
      return;
    }
    updateDoc((prev) =>
      connectWorkflow(
        prev,
        fromId,
        toId,
        kind === 'reject',
        kind === 'true' || kind === 'false' ? kind : undefined,
      ),
    );
  };

  const handleDeleteEdge = (edgeId: string) => {
    if (doc.subPlan) {
      editItems((items) =>
        items.map((n) => ({
          ...n,
          parents: n.parents.filter((parent) => subPlanWireId(parent, n.id) !== edgeId),
        })),
      );
      return;
    }
    updateDoc((prev) => ({
      ...prev,
      edges: prev.edges.filter((e, i) => (e.id ?? `e_${i}_${e.from}_${e.to}`) !== edgeId),
    }));
  };

  const handleDeleteNode = (nodeId: string) => {
    if (!doc.subPlan) {
      const names = tasks
        .find((n) => n.id === nodeId)
        ?.deliverySlots?.flatMap((slot) => externalUsers.get(slot.id) ?? []);
      if (names?.length) {
        setErrorMsg('请先解除其他规划模板的引用：' + names.join('、'));
        return;
      }
    }
    const users = tasks.filter((n) => inputRows(n).some((r) => r.from === nodeId));
    if (
      users.length &&
      !window.confirm(
        '删除节点也将移除以下任务对它的引用：' + users.map((n) => n.name).join('、') + '。继续删除？',
      )
    )
      return;
    if (doc.subPlan) {
      editItems((items) =>
        items
          .filter((n) => n.id !== nodeId)
          .map((n) => ({
            ...n,
            ...(n.references ? { references: n.references.filter((r) => r.from !== nodeId) } : {}),
            parents: n.parents.filter((id) => id !== nodeId),
          })),
      );
      setSelectedNodeId(null);
      setPanel(false);
      return;
    }
    const target = doc.nodes.find((n) => n.id === nodeId);
    if (!target || target.kind === 'start' || target.kind === 'end') return;
    updateDoc((prev) => {
      const inForward = prev.edges.filter((e) => !e.back && e.to === nodeId);
      const outForward = prev.edges.filter((e) => !e.back && e.from === nodeId);
      const remainingEdges = prev.edges.filter((e) => e.from !== nodeId && e.to !== nodeId);
      // Bridge single-in single-out cleanly
      if (inForward.length === 1 && outForward.length === 1) {
        const fromId = inForward[0]!.from;
        const toId = outForward[0]!.to;
        if (fromId !== toId && !remainingEdges.some((e) => !e.back && e.from === fromId && e.to === toId)) {
          remainingEdges.push({
            id: nextUniqueEdgeId(remainingEdges, 'e'),
            from: fromId,
            to: toId,
            ...(inForward[0]!.exit ? { exit: inForward[0]!.exit } : {}),
          });
        }
      }
      return {
        ...prev,
        nodes: prev.nodes
          .filter((n) => n.id !== nodeId)
          .map((n) =>
            inputRows(n)
              .filter((r) => r.from === nodeId)
              .reduce(removeInput, n),
          ),
        edges: remainingEdges,
      };
    });
    setSelectedNodeId(null);
    setPanel(false);
  };

  const askForDraft = async () => {
    if (thinking || !request.trim()) return;
    const scope = editSession.current;
    const planId = asPlanId('proposal-' + Date.now().toString(36));
    const workspaceId = config?.activeWorkspaceId;
    setThinking(true);
    setErrorMsg(null);
    try {
      const created = await client.dispatch({
        type: 'plan.create',
        planId,
        title: '规划模板提案 · ' + doc.name,
        goal: request,
        scope: workspaceId ? { kind: 'workspace', workspaceId } : { kind: 'global' },
      });
      if (!created.ok) throw Error(created.error.message);
      const result = await client.dispatch({
        type: 'assistant.chat',
        planId,
        draftFlowOnly: true,
        text:
          '请只用 draft_lite_flow 提议修改这份规划模板，保持标识。流程连线只表示顺序，不推断引用。用 deliverySlots 声明输出，deliveryInputs 绑定具体槽位，contextFrom 显式绑定整份交付。组合模板在步骤 references 中按 from 和可选 slot 引用前面步骤，独立于 parents。禁止执行或写入。要求：' +
          request +
          '\n当前草稿：' +
          JSON.stringify(doc),
      });
      if (!result.ok) throw Error(result.error.message);
      for (let i = 0; i < 240 && scope === editSession.current; i++) {
        await new Promise((resolve) => window.setTimeout(resolve, 750));
        if (editSession.current !== scope) return;
        const latest = await client.getPlan(planId);
        if (!latest.ok) throw Error(latest.error.message);
        const draft = latest.value.pendingFlowDrafts?.[0];
        if (draft) {
          const next = parseFlowDocumentSafe(JSON.stringify(draft.flowJson));
          if (!next) throw Error('助理提案格式无效，已保留当前草稿');
          const dismissed = await client.dispatch({
            type: 'plan.flow_draft_resolve',
            planId,
            draftId: draft.draftId,
            action: 'dismiss',
          });
          if (!dismissed.ok) throw Error(dismissed.error.message);
          if (scope === editSession.current)
            setProposal({ doc: { ...templateDraft(next), id: doc.id }, basedOn: JSON.stringify(doc) });
          return;
        }
        if (i > 1 && !Object.keys(latest.value.assistantRequests ?? {}).length) break;
      }
      throw Error('没有收到可读取的提案，草稿保持不变');
    } catch (error) {
      if (scope === editSession.current) setErrorMsg(error instanceof Error ? error.message : '请求失败');
    } finally {
      if (scope === editSession.current) setThinking(false);
    }
  };

  const handleServerValidate = async () => {
    setValidating(true);
    setErrorMsg(null);
    try {
      const payload = jsonMode ? jsonText : JSON.stringify(doc, null, 2);
      const res = await client.validateConfig('flows', payload);
      if (!res.ok) {
        setErrorMsg(`校验请求失败：${res.error.message}`);
        return;
      }
      setServerDiags(res.value);
      const errs = res.value.filter((d) => d.severity === 'error');
      setStatusMsg(errs.length === 0 ? '服务端编译校验通过 ✓' : `服务端校验发现 ${errs.length} 个错误`);
    } finally {
      setValidating(false);
    }
  };

  const handleSave = async (runAfter = false, closeAfter = false) => {
    if (readonly) return;
    if (doc.nodes.some((n) => invalidNodes.has(n.id))) {
      setErrorMsg('节点模型参数有误，请修正后再保存');
      return;
    }

    let targetDoc = doc;
    if (jsonMode) {
      const parsed = parseFlowDocumentSafe(jsonText);
      if (!parsed) {
        setErrorMsg('JSON 格式非法，请先修正后再保存');
        return;
      }
      targetDoc = templateDraft(parsed);
      setDoc(templateDraft(parsed));
    }
    const invalid = validateSubPlanDraft(targetDoc).find((d) => d.severity === 'error');
    if (invalid) {
      setErrorMsg(invalid.message);
      return;
    }
    if (!flowRelays(targetDoc).every(validRelay)) {
      const index = flowRelays(targetDoc).findIndex((r) => !validRelay(r));
      setErrorMsg('第 ' + (index + 1) + ' 棒 · 请填写接力指令或选择提示词资产');
      openRelay(index);
      return;
    }
    if (layer === 'workspace' && !onSaveLocal && !config?.activeWorkspaceId) {
      setErrorMsg('请先选择工作区');
      return;
    }
    if (
      layer === 'workspace' &&
      !onSaveLocal &&
      config?.activeWorkspaceId !== editSession.current?.workspace
    ) {
      setErrorMsg('工作区已切换，请回到原工作区后保存');
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      if (onSaveLocal) {
        if (
          await onSaveLocal(
            targetDoc,
            display === initialSavedDisplay.current ? undefined : writeFlowDisplay(targetDoc, display),
          )
        )
          onClose();
        else setErrorMsg('流程未保存，请检查节点、执行资源及连线。');
        return;
      }
      const content = JSON.stringify(targetDoc, null, 2);
      if (entry && entry.id !== targetDoc.id) {
        setErrorMsg('不能更改现有规划模板标识，请复制后编辑');
        return;
      }
      const existing = (config?.flowLayers?.[layer] ?? config?.flows)?.find(
        (f) => f.id === targetDoc.id && f.layer === layer,
      );
      if (existing && !revision.current.has(layer + '/' + targetDoc.id)) {
        setErrorMsg('目标层已有同名规划模板，请从该层打开编辑或另选标识。草稿已保留。');
        return;
      }
      if (
        existing &&
        existing.canvasEtag !== revision.current.get(layer + '/' + targetDoc.id + '.canvas') &&
        existing.etag !== revision.current.get(layer + '/' + targetDoc.id)
      ) {
        setErrorMsg('资产版本已改变。草稿已保留，请先导出核对。');
        return;
      }
      const key = layer + '/' + targetDoc.id;
      const canvasContent =
        display !== initialSavedDisplay.current || (entry?.canvasJson && entry.layer !== layer)
          ? writeFlowDisplay(targetDoc, display, existing?.canvasJson ?? entry?.canvasJson)
          : undefined;
      const putRes = await client.putConfig(
        'flows',
        targetDoc.id,
        content,
        revision.current.get(key) ?? existing?.etag ?? CONFIG_IF_MATCH_ABSENT,
        layer,
        layer === 'workspace' ? config?.activeWorkspaceId : undefined,
      );
      if (!putRes.ok) {
        const details = putRes.error.details as
          | { readonly diagnostics?: readonly ConfigDiagnostic[] }
          | undefined;
        if (details?.diagnostics) setServerDiags(details.diagnostics);
        setErrorMsg(`保存失败：${putRes.error.message}`);
        return;
      }
      revision.current.set(key, putRes.value.etag);
      if (canvasContent !== undefined) {
        const canvas = await client.putConfig(
          'flows',
          targetDoc.id + '.canvas',
          canvasContent,
          revision.current.get(key + '.canvas') ?? existing?.canvasEtag ?? CONFIG_IF_MATCH_ABSENT,
          layer,
          layer === 'workspace' ? config?.activeWorkspaceId : undefined,
        );
        if (!canvas.ok) {
          setErrorMsg('规划模板内容已保存，画布保存失败：' + canvas.error.message + '。请重试保存。');
          return;
        }
        revision.current.set(key + '.canvas', canvas.value.etag);
      }
      initialSavedDisplay.current = display;
      setSaved(true);
      setConfirmClose(false);
      setBaseline(JSON.stringify([targetDoc, layer, display]));
      setServerDiags([]);
      setStatusMsg(`已保存规划模板 ${targetDoc.name}（${layer === 'workspace' ? '工作区' : '全局'}）`);
      await refresh();
      onSaved?.(targetDoc.id, targetDoc);
      if (closeAfter) onClose();
      if (runAfter) {
        onClose();
        onRunFlow?.(targetDoc.id, targetDoc);
      }
    } catch (error) {
      setErrorMsg('保存失败：' + (error instanceof Error ? error.message : '请重试'));
    } finally {
      setSaving(false);
    }
  };

  const toggleGateRejectTarget = (gateId: string, targetTaskId: string, enabled: boolean) => {
    updateDoc((prev) => {
      const exists = prev.edges.some(
        (e) => e.from === gateId && e.to === targetTaskId && e.back?.kind === 'reject',
      );
      if (enabled && !exists) {
        return {
          ...prev,
          edges: [
            ...prev.edges,
            {
              id: nextUniqueEdgeId(prev.edges, `e_reject_${gateId}`),
              from: gateId,
              to: targetTaskId,
              back: { kind: 'reject' },
            },
          ],
        };
      }
      if (!enabled && exists) {
        return {
          ...prev,
          edges: prev.edges.filter(
            (e) => !(e.from === gateId && e.to === targetTaskId && e.back?.kind === 'reject'),
          ),
        };
      }
      return prev;
    });
  };

  const addInputField = () => {
    const key = newInputKey.trim();
    if (!key) return;
    updateDoc((prev) => ({
      ...prev,
      inputSchema: {
        fields: {
          ...(prev.inputSchema?.fields ?? {}),
          [key]: { type: newInputType, required: newInputRequired },
        },
      },
    }));
    setNewInputKey('');
  };

  const removeInputField = (key: string) => {
    updateDoc((prev) => {
      const nextFields = { ...(prev.inputSchema?.fields ?? {}) };
      delete nextFields[key];
      const { inputSchema: _drop, ...rest } = prev;
      return Object.keys(nextFields).length > 0 ? { ...rest, inputSchema: { fields: nextFields } } : rest;
    });
  };

  const inputFieldEntries = Object.entries(doc.inputSchema?.fields ?? {});
  const errorCount = mergedCanvasDiags.filter((d) => d.severity === 'error').length;

  return createPortal(
    <div className="subplan-workspace" data-testid="subplan-workspace">
      <div className="col subplan-content" inert={saving}>
        {/* Header */}
        <header className="row lf-editor-head" style={{ justifyContent: 'space-between' }}>
          <div className="row" style={{ gap: 8, flex: 1, minWidth: 0 }}>
            <button type="button" onClick={closeEditor}>
              返回
            </button>
            <input
              data-testid="lf-editor-name-input"
              className="lf-title-input"
              disabled={jsonMode || readonly}
              value={doc.name}
              placeholder="规划模板名称…"
              onChange={(e) => updateDoc((p) => ({ ...p, name: e.target.value }))}
            />
            <span className="pill accent" title={doc.id}>
              {readonly ? '内置 · 只读' : onSaveLocal ? '本次实例' : layer === 'global' ? '全局' : '工作区'}
            </span>
            <span className="pill" data-testid="lf-save-state" data-dirty={dirty || !saved}>
              {readonly ? '只读' : dirty || !saved ? '未保存' : '已保存'}
            </span>
          </div>

          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <FlowMenu label="模板设置与更多操作">
              {!readonly && !jsonMode && (
                <>
                  <button type="button" disabled={!undo.current.length} onClick={() => restore(false)}>
                    撤销
                  </button>
                  <button type="button" disabled={!redo.current.length} onClick={() => restore(true)}>
                    重做
                  </button>
                </>
              )}
              <a
                className="btn"
                download={doc.id + '.json'}
                href={
                  'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(doc, null, 2))
                }
              >
                导出
              </a>
              {!readonly && allowProposal && (
                <button
                  type="button"
                  data-testid="lf-editor-ai-btn"
                  disabled={jsonMode}
                  onClick={() => setAsk(!ask)}
                >
                  助理编排
                </button>
              )}
              <button
                type="button"
                disabled={jsonMode}
                className={panel && drawerTab === 'meta' ? 'btn-amber-outline' : ''}
                onClick={() => openTab('meta')}
              >
                基本信息
              </button>
              <button type="button" disabled={jsonMode} onClick={() => openRelay()}>
                结束后接力 · {relays.length ? relays.length + ' 棒' : '未开启'}
              </button>
              <button
                type="button"
                disabled={jsonMode}
                className={panel && drawerTab === 'inputs' ? 'btn-amber-outline' : ''}
                onClick={() => openTab('inputs')}
              >
                入参 ({inputFieldEntries.length})
              </button>
              <button
                type="button"
                data-testid="lf-editor-json-toggle"
                className={jsonMode ? 'btn-amber-outline' : ''}
                onClick={() => {
                  if (!jsonMode) {
                    setJsonText(JSON.stringify(doc, null, 2));
                    setJsonParseErr(null);
                    setPanel(false);
                    setJsonMode(true);
                  } else {
                    const parsed = parseFlowDocumentSafe(jsonText);
                    if (parsed) {
                      setDoc(templateDraft(parsed));
                      setJsonParseErr(null);
                      setJsonMode(false);
                    } else {
                      setJsonParseErr('JSON 解析失败，请修正后再切回画布');
                    }
                  }
                }}
              >
                {jsonMode ? '返回画布' : 'JSON 源码'}
              </button>
              <button
                type="button"
                data-testid="lf-editor-validate-btn"
                disabled={validating}
                onClick={() => void handleServerValidate()}
              >
                {validating ? '校验中...' : '校验'}
              </button>
            </FlowMenu>
            <button
              type="button"
              className="btn-amber-solid"
              data-testid="lf-editor-save-btn"
              disabled={readonly || saving || doc.nodes.some((n) => invalidNodes.has(n.id))}
              onClick={() => void handleSave(false)}
            >
              {saving ? '保存中...' : onSaveLocal ? '保存到草稿' : '保存'}
            </button>
            {onRunFlow && (
              <button
                type="button"
                data-testid="lf-editor-save-run-btn"
                disabled={saving || doc.nodes.some((n) => invalidNodes.has(n.id))}
                onClick={() => {
                  if (readonly || (saved && !dirty)) {
                    onClose();
                    onRunFlow(doc.id, doc);
                  } else void handleSave(true);
                }}
              >
                {dirty && !readonly ? '保存并使用模板' : '使用模板'}
              </button>
            )}
          </div>
        </header>

        {ask && (
          <section className="col notice-banner" aria-label="助理修改提案">
            <div className="row">
              <input
                style={{ flex: 1 }}
                placeholder="描述修改要求，发送后创建独立提案会话"
                aria-label="修改要求"
                value={request}
                onChange={(event) => setRequest(event.target.value)}
              />
              <button type="button" disabled={!request.trim() || thinking} onClick={() => void askForDraft()}>
                {thinking ? '生成中…' : '请求提案'}
              </button>
            </div>
            {proposal && (
              <>
                <details>
                  <summary>预览修改 · {proposal.doc.name}</summary>
                  <pre style={{ maxHeight: 180, overflow: 'auto' }}>
                    {JSON.stringify(proposal.doc, null, 2)}
                  </pre>
                </details>
                <div className="row">
                  <button
                    type="button"
                    onClick={() => {
                      if (proposal.basedOn !== JSON.stringify(doc)) {
                        setErrorMsg('草稿已更新，请重新请求提案');
                        return;
                      }
                      updateDoc(() => proposal.doc);
                      setProposal(null);
                      setAsk(false);
                    }}
                  >
                    仅应用到草稿
                  </button>
                  <button type="button" onClick={() => setProposal(null)}>
                    放弃提案
                  </button>
                </div>
              </>
            )}
          </section>
        )}
        {confirmClose && (
          <div role="alert" className="row notice-banner warn">
            有未保存的修改
            <button type="button" onClick={() => void handleSave(false, true)}>
              保存并返回
            </button>
            <button type="button" onClick={() => setConfirmClose(false)}>
              继续编辑
            </button>
            <button type="button" className="danger" onClick={onClose}>
              放弃修改
            </button>
          </div>
        )}
        {/* Diagnostic & Status Strip */}
        {(errorMsg || statusMsg || jsonParseErr || errorCount > 0) && (
          <div className="col" style={{ gap: 4 }}>
            {errorMsg && (
              <div className="notice-banner error" data-testid="lf-editor-error">
                {errorMsg}
              </div>
            )}
            {jsonParseErr && <div className="notice-banner error">{jsonParseErr}</div>}
            {statusMsg && !errorMsg && (
              <div className="notice-banner warn" data-testid="lf-editor-status">
                {statusMsg}
              </div>
            )}
            {errorCount > 0 && (
              <div className="notice-banner error" data-testid="lf-editor-diagnostics">
                <div className="col" style={{ gap: 2 }}>
                  <strong>发现 {errorCount} 项编译/规则错误：</strong>
                  {mergedCanvasDiags
                    .filter((d) => d.severity === 'error')
                    .slice(0, 4)
                    .map((d) => (
                      <span
                        key={`${d.code}-${d.nodeId ?? ''}-${d.edgeId ?? ''}-${d.message}`}
                        className="mono"
                        style={{ fontSize: 11.5 }}
                      >
                        [{d.code}] {d.message}
                      </span>
                    ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Workspace Split: Canvas / JSON + Right Inspector */}
        <div className="lf-editor-body">
          <div className="lf-editor-main">
            {jsonMode ? (
              <div className="col" style={{ height: '100%', gap: 8 }}>
                <span className="muted" style={{ fontSize: 12 }}>
                  编辑规划模板源码，画布布局单独保存
                </span>
                <textarea
                  data-testid="lf-editor-json-textarea"
                  className="mono lf-json-textarea"
                  value={jsonText}
                  onChange={(e) => {
                    setJsonText(e.target.value);
                    const parsed = parseFlowDocumentSafe(e.target.value);
                    if (parsed) {
                      setDoc(templateDraft(parsed));
                      setJsonParseErr(null);
                    } else {
                      setJsonParseErr('JSON 语法未完成或缺少 nodes/edges 数组');
                    }
                  }}
                />
              </div>
            ) : (
              <FlowEditorCanvas
                doc={doc}
                tasks={tasks}
                readonly={readonly}
                onReferences={openReferences}
                onReferenceChange={changeReference}
                onCreateFrom={createFrom}
                agents={agents}
                selected={selectedNodeId}
                display={display}
                onDisplay={(next) => {
                  const { viewport: _view, ...persistent } = next;
                  if (!readonly) setDisplay(persistent);
                  setStatusMsg(null);
                }}
                diagnostics={mergedCanvasDiags}
                onSelect={(id) => {
                  if (id) {
                    setSelectedNodeId(id);
                    if (panel) openTab('node');
                  } else {
                    setSelectedNodeId(null);
                    setPanel(false);
                  }
                }}
                onRelay={() => {
                  if (!relays.length) setRelays([{ prompt: '' }]);
                  openRelay();
                }}
                onEdit={editStep}
                onName={(id, name) =>
                  doc.subPlan
                    ? editItem(id, (n) => ({ ...n, title: name }))
                    : updateNode(id, (n) => ({ ...n, name }))
                }
                onAddPlan={addPlanStep}
                onConnect={handleConnect}
                onDeleteNode={handleDeleteNode}
                onDeleteEdge={handleDeleteEdge}
                onAdd={handleQuickAdd}
                onCopy={copyStep}
                onInsert={insertStep}
              />
            )}
          </div>

          {panel && !jsonMode && (
            <CanvasPanel
              className="lf-detail"
              testId="lf-editor-drawer"
              label={drawerTab === 'meta' ? '基本信息' : drawerTab === 'inputs' ? '入参设置' : '节点详情'}
              onClose={() => setPanel(false)}
            >
              <div className="lf-editor-drawer" inert={readonly}>
                {drawerTab === 'meta' && (
                  <div className="col" style={{ gap: 10 }}>
                    <strong className="section-title">规划模板信息</strong>
                    <label className="col" style={{ gap: 4 }}>
                      <span className="muted">流程标识</span>
                      <input
                        data-testid="lf-meta-id-input"
                        className="mono"
                        disabled={isEditingExisting || readonly}
                        value={doc.id}
                        onChange={(e) => updateDoc((p) => ({ ...p, id: e.target.value.trim() }))}
                      />
                    </label>
                    <label className="col" style={{ gap: 4 }}>
                      <span className="muted">保存层级</span>
                      <select
                        data-testid="lf-meta-layer-select"
                        value={layer}
                        onChange={(e) => setLayer(e.target.value as 'workspace' | 'global')}
                      >
                        <option value="workspace" disabled={!config?.activeWorkspaceId}>
                          工作区 (.ns/flows/){!config?.activeWorkspaceId ? '（未激活工作区）' : ''}
                        </option>
                        <option value="global">全局 (~/.ns/config/flows/)</option>
                      </select>
                    </label>
                    <label className="col" style={{ gap: 4 }}>
                      <span className="muted">一句话描述</span>
                      <textarea
                        rows={3}
                        placeholder="说明这个规划模板的适用场景和交付物…"
                        value={doc.description ?? ''}
                        onChange={(e) => updateDoc((p) => ({ ...p, description: e.target.value }))}
                      />
                    </label>
                    <div className="card-subtle col" style={{ gap: 4, fontSize: 12 }}>
                      <label>
                        <input
                          type="checkbox"
                          checked={relays.length > 0}
                          onChange={(e) => setRelays(e.currentTarget.checked ? [{ prompt: '' }] : [])}
                        />{' '}
                        流程结束后接力
                      </label>
                      {relays.map((value, index) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: Each position is a controlled slot. Instructions may repeat and change on every keystroke.
                        <div key={index} data-relay-index={index} className="col" style={{ gap: 6 }}>
                          {relays.length > 1 && (
                            <div className="row" style={{ justifyContent: 'space-between' }}>
                              <strong>第 {index + 1} 棒</strong>
                              <button
                                type="button"
                                className="btn"
                                onClick={() => setRelays(relays.filter((_, i) => i !== index))}
                              >
                                移除
                              </button>
                            </div>
                          )}
                          <RelayFields
                            value={value}
                            assets={config?.assets ?? []}
                            onChange={(item) =>
                              setRelays(relays.map((prev, i) => (i === index ? item : prev)))
                            }
                          />
                        </div>
                      ))}
                      {relays.length > 0 && (
                        <button
                          type="button"
                          className="btn"
                          onClick={() => setRelays([...relays, { prompt: '' }])}
                        >
                          添加下一棒
                        </button>
                      )}
                      {doc.subPlan ? (
                        <span className="muted">
                          右键画布添加步骤，拖动节点右侧圆点连接下游。汇合与合回可接入多个上游。
                        </span>
                      ) : (
                        <>
                          <strong>规划模板规则提示</strong>
                          <span className="muted">· 支持开始、结束、任务、审批、并行和汇合</span>
                          <span className="muted">· 审批可打回上游任务</span>
                          <span className="muted">· 拖拽节点右侧圆点到目标节点即可连线</span>
                          <span className="muted">
                            · 右键画布空白处可新增节点或整理布局；右键节点/连线可编辑或删除
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                )}

                {drawerTab === 'inputs' && (
                  <div className="col" style={{ gap: 10 }}>
                    {!doc.subPlan && (
                      <details className="draft-advanced">
                        <summary>共享变量和文件</summary>
                        <p className="muted">
                          在条件中使用 vars.变量名，在任务输入中使用 files.文件名。打回后忽略失效轮次的写入。
                        </p>
                        {(['vars', 'files'] as const).map((kind) => {
                          const schema = doc.blackboard ?? { vars: [], files: [] };
                          const title = kind === 'vars' ? '变量' : '文件';
                          return (
                            <div className="col" key={kind}>
                              {schema[kind].map((field) => (
                                <div key={field.name} className="row">
                                  <code>
                                    {kind}.{field.name}
                                  </code>
                                  {'type' in field && (
                                    <small>
                                      {field.type}{' '}
                                      {field.default !== undefined ? JSON.stringify(field.default) : ''}
                                    </small>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateDoc((n) => ({
                                        ...n,
                                        blackboard: {
                                          ...schema,
                                          [kind]: schema[kind].filter((f) => f.name !== field.name),
                                        },
                                      }))
                                    }
                                  >
                                    移除
                                  </button>
                                </div>
                              ))}
                              <button
                                type="button"
                                onClick={() => {
                                  const name = window.prompt(title + '名称')?.trim();
                                  if (!name) return;
                                  if (name.includes('.') || schema[kind].some((f) => f.name === name)) {
                                    setErrorMsg('名称已存在或包含点号');
                                    return;
                                  }
                                  if (kind === 'files') {
                                    updateDoc((n) => ({
                                      ...n,
                                      blackboard: { ...schema, files: [...schema.files, { name }] },
                                    }));
                                    return;
                                  }
                                  const raw = window.prompt('变量初始值，支持数字、布尔值、文本和 JSON');
                                  if (raw === null) return;
                                  let value: unknown;
                                  try {
                                    value = JSON.parse(raw);
                                  } catch {
                                    value = raw;
                                  }
                                  const entry = {
                                    name,
                                    type:
                                      typeof value === 'string'
                                        ? ('string' as const)
                                        : typeof value === 'number'
                                          ? ('number' as const)
                                          : typeof value === 'boolean'
                                            ? ('boolean' as const)
                                            : ('json' as const),
                                    default: value as import('@nan-studio/protocol').JsonValue,
                                  };
                                  updateDoc((n) => ({
                                    ...n,
                                    blackboard: { ...schema, vars: [...schema.vars, entry] },
                                  }));
                                }}
                              >
                                添加共享{title}
                              </button>
                            </div>
                          );
                        })}
                      </details>
                    )}
                    <strong className="section-title">入参定义</strong>
                    <span className="muted" style={{ fontSize: 12 }}>
                      运行规划模板时自动渲染表单，节点提示词里用{' '}
                      <span className="mono">{'{{input.<key>}}'}</span> 引用。
                    </span>
                    <div className="col" style={{ gap: 6 }}>
                      {inputFieldEntries.length === 0 && (
                        <span className="muted" style={{ fontSize: 12 }}>
                          暂无自定义入参（默认始终支持 {'{{input.goal}}'}）
                        </span>
                      )}
                      {inputFieldEntries.map(([key, schema]) => (
                        <div
                          key={key}
                          className="row card-subtle"
                          style={{ justifyContent: 'space-between', padding: '6px 8px' }}
                        >
                          <div className="col" style={{ gap: 2 }}>
                            <span className="mono" style={{ fontWeight: 600 }}>
                              {key}
                            </span>
                            <span className="muted" style={{ fontSize: 11 }}>
                              {schema.type} · {schema.required ? '必填' : '可选'}
                            </span>
                          </div>
                          <button type="button" className="danger" onClick={() => removeInputField(key)}>
                            删除
                          </button>
                        </div>
                      ))}
                    </div>
                    <div className="card-subtle col" style={{ gap: 6 }}>
                      <strong style={{ fontSize: 12 }}>添加入参字段</strong>
                      <input
                        placeholder="字段名，如 targetModule"
                        className="mono"
                        value={newInputKey}
                        onChange={(e) => setNewInputKey(e.target.value)}
                      />
                      <div className="row" style={{ gap: 6 }}>
                        <select
                          value={newInputType}
                          onChange={(e) => setNewInputType(e.target.value as InputFieldSchema['type'])}
                        >
                          <option value="string">string（文本）</option>
                          <option value="number">number（数字）</option>
                          <option value="boolean">boolean（开关）</option>
                          <option value="json">json（对象/数组）</option>
                        </select>
                        <label className="row" style={{ gap: 4 }}>
                          <input
                            type="checkbox"
                            checked={newInputRequired}
                            onChange={(e) => setNewInputRequired(e.target.checked)}
                          />
                          <span>必填</span>
                        </label>
                      </div>
                      <button type="button" onClick={addInputField}>
                        + 添加字段
                      </button>
                    </div>
                  </div>
                )}

                {drawerTab === 'node' && selectedTask && (
                  <DeliveryEditor
                    node={selectedTask}
                    external={externalUsers}
                    all={tasks}
                    nested={!!doc.subPlan}
                    upstream={upstreamTasks}
                    key={selectedTask.id + '-' + focus?.revision}
                    focus={focus?.id === selectedTask.id ? focus : undefined}
                    jump={(id, tab) => openReferences({ id, tab })}
                    change={saveTask}
                  />
                )}
                {drawerTab === 'node' && selectedItem && (
                  <SubPlanFields
                    key={selectedItem.id}
                    item={selectedItem}
                    agents={agents}
                    onDelete={() => handleDeleteNode(selectedItem.id)}
                    change={(fn) => editItem(selectedItem.id, fn)}
                  />
                )}
                {drawerTab === 'node' && !selectedNode && !selectedItem && (
                  <div className="muted" style={{ padding: 12 }}>
                    点击画布中的任意节点进行配置，或点击上方工具栏新增步骤节点。
                  </div>
                )}

                {drawerTab === 'node' && selectedNode && (
                  <div className="col" style={{ gap: 10 }}>
                    <div className="row" style={{ justifyContent: 'space-between' }}>
                      <span className="muted">节点标识 · {selectedNode.id}</span>
                      {selectedNode.kind !== 'start' && selectedNode.kind !== 'end' && (
                        <button
                          type="button"
                          className="danger"
                          data-testid="lf-node-delete-btn"
                          onClick={() => handleDeleteNode(selectedNode.id)}
                        >
                          删除节点
                        </button>
                      )}
                    </div>

                    <label className="col" style={{ gap: 3 }}>
                      <span className="muted">节点名称</span>
                      <input
                        data-testid="lf-node-name-input"
                        value={selectedNode.name}
                        onChange={(e) => updateNode(selectedNode.id, (n) => ({ ...n, name: e.target.value }))}
                      />
                    </label>

                    {selectedNode.kind === 'fork' && (
                      <label>
                        <input
                          type="checkbox"
                          checked={!!selectedNode.failFast}
                          onChange={(e) => {
                            const failFast = e.target.checked;
                            updateNode(selectedNode.id, (n) => ({ ...n, failFast }));
                          }}
                        />{' '}
                        任一路失败时停止其余分支
                      </label>
                    )}
                    {selectedNode.kind === 'branch' && (
                      <>
                        <label className="col">
                          判断方式
                          <select
                            value={selectedNode.decision?.kind ?? 'rule'}
                            onChange={(event) => {
                              const mode = event.target.value;
                              updateNode(selectedNode.id, ({ condition, decision, ...n }) =>
                                mode === 'rule'
                                  ? { ...n, condition: condition ?? 'true' }
                                  : {
                                      ...n,
                                      decision:
                                        mode === 'human'
                                          ? { kind: 'human' }
                                          : {
                                              kind: 'agent',
                                              source:
                                                upstreamTasks
                                                  .filter((t) => t.executor?.kind === 'agent')
                                                  .at(-1)?.id ?? '',
                                            },
                                    },
                              );
                            }}
                          >
                            <option value="rule">规则判断</option>
                            <option
                              value="agent"
                              disabled={!upstreamTasks.some((t) => t.executor?.kind === 'agent')}
                            >
                              智能体判断
                            </option>
                            <option value="human">人工判断</option>
                          </select>
                        </label>
                        {selectedNode.decision?.kind === 'human' ? (
                          <small>运行到这里暂停，由你选择是或否。节点名称就是判断问题。</small>
                        ) : selectedNode.decision?.kind === 'agent' ? (
                          <>
                            <label className="col">
                              由哪个任务判断
                              <select
                                value={selectedNode.decision.source}
                                onChange={(event) => {
                                  const source = event.target.value;
                                  updateNode(selectedNode.id, (n) => ({
                                    ...n,
                                    decision: { kind: 'agent', source },
                                  }));
                                }}
                              >
                                {upstreamTasks
                                  .filter((t) => t.executor?.kind === 'agent')
                                  .map((t) => (
                                    <option key={t.id} value={t.id}>
                                      {t.name}
                                    </option>
                                  ))}
                              </select>
                            </label>
                            <small>
                              把节点名称写成问题。所选智能体会在完成任务时回答是或否并说明依据，结论不明确时转人工。
                            </small>
                          </>
                        ) : (
                          <>
                            {upstreamTasks.length > 0 && (
                              <label className="col">
                                按执行次数判断
                                <select
                                  value={
                                    /^nodes\.(.+)\.attempt >= \d+$/.exec(selectedNode.condition ?? '')?.[1] ??
                                    ''
                                  }
                                  onChange={(event) => {
                                    const from = event.target.value;
                                    updateNode(selectedNode.id, (n) => ({
                                      ...n,
                                      condition: from ? 'nodes.' + from + '.attempt >= 2' : 'true',
                                    }));
                                  }}
                                >
                                  <option value="">自定义条件</option>
                                  {upstreamTasks.map((n) => (
                                    <option key={n.id} value={n.id}>
                                      {n.name}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            )}
                            {/^nodes\..+\.attempt >= \d+$/.test(selectedNode.condition ?? '') && (
                              <label>
                                至少执行几次
                                <input
                                  type="number"
                                  min="1"
                                  value={selectedNode.condition?.split(' >= ')[1]}
                                  onChange={(e) => {
                                    const times = Math.max(1, Math.floor(e.target.valueAsNumber) || 1);
                                    updateNode(selectedNode.id, (n) => ({
                                      ...n,
                                      condition: n.condition!.replace(/\d+$/, String(times)),
                                    }));
                                  }}
                                />
                              </label>
                            )}
                            <label className="col">
                              分流条件
                              <input
                                value={selectedNode.condition ?? ''}
                                onChange={(event) => {
                                  const condition = event.currentTarget.value;
                                  updateNode(selectedNode.id, (n) => ({ ...n, condition }));
                                }}
                              />
                            </label>
                            <small>
                              可使用上游任务的结果和执行次数，例如 nodes.step_1.attempt &gt;=
                              2。返回上游任务时只重跑受影响的路径。
                            </small>
                          </>
                        )}
                        {(['true', 'false', 'limit'] as const).map((exit) => {
                          const edge = doc.edges.find((e) => e.from === selectedNode.id && e.exit === exit);
                          const title =
                            exit === 'true' ? '是 · 前往' : exit === 'false' ? '否 · 前往' : '打回达到上限后';
                          if (
                            exit === 'limit' &&
                            !edge &&
                            !doc.edges.some((e) => e.from === selectedNode.id && e.back)
                          )
                            return null;
                          return (
                            <div key={exit} className="col">
                              <label>
                                {title}
                                <select
                                  value={edge?.to ?? ''}
                                  onChange={(event) => {
                                    const to = event.target.value;
                                    updateDoc((prev) => {
                                      const edges = prev.edges.filter((e) => e !== edge);
                                      if (to)
                                        edges.push({
                                          id: edge?.id ?? nextUniqueEdgeId(edges, 'route'),
                                          from: selectedNode.id,
                                          to,
                                          exit,
                                          ...(upstreamAncestors.has(to)
                                            ? { back: { kind: 'loop', maxLoops: edge?.back?.maxLoops ?? 1 } }
                                            : {}),
                                        });
                                      return { ...prev, edges };
                                    });
                                  }}
                                >
                                  <option value="">{exit === 'limit' ? '停止并报错' : '未连接'}</option>
                                  {doc.nodes
                                    .filter(
                                      (n) =>
                                        n.id !== selectedNode.id &&
                                        n.kind !== 'start' &&
                                        (exit === 'limit'
                                          ? n.kind === 'gate' && !upstreamAncestors.has(n.id)
                                          : !upstreamAncestors.has(n.id) || n.kind === 'task'),
                                    )
                                    .map((n) => (
                                      <option key={n.id} value={n.id}>
                                        {upstreamAncestors.has(n.id)
                                          ? '打回修改 · '
                                          : n.kind === 'end'
                                            ? '结束流程 · '
                                            : n.kind === 'gate'
                                              ? '转人工 · '
                                              : '继续 · '}
                                        {n.name}
                                      </option>
                                    ))}
                                </select>
                              </label>
                              {edge?.back?.kind === 'loop' && (
                                <label>
                                  自动打回上限
                                  <input
                                    type="number"
                                    min="1"
                                    value={edge.back.maxLoops ?? 1}
                                    onChange={(event) => {
                                      const maxLoops = Math.max(
                                        1,
                                        Math.trunc(Number(event.target.value)) || 1,
                                      );
                                      updateDoc((prev) => ({
                                        ...prev,
                                        edges: prev.edges.map((e) =>
                                          e === edge ? { ...e, back: { kind: 'loop', maxLoops } } : e,
                                        ),
                                      }));
                                    }}
                                  />
                                </label>
                              )}
                            </div>
                          );
                        })}
                      </>
                    )}
                    {selectedNode.kind === 'task' && selectedNode.executor?.kind === 'agent' && (
                      <label className="col">
                        推进方式
                        <select
                          value={selectedNode.mode ?? 'auto'}
                          onChange={(event) => {
                            const mode = event.target.value === 'cowork' ? 'cowork' : 'auto';
                            updateNode(selectedNode.id, (n) => ({ ...n, mode }));
                          }}
                        >
                          <option value="auto">任务完成后自动推进</option>
                          <option value="cowork">持续讨论，人工定稿后推进</option>
                        </select>
                      </label>
                    )}
                    {selectedNode.kind === 'task' && (
                      <label className="col">
                        资源锁（多个名称用逗号分隔）
                        <input
                          key={selectedNode.id + '-locks'}
                          defaultValue={selectedNode.locks?.join(', ')}
                          onChange={(event) => {
                            const locks = event.currentTarget.value
                              .split(/[,，]/)
                              .map((s) => s.trim())
                              .filter(Boolean);
                            updateNode(selectedNode.id, (n) => ({ ...n, locks }));
                          }}
                        />
                      </label>
                    )}
                    {selectedNode.kind === 'task' && (
                      <>
                        {selectedNode.executor?.kind === 'agent' && (
                          <>
                            <label className="col" style={{ gap: 3 }}>
                              <span className="muted">执行智能体</span>
                              <select
                                data-testid="lf-node-agent-select"
                                value={selectedNode.executor.agentRef}
                                onChange={(event) => {
                                  const agentRef = asAgentRef(event.target.value);
                                  updateNode(selectedNode.id, (n) => {
                                    if (n.executor?.kind !== 'agent') return n;
                                    const { overrides, ...executor } = n.executor;
                                    const { model: _model, modelConfig: _cfg, ...rest } = overrides ?? {};
                                    return {
                                      ...n,
                                      executor: {
                                        ...executor,
                                        agentRef,
                                        ...(Object.keys(rest).length ? { overrides: rest } : {}),
                                      },
                                    };
                                  });
                                }}
                              >
                                {!agents.some(
                                  (a) =>
                                    selectedNode.executor?.kind === 'agent' &&
                                    (a.id as string) === (selectedNode.executor.agentRef as string),
                                ) && (
                                  <option value={selectedNode.executor.agentRef}>
                                    {selectedNode.executor.agentRef}（未注册/不可用）
                                  </option>
                                )}
                                {agents.map((a) => (
                                  <option key={a.id} value={a.id}>
                                    {a.config?.name ?? a.id} ({a.id} · {a.config?.engine ?? '-'})
                                  </option>
                                ))}
                              </select>
                            </label>

                            <label className="col" style={{ gap: 4 }}>
                              <span className="muted">任务目标</span>
                              <textarea
                                rows={5}
                                data-testid="lf-node-prompt-input"
                                className="mono"
                                value={selectedNode.executor.prompt.template}
                                onChange={(e) =>
                                  updateNode(selectedNode.id, (n) =>
                                    n.executor?.kind === 'agent'
                                      ? {
                                          ...n,
                                          executor: {
                                            ...n.executor,
                                            prompt: { ...n.executor.prompt, template: e.target.value },
                                          },
                                        }
                                      : n,
                                  )
                                }
                              />
                              <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                                {['{{input.goal}}', '{{previous}}'].map((token) => (
                                  <button
                                    key={token}
                                    type="button"
                                    style={{ fontSize: 11, padding: '2px 6px' }}
                                    onClick={() =>
                                      updateNode(selectedNode.id, (n) =>
                                        n.executor?.kind === 'agent'
                                          ? {
                                              ...n,
                                              executor: {
                                                ...n.executor,
                                                prompt: {
                                                  ...n.executor.prompt,
                                                  template: `${n.executor.prompt.template}${n.executor.prompt.template ? '\n' : ''}${token}`,
                                                },
                                              },
                                            }
                                          : n,
                                      )
                                    }
                                  >
                                    + {token}
                                  </button>
                                ))}
                              </div>
                            </label>
                          </>
                        )}
                        <details
                          key={selectedNode.id}
                          className="draft-advanced"
                          open={selectedNode.executor?.kind !== 'agent'}
                        >
                          <summary>高级设置</summary>
                          <div className="col">
                            <label className="col" style={{ gap: 3 }}>
                              <span className="muted">执行器类型</span>
                              <select
                                data-testid="lf-node-executor-kind"
                                value={selectedNode.executor?.kind ?? 'agent'}
                                onChange={(e) => {
                                  const nextKind = e.target.value;
                                  updateNode(selectedNode.id, (n) => ({
                                    ...n,
                                    executor:
                                      nextKind === 'sys_op'
                                        ? { kind: 'sys_op', op: 'git.status', args: {} }
                                        : nextKind === 'simulated'
                                          ? { kind: 'simulated' }
                                          : {
                                              kind: 'agent',
                                              agentRef: asAgentRef(defaultAgentId),
                                              prompt: { template: '请完成任务：\n{{input.goal}}' },
                                            },
                                  }));
                                }}
                              >
                                <option value="agent">智能体</option>
                                <option value="sys_op">系统原子指令</option>
                                <option value="simulated">模拟执行器</option>
                              </select>
                            </label>

                            {selectedNode.executor?.kind === 'agent' && (
                              <>
                                {/* Overrides */}
                                <div className="card-subtle col" style={{ gap: 6 }}>
                                  <span className="muted" style={{ fontSize: 12 }}>
                                    节点模型（留空继承智能体方案）
                                  </span>
                                  <ModelConfigField
                                    key={selectedNode.id + selectedRef}
                                    onInvalidChange={(invalid) =>
                                      setInvalidNodes((prev) => {
                                        if (prev.has(selectedNode.id) === invalid) return prev;
                                        const next = new Set(prev);
                                        if (invalid) next.add(selectedNode.id);
                                        else next.delete(selectedNode.id);
                                        return next;
                                      })
                                    }
                                    testId="node-model-config"
                                    nodeOverride
                                    agentRef={selectedNode.executor.agentRef}
                                    {...(nodeEngine
                                      ? {
                                          engineMeta: nodeEngine,
                                          aliases: config?.settings.engines[nodeEngine.id]?.aliases ?? {},
                                        }
                                      : {})}
                                    value={
                                      selectedNode.executor.overrides?.modelConfig ??
                                      (selectedNode.executor.overrides?.model
                                        ? { model: selectedNode.executor.overrides.model }
                                        : {})
                                    }
                                    onChange={(value) => {
                                      updateNode(selectedNode.id, (n) => {
                                        if (n.executor?.kind !== 'agent') return n;
                                        const {
                                          model: _m,
                                          modelConfig: _cfg,
                                          ...restOv
                                        } = n.executor.overrides ?? {};
                                        const nextOv = { ...restOv, ...modelPayload(value) };
                                        const { overrides: _o, ...restExec } = n.executor;
                                        return {
                                          ...n,
                                          executor:
                                            Object.keys(nextOv).length > 0
                                              ? { ...restExec, overrides: nextOv }
                                              : restExec,
                                        };
                                      });
                                    }}
                                  />
                                  <select
                                    value={selectedNode.executor.overrides?.permission?.mode ?? ''}
                                    onChange={(e) => {
                                      const val = e.target.value as PermissionMode | '';
                                      updateNode(selectedNode.id, (n) => {
                                        if (n.executor?.kind !== 'agent') return n;
                                        const curOv = n.executor.overrides ?? {};
                                        const { permission: _p, ...restOv } = curOv;
                                        const nextOv = val
                                          ? { ...restOv, permission: { mode: val } }
                                          : restOv;
                                        const { overrides: _o, ...restExec } = n.executor;
                                        return {
                                          ...n,
                                          executor:
                                            Object.keys(nextOv).length > 0
                                              ? { ...restExec, overrides: nextOv }
                                              : restExec,
                                        };
                                      });
                                    }}
                                  >
                                    <option value="">权限：沿用智能体默认</option>
                                    <option value="read_only">只读</option>
                                    <option value="auto">全自动</option>
                                    <option value="ask">逐次询问</option>
                                  </select>
                                </div>
                              </>
                            )}

                            {selectedNode.executor?.kind === 'sys_op' && (
                              <label className="col" style={{ gap: 3 }}>
                                <span className="muted">系统指令</span>
                                <select
                                  value={selectedNode.executor.op}
                                  onChange={(e) =>
                                    updateNode(selectedNode.id, (n) =>
                                      n.executor?.kind === 'sys_op'
                                        ? { ...n, executor: { ...n.executor, op: e.target.value } }
                                        : n,
                                    )
                                  }
                                >
                                  {SYS_OPS.map((op) => (
                                    <option key={op.id} value={op.id}>
                                      {op.label}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            )}

                            {/* Session Continuity */}
                            <div className="card-subtle col" style={{ gap: 6 }}>
                              <span className="muted" style={{ fontSize: 12 }}>
                                首次执行
                              </span>
                              <select
                                value={
                                  selectedNode.session?.firstRun &&
                                  typeof selectedNode.session.firstRun === 'object'
                                    ? selectedNode.session.firstRun.continueFrom
                                    : selectedNode.session?.firstRun === 'continue_agent'
                                      ? '@agent'
                                      : ''
                                }
                                onChange={(e) => {
                                  const targetId = e.target.value;
                                  updateNode(selectedNode.id, (n) => {
                                    const { session: _s, ...rest } = n;
                                    if (!targetId) {
                                      return n.session?.onRestart
                                        ? {
                                            ...rest,
                                            session: { firstRun: 'new', onRestart: n.session.onRestart },
                                          }
                                        : rest;
                                    }
                                    return {
                                      ...rest,
                                      session: {
                                        firstRun:
                                          targetId === '@agent'
                                            ? 'continue_agent'
                                            : { continueFrom: asNodeId(targetId) },
                                        onRestart: n.session?.onRestart ?? 'continue',
                                      },
                                    };
                                  });
                                }}
                              >
                                <option value="">新开会话</option>
                                <option value="@agent">续接同一智能体最近的会话</option>
                                {upstreamTasks.map((up) => (
                                  <option key={up.id} value={up.id}>
                                    续接上游：{up.name} ({up.id})
                                  </option>
                                ))}
                              </select>
                              <span className="muted" style={{ fontSize: 12 }}>
                                打回或重试时
                              </span>
                              <select
                                value={selectedNode.session?.onRestart ?? 'continue'}
                                onChange={(e) => {
                                  const mode = e.target.value as 'continue' | 'new';
                                  updateNode(selectedNode.id, (n) => ({
                                    ...n,
                                    session: {
                                      firstRun: n.session?.firstRun ?? 'new',
                                      onRestart: mode,
                                    },
                                  }));
                                }}
                              >
                                <option value="continue">续接原会话</option>
                                <option value="new">新开会话</option>
                              </select>
                            </div>

                            {doc.blackboard && (
                              <details>
                                <summary>声明本节点写入的共享数据</summary>
                                {[
                                  ...doc.blackboard.vars.map((v) => 'vars.' + v.name),
                                  ...doc.blackboard.files.map((f) => 'files.' + f.name),
                                ].map((name) => (
                                  <label className="row" key={name}>
                                    <input
                                      type="checkbox"
                                      checked={!!selectedNode.writes?.some((w) => w.name === name)}
                                      onChange={(event) => {
                                        const enabled = event.target.checked;
                                        updateNode(selectedNode.id, (n) => ({
                                          ...n,
                                          writes: enabled
                                            ? [...(n.writes ?? []), { name }]
                                            : (n.writes ?? []).filter((w) => w.name !== name),
                                        }));
                                      }}
                                    />
                                    {name}
                                  </label>
                                ))}
                              </details>
                            )}
                            <label className="col">
                              执行中断后
                              <select
                                value={selectedNode.onInterrupt ?? 'fail'}
                                onChange={(event) => {
                                  const onInterrupt = event.target.value as 'fail' | 'resume' | 'rerun';
                                  updateNode(selectedNode.id, (n) => ({ ...n, onInterrupt }));
                                }}
                              >
                                <option value="fail">停止并标记失败</option>
                                <option value="resume">续接当前轮</option>
                                <option value="rerun">重新执行</option>
                              </select>
                            </label>
                            {/* Workspace & Delivery */}
                            <div className="card-subtle col" style={{ gap: 6 }}>
                              {workspaces.length > 0 && (
                                <label className="col" style={{ gap: 3 }}>
                                  <span className="muted" style={{ fontSize: 12 }}>
                                    工作区绑定（留空使用激活工作区）
                                  </span>
                                  <select
                                    value={selectedNode.workspace ?? ''}
                                    onChange={(e) => {
                                      const ws = e.target.value;
                                      updateNode(selectedNode.id, (n) => {
                                        const { workspace: _w, ...rest } = n;
                                        return ws ? { ...rest, workspace: ws } : rest;
                                      });
                                    }}
                                  >
                                    <option value="">沿用激活工作区</option>
                                    {workspaces.map((w) => (
                                      <option key={w.id} value={w.id}>
                                        {w.title} ({w.id})
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              )}
                              <label className="row" style={{ gap: 6, cursor: 'pointer', fontSize: 12 }}>
                                <input
                                  type="checkbox"
                                  checked={Boolean(selectedNode.autoMount)}
                                  onChange={(e) =>
                                    updateNode(selectedNode.id, (n) => ({
                                      ...n,
                                      autoMount: e.target.checked,
                                    }))
                                  }
                                />
                                <span>自动挂载 Worktree 隔离目录 (autoMount)</span>
                              </label>
                              <label className="row" style={{ gap: 6, cursor: 'pointer', fontSize: 12 }}>
                                <input
                                  type="checkbox"
                                  checked={Boolean(selectedNode.delivery)}
                                  onChange={(e) =>
                                    updateNode(selectedNode.id, (n) => ({ ...n, delivery: e.target.checked }))
                                  }
                                />
                                <span>标记为交付节点</span>
                              </label>
                            </div>
                          </div>
                        </details>
                      </>
                    )}

                    {selectedNode.kind === 'gate' && (
                      <>
                        <label className="col" style={{ gap: 3 }}>
                          <span className="muted">人工验收形态</span>
                          <select
                            data-testid="lf-gate-form-select"
                            value={selectedNode.gate?.form ?? 'both'}
                            onChange={(e) =>
                              updateNode(selectedNode.id, (n) => ({
                                ...n,
                                gate: { form: e.target.value as 'both' | 'diff' | 'report' | 'plain' },
                              }))
                            }
                          >
                            <option value="both">报告与差异</option>
                            <option value="diff">仅差异</option>
                            <option value="report">仅报告</option>
                            <option value="plain">纯文本确认</option>
                          </select>
                        </label>
                        <div className="card-subtle col" style={{ gap: 6 }}>
                          <span className="muted" style={{ fontSize: 12 }}>
                            允许打回的上游任务
                          </span>
                          {upstreamTasks.length === 0 ? (
                            <span className="muted" style={{ fontSize: 11.5 }}>
                              暂无可打回的上游任务节点
                            </span>
                          ) : (
                            upstreamTasks.map((up) => {
                              const active = doc.edges.some(
                                (e) =>
                                  e.from === selectedNode.id && e.to === up.id && e.back?.kind === 'reject',
                              );
                              return (
                                <label
                                  key={up.id}
                                  className="row"
                                  style={{ gap: 6, cursor: 'pointer', fontSize: 12 }}
                                >
                                  <input
                                    type="checkbox"
                                    checked={active}
                                    onChange={(e) =>
                                      toggleGateRejectTarget(selectedNode.id, up.id, e.target.checked)
                                    }
                                  />
                                  <span>
                                    {up.name} <span className="mono muted">({up.id})</span>
                                  </span>
                                </label>
                              );
                            })
                          )}
                        </div>
                      </>
                    )}

                    {selectedNode.kind === 'fork' && (
                      <label className="row" style={{ gap: 6, cursor: 'pointer', fontSize: 12 }}>
                        <input
                          type="checkbox"
                          checked={Boolean(selectedNode.failFast)}
                          onChange={(e) =>
                            updateNode(selectedNode.id, (n) => ({ ...n, failFast: e.target.checked }))
                          }
                        />
                        <span>任一分支失败时立即中止其他分支</span>
                      </label>
                    )}

                    {selectedNode.kind === 'join' && (
                      <div className="card-subtle muted" style={{ fontSize: 12 }}>
                        汇合收口节点会等待所有入边分支全部完成后自动推进下游，并行子工作树
                        会在汇合时合并回父分支。
                      </div>
                    )}
                  </div>
                )}
              </div>
            </CanvasPanel>
          )}
        </div>
      </div>
    </div>,
    document.querySelector('main.main-area') ?? document.body,
  );
}

function SubPlanFields({
  item,
  change,
  agents,
  onDelete,
}: {
  item: SubPlanItem;
  change: (fn: (n: SubPlanItem) => SubPlanItem) => void;
  agents: readonly AgentCatalogEntry[];
  onDelete: () => void;
}) {
  const { config } = useStudio();
  const relays = flowRelays(item);
  const setRelays = (next: readonly RelaySettings[]) =>
    change(({ relay: _single, relays: _many, ...rest }) => (next.length ? { ...rest, relays: next } : rest));
  return (
    <div className="col">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className="muted">
          {planSteps[item.kind]} · {item.id}
        </span>
        <button type="button" className="danger" onClick={onDelete}>
          删除节点
        </button>
      </div>
      <label className="col">
        节点名称
        <input
          data-testid="lf-node-name-input"
          value={item.title}
          onChange={(e) => change((n) => ({ ...n, title: e.target.value }))}
        />
      </label>
      {item.kind === 'work' && (
        <label className="col">
          执行方式
          <select
            value={item.flowId ?? ''}
            onChange={(e) => {
              const flowId = e.target.value;
              change(({ agentId: _agent, flowId: _flow, ...n }) => (flowId ? { ...n, flowId } : n));
            }}
          >
            <option value="">单步任务</option>
            {item.flowId && !config?.flows.some((f) => f.id === item.flowId) && (
              <option value={item.flowId}>{item.flowId}（不可用）</option>
            )}
            {config?.flows.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name ?? f.id}
              </option>
            ))}
          </select>
        </label>
      )}
      {!item.flowId && (item.kind === 'work' || item.kind === 'run') && (
        <label className="col">
          执行智能体
          <select
            data-testid="lf-node-agent-select"
            value={item.agentId ?? ''}
            onChange={(e) => {
              const agentId = e.target.value;
              change(({ agentId: _agent, ...n }) => (agentId ? { ...n, agentId } : n));
            }}
          >
            <option value="">默认智能体</option>
            {item.agentId && !agents.some((a) => a.id === item.agentId) && (
              <option value={item.agentId}>{item.agentId}（不可用）</option>
            )}
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.config?.name ?? a.id}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="col">
        任务目标
        <textarea
          data-testid="lf-node-prompt-input"
          rows={5}
          value={item.goal ?? ''}
          onChange={(e) => change((n) => ({ ...n, goal: e.target.value }))}
        />
      </label>
      {(item.kind === 'work' || item.kind === 'run') && (
        <>
          <label>
            <input
              type="checkbox"
              checked={!!item.takeInputs}
              onChange={(e) => {
                const takeInputs = e.target.checked;
                change((n) => ({ ...n, takeInputs }));
              }}
            />{' '}
            输入引用 · 规划模板明确绑定的输入
          </label>
          <label>
            <input
              type="checkbox"
              checked={!!item.publishOutput}
              onChange={(e) => {
                const publishOutput = e.target.checked;
                change((n) => ({ ...n, publishOutput }));
              }}
            />{' '}
            将本节点公开交付作为规划模板输出
          </label>
        </>
      )}
      <details className="draft-advanced">
        <summary>高级设置</summary>
        <div className="col">
          {item.kind === 'work' && (
            <label>
              <input
                type="checkbox"
                checked={item.includeGate ?? false}
                onChange={(e) => change((n) => ({ ...n, includeGate: e.target.checked }))}
              />
              包含审批
            </label>
          )}
          {relays.map((relay, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: 每棒是按序号编辑的受控输入，指令可重复。
            <div key={i} className="card-subtle col">
              <div className="row">
                第 {i + 1} 棒
                <button type="button" onClick={() => setRelays(relays.filter((_, j) => i !== j))}>
                  移除
                </button>
              </div>
              <RelayFields
                value={relay}
                assets={config?.assets ?? []}
                onChange={(v) => setRelays(relays.map((prev, j) => (i === j ? v : prev)))}
              />
            </div>
          ))}
          <button type="button" onClick={() => setRelays([...relays, { prompt: '' }])}>
            {relays.length ? '添加下一棒' : '添加接力'}
          </button>
        </div>
      </details>
    </div>
  );
}
