/**
 * @file WidgetNode.tsx
 * @description React Flow 控件节点组件。
 * 交互规范：
 * - 默认按住卡片任意非按钮区域均可直接拖动，双击标题或正文进入原地编辑（Esc/失焦退出）；
 * - 支持多入/出箭头端口动态排布（变动后自动调用 useUpdateNodeInternals 刷新锚点）；
 * - 当 entity.script 产出 vars.contents 时，自动切换为声明式流式 UI（文本、按钮、原生输入框与水平行）。
 */

import { memo, useEffect, useRef, useState } from 'react';
import { Handle, Position, useUpdateNodeInternals, type NodeProps } from '@xyflow/react';
import { Copy, Globe, History, Loader2, Lock, Pin, PinOff, Play, RotateCcw, Settings2, Trash2, Unlock } from 'lucide-react';
import { CanvasErrorBoundary, SmartNodeResizer, WidgetHistoryPopover } from './widgetNodeChrome';
import { RESERVED_WIDGET_PROP_VARS, parseTaskLine, toggleTaskLine } from '../core/widgetNodeUtils';
import { DEFAULT_INPUT_PORTS, DEFAULT_OUTPUT_PORTS } from '../core/graph/edgePath';
import { IMMERSIVE_BLOCK_TYPES, renderContentBlock } from './contentBlockRegistry';
import type { RoomHistoryEntryItem } from '../core/types';
import type {
  ContentFlowItem,
  ContentLeafBlock,
  EffectiveBlueprintNode,
  WidgetButtonSpec,
} from '../core/types';

export interface WidgetNodeData extends Record<string, unknown> {
  entity: EffectiveBlueprintNode;
  onRunButton: (nodeId: string, btn: WidgetButtonSpec) => void;
  onRunScriptClick: (nodeId: string, buttonId: string) => void;
  onScriptInputChange: (nodeId: string, bindKey: string, value: string) => void;
  onSliderChange?: (nodeId: string, bindKey: string, value: number) => void;
  onSliderCommit?: (nodeId: string, bindKey: string, value: number) => void;
  onPad2DChange?: (nodeId: string, bindX: string, x: number, bindY: string, y: number) => void;
  onPad2DCommit?: (nodeId: string, bindX: string, x: number, bindY: string, y: number) => void;
  onImageButtonTrigger?: (nodeId: string, buttonId: string, bindKey: string, nextIsOn: boolean, toggle: boolean) => void;
  onBatchUpdateVars?: (nodeId: string, patch: Record<string, unknown>, notifyDownstream?: boolean) => void;
  onScriptInputSubmit: (nodeId: string, inputId: string, value: string) => void;
  onToggleLock: (nodeId: string) => void;
  onToggleDataLock?: (nodeId: string) => void;
  onResetLocal: (nodeId: string) => void;
  onEditTitle: (nodeId: string, nextTitle: string) => void;
  onEditBody: (nodeId: string, nextBody: string) => void;
  onResizeNode: (nodeId: string, width: number, height: number, x?: number, y?: number) => void;
  onOpenInspector: (nodeId: string) => void;
  onDuplicateNode: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onOpenWidgetHistory: (nodeId: string) => void;
  widgetHistoryOpen: boolean;
  widgetHistoryEntries: RoomHistoryEntryItem[];
  widgetHistoryLoading: boolean;
  busyButtonKey: string | null;
  mediaActive?: boolean;
  hoverHighlightRole?: 'self' | 'upstream' | 'downstream' | 'both' | 'dimmed';
  zoneAccess?: { canRead: boolean; canWrite: boolean; canRun: boolean; matchedZoneIds?: string[] };
}

/** Computes target horizontal scrollLeft when dragging the single-line vars bar. */
export function computeHorizontalDragScrollLeft(
  startScrollLeft: number,
  startX: number,
  currentX: number
): number {
  return Math.max(0, startScrollLeft - (currentX - startX));
}

const VARIANT_CLASSES: Record<string, string> = {
  primary: 'bg-slate-900 text-white hover:bg-slate-700',
  secondary: 'bg-slate-100 text-slate-800 hover:bg-slate-200 border border-slate-200',
  success: 'bg-emerald-700 text-white hover:bg-emerald-800',
  danger: 'bg-rose-700 text-white hover:bg-rose-800',
};

function WidgetNodeInner({ data, selected }: NodeProps) {
  const {
    entity,
    onRunButton,
    onRunScriptClick,
    onScriptInputChange,
    onSliderChange,
    onSliderCommit,
    onPad2DChange,
    onPad2DCommit,
    onImageButtonTrigger,
    onBatchUpdateVars,
    onScriptInputSubmit,
    onToggleLock,
    onToggleDataLock,
    onResetLocal,
    onEditTitle,
    onEditBody,
    onResizeNode,
    onOpenInspector,
    onDuplicateNode,
    onDeleteNode,
    onOpenWidgetHistory,
    widgetHistoryOpen,
    widgetHistoryEntries,
    widgetHistoryLoading,
    busyButtonKey,
    mediaActive = true,
    hoverHighlightRole,
    zoneAccess,
  } = data as WidgetNodeData;
  const canZoneRead = zoneAccess ? zoneAccess.canRead : true;
  const canZoneWrite = zoneAccess ? zoneAccess.canWrite : true;
  const canZoneRun = zoneAccess ? zoneAccess.canRun : true;

  // 默认单击/按住整卡可拖动，双击标题或正文才进入编辑态！
  const [editingTitle, setEditingTitle] = useState(false);
  const [editingBody, setEditingBody] = useState(false);
  const [liveSize, setLiveSize] = useState<{ width: number; height: number } | null>(null);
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
  const displayWidth = liveSize ? liveSize.width : entity.width;
  const displayHeight = liveSize ? liveSize.height : entity.height;

  const updateNodeInternals = useUpdateNodeInternals();
  const inputPorts = entity.inputPorts !== undefined ? entity.inputPorts : DEFAULT_INPUT_PORTS;
  const outputPorts = entity.outputPorts !== undefined ? entity.outputPorts : DEFAULT_OUTPUT_PORTS;
  const portSignature = `${inputPorts.map((p) => p.id).join(',')}|${outputPorts.map((p) => p.id).join(',')}`;

  useEffect(() => {
    updateNodeInternals(entity.id);
  }, [entity.id, portSignature, entity.width, entity.height, updateNodeInternals]);

  // 取消选中时自动退出编辑态
  useEffect(() => {
    if (!selected) {
      setEditingTitle(false);
      setEditingBody(false);
    }
  }, [selected]);

  const rawContents = entity.effectiveVars?.contents;
  const flowItems: ContentFlowItem[] = Array.isArray(rawContents) ? (rawContents as ContentFlowItem[]) : [];
  const hasScriptContents = flowItems.length > 0;
  const isImmersiveMedia =
    flowItems.length === 1 &&
    !Array.isArray(flowItems[0]) &&
    Boolean(flowItems[0]?.type && IMMERSIVE_BLOCK_TYPES.has(flowItems[0].type));
  const varEntries = Object.entries(entity.effectiveVars || {}).filter(([k]) => !RESERVED_WIDGET_PROP_VARS.has(k));

  const renderLeafBlock = (block: ContentLeafBlock, idx: number, inRow: boolean) =>
    renderContentBlock(block, {
      entity,
      idx,
      inRow,
      busyButtonKey,
      mediaActive,
      onRunScriptClick,
      onScriptInputChange,
      onSliderChange,
      onSliderCommit,
      onPad2DChange,
      onPad2DCommit,
      onImageButtonTrigger,
      onBatchUpdateVars,
      onScriptInputSubmit,
    });

  return (
    <div
      data-hover-role={hoverHighlightRole ?? undefined}
      className={`group relative flex h-full w-full flex-col rounded-xl border bg-white/95 dark:bg-[#13161E]/95 shadow-sm dark:shadow-[0_10px_30px_rgba(0,0,0,0.45)] ${
        liveSize ? 'transition-[box-shadow,border-color,opacity]' : 'transition-[width,height,box-shadow,border-color,opacity]'
      } duration-150 ease-out hover:shadow-md ${
        entity.locked ? 'cursor-default ring-1 ring-slate-300 dark:ring-slate-700' : 'cursor-grab active:cursor-grabbing'
      } ${
        selected
          ? 'ring-2 ring-sky-400/60 dark:border-sky-400/70 shadow-[0_0_24px_rgba(56,189,248,0.18)] z-10'
          : hoverHighlightRole === 'self'
            ? 'ring-2 ring-sky-500/80 dark:border-sky-400 shadow-[0_0_24px_rgba(14,165,233,0.26)] z-20'
            : hoverHighlightRole === 'upstream'
              ? 'ring-2 ring-emerald-500/75 dark:border-emerald-400/80 shadow-[0_0_20px_rgba(16,185,129,0.22)] z-10'
              : hoverHighlightRole === 'downstream'
                ? 'ring-2 ring-indigo-500/75 dark:border-indigo-400/80 shadow-[0_0_20px_rgba(99,102,241,0.22)] z-10'
                : hoverHighlightRole === 'both'
                  ? 'ring-2 ring-violet-500/75 dark:border-violet-400/80 shadow-[0_0_20px_rgba(139,92,246,0.22)] z-10'
                  : hoverHighlightRole === 'dimmed'
                    ? 'border-slate-200/90 dark:border-white/10 opacity-35'
                    : 'border-slate-200/90 dark:border-white/10'
      }`}
      style={{
        width: displayWidth,
        height: displayHeight,
        borderTopColor: entity.color,
        borderTopWidth: 3,
      }}
    >
      <SmartNodeResizer
        isVisible={Boolean(selected) && !entity.locked && canZoneWrite}
        minWidth={220}
        minHeight={120}
        lineClassName="!border-blue-500"
        handleClassName="!rounded-sm !border-2 !border-blue-600 !bg-white dark:!bg-slate-900 shadow-sm"
        onResize={(_ev, params) => {
          setLiveSize({ width: Math.round(params.width), height: Math.round(params.height) });
        }}
        onResizeEnd={(_ev, params) => {
          const w = Math.round(params.width);
          const h = Math.round(params.height);
          const nextX = Math.round(params.x);
          const nextY = Math.round(params.y);
          setLiveSize(null);
          onResizeNode(entity.id, w, h, nextX, nextY);
        }}
      />

      {liveSize && (
        <div className="pointer-events-none absolute -bottom-7 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-full bg-slate-900/90 px-2.5 py-0.5 font-mono text-[11px] font-medium text-white shadow">
          {liveSize.width} × {liveSize.height}
        </div>
      )}

      {inputPorts.map((port, idx) => {
        const topPct = `${((idx + 1) / (inputPorts.length + 1)) * 100}%`;
        const showHandle = Boolean(selected) || hoverHighlightRole === 'self';
        return (
          <div key={port.id} className="pointer-events-none">
            <Handle
              id={port.id}
              type="target"
              position={Position.Left}
              title={port.label || port.id}
              style={{ top: topPct }}
              className={`pointer-events-auto !h-3.5 !w-3.5 !border-2 !border-white dark:!border-[#13161E] !bg-slate-400 dark:!bg-slate-500 transition-[transform,opacity] duration-150 hover:!scale-125 hover:!bg-sky-400 ${showHandle ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}
            />
            {port.label && (
              <span
                style={{ top: topPct }}
                className="pointer-events-none absolute right-full z-20 mr-2.5 -translate-y-1/2 whitespace-nowrap select-none rounded bg-white/95 dark:bg-[#181C26]/95 px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-600 dark:text-slate-300 opacity-0 shadow-xs ring-1 ring-slate-200/80 dark:ring-white/10 transition-opacity group-hover:opacity-100"
              >
                {port.label}
              </span>
            )}
          </div>
        );
      })}

      {outputPorts.map((port, idx) => {
        const topPct = `${((idx + 1) / (outputPorts.length + 1)) * 100}%`;
        const showHandle = Boolean(selected) || hoverHighlightRole === 'self';
        return (
          <div key={port.id} className="pointer-events-none">
            <Handle
              id={port.id}
              type="source"
              position={Position.Right}
              title={port.label || port.id}
              style={{ top: topPct }}
              className={`pointer-events-auto !h-3.5 !w-3.5 !border-2 !border-white dark:!border-[#13161E] !bg-sky-500 transition-[transform,opacity] duration-150 hover:!scale-125 hover:!bg-teal-400 ${showHandle ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}
            />
            {port.label && (
              <span
                style={{ top: topPct }}
                className="pointer-events-none absolute left-full z-20 ml-2.5 -translate-y-1/2 whitespace-nowrap select-none rounded bg-white/95 dark:bg-[#181C26]/95 px-1.5 py-0.5 font-mono text-[10px] font-medium text-sky-700 dark:text-sky-300 opacity-0 shadow-xs ring-1 ring-sky-200/80 dark:ring-sky-500/25 transition-opacity group-hover:opacity-100"
              >
                {port.label}
              </span>
            )}
          </div>
        );
      })}

      {/* 顶栏：默认整栏可拖动，双击标题进入编辑 */}
      <div className="flex items-center justify-between gap-1.5 border-b border-slate-100 px-2.5 py-2">
        <div
          className="flex min-w-0 flex-1 items-center gap-1.5"
          onDoubleClick={(e) => {
            e.stopPropagation();
            if (canZoneWrite) setEditingTitle(true);
          }}
          title="按住拖动 · 双击编辑标题"
        >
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
          {editingTitle ? (
            <input
              type="text"
              autoFocus
              value={entity.title}
              onMouseDown={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onChange={(e) => onEditTitle(entity.id, e.target.value)}
              onBlur={() => setEditingTitle(false)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === 'Escape') setEditingTitle(false);
              }}
              className="nodrag nopan nowheel min-w-0 flex-1 rounded border border-blue-400 bg-white px-1.5 py-0.5 text-xs font-bold text-slate-900 outline-none"
            />
          ) : (
            <span className="min-w-0 flex-1 select-none truncate px-0.5 text-xs font-bold text-slate-900">
              {entity.title}
            </span>
          )}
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
                title="还原为后端默认"
                onClick={(e) => {
                  e.stopPropagation();
                  onResetLocal(entity.id);
                }}
                className="flex items-center gap-0.5 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap text-amber-800 hover:bg-amber-100 dark:bg-amber-950/90 dark:text-amber-200 dark:border dark:border-amber-500/40 dark:hover:bg-amber-900/80"
              >
                <RotateCcw className="h-3 w-3" />
                还原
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
            title="编辑属性 / 统一脚本 / 端口 / 按钮"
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
                  ? '数据锁已开启（Pin：冻结输出防上游/轮询覆写，点此解除；也可在脚本中改 vars.dataLocked）'
                  : '开启数据锁（Pin 当前数据与输出，与位置锁独立）'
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
            {editingBody ? (
              <textarea
                autoFocus
                value={entity.body}
                onMouseDown={(e) => e.stopPropagation()}
                onPointerDown={(e) => e.stopPropagation()}
                onChange={(e) => onEditBody(entity.id, e.target.value)}
                onBlur={() => setEditingBody(false)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setEditingBody(false);
                }}
                rows={4}
                placeholder="输入正文内容（按 Esc 或点外部完成）…"
                className="nodrag nopan nowheel w-full flex-1 resize-y rounded border border-blue-400 bg-white p-1.5 text-xs leading-relaxed text-slate-700 outline-none"
              />
            ) : (
              <div
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  if (canZoneWrite) setEditingBody(true);
                }}
                title="按住拖动 · 双击编辑正文（支持 - [] / - [ ] / - [x] 复选框）"
                className="min-h-[36px] shrink-0 select-none break-words rounded px-0.5 py-0.5 text-xs leading-relaxed text-slate-600 hover:bg-slate-50/70"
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
                ) : (
                  <span className="text-slate-400">双击编辑正文…</span>
                )}
              </div>
            )}

            {entity.buttons && entity.buttons.length > 0 && (
              <div className="flex shrink-0 flex-wrap gap-1.5">
                {entity.buttons.map((btn) => {
                  const btnKey = `${entity.id}:${btn.id}`;
                  const isBusy = busyButtonKey === btnKey;
                  const cls = VARIANT_CLASSES[btn.variant ?? 'primary'] ?? VARIANT_CLASSES.primary;
                  return (
                    <button
                      key={btn.id}
                      type="button"
                      disabled={isBusy}
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        onRunButton(entity.id, btn);
                      }}
                      className={`nodrag nopan inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium disabled:opacity-50 ${cls}`}
                    >
                      {isBusy ? (
                        <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                      ) : btn.actionType === 'proxy_http' ? (
                        <Globe className="h-3 w-3 shrink-0" />
                      ) : (
                        <Play className="h-3 w-3 shrink-0" />
                      )}
                      {btn.label}
                    </button>
                  );
                })}
              </div>
            )}

            {!editingBody && (
              <div
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setEditingBody(true);
                }}
                title="双击编辑正文"
                className="min-h-0 flex-1"
              />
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

      {/* 控件级版本历史浮窗（常驻 History 按钮触发，锚定在卡片右侧） */}
      <WidgetHistoryPopover
        open={widgetHistoryOpen}
        nodeId={entity.id}
        nodeTitle={entity.title}
        entries={widgetHistoryEntries}
        loading={widgetHistoryLoading}
        onClose={() => onOpenWidgetHistory(entity.id)}
      />
    </div>
  );
}

export const WidgetNode = memo(WidgetNodeInner);
