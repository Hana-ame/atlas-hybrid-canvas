import React, { useMemo, useState } from 'react';
import type { AssistantLogEntry } from '../core/assistant/types';
import {
  addBlockToContents,
  duplicateBlockInContents,
  findBlockPosition,
  moveBlockByDrop,
  removeBlockFromContents,
  toGrid,
  updateBlockInContents,
  type DropZone,
} from '../core/contentFlowOps';
import type { CordisContext } from '../core/cordis';
import { COLOR_PALETTE, uid } from '../core/presets';
import type { CardRecord, CardState, ContentBlock } from '../core/types';

export interface CardEditorProps {
  card: CardRecord;
  cordis: CordisContext;
  selectedBlockId: string | null;
  assistantLogs?: AssistantLogEntry[];
  onSelectBlock: (blockId: string | null) => void;
  onPatchState: (patch: Partial<CardState>) => void;
  onPatchVars: (patch: Record<string, unknown>, removeKeys?: string[]) => void;
  onResetCard?: () => void;
}

const CheckIcon: React.FC<{ color: string }> = ({ color }) => (
  <svg
    viewBox="0 0 12 12"
    className="h-3 w-3"
    fill="none"
    stroke={color}
    strokeWidth={2.2}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M2.5 6.2 4.8 8.5 9.5 3.6" />
  </svg>
);

/**
 * 独立极简 CardEditor（100% Cordis 驱动）：
 * - 所有积木的新建、摘要、属性表单均来自 Cordis 插件注册表
 * - 统一圆点内嵌勾选选色、芯片直接拖拽并同行/拆行、仅保留「复制」
 */
export const CardEditor: React.FC<CardEditorProps> = ({
  card,
  cordis,
  selectedBlockId,
  assistantLogs = [],
  onSelectBlock,
  onPatchState,
  onPatchVars,
  onResetCard,
}) => {
  const [tab, setTab] = useState<'components' | 'ports' | 'advanced'>('components');
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [dragSrcId, setDragSrcId] = useState<string | null>(null);
  const [dropHint, setDropHint] = useState<{ targetId: string; zone: DropZone } | null>(null);
  const [newVarKey, setNewVarKey] = useState('');
  const [newVarVal, setNewVarVal] = useState('');

  const { state, vars } = card;
  const grid = useMemo(() => toGrid(state.contents), [state.contents]);
  const totalBlocks = grid.reduce((sum, r) => sum + r.length, 0);
  const selectedFound = selectedBlockId
    ? findBlockPosition(state.contents, selectedBlockId)
    : null;
  const selectedBlock = selectedFound?.block ?? null;
  const registeredBlocks = cordis.listBlocks();

  const handleAddBlock = (blockType: string) => {
    const def = cordis.getBlock(blockType);
    if (!def) return;
    const blk = def.createDefault();
    onPatchState({ contents: addBlockToContents(state.contents, blk) });
    onSelectBlock(blk.id);
    setMoreMenuOpen(false);
  };

  const handleDeleteBlock = (blockId: string) => {
    const next = removeBlockFromContents(state.contents, blockId);
    onPatchState({ contents: next });
    if (selectedBlockId === blockId) {
      const flat = toGrid(next).flat();
      onSelectBlock(flat[0]?.id ?? null);
    }
  };

  const handleDuplicateSelected = () => {
    if (!selectedBlock) return;
    const { contents, newId } = duplicateBlockInContents(state.contents, selectedBlock.id);
    onPatchState({ contents });
    if (newId) onSelectBlock(newId);
  };

  const computeDropZone = (e: React.DragEvent<HTMLDivElement>): DropZone => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ry = (e.clientY - rect.top) / Math.max(1, rect.height);
    const rx = (e.clientX - rect.left) / Math.max(1, rect.width);
    if (ry < 0.28) return 'before';
    if (ry > 0.72) return 'after';
    return rx < 0.5 ? 'left' : 'right';
  };

  const renderChip = (b: ContentBlock) => {
    const def = cordis.getBlock(b.type);
    const label = def ? def.summarize(b) : b.type;
    const isSel = b.id === selectedBlockId;
    const isDropTarget = dropHint?.targetId === b.id;
    const dropRing =
      isDropTarget && dropHint.zone === 'before'
        ? 'border-t-2 border-t-blue-600'
        : isDropTarget && dropHint.zone === 'after'
          ? 'border-b-2 border-b-blue-600'
          : isDropTarget && dropHint.zone === 'left'
            ? 'border-l-4 border-l-blue-600'
            : isDropTarget && dropHint.zone === 'right'
              ? 'border-r-4 border-r-blue-600'
              : '';

    return (
      <div
        key={b.id}
        draggable
        onDragStart={(e) => {
          setDragSrcId(b.id);
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', b.id);
        }}
        onDragOver={(e) => {
          if (!dragSrcId || dragSrcId === b.id) return;
          e.preventDefault();
          setDropHint({ targetId: b.id, zone: computeDropZone(e) });
        }}
        onDragLeave={() => {
          if (dropHint?.targetId === b.id) setDropHint(null);
        }}
        onDrop={(e) => {
          e.preventDefault();
          const src = dragSrcId || e.dataTransfer.getData('text/plain');
          if (src && src !== b.id) {
            onPatchState({ contents: moveBlockByDrop(state.contents, src, b.id, computeDropZone(e)) });
            onSelectBlock(src);
          }
          setDragSrcId(null);
          setDropHint(null);
        }}
        onDragEnd={() => {
          setDragSrcId(null);
          setDropHint(null);
        }}
        onClick={() => onSelectBlock(b.id)}
        className={`flex cursor-grab items-center gap-1.5 rounded-md border px-2 py-1.5 transition-all active:cursor-grabbing ${
          isSel
            ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500'
            : 'border-slate-200 bg-white hover:border-slate-300'
        } ${dropRing}`}
      >
        <span className="select-none text-xs text-slate-300">⋮⋮</span>
        <span className="min-w-0 flex-1 truncate text-[11px] text-slate-800">{label}</span>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            handleDeleteBlock(b.id);
          }}
          className="shrink-0 rounded px-1 text-xs text-slate-400 hover:bg-rose-50 hover:text-rose-600"
        >
          ×
        </button>
      </div>
    );
  };

  const selectedDef = selectedBlock ? cordis.getBlock(selectedBlock.type) : undefined;

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      {/* 顶栏 */}
      <div className="space-y-2.5 border-b border-slate-100 p-3.5">
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={state.category || ''}
            placeholder="分类"
            onChange={(e) => onPatchState({ category: e.target.value })}
            className="w-20 shrink-0 rounded-md border border-slate-200 px-2 py-1 text-[11px] outline-none focus:border-blue-500"
          />
          <input
            type="text"
            value={state.title}
            placeholder="名称"
            onChange={(e) => onPatchState({ title: e.target.value })}
            className="min-w-0 flex-1 rounded-md border border-slate-200 px-2 py-1 text-xs font-medium outline-none focus:border-blue-500"
          />
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            {COLOR_PALETTE.map((hex) => (
              <button
                key={hex}
                type="button"
                onClick={() => onPatchState({ color: hex })}
                style={{ background: hex }}
                className="inline-flex h-5 w-5 items-center justify-center rounded-full ring-1 ring-inset ring-black/10 transition-transform hover:scale-105"
              >
                {state.color === hex && <CheckIcon color="#ffffff" />}
              </button>
            ))}
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={state.autoRecompute}
            onClick={() => onPatchState({ autoRecompute: !state.autoRecompute })}
            className="inline-flex items-center gap-1.5 text-[11px] text-slate-500"
          >
            <span>自动重算</span>
            <span
              className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                state.autoRecompute ? 'bg-blue-600' : 'bg-slate-300'
              }`}
            >
              <span
                className={`inline-block h-3 w-3 rounded-full bg-white shadow transition-transform ${
                  state.autoRecompute ? 'translate-x-3.5' : 'translate-x-0.5'
                }`}
              />
            </span>
          </button>
        </div>

        <div className="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-0.5 text-[11px] font-medium">
          <button
            type="button"
            onClick={() => setTab('components')}
            className={`rounded-md py-1 ${
              tab === 'components' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500'
            }`}
          >
            组件 ({totalBlocks})
          </button>
          <button
            type="button"
            onClick={() => setTab('ports')}
            className={`rounded-md py-1 ${
              tab === 'ports' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500'
            }`}
          >
            端口与变量
          </button>
          <button
            type="button"
            onClick={() => setTab('advanced')}
            className={`rounded-md py-1 ${
              tab === 'advanced' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500'
            }`}
          >
            高级
          </button>
        </div>
      </div>

      {/* 内容区 */}
      <div className="p-3.5 text-xs">
        {tab === 'components' && (
          <>
            <div className="relative mb-2 flex items-center justify-between gap-2">
              <div className="inline-flex overflow-hidden rounded-md border border-slate-200 text-[11px] font-medium text-slate-700">
                <button
                  type="button"
                  onClick={() => handleAddBlock('text')}
                  className="border-r border-slate-200 bg-white px-2 py-0.5 hover:bg-slate-50"
                >
                  ＋文字
                </button>
                <button
                  type="button"
                  onClick={() => handleAddBlock('button')}
                  className="border-r border-slate-200 bg-white px-2 py-0.5 hover:bg-slate-50"
                >
                  ＋按钮
                </button>
                <button
                  type="button"
                  onClick={() => handleAddBlock('input')}
                  className="border-r border-slate-200 bg-white px-2 py-0.5 hover:bg-slate-50"
                >
                  ＋输入
                </button>
                <button
                  type="button"
                  onClick={() => setMoreMenuOpen((v) => !v)}
                  className="bg-slate-50 px-2 py-0.5 hover:bg-slate-100"
                >
                  ＋
                </button>
              </div>

              {moreMenuOpen && (
                <div className="absolute left-0 top-7 z-20 flex flex-wrap gap-1 rounded-lg border border-slate-200 bg-white p-2 shadow-lg">
                  {registeredBlocks.map((def) => (
                    <button
                      key={def.blockType}
                      type="button"
                      onClick={() => handleAddBlock(def.blockType)}
                      className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] hover:border-blue-400 hover:bg-blue-50"
                    >
                      {def.displayName}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              {grid.map((row, idx) =>
                row.length === 1 ? (
                  renderChip(row[0])
                ) : (
                  <div
                    key={row.map((b) => b.id).join('-') || idx}
                    className="grid grid-cols-2 gap-1.5 rounded-lg border border-dashed border-slate-300 bg-slate-50/50 p-1.5"
                  >
                    {row.map((b) => renderChip(b))}
                  </div>
                )
              )}
            </div>

            {selectedBlock && (
              <div className="mt-2.5 space-y-2 rounded-lg border border-slate-200 bg-slate-50/60 p-2.5">
                <div className="flex items-center justify-end">
                  <button
                    type="button"
                    onClick={handleDuplicateSelected}
                    className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[10px] text-slate-600 hover:bg-slate-100"
                  >
                    复制
                  </button>
                </div>
                {selectedDef ? (
                  selectedDef.renderEditor(selectedBlock, {
                    card,
                    onPatch: (patch) =>
                      onPatchState({
                        contents: updateBlockInContents(state.contents, selectedBlock.id, patch),
                      }),
                  })
                ) : (
                  <div className="text-[11px] text-amber-700">
                    未注册 Cordis 编辑插件：{selectedBlock.type}
                  </div>
                )}
              </div>
            )}
          </>
        )}

        {tab === 'ports' && (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700">
                  入点 ({state.inputPorts.length})
                </span>
                <button
                  type="button"
                  onClick={() =>
                    onPatchState({
                      inputPorts: [...state.inputPorts, { id: uid('in'), label: '输入' }],
                    })
                  }
                  className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] hover:bg-slate-50"
                >
                  ＋
                </button>
              </div>
              {state.inputPorts.map((p) => (
                <div key={p.id} className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={p.label}
                    onChange={(e) =>
                      onPatchState({
                        inputPorts: state.inputPorts.map((x) =>
                          x.id === p.id ? { ...x, label: e.target.value } : x
                        ),
                      })
                    }
                    className="flex-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] outline-none focus:border-blue-500"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      onPatchState({
                        inputPorts: state.inputPorts.filter((x) => x.id !== p.id),
                      })
                    }
                    className="px-1.5 text-slate-400 hover:text-rose-600"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>

            <div className="space-y-1.5 border-t border-slate-100 pt-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700">
                  出点 ({state.outputPorts.length})
                </span>
                <button
                  type="button"
                  onClick={() =>
                    onPatchState({
                      outputPorts: [...state.outputPorts, { id: uid('out'), label: '输出' }],
                    })
                  }
                  className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] hover:bg-slate-50"
                >
                  ＋
                </button>
              </div>
              {state.outputPorts.map((p) => (
                <div key={p.id} className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={p.label}
                    onChange={(e) =>
                      onPatchState({
                        outputPorts: state.outputPorts.map((x) =>
                          x.id === p.id ? { ...x, label: e.target.value } : x
                        ),
                      })
                    }
                    className="flex-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] outline-none focus:border-blue-500"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      onPatchState({
                        outputPorts: state.outputPorts.filter((x) => x.id !== p.id),
                      })
                    }
                    className="px-1.5 text-slate-400 hover:text-rose-600"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>

            <div className="space-y-1.5 border-t border-slate-100 pt-2.5">
              <div className="text-xs font-semibold text-slate-700">vars</div>
              {Object.entries(vars).map(([k, v]) => (
                <div
                  key={k}
                  className="flex items-center justify-between rounded bg-slate-100 px-2 py-1 font-mono text-[11px]"
                >
                  <span className="truncate">
                    {k} = {typeof v === 'object' ? JSON.stringify(v) : String(v)}
                  </span>
                  <button
                    type="button"
                    onClick={() => onPatchVars({}, [k])}
                    className="text-slate-400 hover:text-rose-600"
                  >
                    ×
                  </button>
                </div>
              ))}
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={newVarKey}
                  placeholder="key"
                  onChange={(e) => setNewVarKey(e.target.value)}
                  className="w-24 rounded border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] outline-none"
                />
                <input
                  type="text"
                  value={newVarVal}
                  placeholder="value"
                  onChange={(e) => setNewVarVal(e.target.value)}
                  className="flex-1 rounded border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    const key = newVarKey.trim();
                    if (!key) return;
                    let parsed: unknown = newVarVal;
                    try {
                      parsed = JSON.parse(newVarVal);
                    } catch {
                      // 保留字符串
                    }
                    onPatchVars({ [key]: parsed });
                    setNewVarKey('');
                    setNewVarVal('');
                  }}
                  className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] hover:bg-slate-50"
                >
                  添加
                </button>
              </div>
            </div>
          </div>
        )}

        {tab === 'advanced' && (
          <div className="space-y-3">
            <textarea
              rows={4}
              value={state.script || ''}
              spellCheck={false}
              placeholder="节点级脚本"
              onChange={(e) => onPatchState({ script: e.target.value })}
              className="w-full resize-y rounded-md border border-slate-200 bg-slate-900 px-2.5 py-2 font-mono text-[11px] text-emerald-300 outline-none"
            />
            <div className="max-h-44 space-y-1 overflow-y-auto rounded-md border border-slate-200 bg-slate-950 p-2 font-mono text-[10px] text-slate-300">
              {assistantLogs.length === 0 ? (
                <div className="text-slate-500">assistant 转发日志为空</div>
              ) : (
                assistantLogs.slice(0, 12).map((entry) => (
                  <div key={entry.request.id} className="flex items-center justify-between gap-2">
                    <span className="truncate">
                      [{entry.request.target}] {entry.request.action}
                    </span>
                    <span
                      className={
                        entry.status === 'ok'
                          ? 'text-emerald-400'
                          : entry.status === 'error'
                            ? 'text-rose-400'
                            : 'text-amber-300'
                      }
                    >
                      {entry.status === 'pending'
                        ? '...'
                        : entry.feedback?.ok
                          ? `${entry.feedback.durationMs}ms`
                          : entry.feedback?.error || 'err'}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      {/* 底栏 */}
      <div className="flex items-center gap-1.5 border-t border-slate-100 px-3.5 py-2.5 text-[11px]">
        {onResetCard && (
          <button
            type="button"
            onClick={onResetCard}
            className="rounded border border-slate-200 bg-white px-2.5 py-1 text-slate-700 hover:bg-slate-50"
          >
            重置
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            const payload = JSON.stringify({ id: card.id, state, vars }, null, 2);
            navigator.clipboard?.writeText(payload).catch(() => {});
          }}
          className="ml-auto rounded border border-slate-200 bg-white px-2.5 py-1 text-slate-600 hover:bg-slate-50"
        >
          复制 JSON
        </button>
      </div>
    </div>
  );
};
