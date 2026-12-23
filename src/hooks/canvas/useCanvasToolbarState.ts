/**
 * @file useCanvasToolbarState.ts
 * @description v155（Phase 3）：薄门面 Hook，直接代理 `canvasStore` 中的工具栏/抽屉/检查器单一真相源状态，
 * 彻底消除与 `canvasStore` 重复的本地 `useState`。
 */
import {
  canvasStoreActions,
  useCanvasStore,
  type QuickAddPosition,
} from '../../store/canvasStore';

export type { QuickAddPosition };

export function useCanvasToolbarState() {
  const annotationEditMode = useCanvasStore((s) => s.annotationEditMode);
  const showMinimap = useCanvasStore((s) => s.showMinimap);
  const showDiagnostics = useCanvasStore((s) => s.showDiagnostics);
  const quickAddPos = useCanvasStore((s) => s.quickAddPos);
  const templateDrawerOpen = useCanvasStore((s) => s.templateDrawerOpen);
  const inspectingNodeId = useCanvasStore((s) => s.selectedNodeId);
  const inspectingEdgeId = useCanvasStore((s) => s.selectedEdgeId);
  const busyButtonKey = useCanvasStore((s) => s.busyButtonKey);
  const saveModalOpen = useCanvasStore((s) => s.saveModalOpen);
  const historyDrawerOpen = useCanvasStore((s) => s.historyDrawerOpen);
  const widgetHistoryNodeId = useCanvasStore((s) => s.widgetHistoryNodeId);

  return {
    annotationEditMode,
    setAnnotationEditMode: canvasStoreActions.setAnnotationEditMode,
    showMinimap,
    setShowMinimap: canvasStoreActions.setShowMinimap,
    showDiagnostics,
    setShowDiagnostics: canvasStoreActions.setShowDiagnostics,
    quickAddPos,
    setQuickAddPos: canvasStoreActions.setQuickAddPos,
    templateDrawerOpen,
    setTemplateDrawerOpen: canvasStoreActions.setTemplateDrawerOpen,
    inspectingNodeId,
    setInspectingNodeId: canvasStoreActions.setInspectingNodeId,
    inspectingEdgeId,
    setInspectingEdgeId: canvasStoreActions.setInspectingEdgeId,
    busyButtonKey,
    setBusyButtonKey: canvasStoreActions.setBusyButtonKey,
    saveModalOpen,
    setSaveModalOpen: canvasStoreActions.setSaveModalOpen,
    historyDrawerOpen,
    setHistoryDrawerOpen: canvasStoreActions.setHistoryDrawerOpen,
    widgetHistoryNodeId,
    setWidgetHistoryNodeId: canvasStoreActions.setWidgetHistoryNodeId,
  };
}
