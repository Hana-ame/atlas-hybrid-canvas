import { useCallback, useState } from 'react';
import { areControlPointsEqual, sanitizeControlPoints } from '../../canvas-engine/spatial/edgePath';
import { type BlueprintEdge, type EdgeControlPoint } from '../../core/types';
import type { CanvasEdgeOpsCtx } from './canvasCtx';

export function useCanvasEdgeOps(ctx: CanvasEdgeOpsCtx) {
  const { SELF_CID, baseRef, pushHistory, setBase, setHistoryDrawerOpen, setInspectingEdgeId, setInspectingNodeId, setStatusLog, setWidgetHistoryNodeId } = ctx;
  const handleUpdateEdgeControlPoints = useCallback(
    (edgeId: string, nextPoints: EdgeControlPoint[]) => {
      const existing = baseRef.current.edges[edgeId];
      if (!existing) return;
      const sanitized = sanitizeControlPoints(nextPoints);
      if (areControlPointsEqual(existing.controlPoints, sanitized)) return;
      pushHistory();
      setBase((prev) => {
        const cur = prev.edges[edgeId];
        if (!cur || areControlPointsEqual(cur.controlPoints, sanitized)) return prev;
        return {
          ...prev,
          version: prev.version + 1,
          edges: {
            ...prev.edges,
            [edgeId]: {
              ...cur,
              controlPoints: sanitized.length > 0 ? sanitized : undefined,
              rev: cur.rev + 1,
              cid: SELF_CID,
            },
          },
        };
      });
    },
    [pushHistory]
  );

  const [selectedEdgeIds, setSelectedEdgeIds] = useState<Set<string>>(() => new Set());
  const [editingEdgeLabelId, setEditingEdgeLabelId] = useState<string | null>(null);

  const handleEditEdgeLabel = useCallback((edgeId: string) => {
    if (!baseRef.current.edges[edgeId]) return;
    setEditingEdgeLabelId(edgeId);
  }, []);

  const handleCommitEdgeLabel = useCallback(
    (edgeId: string, nextLabel: string) => {
      setEditingEdgeLabelId((cur) => (cur === edgeId ? null : cur));
      const initial = baseRef.current.edges[edgeId];
      if (!initial) return;
      const normalized = nextLabel.trim() || undefined;
      if ((initial.label || undefined) === normalized) return;
      pushHistory();
      setBase((prev) => {
        const cur = prev.edges[edgeId];
        if (!cur) return prev;
        return {
          ...prev,
          version: prev.version + 1,
          edges: {
            ...prev.edges,
            [edgeId]: { ...cur, label: normalized, rev: cur.rev + 1, cid: SELF_CID },
          },
        };
      });
    },
    [pushHistory]
  );

  const handleCancelEditEdgeLabel = useCallback((edgeId: string) => {
    setEditingEdgeLabelId((cur) => (cur === edgeId ? null : cur));
  }, []);

  const handleOpenEdgeSettings = useCallback((edgeId: string) => {
    setInspectingNodeId(null);
    setHistoryDrawerOpen(false);
    setWidgetHistoryNodeId(null);
    setInspectingEdgeId((cur) => (cur === edgeId ? null : edgeId));
  }, []);

  const handleUpdateEdge = useCallback(
    (edgeId: string, patch: Partial<BlueprintEdge>) => {
      const existing = baseRef.current.edges[edgeId];
      if (!existing) return;
      const labelChanged =
        Object.prototype.hasOwnProperty.call(patch, 'label') &&
        (existing.label ?? '') !== (patch.label ?? '');
      const otherChanged = Object.keys(patch).some(
        (key) => key !== 'label' && existing[key as keyof BlueprintEdge] !== patch[key as keyof BlueprintEdge]
      );
      if (!labelChanged && !otherChanged) return;
      pushHistory();
      setBase((prev) => {
        const cur = prev.edges[edgeId];
        if (!cur) return prev;
        const nextEdge: BlueprintEdge = {
          ...cur,
          ...patch,
          rev: cur.rev + 1,
          cid: SELF_CID,
        };
        if (patch.label !== undefined && !patch.label.trim()) {
          delete nextEdge.label;
        }
        return {
          ...prev,
          version: prev.version + 1,
          edges: {
            ...prev.edges,
            [edgeId]: nextEdge,
          },
        };
      });
    },
    [pushHistory]
  );

  const handleDeleteEdgeById = useCallback(
    (edgeId: string) => {
      if (!baseRef.current.edges[edgeId]) return;
      pushHistory();
      setBase((prev) => {
        if (!prev.edges[edgeId]) return prev;
        const nextEdges = { ...prev.edges };
        delete nextEdges[edgeId];
        return {
          ...prev,
          version: prev.version + 1,
          edges: nextEdges,
        };
      });
      setInspectingEdgeId((cur) => (cur === edgeId ? null : cur));
      setStatusLog('已删除连线');
    },
    [pushHistory]
  );
  return {
    handleUpdateEdgeControlPoints,
    handleEditEdgeLabel,
    handleCommitEdgeLabel,
    handleCancelEditEdgeLabel,
    handleOpenEdgeSettings,
    handleUpdateEdge,
    handleDeleteEdgeById,
    // 连线选中态与标签编辑态由本 hook 持有，App 渲染面板时直接消费
    selectedEdgeIds,
    setSelectedEdgeIds,
    editingEdgeLabelId,
    setEditingEdgeLabelId,
  };
}
