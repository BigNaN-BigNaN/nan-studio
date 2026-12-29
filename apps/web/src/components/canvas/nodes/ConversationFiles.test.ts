import { asFederatedNodeId, asPlanNodeId } from '@nan-studio/protocol';
import { expect, it } from 'vitest';
import type { CanvasNode } from '../display/canvasDisplayTypes.js';
import { matchDelivery, messageInput } from './ConversationFiles.js';

const id = asPlanNodeId('source');
function file(round: number, path = 'docs/a.md', source = id) {
  return {
    deliverySource: source,
    deliveryRound: round,
    nodeId: asFederatedNodeId('local'),
    path,
    blob: { sha256: String(round).repeat(64), mime: 'text/plain', size: 2 },
  };
}
const node: CanvasNode = {
  id,
  kind: 'run',
  draft: false,
  status: 'completed',
  title: '交付',
  turnCount: 2,
  artifactRefs: [file(2), file(2, 'other.md', asPlanNodeId('another'))],
  previousDeliveries: [{ round: 1, files: [file(1)] }],
};
it('[PLAN-F01] [WORK-D03] [CHAT-T13] resolves an exact manifest item by node, round and relative path', () => {
  expect(matchDelivery(node, 'docs/a.md', 1)).toEqual(file(1).blob);
  expect(matchDelivery(node, 'file:///D:/runtime/deliveries/key/docs/a.md', 2)).toEqual(file(2).blob);
  expect(matchDelivery(node, 'docs%2Fa.md', 2)).toEqual(file(2).blob);
  expect(matchDelivery(node, 'docs/a.md', 3)).toBeUndefined();
  for (const path of [
    'a.md',
    'missing.md',
    'C:/private/a.md',
    'file:///tmp/docs/a.md',
    '%2e%2e/docs/a.md',
    'other.md',
  ])
    expect(matchDelivery(node, path, 2)).toBeUndefined();
  expect(
    matchDelivery({ ...node, artifactRefs: [file(2), { ...file(2), blob: file(1).blob }] }, 'docs/a.md', 2),
  ).toBeUndefined();
});

it('[PLAN-P08] keeps originals available separately and hides only the supplied delivery context', () => {
  const raw = '如有成果文件，请放入本轮独立交付目录：C:\\test\\runtime\\deliveries\\key\n\n---\n整理报告';
  expect(messageInput(raw)).toBe('整理报告');
  expect(messageInput('请执行\n\n[执行环境与 Git 上下文]\n' + raw.split('\n')[0])).toBe('请执行');
  expect(messageInput('保留原文\n\n---\n正文')).toBe('保留原文\n\n---\n正文');
});
