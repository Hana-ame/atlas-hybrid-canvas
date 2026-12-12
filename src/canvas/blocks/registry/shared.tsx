import type { ReactNode } from 'react';
import type { ContentLeafBlock, EffectiveBlueprintNode } from '../../../core/types';

export const VARIANT_CLASSES: Record<string, string> = {
  primary: 'bg-slate-900 text-white hover:bg-slate-700',
  secondary: 'bg-slate-100 text-slate-800 hover:bg-slate-200 border border-slate-200',
  success: 'bg-emerald-700 text-white hover:bg-emerald-800',
  danger: 'bg-rose-700 text-white hover:bg-rose-800',
};

export const IMMERSIVE_BLOCK_TYPES: ReadonlySet<string> = new Set(['pdf', 'image', 'video']);

export function parseVarBoolean(raw: unknown): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw !== 0;
  const s = String(raw ?? '').trim().toLowerCase();
  return s !== '' && s !== 'false' && s !== '0' && s !== 'null' && s !== 'undefined';
}

export interface ContentBlockRenderContext {
  entity: EffectiveBlueprintNode;
  idx: number;
  inRow: boolean;
  busyButtonKey: string | null;
  mediaActive: boolean;
  onRunScriptClick: (nodeId: string, buttonId: string) => void;
  onScriptInputChange: (nodeId: string, bindKey: string, value: string) => void;
  onSliderChange?: (nodeId: string, bindKey: string, value: number) => void;
  onSliderCommit?: (nodeId: string, bindKey: string, value: number) => void;
  onPad2DChange?: (nodeId: string, bindX: string, x: number, bindY: string, y: number) => void;
  onPad2DCommit?: (nodeId: string, bindX: string, x: number, bindY: string, y: number) => void;
  onImageButtonTrigger?: (
    nodeId: string,
    buttonId: string,
    bindKey: string,
    nextIsOn: boolean,
    toggle: boolean
  ) => void;
  onBatchUpdateVars?: (
    nodeId: string,
    patch: Record<string, unknown>,
    notifyDownstream?: boolean
  ) => void;
  onScriptInputSubmit: (nodeId: string, inputId: string, value: string) => void;
}

export type BlockRenderer<T extends ContentLeafBlock = ContentLeafBlock> = (
  block: T,
  ctx: ContentBlockRenderContext
) => ReactNode;

export const LazyFallback = (
  <div className="flex min-h-[64px] flex-1 items-center justify-center text-[11px] text-slate-400">
    加载控件中…
  </div>
);

