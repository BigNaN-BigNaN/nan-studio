import type { RunState, Transcript } from '@nan-studio/protocol';
import { recoverTurnText } from '@nan-studio/protocol';
import { useState } from 'react';
import { useStudio } from '../../../studio/StudioContext.js';
import { MarkdownView } from '../../conversation/MarkdownView.js';
import { ModelBadge } from '../../engines/ModelBadge.js';

export function ReviewBody({ summary, transcript }: { summary: string; transcript: Transcript | undefined }) {
  const full = recoverTurnText(summary, transcript);
  const legacy = summary.length === 2000;
  const recovered = legacy ? full : undefined;
  return (
    <>
      {legacy && !recovered && <p role="status">当前仅有摘要，正文可能不完整。请核对执行细节后再审批。</p>}
      {recovered && recovered.length > summary.length && <p role="status">已从本轮执行记录恢复完整正文。</p>}
      <MarkdownView text={recovered ?? summary} />
    </>
  );
}

function OriginalText({ sha }: { sha: string }) {
  const { client } = useStudio();
  const [text, setText] = useState<string>();
  return (
    <details
      onToggle={async (e) => {
        if (!e.currentTarget.open || text !== undefined) return;
        const result = await client.getBlobText?.(sha);
        setText(result?.ok ? result.value : '无法读取原文');
      }}
    >
      <summary>查看上游内容</summary>
      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{text ?? '正在读取…'}</pre>
    </details>
  );
}

export function DeliveryContext({ run, texts }: { run: RunState | null; texts: Record<string, string> }) {
  return (
    <div className="node-conv-modal-scroll">
      <h3>输入上下文</h3>
      <p>以下为每轮保存的提示词，不含引擎内部会话历史。长度按字符统计。</p>
      {!run?.turns.length && <p>暂无可查看的输入记录</p>}
      {run?.turns
        .slice()
        .reverse()
        .map((turn, i) => {
          const input = turn.inputRef;
          const text = texts[input.sha256];
          return (
            <details key={turn.turnId} open={i === 0} style={{ padding: '12px 0' }}>
              <summary>
                第 {run.turns.length - i} 轮 ·{' '}
                <ModelBadge
                  engine={run.config?.engine}
                  config={turn.resolvedModelConfig}
                  model={turn.model}
                  source="recorded"
                  compact
                />{' '}
                · {text === undefined ? '暂无正文' : `${text.length.toLocaleString()} 字符`}
              </summary>
              {!!input.systemChars && <p>另有系统提示词 {input.systemChars} 字符</p>}
              {input.deliveries?.map((item) => (
                <div key={item.name + item.original.sha256} style={{ padding: '8px 0' }}>
                  <strong>{item.name}</strong> ·{' '}
                  {item.excerpt ? '预算不足，注入摘录和全文路径' : '已注入全部可用内容'} · {item.chars} 字符
                  <OriginalText sha={item.original.sha256} />
                </div>
              ))}
              <h4>实际提示词</h4>
              <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                {text ?? '输入记录尚未加载或不可用'}
              </pre>
            </details>
          );
        })}
    </div>
  );
}
