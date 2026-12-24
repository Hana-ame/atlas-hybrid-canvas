/**
 * @file CanvasTopBar.tsx
 * @description 统一底部图标工具栏宿主（零 props；v155 起直接经 `useCanvasStore` 细粒度订阅 UI/会话切片）。
 */
import React from 'react';
import { ConnectedFloatingToolbar } from './CanvasChrome';
import { useCanvasActions, useCanvasUi } from './CanvasWorkspaceContext';
import { useCanvasStore } from '../store/canvasStore';

export const CanvasTopBar: React.FC = () => {
  const authCaps = useCanvasStore((s) => s.authCapabilities);
  const templateDrawerOpen = useCanvasStore((s) => s.templateDrawerOpen);
  const historyDrawerOpen = useCanvasStore((s) => s.historyDrawerOpen);
  const ghostDiffActive = useCanvasStore((s) => Boolean(s.ghostDiff));
  const rawRoomStatus = useCanvasStore((s) => s.roomStatus);
  const showMinimap = useCanvasStore((s) => s.showMinimap);
  const annotationEditMode = useCanvasStore((s) => s.annotationEditMode);
  const showDiagnostics = useCanvasStore((s) => s.showDiagnostics);
  const multiSelectMode = useCanvasStore((s) => s.multiSelectMode);

  const { templateCount, lod, canUndo, canRedo, isDark } = useCanvasUi();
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
    onToggleGhostDiffDemo,
    onToggleTheme,
  } = useCanvasActions();

  const isReadOnlyGuest = authCaps.probed && !authCaps.canPublish;
  const roomStatus = rawRoomStatus === 'offline' ? 'disconnected' : rawRoomStatus;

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
      ghostDiffActive={ghostDiffActive}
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
      onToggleGhostDiffDemo={onToggleGhostDiffDemo}
      onToggleTheme={onToggleTheme}
      onToggleHistoryDrawer={onToggleHistoryDrawer}
      onOpenRoomsDirectory={onOpenRoomsDirectory}
      onOpenRoomModal={onOpenRoomModal}
      onOpenSaveModal={onOpenSaveModal}
    />
  );
};
