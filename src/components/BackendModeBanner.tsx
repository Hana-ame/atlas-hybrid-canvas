import { useEffect, useState } from 'react';
import {
  getBackendRuntimeStatus,
  recheckBackendHealth,
  subscribeBackendRuntimeStatus,
  type BackendRuntimeStatus,
} from '../core/net/mockApi';

/**
 * 后端不可达时的醒目降级横幅（典型场景：GitHub Pages 纯静态演示）。
 */
export function BackendModeBanner() {
  const [status, setStatus] = useState<BackendRuntimeStatus>(() => getBackendRuntimeStatus());
  const [dismissed, setDismissed] = useState(false);
  const [rechecking, setRechecking] = useState(false);

  useEffect(() => {
    const unsubscribe = subscribeBackendRuntimeStatus((next) => {
      setStatus(next);
      if (next.mode === 'connected') {
        setDismissed(false);
      }
    });
    if (getBackendRuntimeStatus().mode === 'checking') {
      void recheckBackendHealth();
    }
    return unsubscribe;
  }, []);

  if (dismissed || status.mode !== 'mock') {
    return null;
  }

  const handleRecheck = async () => {
    setRechecking(true);
    try {
      await recheckBackendHealth();
    } finally {
      setRechecking(false);
    }
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-auto fixed left-1/2 top-14 z-50 flex -translate-x-1/2 items-center gap-3 rounded-full border border-amber-400/70 bg-amber-50/95 px-4 py-1.5 text-xs font-medium text-amber-950 shadow-md backdrop-blur dark:border-amber-500/50 dark:bg-amber-950/90 dark:text-amber-100"
    >
      <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-amber-500" />
      <span>
        检测不到后端，已使用前端 Mock 代替（静态演示模式）
        {status.reason ? ` · ${status.reason}` : ''}
      </span>
      <button
        type="button"
        disabled={rechecking}
        onClick={() => void handleRecheck()}
        className="rounded-full border border-amber-500/50 bg-white/80 px-2.5 py-0.5 text-[11px] font-medium text-amber-900 transition hover:bg-amber-100 disabled:opacity-60 dark:bg-amber-900/60 dark:text-amber-100 dark:hover:bg-amber-800/80"
      >
        {rechecking ? '检测中…' : '重新检测'}
      </button>
      <button
        type="button"
        aria-label="关闭提示"
        onClick={() => setDismissed(true)}
        className="ml-0.5 rounded-full px-1.5 py-0.5 text-amber-800/80 hover:bg-amber-200/60 dark:text-amber-200/80 dark:hover:bg-amber-800/60"
      >
        ✕
      </button>
    </div>
  );
}
