import { useEffect, useState } from 'react';
import { RefreshCw, Save, Trash2 } from 'lucide-react';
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
  onPatchNode,
  onRunScriptRefresh,
  onClearScriptLogs,
}: NodeAdvancedSectionProps) {
  const [logFilter, setLogFilter] = useState<'all' | 'error'>('all');
  const [scriptDraft, setScriptDraft] = useState(node.script ?? '');

  useEffect(() => {
    setScriptDraft(node.script ?? '');
  }, [node.id, node.script]);

  const savedScript = node.script ?? '';
  const scriptDirty = scriptDraft !== savedScript;
  const filteredLogs =
    logFilter === 'error' ? scriptLogs.filter((l) => l.level === 'error') : scriptLogs;

  const saveScript = () => {
    if (!onPatchNode || !scriptDirty) return;
    onPatchNode(node.id, { script: scriptDraft || undefined });
  };

  const saveAndRun = () => {
    saveScript();
    if (onRunScriptRefresh) {
      // 等节点补丁写入 effectiveNodesRef 后再触发运行
      window.setTimeout(() => onRunScriptRefresh(node.id), 60);
    }
  };

  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-slate-800 dark:text-slate-100">统一脚本</span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={!onPatchNode || !scriptDirty}
              onClick={saveScript}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-default disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <Save className="h-3 w-3" />
              保存
            </button>
            <button
              type="button"
              disabled={!onRunScriptRefresh || (!savedScript && !scriptDraft)}
              onClick={scriptDirty ? saveAndRun : () => onRunScriptRefresh?.(node.id)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:cursor-default disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <RefreshCw className="h-3 w-3" />
              保存并运行
            </button>
          </div>
        </div>
        <textarea
          value={scriptDraft}
          onChange={(e) => setScriptDraft(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault();
              saveAndRun();
            }
          }}
          rows={10}
          spellCheck={false}
          placeholder={"在这里写统一脚本，只处理变量和事件；界面由组件声明决定。\non('按钮编号', () => { vars.count = (vars.count || 0) + 1; });"}
          className="w-full resize-y rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-slate-800 outline-none placeholder:text-slate-400 focus:border-blue-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
        />
        <div className="flex items-center justify-between text-[10px] text-slate-400">
          <span>按钮点击写 on('编号', ...)，输入变化写 onChange([...], ...)；后端可用时执行 /fn，静态页回退到隔离 Worker。</span>
          {scriptDirty && <span className="shrink-0 text-amber-600">有未保存修改</span>}
        </div>
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between">
          <span className="font-semibold text-slate-800 dark:text-slate-100">运行日志 ({filteredLogs.length})</span>
          <div className="flex items-center gap-1.5">
            {onRunScriptRefresh && (node.script || scriptDraft) && (
              <button
                type="button"
                onClick={() => onRunScriptRefresh(node.id)}
                className="rounded p-1 text-slate-400 hover:bg-sky-50 hover:text-sky-600 dark:hover:bg-sky-950/50"
                title="重新执行统一脚本并刷新"
                aria-label="刷新统一脚本"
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