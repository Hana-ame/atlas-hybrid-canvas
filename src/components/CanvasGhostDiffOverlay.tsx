/**
 * @file src/components/CanvasGhostDiffOverlay.tsx
 * @description v158 智能体幽灵预览（Ghost Diff）悬浮审批面板。
 * 当 `canvasStore.ghostDiff` 存在时展示结构化变更预览，支持一键「接受落盘」（走服务端定序 `/api/rooms/:room/commands`）或「拒绝清除」。
 */

import { useState } from 'react';
import { Check, Sparkles, X } from 'lucide-react';
import { proxyHeaders } from '../core/net/apiClient';
import { canvasStoreActions as storeAct, useCanvasStore } from '../store/canvasStore';

export interface CanvasGhostDiffOverlayProps {
  onApplyLocalOps?: (ops: unknown[]) => boolean;
}

export function CanvasGhostDiffOverlay({ onApplyLocalOps }: CanvasGhostDiffOverlayProps = {}) {
  const ghostDiff = useCanvasStore((s) => s.ghostDiff);
  const roomName = useCanvasStore((s) => s.roomName);
  const [committing, setCommitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!ghostDiff) return null;

  const handleReject = () => {
    setErrorMsg(null);
    storeAct.setGhostDiff(null);
    storeAct.setStatusLog('已拒绝并清除智能体幽灵变更预览');
  };

  const handleAccept = async () => {
    if (!Array.isArray(ghostDiff.pendingOps) || ghostDiff.pendingOps.length === 0) {
      storeAct.setGhostDiff(null);
      storeAct.setStatusLog('预览不包含待落盘命令，已关闭幽灵预览');
      return;
    }
    setCommitting(true);
    setErrorMsg(null);
    try {
      const encodedRoom = roomName
        .split('/')
        .map((seg) => encodeURIComponent(seg))
        .join('/');
      const resp = await fetch(`/api/rooms/${encodedRoom}/commands`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...proxyHeaders(),
        },
        body: JSON.stringify({
          commands: ghostDiff.pendingOps,
          expectedRevision: ghostDiff.baseRevision,
          dryRun: false,
          summary: ghostDiff.summary,
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string; revision?: number };
      if (!resp.ok || !data.ok) {
        // 无后端 / GH Pages 静态环境（404/405）时自动降级到本地落盘
        if ((resp.status === 404 || resp.status === 405) && onApplyLocalOps?.(ghostDiff.pendingOps)) {
          storeAct.setGhostDiff(null);
          storeAct.setStatusLog('已在本地画布应用幽灵预览变更（纯前端/Pages 模式）');
          return;
        }
        setErrorMsg(data.error || `提交失败（HTTP ${resp.status}）`);
        return;
      }
      storeAct.setGhostDiff(null);
      storeAct.setStatusLog(`已接受智能体变更并落盘（revision=${data.revision ?? '最新'}）`);
    } catch (err) {
      if (onApplyLocalOps?.(ghostDiff.pendingOps)) {
        storeAct.setGhostDiff(null);
        storeAct.setStatusLog('已在本地画布应用幽灵预览变更（离线模式）');
        return;
      }
      setErrorMsg(err instanceof Error ? err.message : '网络请求异常');
    } finally {
      setCommitting(false);
    }
  };

  return (
    <div
      className="pointer-events-auto fixed left-1/2 top-16 z-40 w-[min(560px,calc(100vw-2rem))] -translate-x-1/2 rounded-xl border border-indigo-400/60 bg-white/95 p-4 shadow-2xl backdrop-blur-md dark:border-indigo-500/50 dark:bg-slate-900/95"
      role="dialog"
      aria-label="智能体幽灵预览"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">智能体变更幽灵预览</h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              基线版本 rev.{ghostDiff.baseRevision} · 共 {ghostDiff.totalChanges} 处变更
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={committing}
            onClick={handleReject}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <X className="h-3.5 w-3.5" />
            拒绝
          </button>
          <button
            type="button"
            disabled={committing}
            onClick={() => void handleAccept()}
            className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1 text-xs font-medium text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
          >
            <Check className="h-3.5 w-3.5" />
            {committing ? '落盘中...' : '接受落盘'}
          </button>
        </div>
      </div>

      {ghostDiff.summary && (
        <div className="mt-2 rounded-lg bg-indigo-50/70 px-2.5 py-1.5 text-xs text-indigo-900 dark:bg-indigo-950/50 dark:text-indigo-200">
          {ghostDiff.summary}
        </div>
      )}

      <div className="mt-2.5 flex flex-wrap gap-1.5 text-[11px]">
        {ghostDiff.addedNodes.length > 0 && (
          <span className="rounded bg-emerald-100 px-2 py-0.5 font-medium text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300">
            +{ghostDiff.addedNodes.length} 新增卡片
          </span>
        )}
        {ghostDiff.updatedNodes.length > 0 && (
          <span className="rounded bg-amber-100 px-2 py-0.5 font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
            ~{ghostDiff.updatedNodes.length} 修改卡片
          </span>
        )}
        {ghostDiff.removedNodeIds.length > 0 && (
          <span className="rounded bg-rose-100 px-2 py-0.5 font-medium text-rose-800 dark:bg-rose-900/40 dark:text-rose-300">
            -{ghostDiff.removedNodeIds.length} 删除卡片
          </span>
        )}
        {ghostDiff.addedEdges.length > 0 && (
          <span className="rounded bg-sky-100 px-2 py-0.5 font-medium text-sky-800 dark:bg-sky-900/40 dark:text-sky-300">
            +{ghostDiff.addedEdges.length} 新增连线
          </span>
        )}
        {ghostDiff.removedEdgeIds.length > 0 && (
          <span className="rounded bg-rose-100 px-2 py-0.5 font-medium text-rose-800 dark:bg-rose-900/40 dark:text-rose-300">
            -{ghostDiff.removedEdgeIds.length} 删除连线
          </span>
        )}
      </div>

      {ghostDiff.totalChanges > 0 && (
        <div className="mt-2.5 max-h-36 space-y-1 overflow-y-auto rounded-lg border border-slate-200/80 bg-slate-50/80 p-2 text-[11px] dark:border-slate-800 dark:bg-slate-950/60">
          {ghostDiff.addedNodes.map((n) => (
            <div key={`add-${n.id}`} className="text-emerald-700 dark:text-emerald-400">
              + 卡片「{n.title}」({Math.round(n.x)}, {Math.round(n.y)})
            </div>
          ))}
          {ghostDiff.updatedNodes.map((n) => (
            <div key={`upd-${n.id}`} className="text-amber-700 dark:text-amber-400">
              ~ 卡片「{n.title}」变更字段: {(n.changedFields || []).join(', ')}
            </div>
          ))}
          {ghostDiff.removedNodeIds.map((id) => (
            <div key={`rem-${id}`} className="text-rose-700 dark:text-rose-400">
              - 删除卡片 {id}
            </div>
          ))}
          {ghostDiff.addedEdges.map((e) => (
            <div key={`eadd-${e.id}`} className="text-sky-700 dark:text-sky-400">
              + 连线 {e.source} → {e.target}
              {e.label ? ` (${e.label})` : ''}
            </div>
          ))}
        </div>
      )}

      {errorMsg && (
        <div className="mt-2 rounded bg-rose-100 px-2.5 py-1 text-xs text-rose-700 dark:bg-rose-900/40 dark:text-rose-300">
          {errorMsg}
        </div>
      )}
    </div>
  );
}
