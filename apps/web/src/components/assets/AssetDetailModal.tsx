import type { AssetExtraFile, AssetKindKey, ConfigLayer, ResolvedAssetItem } from '@nan-studio/protocol';
import {
  CONFIG_IF_MATCH_ABSENT,
  extractPromptPlaceholders,
  formatPromptAsset,
  makePromptSlotRaw,
  validatePromptFormatArgs,
} from '@nan-studio/protocol';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';
import { MarkdownView } from '../conversation/MarkdownView.js';
import {
  ASSET_KIND_LABELS,
  applyMcpForm,
  buildLineDiffRows,
  getAssetDescription,
  getAssetTitle,
  LAYER_LABELS,
  LAYER_SHORT,
  readMcpForm,
  removeAssetImpact,
  serializePromptMarkdown,
  serializeRuleMarkdown,
  serializeSkillMarkdown,
} from './assetFormatters.js';
import {
  PromptAssetPreview,
  PromptCapsuleEditor,
  type PromptCapsuleEditorHandle,
} from './PromptCapsuleEditor.js';
import { RemoveDialog } from './RemoveDialog.js';

function parseManifest(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('须为 JSON 对象');
  return parsed as Record<string, unknown>;
}

export interface AssetDetailModalProps {
  readonly open: boolean;
  readonly asset: ResolvedAssetItem | null; // null = create new
  readonly defaultKind: AssetKindKey;
  readonly initialMode: 'preview' | 'edit';
  readonly assetLayers?: Readonly<Record<ConfigLayer, readonly ResolvedAssetItem[]>>;
  readonly hasActiveWorkspace: boolean;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}

export function AssetDetailModal({
  open,
  asset,
  defaultKind,
  initialMode,
  assetLayers,
  hasActiveWorkspace,
  onClose,
  onSaved,
}: AssetDetailModalProps) {
  const { client, reloadConfig } = useStudio();
  const isNew = asset === null;

  const [mode, setMode] = useState<'preview' | 'edit' | 'diff'>('preview');
  const [kind, setKind] = useState<AssetKindKey>('prompts');
  const [layer, setLayer] = useState<'global' | 'workspace'>('global');
  const [id, setId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [alwaysApply, setAlwaysApply] = useState(true);
  const [globs, setGlobs] = useState('');
  const [content, setContent] = useState('');
  const [extraFiles, setExtraFiles] = useState<AssetExtraFile[]>([]);
  const [removedExtraPaths, setRemovedExtraPaths] = useState<string[]>([]);
  const [activeSkillFile, setActiveSkillFile] = useState('SKILL.md');
  const [newExtraPath, setNewExtraPath] = useState('');
  const [addingExtra, setAddingExtra] = useState(false);

  const [mcpTab, setMcpTab] = useState<'form' | 'json'>('form');
  const [mcpTransport, setMcpTransport] = useState<'stdio' | 'http'>('stdio');
  const [mcpCommand, setMcpCommand] = useState('npx');
  const [mcpArgsText, setMcpArgsText] = useState('');
  const [mcpUrl, setMcpUrl] = useState('');
  const [mcpJsonText, setMcpJsonText] = useState('{}');
  const [mcpBase, setMcpBase] = useState<Readonly<Record<string, unknown>>>({});
  const loadMcpForm = useCallback((manifest: Readonly<Record<string, unknown>>) => {
    const form = readMcpForm(manifest);
    setMcpBase(manifest);
    setMcpTransport(form.transport);
    setMcpCommand(form.command);
    setMcpArgsText(form.argsText);
    setMcpUrl(form.url);
  }, []);
  const mcpFromForm = () =>
    applyMcpForm(mcpBase, {
      transport: mcpTransport,
      command: mcpCommand,
      argsText: mcpArgsText,
      url: mcpUrl,
    });
  /** Versions known to this editor, by layer and file. A file missing here must not exist yet. */
  const etagsRef = useRef(new Map<string, string>());
  const [confirmRemove, setConfirmRemove] = useState(false);

  // Prompt slot & format tester
  const [newSlotName, setNewSlotName] = useState('');
  const [editingSlot, setEditingSlot] = useState<{ index: number; label: string } | null>(null);
  const [testOpen, setTestOpen] = useState(false);
  const [testMode, setTestMode] = useState<'form' | 'list'>('form');
  const [testArgs, setTestArgs] = useState<string[]>([]);
  const [testListText, setTestListText] = useState('[]');
  const [showRaw, setShowRaw] = useState(false);

  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const promptEditorRef = useRef<PromptCapsuleEditorHandle | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrMsg(null);
    setShowRaw(false);
    setEditingSlot(null);
    setTestOpen(false);
    setAddingExtra(false);
    setNewExtraPath('');
    setRemovedExtraPaths([]);
    setActiveSkillFile('SKILL.md');
    setConfirmRemove(false);
    etagsRef.current = new Map();

    if (asset) {
      etagsRef.current.set(`${asset.layer}:`, asset.etag ?? asset.sha256);
      for (const f of asset.extraFiles ?? [])
        etagsRef.current.set(`${asset.layer}:${f.relPath}`, f.etag ?? 'unreadable');
      setKind(asset.kind);
      setMode(initialMode);
      setLayer(
        asset.layer === 'workspace' && hasActiveWorkspace
          ? 'workspace'
          : asset.layer === 'global'
            ? 'global'
            : hasActiveWorkspace
              ? 'workspace'
              : 'global',
      );
      setId(asset.id);
      setTitle(getAssetTitle(asset));
      setDescription(getAssetDescription(asset));
      setAlwaysApply(Boolean(asset.meta?.['alwaysApply']));
      setGlobs(typeof asset.meta?.['globs'] === 'string' ? asset.meta['globs'] : '');
      setContent(asset.content);
      setExtraFiles(asset.extraFiles ? asset.extraFiles.map((f) => ({ ...f })) : []);

      if (asset.kind === 'mcp') {
        const invalid = asset.meta?.['__invalid'] === true;
        const m = invalid ? {} : (asset.meta ?? {});
        loadMcpForm(m);
        setMcpJsonText(asset.rawContent ?? JSON.stringify(m, null, 2));
        // The form cannot show a broken file, and saving it would replace the original text.
        setMcpTab(invalid ? 'json' : 'form');
      }
      if (asset.kind === 'prompts') {
        const slots = extractPromptPlaceholders(asset.content);
        const init = slots.map(() => '');
        setTestArgs(init);
        setTestListText(JSON.stringify(init, null, 2));
      }
    } else {
      setKind(defaultKind);
      setMode('edit');
      setLayer(hasActiveWorkspace ? 'workspace' : 'global');
      setId('');
      setTitle('');
      setDescription('');
      setAlwaysApply(true);
      setGlobs('');
      setExtraFiles([]);
      setMcpTab('form');
      setMcpBase({});
      setMcpTransport('stdio');
      setMcpCommand('npx');
      setMcpArgsText('');
      setMcpUrl('https://');
      setMcpJsonText('{\n  "command": "npx",\n  "args": []\n}');
      const initContent =
        defaultKind === 'prompts' ? '请作为 {{:角色}}，重点关注 {{:关注点}}。\n' : '# 说明\n\n- ...\n';
      setContent(initContent);
      setTestArgs(['', '']);
      setTestListText('["", ""]');
    }
  }, [open, asset, defaultKind, initialMode, hasActiveWorkspace, loadMcpForm]);

  const lowerItem = useMemo(() => {
    if (!asset || !assetLayers) return null;
    if (asset.layer === 'workspace') {
      return (
        assetLayers.global.find((a) => a.kind === asset.kind && a.id === asset.id) ??
        assetLayers.builtin.find((a) => a.kind === asset.kind && a.id === asset.id) ??
        null
      );
    }
    if (asset.layer === 'global') {
      return assetLayers.builtin.find((a) => a.kind === asset.kind && a.id === asset.id) ?? null;
    }
    return null;
  }, [asset, assetLayers]);

  const promptSlots = useMemo(
    () => (kind === 'prompts' ? extractPromptPlaceholders(content) : []),
    [kind, content],
  );

  const testParsed = useMemo<{
    readonly ok: boolean;
    readonly args: string[];
    readonly error?: string;
  }>(() => {
    if (testMode === 'form') {
      return { ok: true, args: promptSlots.map((_, i) => testArgs[i] ?? '') };
    }
    try {
      const arr: unknown = JSON.parse(testListText);
      if (!Array.isArray(arr)) return { ok: false, args: [], error: '必须是 JSON 字符串数组' };
      return { ok: true, args: arr.map((v) => (v === null || v === undefined ? '' : String(v))) };
    } catch (err) {
      return { ok: false, args: [], error: err instanceof Error ? err.message : 'JSON 格式错误' };
    }
  }, [testMode, testArgs, testListText, promptSlots]);

  const testCheck = useMemo(() => {
    if (!testParsed.ok) {
      return { ok: false, expected: promptSlots.length, actual: 0, error: testParsed.error };
    }
    return validatePromptFormatArgs(content, testParsed.args);
  }, [testParsed, content, promptSlots.length]);

  const testOutput = useMemo(() => {
    if (!testCheck.ok || !testParsed.ok) return '';
    try {
      return formatPromptAsset(content, testParsed.args);
    } catch {
      return '';
    }
  }, [testCheck.ok, testParsed, content]);

  if (!open) return null;

  const handleSave = async () => {
    const cleanId = id.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(cleanId)) {
      setErrMsg('资产 ID 须匹配 ^[a-z0-9][a-z0-9_-]{0,63}$');
      return;
    }
    if (!title.trim() && kind !== 'mcp') {
      setErrMsg('请填写资产标题。');
      return;
    }
    const copying = asset !== null && asset.layer !== layer;
    const uncopied = copying ? extraFiles.filter((f) => f.skipped) : [];
    if (kind === 'skills' && uncopied.length) {
      setErrMsg(
        `以下附件超过 128 KB 或无法读取，不能复制到「${LAYER_SHORT[layer]}」：${uncopied.map((f) => f.relPath).join('、')}。请直接复制技能目录。`,
      );
      return;
    }
    const etags = etagsRef.current;
    const put = async (file: string, text: string, encoding?: 'base64') => {
      const key = `${layer}:${file}`;
      const res = await client.putConfig(
        'assets',
        file ? `${kind}/${cleanId}/${file}` : `${kind}/${cleanId}`,
        text,
        etags.get(key) ?? CONFIG_IF_MATCH_ABSENT,
        layer,
        undefined,
        encoding,
      );
      if (res.ok) etags.set(key, res.value.etag);
      return res;
    };
    setBusy(true);
    setErrMsg(null);
    try {
      let bodyText = '';
      if (kind === 'rules') {
        bodyText = serializeRuleMarkdown({ name: title, description, alwaysApply, globs, content });
      } else if (kind === 'prompts') {
        bodyText = serializePromptMarkdown({ name: title, description, content });
      } else if (kind === 'skills') {
        bodyText = serializeSkillMarkdown({ id: cleanId, name: title || cleanId, description, content });
      } else {
        if (mcpTab === 'json') {
          try {
            bodyText = `${JSON.stringify(parseManifest(mcpJsonText), null, 2)}\n`;
          } catch (err) {
            setErrMsg(`MCP JSON 格式错误：${err instanceof Error ? err.message : String(err)}`);
            return;
          }
        } else {
          bodyText = `${JSON.stringify(mcpFromForm(), null, 2)}\n`;
        }
      }

      const isFirstWrite = !etags.has(`${layer}:`);
      const putRes = await put('', bodyText);
      if (!putRes.ok && putRes.error.code === 'CONFIG_CONFLICT') {
        setErrMsg(
          isFirstWrite
            ? `「${LAYER_SHORT[layer]}」已有同名资产 ${cleanId}，未覆盖。请换一个 ID，或打开已有资产编辑。`
            : '该资产已被其他人修改，未覆盖。请复制需要保留的内容，重新打开后再编辑。',
        );
        return;
      }
      if (!putRes.ok) {
        setErrMsg(`保存失败（${putRes.error.code}）：${putRes.error.message}`);
        return;
      }

      if (kind === 'skills') {
        for (const extra of extraFiles) {
          const original = asset?.extraFiles?.find((f) => f.relPath === extra.relPath);
          if (!copying && original && original.content === extra.content) continue;
          const extraRes = await put(extra.relPath, extra.content, extra.encoding);
          if (!extraRes.ok) {
            setErrMsg(`附属文件 ${extra.relPath} 保存失败：${extraRes.error.message}`);
            return;
          }
        }
        for (const delRel of removedExtraPaths) {
          const key = `${layer}:${delRel}`;
          const etag = etags.get(key);
          if (!etag || extraFiles.some((f) => f.relPath === delRel)) continue;
          const delRes = await client.deleteConfig('assets', `skills/${cleanId}/${delRel}`, etag, layer);
          if (!delRes.ok) {
            setErrMsg(`附属文件 ${delRel} 删除失败：${delRes.error.message}`);
            return;
          }
          etags.delete(key);
        }
      }

      await reloadConfig();
      onSaved();
    } finally {
      setBusy(false);
    }
  };

  const handleResetOverride = async () => {
    if (!asset || asset.layer === 'builtin') return;
    setBusy(true);
    setErrMsg(null);
    try {
      const res = await client.deleteConfig(
        'assets',
        `${asset.kind}/${asset.id}`,
        asset.etag ?? asset.sha256,
        asset.layer,
      );
      if (!res.ok) {
        setErrMsg(`删除失败（${res.error.code}）：${res.error.message}`);
        return;
      }
      await reloadConfig();
      onSaved();
    } finally {
      setBusy(false);
    }
  };

  const activeExtra = extraFiles.find((f) => f.relPath === activeSkillFile);
  const extraNotice =
    activeExtra?.skipped === 'too_large'
      ? '文件超过 128 KB，不在此处显示。保存技能不会改动它。'
      : activeExtra?.skipped
        ? '文件无法读取。保存技能不会改动它。'
        : activeExtra?.encoding
          ? '二进制文件，不能在此编辑。保存技能不会改动它。'
          : undefined;

  return (
    <div className="modal-backdrop" data-testid="asset-detail-modal" role="dialog" aria-modal="true">
      <button
        type="button"
        className="modal-scrim-btn"
        aria-label="关闭弹窗"
        disabled={busy}
        onClick={onClose}
      />
      <div className="modal-dialog">
        <div className="modal-header">
          <div className="modal-title-group">
            <span className={`nan-kind-badge kind-${kind}`}>{kind.toUpperCase()}</span>
            <strong className="section-title" style={{ fontSize: 15 }}>
              {isNew ? '新建资产' : getAssetTitle(asset)}
            </strong>
            {id && <span className="pill mono">{id}</span>}
            {asset && <span className="pill">{LAYER_LABELS[asset.layer]}</span>}
          </div>
          <div className="row">
            {!isNew && (
              <div className="nan-seg">
                <button
                  type="button"
                  className={`nan-seg-btn ${mode === 'preview' ? 'active' : ''}`}
                  onClick={() => setMode('preview')}
                >
                  预览
                </button>
                <button
                  type="button"
                  className={`nan-seg-btn ${mode === 'edit' ? 'active' : ''}`}
                  onClick={() => setMode('edit')}
                >
                  {asset.layer === 'builtin' ? '派生编辑' : '编辑'}
                </button>
                {lowerItem && (
                  <button
                    type="button"
                    data-testid="asset-diff-tab-btn"
                    className={`nan-seg-btn ${mode === 'diff' ? 'active' : ''}`}
                    onClick={() => setMode('diff')}
                  >
                    对比下层 Diff
                  </button>
                )}
              </div>
            )}
            <button type="button" disabled={busy} onClick={onClose}>
              ×
            </button>
          </div>
        </div>

        <div className="modal-body">
          {mode === 'diff' && asset && lowerItem && (
            <div className="col" style={{ gap: 10 }}>
              <div className="notice-banner">
                <span>
                  对比：<strong>{LAYER_LABELS[asset.layer]}</strong>（当前） vs{' '}
                  <strong>{LAYER_LABELS[lowerItem.layer]}</strong>（被遮蔽下层）
                </span>
                <button
                  type="button"
                  className="danger"
                  disabled={busy}
                  onClick={() => setConfirmRemove(true)}
                >
                  删除本层覆写并恢复下层
                </button>
              </div>
              <div className="nan-diff-block">
                <div className="nan-diff-head">
                  <span>
                    {asset.kind}/{asset.id}
                  </span>
                  <span className="muted">
                    {LAYER_SHORT[lowerItem.layer]} → {LAYER_SHORT[asset.layer]}
                  </span>
                </div>
                <div className="nan-diff-lines">
                  {buildLineDiffRows(
                    lowerItem.rawContent ?? lowerItem.content,
                    asset.rawContent ?? asset.content,
                  ).map((row) => (
                    <div key={row.key} className={`nan-diff-line ${row.kind}`}>
                      {row.kind === 'add'
                        ? `+ ${row.text}`
                        : row.kind === 'del'
                          ? `- ${row.text}`
                          : `  ${row.text}`}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {mode === 'preview' && asset && (
            <div className="col" style={{ gap: 10 }}>
              {asset.layer === 'builtin' && (
                <div className="notice-banner warn">
                  <span>内置资产为只读，派生覆盖后可按工作区或全局定制。</span>
                  <div className="row">
                    <button
                      type="button"
                      className="btn-amber-outline"
                      disabled={!hasActiveWorkspace}
                      onClick={() => {
                        setLayer('workspace');
                        setMode('edit');
                      }}
                    >
                      派生到工作区 .ns
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setLayer('global');
                        setMode('edit');
                      }}
                    >
                      派生到全局
                    </button>
                  </div>
                </div>
              )}

              {kind === 'prompts' ? (
                <div className="col" style={{ gap: 8 }}>
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <div className="row">
                      <span className="pill accent">
                        {promptSlots.length > 0 ? `${promptSlots.length} 个占位符槽位` : '无占位符'}
                      </span>
                      <span className="pill">仅动态引用注入 · 不落盘 CLI</span>
                    </div>
                    <button
                      type="button"
                      data-testid="prompt-test-format-toggle"
                      className={testOpen ? 'btn-amber-outline' : ''}
                      onClick={() => setTestOpen((p) => !p)}
                    >
                      {testOpen ? '收起 Format 测试' : '⚡ 测试 Format 展开'}
                    </button>
                  </div>
                  <PromptAssetPreview content={content} />
                  {testOpen && (
                    <div className="card-subtle col" style={{ gap: 8 }} data-testid="prompt-format-tester">
                      <div className="row" style={{ justifyContent: 'space-between' }}>
                        <div className="row">
                          <strong>Format 展开测试</strong>
                          <span className={`pill ${testCheck.ok ? 'green' : 'red'}`}>
                            {testCheck.ok
                              ? `已对齐 ${testCheck.actual}/${testCheck.expected}`
                              : testCheck.error}
                          </span>
                        </div>
                        {promptSlots.length > 0 && (
                          <div className="nan-seg">
                            <button
                              type="button"
                              className={`nan-seg-btn ${testMode === 'form' ? 'active' : ''}`}
                              onClick={() => setTestMode('form')}
                            >
                              逐项填写
                            </button>
                            <button
                              type="button"
                              className={`nan-seg-btn ${testMode === 'list' ? 'active' : ''}`}
                              onClick={() => {
                                setTestListText(JSON.stringify(testArgs, null, 2));
                                setTestMode('list');
                              }}
                            >
                              JSON 列表
                            </button>
                          </div>
                        )}
                      </div>
                      {promptSlots.length > 0 &&
                        (testMode === 'form' ? (
                          <div className="nan-prompt-args-grid">
                            {promptSlots.map((slot) => (
                              <label key={slot.index} className="nan-prompt-arg-row">
                                <span className="row" style={{ gap: 6 }}>
                                  <span className="pill accent">#{slot.index + 1}</span>
                                  <span>{slot.label || '空槽'}</span>
                                </span>
                                <input
                                  value={testArgs[slot.index] ?? ''}
                                  onChange={(e) => {
                                    const next = [...testArgs];
                                    next[slot.index] = e.target.value;
                                    setTestArgs(next);
                                    setTestListText(JSON.stringify(next, null, 2));
                                  }}
                                />
                              </label>
                            ))}
                          </div>
                        ) : (
                          <textarea
                            rows={3}
                            className="mono"
                            value={testListText}
                            onChange={(e) => setTestListText(e.target.value)}
                          />
                        ))}
                      <pre className="asset-pre">{testCheck.ok ? testOutput : '参数未对齐'}</pre>
                    </div>
                  )}
                </div>
              ) : kind === 'skills' ? (
                <div className="nan-skill-split">
                  <div className="nan-skill-tree">
                    <span className="muted">skills/{asset.id}/</span>
                    <button
                      type="button"
                      className={`nan-skill-file-btn ${activeSkillFile === 'SKILL.md' ? 'active' : ''}`}
                      onClick={() => setActiveSkillFile('SKILL.md')}
                    >
                      SKILL.md
                    </button>
                    {extraFiles.map((f) => (
                      <button
                        key={f.relPath}
                        type="button"
                        className={`nan-skill-file-btn ${activeSkillFile === f.relPath ? 'active' : ''}`}
                        onClick={() => setActiveSkillFile(f.relPath)}
                      >
                        {f.relPath}
                      </button>
                    ))}
                  </div>
                  <div>
                    {activeSkillFile === 'SKILL.md' ? (
                      <div className="asset-md-box">
                        <MarkdownView text={content} />
                      </div>
                    ) : (
                      <pre className="asset-pre">{extraNotice ?? activeExtra?.content ?? ''}</pre>
                    )}
                  </div>
                </div>
              ) : kind === 'mcp' ? (
                <div className="col" style={{ gap: 8 }}>
                  <div className="notice-banner">
                    <span>传输：{mcpTransport === 'http' ? 'HTTP / SSE' : 'Stdio 命令'}</span>
                    <span className="muted mono">{['密钥请使用 $', '{env:VAR_NAME}'].join('')}</span>
                  </div>
                  <pre className="asset-pre">{asset.rawContent ?? asset.content}</pre>
                </div>
              ) : (
                <div className="col" style={{ gap: 8 }}>
                  <div className="row">
                    <span className={`pill ${alwaysApply ? 'accent' : ''}`}>
                      {alwaysApply ? '全局生效 (alwaysApply)' : '按路径匹配'}
                    </span>
                    {globs && <span className="pill mono">globs: {globs}</span>}
                  </div>
                  <div className="asset-md-box">
                    <MarkdownView text={content} />
                  </div>
                </div>
              )}
            </div>
          )}

          {mode === 'edit' && (
            <div className="col" style={{ gap: 10 }}>
              {isNew && (
                <div className="nan-seg">
                  {(['prompts', 'rules', 'skills', 'mcp'] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      data-testid={`asset-new-kind-${k}`}
                      className={`nan-seg-btn ${kind === k ? 'active' : ''}`}
                      onClick={() => {
                        setKind(k);
                        if (k === 'prompts') {
                          setContent('请作为 {{:角色}}，重点关注 {{:关注点}}。\n');
                        } else if (k === 'rules' || k === 'skills') {
                          setContent('# 说明\n\n- ...\n');
                        }
                      }}
                    >
                      {ASSET_KIND_LABELS[k]}
                    </button>
                  ))}
                </div>
              )}

              <div className="grid-2" style={{ gap: 10 }}>
                <label className="col" style={{ gap: 4 }}>
                  <span className="muted">资产 ID（文件名）</span>
                  <input
                    className="mono"
                    data-testid="asset-edit-id-input"
                    disabled={!isNew}
                    placeholder="例如 pr-review-template"
                    value={id}
                    onChange={(e) => setId(e.target.value)}
                  />
                </label>
                <label className="col" style={{ gap: 4 }}>
                  <span className="muted">保存配置层</span>
                  <select
                    data-testid="asset-edit-layer-select"
                    value={layer}
                    onChange={(e) => setLayer(e.target.value as 'global' | 'workspace')}
                  >
                    <option value="workspace" disabled={!hasActiveWorkspace}>
                      当前工作区层 (.ns/assets)
                    </option>
                    <option value="global">全局用户层 (config/assets)</option>
                  </select>
                </label>
                <label className="col" style={{ gap: 4 }}>
                  <span className="muted">显示标题</span>
                  <input
                    data-testid="asset-edit-title-input"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </label>
                <label className="col" style={{ gap: 4 }}>
                  <span className="muted">简要说明</span>
                  <input value={description} onChange={(e) => setDescription(e.target.value)} />
                </label>
              </div>

              {kind === 'prompts' && (
                <div className="col" style={{ gap: 6 }}>
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <span className="muted">
                      Prompt 正文（使用 {'{{}}'} 或 {'{{:槽位名}}'} 预留占位符；点击胶囊重命名）
                    </span>
                    <button type="button" onClick={() => setShowRaw((p) => !p)}>
                      {showRaw ? '隐藏原文' : '查看原文'}
                    </button>
                  </div>
                  <div className="nan-capsule-toolbar">
                    <div className="row" style={{ gap: 6 }}>
                      <button
                        type="button"
                        onClick={() => promptEditorRef.current?.insertToken(makePromptSlotRaw())}
                      >
                        + 空槽 {'{{}}'}
                      </button>
                      <input
                        style={{ width: 140 }}
                        placeholder="槽位名（如 角色）"
                        value={newSlotName}
                        onChange={(e) => setNewSlotName(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn-amber-outline"
                        data-testid="prompt-insert-slot-btn"
                        onClick={() => {
                          promptEditorRef.current?.insertToken(makePromptSlotRaw(newSlotName));
                          setNewSlotName('');
                        }}
                      >
                        + 插入命名槽位
                      </button>
                    </div>
                  </div>
                  <PromptCapsuleEditor
                    ref={promptEditorRef}
                    testId="prompt-capsule-editor"
                    mode="prompt_asset"
                    value={content}
                    onChange={setContent}
                    onClickPlaceholder={(payload) =>
                      setEditingSlot({ index: payload.index, label: payload.label })
                    }
                  />
                  {editingSlot && (
                    <div className="nan-slot-rename-bar">
                      <span className="pill accent">重命名占位符 #{editingSlot.index + 1}</span>
                      <input
                        style={{ flex: 1 }}
                        value={editingSlot.label}
                        placeholder="留空则为匿名空槽"
                        onChange={(e) =>
                          setEditingSlot((prev) => (prev ? { ...prev, label: e.target.value } : null))
                        }
                      />
                      <button
                        type="button"
                        className="btn-amber-solid"
                        onClick={() => {
                          const slots = extractPromptPlaceholders(content);
                          const target = slots[editingSlot.index];
                          if (target) {
                            const rep = makePromptSlotRaw(editingSlot.label);
                            setContent(`${content.slice(0, target.start)}${rep}${content.slice(target.end)}`);
                          }
                          setEditingSlot(null);
                        }}
                      >
                        确定
                      </button>
                      <button type="button" onClick={() => setEditingSlot(null)}>
                        取消
                      </button>
                    </div>
                  )}
                  {showRaw && <pre className="asset-pre">{content}</pre>}
                </div>
              )}

              {kind === 'rules' && (
                <div className="col" style={{ gap: 8 }}>
                  <div className="grid-2" style={{ gap: 8 }}>
                    <label className="row" style={{ cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={alwaysApply}
                        onChange={(e) => setAlwaysApply(e.target.checked)}
                      />
                      <span>全局生效（alwaysApply）</span>
                    </label>
                    <label className="col" style={{ gap: 4 }}>
                      <span className="muted">{'Globs（如 packages/**/*.ts）'}</span>
                      <input className="mono" value={globs} onChange={(e) => setGlobs(e.target.value)} />
                    </label>
                  </div>
                  <textarea
                    rows={8}
                    className="mono"
                    value={content}
                    onChange={(e) => setContent(e.target.value)}
                  />
                </div>
              )}

              {kind === 'skills' && (
                <div className="nan-skill-split">
                  <div className="nan-skill-tree">
                    <button
                      type="button"
                      className={`nan-skill-file-btn ${activeSkillFile === 'SKILL.md' ? 'active' : ''}`}
                      onClick={() => setActiveSkillFile('SKILL.md')}
                    >
                      SKILL.md
                    </button>
                    {extraFiles.map((f) => (
                      <div key={f.relPath} className="row" style={{ gap: 4 }}>
                        <button
                          type="button"
                          style={{ flex: 1 }}
                          className={`nan-skill-file-btn ${activeSkillFile === f.relPath ? 'active' : ''}`}
                          onClick={() => setActiveSkillFile(f.relPath)}
                        >
                          {f.relPath}
                        </button>
                        <button
                          type="button"
                          title="删除附属文件"
                          onClick={() => {
                            setExtraFiles((prev) => prev.filter((x) => x.relPath !== f.relPath));
                            setRemovedExtraPaths((prev) => [...prev, f.relPath]);
                            if (activeSkillFile === f.relPath) setActiveSkillFile('SKILL.md');
                          }}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                    {addingExtra ? (
                      <div className="col" style={{ gap: 4, marginTop: 6 }}>
                        <input
                          className="mono"
                          placeholder="scripts/check.mjs"
                          value={newExtraPath}
                          onChange={(e) => setNewExtraPath(e.target.value)}
                        />
                        <div className="row">
                          <button
                            type="button"
                            onClick={() => {
                              const clean = newExtraPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
                              if (!clean || clean.includes('..') || clean.toLowerCase() === 'skill.md') {
                                setErrMsg('请输入合法的相对路径，如 scripts/check.mjs');
                                return;
                              }
                              if (!extraFiles.some((f) => f.relPath === clean)) {
                                setExtraFiles((prev) => [...prev, { relPath: clean, content: '' }]);
                              }
                              setActiveSkillFile(clean);
                              setNewExtraPath('');
                              setAddingExtra(false);
                            }}
                          >
                            添加
                          </button>
                          <button type="button" onClick={() => setAddingExtra(false)}>
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button type="button" style={{ marginTop: 6 }} onClick={() => setAddingExtra(true)}>
                        + 附属文件
                      </button>
                    )}
                  </div>
                  <textarea
                    rows={10}
                    className="mono"
                    readOnly={extraNotice !== undefined}
                    value={
                      activeSkillFile === 'SKILL.md' ? content : (extraNotice ?? activeExtra?.content ?? '')
                    }
                    onChange={(e) => {
                      const v = e.target.value;
                      if (activeSkillFile === 'SKILL.md') {
                        setContent(v);
                      } else {
                        setExtraFiles((prev) =>
                          prev.map((f) => (f.relPath === activeSkillFile ? { ...f, content: v } : f)),
                        );
                      }
                    }}
                  />
                </div>
              )}

              {kind === 'mcp' && (
                <div className="col" style={{ gap: 8 }}>
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <div className="nan-seg">
                      <button
                        type="button"
                        className={`nan-seg-btn ${mcpTab === 'form' ? 'active' : ''}`}
                        onClick={() => {
                          if (mcpTab === 'form') return;
                          try {
                            loadMcpForm(parseManifest(mcpJsonText));
                            setErrMsg(null);
                            setMcpTab('form');
                          } catch (err) {
                            setErrMsg(
                              `MCP JSON 格式错误：${err instanceof Error ? err.message : String(err)}`,
                            );
                          }
                        }}
                      >
                        表单模式
                      </button>
                      <button
                        type="button"
                        className={`nan-seg-btn ${mcpTab === 'json' ? 'active' : ''}`}
                        onClick={() => {
                          if (mcpTab === 'json') return;
                          setMcpJsonText(JSON.stringify(mcpFromForm(), null, 2));
                          setMcpTab('json');
                        }}
                      >
                        JSON 模式
                      </button>
                    </div>
                    <span className="muted mono">{['密钥请写 $', '{env:VAR}'].join('')}</span>
                  </div>
                  {mcpTab === 'form' ? (
                    <div className="grid-2" style={{ gap: 8 }}>
                      <label className="col" style={{ gap: 4 }}>
                        <span className="muted">传输类型</span>
                        <select
                          value={mcpTransport}
                          onChange={(e) => setMcpTransport(e.target.value as 'stdio' | 'http')}
                        >
                          <option value="stdio">Stdio（本地子进程）</option>
                          <option value="http">HTTP / SSE</option>
                        </select>
                      </label>
                      {mcpTransport === 'stdio' ? (
                        <>
                          <label className="col" style={{ gap: 4 }}>
                            <span className="muted">Command</span>
                            <input
                              className="mono"
                              value={mcpCommand}
                              onChange={(e) => setMcpCommand(e.target.value)}
                            />
                          </label>
                          <label className="col" style={{ gap: 4, gridColumn: 'span 2' }}>
                            <span className="muted">Args（每行一个参数）</span>
                            <textarea
                              rows={3}
                              className="mono"
                              value={mcpArgsText}
                              onChange={(e) => setMcpArgsText(e.target.value)}
                            />
                          </label>
                        </>
                      ) : (
                        <label className="col" style={{ gap: 4 }}>
                          <span className="muted">URL</span>
                          <input
                            className="mono"
                            value={mcpUrl}
                            onChange={(e) => setMcpUrl(e.target.value)}
                          />
                        </label>
                      )}
                    </div>
                  ) : (
                    <textarea
                      rows={8}
                      className="mono"
                      value={mcpJsonText}
                      onChange={(e) => setMcpJsonText(e.target.value)}
                    />
                  )}
                </div>
              )}
            </div>
          )}

          {errMsg && <div className="notice-banner error">{errMsg}</div>}
        </div>

        {confirmRemove && asset && (
          <RemoveDialog
            title={`${lowerItem ? '恢复' : '删除'}「${getAssetTitle(asset)}」？`}
            confirmLabel={lowerItem ? '确认恢复' : '确认删除'}
            confirmTestId="asset-confirm-remove"
            busy={busy}
            onCancel={() => setConfirmRemove(false)}
            onConfirm={() => {
              setConfirmRemove(false);
              void handleResetOverride();
            }}
          >
            {removeAssetImpact(asset, lowerItem?.layer)}
          </RemoveDialog>
        )}
        <div className="modal-footer">
          <span className="muted">
            {asset?.layer && asset.layer !== 'builtin' && lowerItem
              ? '当前覆盖了下层资产，可随时恢复默认'
              : '独立文件存储，直接受 ConfigWatcher 热更新'}
          </span>
          <div className="row">
            {asset && asset.layer !== 'builtin' && (
              <button type="button" className="danger" disabled={busy} onClick={() => setConfirmRemove(true)}>
                {lowerItem ? '恢复默认' : '删除'}
              </button>
            )}
            <button type="button" disabled={busy} onClick={onClose}>
              关闭
            </button>
            {mode === 'edit' && (
              <button
                type="button"
                className="btn-amber-solid"
                data-testid="asset-edit-save-btn"
                disabled={busy}
                onClick={() => void handleSave()}
              >
                {busy ? '保存中…' : `保存到「${LAYER_SHORT[layer]}」`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
