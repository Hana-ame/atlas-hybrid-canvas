import React from 'react';
import type { CordisContext } from '../core/cordis';
import { uid } from '../core/presets';
import type { CardRecord } from '../core/types';

export interface TemplateDrawerProps {
  open: boolean;
  cordis: CordisContext;
  customTemplates: CardRecord[];
  activeCard: CardRecord | null;
  onClose: () => void;
  onInsertCard: (card: CardRecord) => void;
  onSaveCurrentAsTemplate: () => void;
  onDeleteCustomTemplate: (id: string) => void;
}

/** 模板抽屉：直接消费 Cordis 注册预设 + 用户自定义保存的模板 */
export const TemplateDrawer: React.FC<TemplateDrawerProps> = ({
  open,
  cordis,
  customTemplates,
  activeCard,
  onClose,
  onInsertCard,
  onSaveCurrentAsTemplate,
  onDeleteCustomTemplate,
}) => {
  if (!open) return null;
  const presets = cordis.listCardPresets();

  return (
    <div className="fixed inset-y-0 left-0 z-40 flex w-80 flex-col border-r border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">模板抽屉</span>
        <button
          type="button"
          onClick={onClose}
          className="rounded px-1.5 py-0.5 text-xs text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          ×
        </button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-3.5 text-xs">
        {activeCard && (
          <button
            type="button"
            onClick={onSaveCurrentAsTemplate}
            className="w-full rounded-lg border border-dashed border-blue-400 bg-blue-50/60 px-3 py-2 font-medium text-blue-700 hover:bg-blue-50 dark:border-blue-500/50 dark:bg-blue-950/40 dark:text-blue-300"
          >
            ＋ 将当前卡「{activeCard.state.title}」存为模板
          </button>
        )}

        <div className="space-y-2">
          <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Cordis 内置模板 ({presets.length})
          </div>
          {presets.map((p) => (
            <div
              key={p.presetId}
              className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 dark:border-slate-800 dark:bg-slate-800/60"
            >
              <div className="min-w-0">
                <div className="truncate font-medium text-slate-800 dark:text-slate-100">
                  {p.title}
                </div>
                <div className="text-[10px] text-slate-500">{p.category}</div>
              </div>
              <button
                type="button"
                onClick={() => {
                  const card = p.createCard(uid('card'));
                  card.state.x = 120 + Math.round(Math.random() * 180);
                  card.state.y = 100 + Math.round(Math.random() * 140);
                  onInsertCard(card);
                }}
                className="shrink-0 rounded bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-700"
              >
                插入
              </button>
            </div>
          ))}
        </div>

        {customTemplates.length > 0 && (
          <div className="space-y-2 border-t border-slate-200 pt-3 dark:border-slate-800">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              自定义模板 ({customTemplates.length})
            </div>
            {customTemplates.map((tpl) => (
              <div
                key={tpl.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-800/40"
              >
                <span className="truncate font-medium text-slate-800 dark:text-slate-100">
                  {tpl.state.title}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      const clone: CardRecord = {
                        ...structuredClone(tpl),
                        id: uid('card'),
                        updatedAt: new Date().toISOString(),
                      };
                      clone.state.x += 40;
                      clone.state.y += 40;
                      onInsertCard(clone);
                    }}
                    className="rounded border border-slate-200 px-2 py-0.5 text-[11px] hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-700"
                  >
                    插入
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteCustomTemplate(tpl.id)}
                    className="px-1 text-slate-400 hover:text-rose-600"
                  >
                    ×
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
