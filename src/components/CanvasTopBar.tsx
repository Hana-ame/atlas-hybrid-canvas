/**
 * @file CanvasTopBar.tsx
 * @description 顶栏精简控制台（零 props，直接消费 CanvasUiContext + CanvasActionsContext）。
 */
import React from 'react';
import { History, LayoutGrid, Plus, Redo2, Save, Search, Undo2, Users } from 'lucide-react';
import { ConnectedFloatingToolbar, ZoomBadge } from './CanvasChrome';
import { useCanvasActions, useCanvasUi } from './CanvasWorkspaceContext';
import { useCanvasStore } from '../store/canvasStore';

export const CanvasTopBar: React.FC = () => {
  const authCaps = useCanvasStore((s) => s.authCapabilities);
  const {
    templateDrawerOpen,
    templateCount,
    lod,
    canUndo,
    canRedo,
    historyDrawerOpen,
    roomStatus,
    showMinimap,
    annotationEditMode,
    showDiagnostics,
    isDark,
  } = useCanvasUi();
  const {
    onToggleTemplateDrawer,
    onCreateBlankWidget,
    onUndo,
    onRedo,
    onOpenSearch,
    onToggleHistoryDrawer,
    onOpenRoomModal,
    onOpenSaveModal,
    onZoomIn,
    onZoomOut,
    onFitView,
    onToggleMinimap,
    onToggleAnnotationMode,
    onToggleDiagnostics,
    onToggleTheme,
  } = useCanvasActions();

  return (
    <>
      <div className="pointer-events-auto absolute top-3 left-3 right-3 z-20 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/90 dark:border-white/10 bg-white/92 dark:bg-[#13161E]/92 px-3 py-2 shadow-lg backdrop-blur-md">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onToggleTemplateDrawer}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold text-white transition-colors ${
              templateDrawerOpen
                ? 'bg-sky-600 hover:bg-sky-700'
                : 'bg-slate-900 dark:bg-sky-500/20 dark:text-sky-300 dark:border dark:border-sky-500/30 hover:bg-slate-700 dark:hover:bg-sky-500/30'
            }`}
          >
            <LayoutGrid className="h-3.5 w-3.5" />
            模板库 ({templateCount})
          </button>

          <button
            type="button"
            onClick={onCreateBlankWidget}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-white/10 bg-white dark:bg-[#181C26] px-2.5 py-1 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1D2230]"
          >
            <Plus className="h-3.5 w-3.5" />
            新建控件
          </button>

          <ZoomBadge lod={lod} />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={!canUndo}
            title="撤销 (Ctrl+Z)"
            onClick={onUndo}
            className="inline-flex items-center rounded-lg border border-slate-300 dark:border-white/10 bg-white dark:bg-[#181C26] p-1.5 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1D2230] disabled:opacity-35"
          >
            <Undo2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={!canRedo}
            title="重做 (Ctrl+Y)"
            onClick={onRedo}
            className="inline-flex items-center rounded-lg border border-slate-300 dark:border-white/10 bg-white dark:bg-[#181C26] p-1.5 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1D2230] disabled:opacity-35"
          >
            <Redo2 className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            title="搜索节点或输入 Chunk 坐标跳转 (Ctrl+K)"
            onClick={onOpenSearch}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-white/10 bg-white dark:bg-[#181C26] px-2 py-1 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1D2230]"
          >
            <Search className="h-3.5 w-3.5" />
            定位
          </button>

          <button
            type="button"
            title="查看服务端房间版本历史与回档"
            onClick={onToggleHistoryDrawer}
            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-medium ${
              historyDrawerOpen
                ? 'border-sky-400/50 bg-sky-500/15 text-sky-700 dark:text-sky-300'
                : 'border-slate-300 dark:border-white/10 bg-white dark:bg-[#181C26] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1D2230]'
            }`}
          >
            <History className="h-3.5 w-3.5" />
            历史
          </button>

          <button
            type="button"
            title="连接 WebSocket CRDT 多人协同房间"
            onClick={onOpenRoomModal}
            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-medium ${
              roomStatus === 'connected'
                ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : 'border-slate-300 dark:border-white/10 bg-white dark:bg-[#181C26] text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1D2230]'
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            {roomStatus === 'connected' ? '已联机' : '协同'}
          </button>

          {(() => {
            const caps = authCaps;
            const isReadOnlyGuest = caps.probed && !caps.canPublish;
            return (
              <>
                {isReadOnlyGuest && (
                  <a
                    href="/auth"
                    title="当前为只读访客模式，点击前往登录获取编辑权限"
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-400/50 bg-amber-500/15 px-2 py-1 text-xs font-medium text-amber-800 dark:text-amber-300 hover:bg-amber-500/25"
                  >
                    只读访客 · 登录
                  </a>
                )}
                <button
                  type="button"
                  disabled={isReadOnlyGuest}
                  title={isReadOnlyGuest ? '只读访客模式：请先通过 /auth 登录后保存发布' : '发布当前蓝图到服务端'}
                  onClick={onOpenSaveModal}
                  className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Save className="h-3.5 w-3.5" />
                  保存
                </button>
              </>
            );
          })()}
        </div>
      </div>

      {/*
        左下角 FlowDeck 风格浮动胶囊工具栏。
        v0.132.0 把顶栏从 App.tsx 抽到这里时，只搬了 props 没搬渲染语句，
        结果缩放/小地图/注释层/主题/工程诊断 7 个按钮从页面上整体消失
        （连带「导出 JSON」「导入 JSON」进不去，因为它们在工程诊断浮层里）。
        回归证据：v0.130.0 的 App.tsx 第 1232 行有 <ConnectedFloatingToolbar .../>。
      */}
      <ConnectedFloatingToolbar
        lod={lod}
        showMinimap={showMinimap}
        annotationEditMode={annotationEditMode}
        showDiagnostics={showDiagnostics}
        isDark={isDark}
        onZoomIn={onZoomIn}
        onZoomOut={onZoomOut}
        onFitView={onFitView}
        onToggleMinimap={onToggleMinimap}
        onToggleAnnotationMode={onToggleAnnotationMode}
        onToggleDiagnostics={onToggleDiagnostics}
        onToggleTheme={onToggleTheme}
      />
    </>
  );
};
