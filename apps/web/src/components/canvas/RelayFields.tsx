import type { RelaySettings, ResolvedAssetItem } from '@nan-studio/protocol';

export function RelayFields({
  value,
  assets,
  onChange,
}: {
  value: RelaySettings;
  assets: readonly ResolvedAssetItem[];
  onChange: (next: RelaySettings) => void;
}) {
  return (
    <div className="col" style={{ gap: 10 }}>
      <label className="col">
        接力指令来源
        <select
          value={value.asset ? 'asset' : 'direct'}
          onChange={(e) => onChange({ ...value, asset: e.target.value === 'asset', prompt: '' })}
        >
          <option value="direct">直接填写</option>
          <option value="asset">提示词资产</option>
        </select>
      </label>
      {value.asset ? (
        <label className="col">
          选择提示词资产
          <select value={value.prompt} onChange={(e) => onChange({ ...value, prompt: e.target.value })}>
            <option value="">请选择</option>
            {assets
              .filter((a) => a.kind === 'prompts' && a.status !== 'invalid')
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.id} · {a.layer === 'workspace' ? '工作区' : a.layer === 'global' ? '全局' : '内置'}
                </option>
              ))}
          </select>
        </label>
      ) : (
        <label className="col">
          接力指令
          <textarea
            rows={4}
            placeholder="根据本轮交付，规划后续工作…"
            value={value.prompt}
            onChange={(e) => onChange({ ...value, prompt: e.target.value })}
          />
        </label>
      )}
      <label>
        <input
          type="checkbox"
          checked={value.includeOutput !== false}
          onChange={(e) => onChange({ ...value, includeOutput: e.target.checked })}
        />{' '}
        输入引用 · 触发节点的本轮交付
      </label>
      <label>
        <input
          type="checkbox"
          checked={!!value.includeMaterials}
          onChange={(e) => onChange({ ...value, includeMaterials: e.target.checked })}
        />{' '}
        输入引用 · 触发节点选定的固定素材
      </label>
      <label className="col">
        执行方式
        <select
          value={value.auto ? 'auto' : 'draft'}
          onChange={(e) => onChange({ ...value, auto: e.target.value === 'auto' })}
        >
          <option value="draft">生成草稿，等待确认</option>
          <option value="auto">在授权范围内自动执行</option>
        </select>
      </label>
    </div>
  );
}
