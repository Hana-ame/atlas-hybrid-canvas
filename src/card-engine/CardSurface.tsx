/**
 * @file CardSurface.tsx
 * @description card-engine 纯卡片渲染体：零 @xyflow/react、零 canvas-engine 依赖，
 * 可通过 CanvasNodeShell 插槽嵌入画布，也可在模板预览或单卡视图中独立渲染。
 */

import { memo, useRef, useState, useSyncExternalStore } from 'react';
import { Copy, History, Lock, Pin, PinOff, Save, Settings2, Trash2, Unlock } from 'lucide-react';
import { CanvasErrorBoundary } from '../components/CanvasErrorBoundary';
import { WidgetHistoryPopover } from '../components/WidgetHistoryPopover';
import { CardWorkflowBar } from './CardWorkflowBar';
import { RESERVED_WIDGET_PROP_VARS, parseTaskLine, toggleTaskLine } from '../core/widgetNodeUtils';
import { getContentBlockRegistryVersion, isImmersiveContentBlock, renderContentBlock, subscribeContentBlocks } from './contentBlockRegistry';
import { getActiveCanvasNodeActions } from '../core/runtime/canvasNodeActions';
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
    onRunButton,
    nodeActions,
    onToggleLock,
    onToggleDataLock,
    onResetLocal,
    onEditTitle: _onEditTitle,
    onEditBody,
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

  const rawContents = entity.effectiveVars?.contents;
  const flowItems: ContentFlowItem[] = Array.isArray(rawContents) ? (rawContents as ContentFlowItem[]) : [];
  const hasScriptContents = flowItems.length > 0;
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
          {entity.computeMode === 'task' && (
            <span
              className="shrink-0 select-none rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-amber-800 dark:bg-amber-900/50 dark:text-amber-200"
              title="显式任务节点：上游变动仅标记已过期，需手动触发运行"
            >
              任务
            </span>
          )}
          {entity.stale && (
            <span
              className="shrink-0 select-none rounded bg-rose-100 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-rose-700 dark:bg-rose-900/60 dark:text-rose-200"
              title="上游数据已变动，请手动重新运行此任务节点"
            >
              已过期
            </span>
          )}
          <span className="min-w-0 flex-1 select-none truncate px-0.5 text-xs font-bold text-slate-900">
            {entity.title}
          </span>
        </div>

        {/* 平时右上角固定保留 History 与 Lock 两个常驻按钮；z-[25] 高于缩放角点热区(z-20) */}
        <div className="nodrag nopan relative z-[25] flex shrink-0 items-center gap-0.5">
          <div
            className={`absolute right-12 mr-6 top-1/2 z-10 flex -translate-y-1/2 items-center gap-0.5 bg-gradient-to-r from-transparent via-white via-20% to-white dark:via-slate-900 dark:to-slate-900 pl-3 pr-0.5 transition-opacity ${
              selected
                ? 'pointer-events-auto opacity-100'
                : 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100'
            }`}
          >
            {(entity.hasLocalOverride || entity.hasRuntimeVars) && (
              <button
                type="button"
                title="将当前画布内容保存并发布到后端蓝图，覆盖后端当前保存的版本"
                onClick={(e) => {
                  e.stopPropagation();
                  onResetLocal(entity.id);
                }}
                className="flex items-center gap-0.5 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-amber-800 hover:bg-amber-100 dark:bg-amber-950/90 dark:text-amber-200 dark:border dark:border-amber-500/40 dark:hover:bg-amber-900/80"
              >
                <Save className="h-3 w-3" />
                保存到后端
              </button>
            )}

            <button
              type="button"
              title="复制控件"
              onClick={(e) => {
                e.stopPropagation();
                onDuplicateNode(entity.id);
              }}
              className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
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
        ) : hasScriptContents ? (
          <CanvasErrorBoundary variant="node" label={entity.title}>
            <div className={isImmersiveMedia ? 'flex min-h-0 flex-1 flex-col' : 'flex flex-col gap-2'}>
              {flowItems.map((item, idx) =>
                Array.isArray(item) ? (
                  <div key={`row-${idx}`} className="flex items-center gap-1.5">
                    {item.map((leaf, cidx) => renderLeafBlock(leaf, cidx, true))}
                  </div>
                ) : (
                  renderLeafBlock(item, idx, false)
                )
              )}
            </div>
          </CanvasErrorBoundary>
        ) : (
          <>
            <div
              title="按住拖动（支持 - [] / - [ ] / - [x] 复选框）"
              className="min-h-[36px] shrink-0 select-none break-words rounded px-0.5 py-0.5 text-xs leading-relaxed text-slate-600"
            >
              {entity.body ? (
                <div className="flex flex-col gap-0.5">
                  {entity.body.split('\n').map((line, lineIdx) => {
                    const task = parseTaskLine(line);
                    if (task) {
                      return (
                        <div
                          key={`line-${lineIdx}`}
                          role="checkbox"
                          aria-checked={task.checked}
                          tabIndex={0}
                          onMouseDown={(e) => e.stopPropagation()}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            onEditBody(entity.id, toggleTaskLine(entity.body, lineIdx));
                          }}
                          onKeyDown={(e) => {
                            if (e.key === ' ' || e.key === 'Enter') {
                              e.preventDefault();
                              e.stopPropagation();
                              onEditBody(entity.id, toggleTaskLine(entity.body, lineIdx));
                            }
                          }}
                          className="nodrag nopan flex cursor-pointer items-start gap-2 rounded px-1 py-0.5 transition-colors hover:bg-slate-100/90"
                          style={{ paddingLeft: task.indent.length * 6 + 4 }}
                        >
                          <span
                            aria-hidden="true"
                            className={`mt-[2px] inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                              task.checked
                                ? 'border-blue-600 bg-blue-600 text-white'
                                : 'border-slate-400 bg-white text-transparent hover:border-blue-500'
                            }`}
                          >
                            <svg viewBox="0 0 12 12" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                              <polyline points="2.2 6.2 4.8 8.8 9.8 3.2" />
                            </svg>
                          </span>
                          <span
                            className={`min-w-0 flex-1 whitespace-pre-wrap break-words ${
                              task.checked ? 'text-slate-400 line-through' : 'text-slate-700'
                            }`}
                          >
                            {task.label || '\u00A0'}
                          </span>
                        </div>
                      );
                    }
                    return (
                      <div key={`line-${lineIdx}`} className="min-h-[1.25em] whitespace-pre-wrap break-words">
                        {line || '\u00A0'}
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>

            {entity.buttons && entity.buttons.length > 0 && (
              <div className="flex shrink-0 flex-wrap gap-1.5">
                {entity.buttons.map((btn, btnIdx) =>
                  renderContentBlock(
                    {
                      type: 'button',
                      id: btn.id,
                      label: btn.label,
                      variant: btn.variant,
                      icon: btn.actionType === 'proxy_http' ? 'globe' : 'play',
                    },
                    {
                      entity,
                      idx: btnIdx,
                      inRow: false,
                      busyButtonKey,
                      mediaActive,
                      actions: {
                        ...(nodeActions ?? getActiveCanvasNodeActions()),
                        triggerClick: (nodeId) => onRunButton(nodeId, btn),
                      },
                    }
                  )
                )}
              </div>
            )}

            </>
        )}
      </div>

      {!hasScriptContents && (varEntries.length > 0 || (entity.buttons && entity.buttons.length > 0)) && (
        <div
          className={`nodrag nopan nowheel vars-scroll-row flex h-8 shrink-0 select-none items-center gap-1.5 overflow-x-auto overflow-y-hidden rounded-b-lg border-t border-slate-100 bg-slate-50/75 dark:border-slate-800 dark:bg-slate-900/90 px-3 ${
            varEntries.length > 0 ? (draggingVars ? 'cursor-grabbing' : 'cursor-grab') : ''
          }`}
          onPointerDown={(e) => {
            if (e.button !== 0 || varEntries.length === 0) return;
            const el = e.currentTarget;
            if (el.scrollWidth <= el.clientWidth) return;
            const rect = el.getBoundingClientRect();
            if (rect.height > 0 && e.clientY > rect.top + el.clientTop + el.clientHeight) return;
            varsDragRef.current = {
              pointerId: e.pointerId,
              startX: e.clientX,
              startScrollLeft: el.scrollLeft,
            };
            setDraggingVars(true);
            try {
              el.setPointerCapture?.(e.pointerId);
            } catch {
              // ignore environments without pointer capture
            }
          }}
          onPointerMove={(e) => {
            const drag = varsDragRef.current;
            if (!drag || drag.pointerId !== e.pointerId) return;
            e.currentTarget.scrollLeft = computeHorizontalDragScrollLeft(
              drag.startScrollLeft,
              drag.startX,
              e.clientX
            );
          }}
          onPointerUp={(e) => endVarsDrag(e.currentTarget, e.pointerId)}
          onPointerCancel={(e) => endVarsDrag(e.currentTarget, e.pointerId)}
          onLostPointerCapture={(e) => endVarsDrag(e.currentTarget, e.pointerId)}
          onWheel={(e) => {
            const el = e.currentTarget;
            if (el.scrollWidth > el.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
              el.scrollLeft += e.deltaY;
              e.preventDefault();
            }
          }}
          title="按住左右拖动或滚轮查看变量 (vars)"
        >
          {varEntries.length > 0 ? (
            varEntries.map(([k, v]) => (
              <span
                key={k}
                className="shrink-0 select-none whitespace-nowrap rounded border border-slate-200/80 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                {k}={typeof v === 'object' ? JSON.stringify(v) : String(v)}
              </span>
            ))
          ) : (
            <span className="shrink-0 select-none whitespace-nowrap font-mono text-[10px] text-slate-400">
              vars: 暂无
            </span>
          )}
        </div>
      )}

      {/* Card-Native 顶层工作流状态条（静态卡片默认隐藏，受 Zone ACL canRun 约束） */}
      <CardWorkflowBar entity={entity} canRun={canZoneRun} />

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
