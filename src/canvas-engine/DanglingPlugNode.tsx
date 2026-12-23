/**
 * @file DanglingPlugNode.tsx
 * @description 悬空连线插头节点：拖拽连线端点到画布空白处松手时自动生成，
 * 像真实跳线插头一样可自由拖动、悬空存放（不参与任何计算），并可随时再次拖回任意端口插上。
 */

import React, { memo } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { Plug, X } from 'lucide-react';

export interface DanglingPlugNodeData extends Record<string, unknown> {
  plugId: string;
  edgeId: string;
  end: 'source' | 'target';
  color?: string;
  onRemovePlug: (plugId: string, edgeId: string) => void;
}

export type DanglingPlugFlowNode = Node<DanglingPlugNodeData, 'plug'>;

const DanglingPlugNodeInner: React.FC<NodeProps<DanglingPlugFlowNode>> = ({ data, selected }) => {
  const accent = data.color || '#F59E0B';
  return (
    <div
      title="悬空插头（未参与计算）· 拖拽连线末端插回任意端口，或点击 × 移除"
      className={`group relative flex h-8 w-8 cursor-grab items-center justify-center rounded-full border-2 bg-white/95 dark:bg-[#13161E]/95 shadow-md transition-transform active:cursor-grabbing ${
        selected ? 'scale-110 ring-2 ring-amber-400/60' : 'hover:scale-105'
      }`}
      style={{ borderColor: accent }}
    >
      <Handle
        id="plug-in"
        type="target"
        position={Position.Left}
        className="!h-3 !w-3 !border-2 !border-white dark:!border-[#13161E] !bg-amber-500"
        style={{ left: -5, top: '50%' }}
      />
      <Handle
        id="plug-out"
        type="source"
        position={Position.Right}
        className="!h-3 !w-3 !border-2 !border-white dark:!border-[#13161E] !bg-amber-500"
        style={{ right: -5, top: '50%' }}
      />

      <Plug className="h-3.5 w-3.5 text-amber-500" />

      <span className="pointer-events-none absolute -bottom-5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-amber-600 dark:text-amber-300">
        悬空
      </span>

      <button
        type="button"
        title="移除悬空连线"
        onMouseDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          data.onRemovePlug(data.plugId, data.edgeId);
        }}
        className="nodrag nopan absolute -top-2 -right-2 flex h-4 w-4 items-center justify-center rounded-full bg-rose-500 text-white opacity-0 shadow transition-opacity group-hover:opacity-100"
      >
        <X className="h-2.5 w-2.5" />
      </button>
    </div>
  );
};

export const DanglingPlugNode = memo(DanglingPlugNodeInner);
