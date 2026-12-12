/**
 * @file rfEdgeBuilder.ts
 * @description Pure ReactFlow Edge projection builder extracted from `src/App.tsx`.
 */
import { MarkerType, type Edge } from '@xyflow/react';
import { resolveEdgeStrokeDasharray } from './edgePath';
import { filterVisibleEdges } from './viewportCulling';
import type { BaseBlueprint, BlueprintEdge, LocalOverlayState } from '../types';

export interface BuildReactFlowEdgesParams {
  lod: string;
  edges: Record<string, BlueprintEdge>;
  nodes: BaseBlueprint['nodes'];
  mountedWidgetIdSet: Set<string>;
  selectedEdgeIds: Set<string>;
  editingEdgeLabelId: string | null;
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
    mountedWidgetIdSet,
    selectedEdgeIds,
    editingEdgeLabelId,
    edgeRuntimeMap = {},
    onUpdateControlPoints,
    onEditLabel,
    onCommitLabel,
    onCancelEditLabel,
    onOpenSettings,
  } = params;

  if (lod === 'macro') return [];
  return filterVisibleEdges(edges, mountedWidgetIdSet).map((e) => {
    const rt = edgeRuntimeMap[e.id];
    const hasFlag = Boolean(rt?.flag);
    const effectiveLabel = e.dangling
      ? '悬空'
      : rt?.tag !== undefined
        ? rt.tag || undefined
        : e.name !== undefined && e.name !== ''
          ? e.name
          : e.label;
    const effectiveAnimated =
      e.animated !== undefined
        ? e.animated
        : rt?.dashed !== undefined
          ? Boolean(rt.dashed)
          : (e.strokeStyle !== undefined ? false : Boolean(e.dashed)) || hasFlag;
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
    return {
      id: e.id,
      type: 'controllable',
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle ?? undefined,
      targetHandle: e.targetHandle ?? undefined,
      reconnectable: true,
      selected: selectedEdgeIds.has(e.id),
      label: effectiveLabel,
      animated: effectiveAnimated,
      style: {
        stroke,
        strokeWidth: effectiveWidth,
        ...(strokeDasharray ? { strokeDasharray } : {}),
      },
      data: {
        controlPoints: e.controlPoints,
        pathType: e.pathType,
        sourceTitle: nodes[e.source]?.title,
        targetTitle: nodes[e.target]?.title,
        isEditingLabel: editingEdgeLabelId === e.id,
        edgeFlag: hasFlag,
        edgeMsg: rt?.msg,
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
