/**
 * @file src/core/graph/autoRunButtons.ts
 * @description 按钮级「自动运行 onchange + 指定输入端口」级联匹配引擎。
 * 上游卡片状态/输出端口变化时，自动筛选下游卡片中订阅了对应入点的按钮触发执行。
 */
import type {
  BlueprintEdge,
  ContentButtonBlock,
  ContentFlowItem,
  EffectiveBlueprintNode,
  WidgetButtonSpec,
} from '../types';
import { toFlowGrid } from '../editor/contentFlowOps';

/** 收集目标卡片上启用了 autoRunOnChange 且命中入站连线端口的按钮列表 */
export function findAutoRunButtonsForIncomingEdges(
  targetNode: Pick<EffectiveBlueprintNode, 'effectiveVars' | 'defaultVars' | 'dataLocked'> | undefined,
  incomingEdges: readonly BlueprintEdge[]
): WidgetButtonSpec[] {
  if (!targetNode || targetNode.dataLocked || incomingEdges.length === 0) return [];

  const rawContents = Array.isArray(targetNode.effectiveVars?.contents)
    ? (targetNode.effectiveVars.contents as ContentFlowItem[])
    : Array.isArray(targetNode.defaultVars?.contents)
      ? (targetNode.defaultVars.contents as ContentFlowItem[])
      : [];

  if (rawContents.length === 0) return [];

  const incomingHandles = new Set(
    incomingEdges
      .map((e) => (typeof e.targetHandle === 'string' ? e.targetHandle.trim() : ''))
      .filter(Boolean)
  );

  const grid = toFlowGrid(rawContents);
  const matched: WidgetButtonSpec[] = [];

  for (const row of grid) {
    for (const block of row) {
      if (block.type !== 'button') continue;
      const btn = block as ContentButtonBlock;
      if (!btn.autoRunOnChange || btn.disabled) continue;
      const hasAction = Boolean((btn.fnPath && btn.fnPath.trim()) || (btn.code && btn.code.trim()));
      if (!hasAction) continue;

      const ports = Array.isArray(btn.autoRunPorts)
        ? btn.autoRunPorts.map((p) => p.trim()).filter(Boolean)
        : [];
      const portMatched =
        ports.length === 0 ||
        incomingHandles.size === 0 ||
        ports.some((p) => incomingHandles.has(p));

      if (!portMatched) continue;

      matched.push({
        id: btn.id || `auto-${matched.length + 1}`,
        label: btn.label || '自动运行',
        variant: btn.variant,
        actionType: 'script',
        fnPath: btn.fnPath,
        code: btn.code,
      });
    }
  }

  return matched;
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
