/**
 * @file src/core/graph/autoRunButtons.ts
 * @description 按钮级「自动运行 onchange」匹配引擎：只要输入变化，即触发启用了 autoRunOnChange 的按钮执行。
 */
import type {
  BlueprintEdge,
  ContentButtonBlock,
  ContentFlowItem,
  EffectiveBlueprintNode,
  WidgetButtonSpec,
} from '../types';
import { toFlowGrid } from '../editor/contentFlowOps';

/** 收集卡片上启用了 autoRunOnChange 且配置了 fnPath 的按钮列表 */
export function findAutoRunButtonsForNode(
  targetNode: Pick<EffectiveBlueprintNode, 'effectiveVars' | 'defaultVars' | 'dataLocked'> | undefined
): WidgetButtonSpec[] {
  if (!targetNode || targetNode.dataLocked) return [];

  const rawContents = Array.isArray(targetNode.effectiveVars?.contents)
    ? (targetNode.effectiveVars.contents as ContentFlowItem[])
    : Array.isArray(targetNode.defaultVars?.contents)
      ? (targetNode.defaultVars.contents as ContentFlowItem[])
      : [];

  if (rawContents.length === 0) return [];

  const grid = toFlowGrid(rawContents);
  const matched: WidgetButtonSpec[] = [];

  for (const row of grid) {
    for (const block of row) {
      if (block.type !== 'button') continue;
      const btn = block as ContentButtonBlock;
      if (!btn.autoRunOnChange || btn.disabled) continue;
      if (!btn.fnPath || !btn.fnPath.trim()) continue;

      matched.push({
        id: btn.id || `auto-${matched.length + 1}`,
        label: btn.label || '自动运行',
        variant: btn.variant,
        actionType: 'script',
        fnPath: btn.fnPath,
      });
    }
  }

  return matched;
}

/** 收集目标卡片上启用了 autoRunOnChange 的按钮列表（存在入站连线时触发） */
export function findAutoRunButtonsForIncomingEdges(
  targetNode: Pick<EffectiveBlueprintNode, 'effectiveVars' | 'defaultVars' | 'dataLocked'> | undefined,
  incomingEdges: readonly BlueprintEdge[]
): WidgetButtonSpec[] {
  if (!targetNode || targetNode.dataLocked || incomingEdges.length === 0) return [];
  return findAutoRunButtonsForNode(targetNode);
}

/** 按目标节点分组由 sourceNodeId 发出的所有连线 */
export function groupOutgoingEdgesByTarget(
  edges: Record<string, BlueprintEdge>,
  sourceNodeId: string
): Map<string, BlueprintEdge[]> {
  const grouped = new Map<string, BlueprintEdge[]>();
  for (const edge of Object.values(edges)) {
    if (edge.source !== sourceNodeId || edge.target === sourceNodeId) continue;
    const list = grouped.get(edge.target);
    if (list) list.push(edge);
    else grouped.set(edge.target, [edge]);
  }
  return grouped;
}
