/**
 * @file src/canvas/blocks/integrations/MailboxBlock.tsx
 * @description 可复用的 Mailbox 共享邮件库内容块：
 * - 所有同 `box` 名称的 mailbox 卡片共用同一个后端邮件库（`/api/mailbox`）
 * - 上游集线器（in）传入新邮件时自动 POST 入库
 * - 定时同步后端邮件库，并通过 `onSyncMails` 将邮件列表 JSON 输出到 `out` 端口供下游邮件筛选器使用
 */

import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Inbox, RefreshCw, Trash2 } from 'lucide-react';
import { getClientAuthCapabilities } from '../../../core/runtime/runtimeConfig';

export interface MailboxMailItem {
  seq: number;
  id: string;
  ts: number;
  box: string;
  from: string;
  to: string[];
  cc: string[];
  subject: string;
  body: string;
}

export interface MailboxBlockProps {
  nodeId: string;
  boxId: string;
  incomingMailRaw: string;
  pollIntervalMs?: number;
  active?: boolean;
  onChangeBoxId: (nextBox: string) => void;
  onSyncMails: (mailsJson: string, summary: string, count: number) => void;
}

function parseIncomingMailJson(raw: string): {
  from?: string;
  to?: string[] | string;
  cc?: string[] | string;
  subject?: string;
  body: string;
} | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const body = String(parsed.body ?? parsed.text ?? parsed.content ?? '').trim();
      if (!body) return null;
      return {
        from: typeof parsed.from === 'string' ? parsed.from : undefined,
        to: parsed.to as string[] | string | undefined,
        cc: parsed.cc as string[] | string | undefined,
        subject: typeof parsed.subject === 'string' ? parsed.subject : undefined,
        body,
      };
    }
  } catch {
    // 非 JSON 则按纯文本正文处理
  }
  return { body: trimmed };
}

function MailboxBlockInner({
  boxId,
  incomingMailRaw,
  pollIntervalMs = 2500,
  active = true,
  onChangeBoxId,
  onSyncMails,
}: MailboxBlockProps) {
  const [boxDraft, setBoxDraft] = useState(boxId || 'default');
  const [mails, setMails] = useState<MailboxMailItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState('');
  const lastSentSigRef = useRef<string>('');
  const lastSyncedSigRef = useRef<string>('');

  useEffect(() => {
    setBoxDraft(boxId || 'default');
  }, [boxId]);

  const effectiveBox = (boxId || 'default').trim() || 'default';

  const fetchMails = useCallback(async () => {
    try {
      const resp = await fetch(`/api/mailbox?box=${encodeURIComponent(effectiveBox)}&limit=100`, {
        credentials: 'same-origin',
      });
      if (!resp.ok) {
        setErrorText(`拉取失败 HTTP ${resp.status}`);
        return;
      }
      const data = (await resp.json()) as { ok?: boolean; mails?: MailboxMailItem[] };
      const list = Array.isArray(data.mails) ? data.mails : [];
      setMails(list);
      setErrorText('');
      const serialized = JSON.stringify(list);
      if (serialized !== lastSyncedSigRef.current) {
        lastSyncedSigRef.current = serialized;
        const latest = list[list.length - 1];
        const summary = latest
          ? `#${latest.seq} ${latest.from} → ${latest.to.join(',') || '*'}`
          : '邮件库为空';
        onSyncMails(serialized, summary, list.length);
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : '网络错误');
    }
  }, [effectiveBox, onSyncMails]);

  // 首次挂载与 box 切换时立即拉取；激活状态下定时轮询保持多 mailbox 卡片同步
  useEffect(() => {
    void fetchMails();
    if (!active) return;
    const interval = Math.max(1000, Math.min(30000, pollIntervalMs));
    const timer = window.setInterval(() => {
      void fetchMails();
    }, interval);
    return () => window.clearInterval(timer);
  }, [active, fetchMails, pollIntervalMs]);

  // 监听上游集线器传入的新邮件，去重后自动 POST 到后端邮件库
  useEffect(() => {
    const trimmed = String(incomingMailRaw || '').trim();
    if (!trimmed) return;
    const sig = `${effectiveBox}::${trimmed}`;
    if (lastSentSigRef.current === sig) return;
    const caps = getClientAuthCapabilities();
    if (caps.probed && !caps.canPublish) return;
    const payload = parseIncomingMailJson(trimmed);
    if (!payload) return;
    lastSentSigRef.current = sig;

    let cancelled = false;
    setBusy(true);
    fetch('/api/mailbox', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ box: effectiveBox, ...payload }),
    })
      .then(async (resp) => {
        if (!resp.ok) {
          const err = await resp.json().catch(() => ({}));
          throw new Error((err as { error?: string }).error || `HTTP ${resp.status}`);
        }
        if (!cancelled) {
          setErrorText('');
          await fetchMails();
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorText(err instanceof Error ? err.message : '入库失败');
        }
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });

    return () => {
      cancelled = true;
    };
  }, [effectiveBox, fetchMails, incomingMailRaw]);

  const canClearMailbox = (() => {
    const caps = getClientAuthCapabilities();
    return !caps.probed || caps.canPublish;
  })();
  const handleClear = useCallback(async () => {
    const caps = getClientAuthCapabilities();
    if (caps.probed && !caps.canPublish) {
      setErrorText('当前身份无权清空共享邮件库（只读/未授权）');
      return;
    }
    setBusy(true);
    try {
      const resp = await fetch(`/api/mailbox?box=${encodeURIComponent(effectiveBox)}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      lastSentSigRef.current = '';
      lastSyncedSigRef.current = '';
      setMails([]);
      onSyncMails('[]', '邮件库已清空', 0);
      setErrorText('');
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : '清空失败');
    } finally {
      setBusy(false);
    }
  }, [effectiveBox, onSyncMails]);

  return (
    <div
      className="nodrag nowheel flex flex-col gap-1.5 rounded-md border border-blue-200 dark:border-blue-900/60 bg-white/90 dark:bg-slate-900/80 p-2 text-[11px]"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center gap-1.5">
        <Inbox className="h-3.5 w-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
        <input
          type="text"
          value={boxDraft}
          onChange={(e) => setBoxDraft(e.target.value)}
          onBlur={() => onChangeBoxId(boxDraft.trim() || 'default')}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onChangeBoxId(boxDraft.trim() || 'default');
          }}
          placeholder="邮件库名 (box)"
          className="min-w-0 flex-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-1.5 py-0.5 font-mono text-[11px] outline-none focus:border-blue-500"
        />
        <span className="shrink-0 rounded bg-blue-100 dark:bg-blue-900/60 px-1.5 py-0.5 text-[10px] font-medium text-blue-700 dark:text-blue-200">
          {mails.length} 封
        </span>
        <button
          type="button"
          onClick={() => void fetchMails()}
          disabled={busy}
          title="立即同步后端邮件库"
          className="rounded p-1 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
        >
          <RefreshCw className={`h-3 w-3 ${busy ? 'animate-spin' : ''}`} />
        </button>
        <button
          type="button"
          onClick={() => void handleClear()}
          disabled={busy || mails.length === 0 || !canClearMailbox}
          title={!canClearMailbox ? '当前身份无权清空共享邮件库' : '清空当前邮件库'}
          className="rounded p-1 text-slate-500 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 disabled:opacity-40"
        >
          <Trash2 className="h-3 w-3" />
        </button>
      </div>

      {errorText && (
        <div className="rounded bg-rose-50 dark:bg-rose-950/50 px-1.5 py-0.5 text-[10px] text-rose-600 dark:text-rose-300">
          {errorText}
        </div>
      )}

      <div className="max-h-[120px] space-y-1 overflow-y-auto rounded bg-slate-50/80 dark:bg-slate-950/60 p-1.5">
        {mails.length === 0 ? (
          <div className="text-[10px] text-slate-400">
            后端邮件库（{effectiveBox}）暂无邮件 · 接入上游集线器自动入库，out 输出给邮件筛选器
          </div>
        ) : (
          mails
            .slice(-6)
            .reverse()
            .map((m) => (
              <div
                key={m.id}
                className="rounded border border-slate-200/70 dark:border-slate-800 bg-white dark:bg-slate-900 px-1.5 py-1 text-[10px] leading-snug"
              >
                <div className="flex items-center justify-between gap-1 text-slate-500">
                  <span className="truncate font-medium text-slate-700 dark:text-slate-200">
                    #{m.seq} {m.from} → {m.to.join(', ') || '*'}
                    {m.cc.length > 0 ? ` (cc: ${m.cc.join(', ')})` : ''}
                  </span>
                </div>
                <div className="truncate text-slate-600 dark:text-slate-300">
                  {m.subject ? `[${m.subject}] ` : ''}
                  {m.body}
                </div>
              </div>
            ))
        )}
      </div>
    </div>
  );
}

export const MailboxBlock = memo(MailboxBlockInner);
