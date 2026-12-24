/**
 * @file src/hooks/canvas/useWorkspaceBindings.ts
 * @description 组装 CanvasWorkspaceContext 的 `workspaceUi` 与 `workspaceActions`（v155 瘦身版）：
 * 所有 UI 面板开关与房间会话状态直接经 `canvasStoreActions` 写入 `canvasStore`，不再由 `App.tsx` 透传 20+ 个 setter。
 */

import { useMemo, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { ReactFlowInstance } from '@xyflow/react';
import { BLANK_WIDGET_TEMPLATE } from '../../core/templates/templateCatalog';
import type {
  CanvasAnnotation,
  EffectiveBlueprintNode,
  BlueprintTemplate,
} from '../../core/types';
import type { CanvasActionsContextValue, CanvasUiContextValue } from '../../components/CanvasWorkspaceContext';
import type { CollaborativeRoomClient } from '../../core/sync/roomClient';
import type { GroupTemplate } from '../../core/templates/groupTemplates';
import { canvasStoreActions } from '../../store/canvasStore';

export interface UseWorkspaceBindingsParams {
  ui: CanvasUiContextValue;
  rf: ReactFlowInstance;
  effectiveNodesRef: MutableRefObject<Record<string, EffectiveBlueprintNode>>;
  effectiveAnnotationsRef: MutableRefObject<Record<string, CanvasAnnotation>>;
  roomClientRef: MutableRefObject<CollaborativeRoomClient | null>;
  setRollbackError: Dispatch<SetStateAction<string | null>>;
  setSaveKeyError: Dispatch<SetStateAction<string | null>>;
  setSaveKeyInput: Dispatch<SetStateAction<string>>;
  setRoomWsUrl: Dispatch<SetStateAction<string>>;
  handleCreateTemplateCenter: (tpl: BlueprintTemplate) => void;
  handleUndo: () => void;
  handleRedo: () => void;
  handleDeleteCustomTemplate: CanvasActionsContextValue['onDeleteCustomTemplate'];
  handleClearScriptLogs: CanvasActionsContextValue['onClearScriptLogs'];
  handlePatchNode: CanvasActionsContextValue['onPatchNode'];
  handleRunScriptRefresh: CanvasActionsContextValue['onRunScriptRefresh'];
  handleRunButton: CanvasActionsContextValue['onRunButton'];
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
  handleInstantiateGroupTemplate?: (tpl: GroupTemplate) => void;
  handleDeleteGroupTemplate?: (id: string) => void;
  handleToggleGhostDiffDemo?: () => void;
}

export function useWorkspaceBindings(p: UseWorkspaceBindingsParams) {
  const {
    ui,
    rf,
    effectiveNodesRef,
    effectiveAnnotationsRef,
    roomClientRef,
    setRollbackError,
    setSaveKeyError,
    setSaveKeyInput,
    setRoomWsUrl,
    handleCreateTemplateCenter,
    handleUndo,
    handleRedo,
    handleDeleteCustomTemplate,
    handleClearScriptLogs,
    handlePatchNode,
    handleRunScriptRefresh,
    handleRunButton,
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
    handleInstantiateGroupTemplate,
    handleDeleteGroupTemplate,
    handleToggleGhostDiffDemo,
  } = p;

  const workspaceUi: CanvasUiContextValue = useMemo(
    () => ({ ...ui }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      ui.templateCount, ui.allTemplates, ui.lod, ui.canUndo, ui.canRedo,
      ui.inspectingNode, ui.scriptLogsByNode, ui.roomHistory, ui.historyLoading,
      ui.isSavingBase, ui.saveKeyInput, ui.saveKeyError, ui.rollbackError,
      ui.inspectingEdge, ui.inspectingEdgeSourceTitle, ui.inspectingEdgeTargetTitle,
      ui.roomWsUrl, ui.isDark, ui.groupTemplates,
    ]
  );

  const workspaceActions: CanvasActionsContextValue = useMemo(
    () => ({
      onToggleTemplateDrawer: () =>
        canvasStoreActions.setTemplateDrawerOpen((v) => {
          const next = !v;
          if (next && typeof window !== 'undefined' && window.innerWidth < 768) {
            canvasStoreActions.setInspectingNodeId(null);
          }
          return next;
        }),
      onCreateBlankWidget: () =>
        handleCreateTemplateCenter(BLANK_WIDGET_TEMPLATE),
      onUndo: handleUndo,
      onRedo: handleRedo,
      onOpenSearch: () => canvasStoreActions.setSearchOpen(true),
      onToggleHistoryDrawer: () => {
        setRollbackError(null);
        canvasStoreActions.setHistoryDrawerOpen((v) => {
          const next = !v;
          if (next) {
            canvasStoreActions.setInspectingNodeId(null);
            if (typeof window !== 'undefined' && window.innerWidth < 768) {
              canvasStoreActions.setTemplateDrawerOpen(false);
            }
          }
          return next;
        });
      },
      onOpenRoomsDirectory: () => {
        canvasStoreActions.setRoomName('rooms');
        canvasStoreActions.setStatusLog('已切换到房间目录 (/room/rooms)');
      },
      onOpenRoomModal: () => canvasStoreActions.setRoomModalOpen(true),
      onOpenSaveModal: () => { setSaveKeyError(null); canvasStoreActions.setSaveModalOpen(true); },
      onCloseTemplateDrawer: () => canvasStoreActions.setTemplateDrawerOpen(false),
      onCreateCenter: handleCreateTemplateCenter,
      onDeleteCustomTemplate: handleDeleteCustomTemplate,
      onClearScriptLogs: handleClearScriptLogs,
      onCloseInspector: () => canvasStoreActions.setInspectingNodeId(null),
      onPatchNode: handlePatchNode,
      onRunScriptRefresh: handleRunScriptRefresh,
      onRunButton: handleRunButton,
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
      onCloseHistoryDrawer: () => canvasStoreActions.setHistoryDrawerOpen(false),
      onUpdateEdge: handleUpdateEdge,
      onDeleteEdgeById: handleDeleteEdgeById,
      onCloseEdgeInspector: () => canvasStoreActions.setInspectingEdgeId(null),
      onSelectQuickAdd: (tpl) => handleCreateTemplateCenter(tpl),
      onCloseQuickAdd: () => canvasStoreActions.setQuickAddPos(null),
      onCloseSearch: () => canvasStoreActions.setSearchOpen(false),
      onJumpToPoint: (wx, wy, z, selectId) => {
        rf.setCenter(wx, wy, { zoom: z ?? 0.95, duration: 350 });
        if (selectId) canvasStoreActions.setInspectingNodeId(selectId);
      },
      onChangeRoomWsUrl: setRoomWsUrl,
      onChangeRoomName: canvasStoreActions.setRoomName,
      onDisconnectRoom: () => {
        if (handleDisconnectRoom) handleDisconnectRoom();
        else roomClientRef.current?.disconnect();
        canvasStoreActions.setRoomModalOpen(false);
      },
      onCloseRoomModal: () => canvasStoreActions.setRoomModalOpen(false),
      onConnectRoom: handleConnectRoom,
      onOpenHistoryFromSave: () => {
        canvasStoreActions.setSaveModalOpen(false);
        canvasStoreActions.setInspectingNodeId(null);
        setRollbackError(null);
        canvasStoreActions.setHistoryDrawerOpen(true);
        if (typeof window !== 'undefined' && window.innerWidth < 768) {
          canvasStoreActions.setTemplateDrawerOpen(false);
        }
      },
      onCloseSaveModal: () => canvasStoreActions.setSaveModalOpen(false),
      onSaveToBackend: () => void handleSaveToBackend(),
      getSearchTargets: () => ({ nodes: effectiveNodesRef.current, annotations: effectiveAnnotationsRef.current }),
      onZoomIn: () => void rf.zoomIn({ duration: 180 }),
      onZoomOut: () => void rf.zoomOut({ duration: 180 }),
      onFitView: () => void rf.fitView({ padding: 0.16, duration: 240 }),
      onToggleMinimap: () => canvasStoreActions.setShowMinimap((v) => !v),
      onToggleAnnotationMode: () => {
        canvasStoreActions.setAnnotationEditMode((v) => {
          const next = !v;
          canvasStoreActions.setStatusLog(
            next
              ? '已解锁注释层：现在可以拖动、改字、调字号或删除背景注释'
              : '已锁定注释层：背景注释恢复点击穿透并烘焙进底层瓦片'
          );
          return next;
        });
      },
      onToggleDiagnostics: () => canvasStoreActions.setShowDiagnostics((v) => !v),
      onToggleGhostDiffDemo: handleToggleGhostDiffDemo,
      onToggleTheme: () => {
        const next = toggleTheme();
        canvasStoreActions.setStatusLog(next === 'dark' ? '已切换为 Studio Dark 夜间模式' : '已切换为浅色模式');
      },
      onToggleMultiSelectMode: () => {
        canvasStoreActions.setMultiSelectMode((v) => {
          const next = !v;
          canvasStoreActions.setStatusLog(
            next ? '已进入框选模式：左键拖拽框选组件，中键/右键拖动画布' : '已退出框选模式'
          );
          return next;
        });
      },
      onInstantiateGroupTemplate: handleInstantiateGroupTemplate,
      onDeleteGroupTemplate: handleDeleteGroupTemplate,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      handleCreateTemplateCenter, handleUndo, handleRedo, handleDeleteCustomTemplate,
      handleClearScriptLogs, handlePatchNode, handleRunScriptRefresh, handleRunButton, handleUpdateDefaultVar,
      handleDeleteDefaultVar, handleDuplicateNode, handleDeleteNode, handleResetNodeLocal,
      handleSaveAsTemplate, handleRollbackVersion, handleUpdateEdge, handleDeleteEdgeById,
      handleConnectRoom, handleDisconnectRoom, handleSaveToBackend, loadRoomHistory, toggleTheme,
      handleInstantiateGroupTemplate, handleDeleteGroupTemplate, handleToggleGhostDiffDemo,
    ]
  );

  return { workspaceUi, workspaceActions };
}
