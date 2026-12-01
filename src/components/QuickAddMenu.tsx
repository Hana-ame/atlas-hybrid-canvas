import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Sparkles } from 'lucide-react';
import type { BlueprintTemplate } from '../core/types';

export interface QuickAddMenuProps {
  open: boolean;
  screenX: number;
  screenY: number;
  templates: BlueprintTemplate[];
  onSelect: (tpl: BlueprintTemplate) => void;
  onClose: () => void;
}

export const QuickAddMenu: React.FC<QuickAddMenuProps> = ({
  open,
  screenX,
  screenY,
  templates,
  onSelect,
  onClose,
}) => {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return templates.slice(0, 12);
    return templates
      .filter(
        (t) =>
          t.name.toLowerCase().includes(q) ||
          (t.description || '').toLowerCase().includes(q) ||
          (t.nodePreset?.category || t.group || '').toLowerCase().includes(q)
      )
      .slice(0, 12);
  }, [query, templates]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!open) return null;

  const left = Math.min(screenX, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 300);
  const top = Math.min(screenY, (typeof window !== 'undefined' ? window.innerHeight : 800) - 340);

  return (
    <div
      className="fixed inset-0 z-50"
      onMouseDown={onClose}
      onContextMenu={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div
        style={{ left: Math.max(12, left), top: Math.max(12, top) }}
        className="absolute w-72 overflow-hidden rounded-xl border border-slate-200 dark:border-white/10 bg-white/95 dark:bg-[#13161E]/95 shadow-2xl backdrop-blur-md"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-slate-200/80 dark:border-white/10 px-3 py-2">
          <Search className="h-3.5 w-3.5 text-slate-400" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIndex((i) => Math.min(filtered.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIndex((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter' && filtered[activeIndex]) {
                e.preventDefault();
                onSelect(filtered[activeIndex]);
                onClose();
              }
            }}
            placeholder="快速添加 Atlas 零件 / 模板…"
            className="w-full bg-transparent text-xs text-slate-900 dark:text-slate-100 placeholder-slate-400 outline-none"
          />
        </div>
        <div className="max-h-64 overflow-y-auto py-1">
          {filtered.length === 0 ? (
            <div className="px-3 py-4 text-center text-xs text-slate-400">未找到匹配的控件模板</div>
          ) : (
            filtered.map((tpl, idx) => (
              <button
                key={tpl.id}
                type="button"
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => {
                  onSelect(tpl);
                  onClose();
                }}
                className={`flex w-full items-start gap-2.5 px-3 py-2 text-left transition-colors ${
                  idx === activeIndex
                    ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                    : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/5'
                }`}
              >
                <span
                  className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: tpl.color || '#38bdf8' }}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-1 text-xs font-semibold">
                    <span className="truncate">{tpl.name}</span>
                    {(tpl.nodePreset?.category || tpl.group) && (
                      <span className="shrink-0 rounded bg-slate-100 dark:bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-slate-500 dark:text-slate-400">
                        {tpl.nodePreset?.category || tpl.group}
                      </span>
                    )}
                  </div>
                  {tpl.description && (
                    <div className="mt-0.5 line-clamp-1 text-[11px] text-slate-500 dark:text-slate-400">
                      {tpl.description}
                    </div>
                  )}
                </div>
              </button>
            ))
          )}
        </div>
        <div className="flex items-center justify-between border-t border-slate-200/80 dark:border-white/10 bg-slate-50/70 dark:bg-white/[0.02] px-3 py-1.5 text-[10px] text-slate-400">
          <span className="inline-flex items-center gap-1">
            <Sparkles className="h-3 w-3" /> ↑↓ 选择 · Enter 插入
          </span>
          <span>Esc 关闭</span>
        </div>
      </div>
    </div>
  );
};
