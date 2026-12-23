/**
 * @file server/storage/storageUtils.ts
 * @description 服务端存储层共享原语：房间路径防碰撞键映射、原子 JSON 落盘、文件存在检测与节点级历史摘要对比。
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { RoomPath } from '../../src/core/types';
import { isPlainRecord } from '../../src/core/boundarySchemas';

/**
 * 将已通过 `normalizeRoomPath()` 清洗的 `RoomPath` 映射为防碰撞的安全文件名：
 * - 单段纯 `[a-zA-Z0-9_-]` 保持直观原名；
 * - 含斜杠、中文或特殊字符时附加 8 位 SHA-256 摘要，避免 `team/design` 与 `team_design` 碰撞。
 */
export function roomPathToFileKey(roomPath: RoomPath): string {
  if (/^[a-zA-Z0-9_-]{1,80}$/.test(roomPath)) {
    return roomPath;
  }
  const slug = roomPath
    .replace(/\//g, '__')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 64) || 'room';
  const hash = crypto.createHash('sha256').update(roomPath).digest('hex').slice(0, 8);
  return `${slug}__${hash}`;
}

/**
 * 原子写 JSON：写同目录临时文件后 `fs.rename` 替换，防止崩溃留下半截 JSON。
 */
export async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tmpPath, filePath);
}

/**
 * 安全判断路径是否存在（不抛出 ENOENT）。
 */
export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * 从蓝图对象中安全提取指定 nodeId 的原始节点记录。
 */
export function extractNodeFromBlueprint(blueprint: unknown, nodeId: string): Record<string, unknown> | null {
  if (!isPlainRecord(blueprint)) return null;
  const nodes = blueprint.nodes;
  if (!isPlainRecord(nodes)) return null;
  const target = nodes[nodeId];
  return isPlainRecord(target) ? target : null;
}

/**
 * 对比同一节点在前后两个历史快照中的关键属性变更，生成人类可读摘要；无实质变更时返回 null。
 */
export function summarizeNodeDiff(
  prevNode: Record<string, unknown> | null,
  curNode: Record<string, unknown> | null
): string | null {
  if (!prevNode && !curNode) return null;
  if (!prevNode && curNode) {
    const title = typeof curNode.title === 'string' && curNode.title.trim() ? `「${curNode.title.trim()}」` : '';
    return `创建控件${title}`;
  }
  if (prevNode && !curNode) {
    return '删除控件';
  }
  if (!prevNode || !curNode) return null;
  if (JSON.stringify(prevNode) === JSON.stringify(curNode)) return null;

  const changed: string[] = [];
  if (prevNode.title !== curNode.title) changed.push('标题');
  if (prevNode.body !== curNode.body) changed.push('正文');
  if (
    prevNode.x !== curNode.x ||
    prevNode.y !== curNode.y ||
    prevNode.width !== curNode.width ||
    prevNode.height !== curNode.height
  ) {
    changed.push('位置/尺寸');
  }
  if (JSON.stringify(prevNode.defaultVars ?? {}) !== JSON.stringify(curNode.defaultVars ?? {})) changed.push('变量');
  if (JSON.stringify(prevNode.buttons ?? []) !== JSON.stringify(curNode.buttons ?? [])) changed.push('按钮');
  if (prevNode.script !== curNode.script) changed.push('脚本');
  if (prevNode.locked !== curNode.locked) changed.push('锁定');
  if (prevNode.color !== curNode.color || prevNode.category !== curNode.category) changed.push('外观');
  if (
    JSON.stringify(prevNode.inputPorts ?? []) !== JSON.stringify(curNode.inputPorts ?? []) ||
    JSON.stringify(prevNode.outputPorts ?? []) !== JSON.stringify(curNode.outputPorts ?? [])
  ) {
    changed.push('端口');
  }
  return changed.length > 0 ? `修改：${changed.join('、')}` : '更新控件属性';
}
