import { useEffect, useRef, useState, type FocusEvent } from 'react';
import { BookmarkPlus, Copy, Trash2, X } from 'lucide-react';
import { canvasStore, useCanvasStore } from '../../store/canvasStore';
import type { ContentBlockEditorMeta } from '../../core/editor/blockEditorMeta';
import {
  generateUniqueBlockName,
  listIndexedBlockVars,
  removeBlockVarFromDefaultVars,
  syncBlockPatchToDefaultVars,
} from '../../core/editor/blockVarSync';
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
} from '../../core/editor/contentFlowOps';
import type {
  ContentFlowItem,
  EffectiveBlueprintNode,
  ScriptConsoleEntry,
  WidgetButtonSpec,
} from '../../core/types';
import { BlockAddMenu } from './BlockAddMenu';
import { BlockPropertyEditor } from './BlockPropertyEditor';
import { ComponentFlowOutline } from './ComponentFlowOutline';
import { NodeAdvancedSection } from './NodeAdvancedSection';
import { NodePortsAndVarsSection } from './NodePortsAndVarsSection';

export type { ScriptConsoleEntry } from '../../core/types';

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

  const latestAutoSaveRef = useRef({
    id: node?.id ?? null,
    dirty: Boolean(node && (node.hasLocalOverride || node.hasRuntimeVars)),
    save: onResetLocal,
  });
  latestAutoSaveRef.current = {
    id: node?.id ?? null,
    dirty: Boolean(node && (node.hasLocalOverride || node.hasRuntimeVars)),
    save: onResetLocal,
  };

  useEffect(() => {
    const currentId = node?.id ?? null;
    if (!currentId) return;
    return () => {
      const cur = latestAutoSaveRef.current;
      if (cur.id === currentId && cur.dirty) {
        cur.save(currentId);
      }
    };
  }, [node?.id]);

  if (!node) return null;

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
    findPathByBlockKey(flowGrid, selectedKey);
  const selectedBlock = resolvedSelectedPath
    ? (flowGrid[resolvedSelectedPath[0]]?.[resolvedSelectedPath[1]] as unknown as Record<string, unknown> | undefined)
    : undefined;
  const resolvedSelectedKey =
    resolvedSelectedPath && selectedBlock ? getBlockKey(selectedBlock, resolvedSelectedPath) : null;

  const indexedBlocks = listIndexedBlockVars(flowItems, node.defaultVars);
  const selectedIndexed = resolvedSelectedPath
    ? indexedBlocks.find(
        (entry) =>
          entry.path[0] === resolvedSelectedPath[0] && entry.path[1] === resolvedSelectedPath[1]
      )
    : undefined;

  const commitDefaultVars = (
    nextVars: Record<string, unknown>,
    debounceHistory = false,
    extraPatch?: Partial<EffectiveBlueprintNode>
  ) => {
    onPatchNode(
      node.id,
      { ...(extraPatch ?? {}), defaultVars: nextVars },
      debounceHistory ? { debounceHistory: true } : undefined
    );
  };

  const commitContents = (next: ContentFlowItem[], debounceHistory = false) => {
    commitDefaultVars({ ...node.defaultVars, contents: next }, debounceHistory);
  };

  const handleAddBlock = (meta: ContentBlockEditorMeta) => {
    const stamp = Date.now().toString(36);
    const rawCreated = meta.createDefault(stamp);
    const uniqueName = generateUniqueBlockName(flowItems, meta.type, node.defaultVars);
    const created = {
      ...(rawCreated as unknown as Record<string, unknown>),
      name: uniqueName,
    } as unknown as ContentFlowItem;
    const { next, path } = appendFlowBlock(flowItems, created as never);
    const syncedVars = syncBlockPatchToDefaultVars(
      { ...node.defaultVars, contents: next },
      {},
      created as unknown as Record<string, unknown>
    );
    commitDefaultVars({ ...syncedVars, contents: next });
    setSelectedKey(getBlockKey(created as unknown as Record<string, unknown>, path));
  };

  const handlePatchSelectedBlock = (patch: Record<string, unknown>, debounceHistory = false) => {
    if (!resolvedSelectedPath || !selectedBlock) return;
    const prevBlock = selectedBlock;
    const resolvedName =
      typeof patch.name === 'string'
        ? patch.name.trim()
        : typeof prevBlock.name === 'string' && prevBlock.name.trim()
          ? prevBlock.name.trim()
          : (selectedIndexed?.name ?? generateUniqueBlockName(flowItems, String(prevBlock.type ?? 'comp'), node.defaultVars, resolvedSelectedPath));

    const effectivePatch: Record<string, unknown> = {
      ...patch,
      name: resolvedName,
    };

    if (bodyAsTextComponent && resolvedSelectedPath[0] === 0 && resolvedSelectedPath[1] === 0) {
      const promotedBlock: Record<string, unknown> = {
        ...prevBlock,
        ...effectivePatch,
      };
      const nextContents: ContentFlowItem[] = [promotedBlock as never];
      const syncedVars = syncBlockPatchToDefaultVars(
        { ...node.defaultVars, contents: nextContents },
        prevBlock,
        promotedBlock
      );
      const nextBody = 'text' in patch ? String(patch.text ?? '') : node.body;
      commitDefaultVars({ ...syncedVars, contents: nextContents }, debounceHistory, { body: nextBody });
      return;
    }

    const next = patchFlowBlock(flowItems, resolvedSelectedPath, effectivePatch);
    const nextGrid = toFlowGrid(next);
    const nextBlock =
      (nextGrid[resolvedSelectedPath[0]]?.[resolvedSelectedPath[1]] as unknown as Record<string, unknown>) ??
      { ...prevBlock, ...effectivePatch };
    const syncedVars = syncBlockPatchToDefaultVars(
      { ...node.defaultVars, contents: next },
      prevBlock,
      nextBlock
    );
    commitDefaultVars({ ...syncedVars, contents: next }, debounceHistory);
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
    const removed = flowGrid[path[0]]?.[path[1]] as unknown as Record<string, unknown> | undefined;
    const next = deleteFlowBlock(flowItems, path);
    const cleanedVars = removed
      ? removeBlockVarFromDefaultVars({ ...node.defaultVars, contents: next }, removed)
      : { ...node.defaultVars, contents: next };
    commitDefaultVars({ ...cleanedVars, contents: next });
  };

  const handleDuplicateSelected = () => {
    if (!resolvedSelectedPath) return;
    const res = duplicateFlowBlock(flowItems, resolvedSelectedPath, Date.now().toString(36));
    if (!res) return;
    const nextGrid = toFlowGrid(res.next);
    const cloned = nextGrid[res.path[0]]?.[res.path[1]] as unknown as Record<string, unknown> | undefined;
    if (cloned) {
      const uniqueName = generateUniqueBlockName(res.next, String(cloned.type ?? 'comp'), node.defaultVars, res.path);
      const namedNext = patchFlowBlock(res.next, res.path, { name: uniqueName });
      const namedCloned = { ...cloned, name: uniqueName };
      const syncedVars = syncBlockPatchToDefaultVars(
        { ...node.defaultVars, contents: namedNext },
        {},
        namedCloned
      );
      commitDefaultVars({ ...syncedVars, contents: namedNext });
      setSelectedKey(getBlockKey(namedCloned, res.path));
    } else {
      commitContents(res.next);
    }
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

  const handlePanelBlur = (e: FocusEvent<HTMLElement>) => {
    const nextTarget = e.relatedTarget as Node | null;
    if (nextTarget && e.currentTarget.contains(nextTarget)) return;
    if (node.hasLocalOverride || node.hasRuntimeVars) {
      onResetLocal(node.id);
    }
  };

  return (
    <aside
      onBlur={handlePanelBlur} className="pointer-events-auto absolute top-3 right-3 z-30 flex max-h-[calc(100vh-5rem)] w-[380px] flex-col rounded-2xl border border-slate-200 bg-white/98 shadow-xl backdrop-blur max-md:top-auto max-md:right-2 max-md:bottom-2 max-md:left-2 max-md:max-h-[64vh] max-md:w-auto">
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
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-xs">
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
              blockVarNames={Object.fromEntries(
                indexedBlocks.map((entry) => [`${entry.path[0]}:${entry.path[1]}`, entry.name])
              )}
              canDragBlocks={canDragBlocks}
              selectedKey={resolvedSelectedKey}
              onSelectKey={(key) => setSelectedKey((prev) => (prev === key ? null : key))}
              onRemoveBlock={handleRemoveBlock}
              onApplyDrop={handleApplyDrop}
            />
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
      {/* 左侧浮动组件属性编辑框（脱离 editor 滚动 DOM 流） */}
      {activeTab === 'components' && resolvedSelectedPath && selectedBlock && (
        <div
          data-floating-block-editor="true"
          className="pointer-events-auto absolute top-0 right-[calc(100%+12px)] z-40 flex max-h-[calc(100vh-5rem)] w-[340px] flex-col rounded-2xl border border-slate-200 bg-white/98 shadow-xl backdrop-blur max-md:right-0 max-md:bottom-[calc(100%+8px)] max-md:top-auto max-md:max-h-[48vh] max-md:w-full"
        >
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-3.5 py-2.5">
            <span className="truncate text-xs font-semibold text-slate-800">
              组件属性
              {selectedIndexed?.name ? (
                <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-normal text-slate-500">
                  {selectedIndexed.name}
                </span>
              ) : null}
            </span>
            <button
              type="button"
              onClick={() => setSelectedKey(null)}
              aria-label="关闭组件属性框"
              className="shrink-0 rounded-md p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-3.5 text-xs">
            <BlockPropertyEditor
              block={selectedBlock}
              path={resolvedSelectedPath}
              rowLength={flowGrid[resolvedSelectedPath[0]]?.length ?? 1}
              canMergeUp={resolvedSelectedPath[0] > 0}
              isLegacyBody={Boolean(bodyAsTextComponent)}
              suggestedName={selectedIndexed?.name}
              inputPorts={node.inputPorts}
              onPatchBlock={handlePatchSelectedBlock}
              onDuplicate={handleDuplicateSelected}
              onRemove={() => handleRemoveBlock(resolvedSelectedPath)}
            />
          </div>
        </div>
      )}

    </aside>
  );
}
