/**
 * @file semanticFlow.ts
 * @description 语义化端口 + 数据驱动 edge.name 传输 + Fan-In / Fan-Out + 悬空边隔离纯函数引擎。
 *
 * 规则：
 * 1. 节点端口具备语义名称（优先取 port.label，回退 port.id）。
 * 2. 上游节点设置输出口同名变量（如 set 出口1 = 1）时：
 *    - 若为短标量（number / boolean / 长度<=24 的 string），直接写入 edge.name = "1" 传输；
 *    - 下游节点按入口语义名（如 入口1）自动收到该值（同时兼容按 port.id 读取）。
 * 3. 悬空边（edge.dangling === true）不参与任何计算与数据传递。
 * 4. 支持原生 Fan-Out（1 出口 -> N 条边）与 Fan-In（N 条边 -> 1 入口，同时提供 __fanin 数组）。
 */

import type { BlueprintEdge, BlueprintNode } from '../types';

export interface SemanticNodeLike {
  id: string;
  inputPorts?: BlueprintNode['inputPorts'];
  outputPorts?: BlueprintNode['outputPorts'];
  effectiveVars?: Record<string, unknown>;
  defaultVars?: Record<string, unknown>;
  danglingPlug?: boolean;
}

export function resolvePortSemanticName(
  node: SemanticNodeLike | undefined,
  handleId: string | undefined,
  side: 'input' | 'output'
): string {
  const ports = side === 'input' ? node?.inputPorts : node?.outputPorts;
  const fallbackId = handleId || (side === 'input' ? 'in-1' : 'out-1');
  if (ports && ports.length > 0) {
    const matched = ports.find((p) => p.id === fallbackId) ?? (ports.length === 1 ? ports[0] : undefined);
    if (matched) {
      const lbl = (matched.label || '').trim();
      if (lbl) return lbl;
      if (matched.id) return matched.id;
    }
  }
  return fallbackId;
}

export function formatShortEdgeValue(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return undefined;
    return String(value);
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 24 || trimmed.includes('\n')) return undefined;
    return trimmed;
  }
  return undefined;
}

export function extractOutputPortValue(
  node: SemanticNodeLike | undefined,
  vars: Record<string, unknown> | undefined,
  sourceHandle: string | undefined
): { hasValue: boolean; value: unknown; semanticName: string } {
  const semanticName = resolvePortSemanticName(node, sourceHandle, 'output');
  const handleKey = sourceHandle || 'out-1';
  if (!vars) return { hasValue: false, value: undefined, semanticName };

  if (Object.prototype.hasOwnProperty.call(vars, semanticName) && vars[semanticName] !== undefined) {
    return { hasValue: true, value: vars[semanticName], semanticName };
  }
  if (Object.prototype.hasOwnProperty.call(vars, handleKey) && vars[handleKey] !== undefined) {
    return { hasValue: true, value: vars[handleKey], semanticName };
  }
  const outPorts = node?.outputPorts ?? [];
  if (outPorts.length <= 1) {
    // Pad2D 常见双轴变量自动合成短向量字符串 "x,y"
    for (const [kx, ky] of [['px', 'py'], ['x', 'y'], ['padX', 'padY']]) {
      if (typeof vars[kx] === 'number' && typeof vars[ky] === 'number') {
        const vx = Number((vars[kx] as number).toFixed(2));
        const vy = Number((vars[ky] as number).toFixed(2));
        return { hasValue: true, value: `${vx},${vy}`, semanticName };
      }
    }
    for (const fallbackKey of ['value', 'out', 'val', 'gain', 'level', 'speed', 'slider', 'count', 'on', 'active', 'text', 'draft']) {
      if (Object.prototype.hasOwnProperty.call(vars, fallbackKey) && vars[fallbackKey] !== undefined) {
        return { hasValue: true, value: vars[fallbackKey], semanticName };
      }
    }
    // 兜底：若存在单个标量业务变量（非内部 contents/logs），直接透传
    for (const [k, v] of Object.entries(vars)) {
      if (k === 'contents' || k.endsWith('__fanin') || k.startsWith('_')) continue;
      if (typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && v.length <= 24)) {
        return { hasValue: true, value: v, semanticName };
      }
    }
  }
  return { hasValue: false, value: undefined, semanticName };
}

export interface SemanticPropagationResult {
  /** 需要更新到 edge.name 的短变量映射（edgeId -> shortString） */
  edgeNames: Record<string, string>;
  /** 需要写入下游节点 runtimeVars 的语义入口变量补丁（targetNodeId -> varsPatch） */
  targetVarPatches: Record<string, Record<string, unknown>>;
}

/**
 * 当 sourceNodeId 的变量变化时，计算所有非悬空出边的 edge.name 传输值与下游节点的语义入口变量。
 */
export function computeSemanticPropagation(
  sourceNodeId: string,
  sourceVars: Record<string, unknown>,
  nodes: Record<string, SemanticNodeLike>,
  edges: Record<string, BlueprintEdge>
): SemanticPropagationResult {
  const edgeNames: Record<string, string> = {};
  const targetVarPatches: Record<string, Record<string, unknown>> = {};
  const sourceNode = nodes[sourceNodeId];
  if (!sourceNode || sourceNode.danglingPlug) {
    return { edgeNames, targetVarPatches };
  }

  const affectedTargets = new Set<string>();

  for (const edge of Object.values(edges)) {
    if (edge.dangling) continue;
    if (edge.source !== sourceNodeId) continue;
    const targetNode = nodes[edge.target];
    if (!targetNode || targetNode.danglingPlug) continue;

    const extracted = extractOutputPortValue(sourceNode, sourceVars, edge.sourceHandle);
    if (!extracted.hasValue) continue;

    const shortVal = formatShortEdgeValue(extracted.value);
    if (shortVal !== undefined) {
      edgeNames[edge.id] = shortVal;
    }
    affectedTargets.add(edge.target);
  }

  // 对每个受影响的下游节点按当前全部非悬空入边做一次完整语义绑定（天然支持 Fan-In 与多入口）
  for (const targetId of affectedTargets) {
    const patch = recomputeTargetSemanticInputs(
      targetId,
      nodes,
      edges,
      { [sourceNodeId]: sourceVars },
      edgeNames
    );
    if (Object.keys(patch).length > 0) {
      targetVarPatches[targetId] = patch;
    }
  }

  return { edgeNames, targetVarPatches };
}

/**
 * 根据目标节点当前所有「非悬空」入边，重新计算其每个语义入口变量的绑定值与 Fan-In 聚合数组。
 * 当某条入边被拔出悬空或删除时调用，确保悬空边不再参与目标节点计算。
 */
export function recomputeTargetSemanticInputs(
  targetNodeId: string,
  nodes: Record<string, SemanticNodeLike>,
  edges: Record<string, BlueprintEdge>,
  overrideVars?: Record<string, Record<string, unknown>>,
  overrideEdgeNames?: Record<string, string>
): Record<string, unknown> {
  const targetNode = nodes[targetNodeId];
  if (!targetNode || targetNode.danglingPlug) return {};

  // 先为目标节点所有已声明输入口准备桶，未连线/全悬空时清空残留
  const buckets = new Map<string, { handleId: string; semanticName: string; values: unknown[] }>();
  const declaredInputs = targetNode.inputPorts && targetNode.inputPorts.length > 0
    ? targetNode.inputPorts
    : [{ id: 'in-1', label: 'in-1' }];

  for (const p of declaredInputs) {
    const sem = (p.label || p.id).trim() || p.id;
    buckets.set(p.id, { handleId: p.id, semanticName: sem, values: [] });
  }

  for (const edge of Object.values(edges)) {
    if (edge.dangling) continue;
    if (edge.target !== targetNodeId) continue;
    const srcNode = nodes[edge.source];
    if (!srcNode || srcNode.danglingPlug) continue;

    const handleId = edge.targetHandle || declaredInputs[0]?.id || 'in-1';
    const semanticName = resolvePortSemanticName(targetNode, handleId, 'input');
    if (!buckets.has(handleId)) {
      buckets.set(handleId, { handleId, semanticName, values: [] });
    }

    const srcVars = overrideVars?.[edge.source] ?? srcNode.effectiveVars ?? srcNode.defaultVars ?? {};
    const extracted = extractOutputPortValue(srcNode, srcVars, edge.sourceHandle);
    let val: unknown = extracted.hasValue ? extracted.value : undefined;
    if (val === undefined) {
      const edgeShort = overrideEdgeNames?.[edge.id] ?? edge.name;
      if (edgeShort !== undefined && edgeShort !== '') {
        const asNum = Number(edgeShort);
        val = Number.isFinite(asNum) && edgeShort.trim() !== '' ? asNum : edgeShort;
      }
    }
    if (val !== undefined) {
      buckets.get(handleId)!.values.push(val);
    }
  }

  const patch: Record<string, unknown> = {};
  for (const b of buckets.values()) {
    if (b.values.length === 0) {
      patch[b.semanticName] = null;
      if (b.handleId !== b.semanticName) patch[b.handleId] = null;
      patch[`${b.semanticName}__fanin`] = [];
    } else {
      const latest = b.values[b.values.length - 1];
      patch[b.semanticName] = latest;
      if (b.handleId !== b.semanticName) patch[b.handleId] = latest;
      patch[`${b.semanticName}__fanin`] = b.values;
    }
  }
  return patch;
}
