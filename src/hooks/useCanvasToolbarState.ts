/**
 * @file useCanvasToolbarState.ts
 * @description Encapsulates toolbar, panel, inspector, and modal open/close UI state extracted from App.tsx.
 */
import { useState } from 'react';

export interface QuickAddPosition {
  screenX: number;
  screenY: number;
  worldX: number;
  worldY: number;
}

export function useCanvasToolbarState() {
  const [annotationEditMode, setAnnotationEditMode] = useState(false);
  const [showMinimap, setShowMinimap] = useState(true);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [quickAddPos, setQuickAddPos] = useState<QuickAddPosition | null>(null);
  const [templateDrawerOpen, setTemplateDrawerOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true
  );
  const [inspectingNodeId, setInspectingNodeId] = useState<string | null>(null);
  const [inspectingEdgeId, setInspectingEdgeId] = useState<string | null>(null);
  const [busyButtonKey, setBusyButtonKey] = useState<string | null>(null);
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [historyDrawerOpen, setHistoryDrawerOpen] = useState(false);
  const [widgetHistoryNodeId, setWidgetHistoryNodeId] = useState<string | null>(null);

  return {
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
  };
}
