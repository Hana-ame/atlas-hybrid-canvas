/**
 * @file ScriptButtons.tsx
 * @description 统一的脚本运行按钮组件：只展示按钮，点击后经画布执行链路调用 `/fn` 运行。
 * 检查器的动作按钮与通用 JS 请求共用此组件，界面不暴露源码、日志或内部概念。
 */
import type { WidgetButtonSpec } from '../core/types';

export interface ScriptButtonItem {
  id: string;
  label: string;
  variant?: WidgetButtonSpec['variant'];
  busy?: boolean;
  disabled?: boolean;
}

export interface ScriptButtonsProps {
  buttons: ScriptButtonItem[];
  onRun: (buttonId: string) => void;
  emptyText?: string;
  className?: string;
}

const VARIANT_CLASS: Record<string, string> = {
  primary: 'bg-blue-600 text-white hover:bg-blue-700',
  success: 'bg-emerald-600 text-white hover:bg-emerald-700',
  danger: 'bg-rose-600 text-white hover:bg-rose-700',
  secondary: 'bg-slate-100 text-slate-700 hover:bg-slate-200',
};

export function ScriptButtons({ buttons, onRun, emptyText = '暂无可用脚本', className = '' }: ScriptButtonsProps) {
  if (buttons.length === 0) {
    return <div className={`rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 text-[11px] text-slate-400 ${className}`}>{emptyText}</div>;
  }
  return (
    <div className={`flex flex-wrap items-center gap-1.5 ${className}`} role="group" aria-label="脚本运行">
      {buttons.map((btn) => (
        <button
          key={btn.id}
          type="button"
          disabled={btn.disabled || btn.busy}
          aria-busy={btn.busy || undefined}
          onClick={() => onRun(btn.id)}
          className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors disabled:opacity-50 ${
            VARIANT_CLASS[btn.variant ?? 'primary'] ?? VARIANT_CLASS.primary
          }`}
        >
          {btn.busy ? `${btn.label}…` : btn.label}
        </button>
      ))}
    </div>
  );
}