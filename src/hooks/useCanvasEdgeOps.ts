import { DEFAULT_ROOM_PATH, buildBrowserRoomUrl, buildRoomBlueprintPublishUrl, buildRoomBlueprintUrl, buildRoomHistoryUrl, buildRoomRollbackUrl, extractRoomPathFromBrowserLocation } from '../core/roomPath';
import { isSafeImageUrl } from '../core/mediaHelper';
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from 'react';
import {
  ReactFlow,
  MarkerType,
  applyNodeChanges,
  useReactFlow,
  useStore,
  useStoreApi,
  type Connection,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
} from '@xyflow/react';
import {
  Download,
  History,
  KeyRound,
  LayoutGrid,
  Layers,
  Link2,
  Moon,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  Search,
  Sun,
  Undo2,
  Upload,
  Users,
  Zap,
import { computeSemanticPropagation, recomputeTargetSemanticInputs } from '../core/semanticFlow';
import { areControlPointsEqual, resolveEdgeStrokeDasharray, sanitizeControlPoints } from '../core/edgePath';
import { NodeInspectorPanel, type ScriptConsoleEntry } from '../components/NodeInspectorPanel';
import { auditBlueprintScripts, type ScriptAuditEntry } from '../core/scriptAudit';
import { getReactiveTargetNodeIds } from '../core/edgeGraph';

// 弹窗与右侧属性面板按需分包，降低首屏主包体积
// NodeInspectorPanel 已改为同步直载，确保点击设置按钮零延迟响应
import type { RoomStatus } from '../core/roomClient';
import { TEMPLATE_DRAG_MIME, TemplateDrawer } from '../components/TemplateDrawer';
import { ConnectedFloatingToolbar, LOD_LABELS, ZoomBadge, toFiniteNum } from '../components/CanvasChrome';
import { ChunkManager } from '../core/chunkManager';
import { findNonOverlappingPosition, type RectBox } from '../core/placement';
import { ChunkTileCache } from '../core/chunkTileCache';
import { computeThreeRingBounds, filterVisibleEdges, isBoxIntersecting } from '../core/viewportCulling';
import {
  applyNodePatchesToBase,
  applyNodePatchesToOverlay,
  applyOverlayToBase,
  createEmptyOverlay,
  flushLocalOverlaySave,
  loadLocalOverlay,
  pickLocalNodePatch,
  resolveEffectiveAnnotations,
  resolveEffectiveNodes,
} from '../core/layeredStore';
import {
  runInIsolatedWorker,
  validateDagConnection,
  type EdgeSnapshot,
  type PeerWidgetSnapshot,
  type ScriptTriggerEvent,
} from '../core/scriptSandbox';
import { proxyHeaders, waitForAuthSessionReady } from '../core/apiClient';
import { executeHttpButtonAction } from '../core/httpButton';
import { defaultRoomWsUrl, hasBackend } from '../core/runtimeConfig';
import { createSeedBlueprint, spawnStressChunks } from '../core/seedBlueprint';
import {
  BUILTIN_TEMPLATES,
  loadCustomTemplates,
  nodeToCustomTemplate,
  saveCustomTemplates,
} from '../core/widgetTemplates';
import type {
  BaseBlueprint,
  BlueprintEdge,
  EdgeControlPoint,
  BlueprintNode,
  BlueprintTemplate,
  CanvasAnnotation,
  EffectiveBlueprintNode,
  LocalNodePatch,
  LocalOverlayState,
  LODLevel,
  WidgetButtonSpec,
} from '../core/types';

export function useCanvasEdgeOps(ctx: Record<string, any>) {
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
      if (!baseRef.current.edges[edgeId]) return;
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
  return { handleUpdateEdgeControlPoints, handleEditEdgeLabel, handleCommitEdgeLabel, handleCancelEditEdgeLabel, handleOpenEdgeSettings, handleUpdateEdge, handleDeleteEdgeById };
}
