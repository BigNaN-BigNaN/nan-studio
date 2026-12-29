import type { RelaySettings, ResolvedAssetItem } from '@nan-studio/protocol';
import { InstructionEditor, relayInstruction } from '../../common/InstructionEditor.js';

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
    <div className="col relay-fields" style={{ gap: 12 }}>
      <div>
        <strong>接力指令</strong>
        <InstructionEditor
          testId="relay-instruction"
          assets={assets}
          value={relayInstruction(value)}
          placeholder="根据本轮交付，规划后续工作…"
          onChange={(prompt) => onChange({ ...value, asset: false, prompt })}
        />
      </div>
      <label className="row">
        执行方式
        <select
          value={value.auto ? 'auto' : 'draft'}
          onChange={(e) => onChange({ ...value, auto: e.target.value === 'auto' })}
        >
          <option value="draft">生成草稿，等待确认</option>
          <option value="auto">在授权范围内自动执行</option>
        </select>
      </label>
      {value.auto && <small>仅本棒在已有授权内跳过逐项草稿确认，可能增加用量，仍需单独审批。</small>}
    </div>
  );
}
