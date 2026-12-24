import { useState } from 'react';
import { ChevronDown, ChevronRight, Plus, Trash2, X } from 'lucide-react';
import {
  deleteNestedVarPath,
  isPlainObject,
  listIndexedBlockVars,
  parseDotPath,
  parseVarInputValue,
  setNestedVarPath,
  syncVarChangeToContents,
} from '../../core/editor/blockVarSync';
import type { ContentFlowItem, EffectiveBlueprintNode } from '../../core/types';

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

function formatScalarForInput(v: unknown): string {
  if (v === null) return 'null';
  if (v === undefined) return '';
  if (typeof v === 'string') return v;
  return String(v);
}

interface VarTreeNodeProps {
  label: string;
  value: unknown;
  path: readonly (string | number)[];
  depth: number;
  badge?: string;
  isArrayItem?: boolean;
  onSetPath: (path: readonly (string | number)[], nextVal: unknown, debounce?: boolean) => void;
  onDeletePath: (path: readonly (string | number)[]) => void;
}

function VarTreeNode({
  label,
  value,
  path,
  depth,
  badge,
  isArrayItem = false,
  onSetPath,
  onDeletePath,
}: VarTreeNodeProps) {
  const isObj = isPlainObject(value);
  const isArr = Array.isArray(value);
  const isContainer = isObj || isArr;
  const [expanded, setExpanded] = useState(depth === 0 && Boolean(badge) ? false : depth < 1);
  const [addingChild, setAddingChild] = useState(false);
  const [childKey, setChildKey] = useState('');
  const [childVal, setChildVal] = useState('');

  const handleAddChild = () => {
    if (isArr) {
      const nextVal = parseVarInputValue(childVal);
      onSetPath([...path, value.length], nextVal);
      setChildVal('');
      setAddingChild(false);
      setExpanded(true);
      return;
    }
    const segs = parseDotPath(childKey);
    if (segs.length === 0) return;
    onSetPath([...path, ...segs], parseVarInputValue(childVal));
    setChildKey('');
    setChildVal('');
    setAddingChild(false);
    setExpanded(true);
  };

  if (isContainer) {
    const entries: Array<[string | number, unknown]> = isArr
      ? value.map((item, idx) => [idx, item])
      : Object.entries(value);
    const countLabel = isArr ? `[${entries.length}]` : `{${entries.length}}`;

    return (
      <div className={depth > 0 ? 'border-l border-slate-200 pl-2' : ''}>
        <div className="flex items-center justify-between gap-1.5 rounded bg-slate-50 px-2 py-1 font-mono text-[11px]">
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="flex min-w-0 flex-1 items-center gap-1 text-left text-slate-800 hover:text-blue-600"
          >
            {expanded ? (
              <ChevronDown className="h-3 w-3 shrink-0 text-slate-400" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0 text-slate-400" />
            )}
            <span className="truncate font-semibold">{isArrayItem ? `[${label}]` : label}</span>
            {badge && (
              <span className="shrink-0 rounded bg-blue-50 px-1 py-0.2 text-[9px] font-medium text-blue-600">
                {badge}
              </span>
            )}
            <span className="shrink-0 text-[10px] text-slate-400">{countLabel}</span>
          </button>

          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              title={isArr ? '添加数组项' : '添加子属性'}
              onClick={() => {
                setExpanded(true);
                setAddingChild((prev) => !prev);
              }}
              className="rounded p-0.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
            >
              <Plus className="h-3 w-3" />
            </button>
            {!badge && (
              <button
                type="button"
                title="删除此变量"
                onClick={() => onDeletePath(path)}
                className="rounded p-0.5 text-slate-400 hover:text-rose-600"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {expanded && (
          <div className="mt-1 space-y-1 pl-2">
            {entries.length === 0 && !addingChild && (
              <div className="rounded bg-slate-50/70 px-2 py-1 text-[10px] text-slate-400">
                空{isArr ? '数组' : '对象'}，点右上角 + 添加
              </div>
            )}
            {entries.map(([childK, childV]) => (
              <VarTreeNode
                key={String(childK)}
                label={String(childK)}
                value={childV}
                path={[...path, childK]}
                depth={depth + 1}
                isArrayItem={isArr}
                onSetPath={onSetPath}
                onDeletePath={onDeletePath}
              />
            ))}

            {addingChild && (
              <div className="flex items-center gap-1 pt-0.5">
                {!isArr && (
                  <input
                    type="text"
                    value={childKey}
                    onChange={(e) => setChildKey(e.target.value)}
                    placeholder="属性名 / a.b"
                    className="w-24 rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-800 outline-none focus:border-blue-500"
                  />
                )}
                <input
                  type="text"
                  value={childVal}
                  onChange={(e) => setChildVal(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleAddChild();
                  }}
                  placeholder='值 / {"a":1} / []'
                  className="min-w-0 flex-1 rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-800 outline-none focus:border-blue-500"
                />
                <button
                  type="button"
                  onClick={handleAddChild}
                  className="shrink-0 rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-slate-50"
                >
                  加
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className={`flex items-center gap-1.5 rounded bg-slate-50 px-2 py-1 font-mono text-[11px] ${
        depth > 0 ? 'border-l border-slate-200' : ''
      }`}
    >
      <span className="max-w-[110px] shrink-0 truncate text-slate-600" title={label}>
        {isArrayItem ? `[${label}]` : label}
      </span>
      <span className="shrink-0 text-slate-400">=</span>

      {typeof value === 'boolean' ? (
        <button
          type="button"
          role="switch"
          aria-checked={value}
          onClick={() => onSetPath(path, !value)}
          className={`inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
            value ? 'bg-blue-50 text-blue-700' : 'bg-slate-200/70 text-slate-500'
          }`}
        >
          <span
            className={`inline-flex h-3 w-5 items-center rounded-full p-0.5 transition-colors ${
              value ? 'bg-blue-600' : 'bg-slate-400'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full bg-white transition-transform ${
                value ? 'translate-x-2' : 'translate-x-0'
              }`}
            />
          </span>
          <span>{String(value)}</span>
        </button>
      ) : (
        <input
          type="text"
          value={formatScalarForInput(value)}
          onChange={(e) => onSetPath(path, parseVarInputValue(e.target.value), true)}
          className="min-w-0 flex-1 rounded border border-transparent bg-transparent px-1 py-0.5 font-mono text-[11px] text-slate-800 outline-none hover:border-slate-200 focus:border-blue-500 focus:bg-white"
        />
      )}

      <button
        type="button"
        title="删除"
        onClick={() => onDeletePath(path)}
        className="shrink-0 text-slate-400 hover:text-rose-600"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function NodePortsAndVarsSection({
  node,
  onPatchNode,
  onDeleteDefaultVar,
}: NodePortsAndVarsSectionProps) {
  const [newVarKey, setNewVarKey] = useState('');
  const [newVarVal, setNewVarVal] = useState('');

  const inputPorts = node.inputPorts ?? [];
  const outputPorts = node.outputPorts ?? [];

  const defaultVars = node.defaultVars || {};
  const contents: ContentFlowItem[] = Array.isArray(defaultVars.contents)
    ? (defaultVars.contents as ContentFlowItem[])
    : [];

  const indexedBlocks = listIndexedBlockVars(contents, defaultVars);
  const blockByName = new Map(indexedBlocks.map((entry) => [entry.name, entry]));

  // 合并视图：先展示所有组件变量（即使旧卡片尚未显式写入 defaultVars[name]），再展示其他自定义节点变量
  const renderedKeys = new Set<string>();
  const combinedVarEntries: Array<{ key: string; value: unknown; badge?: string }> = [];

  for (const entry of indexedBlocks) {
    renderedKeys.add(entry.name);
    combinedVarEntries.push({
      key: entry.name,
      value: defaultVars[entry.name] !== undefined ? defaultVars[entry.name] : entry.params,
      badge: `组件 · ${entry.type}`,
    });
  }

  for (const [k, v] of Object.entries(defaultVars)) {
    if (RESERVED_EDITOR_VAR_KEYS.has(k) || renderedKeys.has(k)) continue;
    combinedVarEntries.push({ key: k, value: v });
  }

  const commitVarsUpdate = (
    nextVars: Record<string, unknown>,
    changedRootKey: string,
    debounceHistory = false
  ) => {
    const nextContents = blockByName.has(changedRootKey)
      ? syncVarChangeToContents(contents, nextVars, changedRootKey)
      : contents;
    const finalVars: Record<string, unknown> = {
      ...nextVars,
      ...(Array.isArray(defaultVars.contents) || nextContents.length > 0
        ? { contents: nextContents }
        : {}),
    };
    onPatchNode(
      node.id,
      { defaultVars: finalVars },
      debounceHistory ? { debounceHistory: true } : undefined
    );
  };

  const handleSetPath = (
    path: readonly (string | number)[],
    nextVal: unknown,
    debounceHistory = false
  ) => {
    if (path.length === 0) return;
    const rootKey = String(path[0]);
    if (RESERVED_EDITOR_VAR_KEYS.has(rootKey)) return;

    // 若目标根键是尚未落盘的组件默认变量，先用当前组件参数快照初始化，再按路径覆写
    const baseVars: Record<string, unknown> = { ...defaultVars };
    if (baseVars[rootKey] === undefined && blockByName.has(rootKey)) {
      baseVars[rootKey] = { ...blockByName.get(rootKey)!.params };
    }

    const nextVars = setNestedVarPath(baseVars, path, nextVal);
    commitVarsUpdate(nextVars, rootKey, debounceHistory);
  };

  const handleDeletePath = (path: readonly (string | number)[]) => {
    if (path.length === 0) return;
    const rootKey = String(path[0]);
    if (RESERVED_EDITOR_VAR_KEYS.has(rootKey)) return;
    if (path.length === 1 && !blockByName.has(rootKey)) {
      onDeleteDefaultVar(node.id, rootKey);
      return;
    }

    const baseVars: Record<string, unknown> = { ...defaultVars };
    if (baseVars[rootKey] === undefined && blockByName.has(rootKey)) {
      baseVars[rootKey] = { ...blockByName.get(rootKey)!.params };
    }
    const nextVars = deleteNestedVarPath(baseVars, path);
    commitVarsUpdate(nextVars, rootKey, false);
  };

  const handleAddVar = () => {
    const segs = parseDotPath(newVarKey);
    if (segs.length === 0 || RESERVED_EDITOR_VAR_KEYS.has(segs[0])) return;
    const parsed = parseVarInputValue(newVarVal);
    handleSetPath(segs, parsed, false);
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
          {inputPorts.length === 0 && (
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
          {outputPorts.length === 0 && (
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
          <span className="text-[10px] text-slate-400">支持层级路径 · 联动组件参数</span>
        </div>
        <div className="space-y-1.5">
          {combinedVarEntries.length === 0 && (
            <div className="rounded bg-slate-50 px-2 py-1.5 text-[11px] text-slate-400">
              暂无变量，可添加标量或层级路径（如 config.retry）
            </div>
          )}
          {combinedVarEntries.map(({ key, value, badge }) => (
            <VarTreeNode
              key={key}
              label={key}
              value={value}
              path={[key]}
              depth={0}
              badge={badge}
              onSetPath={handleSetPath}
              onDeletePath={handleDeletePath}
            />
          ))}
        </div>
        <div className="mt-2 flex gap-1.5">
          <input
            type="text"
            value={newVarKey}
            onChange={(e) => setNewVarKey(e.target.value)}
            placeholder="变量名 / a.b"
            className="w-28 rounded border border-slate-200 px-2 py-1 font-mono text-[11px]"
          />
          <input
            type="text"
            value={newVarVal}
            onChange={(e) => setNewVarVal(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleAddVar();
            }}
            placeholder='默认值 / {} / []'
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
