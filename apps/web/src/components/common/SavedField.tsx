import { type InputHTMLAttributes, useId, useState } from 'react';

export interface SavedFieldProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'defaultValue' | 'onChange' | 'onBlur'> {
  readonly label?: string;
  readonly value: string;
  /** Resolves to false when saving failed. The entered text then stays in the field. */
  readonly onSave: (value: string) => Promise<boolean>;
}

/** An input that is written only on request: Enter or 保存 saves, Escape or 取消 restores. */
export function SavedField({ label, value, onSave, ...input }: SavedFieldProps) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const changed = draft !== null && draft !== value;
  const save = async () => {
    if (!changed || saving) return;
    setSaving(true);
    try {
      if (await onSave(draft)) setDraft(null);
    } finally {
      setSaving(false);
    }
  };
  const field = (
    <span className="row" style={{ gap: 4 }}>
      <input
        id={id}
        {...input}
        value={draft ?? value}
        disabled={saving}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') void save();
          if (e.key === 'Escape' && changed) {
            e.stopPropagation();
            setDraft(null);
          }
        }}
      />
      {changed && (
        <>
          <button type="button" disabled={saving} onClick={() => void save()}>
            {saving ? '保存中…' : '保存'}
          </button>
          <button type="button" disabled={saving} onClick={() => setDraft(null)}>
            取消
          </button>
        </>
      )}
    </span>
  );
  if (!label) return field;
  return (
    <div className="col" style={{ gap: 2 }}>
      <label className="muted" htmlFor={id}>
        {label}
      </label>
      {field}
    </div>
  );
}
