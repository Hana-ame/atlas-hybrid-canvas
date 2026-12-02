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

export function useCanvasDragDrop(ctx: Record<string, any>) {
  const { allTemplates, instantiateTemplateAt, rf, rfStore, setTemplateDrawerOpen } = ctx;
  const handleCreateTemplateCenter = useCallback(
    (tpl: BlueprintTemplate) => {
      const [tx, ty, rawZoom] = rfStore.getState().transform;
      const zoom = Math.max(0.1, rawZoom || 1);
      const offset = Math.round((Math.random() - 0.5) * 60);
      const centerX = (window.innerWidth * 0.55 - tx) / zoom - 140 + offset;
      const centerY = (window.innerHeight * 0.5 - ty) / zoom - 80 + offset;
      instantiateTemplateAt(tpl, centerX, centerY);
      if (typeof window !== 'undefined' && window.innerWidth < 768) {
        setTemplateDrawerOpen(false);
      }
    },
    [rfStore, instantiateTemplateAt]
  );

  // 画布接收从左侧模板库拖出的控件（所见即所得 Drop！）
  const handleDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }, []);

  const handleDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      const tplId =
        e.dataTransfer.getData(TEMPLATE_DRAG_MIME) || e.dataTransfer.getData('text/plain');
      if (!tplId) return;
      const tpl = allTemplates.find((t) => t.id === tplId);
      if (!tpl) return;

      const worldPos = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      const halfW = tpl.nodePreset ? tpl.nodePreset.width * 0.5 : 140;
      const halfH = tpl.nodePreset ? 24 : 16;
      instantiateTemplateAt(tpl, worldPos.x - halfW, worldPos.y - halfH);
    },
    [allTemplates, rf, instantiateTemplateAt]
  );

  const executeUnifiedWidgetScriptRef = useRef<
    (
      nodeId: string,
      trigger: ScriptTriggerEvent,
      overrideVars?: Record<string, unknown>,
      depth?: number,
      peerOverrides?: Record<string, Partial<PeerWidgetSnapshot>>,
      edgesOverride?: Record<string, BlueprintEdge>
    ) => Promise<void>
  >(async () => {});

  return { handleCreateTemplateCenter, handleDragOver, handleDrop };
}
