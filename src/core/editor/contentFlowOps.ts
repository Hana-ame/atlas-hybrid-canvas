/**
 * @file src/core/editor/contentFlowOps.ts
 * @description 纯无状态二维声明式组件流（ContentFlowItem[]）编辑与排序运算引擎。
 * 供检查器大纲、属性编辑与单测复用，不依赖 React 或任何画布运行时状态。
 */
import type { AnyContentBlock, ContentFlowItem } from '../types';

export type FlowGrid = AnyContentBlock[][];
export type FlowPath = readonly [row: number, col: number];

/** 统一组件声明拖拽落点：行前/行后独立成行、行内前后并入同一行、追加到虚线行末尾 */
export type FlowDropHint =
  | { kind: 'row-before'; row: number }
  | { kind: 'row-after'; row: number }
  | { kind: 'in-row-before'; row: number; col: number }
  | { kind: 'in-row-after'; row: number; col: number }
  | { kind: 'row-append'; row: number };

/** 将 ContentFlowItem[] 规范化为二维网格（每行 1 个或多个并排块） */
export function toFlowGrid(items: readonly ContentFlowItem[]): FlowGrid {
  const grid: FlowGrid = [];
  for (const item of items) {
    if (Array.isArray(item)) {
      const row = item.filter((b): b is AnyContentBlock => Boolean(b && typeof b === 'object'));
      if (row.length > 0) grid.push([...row]);
    } else if (item && typeof item === 'object') {
      grid.push([item]);
    }
  }
  return grid;
}

/** 将二维网格折叠回 ContentFlowItem[]（单元素行还原为独立块，多元素行保持数组） */
export function fromFlowGrid(grid: readonly (readonly AnyContentBlock[])[]): ContentFlowItem[] {
  const out: ContentFlowItem[] = [];
  for (const row of grid) {
    if (row.length === 1) {
      out.push(row[0]);
    } else if (row.length > 1) {
      out.push([...row]);
    }
  }
  return out;
}

/** 获取某个块的稳定展示键（优先 block.id，回退路径坐标） */
export function getBlockKey(block: Record<string, unknown>, path: FlowPath): string {
  const id = typeof block.id === 'string' ? block.id.trim() : '';
  return id ? `id:${id}` : `pos:${path[0]}-${path[1]}`;
}

/** 根据稳定键在网格中查找路径 */
export function findPathByBlockKey(grid: FlowGrid, key: string | null): FlowPath | null {
  if (!key) return null;
  for (let r = 0; r < grid.length; r++) {
    for (let c = 0; c < grid[r].length; c++) {
      const b = grid[r][c] as unknown as Record<string, unknown>;
      if (getBlockKey(b, [r, c]) === key) {
        return [r, c];
      }
    }
  }
  return null;
}

/** 在末尾追加一个新块并返回更新后的列表与新块路径 */
export function appendFlowBlock(
  items: readonly ContentFlowItem[],
  block: AnyContentBlock
): { next: ContentFlowItem[]; path: FlowPath } {
  const grid = toFlowGrid(items);
  const nextRow = grid.length;
  grid.push([block]);
  return { next: fromFlowGrid(grid), path: [nextRow, 0] };
}

/** 按路径更新块属性（不可变更新；键值为 undefined 时删除该属性） */
export function patchFlowBlock(
  items: readonly ContentFlowItem[],
  path: FlowPath,
  patch: Record<string, unknown>
): ContentFlowItem[] {
  const grid = toFlowGrid(items);
  const [r, c] = path;
  const target = grid[r]?.[c];
  if (!target) return [...items];

  const merged: Record<string, unknown> = { ...(target as unknown as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) {
      delete merged[k];
    } else {
      merged[k] = v;
    }
  }
  const nextGrid = grid.map((row) => [...row]);
  nextGrid[r][c] = merged as unknown as AnyContentBlock;
  return fromFlowGrid(nextGrid);
}

/** 按路径删除块 */
export function deleteFlowBlock(items: readonly ContentFlowItem[], path: FlowPath): ContentFlowItem[] {
  const grid = toFlowGrid(items);
  const [r, c] = path;
  if (!grid[r]?.[c]) return [...items];
  const nextGrid = grid.map((row) => [...row]);
  nextGrid[r].splice(c, 1);
  return fromFlowGrid(nextGrid.filter((row) => row.length > 0));
}

/** 复制指定块并插入其下一行（自动生成新 id） */
export function duplicateFlowBlock(
  items: readonly ContentFlowItem[],
  path: FlowPath,
  stamp: string
): { next: ContentFlowItem[]; path: FlowPath } | null {
  const grid = toFlowGrid(items);
  const [r, c] = path;
  const target = grid[r]?.[c];
  if (!target) return null;
  const raw = { ...(target as unknown as Record<string, unknown>) };
  if (typeof raw.id === 'string' && raw.id) {
    raw.id = `${String(raw.type || 'blk')}-${stamp}`;
  }
  const cloned = raw as unknown as AnyContentBlock;
  const nextGrid = grid.map((row) => [...row]);
  nextGrid.splice(r + 1, 0, [cloned]);
  return { next: fromFlowGrid(nextGrid), path: [r + 1, 0] };
}

/** 将并排行中的某个块拆成独立一行（放在当前行之后） */
export function splitFlowBlockToOwnRow(
  items: readonly ContentFlowItem[],
  path: FlowPath
): { next: ContentFlowItem[]; path: FlowPath } | null {
  const grid = toFlowGrid(items);
  const [r, c] = path;
  if (!grid[r]?.[c] || grid[r].length <= 1) return null;
  const nextGrid = grid.map((row) => [...row]);
  const [moved] = nextGrid[r].splice(c, 1);
  nextGrid.splice(r + 1, 0, [moved]);
  return { next: fromFlowGrid(nextGrid), path: [r + 1, 0] };
}

/** 将块并入上一行（若存在上一行） */
export function mergeFlowBlockWithPrevRow(
  items: readonly ContentFlowItem[],
  path: FlowPath
): { next: ContentFlowItem[]; path: FlowPath } | null {
  const grid = toFlowGrid(items);
  const [r, c] = path;
  if (r <= 0 || !grid[r]?.[c]) return null;
  const nextGrid = grid.map((row) => [...row]);
  const [moved] = nextGrid[r].splice(c, 1);
  if (nextGrid[r].length === 0) nextGrid.splice(r, 1);
  const targetCol = nextGrid[r - 1].length;
  nextGrid[r - 1].push(moved);
  return { next: fromFlowGrid(nextGrid), path: [r - 1, targetCol] };
}

/** 拖拽落地：按对象引用定位落点块，从原位移除后插入目标位 */
export function applyFlowDrop(
  items: readonly ContentFlowItem[],
  src: FlowPath,
  hint: FlowDropHint
): ContentFlowItem[] {
  const grid = toFlowGrid(items);
  const [sr, sc] = src;
  const moved = grid[sr]?.[sc];
  if (!moved) return [...items];

  const rowBlocks = grid[hint.row] ?? [];
  const anchor =
    hint.kind === 'in-row-before' || hint.kind === 'in-row-after'
      ? grid[hint.row]?.[hint.col]
      : rowBlocks.find((b) => b !== moved);
  if (!anchor) return [...items];

  const nextGrid = grid.map((row) => [...row]);
  nextGrid[sr].splice(sc, 1);
  if (nextGrid[sr].length === 0) nextGrid.splice(sr, 1);

  let anchorRow = -1;
  let anchorCol = -1;
  for (let i = 0; i < nextGrid.length && anchorRow < 0; i++) {
    const j = nextGrid[i].indexOf(anchor);
    if (j >= 0) {
      anchorRow = i;
      anchorCol = j;
    }
  }
  if (anchorRow < 0) return [...items];

  if (hint.kind === 'in-row-before') nextGrid[anchorRow].splice(anchorCol, 0, moved);
  else if (hint.kind === 'in-row-after') nextGrid[anchorRow].splice(anchorCol + 1, 0, moved);
  else if (hint.kind === 'row-append') nextGrid[anchorRow].push(moved);
  else nextGrid.splice(hint.kind === 'row-before' ? anchorRow : anchorRow + 1, 0, [moved]);

  return fromFlowGrid(nextGrid);
}

/** 底部虚线合并区：把按钮并入末尾已有并排行或最后一个独立按钮所在行 */
export function mergeButtonIntoTailRow(
  items: readonly ContentFlowItem[],
  src: FlowPath
): ContentFlowItem[] {
  const grid = toFlowGrid(items);
  const [sr, sc] = src;
  const moved = grid[sr]?.[sc];
  if (!moved || moved.type !== 'button') return [...items];

  const nextGrid = grid.map((row) => [...row]);
  nextGrid[sr].splice(sc, 1);
  if (nextGrid[sr].length === 0) nextGrid.splice(sr, 1);

  let target = -1;
  for (let i = nextGrid.length - 1; i >= 0; i--) {
    const row = nextGrid[i];
    if (row.length >= 2 || (row.length === 1 && row[0]?.type === 'button')) {
      target = i;
      break;
    }
  }
  if (target >= 0) nextGrid[target].push(moved);
  else nextGrid.push([moved]);

  return fromFlowGrid(nextGrid);
}
