/**
 * @file src/core/graph/zonePermissions.ts
 * @description 画布分区分用户 read / write / run 权限锁评估引擎（v158 升级显式父容器归属模型）。
 *
 * 规则：
 * 1. 优先识别显式父容器归属（`node.parentZoneId`）：即使分区被拖动或节点偏移边界，ACL 依然强制生效，
 *    从结构上根治“把分区拖走绕过 ACL”的漏洞（仅认显式 `parentZoneId` 归属）。
 * 2. 优先级：`admin` 角色始终拥有全部权限；否则按 `acl.users[actor]` → `acl.users[role]` → `acl.users['*']` → `acl.default` → 默认放行 (`true`)。
 * 3. 若节点同时受多个分区约束，所有分区规则取严格交集（任一分区拒绝即拒绝）。
 * 4. 非管理员尝试移动/缩放/删除带 ACL 策略的分区时，必须具备该分区写权限，防止借挪动容器绕过保护。
 */

import type { BlueprintNode, CanvasAnnotation, ZoneAccessFlags, ZoneAclPolicy } from '../types';

export interface ZoneUserIdentity {
  actor?: string;
  role?: 'admin' | 'member' | 'guest';
}

export interface ZoneAccessResult {
  canRead: boolean;
  canWrite: boolean;
  canRun: boolean;
  matchedZoneIds: string[];
  deniedBy: {
    read: string[];
    write: string[];
    run: string[];
  };
}

export function findAclZonesForNode(
  node: Pick<BlueprintNode, 'parentZoneId'>,
  annotations: Record<string, CanvasAnnotation> | Iterable<CanvasAnnotation>
): CanvasAnnotation[] {
  const explicitZoneId = typeof node.parentZoneId === 'string' ? node.parentZoneId.trim() : '';
  if (!explicitZoneId) return [];
  const list =
    Symbol.iterator in Object(annotations)
      ? Array.from(annotations as Iterable<CanvasAnnotation>)
      : Object.values(annotations as Record<string, CanvasAnnotation>);

  const parentZone = list.find((ann) => ann && ann.id === explicitZoneId && ann.acl);
  return parentZone ? [parentZone] : [];
}

export function getZoneChildNodeIds(
  zoneId: string,
  nodes: Record<string, BlueprintNode> | Iterable<BlueprintNode>
): string[] {
  const list =
    Symbol.iterator in Object(nodes)
      ? Array.from(nodes as Iterable<BlueprintNode>)
      : Object.values(nodes as Record<string, BlueprintNode>);
  const children: string[] = [];
  for (const n of list) {
    if (n && n.parentZoneId === zoneId) {
      children.push(n.id);
    }
  }
  return children;
}

function resolveFlagFromPolicy(
  acl: ZoneAclPolicy,
  flag: keyof ZoneAccessFlags,
  actorKey: string,
  roleKey: string
): boolean {
  const users = acl.users;
  if (users) {
    if (actorKey && users[actorKey] && typeof users[actorKey][flag] === 'boolean') {
      return users[actorKey][flag] as boolean;
    }
    if (roleKey && users[roleKey] && typeof users[roleKey][flag] === 'boolean') {
      return users[roleKey][flag] as boolean;
    }
    if (users['*'] && typeof users['*'][flag] === 'boolean') {
      return users['*'][flag] as boolean;
    }
  }
  if (acl.default && typeof acl.default[flag] === 'boolean') {
    return acl.default[flag] as boolean;
  }
  return true;
}

export function canMutateZoneAnnotation(
  zone: CanvasAnnotation | undefined,
  user?: ZoneUserIdentity
): boolean {
  if (!zone || !zone.acl) return true;
  const roleKey = String(user?.role || '').trim().toLowerCase();
  if (roleKey === 'admin') return true;
  const actorKey = String(user?.actor || '').trim();
  return resolveFlagFromPolicy(zone.acl, 'write', actorKey, roleKey);
}

type ZoneAclBlueprintLike = {
  nodes?: Record<string, any>;
  annotations?: Record<string, any>;
  edges?: Record<string, any>;
};

/**
 * 校验一次蓝图状态跃迁是否越过分区 ACL（用于 /api/commands 等批量操作入口）。
 * 返回 null 表示允许，否则返回具体拒绝原因。
 */
export function findZoneAclViolationForTransition(
  before: ZoneAclBlueprintLike,
  after: ZoneAclBlueprintLike,
  user: ZoneUserIdentity
): string | null {
  const roleKey = String(user.role || '').trim().toLowerCase();
  if (roleKey === 'admin') return null;

  const beforeNodes = before.nodes ?? {};
  const afterNodes = after.nodes ?? {};
  for (const id of new Set([...Object.keys(beforeNodes), ...Object.keys(afterNodes)])) {
    const oldNode = beforeNodes[id];
    const newNode = afterNodes[id];
    if (JSON.stringify(oldNode ?? null) === JSON.stringify(newNode ?? null)) continue;
    const oldAccess = evaluateZoneAccess(oldNode, before.annotations, user);
    const newAccess = evaluateZoneAccess(newNode, after.annotations, user);
    if (!oldAccess.canWrite || !newAccess.canWrite) {
      return `节点 ${id} 位于受写锁保护的分区，无权修改`;
    }
    const workflowChanged =
      JSON.stringify(oldNode?.workflow ?? null) !== JSON.stringify(newNode?.workflow ?? null);
    if (workflowChanged && (!oldAccess.canRun || !newAccess.canRun)) {
      return `节点 ${id} 位于受运行锁保护的分区，无权修改工作流`;
    }
  }

  const beforeAnns = before.annotations ?? {};
  const afterAnns = after.annotations ?? {};
  for (const id of new Set([...Object.keys(beforeAnns), ...Object.keys(afterAnns)])) {
    const oldAnn = beforeAnns[id];
    const newAnn = afterAnns[id];
    if (JSON.stringify(oldAnn ?? null) === JSON.stringify(newAnn ?? null)) continue;
    if (JSON.stringify(oldAnn?.acl ?? null) !== JSON.stringify(newAnn?.acl ?? null)) {
      return `分区 ${id} 的权限策略由管理员维护，无权改写`;
    }
    if (oldAnn?.acl && !canMutateZoneAnnotation(oldAnn, user)) {
      return `分区 ${id} 已对你加写锁，无权修改`;
    }
    if (oldAnn) {
      const selfAccess = evaluateZoneAccess(oldAnn, { [id]: oldAnn }, user);
      if (!selfAccess.canWrite) {
        return `分区 ${id} 已对你加写锁，无权修改`;
      }
    }
  }

  const beforeEdges = before.edges ?? {};
  const afterEdges = after.edges ?? {};
  for (const id of new Set([...Object.keys(beforeEdges), ...Object.keys(afterEdges)])) {
    const oldEdge = beforeEdges[id];
    const newEdge = afterEdges[id];
    if (JSON.stringify(oldEdge ?? null) === JSON.stringify(newEdge ?? null)) continue;
    if (oldEdge) {
      for (const endpointId of [oldEdge.source, oldEdge.target]) {
        const endpoint = beforeNodes[endpointId];
        if (endpoint && !evaluateZoneAccess(endpoint, before.annotations, user).canWrite) {
          return `连线 ${id} 的端点位于受写锁保护的分区，无权修改`;
        }
      }
    }
    if (newEdge) {
      for (const endpointId of [newEdge.source, newEdge.target]) {
        const endpoint = afterNodes[endpointId];
        if (endpoint && !evaluateZoneAccess(endpoint, after.annotations, user).canWrite) {
          return `连线 ${id} 的端点位于受写锁保护的分区，无权创建`;
        }
      }
    }
  }
  return null;
}

export function evaluateZoneAccess(
  node: Pick<BlueprintNode, 'x' | 'y' | 'width' | 'height' | 'parentZoneId'> | undefined,
  annotations: Record<string, CanvasAnnotation> | Iterable<CanvasAnnotation> | undefined,
  user?: ZoneUserIdentity
): ZoneAccessResult {
  const allowAll: ZoneAccessResult = {
    canRead: true,
    canWrite: true,
    canRun: true,
    matchedZoneIds: [],
    deniedBy: { read: [], write: [], run: [] },
  };
  if (!node || !annotations) return allowAll;

  const roleKey = String(user?.role || '').trim().toLowerCase();
  if (roleKey === 'admin') {
    return allowAll;
  }

  const zones = findAclZonesForNode(node, annotations);
  if (zones.length === 0) return allowAll;

  const actorKey = String(user?.actor || '').trim();
  const deniedRead: string[] = [];
  const deniedWrite: string[] = [];
  const deniedRun: string[] = [];

  for (const z of zones) {
    if (!z.acl) continue;
    if (!resolveFlagFromPolicy(z.acl, 'read', actorKey, roleKey)) deniedRead.push(z.id);
    if (!resolveFlagFromPolicy(z.acl, 'write', actorKey, roleKey)) deniedWrite.push(z.id);
    if (!resolveFlagFromPolicy(z.acl, 'run', actorKey, roleKey)) deniedRun.push(z.id);
  }

  return {
    canRead: deniedRead.length === 0,
    canWrite: deniedWrite.length === 0,
    canRun: deniedRun.length === 0,
    matchedZoneIds: zones.map((z) => z.id),
    deniedBy: {
      read: deniedRead,
      write: deniedWrite,
      run: deniedRun,
    },
  };
}
