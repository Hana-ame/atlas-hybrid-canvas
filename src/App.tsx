import { useCanvasDragDrop } from './hooks/canvas/useCanvasDragDrop';
import { useWidgetScriptExecution } from './hooks/script/useWidgetScriptExecution';
import { useCanvasNodeOps } from './hooks/canvas/useCanvasNodeOps';
import { useCanvasEdgeOps } from './hooks/canvas/useCanvasEdgeOps';
import { useCanvasEdgeConnections } from './hooks/canvas/useCanvasEdgeConnections';
import type { CanvasEdgeConnectionsCtx, CanvasEdgeOpsCtx, CanvasHookCtx, CanvasNodeOpsCtx } from './hooks/canvas/canvasCtx';
/**
 * @file App.tsx
 * @description Atlas Hybrid Canvas 顶层工作台容器。
 * 核心职责：
 * 1. 维护权威底座（BaseBlueprint）与个人叠加层（LocalOverlayState，IndexedDB 异步持久化）；
 * 2. 使用 React Flow v12 受控状态 + applyNodeChanges 保持节点 measured/dragging 稳定，根治拖动频闪；
 * 3. 通过粗粒度 viewportBucketKey 与迟滞 LOD（<32% / >38%）协调上层 DOM 与底层 Canvas 瓦片交接；
 * 4. 统一调度 Web Worker 控件脚本（vars.contents / widgets.create / emit / broadcast / canvas 改背景）；
 * 5. 提供左侧所见即所得拖放模板库、右侧属性脚本编辑器及带 X-Blueprint-Save-Key 鉴权的保存弹窗。
 */

import { DEFAULT_ROOM_PATH, buildBrowserRoomUrl, buildRoomBlueprintPublishUrl, buildRoomBlueprintUrl, buildRoomHistoryUrl, buildRoomRollbackUrl, extractRoomPathFromBrowserLocation } from './core/sync/roomPath';
import { isSafeImageUrl } from './core/media/mediaHelper';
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
  MiniMap,
  Panel,
  SelectionMode,
  ReactFlowProvider,
  applyNodeChanges,
  useReactFlow,
  useStore,
  useStoreApi,
  type Edge,
  type Node,
  type NodeChange,
} from '@xyflow/react';
import {
  BookmarkPlus,
  Copy,
  Download,
  KeyRound,
  Layers,
  Link2,
  Moon,
  RotateCcw,
  Sun,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import { AnnotationNode, type AnnotationNodeData } from './canvas/AnnotationNode';
import { DanglingPlugNode, type DanglingPlugNodeData } from './canvas/DanglingPlugNode';
import { ControllableEdge } from './canvas/ControllableEdge';
import { areControlPointsEqual, resolveEdgeStrokeDasharray, sanitizeControlPoints } from './core/graph/edgePath';
import { ChunkUnderlayCanvas } from './canvas/ChunkUnderlayCanvas';
import { WidgetNode, type WidgetNodeData } from './canvas/WidgetNode';
import { NodeInspectorPanel } from './components/NodeInspectorPanel';
import { EdgeInspectorPanel } from './components/EdgeInspectorPanel';
import { getReactiveTargetNodeIds } from './core/graph/edgeGraph';
import { useCanvasShortcuts } from './hooks/canvas/useCanvasShortcuts';
import { useCanvasToolbarState } from './hooks/canvas/useCanvasToolbarState';
import { useCanvasUiState } from './hooks/canvas/useCanvasUiState';
import { useRoomVersionHistory } from './hooks/room/useRoomVersionHistory';
import { useRoomCollaboration } from './hooks/room/useRoomCollaboration';
import { useBlueprintIO } from './hooks/script/useBlueprintIO';
import { useTheme } from './hooks/canvas/useTheme';

// 弹窗与右侧属性面板按需分包，降低首屏主包体积
// NodeInspectorPanel 已改为同步直载，确保点击设置按钮零延迟响应
// EdgeInspectorPanel 已改为同步直载
import type { RoomStatus } from './core/sync/roomClient';
import { ConnectedFloatingToolbar, LOD_LABELS, toFiniteNum } from './components/CanvasChrome';
import { DiagnosticsPopover } from './components/CanvasDialogs';
import { CanvasTopBar } from './components/CanvasTopBar';
import { AtlasMiniMapNode } from './components/AtlasMiniMapNode';
import { CanvasWorkspaceProvider, type CanvasActionsContextValue, type CanvasUiContextValue } from './components/CanvasWorkspaceContext';
import { CanvasSideDrawers } from './components/CanvasSideDrawers';
import { CanvasModalsOverlay } from './components/CanvasModalsOverlay';
import { buildReactFlowEdges, computeNodeHoverHighlight, getNodeHoverRole } from './core/graph/rfEdgeBuilder';
import { useCanvasBackendSave } from './hooks/room/useCanvasBackendSave';
import { useCanvasRfNodesSync } from './hooks/canvas/useCanvasRfNodesSync';
import { useWorkspaceBindings } from './hooks/canvas/useWorkspaceBindings';
import { useTemplateInstantiation } from './hooks/script/useTemplateInstantiation';
import { useRoomUrlSync } from './hooks/room/useRoomUrlSync';
import { ChunkManager } from './core/graph/chunkManager';
import { ChunkTileCache } from './core/graph/chunkTileCache';
import { computeThreeRingBounds, filterVisibleEdges, isBoxIntersecting } from './core/graph/viewportCulling';
import {
  applyNodePatchesToBase,
  applyNodePatchesToOverlay,
  createEmptyOverlay,
  flushLocalOverlaySave,
  loadLocalOverlay,
  pickLocalNodePatch,
  resolveEffectiveAnnotations,
  resolveEffectiveNodes,
} from './core/sync/layeredStore';
import {
  type EdgeSnapshot,
  type PeerWidgetSnapshot,
  type ScriptTriggerEvent,
} from './core/scriptSandbox';
import { useBlueprintHistory } from './hooks/script/useBlueprintHistory';
import { useOverlaySync } from './hooks/room/useOverlaySync';
import { proxyHeaders, waitForAuthSessionReady } from './core/net/apiClient';
import { executeHttpButtonAction } from './core/net/httpButton';
import { defaultRoomWsUrl, getClientAuthCapabilities, hasBackend, refreshClientAuthCapabilities } from './core/runtime/runtimeConfig';
import { syncActiveRoomCordisAsync } from './plugins/cordisPlugin';
import { canvasStore } from './store/canvasStore';
import { createDefaultRoomTransport } from './core/sync/roomTransport';
import { normalizeRoomPath } from './core/sync/roomPath';
import { createSeedBlueprint, spawnStressChunks } from './core/templates/seedBlueprint';
import {
  BUILTIN_TEMPLATES,
  loadCustomTemplates,
  nodeToCustomTemplate,
  saveCustomTemplates,
} from './core/templates/widgetTemplates';
import {
  buildGroupTemplateFromSelection,
  instantiateGroupTemplate,
  loadGroupTemplates,
  saveGroupTemplates,
  type GroupTemplate,
} from './core/templates/groupTemplates';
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
} from './core/types';

const nodeTypes = {
  widget: WidgetNode,
  annotation: AnnotationNode,
  plug: DanglingPlugNode,
};
const edgeTypes = {
  controllable: ControllableEdge,
};
const SELF_CID = `client-${Math.random().toString(36).slice(2, 7)}`;

// ZoomBadge, ConnectedFloatingToolbar, LOD_LABELS & toFiniteNum extracted to ./components/CanvasChrome

function HybridCanvasWorkspace() {
  const [base, setBase] = useState<BaseBlueprint>(() => createSeedBlueprint());
  const [overlay, setOverlay] = useState<LocalOverlayState>(() => createEmptyOverlay());
  const [customTemplates, setCustomTemplates] = useState<BlueprintTemplate[]>([]);
  const [groupTemplates, setGroupTemplates] = useState<GroupTemplate[]>(() => loadGroupTemplates());
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const overlayHydratedRef = useRef(false);
  const suppressNextContextMenuRef = useRef(false);
  const rightPanMovedRef = useRef(false);

  const {
    annotationEditMode,
    setAnnotationEditMode,
    showMinimap,
    setShowMinimap,
    showDiagnostics,
    setShowDiagnostics,
    quickAddPos,
    setQuickAddPos,
    templateDrawerOpen,
    setTemplateDrawerOpen,
    inspectingNodeId,
    setInspectingNodeId,
    inspectingEdgeId,
    setInspectingEdgeId,
    busyButtonKey,
    setBusyButtonKey,
    saveModalOpen,
    setSaveModalOpen,
    historyDrawerOpen,
    setHistoryDrawerOpen,
    widgetHistoryNodeId,
    setWidgetHistoryNodeId,
  } = useCanvasToolbarState();
  const textEditHistoryTimerRef = useRef<number | null>(null);
  const {
    showChunkGrid,
    setShowChunkGrid,
    saveKeyInput,
    setSaveKeyInput,
    saveKeyError,
    setSaveKeyError,
    rollbackError,
    setRollbackError,
    isSavingBase,
    setIsSavingBase,
    searchOpen,
    setSearchOpen,
    roomModalOpen,
    setRoomModalOpen,
    statusLog,
    setStatusLog,
    scriptLogsByNode,
    setScriptLogsByNode,
    appendNodeLogs,
    handleClearScriptLogs,
  } = useCanvasUiState();

  useEffect(() => {
    if (!multiSelectMode || typeof window === 'undefined') return;
    let holdTimer: number | null = null;
    let downX = 0;
    let downY = 0;
    let tracking = false;

    const clearHold = () => {
      if (holdTimer !== null) {
        window.clearTimeout(holdTimer);
        holdTimer = null;
      }
    };

    const onPointerDown = (ev: PointerEvent) => {
      if (ev.button !== 2) return;
      tracking = true;
      rightPanMovedRef.current = false;
      downX = ev.clientX;
      downY = ev.clientY;
      clearHold();
      holdTimer = window.setTimeout(() => {
        holdTimer = null;
        if (!rightPanMovedRef.current) {
          suppressNextContextMenuRef.current = true;
          setMultiSelectMode(false);
          setStatusLog('已退出框选模式');
        }
      }, 380);
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (!tracking) return;
      if (Math.hypot(ev.clientX - downX, ev.clientY - downY) > 6) {
        rightPanMovedRef.current = true;
        clearHold();
      }
    };

    const onPointerEnd = () => {
      tracking = false;
      clearHold();
    };

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('pointerup', onPointerEnd, true);
    window.addEventListener('pointercancel', onPointerEnd, true);
    return () => {
      clearHold();
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerup', onPointerEnd, true);
      window.removeEventListener('pointercancel', onPointerEnd, true);
    };
  }, [multiSelectMode, setStatusLog]);

  // roomName 必须在任何依赖它的 hook（useRoomVersionHistory 等）之前声明
  const [roomName, setRoomName] = useState<string>(() =>
    typeof window !== 'undefined'
      ? extractRoomPathFromBrowserLocation(window.location.pathname, import.meta.env.BASE_URL, window.location.search)
      : DEFAULT_ROOM_PATH
  );
  const roomNameRef = useRef(roomName);
  roomNameRef.current = roomName;
  const [loadedRoomName, setLoadedRoomName] = useState<string | null>(null);
  const {
    roomHistory,
    historyLoading,
    widgetHistory,
    widgetHistoryLoading,
    loadRoomHistory,
    loadWidgetHistory,
  } = useRoomVersionHistory({ roomNameRef, getHeaders: proxyHeaders });

  useEffect(() => {
    if (historyDrawerOpen) void loadRoomHistory();
  }, [historyDrawerOpen, loadRoomHistory]);

  useEffect(() => {
    if (widgetHistoryNodeId) void loadWidgetHistory(widgetHistoryNodeId);
  }, [widgetHistoryNodeId, loadWidgetHistory]);

  useEffect(() => {
    if (inspectingNodeId) {
      setHistoryDrawerOpen(false);
      setWidgetHistoryNodeId(null);
      setInspectingEdgeId(null);
    }
  }, [inspectingNodeId]);

  const handleRollbackVersion = async (version: number): Promise<boolean> => {
    const key = saveKeyInput.trim();
    setIsSavingBase(true);
    setRollbackError(null);
    try {
      const transport = createDefaultRoomTransport({
        hasBackend: hasBackend(),
        getHeaders: proxyHeaders,
      });
      const res = await transport.rollback(roomNameRef.current, version, key ? { saveKey: key } : undefined);
      if (!res.ok || !res.blueprint) {
        setRollbackError(res.error || `回档失败 (HTTP ${res.status})`);
        return false;
      }
      renderedScriptsRef.current.clear();
      setBase(res.blueprint as BaseBlueprint);
      setChunkSyncTick((t) => t + 1);
      setStatusLog(`已回档至版本 v${version}`);
      void loadRoomHistory();
      return true;
    } catch (err) {
      setRollbackError(err instanceof Error ? err.message : '回档请求失败');
      return false;
    } finally {
      setIsSavingBase(false);
    }
  };

  const handleOpenWidgetHistory = useCallback((nodeId: string) => {
    setWidgetHistoryNodeId((prev) => (prev === nodeId ? null : nodeId));
  }, []);

  // 1) IndexedDB 恢复就绪标记（驱动 useOverlaySync 防抖与跨页签同步）
  const [overlayHydrated, setOverlayHydrated] = useState(false);

  // 2) 外部 JSON 导入 ref
  const importInputRef = useRef<HTMLInputElement | null>(null);

  // 3) 多人实时协同房间（WebSocket + CRDT）
  const [roomWsUrl, setRoomWsUrl] = useState(() => defaultRoomWsUrl());

  useRoomUrlSync(roomName, setRoomName);
  const [roomStatus, setRoomStatus] = useState<RoomStatus>('disconnected');
  const roomStatusRef = useRef<RoomStatus>(roomStatus);
  roomStatusRef.current = roomStatus;

  const [renderVersion, setRenderVersion] = useState(0);
  const [chunkSyncTick, setChunkSyncTick] = useState(0);

  // 关键修复：使用 React Flow 原生受控 nodes 状态 + applyNodeChanges，
  // 彻底保留 React Flow v12 内部的 measured / dragging / selected 状态，消除拖动控件时高频消失再出现！
  const [rfNodes, setRfNodes] = useState<Node[]>([]);
  const rfNodesRef = useRef<Node[]>(rfNodes);
  rfNodesRef.current = rfNodes;

  const { preference: themePreference, resolvedTheme, isDark, toggleTheme, resetToSystem } = useTheme();
  const [lod, setLod] = useState<LODLevel>('micro');
  const rf = useReactFlow();
  const rfStore = useStoreApi();

  // 粗粒度视口桶 Key：按 256px 步进量化视口范围，平移每像素绝不触发 App 重渲染
  const viewportBucketKey = useStore((s) => {
    const [tx, ty, zoom] = s.transform;
    const w = s.width || 1280;
    const h = s.height || 800;
    const step = 256;
    const minX = Math.floor((-tx / zoom) / step) * step;
    const maxX = Math.ceil(((w - tx) / zoom) / step) * step;
    const minY = Math.floor((-ty / zoom) / step) * step;
    const maxY = Math.ceil(((h - ty) / zoom) / step) * step;
    return `${minX},${maxX},${minY},${maxY}`;
  });
  const prevViewportCenterRef = useRef<{ cx: number; cy: number } | null>(null);
  const threeRingBounds = useMemo(() => {
    const [minX, maxX, minY, maxY] = viewportBucketKey.split(',').map(Number);
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    let dirX = 0;
    let dirY = 0;
    if (prevViewportCenterRef.current) {
      const dx = cx - prevViewportCenterRef.current.cx;
      const dy = cy - prevViewportCenterRef.current.cy;
      if (Math.abs(dx) >= 128) dirX = dx > 0 ? 1 : -1;
      if (Math.abs(dy) >= 128) dirY = dy > 0 ? 1 : -1;
    }
    prevViewportCenterRef.current = { cx, cy };
    return computeThreeRingBounds({ minX, minY, maxX, maxY }, 512, dirX, dirY);
  }, [viewportBucketKey]);

  const chunkManagerRef = useRef<ChunkManager | null>(null);
  const tileCacheRef = useRef(new ChunkTileCache(160));
  useEffect(() => {
    tileCacheRef.current.clear();
    setRenderVersion((v) => v + 1);
  }, [isDark]);
  const draggingNodeIdsRef = useRef<Set<string>>(new Set());

  const allTemplates = useMemo(
    () => [...customTemplates, ...BUILTIN_TEMPLATES],
    [customTemplates]
  );


  const baseRef = useRef(base);
  baseRef.current = base;
  const overlayRef = useRef(overlay);
  overlayRef.current = overlay;

  const renderedScriptsRef = useRef<Set<string>>(new Set());

  const bumpChunkSyncTick = useCallback(() => {
    renderedScriptsRef.current.clear();
    setChunkSyncTick((t) => t + 1);
  }, []);
  const { pushHistory, handleUndo, handleRedo, historyMeta } = useBlueprintHistory(
    baseRef,
    overlayRef,
    setBase,
    setOverlay,
    setStatusLog,
    bumpChunkSyncTick
  );

  const deleteSelectedRef = useRef<() => void>(() => {});
  const handleShortcutDelete = useCallback(() => deleteSelectedRef.current(), []);
  const handleShortcutEscape = useCallback(() => {
    setMultiSelectMode(false);
    setEditingEdgeLabelId(null);
    setQuickAddPos(null);
  }, []);
  const toggleSearchOpen = useCallback(() => setSearchOpen((v) => !v), []);
  useCanvasShortcuts({
    onToggleSearch: toggleSearchOpen,
    onUndo: handleUndo,
    onRedo: handleRedo,
    onDeleteSelected: handleShortcutDelete,
    onEscape: handleShortcutEscape,
  });

  // URL Hash 精确分区跳转（/#chunk=cx,cy&zoom=z）
  useEffect(() => {
    const hash = window.location.hash;
    const m = hash.match(/chunk=(-?\d+),(-?\d+)(?:&zoom=(\d+(?:\.\d+)?))?/);
    if (!m) return;
    const cx = Number(m[1]);
    const cy = Number(m[2]);
    const zoom = m[3] ? Math.max(0.15, Math.min(2.2, Number(m[3]))) : 0.85;
    const timer = window.setTimeout(() => {
      rf.setCenter(cx * 512 + 256, cy * 512 + 256, { zoom, duration: 350 });
      setStatusLog(`已按 URL 坐标定位到 Chunk (${cx}, ${cy})`);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [rf]);

  const { handleCopyChunkLink, handleExportJSON, handleImportJSONFile } = useBlueprintIO({
    selfCid: SELF_CID,
    baseRef,
    overlayRef,
    rfStore,
    pushHistory,
    setBase,
    setOverlay,
    setStatusLog,
    setChunkSyncTick,
    setScriptLogsByNode,
    renderedScriptsRef,
  });

  const { roomClientRef, handleConnectRoom, handleDisconnectRoom } = useRoomCollaboration({
    selfCid: SELF_CID,
    base,
    baseRef,
    roomWsUrl,
    roomName,
    roomNameRef,
    autoConnect: hasBackend() && loadedRoomName === roomName,
    roomStatus,
    setRoomStatus,
    setRoomModalOpen,
    setBase,
    setOverlay,
    setStatusLog,
    setChunkSyncTick,
    setScriptLogsByNode,
    setInspectingNodeId,
    renderedScriptsRef,
  });

  const effectiveNodes = useMemo(() => resolveEffectiveNodes(base, overlay), [base, overlay]);
  const effectiveAnnotations = useMemo(
    () => resolveEffectiveAnnotations(base, overlay),
    [base, overlay]
  );
  const effectiveNodesRef = useRef(effectiveNodes);
  const validateConnectionByWidgetsRef = useRef<
    (source: string, target: string, fromPort: string, toPort: string, activeEdgeMap: Record<string, BlueprintEdge>) => Promise<{ ok: boolean; reason?: string }>
  >(async () => ({ ok: true }));
  const edgesRef = useRef(base.edges);
  edgesRef.current = base.edges;
  effectiveNodesRef.current = effectiveNodes;
  const effectiveAnnotationsRef = useRef(effectiveAnnotations);
  effectiveAnnotationsRef.current = effectiveAnnotations;

  if (!chunkManagerRef.current) {
    const cm = new ChunkManager(512);
    cm.rebuild(effectiveNodes, effectiveAnnotations);
    chunkManagerRef.current = cm;
  }

  // 迟滞区间 LOD 监听
  useEffect(() => {
    const syncLod = (zoom: number) => {
      setLod((prev) => {
        if (prev !== 'macro' && zoom < 0.32) return 'macro';
        if (prev === 'macro' && zoom > 0.38) return zoom < 0.72 ? 'meso' : 'micro';
        if (prev !== 'macro') return zoom < 0.72 ? 'meso' : 'micro';
        return prev;
      });
    };
    syncLod(rfStore.getState().transform[2]);
    return rfStore.subscribe((state) => {
      syncLod(state.transform[2]);
    });
  }, [rfStore]);

  // 仅在底座更新、注释变更、切换 LOD、切换注释编辑态或拖拽松手时重建 Chunk 索引与瓦片缓存
  const isFirstEffectRef = useRef(true);
  useEffect(() => {
    if (isFirstEffectRef.current) {
      isFirstEffectRef.current = false;
      return;
    }
    if (draggingNodeIdsRef.current.size > 0) return;
    chunkManagerRef.current?.rebuild(effectiveNodesRef.current, effectiveAnnotationsRef.current);
    setRenderVersion((v) => v + 1);
  }, [base.version, effectiveAnnotations, lod, annotationEditMode, chunkSyncTick]);

  // 仅在切换注释编辑模式时清空瓦片缓存，常规节点编辑由分块级签名精准失效
  useEffect(() => {
    tileCacheRef.current.clear();
  }, [annotationEditMode]);

  // 启动时恢复自定义模板，并随 roomName 隔离加载对应房间的本地叠加层
  useEffect(() => {
    let active = true;
    void loadCustomTemplates().then((savedTpls) => {
      if (active) setCustomTemplates(savedTpls);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    flushLocalOverlaySave();
    overlayHydratedRef.current = false;
    setOverlayHydrated(false);
    void loadLocalOverlay(roomName).then((savedOverlay) => {
      if (!active) return;
      overlayHydratedRef.current = true;
      setOverlayHydrated(true);
      setOverlay(savedOverlay);
      setChunkSyncTick((t) => t + 1);
    });
    return () => {
      active = false;
    };
  }, [roomName]);

  // 按当前房间路径加载独立蓝图（首次加载及切换房间 / 浏览器前进后退均自动重新拉取）
  const initialRoomLoadRef = useRef(true);
  useEffect(() => {
    let active = true;
    const isInitial = initialRoomLoadRef.current;
    initialRoomLoadRef.current = false;
    void (async () => {
      await waitForAuthSessionReady();
      if (!active) return;
      if (hasBackend()) {
        void refreshClientAuthCapabilities(roomName).then((caps) => {
          canvasStore.setState({ roomName: normalizeRoomPath(roomName), authCapabilities: caps });
          void syncActiveRoomCordisAsync(roomName, baseRef.current.cordisPlugins, { canRunPlugins: caps.canRunScripts }).then((names) => canvasStore.setState({ activePluginNames: names }));
        });
      }
      try {
        const transport = createDefaultRoomTransport({
          hasBackend: hasBackend(),
          getHeaders: proxyHeaders,
        });
        const loaded = await transport.loadBlueprint(roomName);
        if (loaded.ok) {
          if (!active) return;
          const bp = loaded.blueprint as BaseBlueprint | null;
          if (bp && bp.nodes) {
            renderedScriptsRef.current.clear();
            setBase(bp);
            setChunkSyncTick((t) => t + 1);
          } else if (!isInitial) {
            renderedScriptsRef.current.clear();
            setBase(createSeedBlueprint());
            setChunkSyncTick((t) => t + 1);
          }
        }
      } catch {
        // 离线或无后端时保留当前/种子蓝图
      } finally {
        if (active) setLoadedRoomName(roomName);
      }
    })();
    return () => {
      active = false;
    };
  }, [roomName]);

  useEffect(() => {
    const activeCaps = getClientAuthCapabilities();
    canvasStore.setState({ roomName: normalizeRoomPath(roomName), authCapabilities: activeCaps });
    void syncActiveRoomCordisAsync(roomName, base.cordisPlugins, { canRunPlugins: activeCaps.canRunScripts }).then((names) => canvasStore.setState({ activePluginNames: names }));
  }, [roomName, base.cordisPlugins]);

  // 本地叠加层 300ms 防抖写盘 + beforeunload 刷盘 + BroadcastChannel 跨页签防回环同步
  const handleRemoteOverlayApplied = useCallback(() => setChunkSyncTick((t) => t + 1), []);
  useOverlaySync(overlay, overlayHydrated, setOverlay, setStatusLog, handleRemoteOverlayApplied, roomName);

  const instantiateTemplateAt = useTemplateInstantiation({
    SELF_CID,
    baseRef,
    effectiveNodesRef,
    effectiveAnnotationsRef,
    pushHistory,
    setBase,
    setInspectingNodeId,
    setChunkSyncTick,
    setStatusLog,
  });

  const canvasCtx: CanvasHookCtx = { SELF_CID, allTemplates, appendNodeLogs, baseRef, edgesRef, effectiveNodes, effectiveNodesRef, instantiateTemplateAt, overlayHydrated, overlayRef, pushHistory, renderedScriptsRef, rf, rfStore, roomStatusRef, setBase, setBusyButtonKey, setChunkSyncTick, setCustomTemplates, setInspectingNodeId, setOverlay, setScriptLogsByNode, setStatusLog, setTemplateDrawerOpen, textEditHistoryTimerRef, threeRingBounds, validateConnectionByWidgetsRef };
  const { handleCreateTemplateCenter, handleDragOver, handleDrop } = useCanvasDragDrop(canvasCtx);
  const {
    handleRunButton, handleRunScriptClick, handleScriptInputChange, handleSliderChange, handleSliderCommit,
    handlePad2DChange, handlePad2DCommit, handleImageButtonTrigger, handleBatchUpdateRuntimeVars,
    handleScriptInputSubmit, handleToggleLock, handleToggleDataLock, handleRunScriptRefresh, handleResetNodeLocal,
    // 脚本调度器与协同 patch 提交器在 hook 内部实现，节点操作 hook 与 App 自身都要用，这里统一取出后回灌 ctx
    executeUnifiedWidgetScript, buildPeerSnapshots, buildEdgeSnapshots, commitInteractiveNodePatches,
  } = useWidgetScriptExecution(canvasCtx);
  const nodeOpsCtx: CanvasNodeOpsCtx = { ...canvasCtx, commitInteractiveNodePatches, executeUnifiedWidgetScript };
  const { handlePatchNode, handleEditTitle, handleEditBody, handleRemoveDanglingPlug, handleOpenInspector, handleResizeNode, handleUpdateDefaultVar, handleDeleteDefaultVar, handleDuplicateNode, handleDeleteNode, handleSaveAsTemplate, handleDeleteCustomTemplate, handleUpdateAnnotation, handleDeleteAnnotation } = useCanvasNodeOps(nodeOpsCtx);

  const { onNodesChange } = useCanvasRfNodesSync({
    SELF_CID, lod, viewportBucketKey, renderVersion, threeRingBounds,
    chunkManagerRef, draggingNodeIdsRef, edgesRef, rfNodesRef, effectiveNodesRef,
    effectiveNodes, effectiveAnnotations, annotationEditMode,
    widgetHistoryNodeId, widgetHistory, widgetHistoryLoading, busyButtonKey,
    setRfNodes, setBase, setChunkSyncTick, pushHistory, commitInteractiveNodePatches,
    handleRunButton, handleRunScriptClick, handleScriptInputChange, handleSliderChange,
    handleSliderCommit, handlePad2DChange, handlePad2DCommit, handleImageButtonTrigger,
    handleBatchUpdateRuntimeVars, handleScriptInputSubmit, handleToggleLock, handleToggleDataLock, handleResetNodeLocal,
    handleEditTitle, handleEditBody, handleResizeNode, handleOpenInspector,
    handleDuplicateNode, handleDeleteNode, handleRemoveDanglingPlug, handleOpenWidgetHistory,
    handleUpdateAnnotation, handleDeleteAnnotation,
  });

  const mountedWidgetIdSet = useMemo(() => {
    const s = new Set<string>();
    for (const n of rfNodes) {
      if (!n.id.startsWith('ann-node:')) s.add(n.id);
    }
    return s;
  }, [rfNodes]);

  const selectedWidgetIds = useMemo(
    () => rfNodes.filter((n) => n.selected && n.type === 'widget').map((n) => n.id),
    [rfNodes]
  );

  const handleSaveGroupTemplate = useCallback(() => {
    if (selectedWidgetIds.length === 0) return;
    const defaultName = `组合模板 (${selectedWidgetIds.length} 组件)`;
    const input = typeof window !== 'undefined' ? window.prompt('请输入大模板名称：', defaultName) : defaultName;
    if (input === null) return;
    const tpl = buildGroupTemplateFromSelection(input, selectedWidgetIds, effectiveNodesRef.current, baseRef.current.edges);
    if (!tpl) {
      setStatusLog('未能创建大模板：所选节点无效');
      return;
    }
    setGroupTemplates((prev) => {
      const next = [tpl, ...prev];
      saveGroupTemplates(next);
      return next;
    });
    setTemplateDrawerOpen(true);
    setStatusLog(`已保存大模板「${tpl.name}」（${tpl.nodes.length} 组件 / ${tpl.edges.length} 连线）`);
  }, [selectedWidgetIds, setStatusLog, setTemplateDrawerOpen]);

  const handleInstantiateGroupTemplate = useCallback(
    (tpl: GroupTemplate) => {
      const center = rf.screenToFlowPosition({
        x: typeof window !== 'undefined' ? window.innerWidth * 0.5 : 640,
        y: typeof window !== 'undefined' ? window.innerHeight * 0.5 : 360,
      });
      const created = instantiateGroupTemplate(
        tpl,
        center.x - tpl.width * 0.5,
        center.y - tpl.height * 0.5,
        SELF_CID
      );
      if (created.nodes.length === 0) return;
      pushHistory();
      setBase((prev) => {
        const nextNodes = { ...prev.nodes };
        const nextEdges = { ...prev.edges };
        for (const n of created.nodes) nextNodes[n.id] = n;
        for (const e of created.edges) nextEdges[e.id] = e;
        return { ...prev, version: prev.version + 1, nodes: nextNodes, edges: nextEdges };
      });
      setChunkSyncTick((t) => t + 1);
      setStatusLog(`已插入大模板「${tpl.name}」（${created.nodes.length} 组件 / ${created.edges.length} 连线）`);
    },
    [pushHistory, rf, setBase, setChunkSyncTick, setStatusLog]
  );

  const handleDeleteGroupTemplate = useCallback(
    (id: string) => {
      setGroupTemplates((prev) => {
        const next = prev.filter((g) => g.id !== id);
        saveGroupTemplates(next);
        return next;
      });
      setStatusLog('已删除组合大模板');
    },
    [setStatusLog]
  );

  const handleDuplicateSelectedGroup = useCallback(() => {
    if (selectedWidgetIds.length === 0) return;
    const tpl = buildGroupTemplateFromSelection('__dup__', selectedWidgetIds, effectiveNodesRef.current, baseRef.current.edges);
    if (!tpl) return;
    let minX = Infinity;
    let minY = Infinity;
    for (const id of selectedWidgetIds) {
      const node = effectiveNodesRef.current[id];
      if (!node || node.danglingPlug) continue;
      minX = Math.min(minX, node.x);
      minY = Math.min(minY, node.y);
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY)) return;
    const created = instantiateGroupTemplate(tpl, minX + 80, minY + 80, SELF_CID);
    const createdIdSet = new Set(created.nodes.map((n) => n.id));
    pushHistory();
    setBase((prev) => {
      const nextNodes = { ...prev.nodes };
      const nextEdges = { ...prev.edges };
      for (const n of created.nodes) nextNodes[n.id] = n;
      for (const e of created.edges) nextEdges[e.id] = e;
      return { ...prev, version: prev.version + 1, nodes: nextNodes, edges: nextEdges };
    });
    setRfNodes((prev) => prev.map((n) => ({ ...n, selected: createdIdSet.has(n.id) })));
    setChunkSyncTick((t) => t + 1);
    setStatusLog(`已整体复制 ${created.nodes.length} 个组件与 ${created.edges.length} 条内部连线`);
  }, [pushHistory, selectedWidgetIds, setBase, setChunkSyncTick, setRfNodes, setStatusLog]);

  const handleDeleteSelectedGroup = useCallback(() => {
    if (selectedWidgetIds.length === 0) return;
    const targetSet = new Set(selectedWidgetIds.filter((id) => !effectiveNodesRef.current[id]?.locked));
    if (targetSet.size === 0) {
      setStatusLog('所选组件均已锁定，请先解锁后再删除');
      return;
    }
    pushHistory();
    setBase((prev) => {
      const nextNodes = { ...prev.nodes };
      const nextEdges = { ...prev.edges };
      for (const id of targetSet) delete nextNodes[id];
      for (const [eid, e] of Object.entries(nextEdges)) {
        if (targetSet.has(e.source) || targetSet.has(e.target)) delete nextEdges[eid];
      }
      return { ...prev, version: prev.version + 1, nodes: nextNodes, edges: nextEdges };
    });
    if (inspectingNodeId && targetSet.has(inspectingNodeId)) setInspectingNodeId(null);
    setChunkSyncTick((t) => t + 1);
    setStatusLog(`已整体删除 ${targetSet.size} 个组件及关联连线`);
  }, [inspectingNodeId, pushHistory, selectedWidgetIds, setBase, setChunkSyncTick, setInspectingNodeId, setStatusLog]);

  deleteSelectedRef.current = () => {
    const selectedNodes = rfNodesRef.current.filter((n) => n.selected);
    const widgetIds = selectedNodes
      .filter((n) => n.type === 'widget' && !effectiveNodesRef.current[n.id]?.locked)
      .map((n) => n.id);
    const lockedWidgetCount = selectedNodes.filter(
      (n) => n.type === 'widget' && effectiveNodesRef.current[n.id]?.locked
    ).length;
    const annIds = selectedNodes
      .filter((n) => n.id.startsWith('ann-node:'))
      .map((n) => n.id.slice('ann-node:'.length));
    const edgeIds = Array.from(selectedEdgeIds).filter((eid) => Boolean(baseRef.current.edges[eid]));

    if (widgetIds.length === 0 && annIds.length === 0 && edgeIds.length === 0) {
      if (lockedWidgetCount > 0) setStatusLog('所选组件已锁定，请先解锁后再删除');
      return;
    }

    const wSet = new Set(widgetIds);
    const aSet = new Set(annIds);
    const eSet = new Set(edgeIds);
    pushHistory();
    setBase((prev) => {
      const nextNodes = { ...prev.nodes };
      const nextAnns = { ...prev.annotations };
      const nextEdges = { ...prev.edges };
      for (const wid of wSet) delete nextNodes[wid];
      for (const aid of aSet) delete nextAnns[aid];
      for (const eid of eSet) delete nextEdges[eid];
      for (const [eid, e] of Object.entries(nextEdges)) {
        if (wSet.has(e.source) || wSet.has(e.target)) delete nextEdges[eid];
      }
      return {
        ...prev,
        version: prev.version + 1,
        nodes: nextNodes,
        annotations: nextAnns,
        edges: nextEdges,
      };
    });
    if (inspectingNodeId && wSet.has(inspectingNodeId)) setInspectingNodeId(null);
    if (inspectingEdgeId && eSet.has(inspectingEdgeId)) setInspectingEdgeId(null);
    if (eSet.size > 0) setSelectedEdgeIds(new Set());
    setChunkSyncTick((t) => t + 1);
    const parts: string[] = [];
    if (wSet.size > 0) parts.push(`${wSet.size} 个组件`);
    if (aSet.size > 0) parts.push(`${aSet.size} 个注释`);
    if (eSet.size > 0) parts.push(`${eSet.size} 条连线`);
    setStatusLog(`已删除 ${parts.join('、')}`);
  };

  const edgeCtx: CanvasEdgeOpsCtx = { SELF_CID, baseRef, pushHistory, setBase, setHistoryDrawerOpen, setInspectingEdgeId, setInspectingNodeId, setStatusLog, setWidgetHistoryNodeId };
  const {
    handleUpdateEdgeControlPoints, handleEditEdgeLabel, handleCommitEdgeLabel, handleCancelEditEdgeLabel,
    handleOpenEdgeSettings, handleUpdateEdge, handleDeleteEdgeById,
    selectedEdgeIds, setSelectedEdgeIds, editingEdgeLabelId, setEditingEdgeLabelId,
  } = useCanvasEdgeOps(edgeCtx);

  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const hoverHighlight = useMemo(
    () => computeNodeHoverHighlight(hoveredNodeId, base.edges),
    [hoveredNodeId, base.edges]
  );

  const displayRfNodes: Node[] = useMemo(() => {
    if (!hoverHighlight) return rfNodes;
    return rfNodes.map((n) => {
      if (n.type !== 'widget') return n;
      return {
        ...n,
        data: {
          ...(n.data as WidgetNodeData),
          hoverHighlightRole: getNodeHoverRole(n.id, hoverHighlight),
        },
      };
    });
  }, [rfNodes, hoverHighlight]);

  const rfEdges: Edge[] = useMemo(
    () =>
      buildReactFlowEdges({
        lod,
        edges: base.edges,
        nodes: base.nodes,
        mountedWidgetIdSet,
        selectedEdgeIds,
        editingEdgeLabelId,
        hoverHighlight,
        edgeRuntimeMap: overlay.edgeRuntime,
        onUpdateControlPoints: handleUpdateEdgeControlPoints,
        onEditLabel: handleEditEdgeLabel,
        onCommitLabel: handleCommitEdgeLabel,
        onCancelEditLabel: handleCancelEditEdgeLabel,
        onOpenSettings: handleOpenEdgeSettings,
      }),
    [
      lod,
      base.edges,
      base.nodes,
      mountedWidgetIdSet,
      selectedEdgeIds,
      editingEdgeLabelId,
      hoverHighlight,
      overlay.edgeRuntime,
      handleUpdateEdgeControlPoints,
      handleEditEdgeLabel,
      handleCommitEdgeLabel,
      handleCancelEditEdgeLabel,
      handleOpenEdgeSettings,
    ]
  );

  const edgeConnectionsCtx: CanvasEdgeConnectionsCtx = {
    ...canvasCtx,
    ...nodeOpsCtx,
    buildEdgeSnapshots,
    buildPeerSnapshots,
    handleRemoveDanglingPlug,
    setEditingEdgeLabelId,
    setSelectedEdgeIds,
  };
  const {
    onConnect,
    onReconnectStart,
    onReconnect,
    onReconnectEnd,
    onEdgesChange,
  } = useCanvasEdgeConnections(edgeConnectionsCtx);


  const { handleSaveToBackend, handleSpawnStress } = useCanvasBackendSave({
    SELF_CID,
    base,
    overlay,
    saveKeyInput,
    historyDrawerOpen,
    roomNameRef,
    rf,
    setBase,
    setOverlay,
    setIsSavingBase,
    setSaveKeyError,
    setSaveModalOpen,
    setChunkSyncTick,
    setStatusLog,
    loadRoomHistory,
  });

  const inspectingNode = inspectingNodeId ? effectiveNodes[inspectingNodeId] ?? null : null;
  const inspectingEdge = inspectingEdgeId && base.edges[inspectingEdgeId] ? base.edges[inspectingEdgeId] : null;
  const inspectingEdgeSourceTitle = inspectingEdge ? base.nodes[inspectingEdge.source]?.title || inspectingEdge.source : '';
  const inspectingEdgeTargetTitle = inspectingEdge ? base.nodes[inspectingEdge.target]?.title || inspectingEdge.target : '';

  useEffect(() => {
    canvasStore.setState({
      roomName: normalizeRoomPath(roomName),
      roomStatus,
      revision: base.version,
      selectedNodeId: inspectingNodeId,
      selectedEdgeId: inspectingEdgeId,
    });
  }, [roomName, roomStatus, base.version, inspectingNodeId, inspectingEdgeId]);

  const { workspaceUi, workspaceActions } = useWorkspaceBindings({
    ui: {
      templateDrawerOpen, templateCount: allTemplates.length, lod, canUndo: historyMeta.canUndo,
      canRedo: historyMeta.canRedo, historyDrawerOpen, roomStatus, allTemplates, inspectingNode,
      scriptLogsByNode, roomName, roomHistory, historyLoading, isSavingBase, saveKeyInput,
      saveKeyError, rollbackError, inspectingEdge, inspectingEdgeSourceTitle, inspectingEdgeTargetTitle,
      statusLog, searchOpen, quickAddPos, roomModalOpen, roomWsUrl, saveModalOpen,
      showMinimap, annotationEditMode, showDiagnostics, isDark,
      multiSelectMode, groupTemplates,
    },
    rf, effectiveNodesRef, effectiveAnnotationsRef, renderedScriptsRef, roomClientRef,
    setTemplateDrawerOpen, setInspectingNodeId, setInspectingEdgeId, setSearchOpen, setRollbackError,
    setHistoryDrawerOpen, setRoomModalOpen, setSaveKeyError, setSaveModalOpen, setSaveKeyInput,
    setQuickAddPos, setChunkSyncTick, setStatusLog,
    setRoomWsUrl, setRoomName, setShowMinimap, setAnnotationEditMode, setShowDiagnostics,
    handleCreateTemplateCenter, handleUndo, handleRedo, handleDeleteCustomTemplate,
    handleClearScriptLogs, handlePatchNode, handleRunScriptRefresh, handleUpdateDefaultVar,
    handleDeleteDefaultVar, handleDuplicateNode, handleDeleteNode, handleResetNodeLocal,
    handleSaveAsTemplate, handleRollbackVersion, handleUpdateEdge, handleDeleteEdgeById,
    handleConnectRoom, handleDisconnectRoom, handleSaveToBackend, loadRoomHistory, toggleTheme,
    setMultiSelectMode, handleInstantiateGroupTemplate, handleDeleteGroupTemplate,
  });

  return (
    <CanvasWorkspaceProvider ui={workspaceUi} actions={workspaceActions}>
    <div
      className="relative h-full w-full overflow-hidden"
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      <CanvasTopBar />

      {/* 工程诊断与高级运维浮层（已抽离至 CanvasDialogs.tsx） */}
      <DiagnosticsPopover
        open={showDiagnostics}
        totalNodes={Object.keys(effectiveNodes).length}
        domNodes={rfNodes.length}
        tileCacheSize={tileCacheRef.current.size}
        showChunkGrid={showChunkGrid}
        onToggleChunkGrid={() => setShowChunkGrid((v) => !v)}
        onCopyChunkLink={() => void handleCopyChunkLink()}
        onExportJSON={handleExportJSON}
        onTriggerImport={() => importInputRef.current?.click()}
        onSpawnStress={handleSpawnStress}
        onResetLocalOverlay={() => {
          pushHistory();
          renderedScriptsRef.current.clear();
          setScriptLogsByNode({});
          setOverlay(createEmptyOverlay());
          setChunkSyncTick((t) => t + 1);
          setStatusLog('已清空所有个人本地叠加层，恢复后端权威默认值');
        }}
        importInputRef={importInputRef}
        onImportJSONFile={handleImportJSONFile}
      />

      <CanvasSideDrawers />

      {/* 上层 React Flow + 底层同步 Canvas 瓦片层 */}
      <ReactFlow
        colorMode={resolvedTheme}
        nodes={displayRfNodes}
        edges={rfEdges}
        onNodeMouseEnter={(_ev, node) => {
          if (node.type === 'widget') setHoveredNodeId(node.id);
        }}
        onNodeMouseLeave={(_ev, node) => {
          setHoveredNodeId((prev) => (prev === node.id ? null : prev));
        }}
        panOnDrag={multiSelectMode ? [1, 2] : true}
        selectionOnDrag={multiSelectMode}
        selectionMode={SelectionMode.Partial}
        zoomOnPinch
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        edgesReconnectable
        reconnectRadius={24}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onReconnectStart={onReconnectStart}
        onReconnect={onReconnect}
        onReconnectEnd={onReconnectEnd}
        onEdgeContextMenu={(ev, edge) => {
          ev.preventDefault();
          const initial = baseRef.current.edges[edge.id];
          if (!initial) return;
          const nextBi = !initial.bidirectional;
          pushHistory();
          setBase((prev) => {
            const cur = prev.edges[edge.id];
            if (!cur) return prev;
            return {
              ...prev,
              version: prev.version + 1,
              edges: {
                ...prev.edges,
                [edge.id]: { ...cur, bidirectional: nextBi, rev: cur.rev + 1, cid: SELF_CID },
              },
            };
          });
          setStatusLog(nextBi ? '已切换为单线双向连线（<——>）' : '已切换为单向连线（——>）');
        }}
        onEdgeDoubleClick={(_ev, edge) => {
          handleEditEdgeLabel(edge.id);
        }}
        onPaneClick={() => {
          setInspectingNodeId(null);
          setInspectingEdgeId(null);
          setEditingEdgeLabelId(null);
        }}
        onPaneContextMenu={(ev) => {
          ev.preventDefault();
          if (suppressNextContextMenuRef.current) {
            suppressNextContextMenuRef.current = false;
            return;
          }
          if (multiSelectMode) {
            if (!rightPanMovedRef.current) {
              setMultiSelectMode(false);
              setStatusLog('已退出框选模式');
            }
            rightPanMovedRef.current = false;
            return;
          }
          const pt = rf.screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
          setQuickAddPos({ screenX: ev.clientX, screenY: ev.clientY, worldX: pt.x, worldY: pt.y });
        }}
        selectionKeyCode="Shift"
        multiSelectionKeyCode="Shift"
        deleteKeyCode={null}
        minZoom={0.12}
        maxZoom={2.5}
        defaultViewport={{ x: 330, y: 340, zoom: 0.82 }}
        style={{ background: 'transparent' }}
      >
        <ChunkUnderlayCanvas
          chunkManager={chunkManagerRef.current}
          tileCache={tileCacheRef.current}
          nodes={effectiveNodes}
          annotations={effectiveAnnotations}
          edges={base.edges}
          lod={lod}
          showChunkGrid={showChunkGrid}
          annotationEditMode={annotationEditMode}
          renderVersion={renderVersion}
          isDark={isDark}
        />
        {showMinimap && (
          <Panel position="bottom-right">
            <div className="atlas-minimap-shell">
              <div className="atlas-minimap-header">
                <span>小地图</span>
                <span className="font-mono text-[10px] opacity-60">220×140</span>
              </div>
              <MiniMap
                pannable
                zoomable
                nodeComponent={AtlasMiniMapNode}
                nodeColor={(n) => (n.data as { entity?: { color?: string } })?.entity?.color || '#38bdf8'}
                maskColor={isDark ? 'rgba(11, 13, 19, 0.72)' : 'rgba(241, 245, 249, 0.72)'}
              />
            </div>
          </Panel>
        )}
      </ReactFlow>

      {(multiSelectMode || selectedWidgetIds.length >= 2) && (
        <div className="pointer-events-auto absolute bottom-16 left-1/2 z-30 flex -translate-x-1/2 flex-wrap items-center gap-1.5 rounded-xl border border-slate-200/90 dark:border-white/15 bg-white/95 dark:bg-[#13161E]/95 px-3 py-1.5 shadow-xl backdrop-blur-md">
          <span className="mr-1 text-xs font-semibold text-slate-700 dark:text-slate-200">
            {selectedWidgetIds.length > 0 ? `已选 ${selectedWidgetIds.length} 个组件` : '框选模式：左键拖框 · 右键(长按)退出'}
          </span>
          <button
            type="button"
            disabled={selectedWidgetIds.length === 0}
            onClick={handleSaveGroupTemplate}
            className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <BookmarkPlus className="h-3.5 w-3.5" />
            存为大模板
          </button>
          <button
            type="button"
            disabled={selectedWidgetIds.length === 0}
            onClick={handleDuplicateSelectedGroup}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-white/15 bg-white dark:bg-[#181C26] px-2.5 py-1 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1D2230] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Copy className="h-3.5 w-3.5" />
            整体复制
          </button>
          <button
            type="button"
            disabled={selectedWidgetIds.length === 0}
            onClick={handleDeleteSelectedGroup}
            className="inline-flex items-center gap-1 rounded-lg border border-rose-300 dark:border-rose-500/40 bg-rose-50 dark:bg-rose-500/15 px-2.5 py-1 text-xs font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-500/25 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" />
            整体删除
          </button>
          {multiSelectMode && (
            <button
              type="button"
              onClick={() => {
                setMultiSelectMode(false);
                setStatusLog('已退出框选模式');
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-white/15 px-2 py-1 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10"
            >
              <X className="h-3.5 w-3.5" />
              退出框选
            </button>
          )}
        </div>
      )}

      <CanvasModalsOverlay />
    </div>
    </CanvasWorkspaceProvider>
  );
}

export default function App() {
  return (
    <ReactFlowProvider>
      <HybridCanvasWorkspace />
    </ReactFlowProvider>
  );
}
