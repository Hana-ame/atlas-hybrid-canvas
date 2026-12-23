import React from 'react';
import type { AssistantRequestInput } from '../core/assistant/types';
import { toGrid } from '../core/contentFlowOps';
import type { CordisContext } from '../core/cordis';
import type { CardRecord, ContentBlock } from '../core/types';

export interface CardPreviewProps {
  card: CardRecord;
  cordis: CordisContext;
  selectedBlockId?: string | null;
  showPortDots?: boolean;
  onSelectBlock?: (blockId: string) => void;
  onVarChange?: (key: string, value: unknown) => void;
  onDispatch?: (req: AssistantRequestInput) => void;
}

/**
 * 独立 Card 预览组件（零 @xyflow/react 依赖）：
 * - 所有积木渲染 100% 通过 Cordis 插件注册表解析，零硬编码 if/else
 * - 直接消费单份 card.state + card.vars，动作统一交给 onDispatch（core/assistant）
 */
export const CardPreview: React.FC<CardPreviewProps> = ({
  card,
  cordis,
  selectedBlockId,
  showPortDots = false,
  onSelectBlock,
  onVarChange,
  onDispatch,
}) => {
  const { state } = card;
  const grid = toGrid(state.contents);

  const renderBlock = (b: ContentBlock) => {
    const def = cordis.getBlock(b.type);
    if (!def) {
      return (
        <div
          key={b.id}
          onClick={() => onSelectBlock?.(b.id)}
          className="rounded-md border border-dashed border-amber-300 bg-amber-50 px-2 py-1 text-[11px] text-amber-700"
        >
          未注册 Cordis 插件：{b.type}
        </div>
      );
    }

    return (
      <React.Fragment key={b.id}>
        {def.renderPreview(b, {
          card,
          isSelected: selectedBlockId === b.id,
          onSelect: () => onSelectBlock?.(b.id),
          onVarChange: (k, v) => onVarChange?.(k, v),
          onDispatch: (req) => onDispatch?.(req),
        })}
      </React.Fragment>
    );
  };

  return (
    <div className="relative rounded-xl border border-slate-200 bg-white shadow-md transition-shadow hover:shadow-lg">
      {showPortDots &&
        state.inputPorts.map((p, i) => (
          <span
            key={p.id}
            title={p.label}
            style={{ top: `${Math.round(((i + 1) / (state.inputPorts.length + 1)) * 100)}%` }}
            className="absolute -left-1.5 h-3 w-3 -translate-y-1/2 rounded-full border-2 border-white bg-slate-400 shadow-xs"
          />
        ))}
      {showPortDots &&
        state.outputPorts.map((p, i) => (
          <span
            key={p.id}
            title={p.label}
            style={{ top: `${Math.round(((i + 1) / (state.outputPorts.length + 1)) * 100)}%` }}
            className="absolute -right-1.5 h-3 w-3 -translate-y-1/2 rounded-full border-2 border-white bg-slate-400 shadow-xs"
          />
        ))}

      <div
        className="flex items-center justify-between gap-2 rounded-t-xl px-3.5 py-2.5 text-white"
        style={{ background: state.color || '#1D4ED8' }}
      >
        <div className="flex min-w-0 items-center gap-2">
          {state.category && (
            <span className="shrink-0 rounded bg-white/20 px-1.5 py-0.5 text-[10px] font-medium">
              {state.category}
            </span>
          )}
          <span className="truncate text-xs font-semibold">{state.title || '未命名节点'}</span>
        </div>
        <span
          title={state.autoRecompute ? '自动重算已开' : '手动触发'}
          className={`h-2 w-2 shrink-0 rounded-full ${
            state.autoRecompute ? 'bg-emerald-300' : 'bg-white/40'
          }`}
        />
      </div>

      <div className="space-y-2.5 p-3.5">
        {grid.length === 0 ? (
          <div className="py-3 text-center text-[11px] text-slate-400">暂无组件</div>
        ) : (
          grid.map((row, rIdx) =>
            row.length === 1 ? (
              <div key={row[0].id || rIdx}>{renderBlock(row[0])}</div>
            ) : (
              <div key={row.map((x) => x.id).join('-')} className="flex items-stretch gap-2">
                {row.map((b) => (
                  <div key={b.id} className="min-w-0 flex-1">
                    {renderBlock(b)}
                  </div>
                ))}
              </div>
            )
          )
        )}
      </div>
    </div>
  );
};
