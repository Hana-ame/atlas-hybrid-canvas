/**
 * @file src/core/editor/cardMergeOps.ts
 * @description 纯 core 多卡合并引擎：将多张选中的卡片合并为一张统一卡片，
 * 自动去重组件 ID 与变量名、合并 defaultVars、保留外部边界出入口并重连外部连线。
 */
import type {
  AnyContentBlock,
  BlueprintEdge,
  BlueprintNode,
  ContentFlowItem,
  EffectiveBlueprintNode,
  NodePortSpec,
} from '../types';
import {
  extractBlockParamSnapshot,
  generateUniqueBlockName,
  getBlockVarName,
  isPlainObject,
  listIndexedBlockVars,
} from './blockVarSync';
import { fromFlowGrid, toFlowGrid } from './contentFlowOps';

export interface MergeSelectedCardsParams {
  selectedIds: readonly string[];
  nodes: Record<string, BlueprintNode>;
  effectiveNodes?: Record<string, EffectiveBlueprintNode>;
  edges: Record<string, BlueprintEdge>;
  selfCid: string;
  stamp?: string;
}

export interface MergeSelectedCardsResult {
  mergedNode: BlueprintNode;
  nextNodes: Record<string, BlueprintNode>;
  nextEdges: Record<string, BlueprintEdge>;
  removedIds: string[];
  rewiredEdgeCount: number;
}

const RESERVED_KEYS = new Set(['contents']);

function cloneBlock(b: AnyContentBlock): Record<string, unknown> {
  return JSON.parse(JSON.stringify(b)) as Record<string, unknown>;
}

/** 将多张选中的卡片合并为一张统一卡片（纯函数，不修改入参） */
export function mergeSelectedCards(params: MergeSelectedCardsParams): MergeSelectedCardsResult | null {
  const { selectedIds, nodes, effectiveNodes, edges, selfCid } = params;
  const stamp = params.stamp ?? Date.now().toString(36);
  const selectedSet = new Set(selectedIds.filter((id) => Boolean(nodes[id])));
  if (selectedSet.size < 2) return null;

  const orderedNodes = Array.from(selectedSet)
    .map((id) => nodes[id])
    .sort((a, b) => (a.y !== b.y ? a.y - b.y : a.x - b.x));

  const primary = orderedNodes[0];
  const mergedId = `merged-${stamp}`;

  const minX = Math.min(...orderedNodes.map((n) => n.x));
  const minY = Math.min(...orderedNodes.map((n) => n.y));
  const maxWidth = Math.max(...orderedNodes.map((n) => n.width || 300), 320);
  const totalHeight = Math.min(
    720,
    Math.max(240, orderedNodes.reduce((acc, n) => acc + Math.min(n.height || 180, 260), 0) - (orderedNodes.length - 1) * 32)
  );

  const mergedGrid: AnyContentBlock[][] = [];
  const mergedDefaultVars: Record<string, unknown> = {};
  const usedBlockIds = new Set<string>();
  const usedVarNames = new Set<string>(RESERVED_KEYS);

  const allocUniqueBlockId = (rawId: string, type: string): string => {
    const base = rawId.trim() || `${type}-${stamp}`;
    if (!usedBlockIds.has(base)) {
      usedBlockIds.add(base);
      return base;
    }
    let idx = 2;
    while (usedBlockIds.has(`${base}_${idx}`)) idx += 1;
    const next = `${base}_${idx}`;
    usedBlockIds.add(next);
    return next;
  };

  const allocUniqueVarName = (preferred: string, type: string): string => {
    const clean = preferred.trim();
    if (clean && !usedVarNames.has(clean)) {
      usedVarNames.add(clean);
      return clean;
    }
    if (clean) {
      let idx = 2;
      while (usedVarNames.has(`${clean}_${idx}`)) idx += 1;
      const next = `${clean}_${idx}`;
      usedVarNames.add(next);
      return next;
    }
    const generated = generateUniqueBlockName(
      fromFlowGrid(mergedGrid),
      type,
      Object.fromEntries(Array.from(usedVarNames).map((k) => [k, true]))
    );
    usedVarNames.add(generated);
    return generated;
  };

  for (const baseNode of orderedNodes) {
    const eff = effectiveNodes?.[baseNode.id];
    const srcVars = (eff?.defaultVars ?? baseNode.defaultVars ?? {}) as Record<string, unknown>;
    const rawContents: ContentFlowItem[] = Array.isArray(srcVars.contents)
      ? (srcVars.contents as ContentFlowItem[])
      : [];

    const flowItems: ContentFlowItem[] =
      rawContents.length > 0
        ? rawContents
        : baseNode.body.trim()
          ? [{ type: 'text', text: baseNode.body.trim() }]
          : [];

    const indexed = listIndexedBlockVars(flowItems, srcVars);
    const oldCompNames = new Set(indexed.map((e) => e.name));
    const grid = toFlowGrid(flowItems);

    for (let r = 0; r < grid.length; r++) {
      const nextRow: AnyContentBlock[] = [];
      for (let c = 0; c < grid[r].length; c++) {
        const cloned = cloneBlock(grid[r][c]);
        const type = String(cloned.type ?? 'comp');
        const oldName = getBlockVarName(cloned) || indexed.find((e) => e.path[0] === r && e.path[1] === c)?.name || '';
        const newName = allocUniqueVarName(oldName, type);

        if (typeof cloned.id === 'string' && cloned.id.trim()) {
          cloned.id = allocUniqueBlockId(cloned.id, type);
        } else if (type !== 'text') {
          cloned.id = allocUniqueBlockId(`${type}-${stamp}`, type);
        }
        cloned.name = newName;

        const prevVarVal = oldName ? srcVars[oldName] : undefined;
        const snapshot = extractBlockParamSnapshot(cloned);
        mergedDefaultVars[newName] = isPlainObject(prevVarVal)
          ? { ...snapshot, ...JSON.parse(JSON.stringify(prevVarVal)) }
          : snapshot;

        nextRow.push(cloned as unknown as AnyContentBlock);
      }
      if (nextRow.length > 0) mergedGrid.push(nextRow);
    }

    // 合并非组件自定义变量
    for (const [k, v] of Object.entries(srcVars)) {
      if (RESERVED_KEYS.has(k) || oldCompNames.has(k)) continue;
      if (!usedVarNames.has(k)) {
        usedVarNames.add(k);
        mergedDefaultVars[k] = JSON.parse(JSON.stringify(v));
      } else {
        const fallbackKey = allocUniqueVarName(k, 'var');
        mergedDefaultVars[fallbackKey] = JSON.parse(JSON.stringify(v));
      }
    }
  }

  mergedDefaultVars.contents = fromFlowGrid(mergedGrid);

  // 合并外部边界出入口并重连外部连线（内部连线自动吸收移除）
  const mergedInputPorts: NodePortSpec[] = [];
  const mergedOutputPorts: NodePortSpec[] = [];
  const inputPortMap = new Map<string, string>(); // `${oldNodeId}\0${oldPortId}` -> newPortId
  const outputPortMap = new Map<string, string>();
  const usedInIds = new Set<string>();
  const usedOutIds = new Set<string>();

  const allocPortId = (rawId: string, prefix: string, used: Set<string>): string => {
    const base = rawId.trim() || `${prefix}-${used.size + 1}`;
    if (!used.has(base)) {
      used.add(base);
      return base;
    }
    let idx = 2;
    while (used.has(`${base}-${idx}`)) idx += 1;
    const next = `${base}-${idx}`;
    used.add(next);
    return next;
  };

  for (const n of orderedNodes) {
    for (const p of n.inputPorts ?? []) {
      const nextId = allocPortId(p.id, 'in', usedInIds);
      inputPortMap.set(`${n.id}\0${p.id}`, nextId);
      mergedInputPorts.push({ id: nextId, label: p.label ?? nextId });
    }
    for (const p of n.outputPorts ?? []) {
      const nextId = allocPortId(p.id, 'out', usedOutIds);
      outputPortMap.set(`${n.id}\0${p.id}`, nextId);
      mergedOutputPorts.push({ id: nextId, label: p.label ?? nextId });
    }
  }

  const nextEdges: Record<string, BlueprintEdge> = {};
  let rewiredEdgeCount = 0;

  for (const [eid, edge] of Object.entries(edges)) {
    const srcIn = selectedSet.has(edge.source);
    const tgtIn = selectedSet.has(edge.target);
    if (srcIn && tgtIn) {
      // 内部连线在合并后自动消化
      continue;
    }
    if (!srcIn && !tgtIn) {
      nextEdges[eid] = edge;
      continue;
    }
    const updated: BlueprintEdge = { ...edge };
    if (srcIn) {
      const mappedHandle = edge.sourceHandle
        ? outputPortMap.get(`${edge.source}\0${edge.sourceHandle}`)
        : undefined;
      updated.source = mergedId;
      if (mappedHandle) {
        updated.sourceHandle = mappedHandle;
      } else if (edge.sourceHandle) {
        const createdId = allocPortId(edge.sourceHandle, 'out', usedOutIds);
        outputPortMap.set(`${edge.source}\0${edge.sourceHandle}`, createdId);
        mergedOutputPorts.push({ id: createdId, label: edge.sourceHandle });
        updated.sourceHandle = createdId;
      }
      rewiredEdgeCount += 1;
    }
    if (tgtIn) {
      const mappedHandle = edge.targetHandle
        ? inputPortMap.get(`${edge.target}\0${edge.targetHandle}`)
        : undefined;
      updated.target = mergedId;
      if (mappedHandle) {
        updated.targetHandle = mappedHandle;
      } else if (edge.targetHandle) {
        const createdId = allocPortId(edge.targetHandle, 'in', usedInIds);
        inputPortMap.set(`${edge.target}\0${edge.targetHandle}`, createdId);
        mergedInputPorts.push({ id: createdId, label: edge.targetHandle });
        updated.targetHandle = createdId;
      }
      rewiredEdgeCount += 1;
    }
    nextEdges[eid] = updated;
  }

  const mergedTitle =
    orderedNodes.length === 2
      ? `${orderedNodes[0].title} + ${orderedNodes[1].title}`
      : `${primary.title} 等 ${orderedNodes.length} 张合并卡`;

  const mergedNode: BlueprintNode = {
    id: mergedId,
    x: minX,
    y: minY,
    width: maxWidth,
    height: totalHeight,
    title: mergedTitle,
    body: '',
    color: primary.color,
    category: primary.category ?? 'MERGE',
    locked: false,
    defaultVars: mergedDefaultVars,
    buttons: [],
    inputPorts: mergedInputPorts,
    outputPorts: mergedOutputPorts,
    rev: 1,
    cid: selfCid,
  };

  const nextNodes: Record<string, BlueprintNode> = {};
  for (const [id, n] of Object.entries(nodes)) {
    if (!selectedSet.has(id)) nextNodes[id] = n;
  }
  nextNodes[mergedId] = mergedNode;

  return {
    mergedNode,
    nextNodes,
    nextEdges,
    removedIds: Array.from(selectedSet),
    rewiredEdgeCount,
  };
}
