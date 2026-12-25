/**
 * @file groupTemplates.ts
 * @description 多选组合“大模板”的持久化与实例化工具（localStorage 存储）。
 * 将选中的多个组件及其内部连线归一化到包围盒左上角 (0, 0)，支持保存、整体复制与一键实例化。
 */
import type { BlueprintEdge, BlueprintNode, EffectiveBlueprintNode } from '../types';

export interface GroupTemplateNode {
  key: string;
  dx: number;
  dy: number;
  node: Omit<BlueprintNode, 'id' | 'x' | 'y' | 'rev' | 'cid'>;
}

export interface GroupTemplateEdge {
  fromKey: string;
  toKey: string;
  edge: Omit<BlueprintEdge, 'id' | 'source' | 'target' | 'rev' | 'cid' | 'controlPoints'>;
}

export interface GroupTemplate {
  id: string;
  name: string;
  createdAt: number;
  width: number;
  height: number;
  nodes: GroupTemplateNode[];
  edges: GroupTemplateEdge[];
}

const STORAGE_KEY = 'atlas-custom-group-templates-v1';

function makeUid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function loadGroupTemplates(): GroupTemplate[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is GroupTemplate => {
      if (!item || typeof item !== 'object') return false;
      const g = item as Partial<GroupTemplate>;
      return (
        typeof g.id === 'string' &&
        typeof g.name === 'string' &&
        Array.isArray(g.nodes) &&
        g.nodes.length > 0 &&
        Array.isArray(g.edges)
      );
    });
  } catch {
    return [];
  }
}

export function saveGroupTemplates(list: GroupTemplate[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // 忽略配额或隐私模式写入异常
  }
}

export function cloneNodePreset(
  node: BlueprintNode | EffectiveBlueprintNode
): Omit<BlueprintNode, 'id' | 'x' | 'y' | 'rev' | 'cid'> {
  const {
    id: _id,
    x: _x,
    y: _y,
    rev: _rev,
    cid: _cid,
    ...rest
  } = node as BlueprintNode & Record<string, unknown>;
  delete rest.effectiveVars;
  delete rest.hasLocalOverride;
  delete rest.hasRuntimeVars;
  const normalizedGroupId = typeof rest.groupId === 'string' ? rest.groupId.trim() : '';
  if (normalizedGroupId) rest.groupId = normalizedGroupId;
  else delete rest.groupId;
  return {
    ...(rest as Omit<BlueprintNode, 'id' | 'x' | 'y' | 'rev' | 'cid'>),
    defaultVars: structuredClone(
      'effectiveVars' in node && node.effectiveVars
        ? node.effectiveVars
        : node.defaultVars || {}
    ),
    buttons: node.buttons ? node.buttons.map((b) => ({ ...b })) : undefined,
    inputPorts: node.inputPorts ? node.inputPorts.map((p) => ({ ...p })) : undefined,
    outputPorts: node.outputPorts ? node.outputPorts.map((p) => ({ ...p })) : undefined,
  };
}

export function buildGroupTemplateFromSelection(
  name: string,
  selectedIds: string[],
  nodesById: Record<string, BlueprintNode | EffectiveBlueprintNode>,
  edgesById: Record<string, BlueprintEdge>
): GroupTemplate | null {
  const picked = selectedIds
    .map((id) => nodesById[id])
    .filter((n): n is BlueprintNode | EffectiveBlueprintNode => Boolean(n && !n.danglingPlug));
  if (picked.length === 0) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of picked) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.width);
    maxY = Math.max(maxY, n.y + n.height);
  }

  const idToKey = new Map<string, string>();
  const tplNodes: GroupTemplateNode[] = picked.map((n, idx) => {
    const key = `n${idx}`;
    idToKey.set(n.id, key);
    return {
      key,
      dx: Math.round(n.x - minX),
      dy: Math.round(n.y - minY),
      node: cloneNodePreset(n),
    };
  });

  const tplEdges: GroupTemplateEdge[] = [];
  for (const edge of Object.values(edgesById)) {
    const fromKey = idToKey.get(edge.source);
    const toKey = idToKey.get(edge.target);
    if (!fromKey || !toKey) continue;
    const {
      id: _eid,
      source: _s,
      target: _t,
      rev: _rev,
      cid: _cid,
      controlPoints: _cp,
      ...restEdge
    } = edge;
    tplEdges.push({ fromKey, toKey, edge: { ...restEdge } });
  }

  return {
    id: makeUid('gtpl'),
    name: name.trim() || `组合模板 (${picked.length})`,
    createdAt: Date.now(),
    width: Math.max(120, Math.round(maxX - minX)),
    height: Math.max(80, Math.round(maxY - minY)),
    nodes: tplNodes,
    edges: tplEdges,
  };
}

export function instantiateGroupTemplate(
  tpl: GroupTemplate,
  originX: number,
  originY: number,
  cid: string
): { nodes: BlueprintNode[]; edges: BlueprintEdge[] } {
  const keyToId = new Map<string, string>();
  const groupIdMap = new Map<string, string>();
  const nodes: BlueprintNode[] = tpl.nodes.map((item) => {
    const id = makeUid('w');
    keyToId.set(item.key, id);
    const { groupId: rawGroupId, ...nodeWithoutGroupId } = item.node;
    const oldGroupId = typeof rawGroupId === 'string' ? rawGroupId.trim() : '';
    let nextGroupId: string | undefined;
    if (oldGroupId) {
      nextGroupId = groupIdMap.get(oldGroupId);
      if (!nextGroupId) {
        nextGroupId = makeUid('grp');
        groupIdMap.set(oldGroupId, nextGroupId);
      }
    }
    return {
      ...nodeWithoutGroupId,
      ...(nextGroupId ? { groupId: nextGroupId } : {}),
      id,
      x: Math.round(originX + item.dx),
      y: Math.round(originY + item.dy),
      defaultVars: structuredClone(item.node.defaultVars || {}),
      buttons: item.node.buttons ? item.node.buttons.map((b) => ({ ...b })) : undefined,
      inputPorts: item.node.inputPorts ? item.node.inputPorts.map((p) => ({ ...p })) : undefined,
      outputPorts: item.node.outputPorts ? item.node.outputPorts.map((p) => ({ ...p })) : undefined,
      rev: 1,
      cid,
    };
  });

  const edges: BlueprintEdge[] = [];
  for (const item of tpl.edges) {
    const source = keyToId.get(item.fromKey);
    const target = keyToId.get(item.toKey);
    if (!source || !target) continue;
    edges.push({
      ...item.edge,
      id: makeUid('e'),
      source,
      target,
      rev: 1,
      cid,
    });
  }
  return { nodes, edges };
}
