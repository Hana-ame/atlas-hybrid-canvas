/**
 * @file AtlasMiniMapNode.tsx
 * @description 固定尺寸小地图（220×140）节点渲染器：
 * 根据节点在当前 MiniMap SVG viewBox 下的实际像素宽高，自动在放得下文字的方块内居中显示短标签，
 * 并用 clipPath 裁切防止文字溢出；小方块保持纯色，同时提供原生 `<title>` 悬停提示。
 */
import React, { useLayoutEffect, useRef, useState } from 'react';
import { useStore, type MiniMapNodeProps } from '@xyflow/react';

const MINIMAP_PX_W = 220;
const MINIMAP_PX_H = 140;

function pickContrastTextColor(hex?: string): string {
  if (!hex || !hex.startsWith('#')) return '#f8fafc';
  const clean = hex.slice(1);
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  if (full.length !== 6) return '#f8fafc';
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  if (!Number.isFinite(r + g + b)) return '#f8fafc';
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.6 ? '#0f172a' : '#f8fafc';
}

export function formatMiniMapLabel(
  title: string | undefined,
  category: string | undefined,
  screenW: number,
  screenH: number
): string | null {
  if (screenW < 14 || screenH < 9) return null;
  const cleanTitle = (title || '')
    .replace(/^[①②③④⑤⑥⑦⑧⑨⑩\s]+/, '')
    .replace(/^e\.g\.\s*/i, '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .trim();
  const cleanCat = (category || '').trim();

  if (screenW >= 34 && screenH >= 14 && cleanTitle) {
    return cleanTitle.length > 6 ? cleanTitle.slice(0, 6) : cleanTitle;
  }
  const short = cleanCat || cleanTitle;
  if (!short) return null;
  const maxChars = screenW >= 24 ? 4 : screenW >= 18 ? 3 : 2;
  return short.length > maxChars ? short.slice(0, maxChars) : short;
}

export const AtlasMiniMapNode: React.FC<MiniMapNodeProps> = ({
  id,
  x,
  y,
  width,
  height,
  borderRadius,
  className,
  color,
  shapeRendering,
  strokeColor,
  strokeWidth,
  style,
  selected,
  onClick,
}) => {
  const gRef = useRef<SVGGElement | null>(null);
  const [scale, setScale] = useState(0.08);

  const entity = useStore((s) => {
    const node = s.nodeLookup.get(id);
    if (!node || node.type !== 'widget') return null;
    return (node.data as { entity?: { title?: string; category?: string; color?: string } } | undefined)?.entity ?? null;
  });
  const viewportKey = useStore((s) => `${Math.round(s.transform[0] / 80)}:${Math.round(s.transform[1] / 80)}:${Math.round(s.transform[2] * 10)}`);

  useLayoutEffect(() => {
    const svg = gRef.current?.ownerSVGElement;
    if (!svg) return;
    const vb = svg.viewBox?.baseVal;
    const rect = svg.getBoundingClientRect();
    const pxW = rect.width > 0 ? rect.width : MINIMAP_PX_W;
    const pxH = rect.height > 0 ? rect.height : MINIMAP_PX_H;
    if (vb && vb.width > 0 && vb.height > 0) {
      const next = Math.min(pxW / vb.width, pxH / vb.height);
      if (Number.isFinite(next) && next > 0 && Math.abs(next - scale) > 0.002) {
        setScale(next);
      }
    }
  }, [x, y, width, height, viewportKey, scale]);

  const screenW = width * scale;
  const screenH = height * scale;
  const label = entity ? formatMiniMapLabel(entity.title, entity.category, screenW, screenH) : null;
  const fill = color || entity?.color || '#38bdf8';
  const textColor = pickContrastTextColor(fill);
  const clipId = `mm-clip-${id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

  // Convert desired screen font size (~8px..10px) into SVG viewBox coordinates
  const desiredPxFont = Math.min(10, Math.max(7, Math.min(screenH * 0.56, (screenW * 0.88) / Math.max(1.8, (label?.length || 1) * 0.95))));
  const svgFontSize = scale > 0 ? desiredPxFont / scale : height * 0.4;

  return (
    <g
      ref={gRef}
      className={className}
      onClick={onClick ? (ev) => onClick(ev, id) : undefined}
      style={{ cursor: onClick ? 'pointer' : undefined }}
    >
      {entity?.title && <title>{entity.title}</title>}
      {label && (
        <defs>
          <clipPath id={clipId}>
            <rect x={x + 1} y={y + 1} width={Math.max(0, width - 2)} height={Math.max(0, height - 2)} rx={borderRadius} ry={borderRadius} />
          </clipPath>
        </defs>
      )}
      <rect
        x={x}
        y={y}
        width={width}
        height={height}
        rx={borderRadius}
        ry={borderRadius}
        fill={fill}
        stroke={selected ? '#38bdf8' : strokeColor}
        strokeWidth={selected ? Math.max(strokeWidth ?? 1, 2 / Math.max(0.01, scale)) : strokeWidth}
        shapeRendering={shapeRendering}
        style={style}
      />
      {label && (
        <text
          x={x + width * 0.5}
          y={y + height * 0.5}
          textAnchor="middle"
          dominantBaseline="central"
          fill={textColor}
          fontSize={svgFontSize}
          fontWeight={700}
          clipPath={`url(#${clipId})`}
          style={{
            pointerEvents: 'none',
            userSelect: 'none',
            fontFamily: 'system-ui, -apple-system, "Noto Sans SC", sans-serif',
          }}
        >
          {label}
        </text>
      )}
    </g>
  );
};
