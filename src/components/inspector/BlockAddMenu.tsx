import { useEffect, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import {
  BLOCK_CATEGORY_LABELS,
  type BlockEditorCategory,
  type ContentBlockEditorMeta,
} from '../../core/editor/blockEditorMeta';
import { listRegisteredBlockEditorMetas } from '../../canvas/contentBlockRegistry';

interface BlockAddMenuProps {
  onAddBlock: (meta: ContentBlockEditorMeta) => void;
}

const QUICK_TYPES = ['text', 'button', 'input'] as const;
const CATEGORY_ORDER: readonly BlockEditorCategory[] = ['basic', 'interactive', 'media', 'integration', 'custom'];

export function BlockAddMenu({ onAddBlock }: BlockAddMenuProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const allMetas = listRegisteredBlockEditorMetas();
  const quickMetas = QUICK_TYPES.map((t) => allMetas.find((m) => m.type === t)).filter(
    (m): m is ContentBlockEditorMeta => Boolean(m)
  );
  const grouped = CATEGORY_ORDER.map((cat) => ({
    category: cat,
    label: BLOCK_CATEGORY_LABELS[cat],
    items: allMetas.filter((m) => m.category === cat),
  })).filter((g) => g.items.length > 0);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [menuOpen]);

  return (
    <div ref={wrapRef} className="relative inline-block">
      <div className="inline-flex overflow-hidden rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 shadow-2xs">
        {quickMetas.map((meta) => (
          <button
            key={meta.type}
            type="button"
            onClick={() => onAddBlock(meta)}
            className="border-r border-slate-200 px-2.5 py-1 transition-colors hover:bg-slate-50"
          >
            +{meta.label}
          </button>
        ))}
        <button
          type="button"
          aria-expanded={menuOpen}
          aria-label="添加更多组件类型"
          onClick={() => setMenuOpen((v) => !v)}
          className="inline-flex items-center justify-center px-2.5 py-1 text-slate-600 transition-colors hover:bg-slate-50"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>

      {menuOpen && (
        <div className="absolute left-0 z-30 mt-1.5 w-64 rounded-xl border border-slate-200 bg-white p-2.5 shadow-lg">
          <div className="space-y-2">
            {grouped.map((group) => (
              <div key={group.category}>
                <div className="mb-1 text-[10px] font-medium text-slate-400">{group.label}</div>
                <div className="flex flex-wrap gap-1">
                  {group.items.map((meta) => (
                    <button
                      key={meta.type}
                      type="button"
                      onClick={() => {
                        onAddBlock(meta);
                        setMenuOpen(false);
                      }}
                      className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-700 hover:border-blue-400 hover:bg-blue-50 hover:text-blue-700"
                    >
                      {meta.label}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
