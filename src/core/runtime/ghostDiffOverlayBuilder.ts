/**
 * @file src/core/runtime/ghostDiffOverlayBuilder.ts
 * @description v159 将结构化 GhostDiffPayload 映射为 ReactFlow 半透明幽灵节点与幽灵连线叠加层。
 * 保持纯函数零 React 依赖，便于单元测试且避免膨胀 App.tsx。
 */

import type { BlueprintNode, GhostDiffPayload } from '../types';

export interface GhostOverlayNodeDescriptor {
  id: string;
  type: 'default';
  position: { x: number; y: number };
  selectable: false;
  draggable: false;
  connectable: false;
  focusable: false;
  zIndex: 1000;
  data: { label: string };
  style: Record<string, string | number>;
}

export interface GhostOverlayEdgeDescriptor {
  id: string;
  source: string;
  target: string;
  label?: string;
  animated: boolean;
  selectable: false;
  focusable: false;
  style: Record<string, string | number>;
}

export function buildGhostOverlayNodes(
  ghostDiff: GhostDiffPayload | null,
  currentNodes: Record<string, BlueprintNode>
): GhostOverlayNodeDescriptor[] {
  if (!ghostDiff) return [];
  const out: GhostOverlayNodeDescriptor[] = [];

  for (const n of ghostDiff.addedNodes) {
    out.push({
      id: `ghost:add:${n.id}`,
      type: 'default',
      position: { x: n.x, y: n.y },
      selectable: false,
      draggable: false,
      connectable: false,
      focusable: false,
      zIndex: 1000,
      data: { label: `+ [幽灵新增] ${n.title}` },
      style: {
        width: n.width,
        height: n.height,
        opacity: 0.68,
        pointerEvents: 'none',
        border: '2px dashed #10b981',
        background: 'rgba(16, 185, 129, 0.14)',
        color: '#065f46',
        borderRadius: 12,
        fontSize: 12,
        fontWeight: 600,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '8px',
      },
    });
  }

  for (const n of ghostDiff.updatedNodes) {
    const fields = n.changedFields?.length ? ` (${n.changedFields.join(', ')})` : '';
    out.push({
      id: `ghost:upd:${n.id}`,
      type: 'default',
      position: { x: n.x, y: n.y },
      selectable: false,
      draggable: false,
      connectable: false,
      focusable: false,
      zIndex: 1000,
      data: { label: `~ [幽灵修改] ${n.title}${fields}` },
      style: {
        width: n.width,
        height: n.height,
        opacity: 0.62,
        pointerEvents: 'none',
        border: '2px dashed #f59e0b',
        background: 'rgba(245, 158, 11, 0.14)',
        color: '#92400e',
        borderRadius: 12,
        fontSize: 12,
        fontWeight: 600,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '8px',
      },
    });
  }

  for (const id of ghostDiff.removedNodeIds) {
    const existing = currentNodes[id];
    if (!existing) continue;
    out.push({
      id: `ghost:rem:${id}`,
      type: 'default',
      position: { x: existing.x, y: existing.y },
      selectable: false,
      draggable: false,
      connectable: false,
      focusable: false,
      zIndex: 1000,
      data: { label: `- [幽灵删除] ${existing.title || id}` },
      style: {
        width: existing.width,
        height: existing.height,
        opacity: 0.58,
        pointerEvents: 'none',
        border: '2px dashed #f43f5e',
        background: 'rgba(244, 63, 94, 0.16)',
        color: '#9f1239',
        borderRadius: 12,
        fontSize: 12,
        fontWeight: 600,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '8px',
      },
    });
  }

  return out;
}

export function buildGhostOverlayEdges(ghostDiff: GhostDiffPayload | null): GhostOverlayEdgeDescriptor[] {
  if (!ghostDiff) return [];
  const addedNodeIdSet = new Set(ghostDiff.addedNodes.map((n) => n.id));
  return ghostDiff.addedEdges.map((e) => ({
    id: `ghost:edge:${e.id}`,
    source: addedNodeIdSet.has(e.source) ? `ghost:add:${e.source}` : e.source,
    target: addedNodeIdSet.has(e.target) ? `ghost:add:${e.target}` : e.target,
    label: e.label ? `[幽灵] ${e.label}` : '[幽灵连线]',
    animated: true,
    selectable: false,
    focusable: false,
    style: {
      stroke: '#6366f1',
      strokeWidth: 2,
      strokeDasharray: '6 4',
      opacity: 0.78,
    },
  }));
}
