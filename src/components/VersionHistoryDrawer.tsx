import { useEffect, useMemo, useState } from 'react';
import { KeyRound, RefreshCw, RotateCcw, X } from 'lucide-react';

import type { RoomHistoryEntryItem } from '../core/types';
export type { RoomHistoryEntryItem };

interface VersionHistoryDrawerProps {
  open: boolean;
  roomName: string;
  entries: RoomHistoryEntryItem[];
  loading: boolean;
  submitting: boolean;
  saveKey: string;
  error: string | null;
  activeNodeId?: string | null;
  onChangeSaveKey: (nextKey: string) => void;
  onRefresh: () => void;
  onRollback: (version: number) => Promise<boolean>;
  onRollbackNode?: (version: number, nodeId: string) => Promise<boolean>;
  onClose: () => void;
}

function formatHistoryTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString('zh-CN', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return String(ts);
  }
}

export function VersionHistoryDrawer({
  open,
  roomName,
  entries,
  loading,
  submitting,
  saveKey,
  error,
  activeNodeId,
  onChangeSaveKey,
  onRefresh,
  onRollback,
  onRollbackNode,
  onClose,
}: VersionHistoryDrawerProps) {
  const [confirmState, setConfirmState] = useState<{ version: number; scope: 'room' | 'node' } | null>(null);

  useEffect(() => {
    if (!open) setConfirmState(null);
  }, [open]);

  const sortedEntries = useMemo(
    () => [...entries].sort((a, b) => b.version - a.version || b.ts - a.ts),
    [entries]
  );

  if (!open) return null;

  const handleConfirmRollback = async (version: number, scope: 'room' | 'node') => {
    const ok =
      scope === 'node' && activeNodeId && onRollbackNode
        ? await onRollbackNode(version, activeNodeId)
        : await onRollback(version);
    if (ok) setConfirmState(null);
  };

  return (
    <aside
      aria-label="历史版本与回滚"
      className="pointer-events-auto absolute top-3 right-3 bottom-16 z-30 flex w-96 flex-col rounded-2xl border border-slate-200 bg-white/98 shadow-xl backdrop-blur dark:border-slate-800 dark:bg-slate-900/98 max-md:top-auto max-md:right-2 max-md:bottom-2 max-md:left-2 max-md:h-[64vh] max-md:w-auto"
    >
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 dark:border-slate-800">
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
            历史版本与回滚（room_history）
          </div>
          <div className="mt-0.5 truncate font-mono text-[10px] text-slate-400">
            {roomName} · {sortedEntries.length} 条记录
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            title="刷新历史版本"
            aria-label="刷新历史版本"
            onClick={onRefresh}
            disabled={loading}
            className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            title="关闭历史版本"
            aria-label="关闭历史版本"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3.5 space-y-2.5">
        {sortedEntries.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-4 py-8 text-center text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-800/50 dark:text-slate-400">
            暂无服务端版本快照记录
          </div>
        ) : (
          sortedEntries.map((item) => {
            const isConfirming = confirmState?.version === item.version;

            return (
              <div
                key={item.version}
                className="rounded-xl border border-slate-200 bg-slate-50/60 p-3 text-xs transition-colors hover:border-slate-300 dark:border-slate-800 dark:bg-slate-800/70 dark:hover:border-slate-700"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
                    rev #{item.version} · {item.action}
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-slate-400">
                    {formatHistoryTime(item.ts)}
                  </span>
                </div>

                <p className="mt-1.5 break-words text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                  {item.summary}
                </p>

                {!isConfirming ? (
                  <div className="mt-2.5 flex items-center gap-2">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => setConfirmState({ version: item.version, scope: 'room' })}
                      className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      回滚整房
                    </button>
                    {activeNodeId && onRollbackNode && (
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => setConfirmState({ version: item.version, scope: 'node' })}
                        className="rounded-md border border-blue-300 bg-blue-50 px-2.5 py-1 text-[11px] font-medium text-blue-700 transition-colors hover:bg-blue-100 disabled:opacity-50 dark:border-blue-700 dark:bg-blue-950/70 dark:text-blue-300 dark:hover:bg-blue-900/70"
                      >
                        仅回滚当前卡
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="mt-2.5 space-y-2 rounded-lg border border-amber-300/80 bg-white p-2.5 dark:border-amber-700/60 dark:bg-slate-900">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                      <KeyRound className="h-3.5 w-3.5 shrink-0" />
                      确认{confirmState.scope === 'node' ? '回滚当前卡' : '回滚整房'}至 rev #{item.version}
                    </div>
                    <input
                      type="password"
                      autoFocus
                      value={saveKey}
                      onChange={(e) => onChangeSaveKey(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleConfirmRollback(item.version, confirmState.scope);
                      }}
                      placeholder="输入保存密钥 X-Blueprint-Save-Key"
                      className="w-full rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-[11px] text-slate-900 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                    />
                    {error && (
                      <div className="rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] text-rose-700 dark:border-rose-800 dark:bg-rose-950 dark:text-rose-300">
                        {error}
                      </div>
                    )}
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => setConfirmState(null)}
                        className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void handleConfirmRollback(item.version, confirmState.scope)}
                        className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                      >
                        <RotateCcw className="h-3 w-3" />
                        {submitting ? '回滚中…' : `确认 rev #${item.version}`}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
