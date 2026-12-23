import { useState } from 'react';
import { Play, Trash2 } from 'lucide-react';
import type { EffectiveBlueprintNode, ScriptConsoleEntry } from '../../core/types';

interface NodeAdvancedSectionProps {
  node: EffectiveBlueprintNode;
  scriptLogs: ScriptConsoleEntry[];
  onPatchNode: (
    nodeId: string,
    patch: Partial<EffectiveBlueprintNode>,
    options?: { debounceHistory?: boolean }
  ) => void;
  onRunScriptRefresh: (nodeId: string) => void;
  onClearScriptLogs?: (nodeId: string) => void;
}

export function NodeAdvancedSection({
  node,
  scriptLogs,
  onPatchNode,
  onRunScriptRefresh,
  onClearScriptLogs,
}: NodeAdvancedSectionProps) {
  const [logFilter, setLogFilter] = useState<'all' | 'error'>('all');
  const filteredLogs =
    logFilter === 'error' ? scriptLogs.filter((l) => l.level === 'error') : scriptLogs;

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-slate-800">节点脚本（兼容模式）</span>
          <button
            type="button"
            onClick={() => onRunScriptRefresh(node.id)}
            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
          >
            <Play className="h-3 w-3" />
            运行刷新
          </button>
        </div>
        <textarea
          rows={6}
          value={node.script ?? ''}
          onChange={(e) => onPatchNode(node.id, { script: e.target.value }, { debounceHistory: true })}
          placeholder="可选：节点级渲染/响应脚本（常规交互推荐直接绑定组件 /fn 函数）"
          spellCheck={false}
          className="w-full resize-y rounded border border-slate-200 bg-slate-900 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-emerald-300 outline-none placeholder:text-slate-500 focus:border-blue-500"
        />
      </div>

      <div className="border-t border-slate-100 pt-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="font-semibold text-slate-800">运行日志 ({filteredLogs.length})</span>
          <div className="flex items-center gap-1.5">
            <div className="inline-flex overflow-hidden rounded border border-slate-300 text-[10px]">
              <button
                type="button"
                onClick={() => setLogFilter('all')}
                className={`px-2 py-0.5 ${logFilter === 'all' ? 'bg-slate-800 text-white' : 'bg-white text-slate-600'}`}
              >
                全部
              </button>
              <button
                type="button"
                onClick={() => setLogFilter('error')}
                className={`border-l border-slate-300 px-2 py-0.5 ${
                  logFilter === 'error' ? 'bg-rose-600 text-white' : 'bg-white text-slate-600'
                }`}
              >
                错误
              </button>
            </div>
            {onClearScriptLogs && scriptLogs.length > 0 && (
              <button
                type="button"
                onClick={() => onClearScriptLogs(node.id)}
                className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                title="清空日志"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>

        <div className="max-h-48 space-y-1 overflow-y-auto rounded border border-slate-200 bg-slate-950 p-2 font-mono text-[10px]">
          {filteredLogs.length === 0 ? (
            <div className="text-slate-500">暂无运行日志</div>
          ) : (
            filteredLogs.map((entry) => (
              <div
                key={entry.id}
                className={
                  entry.level === 'error'
                    ? 'text-rose-400'
                    : entry.level === 'info'
                      ? 'text-sky-300'
                      : 'text-slate-200'
                }
              >
                <span className="text-slate-500">[{entry.trigger}]</span> {entry.message}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
