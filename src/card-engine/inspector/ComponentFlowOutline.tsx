import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { GripVertical, X } from 'lucide-react';
import { summarizeBlock } from '../../core/editor/blockEditorMeta';
import {
  getBlockKey,
  type FlowDropHint,
  type FlowGrid,
  type FlowPath,
} from '../../core/editor/contentFlowOps';
import { getRegisteredBlockEditorMeta } from '../contentBlockRegistry';
import type { ContentFlowItem } from '../../core/types';

interface ComponentFlowOutlineProps {
  flowItems: readonly ContentFlowItem[];
  flowGrid: FlowGrid;
  blockVarNames?: Record<string, string>;
  canDragBlocks: boolean;
  selectedKey: string | null;
  onSelectKey: (key: string) => void;
  onRemoveBlock: (path: FlowPath) => void;
  onApplyDrop: (src: FlowPath, hint: FlowDropHint) => void;
  onMergeButtonToTail?: (src: FlowPath) => void;
}

interface PointerDragSession {
  path: FlowPath;
  pointerId: number;
  startX: number;
  startY: number;
  active: boolean;
}

export function ComponentFlowOutline({
  flowGrid,
  blockVarNames,
  canDragBlocks,
  selectedKey,
  onSelectKey,
  onRemoveBlock,
  onApplyDrop,
}: ComponentFlowOutlineProps) {
  const [dragPath, setDragPath] = useState<FlowPath | null>(null);
  const [dropHint, setDropHint] = useState<FlowDropHint | null>(null);
  const dragPathRef = useRef<FlowPath | null>(null);
  const dropHintRef = useRef<FlowDropHint | null>(null);
  const dragSessionRef = useRef<PointerDragSession | null>(null);
  const removeWindowListenersRef = useRef<(() => void) | null>(null);
  const onApplyDropRef = useRef(onApplyDrop);
  onApplyDropRef.current = onApplyDrop;
  const listRef = useRef<HTMLDivElement | null>(null);

  const updateDropHint = (next: FlowDropHint | null) => {
    dropHintRef.current = next;
    setDropHint(next);
  };

  const endDrag = () => {
    removeWindowListenersRef.current?.();
    removeWindowListenersRef.current = null;
    dragSessionRef.current = null;
    dragPathRef.current = null;
    dropHintRef.current = null;
    setDragPath(null);
    setDropHint(null);
    if (typeof document !== 'undefined') {
      document.body.style.cursor = '';
    }
  };

  useEffect(() => {
    return () => {
      removeWindowListenersRef.current?.();
      removeWindowListenersRef.current = null;
      dragSessionRef.current = null;
      if (typeof document !== 'undefined') {
        document.body.style.cursor = '';
      }
    };
  }, []);

  /**
   * 宽松直观的拖拽落点判定：
   * - 单项行：仅左右边缘 22%（且纵向居中）判定为并入同行左右；中间 56% 及上下边缘按中线上下直观排序
   * - 多项行：上下 25% 判定为整行前/后插行，中间 50% 判定为行内左右插位
   */
  const resolveBlockDrop = (
    clientX: number,
    clientY: number,
    rect: DOMRect,
    row: number,
    col: number,
    rowLen: number
  ): FlowDropHint => {
    const relX = (clientX - rect.left) / Math.max(1, rect.width);
    const relY = (clientY - rect.top) / Math.max(1, rect.height);

    if (rowLen > 1) {
      if (relY < 0.25) return { kind: 'row-before', row };
      if (relY > 0.75) return { kind: 'row-after', row };
      return { kind: relX < 0.5 ? 'in-row-before' : 'in-row-after', row, col };
    }

    if (relY >= 0.15 && relY <= 0.85) {
      if (relX < 0.22) return { kind: 'in-row-before', row, col };
      if (relX > 0.78) return { kind: 'in-row-after', row, col };
    }
    return { kind: relY < 0.5 ? 'row-before' : 'row-after', row };
  };

  /** 容器级兜底：拖到行间隙或首尾空白区域时，自动吸附最近行，杜绝落空 */
  const resolveContainerFallback = (clientY: number): FlowDropHint | null => {
    const container = listRef.current;
    if (!container || flowGrid.length === 0) return null;
    const rowEls = Array.from(container.querySelectorAll<HTMLElement>('[data-outline-row]'));
    if (rowEls.length === 0) return null;
    for (let i = 0; i < rowEls.length; i++) {
      const r = rowEls[i].getBoundingClientRect();
      if (clientY < r.top + r.height / 2) {
        return { kind: 'row-before', row: i };
      }
    }
    return { kind: 'row-after', row: rowEls.length - 1 };
  };

  const resolvePointerDropHint = (clientX: number, clientY: number): FlowDropHint | null => {
    const container = listRef.current;
    if (!container || flowGrid.length === 0) return null;
    const containerRect = container.getBoundingClientRect();
    if (
      clientX < containerRect.left - 24 ||
      clientX > containerRect.right + 24 ||
      clientY < containerRect.top - 16 ||
      clientY > containerRect.bottom + 16
    ) {
      return null;
    }

    const hitEl = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
    const chipEl = hitEl?.closest<HTMLElement>('[data-outline-chip]');
    if (chipEl && container.contains(chipEl)) {
      const rowEl = chipEl.closest<HTMLElement>('[data-outline-row]');
      const row = rowEl ? Number(rowEl.getAttribute('data-outline-row')) : -1;
      const chips = rowEl ? Array.from(rowEl.querySelectorAll<HTMLElement>('[data-outline-chip]')) : [];
      const col = chips.indexOf(chipEl);
      if (row >= 0 && col >= 0) {
        return resolveBlockDrop(clientX, clientY, chipEl.getBoundingClientRect(), row, col, chips.length);
      }
    }

    return resolveContainerFallback(clientY);
  };

  /**
   * 使用 Pointer Events 实现组件拖拽，不依赖浏览器原生 HTML5 Drag & Drop：
   * 鼠标、触控板和触摸屏都能稳定触发，拖动过程中实时计算行内/行间落点。
   */
  const handleChipPointerDown = (e: ReactPointerEvent<HTMLDivElement>, row: number, col: number) => {
    if (!canDragBlocks || e.button !== 0 || dragSessionRef.current) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button')) return;

    const path: FlowPath = [row, col];
    const session: PointerDragSession = {
      path,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      active: false,
    };
    dragSessionRef.current = session;

    const handleMove = (ev: PointerEvent) => {
      const cur = dragSessionRef.current;
      if (!cur || cur.pointerId !== ev.pointerId) return;
      if (!cur.active) {
        const dist = Math.hypot(ev.clientX - cur.startX, ev.clientY - cur.startY);
        if (dist < 4) return;
        cur.active = true;
        dragPathRef.current = cur.path;
        setDragPath(cur.path);
        if (typeof document !== 'undefined') {
          document.body.style.cursor = 'grabbing';
          window.getSelection?.()?.removeAllRanges();
        }
      }
      ev.preventDefault();
      updateDropHint(resolvePointerDropHint(ev.clientX, ev.clientY));
    };

    const finish = (ev: PointerEvent, commit: boolean) => {
      const cur = dragSessionRef.current;
      if (!cur || cur.pointerId !== ev.pointerId) return;
      const active = cur.active;
      const src = cur.path;
      const hint = active ? resolvePointerDropHint(ev.clientX, ev.clientY) : null;
      endDrag();
      if (commit && active && hint) {
        onApplyDropRef.current(src, hint);
      }
    };

    const removeListeners = () => {
      window.removeEventListener('pointermove', handleMove, true);
      window.removeEventListener('pointerup', handleUp, true);
      window.removeEventListener('pointercancel', handleCancel, true);
    };
    const handleUp = (ev: PointerEvent) => finish(ev, true);
    const handleCancel = (ev: PointerEvent) => finish(ev, false);

    removeWindowListenersRef.current = removeListeners;
    window.addEventListener('pointermove', handleMove, true);
    window.addEventListener('pointerup', handleUp, true);
    window.addEventListener('pointercancel', handleCancel, true);
  };

  if (flowGrid.length === 0) {
    return (
      <div className="my-2.5 rounded-xl border border-dashed border-slate-200 px-3 py-4 text-center text-xs text-slate-400">
        暂无组件，点击上方按钮添加
      </div>
    );
  }

  return (
    <div ref={listRef} className="my-2.5 space-y-2 py-0.5">
      {flowGrid.map((rowBlocks, rowIdx) => {
        const rowLen = rowBlocks.length;
        const rowLineTop = dropHint?.kind === 'row-before' && dropHint.row === rowIdx;
        const rowLineBottom = dropHint?.kind === 'row-after' && dropHint.row === rowIdx;

        return (
          <div key={rowIdx} data-outline-row={rowIdx} className="relative">
            {rowLineTop && (
              <div className="pointer-events-none absolute -top-[5px] right-1 left-1 z-20 h-[3px] rounded-full bg-blue-500 shadow-xs" />
            )}

            <div
              className="grid gap-1.5"
              style={{ gridTemplateColumns: `repeat(${rowLen}, minmax(0, 1fr))` }}
            >
              {rowBlocks.map((rawBlock, colIdx) => {
                const block = rawBlock as unknown as Record<string, unknown>;
                const path: FlowPath = [rowIdx, colIdx];
                const type = String(block.type ?? '');
                const meta = getRegisteredBlockEditorMeta(type);
                const blockKey = getBlockKey(block, path);
                const selected = selectedKey === blockKey;
                const dragging = dragPath?.[0] === rowIdx && dragPath?.[1] === colIdx;
                const lineLeft =
                  !dragging &&
                  dropHint?.kind === 'in-row-before' &&
                  dropHint.row === rowIdx &&
                  dropHint.col === colIdx;
                const lineRight =
                  !dragging &&
                  dropHint?.kind === 'in-row-after' &&
                  dropHint.row === rowIdx &&
                  dropHint.col === colIdx;

                return (
                  <div
                    key={blockKey}
                    data-outline-chip={blockKey}
                    data-outline-dragging={dragging ? 'true' : undefined}
                    onClick={() => onSelectKey(blockKey)}
                    onPointerDown={(e) => handleChipPointerDown(e, rowIdx, colIdx)}
                    className={`relative flex select-none items-center gap-2 rounded-lg border px-2.5 py-2 transition-all ${
                      canDragBlocks ? 'cursor-grab touch-none active:cursor-grabbing' : 'cursor-pointer'
                    } ${
                      dragging
                        ? 'border-blue-400 bg-blue-50/40 opacity-45'
                        : lineLeft || lineRight
                          ? 'border-blue-400 bg-blue-50/70'
                          : selected
                            ? 'border-blue-500 bg-white ring-1 ring-blue-500'
                            : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    {lineLeft && (
                      <span className="pointer-events-none absolute inset-y-1 -left-[3px] z-20 w-[3px] rounded-full bg-blue-500" />
                    )}
                    {lineRight && (
                      <span className="pointer-events-none absolute inset-y-1 -right-[3px] z-20 w-[3px] rounded-full bg-blue-500" />
                    )}

                    <GripVertical className="h-3.5 w-3.5 shrink-0 text-slate-300" />

                    {(() => {
                      const resolvedVarName =
                        (typeof block.name === 'string' && block.name.trim()) ||
                        blockVarNames?.[`${rowIdx}:${colIdx}`] ||
                        `${type || 'comp'}_${rowIdx + 1}`;
                      return (
                        <span
                          title={`${resolvedVarName} · ${summarizeBlock(block, meta)}`}
                          className="min-w-0 flex-1 truncate font-mono text-xs font-medium text-slate-800"
                        >
                          {resolvedVarName}
                        </span>
                      );
                    })()}

                    <button
                      type="button"
                      title="删除组件"
                      aria-label="删除组件"
                      draggable={false}
                      onMouseDown={(e) => e.stopPropagation()}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveBlock(path);
                      }}
                      className="shrink-0 rounded p-0.5 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>

            {rowLineBottom && (
              <div className="pointer-events-none absolute right-1 -bottom-[5px] left-1 z-20 h-[3px] rounded-full bg-blue-500 shadow-xs" />
            )}
          </div>
        );
      })}
    </div>
  );
}