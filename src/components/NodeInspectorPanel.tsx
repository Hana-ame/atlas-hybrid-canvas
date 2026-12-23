import { useEffect, useState } from 'react';
import { BookmarkPlus, Copy, Save, Trash2, X } from 'lucide-react';
import { canvasStore, useCanvasStore } from '../store/canvasStore';
import type { ContentBlockEditorMeta } from '../core/editor/blockEditorMeta';
import {
  appendFlowBlock,
  applyFlowDrop,
  deleteFlowBlock,
  duplicateFlowBlock,
  findPathByBlockKey,
  getBlockKey,
  patchFlowBlock,
  toFlowGrid,
  type FlowDropHint,
  type FlowPath,
} from '../core/editor/contentFlowOps';
import type {
  ContentFlowItem,
  EffectiveBlueprintNode,
  ScriptConsoleEntry,
  WidgetButtonSpec,
} from '../core/types';
import { BlockAddMenu } from './inspector/BlockAddMenu';
import { BlockPropertyEditor } from './inspector/BlockPropertyEditor';
import { ComponentFlowOutline } from './inspector/ComponentFlowOutline';
import { NodeAdvancedSection } from './inspector/NodeAdvancedSection';
import { NodePortsAndVarsSection } from './inspector/NodePortsAndVarsSection';

export type { ScriptConsoleEntry } from '../core/types';

interface NodeInspectorPanelProps {
  node: EffectiveBlueprintNode | null;
  scriptLogs?: ScriptConsoleEntry[];
  onClearScriptLogs?: (nodeId: string) => void;
  onClose: () => void;
  onPatchNode: (
    nodeId: string,
    patch: Partial<EffectiveBlueprintNode>,
    options?: { debounceHistory?: boolean }
  ) => void;
  onRunScriptRefresh: (nodeId: string) => void;
  onRunButton?: (nodeId: string, btn: WidgetButtonSpec) => void;
  busyButtonKey?: string | null;
  onUpdateDefaultVar: (nodeId: string, key: string, value: string) => void;
  onDeleteDefaultVar: (nodeId: string, key: string) => void;
  onDuplicateNode: (nodeId: string) => void;
  onDeleteNode: (nodeId: string) => void;
  onResetLocal: (nodeId: string) => void;
  onSaveAsTemplate: (node: EffectiveBlueprintNode) => void;
}

type InspectorTab = 'components' | 'ports' | 'advanced';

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
  const peerFocusByCid = useCanvasStore((s) => s.peerFocusByCid);
  const activeNodeId = node?.id ?? null;
  const [activeTab, setActiveTab] = useState<InspectorTab>('components');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [copiedJson, setCopiedJson] = useState(false);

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

  useEffect(() => {
    setActiveTab('components');
    setSelectedKey(null);
  }, [node?.id]);

  if (!node) return null;

  const renewOnChange =
    !node.dataLocked &&
    (node.computeMode ?? (node.workflow && Object.keys(node.workflow).length > 0 ? 'task' : 'reactive')) === 'reactive';

  const declaredContents: ContentFlowItem[] = Array.isArray(node.defaultVars?.contents)
    ? (node.defaultVars.contents as ContentFlowItem[])
    : [];
  const effectiveContents: ContentFlowItem[] = Array.isArray(node.effectiveVars?.contents)
    ? (node.effectiveVars.contents as ContentFlowItem[])
    : [];
  const activeContents = effectiveContents.length > 0 ? effectiveContents : declaredContents;
  const legacyBodyText = activeContents.length === 0 && node.body.trim() ? node.body : '';
  const bodyAsTextComponent: ContentFlowItem | null = legacyBodyText
    ? ({ type: 'text', text: legacyBodyText } as ContentFlowItem)
    : null;
  const flowItems: ContentFlowItem[] = bodyAsTextComponent ? [bodyAsTextComponent] : activeContents;
  const flowGrid = toFlowGrid(flowItems);
  const canDragBlocks = !bodyAsTextComponent;

  const resolvedSelectedPath: FlowPath | null =
    findPathByBlockKey(flowGrid, selectedKey) ?? (flowGrid[0]?.[0] ? [0, 0] : null);
  const selectedBlock = resolvedSelectedPath
    ? (flowGrid[resolvedSelectedPath[0]]?.[resolvedSelectedPath[1]] as unknown as Record<string, unknown> | undefined)
    : undefined;
  const resolvedSelectedKey =
    resolvedSelectedPath && selectedBlock ? getBlockKey(selectedBlock, resolvedSelectedPath) : null;

  const commitContents = (next: ContentFlowItem[], debounceHistory = false) => {
    onPatchNode(
      node.id,
      { defaultVars: { ...node.defaultVars, contents: next } },
      debounceHistory ? { debounceHistory: true } : undefined
    );
  };

  const handleAddBlock = (meta: ContentBlockEditorMeta) => {
    const stamp = Date.now().toString(36);
    const created = meta.createDefault(stamp);
    const { next, path } = appendFlowBlock(flowItems, created);
    commitContents(next);
    setSelectedKey(getBlockKey(created as unknown as Record<string, unknown>, path));
  };

  const handlePatchSelectedBlock = (patch: Record<string, unknown>, debounceHistory = false) => {
    if (!resolvedSelectedPath) return;
    if (bodyAsTextComponent && resolvedSelectedPath[0] === 0 && resolvedSelectedPath[1] === 0 && 'text' in patch) {
      onPatchNode(node.id, { body: String(patch.text ?? '') }, { debounceHistory: true });
      return;
    }
    const next = patchFlowBlock(flowItems, resolvedSelectedPath, patch);
    commitContents(next, debounceHistory);
    if ('id' in patch && typeof patch.id === 'string' && patch.id.trim()) {
      setSelectedKey(`id:${patch.id.trim()}`);
    }
  };

  const handleRemoveBlock = (path: FlowPath) => {
    if (bodyAsTextComponent && path[0] === 0 && path[1] === 0) {
      onPatchNode(node.id, { body: '' });
      setSelectedKey(null);
      return;
    }
    commitContents(deleteFlowBlock(flowItems, path));
  };

  const handleDuplicateSelected = () => {
    if (!resolvedSelectedPath) return;
    const res = duplicateFlowBlock(flowItems, resolvedSelectedPath, Date.now().toString(36));
    if (!res) return;
    commitContents(res.next);
    const nextGrid = toFlowGrid(res.next);
    const cloned = nextGrid[res.path[0]]?.[res.path[1]] as unknown as Record<string, unknown> | undefined;
    if (cloned) setSelectedKey(getBlockKey(cloned, res.path));
  };

  const handleApplyDrop = (src: FlowPath, hint: FlowDropHint) => {
    commitContents(applyFlowDrop(flowItems, src, hint));
  };

  const handleCopyJson = () => {
    const json = JSON.stringify(node, null, 2);
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(json);
    }
    setCopiedJson(true);
    setTimeout(() => setCopiedJson(false), 1600);
  };

  const totalBlocks = flowGrid.reduce((acc, r) => acc + r.length, 0);

  return (
    <aside className="pointer-events-auto absolute top-3 right-3 bottom-16 z-30 flex w-[380px] flex-col rounded-2xl border border-slate-200 bg-white/98 shadow-xl backdrop-blur max-md:top-auto max-md:right-2 max-md:bottom-2 max-md:left-2 max-md:h-[64vh] max-md:w-auto">
      {/* 顶部基础信息 + 色点 + 标签页（对齐极简编辑窗口） */}
      <div className="space-y-3 border-b border-slate-100 px-4 pt-3.5 pb-3">
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={node.category ?? ''}
            onChange={(e) => onPatchNode(node.id, { category: e.target.value }, { debounceHistory: true })}
            placeholder="分类"
            className="w-24 shrink-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 outline-none placeholder:text-slate-400 focus:border-blue-500"
          />
          <input
            type="text"
            value={node.title}
            onChange={(e) => onPatchNode(node.id, { title: e.target.value }, { debounceHistory: true })}
            placeholder="名称"
            className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900 outline-none placeholder:text-slate-400 focus:border-blue-500"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭编辑面板"
            className="shrink-0 rounded-md p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {COLOR_PALETTE.map((hex) => {
              const active = (node.color ?? '').toLowerCase() === hex.toLowerCase();
              return (
                <button
                  key={hex}
                  type="button"
                  title={hex}
                  aria-label={hex}
                  aria-pressed={active}
                  onClick={() => onPatchNode(node.id, { color: hex })}
                  className="flex h-5 w-5 items-center justify-center rounded-full transition-transform hover:scale-110"
                  style={{ backgroundColor: hex }}
                >
                  {active && (
                    <svg
                      viewBox="0 0 12 12"
                      className="h-3 w-3"
                      fill="none"
                      stroke="#ffffff"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M2.5 6.2 4.8 8.5 9.5 3.6" />
                    </svg>
                  )}
                </button>
              );
            })}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <span
              className="text-[11px] text-slate-500"
              title="开：上游变动后自动重算；关：开启数据锁，上游变动不自动重算也不覆写输出"
            >
              自动重算
            </span>
            <button
              type="button"
              role="switch"
              aria-label="上游变动时自动重算"
              aria-checked={renewOnChange}
              onClick={() =>
                onPatchNode(
                  node.id,
                  renewOnChange
                    ? { computeMode: 'task', dataLocked: true }
                    : { computeMode: 'reactive', dataLocked: false, stale: false }
                )
              }
              className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                renewOnChange ? 'bg-blue-600' : 'bg-slate-300'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
                  renewOnChange ? 'translate-x-4.5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1 text-xs font-medium">
          {(
            [
              { id: 'components' as const, label: `组件 (${totalBlocks})` },
              { id: 'ports' as const, label: '端口与变量' },
              { id: 'advanced' as const, label: scriptLogs.length > 0 ? `高级 (${scriptLogs.length})` : '高级' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`rounded-lg py-1.5 transition-all ${
                activeTab === tab.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* 主内容区 */}
      <div className="flex-1 overflow-y-auto px-4 py-3 text-xs">
        {editingPeers.length > 0 && (
          <div className="mb-3 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800">
            协作者（{editingPeers.join(', ')}）正在编辑此节点，同字段后写会覆盖先写。
          </div>
        )}

        {activeTab === 'components' && (
          <div>
            <BlockAddMenu onAddBlock={handleAddBlock} />

            <ComponentFlowOutline
              flowItems={flowItems}
              flowGrid={flowGrid}
              canDragBlocks={canDragBlocks}
              selectedKey={resolvedSelectedKey}
              onSelectKey={setSelectedKey}
              onRemoveBlock={handleRemoveBlock}
              onApplyDrop={handleApplyDrop}
            />

            {resolvedSelectedPath && selectedBlock && (
              <BlockPropertyEditor
                block={selectedBlock}
                path={resolvedSelectedPath}
                rowLength={flowGrid[resolvedSelectedPath[0]]?.length ?? 1}
                canMergeUp={resolvedSelectedPath[0] > 0}
                isLegacyBody={Boolean(bodyAsTextComponent)}
                onPatchBlock={handlePatchSelectedBlock}
                onDuplicate={handleDuplicateSelected}
                onRemove={() => handleRemoveBlock(resolvedSelectedPath)}
              />
            )}
          </div>
        )}

        {activeTab === 'ports' && (
          <NodePortsAndVarsSection
            node={node}
            onPatchNode={onPatchNode}
            onUpdateDefaultVar={onUpdateDefaultVar}
            onDeleteDefaultVar={onDeleteDefaultVar}
          />
        )}

        {activeTab === 'advanced' && (
          <NodeAdvancedSection
            node={node}
            scriptLogs={scriptLogs}
            onPatchNode={onPatchNode}
            onRunScriptRefresh={onRunScriptRefresh}
            onClearScriptLogs={onClearScriptLogs}
          />
        )}
      </div>

      {/* 底部操作栏：左侧快捷图标，右侧复制 JSON */}
      <div className="flex items-center justify-between gap-2 border-t border-slate-100 px-4 py-2.5">
        <div className="flex items-center gap-1">
          <button
            type="button"
            title="存为模板"
            aria-label="存为模板"
            onClick={() => onSaveAsTemplate(node)}
            className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-blue-600"
          >
            <BookmarkPlus className="h-4 w-4" />
          </button>
          <button
            type="button"
            title="复制节点"
            aria-label="复制节点"
            onClick={() => onDuplicateNode(node.id)}
            className="rounded-md p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-800"
          >
            <Copy className="h-4 w-4" />
          </button>
          {(node.hasLocalOverride || node.hasRuntimeVars) && (
            <button
              type="button"
              title="保存到后端"
              aria-label="保存到后端"
              onClick={() => onResetLocal(node.id)}
              className="rounded-md p-1.5 text-amber-600 transition-colors hover:bg-amber-50"
            >
              <Save className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            title="删除节点"
            aria-label="删除节点"
            onClick={() => onDeleteNode(node.id)}
            className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>

        <button
          type="button"
          onClick={handleCopyJson}
          className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
        >
          {copiedJson ? '已复制' : '复制 JSON'}
        </button>
      </div>
    </aside>
  );
}
