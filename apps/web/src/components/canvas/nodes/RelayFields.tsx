import type { RelaySettings, ResolvedAssetItem } from '@nan-studio/protocol';
import { useId } from 'react';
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
  const helpId = useId();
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
      <div className="relay-mode">
        <span>执行方式</span>
        <fieldset aria-label="执行方式">
          {[false, true].map((auto) => (
            <button
              key={String(auto)}
              type="button"
              aria-pressed={Boolean(value.auto) === auto}
              onClick={() => onChange({ ...value, auto })}
            >
              {auto ? '自动执行' : '生成草稿'}
            </button>
          ))}
        </fieldset>
        <span className="relay-mode-help">
          <button type="button" aria-label="执行方式说明" aria-describedby={helpId}>
            ?
          </button>
          <span role="tooltip" id={helpId}>
            生成草稿后等待你确认。自动执行仅在本棒已有授权内跳过草稿确认，可能增加用量，审批仍需单独处理。
          </span>
        </span>
      </div>
    </div>
  );
}
