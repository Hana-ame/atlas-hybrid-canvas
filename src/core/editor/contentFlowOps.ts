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

/** 组件流大纲的几何布局（仅依赖坐标，便于纯函数单测） */
export interface FlowDropGeometryBlock {
  left: number;
  width: number;
}

export interface FlowDropGeometryRow {
  top: number;
  height: number;
  left: number;
  width: number;
  blocks: readonly FlowDropGeometryBlock[];
}

/**
 * 宽松的拖拽落点判定：
 * - 指针位于某一行内部时，上下仅留 12% 窄边用于整行前/后插行；其余 76% 高度全部视为行内落点；
 * - 行内按各组件中心线判定插入位置，因此落在组件中间、左右半区以及组件间缝隙都能准确插到中间；
 * - 指针落在行间隙或容器首尾空白时，再按行中线吸附为整行前/后插行。
 */
export function resolveFlowDropHint(
  rows: readonly FlowDropGeometryRow[],
  clientX: number,
  clientY: number
): FlowDropHint | null {
  if (rows.length === 0) return null;

  for (let rowIdx = 0; rowIdx < rows.length; rowIdx++) {
    const row = rows[rowIdx];
    if (!row.blocks.length) continue;
    if (clientY < row.top || clientY > row.top + row.height) continue;

    const relY = (clientY - row.top) / Math.max(1, row.height);
    if (relY < 0.12) return { kind: 'row-before', row: rowIdx };
    if (relY > 0.88) return { kind: 'row-after', row: rowIdx };

    for (let col = 0; col < row.blocks.length; col++) {
      const block = row.blocks[col];
      const centerX = block.left + block.width / 2;
      if (clientX < centerX) {
        return { kind: 'in-row-before', row: rowIdx, col };
      }
    }
    return { kind: 'in-row-after', row: rowIdx, col: row.blocks.length - 1 };
  }

  for (let rowIdx = 0; rowIdx < rows.length; rowIdx++) {
    const row = rows[rowIdx];
    const centerY = row.top + row.height / 2;
    if (clientY < centerY) return { kind: 'row-before', row: rowIdx };
  }
  return { kind: 'row-after', row: rows.length - 1 };
}

/** 将 ContentFlowItem[] 规范化为二维网格（每行 1 个或多个并排块） */
/** 检查器自动生成的手工块 id 形如 text-xxxx / textarea-xxxx / btn-xxxx（stamp 为 base36 时间戳）。 */
const EDITOR_BLOCK_ID_RE = /^(?:text|btn|input|textarea|slider|pad2d|imgbtn|img|video|pdf|poller|mailbox|pi|git|plugin)-[0-9a-z]{5,}$/;

function isEditorCreatedBlock(block: AnyContentBlock): boolean {
  const rec = block as unknown as Record<string, unknown>;
  const id = typeof rec.id === 'string' ? rec.id : '';
  return EDITOR_BLOCK_ID_RE.test(id);
}

/**
 * 脚本每次重算都会用新的 `vars.contents` 覆盖动态界面；
 * 这里把检查器手工添加、且脚本本次输出里没有的组件块（如手动添加的多行输入）保留并追加到末尾，
 * 避免在脚本节点里输入内容触发脚本重跑后，手工组件连同输入框一起消失。
 */
export function preserveManualContentBlocks(
  manualContents: unknown,
  generatedContents: unknown
): ContentFlowItem[] {
  const generated: ContentFlowItem[] = Array.isArray(generatedContents)
    ? (generatedContents as ContentFlowItem[])
    : [];
  if (!Array.isArray(manualContents) || manualContents.length === 0) return [...generated];

  const generatedIds = new Set<string>();
  const generatedTypes = new Set<string>();
  for (const item of generated) {
    const leaves = Array.isArray(item) ? item : [item];
    for (const leaf of leaves) {
      if (!leaf || typeof leaf !== 'object') continue;
      const rec = leaf as unknown as Record<string, unknown>;
      if (typeof rec.id === 'string' && rec.id) generatedIds.add(rec.id);
      if (typeof rec.type === 'string' && rec.type) generatedTypes.add(rec.type);
    }
  }

  const extras: ContentFlowItem[] = [];
  for (const item of manualContents as ContentFlowItem[]) {
    const leaves = Array.isArray(item) ? item : [item];
    const kept: AnyContentBlock[] = [];
    for (const leaf of leaves) {
      if (!leaf || typeof leaf !== 'object') continue;
      if (!isEditorCreatedBlock(leaf)) continue;
      const rec = leaf as unknown as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id : '';
      const type = typeof rec.type === 'string' ? rec.type : '';
      if (id && generatedIds.has(id)) continue;
      if (!id && type && generatedTypes.has(type)) continue;
      kept.push(leaf);
    }
    if (kept.length === 1) extras.push(kept[0]);
    else if (kept.length > 1) extras.push(kept);
  }

  return extras.length > 0 ? [...generated, ...extras] : [...generated];
}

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
