import { canvasStore, useCanvasStore } from '../store/canvasStore';
import { useEffect, useRef, useState, type DragEvent as ReactDragEvent } from 'react';
import { BookmarkPlus, Copy, GripVertical, Plus, Save, Trash2, X } from 'lucide-react';
import { FN_BUILTIN_PRESETS, findFnBuiltinPreset } from '../core/runtime/fnBuiltins';
import type { AnyContentBlock, ContentFlowItem, EffectiveBlueprintNode, ScriptConsoleEntry, WidgetButtonSpec } from '../core/types';

export type { ScriptConsoleEntry } from '../core/types';

interface NodeInspectorPanelProps {
  node: EffectiveBlueprintNode | null;
  scriptLogs?: ScriptConsoleEntry[];
  onClearScriptLogs?: (nodeId: string) => void;
  onClose: () => void;
  onPatchNode: (nodeId: string, patch: Partial<EffectiveBlueprintNode>) => void;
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

/** 统一组件声明拖拽落点：行前/行后独立成行、行内前后并入同一行、追加到虚线行末尾 */
type DropHint =
  | { kind: 'row-before'; row: number }
  | { kind: 'row-after'; row: number }
  | { kind: 'in-row-before'; row: number; col: number }
  | { kind: 'in-row-after'; row: number; col: number }
  | { kind: 'row-append'; row: number };

export function NodeInspectorPanel({
  node,
  scriptLogs = [],
  onClearScriptLogs,
  onClose,
  onPatchNode,
  onRunScriptRefresh,
  onRunButton,
  busyButtonKey,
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
  const [dragPath, setDragPath] = useState<[number, number] | null>(null);
  const [dropHint, setDropHint] = useState<DropHint | null>(null);
  const [mergeZoneOver, setMergeZoneOver] = useState(false);
  const dragPathRef = useRef<[number, number] | null>(null);

  useEffect(() => {
    setLogFilter('all');
    setNewVarKey('');
    setNewVarVal('');
    dragPathRef.current = null;
    setDragPath(null);
    setDropHint(null);
    setMergeZoneOver(false);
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

  // 统一组件声明：以卡片实际生效的组件为准（含运行时产出的组件），没有时才回退到默认声明/正文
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
  // 二维网格模型：每个元素是一行；行内多个组件即并排在同一行（虚线框），单组件行渲染为独立组件
  const flowGrid: AnyContentBlock[][] = flowItems.map((item) => (Array.isArray(item) ? [...item] : [item]));
  const canDragBlocks = !bodyAsTextComponent;
  const updateContents = (next: ContentFlowItem[]) => {
    onPatchNode(node.id, { defaultVars: { ...node.defaultVars, contents: next } });
  };
  const commitGrid = (grid: AnyContentBlock[][]) => {
    updateContents(grid.map((row) => (row.length === 1 ? row[0] : row)) as ContentFlowItem[]);
  };
  const updateFlowBlock = (path: [number, number], patch: Record<string, unknown>) => {
    const [r, c] = path;
    // 旧节点只有 body 时，文本组件直接编辑 body，避免丢正文
    if (bodyAsTextComponent && r === 0 && c === 0 && 'text' in patch) {
      onPatchNode(node.id, { body: String(patch.text ?? '') });
      return;
    }
    if (!flowGrid[r]?.[c]) return;
    const grid = flowGrid.map((row) => [...row]);
    grid[r][c] = { ...grid[r][c], ...patch } as AnyContentBlock;
    commitGrid(grid);
  };
  const removeFlowBlock = (path: [number, number]) => {
    const [r, c] = path;
    if (bodyAsTextComponent && r === 0 && c === 0) {
      onPatchNode(node.id, { body: '' });
      return;
    }
    if (!flowGrid[r]?.[c]) return;
    const grid = flowGrid.map((row) => [...row]);
    grid[r].splice(c, 1);
    commitGrid(grid.filter((row) => row.length > 0));
  };
  const addFlowBlock = (kind: 'text' | 'button' | 'input') => {
    const stamp = Date.now().toString(36);
    const block =
      kind === 'text'
        ? { type: 'text', text: '新内容' }
        : kind === 'button'
          ? {
              type: 'button',
              id: `btn-${stamp}`,
              label: '新按钮',
              variant: 'primary',
              code: `vars.clickedAt = lib.now();`,
            }
          : { type: 'input', id: `input-${stamp}`, bind: `field_${stamp}`, placeholder: '请输入' };
    updateContents([...flowItems, block as ContentFlowItem]);
  };

  // 拖拽落地：先按引用找到落点组件，再从原位置移除并插入目标位置（拖动组件自身为落点时保持原位）
  const applyDrop = (src: [number, number], hint: DropHint) => {
    const grid = flowGrid.map((row) => [...row]);
    const [sr, sc] = src;
    const moved = grid[sr]?.[sc];
    if (!moved) return;
    const rowBlocks = grid[hint.row] ?? [];
    const anchor =
      hint.kind === 'in-row-before' || hint.kind === 'in-row-after'
        ? grid[hint.row]?.[hint.col]
        : rowBlocks.find((b) => b !== moved);
    if (!anchor) return;
    grid[sr].splice(sc, 1);
    if (grid[sr].length === 0) grid.splice(sr, 1);
    let anchorRow = -1;
    let anchorCol = -1;
    for (let i = 0; i < grid.length && anchorRow < 0; i++) {
      const j = grid[i].indexOf(anchor);
      if (j >= 0) {
        anchorRow = i;
        anchorCol = j;
      }
    }
    if (anchorRow < 0) return;
    if (hint.kind === 'in-row-before') grid[anchorRow].splice(anchorCol, 0, moved);
    else if (hint.kind === 'in-row-after') grid[anchorRow].splice(anchorCol + 1, 0, moved);
    else if (hint.kind === 'row-append') grid[anchorRow].push(moved);
    else grid.splice(hint.kind === 'row-before' ? anchorRow : anchorRow + 1, 0, [moved]);
    commitGrid(grid);
  };
  const resolveBlockDrop = (e: ReactDragEvent<HTMLDivElement>, row: number, col: number, rowLen: number): DropHint => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
    const relY = (e.clientY - rect.top) / Math.max(1, rect.height);
    if (rowLen > 1) {
      return { kind: relX < 0.5 ? 'in-row-before' : 'in-row-after', row, col };
    }
    if (relY < 0.28) return { kind: 'row-before', row };
    if (relY > 0.72) return { kind: 'row-after', row };
    // 独立组件的中间区域：与它并成同一行（形成虚线框）
    return { kind: relX < 0.5 ? 'in-row-before' : 'in-row-after', row, col };
  };
  const endDrag = () => {
    dragPathRef.current = null;
    setDragPath(null);
    setDropHint(null);
    setMergeZoneOver(false);
  };
  const handleBlockDragStart = (e: ReactDragEvent<HTMLSpanElement>, row: number, col: number) => {
    dragPathRef.current = [row, col];
    setDragPath([row, col]);
    e.dataTransfer.effectAllowed = 'move';
    try {
      e.dataTransfer.setData('text/plain', `${row},${col}`);
    } catch {
      // 个别环境禁止写入拖拽数据，忽略即可
    }
    e.stopPropagation();
  };
  const handleBlockDragOver = (e: ReactDragEvent<HTMLDivElement>, row: number, col: number, rowLen: number) => {
    if (!dragPathRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    setDropHint(resolveBlockDrop(e, row, col, rowLen));
  };
  const handleBlockDrop = (e: ReactDragEvent<HTMLDivElement>, row: number, col: number, rowLen: number) => {
    const src = dragPathRef.current;
    if (!src) return;
    e.preventDefault();
    e.stopPropagation();
    const hint = resolveBlockDrop(e, row, col, rowLen);
    endDrag();
    applyDrop(src, hint);
  };
  const handleRowDragOver = (e: ReactDragEvent<HTMLDivElement>, row: number) => {
    if (!dragPathRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    setDropHint({ kind: 'row-append', row });
  };
  const handleRowDrop = (e: ReactDragEvent<HTMLDivElement>, row: number) => {
    const src = dragPathRef.current;
    if (!src) return;
    e.preventDefault();
    e.stopPropagation();
    endDrag();
    applyDrop(src, { kind: 'row-append', row });
  };
  const handleRowEdgeDragOver = (e: ReactDragEvent<HTMLDivElement>, row: number) => {
    if (!dragPathRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    setDropHint({ kind: 'row-before', row });
  };
  const handleRowEdgeDrop = (e: ReactDragEvent<HTMLDivElement>, row: number) => {
    const src = dragPathRef.current;
    if (!src) return;
    e.preventDefault();
    e.stopPropagation();
    endDrag();
    applyDrop(src, { kind: 'row-before', row });
  };
  const handleTailDragOver = (e: ReactDragEvent<HTMLDivElement>, lastRow: number) => {
    if (!dragPathRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    setDropHint({ kind: 'row-after', row: lastRow });
  };
  const handleTailDrop = (e: ReactDragEvent<HTMLDivElement>, lastRow: number) => {
    const src = dragPathRef.current;
    if (!src) return;
    e.preventDefault();
    e.stopPropagation();
    endDrag();
    applyDrop(src, { kind: 'row-after', row: lastRow });
  };
  // 底部虚线框：把按钮拖进来，与已有按钮并成同一行（水平排列）
  const handleMergeZoneDragOver = (e: ReactDragEvent<HTMLDivElement>) => {
    const src = dragPathRef.current;
    if (!src) return;
    const block = flowGrid[src[0]]?.[src[1]];
    if (!block || block.type !== 'button') return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    setDropHint(null);
    setMergeZoneOver(true);
  };
  const handleMergeZoneDrop = (e: ReactDragEvent<HTMLDivElement>) => {
    const src = dragPathRef.current;
    if (!src) return;
    e.preventDefault();
    e.stopPropagation();
    const moved = flowGrid[src[0]]?.[src[1]];
    endDrag();
    if (!moved || moved.type !== 'button') return;
    const [sr, sc] = src;
    const grid = flowGrid.map((row) => [...row]);
    if (!grid[sr]?.[sc]) return;
    grid[sr].splice(sc, 1);
    if (grid[sr].length === 0) grid.splice(sr, 1);
    // 优先并入末尾已有的一行（或最后一个独立按钮所在的块），否则放到末尾
    let target = -1;
    for (let i = grid.length - 1; i >= 0; i--) {
      const row = grid[i];
      if (row.length >= 2 || (row.length === 1 && row[0]?.type === 'button')) {
        target = i;
        break;
      }
    }
    if (target >= 0) grid[target].push(moved);
    else grid.push([moved]);
    commitGrid(grid);
  };

  const BLOCK_LABEL: Record<string, string> = {
    text: '文字',
    button: '按钮',
    input: '输入框',
    textarea: '多行输入',
    slider: '拖动条',
    pad2d: '二维面板',
    image: '图片',
    video: '视频',
    pdf: '文档',
    api_poller: '接口轮询',
    mailbox: '信箱',
    pi_agent: '智能助手',
    image_button: '图像按钮',
    git_gateway: '代码仓库',
    plugin: '扩展控件',
  };
  const BUTTON_VARIANTS = [
    { value: 'primary', swatch: '#0f172a', label: '深色' },
    { value: 'secondary', swatch: '#f1f5f9', label: '浅灰色' },
    { value: 'success', swatch: '#047857', label: '绿色' },
    { value: 'danger', swatch: '#be123c', label: '红色' },
  ] as const;
  const renderDeclaredBlock = (block: Record<string, unknown>, path: [number, number]) => {
    const type = String(block.type ?? '');
    const key = `decl-${path.join('-')}`;
    const [row, col] = path;
    const rowLen = flowGrid[row]?.length ?? 1;
    const dragging = dragPath?.[0] === row && dragPath?.[1] === col;
    const hint = dropHint;
    const mergeTarget =
      !dragging &&
      rowLen === 1 &&
      Boolean(hint && (hint.kind === 'in-row-before' || hint.kind === 'in-row-after') && hint.row === row);
    const lineLeft = !dragging && hint?.kind === 'in-row-before' && hint.row === row && hint.col === col;
    const lineRight = !dragging && hint?.kind === 'in-row-after' && hint.row === row && hint.col === col;
    const lineTop = !dragging && hint?.kind === 'row-before' && hint.row === row && col === 0;
    const lineBottom = !dragging && hint?.kind === 'row-after' && hint.row === row && col === rowLen - 1;
    return (
      <div
        key={key}
        onDragOver={(e) => handleBlockDragOver(e, row, col, rowLen)}
        onDrop={(e) => handleBlockDrop(e, row, col, rowLen)}
        className={`relative rounded-md border bg-slate-50/80 p-2 transition-all ${
          dragging
            ? 'border-blue-400 opacity-45'
            : mergeTarget
              ? 'border-blue-500 bg-blue-50 ring-2 ring-blue-300'
              : 'border-slate-200'
        }`}
      >
        {lineLeft && <span className="pointer-events-none absolute inset-y-1 -left-[3px] w-0.5 rounded bg-blue-500" />}
        {lineRight && <span className="pointer-events-none absolute inset-y-1 -right-[3px] w-0.5 rounded bg-blue-500" />}
        {lineTop && <span className="pointer-events-none absolute inset-x-0 -top-[5px] h-0.5 rounded bg-blue-500" />}
        {lineBottom && <span className="pointer-events-none absolute inset-x-0 -bottom-[5px] h-0.5 rounded bg-blue-500" />}
        <div className="flex items-center gap-1.5">
          {canDragBlocks && (
            <span
              draggable
              title="按住拖动排序；拖到其他按钮中间或虚线框可并成一行，拖到分隔线处恢复单独一行"
              aria-label="拖动组件"
              onDragStart={(e) => handleBlockDragStart(e, row, col)}
              onDragEnd={endDrag}
              className="shrink-0 cursor-grab rounded p-0.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-600 active:cursor-grabbing"
            >
              <GripVertical className="h-3.5 w-3.5" />
            </span>
          )}
          {type !== 'text' && (
            <span className="shrink-0 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
              {BLOCK_LABEL[type] ?? '控件'}
            </span>
          )}
          {type === 'text' && (
            <textarea
              rows={2}
              value={String(block.text ?? '')}
              onChange={(e) => updateFlowBlock(path, { text: e.target.value })}
              placeholder="输入内容"
              className="min-w-0 flex-1 resize-y rounded border border-slate-200 bg-white px-2 py-1 text-[11px] leading-relaxed text-slate-800 outline-none focus:border-blue-500"
            />
          )}
          {type === 'button' && (
            <input
              type="text"
              value={String(block.label ?? '')}
              onChange={(e) => updateFlowBlock(path, { label: e.target.value })}
              placeholder="按钮文字"
              className="min-w-0 flex-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-800 outline-none focus:border-blue-500"
            />
          )}
          {(type === 'input' || type === 'textarea') && (
            <input
              type="text"
              value={String(block.placeholder ?? '')}
              onChange={(e) => updateFlowBlock(path, { placeholder: e.target.value })}
              placeholder="输入提示文字"
              className="min-w-0 flex-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-800 outline-none focus:border-blue-500"
            />
          )}
          {type !== 'text' && type !== 'button' && type !== 'input' && type !== 'textarea' && (
            <span className="flex-1 text-[11px] text-slate-400">在画布上直接使用</span>
          )}
          <button
            type="button"
            onClick={() => removeFlowBlock(path)}
            className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
        {type === 'button' && (() => {
          const fnPath = typeof block.fnPath === 'string' ? block.fnPath.trim() : '';
          const useBuiltin = Boolean(fnPath);
          const selectedPreset = useBuiltin ? findFnBuiltinPreset(fnPath) : undefined;
          return (
            <div className="mt-1.5 space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="shrink-0 text-[10px] text-slate-500">按钮样式</span>
                <div role="group" aria-label="按钮样式" className="inline-flex items-center gap-1.5">
                  {BUTTON_VARIANTS.map((opt) => {
                    const active = String(block.variant ?? 'primary') === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        title={opt.label}
                        aria-label={opt.label}
                        aria-pressed={active}
                        onClick={() => updateFlowBlock(path, { variant: opt.value })}
                        className={`flex h-6 w-6 items-center justify-center rounded-md border transition-colors ${
                          active
                            ? 'border-blue-600 bg-blue-50 ring-2 ring-blue-200'
                            : 'border-slate-200 bg-white hover:border-slate-400'
                        }`}
                      >
                        <span
                          className="flex h-3.5 w-3.5 items-center justify-center rounded-sm border border-black/10 text-[9px] leading-none font-bold"
                          style={{
                            backgroundColor: opt.swatch,
                            color: opt.value === 'secondary' ? '#334155' : '#ffffff',
                          }}
                        >
                          {active ? '✓' : ''}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="shrink-0 text-[10px] text-slate-500">点击后运行</span>
                <div
                  role="group"
                  aria-label="点击后运行方式"
                  className="inline-flex overflow-hidden rounded border border-slate-300 text-[10px] font-medium"
                >
                  <button
                    type="button"
                    aria-pressed={!useBuiltin}
                    onClick={() => updateFlowBlock(path, { fnPath: undefined })}
                    className={`px-2 py-0.5 transition-colors ${
                      !useBuiltin ? 'bg-blue-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    自定义代码
                  </button>
                  <button
                    type="button"
                    aria-pressed={useBuiltin}
                    onClick={() => updateFlowBlock(path, { fnPath: fnPath || FN_BUILTIN_PRESETS[0]?.path })}
                    className={`border-l border-slate-300 px-2 py-0.5 transition-colors ${
                      useBuiltin ? 'bg-blue-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    内置函数
                  </button>
                </div>
              </div>

              {!useBuiltin ? (
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] text-slate-500">代码内容</span>
                    <span className="truncate text-[10px] text-slate-400">点击按钮时运行</span>
                  </div>
                  <textarea
                    rows={4}
                    value={String(block.code ?? '')}
                    onChange={(e) => updateFlowBlock(path, { code: e.target.value })}
                    placeholder="输入点击按钮后要运行的代码"
                    spellCheck={false}
                    className="w-full resize-y rounded border border-slate-200 bg-slate-900 px-2 py-1.5 font-mono text-[11px] leading-relaxed text-emerald-300 outline-none placeholder:text-slate-500 focus:border-blue-500"
                  />
                </div>
              ) : (
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="shrink-0 text-[10px] text-slate-500">内置函数</span>
                    <div role="group" aria-label="内置函数" className="inline-flex flex-wrap items-center gap-1">
                      {FN_BUILTIN_PRESETS.map((preset) => {
                        const active = fnPath === preset.path;
                        return (
                          <button
                            key={preset.path}
                            type="button"
                            title={preset.hint}
                            aria-pressed={active}
                            onClick={() => updateFlowBlock(path, { fnPath: preset.path })}
                            className={`rounded-md border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                              active
                                ? 'border-blue-600 bg-blue-50 text-blue-700 ring-1 ring-blue-200'
                                : 'border-slate-200 bg-white text-slate-600 hover:border-slate-400'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="rounded border border-slate-200 bg-white px-2 py-1 text-[10px] leading-relaxed text-slate-500">
                    {selectedPreset
                      ? selectedPreset.hint
                      : '当前选择的内置函数不在常用列表中，请在上方重新选择。'}
                  </div>
                </div>
              )}
            </div>
          );
        })()}
      </div>
    );
  };

  const handleAddVar = () => {
    const k = newVarKey.trim();
    if (!k) return;
    onUpdateDefaultVar(node.id, k, newVarVal);
    setNewVarKey('');
    setNewVarVal('');
  };

  const draggingButton = dragPath ? flowGrid[dragPath[0]]?.[dragPath[1]]?.type === 'button' : false;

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
            <div className="flex w-28 shrink-0 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2 py-1.5 focus-within:border-blue-500">
              <input
                type="text"
                value={node.category ?? ''}
                onChange={(e) => onPatchNode(node.id, { category: e.target.value })}
                placeholder="分类"
                className="min-w-0 flex-1 bg-transparent text-[11px] text-slate-900 outline-none placeholder:text-slate-400"
              />
            </div>
            <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2 py-1.5 focus-within:border-blue-500">
              <input
                type="text"
                value={node.title}
                onChange={(e) => onPatchNode(node.id, { title: e.target.value })}
                placeholder="名称"
                className="min-w-0 flex-1 bg-transparent text-xs text-slate-900 outline-none placeholder:text-slate-400"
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

          
          </div>

        {editingPeers.length > 0 && (
          <div className="rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800">
            协作者（{editingPeers.join(', ')}）正在编辑此节点，同字段后写会覆盖先写，请避免同时修改同一内容。
          </div>
        )}

        {/* 统一组件声明：文本也是组件，直接在界面增删改卡片组件 */}
        <div className="border-t border-slate-100 pt-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="font-semibold text-slate-800">统一组件声明</span>
            <div className="inline-flex overflow-hidden rounded border border-slate-300 text-[11px] font-medium text-slate-700">
              {([
                { kind: 'text' as const, label: '文字' },
                { kind: 'button' as const, label: '按钮' },
                { kind: 'input' as const, label: '输入框' },
              ]).map((item) => (
                <button
                  key={item.kind}
                  type="button"
                  onClick={() => addFlowBlock(item.kind)}
                  className="border-r border-slate-200 bg-white px-2 py-0.5 last:border-r-0 hover:bg-slate-50"
                >
                  ＋{item.label}
                </button>
              ))}
            </div>
          </div>
          {dragPath && (
            <div className="mb-1.5 rounded border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] text-blue-700">
              拖动调整顺序；拖到其他按钮中间或虚线框里可并成一行；拖到组件之间的分隔处恢复单独一行
            </div>
          )}
          <div className="flex flex-col">
            {flowItems.length === 0 && (
              <div className="rounded-md border border-dashed border-slate-200 bg-slate-50 px-2 py-2 text-center text-[11px] text-slate-400">
                还没有组件，点右上角添加文字、按钮或输入框
              </div>
            )}
            {flowItems.length > 0 && (
              <div
                onDragOver={(e) => handleRowEdgeDragOver(e, 0)}
                onDrop={(e) => handleRowEdgeDrop(e, 0)}
                className={`rounded transition-all ${dragPath ? 'h-2.5' : 'h-1.5'} ${
                  dropHint?.kind === 'row-before' && dropHint.row === 0
                    ? 'bg-blue-500'
                    : dragPath
                      ? 'bg-slate-100'
                      : ''
                }`}
              />
            )}
            {flowItems.map((item, i) => {
              const isRow = Array.isArray(item);
              const isLast = i === flowItems.length - 1;
              const rowHighlighted = dropHint?.kind === 'row-append' && dropHint.row === i;
              const gapActive = isLast
                ? dropHint?.kind === 'row-after' && dropHint.row === i
                : dropHint?.kind === 'row-before' && dropHint.row === i + 1;
              return (
                <div key={`decl-item-${i}`} className="flex flex-col">
                  {isRow ? (
                    <div
                      onDragOver={(e) => handleRowDragOver(e, i)}
                      onDrop={(e) => handleRowDrop(e, i)}
                      className={`flex items-stretch gap-1.5 rounded-md border border-dashed p-1.5 transition-colors ${
                        rowHighlighted
                          ? 'border-blue-500 bg-blue-50/70'
                          : dragPath
                            ? 'border-blue-300 bg-blue-50/30'
                            : 'border-slate-300 bg-slate-50/40'
                      }`}
                    >
                      {item.map((sub, j) => (
                        <div key={`decl-cell-${i}-${j}`} className="min-w-0 flex-1">
                          {renderDeclaredBlock(sub as unknown as Record<string, unknown>, [i, j])}
                        </div>
                      ))}
                    </div>
                  ) : (
                    renderDeclaredBlock(item as unknown as Record<string, unknown>, [i, 0])
                  )}
                  <div
                    onDragOver={(e) => (isLast ? handleTailDragOver(e, i) : handleRowEdgeDragOver(e, i + 1))}
                    onDrop={(e) => (isLast ? handleTailDrop(e, i) : handleRowEdgeDrop(e, i + 1))}
                    className={`rounded transition-all ${dragPath ? 'h-2.5' : 'h-1.5'} ${
                      gapActive ? 'bg-blue-500' : dragPath ? 'bg-slate-100' : ''
                    }`}
                  />
                </div>
              );
            })}
          </div>
          {flowItems.length > 0 && (
            <div
              onDragOver={handleMergeZoneDragOver}
              onDragLeave={() => setMergeZoneOver(false)}
              onDrop={handleMergeZoneDrop}
              className={`mt-1.5 flex items-center justify-center gap-1 rounded-md border border-dashed px-2 py-1.5 text-[11px] transition-colors ${
                mergeZoneOver
                  ? 'border-blue-500 bg-blue-100 text-blue-700'
                  : draggingButton
                    ? 'border-blue-400 bg-blue-50 text-blue-600'
                    : 'border-slate-300 bg-slate-50/40 text-slate-400'
              }`}
            >
              <Plus className="h-3 w-3" />
              把按钮拖到这里，和按钮并成一行
            </div>
          )}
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

        {/* 默认变量管理 */}
        <div className="border-t border-slate-100 pt-3">
          <div className="mb-2 font-semibold text-slate-800">节点变量</div>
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
            title="将当前画布内容保存并发布到后端蓝图，覆盖后端当前保存的版本"
            onClick={() => onResetLocal(node.id)}
            className="inline-flex items-center gap-1 rounded border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-900 hover:bg-amber-100"
          >
            <Save className="h-3.5 w-3.5" />
            保存到后端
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
