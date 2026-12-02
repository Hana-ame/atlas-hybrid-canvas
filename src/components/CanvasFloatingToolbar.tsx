import React from 'react';
import { Maximize2, ZoomIn, ZoomOut, Map as MapIcon, Layers, Sun, Moon, Terminal } from 'lucide-react';

export interface CanvasFloatingToolbarProps {
  zoom: number;
  lod: string;
  showMinimap: boolean;
  annotationEditMode: boolean;
  showDiagnostics: boolean;
  isDark: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFitView: () => void;
  onToggleMinimap: () => void;
  onToggleAnnotationMode: () => void;
  onToggleDiagnostics: () => void;
  onToggleTheme: () => void;
}

export const CanvasFloatingToolbar: React.FC<CanvasFloatingToolbarProps> = ({
  zoom,
  lod,
  showMinimap,
  annotationEditMode,
  showDiagnostics,
  isDark,
  onZoomIn,
  onZoomOut,
  onFitView,
  onToggleMinimap,
  onToggleAnnotationMode,
  onToggleDiagnostics,
  onToggleTheme,
}) => {
  return (
    <div className="pointer-events-auto absolute bottom-4 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1 rounded-full border border-slate-200/90 dark:border-white/10 bg-white/92 dark:bg-[#13161E]/92 px-2 py-1.5 shadow-xl backdrop-blur-md">
      <button
        type="button"
        onClick={onZoomOut}
        title="缩小"
        className="rounded-full p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10"
      >
        <ZoomOut className="h-3.5 w-3.5" />
      </button>
      <span className="font-mono-tabular min-w-[44px] text-center text-[11px] font-semibold text-slate-700 dark:text-slate-200">
        {Math.round(zoom * 100)}%
      </span>
      <button
        type="button"
        onClick={onZoomIn}
        title="放大"
        className="rounded-full p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10"
      >
        <ZoomIn className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onClick={onFitView}
        title="适配视图 (F / 0)"
        className="rounded-full p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10"
      >
        <Maximize2 className="h-3.5 w-3.5" />
      </button>

      <div className="mx-1 h-4 w-px bg-slate-200 dark:bg-white/10" />

      <button
        type="button"
        onClick={onToggleMinimap}
        title="切换小地图"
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
        className="rounded-full p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10"
      >
        {isDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
      </button>
      <button
        type="button"
        onClick={onToggleDiagnostics}
        title={`工程诊断 (${lod})`}
        className={`rounded-full p-1.5 transition-colors ${
          showDiagnostics
            ? 'bg-emerald-500/20 text-emerald-600 dark:text-emerald-300'
            : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10'
        }`}
      >
        <Terminal className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};
