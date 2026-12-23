/**
 * @file viewportZoomStore.ts
 * @description 画布当前缩放倍率轻量订阅源（零 React / 零 @xyflow/react），
 * 供 card-engine（如 PdfViewerBlock 高清采样）在完全不依赖 @xyflow/react 的前提下读取缩放倍率。
 */

let currentZoom = 1;
const listeners = new Set<() => void>();

export function getCanvasViewportZoom(): number {
  return currentZoom;
}

export function setCanvasViewportZoom(zoom: number): void {
  const safe = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  if (Math.abs(safe - currentZoom) < 0.005) return;
  currentZoom = safe;
  for (const fn of listeners) fn();
}

export function subscribeCanvasViewportZoom(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
