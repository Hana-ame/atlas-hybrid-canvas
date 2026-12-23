/**
 * @file src/core/sync/offlineDraftReconciler.ts
 * @description v161 离线草稿重连冲突检测与人工确认决策模块（纯 TS，零 React）。
 *
 * 务实降维策略（拒绝全自动离线图三路合并的状态机爆炸）：
 * - 断线期间的本地修改作为离线草稿保留；
 * - 重连收到服务端最新快照时，显式检测三类高危冲突：
 *   1) `deleted_on_server`：离线修改的卡片已在远端被删（防止产生幽灵边/复活已删节点）；
 *   2) `permission_revoked`：离线修改的卡片所在分区已收回当前用户的 `write` 权限；
 *   3) `concurrent_edit`：同一卡片在远端已被他人推进到更高 `rev` 且内容分歧；
 * - 交由用户人工确认三选一：放弃草稿采纳远端 / 覆盖提交（强制跳过无权限项）/ 另存为副本房间。
 */

import { evaluateZoneAccess, type ZoneUserIdentity } from '../graph/zonePermissions';
import type {
  BaseBlueprint,
  BlueprintNode,
  OfflineConflictItem,
  OfflineReconcilePlan,
} from '../types';

export type OfflineReconcileChoice = 'discard_draft' | 'apply_overwrite' | 'save_as_clone';

function nodeContentFingerprint(node: BlueprintNode | undefined): string {
  if (!node) return '';
  return JSON.stringify({
    title: node.title,
    body: node.body,
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height,
    color: node.color,
    parentZoneId: node.parentZoneId ?? '',
    computeMode: node.computeMode ?? 'reactive',
    defaultVars: node.defaultVars ?? {},
    script: node.script ?? '',
  });
}

export function buildSuggestedCloneRoomName(roomName: string, now = Date.now()): string {
  const clean = String(roomName || 'atlas-main').replace(/\/+$/, '');
  const suffix = new Date(now).toISOString().slice(11, 19).replace(/:/g, '');
  return `${clean}-draft-${suffix}`;
}

/**
 * 对比断线前基线、本地离线草稿与重连后远端最新快照，生成冲突清单。
 * 若离线期间无本地修改或零冲突，返回 `null`。
 */
export function detectOfflineReconnectConflicts(params: {
  roomName: string;
  lastSyncedBase: BaseBlueprint;
  localDraftBase: BaseBlueprint;
  remoteBlueprint: BaseBlueprint;
  identity: ZoneUserIdentity;
  now?: number;
}): OfflineReconcilePlan | null {
  const { roomName, lastSyncedBase, localDraftBase, remoteBlueprint, identity } = params;
  const now = params.now ?? Date.now();
  const conflicts: OfflineConflictItem[] = [];

  for (const [nodeId, localNode] of Object.entries(localDraftBase.nodes || {})) {
    if (localNode.danglingPlug) continue;
    const baselineNode = lastSyncedBase.nodes?.[nodeId];
    const locallyChanged =
      !baselineNode ||
      localNode.rev > baselineNode.rev ||
      nodeContentFingerprint(localNode) !== nodeContentFingerprint(baselineNode);
    if (!locallyChanged) continue;

    const remoteNode = remoteBlueprint.nodes?.[nodeId];

    // 1. 远端已删除该节点（且基线中原本存在）
    if (!remoteNode && baselineNode) {
      conflicts.push({
        nodeId,
        title: localNode.title || nodeId,
        reason: 'deleted_on_server',
        localRev: localNode.rev,
        detail: '该卡片在离线期间已被远端删除，自动合并可能导致孤儿节点或幽灵连线',
      });
      continue;
    }

    // 2. 远端最新分区 ACL 已收回当前用户对该卡片的 write 权限
    const targetForAcl = remoteNode ?? localNode;
    const access = evaluateZoneAccess(targetForAcl, remoteBlueprint.annotations || {}, identity);
    if (!access.canWrite) {
      conflicts.push({
        nodeId,
        title: localNode.title || nodeId,
        reason: 'permission_revoked',
        localRev: localNode.rev,
        remoteRev: remoteNode?.rev,
        detail: '远端分区权限已收回写入权限，禁止静默覆盖',
      });
      continue;
    }

    // 3. 远端在离线期间也推进了该卡片的版本且内容与本地不一致
    if (
      remoteNode &&
      baselineNode &&
      remoteNode.rev > baselineNode.rev &&
      nodeContentFingerprint(remoteNode) !== nodeContentFingerprint(localNode)
    ) {
      conflicts.push({
        nodeId,
        title: localNode.title || nodeId,
        reason: 'concurrent_edit',
        localRev: localNode.rev,
        remoteRev: remoteNode.rev,
        detail: `远端已更新至 rev ${remoteNode.rev}，与本地离线修改（rev ${localNode.rev}）存在冲突`,
      });
    }
  }

  if (conflicts.length === 0) return null;

  return {
    roomName,
    detectedAt: now,
    conflicts,
    suggestedCloneRoom: buildSuggestedCloneRoomName(roomName, now),
    remoteBlueprint,
    localDraftBlueprint: localDraftBase,
  };
}

/**
 * 按用户人工确认的策略生成最终蓝图：
 * - `discard_draft`：完全采纳远端；
 * - `apply_overwrite`：在远端基础上应用本地草稿，但**强制跳过** `permission_revoked` 项，绝不绕过 ACL；
 * - `save_as_clone`：返回本地完整草稿供写入新克隆副本房间。
 */
export function resolveOfflineReconcilePlan(
  plan: OfflineReconcilePlan,
  choice: OfflineReconcileChoice,
  identity: ZoneUserIdentity
): {
  blueprint: BaseBlueprint;
  skippedRevokedIds: string[];
  cloneRoomTarget?: string;
} {
  if (choice === 'discard_draft') {
    return { blueprint: plan.remoteBlueprint, skippedRevokedIds: [] };
  }
  if (choice === 'save_as_clone') {
    return {
      blueprint: plan.localDraftBlueprint,
      skippedRevokedIds: [],
      cloneRoomTarget: plan.suggestedCloneRoom,
    };
  }

  // apply_overwrite: merge local nodes onto remote, skipping any node whose zone denies write
  const nextNodes: Record<string, BlueprintNode> = { ...plan.remoteBlueprint.nodes };
  const skippedRevokedIds: string[] = [];
  const conflictMap = new Map(plan.conflicts.map((c) => [c.nodeId, c]));

  for (const [nodeId, localNode] of Object.entries(plan.localDraftBlueprint.nodes || {})) {
    const conflict = conflictMap.get(nodeId);
    const remoteNode = plan.remoteBlueprint.nodes?.[nodeId];
    const access = evaluateZoneAccess(remoteNode ?? localNode, plan.remoteBlueprint.annotations || {}, identity);
    if (conflict?.reason === 'permission_revoked' || !access.canWrite) {
      if (conflict?.reason === 'permission_revoked') {
        skippedRevokedIds.push(nodeId);
      }
      continue;
    }
    const baseRev = Math.max(localNode.rev || 1, remoteNode?.rev || 0);
    nextNodes[nodeId] = {
      ...localNode,
      rev: baseRev + 1,
    };
  }

  return {
    blueprint: {
      ...plan.remoteBlueprint,
      version: (plan.remoteBlueprint.version || 1) + 1,
      nodes: nextNodes,
    },
    skippedRevokedIds,
  };
}
