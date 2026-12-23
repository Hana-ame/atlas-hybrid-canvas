/**
 * @file src/components/CanvasProjectionViews.tsx
 * @description v159 多视图投影层（画布 / 审批看板 / 参数大纲表格）。
 * 与空间画布共享同一份 `effectiveNodes` 真相源，零数据拷贝；
 * 支持关键词/计算模式/归属分区联合筛选、与 `canvasStore.selectedNodeId` 双向高亮同步、一键切计算模式与端口冻结。
 */

import { useMemo, useState } from 'react';
import { Columns3, Filter, LayoutGrid, Lock, Search, Table2, Unlock } from 'lucide-react';
import type { BlueprintNode, CanvasAnnotation, NodeComputeMode, WorkspaceProjectionView } from '../core/types';
import { resolveNodeComputeMode } from '../core/graph/reactiveGraph';
import { canvasStoreActions as storeAct, useCanvasStore } from '../store/canvasStore';

export interface CanvasProjectionViewsProps {
  nodes: Record<string, BlueprintNode>;
  annotations: Record<string, CanvasAnnotation>;
  onFocusNode: (nodeId: string) => void;
  onPatchNode: (nodeId: string, patch: Partial<BlueprintNode>) => void;
  onToggleDataLock: (nodeId: string) => void;
}

interface KanbanColumnDef {
  id: string;
  label: string;
  accentClass: string;
  match: (status: string) => boolean;
}

const KANBAN_COLUMNS: KanbanColumnDef[] = [
  {
    id: 'idle',
    label: '待处理 / 常规',
    accentClass: 'border-slate-400/50 text-slate-700 dark:text-slate-200',
    match: (s) => !s || s === 'IDLE' || s === 'PENDING',
  },
  {
    id: 'running',
    label: '执行中',
    accentClass: 'border-blue-500/60 text-blue-700 dark:text-blue-300',
    match: (s) => s === 'RUNNING' || s === 'RETRYING',
  },
  {
    id: 'human',
    label: '待人工审批',
    accentClass: 'border-amber-500/70 text-amber-700 dark:text-amber-300',
    match: (s) => s === 'WAITING_HUMAN',
  },
  {
    id: 'done',
    label: '已完成',
    accentClass: 'border-emerald-500/60 text-emerald-700 dark:text-emerald-300',
    match: (s) => s === 'SUCCEEDED',
  },
  {
    id: 'failed',
    label: '失败 / 已取消',
    accentClass: 'border-rose-500/60 text-rose-700 dark:text-rose-300',
    match: (s) => s === 'FAILED' || s === 'CANCELLED',
  },
];

const VIEW_TABS: Array<{ id: WorkspaceProjectionView; label: string; Icon: typeof LayoutGrid }> = [
  { id: 'canvas', label: '空间画布', Icon: LayoutGrid },
  { id: 'kanban', label: '审批看板', Icon: Columns3 },
  { id: 'table', label: '参数大纲', Icon: Table2 },
];

type ModeFilter = 'all' | 'reactive' | 'task' | 'stale';

export function CanvasProjectionViews({
  nodes,
  annotations,
  onFocusNode,
  onPatchNode,
  onToggleDataLock,
}: CanvasProjectionViewsProps) {
  const workspaceView = useCanvasStore((s) => s.workspaceView);
  const selectedNodeId = useCanvasStore((s) => s.selectedNodeId);

  const [query, setQuery] = useState('');
  const [modeFilter, setModeFilter] = useState<ModeFilter>('all');
  const [zoneFilter, setZoneFilter] = useState<string>('all');

  const zoneTitleMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const ann of Object.values(annotations)) {
      if (ann) map[ann.id] = ann.text?.trim() || ann.id;
    }
    return map;
  }, [annotations]);

  const zoneOptions = useMemo(() => Object.entries(zoneTitleMap), [zoneTitleMap]);

  const allNodesSorted = useMemo(
    () => Object.values(nodes).sort((a, b) => (a.title || a.id).localeCompare(b.title || b.id)),
    [nodes]
  );

  const filteredNodes = useMemo(() => {
    const kw = query.trim().toLowerCase();
    return allNodesSorted.filter((node) => {
      if (kw) {
        const hay = `${node.title || ''} ${node.id} ${node.body || ''} ${node.category || ''}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      const mode = resolveNodeComputeMode(node);
      if (modeFilter === 'reactive' && mode !== 'reactive') return false;
      if (modeFilter === 'task' && mode !== 'task') return false;
      if (modeFilter === 'stale' && !node.stale) return false;
      if (zoneFilter !== 'all') {
        if (zoneFilter === '__unbound__') {
          if (node.parentZoneId) return false;
        } else if (node.parentZoneId !== zoneFilter) {
          return false;
        }
      }
      return true;
    });
  }, [allNodesSorted, query, modeFilter, zoneFilter]);

  const handleToggleComputeMode = (node: BlueprintNode) => {
    const cur = resolveNodeComputeMode(node);
    const next: NodeComputeMode = cur === 'reactive' && !node.dataLocked ? 'task' : 'reactive';
    onPatchNode(
      node.id,
      next === 'reactive'
        ? { computeMode: 'reactive', dataLocked: false, stale: false }
        : { computeMode: 'task', dataLocked: true }
    );
  };

  const handleSelectNode = (nodeId: string) => {
    storeAct.setSelectedNodeId(nodeId);
  };

  const handleJumpToCanvas = (nodeId: string) => {
    storeAct.setSelectedNodeId(nodeId);
    storeAct.setWorkspaceView('canvas');
    onFocusNode(nodeId);
  };

  const filterBar = (
    <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200/80 bg-white/90 px-3 py-2 shadow-xs dark:border-slate-800 dark:bg-slate-900/85">
      <div className="relative min-w-[200px] flex-1">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="筛选卡片标题、ID 或正文..."
          className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1 pl-8 pr-2.5 text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
        />
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <Filter className="h-3.5 w-3.5 shrink-0 text-slate-400" />
        <div role="group" aria-label="按是否自动重算筛选" className="inline-flex flex-wrap items-center gap-1">
          {([
            { value: 'all', label: '全部' },
            { value: 'reactive', label: '自动重算' },
            { value: 'task', label: '手动运行' },
            { value: 'stale', label: '已过期' },
          ] as Array<{ value: ModeFilter; label: string }>).map((opt) => {
            const active = modeFilter === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                onClick={() => setModeFilter(opt.value)}
                className={`rounded-lg border px-2 py-1 font-medium transition-colors ${
                  active
                    ? 'border-indigo-500 bg-indigo-600 text-white shadow-sm'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
        <div role="group" aria-label="按所属分区筛选" className="inline-flex flex-wrap items-center gap-1">
          {[
            { value: 'all', label: '全部分区' },
            { value: '__unbound__', label: '未指定分区' },
            ...zoneOptions.map(([id, label]) => ({ value: id, label: `分区: ${label}` })),
          ].map((opt) => {
            const active = zoneFilter === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                onClick={() => setZoneFilter(opt.value)}
                className={`rounded-lg border px-2 py-1 font-medium transition-colors ${
                  active
                    ? 'border-indigo-500 bg-indigo-600 text-white shadow-sm'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>
      <span className="text-[11px] text-slate-500 dark:text-slate-400">
        命中 {filteredNodes.length} / {allNodesSorted.length}
      </span>
    </div>
  );

  return (
    <>
      {/* 底部居中多视图切换胶囊 */}
      <div
        className="pointer-events-auto fixed bottom-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-full border border-slate-200/80 bg-white/90 p-1 shadow-lg backdrop-blur-md dark:border-slate-700/80 dark:bg-slate-900/90"
        role="tablist"
        aria-label="工作区多视图切换"
      >
        {VIEW_TABS.map(({ id, label, Icon }) => {
          const active = workspaceView === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => storeAct.setWorkspaceView(id)}
              className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition ${
                active
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{label}</span>
            </button>
          );
        })}
      </div>

      {/* 审批看板视图 */}
      {workspaceView === 'kanban' && (
        <div className="absolute inset-0 z-20 overflow-auto bg-slate-50/95 px-6 pb-20 pt-16 backdrop-blur-sm dark:bg-slate-950/95">
          <div className="mx-auto max-w-[1440px]">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">工作流审批看板</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  与空间画布双向同步选中态，点击卡片选中高亮，点击标题定位画布
                </p>
              </div>
            </div>
            {filterBar}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3 lg:grid-cols-5">
              {KANBAN_COLUMNS.map((col) => {
                const items = filteredNodes.filter((n) => col.match(String(n.workflow?.status || 'IDLE')));
                return (
                  <div
                    key={col.id}
                    className="flex min-h-[320px] flex-col rounded-xl border border-slate-200/80 bg-white/80 p-3 shadow-sm dark:border-slate-800 dark:bg-slate-900/75"
                  >
                    <div className={`mb-3 flex items-center justify-between border-b pb-2 text-xs font-semibold ${col.accentClass}`}>
                      <span>{col.label}</span>
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] dark:bg-slate-800">{items.length}</span>
                    </div>
                    <div className="flex flex-1 flex-col gap-2.5">
                      {items.length === 0 ? (
                        <div className="py-8 text-center text-xs text-slate-400">暂无匹配卡片</div>
                      ) : (
                        items.map((node) => {
                          const mode = resolveNodeComputeMode(node);
                          const parentLabel = node.parentZoneId ? zoneTitleMap[node.parentZoneId] || node.parentZoneId : null;
                          const isSelected = selectedNodeId === node.id;
                          return (
                            <div
                              key={node.id}
                              onClick={() => handleSelectNode(node.id)}
                              className={`cursor-pointer rounded-lg border p-2.5 shadow-xs transition ${
                                isSelected
                                  ? 'border-indigo-500 bg-indigo-50/70 ring-2 ring-indigo-500/30 dark:border-indigo-400 dark:bg-indigo-950/40'
                                  : 'border-slate-200 bg-white hover:border-indigo-400 dark:border-slate-700 dark:bg-slate-800/80'
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleJumpToCanvas(node.id);
                                  }}
                                  className="text-left text-xs font-semibold text-slate-900 hover:text-indigo-600 dark:text-slate-100 dark:hover:text-indigo-400"
                                >
                                  {node.title || node.id}
                                </button>
                                <span
                                  className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                    mode === 'task'
                                      ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'
                                      : 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300'
                                  }`}
                                >
                                  {mode === 'task' ? '手动' : '自动'}
                                </span>
                              </div>
                              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px]">
                                {node.stale && (
                                  <span className="rounded bg-rose-100 px-1.5 py-0.5 font-medium text-rose-700 dark:bg-rose-900/40 dark:text-rose-300">
                                    上游已变动
                                  </span>
                                )}
                                {node.dataLocked && (
                                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                                    已冻结
                                  </span>
                                )}
                                {parentLabel && (
                                  <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300">
                                    分区: {parentLabel}
                                  </span>
                                )}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* 参数大纲表格视图 */}
      {workspaceView === 'table' && (
        <div className="absolute inset-0 z-20 overflow-auto bg-slate-50/95 px-6 pb-20 pt-16 backdrop-blur-sm dark:bg-slate-950/95">
          <div className="mx-auto max-w-[1280px]">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">节点参数大纲视图</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  支持筛选、选中态同步、直接切换上游变动是否自动重算，以及端口输出冻结锁
                </p>
              </div>
            </div>
            {filterBar}
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-100/80 text-slate-600 dark:border-slate-800 dark:bg-slate-800/60 dark:text-slate-300">
                    <th className="px-3 py-2.5 font-semibold">卡片名称</th>
                    <th className="px-3 py-2.5 font-semibold">自动重算</th>
                    <th className="px-3 py-2.5 font-semibold">所属分区</th>
                    <th className="px-3 py-2.5 font-semibold">执行状态</th>
                    <th className="px-3 py-2.5 font-semibold">输出快照</th>
                    <th className="px-3 py-2.5 font-semibold">变量数</th>
                    <th className="px-3 py-2.5 text-right font-semibold">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredNodes.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-10 text-center text-slate-400">
                        暂无匹配的卡片节点
                      </td>
                    </tr>
                  ) : (
                    filteredNodes.map((node) => {
                      const mode = resolveNodeComputeMode(node);
                      const varCount = Object.keys(node.defaultVars || {}).length;
                      const wfStatus = String(node.workflow?.status || 'IDLE');
                      const parentLabel = node.parentZoneId ? zoneTitleMap[node.parentZoneId] || node.parentZoneId : '—';
                      const isSelected = selectedNodeId === node.id;
                      return (
                        <tr
                          key={node.id}
                          onClick={() => handleSelectNode(node.id)}
                          className={`cursor-pointer transition ${
                            isSelected
                              ? 'bg-indigo-50/80 dark:bg-indigo-950/40'
                              : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/40'
                          }`}
                        >
                          <td className="px-3 py-2.5 font-medium text-slate-900 dark:text-slate-100">
                            <div>{node.title || node.id}</div>
                            <div className="text-[10px] text-slate-400">{node.id}</div>
                          </td>
                          <td className="px-3 py-2.5">
                            <button
                              type="button"
                              role="switch"
                              aria-label="上游变动时自动重算"
                              aria-checked={mode === 'reactive' && !node.dataLocked}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleToggleComputeMode(node);
                              }}
                              title={mode === 'reactive' && !node.dataLocked ? '已开启：上游变动后自动重算' : '已关闭：数据锁已开启，上游变动不自动重算也不覆写输出'}
                              className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                                mode === 'reactive' && !node.dataLocked ? 'bg-blue-600 shadow-[0_0_8px_rgba(37,99,235,0.55)]' : 'bg-slate-300'
                              }`}
                            >
                              <span
                                className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
                                  mode === 'reactive' && !node.dataLocked ? 'translate-x-4' : 'translate-x-0.5'
                                }`}
                              />
                            </button>
                          </td>
                          <td className="px-3 py-2.5 text-slate-600 dark:text-slate-300">{parentLabel}</td>
                          <td className="px-3 py-2.5">
                            <div className="flex items-center gap-1.5">
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                                {wfStatus}
                              </span>
                              {node.stale && (
                                <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-medium text-rose-700 dark:bg-rose-900/40 dark:text-rose-300">
                                  已过期
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onToggleDataLock(node.id);
                              }}
                              className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] transition ${
                                node.dataLocked
                                  ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-300'
                                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'
                              }`}
                            >
                              {node.dataLocked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                              {node.dataLocked ? '已冻结' : '未冻结'}
                            </button>
                          </td>
                          <td className="px-3 py-2.5 font-mono text-slate-600 dark:text-slate-300">{varCount}</td>
                          <td className="px-3 py-2.5 text-right">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleJumpToCanvas(node.id);
                              }}
                              className="rounded border border-slate-200 px-2 py-1 text-[11px] font-medium text-indigo-600 hover:bg-indigo-50 dark:border-slate-700 dark:text-indigo-400 dark:hover:bg-indigo-950/40"
                            >
                              定位画布
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
