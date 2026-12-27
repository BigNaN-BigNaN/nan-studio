import { useEffect, useState } from 'react';

import { useInteraction } from './interaction/InteractionContext.js';

interface Cursor {
  name: string;
  nodes: { id: string; title: string }[];
  position: number;
  events: { type: string; stream: string; seq: number; at: number }[];
}
export function SnapshotBar() {
  const { copyToClipboard } = useInteraction();
  const [node, setNode] = useState('');
  const [cursor, setCursor] = useState<Cursor>();
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState(1);
  const [error, setError] = useState('');
  useEffect(() => {
    fetch('/api/snapshot')
      .then(async (r) => {
        if (!r.ok) return;
        const data: Cursor = await r.json();
        setCursor(data);
        setPosition(data.position);
      })
      .catch(() => setError('无法加载快照'));
  }, []);
  async function seek(index: number) {
    try {
      const res = await fetch('/api/snapshot?position=' + index, { method: 'POST' });
      if (!res.ok) throw Error();
      location.reload();
    } catch {
      setError('回放失败，请刷新后重试');
    }
  }
  const event = cursor?.events[position - 1];
  return (
    <aside
      style={{
        position: 'fixed',
        bottom: 12,
        right: 16,
        zIndex: 9999,
        background: '#162846',
        color: '#fff',
        padding: 10,
        borderRadius: 12,
        maxWidth: '90vw',
        boxShadow: '0 4px 14px #16284633',
      }}
    >
      <button
        type="button"
        style={{ background: 'transparent', color: 'white' }}
        onClick={() => setOpen(!open)}
      >
        冻结副本 · 事件回放 {cursor && cursor.position + ' / ' + cursor.events.length}{' '}
        {open ? '收起' : '展开'}
      </button>
      {open && cursor && (
        <div className="col" style={{ gap: 8, padding: 6, width: 'min(360px,78vw)' }}>
          <small>仅回放执行状态。画布布局、日志和文件保留采集时的版本。回放会影响本副本的全部窗口。</small>
          <input
            type="range"
            aria-label="事件位置"
            min={1}
            max={cursor.events.length}
            value={position}
            onChange={(e) => setPosition(Number(e.target.value))}
          />
          <select
            aria-label="选择事件"
            value={position}
            onChange={(e) => setPosition(Number(e.target.value))}
          >
            {cursor.events.map((e, i) => (
              <option key={e.stream + e.seq} value={i + 1}>
                {i + 1} · {e.type} · {e.stream}
              </option>
            ))}
          </select>
          {event && (
            <small>
              {new Date(event.at).toLocaleString()} · {event.stream} · 第 {event.seq} 条
            </small>
          )}
          <div className="row">
            <button type="button" onClick={() => seek(position)}>
              回放至此
            </button>
            <button type="button" onClick={() => seek(cursor.events.length)}>
              重置到原始快照
            </button>
          </div>
          {cursor.nodes.length > 0 && /^[\w-]+$/.test(cursor.name) && (
            <>
              <small>从当前已回放的节点派生独立草稿，确认后再运行。原有会话和工作目录不会沿用。</small>
              <select value={node} aria-label="选择复现节点" onChange={(e) => setNode(e.target.value)}>
                <option value="">选择工作或单聊</option>
                {cursor.nodes
                  .filter((n) => /^[\w-]+$/.test(n.id))
                  .map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.title.slice(0, 38)}
                    </option>
                  ))}
              </select>
              <button
                type="button"
                disabled={!node || cursor.position !== position}
                onClick={() =>
                  void copyToClipboard(
                    'pnpm repro --fork=' + cursor.name + ' --node=' + node,
                    '已复制，请在本机开发仓库运行',
                  )
                }
              >
                复制派生草稿命令
              </button>
            </>
          )}
        </div>
      )}
      {error}
    </aside>
  );
}
