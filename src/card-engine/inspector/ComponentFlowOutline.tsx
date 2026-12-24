import { useRef, useState, type DragEvent as ReactDragEvent } from 'react';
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
  const listRef = useRef<HTMLDivElement | null>(null);

  const updateDropHint = (next: FlowDropHint | null) => {
    dropHintRef.current = next;
    setDropHint(next);
  };

  const endDrag = () => {
    dragPathRef.current = null;
    dropHintRef.current = null;
    setDragPath(null);
    updateDropHint(null);
  };

  /**
   * 宽松直观的拖拽落点判定：
   * - 单项行：仅左右边缘 22%（且纵向居中）判定为并入同行左右；中间 56% 及上下边缘按中线上下直观排序
   * - 多项行：上下 25% 判定为整行前/后插行，中间 50% 判定为行内左右插位
   */
  const resolveBlockDrop = (
    e: ReactDragEvent<HTMLDivElement>,
    row: number,
    col: number,
    rowLen: number
  ): FlowDropHint => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
    const relY = (e.clientY - rect.top) / Math.max(1, rect.height);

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

  const handleBlockDragOver = (e: ReactDragEvent<HTMLDivElement>, row: number, col: number, rowLen: number) => {
    const src = dragPathRef.current;
    if (!src) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    if (src[0] === row && src[1] === col) {
      updateDropHint(null);
      return;
    }
    updateDropHint(resolveBlockDrop(e, row, col, rowLen));
  };

  const readDragSource = (e: ReactDragEvent<HTMLDivElement>): FlowPath | null => {
    if (dragPathRef.current) return dragPathRef.current;
    try {
      const raw = e.dataTransfer.getData('text/plain');
      const parts = raw.split(',');
      if (parts.length === 2) {
        const r = Number(parts[0]);
        const c = Number(parts[1]);
        if (Number.isInteger(r) && Number.isInteger(c)) return [r, c];
      }
    } catch {
      // ignore
    }
    return null;
  };

  const handleBlockDrop = (e: ReactDragEvent<HTMLDivElement>, row: number, col: number, rowLen: number) => {
    const src = readDragSource(e);
    if (!src) return;
    e.preventDefault();
    e.stopPropagation();
    const hint =
      e.clientX === 0 && e.clientY === 0 && dropHintRef.current
        ? dropHintRef.current
        : resolveBlockDrop(e, row, col, rowLen);
    endDrag();
    if (src[0] === row && src[1] === col) return;
    onApplyDrop(src, hint);
  };

  const handleContainerDragOver = (e: ReactDragEvent<HTMLDivElement>) => {
    if (!dragPathRef.current) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const fallback = resolveContainerFallback(e.clientY);
    if (fallback) updateDropHint(fallback);
  };

  const handleContainerDrop = (e: ReactDragEvent<HTMLDivElement>) => {
    const src = readDragSource(e);
    if (!src) return;
    e.preventDefault();
    e.stopPropagation();
    const fallback = dropHintRef.current ?? dropHint ?? resolveContainerFallback(e.clientY);
    endDrag();
    if (fallback) onApplyDrop(src, fallback);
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
                    draggable={canDragBlocks}
                    onClick={() => onSelectKey(blockKey)}
                    onDragStart={(e) => handleChipDragStart(e, rowIdx, colIdx)}
                    onDragEnd={endDrag}
                    onDragEnter={(e) => handleBlockDragOver(e, rowIdx, colIdx, rowLen)}
                    onDragOver={(e) => handleBlockDragOver(e, rowIdx, colIdx, rowLen)}
                    onDrop={(e) => handleBlockDrop(e, rowIdx, colIdx, rowLen)}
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
