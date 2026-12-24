/**
 * @file src/core/runtime/ghostDiff.ts
 * @description v158 智能体幽灵预览（Ghost Diff）纯核结构化差异计算模块。
 */

import type { BaseBlueprint, GhostDiffEdgeSummary, GhostDiffNodeSummary, GhostDiffPayload } from '../types';

const TRACKED_NODE_FIELDS = ['x', 'y', 'width', 'height', 'title', 'body', 'color', 'script', 'dataLocked', 'computeMode', 'parentZoneId'] as const;

export function computeBlueprintGhostDiff(
  before: BaseBlueprint | null | undefined,
  after: BaseBlueprint,
  baseRevision: number,
  summary: string,
  pendingOps?: unknown[]
): GhostDiffPayload {
  const addedNodes: GhostDiffNodeSummary[] = [];
  const updatedNodes: GhostDiffNodeSummary[] = [];
  const removedNodeIds: string[] = [];
  const addedEdges: GhostDiffEdgeSummary[] = [];
  const removedEdgeIds: string[] = [];

  const beforeNodes = before?.nodes || {};
  const afterNodes = after.nodes || {};

  for (const [id, nextNode] of Object.entries(afterNodes)) {
    const prevNode = beforeNodes[id];
    if (!prevNode) {
      addedNodes.push({
        id,
        title: nextNode.title || id,
        x: nextNode.x,
        y: nextNode.y,
        width: nextNode.width,
        height: nextNode.height,
      });
      continue;
    }
    const changedFields: string[] = [];
    for (const field of TRACKED_NODE_FIELDS) {
      if (prevNode[field] !== nextNode[field]) {
        changedFields.push(field);
      }
    }
    if (JSON.stringify(prevNode.defaultVars || {}) !== JSON.stringify(nextNode.defaultVars || {})) {
      changedFields.push('defaultVars');
    }
    if (changedFields.length > 0) {
      updatedNodes.push({
        id,
        title: nextNode.title || id,
        x: nextNode.x,
        y: nextNode.y,
        width: nextNode.width,
        height: nextNode.height,
        changedFields,
      });
    }
  }

  for (const id of Object.keys(beforeNodes)) {
    if (!afterNodes[id]) {
      removedNodeIds.push(id);
    }
  }

  const beforeEdges = before?.edges || {};
  const afterEdges = after.edges || {};
  for (const [id, nextEdge] of Object.entries(afterEdges)) {
    if (!beforeEdges[id]) {
      addedEdges.push({
        id,
        source: nextEdge.source,
        target: nextEdge.target,
        label: nextEdge.label,
      });
    }
  }
  for (const id of Object.keys(beforeEdges)) {
    if (!afterEdges[id]) {
      removedEdgeIds.push(id);
    }
  }

  const totalChanges =
    addedNodes.length + updatedNodes.length + removedNodeIds.length + addedEdges.length + removedEdgeIds.length;

  return {
    baseRevision,
    summary,
    addedNodes,
    updatedNodes,
    removedNodeIds,
    addedEdges,
    removedEdgeIds,
    totalChanges,
    ...(pendingOps ? { pendingOps } : {}),
  };
}

/** 生成一份基于当前画布的本地演示用幽灵预览（用于画布直接测试与 GH Pages 离线体验） */
export function buildDemoGhostDiff(base: BaseBlueprint, stamp = Date.now().toString(36)): GhostDiffPayload {
  const existingNodes = Object.values(base.nodes || {});
  const anchor = existingNodes[0];
  const newId = `ghost-demo-${stamp}`;
  const x = anchor ? Math.round(anchor.x + (anchor.width || 280) + 96) : 180;
  const y = anchor ? Math.round(anchor.y) : 140;

  const pendingOps: Array<Record<string, unknown>> = [
    {
      op: 'create_widget',
      id: newId,
      title: '智能体提议卡片（幽灵预览）',
      category: 'AGENT',
      color: '#6366F1',
      x,
      y,
      width: 280,
      height: 170,
      body: '',
      inputPorts: anchor ? [{ id: 'in-1', label: '入口 1' }] : [],
      outputPorts: [],
      defaultVars: {
        contents: [
          {
            type: 'text',
            name: 'summary_text',
            text: '这是幽灵预览演示卡片：点击「接受落盘」即可正式写入画布，点「拒绝清除」则无痕取消。',
            fontSize: 12,
          },
        ],
      },
    },
  ];

  const addedEdges: GhostDiffEdgeSummary[] = [];
  if (anchor) {
    const edgeId = `ghost-edge-${stamp}`;
    pendingOps.push({
      op: 'connect_edge',
      id: edgeId,
      source: anchor.id,
      target: newId,
      targetHandle: 'in-1',
      label: '幽灵提议连线',
    });
    addedEdges.push({
      id: edgeId,
      source: anchor.id,
      target: newId,
      label: '幽灵提议连线',
    });
  }

  return {
    baseRevision: Number(base.version || 1),
    summary: anchor
      ? `提议在「${anchor.title}」右侧新增 1 张卡片并建立 1 条连线`
      : '提议在画布上新增 1 张智能体演示卡片',
    addedNodes: [
      {
        id: newId,
        title: '智能体提议卡片（幽灵预览）',
        x,
        y,
        width: 280,
        height: 170,
      },
    ],
    updatedNodes: [],
    removedNodeIds: [],
    addedEdges,
    removedEdgeIds: [],
    totalChanges: 1 + addedEdges.length,
    pendingOps,
  };
}
