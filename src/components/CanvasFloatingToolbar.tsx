import React from 'react';
import {
  BoxSelect,
  Compass,
  History,
  LayoutGrid,
  Layers,
  LogIn,
  Map as MapIcon,
  Maximize2,
  Moon,
  Plus,
  Redo2,
  Save,
  Search,
  Sparkles,
  Sun,
  Terminal,
  Undo2,
  Users,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { RoomStatus } from '../core/sync/roomClient';

export interface CanvasFloatingToolbarProps {
  zoom: number;
  lod: string;
  templateDrawerOpen: boolean;
  templateCount: number;
  multiSelectMode?: boolean;
  canUndo: boolean;
  canRedo: boolean;
  historyDrawerOpen: boolean;
  roomStatus: RoomStatus;
  isReadOnlyGuest?: boolean;
  showMinimap: boolean;
  annotationEditMode: boolean;
  showDiagnostics: boolean;
  ghostDiffActive?: boolean;
  isDark: boolean;
  onToggleTemplateDrawer: () => void;
  onCreateBlankWidget: () => void;
  onToggleMultiSelectMode?: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onOpenSearch: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFitView: () => void;
  onToggleMinimap: () => void;
  onToggleAnnotationMode: () => void;
  onToggleDiagnostics: () => void;
  onToggleGhostDiffDemo?: () => void;
  onToggleTheme: () => void;
  onToggleHistoryDrawer: () => void;
  onOpenRoomsDirectory?: () => void;
  onOpenRoomModal: () => void;
  onOpenSaveModal: () => void;
}

const iconBtnBase =
  'rounded-full p-1.5 text-slate-600 dark:text-slate-300 transition-colors hover:bg-slate-100 dark:hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35';

export const CanvasFloatingToolbar: React.FC<CanvasFloatingToolbarProps> = ({
  zoom,
  lod,
  templateDrawerOpen,
  templateCount,
  multiSelectMode,
  canUndo,
  canRedo,
  historyDrawerOpen,
  roomStatus,
  isReadOnlyGuest,
  showMinimap,
  annotationEditMode,
  showDiagnostics,
  ghostDiffActive,
  isDark,
  onToggleTemplateDrawer,
  onCreateBlankWidget,
  onToggleMultiSelectMode,
  onUndo,
  onRedo,
  onOpenSearch,
  onZoomIn,
  onZoomOut,
  onFitView,
  onToggleMinimap,
  onToggleAnnotationMode,
  onToggleDiagnostics,
  onToggleGhostDiffDemo,
  onToggleTheme,
  onToggleHistoryDrawer,
  onOpenRoomsDirectory,
  onOpenRoomModal,
  onOpenSaveModal,
}) => {
  return (
    <div className="pointer-events-auto absolute bottom-4 left-1/2 -translate-x-1/2 z-20 flex max-w-[calc(100vw-24px)] flex-nowrap items-center gap-0.5 overflow-x-auto rounded-full border border-slate-200/90 dark:border-white/10 bg-white/92 dark:bg-[#13161E]/92 px-2 py-1.5 shadow-xl backdrop-blur-md">
      <button
        type="button"
        onClick={onToggleTemplateDrawer}
        title={`模板库 (${templateCount})`}
        aria-label="模板库"
        className={`rounded-full p-1.5 transition-colors ${
          templateDrawerOpen
            ? 'bg-sky-600 text-white hover:bg-sky-700'
            : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10'
        }`}
      >
        <LayoutGrid className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onClick={onCreateBlankWidget}
        title="新建控件"
        aria-label="新建控件"
        className={iconBtnBase}
      >
        <Plus className="h-3.5 w-3.5" />
      </button>
      {onToggleMultiSelectMode && (
        <button
          type="button"
          onClick={onToggleMultiSelectMode}
          title={multiSelectMode ? '退出框选' : '框选模式'}
          aria-label="框选"
          className={`rounded-full p-1.5 transition-colors ${
            multiSelectMode
              ? 'bg-sky-600 text-white hover:bg-sky-700'
              : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10'
          }`}
        >
          <BoxSelect className="h-3.5 w-3.5" />
        </button>
      )}

      <div className="mx-1 h-4 w-px shrink-0 bg-slate-200 dark:bg-white/10" />

      <button
        type="button"
        disabled={!canUndo}
        onClick={onUndo}
        title="撤销 (Ctrl+Z)"
        aria-label="撤销"
        className={iconBtnBase}
      >
        <Undo2 className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        disabled={!canRedo}
        onClick={onRedo}
        title="重做 (Ctrl+Y)"
        aria-label="重做"
        className={iconBtnBase}
      >
        <Redo2 className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onClick={onOpenSearch}
        title="定位 (Ctrl+K)"
        aria-label="定位"
        className={iconBtnBase}
      >
        <Search className="h-3.5 w-3.5" />
      </button>

      <div className="mx-1 h-4 w-px shrink-0 bg-slate-200 dark:bg-white/10" />

      <button
        type="button"
        onClick={onZoomOut}
        title="缩小"
        aria-label="缩小"
        className={iconBtnBase}
      >
        <ZoomOut className="h-3.5 w-3.5" />
      </button>
      <span className="font-mono-tabular min-w-[40px] shrink-0 text-center text-[11px] font-semibold text-slate-700 dark:text-slate-200">
        {Math.round(zoom * 100)}%
      </span>
      <button
        type="button"
        onClick={onZoomIn}
        title="放大"
        aria-label="放大"
        className={iconBtnBase}
      >
        <ZoomIn className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onClick={onFitView}
        title="适配视图 (F / 0)"
        aria-label="适配视图"
        className={iconBtnBase}
      >
        <Maximize2 className="h-3.5 w-3.5" />
      </button>

      <div className="mx-1 h-4 w-px shrink-0 bg-slate-200 dark:bg-white/10" />

      <button
        type="button"
        onClick={onToggleMinimap}
        title="切换小地图"
        aria-label="切换小地图"
        className={`rounded-full p-1.5 transition-colors ${
          showMinimap
            ? 'bg-sky-500/20 text-sky-600 dark:text-sky-300'
            : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10'
        }`}
      >
        <MapIcon className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onClick={onToggleAnnotationMode}
        title={annotationEditMode ? '注释层：可拖动编辑（点击锁定）' : '注释层：已锁定穿透（点击编辑）'}
        aria-label="注释层"
        className={`rounded-full p-1.5 transition-colors ${
          annotationEditMode
            ? 'bg-amber-500/20 text-amber-600 dark:text-amber-300'
            : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10'
        }`}
      >
        <Layers className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onClick={onToggleTheme}
        title="切换深/浅色主题"
        aria-label="切换主题"
        className={iconBtnBase}
      >
        {isDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
      </button>
      {onToggleGhostDiffDemo && (
        <button
          type="button"
          onClick={onToggleGhostDiffDemo}
          title={ghostDiffActive ? '关闭幽灵预览' : '测试幽灵预览 (Ghost Diff)'}
          aria-label="幽灵预览"
          aria-pressed={Boolean(ghostDiffActive)}
          className={`rounded-full p-1.5 transition-colors ${
            ghostDiffActive
              ? 'bg-indigo-600 text-white hover:bg-indigo-700'
              : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5" />
        </button>
      )}
      <button
        type="button"
        onClick={onToggleDiagnostics}
        title={`工程诊断 (${lod})`}
        aria-label="工程诊断"
        className={`rounded-full p-1.5 transition-colors ${
          showDiagnostics
            ? 'bg-emerald-500/20 text-emerald-600 dark:text-emerald-300'
            : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10'
        }`}
      >
        <Terminal className="h-3.5 w-3.5" />
      </button>

      <div className="mx-1 h-4 w-px shrink-0 bg-slate-200 dark:bg-white/10" />

      <button
        type="button"
        onClick={onToggleHistoryDrawer}
        title="历史版本"
        aria-label="历史版本"
        className={`rounded-full p-1.5 transition-colors ${
          historyDrawerOpen
            ? 'bg-sky-500/20 text-sky-600 dark:text-sky-300'
            : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10'
        }`}
      >
        <History className="h-3.5 w-3.5" />
      </button>
      {onOpenRoomsDirectory && (
        <button
          type="button"
          onClick={onOpenRoomsDirectory}
          title="房间目录 (/room/rooms)"
          aria-label="房间目录"
          className={iconBtnBase}
        >
          <Compass className="h-3.5 w-3.5" />
        </button>
      )}
      <button
        type="button"
        onClick={onOpenRoomModal}
        title={
          roomStatus === 'connected'
            ? '实时协同：已连接（点击打开协同弹窗）'
            : roomStatus === 'connecting' || roomStatus === 'reconnecting'
              ? '实时协同：连接中…（点击打开协同弹窗）'
              : roomStatus === 'error'
                ? '实时协同：连接异常（点击重连）'
                : '实时协同：未连接（点击打开协同弹窗）'
        }
        aria-label="多人协同"
        className={`relative rounded-full p-1.5 transition-colors ${
          roomStatus === 'connected'
            ? 'bg-emerald-500/20 text-emerald-600 dark:text-emerald-300'
            : roomStatus === 'connecting' || roomStatus === 'reconnecting'
              ? 'bg-amber-500/20 text-amber-600 dark:text-amber-300'
              : roomStatus === 'error'
                ? 'bg-rose-500/20 text-rose-600 dark:text-rose-300'
                : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10'
        }`}
      >
        <Users className="h-3.5 w-3.5" />
        <span
          className={`pointer-events-none absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full ${
            roomStatus === 'connected'
              ? 'bg-emerald-500'
              : roomStatus === 'connecting' || roomStatus === 'reconnecting'
                ? 'bg-amber-500 animate-pulse'
                : roomStatus === 'error'
                  ? 'bg-rose-500'
                  : 'bg-slate-400 dark:bg-slate-500'
          }`}
        />
      </button>
      {isReadOnlyGuest && (
        <a
          href="/auth"
          title="只读访客 · 登录"
          aria-label="登录"
          className="rounded-full p-1.5 text-amber-600 dark:text-amber-300 hover:bg-amber-500/15"
        >
          <LogIn className="h-3.5 w-3.5" />
        </a>
      )}
      <button
        type="button"
        disabled={isReadOnlyGuest}
        onClick={onOpenSaveModal}
        title={isReadOnlyGuest ? '只读访客模式：请先通过 /auth 登录后保存发布' : '保存到服务端'}
        aria-label="保存"
        className="ml-0.5 rounded-full bg-sky-600 p-1.5 text-white transition-colors hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-40"
      >
        <Save className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};
