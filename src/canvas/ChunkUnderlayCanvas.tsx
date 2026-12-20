import { memo, useEffect, useRef } from 'react';
import { useStoreApi } from '@xyflow/react';
import type { ChunkManager } from '../core/graph/chunkManager';
import { formatTaskTextForCanvas } from '../core/taskList';
import { adaptAnnotationTextColor, getCanvasThemePalette, parseHexLuminance } from '../core/theme';
import type { ChunkTileCache } from '../core/graph/chunkTileCache';
import { computeControlPointBezierSegments, evalCubicBezier, resolveNodePortY } from '../core/graph/edgePath';
import type {
  BlueprintEdge,
  CanvasAnnotation,
  EffectiveBlueprintNode,
  LODLevel,
} from '../core/types';

interface ChunkUnderlayCanvasProps {
  chunkManager: ChunkManager;
  tileCache: ChunkTileCache;
  nodes: Record<string, EffectiveBlueprintNode>;
  annotations: Record<string, CanvasAnnotation>;
  edges: Record<string, BlueprintEdge>;
  lod: LODLevel;
  showChunkGrid: boolean;
  annotationEditMode: boolean;
  renderVersion: number;
  isDark?: boolean;
}

const MAX_BAKES_PER_FRAME = 6;
const MAX_BAKE_MS = 6;

function hexToRgba(hex: string | undefined, opacity: number): string | null {
  if (!hex || hex === 'transparent' || opacity <= 0) return null;
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return hex;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${opacity})`;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/** 多行按宽换行（绝不压扁拉伸字体） */
function wrapTextLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  if (!text) return [];
  const paragraphs = text.split('\n');
  const lines: string[] = [];
  for (const para of paragraphs) {
    if (!para) {
      lines.push('');
      continue;
    }
    let cur = '';
    for (const ch of para) {
      const next = cur + ch;
      if (cur && ctx.measureText(next).width > maxWidth) {
        lines.push(cur);
        cur = ch;
      } else {
        cur = next;
      }
    }
    if (cur) lines.push(cur);
  }
  return lines;
}

function truncateTextToWidth(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (maxWidth <= 8 || !text) return '';
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = '…';
  const ellipsisW = ctx.measureText(ellipsis).width;
  if (ellipsisW >= maxWidth) return text.slice(0, 1);

  let lo = 1;
  let hi = text.length;
  let best = 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ctx.measureText(text.slice(0, mid)).width + ellipsisW <= maxWidth) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return text.slice(0, best) + ellipsis;
}

function ChunkUnderlayCanvasInner(props: ChunkUnderlayCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const store = useStoreApi();
  const propsRef = useRef(props);
  propsRef.current = props;

  const imgCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const drawRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    let pendingRaf = 0;
    let disposed = false;
    let lastTx = NaN;
    let lastTy = NaN;
    let lastZoom = NaN;
    let lastVersion = -1;
    let lastIsDark: boolean | null = null;

    const getLoadedImage = (url: string): HTMLImageElement | null => {
      const cache = imgCacheRef.current;
      let img = cache.get(url);
      if (!img) {
        if (cache.size >= 64) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          if (disposed) return;
          propsRef.current.tileCache.clear();
          draw(true);
        };
        img.onerror = () => {
          cache.delete(url);
        };
        img.src = url;
        cache.set(url, img);
      }
      return img.complete && img.naturalWidth > 0 ? img : null;
    };

    const bakeMacroChunk = (
      bctx: CanvasRenderingContext2D,
      chunk: ReturnType<ChunkManager['queryVisibleChunks']>[number],
      cur: ChunkUnderlayCanvasProps
    ) => {
      // macro 全景视图下上层 DOM 已全部卸载，注释背景块与插图必须始终烘焙进瓦片
      for (const annId of chunk.annotationIds) {
        const ann = cur.annotations[annId];
        if (!ann) continue;
        // text 注释的底色胶囊与文字统一放到全景矢量层按实际字号绘制，避免低倍缩放下文字溢出/黑描边吞底
        if (ann.kind === 'text') continue;
        drawAnnotation(bctx, ann, Boolean(cur.isDark));
      }
      for (const nodeId of chunk.nodeIds) {
        const n = cur.nodes[nodeId];
        if (!n) continue;
        const pal = getCanvasThemePalette(Boolean(cur.isDark));
        const nodeLum = parseHexLuminance(n.color);
        const tooDarkInDarkMode = Boolean(cur.isDark) && nodeLum !== null && nodeLum < 0.1;
        bctx.fillStyle = tooDarkInDarkMode ? 'rgba(148, 163, 184, 0.18)' : `${n.color}${pal.macroNodeFillAlpha}`;
        bctx.strokeStyle = tooDarkInDarkMode ? '#64748B' : n.color;
        bctx.lineWidth = 3;
        bctx.fillRect(n.x, n.y, n.width, n.height);
        bctx.strokeRect(n.x, n.y, n.width, n.height);
      }
    };

function traceAnnotationBgPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  shape: 'rect' | 'circle' | undefined,
  radius: number
): void {
  if (shape === 'circle') {
    ctx.beginPath();
    ctx.ellipse(x + w * 0.5, y + h * 0.5, Math.max(4, w * 0.5), Math.max(4, h * 0.5), 0, 0, Math.PI * 2);
    ctx.closePath();
    return;
  }
  drawRoundedRect(ctx, x, y, w, h, radius);
}

    const drawAnnotation = (bctx: CanvasRenderingContext2D, ann: CanvasAnnotation, isDark: boolean) => {
      const h = ann.height || Math.max(48, ann.fontSize * 2.5);
      const isCircle = ann.shape === 'circle';
      const fill = hexToRgba(ann.bgColor, ann.bgOpacity ?? 0.85);
      if (fill) {
        bctx.fillStyle = fill;
        traceAnnotationBgPath(bctx, ann.x, ann.y, ann.width, h, ann.shape, 8);
        bctx.fill();
      }

      if (ann.kind === 'image' && ann.imageUrl) {
        const img = getLoadedImage(ann.imageUrl);
        if (img) {
          // 严格按自然宽高比 contain 绘制，绝不拉伸变形！
          const pad = 8;
          const availW = Math.max(8, ann.width - pad * 2);
          const availH = Math.max(8, h - pad * 2);
          const scale = Math.min(availW / img.naturalWidth, availH / img.naturalHeight);
          const drawW = img.naturalWidth * scale;
          const drawH = img.naturalHeight * scale;
          const dx = ann.x + pad + (availW - drawW) * 0.5;
          const dy = ann.y + pad + (availH - drawH) * 0.5;
          bctx.drawImage(img, dx, dy, drawW, drawH);
        }
        return;
      }

      const pad = isCircle ? Math.max(12, Math.min(ann.width, h) * 0.14) : 10;
      bctx.fillStyle = adaptAnnotationTextColor(ann.color, ann.bgColor, ann.bgOpacity, isDark);
      bctx.font = `${ann.weight === 'bold' ? '700' : '400'} ${ann.fontSize}px "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
      const lines = wrapTextLines(bctx, formatTaskTextForCanvas(ann.text), Math.max(24, ann.width - pad * 2));
      const lineHeight = ann.fontSize * 1.38;
      bctx.save();
      if (isCircle) {
        bctx.textAlign = 'center';
        bctx.textBaseline = 'middle';
        const maxLines = Math.max(1, Math.floor(Math.max(ann.fontSize, h - pad * 2) / lineHeight));
        const shown = lines.slice(0, maxLines);
        const startY = ann.y + h * 0.5 - ((shown.length - 1) * lineHeight) * 0.5;
        for (let i = 0; i < shown.length; i++) {
          bctx.fillText(shown[i], ann.x + ann.width * 0.5, startY + i * lineHeight);
        }
      } else {
        bctx.textAlign = 'left';
        bctx.textBaseline = 'top';
        for (let i = 0; i < lines.length; i++) {
          const ly = ann.y + pad + i * lineHeight;
          if (ly + ann.fontSize > ann.y + h + 4) break;
          bctx.fillText(lines[i], ann.x + pad, ly);
        }
      }
      bctx.restore();
    };

    let idleHandle: number | null = null;
    const cancelIdlePrefetch = () => {
      if (idleHandle === null) return;
      if (typeof window !== 'undefined' && 'cancelIdleCallback' in window) {
        (window as Window & { cancelIdleCallback: (id: number) => void }).cancelIdleCallback(idleHandle);
      } else {
        globalThis.clearTimeout(idleHandle);
      }
      idleHandle = null;
    };

    const scheduleIdleTilePrefetch = (_worldBounds: { minX: number; minY: number; maxX: number; maxY: number }, scale: number) => {
      if (idleHandle !== null) return;
      const runPrefetch = () => {
        idleHandle = null;
        if (disposed) return;
        const cur = propsRef.current;
        if (cur.lod !== 'macro') return;
        const canvas = canvasRef.current;
        const parent = canvas?.parentElement;
        if (!parent || parent.clientWidth <= 0 || parent.clientHeight <= 0) return;
        const [tx, ty, zoom] = store.getState().transform;
        const cs = cur.chunkManager.chunkSize;
        const livePrefetchBounds = {
          minX: -tx / zoom - 64 - cs,
          minY: -ty / zoom - 64 - cs,
          maxX: (parent.clientWidth - tx) / zoom + 64 + cs,
          maxY: (parent.clientHeight - ty) / zoom + 64 + cs,
        };
        const ringChunks = cur.chunkManager.queryVisibleChunks(livePrefetchBounds);
        let bakedCount = 0;
        for (const chunk of ringChunks) {
          if (bakedCount >= 2) break;
          if (chunk.nodeIds.size === 0 && chunk.annotationIds.size === 0) continue;
          const cached = cur.tileCache.get(chunk, 'macro', scale);
          if (cached) continue;
          cur.tileCache.bake(chunk, cs, 'macro', scale, (bctx) => bakeMacroChunk(bctx, chunk, cur));
          cur.chunkManager.markClean(chunk.key);
          bakedCount += 1;
        }
      };
      if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
        idleHandle = (window as Window & { requestIdleCallback: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback(
          runPrefetch,
          { timeout: 120 }
        );
      } else {
        idleHandle = Number(globalThis.setTimeout(runPrefetch, 40));
      }
    };

    const draw = (force = false) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const parent = canvas.parentElement;
      if (!parent) return;

      const [tx, ty, zoom] = store.getState().transform;
      const p = propsRef.current;
      const isDark = Boolean(p.isDark);
      if (
        !force &&
        tx === lastTx &&
        ty === lastTy &&
        zoom === lastZoom &&
        p.renderVersion === lastVersion &&
        isDark === lastIsDark
      ) {
        return;
      }
      lastTx = tx;
      lastTy = ty;
      lastZoom = zoom;
      lastVersion = p.renderVersion;
      lastIsDark = isDark;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const width = parent.clientWidth;
      const height = parent.clientHeight;
      if (width <= 0 || height <= 0) return;

      const targetW = Math.round(width * dpr);
      const targetH = Math.round(height * dpr);
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const palette = getCanvasThemePalette(isDark);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = palette.canvasBg;
      ctx.fillRect(0, 0, width, height);

      ctx.save();
      ctx.translate(tx, ty);
      ctx.scale(zoom, zoom);

      const worldBounds = {
        minX: -tx / zoom - 64,
        minY: -ty / zoom - 64,
        maxX: (width - tx) / zoom + 64,
        maxY: (height - ty) / zoom + 64,
      };

      const cs = p.chunkManager.chunkSize;
      if (p.showChunkGrid) {
        const minCx = Math.floor(worldBounds.minX / cs);
        const maxCx = Math.floor(worldBounds.maxX / cs);
        const minCy = Math.floor(worldBounds.minY / cs);
        const maxCy = Math.floor(worldBounds.maxY / cs);

        ctx.strokeStyle = palette.gridStroke;
        ctx.lineWidth = Math.max(1 / zoom, 0.8);
        ctx.beginPath();
        for (let cx = minCx; cx <= maxCx + 1; cx++) {
          ctx.moveTo(cx * cs, minCy * cs);
          ctx.lineTo(cx * cs, (maxCy + 1) * cs);
        }
        for (let cy = minCy; cy <= maxCy + 1; cy++) {
          ctx.moveTo(minCx * cs, cy * cs);
          ctx.lineTo((maxCx + 1) * cs, cy * cs);
        }
        ctx.stroke();

        ctx.fillStyle = palette.gridCoordText;
        ctx.font = `500 ${Math.max(11, Math.min(24, 11 / zoom))}px ui-monospace, SFMono-Regular, monospace`;
        ctx.textBaseline = 'top';
        for (let cy = minCy; cy <= maxCy; cy++) {
          for (let cx = minCx; cx <= maxCx; cx++) {
            ctx.fillText(`(${cx}, ${cy})`, cx * cs + 8, cy * cs + 6);
          }
        }
      }

      const visibleChunks = p.chunkManager.queryVisibleChunks(worldBounds);
      // 瓦片分辨率乘以 dpr（解决 Retina/高分屏模糊）；近/中景的背景文本框与插图直接画在主 HiDPI 画布上，保证文字 100% 锐利！
      const tileScale = 0.35 * dpr;
      let bakesThisFrame = 0;
      let hasPendingBakes = false;
      const bakeStart = performance.now();

      if (p.lod === 'macro') {
        for (const chunk of visibleChunks) {
          if (chunk.nodeIds.size === 0 && chunk.annotationIds.size === 0) continue;

          let tile = p.tileCache.get(chunk, p.lod, tileScale);
          if (!tile) {
            const withinBudget =
              bakesThisFrame < MAX_BAKES_PER_FRAME &&
              (bakesThisFrame === 0 || performance.now() - bakeStart < MAX_BAKE_MS);

            if (withinBudget) {
              tile = p.tileCache.bake(chunk, cs, p.lod, tileScale, (bctx) => bakeMacroChunk(bctx, chunk, p));
              p.chunkManager.markClean(chunk.key);
              bakesThisFrame++;
            } else {
              tile = p.tileCache.getFallback(chunk);
              hasPendingBakes = true;
            }
          }

          if (tile) {
            ctx.drawImage(tile.canvas, chunk.bounds.minX, chunk.bounds.minY, cs, cs);
          }
        }
      } else if (!p.annotationEditMode) {
        // 近/中景下直接在主 HiDPI Canvas 矢量绘制可见背景文本框与插图，彻底告别低分瓦片发糊
        const drawnAnns = new Set<string>();
        for (const chunk of visibleChunks) {
          for (const annId of chunk.annotationIds) {
            if (drawnAnns.has(annId)) continue;
            drawnAnns.add(annId);
            const ann = p.annotations[annId];
            if (!ann) continue;
            drawAnnotation(ctx, ann, Boolean(p.isDark));
          }
        }
      }

      // 全景（macro）连线与箭头层 + 清晰大字层
      if (p.lod === 'macro') {
        // 3a) 在全景视图下绘制节点间连线与入箭头，保证鸟瞰拓扑不丢失
        const edgeLineW = Math.max(2, 1.8 / zoom);
        const arrowLen = Math.max(10, 9 / zoom);
        for (const edge of Object.values(p.edges)) {
          const src = p.nodes[edge.source];
          const tgt = p.nodes[edge.target];
          if (!src || !tgt) continue;
          const sx = src.x + src.width;
          const sy = resolveNodePortY(src, edge.sourceHandle, 'output');
          const tx2 = tgt.x;
          const ty2 = resolveNodePortY(tgt, edge.targetHandle, 'input');
          const stroke = edge.color || palette.defaultEdgeStroke;
          const segs = computeControlPointBezierSegments(sx, sy, tx2, ty2, edge.controlPoints);

          ctx.save();
          ctx.strokeStyle = stroke;
          ctx.fillStyle = stroke;
          ctx.lineWidth = edgeLineW;
          if (edge.dashed) ctx.setLineDash([8 / zoom, 6 / zoom]);
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          if (edge.pathType === 'straight') {
            for (const cp of edge.controlPoints || []) ctx.lineTo(cp.x, cp.y);
            ctx.lineTo(tx2, ty2);
          } else if (edge.pathType === 'step') {
            const midX = (sx + tx2) / 2;
            ctx.lineTo(midX, sy);
            ctx.lineTo(midX, ty2);
            ctx.lineTo(tx2, ty2);
          } else {
            for (const seg of segs) {
              ctx.bezierCurveTo(seg.cp1x, seg.cp1y, seg.cp2x, seg.cp2y, seg.x, seg.y);
            }
          }
          ctx.stroke();
          ctx.setLineDash([]);

          // 闭合入箭头：复用 evalCubicBezier(lastSeg, 0.92) 取末端切线方向，贴合控制点样条实际入角
          const lastSeg = segs[segs.length - 1];
          const { x: prevX, y: prevY } = evalCubicBezier(lastSeg, 0.92);
          const angle =
            tx2 === prevX && ty2 === prevY ? 0 : Math.atan2(ty2 - prevY, tx2 - prevX);
          ctx.beginPath();
          ctx.moveTo(tx2, ty2);
          ctx.lineTo(tx2 - arrowLen * Math.cos(angle - 0.42), ty2 - arrowLen * Math.sin(angle - 0.42));
          ctx.lineTo(tx2 - arrowLen * Math.cos(angle + 0.42), ty2 - arrowLen * Math.sin(angle + 0.42));
          ctx.closePath();
          ctx.fill();

          // 双向连线在起点补画反向入箭头（复用 evalCubicBezier）
          if (edge.bidirectional) {
            const { x: nextX, y: nextY } = evalCubicBezier(segs[0], 0.08);
            const startAngle =
              sx === nextX && sy === nextY ? Math.PI : Math.atan2(sy - nextY, sx - nextX);
            ctx.beginPath();
            ctx.moveTo(sx, sy);
            ctx.lineTo(sx - arrowLen * Math.cos(startAngle - 0.42), sy - arrowLen * Math.sin(startAngle - 0.42));
            ctx.lineTo(sx - arrowLen * Math.cos(startAngle + 0.42), sy - arrowLen * Math.sin(startAngle + 0.42));
            ctx.closePath();
            ctx.fill();
          }
          ctx.restore();
        }
        const seenNodes = new Set<string>();
        const seenAnns = new Set<string>();
        const targetNodeScreenPx = 13.5;
        const haloWidth = 3 / zoom;
        ctx.textBaseline = 'middle';
        ctx.lineJoin = 'round';

        for (const chunk of visibleChunks) {
          for (const nodeId of chunk.nodeIds) {
            if (seenNodes.has(nodeId)) continue;
            seenNodes.add(nodeId);
            const n = p.nodes[nodeId];
            if (!n) continue;
            if (n.width * zoom < 22 || n.height * zoom < 14) continue;

            const worldFontPx = Math.min(
              targetNodeScreenPx / zoom,
              Math.max(20, n.height * 0.62)
            );
            ctx.font = `700 ${worldFontPx}px "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
            const padX = Math.max(6, Math.min(14, n.width * 0.08));
            const label = truncateTextToWidth(ctx, n.title, n.width - padX * 2);
            if (!label) continue;

            const txPos = n.x + padX;
            const tyPos = n.y + n.height * 0.5;
            ctx.strokeStyle = palette.macroTitleHalo;
            ctx.lineWidth = haloWidth;
            ctx.strokeText(label, txPos, tyPos);
            ctx.fillStyle = palette.macroTitleFill;
            ctx.fillText(label, txPos, tyPos);
          }
        }

        const targetAnnScreenPx = 13.5;
        ctx.textBaseline = 'middle';
        for (const chunk of visibleChunks) {
          for (const annId of chunk.annotationIds) {
            if (seenAnns.has(annId)) continue;
            seenAnns.add(annId);
            const ann = p.annotations[annId];
            if (!ann || ann.kind === 'image') continue;

            const annWorldFontPx = Math.max(ann.fontSize, targetAnnScreenPx / zoom);
            ctx.font = `700 ${annWorldFontPx}px "Noto Sans SC", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
            const firstLine = formatTaskTextForCanvas(ann.text || '').split('\n')[0];
            const padX = 8 / zoom;
            const padY = 4 / zoom;
            const label = truncateTextToWidth(ctx, firstLine, Math.max(ann.width, cs - 24));
            if (!label) continue;

            const hasBg =
              Boolean(ann.bgColor) &&
              ann.bgColor !== 'transparent' &&
              (ann.bgOpacity ?? 0.85) >= 0.25;

            if (hasBg) {
              const isCircle = ann.shape === 'circle';
              const textW = ctx.measureText(label).width;
              const pillW = Math.max(ann.width, textW + padX * 2);
              const pillH = isCircle
                ? Math.max(ann.height || 48, pillW, annWorldFontPx + padY * 2)
                : Math.max(ann.height || 48, annWorldFontPx + padY * 2);
              const drawW = isCircle ? Math.max(ann.width, ann.height || 48, pillW) : pillW;
              ctx.save();
              ctx.fillStyle = isDark
                ? 'rgba(15, 23, 42, 0.92)'
                : (hexToRgba(ann.bgColor, ann.bgOpacity ?? 0.9) || '#E2E8F0');
              traceAnnotationBgPath(ctx, ann.x, ann.y, drawW, pillH, ann.shape, 6 / zoom);
              ctx.fill();
              if (isDark) {
                ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
                ctx.lineWidth = 1.2 / zoom;
                ctx.stroke();
              }
              ctx.fillStyle = isDark ? '#F1F5F9' : ann.color;
              if (isCircle) {
                ctx.textAlign = 'center';
                ctx.fillText(label, ann.x + drawW * 0.5, ann.y + pillH * 0.5);
              } else {
                ctx.fillText(label, ann.x + padX, ann.y + pillH * 0.5);
              }
              ctx.restore();
            } else {
              ctx.strokeStyle = palette.macroAnnHalo;
              ctx.lineWidth = 3 / zoom;
              ctx.strokeText(label, ann.x + 8, ann.y + (ann.height || annWorldFontPx) * 0.5);
              ctx.fillStyle = adaptAnnotationTextColor(ann.color, ann.bgColor, ann.bgOpacity, isDark);
              ctx.fillText(label, ann.x + 8, ann.y + (ann.height || annWorldFontPx) * 0.5);
            }
          }
        }
      }

      ctx.restore();

      if (!hasPendingBakes && p.lod === 'macro') scheduleIdleTilePrefetch(worldBounds, tileScale);
      if (hasPendingBakes && !pendingRaf) {
        pendingRaf = requestAnimationFrame(() => {
          pendingRaf = 0;
          draw(true);
        });
      }
    };

    drawRef.current = () => draw(true);

    const unsubscribe = store.subscribe(() => {
      draw(false);
    });

    const onResize = () => draw(true);
    window.addEventListener('resize', onResize);
    draw(true);

    return () => {
      disposed = true;
      unsubscribe();
      window.removeEventListener('resize', onResize);
      cancelIdlePrefetch();
      if (pendingRaf) cancelAnimationFrame(pendingRaf);
    };
  }, [store]);

  useEffect(() => {
    drawRef.current?.();
  }, [props.renderVersion, props.lod, props.showChunkGrid, props.annotationEditMode, props.annotations, props.edges, props.isDark]);

  return (
    <canvas
      ref={canvasRef}
      className="pointer-events-none absolute inset-0 h-full w-full"
      style={{ zIndex: 0 }}
    />
  );
}

export const ChunkUnderlayCanvas = memo(ChunkUnderlayCanvasInner);
