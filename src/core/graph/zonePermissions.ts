/**
 * @file src/core/graph/zonePermissions.ts
 * @description 画布分区分用户 read / write / run 权限锁评估引擎。
 *
 * 规则：
 * 1. 画布分区由带 `acl` 的 `CanvasAnnotation` 矩形区域定义；节点中心点落入该矩形即受其约束。
 * 2. 优先级：`admin` 角色始终拥有全部权限；否则按 `acl.users[actor]` → `acl.users[role]` → `acl.users['*']` → `acl.default` → 默认放行 (`true`)。
 * 3. 若节点同时落入多个重叠分区，所有分区规则取严格交集（任一分区拒绝即拒绝）。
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

export function isPointInZone(
  px: number,
  py: number,
  zone: Pick<CanvasAnnotation, 'x' | 'y' | 'width' | 'height'>
): boolean {
  const x = Number(zone.x) || 0;
  const y = Number(zone.y) || 0;
  const w = Number(zone.width) || 0;
  const h = Number(zone.height) || 0;
  if (w <= 0 || h <= 0) return false;
  return px >= x && px <= x + w && py >= y && py <= y + h;
}

export function findAclZonesForNode(
  node: Pick<BlueprintNode, 'x' | 'y' | 'width' | 'height'>,
  annotations: Record<string, CanvasAnnotation> | Iterable<CanvasAnnotation>
): CanvasAnnotation[] {
  const cx = (Number(node.x) || 0) + (Number(node.width) || 0) / 2;
  const cy = (Number(node.y) || 0) + (Number(node.height) || 0) / 2;
  const list =
    Symbol.iterator in Object(annotations)
      ? (annotations as Iterable<CanvasAnnotation>)
      : Object.values(annotations as Record<string, CanvasAnnotation>);

  const matched: CanvasAnnotation[] = [];
  for (const ann of list) {
    if (!ann || !ann.acl) continue;
    if (isPointInZone(cx, cy, ann)) {
      matched.push(ann);
    }
  }
  return matched;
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

export function evaluateZoneAccess(
  node: Pick<BlueprintNode, 'x' | 'y' | 'width' | 'height'> | undefined,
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
