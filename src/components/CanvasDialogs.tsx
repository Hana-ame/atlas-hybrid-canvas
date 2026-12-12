import React from 'react';
import {
  Download,
  History,
  KeyRound,
  Layers,
  Link2,
  RotateCcw,
  Save,
  Upload,
  Users,
  Zap,
} from 'lucide-react';
import { hasBackend } from '../core/runtime/runtimeConfig';

export interface DiagnosticsPopoverProps {
  open: boolean;
  totalNodes: number;
  domNodes: number;
  tileCacheSize: number;
  showChunkGrid: boolean;
  onToggleChunkGrid: () => void;
  onCopyChunkLink: () => void;
  onExportJSON: () => void;
  onTriggerImport: () => void;
  onSpawnStress: () => void;
  onResetLocalOverlay: () => void;
  importInputRef: React.RefObject<HTMLInputElement | null>;
  onImportJSONFile: (file: File) => void;
}

export function DiagnosticsPopover({
  open,
  totalNodes,
  domNodes,
  tileCacheSize,
  showChunkGrid,
  onToggleChunkGrid,
  onCopyChunkLink,
  onExportJSON,
  onTriggerImport,
  onSpawnStress,
  onResetLocalOverlay,
  importInputRef,
  onImportJSONFile,
}: DiagnosticsPopoverProps) {
  if (!open) return null;
  return (
    <div className="pointer-events-auto absolute bottom-16 left-1/2 -translate-x-1/2 z-30 w-72 rounded-xl border border-slate-200/90 dark:border-white/10 bg-white/95 dark:bg-[#13161E]/95 p-3 shadow-2xl backdrop-blur-md">
      <div className="mb-2 flex items-center justify-between text-xs font-bold text-slate-800 dark:text-slate-100">
        <span>工程诊断与工具</span>
        <span className="font-mono-tabular text-[11px] font-normal text-slate-500 dark:text-slate-400">
          {totalNodes} 节点 · {domNodes} DOM · {tileCacheSize} 瓦片
        </span>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={onToggleChunkGrid}
          className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#181C26] px-2 py-1.5 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1D2230]"
        >
          <Layers className="h-3.5 w-3.5" />
          {showChunkGrid ? '隐藏网格' : '显示网格'}
        </button>
        <button
          type="button"
          onClick={onCopyChunkLink}
          className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#181C26] px-2 py-1.5 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1D2230]"
        >
          <Link2 className="h-3.5 w-3.5" />
          复制坐标链
        </button>
        <button
          type="button"
          onClick={onExportJSON}
          className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#181C26] px-2 py-1.5 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1D2230]"
        >
          <Download className="h-3.5 w-3.5" />
          导出 JSON
        </button>
        <button
          type="button"
          onClick={onTriggerImport}
          className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#181C26] px-2 py-1.5 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1D2230]"
        >
          <Upload className="h-3.5 w-3.5" />
          导入 JSON
        </button>
        <button
          type="button"
          onClick={onSpawnStress}
          className="inline-flex items-center justify-center gap-1 rounded-lg border border-sky-400/30 bg-sky-500/10 px-2 py-1.5 text-xs font-medium text-sky-700 dark:text-sky-300 hover:bg-sky-500/20"
        >
          <Zap className="h-3.5 w-3.5" />
          压测大地图
        </button>
        <button
          type="button"
          onClick={onResetLocalOverlay}
          className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-[#181C26] px-2 py-1.5 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-[#1D2230]"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          重置本地
        </button>
      </div>
      <input
        ref={importInputRef}
        type="file"
        accept="application/json,.json"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onImportJSONFile(f);
          e.target.value = '';
        }}
        className="hidden"
      />
    </div>
  );
}

export interface RoomCollabModalProps {
  open: boolean;
  roomWsUrl: string;
  roomName: string;
  roomStatus: string;
  onChangeWsUrl: (v: string) => void;
  onChangeRoomName: (v: string) => void;
  onDisconnect: () => void;
  onClose: () => void;
  onConnect: () => void;
}

export function RoomCollabModal({
  open,
  roomWsUrl,
  roomName,
  roomStatus,
  onChangeWsUrl,
  onChangeRoomName,
  onDisconnect,
  onClose,
  onConnect,
}: RoomCollabModalProps) {
  if (!open) return null;
  return (
    <div
      className="pointer-events-auto fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 text-slate-900">
          <Users className="h-5 w-5 text-teal-700" />
          <h3 className="text-sm font-bold">连接多人协同房间（CRDT）</h3>
        </div>
        <p className="mt-2 text-xs leading-relaxed text-slate-600">
          接入兼容 <code className="rounded bg-slate-100 px-1 font-mono">(rev, cid)</code> CRDT 协议的 WebSocket 房间服务（随 <code className="rounded bg-slate-100 px-1 font-mono">npm run dev</code> 一起启动，见 <code className="rounded bg-slate-100 px-1 font-mono">server/roomServer.ts</code>）。远端同步的新脚本会自动触发安全审计锁，绝不静默执行。
        </p>
        {!hasBackend() && (
          <p className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] leading-relaxed text-amber-900">
            当前是<strong>纯静态演示模式</strong>：未配置 <code className="font-mono">VITE_BACKEND_WS_URL</code>，页面数据存在本机 IndexedDB，与他人不同步。要真正协同，请部署 <code className="font-mono">server/server.ts</code> 并重新构建时填入该地址。
          </p>
        )}
        <div className="mt-3 space-y-2.5 text-xs">
          <div>
            <label className="mb-1 block font-semibold text-slate-700">WebSocket 地址</label>
            <input
              type="text"
              value={roomWsUrl}
              onChange={(e) => onChangeWsUrl(e.target.value)}
              className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 font-mono text-xs outline-none focus:border-teal-600"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700">房间号</label>
            <input
              type="text"
              value={roomName}
              onChange={(e) => onChangeRoomName(e.target.value)}
              className="w-full rounded-md border border-slate-300 px-2.5 py-1.5 font-mono text-xs outline-none focus:border-teal-600"
            />
          </div>
        </div>
        <div className="mt-4 flex items-center justify-end gap-2">
          {roomStatus === 'connected' && (
            <button
              type="button"
              onClick={onDisconnect}
              className="mr-auto rounded-md border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100"
            >
              断开连接
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onConnect}
            className="rounded-md bg-teal-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-teal-800"
          >
            加入房间
          </button>
        </div>
      </div>
    </div>
  );
}

export interface SaveKeyModalProps {
  open: boolean;
  saveKeyInput: string;
  saveKeyError: string | null;
  isSavingBase: boolean;
  onChangeSaveKey: (v: string) => void;
  onOpenHistory: () => void;
  onClose: () => void;
  onSave: () => void;
}

export function SaveKeyModal({
  open,
  saveKeyInput,
  saveKeyError,
  isSavingBase,
  onChangeSaveKey,
  onOpenHistory,
  onClose,
  onSave,
}: SaveKeyModalProps) {
  if (!open) return null;
  return (
    <div
      className="pointer-events-auto fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 text-slate-900">
          <KeyRound className="h-5 w-5 text-blue-700" />
          <h3 className="text-sm font-bold">保存到后端（需要管理员密钥）</h3>
        </div>
        <p className="mt-2 text-xs leading-relaxed text-slate-600">
          将本地画布修改保存为后端公共版本支持 <code className="rounded bg-slate-100 px-1 font-mono">HttpOnly Cookie</code>（通过 <a href="/auth" className="text-blue-700 underline">/auth</a> 兑换后可留空直接保存）或临时填写 <code className="rounded bg-slate-100 px-1 font-mono">X-Blueprint-Save-Key</code>。
        </p>

        <div className="mt-3">
          <label className="mb-1 block text-xs font-semibold text-slate-700">保存密钥 (Save Key，已兑换 Cookie 可留空)</label>
          <input
            type="password"
            autoFocus
            value={saveKeyInput}
            onChange={(e) => onChangeSaveKey(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onSave();
            }}
            placeholder="已通过 /auth 兑换 Cookie 可直接回车，或输入 ATLAS_SAVE_KEY"
            className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900 outline-none focus:border-blue-600"
          />
        </div>

        {saveKeyError && (
          <div className="mt-2.5 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {saveKeyError}
          </div>
        )}

        <div className="mt-4 flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
          <button
            type="button"
            onClick={onOpenHistory}
            className="mr-auto inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
          >
            <History className="h-3.5 w-3.5" />
            版本历史与回档
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            取消
          </button>
          <button
            type="button"
            disabled={isSavingBase}
            onClick={onSave}
            className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-700 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            {isSavingBase ? '校验并保存中…' : '校验 Key 并保存'}
          </button>
        </div>
      </div>
    </div>
  );
}
