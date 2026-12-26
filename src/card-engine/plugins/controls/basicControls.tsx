import React, { useLayoutEffect, useRef } from 'react';
import { Globe, Loader2, Play } from 'lucide-react';
import type { ContentLeafBlock } from '../../../core/types';
import { parseTaskLine, toggleTaskLine } from '../../../core/taskList';
import { resolveNodeContents, replaceFlowBlockById } from '../../../core/nodeContents';
import { formatTextBlock } from '../../../core/textBlockBinding';
import { VARIANT_CLASSES, resolveNodeActions, type BlockRenderer } from '../../blocks/blockContext';

type InputLeafBlock = Extract<ContentLeafBlock, { type: 'input' | 'textarea' }>;

interface AutoGrowTextareaProps {
  block: InputLeafBlock;
  value: string;
  inRow: boolean;
  onChange: (next: string) => void;
  onBlurCommit: (val: string) => void;
  onSubmit: () => void;
}

const AutoGrowTextarea: React.FC<AutoGrowTextareaProps> = ({
  block,
  value,
  inRow,
  onChange,
  onBlurCommit,
  onSubmit,
}) => {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const dirtyRef = useRef(false);
  const autoGrow = block.autoGrow !== false;
  const rows = Math.max(1, Math.min(30, Number(block.rows) || 2));
  const maxHeight =
    block.maxHeight !== undefined && Number.isFinite(Number(block.maxHeight)) && Number(block.maxHeight) > 0
      ? Number(block.maxHeight)
      : undefined;
  const fixedHeight =
    !autoGrow && block.height !== undefined && Number.isFinite(Number(block.height)) && Number(block.height) > 0
      ? Number(block.height)
      : undefined;
  const fontSize =
    block.fontSize !== undefined && Number.isFinite(Number(block.fontSize)) && Number(block.fontSize) > 0
      ? Number(block.fontSize)
      : 12;
  const maxLength =
    block.maxLength !== undefined && Number.isFinite(Number(block.maxLength)) && Number(block.maxLength) > 0
      ? Math.floor(Number(block.maxLength))
      : undefined;
  const submitOnCtrlEnter = block.submitOnCtrlEnter !== false;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !autoGrow) return;
    el.style.height = 'auto';
    const nextH = maxHeight ? Math.min(maxHeight, el.scrollHeight) : el.scrollHeight;
    el.style.height = `${Math.max(36, nextH)}px`;
  }, [value, autoGrow, rows, fontSize, maxHeight, block.width]);

  const resizeClass =
    block.resize === 'both'
      ? 'resize'
      : block.resize === 'vertical'
        ? 'resize-y'
        : 'resize-none';

  return (
    <textarea
      ref={ref}
      value={value}
      rows={rows}
      disabled={Boolean(block.disabled)}
      readOnly={Boolean(block.readOnly)}
      maxLength={maxLength}
      placeholder={block.placeholder || '输入内容…'}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onChange={(e) => {
        dirtyRef.current = true;
        onChange(e.target.value);
      }}
      onBlur={(e) => {
        if (dirtyRef.current) {
          dirtyRef.current = false;
          onBlurCommit(e.target.value);
        }
      }}
      onKeyDown={(e) => {
        if (submitOnCtrlEnter && e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
          e.preventDefault();
          dirtyRef.current = false;
          onSubmit();
        }
      }}
      style={{
        fontSize,
        ...(block.width ? { width: block.width } : {}),
        ...(fixedHeight ? { height: fixedHeight } : {}),
        ...(maxHeight ? { maxHeight } : {}),
        ...(block.textColor ? { color: block.textColor } : {}),
        ...(block.bgColor ? { backgroundColor: block.bgColor } : {}),
        ...(block.borderColor ? { borderColor: block.borderColor } : {}),
      }}
      className={`nodrag nopan nowheel rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 leading-relaxed text-slate-900 dark:text-slate-100 outline-none focus:border-blue-500 disabled:opacity-50 ${
        block.mono ? 'font-mono' : ''
      } ${resizeClass} ${inRow && !block.width ? 'min-w-0 flex-1' : block.width ? '' : 'w-full'}`}
    />
  );
};

interface SingleLineInputProps {
  block: InputLeafBlock;
  value: string;
  inRow: boolean;
  onChange: (next: string) => void;
  onBlurCommit: (val: string) => void;
  onSubmit: () => void;
}

const SingleLineInput: React.FC<SingleLineInputProps> = ({
  block,
  value,
  inRow,
  onChange,
  onBlurCommit,
  onSubmit,
}) => {
  const dirtyRef = useRef(false);
  const fontSize =
    block.fontSize !== undefined && Number.isFinite(Number(block.fontSize)) && Number(block.fontSize) > 0
      ? Number(block.fontSize)
      : undefined;
  const maxLength =
    block.maxLength !== undefined && Number.isFinite(Number(block.maxLength)) && Number(block.maxLength) > 0
      ? Math.floor(Number(block.maxLength))
      : undefined;
  return (
    <input
      type="text"
      value={value}
      disabled={Boolean(block.disabled)}
      readOnly={Boolean(block.readOnly)}
      maxLength={maxLength}
      placeholder={block.placeholder || '输入文字，失焦或回车触发…'}
      onMouseDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onChange={(e) => {
        dirtyRef.current = true;
        onChange(e.target.value);
      }}
      onBlur={(e) => {
        if (dirtyRef.current) {
          dirtyRef.current = false;
          onBlurCommit(e.target.value);
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault();
          dirtyRef.current = false;
          onSubmit();
        }
      }}
      style={{
        ...(fontSize ? { fontSize } : {}),
        ...(block.width ? { width: block.width } : {}),
        ...(block.textColor ? { color: block.textColor } : {}),
        ...(block.bgColor ? { backgroundColor: block.bgColor } : {}),
        ...(block.borderColor ? { borderColor: block.borderColor } : {}),
      }}
      className={`nodrag nopan nowheel rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 outline-none focus:border-blue-500 disabled:opacity-50 ${
        block.mono ? 'font-mono' : ''
      } ${inRow && !block.width ? 'min-w-0 flex-1' : block.width ? '' : 'w-full'}`}
    />
  );
};

const renderInputBlock: BlockRenderer<InputLeafBlock> = (block, ctx) => {
  const { entity, idx, inRow } = ctx;
  const actions = resolveNodeActions(ctx);
  const bindKey = block.bind || block.id;
  const val = entity.effectiveVars?.[bindKey] !== undefined ? String(entity.effectiveVars[bindKey]) : '';
  const isMultiline = block.type === 'textarea' || Boolean(block.multiline);
  if (isMultiline) {
    return (
      <AutoGrowTextarea
        key={`inp-${block.id}-${idx}`}
        block={block}
        value={val}
        inRow={inRow}
        onChange={(next) => actions.setVarsLive(entity.id, { [bindKey]: next })}
        onBlurCommit={(next) => actions.commitVars(entity.id, { [bindKey]: next }, { propagation: 'render' })}
        onSubmit={() => actions.submitInput(entity.id, block.id, val)}
      />
    );
  }
  return (
    <SingleLineInput
      key={`inp-${block.id}-${idx}`}
      block={block}
      value={val}
      inRow={inRow}
      onChange={(next) => actions.setVarsLive(entity.id, { [bindKey]: next })}
      onBlurCommit={(next) => actions.commitVars(entity.id, { [bindKey]: next }, { propagation: 'render' })}
      onSubmit={() => actions.submitInput(entity.id, block.id, val)}
    />
  );
};

export const BASIC_BLOCK_RENDERERS: {
  [K in 'text' | 'button' | 'input' | 'textarea']: BlockRenderer<Extract<ContentLeafBlock, { type: K }>>;
} = {
  text: (block, ctx) => {
    const { entity, idx, inRow } = ctx;
    const actions = resolveNodeActions(ctx);
    const isBox = Boolean(block.box);
    const isMono = Boolean(block.mono) || isBox;
    const baseTextColor = !block.color ? 'text-slate-700 dark:text-slate-200' : '';
    const boxCls = isBox
      ? 'nodrag nopan nowheel cursor-text select-text rounded-md border border-slate-200 dark:border-slate-700/80 bg-slate-50/90 dark:bg-slate-950/90 px-2.5 py-1.5 overflow-x-auto whitespace-pre'
      : 'select-none whitespace-pre-wrap break-words';
    const displayText = formatTextBlock(block, entity.effectiveVars);
    const taskLines = displayText.split('\n').map((line) => parseTaskLine(line));
    const hasTasks = taskLines.some(Boolean);
    const canToggleTasks =
      hasTasks &&
      Boolean(block.id) &&
      !block.bind &&
      !String(block.text ?? '').includes('{{');
    const handleToggleTask = (lineIndex: number) => {
      if (!canToggleTasks || !block.id) return;
      const items = resolveNodeContents(entity);
      const next = replaceFlowBlockById(items, block.id, (cur) => {
        if (cur.type !== 'text') return cur;
        return { ...cur, text: toggleTaskLine(displayText, lineIndex) };
      });
      if (next !== items) actions.patchContents(entity.id, next);
    };
    const textStyle = {
      textAlign: block.align ?? 'left' as const,
      ...(block.color ? { color: block.color } : {}),
      fontSize: block.fontSize ?? (isBox ? 10.5 : 12),
      fontWeight: block.bold ? 700 : 400,
      lineHeight: isBox ? 1.55 : 1.45,
    };
    return (
      <div
        key={`txt-${idx}`}
        onMouseDown={isBox ? (e) => e.stopPropagation() : undefined}
        onPointerDown={isBox ? (e) => e.stopPropagation() : undefined}
        className={`${boxCls} ${isMono ? 'font-mono' : ''} ${baseTextColor} ${inRow ? 'min-w-0 flex-1' : 'w-full'}`}
        style={textStyle}
      >
        {hasTasks ? (
          <div className="flex flex-col gap-0.5">
            {displayText.split('\n').map((line, lineIdx) => {
              const task = taskLines[lineIdx];
              if (!task) {
                return (
                  <div key={`line-${lineIdx}`} className="min-h-[1.25em] whitespace-pre-wrap break-words">
                    {line || '\u00A0'}
                  </div>
                );
              }
              const rowInteractive = canToggleTasks;
              return (
                <div
                  key={`line-${lineIdx}`}
                  role={rowInteractive ? 'checkbox' : undefined}
                  aria-checked={rowInteractive ? task.checked : undefined}
                  tabIndex={rowInteractive ? 0 : undefined}
                  onMouseDown={(e) => e.stopPropagation()}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleToggleTask(lineIdx);
                  }}
                  onKeyDown={(e) => {
                    if (!rowInteractive) return;
                    if (e.key === ' ' || e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      handleToggleTask(lineIdx);
                    }
                  }}
                  className={`nodrag nopan flex items-start gap-2 rounded px-1 py-0.5 transition-colors ${
                    rowInteractive ? 'cursor-pointer hover:bg-slate-100/90 dark:hover:bg-slate-800/70' : ''
                  }`}
                  style={{ paddingLeft: task.indent.length * 6 + 4 }}
                >
                  <span
                    aria-hidden="true"
                    className={`mt-[2px] inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                      task.checked
                        ? 'border-blue-600 bg-blue-600 text-white'
                        : 'border-slate-400 bg-white text-transparent hover:border-blue-500'
                    }`}
                  >
                    <svg viewBox="0 0 12 12" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="2.2 6.2 4.8 8.8 9.8 3.2" />
                    </svg>
                  </span>
                  <span className={`min-w-0 flex-1 whitespace-pre-wrap break-words ${task.checked ? 'text-slate-400 line-through' : ''}`}>
                    {task.label || '\u00A0'}
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          displayText
        )}
      </div>
    );
  },

  button: (block, ctx) => {
    const { entity, idx, inRow, busyButtonKey } = ctx;
    const actions = resolveNodeActions(ctx);
    const isBusy =
      busyButtonKey === `${entity.id}:script:${block.id}` ||
      busyButtonKey === `${entity.id}:${block.id}`;
    const cls = VARIANT_CLASSES[block.variant ?? 'primary'] ?? VARIANT_CLASSES.primary;
    return (
      <button
        key={`btn-${block.id}-${idx}`}
        type="button"
        disabled={Boolean(block.disabled) || isBusy}
        onMouseDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          actions.triggerClick(entity.id, block.id);
        }}
        style={block.width ? { width: block.width } : undefined}
        className={`nodrag nopan inline-flex items-center justify-center gap-1 rounded px-2 py-1.5 text-xs font-medium transition disabled:opacity-50 ${
          inRow && !block.width ? 'min-w-0 flex-1' : ''
        } ${cls}`}
      >
        {isBusy ? (
          <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
        ) : block.icon === 'globe' ? (
          <Globe className="h-3 w-3 shrink-0" />
        ) : (
          <Play className="h-3 w-3 shrink-0" />
        )}
        <span className="truncate">{block.label}</span>
      </button>
    );
  },

  input: renderInputBlock,
  textarea: renderInputBlock,
};
