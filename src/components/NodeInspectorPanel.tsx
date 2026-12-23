import { canvasStore, useCanvasStore } from '../store/canvasStore';
import { useEffect, useState } from 'react';
import { BookmarkPlus, Copy, Plus, RotateCcw, Terminal, Trash2, X } from 'lucide-react';
import { validateScriptSyntax } from '../core/scriptSandbox';
import { shouldUseBackendProxy } from '../core/runtime/runtimeConfig';
import type { EffectiveBlueprintNode, ScriptConsoleEntry, WidgetButtonSpec } from '../core/types';

export type { ScriptConsoleEntry } from '../core/types';

interface NodeInspectorPanelProps {
  node: EffectiveBlueprintNode | null;
  scriptLogs?: ScriptConsoleEntry[];
  onClearScriptLogs?: (nodeId: string) => void;
  onClose: () => void;
  onPatchNode: (nodeId: string, patch: Partial<EffectiveBlueprintNode>) => void;
  onRunScriptRefresh: (nodeId: string) => void;
  onUpdateDefaultVar: (nodeId: string, key: string, value: string) => void;
  onDeleteDefaultVar: (nodeId: string, key: string) => void;
  onDuplicateNode: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onResetLocal: (nodeId: string) => void;
  onSaveAsTemplate: (node: EffectiveBlueprintNode) => void;
}

const COLOR_PALETTE = [
  '#1D4ED8',
  '#0F766E',
  '#059669',
  '#B45309',
  '#7C3AED',
  '#BE123C',
  '#0369A1',
  '#334155',
];

export function NodeInspectorPanel({
  node,
  scriptLogs = [],
  onClearScriptLogs,
  onClose,
  onPatchNode,
  onRunScriptRefresh,
  onUpdateDefaultVar,
  onDeleteDefaultVar,
  onDuplicateNode,
  onDeleteNode,
  onResetLocal,
  onSaveAsTemplate,
}: NodeInspectorPanelProps) {
  const [newVarKey, setNewVarKey] = useState('');
  const peerFocusByCid = useCanvasStore((s) => s.peerFocusByCid);
  const activeNodeId = node?.id ?? null;
  const editingPeers = activeNodeId
    ? Object.entries(peerFocusByCid)
        .filter(([, nid]) => nid === activeNodeId)
        .map(([cid]) => cid)
    : [];

  useEffect(() => {
    canvasStore.setState({ activeEditingNodeId: activeNodeId });
    return () => {
      if (activeNodeId && canvasStore.getState().activeEditingNodeId === activeNodeId) {
        canvasStore.setState({ activeEditingNodeId: null });
      }
    };
  }, [activeNodeId]);
  const [newVarVal, setNewVarVal] = useState('');
  const [logFilter, setLogFilter] = useState<'all' | 'error'>('all');

  useEffect(() => {
    setLogFilter('all');
    setNewVarKey('');
    setNewVarVal('');
  }, [node?.id]);

  if (!node) return null;

  const buttons = node.buttons ?? [];
  const renewOnChange =
    !node.dataLocked &&
    (node.computeMode ?? (node.workflow && Object.keys(node.workflow).length > 0 ? 'task' : 'reactive')) === 'reactive';

  const handleAddButton = () => {
    const nextBtn: WidgetButtonSpec = {
      id: `btn-${Date.now()}`,
      label: '新交互按钮',
      variant: 'primary',
      actionType: 'script',
      code: `lib.inc('count', 1);
vars.updatedAt = lib.now();`,
    };
    onPatchNode(node.id, { buttons: [...buttons, nextBtn] });
  };

  const handleUpdateButton = (btnId: string, patch: Partial<WidgetButtonSpec>) => {
    onPatchNode(node.id, {
      buttons: buttons.map((b) => (b.id === btnId ? { ...b, ...patch } : b)),
    });
  };

  const handleRemoveButton = (btnId: string) => {
    onPatchNode(node.id, {
      buttons: buttons.filter((b) => b.id !== btnId),
    });
  };

  const handleAddVar = () => {
    const k = newVarKey.trim();
    if (!k) return;
    onUpdateDefaultVar(node.id, k, newVarVal);
    setNewVarKey('');
    setNewVarVal('');
  };

  return (
    <aside className="pointer-events-auto absolute top-3 right-3 bottom-16 z-30 flex w-96 flex-col rounded-xl border border-slate-200 bg-white/95 shadow-xl backdrop-blur max-md:top-auto max-md:right-2 max-md:left-2 max-md:bottom-2 max-md:h-[60vh] max-md:w-auto max-md:rounded-2xl">
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5">
        <div className="min-w-0">
          <div className="truncate text-sm font-bold text-slate-900">编辑控件属性</div>
          <div className="font-mono text-[10px] text-slate-400">ID: {node.id}</div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs">
        {/* 基础信息 */}
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2 py-1.5 focus-within:border-blue-500">
              <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-600">标题</span>
              <input
                type="text"
                value={node.title}
                onChange={(e) => onPatchNode(node.id, { title: e.target.value })}
                placeholder="标题"
                className="min-w-0 flex-1 bg-transparent text-xs text-slate-900 outline-none placeholder:text-slate-400"
              />
            </div>
            <div className="flex w-28 shrink-0 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2 py-1.5 focus-within:border-blue-500">
              <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-600">标签</span>
              <input
                type="text"
                value={node.category ?? ''}
                onChange={(e) => onPatchNode(node.id, { category: e.target.value })}
                placeholder="标签"
                className="min-w-0 flex-1 bg-transparent text-[11px] text-slate-900 outline-none placeholder:text-slate-400"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2 py-1.5">
            {COLOR_PALETTE.map((hex) => (
              <button
                key={hex}
                type="button"
                title={hex}
                onClick={() => onPatchNode(node.id, { color: hex })}
                className={`h-5 w-5 rounded-full border-2 ${
                  node.color === hex ? 'border-slate-900 scale-110' : 'border-transparent'
                }`}
                style={{ backgroundColor: hex }}
              />
            ))}
          </div>

          <div className="flex items-center gap-2 rounded-md border border-slate-200 bg-white px-2 py-1.5">
            <span className="min-w-0 flex-1 truncate text-[11px] text-slate-400" title="开：上游变动后自动重算；关：开启数据锁，上游变动不自动重算也不覆写输出">
              上游变动时自动重算
            </span>
            <button
              type="button"
              role="switch"
              aria-label="上游变动时自动重算"
              aria-checked={renewOnChange}
              title={renewOnChange ? '已开启：上游变动后自动重算' : '已关闭：数据锁已开启，上游变动不自动重算也不覆写输出'}
              onClick={() =>
                onPatchNode(
                  node.id,
                  renewOnChange
                    ? { computeMode: 'task', dataLocked: true }
                    : { computeMode: 'reactive', dataLocked: false, stale: false }
                )
              }
              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                renewOnChange ? 'bg-blue-600 shadow-[0_0_8px_rgba(37,99,235,0.55)]' : 'bg-slate-300'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
                  renewOnChange ? 'translate-x-4' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>

          
          <div className="flex items-start gap-2 rounded-md border border-slate-200 bg-white px-2 py-1.5 focus-within:border-blue-500">
            <textarea
              rows={4}
              value={node.body}
              onChange={(e) => onPatchNode(node.id, { body: e.target.value })}
              placeholder="正文内容，留空则不显示"
              className="min-w-0 flex-1 resize-y bg-transparent text-xs leading-relaxed text-slate-800 outline-none placeholder:text-slate-400"
            />
          </div>
        </div>

        {editingPeers.length > 0 && (
          <div className="rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800">
            协作者（{editingPeers.join(', ')}）正在编辑此节点，同字段后写会覆盖先写，请避免同时修改同一脚本。
          </div>
        )}

        {/* 统一脚本（Code-as-UI：vars.contents / on / onSubmit / widgets / emit / canvas） */}
        <div className="border-t border-slate-100 pt-3">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="font-semibold text-slate-800">统一脚本 (vars.contents / 跨控件联动)</span>
            <button
              type="button"
              onClick={() => onRunScriptRefresh(node.id)}
              className="rounded bg-emerald-700 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-emerald-800"
            >
              运行并刷新 UI
            </button>
          </div>
          <textarea
            rows={6}
            value={node.script ?? ''}
            onChange={(e) => onPatchNode(node.id, { script: e.target.value })}
            placeholder="支持 vars.contents / on(id, fn) / onSubmit(inp, fn) / widgets.create / emit / broadcast / canvas.setAnnotationBg"
            className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-slate-900 dark:bg-slate-950 p-2 font-mono text-[11px] leading-relaxed text-emerald-300 outline-none focus:border-blue-500"
          />
          {(() => {
            const code = node.script ?? '';
            if (!code.trim()) return null;
            const syn = validateScriptSyntax(code);
            if (!syn.ok) {
              return (
                <div className="mt-1.5 rounded border border-amber-300 bg-amber-50 px-2 py-1 font-mono text-[11px] text-amber-800">
                  语法错误：{syn.error}
                </div>
              );
            }
            return (
              <div className="mt-1.5 rounded border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] text-emerald-700">
                ✓ 语法预检通过（已信任全部自定义 JS）
              </div>
            );
          })()}

          {/* 独立脚本控制台日志面板（按当前节点隔离，保留最近 50 条） */}
          <div className="mt-2.5 rounded-md border border-slate-200 bg-slate-950 text-slate-200">
            <div className="flex items-center justify-between border-b border-slate-800 px-2 py-1">
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-300">
                <Terminal className="h-3 w-3 text-emerald-400" />
                脚本日志 ({scriptLogs.length})
              </span>
              <div className="flex items-center gap-1">
                {(logFilter === 'error' || scriptLogs.some((l) => l.level === 'error')) && (
                  <button
                    type="button"
                    onClick={() => setLogFilter((f) => (f === 'all' ? 'error' : 'all'))}
                    className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      logFilter === 'error'
                        ? 'bg-rose-600 text-white'
                        : 'bg-slate-800 text-rose-300 hover:bg-slate-700'
                    }`}
                  >
                    {logFilter === 'error' ? '仅错误' : '筛错误'}
                  </button>
                )}
                <button
                  type="button"
                  disabled={scriptLogs.length === 0}
                  onClick={() => onClearScriptLogs?.(node.id)}
                  className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700 disabled:opacity-40"
                >
                  清空
                </button>
              </div>
            </div>
            <div className="nowheel max-h-36 overflow-y-auto px-2 py-1.5 font-mono text-[10.5px] leading-relaxed">
              {(() => {
                const visibleLogs =
                  logFilter === 'error' ? scriptLogs.filter((l) => l.level === 'error') : scriptLogs;
                if (visibleLogs.length === 0) {
                  return (
                    <div className="py-1 text-slate-500">
                      暂无输出 — 在脚本中调用 log(...) 或触发交互即可在此回看
                    </div>
                  );
                }
                return visibleLogs.map((entry) => (
                  <div key={entry.id} className="flex items-start gap-1.5 border-b border-slate-900 py-0.5 last:border-b-0">
                    <span className="shrink-0 text-slate-500">{entry.ts}</span>
                    <span className="shrink-0 rounded bg-slate-800 px-1 text-[9.5px] text-slate-300">
                      {entry.trigger}
                    </span>
                    <span
                      className={`min-w-0 break-all ${
                        entry.level === 'error'
                          ? 'text-rose-400'
                          : entry.level === 'info'
                            ? 'text-sky-300'
                            : 'text-emerald-300'
                      }`}
                    >
                      {entry.message}
                    </span>
                  </div>
                ));
              })()}
            </div>
          </div>
        </div>

        {/* 入/出箭头端口配置 */}
        <div className="border-t border-slate-100 pt-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="font-semibold text-slate-800">
              入箭头端口 ({(node.inputPorts ?? [{ id: 'in-1', label: '入口 1' }, { id: 'in-2', label: '入口 2' }]).length})
            </span>
            <button
              type="button"
              onClick={() => {
                const cur = node.inputPorts ?? [
                  { id: 'in-1', label: '入口 1' },
                  { id: 'in-2', label: '入口 2' },
                ];
                onPatchNode(node.id, {
                  inputPorts: [...cur, { id: `in-${Date.now()}`, label: `入口 ${cur.length + 1}` }],
                });
              }}
              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
            >
              <Plus className="h-3 w-3" />
              加一个入点
            </button>
          </div>
          <div className="space-y-1">
            {node.inputPorts && node.inputPorts.length === 0 && (
              <div className="rounded bg-slate-50 px-2 py-1 text-[11px] text-slate-400">当前 0 个入点（纯起点/独立控件）</div>
            )}
            {(node.inputPorts ?? [
              { id: 'in-1', label: '入口 1' },
              { id: 'in-2', label: '入口 2' },
            ]).map((port, idx, arr) => (
              <div key={port.id} className="flex items-center gap-1.5">
                <span className="w-10 shrink-0 font-mono text-[10px] text-slate-400">#{idx + 1}</span>
                <input
                  type="text"
                  value={port.label ?? ''}
                  onChange={(e) => {
                    onPatchNode(node.id, {
                      inputPorts: arr.map((p) => (p.id === port.id ? { ...p, label: e.target.value } : p)),
                    });
                  }}
                  className="flex-1 rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-800 outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  title="删除此入点（可减至 0 个）"
                  onClick={() =>
                    onPatchNode(node.id, {
                      inputPorts: arr.filter((p) => p.id !== port.id),
                    })
                  }
                  className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>

          <div className="mt-3 mb-2 flex items-center justify-between">
            <span className="font-semibold text-slate-800">
              出箭头端口 ({(node.outputPorts ?? [{ id: 'out-1', label: '出口 1' }]).length})
            </span>
            <button
              type="button"
              onClick={() => {
                const cur = node.outputPorts ?? [{ id: 'out-1', label: '出口 1' }];
                onPatchNode(node.id, {
                  outputPorts: [...cur, { id: `out-${Date.now()}`, label: `出口 ${cur.length + 1}` }],
                });
              }}
              className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
            >
              <Plus className="h-3 w-3" />
              加一个出点
            </button>
          </div>
          <div className="space-y-1">
            {node.outputPorts && node.outputPorts.length === 0 && (
              <div className="rounded bg-slate-50 px-2 py-1 text-[11px] text-slate-400">当前 0 个出点（纯终点/独立控件）</div>
            )}
            {(node.outputPorts ?? [{ id: 'out-1', label: '出口 1' }]).map((port, idx, arr) => (
              <div key={port.id} className="flex items-center gap-1.5">
                <span className="w-10 shrink-0 font-mono text-[10px] text-slate-400">#{idx + 1}</span>
                <input
                  type="text"
                  value={port.label ?? ''}
                  onChange={(e) => {
                    onPatchNode(node.id, {
                      outputPorts: arr.map((p) => (p.id === port.id ? { ...p, label: e.target.value } : p)),
                    });
                  }}
                  className="flex-1 rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-800 outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  title="删除此出点（可减至 0 个）"
                  onClick={() =>
                    onPatchNode(node.id, {
                      outputPorts: arr.filter((p) => p.id !== port.id),
                    })
                  }
                  className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* 交互按钮与统一脚本 */}
        <div className="border-t border-slate-100 pt-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="font-semibold text-slate-800">交互按钮与脚本 ({buttons.length})</span>
            <button
              type="button"
              onClick={handleAddButton}
              className="inline-flex items-center gap-1 rounded bg-slate-900 px-2 py-1 text-[11px] font-medium text-white hover:bg-slate-700"
            >
              <Plus className="h-3 w-3" />
              新增按钮
            </button>
          </div>

          <div className="space-y-2.5">
            {buttons.map((btn) => (
              <div key={btn.id} className="rounded-lg border border-slate-200 bg-slate-50/80 p-2.5">
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={btn.label}
                    onChange={(e) => handleUpdateButton(btn.id, { label: e.target.value })}
                    className="flex-1 rounded border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-900 outline-none focus:border-blue-500"
                  />
                  <div role="group" aria-label="按钮动作类型" className="inline-flex shrink-0 rounded border border-slate-200 bg-slate-100 p-0.5 text-[11px]">
                    {([
                      { value: 'script', label: '统一脚本' },
                      { value: 'proxy_http', label: 'HTTP 请求' },
                    ] as const).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={btn.actionType === opt.value}
                        onClick={() => handleUpdateButton(btn.id, { actionType: opt.value })}
                        className={`rounded px-1.5 py-0.5 font-medium transition-colors ${
                          btn.actionType === opt.value
                            ? 'bg-white text-blue-700 shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemoveButton(btn.id)}
                    className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>

                {btn.actionType === 'script' ? (
                  <textarea
                    rows={3}
                    value={btn.code ?? ''}
                    onChange={(e) => handleUpdateButton(btn.id, { code: e.target.value })}
                    placeholder="如: lib.inc('count', 1); vars.note = 'done';"
                    className="mt-2 w-full rounded border border-slate-200 dark:border-slate-700 bg-slate-900 dark:bg-slate-950 p-2 font-mono text-[11px] text-emerald-300 outline-none focus:border-blue-500"
                  />
                ) : (
                  <div className="mt-2 space-y-1.5">
                    <div className="flex gap-1.5">
                      <div role="group" aria-label="HTTP 方法" className="inline-flex shrink-0 rounded border border-slate-200 bg-slate-100 p-0.5 font-mono text-[11px]">
                        {(['GET', 'POST'] as const).map((method) => (
                          <button
                            key={method}
                            type="button"
                            aria-pressed={(btn.proxyMethod ?? 'GET') === method}
                            onClick={() => handleUpdateButton(btn.id, { proxyMethod: method })}
                            className={`rounded px-1.5 py-0.5 font-medium transition-colors ${
                              (btn.proxyMethod ?? 'GET') === method
                                ? 'bg-white text-blue-700 shadow-sm'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            {method}
                          </button>
                        ))}
                      </div>
                      <input
                        type="text"
                        value={btn.proxyUrl ?? ''}
                        onChange={(e) => handleUpdateButton(btn.id, { proxyUrl: e.target.value })}
                        placeholder="https://... 或 /math/square"
                        className="flex-1 rounded border border-slate-200 bg-white px-2 py-1 font-mono text-[11px]"
                      />
                    </div>
                    {(btn.proxyMethod ?? 'GET') === 'POST' && (
                      <textarea
                        rows={2}
                        value={btn.proxyBody ?? ''}
                        onChange={(e) => handleUpdateButton(btn.id, { proxyBody: e.target.value })}
                        placeholder='可选 POST 请求体，如 {"x": 5}'
                        className="w-full rounded border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] text-slate-800 outline-none focus:border-blue-500"
                      />
                    )}
                    <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-600 select-none">
                      <input
                        type="checkbox"
                        checked={shouldUseBackendProxy(btn.useProxy)}
                        onChange={(e) => handleUpdateButton(btn.id, { useProxy: e.target.checked })}
                        className="h-3.5 w-3.5 accent-blue-600"
                      />
                      <span>经后端 /api/proxy 转发（关闭则直接浏览器 CORS / 同源请求）</span>
                    </label>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* 默认变量管理 */}
        <div className="border-t border-slate-100 pt-3">
          <div className="mb-2 font-semibold text-slate-800">默认变量 (defaultVars)</div>
          <div className="space-y-1">
            {Object.entries(node.defaultVars || {}).map(([k, v]) => (
              <div key={k} className="flex items-center justify-between rounded bg-slate-50 px-2 py-1 font-mono text-[11px]">
                <span className="truncate text-slate-700">
                  {k} = {typeof v === 'object' ? JSON.stringify(v) : String(v)}
                </span>
                <button
                  type="button"
                  onClick={() => onDeleteDefaultVar(node.id, k)}
                  className="text-slate-400 hover:text-rose-600"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
          <div className="mt-2 flex gap-1.5">
            <input
              type="text"
              value={newVarKey}
              onChange={(e) => setNewVarKey(e.target.value)}
              placeholder="变量名"
              className="w-24 rounded border border-slate-200 px-2 py-1 font-mono text-[11px]"
            />
            <input
              type="text"
              value={newVarVal}
              onChange={(e) => setNewVarVal(e.target.value)}
              placeholder="默认值"
              className="flex-1 rounded border border-slate-200 px-2 py-1 font-mono text-[11px]"
            />
            <button
              type="button"
              onClick={handleAddVar}
              className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
            >
              添加
            </button>
          </div>
        </div>
      </div>

      {/* 底部快捷操作 */}
      <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 px-4 py-2.5">
        <button
          type="button"
          onClick={() => onSaveAsTemplate(node)}
          className="inline-flex items-center gap-1 rounded bg-blue-700 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-blue-800"
        >
          <BookmarkPlus className="h-3.5 w-3.5" />
          存为模板
        </button>
        <button
          type="button"
          onClick={() => onDuplicateNode(node.id)}
          className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1.5 text-[11px] text-slate-700 hover:bg-slate-50"
        >
          <Copy className="h-3.5 w-3.5" />
          复制
        </button>
        {(node.hasLocalOverride || node.hasRuntimeVars) && (
          <button
            type="button"
            onClick={() => onResetLocal(node.id)}
            className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-900 hover:bg-amber-100"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            还原默认
          </button>
        )}
        <button
          type="button"
          onClick={() => onDeleteNode(node.id)}
          className="ml-auto inline-flex items-center gap-1 rounded border border-rose-200 bg-rose-50 px-2 py-1.5 text-[11px] text-rose-700 hover:bg-rose-100"
        >
          <Trash2 className="h-3.5 w-3.5" />
          删除
        </button>
      </div>
    </aside>
  );
}
