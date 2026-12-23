/**
 * @file src/core/graph/reactiveGraph.ts
 * @description v158 统一反应式计算图规划引擎（纯核零 React）。
 *
 * 规则：
 * 1. 每个节点分为 `reactive`（即时反应模式，上游变动立即重算）与 `task`（显式任务模式，上游变动仅标 `stale=true` 不自动触发高成本执行）；
 * 2. 开启 `dataLocked` 或配置 `pinnedOutputs` 的节点充当端口输出快照，阻断上游穿透覆盖；
 * 3. 传播前对可达子图执行环路检测，存在环路时安全中断并上报 `cycleDetected=true`。
 */

import type { BlueprintEdge, BlueprintNode, NodeComputeMode } from '../types';

export interface ReactivePropagationPlan {
  cycleDetected: boolean;
  sourceNodeId: string;
  recomputeNodeIds: string[];
  staleNodeIds: string[];
  blockedByPinIds: string[];
  topoOrder: string[];
}

export function resolveNodeComputeMode(node: Pick<BlueprintNode, 'computeMode' | 'workflow'> | undefined): NodeComputeMode {
  if (!node) return 'reactive';
  if (node.computeMode === 'task' || node.computeMode === 'reactive') {
    return node.computeMode;
  }
  if (node.workflow && typeof node.workflow === 'object' && Object.keys(node.workflow).length > 0) {
    return 'task';
  }
  return 'reactive';
}

export function isNodeOutputPinned(node: Pick<BlueprintNode, 'dataLocked' | 'pinnedOutputs'> | undefined, portKey?: string): boolean {
  if (!node) return false;
  if (node.dataLocked === true) return true;
  if (node.pinnedOutputs && typeof node.pinnedOutputs === 'object') {
    if (portKey !== undefined) {
      return Object.prototype.hasOwnProperty.call(node.pinnedOutputs, portKey);
    }
    return Object.keys(node.pinnedOutputs).length > 0;
  }
  return false;
}

export function resolvePinnedOutputValue(
  node: Pick<BlueprintNode, 'dataLocked' | 'pinnedOutputs' | 'defaultVars'> | undefined,
  portKey: string
): { pinned: boolean; value: unknown } {
  if (!node) return { pinned: false, value: undefined };
  if (node.pinnedOutputs && Object.prototype.hasOwnProperty.call(node.pinnedOutputs, portKey)) {
    return { pinned: true, value: node.pinnedOutputs[portKey] };
  }
  if (node.dataLocked === true) {
    return { pinned: true, value: node.defaultVars?.[portKey] };
  }
  return { pinned: false, value: undefined };
}

export function planReactivePropagation(
  nodes: Record<string, BlueprintNode>,
  edges: Record<string, BlueprintEdge>,
  sourceNodeId: string
): ReactivePropagationPlan {
  const empty: ReactivePropagationPlan = {
    cycleDetected: false,
    sourceNodeId,
    recomputeNodeIds: [],
    staleNodeIds: [],
    blockedByPinIds: [],
    topoOrder: [],
  };
  const sourceNode = nodes[sourceNodeId];
  if (!sourceNode) return empty;

  // 构建邻接表（忽略悬空边与缺失端点）
  const adj = new Map<string, string[]>();
  for (const edge of Object.values(edges)) {
    if (!edge || edge.dangling || !edge.source || !edge.target) continue;
    if (!nodes[edge.source] || !nodes[edge.target]) continue;
    const list = adj.get(edge.source) ?? [];
    if (!list.includes(edge.target)) list.push(edge.target);
    adj.set(edge.source, list);
  }

  // 1. 从 sourceNodeId 出发的可达子图做三色 DFS 环检测
  const color = new Map<string, 0 | 1 | 2>();
  let cycleDetected = false;
  const dfs = (u: string) => {
    color.set(u, 1);
    for (const v of adj.get(u) ?? []) {
      const c = color.get(v) ?? 0;
      if (c === 1) {
        cycleDetected = true;
        return;
      }
      if (c === 0) {
        dfs(v);
        if (cycleDetected) return;
      }
    }
    color.set(u, 2);
  };
  dfs(sourceNodeId);
  if (cycleDetected) {
    return { ...empty, cycleDetected: true };
  }

  // 2. BFS 按层级传播：dataLocked/pinned 阻断穿透；task 节点标脏且停止向下自动穿透；reactive 节点继续传播
  const recomputeNodeIds: string[] = [];
  const staleNodeIds: string[] = [];
  const blockedByPinIds: string[] = [];
  const topoOrder: string[] = [];
  const visited = new Set<string>([sourceNodeId]);
  const queue: string[] = [sourceNodeId];

  while (queue.length > 0) {
    const curId = queue.shift()!;
    const neighbors = adj.get(curId) ?? [];
    for (const nextId of neighbors) {
      if (visited.has(nextId)) continue;
      visited.add(nextId);
      const nextNode = nodes[nextId];
      if (!nextNode) continue;

      if (isNodeOutputPinned(nextNode)) {
        blockedByPinIds.push(nextId);
        continue;
      }

      const mode = resolveNodeComputeMode(nextNode);
      if (mode === 'task') {
        staleNodeIds.push(nextId);
        topoOrder.push(nextId);
        // 任务节点未显式重跑前，不自动向下游传播
        continue;
      }

      recomputeNodeIds.push(nextId);
      topoOrder.push(nextId);
      queue.push(nextId);
    }
  }

  return {
    cycleDetected: false,
    sourceNodeId,
    recomputeNodeIds,
    staleNodeIds,
    blockedByPinIds,
    topoOrder,
  };
}

export function markTaskNodesStale(
  nodes: Record<string, BlueprintNode>,
  staleNodeIds: string[]
): Record<string, BlueprintNode> {
  if (staleNodeIds.length === 0) return nodes;
  let changed = false;
  const next: Record<string, BlueprintNode> = { ...nodes };
  for (const id of staleNodeIds) {
    const cur = next[id];
    if (!cur || cur.stale === true) continue;
    next[id] = { ...cur, stale: true };
    changed = true;
  }
  return changed ? next : nodes;
}
