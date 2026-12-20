/**
 * @file CanvasTopBar.tsx
 * @description 统一底部图标工具栏宿主（零 props，直接消费 CanvasUiContext + CanvasActionsContext）。
 * 原先顶栏全部操作已合并到底部悬浮胶囊工具栏，画布顶部不再遮挡内容。
 */
import React from 'react';
import { ConnectedFloatingToolbar } from './CanvasChrome';
import { useCanvasActions, useCanvasUi } from './CanvasWorkspaceContext';
import { useCanvasStore } from '../store/canvasStore';

export const CanvasTopBar: React.FC = () => {
  const authCaps = useCanvasStore((s) => s.authCapabilities);
  const {
    templateDrawerOpen,
    templateCount,
    lod,
    canUndo,
    canRedo,
    historyDrawerOpen,
    roomStatus,
    showMinimap,
    annotationEditMode,
    showDiagnostics,
    isDark,
    multiSelectMode,
  } = useCanvasUi();
  const {
    onToggleTemplateDrawer,
    onCreateBlankWidget,
    onToggleMultiSelectMode,
    onUndo,
    onRedo,
    onOpenSearch,
    onToggleHistoryDrawer,
    onOpenRoomsDirectory,
    onOpenRoomModal,
    onOpenSaveModal,
    onZoomIn,
    onZoomOut,
    onFitView,
    onToggleMinimap,
    onToggleAnnotationMode,
    onToggleDiagnostics,
    onToggleTheme,
  } = useCanvasActions();

  const isReadOnlyGuest = authCaps.probed && !authCaps.canPublish;

  return (
    <ConnectedFloatingToolbar
      lod={lod}
      templateDrawerOpen={templateDrawerOpen}
      templateCount={templateCount}
      multiSelectMode={multiSelectMode}
      canUndo={canUndo}
      canRedo={canRedo}
      historyDrawerOpen={historyDrawerOpen}
      roomStatus={roomStatus}
      isReadOnlyGuest={isReadOnlyGuest}
      showMinimap={showMinimap}
      annotationEditMode={annotationEditMode}
      showDiagnostics={showDiagnostics}
      isDark={isDark}
      onToggleTemplateDrawer={onToggleTemplateDrawer}
      onCreateBlankWidget={onCreateBlankWidget}
      onToggleMultiSelectMode={onToggleMultiSelectMode}
      onUndo={onUndo}
      onRedo={onRedo}
      onOpenSearch={onOpenSearch}
      onZoomIn={onZoomIn}
      onZoomOut={onZoomOut}
      onFitView={onFitView}
      onToggleMinimap={onToggleMinimap}
      onToggleAnnotationMode={onToggleAnnotationMode}
      onToggleDiagnostics={onToggleDiagnostics}
      onToggleTheme={onToggleTheme}
      onToggleHistoryDrawer={onToggleHistoryDrawer}
      onOpenRoomsDirectory={onOpenRoomsDirectory}
      onOpenRoomModal={onOpenRoomModal}
      onOpenSaveModal={onOpenSaveModal}
    />
  );
};
