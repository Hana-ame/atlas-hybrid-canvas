/**
 * @file CardSurface.tsx
 * @description card-engine 纯卡片渲染体：零 @xyflow/react、零 canvas-engine 依赖，
 * 可通过 CanvasNodeShell 插槽嵌入画布，也可在模板预览或单卡视图中独立渲染。
 */

import { memo, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Copy, History, Lock, Pin, PinOff, Settings2, Trash2, Unlock } from 'lucide-react';
import { CanvasErrorBoundary } from '../components/CanvasErrorBoundary';
import { WidgetHistoryPopover } from '../components/WidgetHistoryPopover';
import { RESERVED_WIDGET_PROP_VARS } from '../core/widgetNodeUtils';
import { resolveNodeContents } from '../core/nodeContents';
import { getContentBlockRegistryVersion, isImmersiveContentBlock, renderContentBlock, subscribeContentBlocks } from './contentBlockRegistry';
import { getActiveCanvasNodeActions } from '../core/runtime/canvasNodeActions';
import { getBuiltinBlockEditorMeta } from '../core/editor/blockEditorMeta';
import type { AnyContentBlock, ContentFlowItem } from '../core/types';
import type { WidgetNodeData } from '../core/widgetNodeTypes';

/** Computes target horizontal scrollLeft when dragging the single-line vars bar. */
export function computeHorizontalDragScrollLeft(
  startScrollLeft: number,
  startX: number,
  currentX: number
): number {
  return Math.max(0, startScrollLeft - (currentX - startX));
}

export interface CardSurfaceProps {
  data: WidgetNodeData;
  selected?: boolean;
}

function CardSurfaceInner({ data, selected }: CardSurfaceProps) {
  const {
    entity,
    nodeActions,
    onToggleLock,
    onToggleDataLock,
    onResetLocal,
    onEditTitle: _onEditTitle,
    onOpenInspector,
    onDuplicateNode,
    onDeleteNode,
    onOpenWidgetHistory,
    widgetHistoryOpen,
    widgetHistoryEntries,
    widgetHistoryLoading,
    busyButtonKey,
    mediaActive = true,
    zoneAccess,
  } = data;
  const canZoneRead = zoneAccess ? zoneAccess.canRead : true;
  const canZoneWrite = zoneAccess ? zoneAccess.canWrite : true;
  const canZoneRun = zoneAccess ? zoneAccess.canRun : true;

  const prevSelectedRef = useRef(Boolean(selected));
  useEffect(() => {
    const wasSelected = prevSelectedRef.current;
    prevSelectedRef.current = Boolean(selected);
    if (wasSelected && !selected && (entity.hasLocalOverride || entity.hasRuntimeVars)) {
      onResetLocal(entity.id);
    }
  }, [selected, entity.id, entity.hasLocalOverride, entity.hasRuntimeVars, onResetLocal]);

  const [draggingVars, setDraggingVars] = useState(false);
  const varsDragRef = useRef<{ pointerId: number; startX: number; startScrollLeft: number } | null>(null);

  const endVarsDrag = (el: HTMLDivElement, pointerId: number) => {
    if (varsDragRef.current?.pointerId !== pointerId) return;
    varsDragRef.current = null;
    setDraggingVars(false);
    try {
      if (el.hasPointerCapture?.(pointerId)) {
        el.releasePointerCapture(pointerId);
      }
    } catch {
      // ignore environments without pointer capture
    }
  };

  // 订阅 Cordis 控件注册表变更：房间级 Cordis 插件动态挂载/覆盖/卸载控件时即时刷新卡片渲染
  useSyncExternalStore(subscribeContentBlocks, getContentBlockRegistryVersion, getContentBlockRegistryVersion);

  const flowItems: ContentFlowItem[] = resolveNodeContents(entity);
  const hasContents = flowItems.length > 0;
  const isImmersiveMedia =
    flowItems.length === 1 &&
    !Array.isArray(flowItems[0]) &&
    Boolean(flowItems[0]?.type && isImmersiveContentBlock(flowItems[0].type));
  const varEntries = Object.entries(entity.effectiveVars || {}).filter(([k]) => !RESERVED_WIDGET_PROP_VARS.has(k));

  const renderLeafBlock = (block: AnyContentBlock, idx: number, inRow: boolean) =>
    renderContentBlock(block, {
      entity,
      idx,
      inRow,
      busyButtonKey,
      mediaActive,
      actions: nodeActions,
    });

  const QUICK_ADD_TYPES = ['text', 'button', 'input', 'slider', 'pad2d'] as const;
  const renderQuickAddStrip = (compact: boolean) => (
    <div
      className={`nodrag nopan flex flex-wrap items-center gap-1 ${
        compact
          ? 'mt-1 border-t border-dashed border-slate-200/80 pt-1.5 dark:border-slate-700/70'
          : 'pt-1'
      }`}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {QUICK_ADD_TYPES.map((bType) => {
        const meta = getBuiltinBlockEditorMeta(bType);
        if (!meta) return null;
        return (
          <button
            key={`${compact ? 'sel' : 'empty'}-add-${bType}`}
            type="button"
            onClick={() => {
              const actions = nodeActions ?? getActiveCanvasNodeActions();
              const created = meta.createDefault(Date.now().toString(36).slice(-4));
              actions.patchContents(entity.id, [...flowItems, created as ContentFlowItem]);
            }}
            className={`rounded border border-dashed border-slate-300 bg-slate-50/75 font-medium transition-colors hover:border-blue-400 hover:bg-blue-50 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-800/60 ${
              compact
                ? 'px-1.5 py-0.5 text-[10px] text-slate-500 dark:text-slate-400'
                : 'rounded-md px-2 py-0.5 text-[11px] text-slate-600 dark:text-slate-300'
            }`}
          >
            +{meta.label}
          </button>
        );
      })}
    </div>
  );


  return (
    <>
      {/* 顶栏：默认整栏可拖动；标题在右侧属性面板编辑 */}
      <div className="flex items-center justify-between gap-1.5 border-b border-slate-100 px-2.5 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5" title="按住拖动">
          {(!canZoneWrite || !canZoneRun) && (
            <span
              className="shrink-0 select-none rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-amber-800 dark:bg-amber-900/60 dark:text-amber-200"
              title="当前节点受分区权限锁限制"
            >
              🔒{!canZoneWrite ? '写' : ''}{!canZoneRun ? '跑' : ''}
            </span>
          )}
          {entity.category && (
            <span
              className="shrink-0 select-none rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white"
              style={{ backgroundColor: entity.color }}
            >
              {entity.category}
            </span>
          )}
          {entity.groupId && (
            <span
              className="shrink-0 select-none rounded bg-emerald-100 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200"
              title="已编入卡组：拖动任意成员整组同步移动"
            >
              卡组
            </span>
          )}
          <span className="min-w-0 flex-1 select-none truncate px-0.5 text-xs font-bold text-slate-900">
            {entity.title}
          </span>
        </div>

        {/* 平时右上角固定保留 History 与 Lock 两个常驻按钮；z-[25] 高于缩放角点热区(z-20) */}
        <div className="nodrag nopan relative z-[25] flex shrink-0 items-center gap-0.5">
          <div
            className={`absolute right-full mr-1 top-1/2 z-10 flex -translate-y-1/2 items-center gap-0.5 bg-gradient-to-r from-transparent via-white via-20% to-white dark:via-slate-900 dark:to-slate-900 pl-3 pr-0.5 transition-opacity ${
              selected
                ? 'pointer-events-auto opacity-100'
                : 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100'
            }`}
          >
            <button
              type="button"
              disabled={!canZoneWrite || Boolean(entity.locked)}
              title={
                !canZoneWrite
                  ? '分区写锁已开启，当前用户不可复制'
                  : entity.locked
                    ? '已锁定，解锁后可复制'
                    : '复制控件'
              }
              onClick={(e) => {
                e.stopPropagation();
                if (canZoneWrite && !entity.locked) onDuplicateNode(entity.id);
              }}
              className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:pointer-events-none disabled:opacity-25"
            >
              <Copy className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={Boolean(entity.locked) || !canZoneWrite}
              title={!canZoneWrite ? '分区写锁已开启，当前用户不可删除' : (entity.locked ? '已锁定，解锁后可删除' : '删除控件')}
              onClick={(e) => {
                e.stopPropagation();
                if (!entity.locked && canZoneWrite) onDeleteNode(entity.id);
              }}
              className="rounded p-1 text-slate-500 hover:bg-rose-50 hover:text-rose-600 disabled:pointer-events-none disabled:opacity-25"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            title="编辑属性 / 组件 / 端口 / 按钮"
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onOpenInspector(entity.id);
            }}
            className="rounded p-1 text-slate-500 dark:text-slate-300 hover:bg-sky-500/15 hover:text-sky-600 dark:hover:text-sky-300"
          >
            <Settings2 className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            aria-pressed={Boolean(widgetHistoryOpen)}
            title="查看控件版本历史"
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onOpenWidgetHistory(entity.id);
            }}
            className={`rounded p-1 ${
              widgetHistoryOpen
                ? 'bg-blue-50 text-blue-700'
                : 'text-slate-400 hover:bg-blue-50 hover:text-blue-700'
            }`}
          >
            <History className="h-3.5 w-3.5" />
          </button>
          {onToggleDataLock && (
            <button
              type="button"
              title={
                entity.dataLocked
                  ? '数据锁已开启：上游变动时不自动重算，也不会覆写本卡片输出（点此解除）'
                  : '开启数据锁：上游变动时不自动重算，也不会覆写本卡片输出'
              }
              onClick={(e) => {
                e.stopPropagation();
                onToggleDataLock(entity.id);
              }}
              className={`rounded p-1 ${
                entity.dataLocked
                  ? 'bg-sky-100 text-sky-700 dark:bg-sky-900/60 dark:text-sky-300'
                  : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700'
              }`}
            >
              {entity.dataLocked ? <Pin className="h-3.5 w-3.5" /> : <PinOff className="h-3.5 w-3.5" />}
            </button>
          )}
          <button
            type="button"
            title={entity.locked ? '已锁定位置（点此解锁拖动）' : '锁定控件位置（防止误拖）'}
            onClick={(e) => {
              e.stopPropagation();
              onToggleLock(entity.id);
            }}
            className={`rounded p-1 ${
              entity.locked
                ? 'bg-slate-100 text-slate-800'
                : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700'
            }`}
          >
            {entity.locked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* 主体区：默认整块正文可拖动；单 PDF 卡片自动进入零内边距沉浸铺满模式 */}
      <div
        className={
          isImmersiveMedia
            ? 'flex min-h-0 flex-1 flex-col overflow-hidden rounded-b-lg'
            : 'nowheel flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3 py-2.5'
        }
      >
        {!canZoneRead ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-amber-300/80 bg-amber-50/70 px-3 py-4 text-center text-xs text-amber-800 dark:border-amber-500/40 dark:bg-amber-950/30 dark:text-amber-200">
            <Lock className="h-4 w-4" />
            <div className="font-semibold">分区读锁已启用</div>
            <div className="text-[11px] opacity-80">当前用户无权查看此区域卡片内容</div>
          </div>
        ) : hasContents ? (
          <CanvasErrorBoundary variant="node" label={entity.title}>
            <div className={isImmersiveMedia ? 'flex min-h-0 flex-1 flex-col' : 'flex flex-col gap-2'}>
              {flowItems.map((item, idx) =>
                Array.isArray(item) ? (
                  <div key={`row-${idx}`} className="flex items-center gap-1.5">
                    {item.map((leaf, cidx) => renderLeafBlock(leaf as AnyContentBlock, cidx, true))}
                  </div>
                ) : (
                  renderLeafBlock(item as AnyContentBlock, idx, false)
                )
              )}
            </div>
          </CanvasErrorBoundary>
        ) : canZoneWrite ? (
          <div className="min-h-[36px] shrink-0 select-none rounded px-0.5 py-0.5">
            {renderQuickAddStrip(false)}
          </div>
        ) : null}
      </div>

      {/* 控件级版本历史浮窗（常驻 History 按钮触发，锚定在卡片右侧） */}
      <WidgetHistoryPopover
        open={widgetHistoryOpen}
        nodeId={entity.id}
        nodeTitle={entity.title}
        entries={widgetHistoryEntries}
        loading={widgetHistoryLoading}
        onClose={() => onOpenWidgetHistory(entity.id)}
      />
    </>
  );
}

export const CardSurface = memo(CardSurfaceInner);
