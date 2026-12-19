import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Download,
  ExternalLink,
  History,
  KeyRound,
  Layers,
  Link2,
  RefreshCw,
  RotateCcw,
  Save,
  Upload,
  Users,
  Zap,
} from 'lucide-react';
import { proxyHeaders } from '../core/net/apiClient';
import { hasBackend } from '../core/runtime/runtimeConfig';
import { buildBrowserRoomUrl, DEFAULT_ROOM_PATH } from '../core/sync/roomPath';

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
  const [rooms, setRooms] = useState<string[]>([]);
  const [activeInfo, setActiveInfo] = useState<{ rooms: number; members: number } | null>(null);
  const [loadingRooms, setLoadingRooms] = useState(false);
  const [roomsError, setRoomsError] = useState<string | null>(null);

  const loadRooms = useCallback(async () => {
    if (!hasBackend()) {
      setRooms([DEFAULT_ROOM_PATH]);
      setActiveInfo(null);
      setRoomsError(null);
      return;
    }
    setLoadingRooms(true);
    setRoomsError(null);
    try {
      const res = await fetch('/api/rooms', { headers: proxyHeaders() });
      const data = (await res.json()) as {
        ok?: boolean;
        persisted?: string[];
        active?: { rooms?: number; members?: number };
        error?: string;
      };
      if (!res.ok || data.ok === false) {
        setRoomsError(data.error || `拉取失败 (HTTP ${res.status})`);
        return;
      }
      const list = Array.from(
        new Set([DEFAULT_ROOM_PATH, ...(Array.isArray(data.persisted) ? data.persisted : [])])
      );
      setRooms(list);
      setActiveInfo({
        rooms: Number(data.active?.rooms ?? 0),
        members: Number(data.active?.members ?? 0),
      });
    } catch (err) {
      setRoomsError(err instanceof Error ? err.message : '拉取房间列表失败');
    } finally {
      setLoadingRooms(false);
    }
  }, []);

  useEffect(() => {
    if (open) void loadRooms();
  }, [open, loadRooms]);

  if (!open) return null;
  const persistedSet = new Set(rooms);
  const allShownRooms = Array.from(new Set([DEFAULT_ROOM_PATH, ...rooms, roomName.trim()].filter(Boolean)));

  const handleSelectRoom = (target: string) => {
    onChangeRoomName(target);
    onClose();
  };

  return (
    <div
      className="pointer-events-auto fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#13161E] p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 text-slate-900 dark:text-slate-100">
          <div className="flex items-center gap-2">
            <Users className="h-5 w-5 text-teal-600 dark:text-teal-400" />
            <h3 className="text-sm font-bold">房间列表 &amp; 多人协同（CRDT）</h3>
          </div>
          {activeInfo && (
            <span className="rounded-full bg-slate-100 dark:bg-white/10 px-2 py-0.5 font-mono text-[10px] text-slate-600 dark:text-slate-300">
              在线 {activeInfo.rooms} 房 / {activeInfo.members} 人
            </span>
          )}
        </div>
        <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
          每个房间独立保存蓝图、历史与本地叠加层；点击下方列表直接切换，或输入新房间名按「加入房间」。
        </p>
        {!hasBackend() && (
          <p className="mt-2 rounded-md border border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/10 px-2.5 py-2 text-[11px] leading-relaxed text-amber-900 dark:text-amber-200">
            当前是<strong>纯静态演示模式</strong>：未配置 <code className="font-mono">VITE_BACKEND_WS_URL</code>，页面数据存在本机 IndexedDB，与他人不同步。
          </p>
        )}

        <div className="mt-3">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
              已有房间 ({allShownRooms.length})
            </span>
            <button
              type="button"
              disabled={loadingRooms}
              onClick={() => void loadRooms()}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10 disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${loadingRooms ? 'animate-spin' : ''}`} />
              刷新
            </button>
          </div>
          {roomsError && (
            <div className="mb-2 rounded border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/10 px-2 py-1 text-[11px] text-rose-700 dark:text-rose-300">
              {roomsError}
            </div>
          )}
          <div className="max-h-44 space-y-1 overflow-y-auto rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50/70 dark:bg-black/20 p-1.5">
            {allShownRooms.map((r) => {
              const isCurrent = r === roomName;
              const isDefault = r === DEFAULT_ROOM_PATH;
              const isPersisted = persistedSet.has(r);
              const href = typeof window !== 'undefined'
                ? buildBrowserRoomUrl(r, import.meta.env.BASE_URL)
                : `/room/${encodeURIComponent(r)}`;
              return (
                <div
                  key={r}
                  className={`flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-xs transition ${
                    isCurrent
                      ? 'bg-sky-500/15 text-sky-800 dark:text-sky-200 ring-1 ring-sky-400/40'
                      : 'text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-white/10'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectRoom(r)}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-mono"
                  >
                    {isCurrent && <Check className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-300" />}
                    <span className="truncate font-semibold">{r}</span>
                    {isDefault && (
                      <span className="shrink-0 rounded bg-slate-200/80 dark:bg-white/10 px-1 py-0.5 font-sans text-[10px] font-medium text-slate-600 dark:text-slate-300">
                        默认
                      </span>
                    )}
                    {!isDefault && isPersisted && (
                      <span className="shrink-0 rounded bg-emerald-100 dark:bg-emerald-500/20 px-1 py-0.5 font-sans text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                        已保存
                      </span>
                    )}
                  </button>
                  <a
                    href={href}
                    target="_blank"
                    rel="noreferrer"
                    title="在新标签页打开"
                    onClick={(e) => e.stopPropagation()}
                    className="shrink-0 rounded p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
                  >
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              );
            })}
          </div>
        </div>

        <div className="mt-3 space-y-2.5 text-xs">
          <div>
            <label className="mb-1 block font-semibold text-slate-700 dark:text-slate-200">切换 / 新建房间号</label>
            <input
              type="text"
              value={roomName}
              onChange={(e) => onChangeRoomName(e.target.value)}
              placeholder="例如 team/design 或 sandbox"
              className="w-full rounded-md border border-slate-300 dark:border-white/15 bg-white dark:bg-[#181C26] px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:text-slate-100 outline-none focus:border-teal-600"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-700 dark:text-slate-200">WebSocket 地址</label>
            <input
              type="text"
              value={roomWsUrl}
              onChange={(e) => onChangeWsUrl(e.target.value)}
              className="w-full rounded-md border border-slate-300 dark:border-white/15 bg-white dark:bg-[#181C26] px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:text-slate-100 outline-none focus:border-teal-600"
            />
          </div>
        </div>
        <div className="mt-4 flex items-center justify-end gap-2">
          {roomStatus === 'connected' && (
            <button
              type="button"
              onClick={onDisconnect}
              className="mr-auto rounded-md border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-100"
            >
              断开连接
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-slate-300 dark:border-white/15 bg-white dark:bg-[#181C26] px-3 py-1.5 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1D2230]"
          >
            关闭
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
