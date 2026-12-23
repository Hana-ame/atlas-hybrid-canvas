import type { ButtonVariant } from './types';

export const COLOR_PALETTE = [
  '#1D4ED8', '#0F766E', '#059669', '#B45309',
  '#7C3AED', '#BE123C', '#0369A1', '#334155',
] as const;

export const BUTTON_VARIANTS: Array<{
  value: ButtonVariant;
  swatch: string;
  isLight?: boolean;
  cls: string;
}> = [
  { value: 'primary', swatch: '#0f172a', cls: 'bg-slate-900 text-white hover:bg-slate-800' },
  { value: 'secondary', swatch: '#f1f5f9', isLight: true, cls: 'bg-slate-100 text-slate-800 border border-slate-300 hover:bg-slate-200' },
  { value: 'success', swatch: '#047857', cls: 'bg-emerald-700 text-white hover:bg-emerald-800' },
  { value: 'danger', swatch: '#be123c', cls: 'bg-rose-700 text-white hover:bg-rose-800' },
];

export const FN_CATALOG = [
  '/fn/canvas/approval-gate',
  '/fn/canvas/form-trigger',
  '/fn/canvas/metric-eval',
  '/fn/canvas/json-transform',
  '/fn/canvas/task-dedupe',
  '/fn/setup/check-pi-env',
  '/fn/atlas-canvas/smoke',
  '/fn/atlas-test/probe',
] as const;

export function uid(prefix = 'id'): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
}
