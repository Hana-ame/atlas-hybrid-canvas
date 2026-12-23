/**
 * @file src/app/WidgetNode.tsx
 * @description App 薄装配层：将 card-engine 的纯卡片体（CardSurface）注入 canvas-engine 的节点壳（CanvasNodeShell）。
 * 这是全仓唯一允许同时装配 canvas-engine 与 card-engine 的节点胶水层。
 */

import { memo } from 'react';
import type { NodeProps } from '@xyflow/react';
import { CanvasNodeShell } from '../canvas-engine/CanvasNodeShell';
import { CardSurface, computeHorizontalDragScrollLeft } from '../card-engine/CardSurface';
import type { WidgetNodeData } from '../core/widgetNodeTypes';

export { computeHorizontalDragScrollLeft };
export type { WidgetNodeData };

function WidgetNodeInner({ data, selected }: NodeProps) {
  const widgetData = data as WidgetNodeData;
  return (
    <CanvasNodeShell data={widgetData} selected={selected}>
      <CardSurface data={widgetData} selected={selected} />
    </CanvasNodeShell>
  );
}

export const WidgetNode = memo(WidgetNodeInner);
