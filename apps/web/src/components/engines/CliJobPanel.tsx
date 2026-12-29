import type { CliJob } from '@nan-studio/protocol';
import { type FormEvent, type MutableRefObject, useEffect, useRef, useState } from 'react';
import { useStudio } from '../../studio/StudioContext.js';

export interface CliJobPanelProps {
  readonly jobId: string;
  readonly initialJob?: CliJob | null;
  readonly popupRef?: MutableRefObject<Window | null>;
  readonly onSettled?: (job: CliJob) => void;
  readonly onRetry?: () => void;
  readonly onDismiss: () => void;
}

const STATUS_LABEL: Record<CliJob['status'], string> = {
  running: '进行中',
  done: '已完成',
  error: '失败',
};

export function CliJobPanel({
  jobId,
  initialJob,
  popupRef,
  onSettled,
  onRetry,
  onDismiss,
}: CliJobPanelProps) {
  const { client } = useStudio();
  const [job, setJob] = useState<CliJob | null>(initialJob ?? null);
  const [pollError, setPollError] = useState('');
  const [canceling, setCanceling] = useState(false);
  const [inputText, setInputText] = useState('');
  const [sendingInput, setSendingInput] = useState(false);
  const [inputError, setInputError] = useState('');

  const preRef = useRef<HTMLPreElement | null>(null);
  const settledRef = useRef(false);
  const navigatedUrlRef = useRef(false);
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;
  const initialJobRef = useRef(initialJob);
  initialJobRef.current = initialJob;

  useEffect(() => {
    if (!jobId) return;
    settledRef.current = false;
    navigatedUrlRef.current = false;
    setJob(initialJobRef.current ?? null);
    setPollError('');
    setCanceling(false);
    setInputText('');
    setInputError('');
  }, [jobId]);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const poll = async () => {
      const res = await client.getCliJob(jobId);
      if (!active) return;
      if (!res.ok) {
        setPollError(res.error.message);
        return;
      }
      const next = res.value;
      setJob(next);
      setPollError('');

      if (!navigatedUrlRef.current && next.urls.length > 0 && popupRef?.current) {
        navigatedUrlRef.current = true;
        try {
          if (!popupRef.current.closed && next.urls[0]) {
            popupRef.current.location.href = next.urls[0];
          }
        } catch {
          // Popup blocked or cross-origin; user can click the link directly
        }
        popupRef.current = null;
      }

      if (next.status === 'running') {
        timer = setTimeout(() => void poll(), 1000);
      } else {
        if (popupRef?.current && !navigatedUrlRef.current) {
          try {
            if (!popupRef.current.closed) popupRef.current.close();
          } catch {
            // ignore
          }
          popupRef.current = null;
        }
        if (!settledRef.current) {
          settledRef.current = true;
          onSettledRef.current?.(next);
        }
      }
    };

    void poll();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [client, jobId, popupRef]);

  const logLen = job?.log.length ?? 0;
  const jobStatus = job?.status;
  useEffect(() => {
    if (preRef.current && jobStatus === 'running' && logLen >= 0) {
      preRef.current.scrollTop = preRef.current.scrollHeight;
    }
  }, [logLen, jobStatus]);

  const handleCancel = async () => {
    if (canceling) return;
    setCanceling(true);
    try {
      const res = await client.cancelCliJob(jobId);
      if (res.ok) {
        setJob(res.value);
      } else {
        setPollError(res.error.message);
      }
    } finally {
      setCanceling(false);
    }
  };

  const handleSendInput = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = inputText.trim();
    if (!trimmed || sendingInput) return;
    setSendingInput(true);
    setInputError('');
    try {
      const res = await client.sendCliJobInput(jobId, trimmed);
      if (res.ok) {
        setJob(res.value);
        setInputText('');
      } else {
        setInputError(res.error.message);
      }
    } finally {
      setSendingInput(false);
    }
  };

  const status = job?.status ?? 'running';

  return (
    <div className="cli-job-panel" data-status={status} data-testid={`cli-job-panel-${jobId}`}>
      <div className="cli-job-head">
        <div className="row" style={{ gap: 8 }}>
          <span className="cli-job-dot" data-status={status} />
          <strong>{job?.label ?? '后台任务'}</strong>
          <span className={`pill ${status === 'done' ? 'green' : status === 'error' ? 'red' : 'accent'}`}>
            {STATUS_LABEL[status]}
          </span>
        </div>
        <div className="row" style={{ gap: 6 }}>
          {status === 'running' ? (
            <button type="button" disabled={canceling} onClick={() => void handleCancel()}>
              {canceling ? '取消中…' : '取消'}
            </button>
          ) : (
            <>
              {status === 'error' && onRetry && (
                <button type="button" onClick={onRetry}>
                  重试
                </button>
              )}
              <button type="button" onClick={onDismiss}>
                收起
              </button>
            </>
          )}
        </div>
      </div>

      {pollError && <div className="notice-banner error">{pollError}</div>}

      {job && job.urls.length > 0 && (
        <div className="cli-job-urls">
          {job.urls.map((url) => (
            <a key={url} href={url} target="_blank" rel="noopener noreferrer" className="cli-job-url-link">
              打开授权链接：{url}
            </a>
          ))}
        </div>
      )}

      <pre ref={preRef} className="cli-job-log">
        {job?.log || '正在启动任务…'}
      </pre>

      {job?.acceptsInput && status === 'running' && (
        <form className="cli-job-input-row" onSubmit={(e) => void handleSendInput(e)}>
          <input
            type="text"
            placeholder="粘贴授权回调链接或授权码…"
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
          />
          <button type="submit" disabled={sendingInput || !inputText.trim()}>
            {sendingInput ? '发送中…' : '发送回调'}
          </button>
        </form>
      )}
      {inputError && <div className="notice-banner error">{inputError}</div>}
    </div>
  );
}
