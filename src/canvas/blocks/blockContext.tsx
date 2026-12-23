import type { ReactNode } from 'react';
import type { AnyContentBlock, EffectiveBlueprintNode } from '../../core/types';
import { getActiveCanvasNodeActions, type CanvasNodeActions } from '../../core/runtime/canvasNodeActions';

export const VARIANT_CLASSES: Record<string, string> = {
  primary: 'bg-slate-900 text-white hover:bg-slate-700',
  secondary: 'bg-slate-100 text-slate-800 hover:bg-slate-200 border border-slate-200',
  success: 'bg-emerald-700 text-white hover:bg-emerald-800',
  danger: 'bg-rose-700 text-white hover:bg-rose-800',
};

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
  /** 统一画布节点交互动作服务（省略时自动兜底读取 Cordis 绑定的 `canvas.nodeActions`） */
  actions?: CanvasNodeActions;
}

/** 统一解析节点交互动作：优先使用 `ctx.actions`，缺失时自动兜底读取 Cordis 活跃动作服务。 */
export function resolveNodeActions(ctx: ContentBlockRenderContext): CanvasNodeActions {
  return ctx.actions ?? getActiveCanvasNodeActions();
}

export type BlockRenderer<T extends AnyContentBlock = AnyContentBlock> = (
  block: T,
  ctx: ContentBlockRenderContext
) => ReactNode;

export const LazyFallback = (
  <div className="flex min-h-[64px] flex-1 items-center justify-center text-[11px] text-slate-400">
    加载控件中…
  </div>
);
