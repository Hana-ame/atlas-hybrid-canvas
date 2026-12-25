/**
 * @file rfEdgeBuilder.ts
 * @description Pure ReactFlow Edge projection builder extracted from `src/App.tsx`.
 */
import { MarkerType, type Edge } from '@xyflow/react';
import { resolveEdgeStrokeDasharray } from './edgePath';
import { filterVisibleEdges } from './viewportCulling';
import { projectCollapsedSubcanvases } from '../../core/graph/subcanvasProjection';
import { isEdgeRenderable } from '../../core/graph/edgePrimitives';
import type { BaseBlueprint, BlueprintEdge, CanvasAnnotation, LocalOverlayState } from '../../core/types';

export type NodeHoverHighlightRole = 'self' | 'upstream' | 'downstream' | 'both' | 'dimmed';

export interface NodeHoverHighlight {
  hoveredNodeId: string;
  upstreamNodeIds: Set<string>;
  downstreamNodeIds: Set<string>;
  connectedEdgeIds: Set<string>;
}

/**
 * Computes direct upstream/downstream neighbors and incident edges for a hovered widget node.
 * Returns null when no node is hovered or the hovered node has no connected edges (avoiding
 * unnecessary canvas dimming on isolated cards).
 */
export function computeNodeHoverHighlight(
  hoveredNodeId: string | null,
  edges: Record<string, BlueprintEdge>
): NodeHoverHighlight | null {
  if (!hoveredNodeId) return null;
  const upstreamNodeIds = new Set<string>();
  const downstreamNodeIds = new Set<string>();
  const connectedEdgeIds = new Set<string>();

  for (const e of Object.values(edges)) {
    const isSource = e.source === hoveredNodeId;
    const isTarget = e.target === hoveredNodeId;
    if (!isSource && !isTarget) continue;
    connectedEdgeIds.add(e.id);
    if (isSource && e.target !== hoveredNodeId) {
      downstreamNodeIds.add(e.target);
      if (e.bidirectional) upstreamNodeIds.add(e.target);
    }
    if (isTarget && e.source !== hoveredNodeId) {
      upstreamNodeIds.add(e.source);
      if (e.bidirectional) downstreamNodeIds.add(e.source);
    }
  }

  if (connectedEdgeIds.size === 0) return null;
  return { hoveredNodeId, upstreamNodeIds, downstreamNodeIds, connectedEdgeIds };
}

export function getNodeHoverRole(
  nodeId: string,
  highlight: NodeHoverHighlight | null
): NodeHoverHighlightRole | undefined {
  if (!highlight) return undefined;
  if (nodeId === highlight.hoveredNodeId) return 'self';
  const isUp = highlight.upstreamNodeIds.has(nodeId);
  const isDown = highlight.downstreamNodeIds.has(nodeId);
  if (isUp && isDown) return 'both';
  if (isUp) return 'upstream';
  if (isDown) return 'downstream';
  return 'dimmed';
}

export interface BuildReactFlowEdgesParams {
  lod: string;
  edges: Record<string, BlueprintEdge>;
  nodes: BaseBlueprint['nodes'];
  annotations?: Record<string, CanvasAnnotation>;
  mountedWidgetIdSet: Set<string>;
  selectedEdgeIds: Set<string>;
  editingEdgeLabelId: string | null;
  hoverHighlight?: NodeHoverHighlight | null;
  edgeRuntimeMap?: LocalOverlayState['edgeRuntime'];
  onUpdateControlPoints: (edgeId: string, nextPoints: Array<{ x: number; y: number }>) => void;
  onEditLabel: (edgeId: string) => void;
  onCommitLabel: (edgeId: string, nextLabel: string) => void;
  onCancelEditLabel: (edgeId: string) => void;
  onOpenSettings: (edgeId: string) => void;
}

export function buildReactFlowEdges(params: BuildReactFlowEdgesParams): Edge[] {
  const {
    lod,
    edges,
    nodes,
    annotations,
    mountedWidgetIdSet,
    selectedEdgeIds,
    editingEdgeLabelId,
    hoverHighlight = null,
    edgeRuntimeMap = {},
    onUpdateControlPoints,
    onEditLabel,
    onCommitLabel,
    onCancelEditLabel,
    onOpenSettings,
  } = params;

  if (lod === 'macro') return [];
  const effectiveEdges = annotations
    ? projectCollapsedSubcanvases(nodes, edges, annotations).projectedEdges
    : edges;
  return filterVisibleEdges(effectiveEdges, mountedWidgetIdSet)
    .filter((e) => {
      if ('projectedAcrossCollapse' in e && e.projectedAcrossCollapse) {
        const original = edges[e.id];
        return original ? isEdgeRenderable(original, nodes) : false;
      }
      return isEdgeRenderable(e, nodes);
    })
    .map((e) => {
    const rt = edgeRuntimeMap[e.id];
    const hasFlag = Boolean(rt?.flag);
    const effectiveLabel = e.dangling
      ? '悬空'
      : rt?.tag !== undefined
        ? rt.tag || undefined
        : e.name !== undefined && e.name !== ''
          ? e.name
          : e.label;
    // 流动动画只在两种情况下开启：显式 animated: true，或存在待签收令牌（hasFlag）。
    // 线型（dashed / strokeStyle）与运行时 dashed 只决定虚线外观，不再隐式开启 animated——
    // 否则每条虚线边都会挂上 React Flow 的 `.react-flow__edge.animated` 类，触发无限
    // dashdraw 重绘（整页永不空闲）。选中/悬停时的流光由 ControllableEdge 的
    // `.atlas-wire-flowing` 层与 hoverHighlight 高亮负责，待签收由 hasFlag 负责。
    const effectiveAnimated = e.animated === true || hasFlag;
    const stroke = e.dangling
      ? '#F59E0B'
      : rt?.color && rt.color.trim()
        ? rt.color.trim()
        : hasFlag
          ? '#F59E0B'
          : e.color || '#64748B';
    const effectiveWidth =
      typeof rt?.width === 'number'
        ? Math.max(1, Math.min(8, rt.width))
        : typeof e.strokeWidth === 'number'
          ? Math.max(1, Math.min(8, e.strokeWidth))
          : hasFlag
            ? 3.2
            : 2.2;
    const strokeDasharray = e.dangling
      ? '6 4'
      : resolveEdgeStrokeDasharray(
          e.strokeStyle,
          rt?.dashed !== undefined ? Boolean(rt.dashed) : e.dashed
        );
    const isHoverHighlighted = Boolean(hoverHighlight && hoverHighlight.connectedEdgeIds.has(e.id));
    const isHoverDimmed = Boolean(hoverHighlight && !isHoverHighlighted);
    return {
      id: e.id,
      type: 'controllable',
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle ?? undefined,
      targetHandle: e.targetHandle ?? undefined,
      reconnectable: true,
      selected: selectedEdgeIds.has(e.id),
      ...(isHoverHighlighted ? { zIndex: 20 } : {}),
      label: effectiveLabel,
      animated: effectiveAnimated || isHoverHighlighted,
      style: {
        stroke,
        strokeWidth: effectiveWidth,
        ...(strokeDasharray ? { strokeDasharray } : {}),
        ...(isHoverDimmed ? { opacity: 0.2 } : {}),
      },
      data: {
        controlPoints: e.controlPoints,
        pathType: e.pathType,
        sourceTitle: nodes[e.source]?.title,
        targetTitle: nodes[e.target]?.title,
        isEditingLabel: editingEdgeLabelId === e.id,
        edgeFlag: hasFlag,
        edgeMsg: rt?.msg,
        hoverHighlighted: isHoverHighlighted,
        hoverDimmed: isHoverDimmed,
        onUpdateControlPoints,
        onEditLabel,
        onCommitLabel,
        onCancelEditLabel,
        onOpenSettings,
      },
      ...(e.bidirectional
        ? {
            markerStart: {
              type: MarkerType.ArrowClosed,
              width: 18,
              height: 18,
              color: stroke,
            },
          }
        : {}),
      markerEnd: {
        type: MarkerType.ArrowClosed,
        width: 18,
        height: 18,
        color: stroke,
      },
    };
  });
}
