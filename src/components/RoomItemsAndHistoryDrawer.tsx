import React from 'react';
import { toGrid } from '../core/contentFlowOps';
import type { CordisContext } from '../core/cordis';
import type { RoomHistoryItem } from '../core/sync/roomClient';
import type { CardRecord } from '../core/types';

export interface RoomItemsAndHistoryDrawerProps {
  mode: 'items' | 'history' | null;
  cards: Record<string, CardRecord>;
  cordis: CordisContext;
  activeCardId: string | null;
  history: RoomHistoryItem[];
  onClose: () => void;
  onSelectBlock: (cardId: string, blockId: string) => void;
  onRollback: (rev: number, cardId?: string) => void;
}

/** 组件按条目显示视图 + 房间历史版本与单节点回滚抽屉 */
export const RoomItemsAndHistoryDrawer: React.FC<RoomItemsAndHistoryDrawerProps> = ({
  mode,
  cards,
  cordis,
  activeCardId,
  history,
  onClose,
  onSelectBlock,
  onRollback,
}) => {
  if (!mode) return null;

  return (
    <div className="fixed inset-y-0 right-0 z-40 flex w-96 flex-col border-l border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
          {mode === 'items' ? '组件条目清单（按房间卡片）' : '历史版本与回滚（room_history）'}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="rounded px-1.5 py-0.5 text-xs text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          ×
        </button>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-3.5 text-xs">
        {mode === 'items' &&
          Object.values(cards).map((card) => {
            const blocks = toGrid(card.state.contents).flat();
            return (
              <div
                key={card.id}
                className="rounded-lg border border-slate-200 bg-slate-50/60 p-2.5 dark:border-slate-800 dark:bg-slate-800/50"
              >
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
                    <span
                      className="h-2.5 w-2.5 rounded-full"
                      style={{ background: card.state.color }}
                    />
                    {card.state.title}
                  </span>
                  <span className="font-mono text-[10px] text-slate-400">
                    {blocks.length} 条目 · {Object.keys(card.vars).length} vars
                  </span>
                </div>
                <div className="space-y-1">
                  {blocks.map((b, idx) => {
                    const def = cordis.getBlock(b.type);
                    return (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => onSelectBlock(card.id, b.id)}
                        className="flex w-full items-center justify-between gap-2 rounded border border-slate-200/80 bg-white px-2 py-1 text-left text-[11px] hover:border-blue-400 dark:border-slate-700 dark:bg-slate-900"
                      >
                        <span className="truncate text-slate-800 dark:text-slate-200">
                          {idx + 1}. {def ? def.summarize(b) : b.type}
                        </span>
                        <span className="shrink-0 font-mono text-[10px] text-slate-400">
                          {b.type}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}

        {mode === 'history' && (
          <div className="space-y-2">
            {history.length === 0 ? (
              <div className="py-8 text-center text-[11px] text-slate-400">暂无历史快照</div>
            ) : (
              history.map((item) => (
                <div
                  key={item.rev}
                  className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 dark:border-slate-800 dark:bg-slate-800/50"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold text-slate-800 dark:text-slate-100">
                      rev #{item.rev} · {item.action}
                    </span>
                    <span className="text-[10px] text-slate-400">
                      {item.createdAt.slice(11, 19)}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-300">
                    {item.summary}
                  </div>
                  <div className="flex items-center gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() => onRollback(item.rev)}
                      className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      回滚整房
                    </button>
                    {activeCardId && (
                      <button
                        type="button"
                        onClick={() => onRollback(item.rev, activeCardId)}
                        className="rounded border border-blue-300 bg-blue-50 px-2 py-0.5 text-[10px] text-blue-700 hover:bg-blue-100 dark:border-blue-500/40 dark:bg-blue-950/50 dark:text-blue-300"
                      >
                        仅回滚当前卡
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
};
