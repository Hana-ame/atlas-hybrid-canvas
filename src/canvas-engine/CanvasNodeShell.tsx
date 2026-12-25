/**
 * @file CanvasNodeShell.tsx
 * @description canvas-engine 节点壳：只负责 React Flow 空间定位、缩放框（SmartNodeResizer）、多端口 Handle 与悬停高亮壳，
 * 正文通过 children 插槽由上层 app 注入 card-engine 的 CardSurface，严禁依赖 card-engine。
 */

import { memo, useEffect, useState, type ReactNode } from 'react';
import { Handle, Position, useUpdateNodeInternals } from '@xyflow/react';
import { SmartNodeResizer } from './SmartNodeResizer';
import { DEFAULT_INPUT_PORTS, DEFAULT_OUTPUT_PORTS } from '../core/graph/edgePrimitives';
import type { WidgetNodeData } from '../core/widgetNodeTypes';

export interface CanvasNodeShellProps {
  data: WidgetNodeData;
  selected?: boolean;
  children?: ReactNode;
}

function CanvasNodeShellInner({ data, selected, children }: CanvasNodeShellProps) {
  const { entity, onResizeNode, hoverHighlightRole, zoneAccess } = data;
  const canZoneWrite = zoneAccess ? zoneAccess.canWrite : true;

  const [liveSize, setLiveSize] = useState<{ width: number; height: number } | null>(null);
  const displayWidth = liveSize ? liveSize.width : entity.width;
  const displayHeight = liveSize ? liveSize.height : entity.height;

  const updateNodeInternals = useUpdateNodeInternals();
  const inputPorts = entity.inputPorts !== undefined ? entity.inputPorts : DEFAULT_INPUT_PORTS;
  const outputPorts = entity.outputPorts !== undefined ? entity.outputPorts : DEFAULT_OUTPUT_PORTS;
  const portSignature = `${inputPorts.map((p) => p.id).join(',')}|${outputPorts.map((p) => p.id).join(',')}`;
  // 未连接的端口默认隐藏（节点悬停、选中或指针靠近时再显露）；缺少连接信息的旧调用方保持原样全部显示。
  const connectedInputIds = data.connectedInputPortIds ? new Set(data.connectedInputPortIds) : null;
  const connectedOutputIds = data.connectedOutputPortIds ? new Set(data.connectedOutputPortIds) : null;
  const portVisibilityClass = (connected: boolean) =>
    connected ? '' : selected ? '!opacity-100' : '!opacity-0 group-hover:!opacity-100 hover:!opacity-100';

  useEffect(() => {
    updateNodeInternals(entity.id);
  }, [entity.id, portSignature, entity.width, entity.height, updateNodeInternals]);

  return (
    <div
      data-hover-role={hoverHighlightRole ?? undefined}
      className={`group relative flex h-full w-full flex-col rounded-xl border bg-white/95 dark:bg-[#13161E]/95 shadow-sm dark:shadow-[0_10px_30px_rgba(0,0,0,0.45)] ${
        liveSize ? 'transition-[box-shadow,border-color,opacity]' : 'transition-[width,height,box-shadow,border-color,opacity]'
      } duration-150 ease-out hover:shadow-md ${
        entity.locked ? 'cursor-default ring-1 ring-slate-300 dark:ring-slate-700' : 'cursor-grab active:cursor-grabbing'
      } ${
        selected
          ? 'ring-2 ring-sky-400/60 dark:border-sky-400/70 shadow-[0_0_24px_rgba(56,189,248,0.18)] z-10'
          : hoverHighlightRole === 'self'
            ? 'ring-2 ring-sky-500/80 dark:border-sky-400 shadow-[0_0_24px_rgba(14,165,233,0.26)] z-20'
            : hoverHighlightRole === 'upstream'
              ? 'ring-2 ring-emerald-500/75 dark:border-emerald-400/80 shadow-[0_0_20px_rgba(16,185,129,0.22)] z-10'
              : hoverHighlightRole === 'downstream'
                ? 'ring-2 ring-indigo-500/75 dark:border-indigo-400/80 shadow-[0_0_20px_rgba(99,102,241,0.22)] z-10'
                : hoverHighlightRole === 'both'
                  ? 'ring-2 ring-violet-500/75 dark:border-violet-400/80 shadow-[0_0_20px_rgba(139,92,246,0.22)] z-10'
                  : hoverHighlightRole === 'dimmed'
                    ? 'border-slate-200/90 dark:border-white/10 opacity-35'
                    : 'border-slate-200/90 dark:border-white/10'
      }`}
      style={{
        width: displayWidth,
        height: displayHeight,
        borderTopColor: entity.color,
        borderTopWidth: 3,
      }}
    >
      <SmartNodeResizer
        isVisible={Boolean(selected) && !entity.locked && canZoneWrite}
        minWidth={220}
        minHeight={120}
        lineClassName="!border-blue-500"
        handleClassName="!rounded-sm !border-2 !border-blue-600 !bg-white dark:!bg-slate-900 shadow-sm"
        onResize={(_ev, params) => {
          setLiveSize({ width: Math.round(params.width), height: Math.round(params.height) });
        }}
        onResizeEnd={(_ev, params) => {
          const w = Math.round(params.width);
          const h = Math.round(params.height);
          const nextX = Math.round(params.x);
          const nextY = Math.round(params.y);
          setLiveSize(null);
          onResizeNode(entity.id, w, h, nextX, nextY);
        }}
      />

      {liveSize && (
        <div className="pointer-events-none absolute -bottom-7 left-1/2 z-30 -translate-x-1/2 whitespace-nowrap rounded-full bg-slate-900/90 px-2.5 py-0.5 font-mono text-[11px] font-medium text-white shadow">
          {liveSize.width} × {liveSize.height}
        </div>
      )}

      {inputPorts.map((port, idx) => {
        const topPct = `${((idx + 1) / (inputPorts.length + 1)) * 100}%`;
        return (
          <div key={port.id} className="pointer-events-none">
            <Handle
              id={port.id}
              type="target"
              position={Position.Left}
              title={port.label || port.id}
              style={{ top: topPct }}
              className={`pointer-events-auto !h-3.5 !w-3.5 !border-2 !border-white dark:!border-[#13161E] !bg-slate-400 dark:!bg-slate-500 transition-[transform,background-color,opacity] hover:!scale-125 hover:!bg-sky-400 ${portVisibilityClass(connectedInputIds ? connectedInputIds.has(port.id) : true)}`}
            />
            {port.label && (
              <span
                style={{ top: topPct }}
                className="pointer-events-none absolute right-full z-20 mr-2.5 -translate-y-1/2 whitespace-nowrap select-none rounded bg-white/95 dark:bg-[#181C26]/95 px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-600 dark:text-slate-300 opacity-0 shadow-xs ring-1 ring-slate-200/80 dark:ring-white/10 transition-opacity group-hover:opacity-100"
              >
                {port.label}
              </span>
            )}
          </div>
        );
      })}

      {outputPorts.map((port, idx) => {
        const topPct = `${((idx + 1) / (outputPorts.length + 1)) * 100}%`;
        return (
          <div key={port.id} className="pointer-events-none">
            <Handle
              id={port.id}
              type="source"
              position={Position.Right}
              title={port.label || port.id}
              style={{ top: topPct }}
              className={`pointer-events-auto !h-3.5 !w-3.5 !border-2 !border-white dark:!border-[#13161E] !bg-sky-500 transition-[transform,background-color,opacity] hover:!scale-125 hover:!bg-teal-400 ${portVisibilityClass(connectedOutputIds ? connectedOutputIds.has(port.id) : true)}`}
            />
            {port.label && (
              <span
                style={{ top: topPct }}
                className="pointer-events-none absolute left-full z-20 ml-2.5 -translate-y-1/2 whitespace-nowrap select-none rounded bg-white/95 dark:bg-[#181C26]/95 px-1.5 py-0.5 font-mono text-[10px] font-medium text-sky-700 dark:text-sky-300 opacity-0 shadow-xs ring-1 ring-sky-200/80 dark:ring-sky-500/25 transition-opacity group-hover:opacity-100"
              >
                {port.label}
              </span>
            )}
          </div>
        );
      })}

      {children}
    </div>
  );
}

export const CanvasNodeShell = memo(CanvasNodeShellInner);
