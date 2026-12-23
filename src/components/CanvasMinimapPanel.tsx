/**
 * @file src/components/CanvasMinimapPanel.tsx
 * @description 右下角小地图浮层（直接订阅 `canvasStore.showMinimap`，零 props 透传）。
 */
import React from 'react';
import { MiniMap, Panel } from '@xyflow/react';
import { AtlasMiniMapNode } from './AtlasMiniMapNode';
import { useCanvasStore } from '../store/canvasStore';

export interface CanvasMinimapPanelProps {
  isDark: boolean;
}

export const CanvasMinimapPanel: React.FC<CanvasMinimapPanelProps> = ({ isDark }) => {
  const showMinimap = useCanvasStore((s) => s.showMinimap);
  if (!showMinimap) return null;

  return (
    <Panel position="bottom-right">
      <div className="atlas-minimap-shell">
        <div className="atlas-minimap-header">
          <span>小地图</span>
          <span className="font-mono text-[10px] opacity-60">220×140</span>
        </div>
        <MiniMap
          pannable
          zoomable
          nodeComponent={AtlasMiniMapNode}
          nodeColor={(n) => (n.data as { entity?: { color?: string } })?.entity?.color || '#38bdf8'}
          maskColor={isDark ? 'rgba(11, 13, 19, 0.72)' : 'rgba(241, 245, 249, 0.72)'}
        />
      </div>
    </Panel>
  );
};
