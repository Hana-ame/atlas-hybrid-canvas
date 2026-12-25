import { useState } from 'react';
import { RefreshCw, Trash2 } from 'lucide-react';
import type { EffectiveBlueprintNode, ScriptConsoleEntry } from '../../core/types';

interface NodeAdvancedSectionProps {
  node: EffectiveBlueprintNode;
  scriptLogs: ScriptConsoleEntry[];
  onPatchNode?: (
    nodeId: string,
    patch: Partial<EffectiveBlueprintNode>,
    options?: { debounceHistory?: boolean }
  ) => void;
  onRunScriptRefresh?: (nodeId: string) => void;
  onClearScriptLogs?: (nodeId: string) => void;
}

export function NodeAdvancedSection({
  node,
  scriptLogs,
  onRunScriptRefresh,
  onClearScriptLogs,
}: NodeAdvancedSectionProps) {
  const [logFilter, setLogFilter] = useState<'all' | 'error'>('all');
  const filteredLogs =
    logFilter === 'error' ? scriptLogs.filter((l) => l.level === 'error') : scriptLogs;

  return (
    <div className="space-y-3">
      <div>
        <div className="mb-2 flex items-center justify-between">
          <span className="font-semibold text-slate-800 dark:text-slate-100">运行日志 ({filteredLogs.length})</span>
          <div className="flex items-center gap-1.5">
            {onRunScriptRefresh && node.script && (
              <button
                type="button"
                onClick={() => onRunScriptRefresh(node.id)}
                className="rounded p-1 text-slate-400 hover:bg-sky-50 hover:text-sky-600 dark:hover:bg-sky-950/50"
                title="重新执行控件脚本并刷新"
                aria-label="刷新控件脚本"
              >
                <RefreshCw className="h-3 w-3" />
              </button>
            )}
            <div className="inline-flex overflow-hidden rounded border border-slate-300 dark:border-slate-700 text-[10px]">
              <button
                type="button"
                onClick={() => setLogFilter('all')}
                className={`px-2 py-0.5 ${logFilter === 'all' ? 'bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900' : 'bg-white text-slate-600 dark:bg-slate-900 dark:text-slate-300'}`}
              >
                全部
              </button>
              <button
                type="button"
                onClick={() => setLogFilter('error')}
                className={`border-l border-slate-300 dark:border-slate-700 px-2 py-0.5 ${
                  logFilter === 'error' ? 'bg-rose-600 text-white' : 'bg-white text-slate-600 dark:bg-slate-900 dark:text-slate-300'
                }`}
              >
                错误
              </button>
            </div>
            {onClearScriptLogs && scriptLogs.length > 0 && (
              <button
                type="button"
                onClick={() => onClearScriptLogs(node.id)}
                className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/50"
                title="清空日志"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>

        <div className="max-h-48 space-y-1 overflow-y-auto rounded border border-slate-200 dark:border-slate-800 bg-slate-950 p-2 font-mono text-[10px]">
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
