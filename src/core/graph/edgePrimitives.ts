/**
 * @file edgePrimitives.ts
 * @description 连线端口默认值与控制点清洗原语（留在 core，供语义图、MCP agentOps 与 canvas-engine 共享）。
 */
import type { BlueprintEdge, BlueprintNode, EdgeControlPoint, NodePortSpec } from '../types';

export const MAX_EDGE_CONTROL_POINTS = 12;
export const CONTROL_POINT_DRAG_THRESHOLD_PX = 4;

export const DEFAULT_INPUT_PORTS: NodePortSpec[] = [];

export const DEFAULT_OUTPUT_PORTS: NodePortSpec[] = [];

/**
 * 判断一条边是否能挂到两端节点的真实端口上。
 * 节点不存在、缺少端口定义、或 handle id 不在节点端口列表里时视为悬空边，不渲染也不计入端口连线状态。
 */
export function isEdgeRenderable(
  edge: Pick<BlueprintEdge, 'source' | 'target' | 'sourceHandle' | 'targetHandle'>,
  nodes: Record<string, Pick<BlueprintNode, 'inputPorts' | 'outputPorts'>>
): boolean {
  const sourceNode = nodes[edge.source];
  const targetNode = nodes[edge.target];
  if (!sourceNode || !targetNode) return false;
  const sourceId = edge.sourceHandle;
  const targetId = edge.targetHandle;
  if (!sourceId || !targetId) return false;
  const outputPorts = sourceNode.outputPorts ?? DEFAULT_OUTPUT_PORTS;
  const inputPorts = targetNode.inputPorts ?? DEFAULT_INPUT_PORTS;
  return (
    outputPorts.some((port) => port.id === sourceId) &&
    inputPorts.some((port) => port.id === targetId)
  );
}

export function sanitizeControlPoints(raw: unknown): EdgeControlPoint[] {
  if (!Array.isArray(raw)) return [];
  const out: EdgeControlPoint[] = [];
  for (const item of raw) {
    if (out.length >= MAX_EDGE_CONTROL_POINTS) break;
    if (!item || typeof item !== 'object') continue;
    const rawX = (item as { x?: unknown }).x;
    const rawY = (item as { y?: unknown }).y;
    if (typeof rawX !== 'number' || typeof rawY !== 'number') continue;
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) continue;
    out.push({ x: Math.round(rawX), y: Math.round(rawY) });
  }
  return out;
}

export function areControlPointsEqual(
  a?: EdgeControlPoint[] | null,
  b?: EdgeControlPoint[] | null
): boolean {
  const sa = sanitizeControlPoints(a);
  const sb = sanitizeControlPoints(b);
  if (sa.length !== sb.length) return false;
  for (let i = 0; i < sa.length; i++) {
    if (sa[i].x !== sb[i].x || sa[i].y !== sb[i].y) return false;
  }
  return true;
}
