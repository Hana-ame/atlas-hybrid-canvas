import type { ContentBlock, ContentFlowItem } from './types';
import { uid } from './presets';

export type DropZone = 'before' | 'after' | 'left' | 'right';

export function toGrid(contents: ContentFlowItem[]): ContentBlock[][] {
  return (contents || [])
    .map((item) => (Array.isArray(item) ? item.filter(Boolean) : item ? [item] : []))
    .filter((row) => row.length > 0);
}

export function fromGrid(grid: ContentBlock[][]): ContentFlowItem[] {
  return grid
    .filter((row) => row.length > 0)
    .map((row) => (row.length === 1 ? row[0] : row));
}

export function findBlockPosition(
  contents: ContentFlowItem[],
  blockId: string
): { rowIndex: number; colIndex: number; block: ContentBlock } | null {
  const grid = toGrid(contents);
  for (let r = 0; r < grid.length; r++) {
    for (let c = 0; c < grid[r].length; c++) {
      if (grid[r][c].id === blockId) {
        return { rowIndex: r, colIndex: c, block: grid[r][c] };
      }
    }
  }
  return null;
}

export function addBlockToContents(contents: ContentFlowItem[], block: ContentBlock): ContentFlowItem[] {
  const grid = toGrid(contents);
  grid.push([block]);
  return fromGrid(grid);
}

export function updateBlockInContents(
  contents: ContentFlowItem[],
  blockId: string,
  patch: Partial<ContentBlock>
): ContentFlowItem[] {
  const grid = toGrid(contents).map((row) =>
    row.map((b) => (b.id === blockId ? ({ ...b, ...patch } as ContentBlock) : b))
  );
  return fromGrid(grid);
}

export function removeBlockFromContents(contents: ContentFlowItem[], blockId: string): ContentFlowItem[] {
  const grid = toGrid(contents)
    .map((row) => row.filter((b) => b.id !== blockId))
    .filter((row) => row.length > 0);
  return fromGrid(grid);
}

export function duplicateBlockInContents(
  contents: ContentFlowItem[],
  blockId: string
): { contents: ContentFlowItem[]; newId: string | null } {
  const grid = toGrid(contents);
  for (let r = 0; r < grid.length; r++) {
    for (let c = 0; c < grid[r].length; c++) {
      if (grid[r][c].id === blockId) {
        const clone: ContentBlock = {
          ...(structuredClone(grid[r][c]) as ContentBlock),
          id: uid('blk'),
        };
        grid.splice(r + 1, 0, [clone]);
        return { contents: fromGrid(grid), newId: clone.id };
      }
    }
  }
  return { contents, newId: null };
}

/** 直接拖拽重排：拖到上下边缘拆行/换序，拖到左右中部并入同行 */
export function moveBlockByDrop(
  contents: ContentFlowItem[],
  srcId: string,
  targetId: string,
  zone: DropZone
): ContentFlowItem[] {
  if (srcId === targetId) return contents;
  const grid = toGrid(contents);
  let moved: ContentBlock | null = null;

  for (let r = 0; r < grid.length; r++) {
    const idx = grid[r].findIndex((b) => b.id === srcId);
    if (idx !== -1) {
      [moved] = grid[r].splice(idx, 1);
      if (grid[r].length === 0) grid.splice(r, 1);
      break;
    }
  }
  if (!moved) return contents;

  let targetRow = -1;
  let targetCol = -1;
  for (let r = 0; r < grid.length; r++) {
    const idx = grid[r].findIndex((b) => b.id === targetId);
    if (idx !== -1) {
      targetRow = r;
      targetCol = idx;
      break;
    }
  }
  if (targetRow === -1) {
    grid.push([moved]);
    return fromGrid(grid);
  }

  if (zone === 'before') {
    grid.splice(targetRow, 0, [moved]);
  } else if (zone === 'after') {
    grid.splice(targetRow + 1, 0, [moved]);
  } else if (zone === 'left') {
    grid[targetRow].splice(targetCol, 0, moved);
  } else {
    grid[targetRow].splice(targetCol + 1, 0, moved);
  }
  return fromGrid(grid);
}
