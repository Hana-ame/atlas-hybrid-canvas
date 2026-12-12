import { useCanvasDragDrop } from './hooks/useCanvasDragDrop';
import { useWidgetScriptExecution } from './hooks/useWidgetScriptExecution';
import { useCanvasNodeOps } from './hooks/useCanvasNodeOps';
import { useCanvasEdgeOps } from './hooks/useCanvasEdgeOps';
import { useCanvasEdgeConnections } from './hooks/useCanvasEdgeConnections';
import type { CanvasEdgeConnectionsCtx, CanvasEdgeOpsCtx, CanvasHookCtx, CanvasNodeOpsCtx } from './hooks/canvasCtx';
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

import { DEFAULT_ROOM_PATH, buildBrowserRoomUrl, buildRoomBlueprintPublishUrl, buildRoomBlueprintUrl, buildRoomHistoryUrl, buildRoomRollbackUrl, extractRoomPathFromBrowserLocation } from './core/roomPath';
import { isSafeImageUrl } from './core/mediaHelper';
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
  Download,
  KeyRound,
  Layers,
  Link2,
  Moon,
  RotateCcw,
  Sun,
  Upload,
  Zap,
} from 'lucide-react';
import { AnnotationNode, type AnnotationNodeData } from './canvas/AnnotationNode';
import { DanglingPlugNode, type DanglingPlugNodeData } from './canvas/DanglingPlugNode';
import { ControllableEdge } from './canvas/ControllableEdge';
import { areControlPointsEqual, resolveEdgeStrokeDasharray, sanitizeControlPoints } from './core/edgePath';
import { ChunkUnderlayCanvas } from './canvas/ChunkUnderlayCanvas';
import { WidgetNode, type WidgetNodeData } from './canvas/WidgetNode';
import { NodeInspectorPanel } from './components/NodeInspectorPanel';
import { EdgeInspectorPanel } from './components/EdgeInspectorPanel';
import { auditBlueprintScripts } from './core/scriptAudit';
import { getReactiveTargetNodeIds } from './core/edgeGraph';
import { useCanvasShortcuts } from './hooks/useCanvasShortcuts';
import { useCanvasToolbarState } from './hooks/useCanvasToolbarState';
import { useCanvasUiState } from './hooks/useCanvasUiState';
import { useRoomVersionHistory } from './hooks/useRoomVersionHistory';
import { useRoomCollaboration } from './hooks/useRoomCollaboration';
import { useBlueprintIO } from './hooks/useBlueprintIO';
import { useTheme } from './hooks/useTheme';

// 弹窗与右侧属性面板按需分包，降低首屏主包体积
// NodeInspectorPanel 已改为同步直载，确保点击设置按钮零延迟响应
// EdgeInspectorPanel 已改为同步直载
import type { RoomStatus } from './core/roomClient';
import { ConnectedFloatingToolbar, LOD_LABELS, toFiniteNum } from './components/CanvasChrome';
import { DiagnosticsPopover } from './components/CanvasDialogs';
import { CanvasTopBar } from './components/CanvasTopBar';
import { CanvasWorkspaceProvider, type CanvasActionsContextValue, type CanvasUiContextValue } from './components/CanvasWorkspaceContext';
import { CanvasSideDrawers } from './components/CanvasSideDrawers';
import { CanvasModalsOverlay } from './components/CanvasModalsOverlay';
import { buildReactFlowEdges } from './core/rfEdgeBuilder';
import { useCanvasBackendSave } from './hooks/useCanvasBackendSave';
import { useTemplateInstantiation } from './hooks/useTemplateInstantiation';
import { useRoomUrlSync } from './hooks/useRoomUrlSync';
import { ChunkManager } from './core/chunkManager';
import { ChunkTileCache } from './core/chunkTileCache';
import { computeThreeRingBounds, filterVisibleEdges, isBoxIntersecting } from './core/viewportCulling';
import {
  applyNodePatchesToBase,
  applyNodePatchesToOverlay,
  createEmptyOverlay,
  flushLocalOverlaySave,
  loadLocalOverlay,
  pickLocalNodePatch,
  resolveEffectiveAnnotations,
  resolveEffectiveNodes,
} from './core/layeredStore';
import {
  type EdgeSnapshot,
  type PeerWidgetSnapshot,
  type ScriptTriggerEvent,
} from './core/scriptSandbox';
import { useBlueprintHistory } from './hooks/useBlueprintHistory';
import { useOverlaySync } from './hooks/useOverlaySync';
import { proxyHeaders, waitForAuthSessionReady } from './core/apiClient';
import { executeHttpButtonAction } from './core/httpButton';
import { defaultRoomWsUrl, getClientAuthCapabilities, hasBackend, refreshClientAuthCapabilities } from './core/runtimeConfig';
import { syncActiveRoomCordis } from './plugins/cordisPlugin';
import { canvasStore } from './store/canvasStore';
import { normalizeRoomPath } from './core/roomPath';
import { createSeedBlueprint, spawnStressChunks } from './core/seedBlueprint';
import {
  BUILTIN_TEMPLATES,
  loadCustomTemplates,
  nodeToCustomTemplate,
  saveCustomTemplates,
} from './core/widgetTemplates';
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
  const overlayHydratedRef = useRef(false);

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
    untrustedScriptKeys,
    setUntrustedScriptKeys,
    untrustedScriptKeysRef,
    trustModalState,
    setTrustModalState,
    statusLog,
    setStatusLog,
    scriptLogsByNode,
    setScriptLogsByNode,
    appendNodeLogs,
    handleClearScriptLogs,
  } = useCanvasUiState();
  // roomName 必须在任何依赖它的 hook（useRoomVersionHistory 等）之前声明
  const [roomName, setRoomName] = useState<string>(() =>
    typeof window !== 'undefined'
      ? extractRoomPathFromBrowserLocation(window.location.pathname, import.meta.env.BASE_URL, window.location.search)
      : DEFAULT_ROOM_PATH
  );
  const roomNameRef = useRef(roomName);
  roomNameRef.current = roomName;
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
      const reqHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (key) {
        reqHeaders['X-Blueprint-Save-Key'] = key;
      }
      const res = await fetch(buildRoomRollbackUrl(roomNameRef.current), {
        method: 'POST',
        headers: proxyHeaders(reqHeaders),
        credentials: 'same-origin',
        body: JSON.stringify({ version }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        blueprint?: BaseBlueprint;
        error?: string;
      };
      if (!res.ok || !json.ok || !json.blueprint) {
        setRollbackError(json.error || `回档失败 (HTTP ${res.status})`);
        return false;
      }
      renderedScriptsRef.current.clear();
      setBase(json.blueprint);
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

  const toggleSearchOpen = useCallback(() => setSearchOpen((v) => !v), []);
  useCanvasShortcuts({
    onToggleSearch: toggleSearchOpen,
    onUndo: handleUndo,
    onRedo: handleRedo,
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
    setUntrustedScriptKeys,
    setTrustModalState,
    renderedScriptsRef,
  });

  const { roomClientRef, handleConnectRoom } = useRoomCollaboration({
    selfCid: SELF_CID,
    base,
    baseRef,
    roomWsUrl,
    roomName,
    roomNameRef,
    roomStatus,
    setRoomStatus,
    setRoomModalOpen,
    setBase,
    setOverlay,
    setStatusLog,
    setChunkSyncTick,
    setUntrustedScriptKeys,
    setTrustModalState,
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
          syncActiveRoomCordis(roomName, baseRef.current.cordisPlugins, { canRunPlugins: caps.canRunScripts });
        });
      }
      try {
        const resp = await fetch(buildRoomBlueprintUrl(roomName), {
          headers: proxyHeaders(),
          credentials: 'same-origin',
        });
        if (resp.ok) {
          const data = (await resp.json()) as { ok?: boolean; blueprint?: BaseBlueprint | null };
          if (!active) return;
          if (data.ok && data.blueprint && data.blueprint.nodes) {
            renderedScriptsRef.current.clear();
            setBase(data.blueprint);
            setChunkSyncTick((t) => t + 1);
          } else if (!isInitial) {
            renderedScriptsRef.current.clear();
            setBase(createSeedBlueprint());
            setChunkSyncTick((t) => t + 1);
          }
        }
      } catch {
        // 离线或无后端时保留当前/种子蓝图
      }
    })();
    return () => {
      active = false;
    };
  }, [roomName]);

  useEffect(() => {
    const activeCaps = getClientAuthCapabilities();
    canvasStore.setState({ roomName: normalizeRoomPath(roomName), authCapabilities: activeCaps });
    syncActiveRoomCordis(roomName, base.cordisPlugins, { canRunPlugins: activeCaps.canRunScripts });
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

  const canvasCtx: CanvasHookCtx = { SELF_CID, allTemplates, appendNodeLogs, baseRef, edgesRef, effectiveNodes, effectiveNodesRef, instantiateTemplateAt, overlayHydrated, overlayRef, pushHistory, renderedScriptsRef, rf, rfStore, roomStatusRef, setBase, setBusyButtonKey, setChunkSyncTick, setCustomTemplates, setInspectingNodeId, setOverlay, setScriptLogsByNode, setStatusLog, setTemplateDrawerOpen, setTrustModalState, setUntrustedScriptKeys, textEditHistoryTimerRef, threeRingBounds, untrustedScriptKeys, untrustedScriptKeysRef, validateConnectionByWidgetsRef };
  const { handleCreateTemplateCenter, handleDragOver, handleDrop } = useCanvasDragDrop(canvasCtx);
  const {
    handleRunButton, handleRunScriptClick, handleScriptInputChange, handleSliderChange, handleSliderCommit,
    handlePad2DChange, handlePad2DCommit, handleImageButtonTrigger, handleBatchUpdateRuntimeVars,
    handleScriptInputSubmit, handleToggleLock, handleRunScriptRefresh, handleResetNodeLocal,
    // 脚本调度器与协同 patch 提交器在 hook 内部实现，节点操作 hook 与 App 自身都要用，这里统一取出后回灌 ctx
    executeUnifiedWidgetScript, buildPeerSnapshots, buildEdgeSnapshots, commitInteractiveNodePatches,
  } = useWidgetScriptExecution(canvasCtx);
  const nodeOpsCtx: CanvasNodeOpsCtx = { ...canvasCtx, commitInteractiveNodePatches, executeUnifiedWidgetScript };
  const { handlePatchNode, handleEditTitle, handleEditBody, handleRemoveDanglingPlug, handleOpenInspector, handleResizeNode, handleUpdateDefaultVar, handleDeleteDefaultVar, handleDuplicateNode, handleDeleteNode, handleSaveAsTemplate, handleDeleteCustomTemplate, handleUpdateAnnotation, handleDeleteAnnotation } = useCanvasNodeOps(nodeOpsCtx);

  // 关键防闪烁同步：将可见 Chunk 的节点增量合入 rfNodes，严格保留每个已有节点的 measured / dragging / selected！
  useEffect(() => {
    if (lod === 'macro' || !chunkManagerRef.current) {
      setRfNodes((prev) => (prev.length === 0 ? prev : []));
      return;
    }

    const visibleChunks = chunkManagerRef.current.queryVisibleChunks(threeRingBounds.domPreloadBounds);
    const visibleIds = new Set<string>();
    const visibleAnnIds = new Set<string>();
    for (const c of visibleChunks) {
      for (const id of c.nodeIds) visibleIds.add(id);
      if (annotationEditMode) {
        for (const aid of c.annotationIds) visibleAnnIds.add(aid);
      }
    }
    for (const id of draggingNodeIdsRef.current) {
      if (id.startsWith('ann-node:')) {
        visibleAnnIds.add(id.slice('ann-node:'.length));
      } else {
        visibleIds.add(id);
      }
    }

    setRfNodes((prev) => {
      const prevMap = new Map<string, Node>();
      for (const n of prev) prevMap.set(n.id, n);

      const next: Node[] = [];

      if (annotationEditMode) {
        for (const aid of visibleAnnIds) {
          const ann = effectiveAnnotations[aid];
          if (!ann) continue;
          const rfId = `ann-node:${ann.id}`;
          const existing = prevMap.get(rfId);
          const isDragging = existing?.dragging || draggingNodeIdsRef.current.has(rfId);
          next.push({
            ...(existing ?? {}),
            id: rfId,
            type: 'annotation',
            position: isDragging && existing ? existing.position : { x: ann.x, y: ann.y },
            zIndex: 0,
            data: {
              annotation: ann,
              onUpdateAnnotation: handleUpdateAnnotation,
              onDeleteAnnotation: handleDeleteAnnotation,
            } satisfies AnnotationNodeData,
          });
        }
      }

      for (const id of visibleIds) {
        const entity = effectiveNodes[id];
        if (!entity) continue;
        const existing = prevMap.get(entity.id);
        if (entity.danglingPlug) {
          const isDragging = existing?.dragging || draggingNodeIdsRef.current.has(entity.id);
          const linkedEdge = Object.values(edgesRef.current).find(
            (e) => e.source === entity.id || e.target === entity.id
          );
          next.push({
            ...(existing ?? {}),
            id: entity.id,
            type: 'plug',
            position: isDragging && existing ? existing.position : { x: entity.x, y: entity.y },
            width: 32,
            height: 32,
            zIndex: 25,
            data: {
              plugId: entity.id,
              edgeId: linkedEdge?.id || '',
              end: linkedEdge?.danglingEnd || 'target',
              color: linkedEdge?.color || '#F59E0B',
              onRemovePlug: handleRemoveDanglingPlug,
            } satisfies DanglingPlugNodeData,
          });
          continue;
        }
        const isDragging = existing?.dragging || draggingNodeIdsRef.current.has(entity.id);
        next.push({
          ...(existing ?? {}),
          id: entity.id,
          type: 'widget',
          draggable: !entity.locked,
          // 拖动过程中绝对保留 React Flow 自己的 position 与 measured，彻底杜绝闪烁消失！
          position: isDragging && existing ? existing.position : { x: entity.x, y: entity.y },
          zIndex: widgetHistoryNodeId === entity.id ? 60 : 10,
          data: {
            entity,
            onRunButton: handleRunButton,
            onRunScriptClick: handleRunScriptClick,
            onScriptInputChange: handleScriptInputChange,
            onSliderChange: handleSliderChange,
            onSliderCommit: handleSliderCommit,
            onPad2DChange: handlePad2DChange,
            onPad2DCommit: handlePad2DCommit,
            onImageButtonTrigger: handleImageButtonTrigger,
            onBatchUpdateVars: handleBatchUpdateRuntimeVars,
            onScriptInputSubmit: handleScriptInputSubmit,
            onToggleLock: handleToggleLock,
            onResetLocal: handleResetNodeLocal,
            onEditTitle: handleEditTitle,
            onEditBody: handleEditBody,
            onResizeNode: handleResizeNode,
            onOpenInspector: handleOpenInspector,
            onDuplicateNode: handleDuplicateNode,
            onDeleteNode: handleDeleteNode,
            onOpenWidgetHistory: handleOpenWidgetHistory,
            widgetHistoryOpen: widgetHistoryNodeId === entity.id,
            widgetHistoryEntries: widgetHistoryNodeId === entity.id ? widgetHistory : [],
            widgetHistoryLoading: widgetHistoryNodeId === entity.id ? widgetHistoryLoading : false,
            busyButtonKey,
            mediaActive: isBoxIntersecting(
              { minX: entity.x, minY: entity.y, maxX: entity.x + entity.width, maxY: entity.y + entity.height },
              threeRingBounds.mediaActiveBounds
            ),
          } satisfies WidgetNodeData,
        });
      }

      return next;
    });
  }, [
    lod,
    viewportBucketKey,
    effectiveNodes,
    effectiveAnnotations,
    annotationEditMode,
    handleRunButton,
    handleRunScriptClick,
    handleScriptInputChange,
    handleSliderChange,
    handleSliderCommit,
    handlePad2DChange,
    handlePad2DCommit,
    handleImageButtonTrigger,
    handleBatchUpdateRuntimeVars,
    handleScriptInputSubmit,
    handleToggleLock,
    handleResetNodeLocal,
    handleEditTitle,
    handleEditBody,
    handleResizeNode,
    handleDuplicateNode,
    handleDeleteNode,
    handleRemoveDanglingPlug,
    handleOpenInspector,
    handleOpenWidgetHistory,
    widgetHistoryNodeId,
    widgetHistory,
    widgetHistoryLoading,
    handleUpdateAnnotation,
    handleDeleteAnnotation,
    busyButtonKey,
    renderVersion,
  ]);

  const mountedWidgetIdSet = useMemo(() => {
    const s = new Set<string>();
    for (const n of rfNodes) {
      if (!n.id.startsWith('ann-node:')) s.add(n.id);
    }
    return s;
  }, [rfNodes]);

  const edgeCtx: CanvasEdgeOpsCtx = { SELF_CID, baseRef, pushHistory, setBase, setHistoryDrawerOpen, setInspectingEdgeId, setInspectingNodeId, setStatusLog, setWidgetHistoryNodeId };
  const {
    handleUpdateEdgeControlPoints, handleEditEdgeLabel, handleCommitEdgeLabel, handleCancelEditEdgeLabel,
    handleOpenEdgeSettings, handleUpdateEdge, handleDeleteEdgeById,
    selectedEdgeIds, setSelectedEdgeIds, editingEdgeLabelId, setEditingEdgeLabelId,
  } = useCanvasEdgeOps(edgeCtx);

  const rfEdges: Edge[] = useMemo(
    () =>
      buildReactFlowEdges({
        lod,
        edges: base.edges,
        nodes: base.nodes,
        mountedWidgetIdSet,
        selectedEdgeIds,
        editingEdgeLabelId,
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
      overlay.edgeRuntime,
      handleUpdateEdgeControlPoints,
      handleEditEdgeLabel,
      handleCommitEdgeLabel,
      handleCancelEditEdgeLabel,
      handleOpenEdgeSettings,
    ]
  );

  // 关键修复：onNodesChange 直接交给 applyNodeChanges 处理拖动/测量/选中，
  // 拖动过程中不触碰 overlay/base，只在松手（dragging === false）时一次性落盘，0 闪烁！
  const onNodesChange = useCallback((changes: NodeChange[]) => {
    const widgetFinals: Array<{ id: string; x: number; y: number }> = [];
    const annFinals: Array<{ id: string; x: number; y: number }> = [];
    const widgetRemovals: string[] = [];
    const annRemovals: string[] = [];
    const safeChanges: NodeChange[] = [];
    const curNodes = rfNodesRef.current;

    for (const ch of changes) {
      if (ch.type === 'remove') {
        if (ch.id.startsWith('ann-node:')) {
          annRemovals.push(ch.id.slice('ann-node:'.length));
          safeChanges.push(ch);
        } else if (!effectiveNodesRef.current[ch.id]?.locked) {
          widgetRemovals.push(ch.id);
          safeChanges.push(ch);
        }
        continue;
      }
      safeChanges.push(ch);
      if (ch.type === 'position') {
        if (ch.dragging === true) {
          draggingNodeIdsRef.current.add(ch.id);
        } else if (ch.dragging === false) {
          draggingNodeIdsRef.current.delete(ch.id);
          const node = curNodes.find((n) => n.id === ch.id);
          const pos = ch.position ?? node?.position;
          if (pos) {
            const x = Math.round(pos.x);
            const y = Math.round(pos.y);
            if (ch.id.startsWith('ann-node:')) {
              annFinals.push({ id: ch.id.slice('ann-node:'.length), x, y });
            } else {
              widgetFinals.push({ id: ch.id, x, y });
            }
          }
        }
      }
    }

    setRfNodes((prev) => applyNodeChanges(safeChanges, prev));

    for (const wid of widgetRemovals) {
      handleDeleteNode(wid);
    }
    for (const aid of annRemovals) {
      handleDeleteAnnotation(aid);
    }

    if (widgetFinals.length > 0 || annFinals.length > 0) {
      pushHistory();
    }

    if (widgetFinals.length > 0) {
      const dragPatches: Record<string, LocalNodePatch> = {};
      for (const u of widgetFinals) {
        dragPatches[u.id] = { x: u.x, y: u.y };
      }
      commitInteractiveNodePatches(dragPatches);
      setChunkSyncTick((t) => t + 1);
    }

    if (annFinals.length > 0) {
      setBase((b) => {
        const nextAnns = { ...b.annotations };
        for (const u of annFinals) {
          const cur = nextAnns[u.id];
          if (cur) nextAnns[u.id] = { ...cur, x: u.x, y: u.y, rev: cur.rev + 1, cid: SELF_CID };
        }
        return { ...b, version: b.version + 1, annotations: nextAnns };
      });
      setChunkSyncTick((t) => t + 1);
    }
  }, [commitInteractiveNodePatches, pushHistory, handleDeleteNode, handleDeleteAnnotation]);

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
  const trustModalEntriesRef = useRef(trustModalState.entries);
  trustModalEntriesRef.current = trustModalState.entries;

  const workspaceUi: CanvasUiContextValue = useMemo(
    () => ({
      templateDrawerOpen, templateCount: allTemplates.length, lod, canUndo: historyMeta.canUndo,
      canRedo: historyMeta.canRedo, historyDrawerOpen, roomStatus, allTemplates, inspectingNode,
      scriptLogsByNode, roomName, roomHistory, historyLoading, isSavingBase, saveKeyInput,
      saveKeyError, rollbackError, inspectingEdge, inspectingEdgeSourceTitle, inspectingEdgeTargetTitle,
      statusLog, searchOpen, quickAddPos, trustModalState, roomModalOpen, roomWsUrl, saveModalOpen,
      showMinimap, annotationEditMode, showDiagnostics, isDark,
    }),
    [
      templateDrawerOpen, allTemplates, lod, historyMeta.canUndo, historyMeta.canRedo,
      historyDrawerOpen, roomStatus, inspectingNode, scriptLogsByNode, roomName, roomHistory,
      historyLoading, isSavingBase, saveKeyInput, saveKeyError, rollbackError, inspectingEdge,
      inspectingEdgeSourceTitle, inspectingEdgeTargetTitle, statusLog, searchOpen, quickAddPos,
      trustModalState, roomModalOpen, roomWsUrl, saveModalOpen, showMinimap, annotationEditMode,
      showDiagnostics, isDark,
    ]
  );

  const workspaceActions: CanvasActionsContextValue = useMemo(
    () => ({
      onToggleTemplateDrawer: () =>
        setTemplateDrawerOpen((v) => {
          const next = !v;
          if (next && typeof window !== 'undefined' && window.innerWidth < 768) setInspectingNodeId(null);
          return next;
        }),
      onCreateBlankWidget: () =>
        handleCreateTemplateCenter(BUILTIN_TEMPLATES.find((t) => t.id === 'tpl-blank-widget') ?? BUILTIN_TEMPLATES[0]),
      onUndo: handleUndo, onRedo: handleRedo, onOpenSearch: () => setSearchOpen(true),
      onToggleHistoryDrawer: () => {
        setRollbackError(null);
        setHistoryDrawerOpen((v) => {
          const next = !v;
          if (next) {
            setInspectingNodeId(null);
            if (typeof window !== 'undefined' && window.innerWidth < 768) setTemplateDrawerOpen(false);
          }
          return next;
        });
      },
      onOpenRoomModal: () => setRoomModalOpen(true),
      onOpenSaveModal: () => { setSaveKeyError(null); setSaveModalOpen(true); },
      onCloseTemplateDrawer: () => setTemplateDrawerOpen(false),
      onCreateCenter: handleCreateTemplateCenter, onDeleteCustomTemplate: handleDeleteCustomTemplate,
      onClearScriptLogs: handleClearScriptLogs, onCloseInspector: () => setInspectingNodeId(null),
      onPatchNode: handlePatchNode, onRunScriptRefresh: handleRunScriptRefresh,
      onUpdateDefaultVar: handleUpdateDefaultVar, onDeleteDefaultVar: handleDeleteDefaultVar,
      onDuplicateNode: handleDuplicateNode, onDeleteNode: handleDeleteNode,
      onResetLocal: handleResetNodeLocal, onSaveAsTemplate: handleSaveAsTemplate,
      onChangeSaveKey: (nextKey: string) => {
        setSaveKeyInput(nextKey);
        setRollbackError((prev) => (prev ? null : prev));
      },
      onRefreshHistory: () => void loadRoomHistory(), onRollbackVersion: handleRollbackVersion,
      onCloseHistoryDrawer: () => setHistoryDrawerOpen(false), onUpdateEdge: handleUpdateEdge,
      onDeleteEdgeById: handleDeleteEdgeById, onCloseEdgeInspector: () => setInspectingEdgeId(null),
      onSelectQuickAdd: (tpl) => handleCreateTemplateCenter(tpl), onCloseQuickAdd: () => setQuickAddPos(null),
      onCloseSearch: () => setSearchOpen(false),
      onJumpToPoint: (wx, wy, z, selectId) => {
        rf.setCenter(wx, wy, { zoom: z ?? 0.95, duration: 350 });
        if (selectId) setInspectingNodeId(selectId);
      },
      onKeepScriptsLocked: () => {
        setTrustModalState((s) => ({ ...s, open: false }));
        setStatusLog('外部脚本保持禁用锁定态（安全只读）');
      },
      onTrustAllScripts: () => {
        const approvedKeys = new Set(trustModalEntriesRef.current.map((e) => e.key));
        setUntrustedScriptKeys((prev) => {
          const next = new Set(prev);
          for (const k of approvedKeys) next.delete(k);
          return next;
        });
        setTrustModalState({ open: false, sourceLabel: '', entries: [] });
        renderedScriptsRef.current.clear();
        setChunkSyncTick((t) => t + 1);
        setStatusLog('已信任并启用已审阅的外部脚本');
      },
      onChangeRoomWsUrl: setRoomWsUrl, onChangeRoomName: setRoomName,
      onDisconnectRoom: () => { roomClientRef.current?.disconnect(); setRoomModalOpen(false); },
      onCloseRoomModal: () => setRoomModalOpen(false), onConnectRoom: handleConnectRoom,
      onOpenHistoryFromSave: () => {
        setSaveModalOpen(false); setInspectingNodeId(null); setRollbackError(null); setHistoryDrawerOpen(true);
        if (typeof window !== 'undefined' && window.innerWidth < 768) setTemplateDrawerOpen(false);
      },
      onCloseSaveModal: () => setSaveModalOpen(false),
      onSaveToBackend: () => void handleSaveToBackend(),
      getSearchTargets: () => ({ nodes: effectiveNodesRef.current, annotations: effectiveAnnotationsRef.current }),
      onZoomIn: () => void rf.zoomIn({ duration: 180 }),
      onZoomOut: () => void rf.zoomOut({ duration: 180 }),
      onFitView: () => void rf.fitView({ padding: 0.16, duration: 240 }),
      onToggleMinimap: () => setShowMinimap((v) => !v),
      onToggleAnnotationMode: () => {
        setAnnotationEditMode((v) => {
          const next = !v;
          setStatusLog(next ? '已解锁注释层：现在可以拖动、改字、调字号或删除背景注释' : '已锁定注释层：背景注释恢复点击穿透并烘焙进底层瓦片');
          return next;
        });
      },
      onToggleDiagnostics: () => setShowDiagnostics((v) => !v),
      onToggleTheme: () => {
        const next = toggleTheme();
        setStatusLog(next === 'dark' ? '已切换为 Studio Dark 夜间模式' : '已切换为浅色模式');
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      handleCreateTemplateCenter, handleUndo, handleRedo, handleDeleteCustomTemplate,
      handleClearScriptLogs, handlePatchNode, handleRunScriptRefresh, handleUpdateDefaultVar,
      handleDeleteDefaultVar, handleDuplicateNode, handleDeleteNode, handleResetNodeLocal,
      handleSaveAsTemplate, handleRollbackVersion, handleUpdateEdge, handleDeleteEdgeById,
      handleConnectRoom, handleSaveToBackend, loadRoomHistory, toggleTheme,
    ]
  );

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
        nodes={rfNodes}
        edges={rfEdges}
        panOnDrag
        zoomOnPinch
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        elevateEdgesOnSelect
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
          const pt = rf.screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
          setQuickAddPos({ screenX: ev.clientX, screenY: ev.clientY, worldX: pt.x, worldY: pt.y });
        }}
        selectionKeyCode="Shift"
        multiSelectionKeyCode="Shift"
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
          <MiniMap
            pannable
            zoomable
            nodeColor={(n) => (n.data as { entity?: { color?: string } })?.entity?.color || '#38bdf8'}
            maskColor={isDark ? 'rgba(11, 13, 19, 0.72)' : 'rgba(241, 245, 249, 0.72)'}
          />
        )}
      </ReactFlow>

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
