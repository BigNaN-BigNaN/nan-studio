import { isWebFile } from '@nan-studio/protocol';
import { keyAttachments } from '../../common/attachmentKeys.js';
import type { CanvasNode } from '../display/canvasDisplayTypes.js';
import { WebOpen } from '../materials/WebMaterial.js';
import { deliveryGroups, type FilesRequest } from '../review/DeliveryDialog.js';

export function cardAttachments(
  node: CanvasNode,
  open: ((request: FilesRequest) => void) | undefined,
  expanded: boolean,
) {
  const groups = deliveryGroups(node);
  if (!open || !groups.length) return {};
  const count = groups.reduce((sum, g) => sum + g.items.length, 0);
  const label = '切出素材 · 查看附件（' + count + '）';
  return {
    clip: (
      <button
        type="button"
        className="canvas-file-clip nodrag nopan"
        title={label}
        aria-label={label}
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          open({ node });
        }}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          aria-hidden="true"
          stroke="currentColor"
          fill="none"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M20 11.5 11.3 20.2a6 6 0 0 1-8.5-8.5L12 2.5a4 4 0 0 1 5.7 5.7L8.5 17.4a2 2 0 0 1-2.8-2.8l8.6-8.6" />
        </svg>
      </button>
    ),
    tray: expanded && (
      <section aria-label="附件" className="canvas-file-tray nodrag nopan">
        <span>附件 · {count}</span>
        <div className="nowheel">
          {groups.map((g, group) =>
            keyAttachments(g.items)
              .slice(0, node.wishPreview ? (group ? 0 : 1) : undefined)
              .map(({ att: file, key }, item) => (
                <span key={g.key + ':' + key} className="canvas-attachment">
                  <button
                    type="button"
                    title={g.label + ' · ' + file.name}
                    onDoubleClick={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      open({ node, selection: { group, item } });
                    }}
                  >
                    {file.name}
                  </button>
                  {isWebFile(file) && <WebOpen files={g.items} entry={file} delivery />}
                </span>
              )),
          )}
          {node.wishPreview && count > 1 && (
            <button
              type="button"
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                open({ node });
              }}
            >
              +{count - 1}
            </button>
          )}
        </div>
      </section>
    ),
  };
}
