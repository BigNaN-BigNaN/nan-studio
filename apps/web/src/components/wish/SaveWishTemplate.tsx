import { CONFIG_IF_MATCH_ABSENT, type WishDefinition, type WorkspaceId } from '@nan-studio/protocol';
import { useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';

export function SaveWishTemplate({
  value,
  workspaceId,
  disabled,
}: {
  value: WishDefinition;
  workspaceId: WorkspaceId | undefined;
  disabled?: boolean;
}) {
  const { client, reloadConfig } = useStudio();
  const [name, edit] = useState<string>();
  const [busy, lock] = useState(false);
  const [error, report] = useState('');
  const [saved, mark] = useState(false);
  async function save() {
    if (!name?.trim() || busy || disabled) return;
    lock(true);
    report('');
    try {
      const result = await client.putConfig(
        'wishes',
        'wish-' + Date.now().toString(36),
        JSON.stringify({ ...value, name: name.trim(), schemaVersion: 1, version: 1 }, null, 2),
        CONFIG_IF_MATCH_ABSENT,
        workspaceId ? 'workspace' : 'global',
        workspaceId,
      );
      if (!result.ok) throw Error(result.error.message);
      edit(undefined);
      mark(true);
      await reloadConfig();
    } catch (e) {
      report(e instanceof Error ? e.message : String(e));
    } finally {
      lock(false);
    }
  }
  return (
    <div className="wish-save-as">
      {name === undefined ? (
        <>
          <button
            type="button"
            disabled={disabled || busy}
            onClick={() => {
              edit(value.name);
              mark(false);
            }}
          >
            另存为模板
          </button>
          {saved && <small role="status">已保存</small>}
        </>
      ) : (
        <>
          <input
            aria-label="模板名称"
            value={name}
            onChange={(e) => edit(e.target.value)}
            disabled={busy}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                edit(undefined);
                report('');
              }
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void save();
              }
            }}
          />
          <button type="button" onClick={() => void save()} disabled={!name.trim() || disabled || busy}>
            保存模板
          </button>
          <button
            type="button"
            aria-label="取消另存"
            disabled={busy}
            onClick={() => {
              edit(undefined);
              report('');
            }}
          >
            ×
          </button>
        </>
      )}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
