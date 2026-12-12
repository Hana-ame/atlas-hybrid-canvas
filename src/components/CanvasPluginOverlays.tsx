/**
 * @file CanvasPluginOverlays.tsx
 * @description 渲染通过 Canvas 原生宿主（canvasHost，含原生插件或 Cordis 子插件）注册的全局画布浮层。
 */

import { Fragment, useSyncExternalStore, type ReactNode } from 'react';
import {
  getCanvasOverlaysSnapshot,
  subscribeCanvasOverlays,
} from '../core/runtime/canvasHost';

export function CanvasPluginOverlays() {
  const overlays = useSyncExternalStore(
    subscribeCanvasOverlays,
    getCanvasOverlaysSnapshot,
    getCanvasOverlaysSnapshot
  );

  if (overlays.length === 0) return null;

  return (
    <>
      {overlays.map((entry) => (
        <Fragment key={entry.id}>{entry.render() as ReactNode}</Fragment>
      ))}
    </>
  );
}
