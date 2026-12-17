import type {
  DiffFileResult,
  DiffSummaryResult,
  FederatedNodeId,
  WorkId,
  WorkState,
} from '@nan-studio/protocol';
import { useState } from 'react';
import { useStudio } from '../studio/StudioContext.js';

export function FederationView() {
  const { client, federation, refresh } = useStudio();
  const [selectedRemote, setSelectedRemote] = useState<{
    readonly nodeId: FederatedNodeId;
    readonly work: WorkState;
  } | null>(null);
  const [diffSummary, setDiffSummary] = useState<DiffSummaryResult | null>(null);
  const [diffFile, setDiffFile] = useState<DiffFileResult | null>(null);
  const [proxyMsg, setProxyMsg] = useState<string | null>(null);

  if (!federation?.enabled) {
    return null;
  }

  const handleSync = async () => {
    await fetch('/api/federation/sync', { method: 'POST' });
    await refresh();
  };

  const handleInspectWork = async (nodeId: FederatedNodeId, workId: WorkId) => {
    setDiffFile(null);
    setDiffSummary(null);
    setProxyMsg(null);
    const wRes = await client.getFederatedWork(nodeId, workId);
    if (!wRes.ok) {
      setProxyMsg(wRes.error.message);
      return;
    }
    setSelectedRemote({ nodeId, work: wRes.value });
    const dRes = await client.getFederatedDiffSummary(nodeId, workId);
    if (dRes.ok) setDiffSummary(dRes.value);
    else setProxyMsg(dRes.error.message);
  };

  const handleLoadRemoteFile = async (filePath: string) => {
    if (!selectedRemote) return;
    const fRes = await client.getFederatedDiffFile(selectedRemote.nodeId, selectedRemote.work.id, filePath);
    if (fRes.ok) setDiffFile(fRes.value);
    else setProxyMsg(fRes.error.message);
  };

  return (
    <div className="col" data-testid="federation-view">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="row">
          <span className="section-title">联邦控制面（后续里程碑）</span>
          <span className="pill accent">角色：{federation.roles}</span>
          {federation.selfNodeId && <span className="pill mono">{federation.selfNodeId}</span>}
        </div>
        <button
          type="button"
          className="primary"
          data-testid="fed-sync-btn"
          onClick={() => void handleSync()}
        >
          立即同步节点
        </button>
      </div>

      <div className="grid-2">
        {/* Member Nodes */}
        <div className="card col" data-testid="fed-members-list">
          <strong>成员节点（{federation.members.length}）</strong>
          {federation.members.map((m) => (
            <div
              key={m.nodeId}
              className="row card"
              style={{ justifyContent: 'space-between', padding: 8 }}
              data-testid={`fed-member-${m.nodeId}`}
            >
              <div>
                <strong>{m.displayName}</strong> <span className="mono muted">({m.nodeId})</span>
                <div className="mono muted" style={{ fontSize: 11 }}>
                  {m.baseUrl} · pos={m.lastGlobalPos}
                </div>
              </div>
              <span
                className={`pill ${m.status === 'online' ? 'green' : m.status === 'degraded' ? 'yellow' : 'red'}`}
                data-testid={`fed-member-status-${m.nodeId}`}
              >
                {m.status}
              </span>
            </div>
          ))}

          <strong style={{ marginTop: 8 }}>联邦工作区（{federation.workspaces.length}）</strong>
          {federation.workspaces.map((w) => (
            <div key={`${w.nodeId}:${w.workspaceId}`} className="mono" style={{ fontSize: 12 }}>
              {w.nodeId} / <strong>{w.workspaceId}</strong> ({w.isolation}) — {w.title}
            </div>
          ))}
        </div>

        {/* Remote Works + Proxied Two-Stage Diff */}
        <div className="card col" data-testid="fed-works-panel">
          <strong>集群工作项（{federation.works.length}）</strong>
          {federation.works.map((fw) => (
            <button
              key={`${fw.nodeId}:${fw.summary.id}`}
              type="button"
              data-testid={`fed-work-btn-${fw.summary.id}`}
              style={{ textAlign: 'left', display: 'flex', justifyContent: 'space-between' }}
              onClick={() => void handleInspectWork(fw.nodeId, fw.summary.id)}
            >
              <span>
                [{fw.nodeId}] {fw.summary.title}
              </span>
              <span className="pill">{fw.summary.status}</span>
            </button>
          ))}

          {proxyMsg && <div className="muted">{proxyMsg}</div>}

          {selectedRemote && (
            <div className="card col" data-testid="fed-remote-diff">
              <strong>
                远端工作项：{selectedRemote.work.title} @ {selectedRemote.nodeId}
              </strong>
              {diffSummary && (
                <div className="col">
                  <div className="muted">远端 Diff 摘要（{diffSummary.files.length} 个文件）</div>
                  {diffSummary.files.map((f) => (
                    <button
                      key={f.path}
                      type="button"
                      data-testid="fed-diff-file-row"
                      style={{ textAlign: 'left', display: 'flex', justifyContent: 'space-between' }}
                      onClick={() => void handleLoadRemoteFile(f.path)}
                    >
                      <span className="mono">{f.path}</span>
                      <span className="muted">
                        +{f.insertions} -{f.deletions}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {diffFile && (
                <div className="diff-patch" data-testid="fed-diff-patch">
                  {diffFile.patch}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
