import { useState } from 'react';
import type { BlockFieldSpec } from '../../core/editor/blockEditorMeta';
import type { FlowPath } from '../../core/editor/contentFlowOps';
import { DEFAULT_INPUT_PORTS } from '../../core/graph/edgePrimitives';
import type { NodePortSpec } from '../../core/types';
import { FN_BUILTIN_PRESETS } from '../../core/runtime/fnBuiltins';
import { getRegisteredBlockEditorMeta } from '../contentBlockRegistry';

const BUTTON_VARIANTS = [
  { value: 'primary', swatch: '#0f172a', isLight: false, label: '深色' },
  { value: 'secondary', swatch: '#f1f5f9', isLight: true, label: '浅灰' },
  { value: 'success', swatch: '#047857', isLight: false, label: '绿色' },
  { value: 'danger', swatch: '#be123c', isLight: false, label: '红色' },
] as const;

interface BlockPropertyEditorProps {
  block: Record<string, unknown>;
  path: FlowPath;
  rowLength: number;
  canMergeUp: boolean;
  isLegacyBody: boolean;
  suggestedName?: string;
  inputPorts?: NodePortSpec[];
  onPatchBlock: (patch: Record<string, unknown>, debounceHistory?: boolean) => void;
  onDuplicate?: () => void;
  onSplitRow?: () => void;
  onMergeUp?: () => void;
  onRemove?: () => void;
}

export function BlockPropertyEditor({
  block,
  isLegacyBody,
  suggestedName,
  inputPorts,
  onPatchBlock,
  onDuplicate,
}: BlockPropertyEditorProps) {
  const [fnOpen, setFnOpen] = useState(false);
  const type = String(block.type ?? '');
  const meta = getRegisteredBlockEditorMeta(type);
  const fields: readonly BlockFieldSpec[] = meta?.fields ?? [
    { key: 'text', label: '正文内容', control: 'textarea', rows: 4, placeholder: '输入正文内容' },
  ];

  const inputCls =
    'w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none placeholder:text-slate-400 focus:border-blue-500';

  const renderGenericField = (field: BlockFieldSpec) => {
    const rawVal = block[field.key];
    if (field.control === 'boolean') {
      return (
        <label key={field.key} className="flex items-center justify-between gap-2 py-0.5 text-xs text-slate-600">
          <span>{field.label}</span>
          <input
            type="checkbox"
            checked={Boolean(rawVal)}
            onChange={(e) => onPatchBlock({ [field.key]: e.target.checked })}
            className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
          />
        </label>
      );
    }
    if (field.control === 'select') {
      const currentVal = String(rawVal ?? field.options?.[0]?.value ?? '');
      const opts = field.options ?? [];
      return (
        <div
          key={field.key}
          role="group"
          aria-label={field.label}
          className="inline-flex w-full overflow-hidden rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs"
        >
          {opts.map((opt) => {
            const active = currentVal === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                onClick={() => onPatchBlock({ [field.key]: opt.value })}
                className={`flex-1 rounded-md px-2.5 py-1 font-medium transition-all ${
                  active
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      );
    }
    if (field.control === 'number') {
      return (
        <input
          key={field.key}
          type="number"
          step={field.step ?? 'any'}
          value={rawVal === undefined || rawVal === null ? '' : String(rawVal)}
          min={field.min}
          max={field.max}
          placeholder={field.placeholder || field.label}
          onChange={(e) => {
            const v = e.target.value.trim();
            onPatchBlock({ [field.key]: v === '' ? undefined : Number(v) }, true);
          }}
          className={inputCls}
        />
      );
    }
    if (field.control === 'textarea' || field.control === 'code') {
      return (
        <textarea
          key={field.key}
          rows={field.rows ?? 3}
          value={String(rawVal ?? '')}
          placeholder={field.placeholder || field.label}
          spellCheck={field.control !== 'code'}
          onChange={(e) => onPatchBlock({ [field.key]: e.target.value }, true)}
          className={`w-full resize-y rounded-lg border border-slate-200 px-2.5 py-2 text-xs leading-relaxed outline-none placeholder:text-slate-400 focus:border-blue-500 ${
            field.control === 'code' ? 'bg-slate-50 font-mono text-[11px] text-slate-800' : 'bg-white text-slate-800'
          }`}
        />
      );
    }
    return (
      <input
        key={field.key}
        type="text"
        value={String(rawVal ?? '')}
        placeholder={field.placeholder || field.label}
        onChange={(e) => onPatchBlock({ [field.key]: e.target.value }, true)}
        className={inputCls}
      />
    );
  };

  const renderSliderBody = () => (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <input
          type="text"
          value={String(block.label ?? '')}
          placeholder="显示名称"
          onChange={(e) => onPatchBlock({ label: e.target.value }, true)}
          className={inputCls}
        />
        <input
          type="text"
          value={String(block.bind ?? '')}
          placeholder="变量名"
          onChange={(e) => onPatchBlock({ bind: e.target.value }, true)}
          className={`${inputCls} font-mono`}
        />
      </div>
      <div className="grid grid-cols-4 gap-1.5">
        <input
          type="number"
          step="any"
          value={block.min === undefined || block.min === null ? '' : String(block.min)}
          placeholder="最小"
          onChange={(e) => onPatchBlock({ min: e.target.value === '' ? undefined : Number(e.target.value) }, true)}
          className={inputCls}
        />
        <input
          type="number"
          step="any"
          value={block.max === undefined || block.max === null ? '' : String(block.max)}
          placeholder="最大"
          onChange={(e) => onPatchBlock({ max: e.target.value === '' ? undefined : Number(e.target.value) }, true)}
          className={inputCls}
        />
        <input
          type="number"
          step="any"
          value={block.step === undefined || block.step === null ? '' : String(block.step)}
          placeholder="步长"
          onChange={(e) => onPatchBlock({ step: e.target.value === '' ? undefined : Number(e.target.value) }, true)}
          className={inputCls}
        />
        <input
          type="text"
          value={String(block.unit ?? '')}
          placeholder="单位"
          onChange={(e) => onPatchBlock({ unit: e.target.value }, true)}
          className={inputCls}
        />
      </div>
    </div>
  );

  const renderButtonBody = () => {
    const fnPath = typeof block.fnPath === 'string' ? block.fnPath : '';
    const q = fnPath.trim().toLowerCase();
    const matches = FN_BUILTIN_PRESETS.filter(
      (p) => !q || p.path.toLowerCase().includes(q) || p.label.toLowerCase().includes(q)
    );

    return (
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={String(block.label ?? '')}
            placeholder="按钮名称"
            onChange={(e) => onPatchBlock({ label: e.target.value }, true)}
            className={`${inputCls} min-w-0 flex-1`}
          />
          <div role="group" aria-label="按钮颜色" className="flex shrink-0 items-center gap-1.5">
            {BUTTON_VARIANTS.map((opt) => {
              const active = String(block.variant ?? 'primary') === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  title={opt.label}
                  aria-label={opt.label}
                  aria-pressed={active}
                  onClick={() => onPatchBlock({ variant: opt.value })}
                  className="flex h-5 w-5 items-center justify-center rounded-full border border-black/10 transition-transform hover:scale-110"
                  style={{ backgroundColor: opt.swatch }}
                >
                  {active && (
                    <svg
                      viewBox="0 0 12 12"
                      className="h-3 w-3"
                      fill="none"
                      stroke={opt.isLight ? '#334155' : '#ffffff'}
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M2.5 6.2 4.8 8.5 9.5 3.6" />
                    </svg>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div className="relative">
          <input
            type="text"
            value={fnPath}
            placeholder="/fn/...（输入自动补全）"
            autoComplete="off"
            onFocus={() => setFnOpen(true)}
            onBlur={() => setTimeout(() => setFnOpen(false), 120)}
            onChange={(e) => {
              onPatchBlock({ fnPath: e.target.value || undefined }, true);
              setFnOpen(true);
            }}
            className={`${inputCls} font-mono text-[11px]`}
          />
          {fnOpen && matches.length > 0 && (
            <div className="absolute right-0 left-0 z-30 mt-1 max-h-40 overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
              {matches.map((p) => (
                <button
                  key={p.path}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onPatchBlock({ fnPath: p.path });
                    setFnOpen(false);
                  }}
                  className="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left hover:bg-blue-50"
                >
                  <span className="truncate font-mono text-[11px] text-slate-800">{p.path}</span>
                  <span className="shrink-0 text-[10px] text-slate-400">{p.label}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <textarea
          rows={3}
          value={String(block.code ?? '')}
          spellCheck={false}
          placeholder="可选自定义代码"
          onChange={(e) => onPatchBlock({ code: e.target.value }, true)}
          className="w-full resize-y rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-slate-800 outline-none placeholder:text-slate-400 focus:border-blue-500"
        />
      </div>
    );
  };

  const blockNameValue = typeof block.name === 'string' ? block.name : '';

  return (
    <div className="mt-3 rounded-xl border border-slate-200 bg-white p-3.5 space-y-2.5">
      {/* 组件变量名（映射至节点变量，更改变量可控制该组件全部参数） */}
      <div className="flex items-center gap-1.5">
        <span className="shrink-0 rounded bg-slate-100 px-1.5 py-1 font-mono text-[10px] font-medium text-slate-500">
          变量名
        </span>
        <input
          type="text"
          value={blockNameValue}
          placeholder={suggestedName ? `${suggestedName}（组件变量名）` : '变量名 / 组件名'}
          onChange={(e) => onPatchBlock({ name: e.target.value.trim() }, true)}
          className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] text-slate-800 outline-none placeholder:text-slate-400 focus:border-blue-500"
        />
        {!isLegacyBody && type !== 'text' && type !== 'button' && onDuplicate && (
          <button
            type="button"
            onClick={onDuplicate}
            className="shrink-0 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-50"
          >
            复制
          </button>
        )}
      </div>

      {!isLegacyBody && type === 'button' && (
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          {type === 'button' ? (
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              {(() => {
                const autoOn = Boolean(block.autoRunOnChange);
                const resolvedPorts = inputPorts !== undefined ? inputPorts : DEFAULT_INPUT_PORTS;
                const selectedPorts = Array.isArray(block.autoRunPorts)
                  ? (block.autoRunPorts as string[])
                  : [];
                const togglePort = (portId: string) => {
                  const next = selectedPorts.includes(portId)
                    ? selectedPorts.filter((id) => id !== portId)
                    : [...selectedPorts, portId];
                  onPatchBlock({ autoRunPorts: next });
                };
                return (
                  <>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autoOn}
                      onClick={() => {
                        const nextOn = !autoOn;
                        const defaultPorts =
                          nextOn && selectedPorts.length === 0 && resolvedPorts.length > 0
                            ? [resolvedPorts[0].id]
                            : selectedPorts;
                        onPatchBlock({ autoRunOnChange: nextOn, autoRunPorts: defaultPorts });
                      }}
                      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                        autoOn
                          ? 'border-blue-500 bg-blue-50 text-blue-700 dark:border-blue-500/70 dark:bg-blue-950/60 dark:text-blue-300'
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                      }`}
                    >
                      <span
                        className={`inline-flex h-3.5 w-6 items-center rounded-full p-0.5 transition-colors ${
                          autoOn ? 'bg-blue-600' : 'bg-slate-300 dark:bg-slate-700'
                        }`}
                      >
                        <span
                          className={`h-2.5 w-2.5 rounded-full bg-white transition-transform ${
                            autoOn ? 'translate-x-2.5' : 'translate-x-0'
                          }`}
                        />
                      </span>
                      <span>自动运行 onchange</span>
                    </button>

                    {autoOn && resolvedPorts.length === 0 && (
                      <span className="text-[10px] text-slate-400">暂无入点</span>
                    )}
                    {autoOn &&
                      resolvedPorts.map((port, idx) => {
                        const active = selectedPorts.includes(port.id);
                        const portLabel = port.label?.trim() || `输入${idx + 1}`;
                        return (
                          <button
                            key={port.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() => togglePort(port.id)}
                            className={`rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                              active
                                ? 'border-blue-500 bg-blue-600 text-white'
                                : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                            }`}
                          >
                            {portLabel}
                          </button>
                        );
                      })}
                  </>
                );
              })()}
            </div>
          ) : (
            <span />
          )}

          {onDuplicate && (
            <button
              type="button"
              onClick={onDuplicate}
              className="shrink-0 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-50"
            >
              复制
            </button>
          )}
        </div>
      )}

      {type === 'slider' ? (
        renderSliderBody()
      ) : type === 'button' ? (
        renderButtonBody()
      ) : (
        <div className="space-y-2">{fields.map(renderGenericField)}</div>
      )}
    </div>
  );
}
