/**
 * @file src/core/graph/subcanvasProjection.ts
 * @description v161 单层子画布折叠与跨层连线投影（纯 TS，零 React）。
 *
 * 设计约束（遵循阶段三务实降维原则）：
 * - 仅支持最多 1 层显式父子归属（`node.parentZoneId -> annotation.id`），不做无限层分形嵌套；
 * - 折叠分区时隐藏其直属子节点与分区内部连线，跨分区边界连线自动重定向挂接到 `ann-node:<zoneId>`，
 *   保留原始端点信息，展开后零损恢复。
 */

import type { BlueprintEdge, BlueprintNode, CanvasAnnotation } from '../types';

export const MAX_SUBCANVAS_DEPTH = 1;

export interface ZoneSubcanvasStats {
  zoneId: string;
  childIds: string[];
  childCount: number;
  staleCount: number;
  runningCount: number;
}

export interface ProjectedSubcanvasEdge extends BlueprintEdge {
  /** 当端点因父分区折叠被重定向时记录原始 source/target，便于提示与调试 */
  originalSource?: string;
  originalTarget?: string;
  projectedAcrossCollapse?: boolean;
}

export interface SubcanvasProjectionResult {
  collapsedZoneIds: Set<string>;
  hiddenNodeIds: Set<string>;
  zoneStats: Record<string, ZoneSubcanvasStats>;
  projectedEdges: Record<string, ProjectedSubcanvasEdge>;
  hiddenInternalEdgeCount: number;
}

/**
 * 校验单层归属约束：目标父分区必须存在，且不允许自引用。
 */
export function validateSingleLevelNesting(
  nodeId: string,
  parentZoneId: string | undefined,
  annotations: Record<string, CanvasAnnotation>
): { ok: true } | { ok: false; error: string } {
  if (!parentZoneId) return { ok: true };
  if (parentZoneId === nodeId) {
    return { ok: false, error: '节点不能将自身设为父分区' };
  }
  if (!annotations[parentZoneId]) {
    return { ok: false, error: `目标父分区不存在：${parentZoneId}` };
  }
  return { ok: true };
}

/**
 * 统计每个分区的直属子卡片数量、过期（stale）数量与运行中（RUNNING）数量。
 */
export function computeZoneChildStats(
  nodes: Record<string, BlueprintNode>,
  annotations: Record<string, CanvasAnnotation>
): Record<string, ZoneSubcanvasStats> {
  const stats: Record<string, ZoneSubcanvasStats> = {};
  for (const ann of Object.values(annotations)) {
    stats[ann.id] = {
      zoneId: ann.id,
      childIds: [],
      childCount: 0,
      staleCount: 0,
      runningCount: 0,
    };
  }
  for (const node of Object.values(nodes)) {
    if (node.danglingPlug || !node.parentZoneId) continue;
    const bucket = stats[node.parentZoneId];
    if (!bucket) continue;
    bucket.childIds.push(node.id);
    bucket.childCount += 1;
    if (node.stale) bucket.staleCount += 1;
    const wfStatus =
      node.workflow && typeof node.workflow === 'object'
        ? String((node.workflow as { status?: unknown }).status ?? '')
        : '';
    if (wfStatus === 'RUNNING') bucket.runningCount += 1;
  }
  return stats;
}

/**
 * 根据 `annotation.collapsed === true` 计算隐藏子卡片集合与跨层连线重定向投影。
 */
export function projectCollapsedSubcanvases(
  nodes: Record<string, BlueprintNode>,
  edges: Record<string, BlueprintEdge>,
  annotations: Record<string, CanvasAnnotation>
): SubcanvasProjectionResult {
  const zoneStats = computeZoneChildStats(nodes, annotations);
  const collapsedZoneIds = new Set<string>();
  const hiddenNodeIds = new Set<string>();
  const nodeToCollapsedZone = new Map<string, string>();

  for (const ann of Object.values(annotations)) {
    if (!ann.collapsed) continue;
    collapsedZoneIds.add(ann.id);
    const st = zoneStats[ann.id];
    if (!st) continue;
    for (const cid of st.childIds) {
      hiddenNodeIds.add(cid);
      nodeToCollapsedZone.set(cid, ann.id);
    }
  }

  if (collapsedZoneIds.size === 0) {
    return {
      collapsedZoneIds,
      hiddenNodeIds,
      zoneStats,
      projectedEdges: { ...edges },
      hiddenInternalEdgeCount: 0,
    };
  }

  const projectedEdges: Record<string, ProjectedSubcanvasEdge> = {};
  let hiddenInternalEdgeCount = 0;

  for (const [eid, edge] of Object.entries(edges)) {
    const srcZone = nodeToCollapsedZone.get(edge.source);
    const dstZone = nodeToCollapsedZone.get(edge.target);

    // 同一折叠分区内部的连线隐藏
    if (srcZone && dstZone && srcZone === dstZone) {
      hiddenInternalEdgeCount += 1;
      continue;
    }

    if (!srcZone && !dstZone) {
      projectedEdges[eid] = edge;
      continue;
    }

    projectedEdges[eid] = {
      ...edge,
      source: srcZone ? `ann-node:${srcZone}` : edge.source,
      target: dstZone ? `ann-node:${dstZone}` : edge.target,
      sourceHandle: srcZone ? undefined : edge.sourceHandle,
      targetHandle: dstZone ? undefined : edge.targetHandle,
      originalSource: srcZone ? edge.source : undefined,
      originalTarget: dstZone ? edge.target : undefined,
      projectedAcrossCollapse: true,
    };
  }

  return {
    collapsedZoneIds,
    hiddenNodeIds,
    zoneStats,
    projectedEdges,
    hiddenInternalEdgeCount,
  };
}
