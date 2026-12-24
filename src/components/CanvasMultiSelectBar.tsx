import { BookmarkPlus, Copy, Group, Trash2, Ungroup, X } from 'lucide-react';

export interface CanvasMultiSelectBarProps {
  multiSelectMode: boolean;
  selectedCount: number;
  hasGroupedSelection?: boolean;
  onGroupSelectedCards?: () => void;
  onUngroupSelectedCards?: () => void;
  onSaveGroupTemplate: () => void;
  onDuplicateSelectedGroup: () => void;
  onDeleteSelectedGroup: () => void;
  onExitMultiSelect: () => void;
}

export function CanvasMultiSelectBar({
  multiSelectMode,
  selectedCount,
  hasGroupedSelection = false,
  onGroupSelectedCards,
  onUngroupSelectedCards,
  onSaveGroupTemplate,
  onDuplicateSelectedGroup,
  onDeleteSelectedGroup,
  onExitMultiSelect,
}: CanvasMultiSelectBarProps) {
  if (!multiSelectMode && selectedCount < 2 && !hasGroupedSelection) return null;

  return (
    <div className="pointer-events-auto absolute bottom-16 left-1/2 z-30 flex -translate-x-1/2 flex-wrap items-center gap-1.5 rounded-xl border border-slate-200/90 dark:border-white/15 bg-white/95 dark:bg-[#13161E]/95 px-3 py-1.5 shadow-xl backdrop-blur-md">
      <span className="mr-1 text-xs font-semibold text-slate-700 dark:text-slate-200">
        {selectedCount > 0 ? `已选 ${selectedCount} 个组件` : '框选模式：左键拖框 · 右键(长按)退出'}
      </span>
      {onGroupSelectedCards && (
        <button
          type="button"
          disabled={selectedCount < 2}
          onClick={onGroupSelectedCards}
          className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Group className="h-3.5 w-3.5" />
          编为卡组
        </button>
      )}
      {onUngroupSelectedCards && hasGroupedSelection && (
        <button
          type="button"
          onClick={onUngroupSelectedCards}
          className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 dark:border-emerald-500/40 bg-emerald-50 dark:bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-500/25"
        >
          <Ungroup className="h-3.5 w-3.5" />
          解除卡组
        </button>
      )}
      <button
        type="button"
        disabled={selectedCount === 0}
        onClick={onSaveGroupTemplate}
        className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-40"
      >
        <BookmarkPlus className="h-3.5 w-3.5" />
        存为大模板
      </button>
      <button
        type="button"
        disabled={selectedCount === 0}
        onClick={onDuplicateSelectedGroup}
        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-white/15 bg-white dark:bg-[#181C26] px-2.5 py-1 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1D2230] disabled:cursor-not-allowed disabled:opacity-40"
      >
        <Copy className="h-3.5 w-3.5" />
        整体复制
      </button>
      <button
        type="button"
        disabled={selectedCount === 0}
        onClick={onDeleteSelectedGroup}
        className="inline-flex items-center gap-1 rounded-lg border border-rose-300 dark:border-rose-500/40 bg-rose-50 dark:bg-rose-500/15 px-2.5 py-1 text-xs font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-40"
      >
        <Trash2 className="h-3.5 w-3.5" />
        整体删除
      </button>
      {multiSelectMode && (
        <button
          type="button"
          onClick={onExitMultiSelect}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-white/15 px-2 py-1 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10"
        >
          <X className="h-3.5 w-3.5" />
          退出框选
        </button>
      )}
    </div>
  );
}
