import { useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import type { EffectiveBlueprintNode } from '../../core/types';

interface NodePortsAndVarsSectionProps {
  node: EffectiveBlueprintNode;
  onPatchNode: (
    nodeId: string,
    patch: Partial<EffectiveBlueprintNode>,
    options?: { debounceHistory?: boolean }
  ) => void;
  onUpdateDefaultVar: (nodeId: string, key: string, value: string) => void;
  onDeleteDefaultVar: (nodeId: string, key: string) => void;
}

const RESERVED_EDITOR_VAR_KEYS = new Set(['contents']);

export function NodePortsAndVarsSection({
  node,
  onPatchNode,
  onUpdateDefaultVar,
  onDeleteDefaultVar,
}: NodePortsAndVarsSectionProps) {
  const [newVarKey, setNewVarKey] = useState('');
  const [newVarVal, setNewVarVal] = useState('');

  const inputPorts = node.inputPorts ?? [
    { id: 'in-1', label: '入口 1' },
    { id: 'in-2', label: '入口 2' },
  ];
  const outputPorts = node.outputPorts ?? [{ id: 'out-1', label: '出口 1' }];

  const visibleVars = Object.entries(node.defaultVars || {}).filter(
    ([k]) => !RESERVED_EDITOR_VAR_KEYS.has(k)
  );

  const handleAddVar = () => {
    const k = newVarKey.trim();
    if (!k || RESERVED_EDITOR_VAR_KEYS.has(k)) return;
    onUpdateDefaultVar(node.id, k, newVarVal);
    setNewVarKey('');
    setNewVarVal('');
  };

  return (
    <div className="space-y-4">
      <div>
        <div className="mb-2 flex items-center justify-between">
          <span className="font-semibold text-slate-800">入箭头端口 ({inputPorts.length})</span>
          <button
            type="button"
            onClick={() =>
              onPatchNode(node.id, {
                inputPorts: [
                  ...inputPorts,
                  { id: `in-${Date.now()}`, label: `入口 ${inputPorts.length + 1}` },
                ],
              })
            }
            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
          >
            <Plus className="h-3 w-3" />
            加一个入点
          </button>
        </div>
        <div className="space-y-1">
          {node.inputPorts && node.inputPorts.length === 0 && (
            <div className="rounded bg-slate-50 px-2 py-1 text-[11px] text-slate-400">
              当前 0 个入点（纯起点/独立控件）
            </div>
          )}
          {inputPorts.map((port, idx) => (
            <div key={port.id} className="flex items-center gap-1.5">
              <span className="w-8 shrink-0 font-mono text-[10px] text-slate-400">#{idx + 1}</span>
              <input
                type="text"
                value={port.label ?? ''}
                onChange={(e) =>
                  onPatchNode(
                    node.id,
                    {
                      inputPorts: inputPorts.map((p) =>
                        p.id === port.id ? { ...p, label: e.target.value } : p
                      ),
                    },
                    { debounceHistory: true }
                  )
                }
                className="flex-1 rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-800 outline-none focus:border-blue-500"
              />
              <button
                type="button"
                title="删除此入点（可减至 0 个）"
                onClick={() =>
                  onPatchNode(node.id, {
                    inputPorts: inputPorts.filter((p) => p.id !== port.id),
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
          <span className="font-semibold text-slate-800">出箭头端口 ({outputPorts.length})</span>
          <button
            type="button"
            onClick={() =>
              onPatchNode(node.id, {
                outputPorts: [
                  ...outputPorts,
                  { id: `out-${Date.now()}`, label: `出口 ${outputPorts.length + 1}` },
                ],
              })
            }
            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
          >
            <Plus className="h-3 w-3" />
            加一个出点
          </button>
        </div>
        <div className="space-y-1">
          {node.outputPorts && node.outputPorts.length === 0 && (
            <div className="rounded bg-slate-50 px-2 py-1 text-[11px] text-slate-400">
              当前 0 个出点（纯终点/独立控件）
            </div>
          )}
          {outputPorts.map((port, idx) => (
            <div key={port.id} className="flex items-center gap-1.5">
              <span className="w-8 shrink-0 font-mono text-[10px] text-slate-400">#{idx + 1}</span>
              <input
                type="text"
                value={port.label ?? ''}
                onChange={(e) =>
                  onPatchNode(
                    node.id,
                    {
                      outputPorts: outputPorts.map((p) =>
                        p.id === port.id ? { ...p, label: e.target.value } : p
                      ),
                    },
                    { debounceHistory: true }
                  )
                }
                className="flex-1 rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-800 outline-none focus:border-blue-500"
              />
              <button
                type="button"
                title="删除此出点（可减至 0 个）"
                onClick={() =>
                  onPatchNode(node.id, {
                    outputPorts: outputPorts.filter((p) => p.id !== port.id),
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

      <div className="border-t border-slate-100 pt-3">
        <div className="mb-2 flex items-center justify-between">
          <span className="font-semibold text-slate-800">节点变量</span>
          <span className="text-[10px] text-slate-400">已隐藏内部保留键 contents</span>
        </div>
        <div className="space-y-1">
          {visibleVars.length === 0 && (
            <div className="rounded bg-slate-50 px-2 py-1.5 text-[11px] text-slate-400">
              暂无自定义变量，可在下方添加或由组件 bind 自动写入
            </div>
          )}
          {visibleVars.map(([k, v]) => (
            <div
              key={k}
              className="flex items-center justify-between gap-2 rounded bg-slate-50 px-2 py-1 font-mono text-[11px]"
            >
              <span className="truncate text-slate-700">
                {k} = {typeof v === 'object' ? JSON.stringify(v) : String(v)}
              </span>
              <button
                type="button"
                onClick={() => onDeleteDefaultVar(node.id, k)}
                className="shrink-0 text-slate-400 hover:text-rose-600"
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
  );
}
