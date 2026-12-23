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
