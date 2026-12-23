/**
 * @file src/components/OfflineConflictModal.tsx
 * @description v161 离线草稿重连冲突人工确认弹窗。
 *
 * 务实降维策略：断线重连若发现远端已删、分区权限被收回或并发修改冲突，不静默自动合并，
 * 由用户明确选择：采纳远端（放弃草稿）/ 覆盖提交（强制跳过无权限项）/ 另存为副本房间。
 */
import React, { useState } from 'react';
import { AlertTriangle, Copy, RefreshCw, Upload, X } from 'lucide-react';
import { useCanvasStore } from '../store/canvasStore';
import type { OfflineConflictReason } from '../core/types';
import type { OfflineReconcileChoice } from '../core/sync/offlineDraftReconciler';

const REASON_LABELS: Record<OfflineConflictReason, { text: string; badge: string }> = {
  deleted_on_server: { text: '远端已删除', badge: 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300' },
  permission_revoked: { text: '写权限已收回', badge: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' },
  concurrent_edit: { text: '远端并发修改', badge: 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300' },
};

export const OfflineConflictModal: React.FC = () => {
  const plan = useCanvasStore((s) => s.offlineConflictPlan);
  const [busyChoice, setBusyChoice] = useState<OfflineReconcileChoice | null>(null);

  if (!plan) return null;

  const dispatchChoice = (choice: OfflineReconcileChoice) => {
    setBusyChoice(choice);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('atlas:offline-reconcile', { detail: { choice } }));
    }
    setTimeout(() => setBusyChoice(null), 300);
  };

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="离线草稿重连冲突确认"
    >
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-700">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
            <AlertTriangle className="h-4 w-4 text-amber-500" />
            <span>离线草稿与远端状态存在 {plan.conflicts.length} 处冲突</span>
          </div>
          <button
            type="button"
            onClick={() => dispatchChoice('discard_draft')}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
            title="放弃草稿并采纳远端"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-64 space-y-2 overflow-y-auto px-4 py-3 text-xs">
          <p className="text-slate-600 dark:text-slate-300">
            断线期间的本地修改已暂存为草稿。为避免覆盖他人修改、产生幽灵连线或越权写入，请选择处理方式：
          </p>
          <ul className="space-y-1.5">
            {plan.conflicts.map((item) => {
              const meta = REASON_LABELS[item.reason];
              return (
                <li
                  key={item.nodeId}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-700 dark:bg-slate-800/60"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-slate-800 dark:text-slate-100">
                      {item.title} <span className="font-mono text-[10px] text-slate-400">({item.nodeId})</span>
                    </span>
                    <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${meta.badge}`}>
                      {meta.text}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">{item.detail}</p>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-slate-700">
          <button
            type="button"
            disabled={busyChoice !== null}
            onClick={() => dispatchChoice('discard_draft')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            采纳远端（放弃草稿）
          </button>
          <button
            type="button"
            disabled={busyChoice !== null}
            onClick={() => dispatchChoice('save_as_clone')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-50 dark:border-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-200"
            title={`另存为新副本房间：${plan.suggestedCloneRoom}`}
          >
            <Copy className="h-3.5 w-3.5" />
            另存为副本房间
          </button>
          <button
            type="button"
            disabled={busyChoice !== null}
            onClick={() => dispatchChoice('apply_overwrite')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-50"
          >
            <Upload className="h-3.5 w-3.5" />
            覆盖提交（跳过无权限项）
          </button>
        </div>
      </div>
    </div>
  );
};
