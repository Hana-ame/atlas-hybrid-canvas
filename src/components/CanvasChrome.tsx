import React from 'react';
import { useStore } from '@xyflow/react';
import { CanvasFloatingToolbar } from './CanvasFloatingToolbar';
import type { LODLevel } from '../core/types';

export function toFiniteNum(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export const LOD_LABELS: Record<LODLevel, string> = {
  micro: '近景精编',
  meso: '中景浏览',
  macro: '全景瓦片',
};

export function ZoomBadge({ lod }: { lod: LODLevel }) {
  const zoomPct = useStore((s) => Math.round(s.transform[2] * 100));
  return (
    <span className="ml-1 font-mono text-xs font-bold text-slate-800">
      <span className={lod === 'macro' ? 'text-teal-700' : 'text-blue-700'}>
        {LOD_LABELS[lod]}
      </span>{' '}
      ({zoomPct}%)
    </span>
  );
}

export function ConnectedFloatingToolbar(props: Omit<React.ComponentProps<typeof CanvasFloatingToolbar>, 'zoom'>) {
  const zoom = useStore((s) => s.transform[2]);
  return <CanvasFloatingToolbar {...props} zoom={zoom} />;
}
