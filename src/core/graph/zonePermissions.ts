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
