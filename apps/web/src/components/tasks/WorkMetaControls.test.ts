import { expect, it, vi } from 'vitest';
import { computeTagPopoverPosition, InlineTitleEditor } from './WorkMetaControls.js';

vi.mock('react', async () => ({
  ...(await vi.importActual<typeof import('react')>('react')),
  useEffect: () => {},
  useState: (v: unknown) => [v === '原标题' ? '未保存草稿' : v, vi.fn()],
  useRef: (current: unknown) => ({ current }),
}));

it('[PLAN-P01] 双击进入改名，退出键取消并阻止后续失焦提交', () => {
  const onSave = vi.fn(),
    onEditingChange = vi.fn();
  const props = { title: '原标题', doubleClickEdit: true, onSave, onEditingChange };
  const text = InlineTitleEditor(props).props.children[0];
  text.props.onDoubleClick();
  expect(onEditingChange).toHaveBeenCalledWith(true);
  const input = InlineTitleEditor({ ...props, editing: true }).props.children[0];
  expect(input.props['data-handles-escape']).toBeDefined();
  input.props.onKeyDown({
    key: 'Escape',
    nativeEvent: {},
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  });
  input.props.onBlur();
  expect(onEditingChange).toHaveBeenLastCalledWith(false);
  expect(onSave).not.toHaveBeenCalled();
});

it('[PLAN-P01] 空标签锚点与可见标签锚点均按规划岛下沿定位', () => {
  for (const bottom of [89, 104]) {
    const pos = computeTagPopoverPosition(
      { top: 89, bottom, left: 280, right: 300 },
      { width: 1440, height: 900 },
      'left',
      { bottom: 110 },
    );
    expect(pos.top).toBe(118);
  }
});
