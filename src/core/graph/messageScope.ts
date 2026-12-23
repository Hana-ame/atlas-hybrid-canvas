/**
 * @file messageScope.ts
 * @description 跨卡片消息作用域判定：脚本 `emit` / `broadcast` 只能把消息投递给「自身」或「有输入连线接入的目标卡片」。
 *
 * 规则（与 /fn 单卡作用域保持一致）：
 * - 目标就是发送者自身：允许（卡片自身作用域内）；
 * - 目标是别的卡片：必须同时满足
 *   1) 目标卡片存在；
 *   2) 目标卡片至少有一个输入端口（`inputPorts: []` 视为没有输入口，禁止接收任何跨卡消息）；
 *   3) 画布上存在一条从发送者出发、连到目标卡片输入端口上的连线（即目标有对应输入连线）。
 * 找不到对应输入连线的上游卡片 / 无关卡片一律拒绝，避免下游把「回信」投递到没有输入的上游卡片上。
 */

import type { NodePortSpec } from '../types';
import { DEFAULT_INPUT_PORTS } from './edgePrimitives';

export interface MessageScopeEdge {
  source: string;
  target: string;
  targetHandle?: string;
}

export interface MessageScopeNode {
  id: string;
  inputPorts?: NodePortSpec[];
}

/** 读取卡片实际生效的输入端口；未声明时沿用画布默认输入端口。 */
export function resolveMessageScopeInputPorts(node: Pick<MessageScopeNode, 'inputPorts'> | null | undefined): NodePortSpec[] {
  if (!node) return [];
  return node.inputPorts !== undefined ? node.inputPorts : DEFAULT_INPUT_PORTS;
}

/**
 * 判断发送者能否把消息投递给目标卡片。
 * - `targetNode` 必须传入目标卡片当前生效的节点信息（含 inputPorts）；
 * - `edges` 为画布当前生效连线（Record 或数组均可）。
 */
export function canDeliverMessageToCard(params: {
  fromId: string;
  targetId: string;
  edges: Iterable<MessageScopeEdge>;
  targetNode?: MessageScopeNode | null;
}): boolean {
  const fromId = String(params.fromId || '');
  const targetId = String(params.targetId || '');
  if (!fromId || !targetId) return false;
  if (fromId === targetId) return true;

  const targetNode = params.targetNode;
  if (!targetNode) return false;

  const inputPorts = resolveMessageScopeInputPorts(targetNode);
  if (inputPorts.length === 0) return false;
  const portIds = new Set(inputPorts.map((port) => port.id));

  for (const edge of params.edges) {
    if (!edge || edge.source !== fromId || edge.target !== targetId) continue;
    const handle = edge.targetHandle || 'in-1';
    if (portIds.has(handle)) return true;
  }
  return false;
}