/**
 * @file src/hooks/useWorkspaceBindings.ts
 * @description 组装 CanvasWorkspaceContext 的 `workspaceUi` 与 `workspaceActions`，将大段胶水代码从 App.tsx 剥离。
 */

import { useMemo, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { ReactFlowInstance } from '@xyflow/react';
import { BUILTIN_TEMPLATES } from '../../core/templates/widgetTemplates';
import type {
  CanvasAnnotation,
  EffectiveBlueprintNode,
  BlueprintTemplate,
} from '../../core/types';
import type { CanvasActionsContextValue, CanvasUiContextValue } from '../../components/CanvasWorkspaceContext';
import type { CollaborativeRoomClient } from '../../core/sync/roomClient';
import type { GroupTemplate } from '../../core/templates/groupTemplates';

export interface UseWorkspaceBindingsParams {
  ui: CanvasUiContextValue;
  rf: ReactFlowInstance;
  effectiveNodesRef: MutableRefObject<Record<string, EffectiveBlueprintNode>>;
  effectiveAnnotationsRef: MutableRefObject<Record<string, CanvasAnnotation>>;
  renderedScriptsRef: MutableRefObject<Set<string>>;
  roomClientRef: MutableRefObject<CollaborativeRoomClient | null>;
  setTemplateDrawerOpen: Dispatch<SetStateAction<boolean>>;
  setInspectingNodeId: Dispatch<SetStateAction<string | null>>;
  setInspectingEdgeId: Dispatch<SetStateAction<string | null>>;
  setSearchOpen: Dispatch<SetStateAction<boolean>>;
  setRollbackError: Dispatch<SetStateAction<string | null>>;
  setHistoryDrawerOpen: Dispatch<SetStateAction<boolean>>;
  setRoomModalOpen: Dispatch<SetStateAction<boolean>>;
  setSaveKeyError: Dispatch<SetStateAction<string | null>>;
  setSaveModalOpen: Dispatch<SetStateAction<boolean>>;
  setSaveKeyInput: Dispatch<SetStateAction<string>>;
  setQuickAddPos: Dispatch<SetStateAction<{ screenX: number; screenY: number; worldX: number; worldY: number } | null>>;
  setChunkSyncTick: Dispatch<SetStateAction<number>>;
  setStatusLog: Dispatch<SetStateAction<string>>;
  setRoomWsUrl: Dispatch<SetStateAction<string>>;
  setRoomName: Dispatch<SetStateAction<string>>;
  setShowMinimap: Dispatch<SetStateAction<boolean>>;
  setAnnotationEditMode: Dispatch<SetStateAction<boolean>>;
  setShowDiagnostics: Dispatch<SetStateAction<boolean>>;
  handleCreateTemplateCenter: (tpl: BlueprintTemplate) => void;
  handleUndo: () => void;
  handleRedo: () => void;
  handleDeleteCustomTemplate: CanvasActionsContextValue['onDeleteCustomTemplate'];
  handleClearScriptLogs: CanvasActionsContextValue['onClearScriptLogs'];
  handlePatchNode: CanvasActionsContextValue['onPatchNode'];
  handleRunScriptRefresh: CanvasActionsContextValue['onRunScriptRefresh'];
  handleUpdateDefaultVar: CanvasActionsContextValue['onUpdateDefaultVar'];
  handleDeleteDefaultVar: CanvasActionsContextValue['onDeleteDefaultVar'];
  handleDuplicateNode: CanvasActionsContextValue['onDuplicateNode'];
  handleDeleteNode: CanvasActionsContextValue['onDeleteNode'];
  handleResetNodeLocal: CanvasActionsContextValue['onResetLocal'];
  handleSaveAsTemplate: CanvasActionsContextValue['onSaveAsTemplate'];
  handleRollbackVersion: CanvasActionsContextValue['onRollbackVersion'];
  handleUpdateEdge: CanvasActionsContextValue['onUpdateEdge'];
  handleDeleteEdgeById: CanvasActionsContextValue['onDeleteEdgeById'];
  handleConnectRoom: CanvasActionsContextValue['onConnectRoom'];
  handleDisconnectRoom?: CanvasActionsContextValue['onDisconnectRoom'];
  handleSaveToBackend: () => Promise<void>;
  loadRoomHistory: () => Promise<void>;
  toggleTheme: () => 'light' | 'dark';
  setMultiSelectMode?: Dispatch<SetStateAction<boolean>>;
  handleInstantiateGroupTemplate?: (tpl: GroupTemplate) => void;
  handleDeleteGroupTemplate?: (id: string) => void;
}

export function useWorkspaceBindings(p: UseWorkspaceBindingsParams) {
  const {
    ui,
    rf,
    effectiveNodesRef,
    effectiveAnnotationsRef,
    renderedScriptsRef,
    roomClientRef,
    setTemplateDrawerOpen,
    setInspectingNodeId,
    setInspectingEdgeId,
    setSearchOpen,
    setRollbackError,
    setHistoryDrawerOpen,
    setRoomModalOpen,
    setSaveKeyError,
    setSaveModalOpen,
    setSaveKeyInput,
    setQuickAddPos,
    setChunkSyncTick,
    setStatusLog,
    setRoomWsUrl,
    setRoomName,
    setShowMinimap,
    setAnnotationEditMode,
    setShowDiagnostics,
    handleCreateTemplateCenter,
    handleUndo,
    handleRedo,
    handleDeleteCustomTemplate,
    handleClearScriptLogs,
    handlePatchNode,
    handleRunScriptRefresh,
    handleUpdateDefaultVar,
    handleDeleteDefaultVar,
    handleDuplicateNode,
    handleDeleteNode,
    handleResetNodeLocal,
    handleSaveAsTemplate,
    handleRollbackVersion,
    handleUpdateEdge,
    handleDeleteEdgeById,
    handleConnectRoom,
    handleDisconnectRoom,
    handleSaveToBackend,
    loadRoomHistory,
    toggleTheme,
    setMultiSelectMode,
    handleInstantiateGroupTemplate,
    handleDeleteGroupTemplate,
  } = p;

  const workspaceUi: CanvasUiContextValue = useMemo(
    () => ({ ...ui }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      ui.templateDrawerOpen, ui.allTemplates, ui.lod, ui.canUndo, ui.canRedo,
      ui.historyDrawerOpen, ui.roomStatus, ui.inspectingNode, ui.scriptLogsByNode, ui.roomName,
      ui.roomHistory, ui.historyLoading, ui.isSavingBase, ui.saveKeyInput, ui.saveKeyError,
      ui.rollbackError, ui.inspectingEdge, ui.inspectingEdgeSourceTitle, ui.inspectingEdgeTargetTitle,
      ui.statusLog, ui.searchOpen, ui.quickAddPos, ui.roomModalOpen,
      ui.roomWsUrl, ui.saveModalOpen, ui.showMinimap, ui.annotationEditMode, ui.showDiagnostics, ui.isDark,
      ui.multiSelectMode, ui.groupTemplates,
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
      onUndo: handleUndo,
      onRedo: handleRedo,
      onOpenSearch: () => setSearchOpen(true),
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
      onOpenRoomsDirectory: () => {
        setRoomName('rooms');
        setStatusLog('已切换到房间目录 (/room/rooms)');
      },
      onOpenRoomModal: () => setRoomModalOpen(true),
      onOpenSaveModal: () => { setSaveKeyError(null); setSaveModalOpen(true); },
      onCloseTemplateDrawer: () => setTemplateDrawerOpen(false),
      onCreateCenter: handleCreateTemplateCenter,
      onDeleteCustomTemplate: handleDeleteCustomTemplate,
      onClearScriptLogs: handleClearScriptLogs,
      onCloseInspector: () => setInspectingNodeId(null),
      onPatchNode: handlePatchNode,
      onRunScriptRefresh: handleRunScriptRefresh,
      onUpdateDefaultVar: handleUpdateDefaultVar,
      onDeleteDefaultVar: handleDeleteDefaultVar,
      onDuplicateNode: handleDuplicateNode,
      onDeleteNode: handleDeleteNode,
      onResetLocal: handleResetNodeLocal,
      onSaveAsTemplate: handleSaveAsTemplate,
      onChangeSaveKey: (nextKey: string) => {
        setSaveKeyInput(nextKey);
        setRollbackError((prev) => (prev ? null : prev));
      },
      onRefreshHistory: () => void loadRoomHistory(),
      onRollbackVersion: handleRollbackVersion,
      onCloseHistoryDrawer: () => setHistoryDrawerOpen(false),
      onUpdateEdge: handleUpdateEdge,
      onDeleteEdgeById: handleDeleteEdgeById,
      onCloseEdgeInspector: () => setInspectingEdgeId(null),
      onSelectQuickAdd: (tpl) => handleCreateTemplateCenter(tpl),
      onCloseQuickAdd: () => setQuickAddPos(null),
      onCloseSearch: () => setSearchOpen(false),
      onJumpToPoint: (wx, wy, z, selectId) => {
        rf.setCenter(wx, wy, { zoom: z ?? 0.95, duration: 350 });
        if (selectId) setInspectingNodeId(selectId);
      },
      onChangeRoomWsUrl: setRoomWsUrl,
      onChangeRoomName: setRoomName,
      onDisconnectRoom: () => { if (handleDisconnectRoom) handleDisconnectRoom(); else roomClientRef.current?.disconnect(); setRoomModalOpen(false); },
      onCloseRoomModal: () => setRoomModalOpen(false),
      onConnectRoom: handleConnectRoom,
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
      onToggleMultiSelectMode: setMultiSelectMode
        ? () => {
            setMultiSelectMode((v) => {
              const next = !v;
              setStatusLog(next ? '已进入框选模式：左键拖拽框选组件，中键/右键拖动画布' : '已退出框选模式');
              return next;
            });
          }
        : undefined,
      onInstantiateGroupTemplate: handleInstantiateGroupTemplate,
      onDeleteGroupTemplate: handleDeleteGroupTemplate,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      handleCreateTemplateCenter, handleUndo, handleRedo, handleDeleteCustomTemplate,
      handleClearScriptLogs, handlePatchNode, handleRunScriptRefresh, handleUpdateDefaultVar,
      handleDeleteDefaultVar, handleDuplicateNode, handleDeleteNode, handleResetNodeLocal,
      handleSaveAsTemplate, handleRollbackVersion, handleUpdateEdge, handleDeleteEdgeById,
      handleConnectRoom, handleDisconnectRoom, handleSaveToBackend, loadRoomHistory, toggleTheme,
      setMultiSelectMode, handleInstantiateGroupTemplate, handleDeleteGroupTemplate,
    ]
  );

  return { workspaceUi, workspaceActions };
}
