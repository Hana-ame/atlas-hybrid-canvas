import { useRef, useState, type DragEvent as ReactDragEvent } from 'react';
import { GripVertical, X } from 'lucide-react';
import { summarizeBlock } from '../../core/editor/blockEditorMeta';
import {
  getBlockKey,
  resolveFlowDropHint,
  type FlowDropGeometryRow,
  type FlowDropHint,
  type FlowGrid,
  type FlowPath,
} from '../../core/editor/contentFlowOps';
import { getRegisteredBlockEditorMeta } from '../../canvas/contentBlockRegistry';
import type { ContentFlowItem } from '../../core/types';

interface ComponentFlowOutlineProps {
  flowItems: readonly ContentFlowItem[];
  flowGrid: FlowGrid;
  canDragBlocks: boolean;
  selectedKey: string | null;
  onSelectKey: (key: string) => void;
  onRemoveBlock: (path: FlowPath) => void;
  onApplyDrop: (src: FlowPath, hint: FlowDropHint) => void;
  onMergeButtonToTail?: (src: FlowPath) => void;
}

export function ComponentFlowOutline({
  flowGrid,
  canDragBlocks,
  selectedKey,
  onSelectKey,
  onRemoveBlock,
  onApplyDrop,
}: ComponentFlowOutlineProps) {
  const [dragPath, setDragPath] = useState<FlowPath | null>(null);
  const [dropHint, setDropHint] = useState<FlowDropHint | null>(null);
  const dragPathRef = useRef<FlowPath | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const endDrag = () => {
    dragPathRef.current = null;
    setDragPath(null);
    setDropHint(null);
  };

  /** 读取所有行与组件的实际屏幕坐标，交给纯函数做宽松落点判定 */
  const readDropGeometry = (): FlowDropGeometryRow[] => {
    const container = listRef.current;
    if (!container) return [];
    return Array.from(container.querySelectorAll<HTMLElement>('[data-outline-row]')).map((rowEl) => {
      const rowRect = rowEl.getBoundingClientRect();
      const blocks = Array.from(rowEl.querySelectorAll<HTMLElement>('[data-outline-chip]')).map((chipEl) => {
        const chipRect = chipEl.getBoundingClientRect();
        return { left: chipRect.left, width: chipRect.width };
      });
      return {
        top: rowRect.top,
        height: rowRect.height,
        left: rowRect.left,
        width: rowRect.width,
        blocks,
      };
    });
  };

  const handleChipDragStart = (e: ReactDragEvent<HTMLDivElement>, row: number, col: number) => {
    if (!canDragBlocks) return;
    dragPathRef.current = [row, col];
    setDragPath([row, col]);
    e.dataTransfer.effectAllowed = 'move';
    try {
      e.dataTransfer.setData('text/plain', `${row},${col}`);
    } catch {
      // ignore sandbox dataTransfer restriction
    }
  };

  const handleContainerDragOver = (e: ReactDragEvent<HTMLDivElement>) => {
    if (!dragPathRef.current) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDropHint(resolveFlowDropHint(readDropGeometry(), e.clientX, e.clientY));
  };

  const handleContainerDrop = (e: ReactDragEvent<HTMLDivElement>) => {
    const src = dragPathRef.current;
    if (!src) return;
    e.preventDefault();
    const hint = resolveFlowDropHint(readDropGeometry(), e.clientX, e.clientY) ?? dropHint;
    endDrag();
    if (hint) onApplyDrop(src, hint);
  };

  if (flowGrid.length === 0) {
    return (
      <div className="my-2.5 rounded-xl border border-dashed border-slate-200 px-3 py-4 text-center text-xs text-slate-400">
        暂无组件，点击上方按钮添加
      </div>
    );
  }

  return (
    <div
      ref={listRef}
      onDragOver={handleContainerDragOver}
      onDrop={handleContainerDrop}
      className="my-2.5 space-y-2 py-0.5"
    >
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
                    draggable={canDragBlocks}
                    onClick={() => onSelectKey(blockKey)}
                    onDragStart={(e) => handleChipDragStart(e, rowIdx, colIdx)}
                    onDragEnd={endDrag}
                    className={`relative flex select-none items-center gap-2 rounded-lg border px-2.5 py-2 transition-all ${
                      canDragBlocks ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'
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

                    <span className="min-w-0 flex-1 truncate text-xs text-slate-800">
                      {summarizeBlock(block, meta)}
                    </span>

                    <button
                      type="button"
                      title="删除组件"
                      aria-label="删除组件"
                      draggable={false}
                      onMouseDown={(e) => e.stopPropagation()}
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