/**
 * @file src/core/graph/cardGroupOps.ts
 * @description 纯 core 卡组（编组 / 解组 / 同组联动拖动成员查询）工具集。
 * 多个卡片共享同一个 groupId 后，拖动任意一张成员卡都会带动整组卡片同步平移，
 * 同时保留每张卡片各自独立的组件、变量、端口与连线。
 */
import type { BlueprintNode } from '../types';

/** groupId 只接受非空字符串；历史脏数据 / 非字符串按未分组处理 */
function normalizeGroupId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** 查找与指定节点同属一个卡组、且未锁定的其他成员节点 ID */
export function getGroupSiblingIds(
  nodes: Record<string, Pick<BlueprintNode, 'id' | 'groupId' | 'locked'>>,
  nodeId: string
): string[] {
  const cur = nodes[nodeId];
  const gid = normalizeGroupId(cur?.groupId);
  if (!gid) return [];
  const siblings: string[] = [];
  for (const [id, n] of Object.entries(nodes)) {
    if (id === nodeId || n.locked) continue;
    if (normalizeGroupId(n.groupId) === gid) siblings.push(id);
  }
  return siblings;
}

/** 将多张选中卡片编入同一个卡组（返回新的 nodes 映射与 groupId） */
export function groupCardsInMap(
  nodes: Record<string, BlueprintNode>,
  selectedIds: readonly string[],
  selfCid: string,
  stamp = Date.now().toString(36)
): { groupId: string; count: number; nextNodes: Record<string, BlueprintNode> } | null {
  const validIds = Array.from(new Set(selectedIds.filter((id) => Boolean(nodes[id]))));
  if (validIds.length < 2) return null;
  const baseId = `grp-${stamp}`;
  const usedGroupIds = new Set<string>();
  for (const n of Object.values(nodes)) {
    const gid = normalizeGroupId(n.groupId);
    if (gid) usedGroupIds.add(gid);
  }
  let groupId = baseId;
  let suffix = 1;
  while (usedGroupIds.has(groupId)) groupId = `${baseId}-${suffix++}`;
  const nextNodes: Record<string, BlueprintNode> = { ...nodes };
  for (const id of validIds) {
    const cur = nextNodes[id];
    nextNodes[id] = { ...cur, groupId, rev: cur.rev + 1, cid: selfCid };
  }
  return { groupId, count: validIds.length, nextNodes };
}

/** 解除选中卡片所在卡组（将该组全部成员的 groupId 清空） */
export function ungroupCardsInMap(
  nodes: Record<string, BlueprintNode>,
  selectedIds: readonly string[],
  selfCid: string
): { count: number; nextNodes: Record<string, BlueprintNode> } | null {
  const targetGroups = new Set<string>();
  for (const id of selectedIds) {
    const gid = normalizeGroupId(nodes[id]?.groupId);
    if (gid) targetGroups.add(gid);
  }
  if (targetGroups.size === 0) return null;

  let count = 0;
  const nextNodes: Record<string, BlueprintNode> = { ...nodes };
  for (const [id, cur] of Object.entries(nodes)) {
    const gid = normalizeGroupId(cur.groupId);
    if (gid && targetGroups.has(gid)) {
      const updated = { ...cur, rev: cur.rev + 1, cid: selfCid };
      delete updated.groupId;
      nextNodes[id] = updated;
      count += 1;
    }
  }
  return count > 0 ? { count, nextNodes } : null;
}