/**
 * @file App.tsx
 * @description Atlas Hybrid Canvas 顶层工作台容器（v155 Phase 3 瘦身版）。
 * 核心职责：
 * 1. 组合底座（BaseBlueprint）与个人叠加层（LocalOverlayState）及 React Flow v12 受控节点/连线；
 * 2. 所有房间会话与工作台 UI 开关态由 `canvasStore` 单一真相源托管，零 `useEffect` 影子拷贝；
 * 3. 视口/LOD/瓦片（useCanvasViewport）、房间生命周期（useRoomLifecycle）与多选组合操作（useCanvasGroupOps）
 *    均拆离至独立 hooks，顶层容器保持轻量清晰。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { ReactFlow, SelectionMode, ReactFlowProvider, type Edge, type Node } from '@xyflow/react';
import { extractRoomPathFromBrowserLocation } from './core/sync/roomPath';
import { AnnotationNode } from './canvas-engine/AnnotationNode';
import { DanglingPlugNode } from './canvas-engine/DanglingPlugNode';
import { ControllableEdge } from './canvas-engine/ControllableEdge';
import { ChunkUnderlayCanvas } from './canvas-engine/ChunkUnderlayCanvas';
import { WidgetNode, type WidgetNodeData } from './app/WidgetNode';
import { useCanvasDragDrop } from './hooks/canvas/useCanvasDragDrop';
import { useWidgetScriptExecution } from './hooks/script/useWidgetScriptExecution';
import { useCanvasNodeOps } from './hooks/canvas/useCanvasNodeOps';
import { useCanvasEdgeOps } from './hooks/canvas/useCanvasEdgeOps';
import { useCanvasEdgeConnections } from './hooks/canvas/useCanvasEdgeConnections';
import { useCanvasGroupOps } from './hooks/canvas/useCanvasGroupOps';
import { useCanvasViewport } from './hooks/canvas/useCanvasViewport';
import { useCanvasShortcuts } from './hooks/canvas/useCanvasShortcuts';
import { useCanvasToolbarState } from './hooks/canvas/useCanvasToolbarState';
import { useCanvasUiState } from './hooks/canvas/useCanvasUiState';
import { useCanvasRfNodesSync } from './hooks/canvas/useCanvasRfNodesSync';
import { useWorkspaceBindings } from './hooks/canvas/useWorkspaceBindings';
import { useTheme } from './hooks/canvas/useTheme';
import { useRoomVersionHistory } from './hooks/room/useRoomVersionHistory';
import { useRoomCollaboration } from './hooks/room/useRoomCollaboration';
import { useRoomLifecycle } from './hooks/room/useRoomLifecycle';
import { useCanvasBackendSave } from './hooks/room/useCanvasBackendSave';
import { useBlueprintIO } from './hooks/script/useBlueprintIO';
import { useBlueprintHistory } from './hooks/script/useBlueprintHistory';
import { useTemplateInstantiation } from './hooks/script/useTemplateInstantiation';
import type { CanvasEdgeConnectionsCtx, CanvasEdgeOpsCtx, CanvasHookCtx, CanvasNodeOpsCtx } from './hooks/canvas/canvasCtx';
import type { RoomStatus } from './core/sync/roomClient';
import { DiagnosticsPopover } from './components/CanvasDialogs';
import { CanvasTopBar } from './components/CanvasTopBar';
import { BackendModeBanner } from './components/BackendModeBanner';
import { CanvasMultiSelectBar } from './components/CanvasMultiSelectBar';
import { CanvasMinimapPanel } from './components/CanvasMinimapPanel';
import { CanvasWorkspaceProvider } from './components/CanvasWorkspaceContext';
import { CanvasSideDrawers } from './components/CanvasSideDrawers';
import { CanvasModalsOverlay } from './components/CanvasModalsOverlay';
import { CanvasGhostDiffOverlay } from './components/CanvasGhostDiffOverlay';
import { buildReactFlowEdges, computeNodeHoverHighlight, getNodeHoverRole } from './canvas-engine/spatial/rfEdgeBuilder';
import { buildGhostOverlayEdges, buildGhostOverlayNodes } from './core/runtime/ghostDiffOverlayBuilder';
import { buildDemoGhostDiff } from './core/runtime/ghostDiff';
import { applyAgentOperations } from './core/runtime/agentOps';
import { createEmptyOverlay, resolveEffectiveAnnotations, resolveEffectiveNodes } from './core/sync/layeredStore';
import { proxyHeaders } from './core/net/apiClient';
import { defaultRoomWsUrl, hasBackend } from './core/runtime/runtimeConfig';
import { bindCordisNodeActions } from './card-engine/plugins/cordisBootstrap';
import { canvasStore, canvasStoreActions as storeAct, useCanvasStore } from './store/canvasStore';
import { BLANK_WIDGET_TEMPLATE, createEmptyBlueprint } from './core/templates/templateCatalog';
import type { BaseBlueprint, BlueprintEdge, BlueprintTemplate, LocalOverlayState } from './core/types';

const nodeTypes = { widget: WidgetNode, annotation: AnnotationNode, plug: DanglingPlugNode };
const edgeTypes = { controllable: ControllableEdge };
const SELF_CID = `client-${Math.random().toString(36).slice(2, 7)}`;

// 浏览器首屏同步初始化当前 URL 对应房间路径到单一真相源 canvasStore
if (typeof window !== 'undefined') {
  const initialRoom = extractRoomPathFromBrowserLocation(
    window.location.pathname,
    import.meta.env.BASE_URL,
    window.location.search
  );
  if (initialRoom !== canvasStore.getState().roomName) {
    canvasStore.setState({ roomName: initialRoom });
  }
}

function HybridCanvasWorkspace() {
  const [base, setBase] = useState<BaseBlueprint>(() => createEmptyBlueprint());
  const [overlay, setOverlay] = useState<LocalOverlayState>(() => createEmptyOverlay());
  const [customTemplates, setCustomTemplates] = useState<BlueprintTemplate[]>([]);
  const customTemplatesRef = useRef<BlueprintTemplate[]>(customTemplates);
  customTemplatesRef.current = customTemplates;
  const [builtinTemplates, setBuiltinTemplates] = useState<BlueprintTemplate[]>(() => [BLANK_WIDGET_TEMPLATE]);
  const [roomWsUrl, setRoomWsUrl] = useState(() => defaultRoomWsUrl());
  const [chunkSyncTick, setChunkSyncTick] = useState(0);
  const [rfNodes, setRfNodes] = useState<Node[]>([]);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);

  const baseRef = useRef(base);
  baseRef.current = base;
  const overlayRef = useRef(overlay);
  overlayRef.current = overlay;
  const rfNodesRef = useRef<Node[]>(rfNodes);
  rfNodesRef.current = rfNodes;
  const edgesRef = useRef(base.edges);
  edgesRef.current = base.edges;
  const renderedScriptsRef = useRef<Set<string>>(new Set());
  const draggingNodeIdsRef = useRef<Set<string>>(new Set());
  const textEditHistoryTimerRef = useRef<number | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  // 「保存到后端」链路晚于画布上下文装配，先用 ref 解引用顺序循环
  const persistToBackendRef = useRef<(nodeId: string) => void>(() => {});

  // 单一真相源：直接订阅 canvasStore
  const roomName = useCanvasStore((s) => s.roomName);
  const rawRoomStatus = useCanvasStore((s) => s.roomStatus);
  const roomStatus: RoomStatus = rawRoomStatus === 'offline' ? 'disconnected' : rawRoomStatus;
  const multiSelectMode = useCanvasStore((s) => s.multiSelectMode);
  const ghostDiff = useCanvasStore((s) => s.ghostDiff);
  const roomNameRef = useRef(roomName);
  roomNameRef.current = roomName;
  const roomStatusRef = useRef<RoomStatus>(roomStatus);
  roomStatusRef.current = roomStatus;

  const tb = useCanvasToolbarState();
  const ui = useCanvasUiState();
  const { resolvedTheme, isDark, toggleTheme } = useTheme();
  const allTemplates = useMemo(() => [...customTemplates, ...builtinTemplates], [customTemplates, builtinTemplates]);

  const effectiveNodes = useMemo(() => resolveEffectiveNodes(base, overlay), [base, overlay]);
  const effectiveAnnotations = useMemo(() => resolveEffectiveAnnotations(base, overlay), [base, overlay]);
  const effectiveNodesRef = useRef(effectiveNodes);
  effectiveNodesRef.current = effectiveNodes;
  const effectiveAnnotationsRef = useRef(effectiveAnnotations);
  effectiveAnnotationsRef.current = effectiveAnnotations;
  const pendingSelectNodeIdsRef = useRef<Set<string> | null>(null);
  const validateConnectionByWidgetsRef = useRef<
    (source: string, target: string, fromPort: string, toPort: string, activeEdgeMap: Record<string, BlueprintEdge>) => Promise<{ ok: boolean; reason?: string }>
  >(async () => ({ ok: true }));

  const {
    rf, rfStore, lod, renderVersion, viewportBucketKey, threeRingBounds, chunkManager, chunkManagerRef, tileCacheRef,
  } = useCanvasViewport({
    baseVersion: base.version,
    effectiveNodes,
    effectiveNodesRef,
    effectiveAnnotations,
    effectiveAnnotationsRef,
    draggingNodeIdsRef,
    annotationEditMode: tb.annotationEditMode,
    chunkSyncTick,
    isDark,
  });

  const {
    roomHistory, historyLoading, widgetHistory, widgetHistoryLoading, loadRoomHistory, loadWidgetHistory,
  } = useRoomVersionHistory({ roomNameRef, getHeaders: proxyHeaders });

  useEffect(() => {
    if (tb.historyDrawerOpen) void loadRoomHistory();
  }, [tb.historyDrawerOpen, loadRoomHistory]);

  useEffect(() => {
    if (tb.widgetHistoryNodeId) void loadWidgetHistory(tb.widgetHistoryNodeId);
  }, [tb.widgetHistoryNodeId, loadWidgetHistory]);

  useEffect(() => {
    if (tb.inspectingNodeId) {
      storeAct.setHistoryDrawerOpen(false);
      storeAct.setWidgetHistoryNodeId(null);
      storeAct.setInspectingEdgeId(null);
    }
  }, [tb.inspectingNodeId]);

  const handleOpenWidgetHistory = useCallback(
    (nodeId: string) => storeAct.setWidgetHistoryNodeId((prev) => (prev === nodeId ? null : nodeId)),
    []
  );

  const { loadedRoomName, overlayHydrated, handleRollbackVersion } = useRoomLifecycle({
    roomName,
    roomNameRef,
    base,
    baseRef,
    overlay,
    renderedScriptsRef,
    saveKeyInput: ui.saveKeyInput,
    setBase,
    setOverlay,
    setCustomTemplates,
    setBuiltinTemplates,
    setChunkSyncTick,
    setIsSavingBase: ui.setIsSavingBase,
    setRollbackError: ui.setRollbackError,
    loadRoomHistory,
  });

  const bumpChunkSyncTick = useCallback(() => {
    renderedScriptsRef.current.clear();
    setChunkSyncTick((t) => t + 1);
  }, []);

  const { pushHistory, handleUndo, handleRedo, historyMeta } = useBlueprintHistory(
    baseRef, overlayRef, setBase, setOverlay, storeAct.setStatusLog, bumpChunkSyncTick, roomName
  );

  const { handleCopyChunkLink, handleExportJSON, handleImportJSONFile } = useBlueprintIO({
    selfCid: SELF_CID, baseRef, overlayRef, rfStore, pushHistory, setBase, setOverlay,
    setStatusLog: storeAct.setStatusLog, setChunkSyncTick, setScriptLogsByNode: ui.setScriptLogsByNode, renderedScriptsRef,
  });

  const { roomClientRef, handleConnectRoom, handleDisconnectRoom } = useRoomCollaboration({
    selfCid: SELF_CID, base, baseRef, roomWsUrl, roomName, roomNameRef,
    autoConnect: hasBackend() && loadedRoomName === roomName,
    roomStatus,
    setRoomStatus: storeAct.setRoomStatus as Dispatch<SetStateAction<RoomStatus>>,
    setRoomModalOpen: storeAct.setRoomModalOpen,
    setBase, setOverlay, setStatusLog: storeAct.setStatusLog, setChunkSyncTick,
    setScriptLogsByNode: ui.setScriptLogsByNode, setInspectingNodeId: storeAct.setInspectingNodeId, renderedScriptsRef,
  });

  const instantiateTemplateAt = useTemplateInstantiation({
    SELF_CID, baseRef, effectiveNodesRef, effectiveAnnotationsRef, pushHistory, setBase,
    setInspectingNodeId: storeAct.setInspectingNodeId, setChunkSyncTick, setStatusLog: storeAct.setStatusLog,
  });

  const persistCurrentBlueprint = useCallback((nodeId: string) => {
    persistToBackendRef.current(nodeId);
  }, []);

  const canvasCtx: CanvasHookCtx = {
    SELF_CID, allTemplates, appendNodeLogs: ui.appendNodeLogs, baseRef, edgesRef, effectiveNodes, effectiveNodesRef,
    instantiateTemplateAt, overlayHydrated, overlayRef, pushHistory, renderedScriptsRef, rf, rfStore, roomStatusRef,
    setBase, setBusyButtonKey: storeAct.setBusyButtonKey, setChunkSyncTick, setCustomTemplates,
    setInspectingNodeId: storeAct.setInspectingNodeId, setOverlay, setScriptLogsByNode: ui.setScriptLogsByNode,
    setStatusLog: storeAct.setStatusLog, setTemplateDrawerOpen: storeAct.setTemplateDrawerOpen,
    persistCurrentBlueprint,
    textEditHistoryTimerRef, threeRingBounds, validateConnectionByWidgetsRef,
  };
  const { handleCreateTemplateCenter, handleDragOver, handleDrop } = useCanvasDragDrop(canvasCtx);
  const {
    handleRunButton, nodeActions, handleToggleLock, handleToggleDataLock, handleRunScriptRefresh,
    handleResetNodeLocal, executeUnifiedWidgetScript, buildPeerSnapshots, buildEdgeSnapshots,
    commitInteractiveNodePatches,
  } = useWidgetScriptExecution(canvasCtx);
  useEffect(() => bindCordisNodeActions(nodeActions), [nodeActions]);

  const nodeDragCancelRef = useRef<(() => void) | null>(null);
  const onCancelNodeDragStable = useCallback(() => nodeDragCancelRef.current?.(), []);
  const nodeOpsCtx: CanvasNodeOpsCtx = { ...canvasCtx, commitInteractiveNodePatches, executeUnifiedWidgetScript, onCancelNodeDrag: onCancelNodeDragStable, customTemplatesRef };
  const nodeOps = useCanvasNodeOps(nodeOpsCtx);

  const { onNodesChange, cancelDraggingNodeState } = useCanvasRfNodesSync({
    SELF_CID, lod, viewportBucketKey, renderVersion, threeRingBounds,
    chunkManagerRef, draggingNodeIdsRef, edgesRef, rfNodesRef, effectiveNodesRef,
    effectiveNodes, effectiveAnnotations, effectiveAnnotationsRef, pendingSelectNodeIdsRef, annotationEditMode: tb.annotationEditMode,
    widgetHistoryNodeId: tb.widgetHistoryNodeId, widgetHistory, widgetHistoryLoading, busyButtonKey: tb.busyButtonKey,
    setRfNodes, setBase, setChunkSyncTick, pushHistory, commitInteractiveNodePatches,
    handleRunButton, nodeActions, handleToggleLock, handleToggleDataLock, handleResetNodeLocal,
    handleEditTitle: nodeOps.handleEditTitle, handleEditBody: nodeOps.handleEditBody,
    handleResizeNode: nodeOps.handleResizeNode, handleOpenInspector: nodeOps.handleOpenInspector,
    handleDuplicateNode: nodeOps.handleDuplicateNode, handleDeleteNode: nodeOps.handleDeleteNode,
    handleRemoveDanglingPlug: nodeOps.handleRemoveDanglingPlug, handleOpenWidgetHistory,
    handleUpdateAnnotation: nodeOps.handleUpdateAnnotation, handleDeleteAnnotation: nodeOps.handleDeleteAnnotation,
  });
  nodeDragCancelRef.current = cancelDraggingNodeState;

  const edgeCtx: CanvasEdgeOpsCtx = {
    SELF_CID, baseRef, pushHistory, setBase,
    setHistoryDrawerOpen: storeAct.setHistoryDrawerOpen, setInspectingEdgeId: storeAct.setInspectingEdgeId,
    setInspectingNodeId: storeAct.setInspectingNodeId, setStatusLog: storeAct.setStatusLog,
    setWidgetHistoryNodeId: storeAct.setWidgetHistoryNodeId,
  };
  const edgeOps = useCanvasEdgeOps(edgeCtx);

  const groupOps = useCanvasGroupOps({
    selfCid: SELF_CID, rf, rfNodes, rfNodesRef, baseRef, effectiveNodesRef,
    selectedEdgeIds: edgeOps.selectedEdgeIds, setSelectedEdgeIds: edgeOps.setSelectedEdgeIds,
    setBase, setRfNodes, setChunkSyncTick, pushHistory,
    pendingSelectNodeIdsRef, onCancelNodeDrag: cancelDraggingNodeState,
  });

  const handleShortcutEscape = useCallback(() => {
    storeAct.setMultiSelectMode(false);
    edgeOps.setEditingEdgeLabelId(null);
    storeAct.setQuickAddPos(null);
  }, [edgeOps.setEditingEdgeLabelId]);
  const toggleSearchOpen = useCallback(() => storeAct.setSearchOpen((v) => !v), []);
  const handleFitViewShortcut = useCallback(() => void rf.fitView({ padding: 0.16, duration: 240 }), [rf]);
  useCanvasShortcuts({
    onToggleSearch: toggleSearchOpen,
    onUndo: handleUndo,
    onRedo: handleRedo,
    onDuplicateSelected: groupOps.handleDuplicateSelectedGroup,
    onDeleteSelected: groupOps.deleteSelected,
    onFitView: handleFitViewShortcut,
    onEscape: handleShortcutEscape,
  });

  const mountedWidgetIdSet = useMemo(() => {
    const s = new Set<string>();
    for (const n of rfNodes) {
      // 折叠子画布的跨边界连线会投影挂接到 ann-node:<zoneId>，必须把已挂载的折叠分区节点纳入可见端点。
      s.add(n.id);
    }
    return s;
  }, [rfNodes]);

  const hoverHighlight = useMemo(() => computeNodeHoverHighlight(hoveredNodeId, base.edges), [hoveredNodeId, base.edges]);
  const displayRfNodes: Node[] = useMemo(() => {
    const baseList = !hoverHighlight
      ? rfNodes
      : rfNodes.map((n) =>
          n.type !== 'widget'
            ? n
            : { ...n, data: { ...(n.data as WidgetNodeData), hoverHighlightRole: getNodeHoverRole(n.id, hoverHighlight) } }
        );
    if (!ghostDiff) return baseList;
    return [...baseList, ...(buildGhostOverlayNodes(ghostDiff, effectiveNodes) as unknown as Node[])];
  }, [rfNodes, hoverHighlight, ghostDiff, effectiveNodes]);

  const rfEdges: Edge[] = useMemo(
    () =>
      buildReactFlowEdges({
        lod, edges: base.edges, nodes: base.nodes, annotations: effectiveAnnotations, mountedWidgetIdSet,
        selectedEdgeIds: edgeOps.selectedEdgeIds, editingEdgeLabelId: edgeOps.editingEdgeLabelId,
        hoverHighlight, edgeRuntimeMap: overlay.edgeRuntime,
        onUpdateControlPoints: edgeOps.handleUpdateEdgeControlPoints,
        onEditLabel: edgeOps.handleEditEdgeLabel,
        onCommitLabel: edgeOps.handleCommitEdgeLabel,
        onCancelEditLabel: edgeOps.handleCancelEditEdgeLabel,
        onOpenSettings: edgeOps.handleOpenEdgeSettings,
      }),
    [
      lod, base.edges, base.nodes, effectiveAnnotations, mountedWidgetIdSet, edgeOps.selectedEdgeIds, edgeOps.editingEdgeLabelId,
      hoverHighlight, overlay.edgeRuntime, edgeOps.handleUpdateEdgeControlPoints, edgeOps.handleEditEdgeLabel,
      edgeOps.handleCommitEdgeLabel, edgeOps.handleCancelEditEdgeLabel, edgeOps.handleOpenEdgeSettings,
    ]
  );
  const displayRfEdges: Edge[] = useMemo(
    () => (ghostDiff ? [...rfEdges, ...(buildGhostOverlayEdges(ghostDiff) as unknown as Edge[])] : rfEdges),
    [rfEdges, ghostDiff]
  );

  const edgeConnectionsCtx: CanvasEdgeConnectionsCtx = {
    ...canvasCtx, ...nodeOpsCtx, buildEdgeSnapshots, buildPeerSnapshots,
    handleRemoveDanglingPlug: nodeOps.handleRemoveDanglingPlug,
    setEditingEdgeLabelId: edgeOps.setEditingEdgeLabelId,
    setSelectedEdgeIds: edgeOps.setSelectedEdgeIds,
  };
  const { onConnect, onReconnectStart, onReconnect, onReconnectEnd, onEdgesChange } = useCanvasEdgeConnections(edgeConnectionsCtx);

  const { handleSaveToBackend, handleSpawnStress } = useCanvasBackendSave({
    SELF_CID, base, overlay, saveKeyInput: ui.saveKeyInput, historyDrawerOpen: tb.historyDrawerOpen,
    roomNameRef, rf, setBase, setOverlay, setIsSavingBase: ui.setIsSavingBase,
    setSaveKeyError: ui.setSaveKeyError, setSaveModalOpen: storeAct.setSaveModalOpen,
    setChunkSyncTick, setStatusLog: storeAct.setStatusLog, loadRoomHistory,
  });
  // 卡片/检查器「保存到后端」按钮复用同一套后端蓝图发布链路
  persistToBackendRef.current = () => { void handleSaveToBackend(); };

  const inspectingNode = tb.inspectingNodeId ? effectiveNodes[tb.inspectingNodeId] ?? null : null;
  const inspectingEdge = tb.inspectingEdgeId && base.edges[tb.inspectingEdgeId] ? base.edges[tb.inspectingEdgeId] : null;
  const inspectingEdgeSourceTitle = inspectingEdge ? base.nodes[inspectingEdge.source]?.title || inspectingEdge.source : '';
  const inspectingEdgeTargetTitle = inspectingEdge ? base.nodes[inspectingEdge.target]?.title || inspectingEdge.target : '';


  const handleToggleGhostDiffDemo = useCallback(() => {
    const cur = canvasStore.getState().ghostDiff;
    if (cur) {
      storeAct.setGhostDiff(null);
      storeAct.setStatusLog('已关闭幽灵预览');
      return;
    }
    const diff = buildDemoGhostDiff(baseRef.current);
    storeAct.setGhostDiff(diff);
    storeAct.setStatusLog(`已开启幽灵预览（${diff.totalChanges} 处变更，可点上方「接受落盘」或「拒绝清除」）`);
  }, []);

  const handleApplyGhostDiffLocalOps = useCallback((ops: unknown[]): boolean => {
    const res = applyAgentOperations(baseRef.current, ops as never, { actor: SELF_CID });
    if (!res.ok) return false;
    pushHistory();
    setBase(res.blueprint);
    setChunkSyncTick((t) => t + 1);
    return true;
  }, [pushHistory]);

  const { workspaceUi, workspaceActions } = useWorkspaceBindings({
    ui: {
      templateCount: allTemplates.length, lod, canUndo: historyMeta.canUndo, canRedo: historyMeta.canRedo,
      allTemplates, inspectingNode, scriptLogsByNode: ui.scriptLogsByNode, roomHistory, historyLoading,
      isSavingBase: ui.isSavingBase, saveKeyInput: ui.saveKeyInput, saveKeyError: ui.saveKeyError,
      rollbackError: ui.rollbackError, inspectingEdge, inspectingEdgeSourceTitle, inspectingEdgeTargetTitle,
      isDark, roomWsUrl, groupTemplates: groupOps.groupTemplates,
    },
    rf, effectiveNodesRef, effectiveAnnotationsRef, roomClientRef,
    setRollbackError: ui.setRollbackError, setSaveKeyError: ui.setSaveKeyError,
    setSaveKeyInput: ui.setSaveKeyInput, setRoomWsUrl,
    handleCreateTemplateCenter, handleUndo, handleRedo,
    handleDeleteCustomTemplate: nodeOps.handleDeleteCustomTemplate,
    handleClearScriptLogs: ui.handleClearScriptLogs,
    handlePatchNode: nodeOps.handlePatchNode, handleRunScriptRefresh, handleRunButton,
    handleUpdateDefaultVar: nodeOps.handleUpdateDefaultVar, handleDeleteDefaultVar: nodeOps.handleDeleteDefaultVar,
    handleDuplicateNode: nodeOps.handleDuplicateNode, handleDeleteNode: nodeOps.handleDeleteNode,
    handleResetNodeLocal, handleSaveAsTemplate: nodeOps.handleSaveAsTemplate, handleRollbackVersion,
    handleUpdateEdge: edgeOps.handleUpdateEdge, handleDeleteEdgeById: edgeOps.handleDeleteEdgeById,
    handleConnectRoom, handleDisconnectRoom, handleSaveToBackend, loadRoomHistory, toggleTheme,
    handleInstantiateGroupTemplate: groupOps.handleInstantiateGroupTemplate,
    handleDeleteGroupTemplate: groupOps.handleDeleteGroupTemplate,
    handleToggleGhostDiffDemo,
  });

  return (
    <CanvasWorkspaceProvider ui={workspaceUi} actions={workspaceActions}>
      <div className="relative h-full w-full overflow-hidden" onDragOver={handleDragOver} onDrop={handleDrop}>
        <CanvasTopBar />
        <BackendModeBanner />

        <DiagnosticsPopover
          open={tb.showDiagnostics}
          totalNodes={Object.keys(effectiveNodes).length}
          domNodes={rfNodes.length}
          tileCacheSize={tileCacheRef.current.size}
          showChunkGrid={ui.showChunkGrid}
          onToggleChunkGrid={() => storeAct.setShowChunkGrid((v) => !v)}
          onCopyChunkLink={() => void handleCopyChunkLink()}
          onExportJSON={handleExportJSON}
          onTriggerImport={() => importInputRef.current?.click()}
          onSpawnStress={handleSpawnStress}
          onResetLocalOverlay={() => {
            pushHistory();
            renderedScriptsRef.current.clear();
            ui.setScriptLogsByNode({});
            setOverlay(createEmptyOverlay());
            setChunkSyncTick((t) => t + 1);
            storeAct.setStatusLog('已清空所有个人本地叠加层，恢复后端权威默认值');
          }}
          importInputRef={importInputRef}
          onImportJSONFile={handleImportJSONFile}
        />

        <CanvasSideDrawers />

        <ReactFlow
          colorMode={resolvedTheme}
          nodes={displayRfNodes}
          edges={displayRfEdges}
          onNodeClick={(_ev, node) => { if (node.type === 'widget') storeAct.setSelectedNodeId(node.id); }}
          onNodeMouseEnter={(_ev, node) => { if (node.type === 'widget') setHoveredNodeId(node.id); }}
          onNodeMouseLeave={(_ev, node) => { setHoveredNodeId((prev) => (prev === node.id ? null : prev)); }}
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
                edges: { ...prev.edges, [edge.id]: { ...cur, bidirectional: nextBi, rev: cur.rev + 1, cid: SELF_CID } },
              };
            });
            storeAct.setStatusLog(nextBi ? '已切换为单线双向连线（<——>）' : '已切换为单向连线（——>）');
          }}
          onEdgeDoubleClick={(_ev, edge) => edgeOps.handleEditEdgeLabel(edge.id)}
          onPaneClick={() => {
            storeAct.setInspectingNodeId(null);
            storeAct.setInspectingEdgeId(null);
            edgeOps.setEditingEdgeLabelId(null);
          }}
          onPaneContextMenu={(ev) => {
            ev.preventDefault();
            if (groupOps.suppressNextContextMenuRef.current) { groupOps.suppressNextContextMenuRef.current = false; return; }
            if (multiSelectMode) {
              if (!groupOps.rightPanMovedRef.current) {
                storeAct.setMultiSelectMode(false);
                storeAct.setStatusLog('已退出框选模式');
              }
              groupOps.rightPanMovedRef.current = false;
              return;
            }
            const pt = rf.screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
            storeAct.setQuickAddPos({ screenX: ev.clientX, screenY: ev.clientY, worldX: pt.x, worldY: pt.y });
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
            chunkManager={chunkManager}
            tileCache={tileCacheRef.current}
            nodes={effectiveNodes}
            annotations={effectiveAnnotations}
            edges={base.edges}
            lod={lod}
            showChunkGrid={ui.showChunkGrid}
            annotationEditMode={tb.annotationEditMode}
            renderVersion={renderVersion}
            isDark={isDark}
          />
          <CanvasMinimapPanel isDark={isDark} />
        </ReactFlow>

        <CanvasMultiSelectBar
          multiSelectMode={multiSelectMode}
          selectedCount={groupOps.selectedWidgetIds.length}
          hasGroupedSelection={groupOps.hasGroupedSelection}
          onGroupSelectedCards={groupOps.handleGroupSelectedCards}
          onUngroupSelectedCards={groupOps.handleUngroupSelectedCards}
          onSaveGroupTemplate={groupOps.handleSaveGroupTemplate}
          onDuplicateSelectedGroup={groupOps.handleDuplicateSelectedGroup}
          onDeleteSelectedGroup={groupOps.handleDeleteSelectedGroup}
          onExitMultiSelect={() => {
            storeAct.setMultiSelectMode(false);
            storeAct.setStatusLog('已退出框选模式');
          }}
        />

        <CanvasGhostDiffOverlay onApplyLocalOps={handleApplyGhostDiffLocalOps} />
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
