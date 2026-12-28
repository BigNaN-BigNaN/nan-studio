import { type FlowDocument, flowRelays } from '@nan-studio/protocol';
export function FlowPreview({ doc }: { doc: FlowDocument }) {
  const steps =
    doc.subPlan?.map((s) => s.title) ??
    doc.nodes
      .filter((n) => n.kind !== 'start' && n.kind !== 'end')
      .map((n) => {
        const back = doc.edges.find((e) => e.from === n.id && e.back);
        const incoming = doc.edges
          .filter((e) => e.to === n.id && !e.back)
          .map((e) => doc.nodes.find((p) => p.id === e.from)?.name);
        return (
          (n.kind === 'gate'
            ? '人工审批 · '
            : n.kind === 'fork'
              ? '并行 · '
              : n.kind === 'join'
                ? '汇合 · '
                : '') +
          n.name +
          (incoming.length ? '（接在 ' + incoming.join('、') + ' 后）' : '') +
          (back ? ' · 打回至 ' + doc.nodes.find((p) => p.id === back.to)?.name : '')
        );
      });
  const slots = doc.nodes.flatMap((n) => n.deliverySlots ?? []);
  const required = Object.entries(doc.inputSchema?.fields ?? {})
    .filter(([, v]) => v.required)
    .map(([k]) => k);
  return (
    <div className="col" style={{ gap: 8, overflowWrap: 'anywhere' }}>
      <strong>执行顺序</strong>
      <ol style={{ margin: 0, paddingLeft: 24 }}>
        {steps.map((s, i) => (
          <li
            key={
              doc.subPlan?.[i]?.id ?? doc.nodes.filter((n) => n.kind !== 'start' && n.kind !== 'end')[i]?.id
            }
          >
            {s}
          </li>
        ))}
      </ol>
      <small>
        必填输入 · {required.join('、') || '无'}　预期交付 ·{' '}
        {slots.map((s) => s.name + (s.required === 'always' ? '（必交）' : '')).join('、') || '按任务要求'}
      </small>
      {flowRelays(doc).length > 0 && <strong>整条成功后接力</strong>}
      {flowRelays(doc).map((v, i) => (
        <div className="card-subtle" key={String(i + 1) + v.prompt}>
          第 {i + 1} 棒 · {v.asset ? '提示词资产 · ' : ''}
          {v.prompt}
          <br />
          <strong>{v.auto ? '授权内自动执行，可能增加用量' : '生成草稿，等待确认'}</strong>
        </div>
      ))}
      <small>审批仍需单独处理，查看不会启动任务。</small>
    </div>
  );
}
