/**
 * @file src/hooks/canvas/useCanvasViewport.ts
 * @description 视口分块量化（viewportBucketKey）、三环裁剪（threeRingBounds）、迟滞 LOD 与瓦片缓存重建（v155 从 App.tsx 拆离）。
 */

import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { useReactFlow, useStore, useStoreApi } from '@xyflow/react';
import { ChunkManager } from '../../canvas-engine/spatial/chunkManager';
import { setCanvasViewportZoom } from '../../core/runtime/viewportZoomStore';
import { ChunkTileCache } from '../../canvas-engine/spatial/chunkTileCache';
import { computeThreeRingBounds } from '../../canvas-engine/spatial/viewportCulling';
import type { CanvasAnnotation, EffectiveBlueprintNode, LODLevel } from '../../core/types';
import { canvasStoreActions } from '../../store/canvasStore';
import { hasLiveDraggingNode } from './useCanvasRfNodesSync';

export interface UseCanvasViewportParams {
  baseVersion: number;
  effectiveNodes: Record<string, EffectiveBlueprintNode>;
  effectiveNodesRef: MutableRefObject<Record<string, EffectiveBlueprintNode>>;
  effectiveAnnotations: Record<string, CanvasAnnotation>;
  effectiveAnnotationsRef: MutableRefObject<Record<string, CanvasAnnotation>>;
  draggingNodeIdsRef: MutableRefObject<Set<string>>;
  annotationEditMode: boolean;
  chunkSyncTick: number;
  isDark: boolean;
}

export function useCanvasViewport(p: UseCanvasViewportParams) {
  const {
    baseVersion,
    effectiveNodes,
    effectiveNodesRef,
    effectiveAnnotations,
    effectiveAnnotationsRef,
    draggingNodeIdsRef,
    annotationEditMode,
    chunkSyncTick,
    isDark,
  } = p;

  const rf = useReactFlow();
  const rfStore = useStoreApi();
  const [lod, setLod] = useState<LODLevel>('micro');
  const [renderVersion, setRenderVersion] = useState(0);

  // 粗粒度视口桶 Key：按 256px 步进量化视口范围，平移每像素绝不触发 App 重渲染
  const viewportBucketKey = useStore((s) => {
    const [tx, ty, zoom] = s.transform;
    const w = s.width || 1280;
    const h = s.height || 800;
    const step = 256;
    const minX = Math.floor((-tx / zoom) / step) * step;
    const maxX = Math.ceil(((w - tx) / zoom) / step) * step;
    const minY = Math.floor((-ty / zoom) / step) * step;
    const maxY = Math.ceil(((h - ty) / zoom) / step) * step;
    return `${minX},${maxX},${minY},${maxY}`;
  });

  const prevViewportCenterRef = useRef<{ cx: number; cy: number } | null>(null);
  const threeRingBounds = useMemo(() => {
    const [minX, maxX, minY, maxY] = viewportBucketKey.split(',').map(Number);
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    let dirX = 0;
    let dirY = 0;
    if (prevViewportCenterRef.current) {
      const dx = cx - prevViewportCenterRef.current.cx;
      const dy = cy - prevViewportCenterRef.current.cy;
      if (Math.abs(dx) >= 128) dirX = dx > 0 ? 1 : -1;
      if (Math.abs(dy) >= 128) dirY = dy > 0 ? 1 : -1;
    }
    prevViewportCenterRef.current = { cx, cy };
    return computeThreeRingBounds({ minX, minY, maxX, maxY }, 512, dirX, dirY);
  }, [viewportBucketKey]);

  const chunkManagerRef = useRef<ChunkManager | null>(null);
  if (!chunkManagerRef.current) {
    const cm = new ChunkManager(512);
    cm.rebuild(effectiveNodes, effectiveAnnotations);
    chunkManagerRef.current = cm;
  }

  const tileCacheRef = useRef(new ChunkTileCache(160));
  useEffect(() => {
    tileCacheRef.current.clear();
    setRenderVersion((v) => v + 1);
  }, [isDark]);

  // 迟滞区间 LOD 监听
  useEffect(() => {
    const syncLod = (zoom: number) => {
      setCanvasViewportZoom(zoom);
      setLod((prev) => {
        if (prev !== 'macro' && zoom < 0.32) return 'macro';
        if (prev === 'macro' && zoom > 0.38) return zoom < 0.72 ? 'meso' : 'micro';
        if (prev !== 'macro') return zoom < 0.72 ? 'meso' : 'micro';
        return prev;
      });
    };
    syncLod(rfStore.getState().transform[2]);
    return rfStore.subscribe((state) => {
      syncLod(state.transform[2]);
    });
  }, [rfStore]);

  // 仅在底座更新、注释变更、切换 LOD、切换注释编辑态或拖拽松手时重建 Chunk 索引与瓦片缓存
  const isFirstEffectRef = useRef(true);
  useEffect(() => {
    if (isFirstEffectRef.current) {
      isFirstEffectRef.current = false;
      return;
    }
    if (hasLiveDraggingNode(draggingNodeIdsRef.current, effectiveNodesRef.current, effectiveAnnotationsRef.current)) return;
    chunkManagerRef.current?.rebuild(effectiveNodesRef.current, effectiveAnnotationsRef.current);
    setRenderVersion((v) => v + 1);
  }, [baseVersion, effectiveAnnotations, lod, annotationEditMode, chunkSyncTick, draggingNodeIdsRef, effectiveNodesRef, effectiveAnnotationsRef]);

  // 仅在切换注释编辑模式时清空瓦片缓存，常规节点编辑由分块级签名精准失效
  useEffect(() => {
    tileCacheRef.current.clear();
  }, [annotationEditMode]);

  // URL Hash 精确分区跳转（/#chunk=cx,cy&zoom=z）
  useEffect(() => {
    const hash = window.location.hash;
    const m = hash.match(/chunk=(-?\d+),(-?\d+)(?:&zoom=(\d+(?:\.\d+)?))?/);
    if (!m) return;
    const cx = Number(m[1]);
    const cy = Number(m[2]);
    const zoom = m[3] ? Math.max(0.15, Math.min(2.2, Number(m[3]))) : 0.85;
    const timer = window.setTimeout(() => {
      rf.setCenter(cx * 512 + 256, cy * 512 + 256, { zoom, duration: 350 });
      canvasStoreActions.setStatusLog(`已按 URL 坐标定位到 Chunk (${cx}, ${cy})`);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [rf]);

  return {
    rf,
    rfStore,
    lod,
    renderVersion,
    viewportBucketKey,
    threeRingBounds,
    chunkManager: chunkManagerRef.current,
    chunkManagerRef,
    tileCacheRef,
  };
}
