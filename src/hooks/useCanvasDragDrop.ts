import { useCallback, type DragEvent } from 'react';
import { TEMPLATE_DRAG_MIME } from '../components/TemplateDrawer';
import { type BlueprintTemplate } from '../core/types';
import type { CanvasHookCtx } from './canvasCtx';

export function useCanvasDragDrop(ctx: CanvasHookCtx) {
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

  return { handleCreateTemplateCenter, handleDragOver, handleDrop };
}
