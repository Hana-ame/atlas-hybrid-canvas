/**
 * @file edgePrimitives.ts
 * @description 连线端口默认值与控制点清洗原语（留在 core，供语义图、MCP agentOps 与 canvas-engine 共享）。
 */
import type { EdgeControlPoint, NodePortSpec } from '../types';

export const MAX_EDGE_CONTROL_POINTS = 12;
export const CONTROL_POINT_DRAG_THRESHOLD_PX = 4;

export const DEFAULT_INPUT_PORTS: NodePortSpec[] = [
  { id: 'in-1', label: '入口 1' },
  { id: 'in-2', label: '入口 2' },
];

export const DEFAULT_OUTPUT_PORTS: NodePortSpec[] = [
  { id: 'out-1', label: '出口 1' },
];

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
